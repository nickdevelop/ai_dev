import { mutate } from './client'
import type { InteractionSnapshot, TurnPayload, TurnSnapshot } from './sessions'

export interface EventEnvelope<T = unknown> {
  id?: number
  busId?: string
  channel: 'sessions' | 'chat' | 'tasks' | 'bot' | 'system' | string
  targetId: string
  eventType: string
  timestamp: number
  payload: T
}

export interface SubscriptionSnapshot {
  sessionId: string
  turn: TurnPayload | null
  interactions: InteractionSnapshot
  resync: boolean
  activeTurn?: TurnSnapshot
}

export interface SubscribeBusBody {
  channel: string
  targetId: string
  projectId?: number
  lastEventId?: number
  extra?: unknown
}

export interface SubscribeBusResponse<T = unknown> {
  channel: string
  targetId: string
  snapshot?: T
}

export function eventBusPath(uuid: string): string {
  return `/api/events/bus/${encodeURIComponent(uuid)}`
}

// POST /api/events/bus/{uuid}/subscriptions
export function subscribeEventBus<T = unknown>(
  uuid: string,
  body: SubscribeBusBody,
): Promise<SubscribeBusResponse<T>> {
  return mutate<SubscribeBusResponse<T>>('POST', `/events/bus/${encodeURIComponent(uuid)}/subscriptions`, body)
}

// DELETE /api/events/bus/{uuid}/subscriptions/{channel}/{targetId}
export function unsubscribeEventBus(
  uuid: string,
  channel: string,
  targetId: string,
): Promise<{ success: boolean }> {
  return mutate<{ success: boolean }>(
    'DELETE',
    `/events/bus/${encodeURIComponent(uuid)}/subscriptions/${encodeURIComponent(channel)}/${encodeURIComponent(targetId)}`,
  )
}
