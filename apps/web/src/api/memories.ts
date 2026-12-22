import { get, mutate } from './client'

export type MemoryScope = 'global' | 'project'
export type MemoryCategory = 'preference' | 'fact' | 'decision' | 'experience'
export type MemorySource = 'manual' | 'agent' | 'auto_extract'

export interface MemoryItem {
  id: number
  scope: MemoryScope | string
  projectId: number
  projectName?: string
  category: MemoryCategory | string
  title: string
  content: string
  tags: string[]
  importance: number
  source: MemorySource | string
  sourceSessionId?: string
  dedupKey?: string
  hasEmbedding: boolean
  embeddingModel?: string
  hitCount: number
  lastUsedAt?: string
  createdAt: string
  updatedAt: string
}

export interface MemoryListQuery {
  scope?: string
  projectId?: number
  category?: string
  keyword?: string
  limit?: number
  offset?: number
}

export interface MemoryListResponse {
  memories: MemoryItem[]
  total: number
}

export interface CreateMemoryInput {
  scope: MemoryScope | string
  projectId?: number
  category: MemoryCategory | string
  title: string
  content: string
  tags?: string[]
  importance?: number
  dedupKey?: string
}

export interface UpdateMemoryInput {
  scope?: MemoryScope | string
  projectId?: number
  category?: MemoryCategory | string
  title?: string
  content?: string
  tags?: string[]
  importance?: number
}

export interface MemorySearchResult {
  memory: MemoryItem
  score: number
  matchReason: string
}

export interface MemoryPolicyConfig {
  enabled: boolean
  embeddingModelId: number
  autoRecall: boolean
  recallTopK: number
  recallMinScore: number
  autoExtract: boolean
  extractModelId: number
  updatedAt?: string
}

export interface MemoryReindexResult {
  total: number
  updated: number
  skipped: number
  failed: number
}

export function listMemories(query: MemoryListQuery = {}): Promise<MemoryListResponse> {
  const params = new URLSearchParams()
  if (query.scope) params.set('scope', query.scope)
  if (query.projectId && query.projectId > 0) params.set('projectId', String(query.projectId))
  if (query.category) params.set('category', query.category)
  if (query.keyword?.trim()) params.set('keyword', query.keyword.trim())
  if (query.limit && query.limit > 0) params.set('limit', String(query.limit))
  if (typeof query.offset === 'number' && query.offset > 0) params.set('offset', String(query.offset))
  const qs = params.toString()
  return get<MemoryListResponse>(qs ? `/memories?${qs}` : '/memories')
}

export function createMemory(input: CreateMemoryInput): Promise<MemoryItem> {
  return mutate<MemoryItem>('POST', '/memories', input)
}

export function updateMemory(id: number, input: UpdateMemoryInput): Promise<MemoryItem> {
  return mutate<MemoryItem>('PUT', `/memories/${id}`, input)
}

export function deleteMemory(id: number): Promise<void> {
  return mutate<void>('DELETE', `/memories/${id}`)
}

export function searchMemories(input: {
  query: string
  scope?: string
  projectId?: number
  category?: string
  limit?: number
  minScore?: number
}): Promise<{ results: MemorySearchResult[] }> {
  return mutate<{ results: MemorySearchResult[] }>('POST', '/memories/search', input)
}

export function reindexMemories(): Promise<MemoryReindexResult> {
  return mutate<MemoryReindexResult>('POST', '/memories/reindex', {})
}

export function fetchMemoryPolicy(): Promise<MemoryPolicyConfig> {
  return get<MemoryPolicyConfig>('/settings/memory')
}

export function updateMemoryPolicy(input: MemoryPolicyConfig): Promise<MemoryPolicyConfig> {
  return mutate<MemoryPolicyConfig>('PUT', '/settings/memory', input)
}
