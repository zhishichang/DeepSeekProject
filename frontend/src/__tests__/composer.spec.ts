import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import Composer from '../components/Composer.vue'
import { useChatStore } from '../stores/chat'
import { freshPinia } from './helpers'

function mountComposer() {
  freshPinia()
  return mount(Composer)
}

beforeEach(() => {
  localStorage.clear()
})

describe('Composer', () => {
  it('点击发送 emit 原文并清空输入', async () => {
    const wrapper = mountComposer()
    await wrapper.find('textarea').setValue('你好')
    await wrapper.find('button[title="发送"]').trigger('click')
    expect(wrapper.emitted('send')).toEqual([['你好']])
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe('')
  })

  it('Enter 发送，Shift+Enter 不发送', async () => {
    const wrapper = mountComposer()
    await wrapper.find('textarea').setValue('你好')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter', shiftKey: true })
    expect(wrapper.emitted('send')).toBeUndefined()
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('send')).toEqual([['你好']])
  })

  it('输入法组合期间 Enter 不发送', async () => {
    const wrapper = mountComposer()
    await wrapper.find('textarea').setValue('你好')
    wrapper.find('textarea').element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('空白内容不可发送', async () => {
    const wrapper = mountComposer()
    await wrapper.find('textarea').setValue('   ')
    expect(wrapper.find('button[title="发送"]').attributes('disabled')).toBeDefined()
    await wrapper.find('button[title="发送"]').trigger('click')
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('32768 码点允许（emoji）', async () => {
    const wrapper = mountComposer()
    await wrapper.find('textarea').setValue('😀'.repeat(32768))
    expect(wrapper.text()).not.toContain('消息不能超过 32768 个字符')
    expect(wrapper.find('button[title="发送"]').attributes('disabled')).toBeUndefined()
    await wrapper.find('button[title="发送"]').trigger('click')
    const sent = wrapper.emitted('send') as string[][]
    expect(Array.from(sent[0][0]).length).toBe(32768)
  })

  it('32769 码点禁止（emoji）', async () => {
    const wrapper = mountComposer()
    await wrapper.find('textarea').setValue('😀'.repeat(32769))
    expect(wrapper.text()).toContain('消息不能超过 32768 个字符')
    expect(wrapper.find('button[title="发送"]').attributes('disabled')).toBeDefined()
    await wrapper.find('button[title="发送"]').trigger('click')
    expect(wrapper.emitted('send')).toBeUndefined()
  })

  it('流式时显示停止按钮并 emit stop', async () => {
    const wrapper = mountComposer()
    useChatStore().streaming = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('button[title="发送"]').exists()).toBe(false)
    const stop = wrapper.find('button[title="停止生成"]')
    expect(stop.exists()).toBe(true)
    await stop.trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
  })

  it('切换 v4-pro 自动关闭并禁用联网', async () => {
    const wrapper = mountComposer()
    const chat = useChatStore()
    const webBtn = () => wrapper.findAll('button').find((b) => b.text() === '联网搜索')!
    await webBtn().trigger('click')
    expect(chat.settings.webSearch).toBe(true)
    await wrapper.find('select').setValue('deepseek-v4-pro')
    expect(chat.settings.model).toBe('deepseek-v4-pro')
    expect(chat.settings.webSearch).toBe(false)
    expect(webBtn().attributes('disabled')).toBeDefined()
    expect(webBtn().attributes('title')).toBe('联网搜索仅支持 deepseek-flash')
    await wrapper.find('select').setValue('deepseek-flash')
    expect(chat.settings.webSearch).toBe(false)
  })

  it('深度思考开关写回 store 与 localStorage，不存 Key', async () => {
    const wrapper = mountComposer()
    const chat = useChatStore()
    const thinkBtn = wrapper.findAll('button').find((b) => b.text() === '深度思考')!
    await thinkBtn.trigger('click')
    expect(chat.settings.thinking).toBe(true)
    const saved = localStorage.getItem('dschat:settings')
    expect(JSON.parse(saved!)).toEqual({ model: 'deepseek-flash', thinking: true, webSearch: false })
    expect(saved).not.toContain('sk-')
  })
})
