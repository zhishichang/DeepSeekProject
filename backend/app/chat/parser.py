import json
from dataclasses import dataclass


@dataclass
class UpstreamChunk:
    reasoning: str | None = None
    content: str | None = None
    title: str | None = None
    finish_reason: str | None = None
    annotations: list[dict] | None = None
    server_tool_calls: list[dict] | None = None
    tool_event: dict | None = None
    error_message: str | None = None
    done: bool = False


def parse_upstream_line(line: str) -> UpstreamChunk | None:
    line = line.strip()
    if not line or line.startswith(":") or line.startswith("event:"):
        return None
    if line.startswith("data:"):
        line = line[5:].strip()
    if not line:
        return None
    if line == "[DONE]":
        return UpstreamChunk(done=True)
    try:
        data = json.loads(line)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    err = data.get("error")
    if err:
        msg = err.get("message", "") if isinstance(err, dict) else str(err)
        return UpstreamChunk(error_message=msg)
    choices = data.get("choices") or []
    if not choices:
        return None
    ch = choices[0] or {}
    delta = ch.get("delta") or {}
    return UpstreamChunk(
        reasoning=delta.get("reasoning_content") or None,
        content=delta.get("content") or None,
        title=delta.get("title") or None,
        finish_reason=ch.get("finish_reason"),
        annotations=delta.get("annotations"),
        server_tool_calls=delta.get("server_tool_calls"),
        tool_event=ch.get("server_tool_event"),
    )


def encode_sse(event: dict) -> bytes:
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")


def normalize_error(status: int | None, message: str) -> tuple[str, str]:
    if status == 401:
        return "invalid_key", "API Key 无效，请重新填写"
    if status == 402:
        return "insufficient_balance", "账户余额不足，请前往 DeepSeek 平台充值"
    if status == 429:
        return "rate_limited", "请求过于频繁，请稍后再试"
    lower = (message or "").lower()
    if status == 400 and any(k in lower for k in ("context length", "context_length", "maximum context", "too long")):
        return "context_length", "对话太长，请新建会话"
    return "upstream_error", "模型服务暂时不可用，请稍后再试"
