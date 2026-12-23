"""
Symmetric field-level encryption for sensitive at-rest values (bank routing and
account numbers on trust drawdown requests).

Uses Fernet (AES-128-CBC + HMAC-SHA256) from `cryptography`, which is already a
transitive dependency via python-jose[cryptography] — no new requirement.

Key resolution order:
  1. settings.field_encryption_key — a urlsafe-base64 32-byte Fernet key.
     Generate one with:  python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
  2. Fallback: derived deterministically from jwt_secret so local dev and tests
     work without extra configuration. A warning is logged, because rotating the
     JWT secret would then make existing ciphertext unreadable.
"""

import base64
import hashlib
import logging
from functools import lru_cache

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import get_settings

logger = logging.getLogger(__name__)

# Domain separation so the derived key is not the JWT secret itself.
_DERIVATION_SALT = b"guardians-portal.field-encryption.v1"


class DecryptionError(Exception):
    """Raised when stored ciphertext cannot be decrypted with the current key."""


@lru_cache(maxsize=1)
def _get_fernet() -> Fernet:
    settings = get_settings()
    configured = (settings.field_encryption_key or "").strip()

    if configured:
        try:
            return Fernet(configured.encode())
        except Exception as exc:
            raise RuntimeError(
                "FIELD_ENCRYPTION_KEY is set but is not a valid Fernet key. "
                "Generate one with: python -c \"from cryptography.fernet import Fernet; "
                "print(Fernet.generate_key().decode())\""
            ) from exc

    logger.warning(
        "FIELD_ENCRYPTION_KEY is not set — deriving the field encryption key from "
        "JWT_SECRET. Set FIELD_ENCRYPTION_KEY explicitly in any environment holding "
        "real banking data; rotating JWT_SECRET will otherwise orphan stored ciphertext."
    )
    digest = hashlib.sha256(_DERIVATION_SALT + settings.jwt_secret.encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def reset_encryption_cache() -> None:
    """Clear the cached Fernet instance (used by tests that swap settings)."""
    _get_fernet.cache_clear()


def encrypt_value(plaintext: str) -> str:
    """Encrypt a string for storage. Returns urlsafe-base64 ciphertext."""
    return _get_fernet().encrypt(plaintext.encode()).decode()


def decrypt_value(ciphertext: str) -> str:
    """Decrypt a stored value, raising DecryptionError if the key no longer matches."""
    try:
        return _get_fernet().decrypt(ciphertext.encode()).decode()
    except InvalidToken as exc:
        raise DecryptionError(
            "Stored value could not be decrypted — the field encryption key has "
            "changed or the ciphertext is corrupt."
        ) from exc


def last4(value: str) -> str:
    """Return the last four characters of an account identifier for masked display."""
    return value[-4:] if len(value) >= 4 else value
