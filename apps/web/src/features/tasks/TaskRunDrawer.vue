<script setup lang="ts">
// TaskRunDrawer: standard Element Plus drawer for inspecting a single task run's
// metadata, failure reason, prompt snapshot and live/historical Agent session.
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ArrowDown, ArrowRight, FullScreen, ScaleToOriginal, TopRight } from '@element-plus/icons-vue'
import type { TaskRun } from '../../api/tasks'
import BackendIcon from '../../shared/components/BackendIcon.vue'
import { SessionChatPanel } from '../chat'
import {
  formatDateTime,
  formatRunDuration,
  getRunStatusLabel,
  getRunStatusTagType,
  getTriggerTypeLabel,
} from './status'

const props = defineProps<{
  visible: boolean
  taskTitle: string
  projectId: number
  backend?: string
  model?: string
  run: TaskRun | null
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
  close: []
}>()

const router = useRouter()
const wide = ref(false)
const promptExpanded = ref(false)

const drawerSize = computed(() => (wide.value ? '92vw' : '720px'))

const drawerModel = computed({
  get: () => props.visible,
  set: (val: boolean) => {
    emit('update:visible', val)
    if (!val) emit('close')
  },
})

function openInWorkspace() {
  if (!props.run) return
  drawerModel.value = false
  void router.push({
    name: 'session',
    params: { projectId: props.projectId, sessionId: props.run.sessionId },
  })
}
</script>

<template>
  <el-drawer
    v-model="drawerModel"
    :size="drawerSize"
    direction="rtl"
    append-to-body
    destroy-on-close
    data-test="task-run-drawer"
  >
    <template #header>
      <div class="run-drawer-head">
        <div class="run-drawer-title-group">
          <span class="run-drawer-title">
            {{ props.run ? `运行 #${props.run.id}` : '执行会话' }} · {{ props.taskTitle }}
          </span>
          <el-tag
            v-if="props.run"
            :type="getRunStatusTagType(props.run.status)"
            disable-transitions
          >
            {{ getRunStatusLabel(props.run.status) }}
          </el-tag>
          <el-tag v-if="props.run" type="info" disable-transitions>
            {{ getTriggerTypeLabel(props.run.triggerType) }}
          </el-tag>
        </div>

        <div class="run-drawer-actions">
          <el-button
            v-if="props.run?.sessionId"
            link
            size="small"
            :icon="TopRight"
            data-test="btn-open-in-workspace"
            @click="openInWorkspace"
          >
            工作区打开
          </el-button>
          <el-button
            link
            size="small"
            :icon="wide ? ScaleToOriginal : FullScreen"
            :title="wide ? '还原宽度' : '加宽显示'"
            @click="wide = !wide"
          >
            {{ wide ? '还原' : '加宽' }}
          </el-button>
        </div>
      </div>
    </template>

    <div v-if="props.run" class="run-drawer-body">
      <div class="run-meta-strip">
        <span class="meta-item font-mono tabular-nums">{{ formatDateTime(props.run.triggeredAt) }}</span>
        <span class="meta-sep">·</span>
        <span class="meta-item font-mono tabular-nums">耗时 {{ formatRunDuration(props.run) }}</span>
        <template v-if="props.backend">
          <span class="meta-sep">·</span>
          <span class="meta-item meta-backend font-mono">
            <BackendIcon :backend="props.backend" size="sm" />
            <span>{{ props.backend }}{{ props.model ? ` / ${props.model}` : '' }}</span>
          </span>
        </template>
      </div>

      <el-alert
        v-if="props.run.status === 'failed' && props.run.error"
        type="error"
        :closable="false"
        show-icon
        :title="`执行失败：${props.run.error}`"
        class="run-error-alert"
        data-test="run-error-alert"
      />

      <div v-if="props.run.prompt" class="run-prompt-snapshot">
        <button
          type="button"
          class="prompt-toggle"
          data-test="btn-toggle-prompt-snapshot"
          @click="promptExpanded = !promptExpanded"
        >
          <el-icon :size="12">
            <ArrowDown v-if="promptExpanded" />
            <ArrowRight v-else />
          </el-icon>
          <span>当次执行提示词快照</span>
        </button>
        <pre v-if="promptExpanded" class="code-pre prompt-pre">{{ props.run.prompt }}</pre>
      </div>

      <div class="run-session-container">
        <SessionChatPanel
          v-if="props.run.sessionId"
          :key="props.run.sessionId"
          :project-id="props.projectId"
          :session-id="props.run.sessionId"
          :hide-side-rail="true"
        />
        <p v-else class="run-no-session">此次执行未关联会话记录。</p>
      </div>
    </div>
  </el-drawer>
</template>

<style scoped>
.run-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  width: 100%;
  padding-right: 8px;
}

.run-drawer-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.run-drawer-title {
  font-size: var(--text-size-14);
  font-weight: 600;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 340px;
}

.run-drawer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.run-drawer-body {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: 10px;
  overflow: hidden;
}

.run-meta-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  flex: none;
}

.meta-backend {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.meta-sep {
  color: var(--color-border-strong);
}

.run-error-alert {
  flex: none;
}

.run-prompt-snapshot {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: none;
}

.prompt-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  padding: 2px 0;
  border: none;
  background: transparent;
  font-size: var(--text-size-11);
  font-weight: 500;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: color 0.12s ease-out;
}

.prompt-toggle:hover {
  color: var(--color-text);
}

.prompt-pre {
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.run-session-container {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.run-no-session {
  margin: auto;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}
</style>
