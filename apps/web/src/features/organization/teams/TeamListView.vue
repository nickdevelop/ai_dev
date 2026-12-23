<script setup lang="ts">
// TeamListView: Topology card stream for the multi-agent teams.
// Each L1 card visualizes the team's orchestration structure:
// [Orchestrator Model] ──► [Staffing roster & linked tasks].
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Connection, Plus, Right } from '@element-plus/icons-vue'
import { useGroupsStore } from '../../../stores/groups'
import type { Group, GroupDetail } from '../../../api/groups'
import ListToolbar from '../../../shared/components/ListToolbar.vue'
import ListEmptyState from '../../../shared/components/ListEmptyState.vue'
import TeamEditDialog from './TeamEditDialog.vue'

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
const groupsStore = useGroupsStore()

const keywordDraft = ref('')
const keyword = ref('')

const showDialog = ref(false)
const selectedTeamDetail = ref<GroupDetail | null>(null)
const loadingDetail = ref(false)

onMounted(async () => {
  await groupsStore.loadGroups()
  syncRouteState()
})

watch(
  () => [route.query, groupsStore.groups],
  () => {
    syncRouteState()
  },
  { deep: true },
)

async function syncRouteState() {
  if (route.query.action === 'new') {
    selectedTeamDetail.value = null
    showDialog.value = true
    return
  }
  if (route.query.edit) {
    const targetId = Number(route.query.edit)
    if (!selectedTeamDetail.value || selectedTeamDetail.value.id !== targetId) {
      await loadTeamDetail(targetId)
    }
    return
  }
  if (showDialog.value) {
    showDialog.value = false
    selectedTeamDetail.value = null
  }
}

async function loadTeamDetail(groupId: number) {
  loadingDetail.value = true
  try {
    const detail = await groupsStore.loadGroup(groupId)
    if (detail) {
      selectedTeamDetail.value = detail
      showDialog.value = true
    } else {
      showDialog.value = false
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '加载团队详情失败')
    showDialog.value = false
  } finally {
    loadingDetail.value = false
  }
}

function applySearch() {
  keyword.value = keywordDraft.value.trim()
}

function resetSearch() {
  keywordDraft.value = ''
  keyword.value = ''
}

const filteredTeams = computed(() => {
  let list = groupsStore.groups || []
  const q = keyword.value.trim().toLowerCase()
  if (q) {
    list = list.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        (g.description && g.description.toLowerCase().includes(q)) ||
        (g.orchestratorModel && g.orchestratorModel.toLowerCase().includes(q)),
    )
  }
  return list
})

const page = ref(1)
const pageSize = ref(10)
const pageSizes = [10, 20, 50]
const totalRows = computed(() => filteredTeams.value.length)
const pagedTeams = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredTeams.value.slice(start, start + pageSize.value)
})

watch([keyword], () => {
  page.value = 1
})

watch([totalRows, pageSize], () => {
  const lastPage = Math.max(1, Math.ceil(totalRows.value / pageSize.value))
  if (page.value > lastPage) page.value = lastPage
})

function openCreate() {
  selectedTeamDetail.value = null
  showDialog.value = true
  void router.replace({ query: { action: 'new' } })
}

async function openEdit(team: Group) {
  await loadTeamDetail(team.id)
  void router.replace({ query: { edit: String(team.id) } })
}

async function closeEditor() {
  showDialog.value = false
  selectedTeamDetail.value = null
  await groupsStore.loadGroups()
  void router.replace({ query: {} })
}

async function removeTeam(team: Group) {
  try {
    await ElMessageBox.confirm(
      `删除后 AI 团队「${team.name}」绑定的协同编排与历史任务将被解绑。`,
      `删除 AI 团队「${team.name}」？`,
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonType: 'danger' },
    )
  } catch {
    return
  }
  try {
    await groupsStore.deleteGroup(team.id)
    await groupsStore.loadGroups()
    ElMessage.success(`已删除团队「${team.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || '删除团队失败')
  }
}

const emptyState = computed<'loading' | 'filtered' | 'empty'>(() => {
  if (groupsStore.loading) return 'loading'
  return keyword.value ? 'filtered' : 'empty'
})

const emptyTitle = computed(() =>
  emptyState.value === 'filtered' ? '没有匹配的 AI 团队' : '当前暂无 AI 团队',
)

const emptyHint = computed(() =>
  emptyState.value === 'filtered'
    ? `关键词「${keyword.value}」没有命中任何团队的名称、描述或大脑模型。`
    : 'AI 团队由一个中控大脑负责拆解与调度，从 AI 员工花名册里勾选成员组成作战单元。',
)
</script>

<template>
  <div class="team-list" data-test="team-list">
    <header v-if="!props.hideHeader" class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">AI 团队</h1>
        </div>
        <p class="page-subtitle">
          中控大脑调度与专职 AI 员工组成的多 Agent 协同作战单元。
        </p>
      </div>
    </header>

    <div class="page-list-body" data-test="team-panel">
      <section class="surface-card surface-card--flush">
        <div class="list-band-toolbar">
          <ListToolbar
            v-model:keyword="keywordDraft"
            placeholder="搜索团队…"
            hint="搜索团队名称、描述或大脑模型…"
            search-test="btn-search-team"
            reset-test="btn-reset-team"
            @search="applySearch"
            @reset="resetSearch"
          >
            <template #actions>
              <el-button
                type="primary"
                :icon="Plus"
                data-test="btn-create-team"
                @click="openCreate"
              >
                新建 AI 团队
              </el-button>
              <span v-if="loadingDetail" class="loading-hint">正在加载团队详情…</span>
            </template>
          </ListToolbar>
        </div>

        <div class="team-card-scroll" data-test="team-table">
          <div v-if="pagedTeams.length === 0" class="team-empty-wrap">
            <ListEmptyState
              :state="emptyState"
              :icon="Connection"
              :title="emptyTitle"
              :hint="emptyHint"
              @reset="resetSearch"
            >
              <el-button
                type="primary"
                :icon="Plus"
                data-test="btn-new-team"
                @click="openCreate"
              >
                新建 AI 团队
              </el-button>
            </ListEmptyState>
          </div>

          <div v-else class="team-topo-list">
            <article
              v-for="team in pagedTeams"
              :key="team.id"
              class="team-topo-card"
              :data-test="`team-card-${team.id}`"
            >
              <div class="team-topo-head">
                <div class="team-topo-title-group">
                  <span class="team-mark" aria-hidden="true">
                    <el-icon :size="14"><Connection /></el-icon>
                  </span>
                  <div class="team-topo-meta">
                    <div class="team-topo-name-row">
                      <h2 class="team-topo-name">{{ team.name }}</h2>
                      <span class="id-chip font-mono">#{{ team.id }}</span>
                      <el-tag effect="light" disable-transitions>
                        编制 {{ team.memberCount || 0 }} 名
                      </el-tag>
                      <el-tag type="info" effect="light" disable-transitions>
                        协作任务 {{ team.taskCount || 0 }} 项
                      </el-tag>
                    </div>
                    <p class="team-topo-desc">{{ team.description || '暂无团队描述' }}</p>
                  </div>
                </div>

                <div class="team-topo-actions">
                  <el-button
                    link
                    type="primary"
                    size="small"
                    :disabled="loadingDetail"
                    :data-test="`btn-edit-team-${team.id}`"
                    @click="openEdit(team as Group)"
                  >
                    编辑
                  </el-button>
                  <el-button
                    link
                    type="danger"
                    size="small"
                    :data-test="`btn-delete-team-${team.id}`"
                    @click="removeTeam(team as Group)"
                  >
                    删除
                  </el-button>
                </div>
              </div>

              <div class="team-topo-flow">
                <div class="flow-node flow-node--brain">
                  <span class="flow-node-label">中控调度大脑</span>
                  <code class="flow-node-value font-mono">
                    {{ team.orchestratorModel || '默认调度模型' }}
                  </code>
                </div>
                <el-icon class="flow-arrow" :size="14" aria-hidden="true"><Right /></el-icon>
                <div class="flow-node">
                  <span class="flow-node-label">编制员工</span>
                  <span class="flow-node-value font-mono">{{ team.memberCount || 0 }} 名</span>
                </div>
                <el-icon class="flow-arrow" :size="14" aria-hidden="true"><Right /></el-icon>
                <div class="flow-node">
                  <span class="flow-node-label">协同任务</span>
                  <span class="flow-node-value font-mono">{{ team.taskCount || 0 }} 项</span>
                </div>
              </div>
            </article>
          </div>
        </div>

        <div class="list-band-footer" data-test="team-pagination">
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            :total="totalRows"
            :page-sizes="pageSizes"
            size="small"
            background
            layout="total, sizes, prev, pager, next"
          />
        </div>
      </section>
    </div>

    <TeamEditDialog
      v-if="showDialog"
      :team="selectedTeamDetail"
      @saved="closeEditor"
      @cancel="closeEditor"
    />
  </div>
</template>

<style scoped>
.team-list {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.loading-hint {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.team-card-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
}

.team-empty-wrap {
  min-height: 220px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.team-topo-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.team-topo-card {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color 0.12s ease-out;
}

.team-topo-card:hover {
  border-color: var(--color-border-strong);
}

.team-topo-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.team-topo-title-group {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.team-mark {
  width: 26px;
  height: 26px;
  flex: none;
  margin-top: 2px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid color-mix(in srgb, var(--color-primary) 24%, transparent);
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--color-primary) 8%, var(--color-surface));
  color: var(--color-primary);
}

.team-topo-meta {
  min-width: 0;
}

.team-topo-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.team-topo-name {
  margin: 0;
  font-size: var(--text-size-13);
  font-weight: 600;
  color: var(--color-text);
}

.team-topo-desc {
  margin: 1px 0 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.team-topo-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
}

.team-topo-flow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 5px 10px;
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
}

.flow-node {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
}

.flow-node--brain {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.flow-node-label {
  font-size: var(--text-size-10);
  color: var(--color-text-muted);
}

.flow-node-value {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.flow-arrow {
  color: var(--color-text-muted);
  flex: none;
}

.flow-edit-link {
  margin-left: auto;
}

.id-chip {
  flex: none;
  padding: 0 5px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: var(--text-size-10);
  line-height: 16px;
  color: var(--color-text-muted);
}
</style>
