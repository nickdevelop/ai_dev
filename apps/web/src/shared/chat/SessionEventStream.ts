// The chat feature's execution layer: one module owns every SSE connection of
// the workbench and routes normalized event frames into the session store.
// Keeping the live EventSource handles outside reactive state and outside the
// store keeps browser resources out of Vue's proxies; the store stays pure
// data (features/chat/state) and this module owns the event consumption.

import {
  clearAllResumePositions,
  closeBus,
  forgetSessionResumePosition,
  getSubscribedSessionIds,
  hasSubscribedSession,
  resubscribeSessionOnBus,
  subscribeSessionOnBus,
  unsubscribeSessionFromBus,
} from './EventBusClient'
import { consumeEventFrame, type StreamStore } from './sessionEventFrame'

export { consumeEventFrame, type StreamStore }

export function clearStreamRepair(_sessionId: string) {
  // Bus manages connection health centrally at the window level
}

export function hasOpenStream(sessionId: string): boolean {
  return hasSubscribedSession(sessionId)
}

// forgetResumePosition drops the resume marker when the log itself is rebuilt
// (a deleted or re-replayed session): the next dial starts from the top.
export function forgetResumePosition(sessionId: string) {
  forgetSessionResumePosition(sessionId)
}

export function clearResumePositions() {
  clearAllResumePositions()
}

export function openStreamIds(): string[] {
  return getSubscribedSessionIds()
}

// subscribeSession delegates to the multiplexed event bus.
export function subscribeSession(store: StreamStore, projectId: number, sessionId: string) {
  return subscribeSessionOnBus(store, projectId, sessionId)
}

export function resubscribeSession(store: StreamStore, projectId: number, sessionId: string) {
  return resubscribeSessionOnBus(store, projectId, sessionId)
}

export function closeSessionStream(store: StreamStore, sessionId: string) {
  return unsubscribeSessionFromBus(store, sessionId)
}

export function closeAllSessionStreams(store: StreamStore) {
  closeBus(store)
}
