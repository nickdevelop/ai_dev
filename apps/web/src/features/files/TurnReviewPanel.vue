<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useSessionsStore } from '../../stores/sessions'
import type { TurnFileChange } from '../../api/sessions'
import type { CodeCommentCard } from './types'
import DiffViewer from './DiffViewer.vue'
import EditDiffBadge from '../chat/rendering/EditDiffBadge.vue'

const props = defineProps<{
  projectId: number
  worktreeId?: number
  sessionId: string
  turnId: string
  activePath?: string
}>()

const emit = defineEmits<{
  'select-path': [path: string]
  'add-comment': [card: CodeCommentCard]
}>()

const sessionsStore = useSessionsStore()
const listOpen = ref(true)
const reviewedSet = ref<Set<string>>(new Set())

const storageKey = computed(() => `dev-platform-turn-reviewed:${props.sessionId}:${props.turnId}`)

function loadReviewed() {
  try {
    const raw = localStorage.getItem(storageKey.value)
    if (!raw) {
      reviewedSet.value = new Set()
      return
    }
    const arr = JSON.parse(raw)
    reviewedSet.value = new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [])
  } catch {
    reviewedSet.value = new Set()
  }
}

function saveReviewed() {
  try {
    localStorage.setItem(storageKey.value, JSON.stringify([...reviewedSet.value]))
  } catch {
    // ignore storage errors
  }
}

watch(storageKey, loadReviewed, { immediate: true })

const turnChanges = computed(
  () => sessionsStore.turnChangesBySession[props.sessionId]?.[props.turnId] ?? null,
)
const files = computed<TurnFileChange[]>(() => turnChanges.value?.files ?? [])

const selectedFile = computed<TurnFileChange | null>(() => {
  if (files.value.length === 0) return null
  if (props.activePath) {
    const found = files.value.find((f) => f.path === props.activePath)
    if (found) return found
  }
  return files.value[0]
})

const selectedIndex = computed(() => {
  if (!selectedFile.value) return -1
  return files.value.findIndex((f) => f.path === selectedFile.value!.path)
})

const reviewedCount = computed(() => files.value.filter((f) => reviewedSet.value.has(f.path)).length)

function toggleReviewed(filePath: string) {
  const next = new Set(reviewedSet.value)
  if (next.has(filePath)) next.delete(filePath)
  else next.add(filePath)
  reviewedSet.value = next
  saveReviewed()
}

function selectFile(filePath: string) {
  emit('select-path', filePath)
}

function stepFile(delta: -1 | 1) {
  if (files.value.length === 0) return
  const base = selectedIndex.value >= 0 ? selectedIndex.value : 0
  const nextIdx = (base + delta + files.value.length) % files.value.length
  selectFile(files.value[nextIdx].path)
}

function splitPath(filePath: string): { dir: string; name: string } {
  const norm = filePath.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  if (idx < 0) return { dir: '', name: norm }
  return { dir: norm.slice(0, idx + 1), name: norm.slice(idx + 1) }
}

function statusClass(status: string): string {
  const code = (status || 'M').toUpperCase()[0]
  if (code === 'A') return 'is-added'
  if (code === 'D') return 'is-deleted'
  if (code === 'R') return 'is-renamed'
  return 'is-modified'
}
</script>

<template>
  <div class="turn-review-panel" data-test="turn-review-panel">
    <!-- Top toolbar -->
    <div class="trp-toolbar">
      <div class="trp-meta">
        <button
          type="button"
          class="trp-list-toggle"
          :title="listOpen ? '收起文件清单' : '展开文件清单'"
          @click="listOpen = !listOpen"
        >
          {{ listOpen ? '▾' : '▸' }} {{ files.length }} 个文件
        </button>
        <EditDiffBadge
          v-if="turnChanges"
          :additions="turnChanges.totalAdditions"
          :deletions="turnChanges.totalDeletions"
        />
        <span class="trp-progress" data-test="turn-review-progress">
          {{ reviewedCount }} / {{ files.length }} 已阅
        </span>
      </div>
      <div class="trp-nav">
        <button
          type="button"
          class="trp-nav-btn"
          :disabled="files.length <= 1"
          title="上一个文件"
          @click="stepFile(-1)"
        >
          上一文件
        </button>
        <button
          type="button"
          class="trp-nav-btn"
          :disabled="files.length <= 1"
          title="下一个文件"
          @click="stepFile(1)"
        >
          下一文件
        </button>
      </div>
    </div>

    <!-- Collapsible file list -->
    <div v-if="listOpen && files.length > 0" class="trp-file-list" data-test="turn-review-file-list">
      <div
        v-for="file in files"
        :key="file.path"
        class="trp-file-row"
        :class="{ 'is-active': selectedFile?.path === file.path }"
        @click="selectFile(file.path)"
      >
        <input
          type="checkbox"
          class="trp-checkbox"
          :checked="reviewedSet.has(file.path)"
          :aria-label="`标记 ${file.path} 已阅`"
          @click.stop="toggleReviewed(file.path)"
        />
        <span class="trp-status" :class="statusClass(file.status)">
          {{ (file.status || 'M').toUpperCase()[0] }}
        </span>
        <span class="trp-path" :title="file.oldPath ? `${file.oldPath} → ${file.path}` : file.path">
          <span v-if="splitPath(file.path).dir" class="trp-dir">{{ splitPath(file.path).dir }}</span>
          <span class="trp-name">{{ splitPath(file.path).name }}</span>
        </span>
        <EditDiffBadge :additions="file.additions" :deletions="file.deletions" />
      </div>
    </div>

    <!-- Main Diff area -->
    <div class="trp-diff-body">
      <div v-if="turnChanges && turnChanges.hasSnapshot === false" class="trp-empty">
        该轮未捕获精确历史快照，仅展示变更文件清单。
      </div>
      <div v-else-if="!selectedFile" class="trp-empty">
        暂无可 Review 的文件变更。
      </div>
      <DiffViewer
        v-else
        :project-id="props.projectId"
        :worktree-id="props.worktreeId"
        :session-id="props.sessionId"
        :turn-id="props.turnId"
        :file-path="selectedFile.path"
        :old-path="selectedFile.oldPath ?? null"
        @add-comment="emit('add-comment', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.turn-review-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--color-surface);
  overflow: hidden;
}

.trp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  flex-shrink: 0;
  font-size: var(--text-size-12);
}

.trp-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.trp-list-toggle {
  border: none;
  background: transparent;
  color: var(--color-text);
  font-size: var(--text-size-12);
  font-weight: 600;
  cursor: pointer;
  padding: 2px 4px;
}

.trp-progress {
  color: var(--color-text-muted);
  font-size: var(--text-size-11);
  font-variant-numeric: tabular-nums;
}

.trp-nav {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.trp-nav-btn {
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-11);
  cursor: pointer;
}

.trp-nav-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.trp-file-list {
  max-height: 180px;
  overflow-y: auto;
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
}

.trp-file-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  font-family: var(--font-mono);
  font-size: var(--text-size-12);
  cursor: pointer;
  border-bottom: 1px solid var(--color-border);
}

.trp-file-row:last-child {
  border-bottom: none;
}

.trp-file-row:hover {
  background: var(--color-surface-muted);
}

.trp-file-row.is-active {
  background: var(--color-primary-soft);
}

.trp-checkbox {
  flex-shrink: 0;
  cursor: pointer;
}

.trp-status {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 3px;
  font-size: var(--text-size-11);
  font-weight: 700;
}

.trp-status.is-added {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.trp-status.is-modified {
  background: var(--color-warning-soft);
  color: var(--color-warning);
}

.trp-status.is-deleted {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.trp-status.is-renamed {
  background: var(--color-primary-soft);
  color: var(--color-primary);
}

.trp-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trp-dir {
  color: var(--color-text-muted);
}

.trp-name {
  color: var(--color-text);
}

.trp-diff-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.trp-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
  padding: 20px;
}
</style>
