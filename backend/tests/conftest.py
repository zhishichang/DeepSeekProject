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
