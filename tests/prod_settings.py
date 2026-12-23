"""A configuration that ENV=prod accepts (#231), for tests that need one."""

from cryptography.fernet import Fernet

PROD_VALUES = {
    "ENV": "prod",
    "DOMAIN": "taskflow.example.com",
    "SECRET_KEY": "k3Vq9xT2mWp7Lr4Zs8Nd1Fh6Jc5Bg0YaQe2Ru7Ti4Wy",  # 43 characters, no placeholder
    "CREDENTIALS_ENCRYPTION_KEY": Fernet.generate_key().decode(),
    # Passed so the environment (conftest sets CORS_ORIGINS to localhost)
    # does not leak in: blank means derived from DOMAIN.
    "CORS_ORIGINS": "",
    "GOOGLE_REDIRECT_URI": "",
    "APP_URL": "",
}
