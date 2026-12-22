<script setup lang="ts">
// KnowledgeWorkspacePage: Spacious 2-column Markdown reading & editing workbench.
// Replaces the legacy 4-column squeeze by dropping the redundant inner knowledge-base
// sidebar in favor of a header switcher + back-to-overview navigation and a collapsible
// document tree pane.
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  ArrowLeft,
  Edit,
  Fold,
  Expand,
  MagicStick,
} from '@element-plus/icons-vue'
import { ElMessageBox } from 'element-plus'
import type { KnowledgeTreeNode } from '../../api/knowledge'
import { useKnowledgeStore } from '../../stores/knowledge'
import KnowledgeBaseDialog from './KnowledgeBaseDialog.vue'
import KnowledgeDocPane from './KnowledgeDocPane.vue'
import KnowledgeMoveDialog from './KnowledgeMoveDialog.vue'
import KnowledgeNodeDialog, { type NodeDialogContext } from './KnowledgeNodeDialog.vue'
import KnowledgeTreePane from './KnowledgeTreePane.vue'

const router = useRouter()
const store = useKnowledgeStore()

const treeCollapsed = ref(false)
const editBaseDialogOpen = ref(false)
const nodeDialogContext = ref<NodeDialogContext | null>(null)
const movingNode = ref<KnowledgeTreeNode | null>(null)

const activeBase = computed(() => store.activeBase)
const headerDesc = computed(() => {
  if (!activeBase.value) return 'Markdown 知识阅读与编辑工作台'
  return activeBase.value.description || `存储路径：<dataDir>/knowledge/${activeBase.value.slug}/`
})

async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!store.isDirty) return true
  try {
    await ElMessageBox.confirm(
      `文档「${store.activeDoc?.name ?? ''}」有未保存的修改，切换页面将丢失这些更改，确定继续吗？`,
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

async function goOverview() {
  const ok = await confirmDiscardIfDirty()
  if (!ok) return
  void router.push({ name: 'knowledge' })
}

async function onSwitchBase(nextSlug: string) {
  if (!nextSlug || nextSlug === store.activeKbSlug) return
  const ok = await confirmDiscardIfDirty()
  if (!ok) return
  void router.push({ name: 'knowledge-base', params: { kbSlug: nextSlug } })
}
</script>

<template>
  <main class="kb-workspace-page" data-test="knowledge-workspace-page">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row kb-workspace-title-row">
          <el-button
            link
            :icon="ArrowLeft"
            class="kb-back-btn"
            title="返回知识库总览"
            data-test="kb-back-overview-btn"
            @click="goOverview"
          >
            总览
          </el-button>
          <span class="kb-header-sep" aria-hidden="true">/</span>
          <h1 class="page-title" data-test="kb-active-title">
            {{ activeBase?.name ?? '收集箱' }}
          </h1>
          <el-tag class="font-mono" type="info" data-test="kb-active-slug">
            {{ activeBase?.slug ?? 'inbox' }}
          </el-tag>
          <el-tag v-if="activeBase?.isInbox" type="warning">默认 GTD 入口</el-tag>
        </div>
        <p class="page-subtitle">{{ headerDesc }}</p>
      </div>

      <div class="page-header-actions">
        <el-select
          :model-value="store.activeKbSlug"
          class="kb-switcher-select"
          placeholder="切换知识库"
          data-test="kb-header-switcher"
          @update:model-value="onSwitchBase"
        >
          <el-option
            v-for="kb in store.bases"
            :key="kb.slug"
            :label="`${kb.name} (${kb.docCount})`"
            :value="kb.slug"
          />
        </el-select>

        <el-button
          :icon="treeCollapsed ? Expand : Fold"
          :title="treeCollapsed ? '展开目录树' : '收起目录树'"
          data-test="kb-toggle-tree-btn"
          @click="treeCollapsed = !treeCollapsed"
        >
          {{ treeCollapsed ? '展开目录' : '收起目录' }}
        </el-button>

        <el-button
          v-if="activeBase && !activeBase.isInbox"
          :icon="Edit"
          data-test="kb-edit-active-btn"
          @click="editBaseDialogOpen = true"
        >
          编辑信息
        </el-button>

        <el-button
          :type="store.aiDrawerOpen ? 'primary' : 'default'"
          :icon="MagicStick"
          data-test="kb-toggle-ai-btn"
          @click="store.toggleAiDrawer()"
        >
          {{ store.aiDrawerOpen ? '收起 AI 整理' : 'AI 整理助手' }}
        </el-button>
      </div>
    </header>

    <div class="kb-workspace-body">
      <div class="kb-surface-split">
        <KnowledgeTreePane
          v-show="!treeCollapsed"
          @new-doc="nodeDialogContext = { mode: 'new-doc', parentDir: $event }"
          @new-folder="nodeDialogContext = { mode: 'new-folder', parentDir: $event }"
          @rename-node="nodeDialogContext = { mode: 'rename', node: $event }"
        />
        <KnowledgeDocPane
          @move-doc="movingNode = $event"
          @rename-doc="nodeDialogContext = { mode: 'rename', node: $event }"
        />
      </div>
    </div>

    <KnowledgeBaseDialog
      v-if="editBaseDialogOpen && activeBase"
      :editing-base="activeBase"
      @close="editBaseDialogOpen = false"
    />

    <KnowledgeNodeDialog
      v-if="nodeDialogContext"
      :kb-slug="store.activeKbSlug"
      :context="nodeDialogContext"
      @close="nodeDialogContext = null"
    />

    <KnowledgeMoveDialog
      v-if="movingNode"
      :source-kb-slug="store.activeKbSlug"
      :node="movingNode"
      @close="movingNode = null"
    />
  </main>
</template>

<style scoped>
.kb-workspace-page {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--color-bg);
}

.kb-workspace-title-row {
  flex-wrap: wrap;
}

.kb-back-btn {
  padding-left: 0;
  padding-right: 0;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.kb-back-btn:hover {
  color: var(--color-accent);
}

.kb-header-sep {
  color: var(--color-border-strong);
  font-size: var(--text-size-12);
  user-select: none;
}

.kb-switcher-select {
  width: 168px;
}

.kb-workspace-body {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  padding: 0;
  overflow: hidden;
  background: var(--color-surface);
}

.kb-surface-split {
  display: flex;
  flex-direction: row;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
</style>
