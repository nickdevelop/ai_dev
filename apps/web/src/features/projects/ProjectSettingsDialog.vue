<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { describeApiError, UnauthorizedError } from '../../api/client'
import { updateProjectName, type Project } from '../../api/projects'
import { getProjectGitInfo, type GitInfo } from '../../api/git'
import {
  getGitBranches,
  getGitCommits,
  type BranchCheckoutOwner,
  type GitCommitItem,
} from '../../api/files'
import { useProjectsStore } from '../../stores/projects'
import { useWorktreesStore } from '../../stores/worktrees'
import type { WorktreeCreateMode } from '../../api/worktrees'
import SearchableSelect from '../../shared/components/SearchableSelect.vue'
import type { SelectOption } from '../../shared/composables/useSearchableOptions'

const props = defineProps<{
  projectId: number | null
  visible: boolean
}>()

const emit = defineEmits<{
  'update:visible': [val: boolean]
}>()

const projectsStore = useProjectsStore()
const worktreesStore = useWorktreesStore()

const project = computed<Project | undefined>(() =>
  props.projectId ? projectsStore.byId(props.projectId) : undefined,
)
const worktreeList = computed(() =>
  props.projectId ? worktreesStore.forProject(props.projectId) : [],
)

const nameInput = ref('')
const nameSaving = ref(false)

const gitInfo = ref<GitInfo | null>(null)
const gitLoading = ref(false)
const branches = ref<string[]>([])
const currentBranch = ref('')
const checkedOutBranches = ref<Record<string, BranchCheckoutOwner>>({})
const commits = ref<GitCommitItem[]>([])

const createMode = ref<WorktreeCreateMode>('existing')
const existingBranch = ref('')
const baseType = ref<'branch' | 'commit'>('branch')
const branchInput = ref('')
const baseBranch = ref('')
const commitInput = ref('')
const selectedRecentCommit = ref('')
const pathInput = ref('')
const creating = ref(false)

// 来源分支下拉（SearchableSelect）：分支名就是全部信息，检索与高亮由组件负责。
const branchOptions = computed<SelectOption<string>[]>(() =>
  branches.value.map((b) => ({ value: b, label: b })),
)

const existingBranchOptions = computed<SelectOption<string>[]>(() =>
  branches.value.map((b) => {
    const owner = checkedOutBranches.value[b]
    if (!owner) return { value: b, label: b }
    return {
      value: b,
      label: b,
      sublabel: ownerKindLabel(owner.kind),
    }
  }),
)

const selectedExistingOwner = computed<BranchCheckoutOwner | null>(() => {
  const b = existingBranch.value.trim()
  if (!b) return null
  return checkedOutBranches.value[b] ?? null
})

function ownerKindLabel(kind: BranchCheckoutOwner['kind']): string {
  if (kind === 'main') return '主目录'
  if (kind === 'managed') return '平台 worktree'
  return '外部 worktree'
}

const removeDialogVisible = ref(false)
const removeTarget = ref<{ id: number; branch: string } | null>(null)
const deleteBranchOnRemove = ref(false)
const removeBusy = ref(false)

const defaultPathHint = computed(() => {
  const path = project.value?.path ?? ''
  if (!path) return ''
  const isWindows = /\\/.test(path)
  const separator = isWindows ? '\\' : '/'
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  const slash = normalized.lastIndexOf('/')
  const parent = slash > 0 ? normalized.slice(0, slash) : ''
  const repo = slash >= 0 ? normalized.slice(slash + 1) : normalized
  return `${parent}${separator}${repo}-worktrees${separator}<分支名>`
})

async function loadGitDetails(force = false) {
  if (!props.projectId || !project.value?.isGit) {
    gitInfo.value = null
    branches.value = []
    currentBranch.value = ''
    checkedOutBranches.value = {}
    commits.value = []
    return
  }
  gitLoading.value = true
  try {
    const [info, result, commitList] = await Promise.all([
      getProjectGitInfo(props.projectId).catch(() => null),
      getGitBranches(props.projectId).catch(() => ({ branches: [], current: '', checkedOut: {} })),
      getGitCommits(props.projectId, 20).catch(() => []),
    ])
    gitInfo.value = info
    gitInfoUnavailable.value = info === null
    branches.value = result.branches ?? []
    currentBranch.value = result.current || info?.branch || ''
    checkedOutBranches.value = result.checkedOut ?? {}
    commits.value = commitList
    if (!baseBranch.value || !branches.value.includes(baseBranch.value)) {
      baseBranch.value = currentBranch.value
    }
    if (!existingBranch.value || !branches.value.includes(existingBranch.value)) {
      const firstFree = branches.value.find((b) => !checkedOutBranches.value[b])
      existingBranch.value = firstFree || currentBranch.value || branches.value[0] || ''
    }
  } catch (error) {
    if (error instanceof UnauthorizedError) return
    ElMessage.error(describeApiError(error))
  } finally {
    gitLoading.value = false
  }
  await worktreesStore.load(props.projectId, force)
}

watch(
  () => [props.visible, props.projectId],
  ([visible, pId]) => {
    if (visible && pId) {
      const p = projectsStore.byId(Number(pId))
      if (p) nameInput.value = p.name
      void loadGitDetails(true)
    }
  },
  { immediate: true },
)

async function saveName() {
  if (!project.value || nameSaving.value) return
  const name = nameInput.value.trim()
  if (!name || name === project.value.name) return

  nameSaving.value = true
  try {
    const updated = await updateProjectName(project.value.id, name)
    const target = projectsStore.projects.find((entry) => entry.id === updated.id)
    if (target) {
      target.name = updated.name
    }
    ElMessage.success('项目名称已更新')
  } catch (error) {
    if (error instanceof UnauthorizedError) return
    ElMessage.error(describeApiError(error))
  } finally {
    nameSaving.value = false
  }
}

function onSelectRecentCommit(hash: string) {
  if (!hash) return
  commitInput.value = hash
  const short = hash.slice(0, 7)
  if (!branchInput.value.trim() || branchInput.value.startsWith('wt-')) {
    branchInput.value = `wt-${short}`
  }
}

function switchToNewFromOccupiedBranch() {
  const b = existingBranch.value.trim()
  createMode.value = 'new'
  baseType.value = 'branch'
  if (b) {
    baseBranch.value = b
  }
}

const canCreate = computed(() => {
  if (creating.value) return false
  if (gitBlockedReason.value) return false
  if (createMode.value === 'existing') {
    return Boolean(existingBranch.value.trim()) && !selectedExistingOwner.value
  }
  if (baseType.value === 'commit') {
    return Boolean(commitInput.value.trim() || selectedRecentCommit.value)
  }
  return Boolean(branchInput.value.trim())
})

// 创建工作树的门禁与后端 requireGitRoot 同口径。project.isGit 只探测 .git 存在
// 与否（仓库子目录、gitdir 悬空的 linked worktree 都会命中），拿它当许可会让按钮
// 亮起却必然 400；git-info 是后端真跑过 git 的结论。
const gitInfoUnavailable = ref(false)

// 目录形态归一：git 报的 root 在 Windows 上是正斜杠，登记路径是反斜杠。只有
// 「登记路径确实在 root 之下」才算子目录；其余形态差异（软链接、挂载点）不拦，
// 因为后端已能接受，在这里再比一次字符串只会重新制造误判。
function normalizeDirForm(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

const gitBlockedReason = computed(() => {
  const info = gitInfo.value
  const registered = project.value?.path
  if (!info || !registered || gitInfoUnavailable.value) return ''
  if (!info.isGit) {
    return 'git 未把该目录识别为可用仓库（可能不是仓库、主仓库已被移动，或服务端无权访问 git）。'
  }
  const root = normalizeDirForm(info.root ?? '')
  const current = normalizeDirForm(registered)
  if (root && current !== root && current.startsWith(`${root}/`)) {
    return `项目目录位于仓库根 ${info.root} 之内，创建工作树需要把仓库根目录注册为项目。`
  }
  return ''
})

async function createWorktree() {
  if (!props.projectId || !project.value?.isGit || gitBlockedReason.value || creating.value) return

  if (createMode.value === 'existing') {
    const branch = existingBranch.value.trim()
    if (!branch) {
      ElMessage.warning('请选择要检出的分支')
      return
    }
    if (selectedExistingOwner.value) {
      ElMessage.warning(`分支「${branch}」已被占用，请先基于它新建分支`)
      return
    }
    creating.value = true
    try {
      await worktreesStore.create(props.projectId, {
        mode: 'existing',
        branch,
        ...(pathInput.value.trim() ? { path: pathInput.value.trim() } : {}),
      })
      pathInput.value = ''
      ElMessage.success(`工作树「${branch}」创建成功`)
      await loadGitDetails(true)
    } catch (error) {
      if (error instanceof UnauthorizedError) return
      ElMessage.error(describeApiError(error))
    } finally {
      creating.value = false
    }
    return
  }

  let branch = branchInput.value.trim()
  const isCommitMode = baseType.value === 'commit'
  const commit = commitInput.value.trim()

  if (isCommitMode) {
    if (!commit) {
      ElMessage.warning('请填写 Commit ID 或选择最近提交')
      return
    }
    if (!branch) {
      branch = `wt-${commit.slice(0, 7)}`
    }
  } else {
    if (!branch) {
      ElMessage.warning('请填写分支名称')
      return
    }
  }

  creating.value = true
  try {
    await worktreesStore.create(props.projectId, {
      mode: 'new',
      branch,
      ...(isCommitMode ? { commit } : baseBranch.value ? { baseBranch: baseBranch.value } : {}),
      ...(pathInput.value.trim() ? { path: pathInput.value.trim() } : {}),
    })
    branchInput.value = ''
    commitInput.value = ''
    selectedRecentCommit.value = ''
    pathInput.value = ''
    ElMessage.success(`工作树「${branch}」创建成功`)
    await loadGitDetails(true)
  } catch (error) {
    if (error instanceof UnauthorizedError) return
    ElMessage.error(describeApiError(error))
  } finally {
    creating.value = false
  }
}

function removeWorktree(id: number, branch: string) {
  if (!props.projectId || removeBusy.value) return
  removeTarget.value = { id, branch }
  deleteBranchOnRemove.value = false
  removeDialogVisible.value = true
}

function closeRemoveDialog() {
  if (removeBusy.value) return
  removeDialogVisible.value = false
  removeTarget.value = null
  deleteBranchOnRemove.value = false
}

async function confirmRemoveWorktree() {
  if (!props.projectId || !removeTarget.value || removeBusy.value) return
  const { id, branch } = removeTarget.value
  const deleteBranch = deleteBranchOnRemove.value

  removeBusy.value = true
  try {
    const result = await worktreesStore.remove(props.projectId, id, deleteBranch)
    removeDialogVisible.value = false
    removeTarget.value = null
    deleteBranchOnRemove.value = false

    if (deleteBranch && result && !result.branchDeleted) {
      const reason =
        result.branchError === 'branch_not_merged'
          ? `分支「${branch}」存在未合并提交，已保留`
          : result.branchMessage || `分支「${branch}」未能删除，已保留`
      ElMessage.warning(`工作树「${branch}」已移除；${reason}`)
    } else if (deleteBranch && result?.branchDeleted) {
      const extra = result.branchMessage ? `（${result.branchMessage}）` : ''
      ElMessage.success(`工作树「${branch}」及分支已移除${extra}`)
    } else {
      ElMessage.success(`工作树「${branch}」已移除`)
    }
    await loadGitDetails(true)
  } catch (error) {
    if (error instanceof UnauthorizedError) return
    ElMessage.error(describeApiError(error))
  } finally {
    removeBusy.value = false
  }
}

function formatDate(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (isNaN(date.getTime())) return ''
  return date.toLocaleDateString()
}
</script>

<template>
  <el-dialog
    :model-value="props.visible"
    :title="project ? `${project.name} · 项目设置` : '项目设置'"
    width="820px"
    destroy-on-close
    data-test="project-settings-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="settings-dialog-body" data-test="project-settings-view">
      <!-- Section 1: General Settings -->
      <div class="settings-section">
        <h3 class="section-title">常规信息</h3>
        <div class="section-content">
          <div class="form-row">
            <label class="form-label" for="project-name-input">项目显示名称</label>
            <div class="input-with-action">
              <el-input
                id="project-name-input"
                v-model="nameInput"
                placeholder="项目名称"
                size="default"
              />
              <el-button
                type="primary"
                size="default"
                :loading="nameSaving"
                :disabled="!nameInput.trim() || nameInput.trim() === project?.name"
                @click="saveName"
              >
                保存
              </el-button>
            </div>
          </div>
          <div class="form-row">
            <span class="form-label">磁盘绝对路径</span>
            <code class="path-display">{{ project?.path || '—' }}</code>
          </div>
          <div v-if="project?.isGit" class="git-status-strip" data-test="project-settings-git-status">
            <span
              class="status-badge"
              :class="gitInfo && !gitInfo.isGit ? 'git-badge-warn' : 'git-badge'"
              data-test="project-settings-git-badge"
            >
              {{ gitInfo && !gitInfo.isGit ? 'Git 未识别' : 'Git 仓库' }}
            </span>
            <span class="status-item">
              当前分支: <code>{{ gitLoading ? '…' : (currentBranch || '未检出') }}</code>
            </span>
            <span v-if="gitInfo?.dirty" class="status-item is-dirty">有未提交改动</span>
            <span v-else-if="gitInfo" class="status-item">工作区干净</span>
          </div>
        </div>
      </div>

      <!-- Section 2: Git Worktrees -->
      <div v-if="project?.isGit" class="settings-section">
        <div class="section-head-row">
          <h3 class="section-title">Git 工作树</h3>
          <span class="worktree-count-badge">已创建 {{ worktreeList.length }} 个</span>
        </div>
        <p class="section-desc">
          为并行开发创建独立的检出目录与分支。每个工作树拥有独立的 Agent 会话与文件树，移除工作树不会删除其分支。
        </p>

        <!-- Create Worktree Form -->
        <div class="worktree-create-card">
          <div class="base-type-toggle">
            <span class="form-label">创建方式</span>
            <el-radio-group v-model="createMode" size="small">
              <el-radio-button value="existing" data-test="create-mode-existing">检出已有分支</el-radio-button>
              <el-radio-button value="new" data-test="create-mode-new">新建分支</el-radio-button>
            </el-radio-group>
          </div>

          <template v-if="createMode === 'existing'">
            <div class="form-row">
              <label class="form-label" for="wt-existing-branch">选择本地分支</label>
              <SearchableSelect
                id="wt-existing-branch"
                v-model="existingBranch"
                placeholder="选择已有本地分支"
                no-data-text="没有匹配的本地分支"
                size="default"
                mono-label
                :options="existingBranchOptions"
              />
            </div>

            <div
              v-if="selectedExistingOwner"
              class="branch-occupied-hint"
              data-test="branch-occupied-hint"
            >
              <span class="occupied-text">
                该分支已被占用（{{ ownerKindLabel(selectedExistingOwner.kind) }}）：
                <code>{{ selectedExistingOwner.path }}</code>
              </span>
              <el-button
                type="primary"
                link
                size="small"
                data-test="new-branch-from-occupied-btn"
                @click="switchToNewFromOccupiedBranch"
              >
                基于它新建分支
              </el-button>
            </div>
          </template>

          <template v-else>
            <div class="base-type-toggle">
              <span class="form-label">基准模式</span>
              <el-radio-group v-model="baseType" size="small">
                <el-radio-button value="branch" data-test="base-type-branch">基于分支</el-radio-button>
                <el-radio-button value="commit" data-test="base-type-commit">基于提交 (Commit ID)</el-radio-button>
              </el-radio-group>
            </div>

            <div class="create-fields-grid">
              <div class="form-row">
                <label class="form-label" for="wt-branch-input">
                  新分支名 {{ baseType === 'commit' ? '(可选)' : '' }}
                </label>
                <el-input
                  id="wt-branch-input"
                  v-model="branchInput"
                  :placeholder="baseType === 'commit' ? '例如: wt-7a3f8c1 (留空自动生成)' : '例如: feature/login'"
                  size="default"
                />
              </div>

              <div v-if="baseType === 'branch'" class="form-row">
                <label class="form-label" for="wt-base-branch">基于来源分支</label>
                <SearchableSelect
                  id="wt-base-branch"
                  v-model="baseBranch"
                  placeholder="选择来源分支"
                  no-data-text="没有匹配的分支"
                  size="default"
                  mono-label
                  :options="branchOptions"
                />
              </div>

              <div v-else class="form-row">
                <label class="form-label" for="wt-commit-input">Commit ID</label>
                <div class="commit-input-wrap">
                  <el-input
                    id="wt-commit-input"
                    v-model="commitInput"
                    placeholder="输入 Commit Hash"
                    data-test="worktree-commit-input"
                    size="default"
                  />
                  <select
                    v-if="commits.length > 0"
                    v-model="selectedRecentCommit"
                    class="recent-commit-select"
                    data-test="worktree-recent-commits"
                    @change="onSelectRecentCommit(selectedRecentCommit)"
                  >
                    <option value="">从最近提交选择…</option>
                    <option v-for="c in commits" :key="c.hash" :value="c.hash">
                      [{{ c.shortHash }}] {{ c.message }}
                    </option>
                  </select>
                </div>
              </div>
            </div>
          </template>

          <div class="form-row">
            <label class="form-label" for="wt-path-input">检出目录 (可选)</label>
            <el-input
              id="wt-path-input"
              v-model="pathInput"
              :placeholder="`留空则使用默认路径: ${defaultPathHint}`"
              size="default"
            />
          </div>

          <p v-if="gitBlockedReason" class="worktree-blocked-hint" data-test="worktree-blocked-hint">
            {{ gitBlockedReason }}
          </p>

          <div class="create-action-row">
            <el-button
              type="primary"
              size="default"
              :loading="creating"
              :disabled="!canCreate"
              data-test="worktree-create-btn"
              @click="createWorktree"
            >
              创建工作树
            </el-button>
          </div>
        </div>

        <!-- Worktrees List -->
        <div class="worktree-list-wrapper">
          <div v-if="worktreeList.length === 0" class="empty-state" data-test="worktree-empty">
            <p>还没有工作树。在上方填写分支名即可创建并行工作区。</p>
          </div>

          <ul v-else class="worktree-list" aria-label="已创建的工作树">
            <li
              v-for="wt in worktreeList"
              :key="wt.id"
              class="worktree-item"
              data-test="worktree-row"
              :data-worktree-id="wt.id"
            >
              <div class="wt-info">
                <span class="wt-branch">{{ wt.branch }}</span>
                <span v-if="wt.baseBranch" class="wt-base">基于 {{ wt.baseBranch }}</span>
                <code class="wt-path">{{ wt.path }}</code>
              </div>
              <div class="wt-meta">
                <span v-if="!wt.available" class="badge-missing">路径缺失</span>
                <span class="wt-date">{{ formatDate(wt.createdAt) }}</span>
                <el-button
                  type="danger"
                  link
                  size="small"
                  :disabled="removeBusy"
                  data-test="worktree-remove-btn"
                  @click="removeWorktree(wt.id, wt.branch)"
                >
                  移除
                </el-button>
              </div>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="emit('update:visible', false)">关闭</el-button>
      </div>
    </template>
  </el-dialog>

  <el-dialog
    v-model="removeDialogVisible"
    title="移除 Git 工作树"
    width="460px"
    append-to-body
    :close-on-click-modal="!removeBusy"
    data-test="worktree-remove-dialog"
  >
    <div class="remove-dialog-body">
      <p class="remove-dialog-desc">
        确定移除工作树「<code>{{ removeTarget?.branch }}</code>」吗？磁盘上的工作树目录将被清理。
      </p>
      <el-checkbox
        v-model="deleteBranchOnRemove"
        data-test="worktree-delete-branch-checkbox"
      >
        同时删除分支 <code>{{ removeTarget?.branch }}</code>（使用安全删除 <code>git branch -d</code>，未合并将保留）
      </el-checkbox>
    </div>
    <template #footer>
      <div class="dialog-footer">
        <el-button :disabled="removeBusy" @click="closeRemoveDialog">取消</el-button>
        <el-button
          type="danger"
          :loading="removeBusy"
          data-test="worktree-confirm-remove-btn"
          @click="confirmRemoveWorktree"
        >
          确定移除
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.settings-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: 70vh;
  overflow-y: auto;
}

.settings-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: 4px;
}

.section-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.section-title {
  margin: 0;
  font-size: var(--text-size-13);
  font-weight: 600;
  color: var(--color-text);
}

.section-desc {
  margin: 0;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  line-height: 1.5;
}

.worktree-count-badge {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
}

.form-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.form-label {
  font-size: var(--text-size-11);
  font-weight: 500;
  color: var(--color-text-muted);
}

.input-with-action {
  display: flex;
  gap: 8px;
}

.path-display {
  display: block;
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  padding: 6px 8px;
  border-radius: 3px;
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  color: var(--color-text-muted);
  word-break: break-all;
}

.git-status-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  padding-top: 4px;
}

.git-badge {
  padding: 1px 6px;
  border-radius: 2px;
  background: var(--color-primary-soft, rgba(59, 130, 246, 0.1));
  color: var(--color-primary);
  font-weight: 600;
}

.git-badge-warn {
  padding: 1px 6px;
  border-radius: 2px;
  background: rgba(245, 158, 11, 0.12);
  color: var(--color-warning);
  font-weight: 600;
}

.status-item code {
  font-family: var(--font-mono);
  font-weight: 600;
  color: var(--color-text);
}

.status-item.is-dirty {
  color: var(--color-warning);
}

.worktree-create-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px;
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  border-radius: 4px;
}

.base-type-toggle {
  display: flex;
  align-items: center;
  gap: 10px;
}

.create-fields-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.commit-input-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.recent-commit-select {
  height: 26px;
  padding: 2px 6px;
  border-radius: 3px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-11);
  font-family: var(--font-mono);
  outline: none;
}

.create-action-row {
  display: flex;
  justify-content: flex-end;
}

.worktree-blocked-hint {
  margin: 0;
  font-size: var(--text-size-11);
  line-height: 1.5;
  color: var(--color-warning);
}

.branch-occupied-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 3px;
  background: rgba(245, 158, 11, 0.08);
  border: 1px solid rgba(245, 158, 11, 0.25);
  font-size: var(--text-size-11);
  color: var(--color-warning);
}

.occupied-text {
  min-width: 0;
  word-break: break-all;
}

.occupied-text code {
  font-family: var(--font-mono);
  color: var(--color-text);
}

.remove-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: var(--text-size-13);
  color: var(--color-text);
}

.remove-dialog-desc {
  margin: 0;
  line-height: 1.5;
}

.remove-dialog-desc code,
.remove-dialog-body code {
  font-family: var(--font-mono);
}

.worktree-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.worktree-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: 3px;
  background: var(--color-surface);
}

.wt-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.wt-branch {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.wt-base {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.wt-path {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wt-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.badge-missing {
  font-size: var(--text-size-11);
  padding: 1px 4px;
  border-radius: 2px;
  background: rgba(239, 68, 68, 0.1);
  color: var(--color-danger);
}

.wt-date {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-family: var(--font-mono);
}

.empty-state {
  padding: 20px;
  text-align: center;
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
}

.dialog-footer {
  display: flex;
  justify-content: flex-end;
}
</style>
