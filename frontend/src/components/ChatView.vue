<script setup lang="ts">
import { watch } from 'vue'
import { useRoute } from 'vue-router'
import Composer from './Composer.vue'
import ErrorBanner from './ErrorBanner.vue'
import MessageList from './MessageList.vue'
import { useChatStore } from '../stores/chat'
import { useSessionStore } from '../stores/session'

const chat = useChatStore()
const session = useSessionStore()
const route = useRoute()

watch(
  () => route.params.id,
  async (id) => {
    if (typeof id === 'string' && id) {
      await chat.loadMessages(id)
    } else {
      chat.clearConversation()
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <MessageList
      :messages="chat.messages"
      :streaming="chat.streaming"
      :live="chat.live"
      @regenerate="chat.regenerate()"
    />
    <ErrorBanner
      v-if="chat.error"
      :error="chat.error"
      @retry="chat.regenerate()"
      @change-key="session.logout()"
    />
    <Composer @send="chat.send" @stop="chat.stop()" />
  </div>
</template>
