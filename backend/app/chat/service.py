import asyncio
import re
from dataclasses import dataclass
from datetime import timedelta
from typing import AsyncIterator
from uuid import uuid4

import httpx
from sqlalchemy import case, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.chat.context import build_request_body, validate_send
from app.chat.parser import encode_sse, normalize_error, parse_upstream_line
from app.config import Settings
from app.db import utcnow
from app.deepseek import UpstreamStatusError, open_chat_stream
from app.models import Conversation, Message, User
from app.schemas import SendMessageIn
from app.security import decrypt_key

_locks: dict[str, asyncio.Lock] = {}
_lock_owner: dict[str, str] = {}


class ServiceError(Exception):
    def __init__(self, status: int, detail: str, extra: dict | None = None):
        super().__init__(detail)
        self.status = status
        self.detail = detail
        self.extra = extra


@dataclass
class PreparedGeneration:
    user_id: str
    conversation_id: str
    user_message_id: str
    assistant_message_id: str
    api_key: str
    request_body: dict
    model: str
    thinking: bool
    web_search: bool
    should_title: bool
    user_content: str


def release_lock(user_id: str) -> None:
    lock = _locks.get(user_id)
    if lock is not None and lock.locked():
        lock.release()
    _lock_owner.pop(user_id, None)


async def prepare_generation(
    db: AsyncSession,
    user: User,
    settings: Settings,
    conv_id: str,
    data: SendMessageIn,
) -> PreparedGeneration:
    conv = await db.get(Conversation, conv_id)
    if conv is None or conv.user_id != user.id:
        raise ServiceError(404, "not_found")

    err = validate_send(data.model, data.web_search)
    if err is not None:
        raise ServiceError(422, err)

    msgs = list(
        await db.scalars(
            select(Message)
            .where(Message.conversation_id == conv_id)
            .order_by(
                Message.created_at.asc(),
                case((Message.role == "user", 0), else_=1),
                Message.id.asc(),
            )
        )
    )
    content = (data.content or "").strip()
    if not data.regenerate:
        if not content:
            raise ServiceError(422, "content_required")
        if len(content) > settings.user_message_limit:
            raise ServiceError(422, "too_long")

    lock = _locks.setdefault(user.id, asyncio.Lock())
    # 先占 owner 再 acquire：并发任务看到 owner 立即 409，不会在 acquire 上阻塞等待
    if lock.locked() or user.id in _lock_owner:
        raise ServiceError(409, "generation_in_progress", {"conversation_id": _lock_owner.get(user.id, conv_id)})
    _lock_owner[user.id] = conv_id
    try:
        await lock.acquire()
    except BaseException:
        _lock_owner.pop(user.id, None)
        raise

    try:
        if data.regenerate:
            if not msgs:
                raise ServiceError(400, "nothing_to_regenerate")
            if msgs[-1].role == "assistant":
                if len(msgs) < 2 or msgs[-2].role != "user":
                    raise ServiceError(400, "nothing_to_regenerate")
                await db.delete(msgs[-1])
                target_user = msgs[-2]
                history = msgs[:-2]
            else:
                target_user = msgs[-1]
                history = msgs[:-1]
        else:
            now = utcnow()
            user_msg = Message(
                id=str(uuid4()),
                conversation_id=conv_id,
                role="user",
                content=content,
                reasoning_content=None,
                meta=None,
                created_at=now,
            )
            db.add(user_msg)
            target_user = user_msg
            history = msgs

        should_title = conv.title == "新对话" and not any(m.role == "assistant" for m in history)

        base_ts = target_user.created_at if target_user.created_at is not None else utcnow()
        assistant = Message(
            id=str(uuid4()),
            conversation_id=conv_id,
            role="assistant",
            content="",
            reasoning_content=None,
            meta=None,
            created_at=base_ts + timedelta(microseconds=1),
        )
        db.add(assistant)

        request_body = build_request_body(
            data.model,
            data.thinking,
            data.web_search,
            history + [target_user],
            title=should_title,
            timezone_name=settings.app_timezone,
        )
        await db.commit()
    except BaseException:
        release_lock(user.id)
        raise

    api_key = decrypt_key(user.api_key_encrypted, settings.master_key_bytes())
    return PreparedGeneration(
        user_id=user.id,
        conversation_id=conv_id,
        user_message_id=target_user.id,
        assistant_message_id=assistant.id,
        api_key=api_key,
        request_body=request_body,
        model=data.model,
        thinking=data.thinking,
        web_search=data.web_search,
        should_title=should_title,
        user_content=target_user.content,
    )


async def _finalize(
    sessionmaker,
    prepared: PreparedGeneration,
    *,
    reasoning: str,
    content: str,
    interrupted: bool,
    finish_reason: str | None,
    annotations: list[dict],
    server_tool_calls: list[dict],
    tool_events: list[dict],
    title: str | None,
) -> str | None:
    async with sessionmaker() as db:
        msg = await db.get(Message, prepared.assistant_message_id)
        if msg is None:
            return None
        conv = await db.get(Conversation, prepared.conversation_id)
        new_title: str | None = None
        deleted = False
        if reasoning == "" and content == "":
            await db.delete(msg)
            deleted = True
        else:
            msg.content = content
            msg.reasoning_content = reasoning or None
            msg.meta = {
                "model": prepared.model,
                "thinking_enabled": prepared.thinking,
                "web_search_enabled": prepared.web_search,
                "finish_reason": finish_reason,
                "interrupted": interrupted,
                "annotations": annotations or [],
                "server_tool_calls": server_tool_calls or [],
            }
        if conv is not None:
            conv.updated_at = utcnow()
            if prepared.should_title and conv.title == "新对话" and not deleted:
                candidate = (title or "").strip()[:100] or re.sub(r"\s+", " ", prepared.user_content).strip()[:20]
                if candidate:
                    conv.title = candidate
                    new_title = candidate
        await db.commit()
        return new_title


async def _finalize_shielded(coro):
    task = asyncio.create_task(coro)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await task
        raise


async def stream_generation(settings: Settings, prepared: PreparedGeneration, sessionmaker) -> AsyncIterator[bytes]:
    reasoning = ""
    content = ""
    finish_reason: str | None = None
    annotations: list[dict] = []
    server_tool_calls: list[dict] = []
    tool_events: list[dict] = []
    title: str | None = None
    error: tuple[str, str] | None = None
    finalized = False

    def finalize(interrupted_flag: bool):
        return _finalize(
            sessionmaker,
            prepared,
            reasoning=reasoning,
            content=content,
            interrupted=interrupted_flag,
            finish_reason=finish_reason,
            annotations=annotations,
            server_tool_calls=server_tool_calls,
            tool_events=tool_events,
            title=title,
        )

    try:
        yield encode_sse(
            {
                "type": "message_start",
                "user_message_id": prepared.user_message_id,
                "assistant_message_id": prepared.assistant_message_id,
            }
        )
        try:
            async for line in open_chat_stream(prepared.api_key, settings.deepseek_base_url, prepared.request_body):
                c = parse_upstream_line(line)
                if c is None or c.done:
                    continue
                if c.error_message is not None:
                    error = normalize_error(None, c.error_message)
                    break
                if c.reasoning:
                    reasoning += c.reasoning
                    yield encode_sse({"type": "reasoning_delta", "text": c.reasoning})
                if c.content:
                    content += c.content
                    yield encode_sse({"type": "content_delta", "text": c.content})
                if c.tool_event is not None:
                    tool_events.append(c.tool_event)
                    yield encode_sse({"type": "tool_event", "event": c.tool_event})
                if c.title:
                    title = c.title
                    yield encode_sse({"type": "title", "title": title})
                if c.finish_reason:
                    finish_reason = c.finish_reason
                if c.annotations is not None:
                    annotations = c.annotations
                if c.server_tool_calls is not None:
                    server_tool_calls = c.server_tool_calls
        except UpstreamStatusError as e:
            error = normalize_error(e.status, e.message)
        except httpx.HTTPError:
            error = normalize_error(None, "")

        if error is None and finish_reason is None:
            error = normalize_error(None, "")

        if error is not None:
            await _finalize_shielded(finalize(True))
            finalized = True
            yield encode_sse({"type": "error", "code": error[0], "message": error[1]})
            return

        new_title = await _finalize_shielded(finalize(False))
        finalized = True
        yield encode_sse(
            {
                "type": "done",
                "finish_reason": finish_reason,
                "interrupted": False,
                "annotations": annotations,
                "title": new_title,
                "message_id": prepared.assistant_message_id,
            }
        )
    finally:
        if not finalized:
            await _finalize_shielded(finalize(True))
        release_lock(prepared.user_id)
