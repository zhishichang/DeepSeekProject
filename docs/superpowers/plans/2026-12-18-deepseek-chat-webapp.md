# DeepSeek 聊天助手网页端 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 做一个公开上线的类 DeepSeek 聊天网页：用户填自己的 DeepSeek API Key 即可多轮对话，SSE 流式输出、深度思考、联网搜索，聊天历史按 Key 存 MySQL。

**Architecture:** 单仓库两目录：`backend/`（FastAPI + SQLAlchemy async + MySQL，uv 管理）把 DeepSeek `/chat/completions` 流归一化为本站 SSE 并落库；`frontend/`（Vue3 + TS + Tailwind v4，Vite 构建，开发期代理 `/api`）。身份 = `sha256(api_key)`，Key 用主密钥 AES-GCM 加密存储，浏览器持 HttpOnly cookie 令牌。

**Tech Stack:** Python 3.12 / FastAPI / SQLAlchemy 2 async / Alembic / aiomysql / httpx / cryptography / pytest；Vue 3 / TypeScript / Vite / Tailwind CSS v4 (`@tailwindcss/vite`) / Pinia / vue-router / marked / highlight.js / katex / dompurify / lucide-vue-next / vitest。

**Spec:** `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md`（执行前先读）

## Global Constraints

- 模型白名单：`deepseek-flash`（默认）、`deepseek-v4-pro`。**不得使用** `deepseek-chat` / `deepseek-reasoner`（已停用）。
- 联网工具（`deepseek_web_search`、`deepseek_read_url`）仅在 `model == "deepseek-flash"` 时携带；`web_search=true` 且模型为 `deepseek-v4-pro` 时后端返回 422 `{"detail":"web_search_unsupported"}`，前端禁用开关并提示。
- 思考参数：开启 → `thinking: {"type":"enabled"}` + `reasoning_effort: "high"`；关闭 → `thinking: {"type":"disabled"}`（官方默认开启，必须显式关闭）。后端与前端默认值均为 `thinking=false`（与 DeepSeek 网页版一致，默认不深度思考）。
- API Key：永不写日志、永不回显给前端/响应体；库里只存 AES-GCM 密文与 `sha256(key)`；cookie 名 `uid`，`HttpOnly; SameSite=Lax; Path=/`，生产加 `Secure`（配置 `COOKIE_SECURE` 控制）；库中只存 `sha256(token)`。
- 单条用户输入上限 32768 字符（JS 用码点数校验），超限 HTTP 422 `{"detail":"too_long"}`。
- 每用户全局同时只允许 1 条生成中（进程内 `asyncio.Lock`，上线按单 worker 运行）；冲突返回 HTTP 409，body `{"detail":"generation_in_progress","conversation_id":"<id>"}`。
- 会话/消息接口越权一律 404（不区分不存在与不属于），body `{"detail":"not_found"}`。
- 本站 SSE 事件仅：`message_start`、`reasoning_delta`、`tool_event`、`content_delta`、`title`、`done`、`error`（字段见规格 6.4 与下方类型）。
- 错误码集合：`invalid_key`、`insufficient_balance`、`rate_limited`、`context_length`、`upstream_error`。
- 除当前日期外不传其他 system prompt（每次请求插入 `{"role":"system","content":"当前日期：YYYY-MM-DD"}`，按 `Asia/Shanghai` 动态计算）；不做自动摘要/截断；前端 localStorage 不存 Key。
- 前端 API 路径前缀 `/api`；包管理：后端 `uv`、前端 `pnpm`。
- 每个任务结束提交一次 git（仓库根 `/Users/zsc/Desktop/2601B/DeepSeekProject`，已 `git init`）。

## Review Focus

1. **用户在生成中途刷新/关闭页面、或点「停止生成」**：已生成内容必须保留并标「已中断」，之后「重新生成」能替换它，下一轮对话不把半截回答回传给模型。
2. **含 emoji / 中文 / 代理对的正文 + 联网引用 `start_index/end_index`（按 Unicode 码点）**：上标必须插在正确位置，不能错位或切坏字符。
3. **用户双击发送或在两个标签页同时发消息**：同一用户只能有一条生成中，第二条得到 409 中文提示而非重复写入用户消息或两条交错流。
4. **Key 失效（401）、余额不足（402）、限速（429）、上下文超长（400）、流中途上游报错**：分别落到正确错误码与中文提示，会话与已生成部分不丢。
5. **关闭「深度思考」或关闭「联网搜索」后再多轮对话**：关闭思考时必须显式 `thinking: disabled`；带 `tools` 时必须回传历史 `reasoning_content` + `server_tool_calls`，不带 `tools` 时两者都不得出现。

## 文件结构

```
.github/workflows/ci.yml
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
    deepseek.py    # fetch_balance, open_chat_stream
    chat/
      __init__.py
      context.py   # validate_send, build_request_body, build_upstream_messages
      parser.py    # parse_upstream_line, encode_sse, normalize_error
      service.py   # ServiceError, prepare_generation, stream_generation
    routers/
      __init__.py  session.py  conversations.py  messages.py
    main.py        # create_app
  tests/
    conftest.py  test_health.py  test_security.py  test_models.py  test_session.py
    test_conversations.py  test_context.py  test_parser.py  test_service.py  test_messages.py
frontend/
  package.json  vite.config.ts  tsconfig*.json  index.html  .env.example
  src/main.ts  src/App.vue  src/router.ts  src/style.css  src/types.ts
  src/api/http.ts  src/api/sse.ts  src/api/session.ts  src/api/conversations.ts
  src/stores/session.ts  src/stores/chat.ts
  src/lib/citations.ts  src/lib/markdown.ts
  src/components/Sidebar.vue  KeyGate.vue  ChatView.vue  MessageList.vue  MessageItem.vue
                 ReasoningBlock.vue  ToolSteps.vue  MarkdownBody.vue  Composer.vue  ErrorBanner.vue
  src/pages/HomeView.vue  src/pages/ChatPage.vue
  src/__tests__/sse.spec.ts  citations.spec.ts  markdown.spec.ts
deploy/nginx.conf.example
README.md
```

共享类型（前端 `src/types.ts`，与后端 schemas 对齐）：

```ts
export type ModelId = 'deepseek-flash' | 'deepseek-v4-pro'
export type ErrorCode = 'invalid_key' | 'insufficient_balance' | 'rate_limited' | 'context_length' | 'upstream_error'
export interface Balance { currency: string; total_balance: string }
export interface SessionInfo { authenticated: boolean; balance: Balance[] | null }
export interface Conversation { id: string; title: string; created_at: string; updated_at: string }
export interface Citation { type: 'url_citation'; url_citation: { url: string; title: string; start_index: number; end_index: number } }
export interface SourceItem { url: string; title?: string; snippet?: string; site_name?: string; site_icon?: string; published_at?: string }
export interface MessageMeta {
  model: ModelId; thinking_enabled: boolean; web_search_enabled: boolean
  finish_reason: string | null; interrupted: boolean
  annotations: Citation[]; server_tool_calls: unknown[]
}
export interface Message {
  id: string; role: 'user' | 'assistant'; content: string; reasoning_content: string | null
  meta: MessageMeta | null; created_at: string
}
export interface ToolEvent {
  type: 'step_reasoning_done' | 'call_started' | 'call_completed'
  step: number; call?: number; status?: string
  action?: { type?: string; queries?: string[]; url?: string }
  sources?: SourceItem[]; page?: { url: string; title?: string }; error?: { code?: string }
}
export type SseEvent =
  | { type: 'message_start'; user_message_id: string; assistant_message_id: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_event'; event: ToolEvent }
  | { type: 'content_delta'; text: string }
  | { type: 'title'; title: string }
  | { type: 'done'; finish_reason: string | null; interrupted: boolean; annotations: Citation[]; title: string | null; message_id: string }
  | { type: 'error'; code: ErrorCode; message: string }
```

---

### Task 1: 仓库骨架与本地开发环境

**Files:**
- Create: `backend/pyproject.toml`, `backend/app/__init__.py`, `backend/app/config.py`, `backend/app/main.py`, `backend/.env.example`, `backend/tests/__init__.py`, `backend/tests/conftest.py`, `backend/tests/test_health.py`, `frontend/*`（Vite 脚手架 + Tailwind）, `frontend/src/App.vue`（占位）、`docker-compose.yml`, `.gitignore`, `README.md`

**Interfaces:**
- Produces:
  - `app.config.Settings(BaseSettings)`：`database_url: str = "mysql+aiomysql://root:root@127.0.0.1:3307/deepseek_chat"`、`app_master_key: str = ""`、`deepseek_base_url: str = "https://api.deepseek.com"`、`cookie_secure: bool = False`、`session_ttl_days: int = 30`、`max_conversations: int = 200`、`user_message_limit: int = 32768`；`env_file=".env"`, `extra="ignore"`。
  - `app.main.create_app(settings: Settings | None = None) -> FastAPI`：把 settings 存 `app.state.settings`；`lifespan` 中建 engine/sessionmaker 存 `app.state.sessionmaker`，若 `database_url` 以 `sqlite` 开头则 `Base.metadata.create_all`；挂 `GET /api/health` → `{"status":"ok"}`。
  - `tests/conftest.py` 提供 `app_settings`（`tmp_path` 下的 sqlite 文件库 + 固定测试主密钥）与 `client`（`with TestClient(create_app(app_settings)) as c: yield c`）两个 fixture。

- [ ] **Step 1: 提交已有文档为基线并初始化后端**

```bash
cd /Users/zsc/Desktop/2601B/DeepSeekProject && git add docs && git commit -m "docs: design spec"
mkdir -p backend/app backend/tests frontend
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

- [ ] **Step 4: 初始化前端工程**

```bash
cd ../frontend && pnpm create vite@latest . --template vue-ts
pnpm install
pnpm add vue-router pinia marked highlight.js katex dompurify lucide-vue-next
pnpm add -D tailwindcss @tailwindcss/vite vitest @vue/test-utils jsdom
```

- `vite.config.ts`：`plugins: [vue(), tailwindcss()]`；`resolve.alias { '@': '/src' }`；`server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8000' } }`；`test: { environment: 'jsdom' }`（从 `vitest/config` 导入 `defineConfig`）。
- `src/style.css`：`@import "tailwindcss";` `@import "katex/dist/katex.min.css";` `@import "highlight.js/styles/github.css";`；`main.ts` 引入 `style.css`；`App.vue` 先留最小占位（显示 "DeepSeek 聊天助手"）。
- `package.json` scripts：`"test": "vitest run"`、`"type-check": "vue-tsc --noEmit"`。

- [ ] **Step 5: docker-compose、.gitignore、README**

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

- [ ] **Step 6: 验证并提交**

```bash
cd ../backend && uv run pytest -q                         # 1 passed
cd ../frontend && pnpm run type-check && pnpm run build   # 均成功
cd .. && git add -A && git commit -m "chore: repo skeleton for backend and frontend"
```

---

### Task 2: 安全原语（哈希、AES-GCM、令牌）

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

### Task 3: 数据模型、Alembic 迁移与测试库

**Files:**
- Create: `backend/app/db.py`, `backend/app/models.py`, `backend/alembic.ini`, `backend/alembic/env.py`, `backend/alembic/script.py.mako`, `backend/alembic/versions/0001_initial.py`, `backend/tests/test_models.py`
- Modify: `backend/app/main.py`（用 `db.make_engine/make_sessionmaker`）, `backend/tests/conftest.py`（加 `db_path`、`db_session` fixture）

**Interfaces:**
- `app.db.make_engine(url) -> AsyncEngine`（sqlite 用 `StaticPool` 或文件库默认即可；mysql `pool_pre_ping=True, pool_recycle=3600`）、`make_sessionmaker(engine) -> async_sessionmaker[AsyncSession]`（`expire_on_commit=False`）、`Base(DeclarativeBase)`。
- 模型（SQLAlchemy 2 `Mapped`/`mapped_column`）：
  - `User`：`id: str` PK（64）、`api_key_encrypted: bytes`（LargeBinary）、`created_at`、`last_seen_at`。
  - `BrowserSession`：`token_hash: str` PK（64）、`user_id: str` FK `users.id` ondelete CASCADE、`expires_at`。
  - `Conversation`：`id: str` PK（36 uuid4）、`user_id` FK、`title: str`（255，默认 `"新对话"`）、`created_at`、`updated_at`；索引 `(user_id, updated_at)`。
  - `Message`：`id: str` PK（36）、`conversation_id` FK ondelete CASCADE、`role: str`（16）、`content`（`Text().with_variant(mysql.MEDIUMTEXT(), "mysql")`）、`reasoning_content`（同上，nullable）、`meta: dict | None`（`JSON`）、`created_at`；索引 `(conversation_id, created_at)`。
- `settings.sessionmaker` 存于 `app.state.sessionmaker`。

- [ ] **Step 1: 写失败测试** `backend/tests/test_models.py`：用 `db_session`（aiosqlite 文件库，`Base.metadata.create_all`）插入 User、BrowserSession、Conversation、两条 Message（assistant 的 `meta={"interrupted": True}`），commit 后重新查询断言：默认标题 `"新对话"`；删 Conversation 后 Message 数为 0（级联）；`meta["interrupted"] is True`；`reasoning_content is None` 可存。
- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_models.py -q`。
- [ ] **Step 3: 实现 `db.py`、`models.py`**；`uv run pytest tests/test_models.py -q` → PASS。
- [ ] **Step 4: Alembic**：`uv run alembic init alembic`；`env.py` 用 `create_app().state.settings`? 否 —— 直接 `Settings().database_url` 把 `+aiomysql` 换成 `+pymysql` 同步迁移，`target_metadata = Base.metadata`；`uv run alembic revision --autogenerate -m "initial schema"` 生成 `0001_initial.py`（四张表，utf8mb4）。验证：`docker compose up -d mysql && sleep 8 && uv run alembic upgrade head && docker compose exec -T mysql mysql -uroot -proot deepseek_chat -e "SHOW TABLES"` → 列出 4 张表。
- [ ] **Step 5: 提交**：`git add backend && git commit -m "feat(backend): models and initial migration"`

---

### Task 4: DeepSeek 余额校验、登录会话 API（cookie）

**Files:**
- Create: `backend/app/deepseek.py`, `backend/app/schemas.py`, `backend/app/deps.py`, `backend/app/routers/__init__.py`, `backend/app/routers/session.py`, `backend/tests/test_session.py`
- Modify: `backend/app/main.py`（挂载 session router）, `backend/tests/conftest.py`（加 `fake_deepseek`）

**Interfaces:**
- `app.deepseek.fetch_balance(api_key: str, base_url: str) -> tuple[int, list[BalanceInfo] | None]`：`GET {base_url}/user/balance`（`httpx.AsyncClient(timeout=20)`，header `Authorization: Bearer <key>`）；200 → `(200, [{"currency":..., "total_balance":...}, ...])`（取 `balance_infos` 的 `currency`、`total_balance`）；非 200 → `(status, None)`；`httpx.HTTPError` → `(0, None)`。`BalanceInfo = TypedDict("BalanceInfo", {"currency": str, "total_balance": str})`。
- `app.deps`：`COOKIE_NAME = "uid"`；`get_settings(request) -> Settings`；`get_db(request) -> AsyncIterator[AsyncSession]`（`async with request.app.state.sessionmaker() as s: yield s`）；`require_user(request: Request, db: DbSessionDep, settings: SettingsDep) -> User`（cookie → `hash_key(token)` 查 `browser_sessions` 且 `expires_at > utcnow` → 取 User；否则 401 `{"detail":"not_authenticated"}`）；`set_uid_cookie(response, token, settings)`（`max_age=settings.session_ttl_days*86400, httponly=True, samesite="lax", secure=settings.cookie_secure, path="/"`）；`clear_uid_cookie(response)`（`delete_cookie(COOKIE_NAME, path="/")`）。
- `app.schemas`：`SessionStartIn(api_key: str)`、`BalanceOut(currency: str, total_balance: str)`、`SessionOut(authenticated: bool, balance: list[BalanceOut] | None)`、`DetailOut(detail: str)`（Conversation/Message 相关 schema 在 Task 5/8 加进同一文件）。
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

`tests/conftest.py` 加 `db_path(tmp_path) -> str`（与 `app_settings` 同一路径，可把 `app_settings` 的路径存到 `app_settings.database_url` 里解析）。

- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_session.py -q` → 404。
- [ ] **Step 3: 实现** `deepseek.py`（仅 `fetch_balance`）、`schemas.py`、`deps.py`、`routers/session.py`，`main.py` 挂载。
- [ ] **Step 4: 通过**：`uv run pytest -q` 全绿。
- [ ] **Step 5: 提交**：`git commit -m "feat(backend): API key login session with encrypted key storage"`

---

### Task 5: 会话 CRUD 与归属校验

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

### Task 6: 上游请求体与上下文规则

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

### Task 7: 上游流解析与错误归一化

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

### Task 8: 流式对话服务层（发送 / 重新生成 / 停止 / 并发 / 落库）

**Files:**
- Create: `backend/app/chat/service.py`, `backend/app/routers/messages.py`, `backend/tests/test_service.py`, `backend/tests/test_messages.py`
- Modify: `backend/app/deepseek.py`（加 `open_chat_stream` + `ChatStream`）, `backend/app/schemas.py`（加 `SendMessageIn`）, `backend/app/main.py`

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
    4. 并发：模块级 `_locks: dict[str, asyncio.Lock]`；`lock = _locks.setdefault(user.id, asyncio.Lock())`；若 `lock.locked()` → 409 `generation_in_progress`，`extra={"conversation_id": lock_owner[user.id]}`（另有 `_lock_owner: dict[str, str]`）；否则 `await lock.acquire()`，`_lock_owner[user.id] = conv_id`。此后任何异常都要 `release_lock(user.id)`。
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
    - `_finalize(settings, prepared, *, reasoning, content, interrupted, finish_reason, annotations, server_tool_calls, tool_events, title) -> str | None`：新 session：取 assistant 消息与会话；若 `reasoning == "" and content == ""` → 删占位；否则写 `content`、`reasoning_content=reasoning or None`、`meta = {"model": model, "thinking_enabled": thinking, "web_search_enabled": web_search, "finish_reason": finish_reason, "interrupted": interrupted, "annotations": annotations or [], "server_tool_calls": server_tool_calls or []}`（`server_tool_calls` 含 signature 原样保存）；`conv.updated_at = utcnow()`；若 `should_title` 且 `conv.title == "新对话"`：`new_title = (title or "").strip()[:100]`，为空则 `re.sub(r"\s+", " ", user_content).strip()[:20]`，非空则写入 `conv.title`并返回之。commit。
- 路由 `POST /api/conversations/{conversation_id}/messages`：`require_user`；`data: SendMessageIn`；调 `prepare_generation`；`ServiceError` → `JSONResponse(status_code=e.status, content={"detail": e.detail, **(e.extra or {})})`；成功 → `StreamingResponse(stream_generation(settings, prepared), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})`。
- 测试 `tests/conftest.py` 扩展 `fake_deepseek`：`stream_lines: list[str] | None`、`stream_status: int = 200`、`stream_error_body: str = ""`、`last_body: dict | None`；monkeypatch `app.chat.service.open_chat_stream` 为 async generator 返回预设行（若 `stream_status != 200` 抛 `UpstreamStatusError`）。辅助 `parse_sse(text: str) -> list[dict]`（按 `\n\n` 与 `data: ` 解析）。

- [ ] **Step 1: 写失败测试** `test_messages.py` / `test_service.py`（helper：登录、POST 建会话、`make_chunk` 构造上游行）：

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
11. `test_concurrency_409`：在 `asyncio` 测试中直接调用 `prepare_generation`（同一 user，先锁住一个 conv）→ 第二次对同会话/另一个会话均抛 `ServiceError(status=409, detail="generation_in_progress")` 且 `extra["conversation_id"]` 为第一个会话；释放后可再准备。
12. `test_client_disconnect_saves_interrupted`：直接调 `stream_generation(settings, prepared)`：手动 `agen = ...`；取到 `content_delta` 事件后 `await agen.aclose()` → 断言 DB assistant 行 `meta.interrupted is True` 且 content 为已产出部分；随后 `POST regenerate=True` 成功；再构造下一轮请求，`fake.last_body["messages"]` 不含该中断 assistant 消息。
13. `test_disconnect_with_reasoning_only_kept_and_immediately_removed_deleted`：1) 只产出 reasoning 后 `aclose()` → assistant 保留（content 为空、reasoning 非空、interrupted）；2) 在 `message_start` 后立即 `aclose()` → 无 assistant 行、锁已释放。
14. `test_other_user_404_and_unauthenticated_401`。

- [ ] **Step 2: 确认失败**：`uv run pytest tests/test_messages.py tests/test_service.py -q`。
- [ ] **Step 3: 实现** `open_chat_stream`、`service.py`、`messages.py` 并在 `main.py` 挂载。
- [ ] **Step 4: 通过**：`uv run pytest -q` 全绿（含前序任务）。
- [ ] **Step 5: 提交**：`git commit -m "feat(backend): streaming generation, regenerate, stop, concurrency lock"`

---

### Task 9: 前端基础（类型、HTTP 封装、SSE 解析器、路由）

**Files:**
- Create: `frontend/src/types.ts`（见上）, `frontend/src/api/http.ts`, `frontend/src/api/sse.ts`, `frontend/src/api/session.ts`, `frontend/src/api/conversations.ts`, `frontend/src/router.ts`, `frontend/src/__tests__/sse.spec.ts`
- Modify: `frontend/src/main.ts`（`createPinia()` + `router`）、`frontend/src/App.vue`（`<router-view/>`）

**Interfaces:**
- `http.ts`：`class ApiError extends Error { status: number; detail: string }`；`async function api<T>(path: string, init?: RequestInit): Promise<T>`：`fetch('/api' + path, { credentials: 'same-origin', headers: {'Content-Type':'application/json', ...init?.headers}, ...init })`；`!res.ok` → 解析 JSON `detail` 抛 `ApiError`；204 → `undefined as T`；否则 `res.json()`。
- `sse.ts`：`class SseHttpError extends Error { status: number; detail: string; conversationId?: string }`；`interface SseHandler { onEvent(e: SseEvent): void; onError?(err: unknown): void }`；`async function streamSse(path: string, body: unknown, handler: SseHandler, signal?: AbortSignal): Promise<void>`：POST JSON `Accept: text/event-stream`；`!res.ok` → 读 JSON，`handler.onError(new SseHttpError(status, detail, json.conversation_id))`；否则 `res.body!.getReader()` + `new TextDecoder()`（`decode(chunk, {stream: true})`），按 `\n` 累积行，`line.startsWith('data:')` 时 `JSON.parse(line.slice(5).trim())` 并 `handler.onEvent`；`AbortError` 静默返回（不调 `onError`）；其他网络错误 → `handler.onError(err)`。
- `session.ts`：`getSession(): Promise<SessionInfo>`、`login(apiKey: string): Promise<SessionInfo>`（POST）、`logout(): Promise<void>`（DELETE）。
- `conversations.ts`：`listConversations(): Promise<Conversation[]>`（解包 `items`）、`createConversation(): Promise<Conversation>`、`renameConversation(id, title): Promise<Conversation>`、`deleteConversation(id): Promise<void>`、`getMessages(id): Promise<Message[]>`（解包 `items`）、`sendMessage(id, body: {content: string; model: ModelId; thinking: boolean; web_search: boolean}, handler, signal)`、`regenerate(id, body: {model: ModelId; thinking: boolean; web_search: boolean}, handler, signal)`。
- `router.ts`：`/` → `HomeView`，`/c/:id` → `ChatPage`（组件在 Task 10 建，先用占位组件 `<div>Home</div>` 防止编译失败，Task 10 换成实际页面）。

- [ ] **Step 1: 写失败测试** `sse.spec.ts`：
  - 用 `new Response(new ReadableStream({start(c){ c.enqueue(enc.encode('data: {"type":"reasoning_delta","text":"思')) ; c.enqueue(enc.encode('考"}\n\ndata: {"type":"done","finish_reason":"stop","interrupted":false,"annotations":[],"title":null,"message_id":"m1"}\n\n')); c.close() }}), {status:200})` stub `globalThis.fetch` → 收集事件，2 个事件、中文不损坏。
  - 409：`new Response(JSON.stringify({detail:'generation_in_progress', conversation_id:'c1'}), {status:409})` → `onError` 收到 `SseHttpError`，`status===409`、`conversationId==='c1'`。
  - AbortController 已 abort 或 abort 后 fetch 抛 `DOMException('Aborted','AbortError')` → `onError` 不被调用。
- [ ] **Step 2: 确认失败**：`cd frontend && pnpm test`。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 通过**：`pnpm test && pnpm type-check`。
- [ ] **Step 5: 提交**：`git commit -m "feat(frontend): api client, SSE reader and router"`

---

### Task 10: 登录态 store、Key 输入页、侧边栏与页面外壳

**Files:**
- Create: `frontend/src/stores/session.ts`, `frontend/src/stores/chat.ts`（本任务只含会话列表部分）, `frontend/src/components/KeyGate.vue`, `frontend/src/components/Sidebar.vue`, `frontend/src/pages/HomeView.vue`, `frontend/src/pages/ChatPage.vue`
- Modify: `frontend/src/App.vue`, `frontend/src/router.ts`

**Interfaces:**
- `useSessionStore()`：state `authenticated: boolean | null`（null=探测中）、`balance: Balance[] | null`；actions `fetchSession()`（`getSession()` → 写 authenticated/balance；网络错误 → authenticated=false）、`login(apiKey: string): Promise<boolean>`（成功更新 state 返回 true；`ApiError` 400 `invalid_key` → `error='API Key 无效，请检查后重试'`；`invalid_key_format` → `'请输入有效的 API Key'`；502/其他 → `'服务暂时不可用，请稍后重试'`；返回 false）、`logout()`（`api.logout()` 后 `authenticated=false`、`balance=null` 并清 chat store）。
- `useChatStore()`（本任务部分）：state `conversations: Conversation[]`；actions `loadConversations()`、`createConversation(): Promise<Conversation>`（POST 后插入列表顶部）、`renameConversation(id, title)`、`deleteConversation(id)`。
- `KeyGate.vue`：全屏居中卡片；标题「DeepSeek 聊天助手」；密码输入框（可切换明文）+「开始使用」按钮（加载中禁用）；说明「仅用于代你调用 DeepSeek API，加密保存在服务器，可随时更换。」；链接 `https://platform.deepseek.com/api_keys` 新窗口；错误红字显示。
- `Sidebar.vue`：props `conversations: Conversation[]`、`activeId?: string | null`、`balance: Balance[] | null`；emits `new`、`rename(id, title)`、`delete(id)`、`change-key`。顶部「新建对话」按钮；会话列表（当前项高亮；hover 出现重命名/删除图标；重命名为行内输入，Enter 提交 / Esc 取消；删除 `window.confirm('确定删除这个对话吗？')`）；底部显示余额（`balance?.[0]` → `{currency} {total_balance}`）与「更换 API Key」按钮。
- `App.vue`：`onMounted(() => session.fetchSession())`；`authenticated !== true` → 渲染 `KeyGate`（`login` 成功后自动切换到主界面）；否则渲染含侧边栏的布局（`<Sidebar>` + `<router-view>`；窄屏侧边栏为抽屉，`Menu` 图标按钮切换）。
- `HomeView.vue`：无会话时居中欢迎「有什么可以帮您？」+ `Composer`（Task 12 接入，本任务占位文字）。
- `ChatPage.vue`：读 `route.params.id`，本任务占位显示「会话 {id}」。

- [ ] **Step 1: 实现**上述文件（UI 层以类型与手动核对为准）。
- [ ] **Step 2: 验证**：`pnpm type-check && pnpm build` 通过；手动核对（后端运行中）：未登录见 KeyGate；错误 Key 提示「API Key 无效，请检查后重试」；有效 Key（可先临时用假后端或真实 Key）进入首页、侧边栏显示余额；刷新仍保持；新建/重命名/删除会话生效；「更换 API Key」回到 KeyGate。
- [ ] **Step 3: 提交**：`git commit -m "feat(frontend): session store, key gate, sidebar and app shell"`

---

### Task 11: 引用码点映射、来源提取与 Markdown 渲染

**Files:**
- Create: `frontend/src/lib/citations.ts`, `frontend/src/lib/markdown.ts`, `frontend/src/components/MarkdownBody.vue`, `frontend/src/components/ToolSteps.vue`, `frontend/src/__tests__/citations.spec.ts`, `frontend/src/__tests__/markdown.spec.ts`

**Interfaces:**
- `citations.ts`：
  - `type SourceRef = { index: number; url: string; title: string }`
  - `extractSources(serverToolCalls: unknown[], toolEvents: ToolEvent[]): SourceItem[]`：收集 `toolEvents` 中 `call_completed.sources`、`serverToolCalls[].calls[].sources` 的每个 source，以及 `page`（转 `{url, title}`）；按 `url` 去重保持首次出现顺序。
  - `insertCitationMarkers(content: string, annotations: Citation[], sources: SourceItem[]): { text: string; refs: SourceRef[] }`：
    - 码点数组 `cps = Array.from(content)`；对每个 annotation 取 `url_citation`；过滤 `0 <= start < end <= cps.length`；按 `end` 升序（同 `end` 按 `start` 升序）；同一 URL 复用同一编号（按首次出现顺序 1..N）；同一 `end` 的多个引用合并成 `[[cite:1,2]]`；用 `delta` 修正后续插入位置（在原始码点位置 `end + deltaBefore` 插入）；返回插入后的字符串与 `refs`（`{index, url, title}`，按编号顺序）。
    - `sources` 参数：若该 URL 在 `sources` 中有标题则用其 `title`（否则用 annotation 的 `title`）。
  - `sourceCounts(events: ToolEvent[]): { searches: number; pages: number }`：`call_completed` 中带 `sources` 的计 `searches`，带 `page` 的计 `pages`。
- `markdown.ts`：`renderMarkdown(text: string): string`：`marked.use(citeExtension)`（块级 `marked.use({extensions:[...]})`：inline tokenizer 匹配 `/^\[\[cite:([\d,]+)\]\]/`，renderer 输出 `<sup class="cite">` 内多个 `<a class="cite-link" href="#src-{n}" data-cite="{n}">[{n}]</a>` 以逗号分隔；`href` 只指向页内来源锚点，不直接外链——避免 URL 注入）；`marked.parse(text, {gfm: true, breaks: true})`；代码块用 `highlight.js`（`hljs.highlightAuto(code).value`，`<pre><code class="hljs language-{lang}">`）；**然后 `DOMPurify.sanitize(html, {ADD_ATTR: ['target']})`**；公式不在此处理。
- `MarkdownBody.vue`：props `content: string`；`v-html="renderMarkdown(content)"`；`watch(content)` 后 `nextTick` 调 `katex.renderMathInElement(el, {delimiters: [{left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},{left:'$',right:'$',display:false},{left:'\\(',right:'\\)',display:false}], throwOnError:false})`。
- `ToolSteps.vue`：props `events: ToolEvent[]`、`sources: SourceItem[]`、`streaming: boolean`；流式中显示「正在搜索… / 正在阅读…」（据最近未完成 `call_started` 的 `action.type` 与 `queries`/`url`）；完成后摘要「已搜索 {searches} 次 · 已读取 {pages} 个网页」（`sourceCounts`）；来源卡片列表（每个 `<li :id="'src-' + (i+1)">` 标题链接新窗口、`site_name`、`snippet` 截断）。`events` 为空且 sources 为空时不渲染。

- [ ] **Step 1: 写失败测试** `citations.spec.ts`：
  - `insertCitationMarkers("😀你好世界", [ann(1,3,"https://a.com","A")], [])` → `text === "😀你好[[cite:1]]世界"`，`refs.length===1`。
  - 两处不同 URL → `[[cite:1]]`、`[[cite:2]]`；同 URL 第二次 → 仍 `[[cite:1]]`；同一 `end` 两个 URL → `[[cite:1,2]]`；越界（end=99）跳过；`start >= end` 跳过。
  - `extractSources`：两个步骤（search sources 含重复 URL + read_url page）→ 去重且保持顺序，page 也有条目。
  - `sourceCounts`：3 个 `call_completed`（2 个带 sources、1 个带 page）→ `{searches:2, pages:1}`。
  `markdown.spec.ts`：`renderMarkdown("**hi**\n\n```ts\nconst a=1\n```\n[[cite:1]]")` 含 `<strong>hi</strong>`、`class="hljs`、`<sup class="cite">`、`data-cite="1"`；`renderMarkdown("<script>alert(1)</script><img src=x onerror=alert(2)>")` → 不含 `<script`、不含 `onerror`；普通 HTML 链接被净化属性保留 `href`。
- [ ] **Step 2: 确认失败**：`pnpm test`。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 通过**：`pnpm test && pnpm type-check`。
- [ ] **Step 5: 提交**：`git commit -m "feat(frontend): citation mapping, source extraction and safe markdown rendering"`

---

### Task 12: 聊天状态机、消息渲染、输入框与对话页

**Files:**
- Create: `frontend/src/components/Composer.vue`, `MessageList.vue`, `MessageItem.vue`, `ReasoningBlock.vue`, `ErrorBanner.vue`, `ChatView.vue`
- Modify: `frontend/src/stores/chat.ts`（加消息与流式部分）, `frontend/src/pages/HomeView.vue`, `frontend/src/pages/ChatPage.vue`, `frontend/src/App.vue`（如需）

**Interfaces:**
- `useChatStore()` 新增 state：`conversationId: string | null`、`messages: Message[]`、`streaming: boolean`、`live: { id: string; reasoning: string; content: string; toolEvents: ToolEvent[]; annotations: Citation[]; title: string | null } | null`、`error: { code: ErrorCode; message: string; retryable: boolean } | null`、`settings: { model: ModelId; thinking: boolean; webSearch: boolean }`（默认 `{model:'deepseek-flash', thinking:false, webSearch:false}`；读写 localStorage `dschat:settings`，不存 Key）。内部 `abort: AbortController | null`。
  - actions：
    - `loadMessages(id)` → `messages = await getMessages(id); conversationId = id; error = null`。
    - `send(content: string)`：`streaming` 或空内容返回；清 error；若 `!conversationId` 先 `createConversation()` 并 `router.replace('/c/' + id)`；乐观 push user 消息（`id: 'tmp-user'`）；初始化 `live`（`id: ''`）、`streaming = true`、`abort = new AbortController()`；调 `sendMessage(conversationId, {content, model, thinking, web_search: webSearch}, { onEvent: handleEvent, onError: (e) => handleStreamError(e) }, abort.signal)`；`finally`：若因 abort（`stop()` 设置 `stoppedByUser`），`await sleep(200)` 后 `loadMessages(conversationId)`；无论如何 `streaming = false; live = null; abort = null; loadConversations()`。
    - `handleEvent(e)`：`message_start` → 临时 user 消息 id 改为 `e.user_message_id`；push assistant 占位消息到 `messages`（`id=e.assistant_message_id, role:'assistant', content:'', reasoning_content:'', meta:null, created_at: now`），`live.id = e.assistant_message_id`；`reasoning_delta` → `live.reasoning += e.text`；`content_delta` → `live.content += e.text`；`tool_event` → `live.toolEvents.push(e.event)`；`title` → `live.title = e.title` 并把列表中该会话 `title` 更新为 `e.title`；`done` → 更新对应消息 `meta = {model, thinking_enabled, web_search_enabled, finish_reason: e.finish_reason, interrupted: e.interrupted, annotations: e.annotations, server_tool_calls: []}`、`reasoning_content = live.reasoning || null`、`content = live.content`、`title` 用 `e.title`；`error` → 设置 `error`（`{code: e.code, message: e.message, retryable: e.code !== 'invalid_key' && e.code !== 'insufficient_balance'}`；`insufficient_balance` 额外带 `topUpUrl`）。
    - `handleStreamError(err)`：`SseHttpError` 409 → `error = {code:'upstream_error', message:'上一条回答还在生成中', retryable:false}`；其他 `SseHttpError`/`ApiError`/网络 → `error = {code:'upstream_error', message:'网络异常，请稍后重试', retryable:true}`。
    - `regenerate()`：非 streaming 且 `conversationId` 存在；清 error；若末尾是 assistant 且非空则从 `messages` 移除；重置 `live`/`streaming`/`abort`；调 `regenerate(conversationId, {model, thinking, web_search: webSearch}, ...)`；收尾同 `send`（停止后同样 reload）。
    - `stop()`：`abort?.abort()`。
    - `clearError()`。
- `Composer.vue`：`<textarea>` 自增高；Enter 发送、Shift+Enter 换行、`e.isComposing` 时不发送；码点数 > 32768 时禁止发送并提示「消息不能超过 32768 个字符」；发送按钮：空闲为发送图标（空内容禁用），`streaming` 时变为「停止生成」（`Square` 图标，emit `stop`）；工具条：两个胶囊开关「深度思考」「联网搜索」（激活态高亮），模型下拉标签 `DeepSeek-V4.1-Flash`（`deepseek-flash`）/ `DeepSeek-V4-Pro`（`deepseek-v4-pro`）；模型切到 `deepseek-v4-pro` 时 `webSearch` 自动置 false 且联网按钮 disabled + `title="联网搜索仅支持 deepseek-flash"`；开关状态写回 chat store `settings`（持久化）。
- `MessageItem.vue`：props `message: Message`、`isLastAssistant: boolean`、`streaming: boolean`、`live?: {...}`（流式覆盖 reasoning/content/toolEvents）；emits `regenerate`、`copy`。user：右侧气泡 `whitespace-pre-wrap`；assistant：`ReasoningBlock`（`reasoning_content` 或 live.reasoning 非空时）、`ToolSteps`（`meta?.server_tool_calls` → `extractSources`，`live.toolEvents` 或由 server_tool_calls 平铺的事件 + `sourceCounts`）、`MarkdownBody`（`insertCitationMarkers(content, annotations, sources)` 的 `text` 给 MarkdownBody，`refs` 传给 ToolSteps 渲染来源卡片带 `id="src-{n}"`）、`interrupted` 时灰色「已中断」标签；hover 操作条：复制（`navigator.clipboard.writeText` 后 2 秒显示「已复制」）、`isLastAssistant && !streaming` 时显示「重新生成」按钮（emit）。
- `ReasoningBlock.vue`：props `text: string`、`streaming: boolean`；`expanded` 初始 `streaming`；`watch(streaming, (v, old) => { if (old && !v) expanded = false })`；标题 `streaming ? '思考中…' : '已深度思考'`；点击切换；正文 `whitespace-pre-wrap text-sm text-gray-500`。
- `ErrorBanner.vue`：props `error`；显示 message；`retryable` 时显示「重试」按钮 emit `retry`；`code === 'invalid_key'` 显示「重新填写 Key」按钮 emit `change-key`；`code === 'insufficient_balance'` 显示充值链接 `https://platform.deepseek.com/top_up`。
- `MessageList.vue`：渲染 `messages`（若流式中，最后占位消息从 `live` 取实时字段）；新内容时若用户未上滚则 `scrollIntoView` 到底；用户上滚后显示「回到底部」按钮。
- `ChatView.vue`：props 无，用 `useRoute()`；`watch(() => route.params.id, id => { if (id) loadMessages(id); else { conversationId=null; messages=[] } }, {immediate:true})`；`ErrorBanner`（`retry` → `regenerate()`，`change-key` → `session.logout()`）；`MessageList`（`@regenerate="regenerate"`）；`Composer`（`@send="send"`，`@stop="stop"`）。
- `HomeView.vue`：`conversationId=null, messages=[]`；居中标题「有什么可以帮您？」+ `Composer`；发送时走 `send`（内部自动建会话并跳转）。
- `ChatPage.vue`：渲染 `ChatView`。

- [ ] **Step 1: 实现**。
- [ ] **Step 2: 验证**：`pnpm type-check && pnpm build` 通过。
- [ ] **Step 3: 手动联调清单**（需后端 + 真实 DeepSeek Key）：普通对话流式；关闭/开启深度思考（关闭时不出现思考块）；联网搜索出现搜索状态、来源卡片、正文上标且 emoji 文本位置正确；停止生成保留并标「已中断」，刷新后仍在；重新生成替换上一条；余额不足（可用空 Key 模拟/改小额度）提示充值；无效 Key 提示重填；刷新后历史/思考/来源/上标恢复；两个标签页同时发 → 第二个提示「上一条回答还在生成中」；窄屏（375px）可用、无横向滚动。
- [ ] **Step 4: 提交**：`git commit -m "feat(frontend): chat state machine, streaming rendering, composer, stop and regenerate"`

---

### Task 13: 上线配置、CI 与文档

**Files:**
- Create: `deploy/nginx.conf.example`, `.github/workflows/ci.yml`
- Modify: `README.md`

- [ ] **Step 1: Nginx 示例** `deploy/nginx.conf.example`：同源；`location / { try_files $uri /index.html; }`；`location /api/ { proxy_pass http://127.0.0.1:8000; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; }`；SSE：`location ~ ^/api/conversations/[^/]+/messages$ { proxy_pass http://127.0.0.1:8000; proxy_http_version 1.1; proxy_buffering off; proxy_cache off; proxy_read_timeout 3600s; chunked_transfer_encoding on; proxy_set_header Host $host; }`；HTTPS 证书与 80→443 重定向以注释占位。
- [ ] **Step 2: CI** `.github/workflows/ci.yml`：`backend` job（ubuntu，uv，`uv sync --frozen`，`uv run pytest -q`，测试用 sqlite 不需要 MySQL）；`frontend` job（pnpm，`pnpm install --frozen-lockfile`，`pnpm test`，`pnpm run type-check`，`pnpm run build`）。
- [ ] **Step 3: README 部署一节**：`uv sync --frozen`；环境变量 `DATABASE_URL`、`APP_MASTER_KEY`、`COOKIE_SECURE=true`、`DEEPSEEK_BASE_URL`；`uv run alembic upgrade head`；`uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1`（每用户并发锁为进程内实现，须单 worker；多 worker 需改为 DB/Redis 锁）；前端 `pnpm build` 产物 `frontend/dist` 交给 Nginx；上线走 HTTPS（cookie `Secure`）。
- [ ] **Step 4: 本地整体冒烟**：`docker compose up -d mysql`；后端迁移并起服务；`cd frontend && pnpm dev`；走 Task 12 手动清单一遍。
- [ ] **Step 5: 提交**：`git add -A && git commit -m "chore: nginx example, CI and deployment docs"`

---

## 自检记录

- **规格覆盖**：身份/加密/cookie（T4）、会话 CRUD（T5）、上下文与参数映射（T6）、SSE 归一化与错误码（T7）、发送/重新生成/停止/并发/落库（T8）、前端 SSE（T9）、KeyGate/侧边栏/余额/更换 Key（T10）、引用/来源/Markdown/公式/XSS 净化（T11）、聊天 UI/停止/重新生成/错误提示（T12）、Nginx/CI（T13）。规格 6.5 的「模型下拉」「思考折叠」「余额显示」「自动标题兜底」分别在 T12/T10/T8。
- **类型一致性**：`tool_event` 统一 `{event: {...}}`；`done` 字段 `{finish_reason, interrupted, annotations, title, message_id}`；`MessageOut.meta` 对应 `MessageMeta`；`SseHttpError` 字段 `status/detail/conversationId`；`ServiceError(status, detail, extra)`；`sendMessage` 请求体用 `web_search` 蛇形（与后端一致）。
- **Review Focus 对应测试**：1 → T8 #12/#13（`aclose()` 中断落库与重新生成）；2 → T11（emoji 码点）；3 → T8 #11（并发 409）+ T12 `handleStreamError`；4 → T7/T8 #5/#6（错误码）；5 → T6/T8 #2/#3（请求体断言）。
