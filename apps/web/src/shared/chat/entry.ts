// One rendered line in a chat log, provider-neutral. Agent sessions and pure
// chats share the same vocabulary so the renderer, copy action, markdown and
// image handling are not duplicated.

import type {
  ImageAttachment,
  MessageModel,
  MessageUsage,
} from '../../api/messageTypes'

export type StreamStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'error' | 'ended'

export interface ChatEntry {
  id: string
  kind: 'message' | 'thinking' | 'tool_call' | 'tool_result' | 'error' | 'notice'
  role: string
  text: string
  images?: ImageAttachment[]
  streaming: boolean
  durationMs?: number
  timestamp?: string
  model?: MessageModel
  usage?: MessageUsage
  callId?: string
  name?: string
  input?: unknown
  isError?: boolean
  diff?: { file: string; patch?: string; additions: number; deletions: number }
}
