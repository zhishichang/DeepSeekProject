import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import MessageItem from '../components/MessageItem.vue'
import { insertCitationMarkers } from '../lib/citations'
import type { Citation, Message, ToolEvent } from '../types'
import type { LiveState } from '../stores/chat'

const ann: Citation = { type: 'url_citation', url_citation: { url: 'https://a.com', title: 'A', start_index: 0, end_index: 2 } }

const assistantMsg = (over: Partial<Message> = {}): Message => ({
  id: 'a1',
  role: 'assistant',
  content: '**hi** [[cite:1]]',
  reasoning_content: '思考',
  meta: {
    model: 'deepseek-flash',
    thinking_enabled: true,
    web_search_enabled: true,
    finish_reason: 'stop',
    interrupted: false,
    annotations: [ann],
    server_tool_calls: [{ index: 0, calls: [{ index: 0, status: 'completed', sources: [{ url: 'https://a.com', title: 'A' }] }] }],
  },
  created_at: '',
  ...over,
})

function mountItem(props: Partial<{ message: Message; isLastAssistant: boolean; streaming: boolean; live: LiveState }> = {}) {
  return mount(MessageItem, {
    props: { message: assistantMsg(), isLastAssistant: false, streaming: false, ...props },
    global: { stubs: { MarkdownBody: { props: ['content'], template: '<div class="md">{{ content }}</div>' } } },
  })
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true })
})

describe('MessageItem', () => {
  it('用户消息只渲染文本、无操作按钮', () => {
    const wrapper = mountItem({ message: { id: 'u1', role: 'user', content: '你好', reasoning_content: null, meta: null, created_at: '' } })
    expect(wrapper.text()).toContain('你好')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('助手消息渲染思考、引用正文与来源', () => {
    const msg = assistantMsg()
    const wrapper = mountItem({ message: msg })
    expect(wrapper.text()).toContain('思考')
    const expected = insertCitationMarkers(msg.content, [ann], [{ url: 'https://a.com', title: 'A' }]).text
    expect(wrapper.find('.md').text()).toBe(expected)
    const link = wrapper.findAll('a').find((a) => a.text() === 'A')!
    expect(link.attributes('href')).toBe('https://a.com')
  })

  it('流式 live 覆盖内容并显示思考中与正在搜索', () => {
    const events: ToolEvent[] = [{ type: 'call_started', step: 0, call: 0, action: { type: 'search', queries: ['q'] } }]
    const wrapper = mountItem({
      message: assistantMsg({ content: '', reasoning_content: '' }),
      streaming: true,
      live: { id: 'a1', reasoning: '想', content: '部分', toolEvents: events, annotations: [], title: null },
    })
    expect(wrapper.text()).toContain('思考中…')
    expect(wrapper.find('.md').text()).toContain('部分')
    expect(wrapper.text()).toContain('正在搜索…')
  })

  it('中断标记显示已中断', () => {
    const wrapper = mountItem({ message: assistantMsg({ meta: { ...assistantMsg().meta!, interrupted: true } }) })
    expect(wrapper.text()).toContain('已中断')
  })

  it('复制写入剪贴板并切换文案', async () => {
    const wrapper = mountItem({ isLastAssistant: true })
    const copyBtn = wrapper.findAll('button').find((b) => b.text() === '复制')!
    await copyBtn.trigger('click')
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('**hi** [[cite:1]]')
    expect(wrapper.findAll('button').find((b) => b.text() === '已复制')).toBeTruthy()
  })

  it('重新生成仅在最后一条且非流式时出现', async () => {
    const last = mountItem({ isLastAssistant: true, streaming: false })
    const regen = last.findAll('button').find((b) => b.text() === '重新生成')!
    await regen.trigger('click')
    expect(last.emitted('regenerate')).toHaveLength(1)
    expect(mountItem({ isLastAssistant: false }).findAll('button').some((b) => b.text() === '重新生成')).toBe(false)
    expect(mountItem({ isLastAssistant: true, streaming: true }).findAll('button').some((b) => b.text() === '重新生成')).toBe(false)
  })
})
