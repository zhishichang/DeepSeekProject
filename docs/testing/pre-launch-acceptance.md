# 上线前验收自查报告（覆盖矩阵）

日期：2026-12-21
分支：`feature/testing_上线前验收自查`
依据：设计规格 `docs/superpowers/specs/2026-12-18-deepseek-chat-webapp-design.md` 6.1–6.6 + `CLAUDE.md` 第 5 节；前后端计划仅作接口契约参考。

## 基线（自查前）

- 后端：`cd backend && uv run pytest -q` → 77 passed
- 前端：`cd frontend && pnpm test` → 18 passed（4 files）；`pnpm type-check` 通过

## 最终结果（Task 12 全量运行）

| 命令 | 结果 |
|------|------|
| `cd backend && uv run pytest -q` | **118 passed**（1 warning，2.57s） |
| `cd frontend && pnpm test` | **111 passed**（15 files） |
| `cd frontend && pnpm type-check` | 通过（无输出） |
| `cd frontend && pnpm build` | 成功（✓ built in 244ms；仅有 chunk > 500 kB 的既有提示） |

新增：后端 41 个测试项，前端 93 个测试项（含评审后补充）。

## 文档冲突（已向用户报告，处理结果）

| ID | 条目 | 规格 | 计划/实现 | 处理 |
|----|------|------|-----------|------|
| X1 | `GET /api/session` 返回 `models` 字段 | 设计规格 6.3 写 `{authenticated, balance?, models: [...]}` | 后端/前端计划契约表均无 `models`；`SessionOut` 与前端 `SessionInfo` 均未实现 | 用户已确认：**视作规格中已废弃的描述，只记录不实现** |

## 结论统计

共 44 个规格条目：

| 结论 | 数量 |
|------|------|
| ✔ 现有测试已覆盖 | 14 |
| ＋ 本次补齐测试（含已有+新增） | 28 |
| ⚠ 实现偏差已修复 | 2 |
| ✗ 未覆盖 | 0（4 项残余风险见下） |

## 覆盖矩阵

结论：`✔` 现有测试已断言行为契约；`＋` 本次补齐/增强；`⚠` 发现实现偏差并已修复（含回归测试）。

### A. 数据模型（规格 6.1）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| A1 | users：id=`sha256(api_key)`、api_key_encrypted、created_at、last_seen_at | `app/models.py` User | `test_models.py::test_models_roundtrip_and_cascade`、`test_security.py::test_hash_key_is_sha256_hex`、`test_session.py::test_login_sets_httponly_cookie_and_encrypts_key`、`test_audit_security.py::test_key_never_appears_in_responses_logs_or_db` | ✔ | |
| A2 | browser_sessions：token_hash、user_id FK、expires_at | `app/models.py` BrowserSession | `test_models.py::test_models_roundtrip_and_cascade`、`test_session.py::test_same_key_two_browsers_share_user` | ✔ | |
| A3 | conversations：uuid、user_id FK、title 默认「新对话」、时间戳、索引 | `app/models.py` Conversation | `test_models.py::test_models_roundtrip_and_cascade`、`test_conversations.py::test_create_list_order` | ✔ | 索引为模型声明，静态核对 |
| A4 | messages：uuid、conversation_id FK、role、content/reasoning_content/meta、时间戳、索引 | `app/models.py` Message | `test_models.py::test_models_roundtrip_and_cascade`、`test_conversations.py::test_get_messages_order` | ✔ | |
| A5 | 删除会话级联删除消息 | `app/routers/conversations.py`、模型 FK | `test_models.py::test_models_roundtrip_and_cascade`、`test_conversations.py::test_delete_cascades` | ✔ | |

### B. 身份与 Key（规格 6.2）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| B1 | 登录校验：200 接受（含余额 0）、401 无效、其他/网络 502 | `routers/session.py`、`deepseek.fetch_balance` | `test_session.py::test_zero_balance_key_accepted`、`test_invalid_key_400_and_upstream_down_502`、`test_get_session_when_balance_check_fails_keeps_login`、`test_get_session_keeps_login_when_balance_upstream_fails` | ＋ | 补 500 场景 |
| B2 | user_id=`sha256(key)`；AES-GCM 加密；主密钥 32 字节 | `security.py`、`config.py` | `test_security.py` 全部、`test_session.py::test_login_sets_httponly_cookie_and_encrypts_key`、`test_audit_security.py::test_encryption_is_random_per_user_key` | ✔ | |
| B3 | cookie uid：HttpOnly、SameSite=Lax、Path=/、30 天、COOKIE_SECURE 控制 Secure | `deps.py::set_uid_cookie` | `test_session.py::test_login_sets_httponly_cookie_and_encrypts_key`、`test_cookie_flags_include_path_and_secure_when_enabled`、`test_cookie_not_secure_by_default` | ＋ | |
| B4 | cookie→用户→解密 Key→上游；Key 不返回、不写日志 | `deps.py`、`routers/session.py`、`chat/service.py` | `test_audit_security.py::test_key_never_appears_in_responses_logs_or_db` | ＋ | 响应/日志/数据库扫描 |
| B5 | 库中只存 `sha256(token)` | `routers/session.py` | `test_session.py::test_browser_session_stores_token_hash_not_raw` | ＋ | |
| B6 | 对话中 401 `invalid_key` / 402 `insufficient_balance` | `chat/parser.py::normalize_error` | `test_messages.py::test_upstream_errors_map`、`test_parser.py::test_normalize_error` | ✔ | |
| B7 | 同一 Key 多浏览器共享用户 | `routers/session.py` | `test_session.py::test_same_key_two_browsers_share_user` | ✔ | |
| B8 | 非流式接口只用 cookie 鉴权，不调 DeepSeek | `deps.py`、`routers/conversations.py` | `test_session.py::test_conversation_endpoints_do_not_call_deepseek` | ＋ | |

### C. REST API 契约（规格 6.3）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| C1 | GET `/api/session` 响应字段 | `routers/session.py`、`schemas.py` | `test_session.py::test_unauthenticated`、`test_get_session_and_logout`、`test_get_session_keeps_login_when_balance_upstream_fails` | ✔ | X1：`models` 未实现，用户已确认废弃 |
| C2 | POST `/api/session` 响应/错误/Cookie | `routers/session.py` | `test_session.py::test_login_sets_httponly_cookie_and_encrypts_key`、`test_invalid_key_400_and_upstream_down_502`、`test_key_format_400`、`test_zero_balance_key_accepted`、`test_key_trimmed_and_length_boundaries` | ✔ | Cookie 属性细化见 B3 |
| C3 | DELETE `/api/session` 204 清 cookie | `routers/session.py` | `test_session.py::test_get_session_and_logout`、`test_logout_revokes_only_current_browser_session` | ＋ | |
| C4 | 会话列表按 updated_at 倒序且仅本人 | `routers/conversations.py` | `test_conversations.py::test_create_list_order`、`test_list_conversations_scoped_and_ordered_by_updated_at` | ＋ | |
| C5 | 新建会话 201、标题「新对话」、上限 200 | `routers/conversations.py` | `test_conversations.py::test_create_list_order`、`test_max_conversations`、`test_max_conversations_boundary`、`test_new_conversation_has_empty_messages` | ＋ | 补 199/200 边界 |
| C6 | 重命名 200 / 422 invalid_title / 404 | `routers/conversations.py` | `test_conversations.py::test_rename`、`test_rename_title_boundary_100` | ＋ | |
| C7 | 删除会话 204 且级联删消息 | `routers/conversations.py` | `test_conversations.py::test_delete_cascades`、`test_delete_conversation_keeps_other_conversations_messages` | ＋ | |
| C8 | GET messages 字段与排序（同时刻 user 在前） | `routers/conversations.py` | `test_conversations.py::test_get_messages_order`、`test_get_messages_same_timestamp_user_before_assistant` | ✔ | |
| C9 | POST messages 错误契约 404/401/422/400/409 | `routers/messages.py`、`chat/service.py` | `test_messages.py::test_validation`、`test_validation_errors_persist_nothing`、`test_history_context_plain_vs_tools`、`test_regenerate_empty_conversation_400`、`test_other_user_404_and_unauthenticated_401`；`test_service.py::test_concurrency_409` | ＋ | 补校验不落库；409 body 由服务层断言 |
| C10 | 所有会话/消息端点越权 404、未登录 401 | `deps.py`、`routers/conversations.py` | `test_conversations.py::test_ownership_404`、`test_unauthenticated_401`、`test_other_user_cannot_post_message`、`test_messages.py::test_other_user_message_404`、`test_session.py::test_forged_cookie_is_rejected_on_protected_endpoints` | ＋ | 补伪造 cookie / 跨用户发消息 |

### D. 消息接口与 SSE（规格 6.4）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| D1 | 事件集合与字段（7 类） | `chat/service.py`、`chat/parser.py` | `test_messages.py::test_send_streams_events_persists_and_titles`、`test_title_event_payload_and_done_title`、`test_emitted_event_types_are_within_whitelist` | ＋ | |
| D2 | 错误码集合与中文提示（5 类） | `chat/parser.py::normalize_error` | `test_parser.py::test_normalize_error`、`test_normalize_error_codes_are_whitelisted`、`test_messages.py::test_upstream_errors_map` | ✔ | |
| D3 | 新建消息：user + 空 assistant 占位、`message_start` id | `chat/service.py` | `test_messages.py::test_send_streams_events_persists_and_titles` | ✔ | |
| D4 | regenerate 规则（末尾 assistant/user、空会话 400、多轮） | `chat/service.py` | `test_messages.py::test_regenerate_replaces_last_assistant`、`test_regenerate_after_failed_attempt_last_is_user`、`test_regenerate_empty_conversation_400`、`test_regenerate_multi_turn_keeps_earlier_turns`、`test_regenerate_only_assistant_without_user_400`；`test_service.py::test_client_disconnect_saves_interrupted` | ＋ | 补多轮与孤立 assistant |
| D5 | 并发 409 + `conversation_id`；结束/出错释放 | `chat/service.py` | `test_service.py::test_concurrency_409`、`test_two_users_can_generate_concurrently`、`test_messages.py::test_upstream_errors_map` | ＋ | 补跨用户不阻塞 |
| D6 | 停止/断开：保留部分 interrupted；空内容删占位 | `chat/service.py` | `test_service.py::test_client_disconnect_saves_interrupted`、`test_disconnect_with_reasoning_only_kept_and_immediately_removed_deleted` | ✔ | |
| D7 | finish_reason stop/length/content_filter 非 interrupted；异常断流 interrupted | `chat/service.py` | `test_messages.py::test_finish_reasons_length_and_content_filter_not_interrupted`、`test_stream_missing_finish_reason_maps_upstream_error`、`test_http_error_mid_stream_maps_upstream_error` | ＋ | |
| D8 | 上下文：system 日期、跳过 interrupted/空 assistant、相邻 user 合并、with_tools 回传 reasoning/server_tool_calls | `chat/context.py` | `test_context.py::test_history_*`、`test_skip_interrupted_*`、`test_body_messages_respect_with_tools`、`test_body_injects_current_date_system_message`、`test_current_date_follows_timezone_and_changes_with_clock`、`test_only_one_system_message_and_always_first`、`test_invalid_timezone_falls_back_to_shanghai` | ＋ | |
| D9 | 参数映射：thinking、web_search tools、title 仅首条且默认标题 | `chat/context.py`、`chat/service.py` | `test_context.py::test_body_*`、`test_validate_send`、`test_messages.py::test_thinking_flag_maps_to_body`、`test_title_fallback_first_20_chars`、`test_renamed_conversation_does_not_request_title` | ＋ | |
| D10 | 标题：delta.title、title 事件、done.title、兜底前 20 字符 | `chat/service.py`、`chat/parser.py` | `test_messages.py::test_send_streams_events_persists_and_titles`、`test_title_fallback_first_20_chars`、`test_title_event_payload_and_done_title` | ＋ | |
| D11 | 输入校验：content_required、too_long 32768、invalid_model、web_search_unsupported（不落库） | `chat/service.py`、`chat/context.py` | `test_messages.py::test_validation`、`test_history_context_plain_vs_tools`、`test_validation_errors_persist_nothing` | ＋ | |

### E. 前端（规格 6.5）

| ID | 规格条目 | 实现位置 | 现有/新增测试 | 结论 | 备注 |
|----|----------|----------|---------------|------|------|
| E1 | 未认证 KeyGate；loading 态；登录成功进主界面 | `App.vue`、`KeyGate.vue`、`stores/session.ts` | `frontend/src/__tests__/key-gate.spec.ts`（6）、`app.spec.ts::未认证显示 KeyGate`、`::会话探测中显示加载占位`、`::KeyGate 登录成功后回到 / 并加载会话` | ⚠ | 修复登录后路由跳转竞态（见修复记录 ⚠-1） |
| E2 | 侧边栏：新建/列表/重命名/删除确认/余额/换 Key | `Sidebar.vue` | `sidebar.spec.ts`（6） | ＋ | |
| E3 | Composer：Enter/Shift+Enter/IME、码点上限、流式停止、模型切换禁用联网 | `Composer.vue` | `composer.spec.ts`（9） | ＋ | 含 emoji 32768/32769 码点 |
| E4 | 设置持久化 `dschat:settings`，不存 Key；v4-pro 强制 webSearch=false | `stores/chat.ts` | `composer.spec.ts::深度思考开关写回 store 与 localStorage，不存 Key`、`chat-store.spec.ts::loadSettings 默认值与非法值回退`、`::setSettings 持久化偏好…` | ＋ | |
| E5 | SSE 流式渲染：reasoning 折叠、tool 过程/来源、引用上标码点 | `stores/chat.ts`、`MessageItem.vue`、`ReasoningBlock.vue`、`ToolSteps.vue`、`lib/citations.ts` | `chat.spec.ts`、`citations.spec.ts`（含空 url 过滤）、`message-item.spec.ts::助手消息渲染思考、引用正文与来源`、`::流式 live 覆盖内容…`、`tool-components.spec.ts`（ReasoningBlock/ToolSteps 7 个） | ⚠ | 修复空 URL 引用标注（见修复记录 ⚠-2） |
| E6 | 消息操作：复制、重新生成仅最后一条、停止生成、错误重试/换 Key/充值 | `MessageItem.vue`、`ErrorBanner.vue`、`MessageList.vue` | `message-item.spec.ts::复制写入剪贴板并切换文案`、`::重新生成仅在最后一条且非流式时出现`、`::中断标记显示已中断`、`error-banner.spec.ts`（4）、`tool-components.spec.ts::MessageList`（2） | ＋ | |
| E7 | Markdown + 高亮 + KaTeX + DOMPurify | `lib/markdown.ts`、`MarkdownBody.vue` | `markdown.spec.ts`（8）、`tool-components.spec.ts::MarkdownBody 渲染 Markdown 并自动渲染 KaTeX 公式` | ＋ | 补 XSS 向量（svg/iframe/data:/代码块转义） |
| E8 | chat store 状态机（send/regenerate/stop/409/error/done/meta） | `stores/chat.ts` | `chat-store.spec.ts`（13）、`chat.spec.ts` | ＋ | |
| E9 | 路由：/ 与 /c/:id、刷新恢复消息、新建会话跳转 | `router.ts`、`App.vue`、`ChatView.vue`、`HomeView.vue` | `app.spec.ts`（6）、`chat-view.spec.ts`（5） | ＋ | |
| E10 | 错误码映射与中文提示 | `stores/session.ts`、`stores/chat.ts` | `session-store.spec.ts`（6）、`chat-store.spec.ts::错误码映射与提示`、`error-banner.spec.ts` | ＋ | |

## 修复记录（⚠）

| ID | 偏差 | 修复文件 | 回归测试 |
|----|------|----------|----------|
| ⚠-1 | 登录成功后停留在原路由未回到 `/`：`KeyGate` 在 `session.authenticated` 变为 true 后被父组件 `v-if` 卸载，随后 `emit('done')` 不再送达 `App` 的 `onAuthed`（`router.replace('/')` 不执行）；从深链 `/c/:id` 首次登录会落到不存在的会话 | `frontend/src/App.vue`：`watch(session.authenticated)` 在 `old === false → true` 时执行 `router.replace('/')` | `frontend/src/__tests__/app.spec.ts::KeyGate 登录成功后回到 / 并加载会话`（修复前失败：route 仍为 `/c/old`） |
| ⚠-2 | `insertCitationMarkers` 对 `url: ''` 的 `url_citation` 仍插入引用上标并生成空链接 | `frontend/src/lib/citations.ts`：有效标注过滤增加 `c.url.length > 0` | `frontend/src/__tests__/citations.spec.ts::insertCitationMarkers 覆盖到末尾、无有效标注、url 缺失`（修复前失败：输出 `a[[cite:1]]bc`） |
| ⚠-3 | 生成锁先 `locked()` 再 `await lock.acquire()`，依赖两步间无让出点；并发任务可能阻塞而非 409 | `backend/app/chat/service.py`：先占 `_lock_owner` 再 acquire，已有 owner 直接 409 | `backend/tests/test_service.py::test_concurrent_same_user_second_gets_409` |
| ⚠-4 | 上游流中途 `error` 事件 / 空 `done` / 网络断流后前端保留空助手占位；网络断流时已生成内容丢失未标中断 | `frontend/src/stores/chat.ts`：`error`/`handleStreamError` 无内容时移除占位、有内容时写回并标 `interrupted: true`；`done` 空内容移除占位 | `frontend/src/__tests__/chat-store.spec.ts::error 事件在无内容时移除助手占位`、`::error 事件前已有正文时保留助手消息`、`::done 空内容时移除助手占位`、`::流式网络错误保留已生成内容并标中断` |
| ⚠-5 | `regenerate` 仅在最后一条 assistant 有 content 时才弹出，空/中断助手会重复占位 | `frontend/src/stores/chat.ts`：循环弹出末尾 assistant | `frontend/src/__tests__/chat-store.spec.ts::regenerate 弹出空内容的中断回答` |

## 残余风险（✗ / 不测）

- 真实 DeepSeek 上游响应形状（只用手工 fixture 验证，未用真实 Key 冒烟）
- 真实浏览器交互 / 视觉布局 / 窄屏
- MySQL 运行时与 Alembic 迁移实际执行（测试使用 SQLite）
- Nginx SSE 代理缓冲

## 建议结论

**通过（代码级验收）**：44 个规格条目中 14 项既有覆盖、28 项本次补测增强、2 项实现偏差（E1/E5）与评审发现的 3 项前端/后端缺陷（⚠-3～⚠-5）均已修复且有回归测试、无未解决偏差；后端 118 passed、前端 111 passed、type-check 与 build 通过。发布前如需覆盖上述 4 项残余风险，建议另行做一次真实 Key 联调 + 浏览器手测 + MySQL/Nginx 冒烟。
