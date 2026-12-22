<script setup lang="ts">
// PromptManageDialog: create or edit one prompt template inside EntityFormDialog.
import { computed, reactive, ref } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { describeApiError } from '../../api/client'
import type { Prompt } from '../../api/prompts'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { usePromptsStore } from '../../stores/prompts'

const props = defineProps<{
  prompt?: Prompt | null
  defaultType?: 'role' | 'flow'
}>()

const emit = defineEmits<{
  close: []
  saved: [prompt: Prompt]
}>()

const promptsStore = usePromptsStore()

const formRef = ref<FormInstance>()
const saving = ref(false)

const form = reactive({
  name: props.prompt?.name ?? '',
  type: (props.prompt?.type ?? props.defaultType ?? 'role') as 'role' | 'flow',
  description: props.prompt?.description ?? '',
  content: props.prompt?.content ?? '',
})

const rules: FormRules<typeof form> = {
  name: [{ required: true, message: '请输入提示词名称', trigger: 'blur' }],
  content: [{ required: true, message: '请输入提示词内容', trigger: 'blur' }],
}

const typeOptions = [
  { label: '角色类', value: 'role' },
  { label: '流程类', value: 'flow' },
]

const isEditing = computed(() => !!props.prompt)

async function submit() {
  if (saving.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  saving.value = true
  const payload = {
    name: form.name.trim(),
    type: form.type,
    description: form.description.trim(),
    content: form.content,
  }

  try {
    const saved: Prompt | undefined =
      isEditing.value && props.prompt
        ? await promptsStore.updatePrompt(props.prompt.id, payload)
        : await promptsStore.createPrompt(payload)
    if (saved) {
      ElMessage.success(isEditing.value ? `已保存「${saved.name}」` : `已创建 AI 提示词「${saved.name}」`)
      emit('saved', saved)
      emit('close')
    }
  } catch (err) {
    ElMessage.error(describeApiError(err))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEditing ? `编辑 AI 提示词 · ${props.prompt?.name}` : '新建 AI 提示词'"
    :identifier="isEditing ? props.prompt?.id : null"
    :saving="saving"
    :width="640"
    save-test="prompt-save-btn"
    :data-test="`prompt-dialog-${isEditing ? 'edit' : 'create'}`"
    @save="submit"
    @cancel="emit('close')"
  >
    <el-form
      ref="formRef"
      class="prompt-dialog-form"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="submit"
    >
      <div class="entity-grid-2">
        <el-form-item label="提示词名称" prop="name">
          <el-input
            v-model="form.name"
            placeholder="例如：代码审查专家、Git 提交信息生成"
            data-test="prompt-name-input"
          />
        </el-form-item>

        <el-form-item prop="type">
          <template #label>
            <div class="flex items-center justify-between w-full">
              <span>类型</span>
              <span class="entity-field-hint font-mono">
                {{ form.type === 'flow' ? '供团队流程引用' : '供助手与员工引用' }}
              </span>
            </div>
          </template>
          <el-segmented v-model="form.type" :options="typeOptions" />
        </el-form-item>

        <el-form-item label="职责描述" prop="description" class="entity-col-span-2">
          <el-input
            v-model="form.description"
            placeholder="一句话说明适用场景与期望产出"
            data-test="prompt-desc-input"
          />
        </el-form-item>

        <el-form-item prop="content" class="entity-col-span-2">
          <template #label>
            <div class="flex items-center justify-between w-full">
              <span>提示词内容</span>
              <span class="entity-field-hint font-mono">{{ form.content.length }} 字</span>
            </div>
          </template>
          <el-input
            v-model="form.content"
            type="textarea"
            :rows="9"
            resize="vertical"
            placeholder="输入提示词正文，例如：请对以下代码进行审查，并指出潜在缺陷与优化建议。"
            class="entity-mono-input"
            data-test="prompt-content-input"
          />
        </el-form-item>
      </div>
    </el-form>
  </EntityFormDialog>
</template>
