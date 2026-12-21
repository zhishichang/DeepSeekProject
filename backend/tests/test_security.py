import base64, os, pytest
from app.security import hash_key, encrypt_key, decrypt_key, new_token

KEY = os.urandom(32)


def test_hash_key_is_sha256_hex():
    assert hash_key("sk-abc") == hash_key("sk-abc") and len(hash_key("sk-abc")) == 64 and hash_key("sk-abc") != hash_key("sk-abd")


def test_encrypt_roundtrip_and_random_nonce():
    a, b = encrypt_key("sk-abc", KEY), encrypt_key("sk-abc", KEY)
    assert a != b and decrypt_key(a, KEY) == "sk-abc" and b"sk-abc" not in a


def test_decrypt_wrong_key_or_tamper_fails():
    blob = encrypt_key("sk-abc", KEY)
    with pytest.raises(Exception):
        decrypt_key(blob, os.urandom(32))
    bad = bytearray(blob)
    bad[-1] ^= 1
    with pytest.raises(Exception):
        decrypt_key(bytes(bad), KEY)


def test_new_token_unique():
    assert new_token() != new_token() and len(new_token()) >= 40


def test_master_key_bytes_rejects_bad_length():
    from app.config import Settings
    s = Settings(app_master_key=base64.b64encode(b"short").decode())
    with pytest.raises(ValueError):
        s.master_key_bytes()
