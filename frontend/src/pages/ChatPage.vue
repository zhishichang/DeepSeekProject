<script setup lang="ts">
import { useRoute } from 'vue-router'

const route = useRoute()
</script>

<template>
  <div class="p-6 text-sm text-gray-600">会话 {{ route.params.id }}</div>
</template>
