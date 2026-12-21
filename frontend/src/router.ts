import { createRouter, createWebHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: () => import('./pages/HomeView.vue') },
    { path: '/c/:id', component: () => import('./pages/ChatPage.vue') },
  ],
})
