import hashlib
import os
import secrets

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

NONCE_SIZE = 12


def hash_key(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def encrypt_key(plaintext: str, master_key: bytes) -> bytes:
    nonce = os.urandom(NONCE_SIZE)
    ct = AESGCM(master_key).encrypt(nonce, plaintext.encode(), None)
    return nonce + ct


def decrypt_key(blob: bytes, master_key: bytes) -> str:
    nonce, ct = blob[:NONCE_SIZE], blob[NONCE_SIZE:]
    return AESGCM(master_key).decrypt(nonce, ct, None).decode()


def new_token() -> str:
    return secrets.token_urlsafe(32)
