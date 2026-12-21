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

describe('streamSse 边界', () => {
  it('结尾无换行的缓冲行也会解析', async () => {
    const enc = new TextEncoder()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(enc.encode('data: {"type":"content_delta","text":"末"}'))
        c.close()
      },
    }), { status: 200 })))
    const events: SseEvent[] = []
    await streamSse('/x', {}, { onEvent: (e) => events.push(e) })
    expect(events).toEqual([{ type: 'content_delta', text: '末' }])
  })

  it('非法 JSON 行触发 onError', async () => {
    const enc = new TextEncoder()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(enc.encode('data: {bad\n\n'))
        c.close()
      },
    }), { status: 200 })))
    const onError = vi.fn()
    await streamSse('/x', {}, { onEvent: () => {}, onError })
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0][0]).toBeInstanceOf(SyntaxError)
  })

  it('非 2xx 纯文本响应保留 statusText', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500, statusText: 'Internal Server Error' })))
    let received: unknown
    await streamSse('/x', {}, { onEvent: () => {}, onError: (e) => { received = e } })
    expect(received).toBeInstanceOf(SseHttpError)
    const err = received as SseHttpError
    expect(err.status).toBe(500)
    expect(err.detail).toBe('Internal Server Error')
    expect(err.conversationId).toBeUndefined()
  })

  it('请求带 /api 前缀、SSE 请求头与同源凭证', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    await streamSse('/conversations/c1/messages', { a: 1 }, { onEvent: () => {} })
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/conversations/c1/messages')
    expect(init.credentials).toBe('same-origin')
    const headers = init.headers as Record<string, string>
    expect(headers.Accept).toBe('text/event-stream')
    expect(headers['Content-Type']).toBe('application/json')
  })
})
