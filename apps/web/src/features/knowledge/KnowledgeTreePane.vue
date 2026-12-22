<script setup lang="ts">
import { computed } from 'vue'
import {
  ArrowRight,
  Delete,
  Document,
  DocumentAdd,
  Edit,
  Folder,
  FolderAdd,
  FolderOpened,
  Plus,
  Search,
  Sort,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import { describeApiError } from '../../api/client'
import type { KnowledgeTreeNode } from '../../api/knowledge'
import { useKnowledgeStore } from '../../stores/knowledge'

const emit = defineEmits<{
  'new-doc': [parentDir: string]
  'new-folder': [parentDir: string]
  'rename-node': [node: KnowledgeTreeNode]
}>()

const store = useKnowledgeStore()

interface FlatTreeRow {
  node: KnowledgeTreeNode
  depth: number
  expanded: boolean
}

function filterTree(nodes: KnowledgeTreeNode[], kw: string): KnowledgeTreeNode[] {
  if (!kw) return nodes
  const out: KnowledgeTreeNode[] = []
  for (const n of nodes) {
    if (n.type === 'file') {
      if (n.name.toLowerCase().includes(kw)) out.push(n)
    } else if (n.children) {
      const sub = filterTree(n.children, kw)
      if (sub.length > 0 || n.name.toLowerCase().includes(kw)) {
        out.push({ ...n, children: sub })
      }
    }
  }
  return out
}

const visibleRows = computed<FlatTreeRow[]>(() => {
  const kw = store.treeFilter.trim().toLowerCase()
  const filtered = filterTree(store.activeTree, kw)
  const rows: FlatTreeRow[] = []

  function walk(nodes: KnowledgeTreeNode[], depth: number) {
    for (const node of nodes) {
      if (node.type === 'folder') {
        const expanded = kw ? true : Boolean(store.expandedFolders[`${store.activeKbSlug}:${node.path}`])
        rows.push({ node, depth, expanded })
        if (expanded && node.children?.length) {
          walk(node.children, depth + 1)
        }
      } else {
        rows.push({ node, depth, expanded: false })
      }
    }
  }

  walk(filtered, 0)
  return rows
})

const docCount = computed(() => store.activeBase?.docCount ?? 0)

async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!store.isDirty) return true
  try {
    await ElMessageBox.confirm(
      `文档「${store.activeDoc?.name ?? ''}」有未保存的修改，切换文档将丢失这些更改，确定继续吗？`,
      '放弃未保存修改',
      {
        confirmButtonText: '放弃并切换',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
    return true
  } catch {
    return false
  }
}

async function onRowClick(row: FlatTreeRow) {
  if (row.node.type === 'folder') {
    store.toggleFolder(store.activeKbSlug, row.node.path)
    return
  }
  if (store.activeDocPath === row.node.path) return
  const ok = await confirmDiscardIfDirty()
  if (!ok) return
  try {
    await store.openDoc(store.activeKbSlug, row.node.path)
  } catch (err) {
    ElMessage.error(describeApiError(err, '读取文档失败'))
  }
}

async function onDeleteNode(node: KnowledgeTreeNode) {
  const label = node.type === 'folder' ? `文件夹「${node.name}」及其内部文档` : `文档「${node.name}」`
  try {
    await ElMessageBox.confirm(`确定删除 ${label} 吗？此操作不可撤销。`, '确认删除', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      confirmButtonType: 'danger',
      type: 'warning',
    })
  } catch {
    return
  }

  try {
    await store.deleteNode(store.activeKbSlug, node.path)
    ElMessage.success(`已删除 ${node.name}`)
  } catch (err) {
    ElMessage.error(describeApiError(err, '删除失败'))
  }
}
</script>

<template>
  <section class="tree-pane" aria-label="知识库文档树" data-test="knowledge-tree-pane">
    <div class="pane-head">
      <div class="pane-head-title">
        <span>知识目录</span>
        <el-tag type="info">{{ docCount }} 篇</el-tag>
      </div>
      <div class="pane-head-actions">
        <el-button
          link
          size="small"
          :icon="DocumentAdd"
          title="新建 Markdown 文档"
          data-test="tree-new-doc-btn"
          @click="emit('new-doc', '')"
        />
        <el-button
          link
          size="small"
          :icon="FolderAdd"
          title="新建文件夹"
          data-test="tree-new-dir-btn"
          @click="emit('new-folder', '')"
        />
        <el-button
          link
          size="small"
          :icon="Sort"
          title="展开/收起全部目录"
          @click="store.toggleAllFolders(store.activeKbSlug)"
        />
      </div>
    </div>

    <div class="tree-filter-bar">
      <el-input
        v-model="store.treeFilter"
        size="small"
        :prefix-icon="Search"
        clearable
        placeholder="按文件名过滤 .md..."
        data-test="tree-filter-input"
      />
    </div>

    <div class="tree-scroll">
      <ListEmptyState
        v-if="store.treeLoading && visibleRows.length === 0"
        state="loading"
        title="正在加载知识目录..."
        :dense="true"
        :rows="5"
      />
      <ListEmptyState
        v-else-if="visibleRows.length === 0 && store.treeFilter.trim()"
        state="filtered"
        :icon="Document"
        title="没有匹配的 Markdown 文档"
        hint="请尝试其他文件名关键词或重置过滤"
        @reset="store.treeFilter = ''"
      />
      <ListEmptyState
        v-else-if="visibleRows.length === 0"
        state="empty"
        :icon="Document"
        title="当前知识库暂无文档"
        hint="可新建 Markdown 文档，或在右侧唤起 AI 整理归档"
      >
        <el-button size="small" type="primary" @click="emit('new-doc', '')">新建第一篇文档</el-button>
      </ListEmptyState>

      <div
        v-for="row in visibleRows"
        v-else
        :key="`${row.node.type}:${row.node.path}`"
        class="tree-node"
        :class="{ active: row.node.type === 'file' && store.activeDocPath === row.node.path }"
        :style="{ paddingLeft: `${8 + row.depth * 14 + (row.node.type === 'file' ? 14 : 0)}px` }"
        :data-test="`tree-node-${row.node.path}`"
        @click="onRowClick(row)"
      >
        <span
          v-if="row.node.type === 'folder'"
          class="tree-chevron"
          :class="{ expanded: row.expanded }"
        >
          <el-icon><ArrowRight /></el-icon>
        </span>

        <el-icon class="tree-icon">
          <FolderOpened v-if="row.node.type === 'folder' && row.expanded" />
          <Folder v-else-if="row.node.type === 'folder'" />
          <Document v-else />
        </el-icon>

        <span class="tree-label" :title="row.node.name">{{ row.node.name }}</span>

        <div v-if="row.node.type === 'folder'" class="tree-actions" @click.stop>
          <el-button
            link
            size="small"
            :icon="Plus"
            title="在此新建文档"
            @click="emit('new-doc', row.node.path)"
          />
          <el-button
            link
            size="small"
            :icon="Edit"
            title="重命名"
            @click="emit('rename-node', row.node)"
          />
          <el-button
            link
            size="small"
            type="danger"
            :icon="Delete"
            title="删除"
            @click="onDeleteNode(row.node)"
          />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tree-pane {
  width: 248px;
  flex-shrink: 0;
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--color-surface);
}

.pane-head {
  height: 36px;
  padding: 0 10px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-shrink: 0;
}

.pane-head-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-size-11);
  font-weight: 600;
  color: var(--color-text-muted);
  min-width: 0;
}

.pane-head-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.tree-filter-bar {
  padding: 6px 8px;
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
}

.tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 4px;
}

.tree-node {
  position: relative;
  display: flex;
  align-items: center;
  height: 28px;
  padding-right: 6px;
  border-radius: var(--radius);
  cursor: pointer;
  user-select: none;
  gap: 4px;
  transition: background-color 0.12s ease-out;
}

.tree-node:hover {
  background: var(--color-surface-muted);
}

.tree-node.active {
  background: var(--color-accent-soft);
  color: var(--color-text);
  font-weight: 500;
}

.tree-node.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 4px;
  bottom: 4px;
  width: 2px;
  background: var(--color-accent);
}

.tree-chevron {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-muted);
  flex-shrink: 0;
  transition: transform 0.12s ease-out;
}

.tree-chevron.expanded {
  transform: rotate(90deg);
}

.tree-icon {
  flex-shrink: 0;
  color: var(--color-text-muted);
}

.tree-node.active .tree-icon {
  color: var(--color-accent);
}

.tree-label {
  flex: 1;
  min-width: 0;
  font-size: var(--text-size-12);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tree-actions {
  display: none;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  margin-left: auto;
  flex-shrink: 0;
}

.tree-node:hover .tree-actions {
  display: inline-flex;
}
</style>
