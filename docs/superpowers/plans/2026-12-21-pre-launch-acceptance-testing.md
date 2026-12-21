# 上线前验收自查测试 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 对前后端代码做一次上线前验收自查：产出规格覆盖矩阵，补齐缺失的 pytest / vitest / 组件测试，修复发现的实现偏差，最后给出验收统计与结论。

**Architecture:** 先做静态审计（规格 → 实现 → 现有测试 → 结论），再按后端、前端分任务补测试（发现 bug 走 失败测试 → 修复 → 通过），最后全量运行并把结果写回矩阵文档。测试全部不依赖真实上游 Key、MySQL 或浏览器。

**Tech Stack:** 后端 pytest + pytest-asyncio + FastAPI TestClient + SQLite(aiosqlite) + fake upstream；前端 vitest + jsdom + @vue/test-utils + Pinia。

**Spec:** `docs/superpowers/specs/2026-12-21-pre-launch-test-design.md`（并参考 `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md` 6.1–6.6 与 `CLAUDE.md` 第 5 节）

**分支：** `feature/testing_上线前验收自查`（基于 `dev`）。不要推送、不要合并。

## Global Constraints

- 模型白名单：`deepseek-flash`（默认）、`deepseek-v4-pro`；不得出现 `deepseek-chat` / `deepseek-reasoner`。
- 联网工具仅 `deepseek-flash`；`web_search=true` + `deepseek-v4-pro` → 422 `{"detail":"web_search_unsupported"}`。
- 思考：开启 → `thinking:{"type":"enabled"}` + `reasoning_effort:"high"`；关闭 → `thinking:{"type":"disabled"}`；默认 `thinking=false`。
- API Key 永不写日志、永不回显；库中只存 AES-GCM 密文与 `sha256(key)`；cookie `uid`：`HttpOnly; SameSite=Lax; Path=/`（`COOKIE_SECURE` 控制 `Secure`）；库中只存 `sha256(token)`。
- 用户输入上限 32768 字符（前端 `Array.from(content).length` 码点数），超限 422 `too_long`。
- 每用户同时仅 1 条生成中；冲突 409 `{"detail":"generation_in_progress","conversation_id":"<id>"}`。
- 越权一律 404 `{"detail":"not_found"}`；未登录 401 `not_authenticated`。
- SSE 事件仅：`message_start`、`reasoning_delta`、`tool_event`、`content_delta`、`title`、`done`、`error`；错误码仅：`invalid_key`、`insufficient_balance`、`rate_limited`、`context_length`、`upstream_error`。
- 每次请求在 `messages` 最前插入且仅插入一条 `{"role":"system","content":"当前日期：YYYY-MM-DD"}`（按 `APP_TIMEZONE`，默认 `Asia/Shanghai`）；不做摘要/截断；前端 Markdown 输出必须经 DOMPurify 净化；引用下标按 Unicode 码点。
- 测试命令：后端 `cd backend && uv run pytest -q`；前端 `cd frontend && pnpm test && pnpm type-check && pnpm build`。
- 断言必须精确到状态码 + 契约字段/错误码/副作用；只断言 200 不算覆盖。
- 发现实现与规格不符：先确认是代码 bug，再补失败测试 → 最小修复 → 复跑通过，并在矩阵标 ⚠。发现两份文档互相矛盾：停下向用户报告，不自行选边。
- 不修改已有测试的既有断言（除非规格明示其断言错误）；新测试与现有测试并存。

## Review Focus

1. **32768 码点边界**（含 emoji 等增补平面字符）：`Array.from('😀'.repeat(32768)).length === 32768` 应允许发送，32769 应拦截并给出提示；后端上限与前端一致。
2. **Key 泄漏面**：登录/会话/发消息任一响应、日志、数据库任何表都不得出现明文 Key；Key 以 `sha256(key)` 作身份。
3. **生成中断/断线**：已产生内容标 `interrupted: true` 并保留；思考与正文都为空时删除占位；中断回答不进下一轮上下文、可被重新生成替换。
4. **并发**：同一用户并发第二条生成 → 409 且带 `conversation_id`；不同用户互不阻塞；错误/断线后锁释放。
5. **上游异常形状**：流结束无 `finish_reason`、流中途 `error` 对象、HTTP 401/402/429/400-context：都应映射到规定错误码并保留已生成部分（无内容则删占位）。

---

### Task 1: 规格审计与覆盖矩阵初稿

**Files:**
- Create: `docs/testing/pre-launch-acceptance.md`

**Interfaces:**
- Consumes: 设计规格 6.1–6.6、`CLAUDE.md` 第 5 节、后端/前端计划的「接口契约」章节、现有 `backend/tests/` 与 `frontend/src/__tests__/`。
- Produces: 覆盖矩阵文档（后续每个任务结束时把对应行从 ✗ 更新为 ＋/⚠/✔）。

- [ ] **Step 1: 建立矩阵文档骨架**

写入 `docs/testing/pre-launch-acceptance.md`：

```markdown
# 上线前验收自查报告

日期：2026-12-21
分支：feature/testing_上线前验收自查
依据：设计规格 6.1–6.6 + CLAUDE.md 第 5 节（计划/步骤文档仅作接口契约参考）

## 基线

- 后端：`cd backend && uv run pytest -q` → 77 passed
- 前端：`cd frontend && pnpm test` → 18 passed；`pnpm type-check` 通过

## 结论统计

| 结论 | 数量 |
|------|------|
| ✔ 现有测试已覆盖 | 0 |
| ＋ 本次补齐测试 | 0 |
| ⚠ 实现偏差已修复 | 0 |
| ✗ 未覆盖（残余风险/待定） | 0 |

## 文档冲突（待用户决定）

| ID | 条目 | 规格 | 计划/实现 | 状态 |
|----|------|------|-----------|------|
| X1 | `GET /api/session` 返回 `models` 字段 | 设计规格 6.3 写 `{authenticated, balance?, models: [...]}` | 后端计划契约表与前端 `SessionInfo` 均无 `models`，`SessionOut` 也未实现 | 待用户决定，不自行实现 |

## 覆盖矩阵

列：ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注

### A. 数据模型（规格 6.1）
- A1 users: id=sha256(api_key)、api_key_encrypted、created_at、last_seen_at
- A2 browser_sessions: token_hash、user_id FK、expires_at
- A3 conversations: uuid、user_id FK、title 默认「新对话」、时间戳、索引
- A4 messages: uuid、conversation_id FK、role、content/reasoning_content/meta、时间戳、索引
- A5 级联删除

### B. 身份与 Key（规格 6.2）
- B1 登录校验：200 接受（含余额 0）、401 无效、其他/网络 502
- B2 user_id=sha256(key)；AES-GCM 加密存储；主密钥 32 字节
- B3 cookie uid：HttpOnly、SameSite=Lax、Path=/、30 天、COOKIE_SECURE 控制 Secure
- B4 后续请求：cookie→用户→解密 Key→上游；Key 不返回、不写日志
- B5 库中只存 sha256(token)
- B6 对话中 401 invalid_key / 402 insufficient_balance 行为
- B7 同一 Key 多浏览器共享用户
- B8 非流式接口只用 cookie 鉴权，不调 DeepSeek

### C. REST API 契约（规格 6.3）
- C1 GET /api/session 响应字段
- C2 POST /api/session 响应/错误/Cookie
- C3 DELETE /api/session 204 清 cookie
- C4 会话列表按 updated_at 倒序且仅本人
- C5 新建会话 201、标题「新对话」、上限
- C6 重命名 200 / 422 invalid_title / 404
- C7 删除会话 204 且级联删消息
- C8 GET messages 字段与排序（同时间戳 user 在前）
- C9 POST messages 错误契约（404/401/422/400/409）
- C10 所有会话/消息端点越权 404、未登录 401

### D. 消息接口与 SSE（规格 6.4）
- D1 事件集合与字段
- D2 错误码集合与中文提示
- D3 新建消息：user + 空 assistant 占位、message_start id
- D4 regenerate 规则（删除末尾 assistant / 末尾是 user / 空会话 400 / 多轮）
- D5 并发 409 + conversation_id；结束后释放
- D6 停止/断开：保留部分 interrupted；空内容删占位
- D7 finish_reason stop/length/content_filter 非 interrupted；异常断流 interrupted
- D8 上下文：system 日期、跳过 interrupted/空 assistant、相邻 user 合并、with_tools reasoning/server_tool_calls、不带 tools 不回传
- D9 参数映射：thinking、web_search tools、title 仅首条且标题为默认
- D10 标题：delta.title、title 事件、done.title、兜底前 20 字符
- D11 输入校验：content_required、too_long 32768、invalid_model、web_search_unsupported（不落库）

### E. 前端（规格 6.5）
- E1 未认证 KeyGate；loading 态；登录成功进主界面
- E2 侧边栏：新建/列表/重命名/删除确认/余额/换 Key
- E3 Composer：Enter/Shift+Enter/IME、码点上限、流式停止、模型切换禁用联网
- E4 设置持久化 localStorage `dschat:settings`，不存 Key；v4-pro 强制 webSearch=false
- E5 SSE 流式渲染：reasoning 折叠、tool 过程/来源、正文节流（不测节流时间）、引用上标码点
- E6 消息操作：复制、重新生成仅最后一条、停止生成、错误重试/换 Key/充值
- E7 Markdown + 高亮 + KaTeX + DOMPurify
- E8 chat store 状态机（send/regenerate/stop/409/error/done/meta）
- E9 路由：/ 与 /c/:id、刷新恢复消息、新建会话跳转
- E10 错误码映射与中文提示

## 残余风险（不测）

- 真实 DeepSeek 上游响应形状（只用手工 fixture 验证）
- 真实浏览器交互/视觉布局/窄屏
- MySQL 运行时与 Alembic 迁移实际执行
- Nginx SSE 代理缓冲
```

- [ ] **Step 2: 逐条填矩阵**

通读 `backend/app`、`backend/tests`、`frontend/src`、`frontend/src/__tests__`，对每个条目填「实现位置」「现有测试」「结论」：
- 现有测试断言了关键契约字段 → `✔`
- 有实现但无测试/只测了状态码 → `✗`，备注「Task N 补」
- 代码与规格不符 → 备注「⚠ 预期偏差，待 Task N 验证修复」
- 计划或实现与规格冲突（除 X1 外新发现）→ 加到「文档冲突」表，并在给用户的汇报中说明。

- [ ] **Step 3: 提交矩阵初稿**

```bash
git add docs/testing/pre-launch-acceptance.md
git commit -m "docs(testing): add spec-to-test coverage matrix"
```

---

### Task 2: 后端会话、Key 与安全补测

**Files:**
- Modify: `backend/tests/test_session.py`
- Create: `backend/tests/test_audit_security.py`
- Test helpers: 复用 `backend/tests/conftest.py`（`client`、`app_settings`、`fake_deepseek`、`db_path`、`parse_sse`）与 `tests/test_messages.py` 的 `login`/`new_conv`/`chunk`/`ok_stream`/`post_msg`/`rows`。

**Interfaces:**
- Consumes: `POST/GET/DELETE /api/session`、`Settings(cookie_secure=...)`、`client.cookies`、`hash_key`。
- Produces: 测试文件（无生产接口变更；若发现偏差则最小修复并记录矩阵 ⚠）。

- [ ] **Step 1: 在 `test_session.py` 追加测试**

追加以下测试名与断言：

```python
def test_cookie_flags_include_path_and_secure_when_enabled(app_settings, fake_deepseek):
    # app_settings.model_copy(update={"cookie_secure": True}) 创建 TestClient(create_app(...))
    # POST /api/session → Set-Cookie 小写含 "uid=", "httponly", "samesite=lax", "path=/", "secure"

def test_cookie_not_secure_by_default(client, fake_deepseek):
    # login() → Set-Cookie 不含 "secure"

def test_browser_session_stores_token_hash_not_raw(client, fake_deepseek, db_path):
    # token = client.cookies.get("uid")
    # select token_hash from browser_sessions → 1 行 == hash_key(token) != token

def test_logout_revokes_only_current_browser_session(app_settings, fake_deepseek, db_path):
    # 同 app_settings 两个 TestClient 同 Key 登录
    # c1.delete("/api/session") → 204；c1 GET /api/session authenticated False
    # c2 GET /api/session authenticated True；browser_sessions 剩 1 行

def test_forged_cookie_is_rejected_on_protected_endpoints(client):
    # client.cookies.set("uid", "forged-token")
    # GET /api/session → {"authenticated": False, "balance": None}
    # GET /api/conversations → 401 {"detail": "not_authenticated"}

def test_expired_cookie_is_rejected_on_protected_endpoint(client, fake_deepseek, db_path):
    # 登录后把 browser_sessions.expires_at 改为 2000-01-01
    # GET /api/conversations → 401 not_authenticated

def test_key_trimmed_and_length_boundaries(client, fake_deepseek):
    # "  sk-12345678  " → 200 且 users.id == hash_key("sk-12345678")
    # "a"*7 → 400 invalid_key_format；"a"*8 → 200；"a"*512 → 200；"a"*513 → 400 invalid_key_format

def test_get_session_keeps_login_when_balance_upstream_fails(client, fake_deepseek):
    # 登录后 fake.balance_status = 500 → GET /api/session 200, authenticated True, balance None

def test_conversation_endpoints_do_not_call_deepseek(client, fake_deepseek):
    # 登录后 fake.calls.clear()
    # POST /api/conversations、GET /api/conversations、GET messages → fake.calls == []
```

- [ ] **Step 2: 创建 `backend/tests/test_audit_security.py`**

```python
import logging, sqlite3
import pytest
from app.security import hash_key
from tests.conftest import parse_sse
from tests.test_messages import chunk, login, new_conv, ok_stream, post_msg

KEY = "sk-secret-12345678"

def test_key_never_appears_in_responses_logs_or_db(client, fake_deepseek, db_path, caplog):
    caplog.set_level(logging.DEBUG)
    r_login = client.post("/api/session", json={"api_key": KEY})
    assert r_login.status_code == 200
    cid = new_conv(client)
    fake_deepseek.stream_lines = ok_stream()
    r_msg = post_msg(client, cid, content="你好")
    r_sess = client.get("/api/session")

    for r in (r_login, r_msg, r_sess):
        assert KEY not in r.text
    assert KEY not in caplog.text

    conn = sqlite3.connect(db_path)
    blob = conn.execute("select api_key_encrypted from users").fetchone()[0]
    assert KEY.encode() not in blob
    assert conn.execute("select id from users").fetchone()[0] == hash_key(KEY)
    assert conn.execute("select count(*) from users").fetchone()[0] == 1

def test_encryption_is_random_per_user_key(client, fake_deepseek, db_path):
    # 两个不同 Key 登录 → 两行密文不同且均不含明文；同一 Key 再次登录不新增 users 行
```

- [ ] **Step 3: 运行新测试**

Run: `cd backend && uv run pytest tests/test_session.py tests/test_audit_security.py -q`
Expected: 全部 PASS。

- [ ] **Step 4: 若失败——按规则处理**

对照 `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md` 6.2/6.3 与 `CLAUDE.md` §5：
- 明确是代码 bug → 记下失败断言 → 最小修复 `backend/app/...` → 复跑至 PASS → 矩阵对应行标 `⚠`。
- 文档互相矛盾 → 停下向用户报告，不自行修改断言或实现。

- [ ] **Step 5: 提交**

```bash
git add backend/tests/test_session.py backend/tests/test_audit_security.py backend/app
git commit -m "test(backend): cover session, key and privacy boundaries"
```

---

### Task 3: 后端会话 CRUD 与归属边界补测

**Files:**
- Modify: `backend/tests/test_conversations.py`
- 复用 `tests/test_messages.py` 的 `login`/`new_conv`/`ok_stream`/`post_msg`/`rows`/`exec_sql`。

**Interfaces:**
- Consumes: `/api/conversations` 端点、`fake_deepseek`、`db_path`。
- Produces: 新增测试。

- [ ] **Step 1: 追加测试**

```python
def test_max_conversations_boundary(client, fake_deepseek, db_path):
    # seed 199 个会话 → POST /api/conversations 201；再 POST → 400 {"detail":"too_many_conversations"}

def test_delete_conversation_keeps_other_conversations_messages(client, fake_deepseek, db_path):
    # 建 c1,c2，各插 1 条 message；DELETE c1 → 204；c1 消息 0 条；c2 消息仍 1 条
    # DELETE 不存在 id → 404 {"detail":"not_found"}

def test_list_conversations_scoped_and_ordered_by_updated_at(app_settings, fake_deepseek):
    # 客户端 A、B（不同 Key）
    # A 建 c1、c2 → A 列表 [c2, c1]；B 列表 []
    # A 向 c1 发消息（ok_stream）→ A 列表 [c1, c2]
    # B GET /api/conversations/{c1}/messages → 404 not_found

def test_rename_title_boundary_100(client, fake_deepseek):
    # PATCH title "字"*100 → 200 且原样返回；101 → 422 invalid_title

def test_new_conversation_has_empty_messages(client, fake_deepseek):
    # 新建 → GET messages == {"items": []}

def test_patch_unknown_conversation_404(client, fake_deepseek):  # 若已覆盖则跳过，避免重复
    # PATCH/DELETE 不存在 id → 404 {"detail":"not_found"}

def test_other_user_cannot_post_message(app_settings, fake_deepseek):
    # A 建会话；B POST A 的 /messages → 404 not_found，且 A 的消息列表仍为空
```

- [ ] **Step 2: 运行**

Run: `cd backend && uv run pytest tests/test_conversations.py -q`
Expected: 全部 PASS。

- [ ] **Step 3: 失败处理**（同 Task 2 Step 4）。

- [ ] **Step 4: 提交**

```bash
git add backend/tests/test_conversations.py backend/app
git commit -m "test(backend): cover conversation ownership and boundary cases"
```

---

### Task 4: 后端上下文构造与参数映射补测

**Files:**
- Modify: `backend/tests/test_context.py`
- Modify: `backend/tests/test_messages.py`

**Interfaces:**
- Consumes: `build_request_body(model, thinking, web_search, messages, *, title, now=None, timezone_name=...)`、`current_date`、`parse_sse`、`fake_deepseek.last_body`。
- Produces: 新增测试；不改变函数签名。

- [ ] **Step 1: `test_context.py` 追加**

```python
def test_invalid_timezone_falls_back_to_shanghai():
    # current_date("No/Such_Zone", datetime(2026, 12, 19, 16, 30, tzinfo=timezone.utc)) == "2026-12-20"

def test_only_one_system_message_and_always_first():
    # messages 里带一条 user 文本包含 "当前日期"；build_request_body(...)
    # roles == ["system", "user", ...]；role == "system" 恰好 1 条且 content 匹配 ^当前日期：\d{4}-\d{2}-\d{2}$
```

- [ ] **Step 2: `test_messages.py` 追加**

```python
def test_renamed_conversation_does_not_request_title(client, fake_deepseek, db_path):
    # 建会话 → PATCH title "自定义标题" → 发首条消息（ok_stream）
    # fake.last_body 不含 "title" 键；conversations.title 仍为 "自定义标题"

def test_validation_errors_persist_nothing(client, fake_deepseek, db_path):
    # 建会话；POST content="" → 422 content_required；不存 user/assistant
    # POST content="x"*32769 → 422 too_long；POST web_search=True, model="deepseek-v4-pro" → 422 web_search_unsupported
    # 三次后 messages 表行数 == 0，且 fake_deepseek.last_body is None
```

- [ ] **Step 3: 运行**

Run: `cd backend && uv run pytest tests/test_context.py tests/test_messages.py -q`
Expected: 全部 PASS。

- [ ] **Step 4: 失败处理**（同 Task 2 Step 4）。

- [ ] **Step 5: 提交**

```bash
git add backend/tests/test_context.py backend/tests/test_messages.py backend/app
git commit -m "test(backend): cover request body construction and validation persistence"
```

---

### Task 5: 后端 SSE 流、错误映射、并发与重新生成补测

**Files:**
- Modify: `backend/tests/test_messages.py`
- Modify: `backend/tests/test_service.py`
- Modify: `backend/tests/test_parser.py`

**Interfaces:**
- Consumes: fake upstream `chunk(...)`/`ok_stream(...)`、`parse_sse`、`prepare_generation`/`release_lock`/`stream_generation`、`UpstreamStatusError`。
- Produces: 新增测试。

- [ ] **Step 1: `test_messages.py` 追加**

```python
def test_title_event_payload_and_done_title(client, fake_deepseek):
    # stream_lines = [chunk(delta={"content":"正文"}), chunk(delta={"title":"标题"}, finish="stop"), "data: [DONE]"]
    # events 中包含 {"type":"title","title":"标题"}；done["title"] == "标题"；conversations.title == "标题"

@pytest.mark.parametrize("finish", ["length", "content_filter"])
def test_finish_reasons_length_and_content_filter_not_interrupted(client, fake_deepseek, db_path, finish):
    # stream_lines = [chunk(delta={"content":"部分"}), chunk(delta={}, finish=finish), "data: [DONE]"]
    # done["finish_reason"] == finish and done["interrupted"] is False
    # meta["finish_reason"] == finish and meta["interrupted"] is False

def test_stream_missing_finish_reason_maps_upstream_error(client, fake_deepseek, db_path):
    # stream_lines = [chunk(delta={"content":"半截"}), "data: [DONE]"]
    # 最后一个事件 error code upstream_error；无 done；meta["interrupted"] is True；content 保留 "半截"

def test_http_error_mid_stream_maps_upstream_error(client, fake_deepseek, db_path, monkeypatch):
    # async def broken(...): yield chunk(delta={"content":"开头"}); raise httpx.ConnectError("boom")
    # monkeypatch.setattr("app.chat.service.open_chat_stream", broken)
    # events: 首个 message_start，最后 error code upstream_error；meta["interrupted"] is True；content=="开头"

def test_annotations_and_server_tool_calls_persisted_raw(client, fake_deepseek, db_path):
    # ANN 与 calls=[{"index":0,"calls":[{"index":0,"id":"c1","signature":"sig","sources":[...]}]}]
    # 最后一个 chunk: chunk(delta={"content":"答","annotations":[ANN],"server_tool_calls":calls}, finish="stop")
    # done["annotations"] == [ANN]；DB meta["annotations"] == [ANN]；meta["server_tool_calls"] == calls
    # GET messages 返回的 meta 同样包含两者

def test_emitted_event_types_are_within_whitelist(client, fake_deepseek):
    # 组合 reasoning/tool_event/content/title/done 的流 → set(types) <= 7 个允许事件
    # 上游 500 → 事件类型仅 message_start + error，error["code"] in 5 个允许错误码

def test_regenerate_multi_turn_keeps_earlier_turns(client, fake_deepseek, db_path):
    # 发 q1→a1；发 q2→a2；regenerate=True → a2 被替换为 a2_new，a1 与两条 user 保留
    # last_body["messages"][-1] == {"role":"user","content":"q2"}

def test_regenerate_only_assistant_without_user_400(client, fake_deepseek, db_path):
    # 新建会话后直接插入一条 assistant 消息 → POST regenerate → 400 {"detail":"nothing_to_regenerate"}
```

- [ ] **Step 2: `test_service.py` 追加**

```python
async def test_two_users_can_generate_concurrently(app_settings):
    # _seed(app_settings, key="sk-user-a-123456", cid="a"*36)
    # _seed(app_settings, key="sk-user-b-123456", cid="b"*36)
    # _prepare(A, ...) 持有锁后，_prepare(B, ...) 成功
    # release_lock(hash_key(keyA)); release_lock(hash_key(keyB))
```

- [ ] **Step 3: `test_parser.py` 追加**

```python
def test_parse_line_without_data_prefix():
    # parse_upstream_line('{"choices":[{"delta":{"content":"x"}}]}').content == "x"

def test_parse_error_shape_variants():
    # data: {"error":"boom","choices":[]} → error_message 含 "boom"
    # data: {"choices":[]} → None；data: [1,2] → None

@pytest.mark.parametrize("status,message", [(401,""),(402,""),(429,""),(400,"context length exceeded"),(500,""),(None,"")])
def test_normalize_error_codes_are_whitelisted(status, message):
    # normalize_error 返回的 code 属于 5 个允许错误码集合
```

- [ ] **Step 4: 运行**

Run: `cd backend && uv run pytest tests/test_messages.py tests/test_service.py tests/test_parser.py -q`
Expected: 全部 PASS。

- [ ] **Step 5: 失败处理**（同 Task 2 Step 4）。

- [ ] **Step 6: 提交**

```bash
git add backend/tests/test_messages.py backend/tests/test_service.py backend/tests/test_parser.py backend/app
git commit -m "test(backend): cover SSE stream, upstream errors, concurrency and regeneration"
```

---

### Task 6: 前端 session store 与 KeyGate 测试

**Files:**
- Create: `frontend/src/__tests__/helpers.ts`
- Create: `frontend/src/__tests__/session-store.spec.ts`
- Create: `frontend/src/__tests__/key-gate.spec.ts`

**Interfaces:**
- Consumes: `useSessionStore`（actions `fetchSession/login/logout`，state `authenticated/balance/error/loading`）、`ApiError`（`../api/http`）、`KeyGate.vue`（emits `done`）。
- Produces: `helpers.ts` 导出 `freshPinia()`、`testRouter(initial?)`、`flushPromises`（供后续前端任务复用）。

- [ ] **Step 1: 创建 `frontend/src/__tests__/helpers.ts`**

```ts
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

export function freshPinia() {
  const pinia = createPinia()
  setActivePinia(pinia)
  return pinia
}

export function testRouter(initial = '/') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { template: '<div />' } },
      { path: '/c/:id', component: { template: '<div />' } },
    ],
  })
  void router.push(initial)
  return router
}

export { flushPromises } from '@vue/test-utils'
```

- [ ] **Step 2: 写 `session-store.spec.ts`**

Mock 模块（测试文件顶部）：
```ts
vi.mock('../api/session', () => ({ getSession: vi.fn(), login: vi.fn(), logout: vi.fn() }))
vi.mock('../api/conversations', () => ({
  listConversations: vi.fn(), createConversation: vi.fn(), renameConversation: vi.fn(),
  deleteConversation: vi.fn(), getMessages: vi.fn(), sendMessage: vi.fn(), regenerate: vi.fn(),
}))
```

测试与断言：
- `login 成功`：mock `login` resolve `{authenticated:true, balance:[{currency:'CNY', total_balance:'1.00'}]}` → `await store.login('sk-x')` true，`authenticated===true`，`balance` 同上，`loading===false`，`error===null`。
- `login invalid_key`：reject `new ApiError(400,'invalid_key')` → false，`error==='API Key 无效，请检查后重试'`。
- `login invalid_key_format`：`new ApiError(400,'invalid_key_format')` → `error==='请输入有效的 API Key'`。
- `login upstream_unavailable`：`new ApiError(502,'upstream_unavailable')` → `error==='服务暂时不可用，请稍后重试'`。
- `login 网络异常`：reject `new Error('network')` → 同上文案，false。
- `fetchSession 成功/失败`：resolve 设置 authenticated/balance；reject 使 authenticated===false。
- `logout 重置 chat`：先给 chat store 设 conversations/messages/conversationId，mock `logout` resolve → `await store.logout()`；`authenticated===false`、`balance===null`、chat 的 conversations/messages/conversationId 清空；`logout` reject 时仍完成重置。

- [ ] **Step 3: 写 `key-gate.spec.ts`**

Mock `../api/session` 同上。每次 `freshPinia()` 后 `mount(KeyGate)`。

测试与断言：
- `提交有效 Key 触发登录并 emit done`：input setValue `'  sk-good-123456  '`，点击提交按钮（`wrapper.find('button.w-full').trigger('click')`）→ mock `login` 被调用且参数 `'sk-good-123456'`，`wrapper.emitted('done')` 存在；按钮提交期间显示 `验证中…`（用未 resolve 的 Promise 验证 loading 时按钮 disabled 且文案为 `验证中…`）。
- `空 Key 不可提交`：初始提交按钮 disabled；click 不调用 login；空白串同理。
- `登录失败显示错误且不 emit done`：mock reject `ApiError(400,'invalid_key')` → `wrapper.text()` 含 `API Key 无效，请检查后重试`，`emitted('done')` 为 undefined。
- `Enter 提交`：input 设值后 `trigger('keyup.enter')` → login 调用。
- `显示/隐藏切换`：初始 `input[type=password]`；点击 `button[title="显示"]` 后 `input[type=text]`，按钮 title 变 `隐藏`。

- [ ] **Step 4: 运行**

Run: `cd frontend && pnpm test -- src/__tests__/session-store.spec.ts src/__tests__/key-gate.spec.ts`
Expected: 全部 PASS。

- [ ] **Step 5: 失败处理**（同 Task 2 Step 4；前端实现位于 `frontend/src/stores/session.ts`、`frontend/src/components/KeyGate.vue`）。

- [ ] **Step 6: 提交**

```bash
git add frontend/src/__tests__/helpers.ts frontend/src/__tests__/session-store.spec.ts frontend/src/__tests__/key-gate.spec.ts frontend/src
git commit -m "test(frontend): cover session store and key gate"
```

---

### Task 7: 前端 Composer 测试

**Files:**
- Create: `frontend/src/__tests__/composer.spec.ts`

**Interfaces:**
- Consumes: `Composer.vue`（emits `send: [content: string]`、`stop: []`）、`useChatStore`（`settings/streaming/setSettings`）、`defaultSettings()`。
- Produces: 新增测试。

- [ ] **Step 1: 写测试**

每次 `freshPinia()` 后 `mount(Composer)`；`beforeEach` 清 `localStorage`。

测试与断言：
- `点击发送 emit 原文并清空输入`：textarea `'你好'` → 点击 `button[title="发送"]` → `emitted('send')` 为 `[['你好']]`；textarea 值 `''`。
- `Enter 发送，Shift+Enter 不发送`：`keydown {key:'Enter'}` emit；`keydown {key:'Enter', shiftKey:true}` 不 emit。
- `输入法组合期间 Enter 不发送`：`textarea.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))` → 不 emit。
- `空白内容不可发送`：`'   '` → 发送按钮 disabled；点击不 emit。
- `32768 码点允许，32769 码点禁止（emoji）`：
  - `'😀'.repeat(32768)` → 不显示超限提示，发送按钮 enabled，点击 emit 且 content 码点数 32768；
  - `'😀'.repeat(32769)` → 出现文本 `消息不能超过 32768 个字符`，发送按钮 disabled，点击不 emit。
- `流式时显示停止按钮并 emit stop`：`chat.streaming = true` → `button[title="停止生成"]` 存在，点击 → `emitted('stop')`；`button[title="发送"]` 不存在。
- `切换 v4-pro 自动关闭并禁用联网`：先点击 `联网搜索` 使 `chat.settings.webSearch===true`；`select.setValue('deepseek-v4-pro')` → `model==='deepseek-v4-pro'`、`webSearch===false`、联网按钮 disabled 且 `title==='联网搜索仅支持 deepseek-flash'`；`select.setValue('deepseek-flash')` 后 `webSearch` 仍为 false。
- `深度思考开关写回 store 与 localStorage`：点击 `深度思考` → `chat.settings.thinking===true`；`JSON.parse(localStorage.getItem('dschat:settings'))` 含 `{model:'deepseek-flash',thinking:true,webSearch:false}`，且序列化文本不含 `sk-`。

- [ ] **Step 2: 运行**

Run: `cd frontend && pnpm test -- src/__tests__/composer.spec.ts`
Expected: 全部 PASS。

- [ ] **Step 3: 失败处理**（同 Task 2 Step 4；实现 `frontend/src/components/Composer.vue`）。

- [ ] **Step 4: 提交**

```bash
git add frontend/src/__tests__/composer.spec.ts frontend/src
git commit -m "test(frontend): cover composer input, limits and model settings"
```

---

### Task 8: 前端 Sidebar 与消息展示组件测试

**Files:**
- Create: `frontend/src/__tests__/sidebar.spec.ts`
- Create: `frontend/src/__tests__/message-item.spec.ts`
- Create: `frontend/src/__tests__/error-banner.spec.ts`
- Create: `frontend/src/__tests__/tool-components.spec.ts`

**Interfaces:**
- Consumes: `Sidebar.vue`（props `conversations/activeId/balance`；emits `new/rename/delete/change-key`）、`MessageItem.vue`（props `message/isLastAssistant/streaming/live`；emits `regenerate/copy`）、`ErrorBanner.vue`（prop `error: ChatError`；emits `retry/change-key`）、`ReasoningBlock.vue`、`ToolSteps.vue`、`MarkdownBody.vue`、`MessageList.vue`、`flattenToolEvent` 等。
- Produces: 新增测试。

- [ ] **Step 1: `sidebar.spec.ts`**

挂载：`mount(Sidebar, { props: {...}, global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } })`。

测试与断言：
- `渲染会话、余额与空态`：两个会话标题可见；`activeId === 'c1'` 时 c1 的 li 含 `bg-gray-200`；`balance=[{currency:'CNY',total_balance:'110.00'}]` → 文本含 `余额：CNY 110.00`；空数组 → 文本含 `暂无对话`。
- `新建与更换 Key`：点击含 `新建对话` 的按钮 → `emitted('new')`；点击含 `更换 API Key` 的按钮 → `emitted('change-key')`。
- `重命名 Enter 提交`：点击 `button[title="重命名"]`（第一个）→ 出现 input 值 `对话一`；setValue `'  新标题 '` → `trigger('keyup.enter')` → `emitted('rename')` 为 `[['c1','新标题']]`。
- `重命名 Esc 取消、空白不提交`：Esc 后 input 消失且无 rename emit；再进入 rename，setValue `'   '`，Enter → 不 emit。
- `删除需确认`：`vi.spyOn(window,'confirm')` 返回 true → 点击 `button[title="删除"]` → confirm 收到 `确定删除这个对话吗？` 且 `emitted('delete')` 为 `[['c1']]`；返回 false → 不 emit。

- [ ] **Step 2: `message-item.spec.ts`**

挂载时 stub `MarkdownBody`（`{ props: ['content'], template: '<div class="md">{{ content }}</div>' }`）以隔离 KaTeX；`beforeEach` 定义 `navigator.clipboard = { writeText: vi.fn().mockResolvedValue(undefined) }`（`Object.defineProperty` + `configurable:true`）。

测试与断言（构造 `Message` 对象）：
- `用户消息仅渲染文本，无操作按钮`：role `user` → 文本可见，无 `复制`/`重新生成` 按钮。
- `助手消息渲染思考、正文、引用与来源`：message `{id:'a1', role:'assistant', content:'**hi** [[cite:1]]', reasoning_content:'思考', meta:{model:'deepseek-flash', thinking_enabled:true, web_search_enabled:true, finish_reason:'stop', interrupted:false, annotations:[url_citation 0..2], server_tool_calls:[{index:0,calls:[{index:0,status:'completed',sources:[{url:'https://a.com',title:'A'}]}]}]}}`：
  - `ReasoningBlock` 存在且文本含 `思考`；
  - `MarkdownBody` 收到的 `content` 等于 `insertCitationMarkers('**hi** [[cite:1]]', [ann(0, 2, 'https://a.com', 'A')], sources).text`（即引用标记按码点插入后的文本）；
  - 来源链接 `href === 'https://a.com'`、文本 `A`。
- `流式 live 覆盖内容并显示思考中`：传入 `streaming: true, live: {id:'a1', reasoning:'想', content:'部分', toolEvents:[call_started search], annotations:[], title:null}` → 文本含 `思考中…` 与 `部分`，ToolSteps 显示 `正在搜索…`。
- `中断标记`：meta.interrupted true → 文本含 `已中断`。
- `复制`：点击 `复制` → clipboard.writeText 收到 contentText；按钮文案变 `已复制`。
- `重新生成仅最后一条且非流式`：`isLastAssistant: true, streaming: false` → 按钮存在，点击 → `emitted('regenerate')`；`isLastAssistant: false` 或 `streaming: true` → 按钮不存在。

- [ ] **Step 3: `error-banner.spec.ts`**

测试与断言（`mount(ErrorBanner, { props: { error: {...} } })`）：
- retryable true → `重试` 按钮存在，点击 → `emitted('retry')`；retryable false → 不存在。
- `code: 'invalid_key'` → `重新填写 Key` 按钮存在，点击 → `emitted('change-key')`。
- `code: 'insufficient_balance', topUpUrl: 'https://platform.deepseek.com/top_up'` → `去充值` 链接 `href` 正确、`target="_blank"`、`rel="noopener"`。
- 始终显示 `error.message`。

- [ ] **Step 4: `tool-components.spec.ts`**

测试与断言：
- `ReasoningBlock`：streaming true 显示 `思考中…` 且正文可见；改 props `streaming:false` 后显示 `已深度思考` 且正文被折叠（`style` 含 `display: none`）；点击标题按钮可切换显示。
- `ToolSteps`：events 为嵌套真实形状 `[{type:'call_completed', step:0, call:{index:0, status:'completed', sources:[{url:'https://a.com',title:'A'}]}}, {type:'call_completed', step:1, call:{index:0, page:{url:'https://b.com',title:'B'}}}]` → 文本含 `已搜索 1 次 · 已读取 1 个网页`；来源链接 `href` 为 a.com 与 b.com，li id 为 `src-1`/`src-2`。
- `ToolSteps 流式状态`：events 含 `call_started`（`call:{index:0, action:{type:'search', queries:['北京 天气']}}`）且无对应 `call_completed` → streaming true 时显示 `正在搜索…` 与 `北京 天气`；把 action.type 换 `read_link`、url `https://example.com/a` → 显示 `正在阅读…` 与 `example.com`。
- `ToolSteps 空`：events `[]` sources `[]` → 不渲染根 div。
- `MarkdownBody`：content `'**hi** $x^2$'` → 文本含 `hi` 的 `<strong>`，且 `wrapper.find('.katex').exists()` 为 true（等待 `flushPromises` + `nextTick`）。
- `MessageList`：3 条消息渲染 3 个 `MessageItem`；`live` 只传给 id 匹配的那条（断言其 `live` prop）；子组件 `regenerate` 事件冒泡为 MessageList 的 `emitted('regenerate')`；把容器 `scrollHeight=100, scrollTop=0, clientHeight=10` 后 `trigger('scroll')` → 出现 `button[title="回到底部"]`，点击后 `atBottom` 恢复（按钮消失）。

- [ ] **Step 5: 运行**

Run: `cd frontend && pnpm test -- src/__tests__/sidebar.spec.ts src/__tests__/message-item.spec.ts src/__tests__/error-banner.spec.ts src/__tests__/tool-components.spec.ts`
Expected: 全部 PASS。

- [ ] **Step 6: 失败处理**（同 Task 2 Step 4；对应实现为该组件文件）。

- [ ] **Step 7: 提交**

```bash
git add frontend/src/__tests__/sidebar.spec.ts frontend/src/__tests__/message-item.spec.ts frontend/src/__tests__/error-banner.spec.ts frontend/src/__tests__/tool-components.spec.ts frontend/src
git commit -m "test(frontend): cover sidebar, message item, error banner and tool components"
```

---

### Task 9: 前端 App、ChatView、HomeView 路由与页面流程测试

**Files:**
- Create: `frontend/src/__tests__/app.spec.ts`
- Create: `frontend/src/__tests__/chat-view.spec.ts`

**Interfaces:**
- Consumes: `App.vue`、`ChatView.vue`、`HomeView.vue`、`useSessionStore`、`useChatStore`、`testRouter`/`freshPinia`（Task 6 `helpers.ts`）。
- Produces: 新增测试。

- [ ] **Step 1: `app.spec.ts`**

顶部 mock `../api/session` 与 `../api/conversations`（完整函数列表同 Task 6）。挂载：

```ts
const pinia = freshPinia()
const router = testRouter('/')
await router.isReady()
const wrapper = mount(App, { global: { plugins: [pinia, router] } })
await flushPromises()
```

测试与断言：
- `未认证显示 KeyGate`：`getSession` resolve `{authenticated:false, balance:null}` → 文本含 `DeepSeek 聊天助手` 与 `开始使用`。
- `探测期间显示加载占位`：`getSession` 返回悬挂 Promise → 挂载后文本含 `加载中…`；resolve 后消失。
- `已认证显示侧边栏、余额与会话列表`：`getSession` resolve `{authenticated:true, balance:[{currency:'CNY',total_balance:'110.00'}]}`、`listConversations` resolve `[conv1]` → 文本含 `对话一`、`余额：CNY 110.00`、`新建对话`；`getSession` 只调 1 次、`listConversations` 被调用。
- `KeyGate 登录成功后跳转 / 并加载会话`：初始 false；`login` resolve `{authenticated:true,balance:[]}`、`listConversations` resolve `[]`；在 KeyGate 输入 Key 点击提交 → `flushPromises()` → `router.currentRoute.value.path === '/'`，Sidebar 出现。
- `新建对话清空当前会话并回到 /`：已认证状态下设 `chat.conversationId='c1'`、`chat.messages=[...]`；点击 `新建对话` → `chat.conversationId===null`、`chat.messages` 为空、路由 `'/'`。
- `换 Key 返回 KeyGate`：已认证；点击 `更换 API Key` → `logout` resolve → 文本含 `开始使用`。

- [ ] **Step 2: `chat-view.spec.ts`**

mock `../api/conversations`（`getMessages` 等）与 `../api/session`（如需要）。挂载 `ChatView` 时用 `global: { plugins: [pinia, router] }`，router 初始 `/c/c1`；`global.stubs` 中无需 stub 子组件（真实渲染），但 `MarkdownBody` 可 stub 以减少噪音。

测试与断言：
- `按路由 id 加载消息`：`getMessages` resolve `[{id:'u1',role:'user',content:'你好',...},{id:'a1',role:'assistant',content:'回答',...}]` → `getMessages` 收到 `'c1'`，渲染用户与助手消息文本。
- `路由切换加载另一会话`：`router.push('/c/c2')`、mock getMessages 返回不同消息 → `getMessages` 收到 `'c2'`。
- `流式中不覆盖消息`：设 `chat.streaming = true` 后切换路由 → `getMessages` 不被调用。
- `错误横幅显示并触发重新生成`：设 `chat.error = {code:'rate_limited', message:'请求过于频繁，请稍后再试', retryable:true}` → ErrorBanner 文本可见；点击 `重试` 会调用 `chat.regenerate`（可 mock `apiRegenerate` 并断言被调用，或只断言 ErrorBanner 的 retry 事件经 ChatView 处理后 `chat.error` 被清空/发起请求）。实现上 mock `../api/conversations` 的 `regenerate` 后点击 `重试`，断言 `regenerate` 被调用。
- `发送消息走 send`：在输入框输入并 Enter → mock `sendMessage` 被调用，参数 `content/model/thinking/web_search` 正确。

- [ ] **Step 3: 运行**

Run: `cd frontend && pnpm test -- src/__tests__/app.spec.ts src/__tests__/chat-view.spec.ts`
Expected: 全部 PASS。

- [ ] **Step 4: 失败处理**（同 Task 2 Step 4；实现 `App.vue`/`ChatView.vue`）。

- [ ] **Step 5: 提交**

```bash
git add frontend/src/__tests__/app.spec.ts frontend/src/__tests__/chat-view.spec.ts frontend/src
git commit -m "test(frontend): cover app shell and chat route flows"
```

---

### Task 10: 前端 chat store 状态机测试

**Files:**
- Create: `frontend/src/__tests__/chat-store.spec.ts`

**Interfaces:**
- Consumes: `useChatStore`、`defaultSettings`、`loadSettings`、`SseHttpError`、`router`、mock 的 `../api/conversations`。
- Produces: 新增测试。

- [ ] **Step 1: 写测试**

顶部 mock `../api/conversations`（八个导出函数全部 `vi.fn()`）。`beforeEach`：`freshPinia()`、`localStorage.clear()`、`vi.restoreAllMocks()`。

测试与断言：
- `loadSettings 默认值与非法值`：无 localStorage → `{model:'deepseek-flash',thinking:false,webSearch:false}`；损坏 JSON → 默认；`{model:'deepseek-chat'}` → model 回退 flash；`{model:'deepseek-v4-pro',thinking:true,webSearch:true}` → webSearch 强制 false。
- `setSettings 只持久化偏好且不含 Key`：`setSettings({thinking:true})` → localStorage `dschat:settings` 解析为 `{model:'deepseek-flash',thinking:true,webSearch:false}`；切换到 v4-pro 时 webSearch 置 false。
- `send 新建会话并流式写作`：未选定会话；mock `createConversation` resolve `{id:'c1',title:'新对话',...}`，`sendMessage` 实现依次调用 `handler.onEvent`：`message_start{u1,a1}`、`reasoning_delta{思}`、`content_delta{你}`、`tool_event{event: call_completed 带 sources}`、`title{打个招呼}`、`done{finish_reason:'stop',interrupted:false,annotations:[],title:'打个招呼',message_id:'a1'}`；`vi.spyOn(router,'replace').mockResolvedValue(undefined)`。
  - `await chat.send('你好')` 后：`conversationId==='c1'`、`conversations[0].id==='c1'`、`router.replace` 收到 `'/c/c1'`；
  - `messages` 为 `[user(u1), assistant(a1)]`（临时 id 已被替换，无 `tmp-user`）；
  - assistant `content==='你'`、`reasoning_content==='思'`、`meta.model==='deepseek-flash'`、`meta.finish_reason==='stop'`、`meta.interrupted===false`、`meta.annotations===[]`、`meta.server_tool_calls` 非空（由 tool_event 合成）；
  - `conversations[0].title==='打个招呼'`；`streaming===false`、`live===null`。
- `发送中再次 send 被忽略`：用悬挂 Promise 实现 `sendMessage`，第一次 `send` 未完成时再调用 `send` → `createConversation`/`sendMessage` 均只调用 1 次；最后 resolve 收尾。
- `stop 中止后在 reload`：`vi.useFakeTimers()`；`sendMessage` 在 signal abort 时 resolve；调用 `chat.send('问题')` 后 `chat.stop()` → signal.aborted true；`await vi.advanceTimersByTimeAsync(250)` → `getMessages` 被调用（参数 `'c1'`）且 `streaming===false`。
- `regenerate 弹出最后一条有内容的 assistant`：设 `conversationId='c1'`、messages `[user, assistant(content:'旧')]`；mock `regenerate` 触发 `message_start` + `done('新')` → `regenerate` 收到 body `{model,thinking,web_search,regenerate:true}`；最终 messages `[user, assistant(content:'新')]`。
- `409 冲突提示`：mock `sendMessage` 调用 `handler.onError(new SseHttpError(409,'generation_in_progress','c1'))` → `chat.error` 为 `{code:'upstream_error', message:'上一条回答还在生成中', retryable:false}`；`streaming===false`；`listConversations` 被调用。
- `流式网络错误提示`：mock `sendMessage` 调用 `handler.onError(new Error('net'))` → `message==='网络异常，请稍后重试'`、`retryable===true`。
- `错误码映射`：直接 `chat.handleEvent({type:'error', code, message:'m'})` 逐项断言：`invalid_key`/`insufficient_balance` retryable false（balance 带 `topUpUrl==='https://platform.deepseek.com/top_up'`；invalid_key 无 topUpUrl）；`rate_limited`/`context_length`/`upstream_error` retryable true。
- `loadMessages 加载与流式保护`：mock `getMessages` resolve `[m1]` → `await chat.loadMessages('c1')` 设置 conversationId/messages/error null；`chat.streaming=true` 时再调用 → `getMessages` 调用次数不变。
- `删除当前会话清空`：`conversationId='c1'`、messages 非空；mock `deleteConversation` resolve → `await chat.deleteConversation('c1')` → conversations 移除、conversationId null、messages []。
- `clearConversation 与 reset`：clear 只清 conversationId/messages/error；reset 清 conversations/streaming/live/error。
- `无 live 时事件不崩`：`chat.handleEvent({type:'content_delta', text:'x'})` 不抛错。

- [ ] **Step 2: 运行**

Run: `cd frontend && pnpm test -- src/__tests__/chat-store.spec.ts`
Expected: 全部 PASS。

- [ ] **Step 3: 失败处理**（同 Task 2 Step 4；实现 `frontend/src/stores/chat.ts`）。

- [ ] **Step 4: 提交**

```bash
git add frontend/src/__tests__/chat-store.spec.ts frontend/src
git commit -m "test(frontend): cover chat store state machine and error mapping"
```

---

### Task 11: 前端 API 层、SSE 解析与 lib 边界测试

**Files:**
- Create: `frontend/src/__tests__/api.spec.ts`
- Modify: `frontend/src/__tests__/citations.spec.ts`
- Modify: `frontend/src/__tests__/markdown.spec.ts`
- Modify: `frontend/src/__tests__/sse.spec.ts`

**Interfaces:**
- Consumes: `api`/`ApiError`（`../api/http`）、`getSession/login/logout`、`listConversations/.../sendMessage/regenerate`、`streamSse`/`SseHttpError`、`extractSources/insertCitationMarkers/sourceCounts/flattenToolEvent/eventsFromServerToolCalls/toolEventsToServerToolCalls`、`renderMarkdown`。
- Produces: 新增测试。

- [ ] **Step 1: `api.spec.ts`**

用 `vi.stubGlobal('fetch', vi.fn())`，`afterEach(() => vi.unstubAllGlobals())`。

测试与断言：
- `api 成功解析 JSON`：fetch 返回 200 `{"items":[1]}` → `await api('/conversations')` 得 `{items:[1]}`；fetch 收到 URL `'/api/conversations'`、credentials `'same-origin'`、header `Content-Type: application/json`。
- `api 204 返回 undefined`：返回 `new Response(null,{status:204})` → `undefined`。
- `api 非 2xx 抛 ApiError`：400 `{"detail":"not_found"}` → `err.status===400 && err.detail==='not_found'`；400 非 JSON 文本 → status 400、detail 为 statusText（`wrap` 用 `new Response('oops',{status:400,statusText:'Bad Request'})`）。
- `session API 契约`：`login('k')` → POST `/api/session` body `{"api_key":"k"}`；`getSession` → GET `'/api/session'`；`logout` → DELETE，且 204 返回 undefined。
- `conversations API 契约`：`listConversations` 解包 `{items}`；`createConversation` POST；`renameConversation(id,t)` PATCH body `{title:t}`；`deleteConversation` DELETE 204；`getMessages` 解包 `{items}`；`sendMessage('c1', {content,model,thinking,web_search}, handler, signal)` → POST `/api/conversations/c1/messages`，fetch body 含四字段与 signal；`regenerate('c1',{model,thinking,web_search},handler,signal)` body 含 `regenerate:true`。

- [ ] **Step 2: `sse.spec.ts` 追加**

- `结尾无换行的缓冲行也会解析`：Response 只 enqueue `'data: {"type":"content_delta","text":"末"}'` 无 `\n` 并 close → 收到该事件。
- `非法 JSON 行触发 onError`：`'data: {bad\n\n'` → `onError` 被调用且收到 SyntaxError；后续不再崩溃。
- `非 2xx 纯文本响应`：500 `new Response('boom',{status:500,statusText:'Internal Server Error'})` → `SseHttpError` status 500、detail `'Internal Server Error'`、`conversationId` undefined。
- `请求头与同源凭证`：断言 fetch 的 URL 为 `'/api' + path`、headers 含 `Accept: text/event-stream`、`credentials: 'same-origin'`。

- [ ] **Step 3: `citations.spec.ts` 追加**

- `flattenToolEvent 处理 null/非对象`：`flattenToolEvent(null)`/`flattenToolEvent(undefined)` → `null`；扁平事件原样返回。
- `eventsFromServerToolCalls 还原嵌套 call`：`[{index:0,calls:[{index:0,status:'completed',sources:[{url:'https://a.com',title:'A'}],page:{url:'https://b.com',title:'B'}}]}]` → 2 个 `call_completed`，第一个含 sources，第二个含 page。
- `toolEventsToServerToolCalls 合并同 step`：两个同 step 的 `call_completed` 事件 → 一个 step `{index:0, calls:[...2]}`，字段 index/status/action/sources/page 保留。
- `insertCitationMarkers 边界`：标注覆盖到字符串末尾 `(0,3)` on `'abc'` → `abc[[cite:1]]`；无有效标注原样返回；`annotations` 中 `url` 缺失跳过。

- [ ] **Step 4: `markdown.spec.ts` 追加**

- `净化事件处理器与危险标签`：`renderMarkdown('<svg onload=alert(1)></svg><iframe src="https://e.com"></iframe><img src=x onerror=alert(2)>')` → 不含 `<svg`、`<iframe`、`onerror`、`onload`。
- `净化 data: 链接`：`[x](data:text/html,<script>alert(1)</script>)` → 不含 `javascript:`/`data:text/html` 作为 href（断言输出不含 `href="data:`）。
- `代码块内脚本被转义`：`` ```html\n<script>alert(1)</script>\n``` `` → 不含 `<script>`（应有转义实体），含 `hljs`。
- `引用标记边界`：`renderMarkdown('[[]] [[cite:abc]] [[cite:1]]')` → 含 `data-cite="1"` 且不含 `data-cite="abc"`。

- [ ] **Step 5: 运行**

Run: `cd frontend && pnpm test -- src/__tests__/api.spec.ts src/__tests__/sse.spec.ts src/__tests__/citations.spec.ts src/__tests__/markdown.spec.ts`
Expected: 全部 PASS。

- [ ] **Step 6: 失败处理**（同 Task 2 Step 4；实现 `frontend/src/api/*` / `src/lib/*`）。

- [ ] **Step 7: 提交**

```bash
git add frontend/src/__tests__/api.spec.ts frontend/src/__tests__/sse.spec.ts frontend/src/__tests__/citations.spec.ts frontend/src/__tests__/markdown.spec.ts frontend/src
git commit -m "test(frontend): cover api layer, sse parsing and markdown safety"
```

---

### Task 12: 全量运行、矩阵终稿与验收报告

**Files:**
- Modify: `docs/testing/pre-launch-acceptance.md`

**Interfaces:**
- Consumes: Tasks 1–11 的测试与修复结果。
- Produces: 最终验收报告（矩阵结论、统计、残余风险、建议结论）。

- [ ] **Step 1: 全量运行**

Run:
```bash
cd backend && uv run pytest -q
cd ../frontend && pnpm test && pnpm type-check && pnpm build
```
Expected: 后端全部 passed；前端全部 passed；type-check 无错误；build 成功。记录实际数字（passed 数、文件数、耗时）。

- [ ] **Step 2: 更新矩阵结论**

逐行把矩阵从初稿更新为最终值：
- 现有测试已断言契约 → `✔`，在「现有/新增测试」列填 `backend/tests/test_*.py::test_name` 或 `frontend/src/__tests__/*.spec.ts: 测试名`。
- 本次新增测试覆盖 → `＋`。
- 本次修复实现偏差 → `⚠`，备注写修复文件与测试名。
- 仍无法代码化覆盖 → `✗` 并归入「残余风险」。

在「结论统计」表填入最终计数（✔ / ＋ / ⚠ / ✗）。

- [ ] **Step 3: 追加「修复记录」「残余风险」「建议结论」三节**

```markdown
## 修复记录（⚠）
| ID | 偏差 | 修复文件 | 回归测试 |
（无则写「无」）

## 残余风险（✗）
- 真实 DeepSeek 上游响应形状：只用手工 fixture 验证，未用真实 Key 冒烟
- 浏览器真实交互与视觉布局/窄屏
- MySQL 运行时与 Alembic 迁移执行
- Nginx SSE 代理缓冲

## 建议结论
<通过 / 有条件通过 / 不通过>：理由（是否有未解决的 ✗ 或 ⚠）
```

- [ ] **Step 4: 提交**

```bash
git add docs/testing/pre-launch-acceptance.md
git commit -m "docs(testing): finalize pre-launch acceptance matrix and report"
```

---

## Self-Review

- **Spec coverage:** 设计文档 §5.1（审计矩阵、后端补测、前端组件/store/路由、全量运行与报告）由 Tasks 1–12 覆盖；已知冲突 X1 在 Task 1 显式列为待用户决定，不自行实现。
- **Step scan:** 每个测试步骤给出测试名与断言；运行步骤给出命令与期望；失败处理统一指向 规格对照 → 修复或停下报告。
- **Type consistency:** 前端 helper 名称 `freshPinia`/`testRouter`/`flushPromises` 在 Task 6 定义并在 Tasks 9–10 复用；mock 的 API 函数名与 `src/api/conversations.ts`、`src/api/session.ts` 导出一致。
- **Review Focus:** 5 条分别落在 Task 7（码点边界）、Task 2（Key 泄漏）、Task 5（断线/无 finish_reason/异常）、Task 5+test_service（并发）、Task 5/11（上游异常与 XSS/危险内容）。
