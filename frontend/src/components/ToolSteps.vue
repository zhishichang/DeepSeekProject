<script setup lang="ts">
import { computed } from 'vue'
import { flattenToolEvent, sourceCounts } from '../lib/citations'
import type { SourceItem, ToolEvent } from '../types'

const props = defineProps<{
  events: ToolEvent[]
  sources: SourceItem[]
  streaming: boolean
}>()

const flatEvents = computed(() =>
  props.events.map((e) => flattenToolEvent(e)).filter((e): e is ToolEvent => e !== null),
)
const counts = computed(() => sourceCounts(flatEvents.value))

function isRealSearchOrRead(ev: ToolEvent): boolean {
  return ev.action?.type === 'search' || ev.action?.type === 'read_link' || ev.action?.type === 'open_page'
}

const pending = computed<ToolEvent | null>(() => {
  const events = flatEvents.value
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]
    if (ev.type !== 'call_started' || !isRealSearchOrRead(ev)) continue
    const completed = events
      .slice(i + 1)
      .some(
        (e) =>
          e.type === 'call_completed' && e.step === ev.step && (ev.call === undefined || e.call === ev.call),
      )
    if (!completed) return ev
  }
  return null
})

const activeLabel = computed(() => {
  const p = pending.value
  if (!p) return null
  return p.action?.type === 'read_link' || p.action?.type === 'open_page' ? '正在阅读…' : '正在搜索…'
})

const activeDetail = computed(() => {
  const a = pending.value?.action
  if (!a) return null
  if (a.queries?.length) return a.queries[0]
  if (a.url) {
    try {
      return new URL(a.url).hostname
    } catch {
      return a.url
    }
  }
  return null
})
</script>

<template>
  <div v-if="events.length || sources.length" class="my-2 space-y-2 text-sm">
    <div class="flex items-center gap-1.5 text-xs text-gray-500">
      <template v-if="streaming && activeLabel">
        <span class="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
        <span>{{ activeLabel }}</span>
        <span v-if="activeDetail" class="truncate text-gray-400">{{ activeDetail }}</span>
      </template>
      <span v-else-if="counts.searches || counts.pages">
        已搜索 {{ counts.searches }} 次 · 已读取 {{ counts.pages }} 个网页
      </span>
    </div>
    <ul v-if="sources.length" class="grid gap-1.5 sm:grid-cols-2">
      <li
        v-for="(s, i) in sources"
        :key="s.url"
        :id="'src-' + (i + 1)"
        class="rounded-lg border p-2 text-xs"
      >
        <a
          :href="s.url"
          target="_blank"
          rel="noopener noreferrer"
          class="line-clamp-1 font-medium text-blue-700 hover:underline"
        >
          {{ s.title || s.url }}
        </a>
        <span v-if="s.site_name" class="block text-gray-400">{{ s.site_name }}</span>
        <p v-if="s.snippet" class="line-clamp-2 text-gray-500">{{ s.snippet }}</p>
      </li>
    </ul>
  </div>
</template>
