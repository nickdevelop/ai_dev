import { get, mutate } from './client'
import type { BackendId } from './agents'

export interface KnowledgeWorkspaceInfo {
  organizerProjectId: number
  organizerBackend: BackendId
  rootPath: string
}

export interface KnowledgeBase {
  id: number
  slug: string
  name: string
  description: string
  isInbox: boolean
  sortOrder: number
  docCount: number
  createdAt: string
  updatedAt: string
}

export interface KnowledgeTreeNode {
  type: 'folder' | 'file'
  name: string
  path: string
  updatedAt?: string
  children?: KnowledgeTreeNode[]
}

export interface KnowledgeTreeResponse {
  kbSlug: string
  docCount: number
  nodes: KnowledgeTreeNode[]
}

export interface KnowledgeFrontmatter {
  title?: string
  createdAt?: string
  sourceSession?: string
  tags?: string[]
}

export interface KnowledgeDocDetail {
  kbSlug: string
  path: string
  name: string
  content: string
  frontmatter: KnowledgeFrontmatter
  updatedAt: string
}

export interface CreateKnowledgeBaseBody {
  slug: string
  name: string
  description: string
}

export interface UpdateKnowledgeBaseBody {
  name: string
  description: string
}

export interface SaveKnowledgeDocBody {
  path: string
  content: string
  createOnly?: boolean
}

export interface RenameKnowledgeNodeBody {
  kbSlug: string
  oldPath: string
  newName: string
}

export interface RenameKnowledgeNodeResult {
  kbSlug: string
  oldPath: string
  newPath: string
  name: string
  type: 'folder' | 'file'
}

export interface MoveKnowledgeNodeBody {
  sourceKbSlug: string
  sourcePath: string
  targetKbSlug: string
  targetDir: string
  newName?: string
}

export interface MoveKnowledgeNodeResult {
  sourceKbSlug: string
  sourcePath: string
  targetKbSlug: string
  targetPath: string
  name: string
  type: 'folder' | 'file'
}

export function getKnowledgeWorkspace(): Promise<KnowledgeWorkspaceInfo> {
  return get<KnowledgeWorkspaceInfo>('/knowledge/workspace')
}

export function listKnowledgeBases(): Promise<{ bases: KnowledgeBase[] }> {
  return get<{ bases: KnowledgeBase[] }>('/knowledge/bases')
}

export function createKnowledgeBase(body: CreateKnowledgeBaseBody): Promise<KnowledgeBase> {
  return mutate<KnowledgeBase>('POST', '/knowledge/bases', body)
}

export function updateKnowledgeBase(slug: string, body: UpdateKnowledgeBaseBody): Promise<KnowledgeBase> {
  return mutate<KnowledgeBase>('PUT', `/knowledge/bases/${encodeURIComponent(slug)}`, body)
}

export function deleteKnowledgeBase(slug: string): Promise<{ deleted: boolean }> {
  return mutate<{ deleted: boolean }>('DELETE', `/knowledge/bases/${encodeURIComponent(slug)}`)
}

export function getKnowledgeTree(slug: string): Promise<KnowledgeTreeResponse> {
  return get<KnowledgeTreeResponse>(`/knowledge/bases/${encodeURIComponent(slug)}/tree`)
}

export function readKnowledgeDoc(slug: string, path: string): Promise<KnowledgeDocDetail> {
  return get<KnowledgeDocDetail>(
    `/knowledge/bases/${encodeURIComponent(slug)}/doc?path=${encodeURIComponent(path)}`,
  )
}

export function saveKnowledgeDoc(slug: string, body: SaveKnowledgeDocBody): Promise<KnowledgeDocDetail> {
  return mutate<KnowledgeDocDetail>('PUT', `/knowledge/bases/${encodeURIComponent(slug)}/doc`, body)
}

export function createKnowledgeDir(slug: string, path: string): Promise<KnowledgeTreeNode> {
  return mutate<KnowledgeTreeNode>('POST', `/knowledge/bases/${encodeURIComponent(slug)}/dirs`, { path })
}

export function renameKnowledgeNode(body: RenameKnowledgeNodeBody): Promise<RenameKnowledgeNodeResult> {
  return mutate<RenameKnowledgeNodeResult>('POST', '/knowledge/nodes/rename', body)
}

export function moveKnowledgeNode(body: MoveKnowledgeNodeBody): Promise<MoveKnowledgeNodeResult> {
  return mutate<MoveKnowledgeNodeResult>('POST', '/knowledge/nodes/move', body)
}

export interface KnowledgeDocSuggestion {
  inboxPath: string
  title: string
  content: string
  targetKb: string
  targetPath: string
  targetUrl: string
  sourceSession?: string
  tags?: string[]
  createdAt?: string
}

export function deleteKnowledgeNode(slug: string, path: string): Promise<{ deleted: boolean }> {
  return mutate<{ deleted: boolean }>(
    'DELETE',
    `/knowledge/bases/${encodeURIComponent(slug)}/nodes?path=${encodeURIComponent(path)}`,
  )
}

export function listKnowledgeSuggestions(
  slug: string,
  path: string,
): Promise<{ suggestions: KnowledgeDocSuggestion[] }> {
  return get<{ suggestions: KnowledgeDocSuggestion[] }>(
    `/knowledge/bases/${encodeURIComponent(slug)}/suggestions?path=${encodeURIComponent(path)}`,
  )
}

export function deleteKnowledgeSuggestion(inboxPath: string): Promise<{ deleted: boolean }> {
  return mutate<{ deleted: boolean }>(
    'DELETE',
    `/knowledge/suggestions?inboxPath=${encodeURIComponent(inboxPath)}`,
  )
}
