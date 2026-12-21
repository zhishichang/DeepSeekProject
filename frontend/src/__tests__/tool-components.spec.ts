import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ReasoningBlock from '../components/ReasoningBlock.vue'
import ToolSteps from '../components/ToolSteps.vue'
import MarkdownBody from '../components/MarkdownBody.vue'
import MessageList from '../components/MessageList.vue'
import MessageItem from '../components/MessageItem.vue'
import type { Message, ToolEvent } from '../types'

const msg = (id: string, role: 'user' | 'assistant', content: string): Message => ({
  id, role, content, reasoning_content: null, meta: null, created_at: '',
})

describe('ReasoningBlock', () => {
  it('流式展开显示思考中，结束后折叠为已深度思考', async () => {
    const wrapper = mount(ReasoningBlock, { props: { text: '想一想', streaming: true } })
    expect(wrapper.text()).toContain('思考中…')
    const body = () => wrapper.find('div.whitespace-pre-wrap')
    expect(body().isVisible()).toBe(true)
    await wrapper.setProps({ streaming: false })
    expect(wrapper.text()).toContain('已深度思考')
    expect(body().attributes('style')).toContain('display: none')
    await wrapper.find('button').trigger('click')
    expect(body().attributes('style') ?? '').not.toContain('display: none')
  })
})

describe('ToolSteps', () => {
  it('统计搜索与读取次数并渲染来源卡片', () => {
    const events = [
      { type: 'call_completed', step: 0, call: { index: 0, status: 'completed', sources: [{ url: 'https://a.com', title: 'A' }] } },
      { type: 'call_completed', step: 1, call: { index: 0, page: { url: 'https://b.com', title: 'B' } } },
    ] as unknown as ToolEvent[]
    const wrapper = mount(ToolSteps, { props: { events, sources: [{ url: 'https://a.com', title: 'A' }, { url: 'https://b.com', title: 'B' }], streaming: false } })
    expect(wrapper.text()).toContain('已搜索 1 次 · 已读取 1 个网页')
    const links = wrapper.findAll('a')
    expect(links.map((a) => a.attributes('href'))).toEqual(['https://a.com', 'https://b.com'])
    expect(wrapper.find('#src-1').exists()).toBe(true)
    expect(wrapper.find('#src-2').exists()).toBe(true)
  })

  it('流式未完成的搜索显示正在搜索与查询词', () => {
    const started = [{ type: 'call_started', step: 0, call: { index: 0, action: { type: 'search', queries: ['北京 天气'] } } }] as unknown as ToolEvent[]
    const wrapper = mount(ToolSteps, { props: { events: started, sources: [], streaming: true } })
    expect(wrapper.text()).toContain('正在搜索…')
    expect(wrapper.text()).toContain('北京 天气')
  })

  it('流式未完成的阅读显示正在阅读与域名', () => {
    const started = [{ type: 'call_started', step: 0, call: { index: 0, action: { type: 'read_link', url: 'https://example.com/a' } } }] as unknown as ToolEvent[]
    const wrapper = mount(ToolSteps, { props: { events: started, sources: [], streaming: true } })
    expect(wrapper.text()).toContain('正在阅读…')
    expect(wrapper.text()).toContain('example.com')
  })

  it('无事件无来源不渲染', () => {
    const wrapper = mount(ToolSteps, { props: { events: [], sources: [], streaming: false } })
    expect(wrapper.find('div').exists()).toBe(false)
  })
})

describe('MarkdownBody', () => {
  it('渲染 Markdown 并自动渲染 KaTeX 公式', async () => {
    const wrapper = mount(MarkdownBody, { props: { content: '**hi** $x^2$' } })
    await flushPromises()
    await nextTick()
    expect(wrapper.find('strong').text()).toBe('hi')
    expect(wrapper.find('.katex').exists()).toBe(true)
  })
})

describe('MessageList', () => {
  it('渲染消息并只给匹配 id 的消息传 live，冒泡 regenerate', async () => {
    const messages = [msg('u1', 'user', '问题'), msg('a1', 'assistant', '回答'), msg('a2', 'assistant', '再答')]
    const live = { id: 'a1', reasoning: '', content: '流式中', toolEvents: [], annotations: [], title: null }
    const wrapper = mount(MessageList, {
      props: { messages, streaming: true, live },
      global: { stubs: { MarkdownBody: true } },
    })
    const items = wrapper.findAllComponents(MessageItem)
    expect(items).toHaveLength(3)
    expect(items[1].props('live')).toEqual(live)
    expect(items[0].props('live')).toBeUndefined()
    expect(items[2].props('live')).toBeUndefined()
    expect(items[1].props('streaming')).toBe(true)
    await items[2].vm.$emit('regenerate')
    expect(wrapper.emitted('regenerate')).toHaveLength(1)
  })

  it('离开底部时显示回到底部按钮', async () => {
    const wrapper = mount(MessageList, { props: { messages: [], streaming: false, live: null } })
    const container = wrapper.find('.overflow-y-auto').element as HTMLElement
    Object.defineProperty(container, 'scrollHeight', { value: 100, configurable: true })
    Object.defineProperty(container, 'clientHeight', { value: 10, configurable: true })
    container.scrollTop = 0
    await wrapper.find('.overflow-y-auto').trigger('scroll')
    const btn = wrapper.find('button[title="回到底部"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    expect(wrapper.find('button[title="回到底部"]').exists()).toBe(false)
  })
})
