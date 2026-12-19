import { defineStore } from 'pinia'
import { getSession, login as apiLogin, logout as apiLogout } from '../api/session'
import { ApiError } from '../api/http'
import type { Balance } from '../types'
import { useChatStore } from './chat'

export const useSessionStore = defineStore('session', {
  state: () => ({
    authenticated: null as boolean | null,
    balance: null as Balance[] | null,
    error: null as string | null,
    loading: false,
  }),
  actions: {
    async fetchSession() {
      try {
        const s = await getSession()
        this.authenticated = s.authenticated
        this.balance = s.balance
      } catch {
        this.authenticated = false
      }
    },
    async login(apiKey: string): Promise<boolean> {
      this.error = null
      this.loading = true
      try {
        const s = await apiLogin(apiKey)
        this.authenticated = s.authenticated
        this.balance = s.balance
        return true
      } catch (e) {
        if (e instanceof ApiError) {
          if (e.status === 400 && e.detail === 'invalid_key') {
            this.error = 'API Key 无效，请检查后重试'
          } else if (e.detail === 'invalid_key_format') {
            this.error = '请输入有效的 API Key'
          } else {
            this.error = '服务暂时不可用，请稍后重试'
          }
        } else {
          this.error = '服务暂时不可用，请稍后重试'
        }
        return false
      } finally {
        this.loading = false
      }
    },
    async logout() {
      await apiLogout().catch(() => {})
      this.authenticated = false
      this.balance = null
      useChatStore().conversations = []
    },
  },
})
