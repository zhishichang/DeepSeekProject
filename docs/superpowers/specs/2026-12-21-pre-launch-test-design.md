# 上线前验收自查测试方案（设计文档）

日期：2026-12-21
状态：待用户确认
分支：`feature/testing_上线前验收自查`（基于 `dev`）

## 1. 意图与目标

上线前做一次**一次性验收自查**：确认当前前后端代码实现与设计规格（`docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md` 及 `CLAUDE.md` 约束）一致，找出并补齐测试盲区，最后给出可复查的验收结论。

**范围**：仅 `backend/` 与 `frontend/` 代码及其测试；不涉及部署环境（Nginx、MySQL 实例、容器、CI 配置），不使用真实 DeepSeek API Key（所有上游调用继续用 fake/mock）。

**已完成的选择**：采用做法 A —— 「规格审计覆盖矩阵 + 针对性补齐自动化测试」。

## 2. 目标 / 非目标 / 反目标

**目标**
- 逐条对照设计规格 6.1–6.6、CLAUDE.md 第 5 节及前后端计划中的接口契约，产出「规格条目 → 实现位置 → 现有测试 → 结论」覆盖矩阵。
- 把矩阵中标为「缺失 / 偏差」的条目补成可重复的自动化测试，并把发现的实现偏差先修掉（修复需补测试）。
- 全量运行 `uv run pytest -q`、`pnpm test`、`pnpm type-check`、`pnpm build`，输出验收总结。

**非目标**
- 不写浏览器 E2E（Playwright）、不调真实 DeepSeek API、不做真实 MySQL 迁移验证、不加 CI / Nginx 配置。
- 不做覆盖率门禁、性能/压力测试、可访问性审计。
- 不新增规格之外的功能（YAGNI）；不改动现有与规格一致的实现（除非有缺陷并有测试证明）。

**反目标**
- 为了「凑覆盖」写断言空洞的测试（如只断言 200 不断言契约字段）。
- 在测试里写真实 Key 或把 Key 明文落盘。
- 跳过 TDD 顺序补实现。

## 3. 约束

- 后端测试继续使用 SQLite（`sqlite+aiosqlite`）与 `fake_deepseek` monkeypatch，沿用 `backend/tests/conftest.py` 的 fixture 与 helper（`parse_sse`、`chunk`、`ok_stream` 等）。
- 前端测试继续使用 vitest + jsdom；组件测试用 `@vue/test-utils`（已安装）和 `createPinia` / `createMemoryHistory` 路由；HTTP/SSE 用 `vi.stubGlobal('fetch', …)` 或 mock `../api/*` 模块。
- 遵循仓库 Gitflow：在新 feature 分支上按小步提交；不推送。
- 测试命名、断言与现有风格一致（中文测试名可保留，代码断言精确到字段/状态码/错误码）。
- **依据优先级**：以设计规格 6.1–6.6 与 `CLAUDE.md` 第 5 节为准；前后端计划/步骤文档作为接口契约参考。若规格与计划/步骤文档互相矛盾，按 `CLAUDE.md` 第 2 节第 5 条**停下向用户报告**，不自行选边，并把冲突记入矩阵。
- **偏差处理（用户已确认）**：能明确判定为代码 bug 的，在本分支按 TDD 补失败测试 → 修复 → 测试通过，矩阵标 ⚠；文档间矛盾按上一条停下报告。
- **✔ 判定标准**：已有测试断言了该条目的行为契约字段（状态码 + 关键字段/错误码/副作用），才算 ✔；只断言 200/状态码而漏关键契约字段的，记为缺口并补齐（至少补齐安全与接口契约字段）。纯展示样式细节不在自动化覆盖范围。

## 4. 候选做法与取舍

- **A（选定）：规格审计 + 补缺口测试**。先做覆盖矩阵（审计不产生代码但能定位偏差），再对缺失项补 pytest / vitest / 组件测试，最后全量运行出报告。取舍：成本可控、可重复、贴合「验收自查」；真实上游形状与浏览器交互不覆盖（留作已知残余风险）。
- **B：全自动化**（真实 API 冒烟 + Playwright E2E + 真实 MySQL）。覆盖最真但依赖 Key/浏览器，输出不稳定，超出「只覆盖代码」的范围。
- **C：手工验收清单**。贴近验收但不可重复、不能回归。
- A 对 B 的取舍理由：用户明确不要部署环境，且没有提到真实 Key；B 的收益不足以抵消其脆弱性。

## 5. 设计（怎么做）

### 5.1 结构
1. 新建 `docs/testing/pre-launch-acceptance.md`（或 `docs/superpowers/` 外的 `docs/` 下，由我选定）作为**覆盖矩阵 + 结论**文档。每行：规格条目（章节号/要点）→ 实现文件 → 现有测试 → 结论（✔ 覆盖 /＋ 本次补齐 / ⚠ 偏差已修 / ✗ 未覆盖并说明）→ 备注。
2. 缺口补测试，按层次：
   - **后端（pytest）**：补齐规格中已有实现但无断言的边界，预计重点：
     - 会话/消息归属的每个端点（含 `DELETE` 会话后 `GET` 消息 404、他人会话 `PATCH/DELETE`）；
     - SSE 事件集合与字段（`message_start`、`reasoning_delta`、`tool_event`、`content_delta`、`title`、`done`、`error`）完整性；`title` 事件字段；`done` 含 `title`/`annotations`/`message_id`/`interrupted`/`finish_reason`；
     - 上游 chunk 的 `tool_event` 透传与 `annotations`/`server_tool_calls` 落库；
     - 400 `nothing_to_regenerate`、422 `web_search_unsupported`、422 `too_long`（按字符上限边界 32768/32769）、空白 `content_required`；
     - 上下文构造：system 日期按 `APP_TIMEZONE`、仅一条 system、历史轮次带/不带 `reasoning_content` 与 `server_tool_calls`、跳过 `interrupted`、相邻 user 合并（如规格描述）；
     - 用户隔离与未认证 401 覆盖所有会话/消息端点；cookie 属性（`HttpOnly; SameSite=Lax; Path=/`，`COOKIE_SECURE` 开关）；
     - Key 安全：响应与库中无明文 Key、`sha256(key)` 为 id、cookie 库中只存 `sha256(token)`、日志不输出 Key（可测 log capture）；
     - 参数映射：`thinking=true/false`、`web_search` tools 仅 flash、默认 `thinking=false`、`title` 仅首条；
     - **发现的偏差**：先补失败测试，再修实现，提交。
   - **前端（vitest + 组件测试）**：
     - `KeyGate`：输入/提交/成功 emit/失败错误文案/loading 禁用；
     - `Composer`：码点上限（`Array.from`）、Enter/Shift+Enter、流式时停止按钮、模型切换禁用联网；
     - `Sidebar`：新建/重命名/取消/删除确认/余额显示/换 Key；
     - `MessageItem` / `MessageList` / `ReasoningBlock` / `ToolSteps`：流式思考折叠、来源卡片、引用上标、复制、未中断标签、重新生成按钮只在最后一条；
     - `ErrorBanner`：retryable 显示重试、`invalid_key` 显示换 Key、`insufficient_balance` 显示充值链接；
     - `chat` store 状态机：`send` 新建会话/临时 user id 替换、`regenerate` 只弹最后一条、`stop` 走 abort、`done` 写 meta、`error` 映射、`handleStreamError` 409 文案、`settings` localStorage 只存偏好（不含 Key）；
     - 路由/App shell：未认证显示 KeyGate、认证显示 Sidebar+router-view、onAuthed 跳转；
     - `citations`/`sse`/`markdown` 现有测试的补边角（如有缺口）。
   - **测试环境/工具**：必要时给 vitest 加 setup 或最小 mock；不改变生产代码只为测试开洞。
3. 运行全量并输出摘要；把结果写入覆盖矩阵文档。

### 5.2 执行顺序（建议）
1. 审计：通读规格 6.1–6.6 + CLAUDE.md 5 + 两计划契约 → 填矩阵初稿。
2. 后端起：按矩阵缺口，TDD 补测试；发现偏差先测后修。
3. 前端起：补组件/store/路由测试。
4. 全量运行 + 核对矩阵，产出结论文档。

### 5.3 留给实现者
- 测试文件命名与拆分（后端 `tests/test_*.py`、前端 `src/__tests__/*.spec.ts` + 组件测试可放 `src/components/__tests__/`）。
- 组件测试所需的最小 stub（router-link、clipboard、confirm、`matchMedia` 等）。
- 覆盖矩阵文档的具体排版与条目粒度（以规格章节和小节为单位）。

## 6. 产物与提交

- 新增/修改的测试文件与覆盖率文档在 `feature/testing_上线前验收自查` 分支上提交；不推送、不合并。
- 每完成一个逻辑块（后端补测、前端补测、文档）提交一次，Conventional Commits（`test(backend): …` / `test(frontend): …` / `docs(testing): …`）。
- 最终验收总结：通过/失败命令与输出摘要、矩阵结论统计（✔ / ＋ / ⚠ / ✗）、残余风险（未覆盖的真实上游、E2E、MySQL）。
- **补测范围**：矩阵中每个标记为 ✗ 且属于「代码可测」的条目都要补测试；只有明确列为残余风险（真实上游响应形状、浏览器真实交互、MySQL 运行时、视觉布局）的条目可以保留不测，并在报告中说明。
- **最终结论**：报告给出统计 + 建议结论（通过 / 有条件通过 / 不通过，取决于是否有未解决的 ✗ 或 ⚠），最终判定由用户做出。
