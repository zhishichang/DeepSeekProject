from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from app.models import Message

ALLOWED_MODELS = ("deepseek-flash", "deepseek-v4-pro")
DEFAULT_TIMEZONE = "Asia/Shanghai"
DEFAULT_MODEL = "deepseek-flash"
WEB_TOOLS = [{"type": "deepseek_web_search"}, {"type": "deepseek_read_url"}]


def validate_send(model: str, web_search: bool) -> str | None:
    if model not in ALLOWED_MODELS:
        return "invalid_model"
    if web_search and model != "deepseek-flash":
        return "web_search_unsupported"
    return None


def build_upstream_messages(messages: list[Message], *, with_tools: bool) -> list[dict]:
    out: list[dict] = []
    for m in messages:
        meta = m.meta or {}
        if m.role == "assistant":
            if meta.get("interrupted") is True or m.content == "":
                continue
            item: dict = {"role": "assistant", "content": m.content}
            if with_tools:
                item["reasoning_content"] = m.reasoning_content or ""
                if meta.get("server_tool_calls"):
                    item["server_tool_calls"] = meta["server_tool_calls"]
            out.append(item)
        elif m.role == "user":
            if out and out[-1]["role"] == "user":
                out[-1]["content"] += "\n\n" + m.content
            else:
                out.append({"role": "user", "content": m.content})
    return out


def current_date(tz_name: str = DEFAULT_TIMEZONE, now: datetime | None = None) -> str:
    """返回指定时区下的当天日期 YYYY-MM-DD；每次请求动态计算，不写死。"""
    try:
        tz = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo(DEFAULT_TIMEZONE)
    if now is None:
        now = datetime.now(timezone.utc)
    elif now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    return now.astimezone(tz).strftime("%Y-%m-%d")


def build_request_body(
    model: str,
    thinking: bool,
    web_search: bool,
    messages: list[Message],
    *,
    title: bool,
    now: datetime | None = None,
    timezone_name: str = DEFAULT_TIMEZONE,
) -> dict:
    date = current_date(timezone_name, now)
    body: dict = {
        "model": model,
        "stream": True,
        "messages": [
            {"role": "system", "content": f"当前日期：{date}"},
            *build_upstream_messages(messages, with_tools=web_search),
        ],
        "thinking": {"type": "enabled"} if thinking else {"type": "disabled"},
    }
    if thinking:
        body["reasoning_effort"] = "high"
    if web_search:
        body["tools"] = WEB_TOOLS
    if title:
        body["title"] = {"enabled": True}
    return body
