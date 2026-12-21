# DeepSeek 聊天助手网页端 实现计划 · 后端 Task List

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 本文件是 `2026-12-18-deepseek-chat-webapp.md` 拆分出的**后端部分**（B1–B9）。前端任务见 `2026-12-18-deepseek-chat-webapp-frontend.md`。

**Goal:** FastAPI + MySQL 后端：用户填自己的 DeepSeek API Key 即登录（Key 即身份，加密存储 + cookie）；多轮对话、SSE 流式输出、深度思考、联网搜索、重新生成、停止生成、会话历史落库。

**Architecture:** `backend/`（FastAPI + SQLAlchemy async + MySQL，uv 管理）把 DeepSeek `/chat/completions` 流归一化为本站 SSE 并落库；身份 = `sha256(api_key)`，Key 用主密钥 AES-GCM 加密存储，浏览器持 HttpOnly cookie 令牌。开发期由前端 Vite 代理 `/api`，上线由 Nginx 同源反代。

**Tech Stack:** Python 3.12 / FastAPI / SQLAlchemy 2 async / Alembic / aiomysql / httpx / cryptography / pydantic-settings / pytest。

**Spec:** `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md`（执行前先读）

## Global Constraints

- 模型白名单：`deepseek-flash`（默认）、`deepseek-v4-pro`。**不得使用** `deepseek-chat` / `deepseek-reasoner`（已停用）。
- 联网工具（`deepseek_web_search`、`deepseek_read_url`）仅在 `model == "deepseek-flash"` 时携带；`web_search=true` 且模型为 `deepseek-v4-pro` 时返回 422 `{"detail":"web_search_unsupported"}`。
- 思考参数：开启 → `thinking: {"type":"enabled"}` + `reasoning_effort: "high"`；关闭 → `thinking: {"type":"disabled"}`（官方默认开启，必须显式关闭）。默认值 `thinking=false`（与 DeepSeek 网页版一致）。
- API Key：永不写日志、永不回显给前端/响应体；库里只存 AES-GCM 密文与 `sha256(key)`；cookie 名 `uid`，`HttpOnly; SameSite=Lax; Path=/`，生产加 `Secure`（配置 `COOKIE_SECURE` 控制）；库中只存 `sha256(token)`。
- 单条用户输入上限 32768 字符（Python `len`），超限 HTTP 422 `{"detail":"too_long"}`。
- 每用户全局同时只允许 1 条生成中（进程内 `asyncio.Lock`，上线按单 worker 运行）；冲突返回 HTTP 409，body `{"detail":"generation_in_progress","conversation_id":"<id>"}`。
- 会话/消息接口越权一律 404（不区分不存在与不属于），body `{"detail":"not_found"}`。
- 本站 SSE 事件仅：`message_start`、`reasoning_delta`、`tool_event`、`content_delta`、`title`、`done`、`error`。
- 错误码集合：`invalid_key`、`insufficient_balance`、`rate_limited`、`context_length`、`upstream_error`。
- 除当前日期外不传其他 system prompt：每次请求在 `messages` 最前插入 `{"role":"system","content":"当前日期：YYYY-MM-DD"}`（按 `APP_TIMEZONE`/默认 `Asia/Shanghai` 动态计算）；不做自动摘要/截断。
- 包管理用 `uv`；每个任务结束提交一次 git（仓库根 `/Users/zsc/Desktop/2601B/DeepSeekProject`，已 `git init`）。

## Review Focus

1. **用户在生成中途刷新/关闭页面（客户端断开）**：已生成内容必须保留并标 `meta.interrupted=true`，之后「重新生成」能替换它，下一轮对话不把半截回答回传给模型。
2. **同一用户并发发消息（双击、两个标签页）**：仅一条生成中，第二条得到 409 + `conversation_id`，不重复写入用户消息。
3. **Key 失效（401）、余额不足（402）、限速（429）、上下文超长（400）、流中途上游报错**：分别落到正确错误码与中文提示，会话与已生成部分不丢。
4. **关闭「深度思考」或关闭「联网搜索」后再多轮对话**：关闭思考时必须显式 `thinking: disabled`；带 `tools` 时必须回传历史 `reasoning_content` + `server_tool_calls`，不带 `tools` 时两者都不得出现。
5. **客户端断开时请求级 DB session 已失效**：落库必须用新 session（`finally` 中 `asyncio.shield`），且锁必须释放。

## 接口契约速查（前端按此对接）

| 方法 | 路径 | 成功响应 | 主要错误 |
|------|------|----------|----------|
| GET | `/api/session` | `{authenticated, balance: [{currency,total_balance}] \| null}` | — |
| POST | `/api/session` | 同上 + Set-Cookie `uid` | 400 `invalid_key_format` / `invalid_key`；502 `upstream_unavailable` |
| DELETE | `/api/session` | 204 | — |
| GET | `/api/conversations` | `{items: ConversationOut[]}` | 401 `not_authenticated` |
| POST | `/api/conversations` | 201 `ConversationOut` | 400 `too_many_conversations` |
| PATCH | `/api/conversations/{id}` | 200 `ConversationOut` | 422 `invalid_title`；404 `not_found` |
| DELETE | `/api/conversations/{id}` | 204 | 404 `not_found` |
| GET | `/api/conversations/{id}/messages` | `{items: MessageOut[]}` | 404 `not_found` |
| POST | `/api/conversations/{id}/messages` | `text/event-stream`（本站 SSE） | 422 `invalid_model`/`web_search_unsupported`/`content_required`/`too_long`；400 `nothing_to_regenerate`；409 `generation_in_progress`+`conversation_id`；404 `not_found` |

本站 SSE 事件（`data: {json}\n\n`，无 `event:` 行，按 `type` 分发）：

- `message_start {user_message_id, assistant_message_id}`
- `reasoning_delta {text}`
- `tool_event {event: {type, step, call?, status?, action?, sources?, page?, error?}}`（原样转发 DeepSeek `server_tool_event`）
- `content_delta {text}`
- `title {title}`
- `done {finish_reason, interrupted, annotations, title, message_id}`
- `error {code, message}`

`MessageOut.meta`：`{model, thinking_enabled, web_search_enabled, finish_reason, interrupted, annotations, server_tool_calls}`。

## 文件结构（后端）

```
docker-compose.yml
.gitignore
.github/workflows/ci.yml
deploy/nginx.conf.example
README.md
backend/
  pyproject.toml  .env.example  alembic.ini
  alembic/env.py  alembic/script.py.mako  alembic/versions/0001_initial.py
  app/
    __init__.py
    config.py      # Settings
    db.py          # make_engine, make_sessionmaker, Base
    models.py      # User, BrowserSession, Conversation, Message
    security.py    # hash_key, encrypt_key, decrypt_key, new_token
    schemas.py     # Pydantic 请求/响应模型
    deps.py        # get_settings, get_db, require_user, set/clear cookie
    deepseek.py    # fetch_balance, open_chat_stream, UpstreamStatusError
    chat/
      __init__.py
      context.py   # validate_send, build_request_body, build_upstream_messages
      parser.py    # parse_upstream_line, encode_sse, normalize_error
      service.py   # ServiceError, prepare_generation, stream_generation, release_lock
    routers/
      __init__.py  session.py  conversations.py  messages.py
    main.py        # create_app
  tests/
    conftest.py  test_health.py  test_security.py  test_models.py  test_session.py
    test_conversations.py  test_context.py  test_parser.py  test_service.py  test_messages.py
```

---

### Task B1: 后端骨架与本地开发环境

**Files:**
- Create: `backend/pyproject.toml`, `backend/app/__init__.py`, `backend/app/config.py`, `backend/app/main.py`, `backend/.env.example`, `backend/tests/__init__.py`, `backend/tests/conftest.py`, `backend/tests/test_health.py`, `docker-compose.yml`, `.gitignore`, `README.md`

**Interfaces:**
- Produces:
  - `app.config.Settings(BaseSettings)`：`database_url: str = "mysql+aiomysql://root:root@127.0.0.1:3307/deepseek_chat"`、`app_master_key: str = ""`、`deepseek_base_url: str = "https://api.deepseek.com"`、`cookie_secure: bool = False`、`session_ttl_days: int = 30`、`max_conversations: int = 200`、`user_message_limit: int = 32768`；`env_file=".env"`, `extra="ignore"`。
  - `app.main.create_app(settings: Settings | None = None) -> FastAPI`：把 settings 存 `app.state.settings`；`lifespan` 中建 engine/sessionmaker 存 `app.state.sessionmaker`，若 `database_url` 以 `sqlite` 开头则 `Base.metadata.create_all`；挂 `GET /api/health` → `{"status":"ok"}`。
  - `tests/conftest.py` 提供 `app_settings`（`tmp_path` 下的 sqlite 文件库 + 固定测试主密钥）与 `client`（`with TestClient(create_app(app_settings)) as c: yield c`）两个 fixture。

- [ ] **Step 1: 提交已有文档为基线并初始化后端**

```bash
cd /Users/zsc/Desktop/2601B/DeepSeekProject && git add docs && git commit -m "docs: design spec and task lists"
mkdir -p backend/app backend/tests
cd backend && uv init --bare --python 3.12 --name deepseek-chat-backend
uv add fastapi "uvicorn[standard]" sqlalchemy aiomysql pymysql alembic httpx cryptography pydantic-settings
uv add --dev pytest pytest-asyncio aiosqlite
```

`pyproject.toml` 加 `[tool.pytest.ini_options]`：`asyncio_mode = "auto"`、`testpaths = ["tests"]`。

- [ ] **Step 2: 写健康检查测试（先失败）** `backend/tests/test_health.py`

```python
def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json() == {"status": "ok"}
```

`tests/conftest.py`：`TEST_MASTER_KEY = base64.b64encode(b"0123456789abcdef0123456789abcdef").decode()`；`app_settings(tmp_path)` 返回 `Settings(database_url=f"sqlite+aiosqlite:///{tmp_path/'test.db'}", app_master_key=TEST_MASTER_KEY, deepseek_base_url="http://deepseek.test")`；`client(app_settings)` 如上。
运行 `uv run pytest -q` → 失败（`app.main` 不存在）。

- [ ] **Step 3: 实现 `config.py` 与 `main.py`**，`uv run pytest -q` → 1 passed。

- [ ] **Step 4: docker-compose、.gitignore、README**

`docker-compose.yml`（根目录）：

```yaml
services:
  mysql:
    image: mysql:8.0
    environment: { MYSQL_ROOT_PASSWORD: root, MYSQL_DATABASE: deepseek_chat }
    ports: ["3307:3306"]
    command: --default-authentication-plugin=mysql_native_password --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci
```

（宿主 3306 已被占用，开发库映射 3307。）`.gitignore`：`node_modules/ dist/ .venv/ __pycache__/ .env *.pyc .pytest_cache/ .coverage`。`backend/.env.example`：`DATABASE_URL=...3307/deepseek_chat`、`APP_MASTER_KEY=<base64 32字节>`（注释给生成命令 `python3 -c "import os,base64;print(base64.b64encode(os.urandom(32)).decode())"`）、`COOKIE_SECURE=false`。`README.md` 写本地启动步骤（`docker compose up -d mysql` → 后端 `uv sync && uv run alembic upgrade head && uv run uvicorn app.main:app --reload --port 8000` → 前端 `pnpm dev`）。

- [ ] **Step 5: 验证并提交**

```bash
cd /Users/zsc/Desktop/2601B/DeepSeekProject/backend && uv run pytest -q   # 1 passed
cd .. && git add -A && git commit -m "chore(backend): repo skeleton, config and health check"
```

---

### Task B2: 安全原语（哈希、AES-GCM、令牌）

**Files:**
- Create: `backend/app/security.py`, `backend/tests/test_security.py`
- Modify: `backend/app/config.py`（加方法 `master_key_bytes(self) -> bytes`）

**Interfaces:**
- Produces: `hash_key(s: str) -> str`；`encrypt_key(plaintext: str, master_key: bytes) -> bytes`（AES-256-GCM，blob = 12 字节 nonce + 密文含 16 字节 tag）；`decrypt_key(blob: bytes, master_key: bytes) -> str`；`new_token() -> str`（`secrets.token_urlsafe(32)`）；`Settings.master_key_bytes()`（base64 解码，长度非 32 抛 `ValueError`）。

- [ ] **Step 1: 写失败测试** `backend/tests/test_security.py`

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

- [ ] **Step 2: 确认失败**：`cd backend && uv run pytest tests/test_security.py -q` → import 错误。
- [ ] **Step 3: 实现**：用 `cryptography.hazmat.primitives.ciphers.aead.AESGCM`；`hash_key` 用 `hashlib.sha256`。
- [ ] **Step 4: 通过**：`uv run pytest tests/test_security.py -q` → 5 passed。
- [ ] **Step 5: 提交**：`git add backend && git commit -m "feat(backend): key hashing, AES-GCM encryption, session tokens"`

---

### Task B3: 数据模型、Alembic 迁移与测试库

**Files:**
- Create: `backend/app/db.py`, `backend/app/models.py`, `backend/alembic.ini`, `backend/alembic/env.py`, `backend/alembic/script.py.mako`, `backend/alembic/versions/0001_initial.py`, `backend/tests/test_models.py`
- Modify: `backend/app/main.py`（用 `db.make_engine/make_sessionmaker`）, `backend/tests/conftest.py`（加 `db_path`、`db_session` fixture）

**Interfaces:**
- `app.db.make_engine(url) -> AsyncEngine`（mysql `pool_pre_ping=True, pool_recycle=3600`）、`make_sessionmaker(engine) -> async_sessionmaker[AsyncSession]`（`expire_on_commit=False`）、`Base(DeclarativeBase)`。
- 模型（SQLAlchemy 2 `Mapped`/`mapped_column`）：
  - `User`：`id: str` PK（64）、`api_key_encrypted: bytes`（LargeBinary）、`created_at`、`last_seen_at`。
  - `BrowserSession`：`token_hash: str` PK（64）、`user_id: str` FK `users.id` ondelete CASCADE、`expires_at`。
  - `Conversation`：`id: str` PK（36 uuid4）、`user_id` FK、`title: str`（255，默认 `"新对话"`）、`created_at`、`updated_at`；索引 `(user_id, updated_at)`。
  - `Message`：`id: str` PK（36）、`conversation_id` FK ondelete CASCADE、`role: str`（16）、`content`（`Text().with_variant(mysql.MEDIUMTEXT(), "mysql")`）、`reasoning_content`（同上，nullable）、`meta: dict | None`（`JSON`）、`created_at`；索引 `(conversation_id, created_at)`。
- `settings.sessionmaker` 存于 `app.state.sessionmaker`。

- [ ] **Step 1: 写失败测试** `backend/tests/test_models.py`：用 `db_session`（aiosqlite 文件库，`Base.metadata.create_all`）插入 User、BrowserSession、Conversation、两条 Message（assistant 的 `meta={"interrupted": True}`），commit 后重新查询断言：默认标题 `"新对话"`；删 Conversation 后 Message 数为 0（级联）；`meta["interrupted"] is True`；`reasoning_content is None` 可存。
- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_models.py -q`。
- [ ] **Step 3: 实现 `db.py`、`models.py`**；`uv run pytest tests/test_models.py -q` → PASS。
- [ ] **Step 4: Alembic**：`uv run alembic init alembic`；`env.py` 直接用 `Settings().database_url` 把 `+aiomysql` 换成 `+pymysql` 同步迁移，`target_metadata = Base.metadata`；`uv run alembic revision --autogenerate -m "initial schema"` 生成 `0001_initial.py`（四张表，utf8mb4）。验证：`docker compose up -d mysql && sleep 8 && uv run alembic upgrade head && docker compose exec -T mysql mysql -uroot -proot deepseek_chat -e "SHOW TABLES"` → 列出 4 张表。
- [ ] **Step 5: 提交**：`git add backend && git commit -m "feat(backend): models and initial migration"`

---

### Task B4: DeepSeek 余额校验、登录会话 API（cookie）

**Files:**
- Create: `backend/app/deepseek.py`, `backend/app/schemas.py`, `backend/app/deps.py`, `backend/app/routers/__init__.py`, `backend/app/routers/session.py`, `backend/tests/test_session.py`
- Modify: `backend/app/main.py`（挂载 session router）, `backend/tests/conftest.py`（加 `fake_deepseek`）

**Interfaces:**
- `app.deepseek.fetch_balance(api_key: str, base_url: str) -> tuple[int, list[BalanceInfo] | None]`：`GET {base_url}/user/balance`（`httpx.AsyncClient(timeout=20)`，header `Authorization: Bearer <key>`）；200 → `(200, [{"currency":..., "total_balance":...}, ...])`（取 `balance_infos` 的 `currency`、`total_balance`）；非 200 → `(status, None)`；`httpx.HTTPError` → `(0, None)`。`BalanceInfo = TypedDict("BalanceInfo", {"currency": str, "total_balance": str})`。
- `app.deps`：`COOKIE_NAME = "uid"`；`get_settings(request) -> Settings`；`get_db(request) -> AsyncIterator[AsyncSession]`（`async with request.app.state.sessionmaker() as s: yield s`）；`require_user(request: Request, db: DbSessionDep, settings: SettingsDep) -> User`（cookie → `hash_key(token)` 查 `browser_sessions` 且 `expires_at > utcnow` → 取 User；否则 401 `{"detail":"not_authenticated"}`）；`set_uid_cookie(response, token, settings)`（`max_age=settings.session_ttl_days*86400, httponly=True, samesite="lax", secure=settings.cookie_secure, path="/"`）；`clear_uid_cookie(response)`（`delete_cookie(COOKIE_NAME, path="/")`）。
- `app.schemas`：`SessionStartIn(api_key: str)`、`BalanceOut(currency: str, total_balance: str)`、`SessionOut(authenticated: bool, balance: list[BalanceOut] | None)`、`DetailOut(detail: str)`（Conversation/Message 相关 schema 在 B5/B8 加进同一文件）。
- 路由（前缀 `/api/session`）：
  - `GET /api/session`：cookie 无效/过期/无 → `SessionOut(authenticated=False, balance=None)`；有效 → 调 `fetch_balance(decrypt_key(user.api_key_encrypted, settings.master_key_bytes()))`：200 → `authenticated=True, balance=[...]`；401/其他/网络失败 → `authenticated=True, balance=None`（不 500、不删 cookie）。
  - `POST /api/session` body `{api_key}`：`key = api_key.strip()`；长度 < 8 或 > 512 → 400 `{"detail":"invalid_key_format"}`；`fetch_balance` → 200：`uid = hash_key(key)`，User 不存在则 `User(id=uid, api_key_encrypted=encrypt_key(key, mk), last_seen_at=now)`，存在则只更新 `last_seen_at`（不解密重加密）；`token = new_token()`，插入 `BrowserSession(token_hash=hash_key(token), user_id=uid, expires_at=now+ttl)`；commit；`set_uid_cookie`；返回 `SessionOut(authenticated=True, balance=...)`。401 → 400 `{"detail":"invalid_key"}`；其余/网络 → 502 `{"detail":"upstream_unavailable"}`（不建用户）。
  - `DELETE /api/session`：有 cookie 则删对应 BrowserSession 行；`delete_cookie`；204。

- [ ] **Step 1: 写失败测试** `backend/tests/test_session.py`（conftest 的 `fake_deepseek`：monkeypatch `app.routers.session.fetch_balance`，`fake_deepseek.balance_status=200`、`fake_deepseek.balance=[{"currency":"CNY","total_balance":"110.00"}]`、`fake_deepseek.calls=[]`）：

```python
def test_unauthenticated(client):
    r = client.get("/api/session"); assert r.json() == {"authenticated": False, "balance": None}

def test_login_sets_httponly_cookie_and_encrypts_key(client, fake_deepseek, db_path):
    r = client.post("/api/session", json={"api_key": "sk-good-123456"})
    assert r.status_code == 200 and r.json() == {"authenticated": True, "balance": [{"currency": "CNY", "total_balance": "110.00"}]}
    sc = r.headers["set-cookie"].lower()
    assert "uid=" in sc and "httponly" in sc and "samesite=lax" in sc and "max-age=2592000" in sc
    assert "sk-good-123456" not in r.text
    rows = sqlite3.connect(db_path).execute("select id, api_key_encrypted from users").fetchall()
    assert len(rows) == 1 and rows[0][0] == hash_key("sk-good-123456") and b"sk-good-123456" not in rows[0][1]

def test_invalid_key_400_and_upstream_down_502(client, fake_deepseek):
    fake_deepseek.balance_status = 401
    assert client.post("/api/session", json={"api_key": "sk-bad-123456"}).json() == {"detail": "invalid_key"}
    fake_deepseek.balance_status = 0
    r = client.post("/api/session", json={"api_key": "sk-any-123456"}); assert r.status_code == 502

def test_zero_balance_key_accepted(client, fake_deepseek):
    fake_deepseek.balance = [{"currency": "CNY", "total_balance": "0.00"}]
    assert client.post("/api/session", json={"api_key": "sk-zero-123456"}).status_code == 200

def test_same_key_two_browsers_share_user(client, fake_deepseek, db_path):
    # 两个独立 TestClient（各自 cookie），同一 Key 登录 → users 仍只有 1 行，browser_sessions 有 2 行同 user_id

def test_get_session_and_logout(client, fake_deepseek, db_path):
    # 登录后 GET /api/session 带 balance；DELETE → 204；再 GET → unauthenticated；登录失效后不调 DeepSeek（清空 fake.calls 后 GET 仍 200）

def test_expired_cookie_is_unauthenticated(client, fake_deepseek, db_path):
    # 登录后 sqlite3 把 expires_at 改为 '2000-01-01 00:00:00.000000' → GET → authenticated False
```

`tests/conftest.py` 加 `db_path(tmp_path) -> str`（与 `app_settings` 同一路径，可从 `app_settings.database_url` 解析）。

- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_session.py -q` → 404。
- [ ] **Step 3: 实现** `deepseek.py`（仅 `fetch_balance`）、`schemas.py`、`deps.py`、`routers/session.py`，`main.py` 挂载。
- [ ] **Step 4: 通过**：`uv run pytest -q` 全绿。
- [ ] **Step 5: 提交**：`git commit -m "feat(backend): API key login session with encrypted key storage"`

---

### Task B5: 会话 CRUD 与归属校验

**Files:**
- Create: `backend/app/routers/conversations.py`, `backend/tests/test_conversations.py`
- Modify: `backend/app/main.py`, `backend/app/schemas.py`

**Interfaces:**
- Schemas：`ConversationOut(id, title, created_at, updated_at)`（`from_attributes=True`）、`ConversationPatchIn(title: str)`、`MessageOut(id, role, content, reasoning_content: str | None, meta: dict | None, created_at)`、`ConversationItemsOut(items: list[ConversationOut])`、`MessageItemsOut(items: list[MessageOut])`。
- 路由（全部 `require_user`；helper `_get_owned(db, user_id, cid) -> Conversation`，查不到抛 404 `{"detail":"not_found"}`）：
  - `GET /api/conversations` → `{"items":[...]}`，`updated_at desc, id desc`。
  - `POST /api/conversations` → 201 `ConversationOut`（`title="新对话"`）；已有会话数 ≥ `settings.max_conversations` → 400 `{"detail":"too_many_conversations"}`。
  - `PATCH /api/conversations/{id}` `{title}`：`strip()` 后为空 → 422 `{"detail":"invalid_title"}`；`len > 100` → 422；否则更新并返回 200。
  - `DELETE /api/conversations/{id}` → 先删该会话消息再删会话；204。
  - `GET /api/conversations/{id}/messages` → `{"items":[...]}` 按 `created_at asc, id asc`。

- [ ] **Step 1: 写失败测试** `test_conversations.py`：helper `login(c, key)` 用 `c.post("/api/session", json={"api_key": key})`（`fake_deepseek` 固定 200）。两个 `TestClient` 实例 A、B 代表两个用户：A 建 2 个会话 → 列表顺序；重命名（成功 200、空 422 `invalid_title`、101 字符 422）；B 对 A 的会话 GET messages / PATCH / DELETE → 404 `not_found`；未登录 → 401 `not_authenticated`；删除后 sqlite 中该会话消息数为 0；插入 200 个会话后 POST → 400 `too_many_conversations`；插入 user+assistant 消息后 GET messages 顺序与字段正确。
- [ ] **Step 2: 确认失败**。`uv run pytest tests/test_conversations.py -q` → 404。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 通过**：`uv run pytest -q`。
- [ ] **Step 5: 提交**：`git commit -m "feat(backend): conversation CRUD with ownership checks"`

---

### Task B6: 上游请求体与上下文规则

**Files:**
- Create: `backend/app/chat/__init__.py`, `backend/app/chat/context.py`, `backend/tests/test_context.py`

**Interfaces:**
- 常量：`ALLOWED_MODELS = ("deepseek-flash", "deepseek-v4-pro")`、`DEFAULT_MODEL = "deepseek-flash"`、`WEB_TOOLS = [{"type": "deepseek_web_search"}, {"type": "deepseek_read_url"}]`。
- `validate_send(model: str, web_search: bool) -> str | None`：model 不在白名单 → `"invalid_model"`；`web_search and model != "deepseek-flash"` → `"web_search_unsupported"`；否则 `None`。
- `build_request_body(model: str, thinking: bool, web_search: bool, messages: list[Message], *, title: bool) -> dict`：
  - `{"model": model, "stream": True, "messages": build_upstream_messages(messages, with_tools=web_search), "thinking": {"type": "enabled"} if thinking else {"type": "disabled"}}`；
  - `thinking=True` 时加 `"reasoning_effort": "high"`；`web_search=True` 时加 `"tools": WEB_TOOLS`；`title=True` 时加 `"title": {"enabled": True}`。
- `build_upstream_messages(messages: list[Message], *, with_tools: bool) -> list[dict]`：
  - `assistant` 且（`meta.interrupted is True` 或 `content == ""`）→ 跳过。
  - `user` → `{"role": "user", "content": m.content}`。若上一条已输出也是 user（因跳过中断 assistant 造成）→ 把本条 `content` 以 `"\n\n"` 追加到上一条的 content（不新增）。
  - `assistant` → `{"role": "assistant", "content": m.content}`；`with_tools=True` 时加 `"reasoning_content": m.reasoning_content or ""`，且若 `meta.get("server_tool_calls")` 非空加 `"server_tool_calls": m.meta["server_tool_calls"]`（原样，含 signature）；`with_tools=False` 时两者都不加（即使库里有）。

- [ ] **Step 1: 写失败测试** `test_context.py`（用 `Message(...)` 构造对象，不落库）：
  - 关闭思考：`body["thinking"] == {"type": "disabled"}` 且 `"reasoning_effort" not in body`；开启 → `{"type":"enabled"}` 且 `"reasoning_effort"=="high"`。
  - `web_search=False` 无 `tools` 键；`True` → `body["tools"] == WEB_TOOLS`；`title=False` 无 `title` 键，`True` → `{"enabled": True}`。
  - `validate_send("deepseek-reasoner", False) == "invalid_model"`；`validate_send("deepseek-v4-pro", True) == "web_search_unsupported"`；`("deepseek-flash", True)`、`("deepseek-v4-pro", False)` → None。
  - `with_tools=True`：历史 assistant 带 `reasoning_content`（库里 None → `""`）和 `server_tool_calls` 原样；`with_tools=False`：两键都不存在。
  - 中断消息被跳过；空 content assistant 被跳过；跳过造成相邻两条 user → 合并为一条 `"前\n\n后"`。
- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_context.py -q`。
- [ ] **Step 3: 实现** `context.py`。
- [ ] **Step 4: 通过**。
- [ ] **Step 5: 提交**：`git commit -m "feat(backend): upstream request body and context builder"`

---

### Task B7: 上游流解析与错误归一化

**Files:**
- Create: `backend/app/chat/parser.py`, `backend/tests/test_parser.py`

**Interfaces:**
- `@dataclass class UpstreamChunk`：`reasoning: str | None = None`、`content: str | None = None`、`title: str | None = None`、`finish_reason: str | None = None`、`annotations: list[dict] | None = None`、`server_tool_calls: list[dict] | None = None`、`tool_event: dict | None = None`、`error_message: str | None = None`、`done: bool = False`。
- `parse_upstream_line(line: str) -> UpstreamChunk | None`：去空白；空/`:...`/`event:` → None；`data: [DONE]` → `UpstreamChunk(done=True)`；`data: {...}` 或无前缀 `{...}` → json；顶层 `error` 存在 → `error_message = error.get("message", "")`（`choices` 空也返回该 chunk）；否则取 `choices[0]`：`delta.reasoning_content` 非空 → `reasoning`；`delta.content` 非空 → `content`；`delta.title` 非空 → `title`；`delta.annotations`、`delta.server_tool_calls` 原样（可为空列表）；`choice.finish_reason`；`choice.server_tool_event` 原样 → `tool_event`。解析失败（非 JSON）→ None。
- `encode_sse(event: dict) -> bytes`：`f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode("utf-8")`（调用方保证含 `type`）。
- `normalize_error(status: int | None, message: str) -> tuple[str, str]`：
  - 401 → `("invalid_key", "API Key 无效，请重新填写")`
  - 402 → `("insufficient_balance", "账户余额不足，请前往 DeepSeek 平台充值")`
  - 429 → `("rate_limited", "请求过于频繁，请稍后再试")`
  - 400 且 message 小写后含 `"context length"` / `"context_length"` / `"maximum context"` / `"too long"` → `("context_length", "对话太长，请新建会话")`
  - 其余（400 其他、5xx、None、chunk 级错误）→ `("upstream_error", "模型服务暂时不可用，请稍后再试")`

- [ ] **Step 1: 写失败测试** `test_parser.py`：
  - reasoning / content / 空字符串 / `[DONE]` / 空行 / 注释行；
  - `server_tool_event` 解析到 `tool_event`；
  - 最后 chunk（`delta.title`、`delta.annotations`、`delta.server_tool_calls`、`finish_reason`）字段齐全；
  - chunk 级错误 `{"error":{"message":"The model failed...","type":"api_error"},"choices":[]}` → `error_message` 非空；
  - `encode_sse({"type":"content_delta","text":"你好"}) == 'data: {"type": "content_delta", "text": "你好"}\n\n'.encode()`；
  - `normalize_error` 参数化：401/402/429、400+"This model's maximum context length is 1048576 tokens"→context_length、400+"Content Exists Risk"→upstream_error、500→upstream_error、`None`→upstream_error。
- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_parser.py -q`。
- [ ] **Step 3: 实现** `parser.py`。
- [ ] **Step 4: 通过**。
- [ ] **Step 5: 提交**：`git commit -m "feat(backend): upstream chunk parser and SSE encoding"`

---

### Task B8: 流式对话服务层（发送 / 重新生成 / 停止 / 并发 / 落库）

**Files:**
- Create: `backend/app/chat/service.py`, `backend/app/routers/messages.py`, `backend/tests/test_service.py`, `backend/tests/test_messages.py`
- Modify: `backend/app/deepseek.py`（加 `open_chat_stream` + `UpstreamStatusError`）, `backend/app/schemas.py`（加 `SendMessageIn`）, `backend/app/main.py`

**Interfaces:**
- `SendMessageIn(BaseModel)`：`content: str | None = None`、`model: str = "deepseek-flash"`、`thinking: bool = False`、`web_search: bool = False`、`regenerate: bool = False`。
- `deepseek.open_chat_stream(api_key: str, base_url: str, body: dict) -> AsyncIterator[str]`（async generator）：`async with httpx.AsyncClient(timeout=httpx.Timeout(connect=10.0, read=None, write=30.0, pool=10.0)) as c`，`async with c.stream("POST", f"{base_url}/chat/completions", json=body, headers={"Authorization": f"Bearer {api_key}"}) as resp:` 若 `resp.status_code != 200`：`await resp.aread()`，`raise UpstreamStatusError(resp.status_code, message)`（从 JSON 的 `error.message` 提取，提取失败用 `resp.text[:500]`）；否则 `async for line in resp.aiter_lines(): yield line`。`UpstreamStatusError(Exception)` 带 `status: int`、`message: str`。
- `chat.service`：
  - `class ServiceError(Exception)`：`status: int`、`detail: str`、`extra: dict | None = None`。
  - `@dataclass class PreparedGeneration`：`conversation_id: str`、`user_message_id: str`、`assistant_message_id: str`、`api_key: str`、`request_body: dict`、`model: str`、`thinking: bool`、`web_search: bool`、`should_title: bool`、`user_content: str`。
  - `async def prepare_generation(db: AsyncSession, user: User, settings: Settings, conv_id: str, data: SendMessageIn) -> PreparedGeneration`（抛 `ServiceError`）：
    1. `_get_owned` 否则 404 `not_found`。
    2. `validate_send` → 422 `invalid_model` / `web_search_unsupported`。
    3. 取会话消息（`created_at asc, id asc`）。`content = (data.content or "").strip()`。非 regenerate：空 → 422 `content_required`；`len(content) > settings.user_message_limit` → 422 `too_long`。
    4. 并发：模块级 `_locks: dict[str, asyncio.Lock]`；`lock = _locks.setdefault(user.id, asyncio.Lock())`；若 `lock.locked()` → 409 `generation_in_progress`，`extra={"conversation_id": _lock_owner[user.id]}`（另有 `_lock_owner: dict[str, str]`）；否则 `await lock.acquire()`，`_lock_owner[user.id] = conv_id`。此后任何异常都要 `release_lock(user.id)`。
    5. regenerate：`msgs` 为空 → 400 `nothing_to_regenerate`；末尾 assistant → 要求 `len>=2` 且前一条是 user，否则 400；删除该 assistant，`target_user = msgs[-2]`，`history = msgs[:-2]`；末尾 user → `target_user = msgs[-1]`，`history = msgs[:-1]`。非 regenerate：新建 `Message(id=uuid4().hex, conversation_id, role="user", content, created_at=now)`，`target_user = 它`，`history = msgs`。
    6. `should_title = conv.title == "新对话" and 会话中不存在 assistant 消息`（`history` 中没有 assistant）。
    7. 建 assistant 占位 `Message(id=uuid4().hex, role="assistant", content="", reasoning_content=None, meta=None, created_at=now + 1µs)`；`db.add` user（若非 regenerate）、assistant；`request_body = build_request_body(data.model, data.thinking, data.web_search, history + [target_user], title=should_title)`；`db.commit()`。
    8. `api_key = decrypt_key(user.api_key_encrypted, settings.master_key_bytes())`；返回 `PreparedGeneration`。
  - `def release_lock(user_id: str) -> None`：`_locks[user_id].release()`；pop owner。
  - `async def stream_generation(settings: Settings, prepared: PreparedGeneration) -> AsyncIterator[bytes]`：
    - 首事件 `{"type": "message_start", "user_message_id": ..., "assistant_message_id": ...}`。
    - `async for line in open_chat_stream(...)`：`chunk = parse_upstream_line(line)`；None 或 `done` 跳过；`chunk.error_message is not None` → `state.error = normalize_error(None, chunk.error_message)`，结束循环；`chunk.reasoning` → 追加并 yield `reasoning_delta`；`chunk.content` → 追加并 yield `content_delta`；`chunk.tool_event` → 追加到 `tool_events` 并 yield `{"type":"tool_event","event":...}`；`chunk.title` → 记录并 yield `title`；记录 `finish_reason`、`annotations`（取最后一次非 None）、`server_tool_calls`（同）。收到 `finish_reason` 后继续读到流结束（上游随后发 `[DONE]` 或最后 chunk 本身已包含）。
    - `UpstreamStatusError` → `state.error = normalize_error(e.status, e.message)`；`httpx.HTTPError` → `state.error = normalize_error(None, "")`。
    - 正常结束（无 error 且有 `finish_reason`）：`title = await _finalize(..., interrupted=False)`；yield `{"type":"done","finish_reason": finish_reason, "interrupted": False, "annotations": annotations or [], "title": title, "message_id": assistant_id}`。
    - 有 error：`await _finalize(..., interrupted=True)`；yield `{"type":"error","code":...,"message":...}`；结束（不再发 done）。
    - 无 error 但无 `finish_reason`（流意外断）：按 error `upstream_error` 处理，`_finalize(interrupted=True)`。
    - `finally`：若尚未 finalize（客户端 `abort`/断开导致 `GeneratorExit`/`CancelledError`）→ `await asyncio.shield(_finalize(..., interrupted=True))`（`_finalize` 用**新建** session，不复用请求 session）；`release_lock(user.id)`。
    - `_finalize(settings, prepared, *, reasoning, content, interrupted, finish_reason, annotations, server_tool_calls, tool_events, title) -> str | None`：新 session：取 assistant 消息与会话；若 `reasoning == "" and content == ""` → 删占位；否则写 `content`、`reasoning_content=reasoning or None`、`meta = {"model": model, "thinking_enabled": thinking, "web_search_enabled": web_search, "finish_reason": finish_reason, "interrupted": interrupted, "annotations": annotations or [], "server_tool_calls": server_tool_calls or []}`（`server_tool_calls` 含 signature 原样保存）；`conv.updated_at = utcnow()`；若 `should_title` 且 `conv.title == "新对话"`：`new_title = (title or "").strip()[:100]`，为空则 `re.sub(r"\s+", " ", user_content).strip()[:20]`，非空则写入 `conv.title` 并返回之。commit。
- 路由 `POST /api/conversations/{conversation_id}/messages`：`require_user`；`data: SendMessageIn`；调 `prepare_generation`；`ServiceError` → `JSONResponse(status_code=e.status, content={"detail": e.detail, **(e.extra or {})})`；成功 → `StreamingResponse(stream_generation(settings, prepared), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})`。
- 测试 `tests/conftest.py` 扩展 `fake_deepseek`：`stream_lines: list[str] | None`、`stream_status: int = 200`、`stream_error_body: str = ""`、`last_body: dict | None`；monkeypatch `app.chat.service.open_chat_stream` 为 async generator 返回预设行（若 `stream_status != 200` 抛 `UpstreamStatusError`）。辅助 `parse_sse(text: str) -> list[dict]`（按 `\n\n` 与 `data: ` 解析）。

- [ ] **Step 1: 写失败测试** `test_messages.py` / `test_service.py`（helper：登录、POST 建会话、`chunk` 构造上游行）：

```python
def chunk(delta=None, finish=None, tool_event=None, **extra): ...  # 返回 'data: {...}' 行

def test_send_streams_events_persists_and_titles(client, fake_deepseek, db_path):
    # chunks: reasoning "思", tool_event(call_started), content "你", content "好",
    #         final chunk: delta {title:"打个招呼", annotations:[{type:"url_citation",url_citation:{url:"https://e.com",title:"E",start_index:0,end_index:1}}]}, finish_reason "stop"
    # 断言事件 type 顺序 == ["message_start","reasoning_delta","tool_event","content_delta","content_delta","title","done"]
    # done 含 finish_reason "stop", interrupted False, title "打个招呼"
    # sqlite: assistant 行 content=="你好", reasoning_content=="思", meta JSON 各字段正确；会话 title=="打个招呼"；并发锁已释放（再发一条不 409）
```

其余用例：
1. `test_thinking_flag_maps_to_body`：`thinking=False` → `fake.last_body["thinking"] == {"type":"disabled"}` 且无 `reasoning_effort`；`thinking=True` → `enabled` + `"high"`；`fake.last_body["stream"] is True` 且仅有一条 `system` 消息（内容匹配 `当前日期：\d{4}-\d{2}-\d{2}`）。
2. `test_title_fallback_first_20_chars`：首条消息、最后 chunk 无 title → 会话 title == 用户内容（空白折叠）前 20 字符；第二条消息的请求不含 `"title"` 键。
3. `test_history_context_plain_vs_tools`：先造两条历史消息（assistant 带 reasoning_content + meta.server_tool_calls）；`web_search=False` 时 `fake.last_body["messages"][1]` 无 `reasoning_content`/`server_tool_calls` 且无 `tools`；`web_search=True` 时两者都在且 `tools` 正确；`web_search=True, model="deepseek-v4-pro"` → 422 `web_search_unsupported`（未调上游）。
4. `test_validation`：空 content → 422 `content_required`；32769 字符 → 422 `too_long`；32768 → 200 SSE；`model="deepseek-reasoner"` → 422 `invalid_model`。
5. `test_upstream_errors_map`（参数化）：`stream_status` 401→error `invalid_key`；402→`insufficient_balance`；429→`rate_limited`；400+body `{"error":{"message":"This model's maximum context length is 1048576 tokens"}}`→`context_length`；500→`upstream_error`。每种：SSE 有 `error` 事件且无 `done`；user 消息仍在、无 assistant 行；锁已释放。
6. `test_midstream_error_chunk_keeps_partial_interrupted`：HTTP 200，先 reasoning_delta，再 `{"error":{"message":"The model failed..."},"choices":[]}` → assistant 行保留，`meta.interrupted is True`，最后事件 `error upstream_error`。
7. `test_empty_stream_deletes_placeholder`：只有 `[DONE]` 且无 finish_reason → 无 assistant 行；error `upstream_error`。
8. `test_regenerate_replaces_last_assistant`：已有 user+assistant(answer1)；POST `regenerate=True, content="ignored"` → 新 assistant id ≠ 旧 id，user 行仍 1 条，SSE 无新 user 消息；随后 GET messages 返回 2 条且 assistant 为新内容。
9. `test_regenerate_after_failed_attempt_last_is_user`：只有 user 消息 → `regenerate=True` 成功并生成 assistant。
10. `test_regenerate_empty_conversation_400`：空会话 → 400 `nothing_to_regenerate`。
11. `test_concurrency_409`：直接调用 `prepare_generation`（同一 user，先锁住一个 conv）→ 第二次对同会话/另一个会话均抛 `ServiceError(status=409, detail="generation_in_progress")` 且 `extra["conversation_id"]` 为第一个会话；释放后可再准备。
12. `test_client_disconnect_saves_interrupted`：直接调 `stream_generation(settings, prepared)`：手动 `agen = ...`；取到 `content_delta` 事件后 `await agen.aclose()` → 断言 DB assistant 行 `meta.interrupted is True` 且 content 为已产出部分；随后 `POST regenerate=True` 成功；再构造下一轮请求，`fake.last_body["messages"]` 不含该中断 assistant 消息。
13. `test_disconnect_with_reasoning_only_kept_and_immediately_removed_deleted`：1) 只产出 reasoning 后 `aclose()` → assistant 保留（content 为空、reasoning 非空、interrupted）；2) 在 `message_start` 后立即 `aclose()` → 无 assistant 行、锁已释放。
14. `test_other_user_404_and_unauthenticated_401`。

- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_messages.py tests/test_service.py -q`。
- [ ] **Step 3: 实现** `open_chat_stream`、`service.py`、`messages.py` 并在 `main.py` 挂载。
- [ ] **Step 4: 通过**：`uv run pytest -q` 全绿（含前序任务）。
- [ ] **Step 5: 提交**：`git commit -m "feat(backend): streaming generation, regenerate, stop, concurrency lock"`

---

### Task B9: 上线配置、CI 与文档（含前端托管）

**Files:**
- Create: `deploy/nginx.conf.example`, `.github/workflows/ci.yml`
- Modify: `README.md`

- [ ] **Step 1: Nginx 示例** `deploy/nginx.conf.example`：同源；`location / { try_files $uri /index.html; }`（静态目录指向 `frontend/dist`）；`location /api/ { proxy_pass http://127.0.0.1:8000; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; }`；SSE：`location ~ ^/api/conversations/[^/]+/messages$ { proxy_pass http://127.0.0.1:8000; proxy_http_version 1.1; proxy_buffering off; proxy_cache off; proxy_read_timeout 3600s; chunked_transfer_encoding on; proxy_set_header Host $host; }`；HTTPS 证书与 80→443 重定向以注释占位。
- [ ] **Step 2: CI** `.github/workflows/ci.yml`：`backend` job（ubuntu，uv，`uv sync --frozen`，`uv run pytest -q`，测试用 sqlite 不需要 MySQL）；`frontend` job（pnpm，`pnpm install --frozen-lockfile`，`pnpm test`，`pnpm run type-check`，`pnpm run build`）。
- [ ] **Step 3: README 部署一节**：`uv sync --frozen`；环境变量 `DATABASE_URL`、`APP_MASTER_KEY`、`COOKIE_SECURE=true`、`DEEPSEEK_BASE_URL`；`uv run alembic upgrade head`；`uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1`（每用户并发锁为进程内实现，须单 worker；多 worker 需改为 DB/Redis 锁）；前端 `pnpm build` 产物 `frontend/dist` 交给 Nginx；上线走 HTTPS（cookie `Secure`）。
- [ ] **Step 4: 本地整体冒烟**：`docker compose up -d mysql`；后端迁移并起服务；`cd frontend && pnpm dev`；配合前端 Task List 的手动联调清单走一遍。
- [ ] **Step 5: 提交**：`git add -A && git commit -m "chore: nginx example, CI and deployment docs"`

---

## 自检记录（后端）

- **覆盖**：B1 骨架/配置/健康检查；B2 安全原语；B3 模型与迁移；B4 Key 校验与 cookie 会话；B5 会话 CRUD；B6 请求体/上下文；B7 流解析与错误码；B8 发送/重新生成/停止/并发/落库；B9 上线/CI/文档。
- **类型一致性**：`tool_event` 为 `{event: {...}}`；`done` 为 `{finish_reason, interrupted, annotations, title, message_id}`；`MessageOut.meta` 对应 `{model, thinking_enabled, web_search_enabled, finish_reason, interrupted, annotations, server_tool_calls}`；`ServiceError(status, detail, extra)`；`SendMessageIn` 字段 `content/model/thinking/web_search/regenerate`。
- **Review Focus 对应测试**：1 → B8 #12/#13；2 → B8 #11；3 → B7 + B8 #5/#6；4 → B6 + B8 #2/#3；5 → B8 #12/#13 + #11（锁释放断言）。
