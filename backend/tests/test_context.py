from datetime import datetime, timezone
from types import SimpleNamespace as NS

from app.chat.context import (
    WEB_TOOLS,
    build_request_body,
    build_upstream_messages,
    current_date,
    validate_send,
)


def _msg(role, content, reasoning_content=None, meta=None):
    return NS(role=role, content=content, reasoning_content=reasoning_content, meta=meta)


def test_body_defaults_thinking_disabled():
    body = build_request_body("deepseek-flash", False, False, [], title=False)
    assert body["model"] == "deepseek-flash" and body["stream"] is True
    assert body["thinking"] == {"type": "disabled"}
    assert "reasoning_effort" not in body and "tools" not in body and "title" not in body


def test_body_thinking_enabled():
    body = build_request_body("deepseek-flash", True, False, [], title=False)
    assert body["thinking"] == {"type": "enabled"} and body["reasoning_effort"] == "high"


def test_body_web_search_and_title():
    body = build_request_body("deepseek-flash", False, True, [], title=True)
    assert body["tools"] == WEB_TOOLS
    assert WEB_TOOLS == [{"type": "deepseek_web_search"}, {"type": "deepseek_read_url"}]
    assert body["title"] == {"enabled": True}


def test_validate_send():
    assert validate_send("deepseek-reasoner", False) == "invalid_model"
    assert validate_send("deepseek-chat", False) == "invalid_model"
    assert validate_send("deepseek-v4-pro", True) == "web_search_unsupported"
    assert validate_send("deepseek-flash", True) is None
    assert validate_send("deepseek-v4-pro", False) is None


def test_history_with_tools_includes_reasoning_and_server_tool_calls():
    u1 = _msg("user", "q1")
    calls = [{"index": 0, "calls": []}]
    a1 = _msg("assistant", "ans1", "think1", {"server_tool_calls": calls})
    u2 = _msg("user", "q2")
    out = build_upstream_messages([u1, a1, u2], with_tools=True)
    assert out[0] == {"role": "user", "content": "q1"}
    assert out[1]["role"] == "assistant" and out[1]["content"] == "ans1"
    assert out[1]["reasoning_content"] == "think1" and out[1]["server_tool_calls"] == calls
    assert out[2] == {"role": "user", "content": "q2"}
    # None reasoning becomes ""
    a2 = _msg("assistant", "ans2", None, None)
    out2 = build_upstream_messages([_msg("user", "q"), a2], with_tools=True)
    assert out2[1] == {"role": "assistant", "content": "ans2", "reasoning_content": ""}


def test_history_without_tools_omits_reasoning_and_server_tool_calls():
    u1 = _msg("user", "q1")
    a1 = _msg("assistant", "ans1", "think1", {"server_tool_calls": [{"index": 0, "calls": []}]})
    u2 = _msg("user", "q2")
    out = build_upstream_messages([u1, a1, u2], with_tools=False)
    assert out[1] == {"role": "assistant", "content": "ans1"}


def test_skip_interrupted_and_empty_assistant_and_merge_adjacent_users():
    u1 = _msg("user", "q1")
    a1 = _msg("assistant", "half", "t", {"interrupted": True})
    u2 = _msg("user", "q2")
    out = build_upstream_messages([u1, a1, u2], with_tools=False)
    assert out == [{"role": "user", "content": "q1\n\nq2"}]

    u3 = _msg("user", "q3")
    out2 = build_upstream_messages([_msg("user", "q0"), _msg("assistant", "", None, None), u3], with_tools=True)
    assert out2 == [{"role": "user", "content": "q0\n\nq3"}]


def test_body_messages_respect_with_tools():
    a1 = _msg("assistant", "ans1", "think1", None)
    msgs = [_msg("user", "q1"), a1, _msg("user", "q2")]
    body_plain = build_request_body("deepseek-flash", False, False, msgs, title=False)
    assert body_plain["messages"][0]["role"] == "system"
    assert body_plain["messages"][2] == {"role": "assistant", "content": "ans1"}
    body_tools = build_request_body("deepseek-flash", False, True, msgs, title=False)
    assert body_tools["messages"][2]["reasoning_content"] == "think1"


def test_body_injects_current_date_system_message():
    now = datetime(2026, 12, 19, 4, 0, tzinfo=timezone.utc)
    body = build_request_body(
        "deepseek-flash", False, False, [_msg("user", "今天几月几日")], title=False, now=now
    )
    assert body["messages"][0] == {"role": "system", "content": "当前日期：2026-12-19"}
    assert body["messages"][1] == {"role": "user", "content": "今天几月几日"}


def test_current_date_follows_timezone_and_changes_with_clock():
    # UTC 16:30 已是 Asia/Shanghai 次日 00:30；时间前进一天日期随之变化
    assert current_date("Asia/Shanghai", datetime(2026, 12, 19, 16, 30, tzinfo=timezone.utc)) == "2026-12-20"
    assert current_date("Asia/Shanghai", datetime(2026, 12, 20, 16, 30, tzinfo=timezone.utc)) == "2026-12-21"
    assert current_date("UTC", datetime(2026, 12, 19, 16, 30, tzinfo=timezone.utc)) == "2026-12-19"


def test_invalid_timezone_falls_back_to_shanghai():
    now = datetime(2026, 12, 19, 16, 30, tzinfo=timezone.utc)
    assert current_date("No/Such_Zone", now) == "2026-12-20"


def test_only_one_system_message_and_always_first():
    import re
    msgs = [_msg("user", "当前日期是什么"), _msg("assistant", "回答"), _msg("user", "再问")]
    body = build_request_body("deepseek-flash", False, False, msgs, title=False)
    roles = [m["role"] for m in body["messages"]]
    assert roles == ["system", "user", "assistant", "user"]
    systems = [m for m in body["messages"] if m["role"] == "system"]
    assert len(systems) == 1 and re.fullmatch(r"当前日期：\d{4}-\d{2}-\d{2}", systems[0]["content"])
