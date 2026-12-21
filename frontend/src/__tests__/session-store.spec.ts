import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getSession, login, logout } from '../api/session'
import { ApiError } from '../api/http'
import { useChatStore } from '../stores/chat'
import { useSessionStore } from '../stores/session'
import { freshPinia } from './helpers'

vi.mock('../api/session', () => ({ getSession: vi.fn(), login: vi.fn(), logout: vi.fn() }))
vi.mock('../api/conversations', () => ({
  listConversations: vi.fn(),
  createConversation: vi.fn(),
  renameConversation: vi.fn(),
  deleteConversation: vi.fn(),
  getMessages: vi.fn(),
  sendMessage: vi.fn(),
  regenerate: vi.fn(),
}))

beforeEach(() => {
  freshPinia()
  vi.resetAllMocks()
})

describe('session store', () => {
  it('login 成功设置会话与余额', async () => {
    vi.mocked(login).mockResolvedValue({ authenticated: true, balance: [{ currency: 'CNY', total_balance: '1.00' }] })
    const store = useSessionStore()
    expect(await store.login('sk-x')).toBe(true)
    expect(store.authenticated).toBe(true)
    expect(store.balance).toEqual([{ currency: 'CNY', total_balance: '1.00' }])
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('login 映射 invalid_key 错误文案', async () => {
    vi.mocked(login).mockRejectedValue(new ApiError(400, 'invalid_key'))
    const store = useSessionStore()
    expect(await store.login('sk-x')).toBe(false)
    expect(store.error).toBe('API Key 无效，请检查后重试')
    expect(store.loading).toBe(false)
  })

  it('login 映射 invalid_key_format 错误文案', async () => {
    vi.mocked(login).mockRejectedValue(new ApiError(400, 'invalid_key_format'))
    const store = useSessionStore()
    expect(await store.login('short')).toBe(false)
    expect(store.error).toBe('请输入有效的 API Key')
  })

  it('login 映射 502 与网络异常为服务不可用', async () => {
    const store = useSessionStore()
    vi.mocked(login).mockRejectedValue(new ApiError(502, 'upstream_unavailable'))
    expect(await store.login('sk-x')).toBe(false)
    expect(store.error).toBe('服务暂时不可用，请稍后重试')
    vi.mocked(login).mockRejectedValue(new Error('network'))
    expect(await store.login('sk-y')).toBe(false)
    expect(store.error).toBe('服务暂时不可用，请稍后重试')
  })

  it('fetchSession 成功与失败', async () => {
    const store = useSessionStore()
    vi.mocked(getSession).mockResolvedValue({ authenticated: true, balance: null })
    await store.fetchSession()
    expect(store.authenticated).toBe(true)
    expect(store.balance).toBeNull()
    vi.mocked(getSession).mockRejectedValue(new Error('boom'))
    await store.fetchSession()
    expect(store.authenticated).toBe(false)
  })

  it('logout 清空会话并重置 chat store，即使接口失败', async () => {
    const store = useSessionStore()
    const chat = useChatStore()
    store.authenticated = true
    store.balance = [{ currency: 'CNY', total_balance: '1.00' }]
    chat.conversations = [{ id: 'c1', title: 't', created_at: '', updated_at: '' }]
    chat.conversationId = 'c1'
    chat.messages = [{ id: 'm1', role: 'user', content: 'hi', reasoning_content: null, meta: null, created_at: '' }]
    vi.mocked(logout).mockRejectedValue(new Error('offline'))
    await store.logout()
    expect(store.authenticated).toBe(false)
    expect(store.balance).toBeNull()
    expect(chat.conversations).toEqual([])
    expect(chat.conversationId).toBeNull()
    expect(chat.messages).toEqual([])
  })
})
