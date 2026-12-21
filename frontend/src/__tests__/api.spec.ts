import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../api/http'
import { getSession, login, logout } from '../api/session'
import {
  createConversation,
  deleteConversation,
  getMessages,
  listConversations,
  regenerate,
  renameConversation,
  sendMessage,
} from '../api/conversations'

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function lastCall() {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [string, RequestInit]
  return { url, init }
}

describe('api()', () => {
  it('成功解析 JSON 并带默认请求头与同源凭证', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items: [1] }), { status: 200 }))
    expect(await api('/conversations')).toEqual({ items: [1] })
    const { url, init } = lastCall()
    expect(url).toBe('/api/conversations')
    expect(init.credentials).toBe('same-origin')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  it('204 返回 undefined', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await api('/x')).toBeUndefined()
  })

  it('非 2xx 抛 ApiError 并取 detail；非 JSON 取 statusText', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ detail: 'not_found' }), { status: 400 }))
    await expect(api('/x')).rejects.toMatchObject({ status: 400, detail: 'not_found' })
    fetchMock.mockResolvedValue(new Response('oops', { status: 400, statusText: 'Bad Request' }))
    try {
      await api('/x')
      throw new Error('should throw')
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError)
      expect((e as ApiError).status).toBe(400)
      expect((e as ApiError).detail).toBe('Bad Request')
    }
  })
})

describe('session API', () => {
  it('login / getSession / logout 契约', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ authenticated: true, balance: null }), { status: 200 }))
    await login('k')
    let { url, init } = lastCall()
    expect([url, init.method, init.body]).toEqual(['/api/session', 'POST', JSON.stringify({ api_key: 'k' })])

    await getSession()
    ;({ url, init } = lastCall())
    expect(url).toBe('/api/session')
    expect(init.method).toBeUndefined()

    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }))
    expect(await logout()).toBeUndefined()
    ;({ url, init } = lastCall())
    expect([url, init.method]).toEqual(['/api/session', 'DELETE'])
  })
})

describe('conversations API', () => {
  it('列表与消息解包 items', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 'c1' }] }), { status: 200 }))
    expect(await listConversations()).toEqual([{ id: 'c1' }])
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ items: [{ id: 'm1' }] }), { status: 200 }))
    expect(await getMessages('c1')).toEqual([{ id: 'm1' }])
    expect(lastCall().url).toBe('/api/conversations/c1/messages')
  })

  it('创建、重命名、删除契约', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'c1', title: '新对话' }), { status: 201 }))
    await createConversation()
    let { url, init } = lastCall()
    expect([url, init.method]).toEqual(['/api/conversations', 'POST'])

    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: 'c1', title: 't' }), { status: 200 }))
    await renameConversation('c1', 't')
    ;({ url, init } = lastCall())
    expect([url, init.method, init.body]).toEqual(['/api/conversations/c1', 'PATCH', JSON.stringify({ title: 't' })])

    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    await deleteConversation('c1')
    ;({ url, init } = lastCall())
    expect([url, init.method]).toEqual(['/api/conversations/c1', 'DELETE'])
  })

  it('sendMessage 与 regenerate 请求体与 signal', async () => {
    fetchMock.mockImplementation(async () => new Response('', { status: 200 }))
    const controller = new AbortController()
    const handler = { onEvent: () => {} }
    const body = { content: 'hi', model: 'deepseek-flash' as const, thinking: true, web_search: false }
    await sendMessage('c1', body, handler, controller.signal)
    let { url, init } = lastCall()
    expect(url).toBe('/api/conversations/c1/messages')
    expect(init.method).toBe('POST')
    expect(init.signal).toBe(controller.signal)
    expect(JSON.parse(init.body as string)).toEqual(body)

    await regenerate('c1', { model: 'deepseek-v4-pro', thinking: false, web_search: false }, handler, controller.signal)
    ;({ url, init } = lastCall())
    expect(url).toBe('/api/conversations/c1/messages')
    expect(JSON.parse(init.body as string)).toEqual({ model: 'deepseek-v4-pro', thinking: false, web_search: false, regenerate: true })
  })
})
