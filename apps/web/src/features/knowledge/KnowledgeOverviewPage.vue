<script setup lang="ts">
// KnowledgeOverviewPage: Type 01 full-width knowledge base console.
// Provides a 4-metric clickable bar (all bases, inbox backlog, total docs, custom bases),
// filter toolbar, full-width base table with inline open/edit/delete actions,
// and workspace root path summary in the footer.
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  FolderOpened,
  MagicStick,
  MessageBox,
  Notebook,
  Plus,
  Refresh,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { describeApiError } from '../../api/client'
import type { KnowledgeBase } from '../../api/knowledge'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import ListToolbar from '../../shared/components/ListToolbar.vue'
import { formatListTime } from '../../shared/format'
import { useKnowledgeStore } from '../../stores/knowledge'
import KnowledgeBaseDialog from './KnowledgeBaseDialog.vue'

type KindFilter = 'all' | 'inbox' | 'custom'

const router = useRouter()
const store = useKnowledgeStore()

const kindFilter = ref<KindFilter>('all')
const keywordDraft = ref('')
const keywordApplied = ref('')
const currentPage = ref(1)
const pageSize = ref(20)

const dialogOpen = ref(false)
const editingBase = ref<KnowledgeBase | null>(null)

const totalBasesCount = computed(() => store.bases.length)
const inboxBase = computed(() => store.bases.find((b) => b.isInbox) ?? null)
const inboxDocCount = computed(() => inboxBase.value?.docCount ?? 0)
const customBasesCount = computed(() => store.bases.filter((b) => !b.isInbox).length)
const totalDocsCount = computed(() => store.bases.reduce((sum, b) => sum + (b.docCount || 0), 0))

const hasActiveFilter = computed(
  () => kindFilter.value !== 'all' || keywordApplied.value.trim().length > 0,
)

const filteredBases = computed(() => {
  const kw = keywordApplied.value.trim().toLowerCase()
  return store.bases.filter((kb) => {
    if (kindFilter.value === 'inbox' && !kb.isInbox) return false
    if (kindFilter.value === 'custom' && kb.isInbox) return false
    if (!kw) return true
    return (
      kb.name.toLowerCase().includes(kw) ||
      kb.slug.toLowerCase().includes(kw) ||
      (kb.description || '').toLowerCase().includes(kw)
    )
  })
})

const pagedBases = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return filteredBases.value.slice(start, start + pageSize.value)
})

watch(
  [kindFilter, keywordApplied, pageSize],
  () => {
    currentPage.value = 1
  },
)

watch(
  () => filteredBases.value.length,
  (total) => {
    const maxPage = Math.max(1, Math.ceil(total / pageSize.value))
    if (currentPage.value > maxPage) {
      currentPage.value = maxPage
    }
  },
)

const emptyStateKind = computed<'loading' | 'filtered' | 'empty'>(() => {
  if (store.basesLoading && store.bases.length === 0) return 'loading'
  if (hasActiveFilter.value) return 'filtered'
  return 'empty'
})

function setKindFilter(val: KindFilter) {
  kindFilter.value = val
}

function applySearch() {
  keywordApplied.value = keywordDraft.value.trim()
}

function resetFilters() {
  kindFilter.value = 'all'
  keywordDraft.value = ''
  keywordApplied.value = ''
}

async function handleRefresh() {
  try {
    await store.loadBases()
    ElMessage.success('已刷新知识库列表')
  } catch (err) {
    ElMessage.error(describeApiError(err, '刷新知识库列表失败'))
  }
}

function openBase(slug: string) {
  void router.push({ name: 'knowledge-base', params: { kbSlug: slug } })
}

function openInbox() {
  openBase(inboxBase.value?.slug ?? 'inbox')
}

function openCreateDialog() {
  editingBase.value = null
  dialogOpen.value = true
}

function openEditDialog(base: KnowledgeBase) {
  editingBase.value = base
  dialogOpen.value = true
}

function onBaseSaved(base: KnowledgeBase) {
  if (!editingBase.value) {
    openBase(base.slug)
  }
}

async function handleDeleteBase(base: KnowledgeBase) {
  if (base.isInbox) return
  try {
    await ElMessageBox.confirm(
      `确定删除知识库「${base.name}」（<dataDir>/knowledge/${base.slug}/）及其下 ${base.docCount} 篇文档吗？此操作不可撤销。`,
      '删除知识库',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonType: 'danger',
        type: 'warning',
      },
    )
  } catch {
    return
  }

  try {
    await store.deleteBase(base.slug)
    ElMessage.success(`已删除知识库「${base.name}」`)
  } catch (err) {
    ElMessage.error(describeApiError(err, '删除知识库失败'))
  }
}

function asBase(row: unknown): KnowledgeBase {
  return row as KnowledgeBase
}
</script>

<template>
  <main class="kb-overview-page" data-test="knowledge-overview-page">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">知识库</h1>
          <el-tag type="success" title="变更自动同步至 <dataDir>/knowledge/AGENTS.md">AGENTS.md 已同步</el-tag>
        </div>
        <p class="page-subtitle">集中管理 Markdown 知识库与收集箱，支持跨库归档与 AI 整理助手</p>
      </div>

      <div class="page-header-actions">
        <el-button
          :icon="Refresh"
          :loading="store.basesLoading"
          data-test="kb-refresh-btn"
          @click="handleRefresh"
        >
          刷新
        </el-button>
        <el-button
          :type="store.aiDrawerOpen ? 'primary' : 'default'"
          :icon="MagicStick"
          data-test="kb-toggle-ai-btn"
          @click="store.toggleAiDrawer()"
        >
          {{ store.aiDrawerOpen ? '收起 AI 整理' : 'AI 整理助手' }}
        </el-button>
        <el-button
          type="primary"
          :icon="Plus"
          data-test="kb-create-btn"
          @click="openCreateDialog"
        >
          新建知识库
        </el-button>
      </div>
    </header>

    <div class="page-list-body">
      <!-- 4-metric clickable overview bar (Data Terminal rules) -->
      <section class="kb-stat-bar" aria-label="知识库统计概览">
        <button
          type="button"
          class="stat-cell"
          :class="{ 'is-active': kindFilter === 'all' }"
          data-test="kb-stat-all"
          @click="setKindFilter('all')"
        >
          <span class="stat-label">全部知识库</span>
          <span class="stat-value font-mono tabular-nums">{{ totalBasesCount }}</span>
        </button>
        <button
          type="button"
          class="stat-cell"
          :class="{ 'is-active': kindFilter === 'inbox', 'is-warning': inboxDocCount > 0 }"
          data-test="kb-stat-inbox"
          @click="setKindFilter('inbox')"
        >
          <span class="stat-label">收集箱待整理</span>
          <span class="stat-value font-mono tabular-nums">{{ inboxDocCount }}</span>
        </button>
        <button
          type="button"
          class="stat-cell"
          :class="{ 'is-active': kindFilter === 'custom' }"
          data-test="kb-stat-custom"
          @click="setKindFilter('custom')"
        >
          <span class="stat-label">自定义知识库</span>
          <span class="stat-value font-mono tabular-nums">{{ customBasesCount }}</span>
        </button>
        <button
          type="button"
          class="stat-cell stat-cell--static"
          data-test="kb-stat-docs"
          @click="openInbox"
        >
          <span class="stat-label">Markdown 文档总数</span>
          <span class="stat-value font-mono tabular-nums">{{ totalDocsCount }}</span>
        </button>
      </section>

      <!-- Three-band L1 table card -->
      <section class="surface-card surface-card--flush kb-table-card">
        <div class="list-band-toolbar">
          <ListToolbar
            v-model:keyword="keywordDraft"
            placeholder="名称 / slug / 简介"
            hint="按知识库名称、目录标识或收录范围检索"
            @search="applySearch"
            @reset="resetFilters"
          >
            <template #actions>
              <el-segmented
                v-model="kindFilter"
                :options="[
                  { label: `全部 (${totalBasesCount})`, value: 'all' },
                  { label: '收集箱', value: 'inbox' },
                  { label: `自定义 (${customBasesCount})`, value: 'custom' },
                ]"
                data-test="kb-kind-filter"
              />
              <el-button
                :icon="MessageBox"
                data-test="kb-open-inbox-btn"
                @click="openInbox"
              >
                打开收集箱
              </el-button>
            </template>
          </ListToolbar>
        </div>

        <div class="list-band-table">
          <el-table
            :data="pagedBases"
            height="100%"
            class="kb-el-table"
            row-key="slug"
            data-test="kb-overview-table"
            @row-click="(row: unknown) => openBase(asBase(row).slug)"
          >
            <template #empty>
              <ListEmptyState
                :state="emptyStateKind"
                :icon="Notebook"
                :title="
                  emptyStateKind === 'filtered'
                    ? '没有匹配的知识库'
                    : '暂无知识库'
                "
                :hint="
                  emptyStateKind === 'filtered'
                    ? '请调整筛选条件或重置搜索关键词'
                    : '点击右上角「新建知识库」创建第一个文档空间'
                "
                @reset="resetFilters"
              >
                <el-button
                  v-if="emptyStateKind === 'empty'"
                  type="primary"
                  size="small"
                  @click="openCreateDialog"
                >
                  新建知识库
                </el-button>
              </ListEmptyState>
            </template>

            <el-table-column label="知识库名称" min-width="260" show-overflow-tooltip>
              <template #default="{ row }">
                <div class="cell-name" :data-test="`kb-row-${asBase(row).slug}`">
                  <el-icon class="cell-name-icon">
                    <MessageBox v-if="asBase(row).isInbox" />
                    <FolderOpened v-else />
                  </el-icon>
                  <div class="cell-name-stack">
                    <div class="cell-name-row">
                      <button
                        type="button"
                        class="cell-name-link"
                        @click.stop="openBase(asBase(row).slug)"
                      >
                        {{ asBase(row).name }}
                      </button>
                      <el-tag v-if="asBase(row).isInbox" type="warning">GTD 收集箱</el-tag>
                    </div>
                    <span class="cell-slug font-mono">{{ asBase(row).slug }}</span>
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="收录范围与简介" min-width="240" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="cell-desc">
                  {{ asBase(row).description || '暂未填写收录范围说明' }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="文档数" width="110" align="right">
              <template #default="{ row }">
                <el-tag
                  class="font-mono tabular-nums"
                  :type="asBase(row).isInbox && asBase(row).docCount > 0 ? 'warning' : 'info'"
                >
                  {{ asBase(row).docCount }} 篇
                </el-tag>
              </template>
            </el-table-column>

            <el-table-column label="最近更新" width="150">
              <template #default="{ row }">
                <span class="font-mono tabular-nums cell-muted">
                  {{ formatListTime(asBase(row).updatedAt) }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="136" align="right" fixed="right">
              <template #default="{ row }">
                <div class="cell-actions" @click.stop>
                  <el-button
                    link
                    size="small"
                    type="primary"
                    :data-test="`kb-open-${asBase(row).slug}`"
                    @click="openBase(asBase(row).slug)"
                  >
                    打开
                  </el-button>
                  <el-button
                    v-if="!asBase(row).isInbox"
                    link
                    size="small"
                    :data-test="`kb-edit-${asBase(row).slug}`"
                    @click="openEditDialog(asBase(row))"
                  >
                    编辑
                  </el-button>
                  <el-button
                    v-if="!asBase(row).isInbox"
                    link
                    size="small"
                    type="danger"
                    :data-test="`kb-delete-${asBase(row).slug}`"
                    @click="handleDeleteBase(asBase(row))"
                  >
                    删除
                  </el-button>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <footer class="list-band-footer kb-table-footer">
          <span
            class="kb-root-hint font-mono"
            :title="store.workspace?.rootPath || '<dataDir>/knowledge/'"
          >
            工作区：{{ store.workspace?.rootPath || '<dataDir>/knowledge/' }}
          </span>
          <el-pagination
            v-model:current-page="currentPage"
            v-model:page-size="pageSize"
            size="small"
            background
            layout="total, sizes, prev, pager, next"
            :page-sizes="[10, 20, 50]"
            :total="filteredBases.length"
          />
        </footer>
      </section>
    </div>

    <KnowledgeBaseDialog
      v-if="dialogOpen"
      :editing-base="editingBase"
      @close="dialogOpen = false"
      @saved="onBaseSaved"
    />
  </main>
</template>

<style scoped>
.kb-overview-page {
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

.kb-stat-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  flex: none;
  margin-bottom: 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.stat-cell {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 16px;
  border: none;
  border-right: 1px solid var(--color-border);
  border-bottom: 2px solid transparent;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease-out, border-color 0.12s ease-out;
}

.stat-cell:last-child {
  border-right: none;
}

.stat-cell:hover {
  background: var(--color-surface-muted);
}

.stat-cell.is-active {
  background: var(--color-surface-muted);
  border-bottom-color: var(--color-accent);
}

.stat-label {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.stat-value {
  font-size: var(--text-size-20);
  font-weight: 600;
  line-height: 1.1;
  color: var(--color-text);
}

.stat-cell.is-warning .stat-value {
  color: var(--color-warning);
}

.kb-table-card {
  flex: 1 1 auto;
  min-height: 0;
}

.cell-name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.cell-name-stack {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  line-height: 1.3;
}

.cell-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cell-slug {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cell-name-icon {
  flex-shrink: 0;
  color: var(--color-text-muted);
}

.cell-name-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 0.12s ease-out;
}

.cell-name-link:hover {
  color: var(--color-accent);
}

.cell-desc {
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
}

.cell-muted {
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
}

.cell-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}

.kb-table-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.kb-root-hint {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

@media (max-width: 960px) {
  .kb-stat-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
