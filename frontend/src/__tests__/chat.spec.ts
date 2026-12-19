import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { extractSources } from '../lib/citations'
import { useChatStore } from '../stores/chat'
import type { ToolEvent } from '../types'

describe('chat store 处理真实嵌套 tool_event 形状', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('流式期间与 done 之后都能保留来源', () => {
    const chat = useChatStore()
    chat.handleEvent({ type: 'message_start', user_message_id: 'u1', assistant_message_id: 'a1' })
    chat.handleEvent({
      type: 'tool_event',
      event: {
        type: 'call_completed',
        step: 0,
        call: {
          index: 0,
          status: 'completed',
          sources: [{ url: 'https://a.com', title: 'A' }],
        },
      } as unknown as ToolEvent,
    })
    chat.handleEvent({ type: 'content_delta', text: '你好' })
    chat.handleEvent({
      type: 'done',
      finish_reason: 'stop',
      interrupted: false,
      annotations: [],
      title: null,
      message_id: 'a1',
    })

    expect(chat.live?.toolEvents[0].sources?.map((s) => s.url)).toEqual(['https://a.com'])
    const meta = chat.messages.find((m) => m.id === 'a1')?.meta
    expect(meta?.server_tool_calls?.length).toBeGreaterThan(0)
    expect(extractSources(meta?.server_tool_calls ?? [], []).map((s) => s.url)).toEqual(['https://a.com'])
  })
})
