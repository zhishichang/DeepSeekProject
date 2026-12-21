import pytest

from app.chat.parser import UpstreamChunk, encode_sse, normalize_error, parse_upstream_line


def test_parse_reasoning():
    c = parse_upstream_line('data: {"choices":[{"delta":{"reasoning_content":"思"}}]}')
    assert c.reasoning == "思"
    assert c.content is None and c.title is None and c.finish_reason is None
    assert c.annotations is None and c.server_tool_calls is None and c.tool_event is None
    assert c.error_message is None and c.done is False


def test_parse_content():
    c = parse_upstream_line('data: {"choices":[{"delta":{"content":"你好"}}]}')
    assert c.content == "你好"


@pytest.mark.parametrize(
    "line",
    [
        'data: {"choices":[{"delta":{"content":""}}]}',
        "",
        "   ",
        ": keepalive",
        "event: message",
    ],
)
def test_parse_empty_or_ignorable(line):
    c = parse_upstream_line(line)
    assert c is None or c.content is None


def test_parse_done():
    c = parse_upstream_line("data: [DONE]")
    assert c.done is True


def test_parse_tool_event():
    line = 'data: {"choices":[{"delta":{},"server_tool_event":{"type":"call_started","step":0,"call":0,"action":{"type":"search","queries":["q"]}}}]}'
    c = parse_upstream_line(line)
    assert c.tool_event["type"] == "call_started" and c.tool_event["action"]["queries"] == ["q"]


def test_parse_final_chunk():
    line = 'data: {"choices":[{"delta":{"title":"T","annotations":[{"type":"url_citation","url_citation":{"url":"https://e.com","title":"E","start_index":0,"end_index":1}}],"server_tool_calls":[{"index":0,"calls":[]}]},"finish_reason":"stop"}]}'
    c = parse_upstream_line(line)
    assert c.title == "T" and len(c.annotations) == 1 and len(c.server_tool_calls) == 1
    assert c.finish_reason == "stop"


def test_parse_chunk_error():
    line = 'data: {"error":{"message":"The model failed to generate a complete response.","type":"api_error"},"choices":[]}'
    c = parse_upstream_line(line)
    assert c.error_message and "failed" in c.error_message


def test_parse_invalid_json():
    assert parse_upstream_line("data: not-json") is None


def test_encode_sse():
    assert encode_sse({"type": "content_delta", "text": "你好"}) == 'data: {"type": "content_delta", "text": "你好"}\n\n'.encode("utf-8")


@pytest.mark.parametrize(
    "status,message,expected",
    [
        (401, "", ("invalid_key", "API Key 无效，请重新填写")),
        (402, "", ("insufficient_balance", "账户余额不足，请前往 DeepSeek 平台充值")),
        (429, "", ("rate_limited", "请求过于频繁，请稍后再试")),
        (400, "This model's maximum context length is 1048576 tokens", ("context_length", "对话太长，请新建会话")),
        (400, "Content Exists Risk", ("upstream_error", "模型服务暂时不可用，请稍后再试")),
        (500, "", ("upstream_error", "模型服务暂时不可用，请稍后再试")),
        (None, "boom", ("upstream_error", "模型服务暂时不可用，请稍后再试")),
    ],
)
def test_normalize_error(status, message, expected):
    assert normalize_error(status, message) == expected


def test_upstream_chunk_defaults():
    c = UpstreamChunk()
    assert c.done is False and c.reasoning is None and c.error_message is None


def test_parse_line_without_data_prefix():
    assert parse_upstream_line('{"choices":[{"delta":{"content":"x"}}]}').content == "x"


def test_parse_error_shape_variants():
    c = parse_upstream_line('data: {"error":"boom","choices":[]}')
    assert c.error_message and "boom" in c.error_message
    assert parse_upstream_line('data: {"choices":[]}') is None
    assert parse_upstream_line("data: [1,2]") is None


@pytest.mark.parametrize("status,message", [(401, ""), (402, ""), (429, ""), (400, "context length exceeded"), (500, ""), (None, "")])
def test_normalize_error_codes_are_whitelisted(status, message):
    code, _ = normalize_error(status, message)
    assert code in {"invalid_key", "insufficient_balance", "rate_limited", "context_length", "upstream_error"}
