<script setup lang="ts">
import { ref, watch } from 'vue'
import { Brain, ChevronDown, ChevronRight } from 'lucide-vue-next'

const props = defineProps<{ text: string; streaming: boolean }>()
const expanded = ref(props.streaming)

watch(
  () => props.streaming,
  (v, old) => {
    if (old && !v) expanded.value = false
  },
)
</script>

<template>
  <div class="mb-2 rounded-xl border border-gray-200 bg-gray-50">
    <button
      type="button"
      class="flex w-full items-center gap-1.5 px-3 py-2 text-xs text-gray-600"
      @click="expanded = !expanded"
    >
      <Brain :size="14" />
      <span>{{ streaming ? '思考中…' : '已深度思考' }}</span>
      <ChevronDown v-if="expanded" :size="14" class="ml-auto" />
      <ChevronRight v-else :size="14" class="ml-auto" />
    </button>
    <div v-show="expanded" class="whitespace-pre-wrap px-3 pb-2 text-sm text-gray-500">{{ text }}</div>
  </div>
</template>
