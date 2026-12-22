import type { ChangeFolderGroup, ChangeTreeNode, GitFileChangeStatus, GitStatusItem } from './types'

export function buildChangeTree(items: GitStatusItem[]): {
  tree: ChangeTreeNode[]
  allDirPaths: string[]
} {
  interface IntermediateDir {
    name: string
    path: string
    isDir: true
    children: Map<string, IntermediateDir | ChangeTreeNode>
  }

  const root: IntermediateDir = {
    name: '',
    path: '',
    isDir: true,
    children: new Map(),
  }

  const allDirPathsSet = new Set<string>()

  for (const item of items) {
    const cleanPath = item.path.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!cleanPath) continue

    const parts = cleanPath.split('/')
    let current = root

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isLast = i === parts.length - 1
      const currentPath = parts.slice(0, i + 1).join('/')

      if (isLast) {
        current.children.set(part, {
          name: part,
          path: currentPath,
          isDir: false,
          status: item.status,
        })
      } else {
        allDirPathsSet.add(currentPath)
        let dirNode = current.children.get(part) as IntermediateDir | undefined
        if (!dirNode || !dirNode.isDir) {
          dirNode = {
            name: part,
            path: currentPath,
            isDir: true,
            children: new Map(),
          }
          current.children.set(part, dirNode)
        }
        current = dirNode
      }
    }
  }

  function convert(node: IntermediateDir): ChangeTreeNode[] {
    const result: ChangeTreeNode[] = []
    for (const child of node.children.values()) {
      if (child.isDir) {
        const intermediate = child as IntermediateDir
        const convertedChildren = convert(intermediate)
        let totalCount = 0
        for (const c of convertedChildren) {
          totalCount += c.isDir ? (c.changeCount ?? 0) : 1
        }
        result.push({
          name: intermediate.name,
          path: intermediate.path,
          isDir: true,
          children: convertedChildren,
          changeCount: totalCount,
        })
      } else {
        result.push(child)
      }
    }

    result.sort((a, b) => {
      if (a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    })

    return result
  }

  return {
    tree: convert(root),
    allDirPaths: Array.from(allDirPathsSet),
  }
}

export function buildChangeGroups(items: GitStatusItem[]): {
  groups: ChangeFolderGroup[]
  allGroupPaths: string[]
} {
  const groupMap = new Map<string, ChangeFolderGroup>()

  for (const item of items) {
    const cleanPath = item.path.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!cleanPath) continue

    const lastSlash = cleanPath.lastIndexOf('/')
    const dirPath = lastSlash === -1 ? '.' : cleanPath.slice(0, lastSlash)
    const dirName = lastSlash === -1 ? '根目录' : dirPath
    const fileName = lastSlash === -1 ? cleanPath : cleanPath.slice(lastSlash + 1)

    let group = groupMap.get(dirPath)
    if (!group) {
      group = {
        dirPath,
        dirName,
        files: [],
      }
      groupMap.set(dirPath, group)
    }

    group.files.push({
      name: fileName,
      path: cleanPath,
      status: item.status,
    })
  }

  const groups = Array.from(groupMap.values())
  for (const group of groups) {
    group.files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }

  groups.sort((a, b) => {
    if (a.dirPath === '.' && b.dirPath !== '.') return -1
    if (a.dirPath !== '.' && b.dirPath === '.') return 1
    return a.dirPath.localeCompare(b.dirPath, undefined, { sensitivity: 'base' })
  })

  return {
    groups,
    allGroupPaths: groups.map((g) => g.dirPath),
  }
}

export function formatCommitDate(date?: string, timestamp?: number): string {
  if (date) {
    const plainMatch = date.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})/)
    if (plainMatch) {
      return `${plainMatch[1]} ${plainMatch[2]}`
    }
    const parsed = new Date(date)
    if (!Number.isNaN(parsed.getTime())) {
      return formatDateParts(parsed)
    }
  }
  if (timestamp && timestamp > 0) {
    const parsed = new Date(timestamp * 1000)
    if (!Number.isNaN(parsed.getTime())) {
      return formatDateParts(parsed)
    }
  }
  return date || ''
}

function formatDateParts(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export type ChangeFileKind = 'folder' | 'markdown' | 'image' | 'code' | 'config' | 'file'

export function getChangeFileKind(name: string, isDir = false): ChangeFileKind {
  if (isDir) return 'folder'
  const ext = name.split('.').pop()?.toLowerCase() || ''
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp'].includes(ext)) return 'image'
  if (['ts', 'js', 'vue', 'go', 'rs', 'py', 'java', 'c', 'cpp', 'sh'].includes(ext)) return 'code'
  if (['json', 'yaml', 'yml', 'toml'].includes(ext)) return 'config'
  return 'file'
}

export function getChangeStatusLabel(status?: GitFileChangeStatus | string): { text: string; label: string; class: string } {
  switch (status) {
    case 'added':
      return { text: 'A', label: '新增', class: 'git-added' }
    case 'modified':
      return { text: 'M', label: '修改', class: 'git-modified' }
    case 'deleted':
      return { text: 'D', label: '删除', class: 'git-deleted' }
    case 'untracked':
      return { text: 'U', label: '未跟踪', class: 'git-untracked' }
    case 'renamed':
      return { text: 'R', label: '重命名', class: 'git-renamed' }
    default:
      return { text: 'M', label: '变更', class: 'git-modified' }
  }
}
