<script setup lang="ts">
import { computed, ref } from 'vue'
import MarkdownBody from './MarkdownBody.vue'
import ReasoningBlock from './ReasoningBlock.vue'
import ToolSteps from './ToolSteps.vue'
import { eventsFromServerToolCalls, extractSources, insertCitationMarkers } from '../lib/citations'
import type { LiveState } from '../stores/chat'
import type { Message } from '../types'

const props = defineProps<{
  message: Message
  isLastAssistant: boolean
  streaming: boolean
  live?: LiveState
}>()
const emit = defineEmits<{ regenerate: []; copy: [] }>()

const copied = ref(false)

const reasoningText = computed(() =>
  props.live ? props.live.reasoning : (props.message.reasoning_content ?? ''),
)
const contentText = computed(() => (props.live ? props.live.content : props.message.content))

const sources = computed(() =>
  extractSources(props.message.meta?.server_tool_calls ?? [], props.live?.toolEvents ?? []),
)
const events = computed(
  () => props.live?.toolEvents ?? eventsFromServerToolCalls(props.message.meta?.server_tool_calls ?? []),
)
const rendered = computed(() =>
  insertCitationMarkers(
    contentText.value,
    (props.live ? props.live.annotations : props.message.meta?.annotations) ?? [],
    sources.value,
  ),
)

async function copy() {
  try {
    await navigator.clipboard.writeText(contentText.value)
  } catch {
    // ignore clipboard errors
  }
  copied.value = true
  emit('copy')
  setTimeout(() => {
    copied.value = false
  }, 2000)
}
</script>

<template>
  <div class="group px-4 py-3">
    <div
      v-if="message.role === 'user'"
      class="ml-auto max-w-[80%] rounded-2xl bg-blue-50 px-4 py-2 whitespace-pre-wrap text-sm"
    >
      {{ message.content }}
    </div>
    <div v-else class="min-w-0">
      <ReasoningBlock v-if="reasoningText" :text="reasoningText" :streaming="streaming" />
      <ToolSteps v-if="events.length || sources.length" :events="events" :sources="sources" :streaming="streaming" />
      <MarkdownBody v-if="rendered.text" :content="rendered.text" />
      <span
        v-if="message.meta?.interrupted"
        class="mt-2 inline-block rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-500"
      >
        已中断
      </span>
      <div class="mt-2 flex gap-1.5 opacity-100 md:opacity-0 md:group-hover:opacity-100">
        <button
          type="button"
          class="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100"
          @click="copy"
        >
          {{ copied ? '已复制' : '复制' }}
        </button>
        <button
          v-if="isLastAssistant && !streaming"
          type="button"
          class="rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100"
          @click="emit('regenerate')"
        >
          重新生成
        </button>
      </div>
    </div>
  </div>
</template>
