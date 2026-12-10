"""Connecting a user's Google account (#38).

start_google gives the address of Google's consent page. Google sends the
browser back to a page of the frontend, which passes the code and the state
on with the user's own login, and connect_google turns the code into a
refresh token, stored encrypted.

The state is encrypted (app/core/encryption.py) and names the user who
started: only they can finish, within STATE_LIFETIME. So a Google link
someone else sent connects nothing. It also carries the PKCE verifier, which
nobody but this server can read. A code works once, so the state need not."""

import json
import logging
import secrets

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.encryption import DecryptionError, decrypt, encrypt
from app.modules.integrations import google
from app.modules.integrations.models import GOOGLE_CALENDAR, Integration, IntegrationStatus

logger = logging.getLogger(__name__)

STATE_LIFETIME = 600  # seconds to agree on Google's page


class InvalidState(Exception):
    """The state is made up, expired or another user's."""


class CalendarAccessNotGranted(Exception):
    """The user agreed, but not to the calendar."""


def start_google(user_id: int) -> str:
    """The address of Google's consent page for this user."""
    verifier = secrets.token_urlsafe(32)
    state = encrypt(json.dumps({"user_id": user_id, "verifier": verifier}))
    return google.authorization_url(state, verifier)


def _verifier(state: str, user_id: int) -> str:
    try:
        started = json.loads(decrypt(state, ttl=STATE_LIFETIME))
    except DecryptionError as exc:
        raise InvalidState from exc
    if started["user_id"] != user_id:
        raise InvalidState
    return started["verifier"]


async def get_google(session: AsyncSession, user_id: int) -> Integration | None:
    return await session.scalar(
        select(Integration).where(
            Integration.user_id == user_id, Integration.provider == GOOGLE_CALENDAR
        )
    )


async def connect_google(
    session: AsyncSession, user_id: int, *, code: str, state: str
) -> Integration:
    """Connect the Google account the code is for, in place of the one
    connected before. Raises InvalidState, CalendarAccessNotGranted,
    google.CodeRefused or google.GoogleError. Commits first, so that no
    transaction (and its connection) waits for Google; the caller commits
    the result."""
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
        await _revoke(grant.refresh_token, user_id)
        raise CalendarAccessNotGranted
    values = {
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
    return integration


async def disconnect_google(session: AsyncSession, user_id: int) -> None:
    """Forget the user's Google account, if any, and then take TaskFlow's
    access back at Google. Commits in between: the token is forgotten
    whatever Google answers."""
    token = await session.scalar(
        delete(Integration)
        .where(Integration.user_id == user_id, Integration.provider == GOOGLE_CALENDAR)
        .returning(Integration.encrypted_refresh_token)
    )
    await session.commit()
    if token is None:
        return
    try:
        refresh_token = decrypt(token)
    except DecryptionError as exc:
        logger.warning("Google access of user %s not revoked: %s", user_id, exc)
        return
    await _revoke(refresh_token, user_id)


async def _revoke(refresh_token: str, user_id: int) -> None:
    try:
        await google.revoke(refresh_token)
    except google.GoogleError as exc:
        logger.warning("Google access of user %s not revoked: %s", user_id, exc)
