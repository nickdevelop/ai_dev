// Unified session API calls and the normalized event envelope. Request and
// response DTOs are explicitly synchronized with docs/api/openapi.yaml
// (schemas AgentSession/AgentSessionList, CreateAgentSessionRequest,
// SendAgentSessionMessageRequest) and stay JSON-stable. The SSE event payload
// mirrors the backend's agents.NormalizedEvent JSON envelope; only the fields
// the workbench renders are typed.

import { get, mutate } from './client'
import type { BackendId, Capabilities } from './agents'
import type { FormInfo, PermissionRequest } from './interactions'
import type { ImageAttachment, MessageModel, MessageUsage } from './messageTypes'

export type { BackendId, Capabilities } from './agents'
export type { ImageAttachment, ImageMediaType, MessageModel, MessageUsage } from './messageTypes'

// Mirrors the AgentSession kind enum: single-agent session or collaborative team session.
export type SessionKind = 'agent' | 'collab'

// Mirrors the AgentSession status enum.
export type SessionStatus = 'active' | 'stopped' | 'disconnected'

// Mirrors the AgentSession turn enum: whether the session is processing one
// user turn. Derived from the instance lifecycle and never persisted.
export type TurnState = 'idle' | 'running'

// ExecutionMode switches between normal workspace execution ('build') and
// read-only planning ('plan') when the backend declares Capabilities.planMode.
export type ExecutionMode = 'build' | 'plan'

// Mirrors #/components/schemas/AgentSession.
export interface AgentSession {
  id: string
  projectId: number
  kind?: SessionKind
  backend: BackendId
  instanceId: string
  nativeSessionId: string
  worktreeId?: number
  title?: string
  model?: string
  thinkingLevel?: string
  source?: string
  botChannelId?: number
  permissionMode?: string
  executionMode?: ExecutionMode
  status: SessionStatus
  turn: TurnState
  parentSessionId?: string
  sessionKind?: 'normal' | 'employee_child'
  createdByTool?: string
  roleId?: number
  mcpTags?: string[]
  usageSnapshot?: SessionUsageSnapshot
  isTemporary?: boolean
  tempFileCount?: number
  capabilities: Capabilities
  createdAt: string
  updatedAt: string
}

export interface ChildSessionSummary {
  id: string
  parentSessionId: string
  createdByTool: string
  roleId: number
  roleName: string
  roleIcon?: string
  roleColor?: string
  backend: BackendId | string
  model?: string
  title?: string
  status: SessionStatus
  turn: TurnState
  firstPrompt: string
  lastSummary: string
  createdAt: string
  updatedAt: string
}

export interface SummonedEmployee {
  toolName: string
  roleId: number
  roleName: string
  roleIcon?: string
  roleColor?: string
  backend: BackendId | string
  model?: string
  sessionCount: number
  runningCount: number
  lastActiveAt: string
}

export interface ChildSessionsResponse {
  children: ChildSessionSummary[]
  summonedEmployees: SummonedEmployee[]
}

export interface ChildSessionHistoryResponse extends SessionHistory {
  session: AgentSession & { roleName?: string }
}

// Mirrors #/components/schemas/AgentSessionList.
export interface AgentSessionList {
  sessions: AgentSession[]
  total?: number
}

// Mirrors #/components/schemas/RecentSessionItem.
export interface RecentSessionItem extends AgentSession {
  projectName: string
  pendingInteractions: number
}

// Mirrors #/components/schemas/RecentSessionList.
export interface RecentSessionListResponse {
  sessions: RecentSessionItem[]
  total: number
}

export interface ListSessionsOptions {
  limit?: number
  offset?: number
  turn?: string
  q?: string
  kind?: SessionKind
  excludeSource?: string
}

// Mirrors #/components/schemas/CreateAgentSessionRequest. The backend selects
// the instance: the server reuses a running one or starts one. instanceId is
// no longer accepted. message and model are optional: when present, the
// session is created on the model and the message becomes its first turn in
// the same request.
export interface CreateSessionBody {
  backend: BackendId
  worktreeId?: number
  title?: string
  message?: string
  rawMessage?: string
  model?: string
  thinkingLevel?: string
  executionMode?: ExecutionMode
  images?: ImageAttachment[]
  draftId?: string
  mcpTags?: string[]
}

export interface PrewarmSessionBody {
  backend: BackendId
  worktreeId?: number
  previousDraftId?: string
}

export interface PrewarmSessionResult {
  supported: boolean
  draftId?: string
  models?: import('./agents').ModelInfo[]
  commands?: PlatformCommand[]
  defaultModel?: string
}

// Mirrors #/components/schemas/CreateAgentSessionResult. messageError carries
// the code of a refused optional first message; the session is always live.
export interface CreateSessionResult {
  session: AgentSession
  messageError?: string
}

// Mirrors #/components/schemas/SendAgentSessionMessageRequest.
export interface SendMessageBody {
  text: string
  model?: string
  thinkingLevel?: string
  executionMode?: ExecutionMode
  images?: ImageAttachment[]
}

// The normalized event union (internal/agents/events.go). Exactly one typed
// payload matches `type`; unknown carries only the bounded raw body.
export type NormalizedEventType =
  | 'lifecycle'
  | 'message'
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'error'
  | 'turn'
  | 'interaction'
  | 'bash_execution'
  | 'unknown'

export interface MessagePayload {
  role: string
  text: string
  images?: ImageAttachment[]
  final: boolean
  model?: MessageModel
  // Exact per-message token usage from the backend, present on final
  // assistant messages when the backend reports it. Never estimated.
  usage?: MessageUsage
}

// Mirrors agents.ThinkingPayload: the agent's reasoning, or one streaming chunk
// of it. Reasoning is its own event kind and its own rendered entry.
export interface ThinkingPayload {
  text: string
  final: boolean
  durationMs?: number
}

export type CanonicalToolKind =
  | 'read'
  | 'edit'
  | 'write'
  | 'bash'
  | 'search'
  | 'fetch'
  | 'subagent'
  | 'question'
  | 'mcp'
  | 'other'

export type CanonicalToolStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface ToolCallPayload {
  callId: string
  name: string
  title?: string
  kind?: CanonicalToolKind
  targets?: string[]
  input?: unknown
  status?: CanonicalToolStatus
}

export interface FileDiffInfo {
  file: string
  patch?: string
  additions: number
  deletions: number
  status?: 'added' | 'deleted' | 'modified'
}

export interface ToolResultPayload {
  callId: string
  name?: string
  title?: string
  kind?: CanonicalToolKind
  targets?: string[]
  input?: unknown
  output?: string
  isError: boolean
  status?: CanonicalToolStatus
  metadata?: { files?: FileDiffInfo[] }
}

export interface ErrorPayload {
  code?: string
  message: string
}

export interface SessionTokenStats {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
  reasoning?: number
  total: number
  cost?: { amount: number; currency: string } | number
}

export interface LifecyclePayload {
  state: string
  detail?: string
  // Exact turn token usage from the backend (opencode step finish), used as
  // the freshest context anchor. Absent on every other lifecycle event.
  usage?: MessageUsage
  // Dynamic context window in tokens reported by the backend (e.g. from session
  // projections or context events).
  contextLimit?: number
  // Authoritative current context token usage reported directly by the engine
  // (Pi getContextUsage / ACP usage_update). null means unknown (e.g. right
  // after /compact before the next LLM response).
  contextUsed?: number | null
  // Cumulative session token and cost statistics.
  sessionStats?: SessionTokenStats
}

// Mirrors agents.TurnPayload: a turn boundary. The started and ended events of
// one turn share id. Only these events change whether a session is busy.
export interface TurnPayload {
  id: string
  phase: 'started' | 'ended'
  outcome?: 'completed' | 'cancelled' | 'failed'
}

// Mirrors agents.InteractionPayload: a tool confirmation or question form the
// agent waits on. A requested interaction carries its permission or form; a
// resolved one carries only the id.
export interface InteractionPayload {
  id: string
  kind: 'permission' | 'form'
  phase: 'requested' | 'resolved'
  permission?: PermissionRequest
  form?: FormInfo
}

// Payload of the "interactions" SSE frame a stream opens with: the session's
// pending set at the join point, which replaces the client's set.
export interface InteractionSnapshot {
  permissions: PermissionRequest[]
  forms: FormInfo[]
}

export interface BashExecutionPayload {
  id: string
  command: string
  cwd: string
  output: string
  exitCode: number | null
  cancelled: boolean
  truncated: boolean
  fullOutputPath?: string
  excludeFromContext: boolean
  durationMs: number
  phase: 'started' | 'delta' | 'ended'
}

export interface NormalizedEvent {
  instanceId: string
  sessionId?: string
  backend: BackendId
  sequence: number
  timestamp: string
  turnId?: string
  type: NormalizedEventType
  // True for an event read from the agent's own transcript rather than
  // observed live. Realtime events omit it.
  replayed?: boolean
  lifecycle?: LifecyclePayload
  message?: MessagePayload
  thinking?: ThinkingPayload
  toolCall?: ToolCallPayload
  toolResult?: ToolResultPayload
  error?: ErrorPayload
  turn?: TurnPayload
  interaction?: InteractionPayload
  bashExecution?: BashExecutionPayload
  raw?: unknown
}

// Mirrors #/components/schemas/AgentSessionHistory: the session's prior turns,
// oldest first, and whether older events were left out.
export interface SessionUsageSnapshot {
  contextUsed?: number | null
  contextLimit?: number
  sessionStats?: SessionTokenStats
  updatedAt?: string
}

export interface SessionHistory {
  events: NormalizedEvent[]
  truncated: boolean
  hasMore: boolean
  nextCursor?: string
  usageSnapshot?: SessionUsageSnapshot
}

export interface SessionHistoryOptions {
  // Requested page size; omitted keeps the full read.
  limit?: number
  // Opaque cursor returned as nextCursor by the previous page.
  before?: string
  // Incremental lower-bound sequence cursor (returns events with sequence > after).
  after?: string
  // false asks the server to describe images by URL instead of inline base64.
  includeImages?: boolean
}

// GET /api/projects/{id}/sessions
export function listProjectSessions(
  projectId: number,
  options?: ListSessionsOptions,
): Promise<AgentSessionList> {
  const params = new URLSearchParams()
  if (options?.limit !== undefined && options.limit > 0) {
    params.set('limit', String(options.limit))
  }
  if (options?.offset !== undefined && options.offset > 0) {
    params.set('offset', String(options.offset))
  }
  if (options?.turn !== undefined && options.turn !== '') {
    params.set('turn', options.turn)
  }
  if (options?.q !== undefined && options.q !== '') {
    params.set('q', options.q)
  }
  if (options?.kind) {
    params.set('kind', options.kind)
  }
  if (options?.excludeSource !== undefined && options.excludeSource !== '') {
    params.set('excludeSource', options.excludeSource)
  }
  const qs = params.toString()
  const query = qs ? `?${qs}` : ''
  return get<AgentSessionList>(`/projects/${projectId}/sessions${query}`)
}

// GET /api/sessions/recent
export function listRecentSessions(options?: {
  limit?: number
  includeRunning?: boolean
}): Promise<RecentSessionListResponse> {
  const params = new URLSearchParams()
  if (options?.limit !== undefined && options.limit > 0) {
    params.set('limit', String(options.limit))
  }
  if (options?.includeRunning !== undefined) {
    params.set('includeRunning', String(options.includeRunning))
  }
  const qs = params.toString()
  return get<RecentSessionListResponse>(`/sessions/recent${qs ? `?${qs}` : ''}`)
}

// POST /api/sessions (project-less temporary task; builtin backend only)
export function createTempSession(body: CreateSessionBody): Promise<CreateSessionResult> {
  return mutate<CreateSessionResult>('POST', '/sessions', body)
}

// POST /api/projects/{id}/sessions
export function createProjectSession(
  projectId: number,
  body: CreateSessionBody,
): Promise<CreateSessionResult> {
  return mutate<CreateSessionResult>('POST', `/projects/${projectId}/sessions`, body)
}

// GET /api/projects/{id}/sessions/{sessionId}/history
export function getSessionHistory(
  projectId: number,
  sessionId: string,
  options?: SessionHistoryOptions,
): Promise<SessionHistory> {
  const params = new URLSearchParams()
  if (options?.limit !== undefined && options.limit > 0) {
    params.set('limit', String(options.limit))
  }
  if (options?.before) {
    params.set('before', options.before)
  }
  if (options?.after) {
    params.set('after', options.after)
  }
  if (options?.includeImages !== undefined) {
    params.set('includeImages', String(options.includeImages))
  }
  const query = params.toString()
  return get<SessionHistory>(
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/history${query ? `?${query}` : ''}`,
  )
}

export function listChildSessions(
  projectId: number,
  sessionId: string,
): Promise<ChildSessionsResponse> {
  return get<ChildSessionsResponse>(
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/children`,
  )
}

export function getChildSessionHistory(
  projectId: number,
  sessionId: string,
  childId: string,
  options?: SessionHistoryOptions,
): Promise<ChildSessionHistoryResponse> {
  const params = new URLSearchParams()
  if (options?.limit !== undefined && options.limit > 0) {
    params.set('limit', String(options.limit))
  }
  const query = params.toString()
  return get<ChildSessionHistoryResponse>(
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/children/${encodeURIComponent(childId)}/history${query ? `?${query}` : ''}`,
  )
}

// POST /api/projects/{id}/sessions/{sessionId}/history/reload
export function reloadProjectSessionHistory(
  projectId: number,
  sessionId: string,
): Promise<SessionHistory> {
  return mutate<SessionHistory>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/history/reload`,
  )
}

// POST /api/projects/{id}/sessions/{sessionId}/continue
export function continueProjectSession(
  projectId: number,
  sessionId: string,
): Promise<AgentSession> {
  return mutate<AgentSession>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/continue`,
  )
}

// POST /api/projects/{id}/sessions/{sessionId}/messages
export function sendProjectSessionMessage(
  projectId: number,
  sessionId: string,
  body: SendMessageBody,
): Promise<AgentSession> {
  return mutate<AgentSession>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/messages`,
    body,
  )
}

// POST /api/projects/{id}/sessions/{sessionId}/stop
export function stopProjectSession(
  projectId: number,
  sessionId: string,
): Promise<AgentSession> {
  return mutate<AgentSession>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/stop`,
  )
}

// POST /api/projects/{id}/sessions/{sessionId}/interrupt
export function interruptProjectSession(
  projectId: number,
  sessionId: string,
): Promise<AgentSession> {
  return mutate<AgentSession>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/interrupt`,
  )
}

// DELETE /api/projects/{id}/sessions/{sessionId}. Removes the platform's index
// entry only; for temporary tasks, `deleteFiles` controls whether its managed
// temp directory is removed as well (default true).
export function deleteProjectSession(
  projectId: number,
  sessionId: string,
  options?: { deleteFiles?: boolean },
): Promise<void> {
  const qs =
    options?.deleteFiles !== undefined ? `?deleteFiles=${String(options.deleteFiles)}` : ''
  return mutate<void>(
    'DELETE',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}${qs}`,
  )
}

export type CommandCategory = 'prompt'

// PlatformCommand is one slash completion entry advertised for a session or
// project: either a backend-native command or a platform-discovered skill.
// The platform owns no executable slash commands; every entry only contributes
// `/<name> ` text into the composer and is passed through to the agent as-is.
export interface PlatformCommand {
  name: string
  description: string
  category: CommandCategory
  argumentHint?: string
}

// AgentCommand is an alias for PlatformCommand for codebase compatibility.
export type AgentCommand = PlatformCommand

export interface SessionCommandsResponse {
  commands: AgentCommand[]
}

// POST /api/projects/{id}/sessions/prewarm
export function prewarmSession(
  projectId: number,
  body: PrewarmSessionBody,
): Promise<PrewarmSessionResult> {
  return mutate<PrewarmSessionResult>('POST', `/projects/${projectId}/sessions/prewarm`, body)
}

// DELETE /api/projects/{id}/sessions/prewarm/{draftId}
export function discardPrewarmSession(projectId: number, draftId: string): Promise<{ ok: boolean }> {
  return mutate<{ ok: boolean }>(
    'DELETE',
    `/projects/${projectId}/sessions/prewarm/${encodeURIComponent(draftId)}`,
  )
}

// POST /api/projects/{id}/sessions/{sessionId}/bash
export function executeSessionBash(
  projectId: number,
  sessionId: string,
  body: { command: string; excludeFromContext?: boolean },
): Promise<{ id: string; status: 'running' }> {
  return mutate<{ id: string; status: 'running' }>(
    'POST',
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/bash`,
    body,
  )
}

// GET /api/projects/{id}/sessions/{sessionId}/commands
export function listSessionCommands(
  projectId: number,
  sessionId: string,
): Promise<SessionCommandsResponse> {
  return get<SessionCommandsResponse>(
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/commands`,
  )
}

// GET /api/projects/{id}/commands
export function listProjectCommands(
  projectId: number,
  worktreeId?: number,
  backend?: string,
): Promise<SessionCommandsResponse> {
  const params = new URLSearchParams()
  if (worktreeId) params.set('worktreeId', String(worktreeId))
  if (backend) params.set('backend', backend)
  const qs = params.toString()
  return get<SessionCommandsResponse>(`/projects/${projectId}/commands${qs ? `?${qs}` : ''}`)
}

export type ToolAction =
  | 'read'
  | 'edit'
  | 'command'
  | 'search'
  | 'fetch'
  | 'skill'
  | 'question'
  | 'subagent'
  | 'other'

export interface ProgressStepSummary {
  id: string
  kind: 'thinking' | 'tool'
  action?: ToolAction
  toolName?: string
  target?: string
  status: 'running' | 'done' | 'error'
  durationMs?: number
}

export interface TurnProgress {
  sessionId: string
  turnId: string
  phase: 'started' | 'ended'
  phaseLabel: string
  currentAction?: ToolAction
  totalSteps: number
  completedSteps: number
  elapsedMs: number
  recentSteps?: ProgressStepSummary[]
}

export interface TurnFileChange {
  path: string
  oldPath?: string | null
  status: string
  additions: number
  deletions: number
  isBinary?: boolean
  touchedInTurn: boolean
}

export interface TurnChangeSet {
  sessionId: string
  turnId: string
  userEventSeq?: number
  status?: 'running' | 'completed' | 'cancelled' | 'failed'
  worktreeId?: number
  isGit: boolean
  hasSnapshot?: boolean
  files: TurnFileChange[]
  totalAdditions: number
  totalDeletions: number
  startedAt?: string
  endedAt?: string | null
}

export interface TurnFileDiffResponse {
  turnId: string
  path: string
  oldPath: string | null
  status: string
  isBinary: boolean
  additions: number
  deletions: number
  originalContent: string
  modifiedContent: string
}

export interface SessionTurnsActivityResponse {
  turns: TurnChangeSet[]
}

// GET /api/projects/{id}/sessions/{sessionId}/turns/activity
export function getSessionTurnsActivity(
  projectId: number,
  sessionId: string,
): Promise<SessionTurnsActivityResponse> {
  return get<SessionTurnsActivityResponse>(
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/turns/activity`,
  )
}

// GET /api/projects/{id}/sessions/{sessionId}/turns/{turnId}/diff
export function getTurnFileDiff(
  projectId: number,
  sessionId: string,
  turnId: string,
  path: string,
  oldPath?: string | null,
): Promise<TurnFileDiffResponse> {
  const params = new URLSearchParams({ path })
  if (oldPath) {
    params.set('oldPath', oldPath)
  }
  return get<TurnFileDiffResponse>(
    `/projects/${projectId}/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/diff?${params.toString()}`,
  )
}

export interface InFlightMessage {
  role: string
  text: string
  streaming: boolean
  sequence: number
  model?: MessageModel
}

export interface TurnSnapshot {
  turnId: string
  phase: 'started' | 'ended'
  inFlightMessage?: InFlightMessage
  progress?: TurnProgress
  changes?: TurnChangeSet
}
