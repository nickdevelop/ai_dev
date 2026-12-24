<script setup lang="ts">
// ModelServiceView: single model service detail & model list view.
// Follows the v2 three-segment list page layout (OrgPromptsView paradigm):
// header (service name + baseUrl info) + panel (ListToolbar / el-table / el-pagination).
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { Box, Delete, Edit, Plus, Search, VideoPlay } from '@element-plus/icons-vue'
import { useModelsStore } from '../../stores/models'
import {
  MODEL_API_OPTIONS,
  MODEL_THINKING_FORMAT_OPTIONS,
  type ModelApi,
  type ModelCompat,
  type ModelDto,
  type ModelInput,
  type ModelType,
  type RemoteModel,
  type ServiceDto,
  type ThinkingFormat,
  type ThinkingLevelMap,
} from '../../api/models'
import {
  EXTENDED_THINKING_LEVELS,
  formatThinkingLevelLabel,
} from '../../shared/utils/thinkingLevels'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import ListToolbar from '../../shared/components/ListToolbar.vue'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import ModelServiceOverview from './ModelServiceOverview.vue'
import ServiceFormDialog from './ServiceFormDialog.vue'
import { formatTokens } from '../../shared/format'

const props = withDefaults(
  defineProps<{
    serviceId?: number
    hideHeader?: boolean
    overview?: boolean
  }>(),
  {
    hideHeader: false,
    overview: false,
  },
)

const emit = defineEmits<{
  'service-selected': [serviceId: number]
}>()

const route = useRoute()
const router = useRouter()
const models = useModelsStore()
const { services, defaultThinkingLevel, loading: modelsLoading, error: modelsError } = storeToRefs(models)

watch(modelsError, (message) => {
  if (message) ElMessage.error(message)
})

onMounted(() => {
  if (services.value.length === 0 && !modelsLoading.value) {
    void models.load()
  }
})

const activeService = computed<ServiceDto | null>(() => {
  if (props.serviceId !== undefined && !Number.isNaN(props.serviceId)) {
    const byProp = services.value.find((s) => s.id === props.serviceId)
    if (byProp) return byProp
  }
  const raw = route?.params?.serviceId
  if (raw !== undefined) {
    const id = Number(raw)
    if (!Number.isNaN(id)) {
      const found = services.value.find((s) => s.id === id)
      if (found) return found
    }
  }
  return services.value[0] ?? null
})

// ------------------------------------------------------- service dialogs ----
const serviceVisible = ref(false)
const editingService = ref<ServiceDto | null>(null)

function openCreateService() {
  editingService.value = null
  serviceVisible.value = true
}

defineExpose({
  openCreateService,
})

function openEditService(service: ServiceDto) {
  editingService.value = service
  serviceVisible.value = true
}

function onServiceSaved(serviceId?: number) {
  serviceVisible.value = false
  if (serviceId !== undefined) {
    emit('service-selected', serviceId)
    if (!props.hideHeader && String(route?.params?.serviceId ?? '') !== String(serviceId)) {
      void router.push({ name: 'models-service', params: { serviceId: String(serviceId) } })
    }
  }
}

async function removeService(service: ServiceDto) {
  const modelCount = service.models?.length || 0
  try {
    await ElMessageBox.confirm(
      `该服务下的 ${modelCount} 个模型配置将一并删除，且无法恢复。`,
      `确定要删除服务「${service.name}」吗？`,
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonType: 'danger' },
    )
  } catch {
    return
  }
  const ok = await models.removeService(service.id)
  if (ok) {
    ElMessage.success(`已删除服务「${service.name}」`)
    const nextId = services.value[0]?.id ?? 0
    emit('service-selected', nextId)
    if (!props.hideHeader) {
      if (services.value.length > 0) {
        void router.replace({ name: 'models-service', params: { serviceId: String(services.value[0].id) } })
      } else {
        void router.replace({ name: 'models' })
      }
    }
  }
}

// ------------------------------------------------- filtering & pagination ---
type ModelTypeFilter = 'all' | ModelType
const typeFilter = ref<ModelTypeFilter>('all')
const keywordDraft = ref('')
const keyword = ref('')

function effectiveModelType(model: Pick<ModelDto, 'modelType'>): ModelType {
  return model.modelType === 'embedding' ? 'embedding' : 'llm'
}

const allModels = computed(() => activeService.value?.models ?? [])
const enabledCount = computed(() => allModels.value.filter((m) => m.enabled).length)
const llmCount = computed(() => allModels.value.filter((m) => effectiveModelType(m) === 'llm').length)
const embeddingCount = computed(
  () => allModels.value.filter((m) => effectiveModelType(m) === 'embedding').length,
)

const filterOptions = computed(() => [
  { label: `全部 (${allModels.value.length})`, value: 'all' as ModelTypeFilter },
  { label: `对话 (${llmCount.value})`, value: 'llm' as ModelTypeFilter },
  { label: `嵌入 (${embeddingCount.value})`, value: 'embedding' as ModelTypeFilter },
])

function applySearch() {
  keyword.value = keywordDraft.value.trim()
}

function resetSearch() {
  keywordDraft.value = ''
  keyword.value = ''
  typeFilter.value = 'all'
}

const filteredModels = computed<ModelDto[]>(() => {
  let list = allModels.value
  if (typeFilter.value !== 'all') {
    list = list.filter((m) => effectiveModelType(m) === typeFilter.value)
  }
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return list
  return list.filter(
    (m) =>
      m.modelId.toLowerCase().includes(kw) ||
      (m.name && m.name.toLowerCase().includes(kw)),
  )
})

const page = ref(1)
const pageSize = ref(10)
const pageSizes = [10, 20, 50]
const totalRows = computed(() => filteredModels.value.length)
const pagedModels = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredModels.value.slice(start, start + pageSize.value)
})

watch([keyword, typeFilter, () => activeService.value?.id], () => {
  page.value = 1
})

watch([totalRows, pageSize], () => {
  const lastPage = Math.max(1, Math.ceil(totalRows.value / pageSize.value))
  if (page.value > lastPage) page.value = lastPage
})

// Reset transient per-service UI state when switching service
watch(
  () => activeService.value?.id,
  () => {
    keywordDraft.value = ''
    keyword.value = ''
    typeFilter.value = 'all'
  },
)

// ------------------------------------------------- remote candidate picking --
const candidates = reactive<Record<number, RemoteModel[]>>({})
const selected = reactive<Record<number, string[]>>({})
const candidateTypes = reactive<Record<number, Record<string, ModelType>>>({})
const fetching = reactive<Record<number, boolean>>({})
const adding = reactive<Record<number, boolean>>({})

function guessModelType(modelId: string): ModelType {
  return /(?:^|[-_/:])(embed|embedding|bge|e5|gte|m3e|bce-embedding|jina-embeddings|nomic-embed|text-embedding)/i.test(
    modelId,
  )
    ? 'embedding'
    : 'llm'
}

async function fetchCandidates(service: ServiceDto) {
  if (fetching[service.id]) return
  fetching[service.id] = true
  try {
    const list = await models.fetchRemote({
      baseUrl: service.baseUrl,
      secretRef: service.hasKey ? service.secretRef : undefined,
    })
    candidates[service.id] = list
    selected[service.id] = []
    const nextTypes: Record<string, ModelType> = {}
    for (const candidate of list) {
      nextTypes[candidate.id] = guessModelType(candidate.id)
    }
    candidateTypes[service.id] = nextTypes
    if (list.length === 0) ElMessage.info('该服务没有返回可添加的模型')
  } finally {
    fetching[service.id] = false
  }
}

function candidateTypeFor(serviceId: number, modelId: string): ModelType {
  return candidateTypes[serviceId]?.[modelId] ?? guessModelType(modelId)
}

function toggleCandidateType(serviceId: number, modelId: string) {
  if (!candidateTypes[serviceId]) candidateTypes[serviceId] = {}
  const current = candidateTypeFor(serviceId, modelId)
  candidateTypes[serviceId][modelId] = current === 'llm' ? 'embedding' : 'llm'
}

function setAllCandidateTypes(serviceId: number, nextType: ModelType) {
  const nextTypes: Record<string, ModelType> = {}
  for (const candidate of candidates[serviceId] ?? []) {
    nextTypes[candidate.id] = nextType
  }
  candidateTypes[serviceId] = nextTypes
}

async function addSelected(service: ServiceDto) {
  const picks = (selected[service.id] ?? []).map(
    (id) => (candidates[service.id] ?? []).find((c) => c.id === id),
  )
  if (picks.length === 0 || adding[service.id]) return

  adding[service.id] = true
  let added = 0
  for (const candidate of picks) {
    if (!candidate) continue
    const modelType = candidateTypeFor(service.id, candidate.id)
    const ok = await models.addModelTo(service.id, {
      modelId: candidate.id,
      name: candidate.name && candidate.name !== '' ? candidate.name : candidate.id,
      modelType,
      supportsText: modelType === 'llm',
      supportsImage: false,
      supportsTools: false,
      contextTokens: 0,
      outputTokens: 0,
      dimensions: 0,
      enabled: true,
    })
    if (ok) added += 1
  }
  adding[service.id] = false
  candidates[service.id] = []
  selected[service.id] = []
  candidateTypes[service.id] = {}
  if (added > 0) ElMessage.success(`已添加 ${added} 个模型`)
}

// ---------------------------------------------------------- model form ------
const modelVisible = ref(false)
const modelFormRef = ref<FormInstance>()
const savingModel = ref(false)
const addingServiceId = ref<number | null>(null)
const editingModelId = ref<number | null>(null)
const modelIsEditing = computed(() => editingModelId.value !== null)
const modelForm = reactive<ModelInput & { modelId: string }>({
  modelId: '',
  name: '',
  modelType: 'llm',
  supportsText: true,
  supportsImage: false,
  supportsTools: false,
  reasoning: false,
  defaultThinkingLevel: '',
  api: '',
  contextTokens: 0,
  outputTokens: 0,
  dimensions: 0,
  enabled: true,
})

const modelDialogTab = ref<'basic' | 'thinking'>('basic')
const compatThinkingFormat = ref<'' | ThinkingFormat>('')
const compatReasoningEffort = ref<'auto' | 'true' | 'false'>('auto')
const compatMaxTokensField = ref<'' | 'max_tokens' | 'max_completion_tokens'>('')

const EXTENDED_LEVEL_SET = new Set<string>(['xhigh', 'max'])

interface ThinkingLevelRow {
  level: (typeof EXTENDED_THINKING_LEVELS)[number]
  enabled: boolean
  mapped: string
  isExtended: boolean
}

const thinkingRows = ref<ThinkingLevelRow[]>(
  EXTENDED_THINKING_LEVELS.map((level) => ({
    level,
    enabled: !EXTENDED_LEVEL_SET.has(level),
    mapped: level,
    isExtended: EXTENDED_LEVEL_SET.has(level),
  })),
)

const enabledThinkingCount = computed(() => thinkingRows.value.filter((r) => r.enabled).length)

const hasCustomThinkingMap = computed(() =>
  thinkingRows.value.some((r) => {
    const val = r.mapped.trim() || r.level
    if (r.isExtended) return r.enabled
    return !r.enabled || val !== r.level
  }),
)

function resetThinkingRows(map: ThinkingLevelMap = {}) {
  thinkingRows.value = EXTENDED_THINKING_LEVELS.map((level) => {
    const isExtended = EXTENDED_LEVEL_SET.has(level)
    const raw = map[level]
    const enabled = isExtended ? typeof raw === 'string' && raw.length > 0 : raw !== null
    const mapped = typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : level
    return { level, enabled, mapped, isExtended }
  })
}

function restoreDefaultThinkingRows() {
  resetThinkingRows({})
  if (
    modelForm.defaultThinkingLevel &&
    !selectableDefaultLevels.value.includes(modelForm.defaultThinkingLevel as typeof EXTENDED_THINKING_LEVELS[number])
  ) {
    modelForm.defaultThinkingLevel = ''
  }
}

function onThinkingRowToggle(row: ThinkingLevelRow, checked: boolean) {
  if (!checked && enabledThinkingCount.value <= 1) {
    row.enabled = true
    ElMessage.warning('开启思考时至少保留一个可用级别')
    return
  }
  row.enabled = checked
  if (!checked && modelForm.defaultThinkingLevel === row.level) {
    modelForm.defaultThinkingLevel = ''
  }
}

function onThinkingRowBlur(row: ThinkingLevelRow) {
  if (!row.mapped.trim()) {
    row.mapped = row.level
  } else {
    row.mapped = row.mapped.trim()
  }
}

function resetRowMapping(row: ThinkingLevelRow) {
  row.mapped = row.level
}

watch(
  () => modelForm.modelType,
  (nextType) => {
    if (nextType === 'embedding') {
      modelDialogTab.value = 'basic'
    }
  },
)

const selectableDefaultLevels = computed(() => {
  if (!modelForm.reasoning) return []
  return thinkingRows.value.filter((r) => r.enabled).map((r) => r.level)
})

function resetAdvancedFields(model?: ModelDto) {
  modelDialogTab.value = 'basic'
  compatThinkingFormat.value = model?.compat?.thinkingFormat ?? ''
  compatReasoningEffort.value =
    model?.compat?.supportsReasoningEffort === true
      ? 'true'
      : model?.compat?.supportsReasoningEffort === false
        ? 'false'
        : 'auto'
  compatMaxTokensField.value = model?.compat?.maxTokensField ?? ''
  resetThinkingRows(model?.thinkingLevelMap ?? {})
}

function buildAdvancedPayload(): { thinkingLevelMap: ThinkingLevelMap; compat: ModelCompat } | null {
  const map: ThinkingLevelMap = {}
  for (const row of thinkingRows.value) {
    const val = row.mapped.trim() || row.level
    if (row.isExtended) {
      if (row.enabled) {
        map[row.level] = val
      }
    } else {
      if (!row.enabled) {
        map[row.level] = null
      } else if (val !== row.level) {
        map[row.level] = val
      }
    }
  }

  const compat: ModelCompat = {}
  if (compatThinkingFormat.value) compat.thinkingFormat = compatThinkingFormat.value
  if (compatReasoningEffort.value === 'true') compat.supportsReasoningEffort = true
  else if (compatReasoningEffort.value === 'false') compat.supportsReasoningEffort = false
  if (compatMaxTokensField.value) compat.maxTokensField = compatMaxTokensField.value

  return { thinkingLevelMap: map, compat }
}

const MODEL_TYPE_OPTIONS: Array<{ label: string; value: ModelType }> = [
  { label: '对话', value: 'llm' },
  { label: '嵌入', value: 'embedding' },
]

const REASONING_EFFORT_MODE_OPTIONS: Array<{ label: string; value: 'auto' | 'true' | 'false' }> = [
  { label: '自动', value: 'auto' },
  { label: '支持', value: 'true' },
  { label: '不支持', value: 'false' },
]

const modelRules: FormRules = {
  modelId: [{ required: true, message: '请输入模型 ID', trigger: 'blur' }],
  name: [{ required: true, message: '请输入友好名称', trigger: 'blur' }],
}

const capabilityValues = computed({
  get: () =>
    (['supportsText', 'supportsImage', 'supportsTools'] as const)
      .filter((key) => modelForm[key])
      .map((key) => key),
  set: (next: string[]) => {
    modelForm.supportsText = next.includes('supportsText')
    modelForm.supportsImage = next.includes('supportsImage')
    modelForm.supportsTools = next.includes('supportsTools')
  },
})

const CAPABILITIES = [
  { key: 'supportsText', label: '文本' },
  { key: 'supportsImage', label: '图片' },
  { key: 'supportsTools', label: '工具' },
] as const

function openModelCreate(service: ServiceDto) {
  addingServiceId.value = service.id
  editingModelId.value = null
  const defaultType: ModelType = typeFilter.value === 'embedding' ? 'embedding' : 'llm'
  Object.assign(modelForm, {
    modelId: '',
    name: '',
    modelType: defaultType,
    supportsText: defaultType === 'llm',
    supportsImage: false,
    supportsTools: false,
    reasoning: false,
    defaultThinkingLevel: '',
    api: '',
    contextTokens: 0,
    outputTokens: 0,
    dimensions: 0,
    enabled: true,
  })
  resetAdvancedFields()
  modelVisible.value = true
}

function openModelEdit(model: ModelDto, initialTab: 'basic' | 'thinking' = 'basic') {
  addingServiceId.value = null
  editingModelId.value = model.id
  const modelType = effectiveModelType(model)
  Object.assign(modelForm, {
    modelId: model.modelId,
    name: model.name,
    modelType,
    supportsText: model.supportsText,
    supportsImage: model.supportsImage,
    supportsTools: model.supportsTools,
    reasoning: Boolean(model.reasoning),
    defaultThinkingLevel: model.defaultThinkingLevel ?? '',
    api: model.api ?? '',
    contextTokens: model.contextTokens,
    outputTokens: model.outputTokens,
    dimensions: model.dimensions ?? 0,
    enabled: model.enabled,
  })
  resetAdvancedFields(model)
  if (modelType === 'llm' && initialTab === 'thinking') {
    modelDialogTab.value = 'thinking'
  }
  modelVisible.value = true
}

async function submitModel() {
  if (savingModel.value) return
  if (addingServiceId.value === null && editingModelId.value === null) return
  const valid = await modelFormRef.value?.validate().catch(() => false)
  if (!valid) {
    modelDialogTab.value = 'basic'
    return
  }

  const isEmbedding = modelForm.modelType === 'embedding'
  let thinkingLevelMap: ThinkingLevelMap = {}
  let compat: ModelCompat = {}
  if (!isEmbedding) {
    const advanced = buildAdvancedPayload()
    if (!advanced) return
    thinkingLevelMap = advanced.thinkingLevelMap
    compat = advanced.compat
  }

  const payload: ModelInput = {
    modelId: modelForm.modelId,
    name: modelForm.name,
    modelType: modelForm.modelType,
    supportsText: isEmbedding ? false : modelForm.supportsText,
    supportsImage: isEmbedding ? false : modelForm.supportsImage,
    supportsTools: isEmbedding ? false : modelForm.supportsTools,
    reasoning: isEmbedding ? false : Boolean(modelForm.reasoning),
    defaultThinkingLevel: isEmbedding || !modelForm.reasoning ? '' : (modelForm.defaultThinkingLevel || ''),
    api: isEmbedding ? '' : ((modelForm.api || '') as ModelApi | ''),
    thinkingLevelMap: isEmbedding ? {} : thinkingLevelMap,
    compat: isEmbedding ? {} : compat,
    contextTokens: modelForm.contextTokens ?? 0,
    outputTokens: isEmbedding ? 0 : (modelForm.outputTokens ?? 0),
    dimensions: isEmbedding ? (modelForm.dimensions ?? 0) : 0,
    enabled: modelForm.enabled,
  }

  savingModel.value = true
  let ok = false
  if (addingServiceId.value !== null) {
    ok = await models.addModelTo(addingServiceId.value, payload)
  } else if (editingModelId.value !== null) {
    ok = await models.saveModel(editingModelId.value, payload)
  }
  savingModel.value = false
  if (ok) {
    const isCreate = addingServiceId.value !== null
    modelVisible.value = false
    addingServiceId.value = null
    editingModelId.value = null
    ElMessage.success(isCreate ? `已添加模型「${payload.name}」` : `已保存模型「${payload.name}」`)
  }
}

const togglingId = ref<number | null>(null)
async function toggleModelEnabled(model: ModelDto, nextEnabled: boolean) {
  if (togglingId.value === model.id) return
  togglingId.value = model.id
  const modelType = effectiveModelType(model)
  const ok = await models.saveModel(model.id, {
    modelId: model.modelId,
    name: model.name,
    modelType,
    supportsText: model.supportsText,
    supportsImage: model.supportsImage,
    supportsTools: model.supportsTools,
    reasoning: Boolean(model.reasoning),
    defaultThinkingLevel: model.defaultThinkingLevel ?? '',
    api: model.api ?? '',
    thinkingLevelMap: model.thinkingLevelMap ?? {},
    compat: model.compat ?? {},
    contextTokens: model.contextTokens,
    outputTokens: model.outputTokens,
    dimensions: model.dimensions ?? 0,
    enabled: nextEnabled,
  })
  togglingId.value = null
  if (ok) {
    ElMessage.success(nextEnabled ? `已启用模型「${model.name}」` : `已停用模型「${model.name}」`)
  }
}

async function removeModel(model: ModelDto) {
  try {
    await ElMessageBox.confirm(
      `模型「${model.name}」（${model.modelId}）将被永久移除。`,
      '确定要删除此模型吗？',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonType: 'danger' },
    )
  } catch {
    return
  }
  const ok = await models.removeModel(model.id)
  if (ok) ElMessage.success(`已删除模型「${model.name}」`)
}

// ------------------------------------------------------------ test feedback -
const lastTest = reactive<Record<number, { text: string; ok: boolean } | null>>({})
const testing = reactive<Record<number, boolean>>({})

async function runTest(service: ServiceDto, model: ModelDto) {
  if (testing[model.id]) return
  testing[model.id] = true
  try {
    const modelType = effectiveModelType(model)
    const result = await models.test({
      baseUrl: service.baseUrl,
      secretRef: service.hasKey ? service.secretRef : undefined,
      modelId: model.modelId,
      modelType,
      dimensions: modelType === 'embedding' && model.dimensions > 0 ? model.dimensions : undefined,
    })
    if (result) {
      const dimSuffix = result.dimensions && result.dimensions > 0 ? `，${result.dimensions} 维` : ''
      lastTest[service.id] = {
        ok: true,
        text: `${model.name}：调用正常（${result.latencyMs}ms${dimSuffix}）`,
      }
      ElMessage.success(`${model.name}：调用正常（${result.latencyMs}ms${dimSuffix}）`)
    } else {
      lastTest[service.id] = { ok: false, text: `${model.name}：${modelsError.value || '测试失败'}` }
    }
  } finally {
    testing[model.id] = false
  }
}

// ------------------------------------------------------------ empty states --
const emptyState = computed<'loading' | 'filtered' | 'empty'>(() => {
  if (modelsLoading.value) return 'loading'
  return keyword.value ? 'filtered' : 'empty'
})

const emptyTitle = computed(() =>
  emptyState.value === 'filtered'
    ? '没有匹配的模型'
    : typeFilter.value === 'all'
      ? '该服务下还没有模型'
      : `该服务下没有 ${typeFilter.value === 'embedding' ? '嵌入' : '对话'} 模型`,
)

const emptyHint = computed(() => {
  if (emptyState.value === 'filtered') {
    return `关键词「${keyword.value}」没有命中任何模型 ID 或名称。`
  }
  return '点击「获取模型」从端点拉取模型清单，或点击「手动添加」直接录入。'
})
</script>

<template>
  <div
    class="models-service-view"
    data-test="models-service-view"
    aria-label="模型管理"
  >
    <template v-if="props.overview">
      <ModelServiceOverview
        @select="emit('service-selected', $event)"
        @create="openCreateService"
      />
    </template>

    <template v-else-if="!activeService">
      <header v-if="!props.hideHeader" class="page-header">
        <div class="page-header-left">
          <div class="page-title-row">
            <h1 class="page-title">模型</h1>
          </div>
          <p class="page-subtitle">
            配置 OpenAI 兼容服务端点，按模型区分对话（对话与 Agent）与嵌入（记忆与知识库向量）。
          </p>
        </div>
      </header>
      <div class="page-list-body items-center justify-center">
        <ListEmptyState
          :state="modelsLoading ? 'loading' : 'empty'"
          :icon="Box"
          title="暂未配置模型服务"
          hint="接入 OpenAI、DeepSeek、Ollama 等模型 API 后，即可一键获取远端模型列表并供 Chat 与 Agent 选用。"
        >
          <el-button type="primary" :icon="Plus" data-test="btn-create-service-empty" @click="openCreateService">
            新增服务
          </el-button>
        </ListEmptyState>
      </div>
    </template>

    <template v-else>
      <!-- 主从变体：状态徐章同行右置于 .page-title-row，父级服务动作（编辑 / 删除服务）入 .page-header-actions。 -->
      <header v-if="!props.hideHeader" class="page-header">
        <div class="page-header-left">
          <div class="page-title-row">
            <h1 class="page-title" data-test="model-service-title">{{ activeService.name }}</h1>
            <el-tag v-if="!activeService.enabled" type="info" disable-transitions>已停用</el-tag>
          </div>
          <p class="page-subtitle" data-test="model-service-subtitle">
            <code class="path-code">{{ activeService.baseUrl }}</code>
            <span class="ml-2 tabular-nums">
              共 {{ allModels.length }} 个模型 · 已启用 {{ enabledCount }} 个
            </span>
          </p>
        </div>
        <div class="page-header-actions">
          <el-button
            :icon="Edit"
            :data-test="`btn-edit-service-${activeService.id}`"
            @click="openEditService(activeService)"
          >
            编辑服务
          </el-button>
          <el-button
            type="danger"
            plain
            :icon="Delete"
            :data-test="`btn-delete-service-${activeService.id}`"
            @click="removeService(activeService)"
          >
            删除服务
          </el-button>
        </div>
      </header>

      <div class="page-list-body" data-test="model-panel" :data-service="activeService.id">
        <section class="surface-card surface-card--flush">
          <div v-if="props.hideHeader" class="embedded-service-head">
            <div class="embedded-service-main">
              <strong class="embedded-service-name" data-test="model-service-title">{{ activeService.name }}</strong>
              <el-tag v-if="!activeService.enabled" type="info" disable-transitions>已停用</el-tag>
              <code class="path-code embedded-service-url truncate" data-test="model-service-subtitle">{{ activeService.baseUrl }}</code>
              <span class="embedded-service-count tabular-nums">
                {{ enabledCount }}/{{ allModels.length }} 启用
              </span>
            </div>
            <div class="embedded-service-actions">
              <el-button
                size="small"
                link
                type="primary"
                :icon="Edit"
                :data-test="`btn-edit-service-${activeService.id}`"
                @click="openEditService(activeService)"
              >
                编辑
              </el-button>
              <el-button
                size="small"
                link
                type="danger"
                :icon="Delete"
                :data-test="`btn-delete-service-${activeService.id}`"
                @click="removeService(activeService)"
              >
                删除
              </el-button>
            </div>
          </div>
          <div class="list-band-toolbar">
              <ListToolbar
                v-model:keyword="keywordDraft"
                placeholder="搜索模型…"
                hint="搜索模型 ID 或名称…"
                search-test="btn-search-models"
                reset-test="btn-reset-models"
                @search="applySearch"
                @reset="resetSearch"
              >
                <template #actions>
                  <el-button
                    type="primary"
                    :loading="fetching[activeService.id]"
                    :icon="Search"
                    :data-fetch-models="activeService.id"
                    @click="fetchCandidates(activeService)"
                  >
                    获取模型
                  </el-button>
                  <el-button
                    :icon="Plus"
                    :data-test="`btn-add-model-${activeService.id}`"
                    @click="openModelCreate(activeService)"
                  >
                    手动添加
                  </el-button>
                </template>

                <template #filters>
                  <el-select
                    v-model="typeFilter"
                    class="list-page-filter"
                    data-test="model-type-filter"
                    aria-label="按模型类型筛选"
                  >
                    <el-option
                      v-for="option in filterOptions"
                      :key="option.value"
                      :label="option.label"
                      :value="option.value"
                    />
                  </el-select>
                </template>
              </ListToolbar>
            </div>

          <!-- Remote candidates picker -->
          <div v-if="candidates[activeService.id]?.length" class="candidates" data-test="candidate-panel">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="candidates-title">勾选要添加至本服务的模型（点击右侧标签可切换 对话 / 嵌入）</span>
              <div class="flex items-center gap-2">
                <el-button link size="small" @click="setAllCandidateTypes(activeService.id, 'llm')">全设为 对话</el-button>
                <el-button link size="small" @click="setAllCandidateTypes(activeService.id, 'embedding')">
                  全设为 嵌入
                </el-button>
                <span class="tabular-nums text-platform-text-muted">
                  {{ candidates[activeService.id].length }} 个远端模型 · 已选 {{ (selected[activeService.id] ?? []).length }}
                </span>
              </div>
            </div>
            <el-checkbox-group v-model="selected[activeService.id]" class="candidate-grid">
              <div
                v-for="candidate in candidates[activeService.id]"
                :key="candidate.id"
                class="candidate-card inline-flex items-center gap-1"
              >
                <el-checkbox :value="candidate.id" :data-candidate="candidate.id">
                  <code class="path-code path-code--clamp truncate">{{ candidate.name || candidate.id }}</code>
                </el-checkbox>
                <el-button
                  link
                  size="small"
                  :data-candidate-type="candidate.id"
                  @click="toggleCandidateType(activeService.id, candidate.id)"
                >
                  <el-tag
                    :class="[
                      'entity-chip',
                      candidateTypeFor(activeService.id, candidate.id) === 'embedding'
                        ? 'entity-chip--model-embedding'
                        : 'entity-chip--model-llm',
                    ]"
                    disable-transitions
                  >
                    {{ candidateTypeFor(activeService.id, candidate.id) === 'embedding' ? '嵌入' : '对话' }}
                  </el-tag>
                </el-button>
              </div>
            </el-checkbox-group>
            <div class="flex justify-end gap-2">
              <el-button @click="candidates[activeService.id] = []">收起</el-button>
              <el-button
                type="primary"
                :loading="adding[activeService.id]"
                :data-add-selected="activeService.id"
                @click="addSelected(activeService)"
              >
                添加选中
              </el-button>
            </div>
          </div>

          <div class="list-band-table">
            <el-table :data="pagedModels" row-key="id" size="small" height="100%" data-test="model-table">
              <el-table-column label="模型与 ID" min-width="210" show-overflow-tooltip>
                <template #default="{ row }">
                  <div class="model-cell-stack">
                    <span class="font-medium text-foreground truncate">{{ row.name }}</span>
                    <code v-if="row.name !== row.modelId" class="model-cell-id font-mono truncate">{{ row.modelId }}</code>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="类型" width="68">
                <template #default="{ row }">
                  <el-tag
                    :class="[
                      'entity-chip',
                      effectiveModelType(row as ModelDto) === 'embedding'
                        ? 'entity-chip--model-embedding'
                        : 'entity-chip--model-llm',
                    ]"
                    disable-transitions
                  >
                    {{ effectiveModelType(row as ModelDto) === 'embedding' ? '嵌入' : '对话' }}
                  </el-tag>
                </template>
              </el-table-column>

              <el-table-column label="能力 / 规格" min-width="116">
                <template #default="{ row }">
                  <template v-if="effectiveModelType(row as ModelDto) === 'embedding'">
                    <span class="font-mono text-platform-text-muted">
                      {{ row.dimensions > 0 ? `${row.dimensions} 维` : '默认维度' }}
                    </span>
                  </template>
                  <div v-else class="inline-flex items-center gap-1 flex-wrap">
                    <el-tag
                      v-if="row.supportsText"
                      class="entity-chip entity-chip--cap-text"
                      disable-transitions
                    >
                      文本
                    </el-tag>
                    <el-tag
                      v-if="row.supportsImage"
                      class="entity-chip entity-chip--cap-image"
                      disable-transitions
                    >
                      图片
                    </el-tag>
                    <el-tag
                      v-if="row.supportsTools"
                      class="entity-chip entity-chip--cap-tools"
                      disable-transitions
                    >
                      工具
                    </el-tag>
                    <span v-if="!row.supportsText && !row.supportsImage && !row.supportsTools" class="text-platform-text-muted">
                      —
                    </span>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="思考" width="72">
                <template #default="{ row }">
                  <template v-if="effectiveModelType(row as ModelDto) === 'embedding'">
                    <span class="text-platform-text-muted">—</span>
                  </template>
                  <button
                    v-else-if="row.reasoning"
                    type="button"
                    class="model-thinking-btn"
                    :title="'点击编辑思考与兼容配置'"
                    :data-test="`tag-model-reasoning-${row.id}`"
                    @click="openModelEdit(row as ModelDto, 'thinking')"
                  >
                    <el-tag type="warning" class="entity-chip" disable-transitions>
                      {{ row.defaultThinkingLevel ? formatThinkingLevelLabel(row.defaultThinkingLevel) : '默认' }}
                    </el-tag>
                  </button>
                  <button
                    v-else
                    type="button"
                    class="model-thinking-off-btn"
                    title="未开启思考，点击配置"
                    @click="openModelEdit(row as ModelDto, 'thinking')"
                  >
                    关闭
                  </button>
                </template>
              </el-table-column>

              <el-table-column label="上下文 / 输出" width="108" align="right">
                <template #default="{ row }">
                  <span class="font-mono tabular-nums">
                    {{ row.contextTokens ? formatTokens(row.contextTokens) : '-' }}
                    <span class="text-platform-text-muted">/</span>
                    {{
                      effectiveModelType(row as ModelDto) === 'embedding'
                        ? '-'
                        : row.outputTokens
                          ? formatTokens(row.outputTokens)
                          : '-'
                    }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="启用" width="60" align="center">
                <template #default="{ row }">
                  <el-switch
                    :model-value="row.enabled"
                    size="small"
                    :loading="togglingId === row.id"
                    :data-test="`switch-model-enabled-${row.id}`"
                    :aria-label="`启用 ${row.name}`"
                    @change="(val: string | number | boolean) => toggleModelEnabled(row as ModelDto, Boolean(val))"
                  />
                </template>
              </el-table-column>

              <el-table-column label="操作" width="136" align="right" fixed="right">
                <template #default="{ row }">
                  <div class="inline-flex items-center">
                    <el-button
                      link
                      type="primary"
                      size="small"
                      :loading="testing[row.id]"
                      :data-test-model="row.id"
                      @click="runTest(activeService, row as ModelDto)"
                    >
                      测试
                    </el-button>
                    <el-button
                      link
                      type="primary"
                      size="small"
                      :data-test="`btn-edit-model-${row.id}`"
                      @click="openModelEdit(row as ModelDto)"
                    >
                      编辑
                    </el-button>
                    <el-button
                      link
                      type="danger"
                      size="small"
                      :data-test="`btn-delete-model-${row.id}`"
                      @click="removeModel(row as ModelDto)"
                    >
                      删除
                    </el-button>
                  </div>
                </template>
              </el-table-column>

              <template #empty>
                <ListEmptyState
                  :state="emptyState"
                  :icon="Box"
                  :title="emptyTitle"
                  :hint="emptyHint"
                  @reset="resetSearch"
                >
                  <el-button
                    v-if="emptyState === 'empty'"
                    type="primary"
                    :icon="Plus"
                    @click="openModelCreate(activeService)"
                  >
                    手动添加
                  </el-button>
                </ListEmptyState>
              </template>
            </el-table>
          </div>

          <p
            v-if="lastTest[activeService.id]"
            class="test-line"
            :class="{ 'is-failed': lastTest[activeService.id]?.ok === false }"
            data-test="model-test-line"
          >
            <span>{{ lastTest[activeService.id]?.text }}</span>
            <el-button link size="small" @click="lastTest[activeService.id] = null">忽略</el-button>
          </p>

          <div class="list-band-footer" data-test="model-pagination">
            <el-pagination
              v-model:current-page="page"
              v-model:page-size="pageSize"
              :total="totalRows"
              :page-sizes="pageSizes"
              size="small"
              background
              layout="total, sizes, prev, pager, next"
            />
          </div>
        </section>
      </div>
    </template>

    <ServiceFormDialog
      v-if="serviceVisible"
      :service="editingService"
      @cancel="serviceVisible = false"
      @saved="onServiceSaved"
    />

    <!-- Model create / edit -->
    <EntityFormDialog
      v-if="modelVisible"
      :title="modelIsEditing ? '编辑模型' : '添加模型'"
      subtitle="配置模型基础规格、思考能力与 OpenAI 兼容参数"
      :identifier="modelIsEditing ? editingModelId : null"
      :saving="savingModel"
      :width="720"
      save-test="btn-save-model"
      data-test="model-edit-dialog"
      @save="submitModel"
      @cancel="modelVisible = false"
    >
      <div class="model-dialog-topbar">
        <div v-if="modelForm.modelType === 'llm'" class="model-dialog-tabs" role="tablist" aria-label="模型配置分组">
          <button
            type="button"
            role="tab"
            class="model-dialog-tab"
            :class="{ active: modelDialogTab === 'basic' }"
            :aria-selected="modelDialogTab === 'basic'"
            data-test="model-dialog-tab-basic"
            @click="modelDialogTab = 'basic'"
          >
            基础配置
          </button>
          <button
            type="button"
            role="tab"
            class="model-dialog-tab"
            :class="{ active: modelDialogTab === 'thinking' }"
            :aria-selected="modelDialogTab === 'thinking'"
            data-test="model-dialog-tab-thinking"
            @click="modelDialogTab = 'thinking'"
          >
            思考与兼容
            <span v-if="modelForm.reasoning" class="model-dialog-tab-dot" aria-hidden="true" />
          </button>
        </div>
        <div v-else />

        <label class="model-inline-toggle">
          <span>启用此模型</span>
          <el-switch v-model="modelForm.enabled" size="small" data-test="switch-model-enabled" />
        </label>
      </div>

      <el-form
        ref="modelFormRef"
        :model="modelForm"
        :rules="modelRules"
        label-position="top"
        class="model-compact-form"
        @submit.prevent="submitModel"
      >
        <!-- Tab 1: Basic configuration -->
        <div v-show="modelForm.modelType !== 'llm' || modelDialogTab === 'basic'" class="space-y-3">
          <div class="model-type-row">
            <span class="model-inline-label">模型类型</span>
            <el-segmented
              v-model="modelForm.modelType"
              :options="MODEL_TYPE_OPTIONS"
              size="small"
              data-test="segment-model-type"
            />
            <span class="model-inline-hint">
              {{
                modelForm.modelType === 'embedding'
                  ? '仅用于记忆与知识库向量化，不出现在对话选择清单'
                  : '用于对话与 Coding Agent'
              }}
            </span>
          </div>

          <div class="entity-grid-2">
            <el-form-item label="模型 ID（API 入参）" prop="modelId">
              <el-input
                v-model="modelForm.modelId"
                class="entity-mono-input"
                placeholder="例如：deepseek-reasoner"
                data-test="input-model-id"
              />
            </el-form-item>
            <el-form-item label="友好名称" prop="name">
              <el-input
                v-model="modelForm.name"
                maxlength="60"
                placeholder="界面展示名称"
                data-test="input-model-name"
              />
            </el-form-item>
          </div>

          <div v-if="modelForm.modelType === 'llm'" class="model-specs-grid">
            <el-form-item label="上下文 Token">
              <el-input-number
                v-model="modelForm.contextTokens"
                :min="0"
                :step="1024"
                :controls-position="'right'"
                class="w-full"
                data-test="input-model-context-tokens"
              />
            </el-form-item>
            <el-form-item label="最大输出 Token">
              <el-input-number
                v-model="modelForm.outputTokens"
                :min="0"
                :step="256"
                :controls-position="'right'"
                class="w-full"
                data-test="input-model-output-tokens"
              />
            </el-form-item>
            <el-form-item label="能力支持">
              <el-checkbox-group v-model="capabilityValues" class="model-cap-checks" data-test="check-model-capabilities">
                <el-checkbox v-for="cap in CAPABILITIES" :key="cap.key" :value="cap.key">
                  {{ cap.label }}
                </el-checkbox>
              </el-checkbox-group>
            </el-form-item>
          </div>

          <div v-else class="entity-grid-2">
            <el-form-item label="最大输入 Token">
              <el-input-number
                v-model="modelForm.contextTokens"
                :min="0"
                :step="512"
                :controls-position="'right'"
                class="w-full"
                data-test="input-model-context-tokens"
              />
            </el-form-item>
            <el-form-item label="向量维度（0 = 默认，测试可探测）">
              <el-input-number
                v-model="modelForm.dimensions"
                :min="0"
                :step="128"
                :controls-position="'right'"
                class="w-full"
                data-test="input-model-dimensions"
              />
            </el-form-item>
          </div>
        </div>

        <!-- Tab 2: Thinking & protocol compatibility (LLM only) -->
        <div v-show="modelForm.modelType === 'llm' && modelDialogTab === 'thinking'" class="space-y-3">
          <!-- Compact thinking master bar -->
          <div class="thinking-master-bar">
            <label class="model-inline-toggle">
              <el-switch v-model="modelForm.reasoning" size="small" data-test="switch-model-reasoning" />
              <span class="font-medium text-platform-text">支持思考（reasoning）</span>
            </label>
            <div class="thinking-default-inline">
              <span class="model-inline-label">默认级别</span>
              <el-select
                v-model="modelForm.defaultThinkingLevel"
                :disabled="!modelForm.reasoning"
                size="small"
                clearable
                class="thinking-default-select"
                :placeholder="`跟随全局 (${formatThinkingLevelLabel(defaultThinkingLevel)})`"
                data-test="select-model-default-thinking"
              >
                <el-option
                  v-for="lvl in selectableDefaultLevels"
                  :key="lvl"
                  :label="`${formatThinkingLevelLabel(lvl)} (${lvl})`"
                  :value="lvl"
                />
              </el-select>
            </div>
          </div>

          <!-- Compact protocol & OpenAI compat row -->
          <div class="model-compat-grid">
            <el-form-item label="协议类型 (api)">
              <el-select v-model="modelForm.api" size="small" class="w-full" data-test="select-model-api">
                <el-option
                  v-for="opt in MODEL_API_OPTIONS"
                  :key="opt.value || 'auto'"
                  :label="opt.label"
                  :value="opt.value"
                />
              </el-select>
            </el-form-item>
            <el-form-item label="thinkingFormat">
              <el-select
                v-model="compatThinkingFormat"
                size="small"
                class="w-full"
                data-test="select-model-thinking-format"
              >
                <el-option
                  v-for="opt in MODEL_THINKING_FORMAT_OPTIONS"
                  :key="opt.value || 'auto'"
                  :label="opt.label"
                  :value="opt.value"
                />
              </el-select>
            </el-form-item>
            <el-form-item label="maxTokensField">
              <el-select v-model="compatMaxTokensField" size="small" class="w-full">
                <el-option label="自动 (auto)" value="" />
                <el-option label="max_tokens" value="max_tokens" />
                <el-option label="max_completion_tokens" value="max_completion_tokens" />
              </el-select>
            </el-form-item>
          </div>

          <div class="thinking-effort-row">
            <span class="model-inline-label">supportsReasoningEffort</span>
            <el-segmented v-model="compatReasoningEffort" :options="REASONING_EFFORT_MODE_OPTIONS" size="small" />
            <span class="model-inline-hint">控制请求是否附加 reasoning_effort 字段</span>
          </div>

          <!-- Checklist-based thinkingLevelMap editor -->
          <div class="thinking-map-box" :class="{ 'is-disabled': !modelForm.reasoning }" data-test="thinking-map-list">
            <div class="thinking-map-head">
              <div class="flex items-center gap-2 min-w-0">
                <span class="thinking-map-title">思考级别与映射</span>
                <span class="model-inline-hint">勾选确定支持档位，右侧可改写发往上游的参数值</span>
              </div>
              <el-button
                v-if="hasCustomThinkingMap"
                link
                size="small"
                type="primary"
                :disabled="!modelForm.reasoning"
                data-test="thinking-map-reset-all"
                @click="restoreDefaultThinkingRows"
              >
                恢复默认
              </el-button>
            </div>

            <div class="thinking-map-rows">
              <div
                v-for="row in thinkingRows"
                :key="row.level"
                class="thinking-map-row"
                :class="{ 'is-unchecked': !row.enabled }"
                :data-test="`thinking-map-row-${row.level}`"
              >
                <div class="thinking-map-check">
                  <el-checkbox
                    :model-value="row.enabled"
                    :disabled="!modelForm.reasoning || (row.enabled && enabledThinkingCount <= 1)"
                    :data-test="`thinking-map-check-${row.level}`"
                    @change="(val: string | number | boolean) => onThinkingRowToggle(row, Boolean(val))"
                  >
                    <span class="thinking-map-label">{{ formatThinkingLevelLabel(row.level) }}</span>
                    <code class="thinking-map-code">{{ row.level }}</code>
                  </el-checkbox>
                </div>

                <div class="thinking-map-input-wrap">
                  <el-input
                    v-model="row.mapped"
                    size="small"
                    class="entity-mono-input thinking-map-input"
                    :disabled="!modelForm.reasoning || !row.enabled"
                    :placeholder="row.level"
                    :data-test="`thinking-map-input-${row.level}`"
                    @blur="onThinkingRowBlur(row)"
                  />
                  <el-button
                    v-if="row.enabled && row.mapped.trim() !== '' && row.mapped.trim() !== row.level"
                    link
                    size="small"
                    :disabled="!modelForm.reasoning"
                    title="还原为默认名"
                    @click="resetRowMapping(row)"
                  >
                    还原
                  </el-button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </el-form>
    </EntityFormDialog>
  </div>
</template>

<style scoped>
/* The shell hands this slot over; the page owns the full-bleed header and the
   L0 canvas underneath it. */
.models-service-view {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.model-dialog-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.model-dialog-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--color-border);
  border-radius: calc(var(--radius) + 1px);
  background: var(--color-surface-muted);
}

.model-inline-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  cursor: pointer;
  white-space: nowrap;
}

.model-inline-label {
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text);
  white-space: nowrap;
}

.model-inline-hint {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.model-compact-form :deep(.el-form-item) {
  margin-bottom: 10px;
}

.model-compact-form :deep(.el-form-item__label) {
  padding-bottom: 4px;
  font-size: var(--text-size-11);
  line-height: 1.3;
  color: var(--color-text-muted);
}

.model-type-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.model-specs-grid {
  display: grid;
  grid-template-columns: 1fr 1fr 1.2fr;
  gap: 12px;
  align-items: start;
}

.model-cap-checks {
  display: flex;
  align-items: center;
  gap: 12px;
  height: var(--control-height);
}

.model-cap-checks :deep(.el-checkbox) {
  margin-right: 0;
}

.thinking-master-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.thinking-default-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.thinking-default-select {
  width: 196px;
}

.model-compat-grid {
  display: grid;
  grid-template-columns: 1fr 1.2fr 0.9fr;
  gap: 12px;
}

.thinking-effort-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.thinking-map-box {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.thinking-map-box.is-disabled {
  opacity: 0.65;
}

.thinking-map-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.thinking-map-title {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
  white-space: nowrap;
}

.thinking-map-rows {
  display: flex;
  flex-direction: column;
}

.thinking-map-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--color-border);
}

.thinking-map-row:last-child {
  border-bottom: none;
}

.thinking-map-row.is-unchecked {
  background: var(--color-surface-muted);
}

.thinking-map-check {
  min-width: 150px;
}

.thinking-map-check :deep(.el-checkbox) {
  height: 26px;
}

.thinking-map-label {
  font-size: var(--text-size-12);
  color: var(--color-text);
  margin-right: 6px;
}

.thinking-map-code {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.thinking-map-input-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  max-width: 260px;
}

.thinking-map-input {
  width: 100%;
}

.model-thinking-btn {
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.model-thinking-off-btn {
  padding: 1px 4px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-size-11);
  cursor: pointer;
}

.model-thinking-off-btn:hover {
  background: var(--color-surface-muted);
  color: var(--color-text);
}

@media (max-width: 720px) {
  .model-specs-grid,
  .model-compat-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.model-dialog-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.12s ease-out, color 0.12s ease-out;
}

.model-dialog-tab:hover {
  color: var(--color-text);
}

.model-dialog-tab.active {
  background: var(--color-surface);
  color: var(--color-text);
  font-weight: 600;
  box-shadow: 0 0 0 1px var(--color-border);
}

.model-dialog-tab-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--color-primary);
}

.path-code {
  padding: 1px 5px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text);
}

/* 候选模型名在有限列宽里折行会把行高撑乱：等宽代码块限宽后由 truncate 收尾。 */
.path-code--clamp {
  max-width: 200px;
}

.candidates {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  flex-shrink: 0;
}

.candidates-title {
  font-size: var(--text-size-12);
  font-weight: 500;
}

.candidate-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  max-height: 160px;
  overflow-y: auto;
}

.candidate-card {
  margin-right: 0;
  padding: 2px 8px 2px 4px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  height: auto;
}

.test-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 0;
  padding: 5px 16px;
  border-top: 1px solid var(--color-border);
  border-left: 2px solid var(--color-success);
  background: var(--color-surface);
  font-size: var(--text-size-12);
  flex-shrink: 0;
}

.test-line.is-failed {
  border-left-color: var(--color-danger);
}

.embedded-service-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  flex-shrink: 0;
}

.embedded-service-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.embedded-service-name {
  font-size: var(--text-size-13);
  font-weight: 600;
  color: var(--color-text);
  white-space: nowrap;
}

.embedded-service-url {
  max-width: 340px;
}

.embedded-service-count {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  white-space: nowrap;
}

.embedded-service-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.model-cell-stack {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  line-height: 1.3;
}

.model-cell-id {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}
</style>
