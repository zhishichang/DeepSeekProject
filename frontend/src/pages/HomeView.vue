<script setup lang="ts">
import { onMounted } from 'vue'
import Composer from '../components/Composer.vue'
import { useChatStore } from '../stores/chat'

const chat = useChatStore()
onMounted(() => chat.clearConversation())
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 class="text-2xl font-semibold text-gray-900">有什么可以帮您？</h1>
    </div>
    <Composer @send="chat.send" @stop="chat.stop()" />
  </div>
</template>
