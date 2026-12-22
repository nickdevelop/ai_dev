<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown, ArrowUp, FolderOpened, Plus, Search } from '@element-plus/icons-vue'
import { useProjectsStore } from '../../stores/projects'
import { unregisterProject, type Project } from '../../api/projects'
import { describeApiError } from '../../api/client'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import ProjectManageDialog from './ProjectManageDialog.vue'

const props = defineProps<{
  visible: boolean
}>()

const emit = defineEmits<{
  'update:visible': [val: boolean]
  'open-settings': [projectId: number]
}>()

const projectsStore = useProjectsStore()
const submitting = ref(false)
const manageDialogKind = ref<'create' | 'register' | null>(null)
const searchQuery = ref('')
const visibilityFilter = ref<'all' | 'visible' | 'hidden'>('all')

const visibilityOptions = [
  { label: '全部', value: 'all' },
  { label: '显示中', value: 'visible' },
  { label: '已隐藏', value: 'hidden' },
]

async function onProjectManageSubmitted() {
  manageDialogKind.value = null
  await projectsStore.load()
}

const projects = computed(() => projectsStore.orderedProjects)
const totalCount = computed(() => projects.value.length)
const visibleCount = computed(() => projectsStore.orderedVisibleProjects.length)

const isFiltering = computed(
  () => searchQuery.value.trim() !== '' || visibilityFilter.value !== 'all',
)

const filteredProjects = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return projects.value.filter((p) => {
    const hidden = isHidden(p.id)
    if (visibilityFilter.value === 'visible' && hidden) return false
    if (visibilityFilter.value === 'hidden' && !hidden) return false
    if (!q) return true
    return p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q)
  })
})

function isHidden(id: number): boolean {
  return projectsStore.isHidden(id)
}

function rowClassName({ row }: { row: Project }): string {
  return isHidden(row.id) ? 'is-hidden-row' : ''
}

function toggleVisibility(id: number) {
  projectsStore.toggleProjectVisibility(id)
}

function moveUp(id: number) {
  projectsStore.moveProjectUp(id)
}

function moveDown(id: number) {
  projectsStore.moveProjectDown(id)
}

function resetFilters() {
  searchQuery.value = ''
  visibilityFilter.value = 'all'
}

function handleOpenSettings(projectId: number) {
  emit('open-settings', projectId)
}

async function handleUnregister(project: Project) {
  try {
    await ElMessageBox.confirm(
      `确定将项目「${project.name}」从平台中解除登记吗？磁盘上的完整目录（${project.path}）会完全保留，不会被修改或删除。`,
      '解除项目登记',
      {
        confirmButtonText: '解除登记',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
        type: 'warning',
      },
    )
  } catch {
    return
  }

  submitting.value = true
  try {
    await unregisterProject(project.id)
    projectsStore.projects = projectsStore.projects.filter((p) => p.id !== project.id)
    ElMessage.success(`已解除项目「${project.name}」登记`)
  } catch (err) {
    ElMessage.error(describeApiError(err))
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="props.visible"
    width="720px"
    destroy-on-close
    data-test="projects-management-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <template #header>
      <div class="projects-dialog-head">
        <div class="projects-dialog-head-left">
          <div class="projects-dialog-title-row">
            <span class="projects-dialog-title">项目列表与显示设置</span>
            <el-tag type="info" disable-transitions data-test="projects-visible-count">
              {{ visibleCount }} / {{ totalCount }} 已显示
            </el-tag>
          </div>
          <p class="projects-dialog-subtitle">
            管理平台已登记项目，自定义左侧栏的排列顺序与显示状态（隐藏不会删除项目数据）。
          </p>
        </div>
      </div>
    </template>

    <div class="projects-dialog-body">
      <!-- Toolbar band: primary actions on left, filter + search on right -->
      <div class="projects-toolbar">
        <div class="toolbar-actions">
          <el-button
            type="primary"
            size="small"
            :icon="Plus"
            data-test="btn-create-project"
            @click="manageDialogKind = 'create'"
          >
            新建项目
          </el-button>
          <el-button
            size="small"
            :icon="FolderOpened"
            data-test="btn-register-project"
            @click="manageDialogKind = 'register'"
          >
            打开目录
          </el-button>
        </div>

        <div class="toolbar-filters">
          <el-segmented
            v-model="visibilityFilter"
            size="small"
            :options="visibilityOptions"
            data-test="projects-visibility-filter"
          />
          <el-input
            v-model="searchQuery"
            size="small"
            class="toolbar-search"
            :prefix-icon="Search"
            clearable
            placeholder="搜索项目或路径"
            aria-label="搜索项目或路径"
            data-test="projects-search-input"
          />
        </div>
      </div>

      <ListEmptyState
        v-if="projects.length === 0"
        state="empty"
        :icon="FolderOpened"
        title="当前暂未登记任何项目"
        hint="请点击上方「新建项目」或「打开目录」创建或登记项目。"
      />

      <ListEmptyState
        v-else-if="filteredProjects.length === 0"
        state="filtered"
        title="没有匹配的项目"
        hint="调整筛选条件或清空搜索关键词后重试。"
      >
        <el-button size="small" @click="resetFilters">重置筛选</el-button>
      </ListEmptyState>

      <div v-else class="projects-table-card">
        <el-table
          :data="filteredProjects"
          row-key="id"
          :row-class-name="rowClassName"
          class="project-table"
          data-test="project-table"
        >
          <el-table-column label="顺序" width="76" align="center">
            <template #default="{ $index }">
              <div class="order-cell">
                <span class="order-num">{{ $index + 1 }}</span>
                <div class="order-btns">
                  <el-button
                    link
                    size="small"
                    :icon="ArrowUp"
                    :disabled="isFiltering || $index === 0"
                    :title="isFiltering ? '清除筛选后可调整顺序' : '上移此项目'"
                    aria-label="上移此项目"
                    data-test="btn-move-up"
                    @click="moveUp(filteredProjects[$index].id)"
                  />
                  <el-button
                    link
                    size="small"
                    :icon="ArrowDown"
                    :disabled="isFiltering || $index === filteredProjects.length - 1"
                    :title="isFiltering ? '清除筛选后可调整顺序' : '下移此项目'"
                    aria-label="下移此项目"
                    data-test="btn-move-down"
                    @click="moveDown(filteredProjects[$index].id)"
                  />
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="项目信息" min-width="280">
            <template #default="{ row }">
              <div class="project-info-cell">
                <div class="project-name-row">
                  <span
                    class="name-text"
                    data-test="project-manage-row"
                    :data-project-id="(row as Project).id"
                  >
                    {{ row.name }}
                  </span>
                  <el-tag v-if="(row as Project).isGit" type="info" disable-transitions>Git</el-tag>
                </div>
                <code class="path-code" :title="row.path">{{ row.path }}</code>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="侧栏显示" width="84" align="center">
            <template #default="{ row }">
              <el-switch
                :model-value="!isHidden((row as Project).id)"
                size="small"
                :aria-label="isHidden((row as Project).id) ? '在侧栏显示此项目' : '在侧栏隐藏此项目'"
                @update:model-value="toggleVisibility((row as Project).id)"
              />
            </template>
          </el-table-column>

          <el-table-column label="操作" width="104" align="right">
            <template #default="{ row }">
              <div class="actions-cell">
                <el-button
                  type="primary"
                  link
                  size="small"
                  data-test="open-project-settings"
                  @click="handleOpenSettings((row as Project).id)"
                >
                  设置
                </el-button>
                <el-button
                  type="danger"
                  link
                  size="small"
                  :disabled="submitting"
                  @click="handleUnregister(row as Project)"
                >
                  解除
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <template #footer>
      <div class="projects-dialog-footer">
        <span class="footer-summary font-mono">
          {{ isFiltering ? `筛选匹配 ${filteredProjects.length} / ${totalCount}` : `共 ${totalCount} 个项目` }}
        </span>
        <el-button @click="emit('update:visible', false)">关闭</el-button>
      </div>
    </template>
  </el-dialog>

  <ProjectManageDialog
    v-if="manageDialogKind"
    :kind="manageDialogKind"
    @close="manageDialogKind = null"
    @submitted="onProjectManageSubmitted"
  />
</template>

<style scoped>
.projects-dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.projects-dialog-head-left {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.projects-dialog-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.projects-dialog-title {
  font-size: var(--text-size-14);
  font-weight: 600;
  color: var(--color-text);
  line-height: 1.3;
}

.projects-dialog-subtitle {
  margin: 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  line-height: 1.4;
}

.projects-dialog-body {
  display: block;
}

.projects-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.toolbar-filters {
  display: flex;
  align-items: center;
  gap: 6px;
}

.toolbar-search {
  width: 168px;
}

.projects-table-card {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--color-surface);
}

.order-cell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.order-num {
  min-width: 14px;
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-muted);
  text-align: right;
}

.order-btns {
  display: flex;
  flex-direction: column;
  line-height: 1;
}

.project-info-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  line-height: 1.3;
}

.project-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.name-text {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.path-code {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions-cell {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.projects-dialog-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.footer-summary {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

:deep(.is-hidden-row) {
  opacity: 0.58;
}
</style>
