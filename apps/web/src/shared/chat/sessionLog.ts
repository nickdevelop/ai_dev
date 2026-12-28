import type { AgentSession, NormalizedEvent } from '../../api/sessions'
import type { ChatEntry } from './entry'

export type { ChatEntry, StreamStatus } from './entry'

const QUESTION_TOOL_NAMES = new Set([
  'question',
  'ask',
  'askuserquestion',
  'ask_user',
  'ask_user_question',
  'ask_question',
  'ask_followup_question',
  'inquire',
])

export function isQuestionCall(entry: ChatEntry): boolean {
  if (entry.kind !== 'tool_call') return false
  const name = (entry.name ?? entry.text ?? '').toLowerCase()
  return (
    QUESTION_TOOL_NAMES.has(name) ||
    name.includes('ask_user') ||
    name.includes('question')
  )
}

let entryCounter = 0

export function nextEntryID(sessionId: string, sequence: number, kind: string): string {
  entryCounter += 1
  return `${sessionId}:${sequence}:${kind}:${entryCounter}`
}

export function findOpenStreaming(
  list: ChatEntry[],
  kind: ChatEntry['kind'],
  role?: string,
): ChatEntry | undefined {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i]
    if (entry.kind === kind && entry.streaming && (role === undefined || entry.role === role)) {
      return entry
    }
  }
  return undefined
}

export function keepSettledTurn(current: AgentSession, incoming: AgentSession): AgentSession {
  if (current.turn !== 'running' && incoming.turn === 'running') {
    return { ...incoming, turn: current.turn }
  }
  return incoming
}

export function firstChangedFile(metadata: unknown): ChatEntry['diff'] {
  if (!metadata || typeof metadata !== 'object') return undefined
  const files = (metadata as { files?: unknown }).files
  if (!Array.isArray(files)) return undefined
  for (const item of files) {
    if (!item || typeof item !== 'object') continue
    const file = item as Record<string, unknown>
    if (typeof file.file !== 'string' || file.file === '') continue
    if (typeof file.additions !== 'number' || typeof file.deletions !== 'number') continue
    if (file.additions <= 0 && file.deletions <= 0) continue
    if (typeof file.patch !== 'string' && file.patch !== undefined) continue
    return {
      file: file.file,
      patch: typeof file.patch === 'string' ? file.patch : undefined,
      additions: file.additions,
      deletions: file.deletions,
    }
  }
  return undefined
}

export function entryFromEvent(sessionId: string, event: NormalizedEvent): ChatEntry | null {
  switch (event.type) {
    case 'tool_call':
      if (!event.toolCall) return null
      return {
        id: nextEntryID(sessionId, event.sequence, 'tool_call'),
        kind: 'tool_call',
        role: 'assistant',
        text: event.toolCall.name,
        streaming: false,
        timestamp: event.timestamp,
        sequence: event.sequence,
        turnId: event.turnId,
        callId: event.toolCall.callId,
        name: event.toolCall.name,
        title: event.toolCall.title,
        toolKind: event.toolCall.kind,
        targets: event.toolCall.targets,
        status: event.toolCall.status ?? 'running',
        input: event.toolCall.input,
      }
    case 'tool_result':
      if (!event.toolResult) return null
      return {
        id: nextEntryID(sessionId, event.sequence, 'tool_result'),
        kind: 'tool_result',
        role: 'tool',
        text: event.toolResult.output ?? '',
        streaming: false,
        timestamp: event.timestamp,
        sequence: event.sequence,
        turnId: event.turnId,
        callId: event.toolResult.callId,
        name: event.toolResult.name,
        title: event.toolResult.title,
        toolKind: event.toolResult.kind,
        targets: event.toolResult.targets,
        status: event.toolResult.status ?? (event.toolResult.isError ? 'failed' : 'completed'),
        input: event.toolResult.input,
        isError: event.toolResult.isError,
        diff: firstChangedFile(event.toolResult.metadata),
      }
    case 'bash_execution': {
      const b = event.bashExecution
      if (!b || b.phase === 'delta') return null
      return {
        id: b.id || nextEntryID(sessionId, event.sequence, 'bash_execution'),
        kind: 'bash_execution',
        role: 'user',
        text: b.output ?? '',
        streaming: b.phase === 'started',
        timestamp: event.timestamp,
        sequence: event.sequence,
        turnId: event.turnId,
        durationMs: b.durationMs,
        command: b.command,
        cwd: b.cwd,
        exitCode: b.exitCode,
        cancelled: b.cancelled,
        truncated: b.truncated,
        fullOutputPath: b.fullOutputPath,
        excludeFromContext: b.excludeFromContext,
        isError: b.exitCode !== null && b.exitCode !== 0,
      }
    }
    case 'error':
      if (!event.error) return null
      return {
        id: nextEntryID(sessionId, event.sequence, 'error'),
        kind: 'error',
        role: 'system',
        text: event.error.message,
        streaming: false,
        timestamp: event.timestamp,
        sequence: event.sequence,
        turnId: event.turnId,
      }
    default:
      return null
  }
}

export function sessionUsedModel(list: ChatEntry[]): string {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const entry = list[i]
    if (entry.kind === 'message' && entry.role === 'assistant' && entry.model?.id) {
      return entry.model.id
    }
  }
  return ''
}
