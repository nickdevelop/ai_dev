<script setup lang="ts">
import { onMounted } from 'vue'
import QuickAssistantPanel from './QuickAssistantPanel.vue'
import { useChatsStore } from '../../../stores/chats'
import { useQuickAssistantStore } from '../../../stores/quickAssistant'

const chats = useChatsStore()
const quick = useQuickAssistantStore()

onMounted(async () => {
  if (chats.groups.length === 0) {
    await chats.loadGroups()
  }
  const floating = chats.groups.filter((g) => g.showInFloat)
  const target = quick.currentAssistant ?? floating[0] ?? chats.groups[0] ?? null
  if (target) {
    quick.openAssistant(target)
  }
})
</script>

<template>
  <div class="w-screen h-screen flex flex-col bg-surface overflow-hidden" data-test="standalone-quick-assistant">
    <QuickAssistantPanel standalone class="flex-1 min-h-0" />
  </div>
</template>
