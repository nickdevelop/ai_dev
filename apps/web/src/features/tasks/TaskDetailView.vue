<script setup lang="ts">
// TaskDetailView: single full-bleed .page-header + edge-to-edge .page-tabs-bar
// separating Execution Runs (default, first-screen table with error expansion)
// from Template & Schedule configuration preview.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  ArrowLeft,
  CaretRight,
  CopyDocument,
  Edit,
  Refresh,
  VideoPlay,
} from '@element-plus/icons-vue'
import { describeApiError } from '../../api/client'
import type { Task, TaskRun } from '../../api/tasks'
import BackendTag from '../../shared/components/BackendTag.vue'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import {
  calculateNextRuns,
  describeCron,
  formatDateTime as formatCronTime,
} from '../../shared/utils/cronParser'
import { useDraftsStore } from '../../stores/drafts'
import { useProjectsStore } from '../../stores/projects'
import { useTasksStore } from '../../stores/tasks'
import {
  formatDateTime,
  formatRunDuration,
  getRunStatusLabel,
  getRunStatusTagType,
  getScheduleTypeLabel,
  getTriggerTypeLabel,
} from './status'
import TaskRunDrawer from './TaskRunDrawer.vue'

type DetailTab = 'runs' | 'config'
type RunStatusFilter = 'all' | 'running' | 'success' | 'failed'
type RunTriggerFilter = 'all' | 'manual' | 'once' | 'cron'

const props = defineProps<{
  taskId: number
}>()

const emit = defineEmits<{
  deleted: []
}>()

const router = useRouter()
const tasksStore = useTasksStore()
const projectsStore = useProjectsStore()
const draftsStore = useDraftsStore()

const activeTab = ref<DetailTab>('runs')
const runStatusFilter = ref<RunStatusFilter>('all')
const runTriggerFilter = ref<RunTriggerFilter>('all')

const loadingTask = ref(false)
const loadFailed = ref(false)
const triggering = ref(false)
const togglingSchedule = ref(false)
const copiedTemplate = ref(false)

// Drawer state
const drawerVisible = ref(false)
const viewingRun = ref<TaskRun | null>(null)

let pollTimer: ReturnType<typeof setInterval> | null = null

const task = computed<Task | null>(() => tasksStore.byId(props.taskId) ?? null)
const taskRuns = computed<TaskRun[]>(() => tasksStore.runsByTaskId(props.taskId))

const project = computed(() => (task.value ? projectsStore.byId(task.value.projectId) ?? null : null))
const projectName = computed(() => {
  if (!task.value) return '—'
  return project.value?.name ?? `项目 #${task.value.projectId}`
})

const filteredRuns = computed(() => {
  return taskRuns.value.filter((run) => {
    if (runStatusFilter.value !== 'all' && run.status !== runStatusFilter.value) return false
    if (runTriggerFilter.value !== 'all' && run.triggerType !== runTriggerFilter.value) return false
    return true
  })
})

const successRate = computed(() => {
  const finished = taskRuns.value.filter((r) => r.status === 'success' || r.status === 'failed')
  if (finished.length === 0) return '—'
  const successes = finished.filter((r) => r.status === 'success').length
  return `${Math.round((successes / finished.length) * 100)}%`
})

const avgDuration = computed(() => {
  const finished = taskRuns.value.filter((r) => r.finishedAt && r.triggeredAt)
  if (finished.length === 0) return '—'
  let totalSec = 0
  let count = 0
  for (const r of finished) {
    const start = new Date(r.triggeredAt).getTime()
    const end = new Date(r.finishedAt!).getTime()
    if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
      totalSec += (end - start) / 1000
      count += 1
    }
  }
  if (count === 0) return '—'
  const avg = Math.round(totalSec / count)
  if (avg < 60) return `${avg}s`
  return `${Math.floor(avg / 60)}m ${avg % 60}s`
})

const lastRunTime = computed(() => {
  if (taskRuns.value.length === 0) return '—'
  return formatDateTime(taskRuns.value[0].triggeredAt)
})

const cronDescription = computed(() => {
  if (!task.value?.cronExpr) return ''
  return describeCron(task.value.cronExpr)
})

const nextFiveRuns = computed(() => {
  if (!task.value?.cronExpr || task.value.scheduleType !== 'cron') return []
  try {
    return calculateNextRuns(task.value.cronExpr, 5).map((d) => formatCronTime(d))
  } catch {
    return []
  }
})

async function refreshData() {
  if (!props.taskId) return
  loadingTask.value = !task.value
  loadFailed.value = false
  try {
    await Promise.all([
      tasksStore.loadTask(props.taskId),
      tasksStore.loadTaskRuns(props.taskId),
    ])
  } catch {
    if (!task.value) {
      loadFailed.value = true
    }
  } finally {
    loadingTask.value = false
  }
}

watch(
  taskRuns,
  (runs) => {
    const hasRunning = runs.some((r) => r.status === 'running')
    if (hasRunning && !pollTimer) {
      pollTimer = setInterval(() => {
        void refreshData()
      }, 3000)
    } else if (!hasRunning && pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  },
  { immediate: true },
)

watch(
  () => props.taskId,
  async (newId) => {
    if (newId) {
      runStatusFilter.value = 'all'
      runTriggerFilter.value = 'all'
      await refreshData()
    }
  },
  { immediate: true },
)

onMounted(async () => {
  await projectsStore.load()
  await refreshData()
})

onBeforeUnmount(() => {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
})

function asRun(row: unknown): TaskRun {
  return row as TaskRun
}

function goBack() {
  void router.push({ name: 'tasks' })
}

function goEdit() {
  if (!task.value) return
  void router.push({ name: 'task-edit', params: { taskId: task.value.id } })
}

async function handleToggleSchedule(enabled: boolean) {
  if (!task.value || task.value.scheduleType === 'manual') return
  togglingSchedule.value = true
  try {
    await tasksStore.updateTask(task.value.id, { scheduleEnabled: enabled })
    ElMessage.success(enabled ? '已启用自动调度' : '已暂停自动调度')
  } catch (err) {
    ElMessage.error(describeApiError(err) || '切换调度状态失败')
  } finally {
    togglingSchedule.value = false
  }
}

async function handleManualTrigger() {
  if (!task.value || triggering.value) return
  triggering.value = true
  try {
    const res = await tasksStore.triggerExecution(task.value.id, 'manual')
    ElMessage.success('已启动执行会话')
    if (res.run) {
      openRunDrawer(res.run)
    }
  } catch (err) {
    ElMessage.error(describeApiError(err) || '手动执行失败')
  } finally {
    triggering.value = false
  }
}

function openRunDrawer(run: TaskRun) {
  viewingRun.value = run
  drawerVisible.value = true
}

function handleMoreCommand(command: string) {
  if (!task.value) return
  if (command === 'duplicate') {
    draftsStore.setTaskCreateDraft({
      taskType: 'standard',
      title: `${task.value.title} (副本)`,
      description: task.value.description,
      projectId: task.value.projectId,
      backend: task.value.backend,
      model: task.value.model,
      promptText: task.value.promptTemplate,
      promptId: '',
      scheduleType: task.value.scheduleType,
      scheduledAtDate: '',
      cronShortcut: 'custom',
      customCronExpr: task.value.cronExpr || '0 9 * * *',
    })
    void router.push({ name: 'task-new' })
    return
  }
  if (command === 'toggle-status') {
    const nextStatus = task.value.status === 'disabled' ? 'active' : 'disabled'
    void tasksStore
      .updateTask(task.value.id, { status: nextStatus })
      .then(() => ElMessage.success(nextStatus === 'active' ? '已恢复任务' : '已停用任务'))
      .catch((err) => ElMessage.error(describeApiError(err) || '更新任务状态失败'))
    return
  }
  if (command === 'delete') {
    void handleDelete()
  }
}

async function handleDelete() {
  if (!task.value) return
  const target = task.value
  try {
    await ElMessageBox.confirm(
      `确定要删除任务「${target.title}」吗？任务配置与全部执行记录将被删除，且无法恢复。`,
      '删除任务',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    )
  } catch {
    return
  }
  try {
    await tasksStore.deleteTask(target.id)
    ElMessage.success('任务已删除')
    emit('deleted')
  } catch (err) {
    ElMessage.error(describeApiError(err) || '删除任务失败')
  }
}

async function copyText(text: string) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('已复制到剪贴板')
  } catch {
    ElMessage.warning('复制失败，请手动选中复制')
  }
}

async function copyPromptTemplate() {
  if (!task.value?.promptTemplate) return
  await copyText(task.value.promptTemplate)
  copiedTemplate.value = true
  setTimeout(() => {
    copiedTemplate.value = false
  }, 2000)
}
</script>

<template>
  <main v-if="task" class="task-detail-page" data-test="task-detail-view">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <el-button link size="small" :icon="ArrowLeft" class="back-btn" @click="goBack">
            任务中心
          </el-button>
          <span class="crumb-sep">/</span>
          <h1 class="page-title task-title">{{ task.title }}</h1>
          <el-tag :type="getRunStatusTagType(task.lastRunStatus)" disable-transitions>
            {{ getRunStatusLabel(task.lastRunStatus) }}
          </el-tag>
          <el-tag v-if="task.status === 'disabled'" type="info" disable-transitions>已停用</el-tag>
          <el-tag v-else-if="task.scheduleEnabled && task.scheduleType !== 'manual'" type="primary" disable-transitions>
            调度中
          </el-tag>
        </div>
        <p class="page-subtitle font-mono-inline">
          <span v-if="task.description">{{ task.description }} · </span>
          <span>{{ projectName }}</span>
          <template v-if="task.scheduleType === 'cron' && task.cronExpr">
            <span> · {{ task.cronExpr }}</span>
          </template>
          <template v-if="task.scheduleEnabled && task.nextRunAt">
            <span class="tabular-nums"> · 下次 {{ formatDateTime(task.nextRunAt) }}</span>
          </template>
        </p>
      </div>

      <div class="page-header-actions">
        <div v-if="task.scheduleType !== 'manual'" class="header-switch-wrap">
          <span class="switch-label">调度</span>
          <el-switch
            :model-value="task.scheduleEnabled"
            :loading="togglingSchedule"
            size="small"
            data-test="detail-switch-schedule"
            @update:model-value="(val) => handleToggleSchedule(Boolean(val))"
          />
        </div>
        <el-button :icon="Edit" data-test="btn-edit-task" @click="goEdit">编辑</el-button>
        <el-button
          type="primary"
          :icon="CaretRight"
          :loading="triggering"
          data-test="btn-trigger-task"
          @click="handleManualTrigger"
        >
          {{ triggering ? '启动中…' : '手动执行' }}
        </el-button>
        <el-dropdown trigger="click" @command="handleMoreCommand">
          <el-button aria-label="更多操作">
            更多<el-icon><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="duplicate">复制为新任务</el-dropdown-item>
              <el-dropdown-item command="toggle-status">
                {{ task.status === 'disabled' ? '恢复任务' : '停用任务' }}
              </el-dropdown-item>
              <el-dropdown-item command="delete" divided>
                <span class="danger-text">删除任务</span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <div class="page-tabs-bar">
      <el-tabs v-model="activeTab" class="detail-tabs">
        <el-tab-pane name="runs" :label="`执行记录 (${taskRuns.length})`" />
        <el-tab-pane name="config" label="模板与调度" />
      </el-tabs>
    </div>

    <!-- Tab 1: Execution Runs -->
    <div v-if="activeTab === 'runs'" class="page-list-body">
      <section class="run-summary-bar" aria-label="执行摘要">
        <div class="summary-cell">
          <span class="summary-label">累计执行</span>
          <span class="summary-val font-mono tabular-nums">{{ taskRuns.length }}</span>
        </div>
        <div class="summary-cell">
          <span class="summary-label">成功率</span>
          <span class="summary-val summary-val--accent font-mono tabular-nums">{{ successRate }}</span>
        </div>
        <div class="summary-cell">
          <span class="summary-label">平均耗时</span>
          <span class="summary-val font-mono tabular-nums">{{ avgDuration }}</span>
        </div>
        <div class="summary-cell">
          <span class="summary-label">最近触发</span>
          <span class="summary-val font-mono tabular-nums">{{ lastRunTime }}</span>
        </div>
      </section>

      <section class="surface-card surface-card--flush runs-card">
        <div class="list-band-toolbar runs-toolbar">
          <div class="runs-filters">
            <el-segmented
              v-model="runStatusFilter"
              :options="[
                { label: '全部', value: 'all' },
                { label: '运行中', value: 'running' },
                { label: '成功', value: 'success' },
                { label: '失败', value: 'failed' },
              ]"
            />
            <el-select v-model="runTriggerFilter" class="list-page-filter" aria-label="按触发方式筛选">
              <el-option value="all" label="全部触发" />
              <el-option value="manual" label="手动触发" />
              <el-option value="once" label="定时触发" />
              <el-option value="cron" label="周期触发" />
            </el-select>
          </div>
          <el-button link size="small" :icon="Refresh" @click="refreshData">刷新</el-button>
        </div>

        <div class="list-band-table">
          <el-table
            :data="filteredRuns"
            row-key="id"
            height="100%"
            data-test="task-runs-table"
            @row-click="(row: unknown) => openRunDrawer(asRun(row))"
          >
            <el-table-column type="expand" width="40">
              <template #default="{ row }">
                <div class="run-expand-panel">
                  <div v-if="asRun(row).error" class="expand-section">
                    <span class="expand-label expand-label--danger">失败原因</span>
                    <pre class="code-pre expand-pre">{{ asRun(row).error }}</pre>
                  </div>
                  <div v-else class="expand-section">
                    <span class="expand-label">无失败信息，完整提示词快照与会话记录请在「查看会话」中查看。</span>
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="批次" width="76">
              <template #default="{ row }">
                <span data-test="task-run-row" class="font-mono tabular-nums cell-muted">#{{ asRun(row).id }}</span>
              </template>
            </el-table-column>

            <el-table-column label="触发方式" width="96">
              <template #default="{ row }">
                <span>{{ getTriggerTypeLabel(asRun(row).triggerType) }}</span>
              </template>
            </el-table-column>

            <el-table-column label="状态" width="92">
              <template #default="{ row }">
                <el-tag :type="getRunStatusTagType(asRun(row).status)" disable-transitions>
                  {{ getRunStatusLabel(asRun(row).status) }}
                </el-tag>
              </template>
            </el-table-column>

            <el-table-column label="触发时间" width="148">
              <template #default="{ row }">
                <span class="font-mono tabular-nums cell-muted">{{ formatDateTime(asRun(row).triggeredAt) }}</span>
              </template>
            </el-table-column>

            <el-table-column label="耗时" width="92" align="right">
              <template #default="{ row }">
                <span class="font-mono tabular-nums cell-muted">{{ formatRunDuration(asRun(row)) }}</span>
              </template>
            </el-table-column>

            <el-table-column label="会话 / 错误摘要" min-width="220">
              <template #default="{ row }">
                <div v-if="asRun(row).status === 'failed' && asRun(row).error" class="cell-error truncate" :title="asRun(row).error">
                  {{ asRun(row).error }}
                </div>
                <div v-else class="cell-session" @click.stop>
                  <code class="session-id-chip font-mono">{{ asRun(row).sessionId }}</code>
                  <el-button link size="small" :icon="CopyDocument" title="复制会话 ID" @click="copyText(asRun(row).sessionId)" />
                </div>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="100" align="right" fixed="right">
              <template #default="{ row }">
                <el-button
                  link
                  size="small"
                  type="primary"
                  data-test="btn-view-session"
                  @click.stop="openRunDrawer(asRun(row))"
                >
                  查看会话
                </el-button>
              </template>
            </el-table-column>

            <template #empty>
              <ListEmptyState
                :state="taskRuns.length > 0 ? 'filtered' : 'empty'"
                :icon="VideoPlay"
                :title="taskRuns.length > 0 ? '无匹配的运行记录' : '暂无执行记录'"
                :hint="taskRuns.length > 0 ? '请调整筛选条件重试' : '点击立即执行，系统将使用该模板启动一次独立的 Agent 会话。'"
                @reset="() => { runStatusFilter = 'all'; runTriggerFilter = 'all' }"
              >
                <el-button type="primary" size="small" :icon="VideoPlay" :loading="triggering" @click="handleManualTrigger">
                  立即执行
                </el-button>
              </ListEmptyState>
            </template>
          </el-table>
        </div>
      </section>
    </div>

    <!-- Tab 2: Template & Schedule Config -->
    <div v-else class="page-scroll-body">
      <div class="form-measure config-stack">
        <section class="surface-card">
          <header class="surface-card-head">
            <h2 class="surface-card-title">01 执行环境与模型</h2>
            <p class="surface-card-desc">每次执行任务时使用的目标项目、Agent 后端与模型</p>
          </header>
          <div class="kv-grid">
            <div class="kv-row">
              <span class="kv-label">关联项目</span>
              <span class="kv-val">
                {{ projectName }}
                <span v-if="project?.path" class="kv-path font-mono">{{ project.path }}</span>
              </span>
            </div>
            <div class="kv-row">
              <span class="kv-label">Agent 后端</span>
              <span class="kv-val"><BackendTag :backend="task.backend" /></span>
            </div>
            <div class="kv-row">
              <span class="kv-label">运行模型</span>
              <span class="kv-val font-mono">{{ task.model }}</span>
            </div>
            <div class="kv-row">
              <span class="kv-label">任务状态</span>
              <span class="kv-val">
                <el-tag :type="task.status === 'disabled' ? 'info' : 'success'" disable-transitions>
                  {{ task.status === 'disabled' ? '已停用' : '正常' }}
                </el-tag>
              </span>
            </div>
          </div>
        </section>

        <section class="surface-card">
          <header class="surface-card-head surface-card-head-split">
            <div>
              <h2 class="surface-card-title">02 调度规则与未来触发预览</h2>
              <p class="surface-card-desc">当前触发策略及接下来预期的运行时间点</p>
            </div>
            <el-tag :type="task.scheduleEnabled && task.scheduleType !== 'manual' ? 'primary' : 'info'" disable-transitions>
              {{ task.scheduleType === 'manual' ? '仅手动触发' : task.scheduleEnabled ? '调度已启用' : '调度已暂停' }}
            </el-tag>
          </header>
          <div class="kv-grid">
            <div class="kv-row">
              <span class="kv-label">调度模式</span>
              <span class="kv-val">{{ getScheduleTypeLabel(task.scheduleType) }}</span>
            </div>
            <template v-if="task.scheduleType === 'cron'">
              <div class="kv-row">
                <span class="kv-label">Cron 表达式</span>
                <span class="kv-val kv-cron">
                  <code class="cron-chip font-mono">{{ task.cronExpr }}</code>
                  <span v-if="cronDescription" class="field-hint">{{ cronDescription }}</span>
                </span>
              </div>
              <div v-if="nextFiveRuns.length" class="kv-row">
                <span class="kv-label">未来 5 次触发</span>
                <ul class="next-runs-list font-mono tabular-nums">
                  <li v-for="(t, i) in nextFiveRuns" :key="i">{{ t }}</li>
                </ul>
              </div>
            </template>
            <template v-else-if="task.scheduleType === 'once'">
              <div class="kv-row">
                <span class="kv-label">定时触发时间</span>
                <span class="kv-val font-mono tabular-nums">{{ formatDateTime(task.scheduledAt) }}</span>
              </div>
            </template>
          </div>
        </section>

        <section class="surface-card">
          <header class="surface-card-head surface-card-head-split">
            <div>
              <h2 class="surface-card-title">03 执行提示词模板</h2>
              <p class="surface-card-desc">启动新会话时自动发送给 Agent 的提示词内容</p>
            </div>
            <el-button link size="small" :icon="CopyDocument" @click="copyPromptTemplate">
              {{ copiedTemplate ? '已复制' : '复制模板' }}
            </el-button>
          </header>
          <pre class="code-pre template-pre">{{ task.promptTemplate }}</pre>
        </section>
      </div>
    </div>

    <TaskRunDrawer
      v-model:visible="drawerVisible"
      :task-title="task.title"
      :project-id="task.projectId"
      :backend="task.backend"
      :model="task.model"
      :run="viewingRun"
    />
  </main>

  <main v-else-if="!loadingTask && loadFailed" class="task-detail-page" data-test="task-not-found">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <el-button link size="small" :icon="ArrowLeft" class="back-btn" @click="goBack">
            任务中心
          </el-button>
          <span class="crumb-sep">/</span>
          <h1 class="page-title">任务不存在</h1>
        </div>
      </div>
    </header>
    <div class="page-list-body">
      <section class="surface-card not-found-card">
        <ListEmptyState
          state="empty"
          title="未找到该任务"
          hint="该任务可能已被删除或链接有误。"
        >
          <el-button type="primary" size="small" @click="goBack">返回任务中心</el-button>
        </ListEmptyState>
      </section>
    </div>
  </main>
</template>

<style scoped>
.task-detail-page {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--color-bg);
}

.back-btn {
  padding: 0;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.crumb-sep {
  font-size: var(--text-size-13);
  color: var(--color-border-strong);
}

.header-switch-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-right: 4px;
}

.switch-label {
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.danger-text {
  color: var(--color-danger);
}

.detail-tabs {
  width: 100%;
}

.run-summary-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  flex: none;
  margin-bottom: 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.summary-cell {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
  border-right: 1px solid var(--color-border);
}

.summary-cell:last-child {
  border-right: none;
}

.summary-label {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.summary-val {
  font-size: var(--text-size-14);
  font-weight: 600;
  color: var(--color-text);
}

.summary-val--accent {
  color: var(--color-accent);
}

.runs-card {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.runs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.runs-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cell-muted {
  color: var(--color-text-muted);
}

.cell-error {
  font-size: var(--text-size-12);
  color: var(--color-danger);
}

.cell-session {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.session-id-chip {
  padding: 0 6px;
  height: 18px;
  line-height: 16px;
  display: inline-block;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.run-expand-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 16px;
  background: var(--color-surface-muted);
}

.expand-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.expand-label {
  font-size: var(--text-size-11);
  font-weight: 500;
  color: var(--color-text-muted);
}

.expand-label--danger {
  color: var(--color-danger);
}

.expand-pre {
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--color-surface);
}

.config-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.kv-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.kv-row {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  gap: 12px;
  align-items: start;
  font-size: var(--text-size-12);
}

.kv-label {
  color: var(--color-text-muted);
}

.kv-val {
  color: var(--color-text);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.kv-path {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.kv-cron {
  align-items: center;
}

.cron-chip {
  padding: 0 6px;
  height: 18px;
  line-height: 16px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text);
}

.next-runs-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--text-size-12);
  color: var(--color-text);
}

.template-pre {
  max-height: 360px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}

.not-found-card {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 960px) {
  .run-summary-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .summary-cell:nth-child(2) {
    border-right: none;
  }

  .summary-cell:nth-child(1),
  .summary-cell:nth-child(2) {
    border-bottom: 1px solid var(--color-border);
  }
}
</style>
