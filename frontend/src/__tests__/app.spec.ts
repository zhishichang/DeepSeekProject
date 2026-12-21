import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import App from '../App.vue'
import { getSession, login, logout } from '../api/session'
import { listConversations } from '../api/conversations'
import { useChatStore } from '../stores/chat'
import { freshPinia, testRouter } from './helpers'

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

async function mountApp(initial = '/') {
  const pinia = freshPinia()
  const router = testRouter(initial)
  await router.isReady()
  const wrapper = mount(App, { global: { plugins: [pinia, router] } })
  await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(listConversations).mockResolvedValue([])
})

describe('App shell', () => {
  it('未认证显示 KeyGate', async () => {
    vi.mocked(getSession).mockResolvedValue({ authenticated: false, balance: null })
    const { wrapper } = await mountApp()
    expect(wrapper.text()).toContain('开始使用')
    expect(vi.mocked(getSession)).toHaveBeenCalledTimes(1)
  })

  it('会话探测中显示加载占位', async () => {
    let resolve!: (v: { authenticated: boolean; balance: null }) => void
    vi.mocked(getSession).mockReturnValue(new Promise((r) => { resolve = r }))
    const { wrapper } = await mountApp()
    expect(wrapper.text()).toContain('加载中…')
    resolve({ authenticated: false, balance: null })
    await flushPromises()
    expect(wrapper.text()).not.toContain('加载中…')
  })

  it('已认证显示侧边栏、余额与会话列表', async () => {
    vi.mocked(getSession).mockResolvedValue({ authenticated: true, balance: [{ currency: 'CNY', total_balance: '110.00' }] })
    vi.mocked(listConversations).mockResolvedValue([{ id: 'c1', title: '对话一', created_at: '', updated_at: '' }])
    const { wrapper } = await mountApp()
    expect(wrapper.text()).toContain('对话一')
    expect(wrapper.text()).toContain('余额：CNY 110.00')
    expect(wrapper.text()).toContain('新建对话')
    expect(vi.mocked(listConversations)).toHaveBeenCalled()
  })

  it('KeyGate 登录成功后回到 / 并加载会话', async () => {
    vi.mocked(getSession).mockResolvedValue({ authenticated: false, balance: null })
    let resolveLogin!: (v: { authenticated: boolean; balance: [] }) => void
    vi.mocked(login).mockReturnValue(new Promise((r) => { resolveLogin = r }))
    const { wrapper, router } = await mountApp('/c/old')
    await wrapper.find('input').setValue('sk-good-123456')
    await wrapper.find('button.w-full').trigger('click')
    resolveLogin({ authenticated: true, balance: [] })
    await flushPromises()
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/'))
    expect(wrapper.text()).toContain('新建对话')
  })

  it('新建对话清空当前会话并回到 /', async () => {
    vi.mocked(getSession).mockResolvedValue({ authenticated: true, balance: null })
    const { wrapper, router } = await mountApp('/c/c1')
    const chat = useChatStore()
    chat.conversationId = 'c1'
    chat.messages = [{ id: 'm1', role: 'user', content: 'hi', reasoning_content: null, meta: null, created_at: '' }]
    await wrapper.findAll('button').find((b) => b.text().includes('新建对话'))!.trigger('click')
    await flushPromises()
    expect(chat.conversationId).toBeNull()
    expect(chat.messages).toEqual([])
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('更换 API Key 退出并回到 KeyGate', async () => {
    vi.mocked(getSession).mockResolvedValue({ authenticated: true, balance: null })
    vi.mocked(logout).mockResolvedValue(undefined)
    const { wrapper } = await mountApp()
    await wrapper.findAll('button').find((b) => b.text().includes('更换 API Key'))!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('开始使用')
  })
})
