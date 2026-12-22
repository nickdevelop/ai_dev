import type { ChatEntry } from '../shared/chat/sessionLog'

// State-transition helpers shared across sessions store history actions so
// loadHistory, loadOlderHistory, refreshSessionTab, and reloadSessionFromAgent
// maintain identical pagination/cursor/guard invariants without duplication.

export interface SessionHistorySlice {
  messages: Record<string, ChatEntry[]>
  echoPending: Record<string, string>
  historyLoaded: Record<string, boolean>
  historyTruncated: Record<string, boolean>
  historyError: Record<string, string>
  historyTailGuard: Record<string, boolean>
  historyCursor: Record<string, string>
  historyHasMore: Record<string, boolean>
  historyOlderLoading: Record<string, boolean>
  historyOlderError: Record<string, string>
}

export interface HistoryPageMeta {
  eventsCount: number
  truncated: boolean
  nextCursor?: string
  hasMore?: boolean
  setTailGuard?: boolean
}

export function resetSessionHistoryState(state: SessionHistorySlice, sessionId: string) {
  state.messages[sessionId] = []
  state.historyLoaded[sessionId] = false
  state.historyError[sessionId] = ''
  state.historyTailGuard[sessionId] = false
  state.historyCursor[sessionId] = ''
  state.historyHasMore[sessionId] = false
  state.historyOlderError[sessionId] = ''
  state.historyOlderLoading[sessionId] = false
}

export function applyHistoryPageMetadata(
  state: SessionHistorySlice,
  sessionId: string,
  meta: HistoryPageMeta,
) {
  if (meta.setTailGuard !== false && meta.eventsCount > 0) {
    state.historyTailGuard[sessionId] = true
  }
  state.historyTruncated[sessionId] = meta.truncated
  state.historyCursor[sessionId] = meta.nextCursor ?? ''
  state.historyHasMore[sessionId] = meta.hasMore === true
  state.historyOlderError[sessionId] = ''
  state.historyLoaded[sessionId] = true
}

export function applyReloadedHistoryState(
  state: SessionHistorySlice,
  sessionId: string,
  entries: ChatEntry[],
  meta: HistoryPageMeta,
) {
  delete state.echoPending[sessionId]
  state.messages[sessionId] = entries
  state.historyTailGuard[sessionId] = meta.eventsCount > 0
  state.historyTruncated[sessionId] = meta.truncated
  state.historyCursor[sessionId] = meta.nextCursor ?? ''
  state.historyHasMore[sessionId] = meta.hasMore === true
  state.historyError[sessionId] = ''
  state.historyOlderError[sessionId] = ''
  state.historyOlderLoading[sessionId] = false
  state.historyLoaded[sessionId] = true
}
