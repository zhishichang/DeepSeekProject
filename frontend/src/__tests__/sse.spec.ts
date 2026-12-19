import { afterEach, describe, expect, it, vi } from 'vitest'
import { SseHttpError, streamSse } from '../api/sse'
import type { SseEvent } from '../types'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('streamSse', () => {
  it('流式解析：跨 chunk 的中文与 done 事件', async () => {
    const enc = new TextEncoder()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(enc.encode('data: {"type":"reasoning_delta","text":"思'))
              c.enqueue(
                enc.encode(
                  '考"}\n\ndata: {"type":"done","finish_reason":"stop","interrupted":false,"annotations":[],"title":null,"message_id":"m1"}\n\n',
                ),
              )
              c.close()
            },
          }),
          { status: 200 },
        ),
      ),
    )
    const events: SseEvent[] = []
    await streamSse('/conversations/c1/messages', {}, { onEvent: (e) => events.push(e) })
    expect(events.length).toBe(2)
    expect(events[0]).toEqual({ type: 'reasoning_delta', text: '思考' })
    expect(events[1].type).toBe('done')
  })

  it('非 2xx：409 抛 SseHttpError 带 conversationId', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ detail: 'generation_in_progress', conversation_id: 'c1' }), {
          status: 409,
        }),
      ),
    )
    let received: unknown
    await streamSse('/conversations/c1/messages', {}, {
      onEvent: () => {},
      onError: (err) => {
        received = err
      },
    })
    expect(received).toBeInstanceOf(SseHttpError)
    const err = received as SseHttpError
    expect(err.status).toBe(409)
    expect(err.detail).toBe('generation_in_progress')
    expect(err.conversationId).toBe('c1')
  })

  it('abort：静默，不调 onError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('Aborted', 'AbortError')
      }),
    )
    const controller = new AbortController()
    controller.abort()
    const onError = vi.fn()
    await streamSse('/conversations/c1/messages', {}, { onEvent: () => {}, onError }, controller.signal)
    expect(onError).not.toHaveBeenCalled()
  })
})
