<script setup lang="ts">
import { ref } from 'vue'
import { Pencil, Plus, Trash2 } from 'lucide-vue-next'
import type { Balance, Conversation } from '../types'

defineProps<{
  conversations: Conversation[]
  activeId?: string | null
  balance: Balance[] | null
}>()

const emit = defineEmits<{
  new: []
  rename: [id: string, title: string]
  delete: [id: string]
  'change-key': []
}>()

const editingId = ref<string | null>(null)
const draft = ref('')

function startRename(c: Conversation) {
  editingId.value = c.id
  draft.value = c.title
}

function commitRename(id: string) {
  const title = draft.value.trim()
  editingId.value = null
  draft.value = ''
  if (title) emit('rename', id, title)
}

function cancelRename() {
  editingId.value = null
  draft.value = ''
}

function askDelete(id: string) {
  if (window.confirm('确定删除这个对话吗？')) emit('delete', id)
}
</script>

<template>
  <div class="flex h-full w-64 flex-col border-r border-gray-200 bg-gray-50">
    <div class="p-3">
      <button
        type="button"
        class="flex w-full items-center justify-center gap-1.5 rounded-xl border border-gray-300 bg-white py-2 text-sm font-medium text-gray-800 hover:bg-gray-100"
        @click="emit('new')"
      >
        <Plus :size="16" />
        新建对话
      </button>
    </div>

    <ul class="flex-1 space-y-0.5 overflow-y-auto px-2">
      <li
        v-for="c in conversations"
        :key="c.id"
        class="group flex items-center rounded-lg text-sm"
        :class="activeId === c.id ? 'bg-gray-200 font-medium text-gray-900' : 'text-gray-700 hover:bg-gray-100'"
      >
        <input
          v-if="editingId === c.id"
          v-model="draft"
          class="min-w-0 flex-1 rounded border border-blue-400 bg-white px-2 py-1.5 text-sm outline-none"
          autofocus
          @keyup.enter="commitRename(c.id)"
          @keyup.esc="cancelRename"
          @blur="commitRename(c.id)"
        />
        <template v-else>
          <router-link :to="`/c/${c.id}`" class="min-w-0 flex-1 truncate px-3 py-2">
            {{ c.title }}
          </router-link>
          <button
            type="button"
            class="p-1 text-gray-400 opacity-0 hover:text-gray-700 group-hover:opacity-100"
            title="重命名"
            @click="startRename(c)"
          >
            <Pencil :size="14" />
          </button>
          <button
            type="button"
            class="mr-1 p-1 text-gray-400 opacity-0 hover:text-red-600 group-hover:opacity-100"
            title="删除"
            @click="askDelete(c.id)"
          >
            <Trash2 :size="14" />
          </button>
        </template>
      </li>
      <li v-if="conversations.length === 0" class="px-3 py-2 text-xs text-gray-400">暂无对话</li>
    </ul>

    <div class="border-t border-gray-200 p-3 text-xs text-gray-600">
      <p v-if="balance?.[0]" class="mb-2">余额：{{ balance[0].currency }} {{ balance[0].total_balance }}</p>
      <button
        type="button"
        class="w-full rounded-lg py-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800"
        @click="emit('change-key')"
      >
        更换 API Key
      </button>
    </div>
  </div>
</template>
