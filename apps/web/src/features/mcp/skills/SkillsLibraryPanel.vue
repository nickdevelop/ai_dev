<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Refresh, Search } from '@element-plus/icons-vue'
import { describeApiError } from '../../../api/client'
import type { SkillSummary } from '../../../api/skills'
import { useSkillsStore } from '../../../stores/skills'
import ListEmptyState from '../../../shared/components/ListEmptyState.vue'
import SkillCreateDialog from './SkillCreateDialog.vue'
import SkillAssistantDrawer from './SkillAssistantDrawer.vue'
import SkillWorkspacePanel from './SkillWorkspacePanel.vue'

const route = useRoute()
const router = useRouter()
const store = useSkillsStore()

const search = ref('')
const statusFilter = ref<'all' | 'enabled' | 'disabled'>('all')
const createDialogOpen = ref(false)
const busyId = ref('')

const activeSkillId = computed(() => {
  const raw = route.params.skillId
  return typeof raw === 'string' && raw.trim() ? raw : ''
})

const filteredSkills = computed(() => {
  const q = search.value.trim().toLowerCase()
  return store.skills.filter((s) => {
    if (statusFilter.value === 'enabled' && !s.enabled) return false
    if (statusFilter.value === 'disabled' && s.enabled) return false
    if (!q) return true
    return (
      s.name.toLowerCase().includes(q) ||
      s.id.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      s.directory.toLowerCase().includes(q)
    )
  })
})

onMounted(() => {
  void store.loadSkills()
})

function openSkill(skill: SkillSummary) {
  void router.push({ name: 'mcp-skill-detail', params: { skillId: skill.id } })
}

function backToList() {
  void store.loadSkills()
  void router.push({ name: 'mcp-skills' })
}

function onCreated(skill: SkillSummary) {
  openSkill(skill)
}

async function onToggle(skill: SkillSummary) {
  busyId.value = skill.id
  try {
    await store.toggleSkill(skill.id, !skill.enabled)
    ElMessage.success(!skill.enabled ? '已启用技能' : '已停用并移至 ~/.agents/skills-disabled/')
  } catch (err) {
    ElMessage.error(describeApiError(err, '切换状态失败'))
  } finally {
    busyId.value = ''
  }
}

async function onDelete(skill: SkillSummary) {
  const msg = skill.isSymlink
    ? `该技能为软链接（${skill.directory}）。删除将仅移除该软链接，不会删除源目录内容。确定继续吗？`
    : `确定永久删除技能「${skill.name}」（${skill.directory}）吗？此操作不可撤销。`
  try {
    await ElMessageBox.confirm(msg, '删除技能', {
      confirmButtonText: skill.isSymlink ? '移除软链接' : '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    busyId.value = skill.id
    await store.deleteSkill(skill.id)
    ElMessage.success(skill.isSymlink ? '已移除软链接' : '技能已删除')
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(describeApiError(err, '删除技能失败'))
  } finally {
    busyId.value = ''
  }
}
</script>

<template>
  <div class="skills-panel-root" data-test="mcp-skills-panel">
    <SkillWorkspacePanel v-if="activeSkillId" :skill-id="activeSkillId" @back="backToList" />

    <section v-else class="surface-card surface-card--flush skills-list-card">
      <div class="skills-toolbar">
        <div class="skills-toolbar-left">
          <el-input
            v-model="search"
            clearable
            placeholder="搜索技能名称、描述或目录..."
            :prefix-icon="Search"
            class="skills-search-input"
            data-test="skills-search-input"
          />
          <el-radio-group v-model="statusFilter" size="small" data-test="skills-status-filter">
            <el-radio-button value="all">全部 ({{ store.skills.length }})</el-radio-button>
            <el-radio-button value="enabled">
              已启用 ({{ store.skills.filter((s) => s.enabled).length }})
            </el-radio-button>
            <el-radio-button value="disabled">
              已停用 ({{ store.skills.filter((s) => !s.enabled).length }})
            </el-radio-button>
          </el-radio-group>
        </div>

        <div class="skills-toolbar-right">
          <el-button :icon="Refresh" :loading="store.loading" @click="store.loadSkills()">
            刷新
          </el-button>
          <el-button
            type="primary"
            :icon="Plus"
            data-test="skills-create-btn"
            @click="createDialogOpen = true"
          >
            新建技能
          </el-button>
        </div>
      </div>

      <div class="skills-table-wrap">
        <el-table
          v-if="filteredSkills.length > 0"
          :data="filteredSkills"
          height="100%"
          class="skills-table"
          data-test="skills-table"
          @row-click="openSkill"
        >
          <el-table-column label="名称" min-width="180">
            <template #default="{ row }">
              <div class="skill-name-cell">
                <span class="skill-name-text">{{ row.name }}</span>
                <span v-if="row.name !== row.id" class="skill-id-sub font-mono">{{ row.id }}</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="描述" min-width="240" show-overflow-tooltip>
            <template #default="{ row }">
              <span class="skill-desc-text">{{ row.description || '—' }}</span>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="96">
            <template #default="{ row }">
              <el-tag :type="row.enabled ? 'success' : 'info'" effect="light" disable-transitions>
                {{ row.enabled ? '已启用' : '已停用' }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column label="所在目录" min-width="260" show-overflow-tooltip>
            <template #default="{ row }">
              <div class="skill-dir-cell">
                <code class="font-mono skill-dir-text" :title="row.absPath">{{ row.directory }}</code>
                <el-tag v-if="row.isSymlink" type="warning" size="small" effect="plain" disable-transitions>
                  软链接
                </el-tag>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="形态" width="88">
            <template #default="{ row }">
              <span class="skill-kind-text">{{ row.kind === 'directory' ? '目录型' : '单文件' }}</span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="188" fixed="right">
            <template #default="{ row }">
              <div class="skill-actions-cell" @click.stop>
                <el-button link type="primary" size="small" @click="openSkill(row as SkillSummary)">
                  编辑
                </el-button>
                <el-button
                  link
                  size="small"
                  :loading="busyId === row.id"
                  @click="onToggle(row as SkillSummary)"
                >
                  {{ row.enabled ? '停用' : '启用' }}
                </el-button>
                <el-button
                  link
                  type="danger"
                  size="small"
                  :loading="busyId === row.id"
                  @click="onDelete(row as SkillSummary)"
                >
                  删除
                </el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>

        <ListEmptyState
          v-else-if="!store.loading"
          :state="search || statusFilter !== 'all' ? 'filtered' : 'empty'"
          :title="search || statusFilter !== 'all' ? '没有匹配的技能' : '尚未发现用户级技能'"
          :hint="
            search || statusFilter !== 'all'
              ? '请调整搜索关键词或状态筛选条件。'
              : '点击右上角「新建技能」，或在 ~/.agents/skills/ 目录下放入技能文件。'
          "
        />
      </div>
    </section>

    <SkillCreateDialog v-model="createDialogOpen" @created="onCreated" />
    <SkillAssistantDrawer />
  </div>
</template>

<style scoped>
.skills-panel-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.skills-list-card {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.skills-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--color-border);
  flex-wrap: wrap;
}

.skills-toolbar-left,
.skills-toolbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.skills-search-input {
  width: 260px;
}

.skills-table-wrap {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.skills-table :deep(.el-table__row) {
  cursor: pointer;
}

.skill-name-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.skill-name-text {
  font-weight: 600;
  color: var(--color-text);
}

.skill-id-sub {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.skill-desc-text {
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
}

.skill-dir-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.skill-dir-text {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-kind-text {
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.skill-actions-cell {
  display: flex;
  align-items: center;
  gap: 4px;
}
</style>
