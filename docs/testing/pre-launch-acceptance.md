# 上线前验收自查报告（覆盖矩阵）

日期：2026-12-21
分支：`feature/testing_上线前验收自查`
依据：设计规格 `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md` 6.1–6.6 + `CLAUDE.md` 第 5 节；前后端计划仅作接口契约参考。

## 基线

- 后端：`cd backend && uv run pytest -q` → 77 passed
- 前端：`cd frontend && pnpm test` → 18 passed（4 files）；`pnpm type-check` 通过

## 文档冲突（已向用户报告，处理结果）

| ID | 条目 | 规格 | 计划/实现 | 处理 |
|----|------|------|-----------|------|
| X1 | `GET /api/session` 返回 `models` 字段 | 设计规格 6.3 写 `{authenticated, balance?, models: [...]}` | 后端/前端计划契约表均无 `models`；`SessionOut` 与前端 `SessionInfo` 均未实现 | 用户已确认：**视作规格中已废弃的描述，只记录不实现** |

## 结论统计（初稿，Task 12 更新）

| 结论 | 数量 |
|------|------|
| ✔ 现有测试已覆盖 | — |
| ＋ 本次补齐测试 | — |
| ⚠ 实现偏差已修复 | — |
| ✗ 未覆盖（残余风险/待定） | — |

## 覆盖矩阵

结论：`✔` 现有测试已断言行为契约；`＋` 计划本次补齐（详见「补测任务」列）；`⚠` 实现偏差（待验证修复）；`✗` 仍未覆盖（进入残余风险）。

### A. 数据模型（规格 6.1）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| A1 | users：id=`sha256(api_key)`、api_key_encrypted、created_at、last_seen_at | `app/models.py` User | `test_models.py::test_models_roundtrip_and_cascade`、`test_security.py::test_hash_key_is_sha256_hex`、`test_session.py::test_login_sets_httponly_cookie_and_encrypts_key` | ✔ | |
| A2 | browser_sessions：token_hash、user_id FK、expires_at | `app/models.py` BrowserSession | `test_models.py::test_models_roundtrip_and_cascade`、`test_session.py::test_same_key_two_browsers_share_user` | ✔ | |
| A3 | conversations：uuid、user_id FK、title 默认「新对话」、时间戳、索引 | `app/models.py` Conversation | `test_models.py::test_models_roundtrip_and_cascade`、`test_conversations.py::test_create_list_order` | ✔ | 索引为模型声明，静态核对 |
| A4 | messages：uuid、conversation_id FK、role、content/reasoning_content/meta、时间戳、索引 | `app/models.py` Message | `test_models.py::test_models_roundtrip_and_cascade`、`test_conversations.py::test_get_messages_order` | ✔ | |
| A5 | 删除会话级联删除消息 | `app/routers/conversations.py`、模型 FK | `test_models.py::test_models_roundtrip_and_cascade`、`test_conversations.py::test_delete_cascades` | ✔ | |

### B. 身份与 Key（规格 6.2）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| B1 | 登录校验：200 接受（含余额 0）、401 无效、其他/网络 502 | `routers/session.py`、`deepseek.fetch_balance` | `test_session.py::test_zero_balance_key_accepted`、`test_invalid_key_400_and_upstream_down_502`、`test_get_session_when_balance_check_fails_keeps_login`；500 补测见 Task 2 | ✔＋ | Task 2 补 500 |
| B2 | user_id=`sha256(key)`；AES-GCM 加密；主密钥 32 字节 | `security.py`、`config.py` | `test_security.py` 全部、`test_session.py::test_login_sets_httponly_cookie_and_encrypts_key` | ✔ | |
| B3 | cookie uid：HttpOnly、SameSite=Lax、Path=/、30 天、COOKIE_SECURE 控制 Secure | `deps.py::set_uid_cookie` | `test_session.py::test_login_sets_httponly_cookie_and_encrypts_key`（缺 Path=/ 与 Secure 开关） | ＋ | Task 2 补 |
| B4 | cookie→用户→解密 Key→上游；Key 不返回、不写日志 | `deps.py`、`session.py`、`chat/service.py` | 响应无明文见 `test_session.py`；日志/库扫描未测 | ＋ | Task 2 补 |
| B5 | 库中只存 `sha256(token)` | `routers/session.py` | 无 | ＋ | Task 2 补 |
| B6 | 对话中 401 `invalid_key` / 402 `insufficient_balance` | `chat/parser.py::normalize_error` | `test_messages.py::test_upstream_errors_map`、`test_parser.py::test_normalize_error` | ✔ | |
| B7 | 同一 Key 多浏览器共享用户 | `routers/session.py` | `test_session.py::test_same_key_two_browsers_share_user` | ✔ | |
| B8 | 非流式接口只用 cookie 鉴权，不调 DeepSeek | `deps.py`、`routers/conversations.py` | 无 | ＋ | Task 2 补 |

### C. REST API 契约（规格 6.3）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| C1 | GET `/api/session` 响应字段 | `routers/session.py`、`schemas.py` | `test_session.py::test_unauthenticated`、`test_get_session_and_logout` | ✔ | X1：`models` 未实现，用户已确认废弃 |
| C2 | POST `/api/session` 响应/错误/Cookie | `routers/session.py` | `test_session.py` 登录相关 5 个测试 | ✔ | Cookie 属性在 B3 |
| C3 | DELETE `/api/session` 204 清 cookie | `routers/session.py` | `test_session.py::test_get_session_and_logout` | ✔ | 仅撤销当前会话见 Task 2 |
| C4 | 会话列表按 updated_at 倒序且仅本人 | `routers/conversations.py` | `test_conversations.py::test_create_list_order`、`test_ownership_404`（本人隔离部分） | ＋ | Task 3 补 updated_at 重排与跨用户隔离 |
| C5 | 新建会话 201、标题「新对话」、上限 200 | `routers/conversations.py` | `test_conversations.py::test_create_list_order`、`test_max_conversations` | ＋ | Task 3 补 199/200 边界 |
| C6 | 重命名 200 / 422 invalid_title / 404 | `routers/conversations.py` | `test_conversations.py::test_rename` | ＋ | Task 3 补 100 字符边界 |
| C7 | 删除会话 204 且级联删消息 | `routers/conversations.py` | `test_conversations.py::test_delete_cascades` | ＋ | Task 3 补不影响其他会话 |
| C8 | GET messages 字段与排序（同时刻 user 在前） | `routers/conversations.py` | `test_conversations.py::test_get_messages_order`、`test_get_messages_same_timestamp_user_before_assistant` | ✔ | |
| C9 | POST messages 错误契约 404/401/422/400/409 | `routers/messages.py`、`chat/service.py` | `test_messages.py::test_validation`、`test_history_context_plain_vs_tools`、`test_regenerate_empty_conversation_400`、`test_other_user_404_and_unauthenticated_401`；`test_service.py::test_concurrency_409`（服务层断言 status/detail/extra） | ✔＋ | Task 4 补校验不落库；HTTP 层 409 body 由服务层+路由映射覆盖 |
| C10 | 所有会话/消息端点越权 404、未登录 401 | `deps.py`、`routers/conversations.py` | `test_conversations.py::test_ownership_404`、`test_unauthenticated_401`、`test_messages.py::test_other_user_message_404` | ＋ | Task 3 补 B 向 A 会话 POST |

### D. 消息接口与 SSE（规格 6.4）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| D1 | 事件集合与字段（7 类） | `chat/service.py`、`chat/parser.py` | `test_messages.py::test_send_streams_events_persists_and_titles`（含 title/error 事件）；`title` 事件 payload 未断言 | ＋ | Task 5 补白名单与 title payload |
| D2 | 错误码集合与中文提示（5 类） | `chat/parser.py::normalize_error` | `test_parser.py::test_normalize_error`、`test_messages.py::test_upstream_errors_map` | ✔ | Task 5 补白名单参数化 |
| D3 | 新建消息：user + 空 assistant 占位、`message_start` id | `chat/service.py` | `test_messages.py::test_send_streams_events_persists_and_titles` | ✔ | |
| D4 | regenerate 规则（末尾 assistant/user、空会话 400、多轮） | `chat/service.py` | `test_messages.py::test_regenerate_replaces_last_assistant`、`test_regenerate_after_failed_attempt_last_is_user`、`test_regenerate_empty_conversation_400`；`test_service.py::test_client_disconnect_saves_interrupted` | ＋ | Task 5 补多轮与仅 assistant 场景 |
| D5 | 并发 409 + `conversation_id`；结束/出错释放 | `chat/service.py` | `test_service.py::test_concurrency_409`、`test_messages.py::test_upstream_errors_map`（释放） | ＋ | Task 5 补跨用户不阻塞 |
| D6 | 停止/断开：保留部分 interrupted；空内容删占位 | `chat/service.py` | `test_service.py::test_client_disconnect_saves_interrupted`、`test_disconnect_with_reasoning_only_kept_and_immediately_removed_deleted` | ✔ | |
| D7 | finish_reason stop/length/content_filter 非 interrupted；异常断流 interrupted | `chat/service.py` | 仅 stop 覆盖；length/content_filter/无 finish_reason/httpx 异常未测 | ＋ | Task 5 补 |
| D8 | 上下文：system 日期、跳过 interrupted/空 assistant、相邻 user 合并、with_tools 回传 reasoning/server_tool_calls | `chat/context.py` | `test_context.py::test_history_*`、`test_skip_interrupted_*`、`test_body_messages_respect_with_tools`、`test_body_injects_current_date_system_message`、`test_current_date_follows_timezone_and_changes_with_clock` | ＋ | Task 4 补仅一条 system、非法时区回退 |
| D9 | 参数映射：thinking、web_search tools、title 仅首条且默认标题 | `chat/context.py`、`chat/service.py` | `test_context.py::test_body_*`、`test_validate_send`、`test_messages.py::test_thinking_flag_maps_to_body`、`test_title_fallback_first_20_chars` | ＋ | Task 4 补改名后不带 title |
| D10 | 标题：delta.title、title 事件、done.title、兜底前 20 字符 | `chat/service.py`、`chat/parser.py` | `test_messages.py::test_send_streams_events_persists_and_titles`、`test_title_fallback_first_20_chars` | ＋ | Task 5 补 title 事件 payload |
| D11 | 输入校验：content_required、too_long 32768、invalid_model、web_search_unsupported（不落库） | `chat/service.py`、`chat/context.py` | `test_messages.py::test_validation`、`test_history_context_plain_vs_tools`（422 不调上游） | ＋ | Task 4 补校验不落库 |

### E. 前端（规格 6.5）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| E1 | 未认证 KeyGate；loading 态；登录成功进主界面 | `App.vue`、`KeyGate.vue`、`stores/session.ts` | 无 | ＋ | Task 6/9 补 |
| E2 | 侧边栏：新建/列表/重命名/删除确认/余额/换 Key | `Sidebar.vue` | 无 | ＋ | Task 8 补 |
| E3 | Composer：Enter/Shift+Enter/IME、码点上限、流式停止、模型切换禁用联网 | `Composer.vue` | 无 | ＋ | Task 7 补 |
| E4 | 设置持久化 `dschat:settings`，不存 Key；v4-pro 强制 webSearch=false | `stores/chat.ts` | 无 | ＋ | Task 7/10 补 |
| E5 | SSE 流式渲染：reasoning 折叠、tool 过程/来源、引用上标码点 | `stores/chat.ts`、`MessageItem.vue`、`ReasoningBlock.vue`、`ToolSteps.vue`、`lib/citations.ts` | `chat.spec.ts`（tool_event）、`citations.spec.ts`；折叠/流式状态未测 | ＋ | Task 8 补组件展示 |
| E6 | 消息操作：复制、重新生成仅最后一条、停止生成、错误重试/换 Key/充值 | `MessageItem.vue`、`ErrorBanner.vue`、`MessageList.vue` | 无 | ＋ | Task 8 补 |
| E7 | Markdown + 高亮 + KaTeX + DOMPurify | `lib/markdown.ts`、`MarkdownBody.vue` | `markdown.spec.ts`（基础净化/高亮/引用）；KaTeX 与更多 XSS 向量未测 | ＋ | Task 8/11 补 |
| E8 | chat store 状态机（send/regenerate/stop/409/error/done/meta） | `stores/chat.ts` | `chat.spec.ts`（仅 tool_event）；其余未测 | ＋ | Task 10 补 |
| E9 | 路由：/ 与 /c/:id、刷新恢复消息、新建会话跳转 | `router.ts`、`App.vue`、`ChatView.vue`、`HomeView.vue` | 无 | ＋ | Task 9 补 |
| E10 | 错误码映射与中文提示 | `stores/session.ts`、`stores/chat.ts` | 无 | ＋ | Task 6/10 补 |

## 残余风险（不测）

- 真实 DeepSeek 上游响应形状（只用手工 fixture 验证，不用真实 Key）
- 真实浏览器交互 / 视觉布局 / 窄屏
- MySQL 运行时与 Alembic 迁移实际执行
- Nginx SSE 代理缓冲

## 修复记录（⚠）

（暂无；发现后追加）

## 建议结论

（Task 12 填写）
