import { defineStore } from 'pinia'
import type { BackendId, ImageAttachment } from '../api/sessions'
export type ScheduleType = 'manual' | 'once' | 'cron'
export type TaskType = 'standard'
import type { CodeCommentCard } from '../shared/types/files'
import type {
  AttachedKnowledgeDocTag,
  AttachedPromptTag,
  AttachedSessionTag,
} from '../shared/types/composer'

export interface NewSessionDraft {
  projectId: number | null
  backend: BackendId | ''
  model: string
  promptId: number | ''
  messageText: string
  attachedImages: ImageAttachment[]
  // Selected git worktree; 0 means the project's main working directory.
  worktreeId: number
  commentCards?: CodeCommentCard[]
  attachedRolePrompt?: AttachedPromptTag | null
  attachedFlowPrompt?: AttachedPromptTag | null
  attachedSessions?: AttachedSessionTag[]
  attachedKnowledgeDocs?: AttachedKnowledgeDocTag[]
}

export interface SessionDraft {
  messageText: string
  attachedImages: ImageAttachment[]
  commentCards?: CodeCommentCard[]
  attachedRolePrompt?: AttachedPromptTag | null
  attachedFlowPrompt?: AttachedPromptTag | null
  attachedSessions?: AttachedSessionTag[]
  attachedKnowledgeDocs?: AttachedKnowledgeDocTag[]
}

export interface TaskCreateDraft {
  taskType?: TaskType
  title: string
  description: string
  projectId: number | null
  backend: BackendId | ''
  model: string
  promptText: string
  promptId: number | ''
  scheduleType: ScheduleType
  scheduledAtDate: string
  cronShortcut: string
  customCronExpr: string
}

interface PersistedNewSessionDrafts {
  drafts: Record<string, NewSessionDraft>
  lastProjectId: number | null
}

const NEW_SESSION_STORAGE_KEY = 'dev-platform-new-session-drafts-v2'
const LEGACY_NEW_SESSION_STORAGE_KEY = 'dev-platform-new-session-draft'
const SESSION_DRAFTS_STORAGE_KEY = 'dev-platform-session-drafts'
const TASK_CREATE_STORAGE_KEY = 'dev-platform-task-create-draft'

function loadPersistedJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as T
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

function persistJson(key: string, data: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(data))
  } catch {
    // Best-effort persistence: e.g. localStorage quota exceeded
  }
}

function clearPersisted(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // Best-effort
  }
}

const defaultNewSessionDraft = (projectId: number | null = null): NewSessionDraft => ({
  projectId,
  backend: '',
  model: '',
  promptId: '',
  messageText: '',
  attachedImages: [],
  worktreeId: 0,
  commentCards: [],
})

// normalizeNewSessionDraft fills fields added after a draft was persisted.
// A missing worktreeId means the project's main working directory.
function normalizeNewSessionDraft(draft: NewSessionDraft): NewSessionDraft {
  return {
    ...draft,
    worktreeId: typeof draft.worktreeId === 'number' ? draft.worktreeId : 0,
    attachedImages: Array.isArray(draft.attachedImages) ? draft.attachedImages : [],
    commentCards: Array.isArray(draft.commentCards) ? draft.commentCards : [],
  }
}

const defaultTaskCreateDraft = (): TaskCreateDraft => ({
  taskType: 'standard',
  title: '',
  description: '',
  projectId: null,
  backend: '',
  model: '',
  promptText: '',
  promptId: '',
  scheduleType: 'manual',
  scheduledAtDate: '',
  cronShortcut: 'custom',
  customCronExpr: '0 9 * * *',
})

function pickLegacyNewSessionDraft(
  stored: PersistedNewSessionDrafts | Record<string, NewSessionDraft> | null,
): NewSessionDraft | null {
  if (!stored || typeof stored !== 'object') return null
  if ('drafts' in stored && typeof (stored as PersistedNewSessionDrafts).drafts === 'object') {
    const persisted = stored as PersistedNewSessionDrafts
    const drafts = persisted.drafts ?? {}
    const lastId = persisted.lastProjectId ?? null
    const candidate =
      drafts['global'] ??
      (lastId !== null && lastId !== undefined ? drafts[`p-${lastId}`] : undefined) ??
      Object.values(drafts)[0] ??
      null
    if (!candidate) return null
    return {
      ...candidate,
      projectId:
        candidate.projectId !== null && candidate.projectId !== undefined
          ? candidate.projectId
          : lastId,
    }
  }
  const drafts = stored as Record<string, NewSessionDraft>
  return drafts['global'] ?? Object.values(drafts)[0] ?? null
}

// 新建会话表单只保留一份全局缓存，不再按项目拆成多份草稿。
function loadInitialNewSessionDrafts(): { drafts: Record<string, NewSessionDraft>; lastProjectId: number | null } {
  const stored = loadPersistedJson<PersistedNewSessionDrafts | Record<string, NewSessionDraft> | null>(
    NEW_SESSION_STORAGE_KEY,
    null,
  )
  let candidate = pickLegacyNewSessionDraft(stored)
  if (!candidate) {
    const legacy = loadPersistedJson<NewSessionDraft | null>(LEGACY_NEW_SESSION_STORAGE_KEY, null)
    candidate = legacy && typeof legacy === 'object' ? legacy : null
  }
  const globalDraft = normalizeNewSessionDraft(candidate ?? defaultNewSessionDraft(null))
  return {
    drafts: { global: globalDraft },
    lastProjectId: globalDraft.projectId ?? null,
  }
}

export const useDraftsStore = defineStore('drafts', {
  state: () => {
    const initialNewSession = loadInitialNewSessionDrafts()
    return {
      newSessionDrafts: initialNewSession.drafts,
      lastNewSessionProjectId: initialNewSession.lastProjectId,
      sessionDrafts: loadPersistedJson<Record<string, SessionDraft>>(
        SESSION_DRAFTS_STORAGE_KEY,
        {},
      ),
      taskCreateDraft: loadPersistedJson<TaskCreateDraft>(
        TASK_CREATE_STORAGE_KEY,
        defaultTaskCreateDraft(),
      ),
    }
  },

  getters: {
    // Backward compatibility getter: returns the single global new-session draft
    newSessionDraft: (state): NewSessionDraft => {
      const stored = state.newSessionDrafts['global']
      return stored ? normalizeNewSessionDraft(stored) : defaultNewSessionDraft(null)
    },
  },

  actions: {
    // --- New Session Draft Actions (Single Global Cache) ---
    getNewSessionDraft(_projectId?: number | null): NewSessionDraft {
      const stored = this.newSessionDrafts['global']
      return stored ? normalizeNewSessionDraft(stored) : defaultNewSessionDraft(null)
    },

    setNewSessionDraft(patch: Partial<NewSessionDraft>, _explicitProjectId?: number | null) {
      const current = this.getNewSessionDraft(null)
      const nextProjectId =
        patch.projectId !== undefined ? patch.projectId : current.projectId
      const updated: NewSessionDraft = {
        ...current,
        ...patch,
        projectId: nextProjectId ?? null,
      }

      this.newSessionDrafts = { global: updated }
      this.lastNewSessionProjectId = updated.projectId

      persistJson(NEW_SESSION_STORAGE_KEY, {
        drafts: this.newSessionDrafts,
        lastProjectId: this.lastNewSessionProjectId,
      })
    },

    setActiveNewSessionProject(projectId: number | null) {
      const current = this.getNewSessionDraft(null)
      if (current.projectId === projectId) return
      this.setNewSessionDraft({ projectId }, null)
    },

    clearNewSessionDraft(_projectId?: number | null) {
      const current = this.getNewSessionDraft(null)
      // 仅清空输入内容，保留用户此前选中的项目，避免下次进入时丢失项目上下文。
      const cleared = {
        ...defaultNewSessionDraft(current.projectId ?? null),
        worktreeId: current.worktreeId ?? 0,
      }
      this.newSessionDrafts = { global: cleared }
      this.lastNewSessionProjectId = cleared.projectId

      persistJson(NEW_SESSION_STORAGE_KEY, {
        drafts: this.newSessionDrafts,
        lastProjectId: this.lastNewSessionProjectId,
      })
    },

    // --- Existing Session Draft Actions (Per-Session) ---
    getSessionDraft(sessionId: string): SessionDraft {
      const stored = this.sessionDrafts[sessionId]
      if (!stored) {
        return {
          messageText: '',
          attachedImages: [],
          commentCards: [],
        }
      }
      return {
        ...stored,
        commentCards: Array.isArray(stored.commentCards) ? stored.commentCards : [],
      }
    },

    setSessionDraft(sessionId: string, patch: Partial<SessionDraft>) {
      const current = this.getSessionDraft(sessionId)
      const updated: SessionDraft = {
        ...current,
        ...patch,
      }

      // If draft is completely empty, clean it up to save space
      const hasImages = Array.isArray(updated.attachedImages) && updated.attachedImages.length > 0
      const hasCards = Array.isArray(updated.commentCards) && updated.commentCards.length > 0
      if (!updated.messageText && !hasImages && !hasCards) {
        const next = { ...this.sessionDrafts }
        delete next[sessionId]
        this.sessionDrafts = next
      } else {
        this.sessionDrafts = {
          ...this.sessionDrafts,
          [sessionId]: updated,
        }
      }
      persistJson(SESSION_DRAFTS_STORAGE_KEY, this.sessionDrafts)
    },

    clearSessionDraft(sessionId: string) {
      if (this.sessionDrafts[sessionId]) {
        const next = { ...this.sessionDrafts }
        delete next[sessionId]
        this.sessionDrafts = next
        persistJson(SESSION_DRAFTS_STORAGE_KEY, this.sessionDrafts)
      }
    },

    // --- Task Create Draft Actions ---
    setTaskCreateDraft(patch: Partial<TaskCreateDraft>) {
      this.taskCreateDraft = {
        ...this.taskCreateDraft,
        ...patch,
      }
      persistJson(TASK_CREATE_STORAGE_KEY, this.taskCreateDraft)
    },

    clearTaskCreateDraft() {
      this.taskCreateDraft = defaultTaskCreateDraft()
      clearPersisted(TASK_CREATE_STORAGE_KEY)
    },
  },
})
