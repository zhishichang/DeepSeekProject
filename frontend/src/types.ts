export type ModelId = 'deepseek-flash' | 'deepseek-v4-pro'
export type ErrorCode =
  | 'invalid_key'
  | 'insufficient_balance'
  | 'rate_limited'
  | 'context_length'
  | 'upstream_error'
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
