<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { useMcpStore } from '../../stores/mcp'
import { useRolesStore } from '../../stores/roles'
import type { McpToolSummary } from '../../api/mcp'

const props = defineProps<{
  tool?: McpToolSummary | null
}>()

const emit = defineEmits<{
  cancel: []
  saved: []
}>()

const mcpStore = useMcpStore()
const rolesStore = useRolesStore()
const formRef = ref<FormInstance>()
const saving = ref(false)

const isEditing = computed(() => Boolean(props.tool?.employeeToolId))

const form = reactive({
  toolName: '',
  roleId: undefined as number | undefined,
  description: '',
  tags: [] as string[],
  timeoutMinutes: 15,
  enabled: true,
})

const tagOptions = computed(() => {
  const map = new Map<string, { code: string; name: string }>()
  for (const item of mcpStore.tagItems) {
    map.set(item.code, { code: item.code, name: item.name })
  }
  for (const code of form.tags) {
    if (!map.has(code)) map.set(code, { code, name: code === 'global' ? '默认' : code })
  }
  return [...map.values()]
})

onMounted(() => {
  if (rolesStore.roles.length === 0) {
    void rolesStore.loadRoles()
  }
  if (mcpStore.tags.length === 0) {
    void mcpStore.loadTags()
  }
})

watch(
  () => props.tool,
  (t) => {
    formRef.value?.clearValidate()
    if (t && t.employeeToolId) {
      form.toolName = t.rawName || t.name
      form.roleId = t.roleId
      form.description = t.customDescription || t.rawDescription || ''
      form.tags = Array.isArray(t.tags) ? [...t.tags] : []
      form.timeoutMinutes = Math.max(1, Math.min(30, Math.round((t.timeoutSeconds ?? 900) / 60)))
      form.enabled = t.enabled !== false
    } else {
      form.toolName = ''
      form.roleId = undefined
      form.description = ''
      form.tags = []
      form.timeoutMinutes = 15
      form.enabled = true
    }
  },
  { immediate: true },
)

const rules: FormRules = {
  toolName: [
    { required: true, message: '请输入工具名称', trigger: 'blur' },
    {
      pattern: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
      message: '须以字母开头，仅支持字母、数字、_ 与 -（最多 64 位）',
      trigger: 'blur',
    },
  ],
  roleId: [{ required: true, message: '请选择绑定的 AI 员工', trigger: 'change' }],
}

async function handleSave() {
  if (saving.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || !form.roleId) return

  saving.value = true
  try {
    const payload = {
      toolName: form.toolName.trim(),
      roleId: form.roleId,
      description: form.description.trim(),
      tags: form.tags.map((t) => t.trim()).filter(Boolean),
      timeoutSeconds: Math.max(1, Math.min(30, Math.round(form.timeoutMinutes || 15))) * 60,
      enabled: form.enabled,
    }
    if (isEditing.value && props.tool?.employeeToolId) {
      await mcpStore.updateEmployeeTool(props.tool.employeeToolId, payload)
      ElMessage.success(`已更新员工工具「${payload.toolName}」`)
    } else {
      await mcpStore.createEmployeeTool(payload)
      ElMessage.success(`已创建员工工具「${payload.toolName}」`)
    }
    emit('saved')
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '保存员工 MCP 工具失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEditing ? `编辑员工工具 · ${tool?.rawName}` : '新增 AI 员工 MCP 工具'"
    subtitle="将指定 AI 员工映射为受控 MCP 工具，支持通过多标签按会话动态注入，并自动附带防套娃与追问约束。"
    :saving="saving"
    save-test="btn-save-employee-mcp-tool"
    :width="640"
    data-test="employee-mcp-tool-dialog"
    @save="handleSave"
    @cancel="emit('cancel')"
  >
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
      <section class="entity-section">
        <div class="entity-section-head">
          <div>
            <h3 class="entity-section-title">工具映射</h3>
            <p class="entity-section-desc">调用方仅能传 prompt 与可选 child_session_id，父会话与工作区目录由服务端自动绑定。</p>
          </div>
        </div>

        <el-form-item label="暴露工具名" prop="toolName">
          <el-input
            v-model="form.toolName"
            placeholder="例如：explore"
            data-test="input-employee-tool-name"
          />
        </el-form-item>

        <el-form-item label="绑定 AI 员工" prop="roleId">
          <el-select
            v-model="form.roleId"
            placeholder="选择要映射的 AI 员工"
            filterable
            style="width: 100%"
            data-test="select-employee-tool-role"
          >
            <el-option
              v-for="role in rolesStore.roles"
              :key="role.id"
              :label="`${role.name} (${role.backend}${role.model ? ` · ${role.model}` : ''})`"
              :value="role.id"
            >
              <div class="role-opt-row">
                <span class="role-opt-name">{{ role.name }}</span>
                <span class="role-opt-meta font-mono">{{ role.backend }}{{ role.model ? ` · ${role.model}` : '' }}</span>
              </div>
            </el-option>
          </el-select>
        </el-form-item>

        <el-form-item label="路由描述（何时使用 / 何时不用）" prop="description">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="4"
            placeholder="例如：用于跨多文件、大范围的代码探索与调用链检索（只读低成本）。已知具体文件路径或精确查找单个符号时请直接读取，不要调用此工具。"
            data-test="input-employee-tool-desc"
          />
        </el-form-item>
      </section>

      <section class="entity-section">
        <div class="entity-section-head">
          <div>
            <h3 class="entity-section-title">标签与执行限制</h3>
            <p class="entity-section-desc">可在顶部「标签管理」中维护自定义标签；选择后仅对匹配标签的会话生效。</p>
          </div>
        </div>

        <el-form-item label="工具标签（多选）">
          <el-select
            v-model="form.tags"
            multiple
            filterable
            placeholder="请选择已创建的标签"
            style="width: 100%"
            data-test="select-employee-tool-tags"
          >
            <el-option
              v-for="tag in tagOptions"
              :key="tag.code"
              :label="tag.name"
              :value="tag.code"
            />
          </el-select>
        </el-form-item>

        <div class="emp-tool-inline-row">
          <el-form-item label="单次超时（分钟）" style="flex: 1">
            <el-input-number
              v-model="form.timeoutMinutes"
              :min="1"
              :max="30"
              :step="1"
              style="width: 100%"
            />
          </el-form-item>
          <el-form-item label="启用状态" style="flex: 0 0 110px">
            <el-switch v-model="form.enabled" />
          </el-form-item>
        </div>
      </section>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.role-opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.role-opt-name {
  color: var(--color-text);
}

.role-opt-meta {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.emp-tool-inline-row {
  display: flex;
  align-items: flex-end;
  gap: 16px;
}
</style>
