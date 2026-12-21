# 前端实现步骤（细粒度 Step 清单）

> 来源：`docs/superpowers/plans/2026-12-18-deepseek-chat-webapp-frontend.md`（Task F1–F4）。
> 执行规范：每一步是**一个可检查的动作**；按顺序执行；每步的「完成标准」满足后再进入下一步。
> 规范：TDD（先写失败测试 → 实现 → 跑通）；每个 Task 结束提交一次 git。
> 路径均相对仓库根 `/Users/zsc/Desktop/2601B/DeepSeekProject`；命令默认在 `frontend/` 下执行（除特别注明）。
> 后端契约以 `2026-12-18-deepseek-chat-webapp-backend.md` 的「接口契约速查」为准。

---

## 前置检查（开始 F1 之前）

- [x] **P1** 确认环境：`node -v`（≥ 20）、`pnpm -v`、`git status` 干净或有未提交改动已知。**完成标准**：命令有输出、知道当前仓库状态。
- [ ] **P2** 确认后端可用性（可选）：`curl -s http://127.0.0.1:8000/api/health` 返回 `{"status":"ok"}`。若后端尚未实现，F1–F4 的自动化测试与构建仍可完成，只有「手动联调」步骤需要后端。

---

# Task F1：前端工程脚手架、类型、HTTP 封装、SSE 解析器与路由

目标：一个能 `pnpm test` / `pnpm type-check` / `pnpm build` 的 Vue3+TS+Tailwind v4 工程，含与后端对齐的类型、`api()` 封装、`streamSse()` 解析器、路由。

### F1-1 创建 Vite 工程
- [x] 在 `frontend/` 目录执行 `pnpm create vite@latest . --template vue-ts`（目录为空时执行；若已有文件先确认）。**完成标准**：生成 `package.json`、`vite.config.ts`、`tsconfig*.json`、`index.html`、`src/`。
- [x] 执行 `pnpm install`。**完成标准**：退出码 0。

### F1-2 安装依赖
- [x] 运行：`pnpm add vue-router pinia marked highlight.js katex dompurify lucide-vue-next`
- [x] 运行：`pnpm add -D tailwindcss @tailwindcss/vite vitest @vue/test-utils jsdom`
- [x] **完成标准**：`package.json` 中出现上述依赖；`pnpm ls vue-router pinia marked highlight.js katex dompurify lucide-vue-next tailwindcss @tailwindcss/vite vitest @vue/test-utils jsdom` 无缺失。

### F1-3 配置 Vite（Tailwind v4 插件、别名、代理、vitest）
- [x] 改写 `frontend/vite.config.ts`：
  - 从 `vitest/config` 导入 `defineConfig`；
  - `plugins: [vue(), tailwindcss()]`（`import tailwindcss from '@tailwindcss/vite'`）；
  - `resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } }`；
  - `server: { port: 5173, proxy: { '/api': 'http://127.0.0.1:8000' } }`；
  - `test: { environment: 'jsdom' }`。
- [x] **完成标准**：`pnpm type-check`（或 `pnpm exec vue-tsc --noEmit`）通过。

### F1-4 配置 scripts 与样式
- [x] `package.json` 的 `scripts` 增加：`"test": "vitest run"`、`"type-check": "vue-tsc --noEmit"`（保留原有 `dev`/`build`/`preview`）。
- [x] 改写 `frontend/src/style.css`（替换脚手架默认内容）：

```css
@import "tailwindcss";
@import "katex/dist/katex.min.css";
@import "highlight.js/styles/github.css";
```

- [x] **完成标准**：`style.css` 只有这三行导入。

### F1-5 写入共享类型
- [x] 创建 `frontend/src/types.ts`，内容与前端计划文档「共享类型」代码块**逐字一致**（`ModelId`、`ErrorCode`、`Balance`、`SessionInfo`、`Conversation`、`Citation`、`SourceItem`、`MessageMeta`、`Message`、`ToolEvent`、`SseEvent`）。
- [x] **完成标准**：`pnpm type-check` 通过；`SseEvent` 的 7 种 `type` 与后端契约一致。

### F1-6 写 SSE 解析器的失败测试
- [x] 创建 `frontend/src/__tests__/sse.spec.ts`，包含以下 3 个用例：
  1. `流式解析：跨 chunk 的中文与 done 事件`：stub `globalThis.fetch` 返回 `new Response(new ReadableStream({start(c){ c.enqueue(enc.encode('data: {"type":"reasoning_delta","text":"思')) ; c.enqueue(enc.encode('考"}\n\ndata: {"type":"done","finish_reason":"stop","interrupted":false,"annotations":[],"title":null,"message_id":"m1"}\n\n')); c.close() }}), {status:200})`；调用 `streamSse('/conversations/c1/messages', {}, handler)`；断言收到的 `events.length === 2`，`events[0]` 为 `{type:'reasoning_delta', text:'思考'}`，`events[1].type === 'done'`。
  2. `非 2xx：409 抛 SseHttpError 带 conversationId`：stub 返回 `new Response(JSON.stringify({detail:'generation_in_progress', conversation_id:'c1'}), {status:409})`；断言 `onError` 收到 `SseHttpError`，`status===409`、`detail==='generation_in_progress'`、`conversationId==='c1'`。
  3. `abort：静默，不调 onError`：用已 `abort()` 的 `AbortController`（或让 stub fetch 抛 `new DOMException('Aborted','AbortError')`）；断言 `onError` 未被调用。
- [x] **完成标准**：文件已保存。

### F1-7 确认测试失败
- [x] 运行：`pnpm test`。**完成标准**：报错提示 `sse.ts` 模块不存在（或 `streamSse` 未定义）——这是预期的失败。

### F1-8 实现 `http.ts`
- [x] 创建 `frontend/src/api/http.ts`：
  - `export class ApiError extends Error { status: number; detail: string }`（构造时设置 `this.status`、`this.detail`、`this.name='ApiError'`）；
  - `export async function api<T>(path: string, init?: RequestInit): Promise<T>`：`fetch('/api' + path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...init?.headers }, ...init })`；若 `res.status === 204` 返回 `undefined as T`；若 `!res.ok` 读取 JSON 的 `detail`（解析失败用 `res.statusText`）抛 `new ApiError(res.status, detail)`；否则返回 `res.json()`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F1-9 实现 `sse.ts`
- [x] 创建 `frontend/src/api/sse.ts`：
  - `export class SseHttpError extends Error { status: number; detail: string; conversationId?: string }`；
  - `export interface SseHandler { onEvent(e: SseEvent): void; onError?(err: unknown): void }`；
  - `export async function streamSse(path: string, body: unknown, handler: SseHandler, signal?: AbortSignal): Promise<void>`：
    - `fetch('/api' + path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(body), signal })`；
    - `!res.ok` → 尝试 `await res.json()`，构造 `new SseHttpError(status, json.detail ?? res.statusText, json.conversation_id)` 并 `handler.onError?.(err)`，`return`；
    - 否则 `const reader = res.body!.getReader()`、`const decoder = new TextDecoder()`、`let buffer = ''`；循环 `reader.read()`：`buffer += decoder.decode(value, { stream: true })`；按 `'\n'` 切行，保留最后未完成的一段在 `buffer` 中；对每个 `line.startsWith('data:')` 的完整行执行 `handler.onEvent(JSON.parse(line.slice(5).trim()) as SseEvent)`；`done` 时把 `buffer` 剩余再处理一次后退出；
    - `catch (err)`：若 `err instanceof DOMException && err.name === 'AbortError'` 则静默返回；否则 `handler.onError?.(err)`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F1-10 确认 SSE 测试通过
- [x] 运行：`pnpm test`。**完成标准**：3 passed。

### F1-11 实现 `session.ts`、`conversations.ts`、`router.ts`
- [x] 创建 `frontend/src/api/session.ts`：`getSession()` → `api<SessionInfo>('/session')`；`login(apiKey)` → `api<SessionInfo>('/session', {method:'POST', body: JSON.stringify({api_key: apiKey})})`；`logout()` → `api<void>('/session', {method:'DELETE'})`。
- [x] 创建 `frontend/src/api/conversations.ts`：
  - `listConversations()` → `api<{items: Conversation[]}>('/conversations').then(r => r.items)`；
  - `createConversation()` → `api<Conversation>('/conversations', {method:'POST'})`；
  - `renameConversation(id, title)` → `api<Conversation>(\`/conversations/${id}\`, {method:'PATCH', body: JSON.stringify({title})})`；
  - `deleteConversation(id)` → `api<void>(\`/conversations/${id}\`, {method:'DELETE'})`；
  - `getMessages(id)` → `api<{items: Message[]}>(\`/conversations/${id}/messages\`).then(r => r.items)`；
  - `export interface SendBody { content: string; model: ModelId; thinking: boolean; web_search: boolean }`；`sendMessage(id, body: SendBody, handler: SseHandler, signal?: AbortSignal)` → `streamSse(\`/conversations/${id}/messages\`, body, handler, signal)`；
  - `export interface RegenerateBody { model: ModelId; thinking: boolean; web_search: boolean }`；`regenerate(id, body: RegenerateBody, handler, signal?)` → `streamSse(\`/conversations/${id}/messages\`, {...body, regenerate: true}, handler, signal)`。
- [x] 创建 `frontend/src/router.ts`：`createRouter({ history: createWebHistory(), routes: [{path:'/', component: HomePlaceholder}, {path:'/c/:id', component: ChatPlaceholder}] })`，两个占位组件内联定义（`{ template: '<div>Home</div>' }`、`{ template: '<div>Chat</div>' }`），F2 换成实际页面。
- [x] **完成标准**：`pnpm type-check` 通过。

### F1-12 接入 `main.ts` 与 `App.vue`
- [x] `frontend/src/main.ts`：`createApp(App).use(createPinia()).use(router).mount('#app')`，引入 `./style.css`。
- [x] `frontend/src/App.vue`：`<template><router-view /></template>`，不含脚手架示例内容。
- [x] **完成标准**：`pnpm build` 成功。

### F1-13 全量验证并提交
- [x] 运行：`pnpm test && pnpm type-check && pnpm build`。**完成标准**：3 passed、类型检查通过、构建成功。
- [x] （仓库根）`git add frontend && git commit -m "feat(frontend): scaffold, api client, SSE reader and router"`。**完成标准**：提交成功。

---

# Task F2：登录态 store、Key 输入页、侧边栏与页面外壳

目标：打开网页未登录时看到 Key 输入页；输入有效 Key 后进入主界面并显示余额；侧边栏能新建/重命名/删除会话；「更换 API Key」能回到 Key 输入页。

### F2-1 实现 `stores/session.ts`
- [x] 创建 `frontend/src/stores/session.ts`，`defineStore('session', ...)`：
  - state：`authenticated: boolean | null = null`、`balance: Balance[] | null = null`、`error: string | null = null`、`loading = false`；
  - `fetchSession()`：try `const s = await getSession(); this.authenticated = s.authenticated; this.balance = s.balance`；catch 网络错误 → `this.authenticated = false`；
  - `login(apiKey: string): Promise<boolean>`：`this.error = null; this.loading = true`；try `const s = await login(apiKey); this.authenticated = s.authenticated; this.balance = s.balance; return true`；catch `ApiError e`：`e.status === 400 && e.detail === 'invalid_key'` → `this.error = 'API Key 无效，请检查后重试'`；`e.detail === 'invalid_key_format'` → `'请输入有效的 API Key'`；其他 → `'服务暂时不可用，请稍后重试'`；`return false`；finally `this.loading = false`；
  - `logout()`：`await apiLogout().catch(() => {})`；`this.authenticated = false; this.balance = null`；并重置 chat store（`useChatStore().reset()`，F4 实现 `reset()`；本任务先写 `useChatStore().conversations = []`）。
- [x] **完成标准**：`pnpm type-check` 通过。

### F2-2 实现 `stores/chat.ts` 的会话列表部分
- [x] 创建 `frontend/src/stores/chat.ts`，`defineStore('chat', ...)`：
  - state：`conversations: Conversation[] = []`；
  - `loadConversations()`：`this.conversations = await listConversations()`（失败静默保留旧值）；
  - `createConversation(): Promise<Conversation>`：POST 后 `this.conversations.unshift(c)` 并返回；
  - `renameConversation(id, title)`：PATCH 后把列表中对应项 `title`/`updated_at` 更新为返回值；
  - `deleteConversation(id)`：DELETE 后从列表移除，若 `this.conversationId === id` 则清空当前会话状态（`clearConversation()` 方法：`conversationId = null; messages = []`，本任务先定义 `conversationId: string | null = null`、`messages: Message[] = []`）。
- [x] **完成标准**：`pnpm type-check` 通过。

### F2-3 实现 `KeyGate.vue`
- [x] 创建 `frontend/src/components/KeyGate.vue`：
  - 全屏居中卡片（`min-h-screen flex items-center justify-center bg-gray-50 p-4`，卡片 `w-full max-w-md rounded-2xl bg-white p-8 shadow`）；
  - 标题「DeepSeek 聊天助手」；`<input :type="show ? 'text' : 'password'" v-model="key" @keyup.enter="submit" placeholder="sk-..." autocomplete="off" />` + 眼睛图标按钮切换 `show`；
  - 说明文字：「仅用于代你调用 DeepSeek API，加密保存在服务器，可随时更换。」；链接 `<a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener">获取 DeepSeek API Key</a>`；
  - 按钮「开始使用」：`:disabled="session.loading || !key.trim()"`，点击 `submit()` → `const ok = await session.login(key.trim()); if (ok) emit('done')`；
  - `session.error` 非空时红字显示。
- [x] **完成标准**：组件模板、逻辑完整，`pnpm type-check` 通过。

### F2-4 实现 `Sidebar.vue`
- [x] 创建 `frontend/src/components/Sidebar.vue`：
  - props：`conversations: Conversation[]`、`activeId?: string | null`、`balance: Balance[] | null`；
  - emits：`new`、`rename(id: string, title: string)`、`delete(id: string)`、`change-key`；
  - 顶部按钮「新建对话」（`Plus` 图标，点击 emit `new`）；
  - 会话列表 `<ul>`：每项 `router-link`（或 `<a>` + click 触发导航）到 `/c/${c.id}`，`:class` 当前项 `activeId === c.id` 时高亮；每项 hover 显示 `Pencil`（进入 `editingId`，行内 `<input>`，Enter 提交 `emit('rename', id, draft)` 并清空 draft 为空则不提交、Esc 取消）与 `Trash2`（`window.confirm('确定删除这个对话吗？')` 后 `emit('delete', id)`）；
  - 底部：余额 `<p v-if="balance?.[0]">{{ balance[0].currency }} {{ balance[0].total_balance }}</p>`；按钮「更换 API Key」emit `change-key`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F2-5 实现 `App.vue` 外壳
- [x] 改写 `frontend/src/App.vue`：
  - `const session = useSessionStore(); const chat = useChatStore(); const router = useRouter(); onMounted(() => session.fetchSession());`
  - `session.authenticated === null`（探测中）→ 显示加载占位，不渲染 `<KeyGate>`（避免刷新时登录页一闪而过）；
  - `session.authenticated === false` → 渲染 `<KeyGate @done="onAuthed" />`（`onAuthed`：`chat.loadConversations(); router.replace('/')`，导航由 KeyGate 所在位置决定，若当前在 `/c/:id` 则停留原路由也可）；
  - `session.authenticated === true` → 布局：`<div class="flex h-screen">` 左侧 `<Sidebar :conversations="chat.conversations" :active-id="chat.conversationId" :balance="session.balance" @new="onNew" @rename="chat.renameConversation" @delete="onDelete" @change-key="session.logout()" />` + 右侧 `<router-view />`；
  - `onNew`：`chat.clearConversation(); router.push('/')`；`onDelete(id)`：`await chat.deleteConversation(id)`，若 `route.params.id === id` 则 `router.push('/')`；
  - 窄屏：`asideOpen` ref（默认 true，屏幕 < md 时隐藏为抽屉：用 `md:relative fixed inset-y-0 left-0 z-40` + 遮罩层），`<Menu>` 图标按钮固定在左上切换；
  - `onMounted` 后在 `authenticated === true` 时 `chat.loadConversations()`（`watch(() => session.authenticated, v => { if (v) chat.loadConversations() })`）。
- [x] **完成标准**：`pnpm type-check` 通过。

### F2-6 实现首页与对话页占位
- [x] 创建 `frontend/src/pages/HomeView.vue`：居中标题「有什么可以帮您？」+ 一行占位文字（`Composer 将在 F4 接入`）。
- [x] 创建 `frontend/src/pages/ChatPage.vue`：`const route = useRoute()`，显示「会话 {{ route.params.id }}」。
- [x] 修改 `frontend/src/router.ts`：`/` → `HomeView`，`/c/:id` → `ChatPage`（懒加载 `() => import('./pages/HomeView.vue')`）。
- [x] **完成标准**：`pnpm type-check` 通过。

### F2-7 构建验证
- [x] 运行：`pnpm type-check && pnpm build`。**完成标准**：均成功。

### F2-8 手动核对（需后端运行，可选但推荐）
- [ ] 启动后端（`uv run uvicorn app.main:app --reload --port 8000`）与前端（`pnpm dev`，访问 `http://localhost:5173`）。
- [ ] 逐项核对：① 未登录（清 cookie 或首次打开）见 KeyGate；② 输入明显错误的 Key → 红字「API Key 无效，请检查后重试」；③ 输入有效 Key → 进入首页、侧边栏显示余额；④ 刷新页面保持登录；⑤ 「新建对话」生成一项「新对话」并出现在列表；⑥ 重命名、删除生效；⑦ 「更换 API Key」回到 KeyGate。
- [ ] **完成标准**：以上 7 项全部符合（若后端未就绪，记录未核对项，稍后补做）。

### F2-9 提交
- [x] （仓库根）`git add frontend && git commit -m "feat(frontend): session store, key gate, sidebar and app shell"`。**完成标准**：提交成功。

---

# Task F3：引用码点映射、来源提取与 Markdown 渲染

目标：`insertCitationMarkers` / `extractSources` / `sourceCounts` 三个纯函数 + `renderMarkdown`（marked + highlight.js + DOMPurify）+ `MarkdownBody.vue` + `ToolSteps.vue`。

### F3-1 写 `citations.spec.ts` 失败测试
- [x] 创建 `frontend/src/__tests__/citations.spec.ts`，helper `ann(start, end, url, title)` 返回 `{type:'url_citation', url_citation:{url, title, start_index:start, end_index:end}}`；写入以下用例：
  1. `insertCitationMarkers("😀你好世界", [ann(1,3,"https://a.com","A")], [])` → `text === "😀你好[[cite:1]]世界"`；`refs` 为 `[{index:1, url:"https://a.com", title:"A"}]`；
  2. 两处不同 URL（分别在 `"abcdef"` 的 `[0,2)` 与 `[3,5)`）→ `"ab[[cite:1]]cde[[cite:2]]f"`，`refs` 长度 2、编号 1、2；
  3. 同一 URL 两次 → 两处都是 `[[cite:1]]`，`refs` 长度 1；
  4. 同一 `end` 两个不同 URL（如 `[0,2)` a.com 与 `[1,2)` b.com，文本 `"abcd"`）→ 文本含 `"ab[[cite:1,2]]cd"`；
  5. 越界标注（`end=99`）被跳过，`start >= end` 被跳过；
  6. `insertCitationMarkers("abc", [ann(0,1,"https://a.com","")], [{url:"https://a.com", title:"站点标题"}])` → `refs[0].title === "站点标题"`（sources 中标题优先）；
  7. `extractSources(serverToolCalls, toolEvents)`：`toolEvents` 含一个带 `sources:[{url:"https://a.com", title:"A"},{url:"https://b.com", title:"B"}]` 的 `call_completed`，`serverToolCalls` 含 `[{calls:[{sources:[{url:"https://a.com", title:"A"}], page:{url:"https://c.com", title:"C"}}]}]` → 结果顺序 `["https://a.com","https://b.com","https://c.com"]`（去重、首次出现顺序、page 转 `{url,title}`）；
  8. `sourceCounts`：3 个 `call_completed`（2 个带 `sources`、1 个带 `page`）→ `{searches:2, pages:1}`。
- [x] **完成标准**：文件已保存。

### F3-2 写 `markdown.spec.ts` 失败测试
- [x] 创建 `frontend/src/__tests__/markdown.spec.ts`（jsdom 环境，测试前 `window.hljs` 不需要，`highlight.js` 直接 import）：
  1. `const html = renderMarkdown("**hi**\n\n\`\`\`ts\nconst a=1\n\`\`\`\n[[cite:1]]")` → 断言含 `<strong>hi</strong>`、`class="hljs`、`<sup class="cite"`、`data-cite="1"`、`href="#src-1"`；
  2. `renderMarkdown("<script>alert(1)</script><img src=x onerror=alert(2)>")` → 不含 `<script`、不含 `onerror`；
  3. `renderMarkdown("[x](https://e.com) [y](javascript:alert(1))")` → 第一个链接保留 `href="https://e.com"`，不含 `javascript:`；
  4. `renderMarkdown("[[cite:1,2]]")` → 同时含 `data-cite="1"` 与 `data-cite="2"`。
- [x] **完成标准**：文件已保存。

### F3-3 确认测试失败
- [x] 运行：`pnpm test`。**完成标准**：报错提示 `citations.ts` / `markdown.ts` 不存在。

### F3-4 实现 `lib/citations.ts`
- [x] 创建 `frontend/src/lib/citations.ts`：
  - `export type SourceRef = { index: number; url: string; title: string }`；
  - `extractSources(serverToolCalls: unknown[], toolEvents: ToolEvent[]): SourceItem[]`：遍历 `toolEvents` 中 `type==='call_completed'` 的 `sources` 与 `serverToolCalls` 中每步 `calls[].sources`，按 `url` 去重（`Map` 保序）收集；再处理 `page`（`{url, title}`，同样去重）；返回数组；
  - `insertCitationMarkers(content, annotations, sources)`：`const cps = Array.from(content)`；过滤有效标注（`0 <= start < end <= cps.length`）；按 `end` 升序（同 `end` 按 `start` 升序）；维护 `urlToIndex: Map<string, number>`（按首次出现分配 1..N）、`refs: SourceRef[]`、`groups: {end: number; indexes: number[]}[]`（同 `end` 合并）；最后用 `delta` 从后往前或累计偏移在码点位置 `end + delta` 插入 `[[cite:i,j]]` 标记（`delta += marker.length`）；用 splice 到码点数组或按片段拼接，最后 `cps.join('')` 返回 `{text, refs}`；
  - `sourceCounts(events)`：`call_completed` 且 `sources?.length` → `searches++`；`page` 存在 → `pages++`；返回 `{searches, pages}`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F3-5 实现 `lib/markdown.ts`
- [x] 创建 `frontend/src/lib/markdown.ts`：
  - `import { Marked } from 'marked'`、`import hljs from 'highlight.js'`、`import DOMPurify from 'dompurify'`；
  - 创建模块级 `const marked = new Marked({ gfm: true, breaks: true })`；注册 inline extension（name `'cite'`，`level: 'inline'`，`start(src)` 返回 `src.indexOf('[[cite:')`，tokenizer 用 `/^\[\[cite:([\d,]+)\]\]/` 匹配并返回 `{type:'cite', raw, numbers: m[1].split(',')}`，renderer 返回 `<sup class="cite">` + `numbers.map(n => \`<a class="cite-link" href="#src-${n}" data-cite="${n}">[${n}]</a>\`).join(',')` + `</sup>`）；注册 `code` renderer：`hljs.highlightAuto(code).value` 生成 `<pre><code class="hljs language-${lang || 'text'}">${highlighted}</code></pre>`（`markdown/escape` 不额外处理，highlight 输出已是安全 HTML）；
  - `export function renderMarkdown(text: string): string { const raw = marked.parse(text, { async: false }) as string; return DOMPurify.sanitize(raw, { ADD_ATTR: ['target'] }) }`。
- [x] **完成标准**：`pnpm test` 中 `markdown.spec.ts` 用例通过。

### F3-6 确认 F3 测试通过
- [x] 运行：`pnpm test`。**完成标准**：`citations.spec.ts` 与 `markdown.spec.ts` 全部通过；`pnpm type-check` 通过。

### F3-7 实现 `MarkdownBody.vue`
- [x] 创建 `frontend/src/components/MarkdownBody.vue`：props `content: string`；`<div ref="el" class="markdown-body prose prose-sm max-w-none" v-html="renderMarkdown(content)" />`；`watch([() => content, el], async () => { await nextTick(); katex.renderMathInElement(el.value, { delimiters: [{left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},{left:'$',right:'$',display:false},{left:'\\(',right:'\\)',display:false}], throwOnError:false }) }, { immediate: true })`（`import katex from 'katex'`，需 `import 'katex/contrib/auto-render'` 或使用 `renderMathInElement` 从 `katex/contrib/auto-render` 导入）。
- [x] **完成标准**：`pnpm type-check` 通过。

### F3-8 实现 `ToolSteps.vue`
- [x] 创建 `frontend/src/components/ToolSteps.vue`：
  - props：`events: ToolEvent[]`、`sources: SourceItem[]`、`streaming: boolean`；
  - 若 `events.length === 0 && sources.length === 0` → 根元素 `v-if` 不渲染；
  - 计算：`const counts = computed(() => sourceCounts(events))`；`const pending = computed(() => 最近一个 `call_started` 且其后没有同 `step`/`call` 的 `call_completed` 的事件)`；`activeLabel = pending ? (pending.action?.type === 'read_link' || pending.action?.type === 'open_page' ? '正在阅读…' : '正在搜索…') : null`；
  - 模板：`streaming && activeLabel` → 显示 `activeLabel`（若有 `pending.action?.queries` 显示第一条查询词；若 `url` 显示域名）；非 streaming 或已完成 → 显示「已搜索 {{ counts.searches }} 次 · 已读取 {{ counts.pages }} 个网页」；`sources` 非空时渲染卡片列表：每项 `<li :id="'src-' + (i + 1)" class="rounded-lg border p-2 text-xs">`，内含 `<a :href="s.url" target="_blank" rel="noopener noreferrer">{{ s.title || s.url }}</a>`、`<span v-if="s.site_name">{{ s.site_name }}</span>`、`<p v-if="s.snippet" class="line-clamp-2 text-gray-500">{{ s.snippet }}</p>`。
- [x] **完成标准**：`pnpm type-check && pnpm build` 通过。

### F3-9 提交
- [x] （仓库根）`git add frontend && git commit -m "feat(frontend): citation mapping, source extraction and safe markdown rendering"`。**完成标准**：提交成功。

---

# Task F4：聊天状态机、消息渲染、输入框与对话页

目标：完整可用对话页——发消息流式渲染、深度思考折叠、联网搜索过程与来源、正文引用、停止生成、重新生成、错误提示、刷新恢复历史。

### F4-1 扩展 `stores/chat.ts`（state + 工具函数）
- [x] 扩展 `frontend/src/stores/chat.ts`，新增 state：
  - `conversationId: string | null = null`、`messages: Message[] = []`、`streaming = false`、`live: LiveState | null = null`（`LiveState = { id: string; reasoning: string; content: string; toolEvents: ToolEvent[]; annotations: Citation[]; title: string | null }`）、`error: ChatError | null = null`（`ChatError = { code: ErrorCode; message: string; retryable: boolean; topUpUrl?: string }`）、`settings: ChatSettings = loadSettings()`（`{ model: ModelId; thinking: boolean; webSearch: boolean }`，默认 `{ model: 'deepseek-flash', thinking: false, webSearch: false }`，从 localStorage `dschat:settings` 读取，JSON 解析失败或字段非法时回退默认；`setSettings(patch: Partial<ChatSettings>)` 合并并写回 localStorage）；
  - 内部（非 state）：`let abortCtrl: AbortController | null = null; let stoppedByUser = false;`；
  - `reset()`：清空 `conversations`、当前会话状态、`streaming = false`、`live = null`、`error = null`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-2 实现 `loadMessages` 与 `clearConversation`
- [x] 在 `chat.ts` 添加 `async loadMessages(id: string)`：`const msgs = await getMessages(id); if (this.conversationId !== id && this.messages.length) return`（防竞态可简化：直接 `this.conversationId = id; this.messages = msgs; this.error = null`）；`loadMessages` 期间若正在 streaming 则不覆盖（`if (this.streaming) return`）。
- [x] `clearConversation()`：`conversationId = null; messages = []; error = null`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-3 实现 `handleEvent`
- [x] 在 `chat.ts` 添加 `handleEvent(e: SseEvent)`，按 `e.type` 分发：
  - `message_start`：把 `messages` 中 `id === 'tmp-user'` 的项改 id 为 `e.user_message_id`；push 占位 assistant：`{ id: e.assistant_message_id, role: 'assistant', content: '', reasoning_content: '', meta: null, created_at: new Date().toISOString() }`；`live = { id: e.assistant_message_id, reasoning: '', content: '', toolEvents: [], annotations: [], title: null }`；
  - `reasoning_delta`：`if (live) live.reasoning += e.text`；
  - `content_delta`：`if (live) live.content += e.text`；
  - `tool_event`：`live?.toolEvents.push(e.event)`；
  - `title`：`if (live) live.title = e.title`；把 `conversations` 中 `id === conversationId` 的项 `title` 设为 `e.title`；同步占位消息（可在 message_start 时存一份引用）；
  - `done`：更新对应 assistant 消息：`reasoning_content = live?.reasoning || null`、`content = live?.content ?? msg.content`、`meta = { model: settings.model, thinking_enabled: settings.thinking, web_search_enabled: settings.webSearch, finish_reason: e.finish_reason, interrupted: e.interrupted, annotations: e.annotations, server_tool_calls: [] }`；若 `e.title` 非空更新会话标题；
  - `error`：`error = { code: e.code, message: e.message, retryable: e.code !== 'invalid_key' && e.code !== 'insufficient_balance' }`；若 `e.code === 'insufficient_balance'` 则加 `topUpUrl: 'https://platform.deepseek.com/top_up'`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-4 实现 `handleStreamError`
- [x] 在 `chat.ts` 添加 `handleStreamError(err: unknown)`：
  - `err instanceof SseHttpError && err.status === 409` → `error = { code: 'upstream_error', message: '上一条回答还在生成中', retryable: false }`；
  - 其他 `SseHttpError` / `ApiError` / 网络错误 → `error = { code: 'upstream_error', message: '网络异常，请稍后重试', retryable: true }`；
  - 同时 `streaming = false; live = null; abortCtrl = null; loadConversations()`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-5 实现 `send(content)` 与 `runStream` 收尾逻辑
- [x] 在 `chat.ts` 添加 `send(content: string)`（async）：
  1. 若 `streaming` 或 `!content.trim()` 返回；
  2. `error = null; stoppedByUser = false`；
  3. 若 `!conversationId`：`const c = await createConversation(); conversationId = c.id; conversations.unshift(c); router.replace('/c/' + c.id)`（store 中用 `useRouter()` 或传入回调：可在 `chat.ts` 内 `import { router } from '@/router'`）；
  4. push 乐观 user 消息 `{ id: 'tmp-user', role: 'user', content, reasoning_content: null, meta: null, created_at: now }`；
  5. `live = { id: '', reasoning: '', content: '', toolEvents: [], annotations: [], title: null }; streaming = true; abortCtrl = new AbortController()`；
  6. 调 `sendMessage(conversationId, { content, model: settings.model, thinking: settings.thinking, web_search: settings.webSearch }, { onEvent: e => this.handleEvent(e), onError: e => this.handleStreamError(e) }, abortCtrl.signal)`；
  7. `finally`：若 `stoppedByUser` → `await new Promise(r => setTimeout(r, 200)); await loadMessages(conversationId)`（若未 streaming 且 id 仍在）；`streaming = false; live = null; abortCtrl = null; loadConversations()`；
- [x] `stop()`：`stoppedByUser = true; abortCtrl?.abort()`；
- [x] `clearError()`：`error = null`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-6 实现 `regenerate()`
- [x] 在 `chat.ts` 添加 `regenerate()`（async）：若 `streaming || !conversationId` 返回；`error = null; stoppedByUser = false`；若 `messages` 末尾是 assistant 且 `content` 非空则 `messages.pop()`；`live = { id: '', reasoning: '', content: '', toolEvents: [], annotations: [], title: null }; streaming = true; abortCtrl = new AbortController()`；调 `regenerate(conversationId, { model, thinking, web_search: settings.webSearch }, handler, abortCtrl.signal)`；`finally` 同 F4-5 第 7 步。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-7 实现 `Composer.vue`
- [x] 创建 `frontend/src/components/Composer.vue`：
  - emits：`send(content: string)`、`stop`；
  - `<textarea ref="ta" v-model="text" rows="1" placeholder="给 DeepSeek 发送消息" @input="autoGrow" @keydown="onKeydown" />`（`autoGrow` 设 `style.height='auto'` 再 `style.height = Math.min(scrollHeight, 200) + 'px'`）；
  - `onKeydown(e)`：`if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit() }`；
  - `submit()`：若 `chat.streaming` 或 `Array.from(text).length > 32768` 或空则返回（超限时在下方显示提示「消息不能超过 32768 个字符」）；`emit('send', text); text = ''`；
  - 发送按钮：`chat.streaming` 时显示 `Square` 图标按钮（`title="停止生成"`，点击 `emit('stop')`）；否则显示 `ArrowUp` 图标按钮（禁用条件：空内容或超限）；
  - 工具条：两个按钮「深度思考」「联网搜索」：`:class="chat.settings.thinking ? 激活样式 : 默认样式"`，点击 `chat.setSettings({ thinking: !chat.settings.thinking })`；联网按钮 `:disabled="chat.settings.model === 'deepseek-v4-pro'"`、`:title="chat.settings.model === 'deepseek-v4-pro' ? '联网搜索仅支持 deepseek-flash' : ''"`；模型 `<select v-model="model">` 选项 `deepseek-flash`（标签 `DeepSeek-V4.1-Flash`）与 `deepseek-v4-pro`（`DeepSeek-V4-Pro`），change 时 `chat.setSettings({ model, webSearch: model === 'deepseek-v4-pro' ? false : chat.settings.webSearch })`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-8 实现 `ReasoningBlock.vue`
- [x] 创建 `frontend/src/components/ReasoningBlock.vue`：props `text: string`、`streaming: boolean`；`const expanded = ref(props.streaming)`；`watch(() => props.streaming, (v, old) => { if (old && !v) expanded.value = false })`；头部按钮显示 `streaming ? '思考中…' : '已深度思考'`（`Brain`/`ChevronDown` 图标）；点击切换 `expanded`；`v-show="expanded"` 正文 `<div class="whitespace-pre-wrap text-sm text-gray-500">{{ text }}</div>`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-9 实现 `ErrorBanner.vue`
- [x] 创建 `frontend/src/components/ErrorBanner.vue`：props `error: ChatError`；emits `retry`、`change-key`；红色条显示 `error.message`；`v-if="error.retryable"` 按钮「重试」emit `retry`；`v-if="error.code === 'invalid_key'"` 按钮「重新填写 Key」emit `change-key`；`v-if="error.code === 'insufficient_balance'"` 显示 `<a :href="error.topUpUrl" target="_blank" rel="noopener">去充值</a>`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-10 实现 `MessageItem.vue`
- [x] 创建 `frontend/src/components/MessageItem.vue`：
  - props `message: Message`、`isLastAssistant: boolean`、`streaming: boolean`（当前消息正在流式） 、`live?: LiveState`（流式时覆盖显示）；
  - emits `regenerate`、`copy`；
  - user：`<div class="ml-auto max-w-[80%] rounded-2xl bg-blue-50 px-4 py-2 whitespace-pre-wrap">{{ message.content }}</div>`；
  - assistant：
    - `reasoningText = live ? live.reasoning : message.reasoning_content`；`v-if="reasoningText"` → `<ReasoningBlock :text="reasoningText" :streaming="streaming" />`；
    - 来源：`const sources = computed(() => extractSources(message.meta?.server_tool_calls ?? [], live?.toolEvents ?? []))`；`const events = computed(() => live?.toolEvents ?? eventsFromServerToolCalls(message.meta?.server_tool_calls ?? []))`（`eventsFromServerToolCalls` 平铺出 `call_completed` 事件：每步每个 call 生成 `{type:'call_completed', step, call, status, sources, page}`）；`<ToolSteps v-if="events.length || sources.length" :events="events" :sources="sources" :streaming="streaming" />`；
    - 正文：`const rendered = computed(() => insertCitationMarkers(live ? live.content : message.content, message.meta?.annotations ?? live?.annotations ?? [], sources.value))`；`<MarkdownBody v-if="rendered.text" :content="rendered.text" />`；
    - `v-if="message.meta?.interrupted"` → 灰色「已中断」标签；
    - 操作条（hover 显示）：复制按钮 `navigator.clipboard.writeText(content)` 后 `copied = true` 2 秒后恢复并 emit `copy`；`v-if="isLastAssistant && !streaming"` 按钮「重新生成」emit `regenerate`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-11 实现 `MessageList.vue`
- [x] 创建 `frontend/src/components/MessageList.vue`：
  - props：`messages: Message[]`、`streaming: boolean`、`live: LiveState | null`；
  - emits `regenerate`；
  - 容器 `ref="container"`（`overflow-y-auto flex-1`）；`<MessageItem v-for="(m, i) in messages" :key="m.id" :message="m" :is-last-assistant="m.role === 'assistant' && i === messages.length - 1" :streaming="streaming && m.id === live?.id" :live="m.id === live?.id ? live ?? undefined : undefined" @regenerate="$emit('regenerate')" />`；
  - 自动滚动：`const atBottom = ref(true)`；监听容器 `@scroll`：`atBottom = scrollHeight - scrollTop - clientHeight < 40`；`watch(() => [messages.length, live?.content, live?.reasoning], () => { if (atBottom) nextTick(() => container.scrollTop = container.scrollHeight) })`；当 `!atBottom` 时右下显示圆形「回到底部」按钮（`ArrowDown` 图标），点击滚到底并 `atBottom = true`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-12 实现 `ChatView.vue`
- [x] 创建 `frontend/src/components/ChatView.vue`：
  - `const chat = useChatStore(); const session = useSessionStore(); const route = useRoute();`
  - `watch(() => route.params.id, async (id) => { if (typeof id === 'string' && id) { await chat.loadMessages(id) } else { chat.clearConversation() } }, { immediate: true })`；
  - 模板：`<div class="flex h-full flex-col">` → `<MessageList :messages="chat.messages" :streaming="chat.streaming" :live="chat.live" @regenerate="chat.regenerate()" />` → `<ErrorBanner v-if="chat.error" :error="chat.error" @retry="chat.regenerate()" @change-key="session.logout()" />` → `<Composer @send="chat.send" @stop="chat.stop()" />` → `</div>`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-13 更新 `HomeView.vue` 与 `ChatPage.vue`
- [x] `HomeView.vue`：`onMounted(() => chat.clearConversation())`；模板：居中「有什么可以帮您？」+ `<Composer @send="chat.send" @stop="chat.stop()" />`（发送后由 `send` 内部创建会话并 `router.replace('/c/:id')`，路由变化后 `ChatView` 挂载并加载消息）。
- [x] `ChatPage.vue`：`<template><ChatView /></template>`。
- [x] **完成标准**：`pnpm type-check` 通过。

### F4-14 构建验证
- [x] 运行：`pnpm type-check && pnpm build`。**完成标准**：均成功。

### F4-15 手动联调（需后端 + 真实 DeepSeek Key）
- [ ] 启动：后端 `uv run uvicorn app.main:app --port 8000`（已迁移），前端 `pnpm dev`。
- [ ] 逐项核对并在本清单勾选：
  - [ ] 普通对话：输入问题发送，正文逐字流式出现；
  - [ ] 深度思考：开启后出现「思考中…」折叠块、生成结束变为「已深度思考」并可展开/折叠；关闭后不出现思考块；
  - [ ] 联网搜索：开启后出现「正在搜索…」、来源卡片、「已搜索 N 次 · 已读取 M 个网页」，正文上标位置正确（用含 emoji 和中文的引用回答验证）；
  - [ ] 停止生成：生成中点停止，内容保留并标「已中断」，刷新后仍在；
  - [ ] 重新生成：最后一条回答出现「重新生成」，点击后替换为新的回答；
  - [ ] 错误提示：无效 Key 提示「重新填写 Key」；余额不足提示去充值；429/网络错误显示「重试」；
  - [ ] 刷新恢复：刷新后历史、思考块、来源、上标均恢复；
  - [ ] 并发：两个标签页同时发送，第二个提示「上一条回答还在生成中」；
  - [ ] 窄屏 375px：可用、无横向滚动；
  - [ ] 关闭深度思考/联网后请求体正确（可在后端日志或 `fake` 中确认 `thinking:{"type":"disabled"}`、无 `tools`）。
- [ ] **完成标准**：以上全部勾选；未通过项修复后重测。

### F4-16 提交
- [x] （仓库根）`git add frontend && git commit -m "feat(frontend): chat state machine, streaming rendering, composer, stop and regenerate"`。**完成标准**：提交成功。

---

## 完成定义（Definition of Done）

- [ ] `cd frontend && pnpm test && pnpm type-check && pnpm build` 全部通过。
- [ ] 3 个 spec 文件（`sse.spec.ts`、`citations.spec.ts`、`markdown.spec.ts`）全部为绿。
- [ ] F4-15 手动联调清单全部勾选。
- [ ] git 历史中有 F1–F4 四个 feat 提交。
- [ ] `localStorage` 中只出现 `dschat:settings`，不出现 API Key。
