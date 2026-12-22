<script setup lang="ts">
import { computed } from 'vue'
import BackendTag from '../../../shared/components/BackendTag.vue'
import type { AgentSession } from '../../../api/sessions'
import { useWorkspaceDockStore } from '../../../stores/workspaceDock'

defineProps<{
  session: AgentSession
}>()

const emit = defineEmits<{
  delete: []
}>()

let dockStore: ReturnType<typeof useWorkspaceDockStore> | null = null
try {
  dockStore = useWorkspaceDockStore()
} catch {
  dockStore = null
}

const workspaceOpen = computed(() => dockStore ? !dockStore.previewCollapsed : false)

function toggleWorkspaceDock() {
  if (!dockStore) return
  dockStore.setPreviewCollapsed(!dockStore.previewCollapsed)
}
</script>

<template>
  <header class="chat-header">
    <div class="title-row">
      <BackendTag :backend="session.backend" />
      <h2 class="session-heading" :title="session.title || session.id">{{ session.title || session.id }}</h2>
      <div class="header-actions">
        <el-button
          size="small"
          type="danger"
          plain
          class="delete-session"
          data-test="delete-session"
          title="删除会话"
          @click="emit('delete')"
        >
          删除
        </el-button>
        <button
          type="button"
          class="workspace-icon-btn"
          :class="{ active: workspaceOpen }"
          data-test="toggle-workspace-dock-btn"
          :title="workspaceOpen ? '收起右侧工作空间 (Alt+2)' : '展开右侧工作空间 (Alt+2)'"
          :aria-label="workspaceOpen ? '收起右侧工作空间' : '展开右侧工作空间'"
          @click="toggleWorkspaceDock"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="15" y1="4" x2="15" y2="20" />
          </svg>
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.chat-header {
  display: flex;
  flex-direction: column;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.title-row .session-heading {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-size-14);
  font-weight: 600;
  margin: 0;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.workspace-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.12s ease-out, color 0.12s ease-out;
}

.workspace-icon-btn:hover {
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.workspace-icon-btn.active {
  background: var(--color-primary-soft);
  color: var(--color-primary);
}
</style>
