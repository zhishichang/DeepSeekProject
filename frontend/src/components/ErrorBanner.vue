<script setup lang="ts">
import type { ChatError } from '../stores/chat'

defineProps<{ error: ChatError }>()
defineEmits<{ retry: []; 'change-key': [] }>()
</script>

<template>
  <div
    class="mx-3 mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
  >
    <span class="min-w-0 flex-1">{{ error.message }}</span>
    <button
      v-if="error.retryable"
      type="button"
      class="rounded border border-red-300 px-2 py-0.5 text-xs hover:bg-red-100"
      @click="$emit('retry')"
    >
      重试
    </button>
    <button
      v-if="error.code === 'invalid_key'"
      type="button"
      class="rounded border border-red-300 px-2 py-0.5 text-xs hover:bg-red-100"
      @click="$emit('change-key')"
    >
      重新填写 Key
    </button>
    <a
      v-if="error.code === 'insufficient_balance'"
      :href="error.topUpUrl"
      target="_blank"
      rel="noopener"
      class="underline"
    >
      去充值
    </a>
  </div>
</template>
