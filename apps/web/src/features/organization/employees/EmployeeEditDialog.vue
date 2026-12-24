<script setup lang="ts">
// EmployeeEditDialog: create or edit one AI employee inside EntityFormDialog.
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import type { AgentRole, CreateRolePayload, UpdateRolePayload } from '../../../api/roles'
import { useRolesStore } from '../../../stores/roles'
import { usePromptsStore } from '../../../stores/prompts'
import { useAgentsStore } from '../../../stores/agents'
import { listAgentBackendModels, type ModelInfo } from '../../../api/agents'
import BackendIcon from '../../../shared/components/BackendIcon.vue'
import EntityFormDialog from '../../../shared/components/EntityFormDialog.vue'
import SearchableSelect from '../../../shared/components/SearchableSelect.vue'
import type { SelectOption } from '../../../shared/composables/useSearchableOptions'
import { modelSelectOption } from '../../../shared/utils/modelOptions'

const props = defineProps<{
  employee?: AgentRole | null
}>()

const emit = defineEmits<{
  saved: [employeeId: number]
  cancel: []
}>()

const rolesStore = useRolesStore()
const promptsStore = usePromptsStore()
const agentsStore = useAgentsStore()

const defaultColors = ['#3b82f6', '#8b5cf6', '#10b981', '#f59e0b', '#ec4899', '#06b6d4']

const formRef = ref<FormInstance>()
const submitting = ref(false)
const previewExpanded = ref(false)
const agentModels = ref<ModelInfo[]>([])
const loadingAgentModels = ref(false)

const form = reactive({
  name: '',
  description: '',
  backend: '',
  model: '',
  color: defaultColors[0],
  promptSource: 'prompt' as 'prompt' | 'custom',
  promptId: 0 as number | 0,
  customPrompt: '',
})

const isEdit = computed(() => !!props.employee)

const rules = computed<FormRules>(() => ({
  name: [{ required: true, message: '请输入员工名称', trigger: 'blur' }],
  model: [
    {
      validator: (_rule, _value, callback) => {
        if (!form.model.trim()) callback(new Error('请选择或指定运行模型'))
        else callback()
      },
      trigger: 'change',
    },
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

const rolePrompts = computed(() => (promptsStore.prompts || []).filter((p) => p.type === 'role'))

const rolePromptOptions = computed<SelectOption<number>[]>(() =>
  rolePrompts.value.map((p) => ({
    value: p.id,
    label: p.name,
    sublabel: p.description || undefined,
  })),
)

const selectableBackends = computed(() => {
  const list: { id: string; label: string }[] = []
  for (const b of agentsStore.backends || []) {
    if (b.enabled !== false) list.push({ id: b.backend, label: agentsStore.backendLabel(b.backend) })
  }
  return list
})

const defaultBackendId = computed(() => selectableBackends.value[0]?.id || 'builtin')

const agentModelOptions = computed<SelectOption<string>[]>(() =>
  agentModels.value.map((m) =>
    modelSelectOption(m.id, { name: m.name, modelId: m.id }, m.provider),
  ),
)

const promptSourceOptions = [
  { label: '提示词库', value: 'prompt' },
  { label: '自定义', value: 'custom' },
]

const selectedPromptPreview = computed(() => {
  if (!form.promptId) return ''
  const p = promptsStore.byId(form.promptId)
  return p ? p.content : ''
})

let modelLoadSeq = 0

async function loadAgentModels(backendId: string) {
  const seq = ++modelLoadSeq
  if (!backendId) {
    agentModels.value = []
    return
  }
  loadingAgentModels.value = true
  try {
    const res = await listAgentBackendModels(backendId)
    if (seq !== modelLoadSeq) return
    agentModels.value = (res.models ?? []).filter((m) => m.enabled !== false)
  } catch {
    if (seq !== modelLoadSeq) return
    agentModels.value = []
  } finally {
    if (seq === modelLoadSeq) loadingAgentModels.value = false
  }
}

onMounted(async () => {
  await Promise.all([
    promptsStore.prompts.length === 0 ? promptsStore.loadPrompts() : Promise.resolve(),
    agentsStore.backends.length === 0 ? agentsStore.loadBackends() : Promise.resolve(),
  ])
  initForm()
})

watch(
  () => props.employee,
  () => initForm(),
  { deep: true },
)

function selectBackend(backend: string) {
  form.backend = backend
  form.model = ''
  formRef.value?.clearValidate(['model'])
  void loadAgentModels(backend)
}

function initForm() {
  formRef.value?.clearValidate()
  previewExpanded.value = false
  if (props.employee) {
    const rawBackend = props.employee.backend?.trim() || ''
    const isValidAgent =
      rawBackend !== '' &&
      rawBackend !== 'llm' &&
      selectableBackends.value.some((b) => b.id === rawBackend)
    form.name = props.employee.name || ''
    form.description = props.employee.description || ''
    form.backend = isValidAgent ? rawBackend : defaultBackendId.value
    form.model = isValidAgent ? props.employee.model || '' : ''
    form.color = props.employee.color || defaultColors[0]
    if (props.employee.promptId && props.employee.promptId > 0) {
      form.promptSource = 'prompt'
      form.promptId = props.employee.promptId
      form.customPrompt = ''
    } else {
      form.promptSource = props.employee.systemPrompt ? 'custom' : 'prompt'
      form.promptId = 0
      form.customPrompt = props.employee.systemPrompt || ''
    }
    void loadAgentModels(form.backend)
    return
  }
  form.name = ''
  form.description = ''
  form.backend = defaultBackendId.value
  form.model = ''
  form.color = defaultColors[(rolesStore.roles || []).length % defaultColors.length]
  form.promptSource = rolePrompts.value.length > 0 ? 'prompt' : 'custom'
  form.promptId = rolePrompts.value.length > 0 ? rolePrompts.value[0].id : 0
  form.customPrompt = ''
  void loadAgentModels(form.backend)
}

async function handleSubmit() {
  if (submitting.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  submitting.value = true
  const payload: CreateRolePayload | UpdateRolePayload = {
    name: form.name.trim(),
    description: form.description.trim(),
    backend: form.backend.trim(),
    model: form.model.trim(),
    color: form.color,
    promptId: form.promptSource === 'prompt' ? Number(form.promptId) : 0,
    systemPrompt: form.promptSource === 'custom' ? form.customPrompt.trim() : undefined,
  }

  try {
    let resultId: number
    if (isEdit.value && props.employee) {
      const updated = await rolesStore.updateRole(props.employee.id, payload)
      if (!updated) {
        ElMessage.error(rolesStore.error || '更新 AI 员工失败')
        return
      }
      resultId = updated.id
    } else {
      const created = await rolesStore.createRole(payload as CreateRolePayload)
      if (!created) {
        ElMessage.error(rolesStore.error || '创建 AI 员工失败')
        return
      }
      resultId = created.id
    }
    ElMessage.success(isEdit.value ? `已保存「${form.name.trim()}」` : `已创建 AI 员工「${form.name.trim()}」`)
    emit('saved', resultId)
  } catch (err: any) {
    ElMessage.error(err?.message || '保存 AI 员工失败，请稍后重试')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEdit ? `编辑 AI 员工 · ${props.employee?.name}` : '新建 AI 员工'"
    :identifier="isEdit ? props.employee?.id : null"
    :saving="submitting"
    save-test="btn-save-employee"
    :width="640"
    :data-test="`employee-edit-dialog-${isEdit ? 'edit' : 'create'}`"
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
          <h3 class="entity-section-title">员工档案</h3>
        </header>

        <div class="entity-grid-2">
          <el-form-item label="员工名称" prop="name">
            <el-input
              v-model="form.name"
              placeholder="例如：前端专家、架构师"
              maxlength="40"
              data-test="input-employee-name"
            />
          </el-form-item>

          <el-form-item label="标识色">
            <div class="entity-swatches">
              <button
                v-for="c in defaultColors"
                :key="c"
                type="button"
                class="entity-swatch"
                :class="form.color === c ? 'is-picked' : ''"
                :style="{ background: c }"
                :aria-label="`使用标识色 ${c}`"
                :aria-pressed="form.color === c"
                @click="form.color = c"
              />
            </div>
          </el-form-item>

          <el-form-item label="职责描述" class="entity-col-span-2">
            <el-input
              v-model="form.description"
              placeholder="一句话说明岗位职责"
              maxlength="120"
            />
          </el-form-item>
        </div>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">执行引擎与模型</h3>
        </header>

        <div class="entity-grid-2">
          <el-form-item label="执行引擎">
            <el-select v-model="form.backend" class="w-full" @change="selectBackend">
              <el-option v-for="b in selectableBackends" :key="b.id" :label="b.label" :value="b.id">
                <span class="flex items-center gap-2">
                  <BackendIcon :backend="b.id" class="engine-icon" />
                  <span>{{ b.label }}</span>
                </span>
              </el-option>
            </el-select>
          </el-form-item>

          <el-form-item label="运行模型" prop="model">
            <SearchableSelect
              v-model="form.model"
              class="w-full"
              :loading="loadingAgentModels"
              :placeholder="loadingAgentModels ? '正在加载模型列表…' : '请选择运行模型'"
              no-data-text="该 Agent 暂无可用模型，请先在设置中同步"
              data-test="select-employee-model"
              :options="agentModelOptions"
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
              data-test="select-employee-prompt"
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
              <span class="entity-field-hint font-mono">{{ form.customPrompt.length }} 字</span>
            </div>
          </template>
          <el-input
            v-model="form.customPrompt"
            type="textarea"
            :rows="6"
            resize="vertical"
            class="entity-mono-input"
            placeholder="输入系统人设与执行准则…"
            data-test="textarea-employee-prompt"
          />
        </el-form-item>
      </section>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.engine-icon {
  width: 14px;
  height: 14px;
  flex: none;
}
</style>
