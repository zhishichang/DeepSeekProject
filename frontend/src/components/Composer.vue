<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUp, Square } from 'lucide-vue-next'
import { useChatStore } from '../stores/chat'
import type { ModelId } from '../types'

const emit = defineEmits<{ send: [content: string]; stop: [] }>()
const chat = useChatStore()
const text = ref('')
const ta = ref<HTMLTextAreaElement | null>(null)

const overLimit = computed(() => Array.from(text.value).length > 32768)
const canSend = computed(() => !chat.streaming && text.value.trim() !== '' && !overLimit.value)

const activeCls = 'rounded-full border border-blue-300 bg-blue-50 px-2.5 py-1 text-xs text-blue-700'
const defaultCls = 'rounded-full border border-gray-300 bg-white px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50'

function autoGrow() {
  const el = ta.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, 200) + 'px'
}

function submit() {
  if (chat.streaming || overLimit.value || !text.value.trim()) return
  const content = text.value
  emit('send', content)
  text.value = ''
  if (ta.value) ta.value.style.height = 'auto'
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    submit()
  }
}

function onModelChange(e: Event) {
  const model = (e.target as HTMLSelectElement).value as ModelId
  chat.setSettings({
    model,
    webSearch: model === 'deepseek-v4-pro' ? false : chat.settings.webSearch,
  })
}
</script>

<template>
  <div class="border-t border-gray-200 bg-white p-3">
    <div class="mx-auto max-w-3xl">
      <div class="rounded-2xl border border-gray-300 p-2 focus-within:border-blue-400">
        <textarea
          ref="ta"
          v-model="text"
          rows="1"
          placeholder="给 DeepSeek 发送消息"
          class="w-full resize-none bg-transparent px-2 py-1.5 text-sm outline-none"
          @input="autoGrow"
          @keydown="onKeydown"
        />
        <div class="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            :class="chat.settings.thinking ? activeCls : defaultCls"
            @click="chat.setSettings({ thinking: !chat.settings.thinking })"
          >
            深度思考
          </button>
          <button
            type="button"
            :class="chat.settings.webSearch ? activeCls : defaultCls"
            :disabled="chat.settings.model === 'deepseek-v4-pro'"
            :title="chat.settings.model === 'deepseek-v4-pro' ? '联网搜索仅支持 deepseek-flash' : ''"
            class="disabled:cursor-not-allowed disabled:opacity-40"
            @click="chat.setSettings({ webSearch: !chat.settings.webSearch })"
          >
            联网搜索
          </button>
          <select
            class="ml-auto rounded-md border border-gray-300 bg-white px-1.5 py-1 text-xs text-gray-700"
            :value="chat.settings.model"
            @change="onModelChange"
          >
            <option value="deepseek-flash">DeepSeek-V4.1-Flash</option>
            <option value="deepseek-v4-pro">DeepSeek-V4-Pro</option>
          </select>
          <button
            v-if="chat.streaming"
            type="button"
            title="停止生成"
            class="rounded-full bg-gray-900 p-1.5 text-white hover:bg-gray-700"
            @click="emit('stop')"
          >
            <Square :size="14" />
          </button>
          <button
            v-else
            type="button"
            title="发送"
            class="rounded-full bg-blue-600 p-1.5 text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!canSend"
            @click="submit"
          >
            <ArrowUp :size="16" />
          </button>
        </div>
      </div>
      <p v-if="overLimit" class="mt-1 text-xs text-red-600">消息不能超过 32768 个字符</p>
    </div>
  </div>
</template>
