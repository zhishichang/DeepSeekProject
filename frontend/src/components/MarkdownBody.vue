<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import renderMathInElement from 'katex/contrib/auto-render'
import { renderMarkdown } from '../lib/markdown'

const props = defineProps<{ content: string }>()
const el = ref<HTMLElement | null>(null)

watch(
  [() => props.content, el],
  async () => {
    await nextTick()
    if (!el.value) return
    renderMathInElement(el.value, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '\\[', right: '\\]', display: true },
        { left: '$', right: '$', display: false },
        { left: '\\(', right: '\\)', display: false },
      ],
      throwOnError: false,
    })
  },
  { immediate: true },
)
</script>

<template>
  <div ref="el" class="markdown-body prose prose-sm max-w-none" v-html="renderMarkdown(props.content)" />
</template>
