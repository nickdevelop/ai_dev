<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { describeApiError } from '../../api/client'
import { getKnowledgeTree, type KnowledgeTreeNode } from '../../api/knowledge'
import { useKnowledgeStore } from '../../stores/knowledge'

const props = defineProps<{
  sourceKbSlug: string
  node: KnowledgeTreeNode
}>()

const emit = defineEmits<{
  close: []
}>()

const store = useKnowledgeStore()
const formRef = ref<FormInstance>()
const saving = ref(false)
const loadingDirs = ref(false)
const targetTree = ref<KnowledgeTreeNode[]>([])

const defaultTargetSlug = computed(() => {
  if (props.sourceKbSlug === 'inbox') {
    const firstCustom = store.bases.find((b) => !b.isInbox)
    return firstCustom?.slug ?? 'inbox'
  }
  return props.sourceKbSlug
})

const form = reactive({
  targetKbSlug: defaultTargetSlug.value,
  targetDir: '',
  newName: props.node.name,
})

function collectFolders(nodes: KnowledgeTreeNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.type === 'folder') {
      out.push(n.path)
      if (n.children?.length) {
        out.push(...collectFolders(n.children))
      }
    }
  }
  return out
}

async function loadTargetDirs(slug: string) {
  loadingDirs.value = true
  try {
    const res = await getKnowledgeTree(slug)
    targetTree.value = res.nodes ?? []
  } catch {
    targetTree.value = store.trees[slug] ?? []
  } finally {
    loadingDirs.value = false
  }
}

watch(
  () => form.targetKbSlug,
  (slug) => {
    form.targetDir = ''
    void loadTargetDirs(slug)
  },
  { immediate: true },
)

const targetDirOptions = computed(() => {
  const dirs = collectFolders(targetTree.value).filter((d) => {
    if (props.node.type !== 'folder' || form.targetKbSlug !== props.sourceKbSlug) return true
    return d !== props.node.path && !d.startsWith(`${props.node.path}/`)
  })
  return [{ value: '', label: '/（根目录）' }, ...dirs.map((d) => ({ value: d, label: `/${d}` }))]
})

const rules: FormRules = {
  targetKbSlug: [{ required: true, message: '请选择目标知识库', trigger: 'change' }],
  newName: [
    {
      validator: (_rule, value, callback) => {
        const v = String(value ?? '').trim()
        if (!v) {
          callback(new Error('请输入目标名称'))
          return
        }
        if (v === '.' || v === '..' || v.startsWith('.') || /[/\\]/.test(v)) {
          callback(new Error('名称不能包含路径分隔符或以点号开头'))
          return
        }
        if (props.node.type === 'file') {
          const extIdx = v.lastIndexOf('.')
          if (extIdx > 0 && v.slice(extIdx).toLowerCase() !== '.md') {
            callback(new Error('v1 仅支持 .md 文档格式'))
            return
          }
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
    let finalName = form.newName.trim()
    if (props.node.type === 'file' && !/\.md$/i.test(finalName)) {
      finalName = `${finalName}.md`
    }
    await store.moveNode({
      sourceKbSlug: props.sourceKbSlug,
      sourcePath: props.node.path,
      targetKbSlug: form.targetKbSlug,
      targetDir: form.targetDir,
      newName: finalName,
    })
    ElMessage.success(`已移动至 ${form.targetKbSlug}/${form.targetDir ? `${form.targetDir}/` : ''}${finalName}`)
    emit('close')
  } catch (err) {
    ElMessage.error(describeApiError(err, '移动失败'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    title="移动 / 归档"
    save-label="确认移动"
    :width="480"
    :saving="saving"
    save-test="kb-move-save-btn"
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
      <el-form-item label="当前路径">
        <el-tag class="font-mono" type="info">{{ sourceKbSlug }}/{{ node.path }}</el-tag>
      </el-form-item>

      <el-form-item label="目标知识库" prop="targetKbSlug">
        <el-select v-model="form.targetKbSlug" class="w-full" data-test="kb-move-target-kb">
          <el-option
            v-for="kb in store.bases"
            :key="kb.slug"
            :label="`${kb.name} (${kb.slug})`"
            :value="kb.slug"
          />
        </el-select>
      </el-form-item>

      <el-form-item label="目标目录">
        <el-select
          v-model="form.targetDir"
          class="w-full"
          :loading="loadingDirs"
          data-test="kb-move-target-dir"
        >
          <el-option
            v-for="opt in targetDirOptions"
            :key="opt.value"
            :label="opt.label"
            :value="opt.value"
          />
        </el-select>
      </el-form-item>

      <el-form-item label="目标名称" prop="newName">
        <el-input
          v-model="form.newName"
          class="entity-mono-input"
          data-test="kb-move-new-name"
        />
      </el-form-item>
    </el-form>
  </EntityFormDialog>
</template>
