import logging
import sqlite3

from app.security import hash_key
from tests.conftest import parse_sse
from tests.test_messages import login, new_conv, ok_stream, post_msg

KEY = "sk-secret-12345678"


def test_key_never_appears_in_responses_logs_or_db(client, fake_deepseek, db_path, caplog):
    caplog.set_level(logging.DEBUG)
    r_login = client.post("/api/session", json={"api_key": KEY})
    assert r_login.status_code == 200
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream()
    r_msg = post_msg(client, cid, content="你好")
    assert parse_sse(r_msg.text)[-1]["type"] == "done"
    r_sess = client.get("/api/session")

    for r in (r_login, r_msg, r_sess):
        assert KEY not in r.text
    assert KEY not in caplog.text

    conn = sqlite3.connect(db_path)
    blob = conn.execute("select api_key_encrypted from users").fetchone()[0]
    assert KEY.encode() not in blob
    assert conn.execute("select id from users").fetchone()[0] == hash_key(KEY)
    assert conn.execute("select count(*) from users").fetchone()[0] == 1


def test_encryption_is_random_per_user_key(client, fake_deepseek, db_path):
    assert client.post("/api/session", json={"api_key": KEY}).status_code == 200
    assert client.post("/api/session", json={"api_key": "sk-other-12345678"}).status_code == 200
    rows = sqlite3.connect(db_path).execute("select api_key_encrypted from users").fetchall()
    assert len(rows) == 2 and rows[0][0] != rows[1][0]
    assert all(KEY.encode() not in r[0] for r in rows)
    assert client.post("/api/session", json={"api_key": KEY}).status_code == 200
    assert sqlite3.connect(db_path).execute("select count(*) from users").fetchone()[0] == 2
    assert sqlite3.connect(db_path).execute("select count(*) from browser_sessions").fetchone()[0] == 3
