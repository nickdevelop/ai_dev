<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { describeApiError } from '../../../api/client'
import type { SkillSummary } from '../../../api/skills'
import { useSkillsStore } from '../../../stores/skills'

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  created: [skill: SkillSummary]
}>()

const skillsStore = useSkillsStore()
const submitting = ref(false)
const form = reactive({
  id: '',
  name: '',
  description: '',
})

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      form.id = ''
      form.name = ''
      form.description = ''
    }
  },
)

function close() {
  emit('update:modelValue', false)
}

async function submit() {
  const id = form.id.trim()
  if (!id) {
    ElMessage.warning('请输入技能标识（目录名）')
    return
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) {
    ElMessage.warning('技能标识仅支持字母、数字、点、短横线与下划线')
    return
  }
  submitting.value = true
  try {
    const created = await skillsStore.createSkill({
      id,
      name: form.name.trim() || undefined,
      description: form.description.trim() || undefined,
    })
    ElMessage.success(`技能「${created.name}」已创建`)
    emit('update:modelValue', false)
    emit('created', created)
  } catch (err) {
    ElMessage.error(describeApiError(err, '创建技能失败'))
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="新建用户级技能"
    width="480px"
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <el-form label-position="top" @submit.prevent="submit">
      <el-form-item label="技能标识（目录名）" required>
        <el-input
          v-model="form.id"
          placeholder="例如：git-release-notes"
          data-test="skill-create-id"
          @keydown.enter.prevent="submit"
        />
        <div class="skill-form-hint font-mono">
          将创建于 ~/.agents/skills/{{ form.id.trim() || '&lt;id&gt;' }}/SKILL.md
        </div>
      </el-form-item>

      <el-form-item label="显示名称">
        <el-input
          v-model="form.name"
          placeholder="默认同技能标识"
          data-test="skill-create-name"
        />
      </el-form-item>

      <el-form-item label="简要描述">
        <el-input
          v-model="form.description"
          type="textarea"
          :rows="3"
          placeholder="说明该技能的用途与触发场景，写入 SKILL.md Frontmatter"
          data-test="skill-create-desc"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button
        type="primary"
        :loading="submitting"
        data-test="skill-create-submit"
        @click="submit"
      >
        创建并打开
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.skill-form-hint {
  margin-top: 4px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}
</style>
