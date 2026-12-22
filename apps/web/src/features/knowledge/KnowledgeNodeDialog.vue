<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { describeApiError } from '../../api/client'
import type { KnowledgeTreeNode } from '../../api/knowledge'
import { useKnowledgeStore } from '../../stores/knowledge'

export type NodeDialogContext =
  | { mode: 'new-doc'; parentDir: string }
  | { mode: 'new-folder'; parentDir: string }
  | { mode: 'rename'; node: KnowledgeTreeNode }

const props = defineProps<{
  kbSlug: string
  context: NodeDialogContext
}>()

const emit = defineEmits<{
  close: []
}>()

const store = useKnowledgeStore()
const formRef = ref<FormInstance>()
const saving = ref(false)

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

const folderOptions = computed(() => {
  const dirs = collectFolders(store.trees[props.kbSlug] ?? [])
  return [{ value: '', label: '/（根目录）' }, ...dirs.map((d) => ({ value: d, label: `/${d}` }))]
})

const isRename = computed(() => props.context.mode === 'rename')
const isFolder = computed(() =>
  props.context.mode === 'new-folder' ||
  (props.context.mode === 'rename' && props.context.node.type === 'folder'),
)

const dialogTitle = computed(() => {
  if (props.context.mode === 'rename') {
    return props.context.node.type === 'folder' ? '重命名文件夹' : '重命名文档'
  }
  return props.context.mode === 'new-folder' ? '新建文件夹' : '新建 Markdown 文档'
})

const form = reactive({
  parentDir: props.context.mode === 'rename' ? '' : props.context.parentDir,
  name: props.context.mode === 'rename' ? props.context.node.name : '',
})

const rules: FormRules = {
  name: [
    {
      validator: (_rule, value, callback) => {
        const v = String(value ?? '').trim()
        if (!v) {
          callback(new Error('请输入名称'))
          return
        }
        if (v === '.' || v === '..' || v.startsWith('.') || /[/\\]/.test(v)) {
          callback(new Error('名称不能包含路径分隔符或以点号开头'))
          return
        }
        if (!isFolder.value) {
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

function normalizeTargetName(raw: string): string {
  const trimmed = raw.trim()
  if (isFolder.value) return trimmed
  return /\.md$/i.test(trimmed) ? trimmed : `${trimmed}.md`
}

async function handleSave() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid || saving.value) return
  saving.value = true
  try {
    const finalName = normalizeTargetName(form.name)
    if (props.context.mode === 'rename') {
      await store.renameNode({
        kbSlug: props.kbSlug,
        oldPath: props.context.node.path,
        newName: finalName,
      })
      ElMessage.success(`已重命名为 ${finalName}`)
    } else if (props.context.mode === 'new-folder') {
      const targetPath = form.parentDir ? `${form.parentDir}/${finalName}` : finalName
      await store.createDir(props.kbSlug, targetPath)
      ElMessage.success(`已创建文件夹 ${finalName}`)
    } else {
      const targetPath = form.parentDir ? `${form.parentDir}/${finalName}` : finalName
      await store.createDoc(props.kbSlug, targetPath)
      ElMessage.success(`已创建文档 ${finalName}`)
    }
    emit('close')
  } catch (err) {
    ElMessage.error(describeApiError(err, '操作失败'))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="dialogTitle"
    :width="480"
    :saving="saving"
    save-test="kb-node-save-btn"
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
      <el-form-item v-if="!isRename" label="所在目录">
        <el-select v-model="form.parentDir" class="w-full" data-test="kb-node-parent-select">
          <el-option
            v-for="opt in folderOptions"
            :key="opt.value"
            :label="opt.label"
            :value="opt.value"
          />
        </el-select>
      </el-form-item>

      <el-form-item :label="isFolder ? '文件夹名称' : '文档名称'" prop="name">
        <el-input
          v-model="form.name"
          :class="{ 'entity-mono-input': !isFolder }"
          :placeholder="isFolder ? '例如：backend' : '例如：architecture-notes.md'"
          data-test="kb-node-name-input"
        />
        <p class="entity-field-hint">
          {{ isFolder ? '输入单个目录名称，不可包含斜杠。' : '仅支持 .md 格式，未填写扩展名时将自动补全 .md。' }}
        </p>
      </el-form-item>
    </el-form>
  </EntityFormDialog>
</template>
