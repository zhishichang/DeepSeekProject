import { defineStore } from 'pinia'
import {
  createConversation as apiCreateConversation,
  deleteConversation as apiDeleteConversation,
  getMessages,
  listConversations,
  regenerate as apiRegenerate,
  renameConversation as apiRenameConversation,
  sendMessage,
} from '../api/conversations'
import { SseHttpError, type SseHandler } from '../api/sse'
import { flattenToolEvent, toolEventsToServerToolCalls } from '../lib/citations'
import { router } from '../router'
import type {
  Citation,
  Conversation,
  ErrorCode,
  Message,
  ModelId,
  SseEvent,
  ToolEvent,
} from '../types'

export interface LiveState {
  id: string
  reasoning: string
  content: string
  toolEvents: ToolEvent[]
  annotations: Citation[]
  title: string | null
}

export interface ChatError {
  code: ErrorCode
  message: string
  retryable: boolean
  topUpUrl?: string
}

export interface ChatSettings {
  model: ModelId
  thinking: boolean
  webSearch: boolean
}

const SETTINGS_KEY = 'dschat:settings'
const MODELS: ModelId[] = ['deepseek-flash', 'deepseek-v4-pro']

export function defaultSettings(): ChatSettings {
  return { model: 'deepseek-flash', thinking: false, webSearch: false }
}

export function loadSettings(): ChatSettings {
  const def = defaultSettings()
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return def
    const parsed = JSON.parse(raw) as Partial<ChatSettings> | null
    if (!parsed || typeof parsed !== 'object') return def
    const model = MODELS.includes(parsed.model as ModelId) ? (parsed.model as ModelId) : def.model
    const thinking = typeof parsed.thinking === 'boolean' ? parsed.thinking : def.thinking
    const webSearch = typeof parsed.webSearch === 'boolean' ? parsed.webSearch : def.webSearch
    // 联网搜索仅支持 deepseek-flash
    return { model, thinking, webSearch: model === 'deepseek-v4-pro' ? false : webSearch }
  } catch {
    return def
  }
}

function saveSettings(s: ChatSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch {
    // ignore storage errors
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// 非响应式内部状态
let abortCtrl: AbortController | null = null
let stoppedByUser = false

function emptyLive(id = ''): LiveState {
  return { id, reasoning: '', content: '', toolEvents: [], annotations: [], title: null }
}

export const useChatStore = defineStore('chat', {
  state: () => ({
    conversations: [] as Conversation[],
    conversationId: null as string | null,
    messages: [] as Message[],
    streaming: false,
    live: null as LiveState | null,
    error: null as ChatError | null,
    settings: defaultSettings() as ChatSettings,
  }),
  actions: {
    async loadConversations() {
      try {
        this.conversations = await listConversations()
      } catch {
        // 保留旧值
      }
    },
    async createConversation(): Promise<Conversation> {
      const c = await apiCreateConversation()
      this.conversations.unshift(c)
      return c
    },
    async renameConversation(id: string, title: string) {
      const updated = await apiRenameConversation(id, title)
      const item = this.conversations.find((c) => c.id === id)
      if (item) {
        item.title = updated.title
        item.updated_at = updated.updated_at
      }
    },
    async deleteConversation(id: string) {
      await apiDeleteConversation(id)
      this.conversations = this.conversations.filter((c) => c.id !== id)
      if (this.conversationId === id) this.clearConversation()
    },
    clearConversation() {
      this.conversationId = null
      this.messages = []
      this.error = null
    },
    initSettings() {
      this.settings = loadSettings()
    },
    setSettings(patch: Partial<ChatSettings>) {
      const next: ChatSettings = { ...this.settings, ...patch }
      if (next.model === 'deepseek-v4-pro') next.webSearch = false
      this.settings = next
      saveSettings(next)
    },
    reset() {
      this.conversations = []
      this.conversationId = null
      this.messages = []
      this.streaming = false
      this.live = null
      this.error = null
      abortCtrl = null
      stoppedByUser = false
    },

    async loadMessages(id: string) {
      if (this.streaming) return
      try {
        const msgs = await getMessages(id)
        this.conversationId = id
        this.messages = msgs
        this.error = null
      } catch {
        // 静默保留
      }
    },

    handleEvent(e: SseEvent) {
      const live = this.live
      switch (e.type) {
        case 'message_start': {
          const tmp = this.messages.find((m) => m.id === 'tmp-user')
          if (tmp) tmp.id = e.user_message_id
          this.messages.push({
            id: e.assistant_message_id,
            role: 'assistant',
            content: '',
            reasoning_content: '',
            meta: null,
            created_at: new Date().toISOString(),
          })
          this.live = emptyLive(e.assistant_message_id)
          break
        }
        case 'reasoning_delta':
          if (live) live.reasoning += e.text
          break
        case 'content_delta':
          if (live) live.content += e.text
          break
        case 'tool_event': {
          const ev = flattenToolEvent(e.event)
          if (ev) live?.toolEvents.push(ev)
          break
        }
        case 'title': {
          if (live) live.title = e.title
          const conv = this.conversations.find((c) => c.id === this.conversationId)
          if (conv) conv.title = e.title
          break
        }
        case 'done': {
          const msg = this.messages.find((m) => m.id === e.message_id)
          if (msg) {
            const content = live?.content ?? msg.content
            const reasoning = live?.reasoning ?? ''
            if (!content && !reasoning) {
              // 后端对空回答会删除占位，前端同步移除
              this.messages = this.messages.filter((m) => m.id !== e.message_id)
            } else {
              msg.content = content
              msg.reasoning_content = reasoning || null
              msg.meta = {
                model: this.settings.model,
                thinking_enabled: this.settings.thinking,
                web_search_enabled: this.settings.webSearch,
                finish_reason: e.finish_reason,
                interrupted: e.interrupted,
                annotations: e.annotations,
                server_tool_calls: toolEventsToServerToolCalls(live?.toolEvents ?? []),
              }
            }
          }
          if (e.title) {
            const conv = this.conversations.find((c) => c.id === this.conversationId)
            if (conv) conv.title = e.title
          }
          break
        }
        case 'error': {
          this.error = {
            code: e.code,
            message: e.message,
            retryable: e.code !== 'invalid_key' && e.code !== 'insufficient_balance',
          }
          if (e.code === 'insufficient_balance') {
            this.error.topUpUrl = 'https://platform.deepseek.com/top_up'
          }
          // 上游错误：已有部分内容则保留并标中断；无内容则移除空占位（与后端落库一致）
          const live = this.live
          const liveMsg = live ? this.messages.find((m) => m.id === live.id) : undefined
          if (live && liveMsg) {
            if (live.content || live.reasoning) {
              liveMsg.content = live.content
              liveMsg.reasoning_content = live.reasoning || null
              liveMsg.meta = {
                model: this.settings.model,
                thinking_enabled: this.settings.thinking,
                web_search_enabled: this.settings.webSearch,
                finish_reason: null,
                interrupted: true,
                annotations: live.annotations,
                server_tool_calls: toolEventsToServerToolCalls(live.toolEvents),
              }
            } else {
              this.messages = this.messages.filter((m) => m.id !== live.id)
            }
          }
          break
        }
      }
    },

    handleStreamError(err: unknown) {
      if (err instanceof SseHttpError && err.status === 409) {
        this.error = { code: 'upstream_error', message: '上一条回答还在生成中', retryable: false }
      } else {
        this.error = { code: 'upstream_error', message: '网络异常，请稍后重试', retryable: true }
      }
      // 网络错误/断流（非 409、非服务器 error 事件）：保留已生成内容并标中断，无内容则移除占位
      const live = this.live
      const msg = live ? this.messages.find((m) => m.id === live.id) : undefined
      if (live && msg) {
        if (live.content || live.reasoning) {
          msg.content = live.content
          msg.reasoning_content = live.reasoning || null
          msg.meta = {
            model: this.settings.model,
            thinking_enabled: this.settings.thinking,
            web_search_enabled: this.settings.webSearch,
            finish_reason: null,
            interrupted: true,
            annotations: live.annotations,
            server_tool_calls: toolEventsToServerToolCalls(live.toolEvents),
          }
        } else {
          this.messages = this.messages.filter((m) => m.id !== live.id)
        }
      }
      this.streaming = false
      this.live = null
      abortCtrl = null
      this.loadConversations()
    },

    async send(content: string) {
      if (this.streaming || !content.trim()) return
      // 新建会话期间也占住 streaming，防止双击/连发产生两条交错流
      this.streaming = true
      this.error = null
      stoppedByUser = false
      const convId = await this.ensureConversation()
      if (!convId) {
        this.streaming = false
        return
      }
      this.messages.push({
        id: 'tmp-user',
        role: 'user',
        content,
        reasoning_content: null,
        meta: null,
        created_at: new Date().toISOString(),
      })
      await this.runStream(convId, (handler, signal) =>
        sendMessage(
          convId,
          {
            content,
            model: this.settings.model,
            thinking: this.settings.thinking,
            web_search: this.settings.webSearch,
          },
          handler,
          signal,
        ),
      )
    },

    async regenerate() {
      if (this.streaming || !this.conversationId) return
      this.error = null
      stoppedByUser = false
      // 末尾若已有 assistant（含中断的空内容消息），先移除；失败后保持最后一条是 user
      while (this.messages.length && this.messages[this.messages.length - 1].role === 'assistant') {
        this.messages.pop()
      }
      const convId = this.conversationId
      await this.runStream(convId, (handler, signal) =>
        apiRegenerate(
          convId,
          {
            model: this.settings.model,
            thinking: this.settings.thinking,
            web_search: this.settings.webSearch,
          },
          handler,
          signal,
        ),
      )
    },

    /** 内部：确保存在当前会话（新建 + 插入列表 + 路由跳转），返回 conversationId */
    async ensureConversation(): Promise<string | null> {
      if (this.conversationId) return this.conversationId
      try {
        const c = await apiCreateConversation()
        this.conversations.unshift(c)
        this.conversationId = c.id
        router.replace('/c/' + c.id)
        return c.id
      } catch {
        this.error = { code: 'upstream_error', message: '网络异常，请稍后重试', retryable: true }
        return null
      }
    },

    /** 内部：执行一次流式请求并收尾 */
    async runStream(convId: string, call: (handler: SseHandler, signal: AbortSignal) => Promise<void>) {
      this.live = emptyLive()
      this.streaming = true
      abortCtrl = new AbortController()
      const controller = abortCtrl
      const handler: SseHandler = {
        onEvent: (e) => this.handleEvent(e),
        onError: (e) => this.handleStreamError(e),
      }
      try {
        await call(handler, controller.signal)
      } catch (e) {
        this.handleStreamError(e)
      } finally {
        const wasStopped = stoppedByUser
        this.streaming = false
        this.live = null
        abortCtrl = null
        if (wasStopped) {
          await sleep(200)
          if (this.conversationId === convId) await this.loadMessages(convId)
        }
        this.loadConversations()
      }
    },

    stop() {
      stoppedByUser = true
      abortCtrl?.abort()
    },

    clearError() {
      this.error = null
    },
  },
})
