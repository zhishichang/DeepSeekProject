import { api } from './http'
import { streamSse, type SseHandler } from './sse'
import type { Conversation, Message, ModelId } from '../types'

export function listConversations(): Promise<Conversation[]> {
  return api<{ items: Conversation[] }>('/conversations').then((r) => r.items)
}

export function createConversation(): Promise<Conversation> {
  return api<Conversation>('/conversations', { method: 'POST' })
}

export function renameConversation(id: string, title: string): Promise<Conversation> {
  return api<Conversation>(`/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) })
}

export function deleteConversation(id: string): Promise<void> {
  return api<void>(`/conversations/${id}`, { method: 'DELETE' })
}

export function getMessages(id: string): Promise<Message[]> {
  return api<{ items: Message[] }>(`/conversations/${id}/messages`).then((r) => r.items)
}

export interface SendBody {
  content: string
  model: ModelId
  thinking: boolean
  web_search: boolean
}

export function sendMessage(
  id: string,
  body: SendBody,
  handler: SseHandler,
  signal?: AbortSignal,
): Promise<void> {
  return streamSse(`/conversations/${id}/messages`, body, handler, signal)
}

export interface RegenerateBody {
  model: ModelId
  thinking: boolean
  web_search: boolean
}

export function regenerate(
  id: string,
  body: RegenerateBody,
  handler: SseHandler,
  signal?: AbortSignal,
): Promise<void> {
  return streamSse(`/conversations/${id}/messages`, { ...body, regenerate: true }, handler, signal)
}
