<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { ArrowLeft, Connection, Refresh } from '@element-plus/icons-vue'
import {
  getChildSessionHistory,
  listChildSessions,
  type ChildSessionSummary,
  type NormalizedEvent,
  type SummonedEmployee,
} from '../../api/sessions'
import { useWorkspaceDockStore } from '../../stores/workspaceDock'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'

const props = defineProps<{
  projectId: number
  sessionId: string
}>()

const dockStore = useWorkspaceDockStore()

const loading = ref(false)
const children = ref<ChildSessionSummary[]>([])
const summonedEmployees = ref<SummonedEmployee[]>([])
const selectedEmployeeKey = ref('')
const activeChildId = ref('')
const detailLoading = ref(false)
const detailEvents = ref<NormalizedEvent[]>([])
const detailRoleName = ref('')
const detailToolName = ref('')
const detailModel = ref('')
const detailBackend = ref('')
const detailTurn = ref<'idle' | 'running'>('idle')
const error = ref('')
let pollTimer: ReturnType<typeof setInterval> | null = null

const filteredChildren = computed(() => {
  if (!selectedEmployeeKey.value) return children.value
  return children.value.filter(
    (c) => `${c.createdByTool}:${c.roleId}` === selectedEmployeeKey.value,
  )
})

const hasRunningChild = computed(() => children.value.some((c) => c.turn === 'running'))

function formatTime(iso?: string): string {
  if (!iso) return ''
  try {
    const d = new Date(iso)
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function summarizeToolInput(input: unknown): string {
  if (input === undefined || input === null) return ''
  if (typeof input === 'string') return input.slice(0, 240)
  try {
    return JSON.stringify(input).slice(0, 240)
  } catch {
    return String(input).slice(0, 240)
  }
}

async function loadChildren(silent = false) {
  if (!props.projectId || !props.sessionId) {
    children.value = []
    summonedEmployees.value = []
    return
  }
  if (!silent) loading.value = true
  try {
    const res = await listChildSessions(props.projectId, props.sessionId)
    children.value = Array.isArray(res.children) ? res.children : []
    summonedEmployees.value = Array.isArray(res.summonedEmployees) ? res.summonedEmployees : []
    dockStore.setChildSessionCount(props.sessionId, children.value.length)
    error.value = ''
    if (activeChildId.value) {
      const matched = children.value.find((c) => c.id === activeChildId.value)
      if (matched) detailTurn.value = matched.turn
    }
  } catch (err: any) {
    error.value = err?.message || '加载子会话列表失败'
  } finally {
    if (!silent) loading.value = false
  }
}

async function openDetail(child: ChildSessionSummary) {
  activeChildId.value = child.id
  detailRoleName.value = child.roleName
  detailToolName.value = child.createdByTool
  detailBackend.value = String(child.backend || '')
  detailModel.value = child.model || ''
  detailTurn.value = child.turn
  await loadDetail(child.id)
}

async function loadDetail(childId: string, silent = false) {
  if (!props.projectId || !props.sessionId || !childId) return
  if (!silent) detailLoading.value = true
  try {
    const res = await getChildSessionHistory(props.projectId, props.sessionId, childId)
    detailEvents.value = Array.isArray(res.events) ? res.events : []
    detailRoleName.value = res.session?.roleName || detailRoleName.value
    detailToolName.value = res.session?.createdByTool || detailToolName.value
    detailBackend.value = String(res.session?.backend || detailBackend.value)
    detailModel.value = res.session?.model || detailModel.value
    detailTurn.value = res.session?.turn || 'idle'
    error.value = ''
  } catch (err: any) {
    error.value = err?.message || '加载子会话详情失败'
  } finally {
    if (!silent) detailLoading.value = false
  }
}

function closeDetail() {
  activeChildId.value = ''
  detailEvents.value = []
}

function toggleEmployeeFilter(emp: SummonedEmployee) {
  const key = `${emp.toolName}:${emp.roleId}`
  selectedEmployeeKey.value = selectedEmployeeKey.value === key ? '' : key
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function syncPolling() {
  stopPolling()
  if (hasRunningChild.value) {
    pollTimer = setInterval(() => {
      void loadChildren(true)
      if (activeChildId.value) {
        void loadDetail(activeChildId.value, true)
      }
    }, 2500)
  }
}

watch(
  () => [props.projectId, props.sessionId] as const,
  () => {
    selectedEmployeeKey.value = ''
    closeDetail()
    void loadChildren()
  },
  { immediate: true },
)

watch(
  () => dockStore.childSessionRevisions[props.sessionId] ?? 0,
  (rev, prev) => {
    if (rev !== prev) {
      void loadChildren(true)
      if (activeChildId.value) {
        void loadDetail(activeChildId.value, true)
      }
    }
  },
)

watch(hasRunningChild, syncPolling, { immediate: true })

onUnmounted(() => {
  stopPolling()
})

const renderedEntries = computed(() => {
  const items: Array<{
    key: string
    kind: 'user' | 'assistant' | 'thinking' | 'tool_call' | 'tool_result' | 'error'
    text: string
    meta?: string
    isError?: boolean
  }> = []
  for (const ev of detailEvents.value) {
    if (ev.type === 'message' && ev.message?.final && ev.message.text?.trim()) {
      items.push({
        key: `msg-${ev.sequence}`,
        kind: ev.message.role === 'user' ? 'user' : 'assistant',
        text: ev.message.text,
        meta: ev.timestamp ? formatTime(ev.timestamp) : undefined,
      })
    } else if (ev.type === 'thinking' && ev.thinking?.final && ev.thinking.text?.trim()) {
      items.push({
        key: `thk-${ev.sequence}`,
        kind: 'thinking',
        text: ev.thinking.text,
      })
    } else if (ev.type === 'tool_call' && ev.toolCall) {
      items.push({
        key: `tc-${ev.sequence}`,
        kind: 'tool_call',
        text: summarizeToolInput(ev.toolCall.input),
        meta: ev.toolCall.name,
      })
    } else if (ev.type === 'tool_result' && ev.toolResult) {
      items.push({
        key: `tr-${ev.sequence}`,
        kind: 'tool_result',
        text: (ev.toolResult.output || '').slice(0, 600),
        isError: ev.toolResult.isError,
      })
    } else if (ev.type === 'error' && ev.error?.message) {
      items.push({
        key: `err-${ev.sequence}`,
        kind: 'error',
        text: ev.error.message,
      })
    }
  }
  return items
})
</script>

<template>
  <div class="sub-sessions-panel" data-test="sub-sessions-panel">
    <!-- Detail View (Read-only, strictly no input box) -->
    <template v-if="activeChildId">
      <div class="sub-detail-header">
        <button
          type="button"
          class="sub-back-btn"
          data-test="btn-sub-session-back"
          @click="closeDetail"
        >
          <el-icon><ArrowLeft /></el-icon>
          <span>返回列表</span>
        </button>
        <div class="sub-detail-meta">
          <span class="sub-detail-title truncate">
            {{ detailRoleName }}
            <code class="font-mono sub-tool-code">{{ detailToolName }}</code>
          </span>
          <span class="sub-readonly-pill">只读 · 仅父会话驱动</span>
        </div>
        <el-button
          link
          size="small"
          :icon="Refresh"
          :loading="detailLoading"
          title="刷新详情"
          @click="loadDetail(activeChildId)"
        />
      </div>

      <div class="sub-detail-subbar font-mono">
        <span>{{ detailBackend }}{{ detailModel ? ` · ${detailModel}` : '' }}</span>
        <span class="sub-turn-badge" :class="{ 'is-running': detailTurn === 'running' }">
          {{ detailTurn === 'running' ? '执行中' : '已完成' }}
        </span>
      </div>

      <div class="sub-detail-scroll">
        <div v-if="detailLoading && renderedEntries.length === 0" class="sub-loading">
          加载对话详情…
        </div>
        <div v-else-if="renderedEntries.length === 0" class="sub-loading">
          暂无对话记录
        </div>
        <div v-else class="sub-entry-list">
          <div
            v-for="item in renderedEntries"
            :key="item.key"
            class="sub-entry"
            :class="`is-${item.kind}`"
          >
            <div class="sub-entry-head">
              <span class="sub-entry-label">
                <template v-if="item.kind === 'user'">父会话任务</template>
                <template v-else-if="item.kind === 'assistant'">{{ detailRoleName }}</template>
                <template v-else-if="item.kind === 'thinking'">思考过程</template>
                <template v-else-if="item.kind === 'tool_call'">工具调用 · {{ item.meta }}</template>
                <template v-else-if="item.kind === 'tool_result'">
                  {{ item.isError ? '工具错误' : '工具结果' }}
                </template>
                <template v-else>执行错误</template>
              </span>
              <span v-if="item.kind === 'user' || item.kind === 'assistant'" class="sub-entry-time font-mono">
                {{ item.meta }}
              </span>
            </div>
            <pre class="sub-entry-body">{{ item.text }}</pre>
          </div>
        </div>
      </div>
    </template>

    <!-- Overview: Summoned Employees + Child Session List -->
    <template v-else>
      <div class="sub-panel-header">
        <span class="sub-panel-title">已召唤员工与子会话</span>
        <el-button
          link
          size="small"
          :icon="Refresh"
          :loading="loading"
          title="刷新"
          data-test="btn-refresh-sub-sessions"
          @click="loadChildren()"
        />
      </div>

      <p v-if="error" class="sub-error">{{ error }}</p>

      <!-- Summoned Employee Roster -->
      <section class="sub-section" data-test="summoned-employees-section">
        <div class="sub-section-head">
          <span class="sub-section-label">已召唤的员工清单</span>
          <span class="sub-section-count font-mono">{{ summonedEmployees.length }}</span>
        </div>

        <div v-if="summonedEmployees.length === 0" class="sub-inline-empty">
          当前会话暂未召唤任何 AI 员工
        </div>
        <div v-else class="employee-roster-list">
          <button
            v-for="emp in summonedEmployees"
            :key="`${emp.toolName}:${emp.roleId}`"
            type="button"
            class="employee-roster-card"
            :class="{ 'is-active': selectedEmployeeKey === `${emp.toolName}:${emp.roleId}` }"
            :data-test="`summoned-employee-${emp.toolName}`"
            @click="toggleEmployeeFilter(emp)"
          >
            <div class="emp-card-top">
              <span class="emp-card-name truncate">{{ emp.roleName }}</span>
              <code class="font-mono sub-tool-code">{{ emp.toolName }}</code>
              <span
                v-if="emp.runningCount > 0"
                class="status-dot-sm status-dot-sm--accent"
                title="执行中"
              />
            </div>
            <div class="emp-card-bottom font-mono">
              <span class="truncate">{{ emp.backend }}{{ emp.model ? ` · ${emp.model}` : '' }}</span>
              <span class="emp-card-count">{{ emp.sessionCount }} 个子会话</span>
            </div>
          </button>
        </div>
      </section>

      <!-- Child Sessions List -->
      <section class="sub-section sub-list-section" data-test="child-sessions-list-section">
        <div class="sub-section-head">
          <span class="sub-section-label">
            子会话列表
            <span v-if="selectedEmployeeKey" class="sub-filter-hint">（已筛选）</span>
          </span>
          <span class="sub-section-count font-mono">{{ filteredChildren.length }}</span>
        </div>

        <div v-if="loading && children.length === 0" class="sub-loading">
          加载中…
        </div>
        <ListEmptyState
          v-else-if="filteredChildren.length === 0"
          state="empty"
          :icon="Connection"
          title="暂无子会话记录"
          hint="当主会话调用 AI 员工 MCP 工具时，产生的子会话会展示在此处（只读查看，不支持人工追问）。"
        />
        <div v-else class="child-session-list">
          <button
            v-for="child in filteredChildren"
            :key="child.id"
            type="button"
            class="child-session-card"
            :data-test="`child-session-item-${child.id}`"
            @click="openDetail(child)"
          >
            <div class="child-card-top">
              <span class="child-card-emp truncate">{{ child.roleName }}</span>
              <code class="font-mono sub-tool-code">{{ child.createdByTool }}</code>
              <span class="sub-turn-badge" :class="{ 'is-running': child.turn === 'running' }">
                {{ child.turn === 'running' ? '执行中' : '已完成' }}
              </span>
            </div>
            <p class="child-card-prompt truncate">{{ child.firstPrompt || child.title || '（无标题任务）' }}</p>
            <div class="child-card-bottom font-mono">
              <span>{{ child.id }}</span>
              <span>{{ formatTime(child.updatedAt) }}</span>
            </div>
          </button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.sub-sessions-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  background: var(--color-surface);
  overflow: hidden;
}

.sub-panel-header,
.sub-detail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
}

.sub-panel-title {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.sub-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-border);
}

.sub-list-section {
  flex: 1;
  min-height: 0;
  border-bottom: none;
  overflow-y: auto;
}

.sub-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sub-section-label {
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text-secondary);
}

.sub-filter-hint {
  color: var(--color-accent);
  font-weight: 400;
}

.sub-section-count {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.sub-inline-empty,
.sub-loading {
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  padding: 8px 2px;
}

.sub-error {
  margin: 8px 12px 0;
  font-size: var(--text-size-12);
  color: var(--color-danger);
}

.employee-roster-list,
.child-session-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.employee-roster-card,
.child-session-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 8px 10px;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.employee-roster-card:hover,
.child-session-card:hover {
  border-color: var(--color-border-strong);
  background: var(--color-surface-hover);
}

.employee-roster-card.is-active {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.emp-card-top,
.child-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.emp-card-name,
.child-card-emp {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.sub-tool-code {
  font-size: var(--text-size-11);
  color: var(--color-accent);
  background: var(--color-accent-soft);
  padding: 0 5px;
  border-radius: var(--radius);
}

.emp-card-bottom,
.child-card-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.emp-card-count {
  flex-shrink: 0;
}

.child-card-prompt {
  margin: 0;
  font-size: var(--text-size-12);
  color: var(--color-text-secondary);
}

.sub-turn-badge {
  margin-left: auto;
  flex-shrink: 0;
  font-size: var(--text-size-11);
  padding: 1px 6px;
  border-radius: var(--radius);
  color: var(--color-text-muted);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
}

.sub-turn-badge.is-running {
  color: var(--color-accent);
  border-color: var(--color-accent);
}

.sub-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  font-size: var(--text-size-12);
  color: var(--color-text-secondary);
  background: transparent;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  cursor: pointer;
  flex-shrink: 0;
}

.sub-back-btn:hover {
  color: var(--color-text);
  background: var(--color-surface-hover);
}

.sub-detail-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.sub-detail-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.sub-readonly-pill {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.sub-detail-subbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
}

.sub-detail-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
}

.sub-entry-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sub-entry {
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.sub-entry.is-user {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.sub-entry.is-error {
  border-color: var(--color-danger);
}

.sub-entry.is-thinking,
.sub-entry.is-tool_call,
.sub-entry.is-tool_result {
  background: var(--color-surface);
}

.sub-entry-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.sub-entry-label {
  font-size: var(--text-size-11);
  font-weight: 600;
  color: var(--color-text-secondary);
}

.sub-entry-time {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.sub-entry-body {
  margin: 0;
  font-family: inherit;
  font-size: var(--text-size-12);
  line-height: 1.5;
  color: var(--color-text);
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
