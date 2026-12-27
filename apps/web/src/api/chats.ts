// Pure-chat API calls and the SSE event envelope. These DTOs mirror the
// server's internal/app/chat types and docs/api/openapi.yaml. Reads go through
// get(), writes through mutate(); the EventSource path is a same-origin GET and
// carries the session cookie.

import { get, mutate, streamPost } from './client'
import { subscribeEventBus } from './events'
import type { ImageAttachment, MessageUsage } from './messageTypes'

export type ChatRole = 'user' | 'assistant'
export type ChatMessageStatus = 'pending' | 'complete' | 'failed' | 'cancelled'
export type ChatTurnOutcome = 'completed' | 'cancelled' | 'failed'

export interface ChatGroup {
  id: number
  name: string
  defaultModelId?: number
  promptId?: number
  systemPrompt?: string
  icon?: string
  showInFloat?: boolean
  enablePlatformTools?: boolean
  maxToolSteps?: number
  enableMcp?: boolean
  enabledMcpServers?: string[]
  systemKey?: string
  createdAt: string
  updatedAt: string
}

export interface ChatGroupList {
  groups: ChatGroup[]
}

export interface ChatGroupInput {
  name: string
  defaultModelId?: number
  promptId?: number
  systemPrompt?: string
  icon?: string
  showInFloat?: boolean
  enablePlatformTools?: boolean
  maxToolSteps?: number
  enableMcp?: boolean
  enabledMcpServers?: string[]
}

export interface Chat {
  id: number
  groupId?: number
  promptId?: number
  title: string
  modelId: number
  modelName: string
  thinkingLevel?: string
  source?: string
  botChannelId?: number
  running: boolean
  createdAt: string
  updatedAt: string
}

export interface ChatMessage {
  id: number
  chatId: number
  role: ChatRole
  text: string
  reasoning?: string
  images?: ImageAttachment[]
  status: ChatMessageStatus
  modelId?: number
  modelName?: string
  thinkingLevel?: string
  usage?: MessageUsage
  errorCode?: string
  error?: string
  createdAt: string
  updatedAt: string
}

export interface ChatList {
  chats: Chat[]
  total: number
}

export interface ChatSnapshot {
  conversation: Chat
  messages: ChatMessage[]
  running: boolean
  truncated: boolean
}

export interface ChatCreateInput {
  groupId?: number
  modelId: number
  thinkingLevel?: string
  text: string
  images?: ImageAttachment[]
}

export interface ChatSendInput {
  modelId?: number
  thinkingLevel?: string
  text: string
  images?: ImageAttachment[]
}

export interface ChatEditInput {
  text: string
  images?: ImageAttachment[]
}

export interface ChatUpdateInput {
  groupId?: number
  title?: string
  modelId?: number
  thinkingLevel?: string
}

export interface ChatDelta {
  messageId: number
  text?: string
  reasoning?: string
}

export interface ChatTurn {
  phase: 'started' | 'ended'
  outcome?: ChatTurnOutcome
}

export type ChatEvent =
  | { chatId: number; timestamp: string; type: 'snapshot'; snapshot: ChatSnapshot }
  | { chatId: number; timestamp: string; type: 'delta'; delta: ChatDelta }
  | { chatId: number; timestamp: string; type: 'message_update'; message: ChatMessage }
  | { chatId: number; timestamp: string; type: 'conversation'; conversation: Chat }
  | { chatId: number; timestamp: string; type: 'turn'; turn: ChatTurn }
  | { chatId: number; timestamp: string; type: 'closed'; reason: string }

export interface ListChatsOptions {
  source?: 'bot' | 'all' | string
  channelId?: number
}

export function listChats(
  limit?: number,
  offset?: number,
  groupId?: number,
  options?: ListChatsOptions,
): Promise<ChatList> {
  const params = new URLSearchParams()
  if (limit !== undefined && limit > 0) params.set('limit', String(limit))
  if (offset !== undefined && offset > 0) params.set('offset', String(offset))
  if (groupId !== undefined && groupId >= 0) params.set('groupId', String(groupId))
  if (options?.source) params.set('source', options.source)
  if (options?.channelId !== undefined && options.channelId > 0) {
    params.set('channelId', String(options.channelId))
  }
  const query = params.toString()
  return get<ChatList>(`/chats${query ? `?${query}` : ''}`)
}

export function createChat(input: ChatCreateInput): Promise<Chat> {
  return mutate<Chat>('POST', '/chats', input)
}

export function getChat(id: number): Promise<Chat> {
  return get<Chat>(`/chats/${id}`)
}

export function updateChat(id: number, input: ChatUpdateInput): Promise<Chat> {
  return mutate<Chat>('PUT', `/chats/${id}`, input)
}

export function deleteChat(id: number): Promise<void> {
  return mutate<void>('DELETE', `/chats/${id}`)
}

export function sendChatMessage(id: number, input: ChatSendInput): Promise<Chat> {
  return mutate<Chat>('POST', `/chats/${id}/messages`, input)
}

export function stopChat(id: number): Promise<void> {
  return mutate<void>('POST', `/chats/${id}/stop`)
}

export function regenerateChat(id: number): Promise<Chat> {
  return mutate<Chat>('POST', `/chats/${id}/regenerate`)
}

export function editChatMessage(
  id: number,
  messageId: number,
  input: ChatEditInput,
): Promise<Chat> {
  return mutate<Chat>(
    'POST',
    `/chats/${id}/messages/${encodeURIComponent(String(messageId))}/edit`,
    input,
  )
}

// chatEventBusPath is the multiplexed SSE endpoint for pure chat.
export function chatEventBusPath(uuid: string): string {
  return `/api/events/bus/${encodeURIComponent(uuid)}`
}

export async function subscribeChatEventBus(
  uuid: string,
  chatId: number,
): Promise<ChatSnapshot> {
  const res = await subscribeEventBus<ChatSnapshot>(uuid, {
    channel: 'chat',
    targetId: String(chatId),
  })
  if (res && res.snapshot) {
    return res.snapshot
  }
  if (res && (res as any).conversation) {
    return res as unknown as ChatSnapshot
  }
  return undefined as unknown as ChatSnapshot
}

export function listChatGroups(): Promise<ChatGroupList> {
  return get<ChatGroupList>('/chat-groups')
}

export function createChatGroup(input: ChatGroupInput): Promise<ChatGroup> {
  return mutate<ChatGroup>('POST', '/chat-groups', input)
}

export function updateChatGroup(id: number, input: ChatGroupInput): Promise<ChatGroup> {
  return mutate<ChatGroup>('PUT', `/chat-groups/${id}`, input)
}

export function deleteChatGroup(id: number): Promise<void> {
  return mutate<void>('DELETE', `/chat-groups/${id}`)
}

export function resetChatGroupPrompt(id: number): Promise<ChatGroup> {
  return mutate<ChatGroup>('POST', `/chat-groups/${id}/reset-prompt`, {})
}

export interface AttachedPolishPrompt {
  kind?: 'role' | 'flow'
  name?: string
  content: string
}

export interface EphemeralChatMessage {
  role: ChatRole
  text: string
}

export interface EphemeralStreamHandlers {
  onDelta: (text: string) => void
  signal?: AbortSignal
  context?: string
  attachedPrompts?: AttachedPolishPrompt[]
}

// streamEphemeralChat runs a stateless streaming completion against an
// assistant without persisting any chat or message records.
export async function streamEphemeralChat(
  groupId: number,
  messages: EphemeralChatMessage[],
  handlers: EphemeralStreamHandlers,
): Promise<void> {
  const payload: {
    groupId: number
    messages: EphemeralChatMessage[]
    context?: string
    attachedPrompts?: AttachedPolishPrompt[]
  } = { groupId, messages }
  if (handlers.context && handlers.context.trim().length > 0) {
    payload.context = handlers.context.trim()
  }
  if (handlers.attachedPrompts && handlers.attachedPrompts.length > 0) {
    payload.attachedPrompts = handlers.attachedPrompts
  }
  const response = await streamPost(
    '/chats/ephemeral/stream',
    payload,
    handlers.signal,
  )
  const reader = response.body?.getReader()
  if (!reader) {
    throw new Error('stream response has no readable body')
  }

  const decoder = new TextDecoder()
  let buffer = ''
  let receivedDone = false
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const payloadText = line.slice(5).trim()
      if (!payloadText) continue
      let chunk: { text?: string; done?: boolean; error?: string }
      try {
        chunk = JSON.parse(payloadText) as { text?: string; done?: boolean; error?: string }
      } catch {
        continue
      }
      if (chunk.error) {
        throw new Error(chunk.error)
      }
      if (chunk.text) {
        handlers.onDelta(chunk.text)
      }
      if (chunk.done) {
        receivedDone = true
        return
      }
    }
  }
  if (!receivedDone) {
    throw new Error('stream ended unexpectedly before completion')
  }
}
