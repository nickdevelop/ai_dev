<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowLeft,
  Delete,
  DocumentAdd,
  Expand,
  Fold,
  FolderAdd,
  MagicStick,
  Refresh,
} from '@element-plus/icons-vue'
import { describeApiError } from '../../../api/client'
import type { SkillTreeNode } from '../../../api/skills'
import { useSkillsStore } from '../../../stores/skills'
import MarkdownPreview from '../../../shared/components/MarkdownPreview.vue'
import CodeView from '../../files/CodeView.vue'
import SkillTreeNodeItem from './SkillTreeNodeItem.vue'

const props = defineProps<{
  skillId: string
}>()

const emit = defineEmits<{
  back: []
}>()

const store = useSkillsStore()

const treeCollapsed = ref(false)
const toggling = ref(false)
const viewMode = ref<'source' | 'preview'>('source')
const codeViewRef = ref<InstanceType<typeof CodeView> | null>(null)

const viewModeOptions = [
  { label: '源码', value: 'source' },
  { label: '预览', value: 'preview' },
]

const skill = computed(() => store.activeSkill)
const isDirSkill = computed(() => skill.value?.kind === 'directory')
const activeFile = computed(() => store.activeFile)
const isMarkdownFile = computed(() => {
  const path = activeFile.value?.path?.toLowerCase() ?? ''
  return path.endsWith('.md') || path.endsWith('.markdown')
})

function stripFrontmatter(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) return raw
  const rest = normalized.slice(4)
  const endIdx = rest.indexOf('\n---\n')
  if (endIdx >= 0) {
    return rest.slice(endIdx + 5).replace(/^\n+/, '')
  }
  if (rest.endsWith('\n---')) {
    return ''
  }
  return raw
}

const previewBody = computed(() => stripFrontmatter(store.editorContent))

watch(
  () => activeFile.value?.path,
  () => {
    if (!isMarkdownFile.value) {
      viewMode.value = 'source'
    }
  },
)

async function loadWorkspace(id: string) {
  try {
    await store.openSkill(id)
  } catch (err) {
    ElMessage.error(describeApiError(err, '加载技能失败'))
    emit('back')
  }
}

watch(
  () => props.skillId,
  (id) => {
    if (id) void loadWorkspace(id)
  },
  { immediate: true },
)

async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!store.isDirty) return true
  try {
    await ElMessageBox.confirm(
      `文件「${store.activeFile?.name ?? ''}」有未保存的修改，继续操作将丢失这些更改，确定继续吗？`,
      '放弃未保存修改',
      {
        confirmButtonText: '放弃并继续',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
    return true
  } catch {
    return false
  }
}

async function onBack() {
  if (!(await confirmDiscardIfDirty())) return
  store.clearActive()
  emit('back')
}

async function onSelectNode(node: SkillTreeNode) {
  if (node.type !== 'file') return
  if (store.activeFile?.path === node.path) return
  if (!(await confirmDiscardIfDirty())) return
  try {
    await store.openFile(props.skillId, node.path)
  } catch (err) {
    ElMessage.error(describeApiError(err, '读取文件失败'))
  }
}

async function onSave(contentOverride?: string) {
  if (!store.activeFile || !store.activeFile.isText) return
  const payload =
    contentOverride !== undefined
      ? contentOverride
      : viewMode.value === 'source' && codeViewRef.value
        ? codeViewRef.value.getDraftContent()
        : store.editorContent
  if (payload === store.activeFile.content) return
  try {
    await store.saveCurrentFile(payload)
    ElMessage.success('已保存')
  } catch (err) {
    ElMessage.error(describeApiError(err, '保存文件失败'))
  }
}

function onKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    void onSave()
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})

async function onCreateFile(parentDir = '') {
  try {
    const { value } = await ElMessageBox.prompt(
      parentDir ? `在「${parentDir}/」下新建文件` : '在技能根目录新建文件',
      '新建文件',
      {
        inputPlaceholder: '例如：references/guide.md 或 scripts/run.sh',
        confirmButtonText: '创建',
        cancelButtonText: '取消',
      },
    )
    const clean = value.trim().replace(/^\/+/, '')
    if (!clean) return
    const targetPath = parentDir ? `${parentDir}/${clean}` : clean
    await store.createFile(props.skillId, targetPath, '')
    ElMessage.success(`已创建 ${targetPath}`)
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(describeApiError(err, '创建文件失败'))
  }
}

async function onCreateDir(parentDir = '') {
  try {
    const { value } = await ElMessageBox.prompt(
      parentDir ? `在「${parentDir}/」下新建目录` : '在技能根目录新建目录',
      '新建目录',
      {
        inputPlaceholder: '例如：scripts',
        confirmButtonText: '创建',
        cancelButtonText: '取消',
      },
    )
    const clean = value.trim().replace(/^\/+|\/+$/g, '')
    if (!clean) return
    const targetPath = parentDir ? `${parentDir}/${clean}` : clean
    await store.createDir(props.skillId, targetPath)
    ElMessage.success(`已创建目录 ${targetPath}`)
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(describeApiError(err, '创建目录失败'))
  }
}

async function onRenameNode(node: SkillTreeNode) {
  try {
    const { value } = await ElMessageBox.prompt('请输入新名称', `重命名 ${node.name}`, {
      inputValue: node.name,
      confirmButtonText: '重命名',
      cancelButtonText: '取消',
    })
    const next = value.trim()
    if (!next || next === node.name) return
    await store.renameNode(props.skillId, node.path, next)
    ElMessage.success('已重命名')
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(describeApiError(err, '重命名失败'))
  }
}

async function onRemoveNode(node: SkillTreeNode) {
  try {
    await ElMessageBox.confirm(
      `确定删除${node.type === 'folder' ? '目录' : '文件'}「${node.path}」吗？此操作不可撤销。`,
      '确认删除',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
    await store.deleteNode(props.skillId, node.path)
    ElMessage.success('已删除')
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(describeApiError(err, '删除失败'))
  }
}

async function onToggleSkill() {
  if (!skill.value) return
  toggling.value = true
  try {
    const nextEnabled = !skill.value.enabled
    await store.toggleSkill(skill.value.id, nextEnabled)
    ElMessage.success(nextEnabled ? '已启用技能' : '已停用并移至 ~/.agents/skills-disabled/')
  } catch (err) {
    ElMessage.error(describeApiError(err, '切换状态失败'))
  } finally {
    toggling.value = false
  }
}

async function onDeleteSkill() {
  if (!skill.value) return
  const target = skill.value
  const msg = target.isSymlink
    ? `该技能为软链接（${target.directory}）。删除将仅移除该软链接，不会删除源目录内容。确定继续吗？`
    : `确定永久删除技能「${target.name}」（${target.directory}）吗？此操作不可撤销。`
  try {
    await ElMessageBox.confirm(msg, '删除技能', {
      confirmButtonText: target.isSymlink ? '移除软链接' : '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    await store.deleteSkill(target.id)
    ElMessage.success(target.isSymlink ? '已移除软链接' : '技能已删除')
    emit('back')
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(describeApiError(err, '删除技能失败'))
  }
}

function onOpenSkillAssistant() {
  if (!skill.value) return
  const s = skill.value
  const prompt = [
    `请帮我修改本机用户级技能「${s.name}」。`,
    `- 技能目录：\`${s.absPath}\`（展示路径：\`${s.directory}\`）`,
    `- 入口文件：\`${s.entryFile}\``,
    '',
    '请先读取该技能目录中的相关文件，再根据我的要求进行修改：',
    '',
  ].join('\n')
  store.openAssistantWithDraft(prompt)
}

function formatSize(bytes?: number): string {
  if (!bytes) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
</script>

<template>
  <section class="skill-workspace surface-card surface-card--flush" data-test="skill-workspace">
    <header class="skill-ws-header">
      <div class="skill-ws-header-left">
        <el-button link :icon="ArrowLeft" data-test="skill-back-btn" @click="onBack">
          技能列表
        </el-button>
        <span class="skill-ws-sep">/</span>
        <h2 class="skill-ws-title">{{ skill?.name ?? skillId }}</h2>
        <el-tag
          v-if="skill"
          :type="skill.enabled ? 'success' : 'info'"
          effect="light"
          disable-transitions
        >
          {{ skill.enabled ? '已启用' : '已停用' }}
        </el-tag>
        <el-tag v-if="skill?.isSymlink" type="warning" effect="plain" disable-transitions>
          软链接
        </el-tag>
        <span v-if="skill" class="skill-ws-dir font-mono" :title="skill.absPath">
          {{ skill.directory }}
        </span>
      </div>

      <div class="skill-ws-header-actions">
        <el-button
          size="small"
          :icon="treeCollapsed ? Expand : Fold"
          @click="treeCollapsed = !treeCollapsed"
        >
          {{ treeCollapsed ? '展开目录' : '收起目录' }}
        </el-button>
        <el-button
          size="small"
          type="primary"
          plain
          :icon="MagicStick"
          data-test="skill-ai-session-btn"
          @click="onOpenSkillAssistant"
        >
          AI 技能助手
        </el-button>
        <el-button
          v-if="skill"
          size="small"
          :loading="toggling"
          data-test="skill-toggle-btn"
          @click="onToggleSkill"
        >
          {{ skill.enabled ? '停用' : '启用' }}
        </el-button>
        <el-button
          size="small"
          type="danger"
          plain
          :icon="Delete"
          data-test="skill-delete-btn"
          @click="onDeleteSkill"
        >
          删除
        </el-button>
      </div>
    </header>

    <div class="skill-ws-body">
      <aside v-if="!treeCollapsed" class="skill-ws-tree" data-test="skill-tree-pane">
        <div class="skill-ws-tree-head">
          <span class="skill-ws-tree-title">目录文件</span>
          <div class="skill-ws-tree-tools">
            <el-button
              v-if="isDirSkill"
              link
              :icon="DocumentAdd"
              title="新建文件"
              @click="onCreateFile('')"
            />
            <el-button
              v-if="isDirSkill"
              link
              :icon="FolderAdd"
              title="新建目录"
              @click="onCreateDir('')"
            />
            <el-button
              link
              :icon="Refresh"
              title="刷新目录"
              :loading="store.treeLoading"
              @click="store.refreshTree(skillId)"
            />
          </div>
        </div>
        <div class="skill-ws-tree-list">
          <SkillTreeNodeItem
            v-for="node in store.treeNodes"
            :key="node.path"
            :node="node"
            :depth="0"
            :selected-path="activeFile?.path ?? ''"
            :can-mutate="isDirSkill"
            @select="onSelectNode"
            @create-file="onCreateFile"
            @create-dir="onCreateDir"
            @rename="onRenameNode"
            @remove="onRemoveNode"
          />
          <div v-if="!store.treeLoading && store.treeNodes.length === 0" class="skill-ws-tree-empty">
            目录为空
          </div>
        </div>
      </aside>

      <div class="skill-ws-editor" data-test="skill-editor-pane">
        <template v-if="activeFile">
          <div class="skill-ws-editor-head">
            <div class="skill-ws-file-meta">
              <span class="skill-ws-file-path font-mono">{{ activeFile.path }}</span>
              <span v-if="store.isDirty" class="skill-ws-dirty-dot" title="有未保存修改" />
              <span class="skill-ws-file-size font-mono">{{ formatSize(activeFile.size) }}</span>
            </div>
            <div class="skill-ws-editor-actions">
              <el-segmented
                v-if="isMarkdownFile && activeFile.isText && !activeFile.tooLarge"
                v-model="viewMode"
                size="small"
                :options="viewModeOptions"
                data-test="skill-view-mode"
              />
              <el-button
                v-if="activeFile.isText && !activeFile.tooLarge"
                size="small"
                type="primary"
                :disabled="!store.isDirty"
                :loading="store.fileSaving"
                data-test="skill-save-btn"
                @click="onSave()"
              >
                保存 (Ctrl+S)
              </el-button>
            </div>
          </div>

          <div v-if="store.fileLoading" class="skill-ws-placeholder">正在读取文件...</div>
          <div v-else-if="activeFile.tooLarge" class="skill-ws-placeholder">
            文件超过 1 MB（{{ formatSize(activeFile.size) }}），暂不支持在线编辑。
          </div>
          <div v-else-if="!activeFile.isText" class="skill-ws-placeholder">
            该文件为二进制文件，暂不支持在线编辑。
          </div>
          <div v-else class="skill-ws-editor-body">
            <MarkdownPreview
              v-if="isMarkdownFile && viewMode === 'preview'"
              :content="previewBody"
              :file-path="activeFile.path"
              class="skill-ws-preview"
              data-test="skill-markdown-preview"
            />
            <CodeView
              v-else
              ref="codeViewRef"
              :key="`${props.skillId}:${activeFile.path}`"
              :content="store.editorContent"
              :file-path="activeFile.path"
              :editable="true"
              :saving="store.fileSaving"
              :hide-floating-badges="true"
              @content-change="store.editorContent = $event"
              @save="onSave($event)"
            />
          </div>
        </template>
        <div v-else class="skill-ws-placeholder">
          从左侧目录树中选择一个文件开始查看或编辑
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.skill-workspace {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.skill-ws-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  flex-wrap: wrap;
}

.skill-ws-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.skill-ws-sep {
  color: var(--color-text-muted);
}

.skill-ws-title {
  margin: 0;
  font-size: var(--text-size-14);
  font-weight: 600;
  color: var(--color-text);
  white-space: nowrap;
}

.skill-ws-dir {
  color: var(--color-text-muted);
  font-size: var(--text-size-11);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-ws-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.skill-ws-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.skill-ws-tree {
  flex: none;
  width: 248px;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--color-border);
  background: var(--color-surface);
}

.skill-ws-tree-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 36px;
  padding: 0 10px;
  border-bottom: 1px solid var(--color-border);
}

.skill-ws-tree-title {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text-muted);
}

.skill-ws-tree-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}

.skill-ws-tree-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
}

.skill-ws-tree-empty {
  padding: 16px 8px;
  text-align: center;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.skill-ws-editor {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-bg);
}

.skill-ws-editor-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 36px;
  padding: 0 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
}

.skill-ws-file-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.skill-ws-file-path {
  font-size: var(--text-size-12);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-ws-dirty-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-accent);
  flex: none;
}

.skill-ws-file-size {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  flex: none;
}

.skill-ws-editor-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.skill-ws-editor-body {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.skill-ws-preview {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px;
}

.skill-ws-placeholder {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--color-text-muted);
  font-size: var(--text-size-13);
}
</style>
