// The composer's context for one open session: which model is in force, the
// backend model catalog's context limit and the usage meter built on it, plus
// the workdir row (directory, git branch and the copy button). The pickers own
// catalog fetching, so this composable only reads the shared cache; it never
// issues its own catalog request.

import { computed, ref, type ComputedRef, type Ref } from 'vue'
import type { AgentSession } from '../../../api/sessions'
import type { ChatEntry } from '../state/sessionLog'
import { useAgentsStore } from '../../../stores/agents'
import { useSessionsStore } from '../../../stores/sessions'
import { getProjectGitInfo, type GitInfo } from '../../../api/git'
import { cachedModels } from '../../../shared/modelCache'
import { computeContextUsage } from '../../../shared/contextUsage'
import { ellipsisMiddle, formatTokens } from '../../../shared/format'

export interface ComposerContextOptions {
  projectId: Ref<number>
  // worktreeId scopes the git probe to the session's working tree; 0 is the
  // project's main checkout.
  worktreeId?: ComputedRef<number>
  sessionId: Ref<string>
  activeSession: ComputedRef<AgentSession | null>
  activeMessages: ComputedRef<ChatEntry[]>
}

// Shared gitCache across composer instances/tabs: key is `${projectId}:${worktreeId}`
interface CachedGitInfo {
  info: GitInfo
  fetchedAt: number
}
const sharedGitCache = new Map<string, CachedGitInfo>()
const GIT_CACHE_TTL_MS = 20000 // 20 seconds TTL

export function clearGitCache() {
  sharedGitCache.clear()
}

export function useComposerContext(options: ComposerContextOptions) {
  const agents = useAgentsStore()
  const sessions = useSessionsStore()

  // The composer's model for this session: the store resolves it from the
  // user's explicit choice, the model the session actually used, or the
  // picker's own first-model fallback. An update:modelValue from the picker is
  // that automatic fallback, so it is recorded as such; a deliberate pick is
  // recorded separately via the picker's `picked` event so it is never
  // mistaken for a fallback.
  const selectedModel = computed({
    get: () => sessions.modelFor(options.sessionId.value),
    set: (value: string) => sessions.setAutoModel(options.sessionId.value, value),
  })

  function onModelPicked(id: string) {
    sessions.setModel(options.sessionId.value, id)
  }

  // Whether the project's model list for the session's backend loaded. A
  // failed list disables sending rather than falling back to a free-text model.
  const modelOk = ref(true)
  // The picker ref is bound by the template; the composable only needs it to
  // force a catalog reload after a refused send, and the panel passes its own
  // element in, so nothing is created here.

  const instance = computed(() => {
    const session = options.activeSession.value
    if (!session) return null
    return agents.instances.find((entry) => entry.id === session.instanceId) ?? null
  })

  // The workdir row shows the session's real working directory on its own line:
  // middle-ellipsized with the full path on hover and a copy button, plus the
  // git branch (with a dirty marker) when the directory is a git work tree.
  const shortDirectory = computed(() => ellipsisMiddle(instance.value?.directory ?? ''))
  const gitInfo = ref<GitInfo | null>(null)
  const copiedPath = ref(false)
  async function loadGit(force = false) {
    const session = options.activeSession.value
    if (!session) {
      gitInfo.value = null
      return
    }
    // The git state belongs to the session's working directory, so one probe
    // per (project, worktree) serves every session in that scope.
    const worktreeId = options.worktreeId?.value ?? 0
    const key = `${options.projectId.value}:${worktreeId}`
    const now = Date.now()
    const cached = sharedGitCache.get(key)
    if (!force && cached && (now - cached.fetchedAt < GIT_CACHE_TTL_MS)) {
      gitInfo.value = cached.info
      return
    }
    try {
      const info = await getProjectGitInfo(options.projectId.value, worktreeId || undefined)
      sharedGitCache.set(key, { info, fetchedAt: Date.now() })
      if (`${options.projectId.value}:${options.worktreeId?.value ?? 0}` === key && options.activeSession.value) gitInfo.value = info
    } catch {
      sharedGitCache.delete(key)
      // Branch display is best-effort: a failed probe leaves the row without
      // the branch chip rather than breaking the session.
      if (`${options.projectId.value}:${options.worktreeId?.value ?? 0}` === key && options.activeSession.value) gitInfo.value = null
    }
  }
  const branchLabel = computed(() => {
    const info = gitInfo.value
    if (!info?.isGit || !info.branch) return ''
    return `⎇ ${info.branch}${info.dirty ? '*' : ''}`
  })
  const branchTitle = computed(() => {
    const info = gitInfo.value
    if (!info?.isGit) return ''
    const state = info.dirty ? '有未提交改动' : '干净'
    return `分支 ${info.branch ?? ''} · ${state}${info.root ? ` · ${info.root}` : ''}`
  })
  async function copyDirectory() {
    const directory = instance.value?.directory
    if (!directory) return
    try {
      await navigator.clipboard.writeText(directory)
    } catch {
      // Non-secure contexts have no async clipboard: fall back to execCommand.
      const area = document.createElement('textarea')
      area.value = directory
      document.body.appendChild(area)
      area.select()
      try {
        document.execCommand('copy')
      } catch {
        // Copy is convenience only; failure stays silent.
      }
      area.remove()
    }
    copiedPath.value = true
    setTimeout(() => {
      copiedPath.value = false
    }, 1500)
  }

  // The composer context line anchors on exact backend usage and estimates the
  // turn in flight. The limit is read from the model picker's cached catalog
  // for the composer's current model — the picker owns fetching, so this panel
  // never issues its own catalog request; without a known limit no percentage
  // is derived.
  const modelLimit = ref<number | undefined>(undefined)
  function refreshModelLimit() {
    const session = options.activeSession.value
    const model = selectedModel.value
    if (!session || !model) {
      modelLimit.value = undefined
      return
    }
    const cached = cachedModels(session.backend)
    const base = model.split('#')[0]
    const found = cached?.find((entry) => entry.id === model || entry.id === base)
    const limit = found?.contextLimit
    modelLimit.value = typeof limit === 'number' && limit > 0 ? limit : undefined
  }
  function onModelStatus(ok: boolean) {
    modelOk.value = ok
    // The picker just (re)loaded its catalog: the cached limit may have
    // appeared or changed.
    refreshModelLimit()
  }
  const effectiveLimit = computed(() => {
    const sessionLimit = sessions.sessionContextLimits[options.sessionId.value]
    if (typeof sessionLimit === 'number' && sessionLimit > 0) {
      return sessionLimit
    }
    return modelLimit.value
  })

  const contextUsage = computed(() =>
    computeContextUsage(
      effectiveLimit.value,
      sessions.sessionContextUsed[options.sessionId.value],
    ),
  )
  const sessionTokenStats = computed(
    () => sessions.sessionTokenStats[options.sessionId.value],
  )
  const showContextLine = computed(
    () =>
      contextUsage.value.percent !== undefined ||
      Boolean(contextUsage.value.unknown && contextUsage.value.limit !== undefined),
  )
  const contextMain = computed(() => {
    const usage = contextUsage.value
    if (usage.unknown) {
      return usage.limit !== undefined ? `上下文 --/${formatTokens(usage.limit)}` : '上下文 --'
    }
    if (usage.percent === undefined) return ''
    const used = formatTokens(usage.used)
    if (usage.limit === undefined) return `上下文 ${used}`
    return `上下文 ${used}/${formatTokens(usage.limit)}（${usage.percent}%）`
  })
  const contextDetail = computed(() => {
    const s = sessionTokenStats.value
    if (!s) return ''
    const segments = [`↑${formatTokens(s.input)}`, `↓${formatTokens(s.output)}`]
    if ((s.cacheRead ?? 0) > 0 || (s.cacheWrite ?? 0) > 0) {
      segments.push(`缓存读${formatTokens(s.cacheRead ?? 0)}/写${formatTokens(s.cacheWrite ?? 0)}`)
    }
    if ((s.reasoning ?? 0) > 0) segments.push(`推理${formatTokens(s.reasoning ?? 0)}`)
    return segments.join(' ')
  })
  const contextBarClass = computed(() => {
    const percent = contextUsage.value.percent ?? 0
    if (percent >= 95) return 'context-bar-fill danger'
    if (percent >= 80) return 'context-bar-fill warn'
    return 'context-bar-fill'
  })
  const contextBarWidth = computed(() => `${Math.min(contextUsage.value.percent ?? 0, 100)}%`)

  return {
    selectedModel,
    onModelPicked,
    modelOk,
    instance,
    shortDirectory,
    gitInfo,
    copiedPath,
    loadGit,
    branchLabel,
    branchTitle,
    copyDirectory,
    modelLimit: effectiveLimit,
    refreshModelLimit,
    onModelStatus,
    contextUsage,
    sessionTokenStats,
    showContextLine,
    contextMain,
    contextDetail,
    contextBarClass,
    contextBarWidth,
  }
}
