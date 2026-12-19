import { defineStore } from 'pinia'
import {
  createConversation as apiCreateConversation,
  deleteConversation as apiDeleteConversation,
  listConversations,
  renameConversation as apiRenameConversation,
} from '../api/conversations'
import type { Conversation, Message } from '../types'

export const useChatStore = defineStore('chat', {
  state: () => ({
    conversations: [] as Conversation[],
    conversationId: null as string | null,
    messages: [] as Message[],
  }),
  actions: {
    async loadConversations() {
      try {
        this.conversations = await listConversations()
      } catch {
        // 保留旧值
      }
    },
    async createConversation(): Promise<Conversation> {
      const c = await apiCreateConversation()
      this.conversations.unshift(c)
      return c
    },
    async renameConversation(id: string, title: string) {
      const updated = await apiRenameConversation(id, title)
      const item = this.conversations.find((c) => c.id === id)
      if (item) {
        item.title = updated.title
        item.updated_at = updated.updated_at
      }
    },
    async deleteConversation(id: string) {
      await apiDeleteConversation(id)
      this.conversations = this.conversations.filter((c) => c.id !== id)
      if (this.conversationId === id) this.clearConversation()
    },
    clearConversation() {
      this.conversationId = null
      this.messages = []
    },
  },
})
