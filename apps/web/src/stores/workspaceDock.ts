import { defineStore } from 'pinia'
import { isAbsoluteWorkspacePath, normalizeWorkspacePath } from '../shared/utils/workspacePath'

export interface WorkspaceFileTab {
  key: string
  projectId: number
  worktreeId?: number
  path: string
  name: string
  // True when `path` is a server-absolute path living outside the project/worktree
  // (an agent scratch file, a /tmp artifact). Those tabs are read-only and are
  // flagged as external in the tab strip.
  external: boolean
  mode?: 'view' | 'diff'
  commitRef?: string
  commitMessage?: string
  initialLine?: number
  isDirty?: boolean
  draftContent?: string
}

export interface WorkspaceScope {
  projectId: number
  worktreeId: number
  sessionId?: string
}

export const FILE_TREE_TAB_KEY = '__filetree__'
export const TURN_REVIEW_TAB_KEY = '__turn_review__'

export interface ActiveTurnReview {
  projectId: number
  worktreeId?: number
  sessionId: string
  turnId: string
  activePath?: string
  openSeq?: number
}
const ACTIVITY_STORAGE_KEY = 'dev-platform-activity-pane-v1'
const PREVIEW_WIDTH_STORAGE_KEY = 'dev-platform-preview-width-v1'
const DEFAULT_PREVIEW_WIDTH = 540
export const MIN_PREVIEW_WIDTH = 320

export function getFileName(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] || filePath
}

export function buildFileTabKey(
  projectId: number,
  worktreeId: number | undefined,
  path: string,
  mode: 'view' | 'diff' = 'view',
): string {
  // The leading slash of a server-absolute path is part of the identity: `/tmp/a.py`
  // and a workspace-relative `tmp/a.py` are two different files.
  const cleanPath = normalizeWorkspacePath(path)
  const wt = worktreeId ?? 0
  return `${projectId}:${wt}:${mode}:${cleanPath}`
}

function readStorageBoolean(key: string, defaultVal: boolean): boolean {
  try {
    const item = localStorage.getItem(key)
    if (item !== null) return item === 'true' || item === 'collapsed'
  } catch {
    // Persistence is best-effort only.
  }
  return defaultVal
}

function readStorageInt(key: string, defaultVal: number, minVal: number, maxVal?: number): number {
  try {
    const item = localStorage.getItem(key)
    if (item !== null) {
      const parsed = parseInt(item, 10)
      if (!isNaN(parsed) && parsed >= minVal) {
        return maxVal !== undefined ? Math.min(maxVal, parsed) : parsed
      }
    }
  } catch {
    // Persistence is best-effort only.
  }
  return defaultVal
}

export const useWorkspaceDockStore = defineStore('workspaceDock', {
  state: () => ({
    activeScope: null as WorkspaceScope | null,
    openTabs: [] as WorkspaceFileTab[],
    activeTabKey: FILE_TREE_TAB_KEY as string,
    activeReview: null as ActiveTurnReview | null,
    previewCollapsed: readStorageBoolean(ACTIVITY_STORAGE_KEY, false),
    previewWidth: readStorageInt(PREVIEW_WIDTH_STORAGE_KEY, DEFAULT_PREVIEW_WIDTH, MIN_PREVIEW_WIDTH),
    maximized: false,
    quickSearchOpen: false,
    scopeRevisions: {} as Record<string, number>,
    childSessionCounts: {} as Record<string, number>,
    childSessionRevisions: {} as Record<string, number>,
  }),

  getters: {
    effectiveScope(state): WorkspaceScope | null {
      return state.activeScope
    },

    currentTab(state): WorkspaceFileTab | undefined {
      if (state.activeTabKey === FILE_TREE_TAB_KEY || state.activeTabKey === TURN_REVIEW_TAB_KEY) return undefined
      return state.openTabs.find((t) => t.key === state.activeTabKey)
    },

    isTabForeign(state) {
      return (tab: WorkspaceFileTab): boolean => {
        const scope = state.activeScope
        if (!scope) return false
        return tab.projectId !== scope.projectId || (tab.worktreeId ?? 0) !== scope.worktreeId
      }
    },

    dirtyTabs(state): WorkspaceFileTab[] {
      return state.openTabs.filter((t) => t.isDirty)
    },

    hasDirtyTabs(state): boolean {
      return state.openTabs.some((t) => t.isDirty)
    },

    scopeRevision(state) {
      return (projectId: number, worktreeId: number = 0): number => {
        return state.scopeRevisions[`${projectId}:${worktreeId}`] ?? 0
      }
    },
  },

  actions: {
    notifyScopeChanged(projectId: number, worktreeId: number = 0) {
      const key = `${projectId}:${worktreeId}`
      this.scopeRevisions[key] = (this.scopeRevisions[key] ?? 0) + 1
    },

    notifyChildSessionUpdated(sessionId: string) {
      if (!sessionId) return
      this.childSessionRevisions[sessionId] = (this.childSessionRevisions[sessionId] ?? 0) + 1
    },

    setChildSessionCount(sessionId: string, count: number) {
      if (!sessionId) return
      this.childSessionCounts[sessionId] = Math.max(0, count)
    },

    setSessionScope(projectId: number, worktreeId: number = 0, sessionId?: string) {
      this.activeScope = { projectId, worktreeId, sessionId }
    },

    openFile(options: {
      projectId: number
      worktreeId?: number
      path: string
      name?: string
      mode?: 'view' | 'diff'
      commitRef?: string
      commitMessage?: string
      initialLine?: number
    }): WorkspaceFileTab {
      const cleanPath = normalizeWorkspacePath(options.path)
      const mode = options.mode || 'view'
      const key = buildFileTabKey(options.projectId, options.worktreeId, cleanPath, mode)
      const existing = this.openTabs.find((t) => t.key === key)

      if (existing) {
        existing.commitRef = options.commitRef
        existing.commitMessage = options.commitMessage
        existing.initialLine = options.initialLine
        this.activeTabKey = key
        if (this.previewCollapsed) {
          this.setPreviewCollapsed(false)
        }
        return existing
      }

      const newTab: WorkspaceFileTab = {
        key,
        projectId: options.projectId,
        worktreeId: options.worktreeId ?? 0,
        path: cleanPath,
        name: options.name || getFileName(cleanPath),
        external: isAbsoluteWorkspacePath(cleanPath),
        mode,
        commitRef: options.commitRef,
        commitMessage: options.commitMessage,
        initialLine: options.initialLine,
        isDirty: false,
        draftContent: undefined,
      }

      this.openTabs.push(newTab)
      this.activeTabKey = key
      if (this.previewCollapsed) {
        this.setPreviewCollapsed(false)
      }
      return newTab
    },

    selectTab(tabKey: string) {
      this.activeTabKey = tabKey
    },

    openTurnReview(payload: ActiveTurnReview) {
      const nextSeq = (this.activeReview?.openSeq ?? 0) + 1
      this.activeReview = { ...payload, openSeq: nextSeq }
      this.activeTabKey = FILE_TREE_TAB_KEY
      if (this.previewCollapsed) {
        this.setPreviewCollapsed(false)
      }
    },

    setActiveReviewPath(path: string) {
      if (!this.activeReview) return
      this.activeReview = { ...this.activeReview, activePath: path }
    },

    closeTurnReview() {
      this.activeReview = null
      if (this.activeTabKey === TURN_REVIEW_TAB_KEY) {
        this.activeTabKey = this.openTabs.length > 0 ? this.openTabs[this.openTabs.length - 1].key : FILE_TREE_TAB_KEY
      }
    },

    closeTab(tabKey: string) {
      const idx = this.openTabs.findIndex((t) => t.key === tabKey)
      if (idx === -1) return

      this.openTabs.splice(idx, 1)

      if (this.activeTabKey === tabKey) {
        if (this.openTabs.length > 0) {
          const nextIdx = Math.min(idx, this.openTabs.length - 1)
          this.activeTabKey = this.openTabs[nextIdx].key
        } else {
          this.activeTabKey = FILE_TREE_TAB_KEY
        }
      }
    },

    setDraft(tabKey: string, content: string, isDirty: boolean) {
      const tab = this.openTabs.find((t) => t.key === tabKey)
      if (tab) {
        tab.draftContent = content
        tab.isDirty = isDirty
      }
    },

    markSaved(tabKey: string) {
      const tab = this.openTabs.find((t) => t.key === tabKey)
      if (tab) {
        tab.isDirty = false
      }
    },

    setPreviewCollapsed(collapsed: boolean) {
      this.previewCollapsed = collapsed
      if (collapsed) {
        this.maximized = false
      }
      try {
        localStorage.setItem(ACTIVITY_STORAGE_KEY, collapsed ? 'collapsed' : 'expanded')
      } catch {
        // ignore
      }
    },

    setPreviewWidth(width: number) {
      const clamped = Math.max(MIN_PREVIEW_WIDTH, Math.round(width))
      this.previewWidth = clamped
      try {
        localStorage.setItem(PREVIEW_WIDTH_STORAGE_KEY, String(clamped))
      } catch {
        // ignore
      }
    },

    setMaximized(maximized: boolean) {
      this.maximized = maximized
      if (maximized && this.previewCollapsed) {
        this.setPreviewCollapsed(false)
      }
    },

    toggleMaximized() {
      this.setMaximized(!this.maximized)
    },

    openQuickSearch() {
      this.quickSearchOpen = true
    },

    closeQuickSearch() {
      this.quickSearchOpen = false
    },
  },
})
