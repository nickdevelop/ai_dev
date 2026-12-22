<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Collection, Plus, Refresh, Setting } from '@element-plus/icons-vue'
import ListToolbar from '../../../shared/components/ListToolbar.vue'
import ListEmptyState from '../../../shared/components/ListEmptyState.vue'
import { formatListTime } from '../../../shared/format'
import { useMemoriesStore } from '../../../stores/memories'
import { useProjectsStore } from '../../../stores/projects'
import MemoryEditDialog from './MemoryEditDialog.vue'
import MemoryPolicyDialog from './MemoryPolicyDialog.vue'
import type { MemoryItem, MemoryScope } from '../../../api/memories'

const props = withDefaults(
  defineProps<{
    hideHeader?: boolean
  }>(),
  {
    hideHeader: false,
  },
)

const route = useRoute()
const router = useRouter()
const memoriesStore = useMemoriesStore()
const projectsStore = useProjectsStore()

const scopeFilter = ref<'all' | 'global' | 'project'>('all')
const projectFilter = ref<number>(0)
const categoryFilter = ref<string>('all')
const keywordDraft = ref('')
const appliedKeyword = ref('')
const page = ref(1)
const pageSize = ref(20)
const pageSizes = [10, 20, 50, 100]

const showEditDialog = ref(false)
const showPolicyDialog = ref(false)
const editingMemory = ref<MemoryItem | null>(null)

const scopeOptions = [
  { label: '全部作用域', value: 'all' },
  { label: '全局记忆', value: 'global' },
  { label: '项目记忆', value: 'project' },
]

const categoryOptions = [
  { label: '全部分类', value: 'all' },
  { label: '事实 / 约定', value: 'fact' },
  { label: '用户偏好', value: 'preference' },
  { label: '架构决策', value: 'decision' },
  { label: '排障经验', value: 'experience' },
]

function categoryLabel(cat: string): string {
  switch (cat) {
    case 'preference':
      return '偏好'
    case 'fact':
      return '事实'
    case 'decision':
      return '决策'
    case 'experience':
      return '经验'
    default:
      return cat || '事实'
  }
}

function sourceLabel(src: string): string {
  switch (src) {
    case 'manual':
      return '手动录入'
    case 'agent':
      return 'Agent 保存'
    case 'auto_extract':
      return '自动提炼'
    default:
      return src || '手动录入'
  }
}

async function fetchPage() {
  await memoriesStore.loadMemories({
    scope: scopeFilter.value === 'all' ? '' : scopeFilter.value,
    projectId: scopeFilter.value === 'project' ? projectFilter.value : 0,
    category: categoryFilter.value === 'all' ? '' : categoryFilter.value,
    keyword: appliedKeyword.value,
    limit: pageSize.value,
    offset: (page.value - 1) * pageSize.value,
  })
}

watch([scopeFilter, projectFilter, categoryFilter], () => {
  if (scopeFilter.value !== 'project') {
    projectFilter.value = 0
  }
  page.value = 1
  void fetchPage()
})

watch([page, pageSize], () => {
  void fetchPage()
})

function applySearch() {
  appliedKeyword.value = keywordDraft.value.trim()
  page.value = 1
  void fetchPage()
}

function resetSearch() {
  keywordDraft.value = ''
  appliedKeyword.value = ''
  scopeFilter.value = 'all'
  projectFilter.value = 0
  categoryFilter.value = 'all'
  page.value = 1
  void fetchPage()
}

function openCreateDialog() {
  editingMemory.value = null
  showEditDialog.value = true
}

function openEditDialog(item: MemoryItem) {
  editingMemory.value = item
  showEditDialog.value = true
}

function onCloseDialog() {
  showEditDialog.value = false
  editingMemory.value = null
  if (route.query.action || route.query.edit) {
    const query = { ...route.query }
    delete query.action
    delete query.edit
    void router.replace({ query })
  }
}

async function handleReindex() {
  try {
    const res = await memoriesStore.reindexAll()
    ElMessage.success(
      `向量索引同步完成：共 ${res.total} 条，更新 ${res.updated} 条，跳过 ${res.skipped} 条`,
    )
  } catch (err: any) {
    ElMessage.error(err?.message || memoriesStore.error || '重建向量索引失败')
  }
}

async function removeMemory(item: MemoryItem) {
  try {
    await ElMessageBox.confirm(
      `删除后，智能体将无法在后续会话中召回「${item.title}」。`,
      `删除记忆条目？`,
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonType: 'danger' },
    )
  } catch {
    return
  }
  try {
    await memoriesStore.removeEntry(item.id)
    ElMessage.success(`已删除记忆「${item.title}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || memoriesStore.error || '删除记忆失败')
  }
}

onMounted(async () => {
  await Promise.all([
    fetchPage(),
    projectsStore.projects.length === 0 ? projectsStore.load() : Promise.resolve(),
  ])
  if (route.query.action === 'new') {
    openCreateDialog()
  } else if (route.query.edit) {
    const id = Number(route.query.edit)
    const found = memoriesStore.memories.find((m) => m.id === id)
    if (found) openEditDialog(found)
  }
})

const emptyState = computed<'loading' | 'filtered' | 'empty'>(() => {
  if (memoriesStore.loading) return 'loading'
  return appliedKeyword.value ? 'filtered' : 'empty'
})

const emptyTitle = computed(() =>
  emptyState.value === 'filtered' ? '没有匹配的记忆条目' : '暂无长期记忆条目',
)

const emptyHint = computed(() => {
  if (emptyState.value === 'filtered') {
    return `关键词「${appliedKeyword.value}」在当前筛选条件下未命中任何记忆条目。`
  }
  return '可手动录入偏好、架构决策与排障经验，也可开启策略由智能体自动保存与提炼。'
})

const defaultCreateScope = computed<MemoryScope>(() =>
  scopeFilter.value === 'project' ? 'project' : 'global',
)

const globalCountOnPage = computed(
  () => memoriesStore.memories.filter((m) => m.scope !== 'project').length,
)
const projectCountOnPage = computed(
  () => memoriesStore.memories.filter((m) => m.scope === 'project').length,
)
const vectorizedCountOnPage = computed(
  () => memoriesStore.memories.filter((m) => m.hasEmbedding).length,
)
</script>

<template>
  <div
    class="org-memories-view"
    data-test="org-memories-view"
    aria-label="记忆库"
  >
    <header v-if="!props.hideHeader" class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">记忆库</h1>
        </div>
        <p class="page-subtitle">
          统一管理跨会话的全局记忆与项目隔离记忆，供 AI 助手与编码 Agent 召回检索与持久化沉淀。
        </p>
      </div>
      <!-- 标准单列表：页面级动作槽留空，计数走枚举下拉「全部 (N)」。 -->
    </header>

    <div class="page-list-body memory-list-body" data-test="memory-panel">
      <div class="memory-metrics-bar" role="group" aria-label="记忆作用域快捷筛选">
        <button
          type="button"
          class="metric-card"
          :class="{ 'is-active': scopeFilter === 'all' }"
          @click="scopeFilter = 'all'"
        >
          <span class="metric-label">总记忆条目</span>
          <span class="metric-value font-mono">{{ memoriesStore.total || memoriesStore.memories.length }}</span>
        </button>
        <button
          type="button"
          class="metric-card"
          :class="{ 'is-active': scopeFilter === 'global' }"
          @click="scopeFilter = 'global'"
        >
          <span class="metric-label">当前页全局记忆</span>
          <span class="metric-value font-mono">{{ globalCountOnPage }}</span>
        </button>
        <button
          type="button"
          class="metric-card"
          :class="{ 'is-active': scopeFilter === 'project' }"
          @click="scopeFilter = 'project'"
        >
          <span class="metric-label">当前页项目记忆</span>
          <span class="metric-value font-mono">{{ projectCountOnPage }}</span>
        </button>
        <div class="metric-card metric-card--static">
          <span class="metric-label">当前页已向量化</span>
          <span class="metric-value font-mono">{{ vectorizedCountOnPage }} / {{ memoriesStore.memories.length }}</span>
        </div>
      </div>

      <section class="surface-card surface-card--flush">
        <div class="list-band-toolbar">
          <ListToolbar
            v-model:keyword="keywordDraft"
            placeholder="搜索记忆…"
            hint="搜索记忆标题、正文或标签…"
            search-test="btn-search-memories"
            reset-test="btn-reset-memories"
            @search="applySearch"
            @reset="resetSearch"
          >
            <template #actions>
              <el-button
                type="primary"
                :icon="Plus"
                data-test="btn-create-memory"
                @click="openCreateDialog"
              >
                新建记忆
              </el-button>
              <el-button
                :icon="Setting"
                data-test="btn-memory-policy"
                @click="showPolicyDialog = true"
              >
                记忆策略
              </el-button>
              <el-button
                :icon="Refresh"
                :loading="memoriesStore.reindexing"
                data-test="btn-reindex-memories"
                @click="handleReindex"
              >
                重建索引
              </el-button>
            </template>

            <template #filters>
              <el-select
                v-model="scopeFilter"
                class="list-page-filter"
                data-test="select-memory-scope-filter"
                aria-label="按作用域筛选"
              >
                <el-option
                  v-for="opt in scopeOptions"
                  :key="opt.value"
                  :label="opt.label"
                  :value="opt.value"
                />
              </el-select>

              <el-select
                v-if="scopeFilter === 'project'"
                v-model="projectFilter"
                class="list-page-filter"
                data-test="select-memory-project-filter"
                aria-label="按项目筛选"
              >
                <el-option label="全部项目" :value="0" />
                <el-option
                  v-for="proj in projectsStore.orderedProjects"
                  :key="proj.id"
                  :label="proj.name"
                  :value="proj.id"
                />
              </el-select>

              <el-select
                v-model="categoryFilter"
                class="list-page-filter"
                data-test="select-memory-category-filter"
                aria-label="按分类筛选"
              >
                <el-option
                  v-for="opt in categoryOptions"
                  :key="opt.value"
                  :label="opt.label"
                  :value="opt.value"
                />
              </el-select>
            </template>
          </ListToolbar>
        </div>

        <div class="list-band-table">
          <el-table
            :data="memoriesStore.memories"
            row-key="id"
            height="100%"
            data-test="memory-table"
          >
            <el-table-column label="记忆标题" min-width="260" show-overflow-tooltip>
              <template #default="{ row }">
                <div class="mem-title-cell">
                  <span class="font-medium text-foreground truncate" :data-test="`memory-title-${row.id}`">
                    {{ row.title }}
                  </span>
                  <span class="mem-sub text-platform-text-muted truncate">
                    {{ sourceLabel(row.source) }} · {{ row.hasEmbedding ? '已向量化' : '文本' }}
                  </span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="作用域" width="136">
              <template #default="{ row }">
                <div class="flex items-center gap-1.5 min-w-0">
                  <el-tag
                    :class="['entity-chip', row.scope === 'project' ? 'entity-chip--scope-project' : 'entity-chip--scope-global']"
                    effect="light"
                    disable-transitions
                  >
                    {{ row.scope === 'project' ? '项目' : '全局' }}
                  </el-tag>
                  <span
                    v-if="row.scope === 'project'"
                    class="truncate text-platform-text-muted"
                    :title="row.projectName || `#${row.projectId}`"
                  >
                    {{ row.projectName || `#${row.projectId}` }}
                  </span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="分类" width="76">
              <template #default="{ row }">
                <el-tag
                  :class="['entity-chip', `entity-chip--cat-${row.category || 'fact'}`]"
                  effect="light"
                  disable-transitions
                >
                  {{ categoryLabel(row.category) }}
                </el-tag>
              </template>
            </el-table-column>

            <el-table-column label="重要度 / 命中" width="136" align="right">
              <template #default="{ row }">
                <div class="mem-importance-cell">
                  <span class="mem-gauge" :title="`重要度 P${row.importance}`" aria-hidden="true">
                    <i
                      v-for="n in 5"
                      :key="n"
                      class="mem-gauge-seg"
                      :class="{ 'is-on': n <= (row.importance || 0) }"
                    />
                  </span>
                  <span class="font-mono text-platform-text-muted">{{ row.hitCount }}次</span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="更新时间" width="144" align="right">
              <template #default="{ row }">
                <span class="font-mono text-platform-text-muted">
                  {{ formatListTime(row.updatedAt || row.createdAt) }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="104" align="right" fixed="right">
              <template #default="{ row }">
                <div class="inline-flex items-center">
                  <el-button link size="small" type="primary" @click="openEditDialog(row as MemoryItem)">编辑</el-button>
                  <el-button link size="small" type="danger" @click="removeMemory(row as MemoryItem)">删除</el-button>
                </div>
              </template>
            </el-table-column>

            <template #empty>
              <ListEmptyState
                :state="emptyState"
                :icon="Collection"
                :title="emptyTitle"
                :hint="emptyHint"
                @reset="resetSearch"
              >
                <el-button
                  type="primary"
                  :icon="Plus"
                  data-test="btn-create-memory-empty"
                  @click="openCreateDialog"
                >
                  新建记忆
                </el-button>
              </ListEmptyState>
            </template>
          </el-table>
        </div>

        <div class="list-band-footer" data-test="memory-pagination">
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            :total="memoriesStore.total"
            :page-sizes="pageSizes"
            size="small"
            background
            layout="total, sizes, prev, pager, next"
          />
        </div>
      </section>
    </div>

    <MemoryEditDialog
      v-if="showEditDialog"
      :memory="editingMemory"
      :default-scope="defaultCreateScope"
      :default-project-id="projectFilter"
      @cancel="onCloseDialog"
      @saved="onCloseDialog"
    />

    <MemoryPolicyDialog
      v-if="showPolicyDialog"
      @cancel="showPolicyDialog = false"
      @saved="showPolicyDialog = false"
    />
  </div>
</template>

<style scoped>
/* The shell hands this slot over; the page owns the full-bleed header and the
   L0 canvas underneath it. */
.org-memories-view {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.mem-title-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  line-height: 1.3;
}

.mem-sub {
  font-size: var(--text-size-11);
}

.memory-list-body {
  gap: 10px;
}

.memory-metrics-bar {
  flex: none;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.metric-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 9px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font-family: inherit;
  cursor: pointer;
  transition: border-color 0.12s ease-out, background-color 0.12s ease-out;
}

.metric-card--static {
  cursor: default;
}

.metric-card:not(.metric-card--static):hover {
  border-color: var(--color-border-strong);
}

.metric-card.is-active {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.metric-label {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.metric-value {
  font-size: var(--text-size-20);
  font-weight: 600;
  line-height: 1.2;
}

.mem-importance-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.mem-gauge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.mem-gauge-seg {
  width: 7px;
  height: 6px;
  border-radius: 1px;
  background: var(--color-border-strong);
}

.mem-gauge-seg.is-on {
  background: var(--color-accent);
}

.mem-preview {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
