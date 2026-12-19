from datetime import timedelta
from app.db import utcnow
from app.models import User, BrowserSession, Conversation, Message


async def test_models_roundtrip_and_cascade(db_session):
    now = utcnow()
    u = User(id="u" * 64, api_key_encrypted=b"\x00\x01cipher", created_at=now, last_seen_at=now)
    db_session.add(u)
    await db_session.flush()
    db_session.add(BrowserSession(token_hash="t" * 64, user_id=u.id, expires_at=now + timedelta(days=30)))
    conv = Conversation(id="c" * 36, user_id=u.id, created_at=now, updated_at=now)
    db_session.add(conv)
    await db_session.flush()
    db_session.add(Message(id="m" * 36, conversation_id=conv.id, role="user", content="你好 😀", reasoning_content=None, meta=None, created_at=now))
    db_session.add(Message(id="n" * 36, conversation_id=conv.id, role="assistant", content="回答", reasoning_content="思考", meta={"interrupted": True}, created_at=now))
    await db_session.commit()
    # 默认标题、meta JSON、可空字段
    assert conv.title == "新对话"
    got = await db_session.get(Message, "n" * 36)
    assert got.meta["interrupted"] is True and got.reasoning_content == "思考"
    # 级联删除
    await db_session.delete(conv)
    await db_session.commit()
    from sqlalchemy import func, select
    assert (await db_session.scalar(select(func.count()).select_from(Message))) == 0
