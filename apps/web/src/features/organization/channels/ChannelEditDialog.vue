<script setup lang="ts">
// ChannelEditDialog: create or edit a message channel inside EntityFormDialog.
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'
import { listAgentBackendModels, type ModelInfo } from '../../../api/agents'
import type {
  BotChannel,
  BotTargetMode,
  ChannelDescriptor,
  CreateBotChannelInput,
  UpdateBotChannelInput,
} from '../../../api/bot'
import EntityFormDialog from '../../../shared/components/EntityFormDialog.vue'
import McpServerChecklist from '../../../shared/components/McpServerChecklist.vue'
import SearchableSelect from '../../../shared/components/SearchableSelect.vue'
import type { SelectOption } from '../../../shared/composables/useSearchableOptions'
import { modelOptionsById, modelSelectOption } from '../../../shared/utils/modelOptions'
import { useAgentsStore } from '../../../stores/agents'
import { useChatsStore } from '../../../stores/chats'
import { useModelsStore } from '../../../stores/models'
import { useProjectsStore } from '../../../stores/projects'
import { usePromptsStore } from '../../../stores/prompts'
import { useWorktreesStore } from '../../../stores/worktrees'

const props = defineProps<{
  channel?: BotChannel | null
  saving?: boolean
  descriptors: ChannelDescriptor[]
}>()

const emit = defineEmits<{
  save: [payload: CreateBotChannelInput | UpdateBotChannelInput]
  cancel: []
}>()

const chatsStore = useChatsStore()
const modelsStore = useModelsStore()
const projectsStore = useProjectsStore()
const promptsStore = usePromptsStore()
const worktreesStore = useWorktreesStore()
const agentsStore = useAgentsStore()

const isEdit = computed(() => Boolean(props.channel))
const formRef = ref<FormInstance>()

const agentModels = ref<ModelInfo[]>([])
const loadingAgentModels = ref(false)
const previewExpanded = ref(false)

const form = reactive({
  name: '',
  channelType: 'wechat',
  targetMode: 'assistant' as BotTargetMode,
  chatGroupId: 0,
  modelId: 0,
  defaultProjectId: 0,
  worktreeId: 0,
  promptId: 0,
  systemPrompt: '',
  agentModel: '',
  typingIndicator: true,
  autoNotify: true,
  maxReplyLength: 2000,
  enableMcp: false,
  enabledMcpServers: [] as string[],
})

const targetModeOptions = [
  { label: 'AI 助手', value: 'assistant' },
  { label: '内置 Agent', value: 'agent' },
]

const rules = computed<FormRules<typeof form>>(() => ({
  name: [
    { required: true, message: '请输入渠道名称', trigger: 'blur' },
    { min: 1, max: 60, message: '名称长度需在 1 到 60 个字符之间', trigger: 'blur' },
  ],
  channelType: [{ required: true, message: '请选择接入协议', trigger: 'change' }],
  chatGroupId: [
    {
      validator: (_rule, _value, callback) => {
        if (form.targetMode === 'assistant' && (!form.chatGroupId || form.chatGroupId <= 0)) {
          callback(new Error('请选择要绑定的 AI 助手'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
  defaultProjectId: [
    {
      validator: (_rule, _value, callback) => {
        if (form.targetMode === 'agent' && (!form.defaultProjectId || form.defaultProjectId <= 0)) {
          callback(new Error('请选择目标项目'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
}))

const usableTextModelOptions = computed(() => modelOptionsById(modelsStore.services))

const assistantOptions = computed<SelectOption<number>[]>(() =>
  (chatsStore.groups ?? []).map((g) => ({
    value: g.id,
    label: g.name,
    sublabel: g.enablePlatformTools ? '平台工具已启用' : '基础对话',
  })),
)

const projectOptions = computed<SelectOption<number>[]>(() =>
  projectsStore.orderedProjects.map((proj) => ({
    value: proj.id,
    label: proj.name,
    sublabel: proj.path,
  })),
)

const rolePrompts = computed(() =>
  (promptsStore.prompts ?? []).filter((p) => p.type === 'role'),
)

const rolePromptOptions = computed<SelectOption<number>[]>(() => [
  { value: 0, label: '不使用预置角色提示词' },
  ...rolePrompts.value.map((p) => ({
    value: p.id,
    label: p.name,
    sublabel: p.description || undefined,
  })),
])

const agentModelOptions = computed(() =>
  agentModels.value.map((m) =>
    modelSelectOption(m.id, { name: m.name, modelId: m.id }, m.provider),
  ),
)

const selectedProject = computed(() =>
  form.defaultProjectId ? projectsStore.byId(form.defaultProjectId) : undefined,
)

const availableWorktrees = computed(() =>
  form.defaultProjectId ? worktreesStore.availableForProject(form.defaultProjectId) : [],
)

const selectedPromptPreview = computed(() => {
  if (!form.promptId) return ''
  return promptsStore.byId(form.promptId)?.content || ''
})

const agentBackendId = computed(() => {
  if (props.channel?.defaultBackend) return props.channel.defaultBackend
  const embedded = agentsStore.backends.find(
    (b) => b.capabilities?.toolConfirmation,
  )
  return embedded?.backend || agentsStore.orderedBackends[0]?.backend || ''
})

async function loadAgentModels(backendId: string) {
  if (!backendId) {
    agentModels.value = []
    return
  }
  loadingAgentModels.value = true
  try {
    const res = await listAgentBackendModels(backendId)
    agentModels.value = (res.models ?? []).filter((m) => m.enabled !== false)
  } catch {
    agentModels.value = []
  } finally {
    loadingAgentModels.value = false
  }
}

function syncFromProps() {
  formRef.value?.clearValidate()
  previewExpanded.value = false
  if (props.channel) {
    form.name = props.channel.name
    form.channelType = props.channel.channelType || 'wechat'
    form.targetMode = props.channel.targetMode === 'agent' ? 'agent' : 'assistant'
    form.chatGroupId = props.channel.chatGroupId || 0
    form.modelId = props.channel.modelId || 0
    form.defaultProjectId = props.channel.defaultProjectId || 0
    form.worktreeId = props.channel.worktreeId || 0
    form.promptId = props.channel.promptId || 0
    form.systemPrompt = props.channel.systemPrompt || ''
    form.agentModel = props.channel.agentModel || ''
    form.typingIndicator = props.channel.typingIndicator ?? true
    form.autoNotify = props.channel.autoNotify ?? true
    form.maxReplyLength = props.channel.maxReplyLength || 2000
    form.enableMcp = props.channel.enableMcp ?? false
    form.enabledMcpServers = [...(props.channel.enabledMcpServers ?? [])]
  } else {
    form.name = '微信消息渠道'
    form.channelType = props.descriptors[0]?.type || 'wechat'
    form.targetMode = 'assistant'
    form.chatGroupId = chatsStore.groups[0]?.id || 0
    form.modelId = 0
    form.defaultProjectId = projectsStore.orderedProjects[0]?.id || 0
    form.worktreeId = 0
    form.promptId = rolePrompts.value[0]?.id || 0
    form.systemPrompt = ''
    form.agentModel = ''
    form.typingIndicator = true
    form.autoNotify = true
    form.maxReplyLength = 2000
    form.enableMcp = false
    form.enabledMcpServers = []
  }
}

watch(() => props.channel, syncFromProps, { immediate: true })

watch(
  () => form.defaultProjectId,
  (projectId) => {
    if (!projectId) {
      form.worktreeId = 0
      return
    }
    const proj = projectsStore.byId(projectId)
    if (proj?.isGit) {
      void worktreesStore.load(projectId)
    } else {
      form.worktreeId = 0
    }
  },
  { immediate: true },
)

watch(
  agentBackendId,
  (id) => {
    if (id) void loadAgentModels(id)
  },
  { immediate: true },
)

onMounted(async () => {
  await Promise.all([
    modelsStore.services.length === 0 ? modelsStore.load() : Promise.resolve(),
    chatsStore.groups.length === 0 ? chatsStore.loadGroups() : Promise.resolve(),
    projectsStore.projects.length === 0 ? projectsStore.load() : Promise.resolve(),
    promptsStore.prompts.length === 0 ? promptsStore.loadPrompts() : Promise.resolve(),
    agentsStore.backends.length === 0 ? agentsStore.loadBackends() : Promise.resolve(),
  ])
  if (!isEdit.value) {
    if (!form.chatGroupId && chatsStore.groups.length > 0) {
      form.chatGroupId = chatsStore.groups[0].id
    }
    if (!form.defaultProjectId && projectsStore.orderedProjects.length > 0) {
      form.defaultProjectId = projectsStore.orderedProjects[0].id
    }
  }
})

async function submit() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  if (isEdit.value) {
    const payload: UpdateBotChannelInput = {
      name: form.name.trim(),
      targetMode: form.targetMode,
      chatGroupId: form.targetMode === 'assistant' ? form.chatGroupId : 0,
      modelId: form.targetMode === 'assistant' ? form.modelId || 0 : 0,
      defaultProjectId: form.targetMode === 'agent' ? form.defaultProjectId : 0,
      worktreeId: form.targetMode === 'agent' ? form.worktreeId || 0 : 0,
      promptId: form.targetMode === 'agent' ? form.promptId || 0 : 0,
      systemPrompt: form.targetMode === 'agent' ? form.systemPrompt.trim() : '',
      agentModel: form.targetMode === 'agent' ? form.agentModel.trim() : '',
      typingIndicator: form.typingIndicator,
      autoNotify: form.autoNotify,
      maxReplyLength: form.maxReplyLength,
      enableMcp: form.enableMcp,
      enabledMcpServers: form.enableMcp ? [...form.enabledMcpServers] : [],
    }
    emit('save', payload)
  } else {
    const payload: CreateBotChannelInput = {
      name: form.name.trim(),
      channelType: form.channelType,
      targetMode: form.targetMode,
      chatGroupId: form.targetMode === 'assistant' ? form.chatGroupId : undefined,
      modelId: form.targetMode === 'assistant' && form.modelId ? form.modelId : undefined,
      defaultProjectId: form.targetMode === 'agent' ? form.defaultProjectId : undefined,
      worktreeId: form.targetMode === 'agent' && form.worktreeId ? form.worktreeId : undefined,
      promptId: form.targetMode === 'agent' && form.promptId ? form.promptId : undefined,
      systemPrompt:
        form.targetMode === 'agent' && form.systemPrompt.trim()
          ? form.systemPrompt.trim()
          : undefined,
      agentModel:
        form.targetMode === 'agent' && form.agentModel.trim()
          ? form.agentModel.trim()
          : undefined,
      typingIndicator: form.typingIndicator,
      autoNotify: form.autoNotify,
      maxReplyLength: form.maxReplyLength,
      enableMcp: form.enableMcp,
      enabledMcpServers: form.enableMcp ? [...form.enabledMcpServers] : [],
    }
    emit('save', payload)
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEdit ? `编辑消息渠道 · ${channel?.name}` : '新建消息渠道'"
    :identifier="isEdit ? channel?.id : null"
    :saving="saving"
    :width="640"
    save-test="save-channel"
    data-test="channel-edit-dialog"
    @save="submit"
    @cancel="emit('cancel')"
  >
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
      <section class="entity-form-section">
        <header class="entity-section-head entity-section-head-split">
          <h3 class="entity-section-title">渠道与绑定模式</h3>
          <el-segmented
            v-model="form.targetMode"
            :options="targetModeOptions"
            size="small"
            data-test="segment-target-mode"
          />
        </header>

        <div class="entity-grid-2">
          <el-form-item label="渠道名称" prop="name">
            <el-input
              v-model="form.name"
              placeholder="例如：微信研发助理"
              data-test="channel-name-input"
            />
          </el-form-item>

          <el-form-item label="接入协议" prop="channelType">
            <el-select
              v-model="form.channelType"
              :disabled="isEdit"
              placeholder="选择接入协议"
              class="w-full"
            >
              <el-option
                v-for="desc in descriptors"
                :key="desc.type"
                :label="desc.label"
                :value="desc.type"
              />
            </el-select>
          </el-form-item>

          <template v-if="form.targetMode === 'assistant'">
            <el-form-item label="绑定助手" prop="chatGroupId">
              <SearchableSelect
                v-model="form.chatGroupId"
                placeholder="选择组织中心 AI 助手"
                no-data-text="组织中心还没有 AI 助手"
                class="w-full"
                data-test="select-channel-assistant"
                :options="assistantOptions"
              />
            </el-form-item>

            <el-form-item label="模型覆盖">
              <SearchableSelect
                v-model="form.modelId"
                clearable
                placeholder="跟随所选助手模型"
                no-data-text="没有可用的对话模型"
                class="w-full"
                :options="usableTextModelOptions"
              />
            </el-form-item>
          </template>

          <template v-else>
            <el-form-item label="目标项目" prop="defaultProjectId">
              <SearchableSelect
                v-model="form.defaultProjectId"
                placeholder="选择要服务的项目"
                no-data-text="还没有注册的项目"
                class="w-full"
                data-test="select-channel-project"
                mono-sub
                :options="projectOptions"
              />
            </el-form-item>

            <el-form-item label="工作目录">
              <el-select
                v-model="form.worktreeId"
                placeholder="项目主目录"
                class="w-full"
                :disabled="!selectedProject?.isGit || availableWorktrees.length === 0"
              >
                <el-option label="项目主目录" :value="0" />
                <el-option
                  v-for="wt in availableWorktrees"
                  :key="wt.id"
                  :label="wt.branch || wt.path"
                  :value="wt.id"
                />
              </el-select>
            </el-form-item>

            <el-form-item label="角色提示词">
              <SearchableSelect
                v-model="form.promptId"
                clearable
                placeholder="选择角色类提示词"
                no-data-text="提示词库里没有角色规范"
                class="w-full"
                data-test="select-channel-prompt"
                :options="rolePromptOptions"
              />
            </el-form-item>

            <el-form-item label="运行模型">
              <SearchableSelect
                v-model="form.agentModel"
                clearable
                allow-create
                :loading="loadingAgentModels"
                placeholder="跟随系统默认模型"
                no-data-text="该引擎没有返回可用模型"
                class="w-full"
                :options="agentModelOptions"
              />
            </el-form-item>

            <div v-if="selectedPromptPreview" class="entity-col-span-2 entity-prompt-preview-box mb-3">
              <p
                class="entity-prompt-preview-text font-mono select-text"
                :class="previewExpanded ? '' : 'is-collapsed'"
              >
                {{ selectedPromptPreview }}
              </p>
              <el-button link type="primary" size="small" @click="previewExpanded = !previewExpanded">
                {{ previewExpanded ? '收起预览' : '展开全文' }}
              </el-button>
            </div>

            <el-form-item label="附加指令" class="entity-col-span-2">
              <el-input
                v-model="form.systemPrompt"
                type="textarea"
                :rows="3"
                resize="vertical"
                class="entity-mono-input"
                placeholder="仅在新建渠道会话首条消息注入（可选）"
              />
            </el-form-item>
          </template>
        </div>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">消息投递策略</h3>
        </header>

        <div class="entity-switch-list">
          <div class="entity-switch-item">
            <div class="entity-switch-info">
              <span class="entity-switch-title">输入状态提示</span>
              <span class="entity-switch-desc">推理期间向客户端推送 Typing 状态</span>
            </div>
            <el-switch v-model="form.typingIndicator" />
          </div>

          <div class="entity-switch-item">
            <div class="entity-switch-info">
              <span class="entity-switch-title">结果主动回传</span>
              <span class="entity-switch-desc">后台任务完成或异常时自动推送摘要</span>
            </div>
            <el-switch v-model="form.autoNotify" />
          </div>
        </div>

        <div class="entity-grid-2 mt-3">
          <el-form-item label="单条分片上限（字符）">
            <el-input-number
              v-model="form.maxReplyLength"
              class="w-full"
              :min="500"
              :max="4000"
              :step="200"
              controls-position="right"
            />
          </el-form-item>
        </div>
        <div class="entity-switch-list mt-3">
          <McpServerChecklist
            v-model:enabled="form.enableMcp"
            v-model:selected="form.enabledMcpServers"
            desc="开启后该渠道可覆盖所绑定助手或编码会话的 MCP 工具列表（启用即按勾选过滤）"
            data-test-prefix="channel-mcp"
          />
        </div>
      </section>
    </el-form>
  </EntityFormDialog>
</template>
