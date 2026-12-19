import base64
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
