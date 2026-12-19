import { createRouter, createWebHistory } from 'vue-router'

const HomePlaceholder = { template: '<div>Home</div>' }
const ChatPlaceholder = { template: '<div>Chat</div>' }

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: HomePlaceholder },
    { path: '/c/:id', component: ChatPlaceholder },
  ],
})
