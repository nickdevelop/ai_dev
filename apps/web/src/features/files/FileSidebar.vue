<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Folder, Connection } from '@element-plus/icons-vue'
import {
  deleteFile,
  getFileDownloadUrl,
  getFileTree,
  getGitCommits,
  getGitStatus,
  uploadFiles,
} from '../../api/files'
import { findTreeNode, formatBytes, settledNodes } from './fileTreeUtils'
import { useGitChangeActions } from './composables/useGitChangeActions'
import { describeApiError } from '../../api/client'
import { searchProjectFiles } from '../../api/projects'
import { getProjectGitInfo } from '../../api/git'
import { useFileTreeStateStore } from '../../stores/fileTreeState'
import { useProjectsStore } from '../../stores/projects'
import { useWorkspaceDockStore } from '../../stores/workspaceDock'
import { copyToClipboard } from '../../shared/clipboard'
import ContextMenu from '../../shared/components/ContextMenu.vue'
import type { ContextMenuItem } from '../../shared/components/contextMenu'
import SearchableSelect from '../../shared/components/SearchableSelect.vue'
import type { SelectOption } from '../../shared/composables/useSearchableOptions'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import ChangeGroupList from './ChangeGroupList.vue'
import ChangeTree from './ChangeTree.vue'
import { buildChangeGroups, buildChangeTree, formatCommitDate } from './changeTreeUtil'
import FileTree from './FileTree.vue'
import GitCommitBar from './GitCommitBar.vue'
import GitCommitDetailBar from './GitCommitDetailBar.vue'
import SubSessionsPanel from '../workspace/SubSessionsPanel.vue'
import TurnReviewPanel from './TurnReviewPanel.vue'
import type {
  CodeCommentCard,
  FileTreeNode,
  FileTreeMenuTarget,
  GitCommitItem,
  GitFileChangeStatus,
  GitStatusItem,
} from './types'

const props = withDefaults(
  defineProps<{
    projectId: number
    // The session this tree belongs to. Its expansions, tab and search survive the
    // sidebar unmounting when the panel or the tree is collapsed.
    sessionId?: string
    activePath?: string
    // Non-zero scopes every file and git call to one git worktree.
    worktreeId?: number
    // Real working directory for path display and copy.
    directory?: string
    // Current git branch for display
    branch?: string
    // 'full' preserves both sub-tabs; 'changes-only' shows only Git changes (empty for non-Git);
    // 'files-only' shows only the workspace file tree.
    viewMode?: 'full' | 'changes-only' | 'files-only'
  }>(),
  {
    viewMode: 'full',
  },
)

const cacheKey = computed(() => {
  if (!props.sessionId) return undefined
  if (props.viewMode === 'changes-only') return `${props.sessionId}:changes`
  if (props.viewMode === 'files-only') return `${props.sessionId}:files`
  return props.sessionId
})

const treeState = useFileTreeStateStore()
const dockStore = useWorkspaceDockStore()
const saved = cacheKey.value ? treeState.snapshotOf(cacheKey.value) : undefined
const savedData = cacheKey.value ? treeState.dataOf(cacheKey.value) : undefined
// Loaded data is reused only for the same project and worktree it was loaded for.
const restoredData =
  savedData && savedData.projectId === props.projectId && savedData.worktreeId === (props.worktreeId ?? 0)
    ? savedData
    : undefined
// Stored data is copied on the way in and out, so the store never holds the
// reactive tree the sidebar mutates. A node stored mid-load is stored as not
// loading: nothing is loading in the copy.
const copyOf = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T
// A change-tree that was seeded before (restored or already loaded) keeps the
// user's expansions; only a fresh tree expands every directory once.
let changeDirsSeeded = saved !== undefined

const emit = defineEmits<{
  select: [path: string, options?: { mode?: 'view' | 'diff'; commitRef?: string; commitMessage?: string }]
  dragstart: [event: DragEvent, path: string]
  'branch-changed': [branch: string]
  'add-comment': [card: CodeCommentCard]
}>()

const activeTab = ref<'files' | 'sub-sessions' | 'review'>(
  props.viewMode === 'full' && saved?.activeTab === 'sub-sessions' && props.sessionId
    ? 'sub-sessions'
    : props.viewMode === 'full' && saved?.activeTab === 'review' && dockStore.activeReview
      ? 'review'
      : 'files',
)

watch(
  () => dockStore.activeReview?.openSeq,
  (seq) => {
    if (props.viewMode !== 'full') return
    if (seq && dockStore.activeReview) {
      activeTab.value = 'review'
    }
  },
)

watch(
  () => dockStore.activeReview,
  (review) => {
    if (props.viewMode !== 'full') return
    if (!review && activeTab.value === 'review') {
      activeTab.value = 'files'
    }
  },
)
const showCommitView = ref<boolean>(
  props.viewMode === 'changes-only'
    ? true
    : props.viewMode === 'files-only'
      ? false
      : saved?.activeTab === 'changes'
        ? true
        : saved?.activeTab === 'all'
          ? false
          : (saved?.showCommitView ?? false),
)
const isNonGitRepo = ref(false)
const isShowingChanges = computed(
  () =>
    activeTab.value !== 'sub-sessions' &&
    activeTab.value !== 'review' &&
    (props.viewMode === 'changes-only' ||
      (props.viewMode === 'full' && showCommitView.value && !isNonGitRepo.value)),
)
const childSessionCount = computed(() =>
  props.sessionId ? (dockStore.childSessionCounts[props.sessionId] ?? 0) : 0,
)
const changeViewMode = ref<'group' | 'tree'>(saved?.changeViewMode ?? 'group')
const loading = ref(false)
const error = ref('')
const treeNodes = ref<FileTreeNode[]>(restoredData ? copyOf(restoredData.treeNodes) : [])
const gitChanges = ref<GitStatusItem[]>(restoredData ? copyOf(restoredData.gitChanges) : [])
const commits = ref<GitCommitItem[]>(restoredData ? copyOf(restoredData.commits) : [])
const selectedCommit = ref<string>(restoredData?.selectedCommit ?? saved?.selectedCommit ?? '') // empty means working tree
const searchQuery = ref(saved?.searchQuery ?? '')
const searchResults = ref<Array<{ path: string; isDir: boolean }>>([])
const searchLoading = ref(false)
let searchTimer: ReturnType<typeof setTimeout> | undefined

const isStagedGroupExpanded = ref(saved?.isStagedGroupExpanded ?? true)
const isUnstagedGroupExpanded = ref(saved?.isUnstagedGroupExpanded ?? true)
const expandedChangeDirs = ref<Set<string>>(new Set(saved?.expandedChangeDirs ?? []))
const expandedTreePaths = ref<Set<string>>(new Set(saved?.expandedTreePaths ?? []))

// Discard confirmation dialog state
const projectsStore = useProjectsStore()
const currentProject = computed(() => (projectsStore.projects ?? []).find((p) => p.id === props.projectId))
const workspaceDir = computed(() => props.directory || currentProject.value?.path || '')
const localBranch = ref('')
const localAhead = ref(0)
const localBehind = ref(0)
const effectiveBranch = computed(() => props.branch || localBranch.value)

const branchTooltip = computed(() => {
  const branchName = effectiveBranch.value
  const parts: string[] = []
  if (localAhead.value > 0) {
    parts.push(`${localAhead.value} 个提交未推送`)
  }
  if (localBehind.value > 0) {
    parts.push(`${localBehind.value} 个提交未拉取`)
  }
  if (parts.length > 0) {
    return `当前分支: ${branchName} (${parts.join(', ')})`
  }
  return `当前分支: ${branchName}`
})

const isDesktopTerminalAvailable = computed(() => false)

function openTerminalAtWorkspace() {
  const dir = workspaceDir.value
  if (!dir) return
  // terminal removed in v1
}

const {
  discardModalOpen,
  discardConfirmPath,
  discarding,
  onStageFile,
  onUnstageFile,
  onStageAll,
  onUnstageAll,
  onDiscardFile,
  closeDiscardModal,
  onDiscardDialogVisible,
  confirmDiscard,
  onStageAllAndCommit,
} = useGitChangeActions({
  projectId: () => props.projectId,
  worktreeId: () => props.worktreeId,
  error,
  refresh: () => refresh(),
})

const isHistoryCommit = computed(() => Boolean(selectedCommit.value))

/* 提交选择器（SearchableSelect）：第一行 commit shortHash + date、第二行提交信息（单行省略，
   超长自然截断，完整信息在选中后的 GitCommitDetailBar 里）。
 * 空串仍是「工作区未提交变更」的既有语义（它就是 `selectedCommit` 的默认值），
 * el-select 对空值只渲染 placeholder，所以 placeholder 与这一项的文案写成一字不差。 */
const commitOptions = computed<SelectOption<string>[]>(() => [
  { value: '', label: '当前工作区变更（未提交）' },
  ...commits.value.map((c) => {
    const dateText = formatCommitDate(c.date, c.timestamp)
    return {
      value: c.hash,
      label: dateText ? `${c.shortHash} · ${dateText}` : c.shortHash,
      sublabel: c.message,
    }
  }),
])

const gitChangesMap = computed(() => {
  const map = new Map<string, GitFileChangeStatus>()
  for (const item of gitChanges.value) {
    map.set(item.path, item.status)
  }
  return map
})

const selectedCommitItem = computed<GitCommitItem | undefined>(() => {
  if (!selectedCommit.value) return undefined
  return commits.value.find((item) => item.hash === selectedCommit.value)
})

const currentCommitMessage = computed(() => {
  return selectedCommitItem.value?.message || ''
})

const displayChanges = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return gitChanges.value
  return gitChanges.value.filter((item) => item.path.toLowerCase().includes(q))
})

// Staged and unstaged partitioning for working directory
const stagedItems = computed(() => {
  if (isHistoryCommit.value) return []
  return displayChanges.value.filter((item) => Boolean(item.staged))
})

const unstagedItems = computed(() => {
  if (isHistoryCommit.value) return displayChanges.value
  return displayChanges.value.filter((item) => !item.staged)
})

const stagedTreeResult = computed(() => {
  return buildChangeTree(stagedItems.value)
})

const unstagedTreeResult = computed(() => {
  return buildChangeTree(unstagedItems.value)
})

const historyTreeResult = computed(() => {
  return buildChangeTree(displayChanges.value)
})

const stagedGroupResult = computed(() => {
  return buildChangeGroups(stagedItems.value)
})

const unstagedGroupResult = computed(() => {
  return buildChangeGroups(unstagedItems.value)
})

const historyGroupResult = computed(() => {
  return buildChangeGroups(displayChanges.value)
})

// Keeps the loaded data for the next open of this session's tree.
function persistData() {
  if (!cacheKey.value) return
  treeState.saveData(cacheKey.value, {
    projectId: props.projectId,
    worktreeId: props.worktreeId ?? 0,
    selectedCommit: selectedCommit.value,
    treeNodes: copyOf(settledNodes(treeNodes.value)),
    gitChanges: copyOf(gitChanges.value),
    commits: copyOf(commits.value),
  })
}

async function refresh() {
  if (!props.projectId) return
  loading.value = true
  error.value = ''
  try {
    const needTree = props.viewMode !== 'changes-only'
    const needCommits = props.viewMode !== 'files-only'
    const [tree, status, recentCommits, gitInfo] = await Promise.all([
      needTree ? getFileTree(props.projectId, undefined, props.worktreeId) : Promise.resolve([]),
      getGitStatus(props.projectId, selectedCommit.value, props.worktreeId).catch(() => []),
      needCommits ? getGitCommits(props.projectId, 20, props.worktreeId).catch(() => []) : Promise.resolve([]),
      getProjectGitInfo(props.projectId, props.worktreeId).catch(() => null),
    ])
    if (needTree) {
      treeNodes.value = tree
    }
    gitChanges.value = status
    if (needCommits) {
      commits.value = recentCommits
    }
    if (gitInfo !== null) {
      isNonGitRepo.value = gitInfo.isGit === false
      localBranch.value = gitInfo.branch || ''
      if (isNonGitRepo.value && props.viewMode === 'full') {
        showCommitView.value = false
        selectedCommit.value = ''
      }
    } else {
      isNonGitRepo.value = false
    }
    localAhead.value = gitInfo?.ahead || 0
    localBehind.value = gitInfo?.behind || 0
    updateExpandedChangeDirs()
    // The children are loaded through the reactive nodes: writing to the raw
    // response would leave the view showing the loading state.
    if (needTree) {
      await loadExpandedChildren(treeNodes.value)
    }
    persistData()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载文件失败'
  } finally {
    loading.value = false
  }
}

async function loadCommitChanges() {
  if (!props.projectId) return
  loading.value = true
  error.value = ''
  try {
    const status = await getGitStatus(props.projectId, selectedCommit.value, props.worktreeId)
    gitChanges.value = status
    updateExpandedChangeDirs()
    persistData()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '加载变更失败'
  } finally {
    loading.value = false
  }
}

function updateExpandedChangeDirs() {
  if (changeDirsSeeded) return
  changeDirsSeeded = true
  const { allDirPaths } = buildChangeTree(gitChanges.value)
  const { allGroupPaths } = buildChangeGroups(gitChanges.value)
  expandedChangeDirs.value = new Set([...allDirPaths, ...allGroupPaths])
}

function toggleTreePath(path: string) {
  const next = new Set(expandedTreePaths.value)
  if (next.has(path)) {
    next.delete(path)
  } else {
    next.add(path)
  }
  expandedTreePaths.value = next
}

// A refresh replaces the nodes, so the children of directories the user has
// open are fetched again; otherwise those directories would show as empty.
async function loadExpandedChildren(nodes: FileTreeNode[]) {
  for (const node of nodes) {
    if (!node.isDir || !expandedTreePaths.value.has(node.path)) continue
    if (!node.loaded) await onLoadChildren(node)
    if (node.children && node.children.length > 0) await loadExpandedChildren(node.children)
  }
}

function toggleChangeDir(dirPath: string) {
  const next = new Set(expandedChangeDirs.value)
  if (next.has(dirPath)) {
    next.delete(dirPath)
  } else {
    next.add(dirPath)
  }
  expandedChangeDirs.value = next
}

function toggleAllChangeDirs() {
  const allDirs =
    changeViewMode.value === 'group'
      ? isHistoryCommit.value
        ? historyGroupResult.value.allGroupPaths
        : [...stagedGroupResult.value.allGroupPaths, ...unstagedGroupResult.value.allGroupPaths]
      : isHistoryCommit.value
        ? historyTreeResult.value.allDirPaths
        : [...stagedTreeResult.value.allDirPaths, ...unstagedTreeResult.value.allDirPaths]
  if (allDirs.length > 0 && allDirs.every((d) => expandedChangeDirs.value.has(d))) {
    expandedChangeDirs.value = new Set()
  } else {
    expandedChangeDirs.value = new Set(allDirs)
  }
}

function toggleChangeViewMode() {
  changeViewMode.value = changeViewMode.value === 'group' ? 'tree' : 'group'
}

async function onLoadChildren(node: FileTreeNode) {
  if (node.loading || node.loaded) return
  node.loading = true
  try {
    const children = await getFileTree(props.projectId, node.path, props.worktreeId)
    node.children = children
    node.loaded = true
    persistData()
  } catch (err) {
    console.error('Failed to load sub-directory files:', err)
  } finally {
    node.loading = false
  }
}

// Git Stage / Unstage / Discard handlers are delegated to useGitChangeActions.

// The first run keeps a restored session's commit, tree and tab; a later switch
// of project or worktree starts from a clean state.
let initialized = false
watch(
  () => [props.projectId, props.worktreeId],
  () => {
    if (initialized) {
      selectedCommit.value = ''
      changeDirsSeeded = false
      expandedTreePaths.value = new Set()
      void refresh()
      return
    }
    initialized = true
    // Reopening a tree whose data is still in memory shows it at once, with no
    // request; the refresh button and the session's turn end load it again. A
    // directory that was open but had not finished loading is fetched now.
    if (restoredData) void loadExpandedChildren(treeNodes.value)
    else void refresh()
  },
  { immediate: true },
)

watch(
  () => ({
    activeTab: activeTab.value,
    showCommitView: showCommitView.value,
    changeViewMode: changeViewMode.value,
    selectedCommit: selectedCommit.value,
    searchQuery: searchQuery.value,
    isStagedGroupExpanded: isStagedGroupExpanded.value,
    isUnstagedGroupExpanded: isUnstagedGroupExpanded.value,
    expandedChangeDirs: [...expandedChangeDirs.value],
    expandedTreePaths: [...expandedTreePaths.value],
  }),
  (snapshot) => {
    if (cacheKey.value) treeState.save(cacheKey.value, snapshot)
  },
)

watch(selectedCommit, () => {
  changeDirsSeeded = false
  void loadCommitChanges()
})

async function silentRefreshChanges() {
  if (!props.projectId || selectedCommit.value) return
  try {
    const [status, gitInfo] = await Promise.all([
      getGitStatus(props.projectId, '', props.worktreeId).catch(() => null),
      getProjectGitInfo(props.projectId, props.worktreeId).catch(() => null),
    ])
    if (status) {
      gitChanges.value = status
      updateExpandedChangeDirs()
      persistData()
    }
    if (gitInfo) {
      isNonGitRepo.value = !gitInfo.isGit
      if (isNonGitRepo.value && props.viewMode === 'full') {
        showCommitView.value = false
        selectedCommit.value = ''
      }
    }
  } catch {
    // Best-effort silent refresh on turn changes.
  }
}

watch(
  () => dockStore.scopeRevision(props.projectId, props.worktreeId ?? 0),
  (rev, prev) => {
    if (rev > 0 && rev !== prev && !selectedCommit.value) {
      void silentRefreshChanges()
    }
  },
)

watch(searchQuery, (newQuery) => {
  const q = newQuery.trim()
  if (searchTimer) clearTimeout(searchTimer)
  if (!q) {
    searchResults.value = []
    searchLoading.value = false
    return
  }
  searchLoading.value = true
  searchTimer = setTimeout(async () => {
    try {
      const resp = await searchProjectFiles(props.projectId, q, 50, props.worktreeId)
      if (searchQuery.value.trim() === q) {
        searchResults.value = resp.files || []
      }
    } catch {
      searchResults.value = []
    } finally {
      if (searchQuery.value.trim() === q) {
        searchLoading.value = false
      }
    }
  }, 150)
})

function onSelectChangeFile(path: string) {
  emit('select', path, {
    mode: 'diff',
    commitRef: selectedCommit.value || undefined,
    commitMessage: currentCommitMessage.value || undefined,
  })
}

function onSelectAllFile(path: string) {
  emit('select', path, { mode: 'view' })
}

function onDragStart(event: DragEvent, path: string) {
  emit('dragstart', event, path)
}

// Upload file handling
const fileInputRef = ref<HTMLInputElement | null>(null)
const uploadTargetDir = ref('')
const uploading = ref(false)
const uploadPercent = ref(0)
const uploadLoaded = ref(0)
const uploadTotal = ref(0)
const uploadError = ref('')
const uploadFilesList = ref<{ name: string; size: number }[]>([])

function triggerUpload(dir = '') {
  uploadTargetDir.value = dir
  if (fileInputRef.value) {
    fileInputRef.value.value = ''
    fileInputRef.value.click()
  }
}

async function onFilesSelected(event: Event) {
  const target = event.target as HTMLInputElement
  const files = target.files
  if (!files || files.length === 0 || !props.projectId) return

  uploading.value = true
  uploadError.value = ''
  uploadPercent.value = 0
  uploadLoaded.value = 0
  uploadTotal.value = 0
  uploadFilesList.value = Array.from(files).map((f) => ({ name: f.name, size: f.size }))

  try {
    await uploadFiles(
      props.projectId,
      files,
      uploadTargetDir.value,
      props.worktreeId,
      (progress) => {
        uploadPercent.value = progress.percent
        uploadLoaded.value = progress.loaded
        uploadTotal.value = progress.total
      },
    )
    uploadPercent.value = 100
    await refresh()
    setTimeout(() => {
      if (!uploadError.value) {
        uploading.value = false
        uploadFilesList.value = []
      }
    }, 600)
  } catch (err) {
    uploadError.value = describeApiError(err, err instanceof Error ? err.message : '上传文件失败')
    uploading.value = false
  } finally {
    uploadTargetDir.value = ''
    target.value = ''
  }
}

// Download file handling
function onDownloadFile(path: string) {
  if (!props.projectId || !path) return
  const url = getFileDownloadUrl(props.projectId, path, props.worktreeId)
  const a = document.createElement('a')
  a.href = url
  a.download = path.split('/').pop() || 'download'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

// Delete file/folder handling
const deleteModalOpen = ref(false)
const deleteConfirmPath = ref('')
const deleteConfirmIsDir = ref(false)
const deleting = ref(false)

function onDeleteFile(path: string, isDir: boolean) {
  deleteConfirmPath.value = path
  deleteConfirmIsDir.value = isDir
  deleteModalOpen.value = true
}

function closeDeleteModal() {
  if (deleting.value) return
  deleteModalOpen.value = false
  deleteConfirmPath.value = ''
  deleteConfirmIsDir.value = false
}

// Same guarded close as the cancel button, for the library's header close icon.
function onDeleteDialogVisible(visible: boolean) {
  if (!visible) closeDeleteModal()
}

async function confirmDelete() {
  if (!props.projectId || !deleteConfirmPath.value) return
  deleting.value = true
  error.value = ''
  try {
    await deleteFile(props.projectId, deleteConfirmPath.value, props.worktreeId)
    deleteModalOpen.value = false
    deleteConfirmPath.value = ''
    deleteConfirmIsDir.value = false
    await refresh()
  } catch (err) {
    error.value = err instanceof Error ? err.message : '删除失败'
  } finally {
    deleting.value = false
  }
}

// --- Tree context menu -------------------------------------------------------
// A tree row carries no buttons of its own: a right click reports the node and
// the cursor, and the items below bind the very handlers the row used to expose,
// plus opening the node and copying its path.
type SidebarMenuTarget = FileTreeMenuTarget & { scope?: 'tree' | 'change' }

const treeMenu = ref<SidebarMenuTarget | null>(null)

function openChangeMenu(anchor: { path: string; x: number; y: number }) {
  treeMenu.value = { path: anchor.path, isDir: false, x: anchor.x, y: anchor.y, scope: 'change' }
}

// Absolute path of a tree node: the workspace directory this sidebar is scoped
// to, joined without doubling separators. Empty when the directory is unknown,
// which is what greys the item out.
function workspacePathOf(path: string): string {
  const base = workspaceDir.value.replace(/\/+$/, '')
  if (!base) return ''
  return `${base}/${path.replace(/^\/+/, '')}`
}

async function copyTreeNodePath(path: string, absolute: boolean) {
  const value = absolute ? workspacePathOf(path) : path
  if (!value) return
  const copied = await copyToClipboard(value)
  if (copied) ElMessage.success(`已复制${absolute ? '绝对' : '相对'}路径`)
  else ElMessage.error('复制失败')
}

// Same as clicking the row: a directory that was never opened is fetched first,
// otherwise it would expand into an empty one.
async function toggleTreeNodeFromMenu(path: string) {
  if (!expandedTreePaths.value.has(path)) {
    const node = findTreeNode(treeNodes.value, path)
    if (node && !node.loaded && (!node.children || node.children.length === 0)) {
      await onLoadChildren(node)
    }
  }
  toggleTreePath(path)
}

const treeMenuItems = computed<ContextMenuItem[]>(() => {
  const target = treeMenu.value
  if (!target) return []
  const path = target.path
  const copyItems: ContextMenuItem[] = [
    { label: '复制相对路径', icon: 'copy', onSelect: () => copyTreeNodePath(path, false) },
    {
      label: '复制绝对路径',
      icon: 'copy',
      disabled: !workspaceDir.value,
      onSelect: () => copyTreeNodePath(path, true),
    },
  ]
  if (target.scope === 'change') {
    return copyItems
  }
  if (target.isDir) {
    return [
      {
        label: expandedTreePaths.value.has(path) ? '折叠' : '展开',
        icon: 'folder',
        onSelect: () => toggleTreeNodeFromMenu(path),
      },
      { label: '上传到此目录', icon: 'upload', disabled: uploading.value, onSelect: () => triggerUpload(path) },
      ...copyItems,
      {
        label: '删除目录',
        icon: 'trash',
        danger: true,
        divider: true,
        onSelect: () => onDeleteFile(path, true),
      },
    ]
  }
  return [
    { label: '打开', icon: 'open', onSelect: () => onSelectAllFile(path) },
    { label: '下载', icon: 'download', onSelect: () => onDownloadFile(path) },
    ...copyItems,
    { label: '删除文件', icon: 'trash', danger: true, divider: true, onSelect: () => onDeleteFile(path, false) },
  ]
})
</script>

<template>
  <div class="file-sidebar flex flex-col h-full bg-platform-surface border-r border-platform-border overflow-hidden select-none" data-test="file-sidebar">
    <!-- Hidden file input for uploads -->
    <input
      ref="fileInputRef"
      type="file"
      multiple
      class="hidden"
      @change="onFilesSelected"
    />

    <!-- Row 1: Pure tab bar (tab switching only) -->
    <div
      v-if="props.viewMode === 'full'"
      class="sidebar-header flex items-center px-2 py-1.5 border-b border-platform-border bg-platform-surface-muted shrink-0 gap-1.5 min-w-0"
    >
      <div class="sidebar-tabs flex items-center gap-1.5 min-w-0 flex-1">
        <button
          type="button"
          class="sidebar-tab inline-flex items-center gap-1 px-2 h-6 rounded text-xs font-medium transition-colors cursor-pointer shrink-0"
          :class="[
            activeTab === 'files'
              ? 'is-active text-platform-accent bg-platform-surface font-semibold'
              : 'text-platform-text-muted hover:text-platform-text hover:bg-platform-surface-muted',
          ]"
          data-test="tab-files"
          @click="activeTab = 'files'"
        >
          文件
        </button>
        <button
          v-if="props.sessionId"
          type="button"
          class="sidebar-tab inline-flex items-center gap-1 px-2 h-6 rounded text-xs font-medium transition-colors cursor-pointer shrink-0"
          :class="[
            activeTab === 'sub-sessions'
              ? 'is-active text-platform-accent bg-platform-surface font-semibold'
              : 'text-platform-text-muted hover:text-platform-text hover:bg-platform-surface-muted',
          ]"
          title="子会话（已召唤的 AI 员工清单与只读对话详情）"
          data-test="tab-sub-sessions"
          @click="activeTab = 'sub-sessions'"
        >
          <el-icon :size="12"><Connection /></el-icon>
          <span>子会话</span>
          <span
            v-if="childSessionCount > 0"
            class="sub-tab-badge font-mono"
          >
            {{ childSessionCount }}
          </span>
        </button>

        <!-- Non-pinned Review tab (shown when activeReview is open) -->
        <div
          v-if="dockStore.activeReview"
          class="sidebar-tab sidebar-tab-closable inline-flex items-center gap-1 px-2 h-6 rounded text-xs font-medium transition-colors cursor-pointer shrink-0"
          :class="[
            activeTab === 'review'
              ? 'is-active text-platform-accent bg-platform-surface font-semibold'
              : 'text-platform-text-muted hover:text-platform-text hover:bg-platform-surface-muted',
          ]"
          role="tab"
          :aria-selected="activeTab === 'review'"
          title="本轮变更 Review"
          data-test="tab-turn-review"
          @click="activeTab = 'review'"
        >
          <span>Review</span>
          <button
            type="button"
            class="sidebar-tab-close inline-flex items-center justify-center w-3.5 h-3.5 rounded text-platform-text-muted hover:text-platform-text cursor-pointer"
            title="关闭 Review 标签"
            aria-label="关闭 Review 标签"
            data-test="close-turn-review-tab"
            @click.stop="dockStore.closeTurnReview()"
          >
            <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <line x1="3" y1="3" x2="13" y2="13" />
              <line x1="13" y1="3" x2="3" y2="13" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <!-- Row 2: Tab context info & actions (Path + Terminal + Branch + Upload + Refresh) -->
    <div
      v-if="activeTab !== 'sub-sessions' && activeTab !== 'review'"
      class="sidebar-info-bar flex items-center justify-between px-2 py-1.5 border-b border-platform-border bg-platform-surface-muted shrink-0 gap-1.5 min-w-0"
    >
      <div class="flex items-center gap-1.5 min-w-0 flex-1">
        <!-- 项目路径：显示全，位置不够显示...，移除复制按钮 -->
        <span
          v-if="workspaceDir"
          class="workdir-path text-2xs font-mono text-platform-text-muted truncate min-w-0"
          :title="workspaceDir"
          data-test="workdir-path"
        >
          {{ workspaceDir }}
        </span>

        <!-- 打开服务器终端按钮：仅在桌面端且非独立文件树面板模式下显示 -->
        <button
          v-if="isDesktopTerminalAvailable && workspaceDir && props.viewMode !== 'files-only'"
          type="button"
          class="open-terminal-btn inline-flex items-center justify-center w-6 h-6 rounded text-platform-text-muted hover:text-platform-text hover:bg-platform-surface-muted transition-colors cursor-pointer shrink-0"
          title="打开服务器终端并定位到该目录"
          aria-label="打开服务器终端并定位到该目录"
          data-test="open-terminal-btn"
          @click.stop="openTerminalAtWorkspace"
        >
          <svg
            viewBox="0 0 16 16"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
          >
            <path d="M3 4.5l3.5 3.5L3 11.5M8.5 11.5h4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <!-- 当前分支：纯只读 label 标识当前分支，不允许选择切换 -->
        <span
          v-if="effectiveBranch"
          class="branch-chip inline-flex items-center gap-1 h-6 px-2 rounded text-xs font-mono font-medium text-platform-text bg-platform-surface border border-platform-border shrink-0 max-w-[12.5rem] select-none"
          :title="branchTooltip"
          data-test="git-branch"
        >
          <svg
            class="shrink-0 text-platform-text-muted"
            viewBox="0 0 16 16"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
          >
            <circle cx="4" cy="4" r="2" />
            <circle cx="4" cy="12" r="2" />
            <circle cx="12" cy="7" r="2" />
            <path d="M4 6v4M4 8c2 0 4-1 4-1s2 0 4 0" />
          </svg>
          <span class="truncate">{{ effectiveBranch }}</span>
          <span
            v-if="localAhead > 0 || localBehind > 0"
            class="branch-sync inline-flex items-center gap-1 shrink-0 text-2xs font-semibold"
            data-test="git-sync-status"
          >
            <span
              v-if="localAhead > 0"
              class="text-platform-info"
              title="有本地提交未推送"
            >
              ↑{{ localAhead }}
            </span>
            <span
              v-if="localBehind > 0"
              class="text-platform-warning"
              title="有远程提交未拉取"
            >
              ↓{{ localBehind }}
            </span>
          </span>
        </span>
      </div>

      <div v-if="!(props.viewMode === 'changes-only' && isNonGitRepo)" class="flex items-center gap-1 shrink-0">
        <!-- Toggle between file tree and git commit/changes view for Git repositories -->
        <el-checkbox
          v-if="props.viewMode === 'full' && !isNonGitRepo"
          v-model="showCommitView"
          size="small"
          class="commit-view-checkbox shrink-0 mr-1"
          data-test="toggle-commit-view-checkbox"
          title="勾选查看 Git 提交记录与变更，取消勾选返回所有文件树"
        >
          提交记录
        </el-checkbox>

        <!-- Upload file button in file tree view -->
        <button
          v-if="!isShowingChanges"
          type="button"
          class="upload-btn inline-flex items-center justify-center w-6 h-6 rounded text-platform-text-muted hover:text-platform-text hover:bg-platform-surface-muted transition-colors cursor-pointer"
          title="上传文件到工作区"
          aria-label="上传文件到工作区"
          :disabled="uploading"
          @click="triggerUpload('')"
        >
          <svg
            class="w-3.5 h-3.5"
            :class="{ 'animate-spin': uploading }"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
          >
            <path d="M8 11V2M4 5l4-3 4 3M2 13h12" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <button
          type="button"
          class="refresh-btn inline-flex items-center justify-center w-6 h-6 rounded text-platform-text-muted hover:text-platform-text hover:bg-platform-surface-muted transition-colors cursor-pointer"
          title="刷新文件树"
          aria-label="刷新文件树"
          :disabled="loading"
          @click="refresh"
        >
          <svg
            class="w-3.5 h-3.5"
            :class="{ 'animate-spin': loading }"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
          >
            <path d="M13.5 8a5.5 5.5 0 11-1.3-3.5L14 3m0 0v4m0-4h-4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </div>

    <!-- Turn Review sub-tab view (kept alive while open so cached diffs survive tab switches) -->
    <div
      v-if="props.viewMode === 'full' && dockStore.activeReview"
      v-show="activeTab === 'review'"
      class="turn-review-container flex-1 min-h-0 flex flex-col overflow-hidden"
      data-test="turn-review-container"
    >
      <TurnReviewPanel
        :project-id="dockStore.activeReview.projectId"
        :worktree-id="dockStore.activeReview.worktreeId"
        :session-id="dockStore.activeReview.sessionId"
        :turn-id="dockStore.activeReview.turnId"
        :active-path="dockStore.activeReview.activePath"
        :open-seq="dockStore.activeReview.openSeq"
        @select-path="(p) => dockStore.setActiveReviewPath(p)"
        @add-comment="emit('add-comment', $event)"
      />
    </div>

    <!-- Sub-sessions sub-tab view (Read-only summoned AI employees & child sessions) -->
    <template v-if="activeTab !== 'review'">
    <div
      v-if="activeTab === 'sub-sessions' && props.sessionId"
      class="sub-sessions-container flex-1 min-h-0 flex flex-col overflow-hidden"
      data-test="workspace-sub-sessions-pane"
    >
      <SubSessionsPanel
        :project-id="props.projectId"
        :session-id="props.sessionId"
      />
    </div>

    <!-- Non-Git project in changes-only mode: keep header path visible, show empty state in body -->
    <div
      v-else-if="props.viewMode === 'changes-only' && isNonGitRepo"
      class="non-git-empty flex-1 min-h-0 flex items-center justify-center p-4 text-center"
      data-test="non-git-empty"
    >
      <ListEmptyState
        state="empty"
        :icon="Folder"
        title="当前目录非 Git 仓库"
        hint="只有 Git 仓库才会产生工作区变更列表。"
      />
    </div>

    <template v-else>
    <!-- Commit / Changes View: Commit Selector -->
    <div v-if="isShowingChanges" class="commit-selector-box px-2 py-1.5 border-b border-platform-border bg-platform-surface-muted shrink-0">
      <div class="flex items-center gap-1.5 w-full">
        <SearchableSelect
          v-model="selectedCommit"
          class="commit-select flex-1"
          data-test="commit-select"
          size="small"
          title="选择查看提交变更"
          placeholder="当前工作区变更（未提交）"
          no-data-text="暂无最近提交"
          mono-label
          :options="commitOptions"
        />
        <button
          type="button"
          class="view-mode-toggle-btn text-2xs px-1.5 py-1 text-platform-text-muted hover:text-platform-text hover:bg-platform-surface rounded shrink-0 font-mono transition-colors cursor-pointer"
          data-test="change-view-mode-btn"
          :title="changeViewMode === 'group' ? '当前：按文件夹分组，点击切换为树形展示' : '当前：树形展示，点击切换为按文件夹分组'"
          @click="toggleChangeViewMode"
        >
          {{ changeViewMode === 'group' ? '分组' : '树形' }}
        </button>
        <button
          type="button"
          class="collapse-toggle-btn text-2xs px-1.5 py-1 text-platform-text-muted hover:text-platform-text hover:bg-platform-surface-muted rounded shrink-0 font-mono transition-colors"
          :title="expandedChangeDirs.size > 0 ? '全部折叠' : '全部展开'"
          @click="toggleAllChangeDirs"
        >
          {{ expandedChangeDirs.size > 0 ? '折叠' : '展开' }}
        </button>
      </div>
    </div>

    <!-- Search filter input -->
    <div class="search-box relative px-2 py-1.5 border-b border-platform-border shrink-0">
      <input
        v-model="searchQuery"
        type="text"
        class="w-full text-xs px-2 py-1 pr-6 rounded border border-platform-border bg-platform-surface text-platform-text placeholder:text-platform-text-muted focus:outline-none focus:border-platform-primary font-mono"
        placeholder="搜索文件…"
      />
      <button
        v-if="searchQuery"
        type="button"
        class="absolute right-3.5 top-1/2 -translate-y-1/2 text-platform-text-muted hover:text-platform-text text-xs cursor-pointer inline-flex items-center justify-center w-4 h-4 rounded"
        title="清空搜索"
        @click="searchQuery = ''"
      >
        <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="3" y1="3" x2="13" y2="13" />
          <line x1="13" y1="3" x2="3" y2="13" />
        </svg>
      </button>
    </div>

    <!-- Upload Progress / Error Card with scrollable list and progress bar -->
    <div
      v-if="uploading || uploadError"
      class="upload-progress-card m-2 p-2 rounded border border-platform-border bg-platform-surface-muted flex flex-col gap-2 shrink-0 transition-all"
      data-test="upload-progress-card"
    >
      <div class="flex items-center justify-between gap-1 text-xs font-medium">
        <div class="flex items-center gap-1.5 min-w-0">
          <svg
            v-if="uploading"
            class="w-3.5 h-3.5 text-platform-primary animate-spin shrink-0"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path d="M8 2a6 6 0 1 0 6 6" stroke-linecap="round" />
          </svg>
          <svg
            v-else-if="uploadError"
            class="w-3.5 h-3.5 text-platform-danger shrink-0"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <circle cx="8" cy="8" r="7" />
            <line x1="8" y1="4" x2="8" y2="9" />
            <circle cx="8" cy="12" r="0.5" fill="currentColor" />
          </svg>
          <span class="truncate text-platform-text">
            {{ uploading ? (uploadPercent === 100 ? '正在保存文件…' : '正在上传文件…') : '上传失败' }}
          </span>
        </div>

        <button
          v-if="!uploading"
          type="button"
          class="text-platform-text-muted hover:text-platform-text p-0.5 rounded cursor-pointer"
          title="关闭"
          aria-label="关闭提示"
          @click="uploadError = ''; uploadFilesList = []"
        >
          <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
            <line x1="3" y1="3" x2="13" y2="13" />
            <line x1="13" y1="3" x2="3" y2="13" />
          </svg>
        </button>
      </div>

      <!-- File list with scrollbar ("滚动体") -->
      <div
        v-if="uploadFilesList.length > 0"
        class="upload-file-list max-h-24 overflow-y-auto flex flex-col gap-1 pr-1 font-mono text-2xs text-platform-text-muted"
        data-test="upload-file-list"
      >
        <div
          v-for="(f, idx) in uploadFilesList"
          :key="idx"
          class="flex items-center justify-between gap-2 py-0.5"
        >
          <span class="truncate" :title="f.name">{{ f.name }}</span>
          <span class="shrink-0 text-platform-text-muted">{{ formatBytes(f.size) }}</span>
        </div>
      </div>

      <!-- Progress bar ("进度条") -->
      <div v-if="uploading" class="flex flex-col gap-1" data-test="upload-progress-bar">
        <el-progress
          :percentage="uploadPercent"
          :stroke-width="4"
          :show-text="false"
        />
        <div class="flex items-center justify-between text-2xs font-mono text-platform-text-muted">
          <span>{{ uploadTotal > 0 ? `${formatBytes(uploadLoaded)} / ${formatBytes(uploadTotal)}` : '' }}</span>
          <span class="font-semibold text-platform-text">{{ uploadPercent }}%</span>
        </div>
      </div>

      <!-- Error message -->
      <div v-if="uploadError" class="text-xs text-platform-danger leading-relaxed break-all" data-test="upload-error-msg">
        {{ uploadError }}
      </div>
    </div>

    <!-- Content body -->
    <div class="sidebar-body flex-1 min-h-0 overflow-y-auto p-1.5">
      <div v-if="loading && treeNodes.length === 0 && gitChanges.length === 0" class="state-message text-center py-6 text-xs text-platform-text-muted">
        正在读取文件…
      </div>
      <div v-else-if="error" class="state-error text-center py-4 px-2 text-xs text-platform-danger flex flex-col gap-2 items-center">
        <span>{{ error }}</span>
        <button type="button" class="px-2 py-0.5 rounded border border-platform-danger bg-platform-danger-soft text-platform-danger text-xs cursor-pointer" @click="refresh">重试</button>
      </div>

      <!-- Changes view (Tree layout) -->
      <div v-else-if="isShowingChanges" class="changes-list flex flex-col gap-2">
        <div v-if="displayChanges.length === 0" class="state-message text-center py-6 text-xs text-platform-text-muted">
          {{ searchQuery ? '未找到匹配的变更文件' : selectedCommit ? '该提交无文件变更' : '工作区当前无变更' }}
        </div>

        <!-- History Commit Mode -->
        <div v-else-if="isHistoryCommit" class="change-tree-container">
          <ChangeGroupList
            v-if="changeViewMode === 'group'"
            :groups="historyGroupResult.groups"
            :active-path="props.activePath"
            :expanded-paths="expandedChangeDirs"
            :is-staged="false"
            :show-actions="false"
            @select="onSelectChangeFile"
            @toggle="toggleChangeDir"
            @dragstart="onDragStart"
            @menu="openChangeMenu"
          />
          <ChangeTree
            v-else
            :nodes="historyTreeResult.tree"
            :active-path="props.activePath"
            :expanded-paths="expandedChangeDirs"
            :is-staged="false"
            :show-actions="false"
            @select="onSelectChangeFile"
            @toggle="toggleChangeDir"
            @dragstart="onDragStart"
            @menu="openChangeMenu"
          />
        </div>

        <!-- Working Directory Mode: Staged & Changes partitions -->
        <div v-else class="flex flex-col gap-2">
          <!-- Section 1: Staged Changes -->
          <div v-if="stagedItems.length > 0" class="staged-group flex flex-col">
            <div
              class="group-header flex items-center justify-between h-6 px-1.5 rounded bg-platform-surface-muted text-xs font-mono font-medium text-platform-text cursor-pointer"
              @click="isStagedGroupExpanded = !isStagedGroupExpanded"
            >
              <div class="flex items-center gap-1.5">
                <svg
                  class="w-3 h-3 text-platform-text-muted transition-transform duration-150"
                  :class="{ 'rotate-90': isStagedGroupExpanded }"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <polygon points="5 3 11 8 5 13" />
                </svg>
                <span>已暂存的更改</span>
                <span class="text-2xs text-platform-text-muted font-mono">({{ stagedItems.length }})</span>
              </div>
              <button
                type="button"
                class="unstage-all-btn p-0.5 rounded text-platform-text-muted hover:text-platform-text hover:bg-platform-surface transition-colors"
                title="取消暂存所有更改"
                @click.stop="onUnstageAll"
              >
                <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="3" y1="8" x2="13" y2="8" />
                </svg>
              </button>
            </div>

            <div v-if="isStagedGroupExpanded" class="staged-tree-body mt-1">
              <ChangeGroupList
                v-if="changeViewMode === 'group'"
                :groups="stagedGroupResult.groups"
                :active-path="props.activePath"
                :expanded-paths="expandedChangeDirs"
                :is-staged="true"
                :show-actions="true"
                @select="onSelectChangeFile"
                @toggle="toggleChangeDir"
                @dragstart="onDragStart"
                @unstage="onUnstageFile"
                @menu="openChangeMenu"
              />
              <ChangeTree
                v-else
                :nodes="stagedTreeResult.tree"
                :active-path="props.activePath"
                :expanded-paths="expandedChangeDirs"
                :is-staged="true"
                :show-actions="true"
                @select="onSelectChangeFile"
                @toggle="toggleChangeDir"
                @dragstart="onDragStart"
                @unstage="onUnstageFile"
                @menu="openChangeMenu"
              />
            </div>
          </div>

          <!-- Section 2: Unstaged Changes -->
          <div v-if="unstagedItems.length > 0" class="unstaged-group flex flex-col">
            <div
              class="group-header flex items-center justify-between h-6 px-1.5 rounded bg-platform-surface-muted text-xs font-mono font-medium text-platform-text cursor-pointer"
              @click="isUnstagedGroupExpanded = !isUnstagedGroupExpanded"
            >
              <div class="flex items-center gap-1.5">
                <svg
                  class="w-3 h-3 text-platform-text-muted transition-transform duration-150"
                  :class="{ 'rotate-90': isUnstagedGroupExpanded }"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <polygon points="5 3 11 8 5 13" />
                </svg>
                <span>更改</span>
                <span class="text-2xs text-platform-text-muted font-mono">({{ unstagedItems.length }})</span>
              </div>
              <button
                type="button"
                class="stage-all-btn p-0.5 rounded text-platform-text-muted hover:text-platform-text hover:bg-platform-surface transition-colors"
                title="暂存所有更改"
                @click.stop="onStageAll"
              >
                <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="8" y1="3" x2="8" y2="13" />
                  <line x1="3" y1="8" x2="13" y2="8" />
                </svg>
              </button>
            </div>

            <div v-if="isUnstagedGroupExpanded" class="unstaged-tree-body mt-1">
              <ChangeGroupList
                v-if="changeViewMode === 'group'"
                :groups="unstagedGroupResult.groups"
                :active-path="props.activePath"
                :expanded-paths="expandedChangeDirs"
                :is-staged="false"
                :show-actions="true"
                @select="onSelectChangeFile"
                @toggle="toggleChangeDir"
                @dragstart="onDragStart"
                @stage="onStageFile"
                @discard="onDiscardFile"
                @menu="openChangeMenu"
              />
              <ChangeTree
                v-else
                :nodes="unstagedTreeResult.tree"
                :active-path="props.activePath"
                :expanded-paths="expandedChangeDirs"
                :is-staged="false"
                :show-actions="true"
                @select="onSelectChangeFile"
                @toggle="toggleChangeDir"
                @dragstart="onDragStart"
                @stage="onStageFile"
                @discard="onDiscardFile"
                @menu="openChangeMenu"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- All files view -->
      <div v-else class="tree-container">
        <!-- Search query mode: show flat search results across workspace -->
        <div v-if="searchQuery">
          <div v-if="searchLoading" class="state-message text-center py-6 text-xs text-platform-text-muted">
            正在搜索工作区文件…
          </div>
          <div v-else-if="searchResults.length === 0" class="state-message text-center py-6 text-xs text-platform-text-muted">
            未找到匹配的文件
          </div>
          <ul v-else class="changes-ul list-none m-0 p-0 flex flex-col gap-0.5">
            <li
              v-for="item in searchResults"
              :key="item.path"
              class="change-item flex items-center justify-between px-2 py-1 rounded text-xs text-platform-text hover:bg-platform-surface-muted cursor-pointer transition-colors"
              :class="{ 'bg-platform-primary-soft text-platform-primary font-medium': props.activePath === item.path }"
              :draggable="!item.isDir"
              @click="item.isDir ? undefined : onSelectAllFile(item.path)"
              @dragstart="item.isDir ? undefined : onDragStart($event, item.path)"
            >
              <div class="flex items-center gap-1.5 truncate">
                <span class="search-file-icon text-platform-text-muted shrink-0" aria-hidden="true">
                  <svg v-if="item.isDir" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M2 3h4l2 2h6v8H2V3z" />
                  </svg>
                  <svg v-else viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M3 2h7l3 3v9H3V2z" />
                    <polyline points="10 2 10 5 13 5" />
                  </svg>
                </span>
                <span class="change-file-name truncate font-mono text-2xs" :title="item.path">{{ item.path }}</span>
              </div>
            </li>
          </ul>
        </div>

        <!-- Normal tree mode: lazy loaded directory tree -->
        <div v-else-if="treeNodes.length === 0" class="state-message text-center py-6 text-xs text-platform-text-muted">
          工作区为空
        </div>
        <FileTree
          v-else
          :nodes="treeNodes"
          :active-path="props.activePath"
          :git-changes-map="gitChangesMap"
          :expanded-paths="expandedTreePaths"
          @select="onSelectAllFile"
          @dragstart="onDragStart"
          @load-children="onLoadChildren"
          @toggle="toggleTreePath"
          @menu="treeMenu = $event"
        />
      </div>
    </div>

    <!-- Bottom Git Commit Bar (visible in commit/changes view for working tree) -->
    <GitCommitBar
      v-if="isShowingChanges && !isHistoryCommit"
      :project-id="props.projectId"
      :worktree-id="props.worktreeId"
      :staged-count="stagedItems.length"
      :unstaged-count="unstagedItems.length"
      @committed="refresh"
      @stage-all-and-commit="onStageAllAndCommit"
      @error="error = $event"
    />
    <!-- Bottom Git Commit detail bar end -->
    <GitCommitDetailBar
      v-else-if="isShowingChanges && isHistoryCommit"
      :commit="selectedCommitItem"
      @reset="selectedCommit = ''"
    />
    </template>
    </template>

    <!-- File actions, opened where the user right-clicked a tree row -->
    <ContextMenu :anchor="treeMenu" :items="treeMenuItems" @close="treeMenu = null" />

    <!-- Discard Confirmation Dialog -->
    <el-dialog
      v-if="discardModalOpen"
      :model-value="discardModalOpen"
      title="放弃文件更改"
      width="480px"
      data-test="discard-confirm-dialog"
      @update:model-value="onDiscardDialogVisible"
      @close="closeDiscardModal"
    >
      <div class="text-xs text-platform-text flex flex-col gap-2">
        <p>确定要放弃对以下文件的所有更改吗？</p>
        <div class="p-2 rounded bg-platform-surface-muted font-mono text-2xs text-platform-danger break-all border border-platform-border">
          {{ discardConfirmPath }}
        </div>
        <p class="text-2xs text-platform-text-muted">注意：未暂存或未提交的修改将永久丢失，此操作无法撤销。</p>
      </div>

      <template #footer>
        <el-button
          :disabled="discarding"
          data-test="cancel-discard-btn"
          @click="closeDiscardModal"
        >
          取消
        </el-button>
        <el-button
          type="danger"
          :disabled="discarding"
          :loading="discarding"
          data-test="confirm-discard-btn"
          @click="confirmDiscard"
        >
          {{ discarding ? '放弃中…' : '确认放弃' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- Delete Confirmation Dialog -->
    <el-dialog
      v-if="deleteModalOpen"
      :model-value="deleteModalOpen"
      :title="deleteConfirmIsDir ? '删除目录' : '删除文件'"
      width="480px"
      data-test="delete-confirm-dialog"
      @update:model-value="onDeleteDialogVisible"
      @close="closeDeleteModal"
    >
      <div class="text-xs text-platform-text flex flex-col gap-2">
        <p>确定要永久删除以下{{ deleteConfirmIsDir ? '目录及其所有内容' : '文件' }}吗？</p>
        <div class="p-2 rounded bg-platform-surface-muted font-mono text-2xs text-platform-danger break-all border border-platform-border">
          {{ deleteConfirmPath }}
        </div>
        <p class="text-2xs text-platform-text-muted">此操作将直接从磁盘中删除，无法撤销，请谨慎操作。</p>
      </div>

      <template #footer>
        <el-button
          :disabled="deleting"
          data-test="cancel-delete-btn"
          @click="closeDeleteModal"
        >
          取消
        </el-button>
        <el-button
          type="danger"
          :disabled="deleting"
          :loading="deleting"
          data-test="confirm-delete-btn"
          @click="confirmDelete"
        >
          {{ deleting ? '删除中…' : '确认删除' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.sub-tab-badge {
  font-size: var(--text-size-11);
  color: var(--color-accent);
  background: var(--color-accent-soft);
  padding: 0 5px;
  border-radius: var(--radius);
  line-height: 1.4;
}

.sidebar-tab-close {
  border: none;
  background: transparent;
  padding: 0;
}

.sidebar-tab-close:hover {
  background: var(--color-border);
}

.commit-view-checkbox {
  height: 24px;
  --el-checkbox-font-size: var(--text-size-12);
  --el-checkbox-text-color: var(--color-text-muted);
}

.commit-view-checkbox :deep(.el-checkbox__label) {
  padding-left: 5px;
  line-height: 1;
}
</style>
