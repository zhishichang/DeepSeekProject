from uuid import uuid4

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy import case, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import utcnow
from app.deps import CurrentUser, DbSessionDep, SettingsDep
from app.models import Conversation, Message
from app.schemas import (
    ConversationItemsOut,
    ConversationOut,
    ConversationPatchIn,
    MessageItemsOut,
)

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


async def get_owned(db: AsyncSession, user_id: str, cid: str) -> Conversation:
    conv = await db.get(Conversation, cid)
    if conv is None or conv.user_id != user_id:
        raise HTTPException(status_code=404, detail="not_found")
    return conv


@router.get("", response_model=ConversationItemsOut)
async def list_conversations(user: CurrentUser, db: DbSessionDep):
    rows = await db.scalars(
        select(Conversation)
        .where(Conversation.user_id == user.id)
        .order_by(Conversation.updated_at.desc(), Conversation.id.desc())
    )
    return ConversationItemsOut(items=list(rows))


@router.post("", response_model=ConversationOut, status_code=201)
async def create_conversation(user: CurrentUser, db: DbSessionDep, settings: SettingsDep):
    count = await db.scalar(
        select(func.count()).select_from(Conversation).where(Conversation.user_id == user.id)
    )
    if count >= settings.max_conversations:
        raise HTTPException(status_code=400, detail="too_many_conversations")
    now = utcnow()
    conv = Conversation(
        id=str(uuid4()),
        user_id=user.id,
        title="新对话",
        created_at=now,
        updated_at=now,
    )
    db.add(conv)
    await db.commit()
    await db.refresh(conv)
    return conv


@router.patch("/{cid}", response_model=ConversationOut)
async def rename_conversation(cid: str, body: ConversationPatchIn, user: CurrentUser, db: DbSessionDep):
    conv = await get_owned(db, user.id, cid)
    title = body.title.strip()
    if not title or len(title) > 100:
        raise HTTPException(status_code=422, detail="invalid_title")
    conv.title = title
    await db.commit()
    await db.refresh(conv)
    return conv


@router.delete("/{cid}", status_code=204)
async def delete_conversation(cid: str, user: CurrentUser, db: DbSessionDep):
    conv = await get_owned(db, user.id, cid)
    await db.execute(delete(Message).where(Message.conversation_id == cid))
    await db.delete(conv)
    await db.commit()
    return Response(status_code=204)


@router.get("/{cid}/messages", response_model=MessageItemsOut)
async def list_messages(cid: str, user: CurrentUser, db: DbSessionDep):
    await get_owned(db, user.id, cid)
    rows = await db.scalars(
        select(Message)
        .where(Message.conversation_id == cid)
        .order_by(
            Message.created_at.asc(),
            case((Message.role == "user", 0), else_=1),
            Message.id.asc(),
        )
    )
    return MessageItemsOut(items=list(rows))
