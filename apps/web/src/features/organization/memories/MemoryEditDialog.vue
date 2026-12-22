<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import EntityFormDialog from '../../../shared/components/EntityFormDialog.vue'
import SearchableSelect from '../../../shared/components/SearchableSelect.vue'
import type { SelectOption } from '../../../shared/composables/useSearchableOptions'
import { useMemoriesStore } from '../../../stores/memories'
import { useProjectsStore } from '../../../stores/projects'
import type { MemoryCategory, MemoryItem, MemoryScope } from '../../../api/memories'

const props = defineProps<{
  memory?: MemoryItem | null
  defaultScope?: MemoryScope
  defaultProjectId?: number
}>()

const emit = defineEmits<{
  cancel: []
  saved: [memory: MemoryItem]
}>()

const memoriesStore = useMemoriesStore()
const projectsStore = useProjectsStore()
const formRef = ref<FormInstance>()
const submitting = ref(false)

const isEdit = computed(() => Boolean(props.memory && props.memory.id > 0))

const form = reactive({
  scope: 'global' as MemoryScope,
  projectId: 0,
  category: 'fact' as MemoryCategory,
  title: '',
  content: '',
  tagsText: '',
  importance: 3,
})

const scopeOptions = [
  { label: '全局记忆', value: 'global' },
  { label: '项目记忆', value: 'project' },
]

const categoryOptions = [
  { label: '事实 / 约定', value: 'fact' },
  { label: '用户偏好', value: 'preference' },
  { label: '架构决策', value: 'decision' },
  { label: '排障经验', value: 'experience' },
]

const projectOptions = computed<SelectOption<number>[]>(() =>
  projectsStore.orderedProjects.map((p) => ({
    value: p.id,
    label: p.name,
    sublabel: p.path || undefined,
  })),
)

watch(
  () => [props.memory, props.defaultScope, props.defaultProjectId] as const,
  ([mem, defScope, defProj]) => {
    formRef.value?.clearValidate()
    if (mem) {
      form.scope = mem.scope === 'project' ? 'project' : 'global'
      form.projectId = mem.projectId || 0
      form.category = (mem.category as MemoryCategory) || 'fact'
      form.title = mem.title
      form.content = mem.content
      form.tagsText = (mem.tags ?? []).join(', ')
      form.importance = mem.importance || 3
    } else {
      form.scope = defScope === 'project' ? 'project' : 'global'
      form.projectId =
        defScope === 'project'
          ? defProj || projectsStore.orderedProjects[0]?.id || 0
          : 0
      form.category = 'fact'
      form.title = ''
      form.content = ''
      form.tagsText = ''
      form.importance = 3
    }
  },
  { immediate: true },
)

onMounted(() => {
  if (projectsStore.projects.length === 0) {
    void projectsStore.load()
  }
})

const rules = computed<FormRules>(() => ({
  title: [{ required: true, message: '请输入记忆标题或摘要', trigger: 'blur' }],
  content: [{ required: true, message: '请输入记忆详细内容', trigger: 'blur' }],
  projectId:
    form.scope === 'project'
      ? [
          {
            validator: (_rule, value, callback) => {
              if (!value || Number(value) <= 0) {
                callback(new Error('项目级记忆必须选择所属项目'))
                return
              }
              callback()
            },
            trigger: 'change',
          },
        ]
      : [],
}))

function parseTags(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter((t, idx, arr) => t.length > 0 && arr.indexOf(t) === idx)
}

async function handleSave() {
  if (submitting.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  submitting.value = true
  try {
    const tags = parseTags(form.tagsText)
    const projectId = form.scope === 'project' ? Number(form.projectId) || 0 : 0
    let saved: MemoryItem
    if (isEdit.value && props.memory) {
      saved = await memoriesStore.updateEntry(props.memory.id, {
        scope: form.scope,
        projectId,
        category: form.category,
        title: form.title.trim(),
        content: form.content.trim(),
        tags,
        importance: form.importance,
      })
      ElMessage.success(`已更新记忆「${saved.title}」`)
    } else {
      saved = await memoriesStore.createEntry({
        scope: form.scope,
        projectId,
        category: form.category,
        title: form.title.trim(),
        content: form.content.trim(),
        tags,
        importance: form.importance,
      })
      ElMessage.success(`已新建记忆「${saved.title}」`)
    }
    emit('saved', saved)
  } catch (err: any) {
    ElMessage.error(err?.message || memoriesStore.error || '保存记忆失败')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEdit ? `编辑记忆 · ${memory?.title}` : '新建记忆条目'"
    subtitle="全局记忆对所有会话生效；项目记忆仅在对应工作区项目与全局记忆混合召回时生效。"
    :identifier="isEdit ? memory?.id : null"
    :saving="submitting"
    save-test="btn-save-memory"
    :width="640"
    data-test="memory-edit-dialog"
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
        <div class="entity-grid-2">
          <el-form-item label="作用域">
            <el-segmented v-model="form.scope" :options="scopeOptions" />
          </el-form-item>

          <el-form-item label="记忆分类">
            <el-select v-model="form.category" data-test="select-memory-category">
              <el-option
                v-for="opt in categoryOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>
          </el-form-item>

          <el-form-item
            v-if="form.scope === 'project'"
            label="所属项目"
            prop="projectId"
            class="entity-col-span-2"
          >
            <SearchableSelect
              v-model="form.projectId"
              :options="projectOptions"
              placeholder="选择要隔离绑定的项目"
              clearable
              data-test="select-memory-project"
            />
          </el-form-item>

          <el-form-item label="记忆标题" prop="title" class="entity-col-span-2">
            <el-input
              v-model="form.title"
              placeholder="一句话概括这条长期记忆的核心内容"
              maxlength="120"
              show-word-limit
              data-test="input-memory-title"
            />
          </el-form-item>

          <el-form-item label="详细内容" prop="content" class="entity-col-span-2">
            <el-input
              v-model="form.content"
              type="textarea"
              :rows="5"
              placeholder="输入具体的事实、决策理由、编码约束或排障结论，支持语义检索与注入上下文。"
              data-test="input-memory-content"
            />
          </el-form-item>

          <el-form-item label="标签（逗号分隔）">
            <el-input
              v-model="form.tagsText"
              placeholder="例如 auth, sqlite, ui-spec"
              data-test="input-memory-tags"
            />
          </el-form-item>

          <el-form-item label="重要度（1~5）">
            <el-input-number v-model="form.importance" :min="1" :max="5" :step="1" />
          </el-form-item>
        </div>
      </section>
    </el-form>
  </EntityFormDialog>
</template>
