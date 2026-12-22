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
      @submit.prevent="submit"
    >
      <section class="entity-form-section">
        <el-form-item label="服务名称" prop="name">
          <el-input
            v-model="form.name"
            maxlength="40"
            placeholder="例如：DeepSeek 官方 / Ollama 本地 / SiliconFlow"
            data-test="input-service-name"
          />
        </el-form-item>

        <el-form-item label="API 地址" prop="baseUrl">
          <el-input
            v-model="form.baseUrl"
            placeholder="API 地址（如 https://api.openai.com/v1）"
            data-test="input-service-base-url"
          />
        </el-form-item>

        <el-form-item label="API Key">
          <div class="w-full space-y-1">
            <el-input
              v-model="form.apiKey"
              type="password"
              show-password
              placeholder="留空保留已保存的 Key，填写新值则替换"
              data-test="input-service-api-key"
            />
            <p class="entity-field-hint">敏感凭据写优先存储，已保存的密钥不会在界面明文回显。</p>
          </div>
        </el-form-item>

        <el-form-item>
          <div class="entity-switch-row">
            <div class="min-w-0">
              <div class="entity-switch-title">启用此服务</div>
              <p class="entity-switch-desc">停用后该服务下的模型不会出现在 Chat 与 Agent 的可选清单里。</p>
            </div>
            <el-switch v-model="form.enabled" data-test="switch-service-enabled" />
          </div>
        </el-form-item>
      </section>
    </el-form>
  </EntityFormDialog>
</template>
