import type { SseEvent } from '../types'

export class SseHttpError extends Error {
  status: number
  detail: string
  conversationId?: string

  constructor(status: number, detail: string, conversationId?: string) {
    super(detail)
    this.status = status
    this.detail = detail
    this.conversationId = conversationId
    this.name = 'SseHttpError'
  }
}

export interface SseHandler {
  onEvent(e: SseEvent): void
  onError?(err: unknown): void
}

export async function streamSse(
  path: string,
  body: unknown,
  handler: SseHandler,
  signal?: AbortSignal,
): Promise<void> {
  try {
    const res = await fetch('/api' + path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    })
    if (!res.ok) {
      let detail = res.statusText
      let conversationId: string | undefined
      try {
        const json = await res.json()
        if (json?.detail != null) detail = json.detail
        conversationId = json?.conversation_id
      } catch {
        // keep statusText
      }
      handler.onError?.(new SseHttpError(res.status, detail, conversationId))
      return
    }

    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const emitLine = (line: string) => {
      if (!line.startsWith('data:')) return
      const payload = line.slice(5).trim()
      if (!payload) return
      handler.onEvent(JSON.parse(payload) as SseEvent)
    }

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        emitLine(buffer.slice(0, idx))
        buffer = buffer.slice(idx + 1)
      }
    }
    buffer += decoder.decode()
    if (buffer) {
      for (const line of buffer.split('\n')) emitLine(line)
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return
    handler.onError?.(err)
  }
}
