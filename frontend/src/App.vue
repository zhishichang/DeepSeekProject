<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Menu } from 'lucide-vue-next'
import KeyGate from './components/KeyGate.vue'
import Sidebar from './components/Sidebar.vue'
import { useSessionStore } from './stores/session'
import { useChatStore } from './stores/chat'

const session = useSessionStore()
const chat = useChatStore()
const router = useRouter()
const route = useRoute()

const asideOpen = ref(false)

onMounted(() => session.fetchSession())

watch(
  () => session.authenticated,
  (v, old) => {
    if (v) {
      chat.loadConversations()
      if (old === false) router.replace('/')
    }
  },
)

function onAuthed() {
  chat.loadConversations()
  router.replace('/')
}

function onNew() {
  chat.clearConversation()
  router.push('/')
  asideOpen.value = false
}

async function onDelete(id: string) {
  await chat.deleteConversation(id)
  if (route.params.id === id) router.push('/')
}

function onChangeKey() {
  session.logout()
}
</script>

<template>
  <KeyGate v-if="session.authenticated === false" @done="onAuthed" />
  <div v-else-if="session.authenticated === true" class="flex h-screen overflow-hidden">
    <!-- 窄屏遮罩 -->
    <div
      v-if="asideOpen"
      class="fixed inset-0 z-30 bg-black/30 md:hidden"
      @click="asideOpen = false"
    />
    <div
      class="fixed inset-y-0 left-0 z-40 transition-transform md:relative md:z-auto md:translate-x-0"
      :class="asideOpen ? 'translate-x-0' : '-translate-x-full'"
    >
      <Sidebar
        :conversations="chat.conversations"
        :active-id="chat.conversationId"
        :balance="session.balance"
        @new="onNew"
        @rename="(id, title) => chat.renameConversation(id, title)"
        @delete="onDelete"
        @change-key="onChangeKey"
      />
    </div>
    <button
      type="button"
      class="fixed left-3 top-3 z-20 rounded-md bg-white p-1.5 text-gray-600 shadow hover:bg-gray-100 md:hidden"
      title="切换侧边栏"
      @click="asideOpen = !asideOpen"
    >
      <Menu :size="20" />
    </button>
    <main class="flex min-h-0 min-w-0 flex-1 flex-col pt-12 md:pt-0">
      <router-view />
    </main>
  </div>
  <div v-else class="flex min-h-screen items-center justify-center bg-gray-50 text-sm text-gray-400">
    加载中…
  </div>
</template>
