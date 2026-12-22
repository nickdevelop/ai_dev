<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { describeApiError } from '../../api/client'
import type { KnowledgeBase } from '../../api/knowledge'
import { useKnowledgeStore } from '../../stores/knowledge'

const props = defineProps<{
  editingBase: KnowledgeBase | null
}>()

const emit = defineEmits<{
  close: []
  saved: [base: KnowledgeBase]
}>()

const store = useKnowledgeStore()
const formRef = ref<FormInstance>()
const saving = ref(false)

const isEdit = computed(() => props.editingBase !== null)

const form = reactive({
  name: props.editingBase?.name ?? '',
  slug: props.editingBase?.slug ?? '',
  description: props.editingBase?.description ?? '',
})

watch(
  () => props.editingBase,
  (val) => {
    form.name = val?.name ?? ''
    form.slug = val?.slug ?? ''
    form.description = val?.description ?? ''
  },
)

const rules: FormRules = {
  name: [
    { required: true, message: '请输入知识库名称', trigger: 'blur' },
    { max: 80, message: '名称长度不能超过 80 个字符', trigger: 'blur' },
  ],
  slug: [
    {
      validator: (_rule, value, callback) => {
        if (isEdit.value) {
          callback()
          return
        }
        const v = String(value ?? '').trim()
        if (!v) {
          callback(new Error('请输入目录标识 (slug)'))
          return
        }
        if (v === 'inbox') {
          callback(new Error('inbox 为保留目录标识'))
          return
        }
        if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(v)) {
          callback(new Error('仅支持小写字母、数字与连字符，长度 1~48'))
          return
        }
        callback()
      },
      trigger: 'blur',
    },
  ],
}

async function handleSave() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || saving.value) return
  saving.value = true
  try {
    let saved: KnowledgeBase
    if (isEdit.value && props.editingBase) {
      saved = await store.updateBase(props.editingBase.slug, {
        name: form.name.trim(),
        description: form.description.trim(),
      })
      ElMessage.success(`已更新知识库「${saved.name}」`)
    } else {
      saved = await store.createBase({
        name: form.name.trim(),
        slug: form.slug.trim(),
        description: form.description.trim(),
      })
      ElMessage.success(`已创建知识库「${saved.name}」`)
    }
    emit('saved', saved)
    emit('close')
  } catch (err) {
    ElMessage.error(describeApiError(err, '保存知识库失败'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEdit ? '编辑知识库' : '新建知识库'"
    subtitle="目录与 AGENTS.md 清单会在保存后自动同步"
    :identifier="editingBase?.slug ?? null"
    :width="480"
    :saving="saving"
    save-test="kb-save-btn"
    @save="handleSave"
    @cancel="emit('close')"
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="handleSave"
    >
      <el-form-item label="知识库名称" prop="name">
        <el-input
          v-model="form.name"
          placeholder="例如：架构与设计规范"
          maxlength="80"
          data-test="kb-name-input"
        />
      </el-form-item>

      <el-form-item label="目录标识 (slug)" prop="slug">
        <el-input
          v-model="form.slug"
          class="entity-mono-input"
          :disabled="isEdit"
          placeholder="例如：arch-specs"
          maxlength="48"
          data-test="kb-slug-input"
        />
        <p class="entity-field-hint">
          对应磁盘目录 &lt;dataDir&gt;/knowledge/&lt;slug&gt;/，仅支持小写字母、数字与连字符，创建后不可修改。
        </p>
      </el-form-item>

      <el-form-item label="简介与收录范围" prop="description">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="3"
          placeholder="一句话说明该知识库收录什么内容（会自动同步至 AGENTS.md，辅助 AI 准确归档）"
          data-test="kb-desc-input"
        />
      </el-form-item>
    </el-form>
  </EntityFormDialog>
</template>
