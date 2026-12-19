# DeepSeek 聊天助手网页端 实现计划 · 前端 Task List

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> 本文件是 `2026-12-18-deepseek-chat-webapp.md` 拆分出的**前端部分**（F1–F4）。后端任务见 `2026-12-18-deepseek-chat-webapp-backend.md`；Nginx/CI/部署文档在后端 Task B9。

**Goal:** Vue 3 前端：Key 输入页、侧边栏会话管理、SSE 流式聊天（深度思考折叠、联网搜索过程与来源、正文引用与 Markdown/代码/公式渲染）、停止生成、重新生成、错误提示与刷新恢复历史。

**Architecture:** `frontend/`（Vue3 + TS + Tailwind CSS v4，Vite 构建，开发期代理 `/api` 到 FastAPI）。SSE 用 `fetch` + `ReadableStream` 手动解析（POST 无法用 EventSource）；状态用 Pinia；所有接口同源 cookie 鉴权。

**Tech Stack:** Vue 3 / TypeScript / Vite / Tailwind CSS v4 (`@tailwindcss/vite`) / Pinia / vue-router / marked / highlight.js / katex / dompurify / lucide-vue-next / vitest / @vue/test-utils / jsdom。

**Spec:** `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md`（执行前先读）

## Global Constraints

- 模型白名单与展示名：`deepseek-flash`（`DeepSeek-V4.1-Flash`，默认）、`deepseek-v4-pro`（`DeepSeek-V4-Pro`）。**不得使用** `deepseek-chat` / `deepseek-reasoner`。
- 联网开关仅对 `deepseek-flash` 可用；模型切到 `deepseek-v4-pro` 时 `webSearch` 自动置 false，联网按钮 disabled + `title="联网搜索仅支持 deepseek-flash"`。
- 客户端「深度思考」「联网搜索」默认均为关闭（`{model:'deepseek-flash', thinking:false, webSearch:false}`），写入 localStorage `dschat:settings`，**localStorage 不存 Key**。
- 单条用户输入上限 32768（用 `Array.from(content).length` 码点数校验）。
- 409 冲突响应 `{"detail":"generation_in_progress","conversation_id":"<id>"}` → 提示「上一条回答还在生成中」。
- 本站 SSE 事件仅：`message_start`、`reasoning_delta`、`tool_event`、`content_delta`、`title`、`done`、`error`；错误码集合：`invalid_key`、`insufficient_balance`、`rate_limited`、`context_length`、`upstream_error`。
- API 路径前缀 `/api`；同源 cookie（`credentials: 'same-origin'`）。
- 模型输出是不可信内容：Markdown 渲染后必须经 DOMPurify 净化。
- 包管理用 `pnpm`；每个任务结束提交一次 git（仓库根 `/Users/zsc/Desktop/2601B/DeepSeekProject`）。

## 后端接口契约（前端按此对接）

| 方法 | 路径 | 响应 / 说明 |
|------|------|-------------|
| GET | `/api/session` | `{authenticated, balance: [{currency,total_balance}] \| null}` |
| POST | `/api/session` | body `{api_key}` → 同上；400 `invalid_key_format`/`invalid_key`；502 `upstream_unavailable` |
| DELETE | `/api/session` | 204 |
| GET | `/api/conversations` | `{items: Conversation[]}` |
| POST | `/api/conversations` | 201 `Conversation`（`title="新对话"`） |
| PATCH | `/api/conversations/{id}` | body `{title}` → `Conversation` |
| DELETE | `/api/conversations/{id}` | 204 |
| GET | `/api/conversations/{id}/messages` | `{items: Message[]}` |
| POST | `/api/conversations/{id}/messages` | body `{content?, model, thinking, web_search, regenerate?}` → `text/event-stream`；错误响应 JSON `{detail, conversation_id?}` |

共享类型（`src/types.ts`，与后端 schemas 对齐）：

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

## Review Focus（前端）

1. **含 emoji / 中文 / 代理对的正文 + 联网引用 `start_index/end_index`（按 Unicode 码点）**：上标必须插在正确位置，不能错位或切坏字符。
2. **模型输出含恶意 HTML（`<script>`、`<img onerror>` 等）**：渲染结果必须被净化，不执行脚本。
3. **停止生成 / 生成中刷新**：点停止后保留已生成内容并显示「已中断」，随后可从后端刷新到落库结果；错误态可「重试」（调用 regenerate，不重复发 user 消息）。
4. **双击发送 / 两个标签页同时发消息**：第二次请求收到 409，显示「上一条回答还在生成中」，不重复追加 user 消息、不产生两条交错流。
5. **关闭深度思考或联网搜索 / 切到 v4-pro**：请求体 `thinking:false`、`web_search:false` 正确；v4-pro 时联网开关禁用且自动关闭。

## 文件结构（前端）

```
frontend/
  package.json  vite.config.ts  tsconfig*.json  index.html
  src/main.ts  src/App.vue  src/router.ts  src/style.css  src/types.ts
  src/api/http.ts  src/api/sse.ts  src/api/session.ts  src/api/conversations.ts
  src/stores/session.ts  src/stores/chat.ts
  src/lib/citations.ts  src/lib/markdown.ts
  src/components/Sidebar.vue  KeyGate.vue  ChatView.vue  MessageList.vue  MessageItem.vue
                 ReasoningBlock.vue  ToolSteps.vue  MarkdownBody.vue  Composer.vue  ErrorBanner.vue
  src/pages/HomeView.vue  src/pages/ChatPage.vue
  src/__tests__/sse.spec.ts  citations.spec.ts  markdown.spec.ts
```

---

### Task F1: 前端工程脚手架、类型、HTTP 封装、SSE 解析器与路由

**Files:**
- Create: `frontend/*`（Vite 脚手架、Tailwind v4、vitest 配置）, `frontend/src/style.css`, `frontend/src/main.ts`, `frontend/src/App.vue`, `frontend/src/types.ts`, `frontend/src/api/http.ts`, `frontend/src/api/sse.ts`, `frontend/src/api/session.ts`, `frontend/src/api/conversations.ts`, `frontend/src/router.ts`, `frontend/src/__tests__/sse.spec.ts`

**Interfaces:**
- `http.ts`：`class ApiError extends Error { status: number; detail: string }`；`async function api<T>(path: string, init?: RequestInit): Promise<T>`：`fetch('/api' + path, { credentials: 'same-origin', headers: {'Content-Type':'application/json', ...init?.headers}, ...init })`；`!res.ok` → 解析 JSON `detail` 抛 `ApiError`；204 → `undefined as T`；否则 `res.json()`。
- `sse.ts`：`class SseHttpError extends Error { status: number; detail: string; conversationId?: string }`；`interface SseHandler { onEvent(e: SseEvent): void; onError?(err: unknown): void }`；`async function streamSse(path: string, body: unknown, handler: SseHandler, signal?: AbortSignal): Promise<void>`：POST JSON `Accept: text/event-stream`；`!res.ok` → 读 JSON，`handler.onError(new SseHttpError(status, detail, json.conversation_id))`；否则 `res.body!.getReader()` + `new TextDecoder()`（`decode(chunk, {stream: true})`），按 `\n` 累积行，`line.startsWith('data:')` 时 `JSON.parse(line.slice(5).trim())` 并 `handler.onEvent`；`AbortError` 静默返回（不调 `onError`）；其他网络错误 → `handler.onError(err)`。
- `session.ts`：`getSession(): Promise<SessionInfo>`、`login(apiKey: string): Promise<SessionInfo>`（POST）、`logout(): Promise<void>`（DELETE）。
- `conversations.ts`：`listConversations(): Promise<Conversation[]>`（解包 `items`）、`createConversation(): Promise<Conversation>`、`renameConversation(id, title): Promise<Conversation>`、`deleteConversation(id): Promise<void>`、`getMessages(id): Promise<Message[]>`（解包 `items`）、`sendMessage(id, body: {content: string; model: ModelId; thinking: boolean; web_search: boolean}, handler, signal)`、`regenerate(id, body: {model: ModelId; thinking: boolean; web_search: boolean}, handler, signal)`。
- `router.ts`：`/` → `HomeView`，`/c/:id` → `ChatPage`（组件在 F2 建，先用占位组件 `<div>Home</div>` 防止编译失败，F2 换成实际页面）。

- [ ] **Step 1: 初始化前端工程**

```bash
cd /Users/zsc/Desktop/2601B/DeepSeekProject && mkdir -p frontend && cd frontend
pnpm create vite@latest . --template vue-ts
pnpm install
pnpm add vue-router pinia marked highlight.js katex dompurify lucide-vue-next
pnpm add -D tailwindcss @tailwindcss/vite vitest @vue/test-utils jsdom
```

- `vite.config.ts`：`plugins: [vue(), tailwindcss()]`；`resolve.alias { '@': '/src' }`；`server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8000' } }`；`test: { environment: 'jsdom' }`（从 `vitest/config` 导入 `defineConfig`）。
- `src/style.css`：`@import "tailwindcss";` `@import "katex/dist/katex.min.css";` `@import "highlight.js/styles/github.css";`；`main.ts` 引入 `style.css` 并挂 `createPinia()` 与 `router`；`App.vue` 渲染 `<router-view/>`。
- `package.json` scripts：`"test": "vitest run"`、`"type-check": "vue-tsc --noEmit"`。

- [ ] **Step 2: 写失败测试** `frontend/src/__tests__/sse.spec.ts`
  - 用 `new Response(new ReadableStream({start(c){ c.enqueue(enc.encode('data: {"type":"reasoning_delta","text":"思')) ; c.enqueue(enc.encode('考"}\n\ndata: {"type":"done","finish_reason":"stop","interrupted":false,"annotations":[],"title":null,"message_id":"m1"}\n\n')); c.close() }}), {status:200})` stub `globalThis.fetch` → 收集事件，2 个事件、中文不损坏。
  - 409：`new Response(JSON.stringify({detail:'generation_in_progress', conversation_id:'c1'}), {status:409})` → `onError` 收到 `SseHttpError`，`status===409`、`conversationId==='c1'`。
  - AbortController 已 abort 或 abort 后 fetch 抛 `DOMException('Aborted','AbortError')` → `onError` 不被调用。
- [ ] **Step 3: 确认失败**：`cd frontend && pnpm test`。
- [ ] **Step 4: 实现** `types.ts`、`http.ts`、`sse.ts`、`session.ts`、`conversations.ts`、`router.ts`、`main.ts`、`App.vue`。
- [ ] **Step 5: 通过**：`pnpm test && pnpm type-check && pnpm build`。
- [ ] **Step 6: 提交**：`git add frontend && git commit -m "feat(frontend): scaffold, api client, SSE reader and router"`

---

### Task F2: 登录态 store、Key 输入页、侧边栏与页面外壳

**Files:**
- Create: `frontend/src/stores/session.ts`, `frontend/src/stores/chat.ts`（本任务只含会话列表部分）, `frontend/src/components/KeyGate.vue`, `frontend/src/components/Sidebar.vue`, `frontend/src/pages/HomeView.vue`, `frontend/src/pages/ChatPage.vue`
- Modify: `frontend/src/App.vue`, `frontend/src/router.ts`

**Interfaces:**
- `useSessionStore()`：state `authenticated: boolean | null`（null=探测中）、`balance: Balance[] | null`、`error: string | null`；actions `fetchSession()`（`getSession()` → 写 authenticated/balance；网络错误 → authenticated=false）、`login(apiKey: string): Promise<boolean>`（成功更新 state 返回 true；`ApiError` 400 `invalid_key` → `error='API Key 无效，请检查后重试'`；`invalid_key_format` → `'请输入有效的 API Key'`；502/其他 → `'服务暂时不可用，请稍后重试'`；返回 false）、`logout()`（`api.logout()` 后 `authenticated=false`、`balance=null` 并清 chat store）。
- `useChatStore()`（本任务部分）：state `conversations: Conversation[]`；actions `loadConversations()`、`createConversation(): Promise<Conversation>`（POST 后插入列表顶部）、`renameConversation(id, title)`、`deleteConversation(id)`。
- `KeyGate.vue`：全屏居中卡片；标题「DeepSeek 聊天助手」；密码输入框（可切换明文）+「开始使用」按钮（加载中禁用）；说明「仅用于代你调用 DeepSeek API，加密保存在服务器，可随时更换。」；链接 `https://platform.deepseek.com/api_keys` 新窗口；错误红字显示。
- `Sidebar.vue`：props `conversations: Conversation[]`、`activeId?: string | null`、`balance: Balance[] | null`；emits `new`、`rename(id, title)`、`delete(id)`、`change-key`。顶部「新建对话」按钮；会话列表（当前项高亮；hover 出现重命名/删除图标；重命名为行内输入，Enter 提交 / Esc 取消；删除 `window.confirm('确定删除这个对话吗？')`）；底部显示余额（`balance?.[0]` → `{currency} {total_balance}`）与「更换 API Key」按钮。
- `App.vue`：`onMounted(() => session.fetchSession())`；`authenticated === null`（探测中）→ 显示加载占位（不渲染 KeyGate，避免刷新时登录页一闪而过）；`authenticated === false` → 渲染 `KeyGate`（`login` 成功后自动切换到主界面）；`authenticated === true` → 渲染含侧边栏的布局（`<Sidebar>` + `<router-view>`；窄屏侧边栏为抽屉，`Menu` 图标按钮切换）。
- `HomeView.vue`：无会话时居中欢迎「有什么可以帮您？」+ `Composer`（F4 接入，本任务占位文字）。
- `ChatPage.vue`：读 `route.params.id`，本任务占位显示「会话 {id}」。

- [ ] **Step 1: 实现**上述文件（UI 层以类型与手动核对为准）。
- [ ] **Step 2: 验证**：`pnpm type-check && pnpm build` 通过；手动核对（后端运行中）：未登录见 KeyGate；错误 Key 提示「API Key 无效，请检查后重试」；有效 Key 进入首页、侧边栏显示余额；刷新仍保持；新建/重命名/删除会话生效；「更换 API Key」回到 KeyGate。
- [ ] **Step 3: 提交**：`git commit -m "feat(frontend): session store, key gate, sidebar and app shell"`

---

### Task F3: 引用码点映射、来源提取与 Markdown 渲染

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
- `markdown.ts`：`renderMarkdown(text: string): string`：`marked.use(citeExtension)`（inline tokenizer 匹配 `/^\[\[cite:([\d,]+)\]\]/`，renderer 输出 `<sup class="cite">` 内多个 `<a class="cite-link" href="#src-{n}" data-cite="{n}">[{n}]</a>` 以逗号分隔；`href` 只指向页内来源锚点，不直接外链——避免 URL 注入）；`marked.parse(text, {gfm: true, breaks: true})`；代码块用 `highlight.js`（`hljs.highlightAuto(code).value`，`<pre><code class="hljs language-{lang}">`）；**然后 `DOMPurify.sanitize(html, {ADD_ATTR: ['target']})`**；公式不在此处理。
- `MarkdownBody.vue`：props `content: string`；`v-html="renderMarkdown(content)"`；`watch(content)` 后 `nextTick` 调 `katex.renderMathInElement(el, {delimiters: [{left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},{left:'$',right:'$',display:false},{left:'\\(',right:'\\)',display:false}], throwOnError:false})`。
- `ToolSteps.vue`：props `events: ToolEvent[]`、`sources: SourceItem[]`、`streaming: boolean`；流式中显示「正在搜索… / 正在阅读…」（据最近未完成 `call_started` 的 `action.type` 与 `queries`/`url`）；完成后摘要「已搜索 {searches} 次 · 已读取 {pages} 个网页」（`sourceCounts`）；来源卡片列表（每个 `<li :id="'src-' + (i+1)">` 标题链接新窗口、`site_name`、`snippet` 截断）。`events` 为空且 sources 为空时不渲染。

- [ ] **Step 1: 写失败测试** `citations.spec.ts`：
  - `insertCitationMarkers("😀你好世界", [ann(1,3,"https://a.com","A")], [])` → `text === "😀你好[[cite:1]]世界"`，`refs.length===1`。
  - 两处不同 URL → `[[cite:1]]`、`[[cite:2]]`；同 URL 第二次 → 仍 `[[cite:1]]`；同一 `end` 两个 URL → `[[cite:1,2]]`；越界（end=99）跳过；`start >= end` 跳过。
  - `extractSources`：两个步骤（search sources 含重复 URL + read_url page）→ 去重且保持顺序，page 也有条目。
  - `sourceCounts`：3 个 `call_completed`（2 个带 sources、1 个带 page）→ `{searches:2, pages:1}`。
  `markdown.spec.ts`：`renderMarkdown("**hi**\n\n```ts\nconst a=1\n```\n[[cite:1]]")` 含 `<strong>hi</strong>`、`class="hljs`、`<sup class="cite">`、`data-cite="1"`；`renderMarkdown("<script>alert(1)</script><img src=x onerror=alert(2)>")` → 不含 `<script`、不含 `onerror`；普通 HTML 链接被净化后保留 `href`。
- [ ] **Step 2: 确认失败**：`pnpm test`。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 通过**：`pnpm test && pnpm type-check`。
- [ ] **Step 5: 提交**：`git commit -m "feat(frontend): citation mapping, source extraction and safe markdown rendering"`

---

### Task F4: 聊天状态机、消息渲染、输入框与对话页

**Files:**
- Create: `frontend/src/components/Composer.vue`, `MessageList.vue`, `MessageItem.vue`, `ReasoningBlock.vue`, `ErrorBanner.vue`, `ChatView.vue`
- Modify: `frontend/src/stores/chat.ts`（加消息与流式部分）, `frontend/src/pages/HomeView.vue`, `frontend/src/pages/ChatPage.vue`, `frontend/src/App.vue`（如需）

**Interfaces:**
- `useChatStore()` 新增 state：`conversationId: string | null`、`messages: Message[]`、`streaming: boolean`、`live: { id: string; reasoning: string; content: string; toolEvents: ToolEvent[]; annotations: Citation[]; title: string | null } | null`、`error: { code: ErrorCode; message: string; retryable: boolean; topUpUrl?: string } | null`、`settings: { model: ModelId; thinking: boolean; webSearch: boolean }`（默认 `{model:'deepseek-flash', thinking:false, webSearch:false}`；读写 localStorage `dschat:settings`，不存 Key）。内部 `abort: AbortController | null`。
  - actions：
    - `loadMessages(id)` → `messages = await getMessages(id); conversationId = id; error = null`。
    - `send(content: string)`：`streaming` 或空内容返回；清 error；若 `!conversationId` 先 `createConversation()` 并 `router.replace('/c/' + id)`；乐观 push user 消息（`id: 'tmp-user'`）；初始化 `live`（`id: ''`）、`streaming = true`、`abort = new AbortController()`；调 `sendMessage(conversationId, {content, model, thinking, web_search: webSearch}, { onEvent: handleEvent, onError: (e) => handleStreamError(e) }, abort.signal)`；`finally`：若因 abort（`stop()` 设置 `stoppedByUser`），`await sleep(200)` 后 `loadMessages(conversationId)`；无论如何 `streaming = false; live = null; abort = null; loadConversations()`。
    - `handleEvent(e)`：`message_start` → 临时 user 消息 id 改为 `e.user_message_id`；push assistant 占位消息到 `messages`（`id=e.assistant_message_id, role:'assistant', content:'', reasoning_content:'', meta:null, created_at: now`），`live.id = e.assistant_message_id`；`reasoning_delta` → `live.reasoning += e.text`；`content_delta` → `live.content += e.text`；`tool_event` → `live.toolEvents.push(e.event)`；`title` → `live.title = e.title` 并把列表中该会话 `title` 更新为 `e.title`；`done` → 更新对应消息 `meta = {model, thinking_enabled, web_search_enabled, finish_reason: e.finish_reason, interrupted: e.interrupted, annotations: e.annotations, server_tool_calls: []}`、`reasoning_content = live.reasoning || null`、`content = live.content`、`title` 用 `e.title`；`error` → 设置 `error`（`{code: e.code, message: e.message, retryable: e.code !== 'invalid_key' && e.code !== 'insufficient_balance'}`；`insufficient_balance` 额外带 `topUpUrl: 'https://platform.deepseek.com/top_up'`）。
    - `handleStreamError(err)`：`SseHttpError` 409 → `error = {code:'upstream_error', message:'上一条回答还在生成中', retryable:false}`；其他 `SseHttpError`/`ApiError`/网络 → `error = {code:'upstream_error', message:'网络异常，请稍后重试', retryable:true}`。
    - `regenerate()`：非 streaming 且 `conversationId` 存在；清 error；若末尾是 assistant 且非空则从 `messages` 移除；重置 `live`/`streaming`/`abort`；调 `regenerate(conversationId, {model, thinking, web_search: webSearch}, ...)`；收尾同 `send`（停止后同样 reload）。
    - `stop()`：`abort?.abort()`。
    - `clearError()`。
- `Composer.vue`：`<textarea>` 自增高；Enter 发送、Shift+Enter 换行、`e.isComposing` 时不发送；码点数（`Array.from(text).length`）> 32768 时禁止发送并提示「消息不能超过 32768 个字符」；发送按钮：空闲为发送图标（空内容禁用），`streaming` 时变为「停止生成」（`Square` 图标，emit `stop`）；工具条：两个胶囊开关「深度思考」「联网搜索」（激活态高亮），模型下拉标签 `DeepSeek-V4.1-Flash`（`deepseek-flash`）/ `DeepSeek-V4-Pro`（`deepseek-v4-pro`）；模型切到 `deepseek-v4-pro` 时 `webSearch` 自动置 false 且联网按钮 disabled + `title="联网搜索仅支持 deepseek-flash"`；开关状态写回 chat store `settings`（持久化）。
- `MessageItem.vue`：props `message: Message`、`isLastAssistant: boolean`、`streaming: boolean`、`live?: {...}`（流式覆盖 reasoning/content/toolEvents）；emits `regenerate`、`copy`。user：右侧气泡 `whitespace-pre-wrap`；assistant：`ReasoningBlock`（`reasoning_content` 或 live.reasoning 非空时）、`ToolSteps`（`meta?.server_tool_calls` → `extractSources`，`live.toolEvents` 或由 server_tool_calls 平铺的事件 + `sourceCounts`）、`MarkdownBody`（`insertCitationMarkers(content, annotations, sources)` 的 `text` 给 MarkdownBody，`refs` 传给 ToolSteps 渲染来源卡片带 `id="src-{n}"`）、`interrupted` 时灰色「已中断」标签；hover 操作条：复制（`navigator.clipboard.writeText` 后 2 秒显示「已复制」）、`isLastAssistant && !streaming` 时显示「重新生成」按钮（emit）。
- `ReasoningBlock.vue`：props `text: string`、`streaming: boolean`；`expanded` 初始 `streaming`；`watch(streaming, (v, old) => { if (old && !v) expanded = false })`；标题 `streaming ? '思考中…' : '已深度思考'`；点击切换；正文 `whitespace-pre-wrap text-sm text-gray-500`。
- `ErrorBanner.vue`：props `error`；显示 message；`retryable` 时显示「重试」按钮 emit `retry`；`code === 'invalid_key'` 显示「重新填写 Key」按钮 emit `change-key`；`code === 'insufficient_balance'` 显示充值链接 `topUpUrl`。
- `MessageList.vue`：渲染 `messages`（若流式中，最后占位消息从 `live` 取实时字段）；新内容时若用户未上滚则 `scrollIntoView` 到底；用户上滚后显示「回到底部」按钮。
- `ChatView.vue`：props 无，用 `useRoute()`；`watch(() => route.params.id, id => { if (id) loadMessages(id); else { conversationId=null; messages=[] } }, {immediate:true})`；`ErrorBanner`（`retry` → `regenerate()`，`change-key` → `session.logout()`）；`MessageList`（`@regenerate="regenerate"`）；`Composer`（`@send="send"`，`@stop="stop"`）。
- `HomeView.vue`：`conversationId=null, messages=[]`；居中标题「有什么可以帮您？」+ `Composer`；发送时走 `send`（内部自动建会话并跳转）。
- `ChatPage.vue`：渲染 `ChatView`。

- [ ] **Step 1: 实现**。
- [ ] **Step 2: 验证**：`pnpm type-check && pnpm build` 通过。
- [ ] **Step 3: 手动联调清单**（需后端 + 真实 DeepSeek Key）：普通对话流式；关闭/开启深度思考（关闭时不出现思考块）；联网搜索出现搜索状态、来源卡片、正文上标且 emoji 文本位置正确；停止生成保留并标「已中断」，刷新后仍在；重新生成替换上一条；余额不足提示充值；无效 Key 提示重填；刷新后历史/思考/来源/上标恢复；两个标签页同时发 → 第二个提示「上一条回答还在生成中」；窄屏（375px）可用、无横向滚动。
- [ ] **Step 4: 提交**：`git commit -m "feat(frontend): chat state machine, streaming rendering, composer, stop and regenerate"`

---

## 说明：上线部分

Nginx 同源配置、GitHub Actions CI（含 frontend job：`pnpm test` / `type-check` / `build`）、README 部署步骤见后端 Task List 的 **Task B9**。

## 自检记录（前端）

- **覆盖**：F1 脚手架/类型/HTTP/SSE/路由；F2 登录态/KeyGate/侧边栏/外壳；F3 引用码点/来源/Markdown/XSS 净化；F4 聊天状态机/停止/重新生成/输入框/渲染/错误提示/手动联调。
- **类型一致性**：`tool_event` 为 `{event: ToolEvent}`；`done` 为 `{finish_reason, interrupted, annotations, title, message_id}`；`Message.meta` 对应 `MessageMeta`；`SseHttpError(status, detail, conversationId)`；`sendMessage` 请求体字段 `content/model/thinking/web_search`（蛇形 `web_search` 与后端一致）。
- **Review Focus 对应测试**：1 → F3（emoji 码点 + `markdown.spec.ts`）；2 → F3（XSS 净化测试）；3 → F4 手动联调（停止后 reload、重新生成）；4 → F1（409 `SseHttpError`）+ F4 `handleStreamError`；5 → F4 `Composer`（v4-pro 联网禁用）+ 手动联调。
