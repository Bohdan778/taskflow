"""Connecting a user's Google account (#38).

start_google gives the address of Google's consent page. Google sends the
browser back to a page of the frontend, which passes the code and the state
on with the user's own login, and connect_google turns the code into a
refresh token, stored encrypted.

The state is encrypted with a key of its own (encrypt_state in
app/core/encryption.py, #328) and names the user who
started: only they can finish, within STATE_LIFETIME. So a Google link
someone else sent connects nothing. It also carries the PKCE verifier, which
nobody but this server can read. A code works once, so the state need not.

Connecting queues the user's upcoming events for the sync (#39, sync.py);
disconnecting drops what is still queued. The copies already in Google stay."""

import json
import logging
import secrets
from dataclasses import dataclass

from sqlalchemy import delete, exists, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.encryption import DecryptionError, decrypt, decrypt_state, encrypt, encrypt_state
from app.modules.integrations import google, sync
from app.modules.integrations.models import GOOGLE_CALENDAR, Integration, IntegrationStatus
from app.modules.schedule import service as schedule_service
from app.modules.users import service as user_service

logger = logging.getLogger(__name__)

STATE_LIFETIME = 600  # seconds to agree on Google's page


class InvalidState(Exception):
    """The state is made up, expired or another user's."""


class CalendarAccessNotGranted(Exception):
    """The user agreed, but not to the calendar."""


def start_google(user_id: int) -> str:
    """The address of Google's consent page for this user."""
    verifier = secrets.token_urlsafe(32)
    state = encrypt_state(json.dumps({"user_id": user_id, "verifier": verifier}))
    return google.authorization_url(state, verifier)


def _verifier(state: str, user_id: int) -> str:
    try:
        started = json.loads(decrypt_state(state, ttl=STATE_LIFETIME))
    except DecryptionError as exc:
        raise InvalidState from exc
    # A state with a purpose is a Google sign-in's (#209), of the same key:
    # it connects no calendar, though it names a user and a verifier too.
    if "purpose" in started or started["user_id"] != user_id:
        raise InvalidState
    return started["verifier"]


async def get_google(session: AsyncSession, user_id: int) -> Integration | None:
    return await session.scalar(
        select(Integration).where(
            Integration.user_id == user_id, Integration.provider == GOOGLE_CALENDAR
        )
    )


async def connect_google(
    session: AsyncSession, user_id: int, *, code: str, state: str, token_version: int
) -> Integration:
    """Connect the Google account the code is for, in place of the one
    connected before, whose access is given up. Raises InvalidState,
    CalendarAccessNotGranted, google.CodeRefused, google.GoogleError, or
    users.service.SessionEnded if every session ended since the request's
    token (token_version) was checked: the access just granted is then given
    up too (#313). Commits, so that no transaction (and its connection)
    waits for Google."""
    verifier = _verifier(state, user_id)
    await session.commit()
    try:
        grant = await google.exchange_code(code, verifier)
    except google.CodeRefused:
        raise
    except google.GoogleError as exc:
        logger.warning("Google sign-in of user %s failed: %s", user_id, exc)
        raise
    if not grant.can_edit_events:
        await _give_up(session, user_id, grant.account_id, encrypt(grant.refresh_token))
        raise CalendarAccessNotGranted
    # Every event write holds it: one in progress commits first and is
    # queued below, one that follows sees the integration and queues itself.
    try:
        # Held until the commit below: a logout meanwhile waits and then
        # disconnects this, or went first and this is refused.
        await user_service.hold_session(session, user_id, token_version)
    except user_service.SessionEnded:
        await session.rollback()
        await _give_up(session, user_id, grant.account_id, encrypt(grant.refresh_token))
        raise
    await schedule_service.lock_user_schedule(session, user_id)
    before = await get_google(session, user_id)
    replaced = (before.account_id, before.encrypted_refresh_token) if before else None
    values = {
        "account_id": grant.account_id,
        "account_email": grant.email,
        "encrypted_refresh_token": encrypt(grant.refresh_token),
        "status": IntegrationStatus.CONNECTED,
        "last_synced_at": None,
        "last_error": None,
        "connected_at": func.now(),
    }
    integration = await session.scalar(
        insert(Integration)
        .values(user_id=user_id, provider=GOOGLE_CALENDAR, **values)
        .on_conflict_do_update(constraint="uq_integrations_user_id_provider", set_=values)
        .returning(Integration),
        execution_options={"populate_existing": True},
    )
    assert integration is not None
    await sync.enqueue_upcoming(session, user_id)
    await session.commit()
    if replaced:
        # Does nothing if it is the same account: that one is connected.
        await _give_up(session, user_id, *replaced)
    return integration


@dataclass(frozen=True)
class GoogleAccess:
    """A Google account TaskFlow has just forgotten, whose access is still to
    be given up at Google (give_up_google)."""

    account_id: str
    encrypted_refresh_token: str


async def disconnect_google(session: AsyncSession, user_id: int) -> None:
    """Forget the user's Google account, if any, and then give up TaskFlow's
    access to it at Google. Commits in between: the token is forgotten
    whatever Google answers."""
    access = await forget_google(session, user_id)
    await session.commit()
    if access is not None:
        await give_up_google(session, user_id, access)


async def forget_google(session: AsyncSession, user_id: int) -> GoogleAccess | None:
    """Forget the user's Google account, if any, and the events still queued
    for it. Does not commit. The caller commits, then gives the access up
    (give_up_google): logging out everywhere does so too (#313)."""
    result = await session.execute(
        delete(Integration)
        .where(Integration.user_id == user_id, Integration.provider == GOOGLE_CALENDAR)
        .returning(Integration.account_id, Integration.encrypted_refresh_token)
    )
    removed = result.one_or_none()
    await sync.forget_jobs(session, user_id)
    if removed is None:
        return None
    return GoogleAccess(removed.account_id, removed.encrypted_refresh_token)


async def give_up_google(session: AsyncSession, user_id: int, access: GoogleAccess) -> None:
    """After forget_google is committed: revoke the access at Google, unless
    the account is still connected, by this user or another: revoking
    cancels all of the account's tokens. Google's answer changes nothing
    here."""
    await _give_up(session, user_id, access.account_id, access.encrypted_refresh_token)


async def _give_up(
    session: AsyncSession, user_id: int, account_id: str, encrypted_refresh_token: str
) -> None:
    """Revoke TaskFlow's access to a Google account, unless the account is
    still connected, by this user or another: revoking cancels all of the
    account's tokens, theirs too. Commits."""
    still_connected = await session.scalar(
        select(
            exists().where(
                Integration.provider == GOOGLE_CALENDAR, Integration.account_id == account_id
            )
        )
    )
    await session.commit()
    if still_connected:
        return
    try:
        await google.revoke(decrypt(encrypted_refresh_token))
    except (DecryptionError, google.GoogleError) as exc:
        logger.warning("Google access of user %s not revoked: %s", user_id, exc)
