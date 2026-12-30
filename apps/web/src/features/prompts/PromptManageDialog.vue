<script setup lang="ts">
// PromptManageDialog: create or edit one prompt template inside EntityFormDialog.
import { computed, reactive, ref } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { describeApiError } from '../../api/client'
import type { Prompt } from '../../api/prompts'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import MarkdownPreview from '../../shared/components/MarkdownPreview.vue'
import CodeView from '../files/CodeView.vue'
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
const contentMode = ref<'source' | 'preview'>('source')
const codeViewRef = ref<InstanceType<typeof CodeView> | null>(null)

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
              <div class="prompt-content-tools">
                <el-segmented
                  v-model="contentMode"
                  size="small"
                  :options="[
                    { label: '源码', value: 'source' },
                    { label: '预览', value: 'preview' },
                  ]"
                />
                <span class="entity-field-hint font-mono">{{ form.content.length }} 字</span>
              </div>
            </div>
          </template>
          <div class="prompt-editor-box" data-test="prompt-content-input">
            <CodeView
              v-if="contentMode === 'source'"
              ref="codeViewRef"
              :content="form.content"
              file-path="prompt.md"
              :editable="true"
              :saving="saving"
              :hide-floating-badges="true"
              @content-change="form.content = $event"
              @save="submit"
            />
            <div v-else class="prompt-editor-preview">
              <MarkdownPreview :content="form.content || '（正文为空）'" />
            </div>
          </div>
        </el-form-item>
      </div>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.prompt-content-tools {
  display: flex;
  align-items: center;
  gap: 8px;
}

.prompt-editor-box {
  width: 100%;
  height: 280px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
}

.prompt-editor-preview {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
}
</style>
