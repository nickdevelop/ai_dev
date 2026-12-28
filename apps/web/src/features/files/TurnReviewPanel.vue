<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useSessionsStore } from '../../stores/sessions'
import { getTurnFileDiff, type TurnFileChange, type TurnFileDiffResponse } from '../../api/sessions'
import type { CodeCommentCard } from './types'
import TurnFileDiffHunks from './TurnFileDiffHunks.vue'
import EditDiffBadge from '../chat/rendering/EditDiffBadge.vue'

const props = defineProps<{
  projectId: number
  worktreeId?: number
  sessionId: string
  turnId: string
  activePath?: string
  openSeq?: number
}>()

const emit = defineEmits<{
  'select-path': [path: string]
  'add-comment': [card: CodeCommentCard]
}>()

const sessionsStore = useSessionsStore()
const reviewedSet = ref<Set<string>>(new Set())
const collapsedSet = ref<Set<string>>(new Set())
const diffMap = ref<Record<string, TurnFileDiffResponse>>({})
const loadingMap = ref<Record<string, boolean>>({})
const errorMap = ref<Record<string, string>>({})
const itemEls = new Map<string, HTMLElement>()
let requestEpoch = 0
let pendingInitialExpand = true

const storageKey = computed(() => `dev-platform-turn-reviewed:${props.sessionId}:${props.turnId}`)
const turnKey = computed(() => `${props.projectId}:${props.sessionId}:${props.turnId}`)

function setItemEl(filePath: string, el: unknown) {
  if (el instanceof HTMLElement) {
    itemEls.set(filePath, el)
  } else {
    itemEls.delete(filePath)
  }
}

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

const hasSnapshot = computed(() => turnChanges.value?.hasSnapshot !== false)
const reviewedCount = computed(() => files.value.filter((f) => reviewedSet.value.has(f.path)).length)
const allCollapsed = computed(
  () => files.value.length > 0 && files.value.every((f) => collapsedSet.value.has(f.path)),
)
const allExpanded = computed(
  () => files.value.length > 0 && files.value.every((f) => !collapsedSet.value.has(f.path)),
)

function isCollapsed(filePath: string): boolean {
  return collapsedSet.value.has(filePath)
}

function toggleReviewed(filePath: string) {
  const next = new Set(reviewedSet.value)
  if (next.has(filePath)) next.delete(filePath)
  else next.add(filePath)
  reviewedSet.value = next
  saveReviewed()
}

function toggleFile(file: TurnFileChange) {
  const next = new Set(collapsedSet.value)
  if (next.has(file.path)) {
    next.delete(file.path)
    collapsedSet.value = next
    emit('select-path', file.path)
    void ensureFileDiffLoaded(file)
  } else {
    next.add(file.path)
    collapsedSet.value = next
  }
}

function expandAll() {
  collapsedSet.value = new Set()
  for (const file of files.value) {
    void ensureFileDiffLoaded(file)
  }
}

function collapseAll() {
  collapsedSet.value = new Set(files.value.map((f) => f.path))
}

async function ensureFileDiffLoaded(file: TurnFileChange, force = false) {
  if (!hasSnapshot.value || !props.projectId || !props.sessionId || !props.turnId) return
  if (!force && (diffMap.value[file.path] || loadingMap.value[file.path])) return

  const epoch = requestEpoch
  loadingMap.value = { ...loadingMap.value, [file.path]: true }
  if (errorMap.value[file.path]) {
    const nextErr = { ...errorMap.value }
    delete nextErr[file.path]
    errorMap.value = nextErr
  }

  try {
    const res = await getTurnFileDiff(
      props.projectId,
      props.sessionId,
      props.turnId,
      file.path,
      file.oldPath,
    )
    if (epoch !== requestEpoch) return
    diffMap.value = { ...diffMap.value, [file.path]: res }
  } catch (err) {
    if (epoch !== requestEpoch) return
    errorMap.value = {
      ...errorMap.value,
      [file.path]: err instanceof Error ? err.message : '获取文件 Diff 失败',
    }
  } finally {
    if (epoch === requestEpoch) {
      loadingMap.value = { ...loadingMap.value, [file.path]: false }
    }
  }
}

function loadAllExpandedDiffs() {
  if (!hasSnapshot.value) return
  for (const file of files.value) {
    if (!collapsedSet.value.has(file.path)) {
      void ensureFileDiffLoaded(file)
    }
  }
}

async function scrollToActivePath(targetPath?: string) {
  if (!targetPath) return
  await nextTick()
  const el = itemEls.get(targetPath)
  el?.scrollIntoView({ block: 'nearest' })
}

function applyInitialExpansion() {
  if (files.value.length === 0) {
    collapsedSet.value = new Set()
    pendingInitialExpand = true
    return
  }
  const targetPath = props.activePath || files.value[0].path
  collapsedSet.value = new Set(
    files.value.filter((f) => f.path !== targetPath).map((f) => f.path),
  )
  pendingInitialExpand = false
}

watch(
  [turnKey, () => props.openSeq],
  ([nextTurnKey], prev) => {
    const prevTurnKey = prev?.[0]
    if (nextTurnKey !== prevTurnKey) {
      requestEpoch++
      diffMap.value = {}
      loadingMap.value = {}
      errorMap.value = {}
    }
    applyInitialExpansion()
    loadAllExpandedDiffs()
    void scrollToActivePath(props.activePath)
  },
  { immediate: true },
)

watch(
  () => files.value.map((f) => `${f.path}:${f.oldPath ?? ''}`).join('|'),
  () => {
    if (pendingInitialExpand && files.value.length > 0) {
      applyInitialExpansion()
    }
    loadAllExpandedDiffs()
  },
)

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
        <span class="trp-file-count">{{ files.length }} 个文件</span>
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
          :disabled="files.length === 0 || allExpanded"
          title="展开所有文件"
          data-test="turn-review-expand-all"
          @click="expandAll"
        >
          展开所有
        </button>
        <button
          type="button"
          class="trp-nav-btn"
          :disabled="files.length === 0 || allCollapsed"
          title="折叠所有文件"
          data-test="turn-review-collapse-all"
          @click="collapseAll"
        >
          折叠所有
        </button>
      </div>
    </div>

    <!-- Accordion body (single scroll container) -->
    <div class="trp-accordion-scroll" data-test="turn-review-file-list">
      <div v-if="turnChanges && !hasSnapshot" class="trp-empty">
        该轮未捕获精确历史快照，仅展示变更文件清单。
      </div>
      <div v-else-if="files.length === 0" class="trp-empty">
        暂无可 Review 的文件变更。
      </div>

      <section
        v-for="file in files"
        v-else
        :key="file.path"
        :ref="(el) => setItemEl(file.path, el)"
        class="trp-accordion-item"
        :class="{
          'is-active': props.activePath === file.path,
          'is-collapsed': isCollapsed(file.path),
        }"
        data-test="turn-review-accordion-item"
      >
        <div
          class="trp-file-header"
          role="button"
          tabindex="0"
          :aria-expanded="!isCollapsed(file.path)"
          data-test="turn-review-file-header"
          @click="toggleFile(file)"
          @keydown.enter.prevent="toggleFile(file)"
          @keydown.space.prevent="toggleFile(file)"
        >
          <span class="trp-caret" aria-hidden="true">{{ isCollapsed(file.path) ? '▸' : '▾' }}</span>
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
            <template v-if="file.oldPath">
              <span class="trp-dir">{{ file.oldPath }} → </span>
            </template>
            <span v-if="splitPath(file.path).dir" class="trp-dir">{{ splitPath(file.path).dir }}</span>
            <span class="trp-name">{{ splitPath(file.path).name }}</span>
          </span>
          <span v-if="file.isBinary" class="trp-binary">二进制</span>
          <EditDiffBadge v-else :additions="file.additions" :deletions="file.deletions" />
        </div>

        <div
          v-show="!isCollapsed(file.path)"
          class="trp-accordion-body"
          data-test="turn-review-accordion-body"
        >
          <TurnFileDiffHunks
            :file-path="file.path"
            :diff="diffMap[file.path] ?? null"
            :loading="Boolean(loadingMap[file.path])"
            :error="errorMap[file.path] ?? ''"
            :context-lines="3"
            @retry="ensureFileDiffLoaded(file, true)"
            @add-comment="emit('add-comment', $event)"
          />
        </div>
      </section>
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

.trp-file-count {
  color: var(--color-text);
  font-size: var(--text-size-12);
  font-weight: 600;
  white-space: nowrap;
}

.trp-progress {
  color: var(--color-text-muted);
  font-size: var(--text-size-11);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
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

.trp-nav-btn:hover:not(:disabled) {
  border-color: var(--color-border-strong);
  background: var(--color-surface-muted);
}

.trp-nav-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.trp-accordion-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trp-accordion-item {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: visible;
  flex-shrink: 0;
}

.trp-accordion-item.is-active {
  border-color: var(--color-primary);
}

.trp-file-header {
  position: sticky;
  top: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: var(--radius) var(--radius) 0 0;
  background: var(--color-surface-muted);
  font-family: var(--font-mono);
  font-size: var(--text-size-12);
  cursor: pointer;
  user-select: none;
}

.trp-accordion-item.is-collapsed .trp-file-header {
  border-radius: var(--radius);
}

.trp-file-header:hover {
  background: color-mix(in srgb, var(--color-surface-muted) 80%, var(--color-border) 20%);
}

.trp-accordion-body {
  border-top: 1px solid var(--color-border);
  border-radius: 0 0 var(--radius) var(--radius);
  overflow: hidden;
}

.trp-caret {
  flex-shrink: 0;
  width: 12px;
  color: var(--color-text-muted);
  text-align: center;
  font-size: var(--text-size-11);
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
  font-weight: 500;
}

.trp-binary {
  flex-shrink: 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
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
