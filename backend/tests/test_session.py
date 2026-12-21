import sqlite3
import pytest
from app.security import hash_key


def login(client, key="sk-good-123456"):
    return client.post("/api/session", json={"api_key": key})


def test_unauthenticated(client):
    r = client.get("/api/session")
    assert r.json() == {"authenticated": False, "balance": None}


def test_login_sets_httponly_cookie_and_encrypts_key(client, fake_deepseek, db_path):
    r = login(client)
    assert r.status_code == 200 and r.json() == {"authenticated": True, "balance": [{"currency": "CNY", "total_balance": "110.00"}]}
    sc = r.headers["set-cookie"].lower()
    assert "uid=" in sc and "httponly" in sc and "samesite=lax" in sc and "max-age=2592000" in sc
    assert "sk-good-123456" not in r.text
    rows = sqlite3.connect(db_path).execute("select id, api_key_encrypted from users").fetchall()
    assert len(rows) == 1 and rows[0][0] == hash_key("sk-good-123456") and b"sk-good-123456" not in rows[0][1]


def test_invalid_key_400_and_upstream_down_502(client, fake_deepseek):
    fake_deepseek.balance_status = 401
    assert login(client, "sk-bad-123456").json() == {"detail": "invalid_key"}
    fake_deepseek.balance_status = 0
    r = login(client, "sk-any-123456")
    assert r.status_code == 502 and r.json() == {"detail": "upstream_unavailable"}


def test_key_format_400(client, fake_deepseek):
    r = login(client, "short")
    assert r.status_code == 400 and r.json() == {"detail": "invalid_key_format"}


def test_zero_balance_key_accepted(client, fake_deepseek):
    fake_deepseek.balance = [{"currency": "CNY", "total_balance": "0.00"}]
    assert login(client, "sk-zero-123456").status_code == 200


def test_same_key_two_browsers_share_user(app_settings, fake_deepseek, db_path):
    from fastapi.testclient import TestClient
    from app.main import create_app
    with TestClient(create_app(app_settings)) as c1, TestClient(create_app(app_settings)) as c2:
        assert login(c1).status_code == 200 and login(c2).status_code == 200
    rows = sqlite3.connect(db_path).execute("select count(*), count(distinct id) from users").fetchone()
    assert rows == (1, 1)
    assert sqlite3.connect(db_path).execute("select count(*) from browser_sessions").fetchone()[0] == 2


def test_get_session_and_logout(client, fake_deepseek):
    assert login(client).status_code == 200
    r = client.get("/api/session")
    assert r.json()["authenticated"] is True and r.json()["balance"][0]["currency"] == "CNY"
    assert client.delete("/api/session").status_code == 204
    assert client.get("/api/session").json() == {"authenticated": False, "balance": None}


def test_get_session_when_balance_check_fails_keeps_login(client, fake_deepseek):
    assert login(client).status_code == 200
    fake_deepseek.balance_status = 401
    r = client.get("/api/session")
    assert r.status_code == 200 and r.json() == {"authenticated": True, "balance": None}


def test_expired_cookie_is_unauthenticated(client, fake_deepseek, db_path):
    assert login(client).status_code == 200
    conn = sqlite3.connect(db_path)
    conn.execute("update browser_sessions set expires_at='2000-01-01 00:00:00.000000'")
    conn.commit()
    assert client.get("/api/session").json() == {"authenticated": False, "balance": None}


def test_cookie_flags_include_path_and_secure_when_enabled(app_settings, fake_deepseek):
    from fastapi.testclient import TestClient
    from app.main import create_app
    s = app_settings.model_copy(update={"cookie_secure": True})
    with TestClient(create_app(s)) as c:
        r = c.post("/api/session", json={"api_key": "sk-good-123456"})
    sc = r.headers["set-cookie"].lower()
    assert "uid=" in sc and "httponly" in sc and "samesite=lax" in sc and "path=/" in sc and "secure" in sc


def test_cookie_not_secure_by_default(client, fake_deepseek):
    r = login(client)
    assert "secure" not in r.headers["set-cookie"].lower()


def test_browser_session_stores_token_hash_not_raw(client, fake_deepseek, db_path):
    login(client)
    token = client.cookies.get("uid")
    row = sqlite3.connect(db_path).execute("select token_hash from browser_sessions").fetchall()
    assert len(row) == 1 and row[0][0] == hash_key(token) and row[0][0] != token


def test_logout_revokes_only_current_browser_session(app_settings, fake_deepseek, db_path):
    from fastapi.testclient import TestClient
    from app.main import create_app
    with TestClient(create_app(app_settings)) as c1, TestClient(create_app(app_settings)) as c2:
        assert login(c1).status_code == 200 and login(c2).status_code == 200
        assert c1.delete("/api/session").status_code == 204
        assert c1.get("/api/session").json()["authenticated"] is False
        assert c2.get("/api/session").json()["authenticated"] is True
    assert sqlite3.connect(db_path).execute("select count(*) from browser_sessions").fetchone()[0] == 1


def test_forged_cookie_is_rejected_on_protected_endpoints(client):
    client.cookies.set("uid", "forged-token")
    assert client.get("/api/session").json() == {"authenticated": False, "balance": None}
    r = client.get("/api/conversations")
    assert r.status_code == 401 and r.json() == {"detail": "not_authenticated"}


def test_expired_cookie_is_rejected_on_protected_endpoint(client, fake_deepseek, db_path):
    assert login(client).status_code == 200
    conn = sqlite3.connect(db_path)
    conn.execute("update browser_sessions set expires_at='2000-01-01 00:00:00.000000'")
    conn.commit()
    conn.close()
    r = client.get("/api/conversations")
    assert r.status_code == 401 and r.json() == {"detail": "not_authenticated"}


def test_key_trimmed_and_length_boundaries(client, fake_deepseek, db_path):
    assert client.post("/api/session", json={"api_key": "  sk-12345678  "}).status_code == 200
    assert sqlite3.connect(db_path).execute("select id from users").fetchone()[0] == hash_key("sk-12345678")
    for k in ("a" * 7, "a" * 513):
        r = client.post("/api/session", json={"api_key": k})
        assert r.status_code == 400 and r.json() == {"detail": "invalid_key_format"}
    for k in ("a" * 8, "a" * 512):
        assert client.post("/api/session", json={"api_key": k}).status_code == 200


def test_get_session_keeps_login_when_balance_upstream_fails(client, fake_deepseek):
    assert login(client).status_code == 200
    fake_deepseek.balance_status = 500
    r = client.get("/api/session")
    assert r.status_code == 200 and r.json() == {"authenticated": True, "balance": None}


def test_conversation_endpoints_do_not_call_deepseek(client, fake_deepseek):
    assert login(client).status_code == 200
    fake_deepseek.calls.clear()
    cid = client.post("/api/conversations").json()["id"]
    assert client.get("/api/conversations").status_code == 200
    assert client.get(f"/api/conversations/{cid}/messages").status_code == 200
    assert fake_deepseek.calls == []
