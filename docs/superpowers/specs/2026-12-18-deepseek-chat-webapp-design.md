# DeepSeek 聊天助手网页端 · 设计文档

日期：2026-12-18
状态：待用户确认（已根据审查意见补全停止生成、重新生成、并发、错误码与上下文规则）

## 1. 意图与目标

做一个公开上线的、类似 DeepSeek 网页版的聊天助手：不用注册登录，用户输入自己的 DeepSeek 官方 API Key 即可使用；支持多轮对话、SSE 流式输出、可开关的「深度思考」和「联网搜索」；每个用户的聊天历史保存在服务端 MySQL 中，按 API Key 归属。

为什么这样做：
- 公开上线，API 费用由用户自己的 Key 承担，站点运营方不垫付模型费用。
- 「输入 Key 即身份」避免了账号体系，同时用户换设备/浏览器输入同一个 Key 仍能看到自己的历史。
- 联网搜索与深度思考直接使用 DeepSeek 官方 Chat Completions API 的能力（`deepseek_web_search`、`thinking`），不接第三方搜索服务。

## 2. 已确认的决策（用户选定）

| 决策 | 选择 |
|------|------|
| 身份 | 用户自带 DeepSeek API Key；Key 是唯一用户标识 |
| Key 保管 | **方案 A**：服务端校验后加密存 MySQL，浏览器持 HttpOnly cookie；请求不带 Key |
| 部署形态 | **做法 1**：单仓库 `frontend/` + `backend/`，同域名；开发期 Vite 代理 `/api`，上线 Nginx 同源托管 |
| 范围 | 单用户多会话、纯文本单聊；支持复制、重新生成、停止生成；不支持图片上传 |

## 3. 目标 / 非目标 / 反目标

**目标**
- 打开网页 → 输入 Key → 立即对话；刷新后历史仍在。
- 流式输出打字机效果；深度思考过程可折叠查看；联网搜索时显示搜索中状态与参考来源。
- 回答渲染 Markdown、代码块高亮、数学公式。
- 侧边栏：新建会话、会话列表（自动标题）、重命名、删除。
- API Key 不以明文存库、不回显给前端。

**非目标（本期不做）**
- 注册/登录、找回账号、多 Key 切换。
- 图片/文件输入、语音、分享会话链接、导出。
- 第三方搜索 API、RAG 知识库。
- 移动端原生 App（网页需在窄屏可用，但不做专门适配）。

**反目标**
- 让 API Key 明文出现在数据库日志、错误信息或前端响应中。
- 让站点服务端保存/垫付任何 DeepSeek 费用。
- 无限流地公开部署（会造成资源滥用与滥用投诉）。

## 4. 约束与技术栈

- 前端：Vue 3 + TypeScript + Tailwind CSS v4（Vite 构建）。
- 后端：FastAPI + SQLAlchemy (async) / Alembic 迁移 + MySQL 8，包管理用 `uv`。
- DeepSeek API：OpenAI 兼容的 `/chat/completions`（`https://api.deepseek.com`），模型 `deepseek-flash`（V4.1-Flash，默认）与 `deepseek-v4-pro`。
  - 深度思考：官方默认开启思考；开启时传 `thinking: {type: "enabled"}` + `reasoning_effort: "high"`，关闭时必须显式传 `thinking: {type: "disabled"}`；流式时 `delta.reasoning_content` 为思考，`delta.content` 为正文。
  - 联网搜索：`tools: [{"type":"deepseek_web_search"}]`（必要时加 `deepseek_read_url`）。**官方说明联网工具仅支持 `deepseek-flash`**，选择 v4-pro 时联网开关禁用或提示。
  - 工具过程在流式 chunk 的 `choice.server_tool_event`（`step_reasoning_done` / `call_started` / `call_completed`，带 `sources`）；引用在最后一个 chunk 的 `delta.annotations`（`url_citation`，`start_index/end_index` 按 Unicode 码点）。
  - `title: {enabled: true}` 时，会话标题在最后一个 chunk 的 `delta.title`（只在会话第一次请求开启；响应最多等标题 5 秒；不一定返回，需兜底取用户消息前 20 字符）。
  - 历史上下文：未带 `tools` 时 `reasoning_content` 无需回传（传了也会被忽略）；带 `tools` 时历史轮次的 `reasoning_content` 需回传，且用过联网工具的 assistant 消息要原样回传 `server_tool_calls`（含 `signature`）。后端按会话保存 assistant 消息时同时保存 `reasoning_content` 与 `server_tool_calls`，构造请求时按是否带 `tools` 决定回传方式。
  - Key 校验：`GET /user/balance`，401 视为无效。
  - 旧模型名 `deepseek-chat` / `deepseek-reasoner` 已于 2026-07-24 停用，不得使用。

## 5. 候选做法与取舍

- **身份/Key 保管**
  - A（选定）：服务端加密保管，cookie 会话。体验最好，换设备可恢复历史；需要管理主密钥。
  - B（否决）：Key 存浏览器 localStorage、每请求带 Key。服务端零风险但每次换浏览器要重输，且每请求暴露 Key。
- **部署形态**
  - 1（选定）：单仓库同域名。cookie 同源、SSE 无跨域、部署单一。
  - 2（否决）：前后端分开域名。需 `SameSite=None` + CORS，SSE 跨域易踩代理缓冲坑。
- **其他被否决做法**：浏览器匿名 ID（换设备丢历史，且不能作为公开站点的身份）；第三方搜索 API（官方已内置）。

## 6. 架构

```
浏览器 (Vue3 SPA)
   │  cookie: uid (HttpOnly, 随机令牌)
   ▼
Nginx（上线时）── / → 前端静态文件； /api/* → FastAPI
   ▼
FastAPI (uv, async)
   ├─ MySQL 8：users / conversations / messages
   ├─ 加密服务：Key 用主密钥加密存储；user_id = sha256(key)
   └─ DeepSeek API (httpx 流式转发为本站 SSE)
```

### 6.1 数据模型（MySQL）

- `users`
  - `id` CHAR(64) PK —— `sha256(api_key)` 的十六进制（不可逆，作身份）
  - `api_key_encrypted` BLOB —— AES-GCM 密文（含 nonce/tag）
  - `created_at`、`last_seen_at`
- `browser_sessions`（cookie 令牌表，可选但推荐，便于注销与过期）
  - `token_hash` CHAR(64) PK，`user_id` FK，`expires_at`
- `conversations`
  - `id` CHAR(36) PK（UUID），`user_id` FK，`title` VARCHAR(255)（默认「新对话」），`created_at`，`updated_at`
- `messages`
  - `id` CHAR(36) PK，`conversation_id` FK，`role` ENUM('user','assistant')
  - `content` MEDIUMTEXT（正文）
  - `reasoning_content` MEDIUMTEXT NULL（思考过程）
  - `meta` JSON NULL —— 存 `{model, thinking_enabled, web_search_enabled, finish_reason, interrupted, annotations, server_tool_calls}`（`server_tool_calls` 为官方 `delta.server_tool_calls` 原样；`annotations` 为官方 `url_citation` 列表）
  - `created_at`
  - 索引：`(user_id, updated_at)` on conversations；`(conversation_id, created_at)` on messages。

### 6.2 身份与 Key 处理

- 用户提交 Key → 后端 `GET /user/balance` 校验（200 有效；401 无效；其他状态提示稍后重试）。
- 校验通过：`user_id = sha256(key)`；若 `users` 无此 id，则用主密钥加密 Key 入库（主密钥来自环境变量 `APP_MASTER_KEY`，32 字节，不落库）。
- 下发 cookie：`uid`（随机令牌），`HttpOnly; Secure; SameSite=Lax; Path=/`，有效期 30 天；库中只存 `sha256(uid)`。
- 后续所有请求：中间件按 cookie 查用户 → 解密 Key → 调用 DeepSeek。Key 永不返回前端、不写日志；错误信息只透传 DeepSeek 的错误码与简短中文提示。
- 失效处理：
  - 登录校验（`POST /api/session`）：Key 在 `/user/balance` 返回 200 即接受，即使余额为 0；余额随 `/api/session` 展示并提示充值入口。
  - 对话中：上游 401（Key 无效/被吊销）→ SSE `error` `{code:"invalid_key"}`，前端提示「API Key 无效，请重新填写」并引导到 Key 输入页；上游 402（余额不足）→ SSE `error` `{code:"insufficient_balance"}`，只提示去 DeepSeek 平台充值，不清除会话、不要求重填 Key。
  - 非流式接口（列表、读消息等）：只用本地 cookie 鉴权，不调 DeepSeek，因此 cookie 有效即可访问；Key 是否失效只在发起对话时暴露。
- 换设备：同一浏览器外输入同一个 Key，`sha256` 相同 → 查到同一 `user_id` → 历史一致。

### 6.3 REST API（前缀 `/api`）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/session` | 返回 `{authenticated: bool, balance?: {currency, total_balance}, models: [...]}` |
| POST | `/api/session` | body `{api_key}`；校验并建立 cookie；无效返回 400 |
| DELETE | `/api/session` | 清 cookie（「退出/更换 Key」） |
| GET | `/api/conversations` | 当前用户会话列表（按 `updated_at` 倒序） |
| POST | `/api/conversations` | 新建空会话 |
| PATCH | `/api/conversations/{id}` | 重命名 `{title}` |
| DELETE | `/api/conversations/{id}` | 删除会话及其消息 |
| GET | `/api/conversations/{id}/messages` | 会话消息（含 reasoning、meta） |
| POST | `/api/conversations/{id}/messages` | 发送用户消息并流式返回（SSE），body `{content, model, thinking, web_search, regenerate?: bool}`，见 6.4 |

所有会话/消息接口都校验 `conversation.user_id == 当前用户`，否则 404。

### 6.4 消息接口与本站 SSE 事件

后端调用 DeepSeek `/chat/completions`（`stream: true`），把上游 chunk 归一化为本站 SSE（`text/event-stream`），事件 `data: {json}`：

- `message_start` `{user_message_id, assistant_message_id}`
- `reasoning_delta` `{text}` —— 思考增量
- `tool_event` `{event: {type, step, call?, status?, action?, sources?, page?, error?}}` —— 转发 `server_tool_event`（原始事件放在 `event` 字段）
- `content_delta` `{text}` —— 正文增量
- `title` `{title}` —— 来自最后 chunk 的 `delta.title`
- `done` `{finish_reason, interrupted, annotations, title, message_id}` —— 完整落库后发出
- `error` `{code, message}` —— 上游错误；code 取 `invalid_key` / `insufficient_balance` / `rate_limited` / `context_length` / `upstream_error`。

**新建消息与重新生成规则**
- 普通发送：先写入 user 消息与一条空的 assistant 占位消息，`message_start` 返回两者 id；若首条消息，会话标题默认「新对话」。
- `regenerate: true`：`content` 忽略；取会话末尾的目标用户消息：若最后一条是 assistant 且前面有 user，先删除该 assistant，目标为它前面的 user；若最后一条本身就是 user（上次尝试没产出内容、占位消息已删），目标就是它，不删除任何消息；会话为空或最后一条 assistant 前没有 user 时返回 400。再用目标 user 消息重新生成并写入新占位消息。新尝试失败时旧回答已被删除，user 消息保留，界面显示「重新生成」按钮可再试。错误提示中的「重试」调用同一接口（`regenerate: true`），不会重复写入 user 消息。
- 并发：同一用户同时只允许一条生成中（全局按 user_id 计）；已有生成时新请求在 SSE 开始前返回 HTTP 409，前端提示「上一条回答还在生成中」并定位到那个会话。生成结束（含停止/断线）即释放。

**停止生成与落库**
- 前端「停止生成」按钮：中止 `fetch` 流（AbortController）。后端在客户端断开时停止读取上游、同样处理落库。
- 落库时机：收到 `done` 时 `finish_reason` 为 `stop`/`length`/`content_filter` 之一；客户端断开/停止、上游错误、或意外断流时标 `interrupted`。写入累计的 `reasoning_content`、`content`、meta，并更新 `conversations.updated_at`。
- 若思考与正文都为空 → 删除占位消息；只要产出了思考或正文任一部分 → 保留，meta 记 `interrupted: true`，界面显示「已中断」。中断的消息可被「重新生成」替换。
- 停止后若会话最后一条是 assistant 回答，工具栏出现「重新生成」。

**上下文构造**
- 取该会话全部消息（按时间）：user 消息 → `{role:"user", content}`；assistant 消息 → `{role:"assistant", content, reasoning_content?}`（仅当本次请求带 `tools` 时包含 reasoning_content）。
- 跳过 meta 标记 `interrupted: true` 的 assistant 消息（不把半截回答回传）。
- 除当前日期外不传其他 system prompt：每次请求在 `messages` 最前插入一条 `{"role":"system","content":"当前日期：YYYY-MM-DD"}`（按 `APP_TIMEZONE`（默认 `Asia/Shanghai`）动态计算当天日期，不写死、不落库）；不做自动摘要/截断——上下文超过模型窗口时 DeepSeek 返回错误，归一化为 `context_length`，前端中文提示「对话太长，请新建会话」。
- 单条用户输入上限 32k 字符，超限返回 422。

参数映射：
- `thinking=true` → `thinking:{type:"enabled"}, reasoning_effort:"high"`；否则 `thinking:{type:"disabled"}`（或省略，按官方推荐显式关闭）。
- `web_search=true` 且模型为 `deepseek-flash` → `tools:[{type:"deepseek_web_search"},{type:"deepseek_read_url"}]`。
- `title.enabled=true` 仅在会话尚无标题且本次为首条消息时启用；否则不带（标题用已有值），以省调用。

### 6.5 前端（Vue3 + TS + Tailwind v4）

布局仿 DeepSeek：左侧可折叠侧边栏（新建对话、会话列表、当前 Key 状态/更换 Key、余额显示），右侧主区（无消息时居中欢迎语 + 输入框，有消息时消息流 + 底部输入框）。输入框下方工具条：「深度思考」开关、「联网搜索」开关（选 v4-pro 时联网禁用并提示）、模型下拉。

- 首次访问未认证：全屏 Key 输入页（说明 Key 仅用于代调 API、加密保存、可随时更换；附获取 Key 的链接）。
- 流式渲染：思考区折叠块（流式时显示「思考中…」，完成后可展开）；联网时显示「正在搜索 · 已读取 N 个网页」与来源卡片（标题+站点+链接）；正文用 `marked` + `highlight.js` + KaTeX（`katex` 自动渲染插件）渲染，流式期间节流渲染。
- 引用：`annotations` 的 `start_index/end_index` 按 Unicode 码点切片，映射到来源编号上标，点击/悬停显示来源。注意 JS 字符串按 UTF-16 索引，需按码点转换。
- 消息操作：复制、重新生成（仅最后一条 assistant）、返回底部；生成中发送按钮变为「停止生成」。
- 断线/错误：SSE `error` 事件展示可重试提示；页面刷新后从 `/messages` 恢复历史（正在生成的会话若刷新，则显示已落库部分）。
- 本地持久化只存 UI 偏好（模型、开关），不存 Key。
- 状态管理用 Pinia（或组合式函数）；SSE 用 `fetch` + `ReadableStream` 解析（POST 无法用 EventSource）。

### 6.6 上线与运维

- 本地开发：`uv run uvicorn` + `vite dev`（代理 `/api`）；MySQL 用本机或 docker。
- 上线：Nginx 同域名，`/` 指向前端 `dist`，`/api/` 反代 FastAPI，对 `/api/conversations/*/messages` 关闭 `proxy_buffering`、延长 `proxy_read_timeout` 以保 SSE。
- 环境变量：`DATABASE_URL`、`APP_MASTER_KEY`、`DEEPSEEK_BASE_URL`、`APP_TIMEZONE`（默认 `Asia/Shanghai`）。
- 基础防护：消息长度上限 32k 字符、会话数量上限、每用户全局并发 1 条生成（多 worker 时用 MySQL 行锁或 Redis 实现）、慢查询日志不含 Key、请求日志脱敏。
- 测试：后端 pytest（身份/Key 校验 mock、会话 CRUD、SSE 事件归一化、归属校验、加密往返）；前端 vitest 对 SSE 解析与码点切片做单测。

## 7. 留给实现者

- 具体 ORM（SQLAlchemy 2 async）、迁移工具（Alembic）的版本与写法。
- 加密库选择（`cryptography` 的 AESGCM）与主密钥轮换方案（本期不做轮换，写入文档）。
- 前端组件拆分、样式细节、图标库（如 lucide-vue-next）。
- 限流的具体阈值与实现（如进程内计数或 Nginx `limit_req`）。
- 是否用 `safety_check`（默认不额外开启，使用 API 默认行为）。
