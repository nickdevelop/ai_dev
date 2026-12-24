<script setup lang="ts">
// ServiceFormDialog: create or edit a model service endpoint (OpenAI-compatible).
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { useModelsStore } from '../../stores/models'
import type { ServiceDto } from '../../api/models'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'

const props = defineProps<{
  service: ServiceDto | null
}>()

const emit = defineEmits<{
  cancel: []
  saved: [serviceId?: number]
}>()

const models = useModelsStore()
const formRef = ref<FormInstance>()
const saving = ref(false)
const form = reactive({ name: '', baseUrl: '', apiKey: '', enabled: true })

const isEditing = computed(() => props.service !== null)

watch(
  () => props.service,
  (srv) => {
    if (srv) {
      Object.assign(form, {
        name: srv.name,
        baseUrl: srv.baseUrl,
        apiKey: '',
        enabled: srv.enabled,
      })
    } else {
      Object.assign(form, { name: '', baseUrl: '', apiKey: '', enabled: true })
    }
  },
  { immediate: true },
)

const rules: FormRules = {
  name: [{ required: true, message: '请输入服务名称', trigger: 'blur' }],
  baseUrl: [
    { required: true, message: '请输入 API 地址', trigger: 'blur' },
    {
      validator: (_rule, value: string, callback) => {
        if (!value || /^https?:\/\//.test(value.trim())) callback()
        else callback(new Error('地址需以 http:// 或 https:// 开头'))
      },
      trigger: 'blur',
    },
  ],
}

async function submit() {
  if (saving.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  const beforeIds = new Set(models.services.map((s) => s.id))
  saving.value = true
  const id = props.service?.id
  const ok = await models.saveService({ ...form }, id)
  saving.value = false
  if (ok) {
    ElMessage.success(id === undefined ? '已新增模型服务' : '已保存服务修改')
    const created =
      id === undefined ? models.services.find((s) => !beforeIds.has(s.id)) : undefined
    emit('saved', created?.id ?? id)
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEditing ? '编辑服务' : '新增服务'"
    subtitle="支持接入任何兼容 OpenAI Chat Completion 协议的模型接口"
    :identifier="service?.id ?? null"
    :saving="saving"
    :width="640"
    save-test="btn-save-service"
    data-test="service-edit-dialog"
    @save="submit"
    @cancel="emit('cancel')"
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      class="service-compact-form"
      @submit.prevent="submit"
    >
      <div class="entity-grid-2">
        <el-form-item label="服务名称" prop="name">
          <el-input
            v-model="form.name"
            maxlength="40"
            placeholder="例如：DeepSeek / Ollama"
            data-test="input-service-name"
          />
        </el-form-item>

        <el-form-item label="API 地址" prop="baseUrl">
          <el-input
            v-model="form.baseUrl"
            class="entity-mono-input"
            placeholder="https://api.openai.com/v1"
            data-test="input-service-base-url"
          />
        </el-form-item>
      </div>

      <el-form-item label="API Key">
        <el-input
          v-model="form.apiKey"
          type="password"
          show-password
          placeholder="留空保留已保存密钥，填写则替换（密文存储不回显）"
          data-test="input-service-api-key"
        />
      </el-form-item>

      <div class="service-enable-row">
        <span class="entity-field-hint">停用后该服务下的模型不会出现在 Chat 与 Agent 的可选清单里。</span>
        <label class="service-enable-toggle">
          <span>启用此服务</span>
          <el-switch v-model="form.enabled" size="small" data-test="switch-service-enabled" />
        </label>
      </div>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.service-compact-form :deep(.el-form-item) {
  margin-bottom: 12px;
}

.service-compact-form :deep(.el-form-item__label) {
  padding-bottom: 4px;
  font-size: var(--text-size-11);
  line-height: 1.3;
  color: var(--color-text-muted);
}

.service-enable-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--color-border);
}

.service-enable-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-size-12);
  color: var(--color-text);
  white-space: nowrap;
  cursor: pointer;
}
</style>
