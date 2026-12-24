<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ChatLineSquare, Delete, Document, Edit } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { describeApiError } from '../../api/client'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import MarkdownPreview from '../../shared/components/MarkdownPreview.vue'
import CodeView from '../files/CodeView.vue'
import type { KnowledgeDocSuggestion, KnowledgeTreeNode } from '../../api/knowledge'
import { useKnowledgeStore } from '../../stores/knowledge'

const emit = defineEmits<{
  'move-doc': [node: KnowledgeTreeNode]
  'rename-doc': [node: KnowledgeTreeNode]
}>()

const router = useRouter()
const store = useKnowledgeStore()
const codeViewRef = ref<InstanceType<typeof CodeView> | null>(null)

const viewModeOptions = [
  { label: '预览', value: 'preview' },
  { label: '源码', value: 'source' },
]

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

const pathPrefix = computed(() => {
  if (!store.activeDoc) return `${store.activeKbSlug} /`
  const parts = store.activeDoc.path.split('/')
  parts.pop()
  return parts.length > 0 ? `${store.activeKbSlug} / ${parts.join(' / ')} /` : `${store.activeKbSlug} /`
})

const previewBody = computed(() => {
  if (!store.activeDoc) return ''
  return stripFrontmatter(store.draftContent)
})

async function saveDoc(contentOverride?: string) {
  if (!store.activeDoc) return
  try {
    const saved = await store.saveCurrentDoc(contentOverride)
    if (saved) {
      ElMessage.success(`已保存 ${saved.name}`)
    }
  } catch (err) {
    ElMessage.error(describeApiError(err, '保存文档失败'))
  }
}

function onSaveToolbarClick() {
  if (store.viewMode === 'source' && codeViewRef.value) {
    void saveDoc(codeViewRef.value.getDraftContent())
    return
  }
  void saveDoc()
}

function onMoveActiveDoc() {
  if (!store.activeDoc) return
  emit('move-doc', {
    type: 'file',
    name: store.activeDoc.name,
    path: store.activeDoc.path,
    updatedAt: store.activeDoc.updatedAt,
  })
}

function onRenameActiveDoc() {
  if (!store.activeDoc) return
  emit('rename-doc', {
    type: 'file',
    name: store.activeDoc.name,
    path: store.activeDoc.path,
    updatedAt: store.activeDoc.updatedAt,
  })
}

function onOpenMarkdownLink(rawHref: string) {
  if (!rawHref.startsWith('/knowledge/')) return
  const parsed = new URL(rawHref, window.location.origin)
  const parts = parsed.pathname.split('/').filter(Boolean)
  const targetSlug = parts[1] ? decodeURIComponent(parts[1]) : ''
  const targetDoc = parsed.searchParams.get('doc') ?? ''
  if (!targetSlug) return
  void router.push({
    name: 'knowledge-base',
    params: { kbSlug: targetSlug },
    ...(targetDoc ? { query: { doc: targetDoc } } : {}),
  })
}

function onOpenSuggestionInInbox(item: KnowledgeDocSuggestion) {
  void router.push({
    name: 'knowledge-base',
    params: { kbSlug: 'inbox' },
    query: { doc: item.inboxPath },
  })
}

function buildAcceptSuggestionPrompt(item: KnowledgeDocSuggestion): string {
  const lines = [
    `请根据以下修改建议核实并修改知识库文档 \`${item.targetKb}/${item.targetPath}\`：`,
    '',
    `- **建议标题**：${item.title}`,
    `- **建议来源文件**：\`inbox/${item.inboxPath}\``,
    '',
    '**修改建议内容**：',
    item.content.trim(),
    '',
    `完成对目标文档 \`${item.targetKb}/${item.targetPath}\` 的修改后，请删除收集箱中的修改建议文件 \`inbox/${item.inboxPath}\`。`,
  ]
  return lines.join('\n')
}

function onAcceptSuggestion(item: KnowledgeDocSuggestion) {
  store.openOrganizerWithPrompt(buildAcceptSuggestionPrompt(item))
}

async function onRejectSuggestion(item: KnowledgeDocSuggestion) {
  try {
    await ElMessageBox.confirm(
      `确定拒绝并删除修改建议「${item.title}」吗？对应的收集箱文件 inbox/${item.inboxPath} 将被删除。`,
      '拒绝修改建议',
      {
        confirmButtonText: '拒绝并删除',
        cancelButtonText: '取消',
        confirmButtonType: 'danger',
        type: 'warning',
      },
    )
  } catch {
    return
  }
  try {
    await store.rejectSuggestion(item.inboxPath)
    ElMessage.success('已拒绝并删除该修改建议')
  } catch (err) {
    ElMessage.error(describeApiError(err, '删除修改建议失败'))
  }
}

async function onDeleteActiveDoc() {
  if (!store.activeDoc) return
  const doc = store.activeDoc
  try {
    await ElMessageBox.confirm(`确定删除文档「${doc.name}」吗？此操作不可撤销。`, '确认删除', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      confirmButtonType: 'danger',
      type: 'warning',
    })
  } catch {
    return
  }
  try {
    await store.deleteNode(doc.kbSlug, doc.path)
    ElMessage.success(`已删除 ${doc.name}`)
  } catch (err) {
    ElMessage.error(describeApiError(err, '删除文档失败'))
  }
}
</script>

<template>
  <section class="doc-pane" aria-label="文档预览与编辑" data-test="knowledge-doc-pane">
    <div class="doc-toolbar">
      <div class="doc-breadcrumb">
        <span class="doc-prefix">{{ pathPrefix }}</span>
        <span class="doc-file">{{ store.activeDoc ? store.activeDoc.name : '未选择文档' }}</span>
        <span
          v-if="store.isDirty"
          class="status-dot-sm status-dot-sm--warning"
          title="有未保存的修改"
          data-test="doc-dirty-dot"
        />
      </div>

      <div class="doc-toolbar-right">
        <el-segmented
          v-model="store.viewMode"
          size="small"
          :options="viewModeOptions"
          data-test="doc-view-mode"
        />
        <el-button
          size="small"
          :icon="Edit"
          :disabled="!store.activeDoc"
          data-test="doc-rename-btn"
          @click="onRenameActiveDoc"
        >
          重命名
        </el-button>
        <el-button
          size="small"
          :disabled="!store.activeDoc"
          data-test="doc-move-btn"
          @click="onMoveActiveDoc"
        >
          归档
        </el-button>
        <el-button
          type="primary"
          size="small"
          :disabled="!store.isDirty"
          :loading="store.savingDoc"
          title="保存修改 (Ctrl+S)"
          data-test="doc-save-btn"
          @click="onSaveToolbarClick"
        >
          保存
        </el-button>
        <el-button
          link
          size="small"
          type="danger"
          :icon="Delete"
          :disabled="!store.activeDoc"
          title="删除当前文档"
          data-test="doc-delete-btn"
          @click="onDeleteActiveDoc"
        />
      </div>
    </div>

    <!-- L2 Frontmatter Metadata Strip -->
    <div v-if="store.activeDoc" class="doc-meta-strip" data-test="doc-meta-strip">
      <span class="doc-meta-item">
        <span class="doc-meta-label">来源:</span>
        {{ store.activeDoc.frontmatter.sourceSession || '手动创建' }}
      </span>
      <span class="doc-meta-item font-mono">
        <span class="doc-meta-label">更新:</span>
        {{ store.activeDoc.updatedAt }}
      </span>
      <span v-if="store.activeDoc.frontmatter.tags?.length" class="doc-meta-tags">
        <el-tag
          v-for="tag in store.activeDoc.frontmatter.tags"
          :key="tag"
          type="info"
        >
          {{ tag }}
        </el-tag>
      </span>
    </div>

    <div class="doc-body">
      <ListEmptyState
        v-if="store.docLoading"
        state="loading"
        title="正在读取文档..."
        :rows="6"
      />
      <ListEmptyState
        v-else-if="!store.activeDoc"
        state="empty"
        :icon="Document"
        title="未选择文档"
        hint="从左侧知识目录选择一篇 Markdown 文档，或新建文档开始编写"
      />
      <MarkdownPreview
        v-else-if="store.viewMode === 'preview'"
        :content="previewBody"
        :file-path="store.activeDoc.path"
        @open-file="onOpenMarkdownLink"
      />
      <CodeView
        v-else
        ref="codeViewRef"
        :key="`${store.activeDoc.kbSlug}:${store.activeDoc.path}`"
        :content="store.draftContent"
        :file-path="store.activeDoc.path"
        :editable="true"
        :saving="store.savingDoc"
        :save-error="store.saveError"
        :hide-floating-badges="true"
        @content-change="store.setDraftContent($event)"
        @save="saveDoc($event)"
      />
    </div>

    <aside
      v-if="store.activeDoc && store.activeSuggestions.length > 0"
      class="doc-suggestions-panel"
      aria-label="文档修改建议"
      data-test="doc-suggestions-panel"
    >
      <div class="suggestions-head">
        <div class="suggestions-title">
          <el-icon><ChatLineSquare /></el-icon>
          <span>修改建议</span>
          <el-tag type="warning" size="small">{{ store.activeSuggestions.length }}</el-tag>
        </div>
        <span class="suggestions-hint">接受后将在 AI 整理助手中预填修改指令，拒绝将删除收集箱中的对应建议</span>
      </div>

      <div class="suggestions-list">
        <article
          v-for="item in store.activeSuggestions"
          :key="item.inboxPath"
          class="suggestion-card"
          :data-test="`suggestion-card-${item.inboxPath}`"
        >
          <div class="suggestion-card-head">
            <div class="suggestion-meta">
              <span class="suggestion-item-title">{{ item.title }}</span>
              <span v-if="item.createdAt" class="suggestion-item-time font-mono">{{ item.createdAt }}</span>
              <span v-if="item.sourceSession" class="suggestion-item-source font-mono">来源: {{ item.sourceSession }}</span>
            </div>
            <div class="suggestion-actions">
              <el-button
                link
                size="small"
                @click="onOpenSuggestionInInbox(item)"
              >
                查看原文
              </el-button>
              <el-button
                size="small"
                type="danger"
                plain
                data-test="suggestion-reject-btn"
                @click="onRejectSuggestion(item)"
              >
                拒绝
              </el-button>
              <el-button
                size="small"
                type="primary"
                data-test="suggestion-accept-btn"
                @click="onAcceptSuggestion(item)"
              >
                接受
              </el-button>
            </div>
          </div>
          <p class="suggestion-body">{{ item.content }}</p>
        </article>
      </div>
    </aside>
  </section>
</template>

<style scoped>
.doc-pane {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--color-surface);
}

.doc-toolbar {
  height: 36px;
  padding: 0 12px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.doc-breadcrumb {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 90px;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.doc-prefix {
  flex-shrink: 0;
  opacity: 0.75;
}

.doc-file {
  color: var(--color-text);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.doc-toolbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.doc-meta-strip {
  padding: 6px 14px;
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.doc-meta-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.doc-meta-label {
  opacity: 0.8;
}

.doc-meta-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.doc-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.doc-suggestions-panel {
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  display: flex;
  flex-direction: column;
  max-height: 240px;
  flex-shrink: 0;
}

.suggestions-head {
  padding: 6px 14px;
  border-bottom: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.suggestions-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.suggestions-hint {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.suggestions-list {
  overflow-y: auto;
  padding: 8px 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.suggestion-card {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.suggestion-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.suggestion-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.suggestion-item-title {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.suggestion-item-time,
.suggestion-item-source {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.suggestion-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.suggestion-body {
  margin: 0;
  font-size: var(--text-size-12);
  line-height: 1.5;
  color: var(--color-text-muted);
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
