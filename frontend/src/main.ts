import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './style.css'
import App from './App.vue'
import { router } from './router'
import { useChatStore } from './stores/chat'

const app = createApp(App).use(createPinia())
useChatStore().initSettings()
app.use(router).mount('#app')
