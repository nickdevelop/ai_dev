import type { FileTreeNode } from './types'

// Pure helpers for manipulating cached/recursive FileTreeNode structures and
// formatting human-readable byte sizes in FileSidebar.

export function settledNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.map((node) => ({
    ...node,
    loading: false,
    children: node.children ? settledNodes(node.children) : undefined,
  }))
}

export function findTreeNode(nodes: FileTreeNode[], path: string): FileTreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node
    if (node.isDir && node.children) {
      const hit = findTreeNode(node.children, path)
      if (hit) return hit
    }
  }
  return null
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${sizes[i]}`
}
