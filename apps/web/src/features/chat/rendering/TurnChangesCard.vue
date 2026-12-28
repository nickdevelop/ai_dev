<script setup lang="ts">
import { computed, ref } from 'vue'
import type { TurnChangeSet } from '../../../api/sessions'
import EditDiffBadge from './EditDiffBadge.vue'

const props = defineProps<{
  changes: TurnChangeSet
}>()

const emit = defineEmits<{
  review: [turnId: string, filePath?: string]
}>()

const expanded = ref(false)
const COLLAPSE_THRESHOLD = 8
const VISIBLE_WHEN_COLLAPSED = 5

const files = computed(() => props.changes.files ?? [])
const shouldCollapse = computed(() => files.value.length > COLLAPSE_THRESHOLD && !expanded.value)
const visibleFiles = computed(() =>
  shouldCollapse.value ? files.value.slice(0, VISIBLE_WHEN_COLLAPSED) : files.value,
)
const hiddenCount = computed(() => Math.max(0, files.value.length - VISIBLE_WHEN_COLLAPSED))

const statusMeta = computed(() => {
  const s = props.changes.status
  if (s === 'cancelled') return { label: '已停止', cls: 'is-cancelled' }
  if (s === 'failed') return { label: '已中断', cls: 'is-failed' }
  return null
})

function splitPath(filePath: string): { dir: string; name: string } {
  const norm = filePath.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  if (idx < 0) return { dir: '', name: norm }
  return { dir: norm.slice(0, idx + 1), name: norm.slice(idx + 1) }
}

function fileStatusClass(status: string): string {
  const code = (status || 'M').toUpperCase()[0]
  if (code === 'A') return 'is-added'
  if (code === 'D') return 'is-deleted'
  if (code === 'R') return 'is-renamed'
  return 'is-modified'
}

function fileStatusChar(status: string): string {
  return (status || 'M').toUpperCase()[0] || 'M'
}
</script>

<template>
  <div v-if="files.length > 0" class="turn-changes-card" data-test="turn-changes-card">
    <div class="tcc-header">
      <div class="tcc-summary">
        <span class="tcc-title">本轮变更 {{ files.length }} 个文件</span>
        <EditDiffBadge
          :additions="props.changes.totalAdditions"
          :deletions="props.changes.totalDeletions"
        />
        <span
          v-if="statusMeta"
          class="tcc-turn-status"
          :class="statusMeta.cls"
        >
          {{ statusMeta.label }}
        </span>
      </div>
      <button
        type="button"
        class="tcc-review-btn"
        data-test="turn-review-btn"
        @click="emit('review', props.changes.turnId, files[0]?.path)"
      >
        Review
      </button>
    </div>

    <div class="tcc-list">
      <button
        v-for="file in visibleFiles"
        :key="file.path"
        type="button"
        class="tcc-row"
        data-test="turn-change-row"
        @click="emit('review', props.changes.turnId, file.path)"
      >
        <span class="tcc-status" :class="fileStatusClass(file.status)">
          {{ fileStatusChar(file.status) }}
        </span>
        <span class="tcc-path" :title="file.oldPath ? `${file.oldPath} → ${file.path}` : file.path">
          <template v-if="file.oldPath">
            <span class="tcc-dir">{{ file.oldPath }} → </span>
          </template>
          <span v-if="splitPath(file.path).dir" class="tcc-dir">{{ splitPath(file.path).dir }}</span>
          <span class="tcc-name">{{ splitPath(file.path).name }}</span>
        </span>
        <span v-if="file.isBinary" class="tcc-binary">二进制</span>
        <EditDiffBadge v-else :additions="file.additions" :deletions="file.deletions" />
      </button>
    </div>

    <button
      v-if="files.length > COLLAPSE_THRESHOLD"
      type="button"
      class="tcc-toggle"
      data-test="turn-changes-toggle"
      @click="expanded = !expanded"
    >
      {{ expanded ? '收起文件列表' : `展开其余 ${hiddenCount} 个文件` }}
    </button>
  </div>
</template>

<style scoped>
.turn-changes-card {
  margin-top: 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
  font-size: var(--text-size-12);
}

.tcc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
}

.tcc-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tcc-title {
  font-weight: 600;
  color: var(--color-text);
  white-space: nowrap;
}

.tcc-turn-status {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: var(--text-size-11);
  line-height: 1.4;
}

.tcc-turn-status.is-cancelled {
  background: var(--color-warning-soft);
  color: var(--color-warning);
}

.tcc-turn-status.is-failed {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.tcc-review-btn {
  flex-shrink: 0;
  padding: 3px 10px;
  border-radius: 4px;
  border: 1px solid var(--color-border-strong);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-12);
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}

.tcc-review-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
  background: var(--color-primary-soft);
}

.tcc-list {
  display: flex;
  flex-direction: column;
}

.tcc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 5px 10px;
  border: none;
  border-bottom: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
  font-family: var(--font-mono);
  font-size: var(--text-size-12);
  transition: background 0.12s;
}

.tcc-row:last-child {
  border-bottom: none;
}

.tcc-row:hover {
  background: var(--color-surface-muted);
}

.tcc-status {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 3px;
  font-size: var(--text-size-11);
  font-weight: 700;
}

.tcc-status.is-added {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.tcc-status.is-modified {
  background: var(--color-warning-soft);
  color: var(--color-warning);
}

.tcc-status.is-deleted {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.tcc-status.is-renamed {
  background: var(--color-primary-soft);
  color: var(--color-primary);
}

.tcc-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tcc-dir {
  color: var(--color-text-muted);
}

.tcc-name {
  color: var(--color-text);
  font-weight: 500;
}

.tcc-binary {
  flex-shrink: 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.tcc-toggle {
  width: 100%;
  padding: 5px 10px;
  border: none;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
  cursor: pointer;
}

.tcc-toggle:hover {
  color: var(--color-text);
}
</style>
