<script setup lang="ts">
// FlowRoleBadge: Compact, neutral role pill with color accent indicator
import { computed } from 'vue'
import type { FlowRole } from '../../../api/tasks'
import { useAgentsStore } from '../../../stores/agents'
import BackendIcon from '../../../shared/components/BackendIcon.vue'

const agentsStore = useAgentsStore()

const props = defineProps<{
  role?: FlowRole | null
  name?: string
  color?: string
  backend?: string
  model?: string
  interactive?: boolean
}>()

const roleName = computed(() => props.role?.name || props.name || 'Agent')
const roleColor = computed(() => props.role?.color || props.color || '#4a8ad6')
const roleBackend = computed(() => props.role?.backend || props.backend || 'builtin')
const roleBackendLabel = computed(() => agentsStore.backendLabel(roleBackend.value))
const roleModel = computed(() => props.role?.model || props.model || '')
</script>

<template>
  <span
    class="flow-role-badge inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-2xs font-medium border border-[var(--color-border)] bg-[var(--color-surface-muted)] text-[var(--color-text)] transition-colors select-none"
    :class="{ 'hover:border-[var(--color-primary)] cursor-pointer': interactive }"
  >
    <span
      class="w-1.5 h-1.5 rounded-full shrink-0"
      :style="{ backgroundColor: roleColor }"
      aria-hidden="true"
    />
    <span class="role-name font-semibold tracking-tight">{{ roleName }}</span>
    <span
      v-if="roleBackend"
      class="inline-flex items-center gap-1 text-2xs text-[var(--color-text-muted)] border-l border-[var(--color-border)] pl-1.5"
    >
      <BackendIcon :backend="roleBackend" size="sm" />
      {{ roleBackendLabel }}
    </span>
    <span
      v-if="roleModel"
      class="text-2xs text-[var(--color-text-muted)] truncate max-w-[90px] font-mono"
      :title="roleModel"
    >
      {{ roleModel }}
    </span>
  </span>
</template>

<style scoped>
.flow-role-badge {
  font-variant-numeric: tabular-nums;
}
</style>
