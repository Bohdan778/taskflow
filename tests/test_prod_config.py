"""Production configuration (#231): with ENV=prod the app refuses to start on
placeholder secrets, local addresses or a missing encryption key, and DOMAIN
alone gives the CORS origin and the Google redirect address."""

import secrets
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.config import Settings, settings
from tests.prod_settings import PROD_VALUES

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture(autouse=True)
def no_settings_from_the_environment(monkeypatch):
    # conftest sets CORS_ORIGINS for the app under test; these tests build
    # Settings from their own values only.
    for name in (
        "CORS_ORIGINS",
        "DOMAIN",
        "GOOGLE_REDIRECT_URI",
        "GOOGLE_LOGIN_REDIRECT_URI",
        "PASSWORD_HASH_WORKERS",
        "APP_URL",
        "SMTP_HOST",
        "SMTP_SECURITY",
        "MAIL_FROM",
        "WEBAUTHN_ORIGIN",
        "WEBAUTHN_RP_ID",
    ):
        monkeypatch.delenv(name, raising=False)


def _settings(**values) -> Settings:
    """Settings from these values alone, not from .env."""
    return Settings(_env_file=None, DATABASE_URL=settings.DATABASE_URL, **values)


def _prod(**changes) -> Settings:
    return _settings(**{**PROD_VALUES, **changes})


def _refused(match: str, **changes) -> None:
    with pytest.raises(ValidationError, match=match):
        _prod(**changes)


# --- a good production configuration ----------------------------------------


def test_prod_starts_with_a_complete_configuration():
    prod = _prod()

    assert prod.ENV == "prod"
    assert prod.cors_origins_list == ["https://taskflow.example.com"]
    assert prod.GOOGLE_REDIRECT_URI == (
        "https://taskflow.example.com/settings/google-calendar/callback"
    )
    assert prod.GOOGLE_LOGIN_REDIRECT_URI == "https://taskflow.example.com/login/google/callback"


def test_explicit_cors_and_redirect_win_over_domain():
    prod = _prod(
        CORS_ORIGINS="https://taskflow.example.com,https://app.example.com",
        GOOGLE_REDIRECT_URI="https://app.example.com/settings/google-calendar/callback",
    )

    assert prod.cors_origins_list == ["https://taskflow.example.com", "https://app.example.com"]
    assert prod.GOOGLE_REDIRECT_URI == "https://app.example.com/settings/google-calendar/callback"


# --- each refusal -----------------------------------------------------------


@pytest.mark.parametrize(
    "key",
    [
        "change-me-to-a-long-random-string",  # the value in .env.example
        "compose-local-secret-not-for-production",  # docker-compose.yml
        "ci-secret-key-not-for-production",  # CI
    ],
)
def test_prod_refuses_a_placeholder_secret_key(key):
    _refused("SECRET_KEY is a placeholder", SECRET_KEY=key)


def test_prod_refuses_a_short_secret_key():
    """43 is the length of secrets.token_urlsafe(32), 32 random bytes (#328)."""
    _refused("SECRET_KEY must be at least 43", SECRET_KEY="a" * 42)


def test_prod_accepts_a_key_of_32_random_bytes():
    assert _prod(SECRET_KEY=secrets.token_urlsafe(32)).ENV == "prod"


@pytest.mark.parametrize(
    "origins",
    [
        "*",
        "https://taskflow.example.com,*",
        "http://localhost:5173",
        "https://taskflow.example.com, http://localhost:3000",
        "http://127.0.0.1:5173",
        "http://[::1]:5173",
        "http://app.localhost",
    ],
)
def test_prod_refuses_a_wildcard_or_local_cors_origin(origins):
    _refused("CORS_ORIGINS must not contain", CORS_ORIGINS=origins)


@pytest.mark.parametrize("origins", ["localhost:5173", "taskflow.example.com"])
def test_prod_refuses_a_cors_origin_without_a_scheme(origins):
    _refused("CORS_ORIGINS entries must start with", CORS_ORIGINS=origins)


@pytest.mark.parametrize(
    "origins",
    ["http://taskflow.example.com", "https://taskflow.example.com, http://app.example.com"],
)
def test_prod_refuses_a_plain_http_cors_origin(origins):
    _refused("CORS_ORIGINS entries must use https://", CORS_ORIGINS=origins)


def test_prod_refuses_a_plain_http_google_redirect():
    _refused(
        "GOOGLE_REDIRECT_URI must use https://",
        GOOGLE_REDIRECT_URI="http://taskflow.example.com/settings/google-calendar/callback",
    )


def test_prod_refuses_a_plain_http_or_local_google_login_redirect():
    """The page Google sends its sign-in code to (#209)."""
    _refused(
        "GOOGLE_LOGIN_REDIRECT_URI must use https://",
        GOOGLE_LOGIN_REDIRECT_URI="http://taskflow.example.com/login/google/callback",
    )
    _refused(
        "GOOGLE_LOGIN_REDIRECT_URI must not point to localhost",
        GOOGLE_LOGIN_REDIRECT_URI="http://localhost:5173/login/google/callback",
    )


def test_the_google_login_redirect_is_local_without_domain_and_blank_is_unset():
    local = _settings(GOOGLE_LOGIN_REDIRECT_URI=" ")
    assert local.GOOGLE_LOGIN_REDIRECT_URI == "http://localhost:5173/login/google/callback"
    with pytest.raises(ValidationError, match="GOOGLE_LOGIN_REDIRECT_URI"):
        _settings(GOOGLE_LOGIN_REDIRECT_URI="taskflow.example.com/login/google/callback")


def test_only_an_hmac_jwt_algorithm_is_accepted():
    """SECRET_KEY can only sign with HMAC: any other value fails at start,
    in every environment, not at the first login (#241)."""
    with pytest.raises(ValidationError):
        _settings(ALGORITHM="none")
    with pytest.raises(ValidationError):
        _settings(ALGORITHM="RS256")
    assert _settings(ALGORITHM="HS512").ALGORITHM == "HS512"


def test_prod_refuses_a_missing_encryption_key():
    _refused("CREDENTIALS_ENCRYPTION_KEY is required", CREDENTIALS_ENCRYPTION_KEY="")


def test_prod_refuses_a_missing_domain():
    _refused("DOMAIN is required", DOMAIN="")


def test_prod_refuses_a_local_domain():
    _refused("DOMAIN must not be a local address", DOMAIN="localhost")


def test_prod_refuses_a_local_google_redirect():
    _refused(
        "GOOGLE_REDIRECT_URI must not point to localhost",
        GOOGLE_REDIRECT_URI="http://localhost:5173/settings/google-calendar/callback",
    )


def test_prod_names_every_problem_at_once():
    with pytest.raises(ValidationError) as caught:
        _prod(SECRET_KEY="short-but-sixteen", CORS_ORIGINS="*", CREDENTIALS_ENCRYPTION_KEY="")

    message = str(caught.value)
    for problem in (
        "SECRET_KEY must be at least 43",
        "CORS_ORIGINS must not contain '*'",
        "CREDENTIALS_ENCRYPTION_KEY is required",
    ):
        assert problem in message


def test_a_missing_domain_is_one_problem_not_three():
    """Without DOMAIN the derived addresses are localhost; only DOMAIN is named."""
    with pytest.raises(ValidationError) as caught:
        _prod(DOMAIN="")

    message = str(caught.value)
    assert "DOMAIN is required" in message
    assert "CORS_ORIGINS must not" not in message
    assert "GOOGLE_REDIRECT_URI must not" not in message
    assert "GOOGLE_LOGIN_REDIRECT_URI must not" not in message
    assert "APP_URL must not" not in message


def test_local_addresses_set_by_hand_are_named_even_without_domain():
    with pytest.raises(ValidationError) as caught:
        _prod(DOMAIN="", CORS_ORIGINS="http://localhost:3000")

    message = str(caught.value)
    assert "DOMAIN is required" in message
    assert "CORS_ORIGINS must not contain localhost" in message


def test_prod_checks_do_not_apply_outside_prod():
    for env in ("dev", "test"):
        local = _settings(ENV=env, SECRET_KEY="change-me-to-a-long-random-string")

        assert local.cors_origins_list == ["http://localhost:5173"]
        assert (
            local.GOOGLE_REDIRECT_URI == "http://localhost:5173/settings/google-calendar/callback"
        )


# --- DOMAIN -----------------------------------------------------------------


@pytest.mark.parametrize(
    "domain",
    [
        "https://taskflow.example.com",
        "taskflow.example.com/",
        "a b",
        "taskflow.example.com:0",
        "taskflow.example.com:70000",
    ],
)
def test_domain_is_a_host_name_only(domain):
    with pytest.raises(ValidationError, match="DOMAIN"):
        _settings(SECRET_KEY="x" * 16, DOMAIN=domain)


def test_domain_is_lowercased_and_blank_is_unset():
    assert _settings(SECRET_KEY="x" * 16, DOMAIN=" TaskFlow.Example.com ").DOMAIN == (
        "taskflow.example.com"
    )
    assert _settings(SECRET_KEY="x" * 16, DOMAIN=" ").DOMAIN is None


def test_domain_gives_the_addresses_in_dev_too():
    dev = _settings(ENV="dev", SECRET_KEY="x" * 16, DOMAIN="dev.example.com:8443")

    assert dev.cors_origins_list == ["https://dev.example.com:8443"]
    assert dev.GOOGLE_REDIRECT_URI == (
        "https://dev.example.com:8443/settings/google-calendar/callback"
    )


# --- PASSWORD_HASH_WORKERS (from the review of #273) -------------------------


def test_password_hash_workers_blank_is_automatic():
    assert _settings(SECRET_KEY="x" * 16).PASSWORD_HASH_WORKERS is None
    assert _settings(SECRET_KEY="x" * 16, PASSWORD_HASH_WORKERS="").PASSWORD_HASH_WORKERS is None
    assert _settings(SECRET_KEY="x" * 16, PASSWORD_HASH_WORKERS="2").PASSWORD_HASH_WORKERS == 2


def test_password_hash_workers_must_be_positive():
    with pytest.raises(ValidationError, match="PASSWORD_HASH_WORKERS"):
        _settings(SECRET_KEY="x" * 16, PASSWORD_HASH_WORKERS=0)


# --- where settings come from -----------------------------------------------


def test_only_config_reads_the_environment():
    readers = [
        str(path.relative_to(ROOT))
        for path in (ROOT / "app").rglob("*.py")
        if path != ROOT / "app" / "core" / "config.py"
        and any(
            word in path.read_text(encoding="utf-8")
            for word in ("os.environ", "os.getenv", "load_dotenv")
        )
    ]

    assert readers == []


# --- emails (#208) ------------------------------------------------------------


def test_the_links_in_emails_follow_domain():
    assert _prod().APP_URL == "https://taskflow.example.com"
    assert _settings().APP_URL == "http://localhost:5173"
    assert _settings(APP_URL="https://app.example.com/").APP_URL == "https://app.example.com"


def test_prod_refuses_local_or_plain_http_links_in_emails():
    _refused("APP_URL must not point to localhost", APP_URL="http://localhost:5173")
    _refused("APP_URL must use https://", APP_URL="http://taskflow.example.com")


def test_prod_refuses_smtp_without_encryption():
    _refused("SMTP_SECURITY=none", SMTP_HOST="smtp.example.com", SMTP_SECURITY="none")
    assert _prod(SMTP_HOST="smtp.example.com").mail_enabled


def test_mail_comes_from_domain_unless_set():
    assert _prod().MAIL_FROM == "TaskFlow <noreply@taskflow.example.com>"
    assert _settings(DOMAIN="t.example.com:8443").MAIL_FROM == "TaskFlow <noreply@t.example.com>"
    assert _settings().MAIL_FROM == "TaskFlow <noreply@localhost>"
    assert _settings(MAIL_FROM="Me <me@example.com>").MAIL_FROM == "Me <me@example.com>"


def test_smtp_steps_stay_under_the_send_timeout():
    """Four steps of SMTP_TIMEOUT_SECONDS fit in SEND_TIMEOUT, which fails a
    send for good instead of retrying it."""
    from app.modules.notifications.service import SEND_TIMEOUT

    with pytest.raises(ValidationError, match="SMTP_TIMEOUT_SECONDS"):
        _settings(SMTP_TIMEOUT_SECONDS=30)
    assert 4 * Settings.model_fields["SMTP_TIMEOUT_SECONDS"].metadata[-1].le <= (
        SEND_TIMEOUT.total_seconds()
    )


def test_mail_is_off_without_a_host():
    assert not _settings().mail_enabled
    assert not _settings(SMTP_HOST=" ").mail_enabled
    assert _settings(SMTP_HOST="localhost", SMTP_SECURITY="none").mail_enabled


@pytest.mark.parametrize("sender", ["TaskFlow", "TaskFlow <@example.com>", "a@b\r\nBcc: x@y"])
def test_mail_from_must_be_an_address(sender):
    with pytest.raises(ValidationError, match="MAIL_FROM"):
        _settings(MAIL_FROM=sender)


def test_env_example_lists_the_production_variables():
    example = (ROOT / ".env.example").read_text(encoding="utf-8")

    for name in ("ENV", "DOMAIN", "SECRET_KEY", "CREDENTIALS_ENCRYPTION_KEY"):
        assert f"\n{name}=" in example
    assert "PASSWORD_HASH_WORKERS" in example


def test_env_files_are_ignored_by_git():
    assert ".env" in (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()


# --- passkeys (#211) ---------------------------------------------------------


def test_passkeys_follow_domain():
    prod = _prod()

    assert prod.WEBAUTHN_ORIGIN == "https://taskflow.example.com"
    assert prod.WEBAUTHN_RP_ID == "taskflow.example.com"


def test_passkeys_on_localhost_without_domain():
    dev = _settings(CORS_ORIGINS="", APP_URL="")

    assert dev.WEBAUTHN_ORIGIN == "http://localhost:5173"
    assert dev.WEBAUTHN_RP_ID == "localhost"


def test_passkeys_follow_app_url_without_its_path():
    dev = _settings(APP_URL="https://app.example.com:8443/taskflow/")

    assert dev.WEBAUTHN_ORIGIN == "https://app.example.com:8443"
    assert dev.WEBAUTHN_RP_ID == "app.example.com"


def test_a_relying_party_id_may_be_a_domain_the_origin_is_under():
    prod = _prod(WEBAUTHN_RP_ID="example.com")

    assert prod.WEBAUTHN_RP_ID == "example.com"


@pytest.mark.parametrize("rp_id", ["other.com", "ample.com", "app.taskflow.example.com"])
def test_a_relying_party_id_the_origin_is_not_under_is_refused(rp_id):
    _refused("WEBAUTHN_RP_ID must be the host", WEBAUTHN_RP_ID=rp_id)


@pytest.mark.parametrize(
    "rp_id", ["example.com:443", "https://example.com", "exa mple.com", "203.0.113.7"]
)
def test_a_relying_party_id_must_be_a_bare_domain(rp_id):
    _refused("WEBAUTHN_RP_ID", WEBAUTHN_RP_ID=rp_id)


@pytest.mark.parametrize(
    "origin", ["taskflow.example.com", "https://taskflow.example.com/login", "ftp://x.example.com"]
)
def test_a_webauthn_origin_must_be_an_origin(origin):
    _refused("WEBAUTHN_ORIGIN", WEBAUTHN_ORIGIN=origin)


def test_prod_refuses_a_plain_http_webauthn_origin():
    _refused("WEBAUTHN_ORIGIN must use https://", WEBAUTHN_ORIGIN="http://taskflow.example.com")


def test_prod_refuses_a_local_webauthn_origin():
    _refused(
        "WEBAUTHN_ORIGIN must not point to localhost",
        WEBAUTHN_ORIGIN="http://localhost:5173",
        WEBAUTHN_RP_ID="localhost",
    )


def test_a_relying_party_id_derived_from_an_ip_lets_the_app_start():
    """Local e2e runs on 127.0.0.1: passkeys just do not work there."""
    dev = _settings(APP_URL="http://127.0.0.1:4173")

    assert dev.WEBAUTHN_RP_ID == "127.0.0.1"
