<script setup lang="ts">
// AssistantEditDialog: create or edit one AI assistant inside EntityFormDialog.
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import type { ChatGroup, ChatGroupInput } from '../../../api/chats'
import { useChatsStore } from '../../../stores/chats'
import { useModelsStore } from '../../../stores/models'
import { usePromptsStore } from '../../../stores/prompts'
import EntityFormDialog from '../../../shared/components/EntityFormDialog.vue'
import McpServerChecklist from '../../../shared/components/McpServerChecklist.vue'
import SearchableSelect from '../../../shared/components/SearchableSelect.vue'
import type { SelectOption } from '../../../shared/composables/useSearchableOptions'
import { modelOptionsById } from '../../../shared/utils/modelOptions'

const props = defineProps<{
  assistant?: ChatGroup | null
}>()

const emit = defineEmits<{
  saved: [assistant: ChatGroup]
  cancel: []
}>()

const chatsStore = useChatsStore()
const modelsStore = useModelsStore()
const promptsStore = usePromptsStore()

const PRESET_ICONS = [
  '🤖', '💡', '💻', '📝', '🎨', '🔍', '🚀', '⚙️', // taste-skill-ignore
  '🛠️', '📊', '🌐', '📚', '💬', '⚡', '🎯', '🔮', // taste-skill-ignore
]

const formRef = ref<FormInstance>()
const submitting = ref(false)
const resettingPrompt = ref(false)
const previewExpanded = ref(false)

const form = reactive({
  name: '',
  defaultModelId: '' as number | '',
  promptSource: 'prompt' as 'prompt' | 'custom',
  promptId: 0 as number | 0,
  systemPrompt: '',
  icon: '',
  showInFloat: false,
  enablePlatformTools: false,
  maxToolSteps: 10,
  enableMcp: false,
  enabledMcpServers: [] as string[],
})

const isEdit = computed(() => !!props.assistant)
const isBuiltinPromptPolish = computed(() => props.assistant?.systemKey === 'prompt-polish')

async function handleResetDefaultPrompt() {
  if (!props.assistant || resettingPrompt.value) return
  resettingPrompt.value = true
  try {
    const updated = await chatsStore.resetGroupPrompt(props.assistant.id)
    if (!updated) {
      ElMessage.error(chatsStore.actionError || '恢复默认提示词失败')
      return
    }
    form.promptSource = 'custom'
    form.promptId = 0
    form.systemPrompt = updated.systemPrompt || ''
    ElMessage.success('已恢复默认提示词')
  } finally {
    resettingPrompt.value = false
  }
}

const rules = computed<FormRules>(() => ({
  name: [
    { required: true, message: '请输入助手名称', trigger: 'blur' },
    { max: 60, message: '助手名称不能超过 60 个字符', trigger: 'blur' },
  ],
  promptId: [
    {
      validator: (_rule, _value, callback) => {
        if (form.promptSource === 'prompt' && !form.promptId) {
          callback(new Error('请选择角色提示词，或切换为自定义'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
}))

onMounted(async () => {
  await Promise.all([
    modelsStore.services.length === 0 ? modelsStore.load() : Promise.resolve(),
    promptsStore.prompts.length === 0 ? promptsStore.loadPrompts() : Promise.resolve(),
  ])
  initForm()
})

watch(
  () => props.assistant,
  () => initForm(),
  { deep: true },
)

function initForm() {
  formRef.value?.clearValidate()
  previewExpanded.value = false
  if (props.assistant) {
    form.name = props.assistant.name || ''
    form.defaultModelId = props.assistant.defaultModelId || ''
    form.icon = props.assistant.icon || ''
    form.showInFloat = !!props.assistant.showInFloat
    form.enablePlatformTools = !!props.assistant.enablePlatformTools
    form.maxToolSteps = props.assistant.maxToolSteps || 10
    form.enableMcp = !!props.assistant.enableMcp
    form.enabledMcpServers = [...(props.assistant.enabledMcpServers ?? [])]
    if (props.assistant.promptId && props.assistant.promptId > 0) {
      form.promptSource = 'prompt'
      form.promptId = props.assistant.promptId
      form.systemPrompt = ''
    } else {
      form.promptSource = props.assistant.systemPrompt ? 'custom' : 'prompt'
      form.promptId = 0
      form.systemPrompt = props.assistant.systemPrompt || ''
    }
    return
  }
  form.name = ''
  form.defaultModelId = ''
  form.icon = '🤖' // taste-skill-ignore
  form.showInFloat = false
  form.enablePlatformTools = false
  form.maxToolSteps = 10
  form.enableMcp = false
  form.enabledMcpServers = []
  form.systemPrompt = ''
  const roles = (promptsStore.prompts || []).filter((p) => p.type === 'role')
  if (roles.length > 0) {
    form.promptSource = 'prompt'
    form.promptId = roles[0].id
  } else {
    form.promptSource = 'custom'
    form.promptId = 0
  }
}

const rolePrompts = computed(() => (promptsStore.prompts || []).filter((p) => p.type === 'role'))

const rolePromptOptions = computed<SelectOption<number>[]>(() =>
  rolePrompts.value.map((p) => ({
    value: p.id,
    label: p.name,
    sublabel: p.description || undefined,
  })),
)

const promptSourceOptions = [
  { label: '提示词库', value: 'prompt' },
  { label: '自定义', value: 'custom' },
]

const usableModelOptions = computed<SelectOption<number>[]>(() => modelOptionsById(modelsStore.services))

const selectedPromptPreview = computed(() => {
  if (!form.promptId) return ''
  const p = promptsStore.byId(form.promptId)
  return p ? p.content : ''
})

function selectIcon(icon: string) {
  form.icon = form.icon === icon ? '' : icon
}

async function handleSubmit() {
  if (submitting.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return
  if (form.enableMcp && form.enabledMcpServers.length === 0) {
    ElMessage.warning('已开启 MCP 工具能力，请至少勾选一个 MCP 服务（如记忆系统）')
    return
  }

  submitting.value = true
  const payload: ChatGroupInput = {
    name: form.name.trim(),
    icon: form.icon.trim() || undefined,
    defaultModelId: form.defaultModelId === '' ? undefined : Number(form.defaultModelId),
    promptId: form.promptSource === 'prompt' && form.promptId ? Number(form.promptId) : undefined,
    systemPrompt: form.promptSource === 'custom' ? form.systemPrompt.trim() || undefined : undefined,
    showInFloat: form.showInFloat,
    enablePlatformTools: form.enablePlatformTools,
    maxToolSteps: form.enablePlatformTools ? Number(form.maxToolSteps) || 10 : undefined,
    enableMcp: form.enableMcp,
    enabledMcpServers: form.enableMcp ? [...form.enabledMcpServers] : [],
  }

  try {
    let saved: ChatGroup | null = null
    if (isEdit.value && props.assistant) {
      const ok = await chatsStore.updateGroup(props.assistant.id, payload)
      if (!ok) {
        ElMessage.error(chatsStore.actionError || '更新 AI 助手失败')
        return
      }
      saved = chatsStore.groupById(props.assistant.id) || props.assistant
    } else {
      saved = await chatsStore.createGroup(payload)
      if (!saved) {
        ElMessage.error(chatsStore.actionError || '创建 AI 助手失败')
        return
      }
    }
    ElMessage.success(isEdit.value ? `已保存「${saved.name}」` : `已创建助手「${saved.name}」`)
    emit('saved', saved)
  } catch (err: any) {
    ElMessage.error(err?.message || '保存 AI 助手失败，请稍后重试。')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEdit ? `编辑 AI 助手 · ${props.assistant?.name}` : '新建 AI 助手'"
    :identifier="isEdit ? props.assistant?.id : null"
    :saving="submitting"
    save-test="btn-save-assistant"
    :width="640"
    :data-test="`assistant-edit-dialog-${isEdit ? 'edit' : 'create'}`"
    @save="handleSubmit"
    @cancel="emit('cancel')"
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="handleSubmit"
    >
      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">基础档案与模型</h3>
        </header>

        <div class="entity-grid-2">
          <el-form-item label="助手名称" prop="name">
            <el-input
              v-model="form.name"
              placeholder="例如：开发助手、架构顾问"
              maxlength="60"
              data-test="input-assistant-name"
            />
          </el-form-item>

          <el-form-item label="图标">
            <div class="emoji-picker-row">
              <button
                v-for="icon in PRESET_ICONS"
                :key="icon"
                type="button"
                class="emoji-chip"
                :class="form.icon === icon ? 'is-picked' : ''"
                :aria-label="`选择图标 ${icon}`"
                :aria-pressed="form.icon === icon"
                @click="selectIcon(icon)"
              >
                {{ icon }}
              </button>
            </div>
          </el-form-item>

          <el-form-item label="运行模型" class="entity-col-span-2">
            <SearchableSelect
              v-model="form.defaultModelId"
              class="w-full"
              data-test="select-assistant-model"
              placeholder="未指定（跟随主力模型）"
              no-data-text="没有可用的对话模型"
              :options="usableModelOptions"
            />
          </el-form-item>
        </div>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head entity-section-head-split">
          <h3 class="entity-section-title">人设指令</h3>
          <el-segmented v-model="form.promptSource" :options="promptSourceOptions" size="small" />
        </header>

        <el-form-item v-if="form.promptSource === 'prompt'" label="角色提示词" prop="promptId">
          <div class="w-full space-y-2">
            <SearchableSelect
              v-model="form.promptId"
              placeholder="从提示词库选择角色规范…"
              no-data-text="提示词库里没有角色规范"
              class="w-full"
              data-test="select-assistant-prompt"
              :options="rolePromptOptions"
            />

            <div v-if="selectedPromptPreview" class="entity-prompt-preview-box">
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
          </div>
        </el-form-item>

        <el-form-item v-else>
          <template #label>
            <div class="flex items-center justify-between w-full">
              <span>自定义指令</span>
              <div class="flex items-center gap-2">
                <el-button
                  v-if="isBuiltinPromptPolish"
                  link
                  type="primary"
                  size="small"
                  :loading="resettingPrompt"
                  data-test="btn-reset-assistant-prompt"
                  @click="handleResetDefaultPrompt"
                >
                  恢复默认提示词
                </el-button>
                <span class="entity-field-hint font-mono">{{ form.systemPrompt.length }} 字</span>
              </div>
            </div>
          </template>
          <el-input
            v-model="form.systemPrompt"
            type="textarea"
            :rows="6"
            resize="vertical"
            class="entity-mono-input"
            placeholder="输入系统人设与执行准则…"
            data-test="textarea-assistant-prompt"
          />
        </el-form-item>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">交互与自治权限</h3>
        </header>

        <div class="entity-switch-list">
          <div class="entity-switch-item">
            <div class="entity-switch-info">
              <span class="entity-switch-title">加入快捷助手</span>
              <span class="entity-switch-desc">显示在右下角悬浮栏随时呼出</span>
            </div>
            <div class="entity-switch-ctrl">
              <el-switch v-model="form.showInFloat" />
            </div>
          </div>

          <div class="entity-switch-item">
            <div class="entity-switch-info">
              <span class="entity-switch-title">平台自治工具</span>
              <span class="entity-switch-desc">允许自主调用文件检索与诊断工具</span>
            </div>
            <div class="entity-switch-ctrl">
              <template v-if="form.enablePlatformTools">
                <span class="entity-field-hint">步数上限</span>
                <el-input-number
                  v-model="form.maxToolSteps"
                  size="small"
                  :min="1"
                  :max="50"
                  controls-position="right"
                />
              </template>
              <el-switch v-model="form.enablePlatformTools" />
            </div>
          </div>

          <McpServerChecklist
            v-model:enabled="form.enableMcp"
            v-model:selected="form.enabledMcpServers"
            data-test-prefix="assistant-mcp"
          />
        </div>
      </section>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.emoji-picker-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

.emoji-chip {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  font-size: var(--text-size-13);
  cursor: pointer;
  transition:
    border-color 120ms ease-out,
    background-color 120ms ease-out;
}

.emoji-chip:hover {
  background: var(--color-surface-muted);
}

.emoji-chip.is-picked {
  border-color: var(--color-primary);
  background: var(--color-primary-soft);
}
</style>
