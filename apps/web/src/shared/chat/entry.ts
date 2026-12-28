// One rendered line in a chat log, provider-neutral. Agent sessions and pure
// chats share the same vocabulary so the renderer, copy action, markdown and
// image handling are not duplicated.

import type {
  ImageAttachment,
  MessageModel,
  MessageUsage,
} from '../../api/messageTypes'
import type { CanonicalToolKind, CanonicalToolStatus } from '../../api/sessions'

export type StreamStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'error' | 'ended'

export interface ChatEntry {
  id: string
  kind: 'message' | 'thinking' | 'tool_call' | 'tool_result' | 'error' | 'notice' | 'bash_execution'
  role: string
  text: string
  images?: ImageAttachment[]
  streaming: boolean
  durationMs?: number
  timestamp?: string
  sequence?: number
  turnId?: string
  model?: MessageModel
  usage?: MessageUsage
  callId?: string
  name?: string
  title?: string
  toolKind?: CanonicalToolKind
  targets?: string[]
  status?: CanonicalToolStatus
  input?: unknown
  isError?: boolean
  diff?: { file: string; patch?: string; additions: number; deletions: number }
  /** Shell command fields (kind === 'bash_execution'). */
  command?: string
  cwd?: string
  exitCode?: number | null
  cancelled?: boolean
  truncated?: boolean
  fullOutputPath?: string
  excludeFromContext?: boolean
}
