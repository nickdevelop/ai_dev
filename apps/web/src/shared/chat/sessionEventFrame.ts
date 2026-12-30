// Pure event frame dispatcher for workspace agent sessions.
// Extracted from SessionEventStream.ts so EventBusClient and SessionEventStream
// stay acyclic without duplicating the StreamStore contract.

import type {
  AgentSession,
  ImageAttachment,
  InteractionPayload,
  InteractionSnapshot,
  MessageModel,
  MessageUsage,
  NormalizedEvent,
  TurnChangeSet,
  TurnPayload,
  TurnProgress,
  TurnSnapshot,
} from '../../api/sessions'
import type { ChatEntry, StreamStatus } from './sessionLog'
import { entryFromEvent } from './sessionLog'

export interface StreamStore {
  streamStatus: Record<string, StreamStatus>
  messages: Record<string, ChatEntry[]>
  historyTailGuard: Record<string, boolean>
  echoPending: Record<string, string>
  sessionById: (sessionId: string) => AgentSession | null
  pushEntry: (sessionId: string, entry: ChatEntry) => void
  upsertToolEntry?: (sessionId: string, entry: ChatEntry) => void
  applyBashExecution?: (sessionId: string, event: NormalizedEvent) => void
  recordPersistedEvent?: (sessionId: string, event: NormalizedEvent) => boolean
  setTurn: (sessionId: string, turn: AgentSession['turn']) => void
  settleStreaming: (sessionId: string) => void
  applyTurn: (sessionId: string, turn: TurnPayload) => void
  applyInteraction: (sessionId: string, payload: InteractionPayload) => void
  applyInteractionSnapshot: (sessionId: string, snapshot: InteractionSnapshot) => void
  subscribe: (projectId: number, sessionId: string) => void
  appendMessage: (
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
  ) => void
  appendThinking: (
    sessionId: string,
    text: string,
    final: boolean,
    sequence: number,
    durationMs?: number,
    turnId?: string,
  ) => void
  applyLifecycle: (sessionId: string, event: NormalizedEvent) => void
  applyTurnProgress?: (sessionId: string, progress: TurnProgress) => void
  applyTurnChanges?: (sessionId: string, changes: TurnChangeSet) => void
  applySessionUpdated?: (sessionId: string, patch: { title?: string }) => void
  hydrateActiveTurn?: (sessionId: string, activeTurn: TurnSnapshot) => void
  repairDanglingEntries: (projectId: number, sessionId: string) => Promise<void>
  rebuildFromHistory: (projectId: number, sessionId: string) => Promise<void>
}

// consumeEventFrame applies one normalized event to its owning session.
// Events addressed to any other instance or session are dropped, which is
// what keeps instances isolated in the UI.
export function consumeEventFrame(store: StreamStore, sessionId: string, data: string) {
  let event: NormalizedEvent
  try {
    event = JSON.parse(data) as NormalizedEvent
  } catch {
    return
  }
  const session = store.sessionById(sessionId)
  if (!session) return
  if (event.instanceId && event.instanceId !== session.instanceId) return
  if (event.sessionId && event.sessionId !== sessionId) return

  if (event.type === 'message') {
    if (!event.message) return
    if (event.message.final && store.recordPersistedEvent) {
      store.recordPersistedEvent(sessionId, event)
    }
    if (consumeHistoryGuard(store, sessionId, event.message.role, event.message.text)) return
    if (event.message.role === 'user' && store.echoPending[sessionId] === event.message.text) {
      // The echo of the turn the workbench sent itself: already shown.
      // Stamp the server-assigned sequence and turnId onto the optimistic entry
      // so live turn grouping matches the persisted transcript.
      const list = store.messages[sessionId]
      if (list) {
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const entry = list[i]
          if (entry.kind === 'message' && entry.role === 'user' && entry.text === event.message.text) {
            if (typeof event.sequence === 'number' && event.sequence > 0) entry.sequence = event.sequence
            if (event.turnId && !entry.turnId) entry.turnId = event.turnId
            break
          }
        }
      }
      delete store.echoPending[sessionId]
      return
    }
    if (event.message.role !== 'user') {
      // The agent answered; no echo can still be pending for this text.
      delete store.echoPending[sessionId]
    }
    store.appendMessage(
      sessionId,
      event.message.role,
      event.message.text,
      event.message.final,
      event.sequence,
      event.message.model,
      event.message.usage,
      event.message.images,
      event.timestamp,
      event.turnId,
    )
    return
  }
  if (event.type === 'thinking') {
    const thinking = event.thinking
    if (!thinking) {
      return
    }
    if (thinking.final && store.recordPersistedEvent) {
      store.recordPersistedEvent(sessionId, event)
    }
    store.appendThinking(
      sessionId,
      thinking.text ?? '',
      Boolean(thinking.final),
      event.sequence,
      thinking.durationMs,
      event.turnId,
    )
    return
  }
  if (event.type === 'lifecycle') {
    store.applyLifecycle(sessionId, event)
    return
  }
  if (event.type === 'turn') {
    if (event.turn) store.applyTurn(sessionId, event.turn)
    return
  }
  if (event.type === 'interaction') {
    if (event.interaction) store.applyInteraction(sessionId, event.interaction)
    return
  }
  if ((event.type as string) === 'turn_changes') {
    store.applyTurnChanges?.(sessionId, event as unknown as TurnChangeSet)
    return
  }
  if (event.type === 'bash_execution') {
    if (!event.bashExecution) return
    if (event.bashExecution.phase === 'ended' && store.recordPersistedEvent) {
      const accepted = store.recordPersistedEvent(sessionId, event)
      if (!accepted) return
    }
    if (store.applyBashExecution) {
      store.applyBashExecution(sessionId, event)
      return
    }
  }
  if (event.type === 'tool_result' || event.type === 'error') {
    if (store.recordPersistedEvent) {
      const accepted = store.recordPersistedEvent(sessionId, event)
      if (!accepted) return
    }
  }
  const entry = entryFromEvent(sessionId, event)
  if (!entry) return
  if (entry.kind === 'tool_call' && store.upsertToolEntry) {
    store.upsertToolEntry(sessionId, entry)
    return
  }
  store.pushEntry(sessionId, entry)
}

// consumeHistoryGuard reports whether a live message is a re-delivery of
// the line history ended with, which the backend may send once right after
// a replay. The guard is spent on the first live message either way, so a
// genuinely repeated sentence later in the conversation is never dropped.
function consumeHistoryGuard(store: StreamStore, sessionId: string, role: string, text: string): boolean {
  if (!store.historyTailGuard[sessionId]) return false
  store.historyTailGuard[sessionId] = false
  const last = [...(store.messages[sessionId] ?? [])]
    .reverse()
    .find((entry) => entry.kind === 'message')
  return last !== undefined && last.role === role && last.text === text
}
