import { get, mutate } from './client'
import type { BackendId } from './agents'

export interface SkillsWorkspaceInfo {
  assistantProjectId: number
  assistantBackend: BackendId
  rootPath: string
}

export interface SkillSummary {
  id: string
  name: string
  description: string
  enabled: boolean
  kind: 'directory' | 'file'
  directory: string
  absPath: string
  entryFile: string
  isSymlink: boolean
  symlinkTarget?: string
  updatedAt: string
}

export interface SkillsListResponse {
  skills: SkillSummary[]
  enabledDir: string
  disabledDir: string
}

export interface SkillTreeNode {
  type: 'folder' | 'file'
  name: string
  path: string
  isText?: boolean
  size?: number
  updatedAt?: string
  children?: SkillTreeNode[]
}

export interface SkillTreeResponse {
  skill: SkillSummary
  nodes: SkillTreeNode[]
}

export interface SkillFileDetail {
  skillId: string
  path: string
  name: string
  content: string
  isText: boolean
  tooLarge?: boolean
  size: number
  updatedAt: string
}

export interface CreateSkillBody {
  id: string
  name?: string
  description?: string
}

export interface RenameSkillNodeResult {
  skillId: string
  oldPath: string
  newPath: string
  name: string
  type: 'folder' | 'file'
}

export function getSkillsWorkspace(): Promise<SkillsWorkspaceInfo> {
  return get<SkillsWorkspaceInfo>('/skills/workspace')
}

export function listSkills(): Promise<SkillsListResponse> {
  return get<SkillsListResponse>('/skills')
}

export function createSkill(body: CreateSkillBody): Promise<SkillSummary> {
  return mutate<SkillSummary>('POST', '/skills', body)
}

export function toggleSkill(id: string, enabled: boolean): Promise<SkillSummary> {
  return mutate<SkillSummary>('POST', `/skills/${encodeURIComponent(id)}/toggle`, { enabled })
}

export function deleteSkill(id: string): Promise<{ deleted: boolean; wasSymlink: boolean }> {
  return mutate<{ deleted: boolean; wasSymlink: boolean }>('DELETE', `/skills/${encodeURIComponent(id)}`)
}

export function getSkillTree(id: string): Promise<SkillTreeResponse> {
  return get<SkillTreeResponse>(`/skills/${encodeURIComponent(id)}/tree`)
}

export function readSkillFile(id: string, path: string): Promise<SkillFileDetail> {
  return get<SkillFileDetail>(
    `/skills/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`,
  )
}

export function saveSkillFile(
  id: string,
  body: { path: string; content: string; createOnly?: boolean },
): Promise<SkillFileDetail> {
  return mutate<SkillFileDetail>('PUT', `/skills/${encodeURIComponent(id)}/file`, body)
}

export function createSkillDir(id: string, path: string): Promise<SkillTreeNode> {
  return mutate<SkillTreeNode>('POST', `/skills/${encodeURIComponent(id)}/dirs`, { path })
}

export function renameSkillNode(
  id: string,
  body: { oldPath: string; newName: string },
): Promise<RenameSkillNodeResult> {
  return mutate<RenameSkillNodeResult>('POST', `/skills/${encodeURIComponent(id)}/nodes/rename`, body)
}

export function deleteSkillNode(id: string, path: string): Promise<{ deleted: boolean }> {
  return mutate<{ deleted: boolean }>(
    'DELETE',
    `/skills/${encodeURIComponent(id)}/nodes?path=${encodeURIComponent(path)}`,
  )
}
