<script setup lang="ts">
// TeamEditDialog: create or edit one AI team inside EntityFormDialog.
//
// Staffing lives inline inside the form as a searchable two-column checklist,
// avoiding nested dialogs and double scrollbars.
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import type { GroupDetail, Group, CreateGroupPayload, UpdateGroupPayload } from '../../../api/groups'
import { useRolesStore } from '../../../stores/roles'
import { useModelsStore } from '../../../stores/models'
import { useGroupsStore } from '../../../stores/groups'
import BackendTag from '../../../shared/components/BackendTag.vue'
import EntityFormDialog from '../../../shared/components/EntityFormDialog.vue'
import SearchableSelect from '../../../shared/components/SearchableSelect.vue'
import { modelOptionsByModelId } from '../../../shared/utils/modelOptions'

const props = defineProps<{
  team?: GroupDetail | Group | null
}>()

const emit = defineEmits<{
  saved: [teamId: number]
  cancel: []
}>()

const rolesStore = useRolesStore()
const modelsStore = useModelsStore()
const groupsStore = useGroupsStore()

const formRef = ref<FormInstance>()
const saving = ref(false)
const staffKeyword = ref('')

const form = reactive({
  name: '',
  description: '',
  orchestratorModel: '',
  orchestratorPrompt: '',
  roleIds: [] as number[],
})

const isEdit = computed(() => !!props.team)

const defaultOrchestratorPrompt = `你是一个软件开发团队的中控调度大脑。
职责：
1. 深入分析用户的目标需求，制定模块化执行方案。
2. 自主指派团队中的专业角色（如架构师、后端、前端、测试）分工完成代码编写与验证。
3. 协调解决角色之间的接口对齐与冲突，确保整体代码质量。`

const rules = computed<FormRules>(() => ({
  name: [{ required: true, message: '请输入团队名称', trigger: 'blur' }],
  orchestratorModel: [
    { required: true, message: '请选择调度模型', trigger: 'change' },
  ],
  roleIds: [
    {
      validator: (_rule, _value, callback) => {
        if (form.roleIds.length === 0) {
          callback(new Error('请至少编制一名专家员工'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
}))

const chatModelOptions = computed(() => modelOptionsByModelId(modelsStore.services))

const staffCandidates = computed(() => {
  const q = staffKeyword.value.trim().toLowerCase()
  const list = rolesStore.roles || []
  if (!q) return list
  return list.filter(
    (r) =>
      r.name.toLowerCase().includes(q) ||
      (r.description && r.description.toLowerCase().includes(q)) ||
      r.model.toLowerCase().includes(q),
  )
})

onMounted(async () => {
  await Promise.all([
    rolesStore.roles.length === 0 ? rolesStore.loadRoles() : Promise.resolve(),
    modelsStore.services.length === 0 ? modelsStore.load() : Promise.resolve(),
  ])
  initForm()
})

watch(
  () => props.team,
  () => initForm(),
  { deep: true },
)

function initForm() {
  formRef.value?.clearValidate()
  staffKeyword.value = ''
  if (props.team) {
    form.name = props.team.name || ''
    form.description = props.team.description || ''
    form.orchestratorModel = props.team.orchestratorModel || ''
    form.orchestratorPrompt = props.team.orchestratorPrompt || defaultOrchestratorPrompt
    form.roleIds =
      'members' in props.team && props.team.members ? props.team.members.map((m) => m.roleId) : []
    return
  }
  form.name = ''
  form.description = ''
  form.orchestratorModel = ''
  form.orchestratorPrompt = defaultOrchestratorPrompt
  form.roleIds = (rolesStore.roles || []).slice(0, 2).map((r) => r.id)
}

function toggleRole(roleId: number) {
  const idx = form.roleIds.indexOf(roleId)
  if (idx >= 0) {
    form.roleIds = form.roleIds.filter((id) => id !== roleId)
  } else {
    const next = new Set([...form.roleIds, roleId])
    form.roleIds = (rolesStore.roles || []).filter((r) => next.has(r.id)).map((r) => r.id)
  }
  void formRef.value?.validateField('roleIds').catch(() => undefined)
}

async function handleSave() {
  if (saving.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  saving.value = true
  const trimmedName = form.name.trim()
  try {
    if (isEdit.value && props.team) {
      const updatePayload: UpdateGroupPayload = {
        name: trimmedName,
        description: form.description.trim(),
        orchestratorModel: form.orchestratorModel.trim(),
        orchestratorPrompt: form.orchestratorPrompt.trim(),
      }
      const updated = await groupsStore.updateGroup(props.team.id, updatePayload)
      await groupsStore.updateMembers(props.team.id, form.roleIds)
      ElMessage.success(`已保存团队「${trimmedName}」`)
      emit('saved', updated.id)
    } else {
      const createPayload: CreateGroupPayload = {
        name: trimmedName,
        description: form.description.trim(),
        orchestratorModel: form.orchestratorModel.trim(),
        orchestratorPrompt: form.orchestratorPrompt.trim(),
        roleIds: form.roleIds,
      }
      const created = await groupsStore.createGroup(createPayload)
      ElMessage.success(`已组建团队「${trimmedName}」`)
      emit('saved', created.id)
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '保存 AI 团队失败，请稍后重试。')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEdit ? `编辑 AI 团队 · ${props.team?.name}` : '新建 AI 团队'"
    :identifier="isEdit ? props.team?.id : null"
    :saving="saving"
    save-test="btn-save-team"
    :width="720"
    :data-test="`team-edit-dialog-${isEdit ? 'edit' : 'create'}`"
    @save="handleSave"
    @cancel="emit('cancel')"
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="handleSave"
    >
      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">基础信息与中控调度</h3>
        </header>

        <div class="entity-grid-2">
          <el-form-item label="团队名称" prop="name">
            <el-input
              v-model="form.name"
              placeholder="例如：全栈协同研发团队"
              maxlength="60"
              data-test="input-team-name"
            />
          </el-form-item>

          <el-form-item label="调度模型" prop="orchestratorModel">
            <SearchableSelect
              v-model="form.orchestratorModel"
              class="w-full"
              placeholder="请选择中控调度模型"
              no-data-text="没有可用的对话模型"
              data-test="select-orchestrator-model"
              :options="chatModelOptions"
            />
          </el-form-item>

          <el-form-item label="职责描述" class="entity-col-span-2">
            <el-input
              v-model="form.description"
              placeholder="一句话说明协作领域与目标"
              data-test="input-team-description"
            />
          </el-form-item>

          <el-form-item prop="orchestratorPrompt" class="entity-col-span-2">
            <template #label>
              <div class="flex items-center justify-between w-full">
                <span>调度指令</span>
                <el-button link type="primary" size="small" @click="form.orchestratorPrompt = defaultOrchestratorPrompt">
                  恢复默认
                </el-button>
              </div>
            </template>
            <el-input
              v-model="form.orchestratorPrompt"
              type="textarea"
              :rows="4"
              resize="vertical"
              class="entity-mono-input"
              placeholder="输入中控大脑的调度准则与协调指令…"
              data-test="textarea-orchestrator-prompt"
            />
          </el-form-item>
        </div>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head entity-section-head-split">
          <h3 class="entity-section-title">
            编制专家
            <span class="entity-id-chip font-mono">已选 {{ form.roleIds.length }} 人</span>
          </h3>
        </header>

        <el-form-item prop="roleIds">
          <div class="staff-panel w-full" data-test="staffed-members-grid">
            <div class="staff-bar">
              <el-input
                v-model="staffKeyword"
                :prefix-icon="Search"
                size="small"
                placeholder="按姓名或模型筛选员工…"
                clearable
              />
            </div>

            <div v-if="staffCandidates.length > 0" class="staff-list">
              <div
                v-for="role in staffCandidates"
                :key="role.id"
                class="staff-row"
                :class="form.roleIds.includes(role.id) ? 'is-checked' : ''"
                :data-test="`picker-role-${role.id}`"
                @click="toggleRole(role.id)"
              >
                <el-checkbox
                  :model-value="form.roleIds.includes(role.id)"
                  @click.stop
                  @change="toggleRole(role.id)"
                />
                <span class="staff-monogram" :style="{ background: role.color || 'var(--color-primary)' }">
                  {{ role.name.slice(0, 1) }}
                </span>
                <div class="min-w-0 flex-1">
                  <div class="staff-name">{{ role.name }}</div>
                  <div class="staff-model font-mono">{{ role.model }}</div>
                </div>
                <BackendTag :backend="role.backend || 'builtin'" />
              </div>
            </div>

            <p v-else class="entity-field-hint py-4 text-center">
              {{ rolesStore.roles.length === 0 ? '暂无可用 AI 员工，请先前往「AI 员工」创建。' : '没有匹配的员工。' }}
            </p>
          </div>
        </el-form-item>
      </section>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.staff-panel {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  overflow: hidden;
}

.staff-bar {
  padding: 6px 10px;
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
}

.staff-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--color-border);
}

.staff-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  background: var(--color-surface);
  cursor: pointer;
  user-select: none;
}

.staff-row:hover {
  background: var(--color-surface-muted);
}

.staff-row.is-checked {
  background: var(--color-primary-soft);
}

.staff-monogram {
  width: 22px;
  height: 22px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius);
  font-size: var(--text-size-11);
  font-weight: 600;
  color: var(--color-on-primary);
}

.staff-name {
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.staff-model {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 900px) {
  .staff-list {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
