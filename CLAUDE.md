# CLAUDE.md

本文件约束本仓库（DeepSeek 聊天助手网页端）的开发方式。所有规则为强制要求，必须严格遵守。

## 1. 文档索引（开发前必读）

| 文档 | 路径 | 用途 |
|------|------|------|
| 设计规格 | `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md` | 需求、数据模型、API、SSE 事件、前端、上线 |
| 总计划 | `docs/superpowers/plans/2026-12-18-deepseek-chat-webapp.md` | 全局约束、共享类型、Task 1–13 |
| 后端计划 | `docs/superpowers/plans/2026-12-18-deepseek-chat-webapp-backend.md` | Task B1–B9（后端） + 接口契约速查 |
| 前端计划 | `docs/superpowers/plans/2026-12-18-deepseek-chat-webapp-frontend.md` | Task F1–F4（前端） |
| 前端步骤 | `docs/superpowers/steps/frontend_steps.md` | 前端细粒度 Step 清单（P1–P2、F1-1…F4-16） |
| 后端步骤 | `docs/superpowers/steps/backend_steps.md` | 后端细粒度 Step 清单（前置检查 P1–P2、B1-1…B9-5） |

三份计划是同一工作的拆分视图：后端 B1–B9 与总计划 Task 1–8/13 对应，前端 F1–F4 与总计划 Task 9–12 对应。**执行时以后端步骤 / 前端步骤文档为步骤顺序的唯一依据**。

## 2. 执行流程（强制）

1. **严格按 steps 文档中拆分好的 Step 顺序逐个执行**，不得跳步、不得调换顺序、不得把多个 Step 合并。
2. 在 steps 文档中，每个 Step 完成并满足其「完成标准」后，立即把对应复选框 `- [ ]` 改为 `- [x]` 作为标记，**与代码改动一起提交**在该 task 的 feature 分支上。
3. **每个 Step 完成后在该 task 对应的 feature 分支上提交一次**（提交信息用该 Step 文档中给出的 `git commit -m` 文案；文档未给出时使用 Conventional Commits，例如 `feat(backend): ...` / `test(backend): ...` / `chore(frontend): ...`）。
4. **每完成一个 Task（即一组 Step）必须停下来**：
   - 汇总本 Task 完成的内容：改了哪些文件、每个 Step 的状态、测试/构建命令及实际输出；
   - 执行第 3 节的一致性核对，并列出核对结果；
   - 然后**等待用户手动确认**，确认无误后才允许进入下一个 Task。**不得在未获确认的情况下继续下一个 Task**。
5. 执行 Task 内的 Step 时，若发现计划与规格或步骤文档存在偏差 / 矛盾，**停下来向用户报告**，不要自行决定按哪一份执行。

禁止事项：
- 不得在 Steps 列表之外擅自增加、删减或修改功能（YAGNI）。
- 不得跳过 TDD 顺序（写失败测试 → 确认失败 → 实现 → 确认通过）。
- 不得在测试未通过时标 `[x]` 或提交。

## 3. Task 结束时的三方一致性核对（强制）

每个 Task 的最后一步完成后，逐项核对并输出核对结论：

1. **Step ↔ Steps 文档**：该 Task 下每个 Step 都有对应的代码/测试/提交，且「完成标准」中的命令均已实际运行并得到文档所述结果（贴出输出摘要）。
2. **Task ↔ Task 列表（后端计划 / 前端计划）**：Task 的「Files」（Create/Modify）全部存在且无多余文件；「Interfaces」中列出的名称、签名、类型、常量、错误码、HTTP 状态码、SSE 事件字段与计划逐项一致（对照计划中的代码片段 / 测试断言）。
3. **Task ↔ 总计划 / 规格**：对照 `2026-12-18-deepseek-chat-webapp.md` 的「Global Constraints」「Review Focus」与设计文档 6.1–6.6，确认接口契约、类型（`src/types.ts` 与后端 schemas）、错误码集合、SSE 事件集合、参数映射无偏差。
4. 若存在任何偏差：**先修复**（必要时补充/修正测试），再重新核对；无法修复或需要改变计划的，停下向用户说明。

核对结果在 Task 总结中以清单形式给出（一致项打 ✔，偏差项写明原因与处理方式）。

## 4. Git 工作流（强制 Gitflow）

仓库根：`/Users/zsc/Desktop/2601B/DeepSeekProject`。

```
main ──┬─────────────────────────────────────────────── PR (全部完成后)
       └─ dev ──┬─ feature/<task> ──┤ (每个 task 确认后合并)
                ├─ feature/<task> ──┤
                └─ ...
```

规则：

1. **严禁直接在 `main` 上修改代码或提交**。`main` 仅接受最后的 PR 合并。
2. **基线**：首次执行 Task 1 前，在 `main` 上提交已有 `docs/` 作为基线（`docs: design spec and task lists`，以及 `CLAUDE.md`）。
3. **创建 `dev` 分支**：基线提交后 `git checkout -b dev`（基于 main）。开发完成后 `git push origin dev` 并向 `main` 提交 PR。
4. **每个 Task 一个 feature 分支**：从 `dev` 切出：`git checkout dev && git checkout -b <分支名>`。命名规范：`feature/<backend|frontend>_Task<编号>_<中文任务描述>`，其中 `<编号>` 按后端、前端**各自独立编号**（后端 B1–B9 → 1–9，前端 F1–F4 → 1–4），中文描述取自 steps 文档中该 Task 的标题。示例：`feature/backend_Task1_后端骨架与本地开发环境`、`feature/backend_Task2_安全原语`、`feature/frontend_Task1_前端工程脚手架与路由`、`feature/frontend_Task4_聊天状态机与对话页`。
5. **Step 提交**：每个 Step 完成后在对应 feature 分支提交（见第 2 节第 3 条）。
6. **Task 合并**：Task 全部 Step 完成 → 停下等待用户确认 → 用户确认无误后：
   ```bash
   git checkout dev
   git merge --no-ff <分支名> -m "Merge <分支名> into dev"
   git branch -d <分支名>
   ```
   未获确认前不得合并，也不得删除 feature 分支。
7. **全部 Task 完成后**：`git push -u origin dev`，并创建 `dev → main` 的 PR（PR 描述末尾加 `🤖 Generated with [Claude Code](https://claude.com/claude-code)`）。
8. 推送/建 PR 等远程操作仅在用户明确要求时进行；不 force push，不改写已推送历史。
9. 不提交 `node_modules/`、`dist/`、`.venv/`、`.env`、`__pycache__/` 等（见 `.gitignore`）；不提交任何真实 API Key 或 `APP_MASTER_KEY`。
10. 提交信息结尾加：
    ```
    Co-Authored-By: Claude Code <noreply@anthropic.com>
    ```
11. Steps 文档中的复选框标记 `[x]` 随 Step 提交一并提交；不要为了打标记单独开提交。

每个新会话开始工作时，先运行 `git branch --show-current && git status && git log --oneline -5` 确认当前所在分支与进度，再从 steps 文档中第一个未勾选的 Step 继续。

## 5. 项目技术约束（摘要，细则以计划文档为准）

- 目录：单仓库 `backend/`（FastAPI + SQLAlchemy 2 async + Alembic + MySQL 8，`uv` 管理）+ `frontend/`（Vue 3 + TypeScript + Tailwind CSS v4 + Vite，`pnpm` 管理）。
- 模型白名单：`deepseek-flash`（默认）、`deepseek-v4-pro`；**禁用** `deepseek-chat` / `deepseek-reasoner`。
- 联网工具仅 `deepseek-flash` 可用；`web_search=true` + `deepseek-v4-pro` → 422 `web_search_unsupported`。
- 思考：开启 → `thinking:{"type":"enabled"}` + `reasoning_effort:"high"`；关闭 → `thinking:{"type":"disabled"}`（必须显式）；默认 `thinking=false`。
- API Key 永不写日志、永不回显；库里只存 AES-GCM 密文与 `sha256(key)`；cookie `uid`：`HttpOnly; SameSite=Lax; Path=/`（`COOKIE_SECURE` 控制 `Secure`）；库中只存 `sha256(token)`。前端 localStorage 不存 Key。
- 用户输入上限 32768 字符（前端按 `Array.from(content).length` 码点数），超限 422 `too_long`。
- 每用户同时仅 1 条生成中（进程内 `asyncio.Lock`）；冲突 409 `{"detail":"generation_in_progress","conversation_id":"<id>"}`。
- 越权一律 404 `{"detail":"not_found"}`；未登录 401 `not_authenticated`。
- SSE 事件仅：`message_start`、`reasoning_delta`、`tool_event`、`content_delta`、`title`、`done`、`error`；错误码仅：`invalid_key`、`insufficient_balance`、`rate_limited`、`context_length`、`upstream_error`。
- 除当前日期外不传其他 system prompt：每次请求在 `messages` 最前插入 `{"role":"system","content":"当前日期：YYYY-MM-DD"}`（按 `APP_TIMEZONE`，默认 `Asia/Shanghai`，动态计算、不落库）；不做摘要/截断；前端 Markdown 输出必须经 DOMPurify 净化；引用下标按 Unicode 码点。
- 测试命令：后端 `cd backend && uv run pytest -q`；前端 `cd frontend && pnpm test && pnpm type-check && pnpm build`。
- 「手动核对 / 手动联调」类步骤若因环境（无 MySQL、无真实 Key）无法完成：记录未核对项，**不要**在 steps 文档中打 `[x]`，并在 Task 总结中向用户说明，等待用户确认如何处理。
