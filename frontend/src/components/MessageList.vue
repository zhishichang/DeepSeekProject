<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { ArrowDown } from 'lucide-vue-next'
import MessageItem from './MessageItem.vue'
import type { LiveState } from '../stores/chat'
import type { Message } from '../types'

const props = defineProps<{
  messages: Message[]
  streaming: boolean
  live: LiveState | null
}>()
defineEmits<{ regenerate: [] }>()

const container = ref<HTMLElement | null>(null)
const atBottom = ref(true)

function onScroll() {
  const el = container.value
  if (!el) return
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 40
}

function scrollToBottom() {
  const el = container.value
  if (el) el.scrollTop = el.scrollHeight
  atBottom.value = true
}

watch(
  () => [props.messages.length, props.live?.content, props.live?.reasoning],
  () => {
    if (!atBottom.value) return
    nextTick(() => {
      const el = container.value
      if (el) el.scrollTop = el.scrollHeight
    })
  },
)
</script>

<template>
  <div class="relative flex min-h-0 flex-1 flex-col">
    <div ref="container" class="flex-1 overflow-y-auto" @scroll="onScroll">
      <div class="mx-auto max-w-3xl">
        <MessageItem
          v-for="(m, i) in messages"
          :key="m.id"
          :message="m"
          :is-last-assistant="m.role === 'assistant' && i === messages.length - 1"
          :streaming="streaming && m.id === live?.id"
          :live="m.id === live?.id ? (live ?? undefined) : undefined"
          @regenerate="$emit('regenerate')"
        />
      </div>
    </div>
    <button
      v-if="!atBottom"
      type="button"
      title="回到底部"
      class="absolute bottom-4 right-4 flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-600 shadow hover:bg-gray-50"
      @click="scrollToBottom"
    >
      <ArrowDown :size="18" />
    </button>
  </div>
</template>
