import { api } from './http'
import type { SessionInfo } from '../types'

export function getSession(): Promise<SessionInfo> {
  return api<SessionInfo>('/session')
}

export function login(apiKey: string): Promise<SessionInfo> {
  return api<SessionInfo>('/session', { method: 'POST', body: JSON.stringify({ api_key: apiKey }) })
}

export function logout(): Promise<void> {
  return api<void>('/session', { method: 'DELETE' })
}
