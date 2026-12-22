// Pure helper that resolves markdown href targets (with optional #L<line> anchors,
// URI encoding, file:// prefixes, and project/worktree root prefixes) into a
// normalized workspace-relative or external path for PreviewDockPanel.

export interface MarkdownFileTarget {
  path: string
  initialLine?: number
}

export function resolveMarkdownFileTarget(
  href: string,
  candidateDirs: string[],
): MarkdownFileTarget | null {
  if (!href) return null
  const [urlWithoutHash, hash] = href.split('#')
  let path = urlWithoutHash.trim()

  let initialLine: number | undefined
  if (hash) {
    const match = hash.match(/^L?(\d+)/i)
    if (match) {
      const parsed = parseInt(match[1], 10)
      if (!isNaN(parsed) && parsed > 0) {
        initialLine = parsed
      }
    }
  }

  try {
    path = decodeURIComponent(path)
  } catch {
    // Keep raw path if decoding fails
  }

  path = path.replace(/^file:\/\/\/?/i, '/').replace(/\\/g, '/')

  let isUnderProject = false
  for (const dir of candidateDirs) {
    const cleanDir = dir.replace(/\\/g, '/').replace(/\/+$/, '')
    if (!cleanDir) continue
    if (path === cleanDir || path.startsWith(cleanDir + '/')) {
      path = path.slice(cleanDir.length)
      isUnderProject = true
      break
    }
    const strippedCandidate = cleanDir.replace(/^\/+/, '')
    const strippedPath = path.replace(/^\/+/, '')
    if (
      strippedCandidate &&
      (strippedPath === strippedCandidate || strippedPath.startsWith(strippedCandidate + '/'))
    ) {
      path = strippedPath.slice(strippedCandidate.length)
      isUnderProject = true
      break
    }
  }

  if (isUnderProject) {
    path = path.replace(/^[/\\]+/, '').replace(/^\.\//, '')
  } else {
    path = path.replace(/^\.\//, '')
  }
  if (!path) return null

  return { path, initialLine }
}
