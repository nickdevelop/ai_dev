<script setup lang="ts">
// Agent management section: per-backend platform enablement, executable path
// detection, manual path fallback when auto-detection fails, machine-level service
// controller, persisted model catalogs with refresh, and diagnostics.
//
// Element Plus migration (整页): the backend switcher is `el-tabs`, forms are
// `el-form` + `el-input / el-input-number / el-select / el-switch / el-checkbox`,
// the model catalog is a small `el-table`, model editing opens in the shared
// `EntityFormDialog`, stopping the service goes through `ElMessageBox`, and
// every result — success or failure — is reported once through `ElMessage`
// (the old page-level alert banners are retired; the watchers below are the
// single place store errors surface).
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import { ArrowRight } from '@element-plus/icons-vue'
import { useSettingsStore } from '../../stores/settings'
import { useAgentsStore } from '../../stores/agents'
import { useModelsStore } from '../../stores/models'
import { MODEL_THINKING_LEVEL_OPTIONS, type ModelThinkingLevel } from '../../api/models'
import { formatThinkingLevelLabel } from '../../shared/utils/thinkingLevels'
import { describeApiError } from '../../api/client'
import {
  listAgentBackendModels,
  refreshAgentBackendModels,
  setAllAgentBackendModelsEnabled,
  updateAgentBackendModel,
  type ModelInfo,
} from '../../api/agents'
import BackendDiagnostics from '../../shared/components/BackendDiagnostics.vue'
import BackendIcon from '../../shared/components/BackendIcon.vue'
import BuiltinDataPanel from './BuiltinDataPanel.vue'
import AgentUsagePanel from './AgentUsagePanel.vue'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { rememberModels } from '../../shared/modelCache'

const props = withDefaults(
  defineProps<{
    section?: string
    hideHeader?: boolean
  }>(),
  {
    hideHeader: false,
  },
)

const emit = defineEmits<{
  'select-backend': [backend: string]
}>()

const route = useRoute()
const settings = useSettingsStore()
const agents = useAgentsStore()
const modelsStore = useModelsStore()
const pathInputs = reactive<Record<string, string>>({})
const savingDefaultThinking = ref(false)

async function onDefaultThinkingChange(level: ModelThinkingLevel) {
  if (savingDefaultThinking.value) return
  savingDefaultThinking.value = true
  try {
    const ok = await modelsStore.saveDefaults({ defaultThinkingLevel: level })
    if (ok) {
      ElMessage.success(`全局默认思考级别已设为「${formatThinkingLevelLabel(level)}」（pi-code 与 pi-chat 共用）`)
    } else if (modelsStore.error) {
      ElMessage.error(modelsStore.error)
    }
  } finally {
    savingDefaultThinking.value = false
  }
}

onMounted(() => {
  void modelsStore.loadDefaults()
})

// Active section comes from prop or route param (`general` or a backend ID).
const selectedBackend = computed<string>(() => {
  if (props.section) return props.section
  const param = route?.params?.section
  if (typeof param === 'string' && param.length > 0) return param
  return 'general'
})

// Inner tab for single-agent configuration inside SettingsModal (breaks the long waterfall).
const agentInnerTab = ref<'basic' | 'models' | 'data' | 'diag'>('basic')

watch(selectedBackend, () => {
  agentInnerTab.value = 'basic'
})

const activeAgent = computed(() => {
  if (selectedBackend.value && selectedBackend.value !== 'general') {
    const found = settings.agents.find((a) => a.backend === selectedBackend.value)
    if (found) return found
  }
  return null
})

// General agent settings state
const generalPromptInput = ref<string>('')

const generalUpdatedAtLabel = computed(() => {
  const raw = settings.agentGeneral?.updatedAt
  if (!raw) return ''
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return ''
  return `上次保存于 ${parsed.toLocaleString()}`
})

async function saveGeneralSettings() {
  const ok = await settings.saveAgentGeneral(generalPromptInput.value)
  if (ok) {
    ElMessage.success('全局系统提示词已成功保存并同步')
  } else {
    ElMessage.error(settings.agentGeneralError || '保存全局设置失败')
  }
}

// Store failures surface once through ElMessage — no page banners.
watch(
  () => settings.agentsError,
  (msg) => {
    if (msg) ElMessage.error(msg)
  },
)
watch(
  () => agents.diagnosticsError,
  (msg) => {
    if (msg) ElMessage.error(msg)
  },
)

// Persisted model snapshots, one per backend.
const models = reactive<Record<string, ModelInfo[]>>({})
const modelsUpdatedAt = reactive<Record<string, string | null>>({})
const modelsLoading = reactive<Record<string, boolean>>({})
const modelSearch = reactive<Record<string, string>>({})
const modelsBulkSaving = reactive<Record<string, boolean>>({})

// The settings list keeps enabled models at the top so a long catalog stays
// readable after the operator has chosen what to expose. Search filters by the
// friendly name and the wire id, and the sort is a stable partition: both
// groups keep the backend's reported order.
const visibleModels = computed<Record<string, ModelInfo[]>>(() => {
  const result: Record<string, ModelInfo[]> = {}
  for (const [backend, list] of Object.entries(models)) {
    const query = (modelSearch[backend] ?? '').trim().toLowerCase()
    const filtered = query
      ? list.filter(
          (model) =>
            (model.name || '').toLowerCase().includes(query) ||
            model.id.toLowerCase().includes(query),
        )
      : list
    result[backend] = [...filtered].sort(
      (a, b) => Number(b.enabled !== false) - Number(a.enabled !== false),
    )
  }
  return result
})

function visibleModelsFor(backend: string): ModelInfo[] {
  return visibleModels.value[backend] ?? []
}

function enabledModelCount(backend: string): number {
  return (models[backend] ?? []).filter((model) => model.enabled !== false).length
}

const diagnosticsByBackend = computed(() => {
  const byBackend = new Map<string, (typeof agents.diagnostics)[number]>()
  for (const report of agents.diagnostics) byBackend.set(report.backend, report)
  return byBackend
})

// Idle timeout state per backend
const idleTimeoutInputs = reactive<Record<string, number | null>>({})
const idleTimeoutSaving = reactive<Record<string, boolean>>({})



function supportsIdleTimeout(backend: string): boolean {
  const agent = settings.agents.find((a) => a.backend === backend)
  return agent?.supportsIdleTimeout === true || agent?.idleTimeoutMinutes !== undefined
}

function setIdleTimeoutPreset(backend: string, minutes: number) {
  idleTimeoutInputs[backend] = minutes
}

async function saveIdleTimeout(backend: string) {
  const agent = settings.agents.find((a) => a.backend === backend)
  const minutes = idleTimeoutInputs[backend] ?? agent?.idleTimeoutMinutes ?? 30
  idleTimeoutSaving[backend] = true
  const ok = await settings.setAgentIdleTimeout(backend, minutes)
  if (ok) {
    ElMessage.success('空闲断开时间已成功保存')
  }
  // 失败已经进了 agentsError，由 watcher 统一报一次。
  idleTimeoutSaving[backend] = false
}

onMounted(async () => {
  // 进入页面只读配置（平台 Agent 配置 / 全局提示词 / 后端目录 / 已存模型快照）。
  // 任何“对后端动手”的动作——启动诊断、服务状态探测、使用量查询——
  // 都由运维在分区里点按钮触发，页面从不自动发起（见各分区「检测」按钮）。
  void settings.loadAgents()
  void settings.loadAgentGeneral().then(() => {
    generalPromptInput.value = settings.agentGeneral?.systemPrompt || ''
  })
  await agents.loadBackends()
  for (const entry of agents.orderedBackends) {
    if (entry.capabilities?.modelSelection) void loadModels(entry.backend, false)
  }
})

function label(backend: string): string {
  return agents.backendLabel(backend)
}

function onPathInput(backend: string, value: string) {
  pathInputs[backend] = value
}

async function savePath(backend: string) {
  const ok = await settings.setAgentPath(backend, pathInputs[backend] ?? '')
  if (ok) {
    pathInputs[backend] = ''
    ElMessage.success('可执行文件路径已保存')
  }
}

async function detect(backend: string) {
  const result = await settings.detectAgent(backend)
  if (!result) return // 失败已经进了 agentsError，由 watcher 统一报一次。
  if (result.status === 'ok') {
    ElMessage.success(`检测成功：版本 ${result.version}`)
  } else {
    ElMessage.error(`检测失败：${result.error}`)
  }
}

async function toggle(backend: string, value: boolean) {
  await settings.setAgentEnabled(backend, value)
  await agents.refreshBackends()
}

function onModeChange(backend: string, mode: string) {
  void settings.setAgentMode(backend, mode)
}

async function onPermissionModeChange(backend: string, mode: string) {
  try {
    await settings.setAgentPermissionMode(backend, mode)
    void settings.loadAgents()
  } catch {
    // The select falls back to the persisted value on the next reload.
  }
}

async function onHistoryModeChange(backend: string, mode: string) {
  try {
    await settings.setAgentHistoryMode(backend, mode)
    void settings.loadAgents()
  } catch {
    // The select falls back to the persisted value on the next reload.
  }
}

function subagentModelOptions(backend: string): ModelInfo[] {
  return (models[backend] ?? []).filter((model) => model.enabled !== false)
}

async function onSubagentModelChange(backend: string, roleId: string, modelId: string | undefined) {
  const current = settings.agents.find((a) => a.backend === backend)?.subagentModels ?? {}
  const next: Record<string, string> = { ...current }
  const cleaned = (modelId ?? '').trim()
  if (cleaned) {
    next[roleId] = cleaned
  } else {
    delete next[roleId]
  }
  const ok = await settings.setAgentSubagentModels(backend, next)
  if (ok) {
    ElMessage.success(cleaned ? '子代理模型已更新' : '已恢复跟随主 Agent 模型')
  }
}

function historyModeLabel(mode: string): string {
  if (mode === 'acp') return 'acp session/load（协议回放）'
  return `${mode}（本地原生转写）`
}

function supportsModels(backend: string): boolean {
  return agents.backendFor(backend)?.capabilities.modelSelection === true
}

function showModelCatalog(backend: string): boolean {
  return supportsModels(backend) && backend !== 'builtin'
}

async function loadModels(backend: string, refresh: boolean) {
  modelsLoading[backend] = true
  try {
    const list = refresh
      ? await refreshAgentBackendModels(backend)
      : await listAgentBackendModels(backend)
    models[backend] = list.models
    modelsUpdatedAt[backend] = list.updatedAt
    rememberModels(backend, list.models)
  } catch (error) {
    ElMessage.error(describeApiError(error))
  } finally {
    modelsLoading[backend] = false
  }
}

function updatedAtLabel(backend: string): string {
  const raw = modelsUpdatedAt[backend]
  if (!raw) return '尚未同步模型'
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return '上次同步时间未知'
  return `上次同步于 ${parsed.toLocaleString()}`
}

// One click enables or clears every model of the backend. The server applies
// both states atomically, so the UI never shows a half-applied selection.
async function setAllModelsEnabled(backend: string, enabled: boolean) {
  if (!(models[backend] ?? []).length) return
  modelsBulkSaving[backend] = true
  try {
    const list = await setAllAgentBackendModelsEnabled(backend, enabled)
    models[backend] = list.models
    modelsUpdatedAt[backend] = list.updatedAt
    rememberModels(backend, list.models)
  } catch (error) {
    ElMessage.error(describeApiError(error))
  } finally {
    modelsBulkSaving[backend] = false
  }
}

interface EditingModelState {
  backend: string
  id: string
  name: string
  contextLimit: number | null
  supportsImages: boolean
  enabled: boolean
  saving: boolean
}
const editingModel = ref<EditingModelState | null>(null)

function openEditModel(backend: string, model: ModelInfo) {
  editingModel.value = {
    backend,
    id: model.id,
    name: model.name || model.id,
    contextLimit: model.contextLimit ?? null,
    supportsImages: model.supportsImages === true,
    enabled: model.enabled !== false,
    saving: false,
  }
}

function cancelEditModel() {
  editingModel.value = null
}

async function submitEditModel() {
  if (!editingModel.value) return
  const cur = editingModel.value
  cur.saving = true
  try {
    const updated = await updateAgentBackendModel(cur.backend, cur.id, {
      name: cur.name.trim(),
      contextLimit: cur.contextLimit && cur.contextLimit > 0 ? Number(cur.contextLimit) : undefined,
      supportsImages: cur.supportsImages,
      enabled: cur.enabled,
    })
    const list = models[cur.backend] ?? []
    const idx = list.findIndex((m) => m.id === cur.id)
    if (idx !== -1) {
      list[idx] = { ...list[idx], ...updated }
      rememberModels(cur.backend, list)
    }
    ElMessage.success(`模型「${cur.name.trim() || cur.id}」配置已保存`)
    editingModel.value = null
  } catch (error) {
    cur.saving = false
    ElMessage.error(describeApiError(error))
  }
}

async function toggleModelEnabled(backend: string, model: ModelInfo, enabled: boolean) {
  const prev = model.enabled !== false
  model.enabled = enabled
  try {
    await updateAgentBackendModel(backend, model.id, { enabled })
    const list = models[backend] ?? []
    rememberModels(backend, list)
  } catch (error) {
    model.enabled = prev
    ElMessage.error(describeApiError(error))
  }
}

const diagnosticsStatusLabels: Record<string, string> = {
  ok: '正常',
  warning: '警告',
  error: '错误',
  unknown: '未知',
}

function diagnosticsFor(backend: string) {
  const report = diagnosticsByBackend.value.get(backend)
  return report ? [report] : []
}

function diagnosticsStatus(backend: string): string {
  return diagnosticsByBackend.value.get(backend)?.status ?? 'unknown'
}

function diagnosticsStatusLabel(backend: string): string {
  if (!diagnosticsByBackend.value.has(backend)) return '未检测'
  return diagnosticsStatusLabels[diagnosticsStatus(backend)] ?? '未知'
}

function diagnosticsTagType(backend: string): 'success' | 'warning' | 'danger' | 'info' {
  const status = diagnosticsStatus(backend)
  if (status === 'ok') return 'success'
  if (status === 'warning') return 'warning'
  if (status === 'error') return 'danger'
  return 'info'
}

function pathSourceSummary(pathSource?: string, path?: string): string {
  if (pathSource === 'embedded') return '内置运行'
  if (pathSource === 'auto') return path ? '自动检测' : '待检测'
  if (pathSource === 'manual') return path ? '手动路径' : '未配置路径'
  return path ? '已配置' : '未配置'
}

// Warnings and errors open the accordion by default; a healthy backend stays
// collapsed. One item per collapse, so the model is a plain string array.
function diagnosticsActive(backend: string): string[] {
  const status = diagnosticsStatus(backend)
  return status === 'warning' || status === 'error' ? ['diagnostics'] : []
}

// runDiagnostics starts the startup diagnostics for the whole catalog. The
// report is collected per backend by one endpoint, so a single manual action
// refreshes every tab's accordion — the page never runs it by itself.
function runDiagnostics() {
  void agents.loadDiagnostics()
}
</script>

<template>
  <section class="agents-settings" aria-label="Agent 设置">
    <header v-if="!props.hideHeader" class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">
            {{ selectedBackend === 'general' ? '全局设置' : (activeAgent ? label(activeAgent.backend) : 'Agent 配置') }}
          </h1>
          <span class="entity-id-chip font-mono">Infrastructure</span>
        </div>
        <p class="page-subtitle">
          {{
            selectedBackend === 'general'
              ? '配置跨所有 AI Coding Agent（OpenCode、Pi、DeepSeek 等）生效的通用规则与系统指令。'
              : '管理该 Agent 后端的可执行文件路径、模型目录、空闲断开策略与后台服务守护进程。'
          }}
        </p>
      </div>
    </header>

    <div class="page-scroll-body">

    <!-- General Settings -->
    <article
      v-if="selectedBackend === 'general'"
      class="surface-card space-y-4"
      data-agent="general"
      data-test="agent-card-general"
    >
          <header class="surface-card-head">
            <div>
              <h2 class="surface-card-title">全局通用配置</h2>
              <p class="surface-card-desc">
                配置跨所有 AI Coding Agent（OpenCode、Pi、DeepSeek 等）生效的通用规则与系统指令。
              </p>
            </div>
          </header>

          <!-- System Prompt / AGENTS.md section -->
          <div class="space-y-3">
            <div class="flex items-center justify-between flex-wrap gap-2">
              <div>
                <label for="agent-general-system-prompt" class="text-xs font-semibold text-platform-text block">
                  全局系统提示词 (AGENTS.md)
                </label>
                <span class="text-2xs text-platform-text-muted block mt-0.5">
                  作为全局系统规约落盘于平台数据目录，各 Agent 原生作为底层系统级指令加载，绝不污染对话消息流。
                </span>
              </div>
              <span v-if="settings.agentGeneral.path" class="text-2xs text-platform-text-muted font-mono" :title="settings.agentGeneral.path">
                {{ settings.agentGeneral.path }}
              </span>
            </div>

            <el-input
              id="agent-general-system-prompt"
              v-model="generalPromptInput"
              type="textarea"
              :rows="10"
              resize="vertical"
              class="agent-general-prompt font-mono"
              placeholder="# 全局规范&#10;&#10;- 与用户交互始终使用简体中文&#10;- 代码、命令原文保持原样，不翻译"
              data-test="agent-general-prompt-input"
            />

            <div class="flex items-center justify-between pt-1 flex-wrap gap-2">
              <div class="flex items-center gap-3">
                <span class="text-2xs text-platform-text-muted tabular-nums">
                  {{ (generalPromptInput || '').length }} 字符
                </span>
                <span v-if="generalUpdatedAtLabel" class="text-2xs text-platform-text-muted">
                  {{ generalUpdatedAtLabel }}
                </span>
              </div>

              <div class="flex items-center gap-2">
                <el-button
                  type="primary"
                  :loading="settings.agentGeneralSaving"
                  data-test="save-agent-general"
                  @click="saveGeneralSettings"
                >
                  保存全局设置
                </el-button>
              </div>
            </div>
          </div>
    </article>

    <!-- Lightweight read-only registered Agent status list -->
    <article
      v-if="selectedBackend === 'general' && settings.agents.length > 0"
      class="surface-card space-y-3 mt-4"
      data-test="agent-registered-status-card"
    >
      <header class="surface-card-head">
        <div>
          <h2 class="surface-card-title">已注册 Agent 状态</h2>
          <p class="surface-card-desc">只读概览各后端的启用与检测状态，点击任意行进入对应配置页。</p>
        </div>
      </header>

      <div class="registered-agent-list">
        <button
          v-for="ag in settings.agents"
          :key="ag.backend"
          type="button"
          class="registered-agent-row"
          :data-test="`registered-agent-row-${ag.backend}`"
          @click="emit('select-backend', ag.backend)"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <BackendIcon :backend="ag.backend" />
            <span class="text-xs font-semibold text-platform-text truncate">{{ label(ag.backend) }}</span>
            <code class="entity-id-chip font-mono">{{ ag.backend }}</code>
          </div>
          <div class="flex items-center gap-3 shrink-0">
            <span class="text-2xs text-platform-text-muted">{{ pathSourceSummary(ag.pathSource, ag.path) }}</span>
            <el-tag
              size="small"
              :type="ag.enabled ? 'success' : 'info'"
              disable-transitions
            >
              {{ ag.enabled ? '已启用' : '已停用' }}
            </el-tag>
            <el-icon class="text-platform-text-muted"><ArrowRight /></el-icon>
          </div>
        </button>
      </div>
    </article>

    <!-- Active agent backend card -->
    <template v-else-if="activeAgent">
      <article
        v-for="agent in [activeAgent]"
        :key="agent.backend"
        class="surface-card space-y-4"
        :data-agent="agent.backend"
      >
          <!-- Backend Card Header -->
          <header class="surface-card-head">
            <div class="flex items-center gap-3">
              <BackendIcon :backend="agent.backend" />
              <h2 class="surface-card-title">{{ label(agent.backend) }}</h2>
              <code class="entity-id-chip font-mono">{{ agent.backend }}</code>
            </div>
            <div class="flex items-center gap-2">
              <el-switch
                :model-value="agent.enabled"
                size="small"
                :data-agent-enabled="agent.backend"
                @change="toggle(agent.backend, $event as boolean)"
              />
              <span class="text-xs font-medium text-platform-text select-none">启用此 Agent</span>
            </div>
          </header>

          <!-- Inner segmented tabs when mounted in SettingsModal -->
          <div v-if="props.hideHeader" class="agent-inner-tabs" role="tablist" aria-label="Agent 配置分组">
            <button
              type="button"
              role="tab"
              class="agent-inner-tab"
              :class="{ active: agentInnerTab === 'basic' }"
              :aria-selected="agentInnerTab === 'basic'"
              data-test="agent-inner-tab-basic"
              @click="agentInnerTab = 'basic'"
            >
              常规与权限
            </button>
            <button
              v-if="showModelCatalog(agent.backend)"
              type="button"
              role="tab"
              class="agent-inner-tab"
              :class="{ active: agentInnerTab === 'models' }"
              :aria-selected="agentInnerTab === 'models'"
              data-test="agent-inner-tab-models"
              @click="agentInnerTab = 'models'"
            >
              模型目录 ({{ (models[agent.backend] ?? []).length }})
            </button>
            <button
              v-if="agent.sessionDataOwner || agent.supportsUsage"
              type="button"
              role="tab"
              class="agent-inner-tab"
              :class="{ active: agentInnerTab === 'data' }"
              :aria-selected="agentInnerTab === 'data'"
              data-test="agent-inner-tab-data"
              @click="agentInnerTab = 'data'"
            >
              数据与用量
            </button>
            <button
              type="button"
              role="tab"
              class="agent-inner-tab"
              :class="{ active: agentInnerTab === 'diag' }"
              :aria-selected="agentInnerTab === 'diag'"
              data-test="agent-inner-tab-diag"
              @click="agentInnerTab = 'diag'"
            >
              启动诊断
            </button>
          </div>

          <div v-show="!props.hideHeader || agentInnerTab === 'basic'" class="space-y-4">
          <!-- Executable path & detection (hidden for in-process backends) -->
          <div v-if="agent.pathSource !== 'embedded'" class="space-y-2">
            <span class="text-xs font-medium text-platform-text block">可执行文件路径</span>
            <div class="path-row flex items-center gap-2 flex-wrap">
              <template v-if="agent.pathSource === 'auto'">
                <div class="flex-1 min-w-[16rem] flex items-center gap-2 py-1.5 px-3 bg-platform-bg/60 rounded border border-platform-border/70 text-xs">
                  <span class="text-2xs text-platform-text-muted select-none">自动检测:</span>
                  <code class="path font-mono text-platform-text flex-1 truncate" :data-agent-path-display="agent.backend">
                    {{ agent.path }}
                  </code>
                </div>
              </template>
              <template v-else>
                <el-input
                  class="flex-1 min-w-[16rem] font-mono text-xs"
                  :data-agent-path-input="agent.backend"
                  :model-value="pathInputs[agent.backend] ?? agent.path"
                  placeholder="Agent 可执行文件绝对路径"
                  @input="(value: string) => onPathInput(agent.backend, value)"
                />
                <el-button size="small" @click="savePath(agent.backend)">保存路径</el-button>
              </template>
              <el-button size="small" :data-detect="agent.backend" @click="detect(agent.backend)">重新检测</el-button>
            </div>

            <div class="status flex items-center gap-3 text-xs text-platform-text-muted pt-0.5">
              <el-tag :type="agent.available ? 'success' : 'info'">
                {{ agent.available ? '已检测到' : '未检测到' }}
              </el-tag>
              <span v-if="agent.version" class="tabular-nums text-2xs">版本 {{ agent.version }}</span>
            </div>
          </div>

          <!-- Mode selection row -->
          <div v-if="agent.modes && agent.modes.length > 1" class="mode-row flex items-center gap-3 text-xs text-platform-text-muted py-1 border-t border-platform-border/40">
            <label class="inline-flex items-center gap-2">
              <span class="font-medium text-platform-text">传输模式:</span>
              <el-select
                size="small"
                class="agent-mode-select"
                :data-agent-mode="agent.backend"
                :model-value="agent.mode || agent.modes[0]"
                @change="(mode: string) => onModeChange(agent.backend, mode)"
              >
                <el-option v-for="mode in agent.modes" :key="mode" :label="mode" :value="mode" />
              </el-select>
            </label>
            <span class="mode-hint text-platform-text-muted text-2xs">修改传输模式后需重启平台生效</span>
          </div>

          <!-- Tool permission mode (backends that support the control) -->
          <div
            v-if="agent.permissionModes && agent.permissionModes.length > 0"
            class="permission-row flex items-center gap-3 text-xs text-platform-text-muted py-1 border-t border-platform-border/40"
          >
            <label class="inline-flex items-center gap-2">
              <span class="font-medium text-platform-text">工具权限模式:</span>
              <el-select
                size="small"
                class="agent-permission-select"
                :data-agent-permission-mode="agent.backend"
                :model-value="agent.permissionMode || agent.permissionModes[0]"
                @change="(mode: string) => onPermissionModeChange(agent.backend, mode)"
              >
                <el-option label="默认（敏感工具或外部操作按需确认）" value="default" />
                <el-option label="自动放行（所有工具调用直接执行）" value="auto" />
                <el-option label="完全免审批（跳过权限拦截）" value="bypass" />
              </el-select>
            </label>
            <span class="text-platform-text-muted text-2xs">自下一轮对话开始生效</span>
          </div>

          <!-- Global default thinking level (builtin Pi SDK: shared by pi-code and pi-chat) -->
          <div
            v-if="agent.backend === 'builtin'"
            class="thinking-default-row flex items-center gap-3 flex-wrap text-xs text-platform-text-muted py-1 border-t border-platform-border/40"
            data-test="agent-builtin-default-thinking"
          >
            <label class="inline-flex items-center gap-2">
              <span class="font-medium text-platform-text">默认思考级别:</span>
              <el-select
                size="small"
                class="w-44"
                :loading="savingDefaultThinking"
                data-test="global-default-thinking-select"
                :model-value="modelsStore.defaultThinkingLevel"
                @change="(level: ModelThinkingLevel) => onDefaultThinkingChange(level)"
              >
                <el-option
                  v-for="opt in MODEL_THINKING_LEVEL_OPTIONS"
                  :key="opt.value"
                  :label="`${formatThinkingLevelLabel(opt.value)} (${opt.value})`"
                  :value="opt.value"
                />
              </el-select>
            </label>
            <span class="text-platform-text-muted text-2xs">
              pi-code 与 pi-chat 共用的全局默认值；单模型配置或会话内切换可覆盖此项
            </span>
          </div>

          <!-- History source mode (backends with selectable history readers) -->
          <div
            v-if="agent.historyModes && agent.historyModes.length > 1"
            class="history-mode-row flex items-center gap-3 text-xs text-platform-text-muted py-1 border-t border-platform-border/40"
          >
            <label class="inline-flex items-center gap-2">
              <span class="font-medium text-platform-text">历史读取方式:</span>
              <el-select
                size="small"
                class="agent-history-mode-select"
                :data-agent-history-mode="agent.backend"
                :model-value="agent.historyMode || agent.historyModes[0]"
                @change="(mode: string) => onHistoryModeChange(agent.backend, mode)"
              >
                <el-option
                  v-for="mode in agent.historyModes"
                  :key="mode"
                  :label="historyModeLabel(mode)"
                  :value="mode"
                />
              </el-select>
            </label>
            <span class="text-platform-text-muted text-2xs">仅在数据库首次初始化或“重新加载”会话时生效</span>
          </div>

          <!-- Per-subagent model overrides (backends declaring subagentRoles) -->
          <div
            v-if="agent.subagentRoles && agent.subagentRoles.length > 0"
            class="subagent-models-block inset-block"
            :data-test="`agent-subagent-models-${agent.backend}`"
          >
            <div class="flex items-center justify-between pb-2 border-b border-platform-border/40">
              <div>
                <strong class="text-xs font-semibold text-platform-text block">子代理模型配置</strong>
                <span class="field-hint">为内部子代理指定专用模型；未配置时自动继承主 Agent 当前模型</span>
              </div>
            </div>

            <div class="space-y-2.5 text-xs">
              <div
                v-for="role in agent.subagentRoles"
                :key="role.id"
                class="flex items-center justify-between gap-3 flex-wrap"
              >
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="font-medium text-platform-text">{{ role.label }}</span>
                    <code class="entity-id-chip font-mono">{{ role.id }}</code>
                  </div>
                  <p v-if="role.description" class="field-hint mt-0.5">{{ role.description }}</p>
                </div>
                <el-select
                  size="small"
                  clearable
                  filterable
                  class="min-w-[14rem]"
                  placeholder="跟随主 Agent 模型"
                  :data-agent-subagent-model="`${agent.backend}:${role.id}`"
                  :model-value="agent.subagentModels?.[role.id] ?? ''"
                  @change="(val: string | undefined) => onSubagentModelChange(agent.backend, role.id, val)"
                >
                  <el-option label="跟随主 Agent 模型" value="" />
                  <el-option
                    v-for="m in subagentModelOptions(agent.backend)"
                    :key="m.id"
                    :label="m.name || m.id"
                    :value="m.id"
                  />
                </el-select>
              </div>
            </div>
          </div>

          <!-- Idle Timeout Settings (specifically for dsh / deepseek or backends with idle reclamation) -->
          <div
            v-if="supportsIdleTimeout(agent.backend)"
            class="idle-timeout-block inset-block"
            :data-test="`agent-idle-timeout-${agent.backend}`"
          >
            <div class="flex items-center justify-between pb-2 border-b border-platform-border/40">
              <div>
                <strong class="text-xs font-semibold text-platform-text block">ACP 进程空闲断开时间</strong>
                <span class="text-2xs text-platform-text-muted">设置无会话活跃时共享 ACP 子进程的自动释放时长（1~240 分钟）</span>
              </div>
              <span v-if="agent.idleTimeoutMinutes !== undefined" class="tabular-nums text-2xs text-platform-text-muted">
                当前设定：{{ agent.idleTimeoutMinutes }} 分钟
              </span>
            </div>

            <div class="space-y-3 text-xs">
              <div class="flex items-center gap-3 flex-wrap">
                <div class="flex items-center gap-2">
                  <label :for="`idle-timeout-input-${agent.backend}`" class="text-platform-text-muted font-medium">空闲断开时长:</label>
                  <el-input-number
                    :id="`idle-timeout-input-${agent.backend}`"
                    :min="1"
                    :max="240"
                    :step="1"
                    :controls="false"
                    size="small"
                    class="idle-timeout-number w-24"
                    :data-test="`idle-timeout-input-${agent.backend}`"
                    :model-value="idleTimeoutInputs[agent.backend] ?? agent.idleTimeoutMinutes ?? 30"
                    @update:model-value="(val: number | undefined) => (idleTimeoutInputs[agent.backend] = val ?? null)"
                  />
                  <span class="text-platform-text-muted text-xs">分钟</span>
                </div>

                <div class="preset-buttons flex items-center gap-1.5">
                  <el-button size="small" plain @click="setIdleTimeoutPreset(agent.backend, 15)">15m</el-button>
                  <el-button size="small" plain @click="setIdleTimeoutPreset(agent.backend, 30)">30m</el-button>
                  <el-button size="small" plain @click="setIdleTimeoutPreset(agent.backend, 60)">60m</el-button>
                  <el-button size="small" plain @click="setIdleTimeoutPreset(agent.backend, 120)">120m</el-button>
                </div>

                <el-button
                  type="primary"
                  size="small"
                  :data-test="`save-idle-timeout-${agent.backend}`"
                  :loading="idleTimeoutSaving[agent.backend]"
                  @click="saveIdleTimeout(agent.backend)"
                >
                  保存设置
                </el-button>
              </div>
            </div>
          </div>

          </div>

          <!-- Session data management (platform-persisted transcripts) -->
          <div v-show="!props.hideHeader || agentInnerTab === 'data'" class="space-y-4">
            <BuiltinDataPanel v-if="agent.sessionDataOwner" :backend="agent.backend" />

            <!-- Agent usage and quota statistics -->
            <AgentUsagePanel v-if="agent.supportsUsage" :backend="agent.backend" />
          </div>

          <!-- Agent available models catalog -->
          <div
            v-if="showModelCatalog(agent.backend)"
            v-show="!props.hideHeader || agentInnerTab === 'models'"
            class="models inset-block"
            :data-test="`agent-models-${agent.backend}`"
          >
            <div class="models-head flex items-center justify-between pb-2 border-b border-platform-border/40">
              <div>
                <strong class="text-xs font-semibold text-platform-text block">可用模型目录</strong>
                <span class="models-updated text-2xs text-platform-text-muted">{{ updatedAtLabel(agent.backend) }}</span>
              </div>
              <el-button
                size="small"
                text
                :data-test="`agent-models-refresh-${agent.backend}`"
                :disabled="modelsLoading[agent.backend] === true"
                :loading="modelsLoading[agent.backend] === true"
                @click="loadModels(agent.backend, true)"
              >
                刷新模型
              </el-button>
            </div>

            <div class="model-toolbar flex items-center gap-2 flex-wrap">
              <el-input
                v-model="modelSearch[agent.backend]"
                size="small"
                clearable
                placeholder="按模型名称搜索"
                class="flex-1 min-w-[12rem]"
                :data-test="`agent-models-search-${agent.backend}`"
              />
              <el-button
                size="small"
                :data-test="`agent-models-select-all-${agent.backend}`"
                :disabled="
                  modelsLoading[agent.backend] === true ||
                  modelsBulkSaving[agent.backend] === true ||
                  !(models[agent.backend] ?? []).length ||
                  enabledModelCount(agent.backend) === (models[agent.backend] ?? []).length
                "
                :loading="modelsBulkSaving[agent.backend] === true"
                @click="setAllModelsEnabled(agent.backend, true)"
              >
                全选
              </el-button>
              <el-button
                size="small"
                :data-test="`agent-models-clear-all-${agent.backend}`"
                :disabled="
                  modelsLoading[agent.backend] === true ||
                  modelsBulkSaving[agent.backend] === true ||
                  enabledModelCount(agent.backend) === 0
                "
                @click="setAllModelsEnabled(agent.backend, false)"
              >
                清空
              </el-button>
              <span class="text-2xs text-platform-text-muted tabular-nums">
                已启用 {{ enabledModelCount(agent.backend) }}/{{ (models[agent.backend] ?? []).length }}
              </span>
            </div>

            <el-table
              v-if="visibleModelsFor(agent.backend).length || modelsLoading[agent.backend]"
              :data="visibleModelsFor(agent.backend)"
              size="small"
              max-height="256"
              row-key="id"
              class="model-table"
              :empty-text="modelsLoading[agent.backend] ? '正在同步模型目录…' : '没有匹配的模型。'"
            >
              <el-table-column width="56">
                <template #default="{ row }">
                  <el-switch
                    size="small"
                    :model-value="row.enabled !== false"
                    :data-agent-model-toggle="row.id"
                    @change="toggleModelEnabled(agent.backend, row as ModelInfo, $event as boolean)"
                  />
                </template>
              </el-table-column>
              <el-table-column label="模型" min-width="240">
                <template #default="{ row }">
                  <div class="flex flex-col gap-px leading-tight min-w-0">
                    <div class="flex items-center gap-1.5 min-w-0">
                      <el-tag :type="row.enabled !== false ? 'success' : 'info'">
                        {{ row.enabled !== false ? '已启用' : '已停用' }}
                      </el-tag>
                      <span class="model-name font-medium text-platform-text truncate">{{ row.name || row.id }}</span>
                    </div>
                    <div class="flex items-center gap-2 text-platform-text-muted min-w-0">
                      <code class="model-id font-mono truncate">{{ row.id }}</code>
                      <span v-if="row.contextLimit" class="tabular-nums whitespace-nowrap">
                        {{ Math.round(row.contextLimit / 1000) }}k 上下文
                      </span>
                      <span v-if="row.supportsImages" class="text-platform-primary whitespace-nowrap">图片</span>
                      <span v-if="row.variants && row.variants.length" class="model-variants truncate">
                        变体：{{ row.variants.join(' / ') }}
                      </span>
                    </div>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="72" align="right">
                <template #default="{ row }">
                  <el-button
                    size="small"
                    link
                    :data-agent-model-edit="row.id"
                    @click="openEditModel(agent.backend, row as ModelInfo)"
                  >
                    编辑
                  </el-button>
                </template>
              </el-table-column>
            </el-table>

            <p
              v-else-if="!modelsLoading[agent.backend] && !(models[agent.backend] ?? []).length"
              class="models-line text-xs text-platform-text-muted py-1"
            >
              尚未同步模型，点击刷新读取该 Agent 当前可用的模型。
            </p>

            <!-- Model edit dialog: the shared editor shell, same chrome as every
                 other 编辑 X form on the platform. -->
            <EntityFormDialog
              v-if="editingModel"
              :key="`${editingModel.backend}-${editingModel.id}`"
              title="编辑模型"
              subtitle="自定义友好显示名称与上下文 Token 限制"
              :identifier="editingModel.id"
              save-label="保存"
              :saving="editingModel.saving"
              :width="480"
              save-test="agent-model-form-submit"
              data-test="agent-model-form"
              @save="submitEditModel"
              @cancel="cancelEditModel"
            >
              <el-form class="entity-form" label-position="top" @submit.prevent>
                <el-form-item label="显示名称">
                  <el-input v-model="editingModel.name" placeholder="模型友好名称" data-test="agent-model-edit-name" />
                </el-form-item>
                <el-form-item label="上下文 Token 限制（留空按后端默认）">
                  <el-input-number
                    v-model="editingModel.contextLimit"
                    :min="0"
                    :controls="false"
                    class="w-full"
                    placeholder="如 128000"
                    data-test="agent-model-edit-context"
                  />
                </el-form-item>
                <el-form-item>
                  <el-checkbox v-model="editingModel.supportsImages">支持图片输入</el-checkbox>
                  <el-checkbox v-model="editingModel.enabled" class="ml-4">启用此模型</el-checkbox>
                </el-form-item>
              </el-form>
            </EntityFormDialog>
          </div>

          <!-- Diagnostics accordion -->
          <div v-show="!props.hideHeader || agentInnerTab === 'diag'">
          <el-collapse
            class="diagnostics text-xs text-platform-text pt-1 border-t border-platform-border/40"
            :model-value="diagnosticsActive(agent.backend)"
            :data-test="`agent-diagnostics-${agent.backend}`"
          >
            <el-collapse-item name="diagnostics">
              <template #title>
                <div class="flex items-center gap-2 font-medium select-none">
                  <span>后端诊断信息</span>
                  <el-tag :type="diagnosticsTagType(agent.backend)">
                    {{ diagnosticsStatusLabel(agent.backend) }}
                  </el-tag>
                  <el-button
                    size="small"
                    link
                    :loading="agents.diagnosticsLoading"
                    data-test="agent-diagnostics-refresh"
                    @click.stop="runDiagnostics"
                  >
                    重新检测
                  </el-button>
                </div>
              </template>
              <div class="pt-1">
                <BackendDiagnostics
                  v-if="diagnosticsFor(agent.backend).length"
                  :diagnostics="diagnosticsFor(agent.backend)"
                  compact
                />
                <p
                  v-else-if="!agents.diagnosticsLoading"
                  class="text-platform-text-muted py-1"
                  data-test="diagnostics-pending"
                >
                  尚未检测，点击「重新检测」读取该 Agent 的启动诊断。
                </p>
              </div>
            </el-collapse-item>
          </el-collapse>
          </div>
        </article>
    </template>
    </div>
  </section>
</template>

<style scoped>
/* The shell hands this slot over; the page owns the full-bleed header and the
   L0 scrolling canvas underneath it (§2.3). */
.agents-settings {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

/* L2 nested inset inside an L1 white card — never the other way round. */
.inset-block {
  padding: 10px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

/* 库部件的样式干预只能写在 theme/element-tokens.css；这里只碰原生元素。 */
.agent-general-prompt :deep(textarea) {
  font-family: var(--font-mono);
  font-size: var(--text-size-12);
}

.idle-timeout-number :deep(input) {
  font-variant-numeric: tabular-nums;
}

.agent-inner-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--color-border);
  border-radius: calc(var(--radius) + 1px);
  background: var(--color-surface-muted);
}

.agent-inner-tab {
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-size-11);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease-out, color 0.12s ease-out;
}

.agent-inner-tab:hover {
  color: var(--color-text);
}

.agent-inner-tab.active {
  background: var(--color-surface);
  color: var(--color-text);
  font-weight: 600;
  box-shadow: 0 0 0 1px var(--color-border);
}

.registered-agent-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--color-surface);
}

.registered-agent-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border: none;
  border-bottom: 1px solid var(--color-border);
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease-out;
}

.registered-agent-row:last-child {
  border-bottom: none;
}

.registered-agent-row:hover {
  background: var(--color-surface-muted);
}
</style>
