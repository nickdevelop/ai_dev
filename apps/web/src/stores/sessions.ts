// Pinia store for the unified session workbench. It owns the project's session
// index, the per-session message log and the per-session SSE subscription.
//
// Isolation is enforced here: a subscription is keyed by platform session id
// and an event is applied to a session only when its instanceId matches that
// session's instance (and, for session-scoped events, its sessionId matches).
// Events from one instance can therefore never render into another instance's
// session view.

import { defineStore } from 'pinia'
import {
  continueProjectSession,
  createProjectSession,
  createTempSession,
  deleteProjectSession,
  executeSessionBash,
  getSessionHistory,
  getSessionTurnsActivity,
  interruptProjectSession,
  listProjectSessions,
  listRecentSessions,
  listSessionCommands,
  reloadProjectSessionHistory,
  sendProjectSessionMessage,
  stopProjectSession,
  type AgentSession,
  type RecentSessionItem,
  type BackendId,
  type CreateSessionBody,
  type ExecutionMode,
  type ImageAttachment,
  type InteractionPayload,
  type InteractionSnapshot,
  type MessageModel,
  type MessagePayload,
  type MessageUsage,
  type SessionTokenStats,
  type SessionUsageSnapshot,
  type NormalizedEvent,
  type PlatformCommand,
  type SendMessageBody,
  type SessionHistory,
  type ThinkingPayload,
  type TurnChangeSet,
  type TurnPayload,
  type TurnProgress,
  type TurnSnapshot,
} from '../api/sessions'
import { ApiError, describeApiError, UnauthorizedError } from '../api/client'
import { useInteractionsStore } from './interactions'
import { useWorkspaceDockStore } from './workspaceDock'
import {
  clearResumePositions,
  closeAllSessionStreams,
  closeSessionStream,
  clearStreamRepair,
  consumeEventFrame,
  forgetResumePosition,
  hasOpenStream,
  openStreamIds,
  resubscribeSession,
  subscribeSession,
} from '../shared/chat/SessionEventStream'
import {
  subscribeSessionOnBus,
  unsubscribeSessionFromBus,
  closeBus,
} from '../shared/chat/EventBusClient'
import {
  findOpenStreaming,
  keepSettledTurn,
  entryFromEvent,
  nextEntryID,
  sessionUsedModel,
} from '../shared/chat/sessionLog'
import type { ChatEntry, StreamStatus } from '../shared/chat/sessionLog'
import {
  applyHistoryPageMetadata,
  applyReloadedHistoryState,
  resetSessionHistoryState,
} from './sessionHistoryState'

export type { ChatEntry, StreamStatus } from '../shared/chat/sessionLog'

// One-shot turn-end repair timers per session. Timed callbacks are module
// state on purpose — they are ephemeral scheduling, not persisted store data.
const repairTimers = new Map<string, ReturnType<typeof setTimeout>>()
const repairDelayMs = 1200
// History opens on the newest page and grows backwards; 200 events is roughly
// a dozen turns even when tool calls dominate, small enough for a fast first
// paint and large enough that scrolling up is uncommon.
const historyPageSize = 200
// Repair and mention only need the tail; one page is plenty in practice.
const historyTailWindow = 100

// historyEntriesFromEvents maps one replayed page to log entries without the
// live path's streaming merge: history events are complete snapshots, and a
// page may be prepended, so it must not touch an open live block.
function historyEntriesFromEvents(sessionId: string, events: NormalizedEvent[]): ChatEntry[] {
  const entries: ChatEntry[] = []

  for (const event of events) {
    if (event.type === 'message' && event.message) {
      if (event.message.text === '' && (!event.message.images || event.message.images.length === 0)) continue
      entries.push({
        id: nextEntryID(sessionId, event.sequence, 'message'),
        kind: 'message',
        role: event.message.role,
        text: event.message.text,
        images: event.message.images,
        streaming: false,
        timestamp: event.timestamp || new Date().toISOString(),
        sequence: event.sequence,
        turnId: event.turnId,
        model: event.message.model,
        usage: event.message.usage,
      })
      continue
    }
    if (event.type === 'thinking') {
      const thinking = event.thinking
      if (thinking && thinking.final !== false && thinking.text) {
        entries.push({
          id: nextEntryID(sessionId, event.sequence, 'thinking'),
          kind: 'thinking',
          role: 'assistant',
          text: thinking.text,
          durationMs: thinking.durationMs,
          streaming: false,
          timestamp: event.timestamp,
          sequence: event.sequence,
          turnId: event.turnId,
        })
      }
      continue
    }
    const entry = entryFromEvent(sessionId, event)
    if (entry) {
      if (event.turnId && !entry.turnId) entry.turnId = event.turnId
      entries.push(entry)
    }
  }
  return entries
}

// The store keeps the data (session index, logs, per-session state) in this
// file and delegates stream machinery to the chat feature's execution layer
// (see ../shared/chat/SessionEventStream.ts) and the log model to
// ../features/chat/state/sessionLog.ts. The blocks below are the pure derivations
// and mutations the store owns on top of that vocabulary.


// The newest list request issued per project. A response only replaces that
// project's cached list when no newer request for the same project was issued,
// so requests for different projects never discard each other's results.
const latestListRequestByProject = new Map<number, number>()

export const useSessionsStore = defineStore('sessions', {
  state: () => ({
    sessions: [] as AgentSession[],
    sessionsByProject: {} as Record<number, AgentSession[]>,
    recentSessions: [] as RecentSessionItem[],
    recentTotal: 0,
    recentLoading: false,
    recentError: '',
    // Global turn state indexed by sessionId, surviving across project switches
    sessionTurns: {} as Record<string, 'idle' | 'running'>,
    projectId: null as number | null,
    messages: {} as Record<string, ChatEntry[]>,
    streamStatus: {} as Record<string, StreamStatus>,
    // Canonical persisted event cache per session (strictly ordered by sequence)
    // and the highest persisted sequence seen so far. Ready for frontend plugins.
    eventsBySession: {} as Record<string, NormalizedEvent[]>,
    lastEventSeq: {} as Record<string, number>,
    // History is loaded once per session: historyLoaded guards a second full fetch,
    // historyError carries a retryable failure, historyTruncated records that
    // the backend only returned the most recent part of the transcript.
    historyLoaded: {} as Record<string, boolean>,
    historyError: {} as Record<string, string>,
    historyTruncated: {} as Record<string, boolean>,
    // Paging state: the cursor for the next older page, whether one exists,
    // and the independent loading/error state of the "load older" action.
    historyCursor: {} as Record<string, string>,
    historyHasMore: {} as Record<string, boolean>,
    historyOlderLoading: {} as Record<string, boolean>,
    historyOlderError: {} as Record<string, string>,
    // historyTailGuard is true right after a replay, when a backend may
    // re-deliver the message the history ended with.
    historyTailGuard: {} as Record<string, boolean>,
    // echoPending records, per session, the text of the user turn the
    // workbench just sent locally. The backend echoes that turn once on the
    // stream; matching the pending text — rather than whatever entry happens
    // to be last — is what survives diagnostics interleaved before the echo.
    echoPending: {} as Record<string, string>,
    // firstMessageFailures records, per session, a first message the create
    // request could not admit (the session itself was created). The chat
    // panel pre-fills the composer with the text and reports the error once,
    // then consumes the record.
    firstMessageFailures: {} as Record<string, { text: string; error: string }>,
    // The model the user explicitly chose in the composer, kept per session so
    // switching sessions restores the model the user last picked for each session.
    // It is a deliberate choice and outranks the session's own model.
    selectedModels: {} as Record<string, string>,
    // The model the picker selected on its own (the backend's first model) for a
    // session. Kept apart from selectedModels so the session's actually-used
    // model can take precedence without being mistaken for a deliberate pick.
    autoModels: {} as Record<string, string>,
    // The model the user chose on the new-session form, kept per session so the
    // composer shows it before the agent's first reply. Until that reply there is
    // no per-message model to fall back on, and the picker's own first-model
    // fallback would otherwise win. It is kept apart from selectedModels because
    // a project switch resets the composer's per-session choices, while a freshly
    // created session's model must survive the switch to its own project.
    creationModels: {} as Record<string, string>,
    activeSessionId: null as string | null,
    // The freshest turn-level usage per session, reported on lifecycle events
    // (opencode step finish). It overrides message anchors because it arrives
    // after the turn's messages. Cleared with the session.
    lifecycleUsage: {} as Record<string, MessageUsage>,
    // Per-session cached slash commands; fetched from backend only when empty.
    commandsBySession: {} as Record<string, PlatformCommand[]>,
    // Dynamic context limits per session, reported by the backend (e.g. from
    // projections or context events). Cleared with the session.
    sessionContextLimits: {} as Record<string, number>,
    // Authoritative current context token usage reported directly by the engine.
    // null explicitly indicates unknown (e.g. right after /compact).
    sessionContextUsed: {} as Record<string, number | null>,
    // Cumulative session token & cost stats reported on lifecycle events.
    sessionTokenStats: {} as Record<string, SessionTokenStats>,
    // Server-projected semantic progress for the current/latest turn per session.
    turnProgress: {} as Record<string, TurnProgress>,
    // Server-projected file change sets keyed by sessionId -> turnId.
    turnChangesBySession: {} as Record<string, Record<string, TurnChangeSet>>,
    // Latest observed turnId per session for UI association.
    latestTurnIds: {} as Record<string, string>,
    loading: false,
    error: '',
    // The code of the last API failure, so a view can act on a specific
    // refusal (the service is down) instead of recognising its own copy.
    errorCode: '',
    // Dedicated error state for NewSessionPanel's createSession action so
    // failures from other session views never leak into the composer.
    createError: '',
    createErrorCode: '',
    // Sequence number of the latest project-list request; a response that
    // arrives after a newer request was issued is discarded.
    listRequest: 0,
    // Counts the times this store changed the session index itself — a created
    // session, a deleted one. Components that keep their own copy of a project's
    // list (the session tree does, one list per expanded project) watch it to know
    // their copy went stale. A page load is not a change, so loading does not
    // bump it.
    revision: 0,
  }),

  getters: {
    messagesFor: (state) => (sessionId: string) => state.messages[sessionId] ?? [],
    statusFor: (state) => (sessionId: string) => state.streamStatus[sessionId] ?? 'idle',
    progressFor: (state) => (sessionId: string): TurnProgress | null =>
      state.turnProgress[sessionId] ?? null,
    turnChangesFor: (state) => (sessionId: string): TurnChangeSet[] => {
      const byTurn = state.turnChangesBySession[sessionId]
      if (!byTurn) return []
      return Object.values(byTurn)
    },
    latestChangesFor: (state) => (sessionId: string): TurnChangeSet | null => {
      const turnId = state.latestTurnIds[sessionId]
      const byTurn = state.turnChangesBySession[sessionId]
      if (!byTurn) return null
      if (turnId && byTurn[turnId]) return byTurn[turnId]
      const values = Object.values(byTurn)
      return values.length > 0 ? values[values.length - 1] : null
    },
    runningSessionIds: (state): string[] => {
      const ids = new Set<string>()
      for (const [id, turn] of Object.entries(state.sessionTurns)) {
        if (turn === 'running') ids.add(id)
      }
      for (const entry of state.sessions) {
        if (state.sessionTurns[entry.id] !== 'idle' && entry.turn === 'running') ids.add(entry.id)
      }
      for (const list of Object.values(state.sessionsByProject)) {
        for (const entry of list) {
          if (state.sessionTurns[entry.id] !== 'idle' && entry.turn === 'running') ids.add(entry.id)
        }
      }
      return Array.from(ids)
    },
    turnFor: (state) => (sessionId: string): 'idle' | 'running' => {
      if (state.sessionTurns[sessionId]) return state.sessionTurns[sessionId]
      const session = state.sessions.find((s) => s.id === sessionId)
      if (session?.turn) return session.turn
      for (const list of Object.values(state.sessionsByProject)) {
        const found = list.find((s) => s.id === sessionId)
        if (found?.turn) return found.turn
      }
      return 'idle'
    },
    sessionById: (state) => (sessionId: string) => {
      const turn = state.sessionTurns[sessionId]
      const direct = state.sessions.find((entry) => entry.id === sessionId)
      if (direct) return turn !== undefined ? { ...direct, turn } : direct
      for (const list of Object.values(state.sessionsByProject)) {
        const found = list.find((entry) => entry.id === sessionId)
        if (found) return turn !== undefined ? { ...found, turn } : found
      }
      const recent = state.recentSessions.find((entry) => entry.id === sessionId)
      if (recent) return turn !== undefined ? { ...recent, turn } : recent
      return null
    },
    // modelFor is the model the composer shows and sends for a session. The
    // user's explicit choice wins; otherwise the model the session was created on
    // — the one chosen on the new-session form — so the composer shows it before
    // the agent's first reply; otherwise the session's own model — the model of
    // its most recent assistant message — so switching to a session restores the
    // model it actually used; otherwise the picker's own first-model fallback;
    // '' when none applies yet and the picker has not loaded any model.
    modelFor: (state) => (sessionId: string): string => {
      const explicit = state.selectedModels[sessionId]
      if (explicit !== undefined && explicit !== '') return explicit
      const created = state.creationModels[sessionId]
      if (created !== undefined && created !== '') return created
      const session = state.sessions.find((entry) => entry.id === sessionId)
      if (session?.model && session.model.trim() !== '') return session.model.trim()
      const used = sessionUsedModel(state.messages[sessionId] ?? [])
      if (used !== '') return used
      return state.autoModels[sessionId] ?? ''
    },
    // sessionDisplayModel is the model displayed in the session roster/items.
    // Unlike modelFor (which falls back to autoModels so the composer has an input),
    // sessionDisplayModel represents the session's actual configured/used model
    // and never falls back to an unselected first model in the picker.
    sessionDisplayModel: (state) => (sessionId: string, sessionModel?: string): string => {
      if (sessionModel && sessionModel.trim() !== '') return sessionModel.trim()
      const explicit = state.selectedModels[sessionId]
      if (explicit !== undefined && explicit !== '') return explicit
      const created = state.creationModels[sessionId]
      if (created !== undefined && created !== '') return created
      const used = sessionUsedModel(state.messages[sessionId] ?? [])
      if (used !== '') return used
      return ''
    },
    activeSession(state): AgentSession | null {
      return state.sessions.find((entry) => entry.id === state.activeSessionId) ?? null
    },
  },

  actions: {
    recordTurns(sessions: AgentSession[]) {
      for (const entry of sessions) {
        if (entry.turn) {
          this.sessionTurns[entry.id] = entry.turn
        }
      }
    },

    async loadRecentSessions(options?: { limit?: number; includeRunning?: boolean }) {
      this.recentLoading = true
      try {
        const res = await listRecentSessions({
          limit: options?.limit ?? 20,
          includeRunning: options?.includeRunning ?? true,
        })
        this.recordTurns(res.sessions)
        this.recentSessions = res.sessions
        this.recentTotal = res.total
        this.recentError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.recentError = describeApiError(error)
      } finally {
        this.recentLoading = false
      }
    },

    async refreshRecentSessions(options?: { limit?: number; includeRunning?: boolean }) {
      try {
        const res = await listRecentSessions({
          limit: options?.limit ?? 20,
          includeRunning: options?.includeRunning ?? true,
        })
        this.recordTurns(res.sessions)
        this.recentSessions = res.sessions
        this.recentTotal = res.total
      } catch (error) {
        void error
      }
    },

    async loadSessions(projectId: number) {
      const request = ++this.listRequest
      latestListRequestByProject.set(projectId, request)
      if (this.projectId !== projectId) {
        // Preload session list from cache so UI updates immediately
        this.sessions = this.sessionsByProject[projectId] ?? []
        this.selectedModels = {}
        this.autoModels = {}
      }
      this.loading = true
      this.projectId = projectId
      try {
        const list = await listProjectSessions(projectId)
        if (latestListRequestByProject.get(projectId) !== request) return
        this.recordTurns(list.sessions)
        this.hydrateUsageSnapshots(list.sessions)
        if (this.projectId === projectId) this.sessions = list.sessions
        this.sessionsByProject[projectId] = list.sessions
        this.error = ''
        this.errorCode = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        if (request !== this.listRequest) return
        this.error = describeApiError(error)
        this.errorCode = ''
      } finally {
        if (request === this.listRequest) this.loading = false
      }
    },

    // Silently refreshes the session list for the running-turn poll: it never
    // clears the list or toggles loading, and a response that arrives after a
    // newer request is discarded. A failure keeps the last good list and stays
    // quiet, because a poll must not surface a transient error.
    async refreshSessions(projectId: number) {
      const request = ++this.listRequest
      latestListRequestByProject.set(projectId, request)
      try {
        const list = await listProjectSessions(projectId)
        if (latestListRequestByProject.get(projectId) !== request) return
        this.recordTurns(list.sessions)
        this.hydrateUsageSnapshots(list.sessions)
        this.sessionsByProject[projectId] = list.sessions
        if (this.projectId !== projectId) return
        this.sessions = list.sessions
      } catch (error) {
        // Deliberately silent: keep the last good list.
        void error
      }
    },

    async createSession(
      projectId: number | null,
      body: CreateSessionBody,
      options?: { userMessage?: string },
    ) {
      this.createError = ''
      this.createErrorCode = ''
      try {
        const result =
          projectId === null
            ? await createTempSession(body)
            : await createProjectSession(projectId, body)
        const created = result?.session ?? null
        // A create response without a session (an empty or truncated 2xx body
        // parses to null in the API client) must never enter the session index:
        // a null entry crashes every derived getter (runningSessionIds,
        // sessionById, modelFor) and the whole workbench view.
        if (created) {
          this.sessions = [...this.sessions, created]
          this.revision++
          this.error = ''
          this.errorCode = ''
          this.createError = ''
          this.createErrorCode = ''
        }
        // The model chosen on the new-session form is the session's starting
        // model: remember it so the composer shows it before the agent's first
        // reply supplies a per-message model.
        if (created && body.model !== undefined && body.model !== '') {
          this.creationModels[created.id] = body.model
        }
        // A first message admitted at create time is echoed once on the
        // stream; the optimistic user entry the history replay shows must not
        // double it, so the echo dedupe holds the text like a composer send.
        if (created && body.message !== undefined && result.messageError === undefined) {
          const trimmed = body.message.trim()
          this.appendMessage(
            created.id,
            'user',
            trimmed,
            true,
            0,
            undefined,
            undefined,
            body.images,
            new Date().toISOString(),
          )
          this.echoPending[created.id] = trimmed
        }
        // A refused first message keeps the session but reports the failure to
        // the chat panel, which pre-fills the composer so the user can send
        // again without retyping. A prompt-block message carries the user's
        // text separately, so the block is never pre-filled back into the
        // composer.
        if (created && result.messageError !== undefined) {
          this.firstMessageFailures[created.id] = {
            text: (options?.userMessage ?? body.message ?? '').trim(),
            error: result.messageError,
          }
        }
        return created
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        const msg = describeApiError(error)
        const code = error instanceof ApiError ? error.code : ''
        this.error = msg
        this.errorCode = code
        this.createError = msg
        this.createErrorCode = code
        return null
      }
    },

    // deleteSession removes a session from the platform's index. It closes the
    // session's stream and drops its local state so nothing stale can render;
    // the agent-native transcript is untouched and may be rediscovered later.
    async deleteSession(
      projectId: number,
      sessionId: string,
      options?: { deleteFiles?: boolean },
    ): Promise<boolean> {
      try {
        await deleteProjectSession(projectId, sessionId, options)
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        this.errorCode = ''
        return false
      }
      this.unsubscribe(sessionId)
      this.sessions = this.sessions.filter((entry) => entry.id !== sessionId)
      this.revision++
      if (this.activeSessionId === sessionId) this.activeSessionId = null
      delete this.messages[sessionId]
      delete this.streamStatus[sessionId]
      delete this.historyLoaded[sessionId]
      delete this.historyError[sessionId]
      delete this.historyTruncated[sessionId]
      delete this.historyTailGuard[sessionId]
      delete this.historyCursor[sessionId]
      delete this.historyHasMore[sessionId]
      delete this.historyOlderLoading[sessionId]
      delete this.historyOlderError[sessionId]
      delete this.selectedModels[sessionId]
      delete this.autoModels[sessionId]
      delete this.creationModels[sessionId]
      delete this.lifecycleUsage[sessionId]
      delete this.commandsBySession[sessionId]
      delete this.sessionContextLimits[sessionId]
      delete this.sessionContextUsed[sessionId]
      delete this.sessionTokenStats[sessionId]
      delete this.sessionTurns[sessionId]
      delete this.turnProgress[sessionId]
      delete this.turnChangesBySession[sessionId]
      delete this.latestTurnIds[sessionId]
      for (const pId in this.sessionsByProject) {
        this.sessionsByProject[pId] = this.sessionsByProject[pId].filter(
          (entry) => entry.id !== sessionId,
        )
      }
      this.recentSessions = this.recentSessions.filter((entry) => entry.id !== sessionId)
      forgetResumePosition(sessionId)
      this.error = ''
      this.errorCode = ''
      return true
    },

    // The stream machinery lives in ../shared/chat/SessionEventStream.ts;
    // these actions are thin delegations so the store's public API is unchanged.
    async subscribe(projectId: number, sessionId: string) {
      return subscribeSession(this, projectId, sessionId)
    },

    // rebuildFromHistory replays a session's transcript after a resync. It
    // closes the live stream first and re-opens the session through the
    // ordered path (continue, replay history, subscribe), which both keeps
    // replay before live events — events after the resync frame would
    // otherwise land in a log history is still fetching — and re-reads the
    // turn state, so a session that settled during the gap settles here.
    async rebuildFromHistory(projectId: number, sessionId: string) {
      if (!hasOpenStream(sessionId)) return
      await this.unsubscribe(sessionId)
      resetSessionHistoryState(this, sessionId)
      forgetResumePosition(sessionId)
      await this.openSession(projectId, sessionId)
    },

    // Marks a session active and opens its stream. Multiple sessions can stay
    // open at once (tab bar), so activating one session never closes another
    // session's stream; each subscription lives until its session is closed or
    // deleted. Re-activating the same session is a no-op.
    // activateSession is the low-level subscription switch; callers opening a
    // session use openSession so the replay always lands before the stream.
    async activateSession(projectId: number, sessionId: string) {
      this.activeSessionId = sessionId
      return this.subscribe(projectId, sessionId)
    },

    // Re-opens a stream after a terminal error, keeping the message log.
    async resubscribe(projectId: number, sessionId: string) {
      return resubscribeSession(this, projectId, sessionId)
    },

    async unsubscribe(sessionId: string) {
      return closeSessionStream(this, sessionId)
    },

    evictInactiveSession(sessionId: string) {
      if (this.sessionTurns[sessionId] === 'running') return
      delete this.messages[sessionId]
      delete this.historyLoaded[sessionId]
      delete this.historyError[sessionId]
      delete this.historyTruncated[sessionId]
      delete this.historyTailGuard[sessionId]
      delete this.historyCursor[sessionId]
      delete this.historyHasMore[sessionId]
      delete this.historyOlderLoading[sessionId]
      delete this.historyOlderError[sessionId]
      delete this.lifecycleUsage[sessionId]
      delete this.sessionContextUsed[sessionId]
      delete this.sessionTokenStats[sessionId]
      delete this.commandsBySession[sessionId]
      delete this.turnProgress[sessionId]
      delete this.turnChangesBySession[sessionId]
      delete this.latestTurnIds[sessionId]
      forgetResumePosition(sessionId)
    },

    unsubscribeAll() {
      closeAllSessionStreams(this)
    },

    // Multiplexed EventBus streaming: one long connection for the entire window
    async subscribeBus(projectId: number, sessionId: string) {
      return subscribeSessionOnBus(this, projectId, sessionId)
    },

    async unsubscribeBus(sessionId: string) {
      return unsubscribeSessionFromBus(this, sessionId)
    },

    closeAllBus() {
      closeBus(this)
    },

    // Applies one normalized event to its owning session. Events addressed to
    // any other instance or session are dropped, which is what keeps instances
    // isolated in the UI. The routing rules live in the execution layer
    // (consumeEventFrame); the store exposes the same seam under its own name.
    handleEvent(sessionId: string, data: string) {
      consumeEventFrame(this, sessionId, data)
    },

    // loadHistory fetches the session's complete canonical persisted event stream
    // when uncached, or fetches only missing events starting from lastEventSeq
    // when already cached (incremental `after` cursor sync).
    async loadHistory(projectId: number, sessionId: string) {
      this.historyError[sessionId] = ''
      const cachedSeq = this.lastEventSeq[sessionId]
      const hasCache = Boolean(this.historyLoaded[sessionId]) && typeof cachedSeq === 'number'
      try {
        const [history, activity] = await Promise.all([
          getSessionHistory(projectId, sessionId, {
            ...(hasCache ? { after: String(cachedSeq) } : {}),
            includeImages: false,
          }),
          getSessionTurnsActivity(projectId, sessionId).catch(() => null),
        ])
        if (history.usageSnapshot) {
          this.applyUsageSnapshot(sessionId, history.usageSnapshot)
        }
        if (activity?.turns) {
          if (!this.turnChangesBySession[sessionId]) {
            this.turnChangesBySession[sessionId] = {}
          }
          for (const t of activity.turns) {
            if (!t?.turnId) continue
            this.turnChangesBySession[sessionId][t.turnId] = {
              ...t,
              files: Array.isArray(t.files) ? t.files : [],
            }
            this.latestTurnIds[sessionId] = t.turnId
          }
        }
        const knownSeqs = new Set<number>(
          (this.eventsBySession[sessionId] ?? []).map((ev) => ev.sequence),
        )
        const freshEvents: NormalizedEvent[] = []
        for (const ev of history.events) {
          if (knownSeqs.has(ev.sequence)) continue
          knownSeqs.add(ev.sequence)
          freshEvents.push(ev)
        }
        if (freshEvents.length > 0 || !hasCache) {
          if (!this.eventsBySession[sessionId]) this.eventsBySession[sessionId] = []
          if (freshEvents.length > 0) {
            const merged = [...this.eventsBySession[sessionId], ...freshEvents].sort(
              (a, b) => a.sequence - b.sequence,
            )
            this.eventsBySession[sessionId] = merged
            this.lastEventSeq[sessionId] = merged[merged.length - 1].sequence
          } else if (!hasCache) {
            this.lastEventSeq[sessionId] = 0
          }
        }

        const existing = this.ensureMessages(sessionId)
        const entries = historyEntriesFromEvents(sessionId, freshEvents)
        if (!hasCache) {
          const pendingEcho = this.echoPending[sessionId]
          let baseMessages = existing
          if (
            pendingEcho !== undefined &&
            entries.some((e) => e.kind === 'message' && e.role === 'user' && e.text === pendingEcho)
          ) {
            baseMessages = existing.filter(
              (e) => !(e.kind === 'message' && e.role === 'user' && e.text === pendingEcho),
            )
            delete this.echoPending[sessionId]
          }
          // Keep any live entries that arrived with a higher sequence during fetch
          const maxFetchedSeq = this.lastEventSeq[sessionId] ?? 0
          const newerLive = baseMessages.filter(
            (e) => e.streaming || (typeof e.sequence === 'number' && e.sequence > maxFetchedSeq),
          )
          this.messages[sessionId] = [...entries, ...newerLive]
          applyHistoryPageMetadata(this, sessionId, {
            eventsCount: history.events.length,
            truncated: history.truncated,
            nextCursor: history.nextCursor,
            hasMore: history.hasMore,
          })
        } else if (entries.length > 0) {
          this.messages[sessionId] = [...existing, ...entries]
        }
        this.historyLoaded[sessionId] = true
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.historyError[sessionId] = describeApiError(error)
      }
    },

    // loadOlderHistory prepends the next older page. The caller adjusts the
    // scroll position; the store only guarantees event order and paging state.
    async loadOlderHistory(projectId: number, sessionId: string) {
      if (!this.historyLoaded[sessionId] || this.historyOlderLoading[sessionId]) return
      if (!this.historyHasMore[sessionId]) return
      const cursor = this.historyCursor[sessionId]
      if (!cursor) return
      this.historyOlderLoading[sessionId] = true
      this.historyOlderError[sessionId] = ''
      try {
        const history = await getSessionHistory(projectId, sessionId, {
          limit: historyPageSize,
          before: cursor,
          includeImages: false,
        })
        if (!this.historyLoaded[sessionId]) return
        const older = historyEntriesFromEvents(sessionId, history.events)
        const list = this.ensureMessages(sessionId)
        this.messages[sessionId] = [...older, ...list]
        applyHistoryPageMetadata(this, sessionId, {
          eventsCount: history.events.length,
          truncated: history.truncated || Boolean(this.historyTruncated[sessionId]),
          nextCursor: history.nextCursor,
          hasMore: history.hasMore,
          setTailGuard: false,
        })
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.historyOlderError[sessionId] = describeApiError(error)
      } finally {
        this.historyOlderLoading[sessionId] = false
      }
    },

    // openSession attaches the live stream first when needed (preventing gap
    // loss between fetch and subscribe), then loads full history (or catches
    // up incrementally from lastEventSeq when cached) with sequence dedupe.
    async openSession(projectId: number, sessionId: string) {
      await this.continueSession(projectId, sessionId)
      this.activateSession(projectId, sessionId)
      await this.loadHistory(projectId, sessionId)
    },

    getSessionCommandsCache(sessionId: string): PlatformCommand[] | undefined {
      return this.commandsBySession[sessionId]
    },

    setSessionCommandsCache(sessionId: string, commands: PlatformCommand[]) {
      if (!sessionId) return
      if (commands.length > 0) {
        this.commandsBySession[sessionId] = [...commands]
      } else {
        delete this.commandsBySession[sessionId]
      }
    },

    clearSessionCommandsCache(sessionId?: string) {
      if (sessionId) {
        delete this.commandsBySession[sessionId]
      } else {
        this.commandsBySession = {}
      }
    },

    async loadSessionCommandsCached(
      projectId: number,
      sessionId: string,
      force = false,
    ): Promise<PlatformCommand[]> {
      if (!projectId || !sessionId) return []
      const cached = this.commandsBySession[sessionId]
      if (!force && cached && cached.length > 0) {
        return cached
      }
      const resp = await listSessionCommands(projectId, sessionId)
      const commands = resp.commands || []
      if (commands.length > 0) {
        this.commandsBySession[sessionId] = commands
      } else {
        delete this.commandsBySession[sessionId]
      }
      return commands
    },

    // refreshSessionTab refreshes the active session state and re-reads DB
    // history cleanly without forcing an external agent history reload.
    async refreshSessionTab(projectId: number, sessionId: string): Promise<boolean> {
      try {
        await this.unsubscribe(sessionId)
        resetSessionHistoryState(this, sessionId)
        forgetResumePosition(sessionId)
        if (!this.commandsBySession[sessionId]?.length) {
          delete this.commandsBySession[sessionId]
        }
        await Promise.all([
          this.refreshSessions(projectId),
          this.openSession(projectId, sessionId),
        ])
        return !this.historyError[sessionId]
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        this.errorCode = ''
        return false
      }
    },

    // reloadSessionFromAgent explicitly queries the backing agent to
    // incrementally update DB session history and refreshes live commands/view.
    async reloadSessionFromAgent(projectId: number, sessionId: string): Promise<boolean> {
      try {
        const wasStreaming = hasOpenStream(sessionId)
        if (wasStreaming) {
          await this.unsubscribe(sessionId)
        }
        const history = await reloadProjectSessionHistory(projectId, sessionId)
        const entries = historyEntriesFromEvents(sessionId, history.events)
        applyReloadedHistoryState(this, sessionId, entries, {
          eventsCount: history.events.length,
          truncated: history.truncated,
          nextCursor: history.nextCursor,
          hasMore: history.hasMore,
        })
        forgetResumePosition(sessionId)
        this.clearSessionCommandsCache(sessionId)
        void this.refreshSessions(projectId)
        void this.loadSessionCommandsCached(projectId, sessionId, true).catch(() => undefined)
        await this.activateSession(projectId, sessionId)
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.error = describeApiError(error)
        this.errorCode = ''
        return false
      }
    },

    appendMessage(
      sessionId: string,
      role: string,
      text: string,
      final: boolean,
      sequence: number,
      model?: MessageModel,
      usage?: MessageUsage,
      images?: ImageAttachment[],
      timestamp?: string,
      turnId?: string,
    ) {
      const list = this.ensureMessages(sessionId)
      // A user message starts a new turn; never fall back to the previous turn's ID.
      const resolvedTurnId = role === 'user' ? turnId : (turnId || this.latestTurnIds[sessionId])
      const open = findOpenStreaming(list, 'message', role)
      if (open) {
        if (final) {
          // A final event carries the block's full snapshot (the adapter no
          // longer collapses it after deltas), so it replaces the accumulated
          // prefix — this is also how a viewer that joined mid-message
          // converges instead of keeping a truncated text.
          if (text !== '') open.text = text
          open.streaming = false
        } else if (text !== '') {
          open.text += text
        }
        if (images && images.length > 0) open.images = images
        if (model) open.model = model
        // Usage rides final events only; a late terminator still anchors the
        // block even when its text was already complete.
        if (final && usage) open.usage = usage
        if (timestamp && !open.timestamp) open.timestamp = timestamp
        if (typeof sequence === 'number' && sequence > 0) open.sequence = sequence
        if (resolvedTurnId && !open.turnId) open.turnId = resolvedTurnId
        return
      }
      // An empty event with no open block: a terminator whose block already
      // settled (or never streamed) renders nothing but a blank bubble, so it
      // is dropped rather than pushed.
      if (text === '' && (!images || images.length === 0)) return
      const entryId = nextEntryID(sessionId, sequence, 'message')
      const existing = list.find((item) => item.id === entryId)
      if (existing) {
        if (text !== '') existing.text = text
        existing.streaming = !final
        if (model) existing.model = model
        if (final && usage) existing.usage = usage
        if (timestamp && !existing.timestamp) existing.timestamp = timestamp
        if (typeof sequence === 'number' && sequence > 0) existing.sequence = sequence
        if (resolvedTurnId && !existing.turnId) existing.turnId = resolvedTurnId
        return
      }
      list.push({
        id: entryId,
        kind: 'message',
        role,
        text,
        images,
        streaming: !final,
        timestamp: timestamp || new Date().toISOString(),
        sequence: typeof sequence === 'number' && sequence > 0 ? sequence : undefined,
        turnId: resolvedTurnId || undefined,
        model,
        usage: final ? usage : undefined,
      })
    },

    // appendThinking adds settled reasoning to the log (non-typewriter by default,
    // merging into any still-open thinking block if legacy chunks arrive).
    appendThinking(
      sessionId: string,
      text: string,
      final: boolean,
      sequence: number,
      durationMs?: number,
      turnId?: string,
    ) {
      const list = this.ensureMessages(sessionId)
      const resolvedTurnId = turnId || this.latestTurnIds[sessionId]
      const open = findOpenStreaming(list, 'thinking')
      if (open) {
        if (final) {
          if (text !== '') open.text = text
          if (durationMs !== undefined) open.durationMs = durationMs
          open.streaming = false
          if (typeof sequence === 'number' && sequence > 0) open.sequence = sequence
          if (resolvedTurnId && !open.turnId) open.turnId = resolvedTurnId
          return
        }
        if (text !== '') open.text += text
        return
      }
      if (text !== '') {
        const entry: ChatEntry = {
          id: nextEntryID(sessionId, sequence, 'thinking'),
          kind: 'thinking',
          role: 'assistant',
          text,
          durationMs,
          streaming: !final,
          sequence: typeof sequence === 'number' && sequence > 0 ? sequence : undefined,
          turnId: resolvedTurnId || undefined,
        }
        // If an assistant message has already started streaming for this step
        // while thinking arrived only upon settling, place the settled thinking
        // immediately before that in-flight assistant message so live order
        // stays consistent with refreshed transcript order.
        const openMsg = findOpenStreaming(list, 'message', 'assistant')
        if (openMsg) {
          const idx = list.lastIndexOf(openMsg)
          if (idx >= 0) {
            list.splice(idx, 0, entry)
            return
          }
        }
        list.push(entry)
      }
    },

    applyUsageSnapshot(sessionId: string, snapshot: SessionUsageSnapshot | undefined) {
      if (!snapshot) return
      if (snapshot.contextUsed !== undefined) {
        this.sessionContextUsed[sessionId] = snapshot.contextUsed
        if (snapshot.contextUsed === null) {
          delete this.lifecycleUsage[sessionId]
        }
      }
      if (typeof snapshot.contextLimit === 'number' && snapshot.contextLimit > 0) {
        this.sessionContextLimits[sessionId] = snapshot.contextLimit
      }
      if (snapshot.sessionStats) {
        this.sessionTokenStats[sessionId] = snapshot.sessionStats
      }
    },

    hydrateUsageSnapshots(sessions: AgentSession[]) {
      for (const session of sessions) {
        if (session.usageSnapshot) {
          this.applyUsageSnapshot(session.id, session.usageSnapshot)
        }
      }
    },

    applyLifecycle(sessionId: string, event: NormalizedEvent) {
      const state = event.lifecycle?.state
      // A turn-level usage report is the freshest context anchor: it arrives
      // after the turn's messages, so it overrides any message anchor.
      if (event.lifecycle?.contextUsed !== undefined) {
        this.sessionContextUsed[sessionId] = event.lifecycle.contextUsed
        if (event.lifecycle.contextUsed === null) {
          delete this.lifecycleUsage[sessionId]
        }
      }
      if (event.lifecycle?.usage) {
        this.lifecycleUsage[sessionId] = event.lifecycle.usage
      }
      if (event.lifecycle?.contextLimit && event.lifecycle.contextLimit > 0) {
        this.sessionContextLimits[sessionId] = event.lifecycle.contextLimit
      }
      if (event.lifecycle?.sessionStats) {
        this.sessionTokenStats[sessionId] = event.lifecycle.sessionStats
      }
      if (state === 'stopped') {
        this.setStatus(sessionId, 'stopped')
        return
      }
      // A failed/errored instance means the session is no longer usable; it is
      // reported disconnected (resumable once a capable instance runs again).
      if (state === 'failed' || state === 'error' || state === 'disconnected') {
        this.setStatus(sessionId, 'disconnected')
      }
    },

    // applyTurn follows a turn boundary: a started turn makes the open panel's
    // send action a stop action, and an ended one settles whatever is still
    // streaming. The outcome changes no log entry: an error that explains a
    // failure arrives as its own error event. If the turn ended while entries
    // were still streaming, their final full-text frames were likely lost
    // under congestion (a dropped message frame never self-heals online), so
    // a deferred repair re-fetches the transcript and backfills from the
    // final snapshots — the same convergence a page refresh would produce.
    applyTurn(sessionId: string, turn: TurnPayload) {
      if (turn.id && turn.id !== 'stream-join') {
        this.latestTurnIds[sessionId] = turn.id
      }
      if (turn.phase === 'started') {
        this.setTurn(sessionId, 'running')
        if (turn.id && turn.id !== 'stream-join' && this.turnProgress[sessionId]?.turnId !== turn.id) {
          delete this.turnProgress[sessionId]
        }
        return
      }
      const hadStreaming = (this.messages[sessionId] ?? []).some((entry) => entry.streaming)
      this.setTurn(sessionId, 'idle')
      this.settleStreaming(sessionId)
      if (this.turnProgress[sessionId]) {
        this.turnProgress[sessionId] = {
          ...this.turnProgress[sessionId],
          phase: 'ended',
        }
      }
      if (hadStreaming) this.scheduleStreamingRepair(sessionId)
    },

    applyTurnProgress(sessionId: string, progress: TurnProgress) {
      if (!progress || !progress.turnId) return
      this.latestTurnIds[sessionId] = progress.turnId
      this.turnProgress[sessionId] = progress
    },

    applyTurnChanges(sessionId: string, changes: TurnChangeSet) {
      if (!changes || !changes.turnId) return
      const normalized: TurnChangeSet = {
        ...changes,
        files: Array.isArray(changes.files) ? changes.files : [],
      }
      this.latestTurnIds[sessionId] = normalized.turnId
      if (!this.turnChangesBySession[sessionId]) {
        this.turnChangesBySession[sessionId] = {}
      }
      this.turnChangesBySession[sessionId][normalized.turnId] = normalized
      const sess = this.sessionById(sessionId)
      if (sess?.projectId) {
        useWorkspaceDockStore().notifyScopeChanged(sess.projectId, normalized.worktreeId ?? sess.worktreeId ?? 0)
      }
    },

    applySessionUpdated(sessionId: string, patch: { title?: string }) {
      if (!patch || typeof patch.title !== 'string') return
      const nextTitle = patch.title.trim()
      if (!nextTitle) return
      this.sessions = this.sessions.map((entry) =>
        entry.id === sessionId ? { ...entry, title: nextTitle } : entry,
      )
      this.revision++
    },

    hydrateActiveTurn(sessionId: string, activeTurn: TurnSnapshot) {
      if (!activeTurn) return
      if (activeTurn.turnId) {
        this.latestTurnIds[sessionId] = activeTurn.turnId
      }
      if (activeTurn.progress) {
        this.applyTurnProgress(sessionId, activeTurn.progress)
      }
      if (activeTurn.changes) {
        this.applyTurnChanges(sessionId, activeTurn.changes)
      }
      const inFlight = activeTurn.inFlightMessage
      if (!inFlight || inFlight.text === '') return

      const list = this.ensureMessages(sessionId)
      const open = findOpenStreaming(list, 'message', inFlight.role)
      if (open) {
        if (!inFlight.streaming || inFlight.text.length >= open.text.length) {
          open.text = inFlight.text
        }
        open.streaming = inFlight.streaming
        if (inFlight.model) open.model = inFlight.model
        return
      }
      // Avoid duplicating if history replay already loaded the exact same final message.
      const lastAssistant = [...list].reverse().find((e) => e.kind === 'message' && e.role === inFlight.role)
      if (lastAssistant && lastAssistant.text === inFlight.text && !inFlight.streaming) {
        return
      }
      if (lastAssistant && lastAssistant.text === inFlight.text && inFlight.streaming) {
        lastAssistant.streaming = true
        return
      }
      list.push({
        id: nextEntryID(sessionId, inFlight.sequence, 'message'),
        kind: 'message',
        role: inFlight.role,
        text: inFlight.text,
        streaming: inFlight.streaming,
        timestamp: new Date().toISOString(),
        model: inFlight.model,
      })
    },

    // scheduleStreamingRepair arms a one-shot delayed repair for a session
    // whose turn ended with streaming entries still open. The delay lets a
    // final frame that raced past the turn boundary land first; the repair
    // itself re-checks log shape and turn state, so it never races a live
    // turn into a stale overwrite (see repairDanglingEntries).
    scheduleStreamingRepair(sessionId: string) {
      const projectId = this.projectIdOfSession(sessionId)
      if (!projectId) return
      const pending = repairTimers.get(sessionId)
      if (pending) clearTimeout(pending)
      repairTimers.set(
        sessionId,
        setTimeout(() => {
          repairTimers.delete(sessionId)
          void this.repairDanglingEntries(projectId, sessionId)
        }, repairDelayMs),
      )
    },

    projectIdOfSession(sessionId: string): number | undefined {
      for (const [pid, list] of Object.entries(this.sessionsByProject)) {
        if (list.some((entry) => entry.id === sessionId)) return Number(pid)
      }
      return undefined
    },

    applyInteraction(sessionId: string, payload: InteractionPayload) {
      useInteractionsStore().applyInteraction(sessionId, payload)
    },

    applyInteractionSnapshot(sessionId: string, snapshot: InteractionSnapshot) {
      useInteractionsStore().applySnapshot(sessionId, snapshot)
    },

    setTurn(sessionId: string, turn: AgentSession['turn']) {
      if (turn) {
        this.sessionTurns[sessionId] = turn
      }
      this.sessions = this.sessions.map((entry) =>
        entry.id === sessionId ? { ...entry, turn } : entry,
      )
      for (const pId in this.sessionsByProject) {
        this.sessionsByProject[pId] = this.sessionsByProject[pId].map((entry) =>
          entry.id === sessionId ? { ...entry, turn } : entry,
        )
      }
    },

    // consumeFirstMessageFailure returns and clears the failed-first-message
    // record of a session, if any. The chat panel calls it once when it opens
    // so the composer can offer the text again.
    consumeFirstMessageFailure(sessionId: string) {
      const record = this.firstMessageFailures[sessionId]
      if (record) delete this.firstMessageFailures[sessionId]
      return record ?? null
    },

    // repairDanglingEntries settles transcript entries left streaming by a
    // turn that finished before the stream opened: history replayed an
    // in-flight snapshot, and the final full-text event was broadcast before
    // any subscriber existed, so no event will ever close those entries.
    // One history re-fetch repairs the last streamed assistant message and
    // thinking block from their final snapshots. A turn still running
    // settles through its own events and is left alone; the repair aborts
    // when entries changed meanwhile, so it never races a live turn into a
    // stale overwrite. A failed repair is silent — the entries keep their
    // streaming cursor until the next open repairs them.
    async repairDanglingEntries(projectId: number, sessionId: string) {
      const before = this.messages[sessionId]
      if (!before || !before.some((entry) => entry.streaming)) return
      const session = this.sessionById(sessionId)
      if (!session || session.turn === 'running') return
      // Snapshot the log's shape now: the fetch below awaits, and any entry
      // that lands meanwhile means the live stream owns the log again.
      const beforeCount = before.length
      const beforeLastId = before.length > 0 ? before[before.length - 1].id : ''
      let history: SessionHistory
      try {
        history = await getSessionHistory(projectId, sessionId, {
          limit: historyTailWindow,
          includeImages: false,
        })
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        return
      }
      let lastMessage: MessagePayload | null = null
      let lastThinking: ThinkingPayload | null = null
      for (const event of history.events) {
        if (event.type === 'message' && event.message && event.message.final && event.message.role === 'assistant') {
          lastMessage = event.message
        }
        if (event.type === 'thinking' && event.thinking && event.thinking.final) {
          lastThinking = event.thinking
        }
      }
      const list = this.messages[sessionId]
      // Something arrived while the history was in flight: the live stream
      // owns the entries now, so the stale snapshots must not overwrite it.
      if (!list || list.length !== beforeCount) return
      if (list.length > 0 && list[list.length - 1].id !== beforeLastId) return
      for (const entry of list) {
        if (!entry.streaming) continue
        if (entry.kind === 'message' && entry.role === 'assistant' && lastMessage) {
          entry.text = lastMessage.text
          entry.streaming = false
        } else if (entry.kind === 'thinking' && lastThinking) {
          entry.text = lastThinking.text
          entry.streaming = false
        }
      }
    },

    // settleStreaming closes every still-open entry of a session. A turn that
    // ended (settled, interrupted or failed) can no longer extend them, and a
    // block left streaming shows a cursor that never stops blinking.
    settleStreaming(sessionId: string) {
      for (const entry of this.messages[sessionId] ?? []) {
        entry.streaming = false
      }
      delete this.echoPending[sessionId]
    },

    setStatus(sessionId: string, status: AgentSession['status']) {
      this.sessions = this.sessions.map((entry) =>
        entry.id === sessionId ? { ...entry, status } : entry,
      )
    },

    ensureMessages(sessionId: string): ChatEntry[] {
      if (!this.messages[sessionId]) this.messages[sessionId] = []
      return this.messages[sessionId]
    },

    pushEntry(sessionId: string, entry: ChatEntry) {
      this.ensureMessages(sessionId).push(entry)
    },

    // upsertToolEntry merges incremental live tool_call progress updates by
    // callId so repeated ACP `tool_call_update` frames enrich one card instead
    // of duplicating rows.
    upsertToolEntry(sessionId: string, entry: ChatEntry) {
      const list = this.ensureMessages(sessionId)
      if (entry.callId) {
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const prev = list[i]
          if (prev.kind === 'tool_call' && prev.callId === entry.callId) {
            if (entry.name) prev.name = entry.name
            if (entry.title) prev.title = entry.title
            if (entry.toolKind) prev.toolKind = entry.toolKind
            if (entry.targets && entry.targets.length > 0) prev.targets = entry.targets
            if (entry.input !== undefined) prev.input = entry.input
            if (entry.status) prev.status = entry.status
            return
          }
        }
      }
      list.push(entry)
    },

    applyBashExecution(sessionId: string, event: NormalizedEvent) {
      const b = event.bashExecution
      if (!b) return
      const list = this.ensureMessages(sessionId)
      const existing = list.find((e) => e.kind === 'bash_execution' && e.id === b.id)
      if (b.phase === 'started') {
        if (existing) return
        list.push({
          id: b.id,
          kind: 'bash_execution',
          role: 'user',
          text: '',
          streaming: true,
          timestamp: event.timestamp,
          sequence: event.sequence,
          command: b.command,
          cwd: b.cwd,
          exitCode: null,
          cancelled: false,
          truncated: false,
          excludeFromContext: b.excludeFromContext,
          durationMs: 0,
        })
        return
      }
      if (b.phase === 'delta') {
        if (existing) {
          existing.text += b.output
          existing.streaming = true
        } else {
          list.push({
            id: b.id,
            kind: 'bash_execution',
            role: 'user',
            text: b.output,
            streaming: true,
            timestamp: event.timestamp,
            sequence: event.sequence,
            command: b.command,
            cwd: b.cwd,
            exitCode: null,
            cancelled: false,
            truncated: false,
            excludeFromContext: b.excludeFromContext,
            durationMs: 0,
          })
        }
        return
      }
      // phase === 'ended'
      if (existing) {
        existing.text = b.output
        existing.streaming = false
        existing.sequence = event.sequence
        existing.exitCode = b.exitCode
        existing.cancelled = b.cancelled
        existing.truncated = b.truncated
        existing.fullOutputPath = b.fullOutputPath
        existing.excludeFromContext = b.excludeFromContext
        existing.durationMs = b.durationMs
        existing.isError = b.exitCode !== null && b.exitCode !== 0
      } else {
        list.push({
          id: b.id,
          kind: 'bash_execution',
          role: 'user',
          text: b.output,
          streaming: false,
          timestamp: event.timestamp,
          sequence: event.sequence,
          command: b.command,
          cwd: b.cwd,
          exitCode: b.exitCode,
          cancelled: b.cancelled,
          truncated: b.truncated,
          fullOutputPath: b.fullOutputPath,
          excludeFromContext: b.excludeFromContext,
          durationMs: b.durationMs,
          isError: b.exitCode !== null && b.exitCode !== 0,
        })
      }
    },

    async runBashCommand(
      projectId: number,
      sessionId: string,
      command: string,
      excludeFromContext: boolean,
    ) {
      try {
        const res = await executeSessionBash(projectId, sessionId, {
          command,
          excludeFromContext,
        })
        this.error = ''
        this.errorCode = ''
        return res
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.error = describeApiError(error)
        this.errorCode = ''
        return null
      }
    },

    // recordPersistedEvent stores a finalized normalized event in the session's
    // ordered cache, returning false when its sequence was already recorded.
    recordPersistedEvent(sessionId: string, event: NormalizedEvent): boolean {
      if (typeof event.sequence !== 'number' || !Number.isFinite(event.sequence)) return true
      // Ignore ephemeral timestamp-sized sequences emitted with persist=false
      if (event.sequence > 1_000_000_000_000) return true
      const list = this.eventsBySession[sessionId] ?? (this.eventsBySession[sessionId] = [])
      if (list.some((ev) => ev.sequence === event.sequence)) {
        return false
      }
      list.push(event)
      if (event.sequence > (this.lastEventSeq[sessionId] ?? 0)) {
        this.lastEventSeq[sessionId] = event.sequence
      }
      return true
    },

    appendNotice(sessionId: string, text: string) {
      const list = this.ensureMessages(sessionId)
      list.push({
        id: nextEntryID(sessionId, Date.now(), 'notice'),
        kind: 'notice',
        role: 'system',
        text,
        streaming: false,
      })
    },

    // setModel remembers a model the user explicitly chose for one session. It
    // is view state the platform keeps for convenience — the model is not
    // persisted to the session index; the backend still receives it with each
    // message. It outranks the session's own model when the composer resolves
    // which model to show and send.
    setModel(sessionId: string, model: string) {
      const oldModel = this.modelFor(sessionId)
      if (this.selectedModels[sessionId] === model) return
      this.selectedModels[sessionId] = model
      this.sessions = this.sessions.map((entry) => (entry.id === sessionId ? { ...entry, model } : entry))
      if (model && oldModel && oldModel !== model && (this.messages[sessionId]?.length ?? 0) > 0) {
        this.appendNotice(sessionId, `已切换模型为: ${model}`)
      }
    },

    // setAutoModel records the model the picker selected on its own (the
    // backend's first model) for a session. It is kept apart from the user's
    // explicit choice so a session's own model can take precedence without
    // being mistaken for a deliberate pick.
    setAutoModel(sessionId: string, model: string) {
      if (this.autoModels[sessionId] === model) return
      this.autoModels[sessionId] = model
    },

    async sendMessage(
      projectId: number,
      sessionId: string,
      text: string,
      model?: string,
      images?: ImageAttachment[],
      executionMode?: ExecutionMode,
      thinkingLevel?: string,
    ) {
      const trimmed = text.trim()
      if (trimmed === '' && (!images || images.length === 0)) return null
      // Show the user's turn immediately; the stream echo is matched against
      // this pending text and dropped.
      this.appendMessage(
        sessionId,
        'user',
        trimmed,
        true,
        0,
        undefined,
        undefined,
        images,
        new Date().toISOString(),
      )
      this.echoPending[sessionId] = trimmed
      try {
        const body: SendMessageBody = { text: trimmed }
        if (model) body.model = model
        if (thinkingLevel) body.thinkingLevel = thinkingLevel
        if (executionMode) body.executionMode = executionMode
        if (images && images.length > 0) body.images = images
        const updated = await sendProjectSessionMessage(projectId, sessionId, body)
        if (updated) {
          if (updated.turn) {
            this.sessionTurns[sessionId] = updated.turn
          }
          this.sessions = this.sessions.map((entry) => (entry.id === sessionId ? updated : entry))
          for (const pId in this.sessionsByProject) {
            this.sessionsByProject[pId] = this.sessionsByProject[pId].map((entry) =>
              entry.id === sessionId ? updated : entry,
            )
          }
        }
        this.error = ''
        this.errorCode = ''
        return updated
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.error = describeApiError(error)
        this.errorCode = ''
        return null
      }
    },

    async continueSession(projectId: number, sessionId: string) {
      try {
        const updated = await continueProjectSession(projectId, sessionId)
        // The response replaces the list entry, so it must be trusted like any
        // other server DTO: a null/undefined payload (an empty or truncated
        // 2xx body — e.g. a request cut mid-flight by a local service restart)
        // must keep the last good entry instead of injecting null into the
        // session index and crashing every derived getter.
        if (updated) {
          if (updated.turn) {
            this.sessionTurns[sessionId] = updated.turn
          }
          this.sessions = this.sessions.map((entry) => (entry.id === sessionId ? updated : entry))
          for (const pId in this.sessionsByProject) {
            this.sessionsByProject[pId] = this.sessionsByProject[pId].map((entry) =>
              entry.id === sessionId ? updated : entry,
            )
          }
          this.error = ''
          this.errorCode = ''
        }
        return updated
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.error = describeApiError(error)
        // A refused reconnect is the case the panel renders as "reconnect once
        // the service is up", so the code has to survive the copy.
        this.errorCode = error instanceof ApiError ? error.code : ''
        return null
      }
    },

    // Interrupts the session's current turn. The server's returned DTO
    // replaces the list entry, so the turn state is never optimistic; an idle
    // session is an idempotent success and produces no error.
    //
    // One thing the DTO may not be trusted about: the turn. The backend builds
    // the response from the row as it stood when the interrupt was accepted,
    // while the event stream reports the interruption as soon as the agent
    // stops — so a response can arrive *after* the stream already settled the
    // turn and say it is still running. An interrupt can only end a turn, so a
    // turn the live stream has settled is never rewound.
    async interrupt(projectId: number, sessionId: string) {
      try {
        const interrupted = await interruptProjectSession(projectId, sessionId)
        if (interrupted) {
          this.sessions = this.sessions.map((entry) =>
            entry.id === sessionId ? keepSettledTurn(entry, interrupted) : entry,
          )
          this.error = ''
          this.errorCode = ''
        }
        return interrupted
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.error = describeApiError(error)
        this.errorCode = ''
        return null
      }
    },

    // Stops the session's own run: an in-flight turn is interrupted and the
    // session is marked stopped. The instance and the session's siblings are
    // untouched, because each session has its own run.
    async stopSession(projectId: number, sessionId: string) {
      try {
        const stopped = await stopProjectSession(projectId, sessionId)
        if (stopped) {
          this.sessions = this.sessions.map((entry) => (entry.id === sessionId ? stopped : entry))
          this.error = ''
          this.errorCode = ''
        }
        return stopped
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.error = describeApiError(error)
        this.errorCode = ''
        return null
      }
    },
  },
})
