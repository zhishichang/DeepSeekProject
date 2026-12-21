import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ChatView from '../components/ChatView.vue'
import { getMessages, regenerate, sendMessage } from '../api/conversations'
import { useChatStore } from '../stores/chat'
import { freshPinia, testRouter } from './helpers'
import type { Message } from '../types'

vi.mock('../api/session', () => ({ getSession: vi.fn(), login: vi.fn(), logout: vi.fn() }))
vi.mock('../api/conversations', () => ({
  listConversations: vi.fn().mockResolvedValue([]),
  createConversation: vi.fn(),
  renameConversation: vi.fn(),
  deleteConversation: vi.fn(),
  getMessages: vi.fn(),
  sendMessage: vi.fn(),
  regenerate: vi.fn(),
}))

const msg = (id: string, role: 'user' | 'assistant', content: string): Message => ({
  id, role, content, reasoning_content: null, meta: null, created_at: '',
})

async function mountView(initial = '/c/c1') {
  const pinia = freshPinia()
  const router = testRouter(initial)
  await router.isReady()
  const wrapper = mount(ChatView, {
    global: { plugins: [pinia, router], stubs: { MarkdownBody: { props: ['content'], template: '<div class="md">{{ content }}</div>' } } },
  })
  await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getMessages).mockResolvedValue([])
})

describe('ChatView', () => {
  it('按路由 id 加载并渲染消息', async () => {
    vi.mocked(getMessages).mockResolvedValue([msg('u1', 'user', '你好'), msg('a1', 'assistant', '回答')])
    const { wrapper } = await mountView('/c/c1')
    expect(vi.mocked(getMessages)).toHaveBeenCalledWith('c1')
    expect(wrapper.text()).toContain('你好')
    expect(wrapper.text()).toContain('回答')
  })

  it('路由切换加载另一会话', async () => {
    vi.mocked(getMessages).mockResolvedValue([msg('u1', 'user', '第一会话')])
    const { wrapper, router } = await mountView('/c/c1')
    expect(wrapper.text()).toContain('第一会话')
    vi.mocked(getMessages).mockResolvedValue([msg('u2', 'user', '第二会话')])
    await router.push('/c/c2')
    await flushPromises()
    expect(vi.mocked(getMessages)).toHaveBeenLastCalledWith('c2')
    expect(wrapper.text()).toContain('第二会话')
  })

  it('流式期间切换路由不覆盖消息', async () => {
    const { router } = await mountView('/c/c1')
    const chat = useChatStore()
    chat.streaming = true
    vi.mocked(getMessages).mockClear()
    await router.push('/c/c2')
    await flushPromises()
    expect(vi.mocked(getMessages)).not.toHaveBeenCalled()
    chat.streaming = false
  })

  it('错误横幅重试调用 regenerate 接口', async () => {
    vi.mocked(getMessages).mockResolvedValue([msg('u1', 'user', 'q'), msg('a1', 'assistant', 'a')])
    vi.mocked(regenerate).mockImplementation(async (_id, _body, handler) => {
      handler.onEvent({ type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a2' })
      handler.onEvent({ type: 'done', finish_reason: 'stop', interrupted: false, annotations: [], title: null, message_id: 'a2' })
    })
    const { wrapper } = await mountView('/c/c1')
    const chat = useChatStore()
    chat.error = { code: 'rate_limited', message: '请求过于频繁，请稍后再试', retryable: true }
    await flushPromises()
    expect(wrapper.text()).toContain('请求过于频繁，请稍后再试')
    await wrapper.findAll('button').find((b) => b.text() === '重试')!.trigger('click')
    await flushPromises()
    expect(vi.mocked(regenerate)).toHaveBeenCalledWith('c1', { model: 'deepseek-flash', thinking: false, web_search: false }, expect.anything(), expect.anything())
  })

  it('发送消息走 send 接口且参数正确', async () => {
    vi.mocked(sendMessage).mockImplementation(async (_id, _body, handler) => {
      handler.onEvent({ type: 'message_start', user_message_id: 'u9', assistant_message_id: 'a9' })
      handler.onEvent({ type: 'content_delta', text: '好' })
      handler.onEvent({ type: 'done', finish_reason: 'stop', interrupted: false, annotations: [], title: null, message_id: 'a9' })
    })
    const { wrapper } = await mountView('/c/c1')
    const chat = useChatStore()
    chat.setSettings({ thinking: true, webSearch: true })
    await wrapper.find('textarea').setValue('你好')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(vi.mocked(sendMessage)).toHaveBeenCalledWith(
      'c1',
      { content: '你好', model: 'deepseek-flash', thinking: true, web_search: true },
      expect.anything(),
      expect.anything(),
    )
    expect(wrapper.text()).toContain('好')
  })
})
