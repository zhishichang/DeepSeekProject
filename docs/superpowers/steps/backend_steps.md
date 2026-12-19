# 后端实现步骤（细粒度 Step 清单）

> 来源：`docs/superpowers/plans/2026-12-18-deepseek-chat-webapp-backend.md`（Task B1–B9）。
> 执行规范：每一步是**一个可检查的动作**；按顺序执行；满足「完成标准」后再进入下一步。
> 规范：TDD（先写失败测试 → 实现 → 跑通）；每个 Task 结束提交一次 git。
> 路径均相对仓库根 `/Users/zsc/Desktop/2601B/DeepSeekProject`；命令默认在 `backend/` 下执行（除特别注明）。
> 设计文档：`docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md`。

---

## 前置检查（开始 B1 之前）

- [ ] **P1** 确认工具链：`uv --version`（≥ 0.5）、`docker --version`、`docker compose version`、`git status`。**完成标准**：均有输出。
- [ ] **P2** 确认端口：`lsof -iTCP:3307 -sTCP:LISTEN` 无输出（3307 未被占用；3306 已被本机其他 MySQL 占用，本计划开发库用 3307）。**完成标准**：3307 空闲。

---

# Task B1：后端骨架与本地开发环境

目标：uv 工程可运行、`GET /api/health` 通过测试、docker-compose MySQL 就绪、README 含本地启动步骤。

### B1-1 提交文档基线
- [x] （仓库根）`git add docs && git commit -m "docs: design spec and task lists"`。**完成标准**：提交成功（若 docs 无变更可跳过）。

### B1-2 初始化 uv 后端工程
- [x] （仓库根）`mkdir -p backend/app backend/tests`
- [x] `cd backend && uv init --bare --python 3.12 --name deepseek-chat-backend`
- [x] `uv add fastapi "uvicorn[standard]" sqlalchemy aiomysql pymysql alembic httpx cryptography pydantic-settings`
- [x] `uv add --dev pytest pytest-asyncio aiosqlite`
- [x] 在 `backend/pyproject.toml` 加：

```toml
[tool.pytest.ini_options]
asyncio_mode = "auto"
testpaths = ["tests"]
```

- [x] 创建空文件 `backend/app/__init__.py`、`backend/tests/__init__.py`。
- [x] **完成标准**：`uv run python -c "import fastapi, sqlalchemy, httpx, cryptography, pydantic_settings; print('ok')"` 输出 `ok`。

### B1-3 写健康检查失败测试与 conftest
- [x] 创建 `backend/tests/conftest.py`：

```python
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
```

- [x] 创建 `backend/tests/test_health.py`：

```python
def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json() == {"status": "ok"}
```

- [x] **完成标准**：两个文件已保存。

### B1-4 确认失败
- [x] 运行：`uv run pytest -q`。**完成标准**：失败，原因是 `app.config` 或 `app.main` 不存在。

### B1-5 实现 `app/config.py`
- [x] 创建 `backend/app/config.py`：`class Settings(BaseSettings)`，`model_config = SettingsConfigDict(env_file=".env", extra="ignore")`，字段与默认值：
  - `database_url: str = "mysql+aiomysql://root:root@127.0.0.1:3307/deepseek_chat"`
  - `app_master_key: str = ""`
  - `deepseek_base_url: str = "https://api.deepseek.com"`
  - `cookie_secure: bool = False`
  - `session_ttl_days: int = 30`
  - `max_conversations: int = 200`
  - `user_message_limit: int = 32768`
- [x] **完成标准**：文件已保存。

### B1-6 实现 `app/main.py`
- [x] 创建 `backend/app/main.py`：
  - `def create_app(settings: Settings | None = None) -> FastAPI`：`settings = settings or Settings()`；`lifespan`（`@asynccontextmanager`）中 `engine = create_async_engine(settings.database_url, ...)`（mysql 时 `pool_pre_ping=True, pool_recycle=3600`）、`sessionmaker = async_sessionmaker(engine, expire_on_commit=False)`；`app.state.settings = settings`、`app.state.engine = engine`、`app.state.sessionmaker = sessionmaker`；yield 后 `await engine.dispose()`；`app = FastAPI(lifespan=lifespan)`；
  - `@app.get("/api/health")` → `{"status": "ok"}`。
- [x] 运行：`uv run pytest -q`。**完成标准**：1 passed。

### B1-7 创建 docker-compose、.gitignore、.env.example、README
- [x] `docker-compose.yml`（仓库根）：

```yaml
services:
  mysql:
    image: mysql:8.0
    environment:
      MYSQL_ROOT_PASSWORD: root
      MYSQL_DATABASE: deepseek_chat
    ports: ["3307:3306"]
    command: --default-authentication-plugin=mysql_native_password --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci
```

- [x] `.gitignore`（仓库根）：`node_modules/`、`dist/`、`.venv/`、`__pycache__/`、`.env`、`*.pyc`、`.pytest_cache/`、`.coverage`。
- [x] `backend/.env.example`：
  ```
  DATABASE_URL=mysql+aiomysql://root:root@127.0.0.1:3307/deepseek_chat
  APP_MASTER_KEY=<base64 32字节>
  COOKIE_SECURE=false
  DEEPSEEK_BASE_URL=https://api.deepseek.com
  ```
  注释写明生成命令：`python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"`。
- [x] `README.md`（仓库根）写「本地开发」：`docker compose up -d mysql`；后端 `cp .env.example .env`（填 APP_MASTER_KEY）、`uv sync`、`uv run alembic upgrade head`、`uv run uvicorn app.main:app --reload --port 8000`；前端 `cd frontend && pnpm install && pnpm dev`。
- [x] **完成标准**：文件已保存；`docker compose up -d mysql && sleep 8 && docker compose ps` 显示 mysql 处于 running/healthy。

### B1-8 验证并提交
- [x] `uv run pytest -q` → 1 passed。
- [x] （仓库根）`git status` 检查无 `.env`/`.venv` 被跟踪；`git add -A && git commit -m "chore(backend): repo skeleton, config and health check"`。**完成标准**：提交成功。

---

# Task B2：安全原语（哈希、AES-GCM、令牌）

目标：`hash_key` / `encrypt_key` / `decrypt_key` / `new_token` 与 `Settings.master_key_bytes()`，全部有测试。

### B2-1 写失败测试
- [x] 创建 `backend/tests/test_security.py`：

```python
import base64, os, pytest
from app.security import hash_key, encrypt_key, decrypt_key, new_token

KEY = os.urandom(32)

def test_hash_key_is_sha256_hex():
    assert hash_key("sk-abc") == hash_key("sk-abc") and len(hash_key("sk-abc")) == 64 and hash_key("sk-abc") != hash_key("sk-abd")

def test_encrypt_roundtrip_and_random_nonce():
    a, b = encrypt_key("sk-abc", KEY), encrypt_key("sk-abc", KEY)
    assert a != b and decrypt_key(a, KEY) == "sk-abc" and b"sk-abc" not in a

def test_decrypt_wrong_key_or_tamper_fails():
    blob = encrypt_key("sk-abc", KEY)
    with pytest.raises(Exception): decrypt_key(blob, os.urandom(32))
    bad = bytearray(blob); bad[-1] ^= 1
    with pytest.raises(Exception): decrypt_key(bytes(bad), KEY)

def test_new_token_unique():
    assert new_token() != new_token() and len(new_token()) >= 40

def test_master_key_bytes_rejects_bad_length():
    from app.config import Settings
    s = Settings(app_master_key=base64.b64encode(b"short").decode())
    with pytest.raises(ValueError): s.master_key_bytes()
```

- [x] **完成标准**：文件已保存。

### B2-2 确认失败
- [x] `uv run pytest tests/test_security.py -q`。**完成标准**：`ModuleNotFoundError: No module named 'app.security'`。

### B2-3 给 `Settings` 加 `master_key_bytes`
- [x] 在 `backend/app/config.py` 的 `Settings` 中加方法：

```python
def master_key_bytes(self) -> bytes:
    raw = base64.b64decode(self.app_master_key)
    if len(raw) != 32:
        raise ValueError("APP_MASTER_KEY 必须是 32 字节的 base64")
    return raw
```

### B2-4 实现 `app/security.py`
- [x] 创建 `backend/app/security.py`：
  - `hash_key(s: str) -> str`：`hashlib.sha256(s.encode()).hexdigest()`；
  - `encrypt_key(plaintext: str, master_key: bytes) -> bytes`：`nonce = os.urandom(12)`；`ct = AESGCM(master_key).encrypt(nonce, plaintext.encode(), None)`；返回 `nonce + ct`（ct 含 16 字节 tag）；
  - `decrypt_key(blob: bytes, master_key: bytes) -> str`：`nonce, ct = blob[:12], blob[12:]`；`AESGCM(master_key).decrypt(nonce, ct, None).decode()`；
  - `new_token() -> str`：`secrets.token_urlsafe(32)`。
- [x] **完成标准**：`uv run pytest tests/test_security.py -q` → 5 passed。

### B2-5 提交
- [x] `git add backend && git commit -m "feat(backend): key hashing, AES-GCM encryption, session tokens"`。**完成标准**：提交成功。

---

# Task B3：数据模型、Alembic 迁移与测试库

目标：`User`、`BrowserSession`、`Conversation`、`Message` 四张表可建、可读写、级联删除；Alembic 初始迁移可升可降。

### B3-1 写失败测试
- [x] 创建 `backend/tests/test_models.py`：

```python
from datetime import timedelta
from app.db import utcnow
from app.models import User, BrowserSession, Conversation, Message

async def test_models_roundtrip_and_cascade(db_session):
    now = utcnow()
    u = User(id="u" * 64, api_key_encrypted=b"\x00\x01cipher", created_at=now, last_seen_at=now)
    db_session.add(u); await db_session.flush()
    db_session.add(BrowserSession(token_hash="t" * 64, user_id=u.id, expires_at=now + timedelta(days=30)))
    conv = Conversation(id="c" * 36, user_id=u.id, created_at=now, updated_at=now)
    db_session.add(conv); await db_session.flush()
    db_session.add(Message(id="m" * 36, conversation_id=conv.id, role="user", content="你好 😀", reasoning_content=None, meta=None, created_at=now))
    db_session.add(Message(id="n" * 36, conversation_id=conv.id, role="assistant", content="回答", reasoning_content="思考", meta={"interrupted": True}, created_at=now))
    await db_session.commit()
    # 默认标题、meta JSON、可空字段
    assert conv.title == "新对话"
    got = await db_session.get(Message, "n" * 36)
    assert got.meta["interrupted"] is True and got.reasoning_content == "思考"
    # 级联删除
    await db_session.delete(conv); await db_session.commit()
    from sqlalchemy import func, select
    assert (await db_session.scalar(select(func.count()).select_from(Message))) == 0
```

- [x] **完成标准**：文件已保存。

### B3-2 确认失败
- [x] `uv run pytest tests/test_models.py -q` → `app.db` 不存在。

### B3-3 实现 `app/db.py`
- [x] 创建 `backend/app/db.py`：
  - `utcnow() -> datetime`：`datetime.now(timezone.utc).replace(tzinfo=None)`；
  - `make_engine(url: str) -> AsyncEngine`：mysql 用 `pool_pre_ping=True, pool_recycle=3600`；sqlite 直接 `create_async_engine(url)`；
  - `make_sessionmaker(engine) -> async_sessionmaker[AsyncSession]`：`expire_on_commit=False`；
  - `class Base(DeclarativeBase): pass`。

### B3-4 实现 `app/models.py`
- [x] 创建 `backend/app/models.py`（SQLAlchemy 2 `Mapped`/`mapped_column`；MySQL 长文本用 `Text().with_variant(MEDIUMTEXT(), "mysql")`；时间默认 `default=utcnow`）：
  - `User`（表 `users`）：`id: Mapped[str]` PK `String(64)`；`api_key_encrypted: Mapped[bytes]` `LargeBinary`；`created_at`；`last_seen_at`；
  - `BrowserSession`（`browser_sessions`）：`token_hash: Mapped[str]` PK `String(64)`；`user_id: Mapped[str]` `ForeignKey("users.id", ondelete="CASCADE")`；`expires_at`；
  - `Conversation`（`conversations`）：`id: Mapped[str]` PK `String(36)`；`user_id` FK；`title: Mapped[str]` `String(255)` `default="新对话"`；`created_at`；`updated_at`；`__table_args__ = (Index("ix_conversations_user_updated", "user_id", "updated_at"),)`；
  - `Message`（`messages`）：`id: Mapped[str]` PK `String(36)`；`conversation_id` FK `ondelete="CASCADE"`；`role: Mapped[str]` `String(16)`；`content: Mapped[str]`；`reasoning_content: Mapped[str | None]` nullable；`meta: Mapped[dict | None]` `JSON` nullable；`created_at`；索引 `(conversation_id, created_at)`。
- [x] 修改 `backend/app/main.py` 的 lifespan：改用 `make_engine`/`make_sessionmaker`；若 `settings.database_url.startswith("sqlite")` 则在 lifespan 内 `async with engine.begin() as conn: await conn.run_sync(Base.metadata.create_all)`（用 `from app import models  # noqa: F401` 确保模型注册）。
- [x] **完成标准**：`uv run python -c "import app.models"` 无报错。

### B3-5 更新 conftest（`db_path`、`db_session`）
- [x] 在 `backend/tests/conftest.py` 增加：
  - `db_path(app_settings) -> str`：从 `app_settings.database_url` 去掉 `sqlite+aiosqlite:///` 前缀返回文件路径；
  - `db_session(app_settings)`（async fixture）：`engine = make_engine(app_settings.database_url)`；`async with engine.begin() as conn: await conn.run_sync(Base.metadata.create_all)`；`Session = make_sessionmaker(engine)`；`async with Session() as s: yield s`；结束时 `await engine.dispose()`。
  - 注意：测试中访问 sqlite 可用 stdlib `sqlite3.connect(db_path)` 做断言。
- [x] 运行：`uv run pytest tests/test_models.py -q`。**完成标准**：1 passed。

### B3-6 初始化 Alembic 并生成迁移
- [x] `uv run alembic init alembic`
- [x] 修改 `backend/alembic/env.py`：`from app.config import Settings`、`from app.db import Base`、`from app import models  # noqa`；`target_metadata = Base.metadata`；迁移 URL = `Settings().database_url.replace("+aiomysql", "+pymysql")`（填入 `config.set_main_option("sqlalchemy.url", url)`，去掉 ini 里的硬编码）。
- [x] `uv run alembic revision --autogenerate -m "initial schema"`，检查 `alembic/versions/*_initial_schema.py` 含 4 张表（`users`、`browser_sessions`、`conversations`、`messages`）与索引、级联外键、`MEDIUMTEXT`。
- [x] **完成标准**：生成迁移文件保存且无多余表。

### B3-7 验证 MySQL 迁移
- [x] （仓库根）`docker compose up -d mysql && sleep 8`
- [x] `cd backend && cp .env.example .env`（把 `APP_MASTER_KEY` 替换为生成的 32 字节 base64）。
- [x] `uv run alembic upgrade head`，然后 `uv run alembic downgrade base && uv run alembic upgrade head`。
- [x] （仓库根）`docker compose exec -T mysql mysql -uroot -proot deepseek_chat -e "SHOW TABLES"`。**完成标准**：列出 `alembic_version` + 4 张业务表。
- [x] `uv run pytest -q` → 全绿。

### B3-8 提交
- [x] `git add backend && git commit -m "feat(backend): models and initial migration"`。**完成标准**：提交成功（`.env` 不应被提交）。

---

# Task B4：DeepSeek 余额校验、登录会话 API（cookie）

目标：`POST /api/session` 校验 Key → 加密入库 → 下发 HttpOnly cookie；`GET/DELETE /api/session` 可用；错误码 400/502 正确。

### B4-1 写失败测试 `test_session.py`
- [x] 创建 `backend/tests/test_session.py`（`HINT`：用 `from app.security import hash_key`、stdlib `sqlite3` 查库、`import pytest`）：

```python
import sqlite3, pytest
from app.security import hash_key

def login(client, key="sk-good-123456"):
    return client.post("/api/session", json={"api_key": key})

def test_unauthenticated(client):
    r = client.get("/api/session"); assert r.json() == {"authenticated": False, "balance": None}

def test_login_sets_httponly_cookie_and_encrypts_key(client, fake_deepseek, db_path):
    r = login(client)
    assert r.status_code == 200 and r.json() == {"authenticated": True, "balance": [{"currency": "CNY", "total_balance": "110.00"}]}
    sc = r.headers["set-cookie"].lower()
    assert "uid=" in sc and "httponly" in sc and "samesite=lax" in sc and "max-age=2592000" in sc
    assert "sk-good-123456" not in r.text
    rows = sqlite3.connect(db_path).execute("select id, api_key_encrypted from users").fetchall()
    assert len(rows) == 1 and rows[0][0] == hash_key("sk-good-123456") and b"sk-good-123456" not in rows[0][1]

def test_invalid_key_400_and_upstream_down_502(client, fake_deepseek):
    fake_deepseek.balance_status = 401
    assert login(client, "sk-bad-123456").json() == {"detail": "invalid_key"}
    fake_deepseek.balance_status = 0
    r = login(client, "sk-any-123456"); assert r.status_code == 502 and r.json() == {"detail": "upstream_unavailable"}

def test_key_format_400(client, fake_deepseek):
    r = login(client, "short"); assert r.status_code == 400 and r.json() == {"detail": "invalid_key_format"}

def test_zero_balance_key_accepted(client, fake_deepseek):
    fake_deepseek.balance = [{"currency": "CNY", "total_balance": "0.00"}]
    assert login(client, "sk-zero-123456").status_code == 200

def test_same_key_two_browsers_share_user(app_settings, fake_deepseek, db_path):
    from fastapi.testclient import TestClient
    from app.main import create_app
    with TestClient(create_app(app_settings)) as c1, TestClient(create_app(app_settings)) as c2:
        # 注意：同一 sqlite 文件，两个 app 各自 engine
        assert login(c1).status_code == 200 and login(c2).status_code == 200
    rows = sqlite3.connect(db_path).execute("select count(*), count(distinct id) from users").fetchone()
    assert rows == (1, 1)
    assert sqlite3.connect(db_path).execute("select count(*) from browser_sessions").fetchone()[0] == 2

def test_get_session_and_logout(client, fake_deepseek):
    assert login(client).status_code == 200
    r = client.get("/api/session"); assert r.json()["authenticated"] is True and r.json()["balance"][0]["currency"] == "CNY"
    assert client.delete("/api/session").status_code == 204
    assert client.get("/api/session").json() == {"authenticated": False, "balance": None}

def test_get_session_when_balance_check_fails_keeps_login(client, fake_deepseek):
    assert login(client).status_code == 200
    fake_deepseek.balance_status = 401
    r = client.get("/api/session"); assert r.status_code == 200 and r.json() == {"authenticated": True, "balance": None}

def test_expired_cookie_is_unauthenticated(client, fake_deepseek, db_path):
    assert login(client).status_code == 200
    sqlite3.connect(db_path).execute("update browser_sessions set expires_at='2000-01-01 00:00:00.000000'").connection.commit()
    assert client.get("/api/session").json() == {"authenticated": False, "balance": None}
```

（`test_same_key_two_browsers_share_user` 如遇 sqlite 写锁，可将两个 app 共享同一 engine 或串行登录；目标是断言 users=1、browser_sessions=2。）

### B4-2 更新 `conftest.py`：`fake_deepseek`
- [x] 在 `backend/tests/conftest.py` 添加：

```python
from types import SimpleNamespace

@pytest.fixture
def fake_deepseek(monkeypatch):
    fake = SimpleNamespace(
        balance_status=200,
        balance=[{"currency": "CNY", "total_balance": "110.00"}],
        calls=[],
    )
    def fake_fetch_balance(api_key, base_url):
        fake.calls.append(api_key)
        if fake.balance_status == 200:
            return 200, fake.balance
        return fake.balance_status, None
    monkeypatch.setattr("app.routers.session.fetch_balance", fake_fetch_balance)
    return fake
```

- [x] **完成标准**：conftest 语法正确，`uv run pytest -q` 收集不报错（除新测试外旧测试仍绿）。

### B4-3 确认失败
- [x] `uv run pytest tests/test_session.py -q`。**完成标准**：失败（`app.routers.session` 不存在，或路由 404）。

### B4-4 实现 `deepseek.fetch_balance`
- [x] 创建 `backend/app/deepseek.py`：
  - `BalanceInfo = TypedDict("BalanceInfo", {"currency": str, "total_balance": str})`；
  - `async def fetch_balance(api_key: str, base_url: str) -> tuple[int, list[BalanceInfo] | None]`：`async with httpx.AsyncClient(timeout=20) as c:` `resp = await c.get(f"{base_url}/user/balance", headers={"Authorization": f"Bearer {api_key}"})`；`resp.status_code != 200` → `return resp.status_code, None`；否则取 `resp.json().get("balance_infos") or []` 映射为 `[{"currency": b.get("currency","CNY"), "total_balance": b.get("total_balance","0.00")} for b in infos]` 返回 `(200, list)`；`except httpx.HTTPError: return 0, None`。

### B4-5 实现 `app/schemas.py`
- [x] 创建 `backend/app/schemas.py`：
  - `SessionStartIn(BaseModel)`: `api_key: str`；
  - `BalanceOut(BaseModel)`: `currency: str`、`total_balance: str`；
  - `SessionOut(BaseModel)`: `authenticated: bool`、`balance: list[BalanceOut] | None`；
  - `DetailOut(BaseModel)`: `detail: str`。

### B4-6 实现 `app/deps.py`
- [x] 创建 `backend/app/deps.py`：
  - `COOKIE_NAME = "uid"`；
  - `get_settings(request: Request) -> Settings`：`return request.app.state.settings`；
  - `async def get_db(request: Request) -> AsyncIterator[AsyncSession]`：`async with request.app.state.sessionmaker() as s: yield s`；
  - 类型别名：`DbSessionDep = Annotated[AsyncSession, Depends(get_db)]`、`SettingsDep = Annotated[Settings, Depends(get_settings)]`；
  - `async def get_optional_user(request: Request, db: DbSessionDep) -> User | None`：读 `request.cookies.get(COOKIE_NAME)`；无则 None；查 `BrowserSession`（`token_hash == hash_key(token)` 且 `expires_at > utcnow()`，且 user 存在）→ 返回 User，否则 None；
  - `async def require_user(user: Annotated[User | None, Depends(get_optional_user)]) -> User`：None → `raise HTTPException(401, "not_authenticated")`；否则返回 user；
  - `CurrentUser = Annotated[User, Depends(require_user)]`；
  - `set_uid_cookie(response: Response, token: str, settings: Settings)`：`response.set_cookie(COOKIE_NAME, token, max_age=settings.session_ttl_days * 86400, httponly=True, samesite="lax", secure=settings.cookie_secure, path="/")`；
  - `clear_uid_cookie(response: Response)`：`response.delete_cookie(COOKIE_NAME, path="/")`。

### B4-7 实现 `app/routers/session.py`
- [x] 创建 `backend/app/routers/__init__.py`（空）与 `backend/app/routers/session.py`，`router = APIRouter(prefix="/api/session", tags=["session"])`：
  - `GET ""`（完整路径 `/api/session`）：`user = await get_optional_user(request, db)`；None → `SessionOut(authenticated=False, balance=None)`；有 → `api_key = decrypt_key(user.api_key_encrypted, settings.master_key_bytes())`；`status, bal = await fetch_balance(api_key, settings.deepseek_base_url)`；`SessionOut(authenticated=True, balance=bal if status == 200 else None)`；
  - `POST ""`：`key = body.api_key.strip()`；`if len(key) < 8 or len(key) > 512: raise HTTPException(400, "invalid_key_format")`；`status, bal = await fetch_balance(key, settings.deepseek_base_url)`；`status == 401` → `HTTPException(400, "invalid_key")`；`status != 200` → `HTTPException(502, "upstream_unavailable")`；`uid = hash_key(key)`；`user = await db.get(User, uid)`；不存在 → `User(id=uid, api_key_encrypted=encrypt_key(key, settings.master_key_bytes()), created_at=now, last_seen_at=now)` `db.add`；存在 → `user.last_seen_at = now`；`token = new_token()`；`db.add(BrowserSession(token_hash=hash_key(token), user_id=uid, expires_at=now + timedelta(days=settings.session_ttl_days)))`；`await db.commit()`；`set_uid_cookie(response, token, settings)`；返回 `SessionOut(authenticated=True, balance=bal)`（使用 `response: Response` 参数）；
  - `DELETE ""`：读 cookie → 非空则 `DELETE FROM browser_sessions WHERE token_hash = ...`；`await db.commit()`；`clear_uid_cookie(response)`；`return Response(status_code=204)`。
  - 注意：`POST` 返回的 JSON 中绝不包含 Key；不要打印 Key 到日志。
- [x] 修改 `backend/app/main.py`：`app.include_router(session_router)`。
- [x] **完成标准**：`uv run pytest tests/test_session.py -q` 全部通过。

### B4-8 回归并提交
- [x] `uv run pytest -q` → 全部通过。
- [x] `git add backend && git commit -m "feat(backend): API key login session with encrypted key storage"`。**完成标准**：提交成功。

---

# Task B5：会话 CRUD 与归属校验

目标：会话列表/新建/重命名/删除/读消息可用；越权一律 404；上限 200。

### B5-1 写失败测试
- [x] 创建 `backend/tests/test_conversations.py`：helper `login(client, key)`（`POST /api/session`）；覆盖：
  1. `test_create_list_order`：登录后 `POST /api/conversations` → 201，body 含 `id/title=="新对话"/created_at/updated_at`；再建一个；`GET /api/conversations` → `{"items":[...]}` 两个，后建的在前；
  2. `test_rename`：`PATCH /api/conversations/{id}` `{"title":"  新标题 "}` → 200 且 `title=="新标题"`；空标题 → 422 `{"detail":"invalid_title"}`；101 字符 → 422；不存在 id → 404 `{"detail":"not_found"}`；
  3. `test_get_messages_order`：用 sqlite3 直接插入 user、assistant 两条消息（`created_at` 递增）→ `GET /api/conversations/{id}/messages` → `{"items":[user, assistant]}`，字段含 `id/role/content/reasoning_content/meta/created_at`；
  4. `test_ownership_404`：用第二个 `TestClient` 登录另一个 Key（`sk-user-b-123456`），对 A 的会话 `GET messages` / `PATCH` / `DELETE` 均 404 `not_found`；
  5. `test_unauthenticated_401`：未登录请求上述接口 → 401 `{"detail":"not_authenticated"}`；
  6. `test_delete_cascades`：删除会话 → 204；sqlite 中该会话消息数为 0；
  7. `test_max_conversations`：sqlite 直接插入 200 个会话 → `POST /api/conversations` → 400 `{"detail":"too_many_conversations"}`。
- [x] **完成标准**：文件已保存。

### B5-2 确认失败
- [x] `uv run pytest tests/test_conversations.py -q` → 404 / 校验失败。

### B5-3 补 schemas
- [x] 在 `backend/app/schemas.py` 追加：
  - `ConversationOut(BaseModel)`：`model_config = ConfigDict(from_attributes=True)`；`id: str; title: str; created_at: datetime; updated_at: datetime`；
  - `ConversationPatchIn(BaseModel)`：`title: str`；
  - `MessageOut(BaseModel)`：`model_config = ConfigDict(from_attributes=True)`；`id: str; role: str; content: str; reasoning_content: str | None; meta: dict | None; created_at: datetime`；
  - `ConversationItemsOut(BaseModel)`：`items: list[ConversationOut]`；
  - `MessageItemsOut(BaseModel)`：`items: list[MessageOut]`。

### B5-4 实现 `app/routers/conversations.py`
- [x] 创建 `backend/app/routers/conversations.py`，`router = APIRouter(prefix="/api/conversations", tags=["conversations"])`：
  - helper `async def get_owned(db: AsyncSession, user_id: str, cid: str) -> Conversation`：`conv = await db.get(Conversation, cid)`；`if conv is None or conv.user_id != user_id: raise HTTPException(404, "not_found")`；返回 conv；
  - `GET ""` → `select(Conversation).where(Conversation.user_id == user.id).order_by(Conversation.updated_at.desc(), Conversation.id.desc())` → `ConversationItemsOut(items=...)`；
  - `POST ""`（status_code=201）→ `count = await db.scalar(select(func.count()).select_from(Conversation).where(Conversation.user_id == user.id))`；`count >= settings.max_conversations` → `HTTPException(400, "too_many_conversations")`；`now = utcnow()`；`conv = Conversation(id=str(uuid4()), user_id=user.id, title="新对话", created_at=now, updated_at=now)`；`db.add(conv); await db.commit(); await db.refresh(conv)`；返回 `conv`；
  - `PATCH "/{cid}"`：`conv = await get_owned(...)`；`title = body.title.strip()`；`if not title or len(title) > 100: raise HTTPException(422, "invalid_title")`；`conv.title = title`；`conv.updated_at = utcnow()`；commit；返回 `conv`（注意：重命名本身是否应改 `updated_at`？**不改**——仅内容变化影响排序；实现为不改或改均可，测试不依赖，但请保持一致：本步骤约定**不改** `updated_at`）；
  - `DELETE "/{cid}"`（status_code=204）：`conv = await get_owned(...)`；`await db.execute(delete(Message).where(Message.conversation_id == cid))`；`await db.delete(conv); await db.commit()`；返回 `Response(status_code=204)`；
  - `GET "/{cid}/messages"`：`await get_owned(...)`；`select(Message).where(...).order_by(Message.created_at.asc(), Message.id.asc())` → `MessageItemsOut(items=...)`。
- [x] 修改 `backend/app/main.py` 挂载 `conversations_router`。
- [x] **完成标准**：`uv run pytest tests/test_conversations.py -q` 全部通过。

### B5-5 回归并提交
- [x] `uv run pytest -q` → 全绿。
- [x] `git add backend && git commit -m "feat(backend): conversation CRUD with ownership checks"`。

---

# Task B6：上游请求体与上下文规则

目标：纯函数 `validate_send` / `build_request_body` / `build_upstream_messages`，把思考/联网/标题/历史规则的决策钉死。

### B6-1 写失败测试
- [x] 创建 `backend/tests/test_context.py`（用 `Message(...)` 构造内存对象，不落库）：覆盖以下断言：
  1. `build_request_body(model="deepseek-flash", thinking=False, web_search=False, messages=[], title=False)` → `body["thinking"] == {"type": "disabled"}` 且 `"reasoning_effort" not in body`、`"tools" not in body`、`"title" not in body`、`body["stream"] is True`、`body["model"] == "deepseek-flash"`；
  2. `thinking=True` → `body["thinking"] == {"type": "enabled"}` 且 `body["reasoning_effort"] == "high"`；
  3. `web_search=True, model="deepseek-flash"` → `body["tools"] == WEB_TOOLS`；`title=True` → `body["title"] == {"enabled": True}`；
  4. `validate_send("deepseek-reasoner", False) == "invalid_model"`；`validate_send("deepseek-chat", False) == "invalid_model"`；`validate_send("deepseek-v4-pro", True) == "web_search_unsupported"`；`validate_send("deepseek-flash", True) is None`；`validate_send("deepseek-v4-pro", False) is None`；
  5. 历史上下文：`u1(user "q1")`、`a1(assistant "ans1", reasoning_content="think1", meta={"server_tool_calls":[{"index":0,"calls":[]}]})`、`u2(user "q2")`：
     - `with_tools=True` → `messages[0] == {"role":"user","content":"q1"}`；`messages[1]` 含 `"reasoning_content":"think1"` 且 `"server_tool_calls"` 原样；
     - `with_tools=False` → `messages[1] == {"role":"assistant","content":"ans1"}`（两键均无）；assistant 的 `reasoning_content=None` 时 `with_tools=True` 输出 `""`；
  6. 跳过规则：`meta={"interrupted": True}` 的 assistant 被跳过；`content == ""` 的 assistant 被跳过；因此造成相邻两条 user → 合并为一条 `{"role":"user","content":"q1\n\nq2"}`；
  7. `build_request_body` 的 `messages` 来自 `build_upstream_messages(messages, with_tools=web_search)`：`web_search=True` 时上游 messages 带 reasoning，`False` 时不带。
- [x] **完成标准**：文件已保存。

### B6-2 确认失败
- [x] `uv run pytest tests/test_context.py -q` → `app.chat` 不存在。

### B6-3 实现 `app/chat/context.py`
- [x] 创建 `backend/app/chat/__init__.py`（空）与 `backend/app/chat/context.py`：
  - 常量：`ALLOWED_MODELS = ("deepseek-flash", "deepseek-v4-pro")`、`DEFAULT_MODEL = "deepseek-flash"`、`WEB_TOOLS = [{"type": "deepseek_web_search"}, {"type": "deepseek_read_url"}]`；
  - `validate_send(model: str, web_search: bool) -> str | None`；
  - `build_upstream_messages(messages: list[Message], *, with_tools: bool) -> list[dict]`：
    - 按顺序遍历；assistant 且 `(meta or {}).get("interrupted") is True` 或 `content == ""` → 跳过；
    - user：若上一条输出也是 `role=="user"` → 上一条 `content += "\n\n" + m.content`；否则 append `{"role":"user","content":m.content}`；
    - assistant：`d = {"role":"assistant","content": m.content}`；`with_tools` 时 `d["reasoning_content"] = m.reasoning_content or ""`，且 `meta.get("server_tool_calls")` 非空时 `d["server_tool_calls"] = meta["server_tool_calls"]`（原样）；append；
  - `build_request_body(model, thinking, web_search, messages, *, title) -> dict`：组装 `model/stream/messages/thinking`（开→enabled+reasoning_effort="high"，关→disabled）；`web_search` 时加 `tools: WEB_TOOLS`；`title` 时加 `title: {"enabled": True}`。
- [x] **完成标准**：`uv run pytest tests/test_context.py -q` → 全绿。

### B6-4 提交
- [x] `git add backend && git commit -m "feat(backend): upstream request body and context builder"`。

---

# Task B7：上游流解析与错误归一化

目标：`parse_upstream_line`、`encode_sse`、`normalize_error` 正确，覆盖思考/正文/标题/工具事件/引用/结束/错误。

### B7-1 写失败测试
- [x] 创建 `backend/tests/test_parser.py`：
  - `parse_upstream_line('data: {"choices":[{"delta":{"reasoning_content":"思"}}]}')` → `reasoning == "思"`，其余字段为 None；
  - `data: {"choices":[{"delta":{"content":"你好"}}]}` → `content == "你好"`；
  - `data: {"choices":[{"delta":{"content":""}}]}` 与空行、`: keepalive`、`event: message` → 返回 None 或空 chunk（按接口：parse 返回 chunk 但 content 为 None 或返回 None 均可；测试断言 `chunk is None or chunk.content is None`）；
  - `data: [DONE]` → `chunk.done is True`；
  - `data: {"choices":[{"delta":{},"server_tool_event":{"type":"call_started","step":0,"call":0,"action":{"type":"search","queries":["q"]}}}]}` → `tool_event["type"] == "call_started"`；
  - 最后 chunk：`data: {"choices":[{"delta":{"title":"T","annotations":[{"type":"url_citation","url_citation":{"url":"https://e.com","title":"E","start_index":0,"end_index":1}}],"server_tool_calls":[{"index":0,"calls":[]}]},"finish_reason":"stop"}]}` → `title=="T"`、`annotations` 长度 1、`server_tool_calls` 长度 1、`finish_reason=="stop"`；
  - chunk 级错误：`data: {"error":{"message":"The model failed to generate a complete response.","type":"api_error"},"choices":[]}` → `error_message` 非空；
  - 非 JSON 行 `data: not-json` → None；
  - `encode_sse({"type":"content_delta","text":"你好"}) == 'data: {"type": "content_delta", "text": "你好"}\n\n'.encode("utf-8")`；
  - `normalize_error` 参数化：`(401,"")→("invalid_key","API Key 无效，请重新填写")`；`(402,"")→("insufficient_balance","账户余额不足，请前往 DeepSeek 平台充值")`；`(429,"")→("rate_limited","请求过于频繁，请稍后再试")`；`(400,"This model's maximum context length is 1048576 tokens")→("context_length","对话太长，请新建会话")`；`(400,"Content Exists Risk")→("upstream_error","模型服务暂时不可用，请稍后再试")`；`(500,"")→upstream_error`；`(None,"...")→upstream_error`。
- [x] **完成标准**：文件已保存。

### B7-2 确认失败
- [x] `uv run pytest tests/test_parser.py -q` → `app.chat.parser` 不存在。

### B7-3 实现 `app/chat/parser.py`
- [x] 创建 `backend/app/chat/parser.py`：
  - `@dataclass class UpstreamChunk`：`reasoning: str | None = None`、`content: str | None = None`、`title: str | None = None`、`finish_reason: str | None = None`、`annotations: list[dict] | None = None`、`server_tool_calls: list[dict] | None = None`、`tool_event: dict | None = None`、`error_message: str | None = None`、`done: bool = False`；
  - `parse_upstream_line(line: str) -> UpstreamChunk | None`：
    - `line = line.strip()`；`if not line or line.startswith(":") or line.startswith("event:"): return None`；
    - 去 `data:` 前缀（`if line.startswith("data:"): line = line[5:].strip()`）；空 → None；`line == "[DONE]"` → `return UpstreamChunk(done=True)`；
    - `try: data = json.loads(line) except ValueError: return None`；
    - `err = data.get("error")`；若 `err`：`msg = err.get("message", "") if isinstance(err, dict) else str(err)`；返回 `UpstreamChunk(error_message=msg)`；
    - `choices = data.get("choices") or []`；若空 → None；
    - `ch = choices[0]`（dict）；`delta = ch.get("delta") or {}`；
    - 构造 `UpstreamChunk`：`reasoning = delta.get("reasoning_content") or None`；`content = delta.get("content") or None`；`title = delta.get("title") or None`；`annotations = delta.get("annotations")`；`server_tool_calls = delta.get("server_tool_calls")`；`finish_reason = ch.get("finish_reason")`；`tool_event = ch.get("server_tool_event")`；如果所有字段都无值且无 finish_reason → 返回 chunk（全 None）或 None 均可（测试已兼容）。
  - `encode_sse(event: dict) -> bytes`：`f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")`；
  - `normalize_error(status: int | None, message: str) -> tuple[str, str]`：按上面的映射表实现（400 判断：`lower = (message or "").lower()`，任一关键词 `"context length"`、`"context_length"`、`"maximum context"`、`"too long"` 命中 → context_length）。
- [x] **完成标准**：`uv run pytest tests/test_parser.py -q` 全绿。

### B7-4 提交
- [x] `git add backend && git commit -m "feat(backend): upstream chunk parser and SSE encoding"`。

---

# Task B8：流式对话服务层（发送 / 重新生成 / 停止 / 并发 / 落库）

目标：`POST /api/conversations/{id}/messages` 全流程可用——校验、并发锁、占位消息、SSE 事件、上游错误映射、重新生成、客户端断开落库「已中断」、标题生成与兜底。

### B8-1 补 `SendMessageIn` schema
- [x] 在 `backend/app/schemas.py` 追加：`SendMessageIn(BaseModel)`：`content: str | None = None`、`model: str = "deepseek-flash"`、`thinking: bool = False`、`web_search: bool = False`、`regenerate: bool = False`。

### B8-2 扩展 `app/deepseek.py`：`open_chat_stream`
- [x] 在 `backend/app/deepseek.py` 追加：
  - `class UpstreamStatusError(Exception)`：`__init__(self, status: int, message: str)` 保存 `self.status`、`self.message`；
  - `async def open_chat_stream(api_key: str, base_url: str, body: dict) -> AsyncIterator[str]`（async generator）：
    ```
    async with httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=None, write=30.0, pool=10.0)) as c:
        async with c.stream("POST", f"{base_url}/chat/completions", json=body,
                            headers={"Authorization": f"Bearer {api_key}"}) as resp:
            if resp.status_code != 200:
                raw = await resp.aread()
                msg = raw.decode("utf-8", "replace")[:500]
                try:
                    data = json.loads(raw); msg = data["error"]["message"]
                except Exception: pass
                raise UpstreamStatusError(resp.status_code, msg)
            async for line in resp.aiter_lines():
                yield line
    ```
- [x] **完成标准**：`uv run python -c "import app.deepseek"` 无报错。

### B8-3 扩展 `fake_deepseek` 与 SSE 解析 helper
- [x] 在 `backend/tests/conftest.py` 扩展 `fake_deepseek`：新增 `stream_lines: list[str] | None = None`、`stream_status: int = 200`、`stream_error_body: str = ""`、`last_body: dict | None = None`；monkeypatch `app.chat.service.open_chat_stream` 为一个 async generator factory：
  - 记录 `fake.last_body = body`；
  - 若 `fake.stream_status != 200`：`raise UpstreamStatusError(fake.stream_status, fake.stream_error_body)`；
  - 否则 `for line in fake.stream_lines or []: yield line`。
  （用 `monkeypatch.setattr("app.chat.service.open_chat_stream", fake_open)`；若 `app.chat.service` 尚未导入会在 B8-6 之后生效——测试先失败是预期的。）
- [x] 在 `conftest.py` 加 helper `parse_sse(text: str) -> list[dict]`：按 `"\n\n"` 切块，取以 `data: ` 开头的行 `json.loads`；供测试断言事件序列。

### B8-4 写失败测试 `test_messages.py` / `test_service.py`
- [x] 创建 `backend/tests/test_messages.py`，helper：`login(client)`、`new_conv(client)`（`POST /api/conversations` 取 id）、`chunk(delta=None, finish=None, tool_event=None, error=None, **extra)` 返回 `'data: ' + json.dumps(...)`，以及 `final_chunk(...)`；
- [x] 写 `test_send_streams_events_persists_and_titles`：

```python
def test_send_streams_events_persists_and_titles(client, fake_deepseek, db_path):
    login(client)
    cid = new_conv(client)
    ann = {"type": "url_citation", "url_citation": {"url": "https://e.com", "title": "E", "start_index": 0, "end_index": 1}}
    fake_deepseek.stream_lines = [
        chunk(delta={"reasoning_content": "思"}),
        chunk(tool_event={"type": "call_started", "step": 0, "call": 0, "action": {"type": "search", "queries": ["q"]}}),
        chunk(delta={"content": "你"}),
        chunk(delta={"content": "好"}),
        chunk(delta={"title": "打个招呼", "annotations": [ann]}, finish="stop"),
        "data: [DONE]",
    ]
    r = client.post(f"/api/conversations/{cid}/messages", json={"content": "你好", "model": "deepseek-flash", "thinking": False, "web_search": False})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    events = parse_sse(r.text)
    assert [e["type"] for e in events] == ["message_start", "reasoning_delta", "tool_event", "content_delta", "content_delta", "done"]
    done = events[-1]
    assert done["finish_reason"] == "stop" and done["interrupted"] is False
    # sqlite 校验
    row = sqlite3.connect(db_path).execute("select content, reasoning_content, meta from messages where role='assistant'").fetchone()
    assert row[0] == "你好" and row[1] == "思" and json.loads(row[2])["model"] == "deepseek-flash"
    assert sqlite3.connect(db_path).execute("select title from conversations where id=?", (cid,)).fetchone()[0] == "打个招呼"
    # 锁已释放：再发一条 200
    fake_deepseek.stream_lines = [chunk(delta={"content": "ok"}, finish="stop"), "data: [DONE]"]
    assert client.post(f"/api/conversations/{cid}/messages", json={"content": "再来", "model": "deepseek-flash"}).status_code == 200
```

（注：上例中 `title` 事件可能由 `delta.title` 产生；断言事件列表按实际实现——`title` 事件在 `done` 之前：若实现把 `title` 作为单独事件转发，事件序列应为 `[..., "title", "done"]`；测试按实现约定二选一但必须固定。**约定**：当 chunk 带 `delta.title` 时先发 `title` 事件再在结束时发 `done`；上面 `chunk(delta={"title":...}, finish="stop")` 同时携带 title 与 finish_reason，因此序列含 `"title"` → 断言写为 `["message_start","reasoning_delta","tool_event","content_delta","content_delta","title","done"]`。）

- [x] 在 `test_messages.py` 补充以下 13 个用例（每个一个测试函数，名称按本列表）：
  1. `test_thinking_flag_maps_to_body`：`thinking=False` → `fake.last_body["thinking"] == {"type":"disabled"}` 且无 `reasoning_effort`；`thinking=True` → `"enabled"` + `"high"`；`fake.last_body["stream"] is True`；`messages` 中仅有一条 `role=="system"` 消息（内容匹配 `当前日期：\d{4}-\d{2}-\d{2}`）；
  2. `test_title_fallback_first_20_chars`：首条消息最后 chunk 无 title → 会话 title == 用户内容（空白折叠）前 20 字符；再次发消息时 `fake.last_body` 无 `"title"` 键；
  3. `test_history_context_plain_vs_tools`：sqlite 预置会话含 user + assistant（`reasoning_content` 与 `meta.server_tool_calls`）→ `web_search=False` 时请求 `messages[1]` 无 `reasoning_content`/`server_tool_calls` 且无 `tools`；`web_search=True` 时两者都在且 `tools` 正确；`web_search=True, model="deepseek-v4-pro"` → 422 `web_search_unsupported` 且未调上游；
  4. `test_validation`：空 content → 422 `content_required`；32769 字符 → 422 `too_long`；32768 → 200；`model="deepseek-reasoner"` → 422 `invalid_model`；
  5. `test_upstream_errors_map`（参数化）：`stream_status` 401 → error `invalid_key`；402 → `insufficient_balance`；429 → `rate_limited`；400 + `stream_error_body="This model's maximum context length is 1048576 tokens"` → `context_length`；500 → `upstream_error`。每种：SSE 有 `error` 无 `done`；user 消息在、无 assistant 行；锁已释放；
  6. `test_midstream_error_chunk_keeps_partial_interrupted`：先 reasoning_delta，再 `{"error":{"message":"The model failed..."},"choices":[]}` → assistant 行保留且 `meta.interrupted is True`，最后事件 `error upstream_error`；
  7. `test_empty_stream_deletes_placeholder`：只有 `[DONE]` → 无 assistant 行，`error upstream_error`，锁释放；
  8. `test_regenerate_replaces_last_assistant`：已有 user+assistant(answer1)；`regenerate=True, content="ignored"` → 新 assistant id ≠ 旧 id、user 行仍 1 条、SSE 无新 user 消息；GET messages 返回 2 条且 assistant 为新内容；
  9. `test_regenerate_after_failed_attempt_last_is_user`：只有 user 消息 → `regenerate=True` 成功生成 assistant；
  10. `test_regenerate_empty_conversation_400`：空会话 → 400 `nothing_to_regenerate`；
  11. `test_concurrency_409`：直接调用 `prepare_generation`（先成功准备一次不 stream → 锁被持有）→ 第二次对同会话/另一会话抛 `ServiceError` 且 `status==409`、`detail=="generation_in_progress"`、`extra["conversation_id"]` 为第一个会话；调用 `release_lock(user_id)` 后可再准备（注意测试用新 session 做 DB 操作）；
  12. `test_client_disconnect_saves_interrupted`：直接调 `stream_generation(settings, prepared, sessionmaker)`（`agen = stream_generation(...)`），用 `anext(agen)` 取到 `content_delta` 后 `await agen.aclose()` → DB assistant 行 `meta.interrupted is True` 且 content 为已产出部分；随后 `POST regenerate=True` 成功；再发下一轮，`fake.last_body["messages"]` 不含该中断 assistant；
  13. `test_disconnect_with_reasoning_only_kept_and_immediately_removed_deleted`：1) 只产出 reasoning 后 `aclose()` → assistant 保留（content 空、reasoning 非空、interrupted）；2) `message_start` 后立即 `aclose()` → 无 assistant 行、锁已释放；
  14. `test_other_user_404_and_unauthenticated_401`。

- [x] **完成标准**：测试文件已保存。

### B8-5 确认失败
- [x] `uv run pytest tests/test_messages.py -q` → 失败（路由/服务不存在）。

### B8-6 实现 `app/chat/service.py`
- [x] 创建 `backend/app/chat/service.py`，按以下签名与规则实现：
  - `class ServiceError(Exception)`：`def __init__(self, status: int, detail: str, extra: dict | None = None)`；
  - `@dataclass class PreparedGeneration`：`conversation_id: str`、`user_message_id: str`、`assistant_message_id: str`、`api_key: str`、`request_body: dict`、`model: str`、`thinking: bool`、`web_search: bool`、`should_title: bool`、`user_content: str`；
  - 模块级 `_locks: dict[str, asyncio.Lock] = {}`、`_lock_owner: dict[str, str] = {}`；
  - `release_lock(user_id: str) -> None`：若锁存在且 `locked()` 则 `release()`；`_lock_owner.pop(user_id, None)`；
  - `async def prepare_generation(db: AsyncSession, user: User, settings: Settings, conv_id: str, data: SendMessageIn) -> PreparedGeneration`：
    1. `conv = await db.get(Conversation, conv_id)`；`conv is None or conv.user_id != user.id` → `raise ServiceError(404, "not_found")`；
    2. `err = validate_send(data.model, data.web_search)`；非 None → `raise ServiceError(422, err)`；
    3. `msgs = list(await db.scalars(select(Message).where(Message.conversation_id == conv_id).order_by(Message.created_at.asc(), Message.id.asc())))`；`content = (data.content or "").strip()`；非 regenerate：空 → `ServiceError(422, "content_required")`；`len(content) > settings.user_message_limit` → `ServiceError(422, "too_long")`；
    4. 并发锁：`lock = _locks.setdefault(user.id, asyncio.Lock())`；若 `lock.locked()` → `raise ServiceError(409, "generation_in_progress", {"conversation_id": _lock_owner.get(user.id, conv_id)})`；`await lock.acquire()`；`_lock_owner[user.id] = conv_id`；此后的任何异常分支都要 `release_lock(user.id)`（用 try/except 包住第 5–8 步，异常时 release 再 raise）；
    5. regenerate 分支：`msgs` 空 → release + `ServiceError(400, "nothing_to_regenerate")`；末尾 role=="assistant"：要求 `len(msgs) >= 2 and msgs[-2].role == "user"` 否则 release + 400 `nothing_to_regenerate`；`await db.delete(msgs[-1])`；`target_user = msgs[-2]`；`history = msgs[:-2]`；末尾 role=="user"：`target_user = msgs[-1]`；`history = msgs[:-1]`；
       非 regenerate：`now = utcnow()`；`user_msg = Message(id=str(uuid4()), conversation_id=conv_id, role="user", content=content, reasoning_content=None, meta=None, created_at=now)`；`db.add(user_msg)`；`target_user = user_msg`；`history = msgs`；
    6. `should_title = conv.title == "新对话" and not any(m.role == "assistant" for m in history)`；
    7. 占位：`asst_ts = (target_user.created_at if hasattr(target_user, "created_at") and target_user.created_at else utcnow()) + timedelta(microseconds=1)`（保证排在 user 后）；`assistant = Message(id=str(uuid4()), conversation_id=conv_id, role="assistant", content="", reasoning_content=None, meta=None, created_at=asst_ts)`；`db.add(assistant)`；
    8. `request_body = build_request_body(data.model, data.thinking, data.web_search, history + [target_user], title=should_title)`；`await db.commit()`；`api_key = decrypt_key(user.api_key_encrypted, settings.master_key_bytes())`；返回 `PreparedGeneration(conversation_id=conv_id, user_message_id=target_user.id, assistant_message_id=assistant.id, api_key=api_key, request_body=request_body, model=data.model, thinking=data.thinking, web_search=data.web_search, should_title=should_title, user_content=target_user.content)`。
  - `async def _finalize(settings: Settings, prepared: PreparedGeneration, *, reasoning: str, content: str, interrupted: bool, finish_reason: str | None, annotations: list[dict], server_tool_calls: list[dict], tool_events: list[dict], title: str | None) -> str | None`：
    - **新建 session**：`async with settings_sessionmaker` —— 使用 `request.app.state.sessionmaker` 不可得（无 request），因此通过参数传入 sessionmaker（见下：`stream_generation(settings, prepared, sessionmaker)`）。签名修正为 `stream_generation(settings: Settings, prepared: PreparedGeneration, sessionmaker) -> AsyncIterator[bytes]` 与 `_finalize(sessionmaker, prepared, ...)`，路由处传 `request.app.state.sessionmaker`；
    - 若 `reasoning == "" and content == ""` → 删除占位消息（`await db.delete(msg)`）；
    - 否则：`msg.content = content`；`msg.reasoning_content = reasoning or None`；`msg.meta = {"model": prepared.model, "thinking_enabled": prepared.thinking, "web_search_enabled": prepared.web_search, "finish_reason": finish_reason, "interrupted": interrupted, "annotations": annotations or [], "server_tool_calls": server_tool_calls or []}`；
    - 取 `conv = await db.get(Conversation, prepared.conversation_id)`；若存在：`conv.updated_at = utcnow()`；若 `prepared.should_title and conv.title == "新对话"` 且消息未删：`candidate = (title or "").strip()[:100] or re.sub(r"\s+", " ", prepared.user_content).strip()[:20]`；非空 → `conv.title = candidate`；`new_title = candidate`；
    - `await db.commit()`；返回 `new_title`。
  - `async def stream_generation(settings: Settings, prepared: PreparedGeneration, sessionmaker) -> AsyncIterator[bytes]`：
    - `state`：`reasoning = ""`, `content = ""`, `finish_reason = None`, `annotations = []`, `server_tool_calls = []`, `tool_events = []`, `title = None`, `error: tuple[str, str] | None = None`, `finalized = False`；
    - `try:` yield `encode_sse({"type":"message_start","user_message_id":prepared.user_message_id,"assistant_message_id":prepared.assistant_message_id})`；
    - `try: async for line in open_chat_stream(prepared.api_key, settings.deepseek_base_url, prepared.request_body):` `chunk = parse_upstream_line(line)`；None/`chunk.done` → continue；`chunk.error_message is not None` → `error = normalize_error(None, chunk.error_message)`; break；`chunk.reasoning` → 追加并 `yield encode_sse({"type":"reasoning_delta","text":chunk.reasoning})`；`chunk.content` → 追加并 yield `content_delta`；`chunk.tool_event` → `tool_events.append(chunk.tool_event)` 并 yield `{"type":"tool_event","event":chunk.tool_event}`；`chunk.title` → `title = chunk.title` 并 yield `{"type":"title","title":title}`；`if chunk.finish_reason: finish_reason = chunk.finish_reason`；`if chunk.annotations is not None: annotations = chunk.annotations`；`if chunk.server_tool_calls is not None: server_tool_calls = chunk.server_tool_calls`；
      `except UpstreamStatusError as e: error = normalize_error(e.status, e.message)`；
      `except httpx.HTTPError: error = normalize_error(None, "")`；
    - 结束判断：
      - 若 `error is None and finish_reason is None`：`error = normalize_error(None, "")`（流意外断）；
      - 若 `error is not None`：`await asyncio.shield(_finalize(sessionmaker, prepared, reasoning=reasoning, content=content, interrupted=True, finish_reason=finish_reason, annotations=annotations, server_tool_calls=server_tool_calls, tool_events=tool_events, title=title))`；`finalized = True`；`yield encode_sse({"type":"error","code":error[0],"message":error[1]})`；`return`；
      - 否则：`new_title = await asyncio.shield(_finalize(..., interrupted=False, ...))`；`finalized = True`；`yield encode_sse({"type":"done","finish_reason":finish_reason,"interrupted":False,"annotations":annotations,"title":new_title,"message_id":prepared.assistant_message_id})`；
    - `finally:` 若 `not finalized`：`await asyncio.shield(_finalize(sessionmaker, prepared, reasoning=reasoning, content=content, interrupted=True, finish_reason=finish_reason, annotations=annotations, server_tool_calls=server_tool_calls, tool_events=tool_events, title=title))`；然后 `release_lock(prepared_user_id)` —— 因此 `PreparedGeneration` 需加字段 `user_id: str`（在 dataclass 中加入，prepare 时填 `user.id`）。
- [x] **完成标准**：`uv run python -c "import app.chat.service"` 无报错。

### B8-7 实现 `app/routers/messages.py`
- [x] 创建 `backend/app/routers/messages.py`，`router = APIRouter(prefix="/api/conversations", tags=["messages"])`：
  - `@router.post("/{conversation_id}/messages")`，参数：`conversation_id: str`、`body: SendMessageIn`、`request: Request`、`user: CurrentUser`、`db: DbSessionDep`、`settings: SettingsDep`；
  - `try: prepared = await prepare_generation(db, user, settings, conversation_id, body)` `except ServiceError as e:` → `return JSONResponse(status_code=e.status, content={"detail": e.detail, **(e.extra or {})})`；
  - `return StreamingResponse(stream_generation(settings, prepared, request.app.state.sessionmaker), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})`。
- [x] 修改 `backend/app/main.py` 挂载 `messages_router`。
- [x] **完成标准**：`uv run pytest tests/test_messages.py -q` 全部通过（若个别失败，按失败信息修正实现；重点核对 `aclose()` 中断落库与锁释放）。

### B8-8 全量回归
- [x] `uv run pytest -q` → 全部通过（B1–B8 所有测试）。
- [x] 手动冒烟（可选）：用真实 Key 起服务后 `curl -N -X POST http://127.0.0.1:8000/api/conversations/<id>/messages -H 'Content-Type: application/json' -b cookies.txt -d '{"content":"你好","model":"deepseek-flash","thinking":true}'` 观察 SSE 事件；`docker compose exec -T mysql mysql -uroot -proot deepseek_chat -e "select role, left(content,20), json_extract(meta,'$.interrupted') from messages"` 看到落库。

### B8-9 提交
- [x] `git add backend && git commit -m "feat(backend): streaming generation, regenerate, stop, concurrency lock"`。

---

# Task B9：上线配置、CI 与文档

### B9-1 Nginx 示例
- [ ] 创建 `deploy/nginx.conf.example`：同源站点；`root /path/to/frontend/dist;` `location / { try_files $uri $uri/ /index.html; }`；`location /api/ { proxy_pass http://127.0.0.1:8000; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; }`；SSE 专用：

```nginx
location ~ ^/api/conversations/[^/]+/messages$ {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 3600s;
    chunked_transfer_encoding on;
}
```

  HTTPS 证书与 80→443 重定向以注释占位。**完成标准**：文件已保存。

### B9-2 CI
- [ ] 创建 `.github/workflows/ci.yml`：push/PR 触发；`backend` job：ubuntu，`astral-sh/setup-uv`，`cd backend && uv sync --frozen && uv run pytest -q`；`frontend` job：ubuntu，`pnpm/action-setup`（版本以 `frontend/package.json` 的 `packageManager` 或 9 为准），`actions/setup-node` node 22 + pnpm 缓存，`cd frontend && pnpm install --frozen-lockfile && pnpm test && pnpm run type-check && pnpm run build`。**完成标准**：YAML 合法（`uv run python -c "import yaml; yaml.safe_load(open('../.github/workflows/ci.yml'))"` 或人工检查缩进）。

### B9-3 README 部署一节
- [ ] 在 `README.md` 加「生产部署」：`uv sync --frozen`；环境变量 `DATABASE_URL`、`APP_MASTER_KEY`、`COOKIE_SECURE=true`、`DEEPSEEK_BASE_URL`；`uv run alembic upgrade head`；`uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1`（并发锁为进程内实现，必须单 worker；多 worker 需改为 DB/Redis 锁）；前端 `pnpm build` 产物 `frontend/dist` 交给 Nginx（参考 `deploy/nginx.conf.example`）；上线走 HTTPS（cookie `Secure`）；说明用户自带 DeepSeek API Key、服务端仅加密代存。

### B9-4 本地整体冒烟
- [ ] `docker compose up -d mysql`；后端 `.env` 配好（真实 `APP_MASTER_KEY`、`COOKIE_SECURE=false`、开发可用 sqlite 或 mysql），`uv run alembic upgrade head`，`uv run uvicorn app.main:app --port 8000`；前端 `cd frontend && pnpm dev`；按 `frontend_steps.md` 的 F4-15 手动联调清单走一遍（若前端尚未完成，可只跑后端 curl 冒烟）。
- [ ] `cd backend && uv run pytest -q` → 全绿。**完成标准**：冒烟通过或记录未完成的前端项。

### B9-5 提交
- [ ] （仓库根）`git add -A && git commit -m "chore: nginx example, CI and deployment docs"`。

---

## 完成定义（Definition of Done）

- [ ] `cd backend && uv run pytest -q` 全绿（B1–B8 所有测试）。
- [ ] `uv run alembic upgrade head` 在干净的 MySQL 8 上建出 4 张业务表；`downgrade base && upgrade head` 往返成功。
- [ ] 任何响应体、日志中不出现用户 API Key 明文；sqlite/mysql 的 `users.api_key_encrypted` 不含明文。
- [ ] 手动 curl 冒烟：登录 → 建会话 → 发消息（含深度思考/联网）→ 停止（中断落库）→ 重新生成 → 各错误码，均符合契约。
- [ ] git 历史中有 B1–B9 对应的提交。
- [ ] `deploy/nginx.conf.example`、`.github/workflows/ci.yml`、`README.md` 部署章节存在且完整。
