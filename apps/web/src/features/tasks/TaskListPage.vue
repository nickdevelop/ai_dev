<script setup lang="ts">
// TaskListPage: Type 01 full-width task overview & scheduler console.
// Displays a compact 4-metric clickable bar, filter toolbar, full-width task
// table with inline schedule toggle and quick run action, plus pagination.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  ArrowRight,
  Calendar,
  Clock,
  Comment,
  Plus,
  Refresh,
} from '@element-plus/icons-vue'
import { describeApiError } from '../../api/client'
import type { Task, TaskRun } from '../../api/tasks'
import BackendIcon from '../../shared/components/BackendIcon.vue'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import ListToolbar from '../../shared/components/ListToolbar.vue'
import { useAgentsStore } from '../../stores/agents'
import { useProjectsStore } from '../../stores/projects'
import { useTasksStore } from '../../stores/tasks'
import {
  formatDateTime,
  getRunStatusLabel,
  getRunStatusTagType,
  getScheduleTypeLabel,
} from './status'
import TaskRunDrawer from './TaskRunDrawer.vue'

type StatusFilter = 'all' | 'scheduled' | 'running' | 'failed'

const router = useRouter()
const agentsStore = useAgentsStore()
const tasksStore = useTasksStore()
const projectsStore = useProjectsStore()

const statusFilter = ref<StatusFilter>('all')
const projectFilter = ref<string>('all')
const scheduleFilter = ref<string>('all')
const keywordDraft = ref('')
const keywordApplied = ref('')

const currentPage = ref(1)
const pageSize = ref(20)

const togglingIds = ref<Set<number>>(new Set())
const triggeringId = ref<number | null>(null)

// Run Drawer state (when user clicks "执行" directly from the list)
const drawerVisible = ref(false)
const drawerTask = ref<Task | null>(null)
const drawerRun = ref<TaskRun | null>(null)

let pollTimer: ReturnType<typeof setInterval> | null = null

onMounted(async () => {
  await Promise.all([projectsStore.load(), tasksStore.loadTasks()])
})

onBeforeUnmount(() => {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
})

// Auto-poll while any task is currently running
watch(
  () => tasksStore.tasks.some((t) => t.lastRunStatus === 'running'),
  (hasRunning) => {
    if (hasRunning && !pollTimer) {
      pollTimer = setInterval(() => {
        void tasksStore.loadTasks()
      }, 4000)
    } else if (!hasRunning && pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  },
  { immediate: true },
)

const totalCount = computed(() => tasksStore.tasks.length)
const scheduledCount = computed(
  () => tasksStore.tasks.filter((t) => t.scheduleType !== 'manual' && t.scheduleEnabled).length,
)
const runningCount = computed(
  () => tasksStore.tasks.filter((t) => t.lastRunStatus === 'running').length,
)
const failedCount = computed(
  () => tasksStore.tasks.filter((t) => t.lastRunStatus === 'failed').length,
)

const projectOptions = computed(() => {
  const list = Array.isArray(projectsStore.projects) ? projectsStore.projects : []
  return [
    { value: 'all', label: `全部项目 (${list.length})` },
    ...list.map((p) => ({ value: String(p.id), label: p.name })),
  ]
})

const filteredTasks = computed(() => {
  const kw = keywordApplied.value.trim().toLowerCase()
  return tasksStore.tasks.filter((t) => {
    if (statusFilter.value === 'scheduled' && !(t.scheduleType !== 'manual' && t.scheduleEnabled)) {
      return false
    }
    if (statusFilter.value === 'running' && t.lastRunStatus !== 'running') {
      return false
    }
    if (statusFilter.value === 'failed' && t.lastRunStatus !== 'failed') {
      return false
    }
    if (projectFilter.value !== 'all' && String(t.projectId) !== projectFilter.value) {
      return false
    }
    if (scheduleFilter.value !== 'all' && t.scheduleType !== scheduleFilter.value) {
      return false
    }
    if (kw) {
      const hitTitle = t.title.toLowerCase().includes(kw)
      const hitDesc = t.description?.toLowerCase().includes(kw)
      const hitCron = t.cronExpr?.toLowerCase().includes(kw)
      if (!hitTitle && !hitDesc && !hitCron) return false
    }
    return true
  })
})

const hasActiveFilter = computed(
  () =>
    statusFilter.value !== 'all' ||
    projectFilter.value !== 'all' ||
    scheduleFilter.value !== 'all' ||
    keywordApplied.value.trim() !== '',
)

const pagedTasks = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return filteredTasks.value.slice(start, start + pageSize.value)
})

watch(
  [statusFilter, projectFilter, scheduleFilter, keywordApplied],
  () => {
    currentPage.value = 1
  },
)

watch(
  () => filteredTasks.value.length,
  (len) => {
    const maxPage = Math.max(1, Math.ceil(len / pageSize.value))
    if (currentPage.value > maxPage) {
      currentPage.value = maxPage
    }
  },
)

function asTask(row: unknown): Task {
  return row as Task
}

function getProjectName(projectId: number): string {
  return projectsStore.byId(projectId)?.name ?? `项目 #${projectId}`
}

function setStatusFilter(val: StatusFilter) {
  statusFilter.value = statusFilter.value === val && val !== 'all' ? 'all' : val
}

function applySearch() {
  keywordApplied.value = keywordDraft.value
}

function resetFilters() {
  statusFilter.value = 'all'
  projectFilter.value = 'all'
  scheduleFilter.value = 'all'
  keywordDraft.value = ''
  keywordApplied.value = ''
}

function goDetail(task: Task) {
  void router.push({ name: 'task-detail', params: { taskId: task.id } })
}

function goEdit(task: Task) {
  void router.push({ name: 'task-edit', params: { taskId: task.id } })
}

function goCreate() {
  void router.push({ name: 'task-new' })
}

async function handleRefresh() {
  await Promise.all([projectsStore.load(), tasksStore.loadTasks()])
}

async function handleToggleSchedule(task: Task, enabled: boolean) {
  if (task.scheduleType === 'manual') return
  const nextSet = new Set(togglingIds.value)
  nextSet.add(task.id)
  togglingIds.value = nextSet
  try {
    await tasksStore.updateTask(task.id, { scheduleEnabled: enabled })
    ElMessage.success(enabled ? '已启用自动调度' : '已暂停自动调度')
  } catch (err) {
    ElMessage.error(describeApiError(err) || '切换调度状态失败')
  } finally {
    const doneSet = new Set(togglingIds.value)
    doneSet.delete(task.id)
    togglingIds.value = doneSet
  }
}

async function handleTrigger(task: Task) {
  if (triggeringId.value !== null) return
  triggeringId.value = task.id
  try {
    const res = await tasksStore.triggerExecution(task.id, 'manual')
    ElMessage.success(`已触发任务「${task.title}」`)
    if (res.run) {
      drawerTask.value = task
      drawerRun.value = res.run
      drawerVisible.value = true
    }
  } catch (err) {
    ElMessage.error(describeApiError(err) || '触发任务失败')
  } finally {
    triggeringId.value = null
  }
}

async function handleMoreCommand(command: string, task: Task) {
  if (command === 'toggle-status') {
    const nextStatus = task.status === 'disabled' ? 'active' : 'disabled'
    try {
      await tasksStore.updateTask(task.id, { status: nextStatus })
      ElMessage.success(nextStatus === 'active' ? '已恢复任务' : '已停用任务')
    } catch (err) {
      ElMessage.error(describeApiError(err) || '更新任务状态失败')
    }
    return
  }
  if (command === 'delete') {
    try {
      await ElMessageBox.confirm(
        `确定要删除任务「${task.title}」吗？任务配置与全部执行记录将被删除，且无法恢复。`,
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
      await tasksStore.deleteTask(task.id)
      ElMessage.success('任务已删除')
    } catch (err) {
      ElMessage.error(describeApiError(err) || '删除任务失败')
    }
  }
}

const emptyStateKind = computed<'loading' | 'filtered' | 'empty'>(() => {
  if (tasksStore.loading && tasksStore.tasks.length === 0) return 'loading'
  if (hasActiveFilter.value) return 'filtered'
  return 'empty'
})
</script>

<template>
  <main class="tasks-page" data-test="tasks-list-page">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">任务中心</h1>
        </div>
        <p class="page-subtitle">将 Agent 会话模板化，按需、定时或 Cron 周期自动执行</p>
      </div>

      <div class="page-header-actions">
        <el-button :icon="Refresh" :loading="tasksStore.loading" data-test="btn-refresh-tasks" @click="handleRefresh">
          刷新
        </el-button>
        <el-button type="primary" :icon="Plus" data-test="btn-header-new-task" @click="goCreate">
          新建任务
        </el-button>
      </div>
    </header>

    <!-- Genuine empty library: Type 05 focused welcome card -->
    <div v-if="!tasksStore.loading && totalCount === 0" class="focused-stage" data-test="empty-workbench">
      <div class="focused-card focused-card--wide">
        <header class="focused-card-head">
          <span class="stage-glyph" aria-hidden="true">
            <el-icon :size="18"><Clock /></el-icon>
          </span>
          <span class="stage-tag">自动化会话中枢</span>
          <h2 class="stage-title">还没有自动化任务</h2>
          <p class="stage-desc">
            将常用的巡检、总结、审查或发布提示词固化为可复用模板，支持手动触发、单次定时或标准 Cron 周期循环运行。
          </p>
        </header>

        <div class="focused-card-body">
          <div class="option-card-grid feature-grid">
            <div class="option-card-item feature-card">
              <span class="feature-title"><el-icon :size="13"><Calendar /></el-icon>会话模板化</span>
              <p class="feature-desc">预设项目环境、Agent 后端、模型与提示词，确保每次执行结果一致。</p>
            </div>
            <div class="option-card-item feature-card">
              <span class="feature-title"><el-icon :size="13"><Clock /></el-icon>灵活调度策略</span>
              <p class="feature-desc">支持手动、未来时间点定时触发，或 5/6/7 段 Cron 周期巡检。</p>
            </div>
            <div class="option-card-item feature-card">
              <span class="feature-title"><el-icon :size="13"><Comment /></el-icon>可回溯执行记录</span>
              <p class="feature-desc">每次运行保存独立对话、失败原因与当次提示词快照，随时复盘。</p>
            </div>
          </div>
        </div>

        <footer class="stage-footer">
          <span>创建后即可在总览表中启停调度、一键触发与排查日志</span>
          <el-button type="primary" size="small" :icon="ArrowRight" data-test="btn-create-first-task" @click="goCreate">
            创建第一个任务
          </el-button>
        </footer>
      </div>
    </div>

    <!-- Main Type 01 table overview -->
    <div v-else class="page-list-body">
      <!-- Compact clickable 4-metric bar -->
      <section class="task-stat-bar" aria-label="任务状态概览">
        <button
          type="button"
          class="stat-cell"
          :class="{ 'is-active': statusFilter === 'all' }"
          @click="setStatusFilter('all')"
        >
          <span class="stat-label">全部任务</span>
          <span class="stat-value font-mono tabular-nums">{{ totalCount }}</span>
        </button>
        <button
          type="button"
          class="stat-cell"
          :class="{ 'is-active': statusFilter === 'scheduled' }"
          @click="setStatusFilter('scheduled')"
        >
          <span class="stat-label">调度启用中</span>
          <span class="stat-value font-mono tabular-nums">{{ scheduledCount }}</span>
        </button>
        <button
          type="button"
          class="stat-cell"
          :class="{ 'is-active': statusFilter === 'running', 'is-accent': runningCount > 0 }"
          @click="setStatusFilter('running')"
        >
          <span class="stat-label">正在运行</span>
          <span class="stat-value font-mono tabular-nums">{{ runningCount }}</span>
        </button>
        <button
          type="button"
          class="stat-cell"
          :class="{ 'is-active': statusFilter === 'failed', 'is-danger': failedCount > 0 }"
          @click="setStatusFilter('failed')"
        >
          <span class="stat-label">最近失败</span>
          <span class="stat-value font-mono tabular-nums">{{ failedCount }}</span>
        </button>
      </section>

      <!-- Three-band L1 table card -->
      <section class="surface-card surface-card--flush list-card">
        <div class="list-band-toolbar">
          <ListToolbar
            v-model:keyword="keywordDraft"
            placeholder="任务名 / Cron"
            hint="搜索任务名称、描述或 Cron 表达式"
            @search="applySearch"
            @reset="resetFilters"
          >
            <template #actions>
              <el-segmented
                v-model="statusFilter"
                :options="[
                  { label: '全部', value: 'all' },
                  { label: '调度中', value: 'scheduled' },
                  { label: '运行中', value: 'running' },
                  { label: '失败', value: 'failed' },
                ]"
                data-test="status-segmented"
              />
            </template>

            <template #filters>
              <el-select
                v-model="projectFilter"
                class="list-page-filter"
                aria-label="按项目筛选"
                data-test="filter-project"
              >
                <el-option
                  v-for="opt in projectOptions"
                  :key="opt.value"
                  :value="opt.value"
                  :label="opt.label"
                />
              </el-select>

              <el-select
                v-model="scheduleFilter"
                class="list-page-filter"
                aria-label="按调度方式筛选"
                data-test="filter-schedule"
              >
                <el-option value="all" label="全部方式" />
                <el-option value="manual" label="手动执行" />
                <el-option value="once" label="定时单次" />
                <el-option value="cron" label="Cron 周期" />
              </el-select>
            </template>
          </ListToolbar>
        </div>

        <div class="list-band-table">
          <el-table
            :data="pagedTasks"
            row-key="id"
            height="100%"
            data-test="tasks-table"
            @row-click="(row: unknown) => goDetail(asTask(row))"
          >
            <el-table-column label="任务名称" min-width="220">
              <template #default="{ row }">
                <div class="cell-task-main">
                  <div class="cell-task-title-row">
                    <span class="cell-task-title" :class="{ 'is-disabled': asTask(row).status === 'disabled' }">
                      {{ asTask(row).title }}
                    </span>
                    <el-tag v-if="asTask(row).status === 'disabled'" type="info" disable-transitions>已停用</el-tag>
                  </div>
                  <span v-if="asTask(row).description" class="cell-task-desc">{{ asTask(row).description }}</span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="关联项目" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="cell-text">{{ getProjectName(asTask(row).projectId) }}</span>
              </template>
            </el-table-column>

            <el-table-column label="执行引擎" min-width="150" show-overflow-tooltip>
              <template #default="{ row }">
                <div class="cell-engine">
                  <BackendIcon :backend="asTask(row).backend" size="sm" />
                  <span class="font-mono cell-muted truncate">{{ asTask(row).model || agentsStore.backendLabel(asTask(row).backend || 'builtin') }}</span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="调度规则 / 下次执行" min-width="190">
              <template #default="{ row }">
                <div class="cell-schedule">
                  <span v-if="asTask(row).scheduleType === 'cron'" class="cron-chip font-mono">
                    {{ asTask(row).cronExpr }}
                  </span>
                  <span v-else class="cell-text">
                    {{ getScheduleTypeLabel(asTask(row).scheduleType) }}
                  </span>
                  <span v-if="asTask(row).scheduleEnabled && asTask(row).nextRunAt" class="cell-sub font-mono tabular-nums">
                    下次 {{ formatDateTime(asTask(row).nextRunAt) }}
                  </span>
                  <span v-else-if="asTask(row).scheduleType === 'once' && asTask(row).scheduledAt" class="cell-sub font-mono tabular-nums">
                    {{ formatDateTime(asTask(row).scheduledAt) }}
                  </span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="调度" width="84" align="center">
              <template #default="{ row }">
                <div @click.stop>
                  <el-switch
                    v-if="asTask(row).scheduleType !== 'manual'"
                    :model-value="asTask(row).scheduleEnabled"
                    :loading="togglingIds.has(asTask(row).id)"
                    size="small"
                    :aria-label="`切换「${asTask(row).title}」自动调度`"
                    data-test="switch-schedule-enabled"
                    @update:model-value="(val) => handleToggleSchedule(asTask(row), Boolean(val))"
                  />
                  <span v-else class="cell-muted" title="手动触发任务不支持自动调度">—</span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="最近状态" min-width="148">
              <template #default="{ row }">
                <div class="cell-last-run">
                  <el-tag :type="getRunStatusTagType(asTask(row).lastRunStatus)" disable-transitions>
                    {{ getRunStatusLabel(asTask(row).lastRunStatus) }}
                  </el-tag>
                  <span v-if="asTask(row).lastRunAt" class="cell-sub font-mono tabular-nums">
                    {{ formatDateTime(asTask(row).lastRunAt) }}
                  </span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="168" align="right" fixed="right">
              <template #default="{ row }">
                <div class="cell-actions" @click.stop>
                  <el-button
                    link
                    size="small"
                    type="primary"
                    :loading="triggeringId === asTask(row).id"
                    data-test="btn-row-trigger"
                    @click="handleTrigger(asTask(row))"
                  >
                    执行
                  </el-button>
                  <el-button
                    link
                    size="small"
                    data-test="btn-row-detail"
                    @click="goDetail(asTask(row))"
                  >
                    详情
                  </el-button>
                  <el-button
                    link
                    size="small"
                    data-test="btn-row-edit"
                    @click="goEdit(asTask(row))"
                  >
                    编辑
                  </el-button>
                  <el-dropdown
                    trigger="click"
                    @command="(cmd: string) => handleMoreCommand(cmd, asTask(row))"
                  >
                    <el-button link size="small" aria-label="更多操作">
                      更多<el-icon><ArrowDown /></el-icon>
                    </el-button>
                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item command="toggle-status">
                          {{ asTask(row).status === 'disabled' ? '恢复任务' : '停用任务' }}
                        </el-dropdown-item>
                        <el-dropdown-item command="delete" divided>
                          <span class="danger-text">删除任务</span>
                        </el-dropdown-item>
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>
                </div>
              </template>
            </el-table-column>

            <template #empty>
              <ListEmptyState
                :state="emptyStateKind"
                :icon="Clock"
                :title="emptyStateKind === 'filtered' ? '未找到匹配的任务' : '暂无任务'"
                :hint="emptyStateKind === 'filtered' ? '请调整筛选条件或清空关键词后重试' : ''"
                @reset="resetFilters"
              />
            </template>
          </el-table>
        </div>

        <footer class="list-band-footer">
          <el-pagination
            v-model:current-page="currentPage"
            v-model:page-size="pageSize"
            size="small"
            background
            layout="total, sizes, prev, pager, next"
            :page-sizes="[10, 20, 50]"
            :total="filteredTasks.length"
          />
        </footer>
      </section>
    </div>

    <TaskRunDrawer
      v-model:visible="drawerVisible"
      :task-title="drawerTask?.title ?? ''"
      :project-id="drawerTask?.projectId ?? 0"
      :backend="drawerTask?.backend"
      :model="drawerTask?.model"
      :run="drawerRun"
    />
  </main>
</template>

<style scoped>
.tasks-page {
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

.task-stat-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  flex: none;
  margin-bottom: 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.stat-cell {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
  border: none;
  border-right: 1px solid var(--color-border);
  border-bottom: 2px solid transparent;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease-out, border-color 0.12s ease-out;
}

.stat-cell:last-child {
  border-right: none;
}

.stat-cell:hover {
  background: var(--color-surface-muted);
}

.stat-cell.is-active {
  background: var(--color-surface-muted);
  border-bottom-color: var(--color-accent);
}

.stat-label {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.stat-value {
  font-size: var(--text-size-20);
  font-weight: 600;
  line-height: 1.1;
  color: var(--color-text);
}

.stat-cell.is-accent .stat-value {
  color: var(--color-accent);
}

.stat-cell.is-danger .stat-value {
  color: var(--color-danger);
}

.list-card {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.cell-task-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  line-height: 1.3;
  cursor: pointer;
}

.cell-task-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cell-task-title {
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-task-title.is-disabled {
  color: var(--color-text-muted);
  text-decoration: line-through;
}

.cell-task-desc {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-text {
  font-size: var(--text-size-12);
  color: var(--color-text);
}

.cell-muted {
  color: var(--color-text-muted);
}

.cell-sub {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.cell-engine {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  font-size: var(--text-size-12);
}

.cell-schedule,
.cell-last-run {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  min-width: 0;
  line-height: 1.3;
}

.cron-chip {
  display: inline-block;
  padding: 0 6px;
  height: 18px;
  line-height: 16px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text);
}

.cell-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}

.danger-text {
  color: var(--color-danger);
}

/* Type 05 empty welcome card */
.stage-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  margin-bottom: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-accent);
}

.stage-tag {
  display: block;
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text);
}

.stage-title {
  margin: 8px 0 0;
  font-size: var(--text-size-20);
  font-weight: 600;
  letter-spacing: -0.012em;
  line-height: 1.3;
  color: var(--color-text);
}

.stage-desc {
  margin: 4px 0 0;
  font-size: var(--text-size-12);
  line-height: 1.6;
  color: var(--color-text-muted);
}

.feature-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.feature-card {
  gap: 6px;
}

.feature-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.feature-desc {
  margin: 0;
  font-size: var(--text-size-11);
  line-height: 1.6;
  color: var(--color-text-muted);
}

.stage-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

@media (max-width: 960px) {
  .task-stat-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .stat-cell:nth-child(2) {
    border-right: none;
  }

  .stat-cell:nth-child(1),
  .stat-cell:nth-child(2) {
    border-bottom: 1px solid var(--color-border);
  }

  .feature-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
