// Project API calls. Request/response DTOs are explicitly synchronized with
// docs/api/openapi.yaml (schemas Project, ProjectList and the project request
// bodies); they stay JSON-stable and independent of Go struct shapes.

import { get, mutate } from './client'

// Mirrors #/components/schemas/Project.
export interface Project {
  id: number
  name: string
  path: string
  isGit: boolean
}

// Mirrors #/components/schemas/ProjectList.
export interface ProjectList {
  projects: Project[]
}

// Mirrors #/components/schemas/ProjectDisplayConfig.
export interface ProjectDisplayConfig {
  order: number[]
  hidden: number[]
}

export function listProjects(): Promise<ProjectList> {
  return get<ProjectList>('/projects')
}

export function getProjectDisplayConfig(): Promise<ProjectDisplayConfig> {
  return get<ProjectDisplayConfig>('/projects/display-config')
}

export function updateProjectDisplayConfig(config: ProjectDisplayConfig): Promise<ProjectDisplayConfig> {
  return mutate<ProjectDisplayConfig>('PUT', '/projects/display-config', config)
}

// Mirrors #/components/schemas/RegisterProjectRequest.
export function registerProject(path: string): Promise<Project> {
  return mutate<Project>('POST', '/projects', { path })
}

// Mirrors #/components/schemas/CreateProjectRequest.
export function createProject(parent: string, name: string): Promise<Project> {
  return mutate<Project>('POST', '/projects/create', { parent, name })
}

// Updates only the project's display name without touching the directory on disk.
export function updateProjectName(id: number, name: string): Promise<Project> {
  return mutate<Project>('POST', `/projects/${id}/name`, { name })
}

// Removes the project from the platform, stopping its live instances first; the
// directory on disk is never touched.
export function unregisterProject(id: number): Promise<void> {
  return mutate<void>('POST', `/projects/${id}/unregister`)
}

export interface FileItem {
  path: string
  isDir: boolean
}

export interface ProjectFilesResponse {
  files: FileItem[]
}

export function searchProjectFiles(
  projectId: number,
  query = '',
  limit = 50,
  worktreeId?: number,
): Promise<ProjectFilesResponse> {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (limit) params.set('limit', String(limit))
  if (worktreeId) params.set('worktreeId', String(worktreeId))
  const qs = params.toString() ? `?${params.toString()}` : ''
  return get<ProjectFilesResponse>(`/projects/${projectId}/files${qs}`)
}

export interface FileContentMatch {
  path: string
  line: number
  content: string
}

export interface ProjectContentSearchResponse {
  matches: FileContentMatch[]
}

export function searchProjectContent(
  projectId: number,
  query: string,
  limit = 50,
  worktreeId?: number,
  exts?: string[],
): Promise<ProjectContentSearchResponse> {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (limit) params.set('limit', String(limit))
  if (worktreeId) params.set('worktreeId', String(worktreeId))
  if (exts && exts.length > 0) params.set('exts', exts.join(','))
  const qs = params.toString() ? `?${params.toString()}` : ''
  return get<ProjectContentSearchResponse>(`/projects/${projectId}/files/search-content${qs}`)
}

export interface DirectoryEntry {
  name: string
  path: string
}

export interface DirectoryBrowseResponse {
  currentPath: string
  parentPath: string
  entries: DirectoryEntry[]
}

export function browseDirectories(path = ''): Promise<DirectoryBrowseResponse> {
  const qs = path ? `?path=${encodeURIComponent(path)}` : ''
  return get<DirectoryBrowseResponse>(`/fs/browse${qs}`)
}
