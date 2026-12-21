import json

import pytest

from app.deepseek import UpstreamStatusError
from app.models import User
from app.security import hash_key
from tests.conftest import parse_sse
from tests.test_messages import chunk, login, ok_stream, post_msg, rows


async def _prepare(app_settings, key, cid, **payload):
    """Call prepare_generation with a detached User object (TestClient runs in another loop)."""
    from app.chat.service import prepare_generation
    from app.db import make_engine, make_sessionmaker
    from app.schemas import SendMessageIn

    engine = make_engine(app_settings.database_url)
    sm = make_sessionmaker(engine)
    try:
        async with sm() as db:
            user = await db.get(User, hash_key(key))
            user_copy = User(id=user.id, api_key_encrypted=user.api_key_encrypted)
            return await prepare_generation(db, user_copy, app_settings, cid, SendMessageIn(**payload))
    finally:
        await engine.dispose()


async def _seed(app_settings, key="sk-good-123456", cid="e" * 36, extra_cids=()):
    from app.db import Base, make_engine, make_sessionmaker, utcnow
    from app.models import Conversation
    from app.security import encrypt_key

    engine = make_engine(app_settings.database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sm = make_sessionmaker(engine)
    async with sm() as db:
        uid = hash_key(key)
        if await db.get(User, uid) is None:
            db.add(User(id=uid, api_key_encrypted=encrypt_key(key, app_settings.master_key_bytes()), created_at=utcnow(), last_seen_at=utcnow()))
            await db.flush()
        for c in (cid, *extra_cids):
            if await db.get(Conversation, c) is None:
                db.add(Conversation(id=c, user_id=uid, title="新对话", created_at=utcnow(), updated_at=utcnow()))
        await db.commit()
    await engine.dispose()


async def test_concurrency_409(app_settings):
    from app.chat.service import ServiceError, release_lock

    cid1, cid2 = "c" * 36, "d" * 36
    await _seed(app_settings, cid=cid1, extra_cids=(cid2,))
    uid = hash_key("sk-good-123456")

    first = await _prepare(app_settings, "sk-good-123456", cid1, content="one")
    assert first.user_id == uid

    with pytest.raises(ServiceError) as e1:
        await _prepare(app_settings, "sk-good-123456", cid1, content="two")
    assert e1.value.status == 409 and e1.value.detail == "generation_in_progress"
    assert e1.value.extra == {"conversation_id": cid1}

    with pytest.raises(ServiceError) as e2:
        await _prepare(app_settings, "sk-good-123456", cid2, content="three")
    assert e2.value.status == 409 and e2.value.extra == {"conversation_id": cid1}

    release_lock(uid)
    second = await _prepare(app_settings, "sk-good-123456", cid1, content="again")
    assert second.user_message_id != first.user_message_id
    release_lock(uid)


async def test_client_disconnect_saves_interrupted(client, fake_deepseek, app_settings, db_path):
    from app.chat.service import stream_generation
    from app.db import make_engine, make_sessionmaker

    cid = "e" * 36
    await _seed(app_settings, cid=cid)
    login(client)
    fake_deepseek.stream_lines = [chunk(delta={"content": "第一段"}), chunk(delta={"content": "第二段"}), "data: [DONE]"]
    prepared = await _prepare(app_settings, "sk-good-123456", cid, content="问题")

    engine = make_engine(app_settings.database_url)
    sm = make_sessionmaker(engine)
    agen = stream_generation(app_settings, prepared, sm)
    while True:
        ev = parse_sse((await anext(agen)).decode())[0]
        if ev["type"] == "content_delta":
            break
    await agen.aclose()
    await engine.dispose()

    row = rows(db_path, "select content, meta from messages where id=?", (prepared.assistant_message_id,))
    assert len(row) == 1
    assert row[0][0] == "第一段" and json.loads(row[0][1])["interrupted"] is True

    # regenerate replaces it
    fake_deepseek.stream_lines = ok_stream("full")
    r = post_msg(client, cid, regenerate=True)
    assert r.status_code == 200 and parse_sse(r.text)[-1]["type"] == "done"

    # next turn doesn't include the interrupted message
    fake_deepseek.stream_lines = ok_stream("next")
    post_msg(client, cid, content="下一轮")
    msgs = fake_deepseek.last_body["messages"]
    assert all(m["role"] != "assistant" or m["content"] == "full" for m in msgs)


async def test_disconnect_with_reasoning_only_kept_and_immediately_removed_deleted(client, fake_deepseek, app_settings, db_path):
    from app.chat.service import release_lock, stream_generation
    from app.db import make_engine, make_sessionmaker

    cid = "e" * 36
    await _seed(app_settings, cid=cid)
    login(client)
    engine = make_engine(app_settings.database_url)
    sm = make_sessionmaker(engine)

    # 1) reasoning only → kept as interrupted
    fake_deepseek.stream_lines = [chunk(delta={"reasoning_content": "只想了"}), "data: [DONE]"]
    p1 = await _prepare(app_settings, "sk-good-123456", cid, content="q1")
    agen = stream_generation(app_settings, p1, sm)
    while True:
        ev = parse_sse((await anext(agen)).decode())[0]
        if ev["type"] == "reasoning_delta":
            break
    await agen.aclose()
    row = rows(db_path, "select content, reasoning_content, meta from messages where id=?", (p1.assistant_message_id,))
    assert len(row) == 1 and row[0][0] == "" and row[0][1] == "只想了" and json.loads(row[0][2])["interrupted"] is True

    # 2) close right after message_start → placeholder deleted, lock released
    fake_deepseek.stream_lines = [chunk(delta={"content": "x"})]
    p2 = await _prepare(app_settings, "sk-good-123456", cid, content="q2")
    agen2 = stream_generation(app_settings, p2, sm)
    ev0 = parse_sse((await anext(agen2)).decode())[0]
    assert ev0["type"] == "message_start"
    await agen2.aclose()
    await engine.dispose()
    assert rows(db_path, "select count(*) from messages where id=?", (p2.assistant_message_id,))[0][0] == 0

    # lock released: can prepare again
    p3 = await _prepare(app_settings, "sk-good-123456", cid, content="q3")
    release_lock(hash_key("sk-good-123456"))
    assert p3.user_message_id


def test_upstream_status_error_carries_status_and_message():
    e = UpstreamStatusError(402, "Insufficient Balance")
    assert e.status == 402 and e.message == "Insufficient Balance"


async def test_two_users_can_generate_concurrently(app_settings):
    from app.chat.service import release_lock

    cid_a, cid_b = "a" * 36, "b" * 36
    await _seed(app_settings, key="sk-user-a-123456", cid=cid_a)
    await _seed(app_settings, key="sk-user-b-123456", cid=cid_b)
    first = await _prepare(app_settings, "sk-user-a-123456", cid_a, content="one")
    second = await _prepare(app_settings, "sk-user-b-123456", cid_b, content="two")
    assert first.user_id != second.user_id and second.user_message_id
    release_lock(hash_key("sk-user-a-123456"))
    release_lock(hash_key("sk-user-b-123456"))


async def test_concurrent_same_user_second_gets_409(app_settings):
    """真正并发调度：同一用户两个任务同时进入 prepare_generation，后到者必须立刻 409 而不是阻塞。"""
    import asyncio
    from app.chat.service import ServiceError, release_lock

    cid = "f" * 36
    await _seed(app_settings, cid=cid)
    results = await asyncio.wait_for(
        asyncio.gather(
            _prepare(app_settings, "sk-good-123456", cid, content="one"),
            _prepare(app_settings, "sk-good-123456", cid, content="two"),
            return_exceptions=True,
        ),
        timeout=2,
    )
    errors = [r for r in results if isinstance(r, Exception)]
    ok = [r for r in results if not isinstance(r, Exception)]
    assert len(ok) == 1 and len(errors) == 1
    assert isinstance(errors[0], ServiceError) and errors[0].status == 409
    assert errors[0].detail == "generation_in_progress" and errors[0].extra == {"conversation_id": cid}
    release_lock(hash_key("sk-good-123456"))
