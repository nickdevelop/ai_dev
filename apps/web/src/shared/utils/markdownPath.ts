import { isAbsoluteWorkspacePath, normalizeWorkspacePath } from './workspacePath'

export { isAbsoluteWorkspacePath, normalizeWorkspacePath }

export function getDirectory(filePath: string): string {
  const normalized = normalizeWorkspacePath(filePath)
  const lastSlash = normalized.lastIndexOf('/')
  if (lastSlash === -1) return ''
  if (lastSlash === 0) return normalized.startsWith('/') ? '/' : ''
  return normalized.slice(0, lastSlash)
}

export function resolveRelativePath(baseDir: string, relPath: string): string {
  const base = normalizeWorkspacePath(baseDir)
  const baseIsAbsolute = base.startsWith('/')

  const normalized = relPath.replace(/\\/g, '/')
  if (normalized.startsWith('/')) {
    return baseIsAbsolute ? normalizeWorkspacePath(normalized) : normalizeWorkspacePath(normalized.replace(/^\/+/, ''))
  }

  const parts = base ? base.split('/').filter(Boolean) : []
  const relParts = normalized.split('/').filter(Boolean)

  for (const part of relParts) {
    if (part === '.') continue
    if (part === '..') {
      if (parts.length > 0) {
        parts.pop()
      }
    } else {
      parts.push(part)
    }
  }

  const joined = parts.join('/')
  return baseIsAbsolute && joined ? `/${joined}` : joined
}

export function isExternalUrl(url: string): boolean {
  return /^(https?:\/\/|mailto:|data:|#)/i.test(url)
}
