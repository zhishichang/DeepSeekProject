import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { login } from '../api/session'
import { ApiError } from '../api/http'
import KeyGate from '../components/KeyGate.vue'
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

function mountGate() {
  freshPinia()
  return mount(KeyGate)
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('KeyGate', () => {
  it('提交时 trim Key、登录成功 emit done', async () => {
    vi.mocked(login).mockResolvedValue({ authenticated: true, balance: [] })
    const wrapper = mountGate()
    await wrapper.find('input').setValue('  sk-good-123456  ')
    await wrapper.find('button.w-full').trigger('click')
    await flushPromises()
    expect(vi.mocked(login)).toHaveBeenCalledWith('sk-good-123456')
    expect(wrapper.emitted('done')).toHaveLength(1)
  })

  it('登录中显示验证中并禁用按钮', async () => {
    let resolve!: (v: { authenticated: boolean; balance: null }) => void
    vi.mocked(login).mockReturnValue(new Promise((r) => { resolve = r }))
    const wrapper = mountGate()
    await wrapper.find('input').setValue('sk-good-123456')
    await wrapper.find('button.w-full').trigger('click')
    const btn = wrapper.find('button.w-full')
    expect(btn.text()).toBe('验证中…')
    expect(btn.attributes('disabled')).toBeDefined()
    resolve({ authenticated: true, balance: null })
    await flushPromises()
    expect(wrapper.emitted('done')).toHaveLength(1)
  })

  it('空 Key 不可提交', async () => {
    const wrapper = mountGate()
    expect(wrapper.find('button.w-full').attributes('disabled')).toBeDefined()
    await wrapper.find('input').setValue('   ')
    expect(wrapper.find('button.w-full').attributes('disabled')).toBeDefined()
    await wrapper.find('button.w-full').trigger('click')
    expect(vi.mocked(login)).not.toHaveBeenCalled()
  })

  it('登录失败显示错误且不 emit done', async () => {
    vi.mocked(login).mockRejectedValue(new ApiError(400, 'invalid_key'))
    const wrapper = mountGate()
    await wrapper.find('input').setValue('sk-bad-123456')
    await wrapper.find('button.w-full').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('API Key 无效，请检查后重试')
    expect(wrapper.emitted('done')).toBeUndefined()
  })

  it('Enter 提交', async () => {
    vi.mocked(login).mockResolvedValue({ authenticated: true, balance: [] })
    const wrapper = mountGate()
    await wrapper.find('input').setValue('sk-good-123456')
    await wrapper.find('input').trigger('keyup.enter')
    await flushPromises()
    expect(vi.mocked(login)).toHaveBeenCalledWith('sk-good-123456')
  })

  it('切换显示/隐藏密码', async () => {
    const wrapper = mountGate()
    expect(wrapper.find('input').attributes('type')).toBe('password')
    await wrapper.find('button[title="显示"]').trigger('click')
    expect(wrapper.find('input').attributes('type')).toBe('text')
    expect(wrapper.find('button[title="隐藏"]').exists()).toBe(true)
  })
})
