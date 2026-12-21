import sqlite3
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app.security import hash_key


def login(client, key="sk-good-123456"):
    return client.post("/api/session", json={"api_key": key})


def _exec(db_path, sql, params=()):
    conn = sqlite3.connect(db_path)
    conn.execute(sql, params)
    conn.commit()
    conn.close()


def _uid(key="sk-good-123456"):
    return hash_key(key)


def test_create_list_order(client, fake_deepseek):
    login(client)
    r1 = client.post("/api/conversations")
    assert r1.status_code == 201
    c1 = r1.json()
    assert c1["title"] == "新对话" and {"id", "title", "created_at", "updated_at"} <= set(c1)
    r2 = client.post("/api/conversations")
    c2 = r2.json()
    items = client.get("/api/conversations").json()["items"]
    assert [c["id"] for c in items] == [c2["id"], c1["id"]]


def test_rename(client, fake_deepseek):
    login(client)
    cid = client.post("/api/conversations").json()["id"]
    r = client.patch(f"/api/conversations/{cid}", json={"title": "  新标题 "})
    assert r.status_code == 200 and r.json()["title"] == "新标题"
    r = client.patch(f"/api/conversations/{cid}", json={"title": "   "})
    assert r.status_code == 422 and r.json() == {"detail": "invalid_title"}
    r = client.patch(f"/api/conversations/{cid}", json={"title": "x" * 101})
    assert r.status_code == 422 and r.json() == {"detail": "invalid_title"}
    r = client.patch("/api/conversations/does-not-exist", json={"title": "t"})
    assert r.status_code == 404 and r.json() == {"detail": "not_found"}


def test_get_messages_order(client, fake_deepseek, db_path):
    login(client)
    cid = client.post("/api/conversations").json()["id"]
    t0 = datetime(2026, 1, 1, 8, 0, 0)
    _exec(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
          ("m-user", cid, "user", "你好", None, None, t0.isoformat(sep=" ")))
    _exec(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
          ("m-asst", cid, "assistant", "回答", "思考", '{"interrupted": true}', (t0 + timedelta(seconds=1)).isoformat(sep=" ")))
    items = client.get(f"/api/conversations/{cid}/messages").json()["items"]
    assert [m["id"] for m in items] == ["m-user", "m-asst"]
    assert set(items[0].keys()) == {"id", "role", "content", "reasoning_content", "meta", "created_at"}
    assert items[1]["reasoning_content"] == "思考" and items[1]["meta"] == {"interrupted": True}
    assert items[0]["reasoning_content"] is None and items[0]["meta"] is None


def test_get_messages_same_timestamp_user_before_assistant(client, fake_deepseek, db_path):
    login(client)
    cid = client.post("/api/conversations").json()["id"]
    t0 = "2026-01-01 08:00:00"
    # MYSQL DATETIME(0) 下两条消息曾落在同一秒；assistant id 字典序在前也不能排到 user 前面
    _exec(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
          ("a-asst", cid, "assistant", "回答", None, None, t0))
    _exec(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
          ("m-user", cid, "user", "问题", None, None, t0))
    items = client.get(f"/api/conversations/{cid}/messages").json()["items"]
    assert [m["id"] for m in items] == ["m-user", "a-asst"]


def test_ownership_404(app_settings, fake_deepseek):
    from app.main import create_app
    with TestClient(create_app(app_settings)) as a, TestClient(create_app(app_settings)) as b:
        login(a, "sk-user-a-123456")
        login(b, "sk-user-b-123456")
        cid = a.post("/api/conversations").json()["id"]
        for resp in (
            b.get(f"/api/conversations/{cid}/messages"),
            b.patch(f"/api/conversations/{cid}", json={"title": "hacked"}),
            b.delete(f"/api/conversations/{cid}"),
        ):
            assert resp.status_code == 404 and resp.json() == {"detail": "not_found"}
        assert b.get("/api/conversations").json()["items"] == []
        assert a.get(f"/api/conversations/{cid}/messages").status_code == 200


def test_unauthenticated_401(client):
    for resp in (
        client.get("/api/conversations"),
        client.post("/api/conversations"),
        client.patch("/api/conversations/x", json={"title": "t"}),
        client.delete("/api/conversations/x"),
        client.get("/api/conversations/x/messages"),
    ):
        assert resp.status_code == 401 and resp.json() == {"detail": "not_authenticated"}


def test_delete_cascades(client, fake_deepseek, db_path):
    login(client)
    cid = client.post("/api/conversations").json()["id"]
    _exec(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
          ("m1", cid, "user", "hi", None, None, "2026-01-01 08:00:00"))
    assert client.delete(f"/api/conversations/{cid}").status_code == 204
    assert sqlite3.connect(db_path).execute("select count(*) from messages where conversation_id=?", (cid,)).fetchone()[0] == 0
    assert client.get(f"/api/conversations/{cid}/messages").status_code == 404


def test_max_conversations(client, fake_deepseek, db_path):
    login(client)
    uid = _uid()
    now = "2026-01-01 08:00:00"
    conn = sqlite3.connect(db_path)
    conn.executemany(
        "insert into conversations(id, user_id, title, created_at, updated_at) values(?,?,?,?,?)",
        [(f"conv-{i:04d}", uid, "新对话", now, now) for i in range(200)],
    )
    conn.commit()
    conn.close()
    r = client.post("/api/conversations")
    assert r.status_code == 400 and r.json() == {"detail": "too_many_conversations"}


def test_max_conversations_boundary(client, fake_deepseek, db_path):
    login(client)
    uid = _uid()
    now = "2026-01-01 08:00:00"
    conn = sqlite3.connect(db_path)
    conn.executemany(
        "insert into conversations(id, user_id, title, created_at, updated_at) values(?,?,?,?,?)",
        [(f"conv-{i:04d}", uid, "新对话", now, now) for i in range(199)],
    )
    conn.commit()
    conn.close()
    assert client.post("/api/conversations").status_code == 201
    r = client.post("/api/conversations")
    assert r.status_code == 400 and r.json() == {"detail": "too_many_conversations"}


def test_delete_conversation_keeps_other_conversations_messages(client, fake_deepseek, db_path):
    login(client)
    c1 = client.post("/api/conversations").json()["id"]
    c2 = client.post("/api/conversations").json()["id"]
    now = "2026-01-01 08:00:00"
    for mid, cid in (("m1", c1), ("m2", c2)):
        _exec(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
              (mid, cid, "user", "hi", None, None, now))
    assert client.delete(f"/api/conversations/{c1}").status_code == 204
    conn = sqlite3.connect(db_path)
    assert conn.execute("select count(*) from messages where conversation_id=?", (c1,)).fetchone()[0] == 0
    assert conn.execute("select count(*) from messages where conversation_id=?", (c2,)).fetchone()[0] == 1
    conn.close()
    r = client.delete("/api/conversations/does-not-exist")
    assert r.status_code == 404 and r.json() == {"detail": "not_found"}


def test_list_conversations_scoped_and_ordered_by_updated_at(app_settings, fake_deepseek):
    from fastapi.testclient import TestClient
    from app.main import create_app
    from tests.test_messages import ok_stream
    with TestClient(create_app(app_settings)) as a, TestClient(create_app(app_settings)) as b:
        login(a, "sk-user-a-123456")
        login(b, "sk-user-b-123456")
        c1 = a.post("/api/conversations").json()["id"]
        c2 = a.post("/api/conversations").json()["id"]
        assert [c["id"] for c in a.get("/api/conversations").json()["items"]] == [c2, c1]
        assert b.get("/api/conversations").json()["items"] == []
        fake_deepseek.stream_lines = ok_stream()
        assert a.post(f"/api/conversations/{c1}/messages", json={"content": "你好"}).status_code == 200
        assert [c["id"] for c in a.get("/api/conversations").json()["items"]] == [c1, c2]
        assert b.get(f"/api/conversations/{c1}/messages").status_code == 404


def test_rename_title_boundary_100(client, fake_deepseek):
    login(client)
    cid = client.post("/api/conversations").json()["id"]
    r = client.patch(f"/api/conversations/{cid}", json={"title": "字" * 100})
    assert r.status_code == 200 and r.json()["title"] == "字" * 100
    r = client.patch(f"/api/conversations/{cid}", json={"title": "字" * 101})
    assert r.status_code == 422 and r.json() == {"detail": "invalid_title"}


def test_new_conversation_has_empty_messages(client, fake_deepseek):
    login(client)
    cid = client.post("/api/conversations").json()["id"]
    assert client.get(f"/api/conversations/{cid}/messages").json() == {"items": []}


def test_other_user_cannot_post_message(app_settings, fake_deepseek):
    from fastapi.testclient import TestClient
    from app.main import create_app
    with TestClient(create_app(app_settings)) as a, TestClient(create_app(app_settings)) as b:
        login(a, "sk-user-a-123456")
        login(b, "sk-user-b-123456")
        cid = a.post("/api/conversations").json()["id"]
        r = b.post(f"/api/conversations/{cid}/messages", json={"content": "hi"})
        assert r.status_code == 404 and r.json() == {"detail": "not_found"}
        assert a.get(f"/api/conversations/{cid}/messages").json()["items"] == []
