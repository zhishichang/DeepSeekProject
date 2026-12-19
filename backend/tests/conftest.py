import base64
import json

import pytest
from fastapi.testclient import TestClient

TEST_MASTER_KEY = base64.b64encode(b"0123456789abcdef0123456789abcdef").decode()


@pytest.fixture
def app_settings(tmp_path):
    from app.config import Settings
    return Settings(
        database_url=f"sqlite+aiosqlite:///{tmp_path / 'test.db'}",
        app_master_key=TEST_MASTER_KEY,
        deepseek_base_url="http://deepseek.test",
    )


@pytest.fixture
def client(app_settings):
    from app.main import create_app
    with TestClient(create_app(app_settings)) as c:
        yield c


@pytest.fixture
def db_path(app_settings) -> str:
    return app_settings.database_url.removeprefix("sqlite+aiosqlite:///")


@pytest.fixture
async def db_session(app_settings):
    from app import models  # noqa: F401
    from app.db import Base, make_engine, make_sessionmaker

    engine = make_engine(app_settings.database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sessionmaker = make_sessionmaker(engine)
    async with sessionmaker() as session:
        yield session
    await engine.dispose()


@pytest.fixture
def fake_deepseek(monkeypatch):
    from types import SimpleNamespace

    fake = SimpleNamespace(
        balance_status=200,
        balance=[{"currency": "CNY", "total_balance": "110.00"}],
        calls=[],
        stream_lines=None,
        stream_status=200,
        stream_error_body="",
        last_body=None,
    )

    async def fake_fetch_balance(api_key, base_url):
        fake.calls.append(api_key)
        if fake.balance_status == 200:
            return 200, fake.balance
        return fake.balance_status, None

    monkeypatch.setattr("app.routers.session.fetch_balance", fake_fetch_balance)

    async def fake_open_chat_stream(api_key, base_url, body):
        from app.deepseek import UpstreamStatusError

        fake.last_body = body
        if fake.stream_status != 200:
            raise UpstreamStatusError(fake.stream_status, fake.stream_error_body)
        for line in fake.stream_lines or []:
            yield line

    monkeypatch.setattr("app.chat.service.open_chat_stream", fake_open_chat_stream)
    return fake


def parse_sse(text: str) -> list[dict]:
    events: list[dict] = []
    for block in text.split("\n\n"):
        for line in block.splitlines():
            if line.startswith("data: "):
                events.append(json.loads(line[len("data: "):]))
    return events
