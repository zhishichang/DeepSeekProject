<script setup lang="ts">
import { ref } from 'vue'
import { Eye, EyeOff } from 'lucide-vue-next'
import { useSessionStore } from '../stores/session'

const emit = defineEmits<{ done: [] }>()
const session = useSessionStore()
const key = ref('')
const show = ref(false)

async function submit() {
  if (session.loading || !key.value.trim()) return
  const ok = await session.login(key.value.trim())
  if (ok) emit('done')
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-gray-50 p-4">
    <div class="w-full max-w-md rounded-2xl bg-white p-8 shadow">
      <h1 class="mb-6 text-center text-2xl font-semibold text-gray-900">DeepSeek 聊天助手</h1>
      <div class="relative">
        <input
          v-model="key"
          :type="show ? 'text' : 'password'"
          placeholder="sk-..."
          autocomplete="off"
          class="w-full rounded-xl border border-gray-300 px-4 py-2.5 pr-11 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
          @keyup.enter="submit"
        />
        <button
          type="button"
          class="absolute inset-y-0 right-2 flex items-center px-2 text-gray-400 hover:text-gray-600"
          :title="show ? '隐藏' : '显示'"
          @click="show = !show"
        >
          <EyeOff v-if="show" :size="18" />
          <Eye v-else :size="18" />
        </button>
      </div>
      <p v-if="session.error" class="mt-2 text-sm text-red-600">{{ session.error }}</p>
      <button
        type="button"
        class="mt-4 w-full rounded-xl bg-blue-600 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="session.loading || !key.trim()"
        @click="submit"
      >
        {{ session.loading ? '验证中…' : '开始使用' }}
      </button>
      <p class="mt-4 text-xs leading-relaxed text-gray-500">
        仅用于代你调用 DeepSeek API，加密保存在服务器，可随时更换。
      </p>
      <a
        href="https://platform.deepseek.com/api_keys"
        target="_blank"
        rel="noopener"
        class="mt-2 inline-block text-xs text-blue-600 hover:underline"
      >
        获取 DeepSeek API Key
      </a>
    </div>
  </div>
</template>
