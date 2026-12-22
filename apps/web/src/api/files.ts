// API calls for workspace file tree, content reading, and git status.
// Every call accepts an optional worktreeId: absent or 0 addresses the
// project's main checkout, a non-zero value addresses one git worktree.

import { get, mutate, type UploadProgressCallback } from './client'
import { normalizeWorkspacePath } from '../shared/utils/workspacePath'
import type { FileContentResponse, FileTreeNode, GitCommitItem, GitFileDiffResponse, GitStatusItem } from '../shared/types/files'

export type { GitCommitItem, GitFileDiffResponse, GitStatusItem } from '../shared/types/files'

interface FileTreeResponse {
  tree: FileTreeNode[]
}

interface GitStatusResponse {
  changes: GitStatusItem[]
}

interface GitCommitsResponse {
  commits: GitCommitItem[]
}

function withWorktree(params: URLSearchParams, worktreeId?: number) {
  if (worktreeId) params.set('worktreeId', String(worktreeId))
  return params
}

export async function getFileTree(
  projectId: number,
  path?: string,
  worktreeId?: number,
): Promise<FileTreeNode[]> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  if (path) params.set('path', path)
  const query = params.toString() ? `?${params.toString()}` : ''
  const resp = await get<FileTreeResponse>(`/projects/${projectId}/files/tree${query}`)
  return resp.tree || []
}

export function getFileContent(
  projectId: number,
  path: string,
  worktreeId?: number,
): Promise<FileContentResponse> {
  const params = withWorktree(new URLSearchParams({ path }), worktreeId)
  return get<FileContentResponse>(`/projects/${projectId}/files/content?${params.toString()}`)
}

export function updateFileContent(
  projectId: number,
  path: string,
  content: string,
  worktreeId?: number,
): Promise<FileContentResponse> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  return mutate<FileContentResponse>('PUT', `/projects/${projectId}/files/content${query}`, {
    path,
    content,
  })
}

export function getFileRawUrl(projectId: number, path: string, worktreeId?: number): string {
  const params = withWorktree(new URLSearchParams({ path }), worktreeId)
  return `/api/projects/${projectId}/files/raw?${params.toString()}`
}

export function getFileDownloadUrl(projectId: number, path: string, worktreeId?: number): string {
  const params = withWorktree(new URLSearchParams({ path }), worktreeId)
  return `/api/projects/${projectId}/files/download?${params.toString()}`
}

export async function uploadFiles(
  projectId: number,
  files: File[] | FileList,
  path?: string,
  worktreeId?: number,
  onProgress?: UploadProgressCallback,
): Promise<{ ok: boolean; uploaded: string[] }> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  if (path) params.set('path', path)
  const qs = params.toString() ? `?${params.toString()}` : ''

  const formData = new FormData()
  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    formData.append('file', file, file.name)
  }

  return mutate<{ ok: boolean; uploaded: string[] }>(
    'POST',
    `/projects/${projectId}/files/upload${qs}`,
    formData,
    { onUploadProgress: onProgress },
  )
}

export function deleteFile(
  projectId: number,
  path: string,
  worktreeId?: number,
): Promise<{ ok: boolean }> {
  const params = withWorktree(new URLSearchParams({ path }), worktreeId)
  return mutate<{ ok: boolean }>('DELETE', `/projects/${projectId}/files?${params.toString()}`)
}

export async function createPreviewTicket(projectId: number, worktreeId?: number): Promise<string> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  const resp = await mutate<{ ticket: string }>(
    'POST',
    `/projects/${projectId}/files/preview-ticket${query}`,
  )
  return resp.ticket
}

export function getPreviewFileUrl(projectId: number, ticket: string, path: string): string {
  const cleanPath = normalizeWorkspacePath(path)
  // A server-absolute path (a file the agent wrote outside the workspace, e.g.
  // `/tmp/demo.html` or an agent scratch dir) has to keep its leading slash: the
  // backend only consults the external allowlist for absolute paths, and treats
  // anything else as project-relative. The slash goes out percent-encoded — a bare
  // `//` would be merged away by a reverse proxy that collapses duplicate slashes.
  // Windows drive paths (`C:/…`) carry no leading slash and pass through untouched.
  const segment = cleanPath.startsWith('/') ? `%2F${cleanPath.slice(1)}` : cleanPath
  return `/api/projects/${projectId}/files/preview/${ticket}/${segment}`
}

export async function getGitStatus(
  projectId: number,
  commitRef?: string,
  worktreeId?: number,
): Promise<GitStatusItem[]> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  if (commitRef) params.set('commit', commitRef)
  const query = params.toString() ? `?${params.toString()}` : ''
  const resp = await get<GitStatusResponse>(`/projects/${projectId}/git/status${query}`)
  return resp.changes || []
}

export async function getGitCommits(
  projectId: number,
  limit?: number,
  worktreeId?: number,
): Promise<GitCommitItem[]> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  if (limit) params.set('limit', String(limit))
  const query = params.toString() ? `?${params.toString()}` : ''
  const resp = await get<GitCommitsResponse>(`/projects/${projectId}/git/commits${query}`)
  return resp.commits || []
}

export function getGitFileDiff(
  projectId: number,
  path: string,
  commitRef?: string,
  worktreeId?: number,
): Promise<GitFileDiffResponse> {
  const params = withWorktree(new URLSearchParams({ path }), worktreeId)
  if (commitRef) {
    params.set('commit', commitRef)
  }
  return get<GitFileDiffResponse>(`/projects/${projectId}/git/diff?${params.toString()}`)
}

export function stageGitFiles(
  projectId: number,
  paths?: string[],
  worktreeId?: number,
): Promise<{ ok: boolean }> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  return mutate<{ ok: boolean }>('POST', `/projects/${projectId}/git/stage${query}`, { paths: paths || [] })
}

export function unstageGitFiles(
  projectId: number,
  paths?: string[],
  worktreeId?: number,
): Promise<{ ok: boolean }> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  return mutate<{ ok: boolean }>('POST', `/projects/${projectId}/git/unstage${query}`, { paths: paths || [] })
}

export function discardGitFile(
  projectId: number,
  path: string,
  worktreeId?: number,
): Promise<{ ok: boolean }> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  return mutate<{ ok: boolean }>('POST', `/projects/${projectId}/git/discard${query}`, { path })
}

export function commitGitChanges(
  projectId: number,
  message: string,
  worktreeId?: number,
): Promise<GitCommitItem> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  return mutate<GitCommitItem>('POST', `/projects/${projectId}/git/commit${query}`, { message })
}

export interface BranchCheckoutOwner {
  branch: string
  path: string
  kind: 'main' | 'managed' | 'external'
  worktreeId?: number
}

export interface GitBranchesResponse {
  branches: string[]
  current: string
  checkedOut?: Record<string, BranchCheckoutOwner>
}

export function getGitBranches(
  projectId: number,
  worktreeId?: number,
): Promise<GitBranchesResponse> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  return get<GitBranchesResponse>(`/projects/${projectId}/git/branches${query}`)
}

export function checkoutGitBranch(
  projectId: number,
  branch: string,
  create?: boolean,
  worktreeId?: number,
): Promise<{ ok: boolean }> {
  const params = withWorktree(new URLSearchParams(), worktreeId)
  const query = params.toString() ? `?${params.toString()}` : ''
  return mutate<{ ok: boolean }>('POST', `/projects/${projectId}/git/branches${query}`, {
    branch,
    create: Boolean(create),
  })
}
