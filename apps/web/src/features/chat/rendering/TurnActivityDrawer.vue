<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import {
  getSessionTurnActivity,
  type ProgressStep,
  type TurnActivityResponse,
  type TurnProgress,
} from '../../../api/sessions'
import { describeApiError } from '../../../api/client'
import EditDiffBody from './EditDiffBody.vue'
import ToolOutput from './ToolOutput.vue'

const props = defineProps<{
  visible: boolean
  projectId: number
  sessionId: string
  turnId?: string
  running?: boolean
  turnProgress?: TurnProgress | null
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  'open-diff': [path: string]
}>()

const loading = ref(false)
const error = ref('')
const activity = ref<TurnActivityResponse | null>(null)
let pollTimer: ReturnType<typeof setTimeout> | null = null
let inFlightRequest: Promise<void> | null = null
let activeRequestSeq = 0

function clearPollTimer() {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

async function fetchActivity(silent = false) {
  if (!props.projectId || !props.sessionId) return
  if (silent && inFlightRequest) {
    return inFlightRequest
  }
  if (!silent) {
    loading.value = true
    error.value = ''
  }
  const seq = ++activeRequestSeq
  const req = (async () => {
    try {
      const next = await getSessionTurnActivity(props.projectId, props.sessionId, props.turnId)
      if (seq === activeRequestSeq) {
        activity.value = next
      }
    } catch (err) {
      if (!silent && seq === activeRequestSeq) {
        error.value = describeApiError(err)
      }
    } finally {
      if (!silent && seq === activeRequestSeq) {
        loading.value = false
      }
      if (seq === activeRequestSeq) {
        inFlightRequest = null
      }
    }
  })()
  inFlightRequest = req
  return req
}

watch(
  () => [props.visible, props.projectId, props.sessionId, props.turnId] as const,
  ([vis]) => {
    clearPollTimer()
    if (vis) {
      void fetchActivity(false)
    }
  },
  { immediate: true },
)

watch(
  () => [
    props.running,
    props.turnProgress?.totalSteps,
    props.turnProgress?.completedSteps,
    props.turnProgress?.phase,
  ] as const,
  ([running], prev) => {
    if (!props.visible) {
      clearPollTimer()
      return
    }
    const wasRunning = prev?.[0] === true
    if (!running) {
      clearPollTimer()
      if (wasRunning) {
        void fetchActivity(true)
      }
      return
    }
    if (!pollTimer) {
      pollTimer = setTimeout(() => {
        pollTimer = null
        if (props.visible) {
          void fetchActivity(true)
        }
      }, 600)
    }
  },
)

onUnmounted(() => {
  clearPollTimer()
})

const steps = computed<ProgressStep[]>(() => (Array.isArray(activity.value?.steps) ? activity.value.steps : []))

function actionLabel(step: ProgressStep): string {
  if (step.kind === 'thinking') return '思考'
  switch (step.action) {
    case 'read':
      return '读取'
    case 'edit':
      return '修改'
    case 'command':
      return '执行'
    case 'search':
      return '搜索'
    case 'fetch':
      return '获取'
    case 'skill':
      return '技能'
    case 'subagent':
      return '子任务'
    case 'question':
      return '确认'
    default:
      return step.toolName || '工具'
  }
}

function statusType(status: string): 'success' | 'danger' | 'info' {
  if (status === 'error') return 'danger'
  if (status === 'done') return 'success'
  return 'info'
}

function statusText(status: string): string {
  if (status === 'error') return '失败'
  if (status === 'done') return '完成'
  return '执行中'
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function formatInput(input?: string): string {
  if (!input) return ''
  try {
    return JSON.stringify(JSON.parse(input), null, 2)
  } catch {
    return input
  }
}
</script>

<template>
  <el-drawer
    :model-value="props.visible"
    title="执行过程明细"
    size="480px"
    append-to-body
    destroy-on-close
    data-test="turn-activity-drawer"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="turn-activity-body">
      <div v-if="activity" class="turn-activity-meta">
        <div class="turn-activity-meta-left">
          <el-tag size="small" :type="activity.phase === 'started' ? 'primary' : 'success'">
            {{ activity.phase === 'started' ? '执行中' : '已结束' }}
          </el-tag>
          <span class="meta-stat">{{ steps.length }} 步</span>
          <span v-if="formatDuration(activity.durationMs)" class="meta-stat">
            耗时 {{ formatDuration(activity.durationMs) }}
          </span>
        </div>
        <div class="turn-activity-meta-right">
          <el-tag size="small" type="info">
            {{ activity.source === 'live' ? '实时投影' : '历史回溯' }}
          </el-tag>
          <el-button size="small" text @click="fetchActivity(false)">刷新</el-button>
        </div>
      </div>

      <div
        v-if="(activity?.changes?.files?.length ?? 0) > 0"
        class="drawer-changes-box"
        data-test="drawer-turn-changes"
      >
        <div class="drawer-changes-head">
          <span>本轮变更文件 ({{ activity?.changes?.files?.length ?? 0 }})</span>
          <span class="drawer-changes-stat">
            +{{ activity?.changes?.totalAdditions ?? 0 }} / -{{ activity?.changes?.totalDeletions ?? 0 }}
          </span>
        </div>
        <div class="drawer-changes-list">
          <button
            v-for="file in activity?.changes?.files ?? []"
            :key="file.path"
            type="button"
            class="drawer-change-chip"
            :title="`查看 Diff: ${file.path}`"
            @click="emit('open-diff', file.path)"
          >
            <span class="chip-path">{{ file.path }}</span>
            <span v-if="file.additions > 0 || file.deletions > 0" class="chip-diff">
              +{{ file.additions }}/-{{ file.deletions }}
            </span>
          </button>
        </div>
      </div>

      <el-skeleton v-if="loading && !activity" :rows="5" animated />

      <p v-else-if="error" class="activity-error" role="alert">
        {{ error }}
      </p>

      <p v-else-if="steps.length === 0" class="activity-empty">
        当前轮次暂无思考或工具调用记录。
      </p>

      <ol v-else class="activity-steps">
        <li
          v-for="(step, idx) in steps"
          :key="step.id"
          class="activity-step"
          :data-test="`activity-step-${idx}`"
        >
          <details :open="step.status === 'running' || step.status === 'error'">
            <summary class="step-summary">
              <div class="step-summary-left">
                <span class="step-index">#{{ idx + 1 }}</span>
                <span class="step-action">{{ actionLabel(step) }}</span>
                <code v-if="step.target" class="step-target" :title="step.target">{{ step.target }}</code>
              </div>
              <div class="step-summary-right">
                <span v-if="formatDuration(step.durationMs)" class="step-duration">
                  {{ formatDuration(step.durationMs) }}
                </span>
                <el-tag size="small" :type="statusType(step.status)">
                  {{ statusText(step.status) }}
                </el-tag>
              </div>
            </summary>

            <div class="step-detail">
              <div v-if="step.inputPreview" class="step-section">
                <div class="step-section-title">输入参数</div>
                <pre class="step-pre">{{ formatInput(step.inputPreview) }}</pre>
              </div>

              <div v-if="step.diffs && step.diffs.length > 0" class="step-section">
                <div class="step-section-title">文件差异</div>
                <EditDiffBody
                  v-for="diff in step.diffs"
                  :key="diff.file"
                  :diff="{
                    file: diff.file,
                    patch: diff.patch,
                    additions: diff.additions,
                    deletions: diff.deletions,
                  }"
                />
              </div>

              <div v-else-if="step.outputPreview" class="step-section">
                <div class="step-section-title">{{ step.kind === 'thinking' ? '思考内容' : '输出结果' }}</div>
                <ToolOutput :text="step.outputPreview" :is-error="step.status === 'error'" />
              </div>
            </div>
          </details>
        </li>
      </ol>
    </div>
  </el-drawer>
</template>

<style scoped>
.turn-activity-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.turn-activity-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border);
}

.turn-activity-meta-left,
.turn-activity-meta-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.meta-stat {
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.drawer-changes-box {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.drawer-changes-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.drawer-changes-stat {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.drawer-changes-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.drawer-change-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-12);
  cursor: pointer;
}

.drawer-change-chip:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
}

.chip-path {
  font-family: var(--font-mono);
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chip-diff {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.activity-error {
  margin: 0;
  color: var(--color-danger);
  font-size: var(--text-size-12);
}

.activity-empty {
  margin: 16px 0;
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
  text-align: center;
}

.activity-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.activity-step {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
}

.step-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  cursor: pointer;
  list-style: none;
}

.step-summary-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.step-summary-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.step-index {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.step-action {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
  flex-shrink: 0;
}

.step-target {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-duration {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.step-detail {
  padding: 8px 10px 10px;
  border-top: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.step-section-title {
  font-size: var(--text-size-11);
  font-weight: 600;
  color: var(--color-text-muted);
  margin-bottom: 4px;
}

.step-pre {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 220px;
  overflow: auto;
}
</style>
