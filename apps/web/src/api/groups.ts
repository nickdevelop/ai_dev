// API client for Team Groups and Group Tasks.
import { get, mutate } from './client'
import type { AgentSession } from './sessions'
import type { FlowMessage, FlowRun } from './tasks'

export interface Group {
  id: number
  name: string
  description: string
  orchestratorModel: string
  orchestratorPrompt: string
  icon?: string
  color?: string
  memberCount: number
  taskCount: number
  createdAt: string
  updatedAt: string
}

export interface GroupMemberDetail {
  id: number
  groupId: number
  roleId: number
  sortOrder: number
  name: string
  description: string
  backend: string
  model: string
  promptId: number
  systemPrompt: string
  icon?: string
  color?: string
  createdAt: string
}

export interface GroupDetail extends Group {
  members: GroupMemberDetail[]
}

export interface CreateGroupPayload {
  name: string
  description?: string
  orchestratorModel: string
  orchestratorPrompt?: string
  icon?: string
  color?: string
  roleIds?: number[]
}

export interface UpdateGroupPayload {
  name?: string
  description?: string
  orchestratorModel?: string
  orchestratorPrompt?: string
  icon?: string
  color?: string
}

export interface GroupTask {
  id: number
  groupId: number
  title: string
  description: string
  projectId: number
  worktreeId: number
  prompt: string
  scheduleType: 'manual' | 'once' | 'cron'
  scheduledAt?: string
  cronExpr?: string
  scheduleEnabled: boolean
  lastRunAt?: string
  nextRunAt?: string
  lastRunStatus?: 'idle' | 'running' | 'success' | 'failed'
  status: 'active' | 'disabled'
  createdAt: string
  updatedAt: string
}

interface GroupListResponse {
  groups: Group[]
}

// Group Operations
export async function listGroups(): Promise<Group[]> {
  const res = await get<GroupListResponse>('/groups')
  return res.groups
}

export async function getGroup(id: number): Promise<GroupDetail> {
  return get<GroupDetail>(`/groups/${id}`)
}

export async function createGroup(payload: CreateGroupPayload): Promise<GroupDetail> {
  return mutate<GroupDetail>('POST', '/groups', payload)
}

export async function updateGroup(id: number, payload: UpdateGroupPayload): Promise<Group> {
  return mutate<Group>('PUT', `/groups/${id}`, payload)
}

export async function deleteGroup(id: number): Promise<void> {
  await mutate<void>('DELETE', `/groups/${id}`)
}

export async function setGroupMembers(groupId: number, roleIds: number[]): Promise<GroupMemberDetail[]> {
  const res = await mutate<{ members: GroupMemberDetail[] }>('PUT', `/groups/${groupId}/members`, { roleIds })
  return res.members
}

export async function listGroupRunMessages(runId: number): Promise<FlowMessage[]> {
  const res = await get<{ messages: FlowMessage[] }>(`/groups/runs/${runId}/messages`)
  return res.messages
}

export async function postGroupRunMessage(runId: number, content: string): Promise<FlowMessage> {
  return mutate<FlowMessage>('POST', `/groups/runs/${runId}/messages`, { content })
}

export async function cancelGroupRun(runId: number): Promise<void> {
  await mutate<void>('POST', `/groups/runs/${runId}/cancel`)
}

export interface CreateCollabSessionPayload {
  projectId: number
  worktreeId?: number
  title?: string
  prompt: string
}

export interface CollabSessionResponse {
  session: AgentSession
  task: GroupTask
  run: FlowRun
}

export interface CollabSessionContext {
  session: AgentSession
  group: GroupDetail
  task: GroupTask
  runs: FlowRun[]
  activeRun?: FlowRun | null
}

export async function createCollabSession(
  groupId: number,
  payload: CreateCollabSessionPayload,
): Promise<CollabSessionResponse> {
  return mutate<CollabSessionResponse>('POST', `/groups/${groupId}/collab-sessions`, payload)
}

export async function getCollabSessionContext(sessionId: string): Promise<CollabSessionContext> {
  return get<CollabSessionContext>(`/groups/collab-sessions/${sessionId}`)
}
