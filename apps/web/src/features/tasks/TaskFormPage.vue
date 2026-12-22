<script setup lang="ts">
// TaskFormPage: unified create & edit form with two-column layout
// (left el-form sections with inline rules validation, right sticky live
// preview & next-5 Cron execution forecast).
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { ArrowLeft, Clock, RefreshRight, VideoPlay } from '@element-plus/icons-vue'
import type { BackendId } from '../../api/agents'
import { describeApiError } from '../../api/client'
import type { ScheduleType, Task } from '../../api/tasks'
import BackendIcon from '../../shared/components/BackendIcon.vue'
import CronBuilder from '../../shared/components/CronBuilder.vue'
import ModelSelect from '../../shared/components/ModelSelect.vue'
import {
  calculateNextRuns,
  describeCron,
  formatDateTime as formatCronTime,
} from '../../shared/utils/cronParser'
import { useAgentsStore } from '../../stores/agents'
import { useDraftsStore } from '../../stores/drafts'
import { useProjectsStore } from '../../stores/projects'
import { usePromptsStore } from '../../stores/prompts'
import { useTasksStore } from '../../stores/tasks'
import { getScheduleTypeLabel } from './status'

const props = defineProps<{
  taskId?: number | null
  initialProjectId?: number
}>()

const emit = defineEmits<{
  saved: [task: Task]
  cancel: []
}>()

const router = useRouter()
const agentsStore = useAgentsStore()
const projectsStore = useProjectsStore()
const promptsStore = usePromptsStore()
const tasksStore = useTasksStore()
const draftsStore = useDraftsStore()

const isEditMode = computed(() => typeof props.taskId === 'number' && props.taskId > 0)

const formRef = ref<FormInstance>()
const loading = ref(true)
const saving = ref(false)
const modelOk = ref(false)
const selectedPromptId = ref<number | ''>('')
const editingTask = ref<Task | null>(null)

const draft = draftsStore.taskCreateDraft

const form = reactive<{
  title: string
  description: string
  projectId: number | null
  backend: BackendId | ''
  model: string
  promptTemplate: string
  scheduleType: ScheduleType
  scheduledAtDate: string
  cronExpr: string
  scheduleEnabled: boolean
}>({
  title: isEditMode.value ? '' : (draft.title ?? ''),
  description: isEditMode.value ? '' : (draft.description ?? ''),
  projectId: isEditMode.value
    ? null
    : (props.initialProjectId ?? (draft.projectId !== null && draft.projectId !== undefined ? Number(draft.projectId) : null)),
  backend: isEditMode.value ? '' : (draft.backend ?? ''),
  model: isEditMode.value ? '' : (draft.model ?? ''),
  promptTemplate: isEditMode.value ? '' : (draft.promptText ?? ''),
  scheduleType: isEditMode.value ? 'manual' : (draft.scheduleType ?? 'manual'),
  scheduledAtDate: isEditMode.value ? '' : (draft.scheduledAtDate ?? ''),
  cronExpr: isEditMode.value ? '0 9 * * *' : (draft.customCronExpr ?? '0 9 * * *'),
  scheduleEnabled: true,
})

const selectableBackends = computed(() =>
  agentsStore.backends.filter((entry) => entry.enabled !== false),
)

const selectedCapabilities = computed(() =>
  form.backend === '' ? null : agentsStore.capabilitiesFor(form.backend),
)

const selectedProject = computed(() =>
  form.projectId ? projectsStore.byId(form.projectId) ?? null : null,
)

const selectedBackendMeta = computed(() =>
  selectableBackends.value.find((b) => b.backend === form.backend) ?? null,
)

const rules = computed<FormRules>(() => ({
  title: [{ required: true, message: '请输入任务名称', trigger: 'blur' }],
  projectId: [{ required: true, message: '请选择关联项目', trigger: 'change' }],
  backend: [{ required: true, message: '请选择 Agent 后端', trigger: 'change' }],
  model: selectedCapabilities.value?.modelSelection
    ? [{ required: true, message: '请选择运行模型', trigger: 'change' }]
    : [],
  promptTemplate: [{ required: true, message: '请填写执行提示词模板', trigger: 'blur' }],
  scheduledAtDate:
    form.scheduleType === 'once'
      ? [
          { required: true, message: '请选择定时触发时间', trigger: 'change' },
          {
            validator: (_rule, val: string, cb) => {
              if (!val) return cb()
              const ts = new Date(val).getTime()
              if (Number.isNaN(ts) || ts <= Date.now()) {
                return cb(new Error('请选择未来的时间点'))
              }
              cb()
            },
            trigger: 'change',
          },
        ]
      : [],
  cronExpr:
    form.scheduleType === 'cron'
      ? [{ required: true, message: '请输入有效的 Cron 表达式', trigger: 'blur' }]
      : [],
}))

const cronHumanDesc = computed(() => {
  if (form.scheduleType !== 'cron' || !form.cronExpr.trim()) return ''
  return describeCron(form.cronExpr.trim())
})

const nextFiveRuns = computed(() => {
  if (form.scheduleType !== 'cron' || !form.cronExpr.trim()) return []
  try {
    return calculateNextRuns(form.cronExpr.trim(), 5).map((d) => formatCronTime(d))
  } catch {
    return []
  }
})

const pendingChecklist = computed(() => {
  const items: string[] = []
  if (!form.title.trim()) items.push('填写任务名称')
  if (!form.projectId) items.push('选择关联项目')
  if (!form.backend) items.push('选择 Agent 后端')
  if (selectedCapabilities.value?.modelSelection && !form.model) items.push('选择运行模型')
  if (!form.promptTemplate.trim()) items.push('填写执行提示词模板')
  if (form.scheduleType === 'once' && !form.scheduledAtDate) items.push('设定定时触发时间')
  if (form.scheduleType === 'cron' && !form.cronExpr.trim()) items.push('配置 Cron 表达式')
  return items
})

// Persist draft only in create mode
watch(
  () => ({ ...form }),
  () => {
    if (isEditMode.value) return
    draftsStore.setTaskCreateDraft({
      taskType: 'standard',
      title: form.title,
      description: form.description,
      projectId: form.projectId,
      backend: form.backend,
      model: form.model,
      promptText: form.promptTemplate,
      promptId: selectedPromptId.value,
      scheduleType: form.scheduleType,
      scheduledAtDate: form.scheduledAtDate,
      cronShortcut: 'custom',
      customCronExpr: form.cronExpr,
    })
  },
  { deep: true },
)

onMounted(async () => {
  try {
    await Promise.all([
      projectsStore.load(),
      agentsStore.loadBackends(),
      promptsStore.loadPrompts(),
    ])

    if (isEditMode.value && props.taskId) {
      const task = await tasksStore.loadTask(props.taskId)
      if (task) {
        editingTask.value = task
        form.title = task.title
        form.description = task.description ?? ''
        form.projectId = task.projectId
        form.backend = task.backend
        form.model = task.model
        form.promptTemplate = task.promptTemplate
        form.scheduleType = task.scheduleType
        form.scheduledAtDate = task.scheduledAt ? toLocalDateTimeInput(task.scheduledAt) : ''
        form.cronExpr = task.cronExpr || '0 9 * * *'
        form.scheduleEnabled = task.scheduleEnabled
      }
    } else {
      if (!form.projectId && projectsStore.projects.length > 0) {
        form.projectId = projectsStore.projects[0].id
      }
      if (form.backend === '' && selectableBackends.value.length > 0) {
        form.backend = selectableBackends.value[0].backend
      }
      if (form.scheduledAtDate) {
        const ts = new Date(form.scheduledAtDate).getTime()
        if (Number.isNaN(ts) || ts <= Date.now()) {
          form.scheduledAtDate = ''
        }
      }
    }
  } finally {
    loading.value = false
  }
})

function toLocalDateTimeInput(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function selectBackend(backend: BackendId) {
  if (!agentsStore.backendEnabledFor(backend)) return
  if (form.backend === backend) return
  form.backend = backend
  form.model = ''
  modelOk.value = false
}

function onPromptPresetChange(promptId: number | '') {
  selectedPromptId.value = promptId
  if (promptId === '') return
  const preset = promptsStore.byId(Number(promptId))
  if (!preset) return
  if (!form.promptTemplate.trim()) {
    form.promptTemplate = preset.content
    ElMessage.info(`已填充预设「${preset.name}」`)
  } else {
    ElMessage.info('当前提示词非空，可点击「覆盖模板」替换为该预设内容')
  }
}

function applySelectedPreset() {
  if (selectedPromptId.value === '') return
  const preset = promptsStore.byId(Number(selectedPromptId.value))
  if (!preset) return
  form.promptTemplate = preset.content
  ElMessage.success(`已覆盖为预设「${preset.name}」`)
}

function clearDraft() {
  draftsStore.clearTaskCreateDraft()
  form.title = ''
  form.description = ''
  form.projectId = projectsStore.projects[0]?.id ?? null
  form.backend = selectableBackends.value[0]?.backend ?? ''
  form.model = ''
  form.promptTemplate = ''
  selectedPromptId.value = ''
  form.scheduleType = 'manual'
  form.scheduledAtDate = ''
  form.cronExpr = '0 9 * * *'
  form.scheduleEnabled = true
  formRef.value?.clearValidate()
  ElMessage.success('草稿已清空')
}

async function handleSubmit() {
  if (loading.value || saving.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  let scheduledAt: string | undefined
  let cronExpr: string | undefined
  let scheduleEnabled = false

  if (form.scheduleType === 'once') {
    scheduledAt = new Date(form.scheduledAtDate).toISOString()
    scheduleEnabled = isEditMode.value ? form.scheduleEnabled : true
  } else if (form.scheduleType === 'cron') {
    cronExpr = form.cronExpr.trim()
    scheduleEnabled = isEditMode.value ? form.scheduleEnabled : true
  }

  saving.value = true
  try {
    let result: Task
    if (isEditMode.value && props.taskId) {
      result = await tasksStore.updateTask(props.taskId, {
        title: form.title.trim(),
        description: form.description.trim(),
        projectId: form.projectId!,
        backend: form.backend as BackendId,
        model: form.model || 'default',
        promptTemplate: form.promptTemplate.trim(),
        scheduleType: form.scheduleType,
        scheduledAt,
        cronExpr,
        scheduleEnabled,
      })
      ElMessage.success('任务配置已更新')
    } else {
      result = await tasksStore.createTask({
        title: form.title.trim(),
        description: form.description.trim(),
        taskType: 'standard',
        projectId: form.projectId!,
        backend: form.backend as BackendId,
        model: form.model || 'default',
        promptTemplate: form.promptTemplate.trim(),
        scheduleType: form.scheduleType,
        scheduledAt,
        cronExpr,
        scheduleEnabled,
      })
      draftsStore.clearTaskCreateDraft()
      ElMessage.success('任务已创建')
    }
    emit('saved', result)
  } catch (err) {
    ElMessage.error(describeApiError(err) || (isEditMode.value ? '保存失败' : '创建失败'))
  } finally {
    saving.value = false
  }
}

function handleBack() {
  emit('cancel')
}
</script>

<template>
  <main class="task-form-page" :data-test="isEditMode ? 'task-edit-panel' : 'task-create-panel'">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <el-button link size="small" :icon="ArrowLeft" class="back-btn" @click="handleBack">
            任务中心
          </el-button>
          <span class="crumb-sep">/</span>
          <h1 class="page-title">
            {{ isEditMode ? `编辑任务：${editingTask?.title || ''}` : '新建任务' }}
          </h1>
        </div>
        <p class="page-subtitle">配置会话执行模板与排期调度策略，右侧实时预览关键参数与触发时间</p>
      </div>

      <div class="page-header-actions">
        <el-button @click="handleBack">取消</el-button>
        <el-button
          type="primary"
          :loading="saving"
          data-test="btn-submit-task"
          @click="handleSubmit"
        >
          {{ saving ? (isEditMode ? '保存中…' : '创建中…') : (isEditMode ? '保存修改' : '创建任务') }}
        </el-button>
      </div>
    </header>

    <div class="page-scroll-body">
      <div class="form-layout">
        <!-- Left column: structured el-form sections -->
        <el-form
          ref="formRef"
          :model="form"
          :rules="rules"
          label-position="top"
          class="form-main"
          @submit.prevent="handleSubmit"
        >
          <!-- 01 Basic info -->
          <section class="surface-card">
            <header class="surface-card-head">
              <h2 class="surface-card-title">01 基本信息</h2>
              <p class="surface-card-desc">清晰的标题与说明有助于在总览列表中快速识别任务职责</p>
            </header>

            <el-form-item label="任务名称" prop="title">
              <el-input
                v-model="form.title"
                placeholder="例如：每日生产服务健康巡检与错误汇总"
                data-test="input-task-title"
              />
            </el-form-item>

            <el-form-item label="任务描述（可选）" prop="description" class="mb-0">
              <el-input
                v-model="form.description"
                placeholder="简要说明此任务的目的、触发背景或期望交付物"
              />
            </el-form-item>
          </section>

          <!-- 02 Execution template -->
          <section class="surface-card">
            <header class="surface-card-head">
              <h2 class="surface-card-title">02 执行模板</h2>
              <p class="surface-card-desc">每次触发时，平台将在所选项目下创建新会话并发送此提示词</p>
            </header>

            <div class="entity-grid-2">
              <el-form-item label="关联项目" prop="projectId">
                <el-select v-model="form.projectId" placeholder="请选择项目…">
                  <el-option
                    v-for="p in projectsStore.projects ?? []"
                    :key="p.id"
                    :value="p.id"
                    :label="p.name"
                  />
                </el-select>
              </el-form-item>

              <el-form-item label="预设提示词模板（可选）">
                <div class="preset-row">
                  <el-select
                    :model-value="selectedPromptId"
                    placeholder="选择预设以导入"
                    @update:model-value="(v) => onPromptPresetChange(v as number | '')"
                  >
                    <el-option :value="''" label="不使用预设" />
                    <el-option
                      v-for="p in promptsStore.prompts"
                      :key="p.id"
                      :value="p.id"
                      :label="p.name"
                    />
                  </el-select>
                  <el-button
                    v-if="selectedPromptId !== ''"
                    size="small"
                    @click="applySelectedPreset"
                  >
                    覆盖模板
                  </el-button>
                </div>
              </el-form-item>
            </div>

            <el-form-item label="Agent 后端" prop="backend">
              <div class="backend-switch" role="radiogroup">
                <button
                  v-for="b in selectableBackends"
                  :key="b.backend"
                  type="button"
                  role="radio"
                  class="backend-option"
                  :class="{ 'is-selected': form.backend === b.backend }"
                  :aria-checked="form.backend === b.backend"
                  @click="selectBackend(b.backend)"
                >
                  <BackendIcon :backend="b.backend" size="sm" />
                  <span>{{ b.label || b.backend }}</span>
                </button>
              </div>
            </el-form-item>

            <el-form-item
              v-if="selectedCapabilities?.modelSelection && form.backend !== ''"
              label="运行模型"
              prop="model"
            >
              <ModelSelect
                v-model="form.model"
                :key="form.backend"
                :backend="form.backend"
                :model-selection="true"
                @status="modelOk = $event"
              />
            </el-form-item>

            <el-form-item label="执行提示词模板" prop="promptTemplate" class="mb-0">
              <el-input
                v-model="form.promptTemplate"
                type="textarea"
                :rows="6"
                resize="vertical"
                placeholder="详细描述任务要求、执行步骤与产出规范…"
                data-test="input-task-prompt"
              />
            </el-form-item>
          </section>

          <!-- 03 Schedule strategy -->
          <section class="surface-card">
            <header class="surface-card-head surface-card-head-split">
              <div>
                <h2 class="surface-card-title">03 调度策略</h2>
                <p class="surface-card-desc">选择任务何时自动触发，创建后也可在列表中随时启停</p>
              </div>
              <div v-if="isEditMode && form.scheduleType !== 'manual'" class="head-switch">
                <span class="field-hint">启用调度</span>
                <el-switch v-model="form.scheduleEnabled" size="small" />
              </div>
            </header>

            <div class="option-card-grid schedule-grid">
              <button
                type="button"
                class="option-card-item mode-card"
                :class="{ 'is-selected': form.scheduleType === 'manual' }"
                @click="form.scheduleType = 'manual'"
              >
                <span class="mode-title"><el-icon :size="13"><VideoPlay /></el-icon>手动执行</span>
                <span class="mode-desc">仅由人工在任务列表或详情页点击立即触发。</span>
              </button>

              <button
                type="button"
                class="option-card-item mode-card"
                :class="{ 'is-selected': form.scheduleType === 'once' }"
                @click="form.scheduleType = 'once'"
              >
                <span class="mode-title"><el-icon :size="13"><Clock /></el-icon>定时单次</span>
                <span class="mode-desc">在指定的未来时刻自动触发执行一次。</span>
              </button>

              <button
                type="button"
                class="option-card-item mode-card"
                :class="{ 'is-selected': form.scheduleType === 'cron' }"
                @click="form.scheduleType = 'cron'"
              >
                <span class="mode-title"><el-icon :size="13"><RefreshRight /></el-icon>Cron 周期</span>
                <span class="mode-desc">按标准 5/6/7 段 Cron 表达式循环执行。</span>
              </button>
            </div>

            <div v-if="form.scheduleType === 'once'" class="schedule-inset">
              <el-form-item label="触发时间" prop="scheduledAtDate" class="mb-0">
                <el-input v-model="form.scheduledAtDate" type="datetime-local" />
              </el-form-item>
            </div>

            <div v-if="form.scheduleType === 'cron'" class="schedule-inset">
              <el-form-item prop="cronExpr" class="mb-0">
                <CronBuilder id="task-cron-expr" v-model="form.cronExpr" />
              </el-form-item>
            </div>
          </section>
        </el-form>

        <!-- Right column: sticky live preview -->
        <aside class="form-preview" aria-label="配置预览">
          <section class="surface-card preview-card">
            <header class="surface-card-head surface-card-head-split">
              <h2 class="surface-card-title">配置预览</h2>
              <el-button
                v-if="!isEditMode"
                link
                size="small"
                @click="clearDraft"
              >
                清空草稿
              </el-button>
            </header>

            <dl class="preview-kv">
              <div class="preview-row">
                <dt>关联项目</dt>
                <dd>{{ selectedProject?.name || '未选择' }}</dd>
              </div>
              <div class="preview-row">
                <dt>Agent 后端</dt>
                <dd class="preview-backend">
                  <BackendIcon v-if="form.backend" :backend="form.backend" size="sm" />
                  <span>{{ selectedBackendMeta?.label || form.backend || '未选择' }}</span>
                </dd>
              </div>
              <div class="preview-row">
                <dt>运行模型</dt>
                <dd class="font-mono truncate">{{ form.model || '默认' }}</dd>
              </div>
              <div class="preview-row">
                <dt>调度方式</dt>
                <dd>{{ getScheduleTypeLabel(form.scheduleType) }}</dd>
              </div>
              <div v-if="form.scheduleType === 'cron'" class="preview-row">
                <dt>Cron 规则</dt>
                <dd class="font-mono">{{ form.cronExpr || '—' }}</dd>
              </div>
              <div v-if="cronHumanDesc" class="preview-desc">{{ cronHumanDesc }}</div>
            </dl>

            <div v-if="nextFiveRuns.length" class="preview-runs">
              <span class="preview-section-label">接下来 5 次触发</span>
              <ul class="preview-runs-list font-mono tabular-nums">
                <li v-for="(t, i) in nextFiveRuns" :key="i">{{ t }}</li>
              </ul>
            </div>

            <div v-if="pendingChecklist.length" class="preview-checklist">
              <span class="preview-section-label">待完善项</span>
              <ul>
                <li v-for="item in pendingChecklist" :key="item">{{ item }}</li>
              </ul>
            </div>
            <div v-else class="preview-ready">
              配置已就绪，可{{ isEditMode ? '保存修改' : '创建任务' }}。
            </div>
          </section>
        </aside>
      </div>
    </div>
  </main>
</template>

<style scoped>
.task-form-page {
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

.form-layout {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  width: 100%;
  max-width: 1180px;
}

.form-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.form-preview {
  flex: 0 0 300px;
  width: 300px;
  position: sticky;
  top: 0;
}

.mb-0 {
  margin-bottom: 0;
}

.preset-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
}

.backend-switch {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.backend-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  height: 28px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text);
  cursor: pointer;
  transition: border-color 0.12s ease-out, background-color 0.12s ease-out, color 0.12s ease-out;
}

.backend-option:hover {
  background: var(--color-surface-muted);
  border-color: var(--color-border-strong);
}

.backend-option.is-selected {
  border-color: var(--color-primary);
  background: var(--color-primary-soft);
  color: var(--color-primary);
}

.head-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.schedule-grid {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.mode-card {
  gap: 4px;
  text-align: left;
  cursor: pointer;
}

.mode-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.mode-desc {
  font-size: var(--text-size-11);
  line-height: 1.5;
  color: var(--color-text-muted);
}

.schedule-inset {
  margin-top: 12px;
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.preview-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.preview-kv {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-size-12);
}

.preview-row dt {
  color: var(--color-text-muted);
  flex: none;
}

.preview-row dd {
  margin: 0;
  color: var(--color-text);
  text-align: right;
  min-width: 0;
}

.preview-backend {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.preview-desc {
  padding: 6px 8px;
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  line-height: 1.5;
}

.preview-runs,
.preview-checklist {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid var(--color-border);
}

.preview-section-label {
  font-size: var(--text-size-11);
  font-weight: 600;
  color: var(--color-text-muted);
}

.preview-runs-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: var(--text-size-11);
  color: var(--color-text);
}

.preview-checklist ul {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: var(--text-size-11);
  color: var(--color-warning);
}

.preview-ready {
  padding-top: 10px;
  border-top: 1px solid var(--color-border);
  font-size: var(--text-size-11);
  color: var(--color-success);
}

@media (max-width: 1080px) {
  .form-layout {
    flex-direction: column;
  }

  .form-preview {
    position: static;
    width: 100%;
    flex: none;
  }
}

@media (max-width: 720px) {
  .schedule-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
