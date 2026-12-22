import { ref, type Ref } from 'vue'
import {
  commitGitChanges,
  discardGitFile,
  stageGitFiles,
  unstageGitFiles,
} from '../../../api/files'

interface UseGitChangeActionsOptions {
  projectId: () => number
  worktreeId: () => number | undefined
  error: Ref<string>
  refresh: () => Promise<void>
}

// Encapsulates staging, unstaging, discarding (with modal confirmation state),
// and committing working-tree Git changes for FileSidebar.
export function useGitChangeActions(options: UseGitChangeActionsOptions) {
  const discardModalOpen = ref(false)
  const discardConfirmPath = ref('')
  const discarding = ref(false)

  async function onStageFile(path: string) {
    try {
      await stageGitFiles(options.projectId(), [path], options.worktreeId())
      await options.refresh()
    } catch (err) {
      options.error.value = err instanceof Error ? err.message : '暂存失败'
    }
  }

  async function onUnstageFile(path: string) {
    try {
      await unstageGitFiles(options.projectId(), [path], options.worktreeId())
      await options.refresh()
    } catch (err) {
      options.error.value = err instanceof Error ? err.message : '取消暂存失败'
    }
  }

  async function onStageAll() {
    try {
      await stageGitFiles(options.projectId(), undefined, options.worktreeId())
      await options.refresh()
    } catch (err) {
      options.error.value = err instanceof Error ? err.message : '暂存全部失败'
    }
  }

  async function onUnstageAll() {
    try {
      await unstageGitFiles(options.projectId(), undefined, options.worktreeId())
      await options.refresh()
    } catch (err) {
      options.error.value = err instanceof Error ? err.message : '取消全部暂存失败'
    }
  }

  function onDiscardFile(path: string) {
    discardConfirmPath.value = path
    discardModalOpen.value = true
  }

  function closeDiscardModal() {
    if (discarding.value) return
    discardModalOpen.value = false
    discardConfirmPath.value = ''
  }

  function onDiscardDialogVisible(visible: boolean) {
    if (!visible) closeDiscardModal()
  }

  async function confirmDiscard() {
    if (!discardConfirmPath.value || discarding.value) return
    discarding.value = true
    try {
      await discardGitFile(options.projectId(), discardConfirmPath.value, options.worktreeId())
      discardModalOpen.value = false
      discardConfirmPath.value = ''
      await options.refresh()
    } catch (err) {
      options.error.value = err instanceof Error ? err.message : '放弃修改失败'
    } finally {
      discarding.value = false
    }
  }

  async function onStageAllAndCommit(message: string) {
    try {
      await stageGitFiles(options.projectId(), undefined, options.worktreeId())
      await commitGitChanges(options.projectId(), message, options.worktreeId())
      await options.refresh()
    } catch (err) {
      options.error.value = err instanceof Error ? err.message : '提交失败'
    }
  }

  return {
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
  }
}
