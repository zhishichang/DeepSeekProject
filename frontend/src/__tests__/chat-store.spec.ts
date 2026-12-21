import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConversation, deleteConversation, getMessages, listConversations, regenerate, sendMessage } from '../api/conversations'
import { SseHttpError, type SseHandler } from '../api/sse'
import { router } from '../router'
import { loadSettings, useChatStore } from '../stores/chat'
import { freshPinia } from './helpers'
import type { SseEvent } from '../types'

vi.mock('../api/conversations', () => ({
  listConversations: vi.fn(),
  createConversation: vi.fn(),
  renameConversation: vi.fn(),
  deleteConversation: vi.fn(),
  getMessages: vi.fn(),
  sendMessage: vi.fn(),
  regenerate: vi.fn(),
}))
vi.mock('../api/session', () => ({ getSession: vi.fn(), login: vi.fn(), logout: vi.fn() }))

const conv = (id = 'c1', title = '新对话') => ({ id, title, created_at: '', updated_at: '' })
const msg = (id: string, role: 'user' | 'assistant', content: string) => ({
  id, role, content, reasoning_content: null, meta: null, created_at: '',
})

function emitEvents(handler: SseHandler, events: SseEvent[]) {
  for (const e of events) handler.onEvent(e)
}

beforeEach(() => {
  freshPinia()
  localStorage.clear()
  vi.resetAllMocks()
  vi.mocked(listConversations).mockResolvedValue([])
  vi.mocked(getMessages).mockResolvedValue([])
  vi.spyOn(router, 'replace').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('settings', () => {
  it('loadSettings 默认值与非法值回退', () => {
    expect(loadSettings()).toEqual({ model: 'deepseek-flash', thinking: false, webSearch: false })
    localStorage.setItem('dschat:settings', '{bad json')
    expect(loadSettings()).toEqual({ model: 'deepseek-flash', thinking: false, webSearch: false })
    localStorage.setItem('dschat:settings', JSON.stringify({ model: 'deepseek-chat', thinking: 'x' }))
    expect(loadSettings()).toEqual({ model: 'deepseek-flash', thinking: false, webSearch: false })
    localStorage.setItem('dschat:settings', JSON.stringify({ model: 'deepseek-v4-pro', thinking: true, webSearch: true }))
    expect(loadSettings()).toEqual({ model: 'deepseek-v4-pro', thinking: true, webSearch: false })
  })

  it('setSettings 持久化偏好，切 v4-pro 强制关联网，不存 Key', () => {
    const chat = useChatStore()
    chat.setSettings({ thinking: true, webSearch: true })
    expect(JSON.parse(localStorage.getItem('dschat:settings')!)).toEqual({ model: 'deepseek-flash', thinking: true, webSearch: true })
    chat.setSettings({ model: 'deepseek-v4-pro' })
    expect(chat.settings).toEqual({ model: 'deepseek-v4-pro', thinking: true, webSearch: false })
    expect(localStorage.getItem('dschat:settings')).not.toContain('sk-')
  })
})

describe('chat store send / regenerate / stop', () => {
  it('send 新建会话并流式写作', async () => {
    const chat = useChatStore()
    vi.mocked(createConversation).mockResolvedValue(conv())
    vi.mocked(listConversations).mockResolvedValue([conv('c1', '打个招呼')])
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      emitEvents(handler, [
        { type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a1' },
        { type: 'reasoning_delta', text: '思' },
        { type: 'content_delta', text: '你' },
        { type: 'tool_event', event: { type: 'call_completed', step: 0, call: 0, sources: [{ url: 'https://a.com', title: 'A' }] } },
        { type: 'title', title: '打个招呼' },
        { type: 'done', finish_reason: 'stop', interrupted: false, annotations: [], title: '打个招呼', message_id: 'a1' },
      ])
    })
    await chat.send('你好')
    expect(chat.conversationId).toBe('c1')
    expect(router.replace).toHaveBeenCalledWith('/c/c1')
    expect(chat.messages.map((m) => [m.id, m.role])).toEqual([['u1', 'user'], ['a1', 'assistant']])
    const assistant = chat.messages[1]
    expect(assistant.content).toBe('你')
    expect(assistant.reasoning_content).toBe('思')
    expect(assistant.meta).toMatchObject({ model: 'deepseek-flash', finish_reason: 'stop', interrupted: false, annotations: [] })
    expect((assistant.meta!.server_tool_calls as unknown[]).length).toBe(1)
    expect(chat.conversations[0].title).toBe('打个招呼')
    expect(chat.streaming).toBe(false)
    expect(chat.live).toBeNull()
  })

  it('发送中再次 send 被忽略', async () => {
    const chat = useChatStore()
    vi.mocked(createConversation).mockResolvedValue(conv())
    let release!: () => void
    vi.mocked(sendMessage).mockReturnValue(new Promise<void>((resolve) => { release = resolve }))
    const first = chat.send('第一条')
    await new Promise((r) => setTimeout(r, 0))
    await chat.send('第二条')
    expect(vi.mocked(createConversation)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendMessage)).toHaveBeenCalledTimes(1)
    release()
    await first
  })

  it('stop 中止并重新加载消息', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    vi.mocked(sendMessage).mockImplementation((_id, _body, _handler, signal) => new Promise<void>((resolve) => {
      signal?.addEventListener('abort', () => resolve())
    }))
    const p = chat.send('问题')
    await new Promise((r) => setTimeout(r, 0))
    chat.stop()
    await p
    expect(vi.mocked(getMessages)).toHaveBeenCalledWith('c1')
    expect(chat.streaming).toBe(false)
  })

  it('regenerate 弹出最后一条回答并替换', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    chat.messages = [msg('u1', 'user', '问题'), msg('a1', 'assistant', '旧')] as never
    vi.mocked(regenerate).mockImplementation(async (_id, _body, handler) => {
      emitEvents(handler, [
        { type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a2' },
        { type: 'content_delta', text: '新' },
        { type: 'done', finish_reason: 'stop', interrupted: false, annotations: [], title: null, message_id: 'a2' },
      ])
    })
    await chat.regenerate()
    expect(vi.mocked(regenerate)).toHaveBeenCalledWith('c1', { model: 'deepseek-flash', thinking: false, web_search: false }, expect.anything(), expect.anything())
    expect(chat.messages.map((m) => [m.id, m.role, m.content])).toEqual([['u1', 'user', '问题'], ['a2', 'assistant', '新']])
  })

  it('409 冲突提示并刷新列表', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      handler.onError?.(new SseHttpError(409, 'generation_in_progress', 'c1'))
    })
    await chat.send('问题')
    expect(chat.error).toEqual({ code: 'upstream_error', message: '上一条回答还在生成中', retryable: false })
    expect(chat.streaming).toBe(false)
    expect(vi.mocked(listConversations)).toHaveBeenCalled()
  })

  it('error 事件在无内容时移除助手占位', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      emitEvents(handler, [
        { type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a1' },
        { type: 'error', code: 'upstream_error', message: '模型服务暂时不可用，请稍后再试' },
      ])
    })
    await chat.send('问题')
    expect(chat.messages.map((m) => m.id)).toEqual(['u1'])
    expect(chat.error?.code).toBe('upstream_error')
  })

  it('error 事件前已有正文时保留助手消息', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      emitEvents(handler, [
        { type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a1' },
        { type: 'content_delta', text: '半截' },
        { type: 'error', code: 'upstream_error', message: 'x' },
      ])
    })
    await chat.send('问题')
    expect(chat.messages.map((m) => m.id)).toEqual(['u1', 'a1'])
    expect(chat.messages[1].content).toBe('半截')
    expect(chat.messages[1].meta?.interrupted).toBe(true)
  })

  it('done 空内容时移除助手占位', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      emitEvents(handler, [
        { type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a1' },
        { type: 'done', finish_reason: 'stop', interrupted: false, annotations: [], title: null, message_id: 'a1' },
      ])
    })
    await chat.send('问题')
    expect(chat.messages.map((m) => m.id)).toEqual(['u1'])
  })

  it('regenerate 弹出空内容的中断回答', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    chat.messages = [msg('u1', 'user', '问题'), { ...msg('a1', 'assistant', ''), reasoning_content: '想了一半', meta: { model: 'deepseek-flash', thinking_enabled: false, web_search_enabled: false, finish_reason: null, interrupted: true, annotations: [], server_tool_calls: [] } }] as never
    vi.mocked(regenerate).mockImplementation(async (_id, _body, handler) => {
      emitEvents(handler, [
        { type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a2' },
        { type: 'content_delta', text: '新' },
        { type: 'done', finish_reason: 'stop', interrupted: false, annotations: [], title: null, message_id: 'a2' },
      ])
    })
    await chat.regenerate()
    expect(chat.messages.map((m) => [m.id, m.role, m.content])).toEqual([['u1', 'user', '问题'], ['a2', 'assistant', '新']])
  })

  it('流式网络错误保留已生成内容并标中断', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      emitEvents(handler, [
        { type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a1' },
        { type: 'content_delta', text: '写了一半' },
      ])
      handler.onError?.(new Error('net'))
    })
    await chat.send('问题')
    expect(chat.messages.map((m) => m.id)).toEqual(['u1', 'a1'])
    expect(chat.messages[1].content).toBe('写了一半')
    expect(chat.messages[1].meta?.interrupted).toBe(true)
    expect(chat.error?.retryable).toBe(true)
  })

  it('流式网络错误提示可重试', async () => {
    const chat = useChatStore()
    chat.conversationId = 'c1'
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      handler.onError?.(new Error('net'))
    })
    await chat.send('问题')
    expect(chat.error).toEqual({ code: 'upstream_error', message: '网络异常，请稍后重试', retryable: true })
  })
})

describe('chat store events and state', () => {
  it('错误码映射与提示', () => {
    const chat = useChatStore()
    const codes = ['invalid_key', 'insufficient_balance', 'rate_limited', 'context_length', 'upstream_error'] as const
    for (const code of codes) {
      chat.handleEvent({ type: 'error', code, message: 'm' })
      const retryable = !['invalid_key', 'insufficient_balance'].includes(code)
      expect(chat.error).toMatchObject({ code, message: 'm', retryable })
      if (code === 'insufficient_balance') expect(chat.error?.topUpUrl).toBe('https://platform.deepseek.com/top_up')
      if (code === 'invalid_key') expect(chat.error?.topUpUrl).toBeUndefined()
    }
  })

  it('loadMessages 加载消息，流式期间不覆盖', async () => {
    const chat = useChatStore()
    vi.mocked(getMessages).mockResolvedValue([msg('m1', 'user', '历史')] as never)
    await chat.loadMessages('c1')
    expect(chat.conversationId).toBe('c1')
    expect(chat.messages[0].content).toBe('历史')
    expect(chat.error).toBeNull()
    vi.mocked(getMessages).mockClear()
    chat.streaming = true
    await chat.loadMessages('c2')
    expect(vi.mocked(getMessages)).not.toHaveBeenCalled()
  })

  it('删除当前会话清空状态并从列表移除', async () => {
    const chat = useChatStore()
    chat.conversations = [conv('c1'), conv('c2')]
    chat.conversationId = 'c1'
    chat.messages = [msg('m1', 'user', 'hi')] as never
    vi.mocked(deleteConversation).mockResolvedValue(undefined)
    await chat.deleteConversation('c1')
    expect(chat.conversations.map((c) => c.id)).toEqual(['c2'])
    expect(chat.conversationId).toBeNull()
    expect(chat.messages).toEqual([])
  })

  it('clearConversation 与 reset 清理范围', () => {
    const chat = useChatStore()
    chat.conversations = [conv('c1')]
    chat.conversationId = 'c1'
    chat.messages = [msg('m1', 'user', 'hi')] as never
    chat.error = { code: 'upstream_error', message: 'x', retryable: true }
    chat.clearConversation()
    expect(chat.conversationId).toBeNull()
    expect(chat.messages).toEqual([])
    expect(chat.error).toBeNull()
    expect(chat.conversations).toHaveLength(1)
    chat.streaming = true
    chat.live = { id: 'a1', reasoning: '', content: '', toolEvents: [], annotations: [], title: null }
    chat.reset()
    expect(chat.conversations).toEqual([])
    expect(chat.streaming).toBe(false)
    expect(chat.live).toBeNull()
  })

  it('无 live 时事件不崩溃', () => {
    const chat = useChatStore()
    expect(() => chat.handleEvent({ type: 'content_delta', text: 'x' })).not.toThrow()
    expect(() => chat.handleEvent({ type: 'reasoning_delta', text: 'y' })).not.toThrow()
    expect(() => chat.handleEvent({ type: 'tool_event', event: { type: 'call_started', step: 0 } })).not.toThrow()
  })
})
