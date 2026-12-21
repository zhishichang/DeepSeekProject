import re
import asyncio
import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.security import hash_key
from tests.conftest import parse_sse


def login(client, key="sk-good-123456"):
    r = client.post("/api/session", json={"api_key": key})
    assert r.status_code == 200
    return r


def new_conv(client):
    r = client.post("/api/conversations")
    assert r.status_code == 201
    return r.json()["id"]


def chunk(delta=None, finish=None, tool_event=None, error=None, **extra):
    if error is not None:
        body = {"error": {"message": error, "type": "api_error"}, "choices": []}
    else:
        ch = {"delta": delta or {}, "finish_reason": finish}
        if tool_event is not None:
            ch["server_tool_event"] = tool_event
        body = {"choices": [ch]}
    body.update(extra)
    return "data: " + json.dumps(body, ensure_ascii=False)


def final_chunk(delta=None, finish="stop"):
    return chunk(delta=delta or {}, finish=finish)


def ok_stream(text="ok", finish="stop", title=None):
    delta = {"content": text}
    if title:
        delta["title"] = title
    return [chunk(delta={"content": text}), chunk(delta={}, finish=finish), "data: [DONE]"]


def post_msg(client, cid, **payload):
    return client.post(f"/api/conversations/{cid}/messages", json=payload)


def rows(db_path, sql, params=()):
    conn = sqlite3.connect(db_path)
    try:
        return conn.execute(sql, params).fetchall()
    finally:
        conn.close()


def exec_sql(db_path, sql, params=()):
    conn = sqlite3.connect(db_path)
    conn.execute(sql, params)
    conn.commit()
    conn.close()


ANN = {"type": "url_citation", "url_citation": {"url": "https://e.com", "title": "E", "start_index": 0, "end_index": 1}}


def test_send_streams_events_persists_and_titles(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = [
        chunk(delta={"reasoning_content": "思"}),
        chunk(tool_event={"type": "call_started", "step": 0, "call": 0, "action": {"type": "search", "queries": ["q"]}}),
        chunk(delta={"content": "你"}),
        chunk(delta={"content": "好"}),
        chunk(delta={"title": "打个招呼", "annotations": [ANN]}, finish="stop"),
        "data: [DONE]",
    ]
    r = post_msg(client, cid, content="你好", model="deepseek-flash", thinking=False, web_search=False)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    events = parse_sse(r.text)
    assert [e["type"] for e in events] == [
        "message_start", "reasoning_delta", "tool_event", "content_delta", "content_delta", "title", "done",
    ]
    assert events[1] == {"type": "reasoning_delta", "text": "思"}
    assert events[2]["event"]["type"] == "call_started"
    done = events[-1]
    assert done["finish_reason"] == "stop" and done["interrupted"] is False
    assert done["title"] == "打个招呼" and done["annotations"] == [ANN] and done["message_id"] == events[0]["assistant_message_id"]
    row = rows(db_path, "select content, reasoning_content, meta from messages where role='assistant'")
    assert len(row) == 1
    assert row[0][0] == "你好" and row[0][1] == "思"
    meta = json.loads(row[0][2])
    assert meta["model"] == "deepseek-flash" and meta["interrupted"] is False and meta["finish_reason"] == "stop"
    assert meta["annotations"] == [ANN] and meta["server_tool_calls"] == []
    assert rows(db_path, "select title from conversations where id=?", (cid,))[0][0] == "打个招呼"
    # 锁已释放：再发一条 200
    fake_deepseek.stream_lines = ok_stream()
    assert post_msg(client, cid, content="再来", model="deepseek-flash").status_code == 200


def test_thinking_flag_maps_to_body(client, fake_deepseek):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream()
    post_msg(client, cid, content="q", model="deepseek-flash", thinking=False)
    assert fake_deepseek.last_body["thinking"] == {"type": "disabled"}
    assert "reasoning_effort" not in fake_deepseek.last_body
    assert fake_deepseek.last_body["stream"] is True
    system_msgs = [m for m in fake_deepseek.last_body["messages"] if m["role"] == "system"]
    assert len(system_msgs) == 1
    assert re.fullmatch(r"当前日期：\d{4}-\d{2}-\d{2}", system_msgs[0]["content"])
    post_msg(client, cid, content="q2", model="deepseek-flash", thinking=True)
    assert fake_deepseek.last_body["thinking"] == {"type": "enabled"}
    assert fake_deepseek.last_body["reasoning_effort"] == "high"


def test_title_fallback_first_20_chars(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream()
    content = "   请  帮我   总结一下这段很长的文本内容以及它的要点信息   多余"
    post_msg(client, cid, content=content)
    expected = " ".join(content.split())[:20]
    assert rows(db_path, "select title from conversations where id=?", (cid,))[0][0] == expected
    post_msg(client, cid, content="第二条")
    assert "title" not in fake_deepseek.last_body


def test_same_timestamp_history_orders_user_before_assistant(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    now = "2026-01-01 08:00:00"
    exec_sql(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
             ("m-u", cid, "user", "旧问题", None, None, now))
    exec_sql(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
             ("a-a", cid, "assistant", "旧回答", None, None, now))
    fake_deepseek.stream_lines = ok_stream()
    r = post_msg(client, cid, content="新问题")
    assert r.status_code == 200
    msgs = fake_deepseek.last_body["messages"]
    assert [m["role"] for m in msgs] == ["system", "user", "assistant", "user"]
    assert msgs[1]["content"] == "旧问题"
    assert msgs[2]["content"] == "旧回答"
    assert msgs[3]["content"] == "新问题"


def test_history_context_plain_vs_tools(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    now = "2026-01-01 08:00:00"
    calls = [{"index": 0, "calls": [{"index": 0, "id": "c1", "signature": "sig"}]}]
    exec_sql(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
             ("m-u", cid, "user", "旧问题", None, None, now))
    exec_sql(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
             ("m-a", cid, "assistant", "旧回答", "旧思考", json.dumps({"server_tool_calls": calls}), "2026-01-01 08:00:01"))
    fake_deepseek.stream_lines = ok_stream()
    post_msg(client, cid, content="新问题", web_search=False)
    msgs = fake_deepseek.last_body["messages"]
    assert msgs[0]["role"] == "system"
    assert "tools" not in fake_deepseek.last_body
    assert msgs[2] == {"role": "assistant", "content": "旧回答"}
    post_msg(client, cid, content="新问题2", web_search=True)
    msgs = fake_deepseek.last_body["messages"]
    assert fake_deepseek.last_body["tools"] == [{"type": "deepseek_web_search"}, {"type": "deepseek_read_url"}]
    assert msgs[2]["reasoning_content"] == "旧思考" and msgs[2]["server_tool_calls"] == calls
    before = fake_deepseek.last_body
    r = post_msg(client, cid, content="x", web_search=True, model="deepseek-v4-pro")
    assert r.status_code == 422 and r.json() == {"detail": "web_search_unsupported"}
    assert fake_deepseek.last_body is before


def test_validation(client, fake_deepseek):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream()
    r = post_msg(client, cid, content="   ")
    assert r.status_code == 422 and r.json() == {"detail": "content_required"}
    r = post_msg(client, cid, content="x" * 32769)
    assert r.status_code == 422 and r.json() == {"detail": "too_long"}
    assert post_msg(client, cid, content="x" * 32768).status_code == 200
    r = post_msg(client, cid, content="x", model="deepseek-reasoner")
    assert r.status_code == 422 and r.json() == {"detail": "invalid_model"}


@pytest.mark.parametrize(
    "status,body,code",
    [
        (401, "", "invalid_key"),
        (402, "", "insufficient_balance"),
        (429, "", "rate_limited"),
        (400, "This model's maximum context length is 1048576 tokens", "context_length"),
        (500, "", "upstream_error"),
    ],
)
def test_upstream_errors_map(client, fake_deepseek, db_path, status, body, code):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_status = status
    fake_deepseek.stream_error_body = body
    r = post_msg(client, cid, content="你好")
    assert r.status_code == 200
    events = parse_sse(r.text)
    types = [e["type"] for e in events]
    assert "error" in types and "done" not in types
    err = [e for e in events if e["type"] == "error"][-1]
    assert err["code"] == code
    assert rows(db_path, "select count(*) from messages where role='user' and content='你好'")[0][0] == 1
    assert rows(db_path, "select count(*) from messages where role='assistant'")[0][0] == 0
    fake_deepseek.stream_status = 200
    fake_deepseek.stream_lines = ok_stream()
    assert post_msg(client, cid, content="再试").status_code == 200
    assert parse_sse(client.post(f"/api/conversations/{cid}/messages", json={"content": "锁检查"}).text)[-1]["type"] == "done"


def test_midstream_error_chunk_keeps_partial_interrupted(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = [
        chunk(delta={"reasoning_content": "想了一半"}),
        chunk(error="The model failed to generate a complete response."),
    ]
    events = parse_sse(post_msg(client, cid, content="q").text)
    assert events[-1]["type"] == "error" and events[-1]["code"] == "upstream_error"
    row = rows(db_path, "select content, reasoning_content, meta from messages where role='assistant'")
    assert len(row) == 1 and row[0][0] == "" and row[0][1] == "想了一半"
    assert json.loads(row[0][2])["interrupted"] is True


def test_empty_stream_deletes_placeholder(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = ["data: [DONE]"]
    events = parse_sse(post_msg(client, cid, content="q").text)
    assert events[-1]["type"] == "error" and events[-1]["code"] == "upstream_error"
    assert rows(db_path, "select count(*) from messages where role='assistant'")[0][0] == 0
    fake_deepseek.stream_lines = ok_stream()
    assert parse_sse(post_msg(client, cid, content="q2").text)[-1]["type"] == "done"


def test_regenerate_replaces_last_assistant(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream("answer1")
    first = parse_sse(post_msg(client, cid, content="question").text)
    old_id = first[0]["assistant_message_id"]
    fake_deepseek.stream_lines = ok_stream("answer2")
    r = post_msg(client, cid, regenerate=True, content="ignored", model="deepseek-flash")
    assert r.status_code == 200
    events = parse_sse(r.text)
    assert events[0]["type"] == "message_start" and events[0]["assistant_message_id"] != old_id
    assert rows(db_path, "select count(*) from messages where role='user'")[0][0] == 1
    items = client.get(f"/api/conversations/{cid}/messages").json()["items"]
    assert [m["role"] for m in items] == ["user", "assistant"]
    assert items[1]["content"] == "answer2"
    assert fake_deepseek.last_body["messages"][-1]["content"] == "question"


def test_regenerate_after_failed_attempt_last_is_user(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_status = 500
    post_msg(client, cid, content="question")
    assert rows(db_path, "select count(*) from messages where role='assistant'")[0][0] == 0
    fake_deepseek.stream_status = 200
    fake_deepseek.stream_lines = ok_stream("recovered")
    r = post_msg(client, cid, regenerate=True, model="deepseek-flash")
    assert r.status_code == 200 and parse_sse(r.text)[-1]["type"] == "done"
    items = client.get(f"/api/conversations/{cid}/messages").json()["items"]
    assert [m["role"] for m in items] == ["user", "assistant"] and items[1]["content"] == "recovered"


def test_regenerate_empty_conversation_400(client, fake_deepseek):
    login(client)
    cid = new_conv(client)
    r = post_msg(client, cid, regenerate=True)
    assert r.status_code == 400 and r.json() == {"detail": "nothing_to_regenerate"}


def test_other_user_404_and_unauthenticated_401(client, fake_deepseek):
    login(client)
    cid = new_conv(client)
    r = client.post(f"/api/conversations/{cid}/messages", json={"content": "hi"}, headers={"cookie": ""})
    assert r.status_code == 401 and r.json() == {"detail": "not_authenticated"}
    # unknown id → 404
    r = post_msg(client, "nope", content="hi")
    assert r.status_code == 404 and r.json() == {"detail": "not_found"}


def test_other_user_message_404(app_settings, fake_deepseek, db_path):
    from app.main import create_app
    with TestClient(create_app(app_settings)) as a, TestClient(create_app(app_settings)) as b:
        login(a, "sk-user-a-123456")
        login(b, "sk-user-b-123456")
        cid = new_conv(a)
        r = post_msg(b, cid, content="hi")
        assert r.status_code == 404 and r.json() == {"detail": "not_found"}


def test_renamed_conversation_does_not_request_title(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    assert client.patch(f"/api/conversations/{cid}", json={"title": "自定义标题"}).status_code == 200
    fake_deepseek.stream_lines = ok_stream()
    assert post_msg(client, cid, content="首条消息").status_code == 200
    assert "title" not in fake_deepseek.last_body
    assert rows(db_path, "select title from conversations where id=?", (cid,))[0][0] == "自定义标题"


def test_validation_errors_persist_nothing(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    r = post_msg(client, cid, content="")
    assert r.status_code == 422 and r.json() == {"detail": "content_required"}
    r = post_msg(client, cid, content="x" * 32769)
    assert r.status_code == 422 and r.json() == {"detail": "too_long"}
    r = post_msg(client, cid, content="x", web_search=True, model="deepseek-v4-pro")
    assert r.status_code == 422 and r.json() == {"detail": "web_search_unsupported"}
    assert rows(db_path, "select count(*) from messages")[0][0] == 0
    assert fake_deepseek.last_body is None


def test_title_event_payload_and_done_title(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = [
        chunk(delta={"content": "正文"}),
        chunk(delta={"title": "标题"}, finish="stop"),
        "data: [DONE]",
    ]
    events = parse_sse(post_msg(client, cid, content="q").text)
    assert {"type": "title", "title": "标题"} in events
    done = events[-1]
    assert done["type"] == "done" and done["title"] == "标题"
    assert rows(db_path, "select title from conversations where id=?", (cid,))[0][0] == "标题"


@pytest.mark.parametrize("finish", ["length", "content_filter"])
def test_finish_reasons_length_and_content_filter_not_interrupted(client, fake_deepseek, db_path, finish):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = [
        chunk(delta={"content": "部分"}),
        chunk(delta={}, finish=finish),
        "data: [DONE]",
    ]
    events = parse_sse(post_msg(client, cid, content="q").text)
    done = events[-1]
    assert done["type"] == "done" and done["finish_reason"] == finish and done["interrupted"] is False
    row = rows(db_path, "select meta from messages where role='assistant'")[0][0]
    meta = json.loads(row)
    assert meta["finish_reason"] == finish and meta["interrupted"] is False


def test_stream_missing_finish_reason_maps_upstream_error(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = [chunk(delta={"content": "半截"}), "data: [DONE]"]
    events = parse_sse(post_msg(client, cid, content="q").text)
    assert events[-1] == {"type": "error", "code": "upstream_error", "message": "模型服务暂时不可用，请稍后再试"}
    assert all(e["type"] != "done" for e in events)
    row = rows(db_path, "select content, meta from messages where role='assistant'")
    assert len(row) == 1 and row[0][0] == "半截" and json.loads(row[0][1])["interrupted"] is True


def test_http_error_mid_stream_maps_upstream_error(client, fake_deepseek, db_path, monkeypatch):
    import httpx

    async def broken(api_key, base_url, body):
        yield chunk(delta={"content": "开头"})
        raise httpx.ConnectError("boom")

    monkeypatch.setattr("app.chat.service.open_chat_stream", broken)
    login(client)
    cid = new_conv(client)
    events = parse_sse(post_msg(client, cid, content="q").text)
    assert events[0]["type"] == "message_start"
    assert events[-1]["type"] == "error" and events[-1]["code"] == "upstream_error"
    row = rows(db_path, "select content, meta from messages where role='assistant'")
    assert len(row) == 1 and row[0][0] == "开头" and json.loads(row[0][1])["interrupted"] is True


def test_annotations_and_server_tool_calls_persisted_raw(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    calls = [{"index": 0, "calls": [{"index": 0, "id": "c1", "signature": "sig", "sources": [{"url": "https://a.com", "title": "A"}]}]}]
    fake_deepseek.stream_lines = [
        chunk(delta={"content": "答", "annotations": [ANN], "server_tool_calls": calls}, finish="stop"),
        "data: [DONE]",
    ]
    events = parse_sse(post_msg(client, cid, content="q", web_search=True).text)
    done = events[-1]
    assert done["type"] == "done" and done["annotations"] == [ANN]
    meta = json.loads(rows(db_path, "select meta from messages where role='assistant'")[0][0])
    assert meta["annotations"] == [ANN] and meta["server_tool_calls"] == calls
    item = client.get(f"/api/conversations/{cid}/messages").json()["items"][1]
    assert item["meta"]["annotations"] == [ANN] and item["meta"]["server_tool_calls"] == calls


ALLOWED_EVENTS = {"message_start", "reasoning_delta", "tool_event", "content_delta", "title", "done", "error"}
ALLOWED_CODES = {"invalid_key", "insufficient_balance", "rate_limited", "context_length", "upstream_error"}


def test_emitted_event_types_are_within_whitelist(client, fake_deepseek):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = [
        chunk(delta={"reasoning_content": "思"}),
        chunk(tool_event={"type": "call_started", "step": 0, "call": 0, "action": {"type": "search", "queries": ["q"]}}),
        chunk(delta={"content": "你"}),
        chunk(delta={"title": "T"}, finish="stop"),
        "data: [DONE]",
    ]
    events = parse_sse(post_msg(client, cid, content="q").text)
    assert set(e["type"] for e in events) <= ALLOWED_EVENTS
    fake_deepseek.stream_status = 500
    fake_deepseek.stream_lines = None
    err_events = parse_sse(post_msg(client, cid, content="q2").text)
    assert [e["type"] for e in err_events] == ["message_start", "error"]
    assert err_events[-1]["code"] in ALLOWED_CODES
    fake_deepseek.stream_status = 200


def test_regenerate_multi_turn_keeps_earlier_turns(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream("a1")
    post_msg(client, cid, content="q1")
    fake_deepseek.stream_lines = ok_stream("a2")
    post_msg(client, cid, content="q2")
    fake_deepseek.stream_lines = ok_stream("a2_new")
    r = post_msg(client, cid, regenerate=True)
    assert r.status_code == 200 and parse_sse(r.text)[-1]["type"] == "done"
    items = client.get(f"/api/conversations/{cid}/messages").json()["items"]
    assert [(m["role"], m["content"]) for m in items] == [("user", "q1"), ("assistant", "a1"), ("user", "q2"), ("assistant", "a2_new")]
    assert fake_deepseek.last_body["messages"][-1] == {"role": "user", "content": "q2"}


def test_regenerate_only_assistant_without_user_400(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    exec_sql(db_path, "insert into messages(id, conversation_id, role, content, reasoning_content, meta, created_at) values(?,?,?,?,?,?,?)",
             ("a-only", cid, "assistant", "孤立回答", None, None, "2026-01-01 08:00:00"))
    r = post_msg(client, cid, regenerate=True)
    assert r.status_code == 400 and r.json() == {"detail": "nothing_to_regenerate"}


def test_too_long_counts_unicode_code_points(client, fake_deepseek):
    login(client)
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream()
    assert post_msg(client, cid, content="😀" * 32768).status_code == 200
    r = post_msg(client, cid, content="😀" * 32769)
    assert r.status_code == 422 and r.json() == {"detail": "too_long"}
