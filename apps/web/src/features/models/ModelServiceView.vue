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
import { formatThinkingLevelLabel, getSelectableThinkingLevels } from '../../shared/utils/thinkingLevels'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import ListToolbar from '../../shared/components/ListToolbar.vue'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import ServiceFormDialog from './ServiceFormDialog.vue'
import { formatTokens } from '../../shared/format'

const props = withDefaults(
  defineProps<{
    serviceId?: number
    hideHeader?: boolean
  }>(),
  {
    hideHeader: false,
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
  { label: `LLM (${llmCount.value})`, value: 'llm' as ModelTypeFilter },
  { label: `Embedding (${embeddingCount.value})`, value: 'embedding' as ModelTypeFilter },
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
const enableXhigh = ref(false)
const enableMax = ref(false)
const thinkingLevelMapJson = ref('')

watch(
  () => modelForm.modelType,
  (nextType) => {
    if (nextType === 'embedding') {
      modelDialogTab.value = 'basic'
    }
  },
)

const selectableDefaultLevels = computed(() => {
  const previewMap: ThinkingLevelMap = {}
  if (enableXhigh.value) previewMap.xhigh = 'xhigh'
  if (enableMax.value) previewMap.max = 'max'
  try {
    const parsed = thinkingLevelMapJson.value.trim() ? JSON.parse(thinkingLevelMapJson.value) : {}
    if (parsed && typeof parsed === 'object') Object.assign(previewMap, parsed)
  } catch {
    // ignore draft syntax errors
  }
  return getSelectableThinkingLevels({
    reasoning: Boolean(modelForm.reasoning),
    thinkingLevelMap: previewMap,
  })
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
  const map = model?.thinkingLevelMap ?? {}
  enableXhigh.value = map.xhigh !== undefined && map.xhigh !== null
  enableMax.value = map.max !== undefined && map.max !== null
  thinkingLevelMapJson.value = Object.keys(map).length > 0 ? JSON.stringify(map, null, 2) : ''
}

function buildAdvancedPayload(): { thinkingLevelMap: ThinkingLevelMap; compat: ModelCompat } | null {
  let map: ThinkingLevelMap = {}
  const rawJson = thinkingLevelMapJson.value.trim()
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        ElMessage.error('thinkingLevelMap 必须是 JSON 对象')
        return null
      }
      map = { ...parsed }
    } catch {
      ElMessage.error('thinkingLevelMap JSON 格式有误')
      return null
    }
  }
  if (enableXhigh.value) {
    if (map.xhigh === undefined || map.xhigh === null) map.xhigh = 'xhigh'
  } else {
    delete map.xhigh
  }
  if (enableMax.value) {
    if (map.max === undefined || map.max === null) map.max = 'max'
  } else {
    delete map.max
  }

  const compat: ModelCompat = {}
  if (compatThinkingFormat.value) compat.thinkingFormat = compatThinkingFormat.value
  if (compatReasoningEffort.value === 'true') compat.supportsReasoningEffort = true
  else if (compatReasoningEffort.value === 'false') compat.supportsReasoningEffort = false
  if (compatMaxTokensField.value) compat.maxTokensField = compatMaxTokensField.value

  return { thinkingLevelMap: map, compat }
}

const MODEL_TYPE_OPTIONS: Array<{ label: string; value: ModelType }> = [
  { label: 'LLM 对话模型', value: 'llm' },
  { label: 'Embedding 向量模型', value: 'embedding' },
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
  { key: 'supportsText', label: '文本输入' },
  { key: 'supportsImage', label: '图片输入' },
  { key: 'supportsTools', label: '工具调用（Function Call）' },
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

function openModelEdit(model: ModelDto) {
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
      : `该服务下没有 ${typeFilter.value === 'embedding' ? 'Embedding' : 'LLM'} 模型`,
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
    <template v-if="!activeService">
      <header v-if="!props.hideHeader" class="page-header">
        <div class="page-header-left">
          <div class="page-title-row">
            <h1 class="page-title">模型</h1>
          </div>
          <p class="page-subtitle">
            配置 OpenAI 兼容服务端点，按模型区分 LLM（对话与 Agent）与 Embedding（记忆与知识库向量）。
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
        <div v-if="props.hideHeader" class="surface-card embedded-service-bar">
          <div class="embedded-service-info">
            <div class="embedded-service-title-row">
              <strong data-test="model-service-title">{{ activeService.name }}</strong>
              <el-tag v-if="!activeService.enabled" type="info" disable-transitions>已停用</el-tag>
            </div>
            <div class="embedded-service-meta" data-test="model-service-subtitle">
              <code class="path-code">{{ activeService.baseUrl }}</code>
              <span class="ml-2 tabular-nums">
                共 {{ allModels.length }} 个模型 · 已启用 {{ enabledCount }} 个
              </span>
            </div>
          </div>
          <div class="embedded-service-actions">
            <el-button
              size="small"
              :icon="Edit"
              :data-test="`btn-edit-service-${activeService.id}`"
              @click="openEditService(activeService)"
            >
              编辑服务
            </el-button>
            <el-button
              size="small"
              type="danger"
              plain
              :icon="Delete"
              :data-test="`btn-delete-service-${activeService.id}`"
              @click="removeService(activeService)"
            >
              删除服务
            </el-button>
          </div>
        </div>
        <section class="surface-card surface-card--flush">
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
              <span class="candidates-title">勾选要添加至本服务的模型（点击右侧标签可切换 LLM / Embedding）</span>
              <div class="flex items-center gap-2">
                <el-button link size="small" @click="setAllCandidateTypes(activeService.id, 'llm')">全设为 LLM</el-button>
                <el-button link size="small" @click="setAllCandidateTypes(activeService.id, 'embedding')">
                  全设为 Embedding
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
                    {{ candidateTypeFor(activeService.id, candidate.id) === 'embedding' ? 'Embedding' : 'LLM' }}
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
            <el-table :data="pagedModels" row-key="id" height="100%" data-test="model-table">
              <el-table-column label="模型与 ID" min-width="220" show-overflow-tooltip>
                <template #default="{ row }">
                  <div class="model-cell-stack">
                    <span class="font-medium text-foreground truncate">{{ row.name }}</span>
                    <code class="model-cell-id font-mono truncate">{{ row.modelId }}</code>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="类型" width="90">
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
                    {{ effectiveModelType(row as ModelDto) === 'embedding' ? 'Embedding' : 'LLM' }}
                  </el-tag>
                </template>
              </el-table-column>

              <el-table-column label="能力 / 规格" min-width="128">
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
                    <el-tag
                      v-if="row.reasoning"
                      type="warning"
                      class="entity-chip"
                      disable-transitions
                      :data-test="`tag-model-reasoning-${row.id}`"
                    >
                      思考{{ row.defaultThinkingLevel ? ` · ${formatThinkingLevelLabel(row.defaultThinkingLevel)}` : '' }}
                    </el-tag>
                    <span v-if="!row.supportsText && !row.supportsImage && !row.supportsTools && !row.reasoning" class="text-platform-text-muted">
                      未标注
                    </span>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="上下文 / 输出" width="112" align="right">
                <template #default="{ row }">
                  <span class="font-mono">
                    {{ row.contextTokens ? formatTokens(row.contextTokens) : '-' }}
                    <span class="text-platform-text-muted"> / </span>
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

              <el-table-column label="启用" width="76" align="center">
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
      :title="modelIsEditing ? '编辑模型参数' : '添加模型'"
      subtitle="区分 LLM 对话模型与 Embedding 向量模型，并配置思考与 OpenAI 兼容参数"
      :identifier="modelIsEditing ? editingModelId : null"
      :saving="savingModel"
      :width="720"
      save-test="btn-save-model"
      data-test="model-edit-dialog"
      @save="submitModel"
      @cancel="modelVisible = false"
    >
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

      <el-form
        ref="modelFormRef"
        :model="modelForm"
        :rules="modelRules"
        label-position="top"
        @submit.prevent="submitModel"
      >
        <!-- Tab 1: Basic configuration -->
        <div v-show="modelForm.modelType !== 'llm' || modelDialogTab === 'basic'">
          <section class="entity-form-section">
            <el-form-item label="模型类型">
              <div class="w-full space-y-1">
                <el-segmented
                  v-model="modelForm.modelType"
                  :options="MODEL_TYPE_OPTIONS"
                  data-test="segment-model-type"
                />
                <p class="entity-field-hint">
                  Embedding 模型仅用于后续记忆与知识库向量化，不会出现在对话或 Agent 的模型选择清单中。
                </p>
              </div>
            </el-form-item>

            <div class="entity-grid-2">
              <el-form-item label="模型 ID" prop="modelId">
                <el-input
                  v-model="modelForm.modelId"
                  class="entity-mono-input"
                  placeholder="模型 ID（API 实际入参）"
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

            <el-form-item v-if="modelForm.modelType === 'llm'" label="模型能力支持">
              <el-checkbox-group v-model="capabilityValues" data-test="check-model-capabilities">
                <el-checkbox v-for="cap in CAPABILITIES" :key="cap.key" :value="cap.key">
                  {{ cap.label }}
                </el-checkbox>
              </el-checkbox-group>
            </el-form-item>
          </section>

          <section class="entity-form-section">
            <div v-if="modelForm.modelType === 'llm'" class="entity-grid-2">
              <el-form-item label="上下文 Token 限制">
                <el-input-number
                  v-model="modelForm.contextTokens"
                  :min="0"
                  :step="1024"
                  :controls-position="'right'"
                  class="w-full"
                  data-test="input-model-context-tokens"
                />
              </el-form-item>
              <el-form-item label="最大输出 Token 限制">
                <el-input-number
                  v-model="modelForm.outputTokens"
                  :min="0"
                  :step="256"
                  :controls-position="'right'"
                  class="w-full"
                  data-test="input-model-output-tokens"
                />
              </el-form-item>
            </div>

            <div v-else class="entity-grid-2">
              <el-form-item label="最大输入 Token 限制">
                <el-input-number
                  v-model="modelForm.contextTokens"
                  :min="0"
                  :step="512"
                  :controls-position="'right'"
                  class="w-full"
                  data-test="input-model-context-tokens"
                />
              </el-form-item>
              <el-form-item label="向量维度（可选）">
                <div class="w-full space-y-1">
                  <el-input-number
                    v-model="modelForm.dimensions"
                    :min="0"
                    :step="128"
                    :controls-position="'right'"
                    class="w-full"
                    data-test="input-model-dimensions"
                  />
                  <p class="entity-field-hint">填 0 表示使用模型默认维度；保存后点击「测试」可自动探测实际维度。</p>
                </div>
              </el-form-item>
            </div>

            <el-form-item class="mb-0">
              <div class="entity-switch-row w-full">
                <div class="min-w-0">
                  <div class="entity-switch-title">启用此模型</div>
                  <p class="entity-switch-desc">停用后模型保留配置，但不可被选用。</p>
                </div>
                <el-switch v-model="modelForm.enabled" data-test="switch-model-enabled" />
              </div>
            </el-form-item>
          </section>
        </div>

        <!-- Tab 2: Thinking & protocol compatibility (LLM only) -->
        <div v-show="modelForm.modelType === 'llm' && modelDialogTab === 'thinking'">
          <section class="entity-form-section">
            <div class="entity-section-head">
              <h3 class="entity-section-title">思考能力</h3>
              <p class="entity-section-desc">
                对齐 pi-coding-agent 原生模型定义：关闭后会话与对话界面将自动隐藏思考级别控件。
              </p>
            </div>

            <el-form-item>
              <div class="entity-switch-row w-full">
                <div class="min-w-0">
                  <div class="entity-switch-title">支持思考（reasoning）</div>
                  <p class="entity-switch-desc">开启后可配置默认思考级别、协议兼容格式与级别映射。</p>
                </div>
                <el-switch v-model="modelForm.reasoning" data-test="switch-model-reasoning" />
              </div>
            </el-form-item>

            <el-form-item label="单模型默认思考级别">
              <div class="w-full space-y-1">
                <el-select
                  v-model="modelForm.defaultThinkingLevel"
                  :disabled="!modelForm.reasoning"
                  class="w-full"
                  clearable
                  :placeholder="`跟随全局默认（当前: ${formatThinkingLevelLabel(defaultThinkingLevel)}）`"
                  data-test="select-model-default-thinking"
                >
                  <el-option
                    v-for="lvl in selectableDefaultLevels"
                    :key="lvl"
                    :label="`${formatThinkingLevelLabel(lvl)} (${lvl})`"
                    :value="lvl"
                  />
                </el-select>
                <p class="entity-field-hint">
                  留空时继承「Agent 配置 → 内置助手 (Pi)」中的全局默认思考级别。
                </p>
              </div>
            </el-form-item>
          </section>

          <section class="entity-form-section">
            <div class="entity-section-head">
              <h3 class="entity-section-title">协议与兼容参数</h3>
              <p class="entity-section-desc">
                自定义 OpenAI 兼容网关/中转站无法靠域名自动识别时，可显式指定思考参数格式。
              </p>
            </div>

            <div class="entity-grid-2">
              <el-form-item label="协议类型（api）">
                <el-select v-model="modelForm.api" class="w-full" data-test="select-model-api">
                  <el-option
                    v-for="opt in MODEL_API_OPTIONS"
                    :key="opt.value || 'auto'"
                    :label="opt.label"
                    :value="opt.value"
                  />
                </el-select>
              </el-form-item>
              <el-form-item label="思考参数格式（compat.thinkingFormat）">
                <el-select
                  v-model="compatThinkingFormat"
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
            </div>

            <div class="entity-grid-2">
              <el-form-item label="supportsReasoningEffort">
                <el-select v-model="compatReasoningEffort" class="w-full">
                  <el-option label="自动探测 (auto)" value="auto" />
                  <el-option label="支持 (true)" value="true" />
                  <el-option label="不支持 (false)" value="false" />
                </el-select>
              </el-form-item>
              <el-form-item label="maxTokensField">
                <el-select v-model="compatMaxTokensField" class="w-full">
                  <el-option label="自动探测 (auto)" value="" />
                  <el-option label="max_tokens" value="max_tokens" />
                  <el-option label="max_completion_tokens" value="max_completion_tokens" />
                </el-select>
              </el-form-item>
            </div>
          </section>

          <section class="entity-form-section">
            <div class="entity-section-head">
              <h3 class="entity-section-title">思考级别映射（thinkingLevelMap）</h3>
              <p class="entity-section-desc">
                可选开启 xhigh / max，或通过 JSON 将某档位映射为厂商值 / 设为 null 禁用。
              </p>
            </div>

            <el-form-item label="扩展级别快捷开关">
              <div class="flex items-center gap-4">
                <el-checkbox v-model="enableXhigh" :disabled="!modelForm.reasoning">启用 xhigh</el-checkbox>
                <el-checkbox v-model="enableMax" :disabled="!modelForm.reasoning">启用 max</el-checkbox>
              </div>
            </el-form-item>

            <el-form-item label="自定义 JSON 映射（可选）" class="mb-0">
              <el-input
                v-model="thinkingLevelMapJson"
                type="textarea"
                :rows="3"
                class="entity-mono-input"
                placeholder='{"minimal": null, "high": "high"}'
                data-test="input-model-thinking-level-map"
              />
            </el-form-item>
          </section>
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

.model-dialog-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  margin-bottom: 14px;
  border: 1px solid var(--color-border);
  border-radius: calc(var(--radius) + 1px);
  background: var(--color-surface-muted);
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

.embedded-service-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  margin-bottom: 12px;
  flex-shrink: 0;
}

.embedded-service-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.embedded-service-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-size-13);
}

.embedded-service-meta {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.embedded-service-actions {
  display: flex;
  align-items: center;
  gap: 6px;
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
