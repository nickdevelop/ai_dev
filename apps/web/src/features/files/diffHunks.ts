export type DiffLineKind = 'context' | 'add' | 'delete'

export interface DiffHunkLine {
  kind: DiffLineKind
  oldLine: number | null
  newLine: number | null
  text: string
}

export interface DiffHunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  header: string
  lines: DiffHunkLine[]
}

export interface ComputeDiffHunksResult {
  hunks: DiffHunk[]
  truncated: boolean
}

const DEFAULT_CONTEXT_LINES = 3
const MAX_LCS_CELLS = 2_500_000
const MAX_FALLBACK_LINES_PER_SIDE = 400

function splitLines(content: string): string[] {
  if (content === '') return []
  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines
}

function buildHunkHeader(
  oldStart: number,
  oldCount: number,
  newStart: number,
  newCount: number,
): string {
  return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`
}

function computeCoreEdits(
  origCore: string[],
  modCore: string[],
  oldOffset: number,
  newOffset: number,
): { lines: DiffHunkLine[]; truncated: boolean } {
  const n = origCore.length
  const m = modCore.length

  if (n === 0 && m === 0) {
    return { lines: [], truncated: false }
  }

  if (n === 0) {
    return {
      lines: modCore.map((text, idx) => ({
        kind: 'add',
        oldLine: null,
        newLine: newOffset + idx + 1,
        text,
      })),
      truncated: false,
    }
  }

  if (m === 0) {
    return {
      lines: origCore.map((text, idx) => ({
        kind: 'delete',
        oldLine: oldOffset + idx + 1,
        newLine: null,
        text,
      })),
      truncated: false,
    }
  }

  if (n * m > MAX_LCS_CELLS) {
    const out: DiffHunkLine[] = []
    const origCap = Math.min(n, MAX_FALLBACK_LINES_PER_SIDE)
    const modCap = Math.min(m, MAX_FALLBACK_LINES_PER_SIDE)
    for (let i = 0; i < origCap; i++) {
      out.push({
        kind: 'delete',
        oldLine: oldOffset + i + 1,
        newLine: null,
        text: origCore[i],
      })
    }
    for (let j = 0; j < modCap; j++) {
      out.push({
        kind: 'add',
        oldLine: null,
        newLine: newOffset + j + 1,
        text: modCore[j],
      })
    }
    return { lines: out, truncated: n > origCap || m > modCap }
  }

  // LCS DP table stored compactly in Uint32Array
  const cols = m + 1
  const dp = new Uint32Array((n + 1) * cols)
  for (let i = n - 1; i >= 0; i--) {
    const row = i * cols
    const nextRow = (i + 1) * cols
    const a = origCore[i]
    for (let j = m - 1; j >= 0; j--) {
      if (a === modCore[j]) {
        dp[row + j] = dp[nextRow + j + 1] + 1
      } else {
        const down = dp[nextRow + j]
        const right = dp[row + j + 1]
        dp[row + j] = down >= right ? down : right
      }
    }
  }

  const out: DiffHunkLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (origCore[i] === modCore[j]) {
      out.push({
        kind: 'context',
        oldLine: oldOffset + i + 1,
        newLine: newOffset + j + 1,
        text: origCore[i],
      })
      i++
      j++
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      out.push({
        kind: 'delete',
        oldLine: oldOffset + i + 1,
        newLine: null,
        text: origCore[i],
      })
      i++
    } else {
      out.push({
        kind: 'add',
        oldLine: null,
        newLine: newOffset + j + 1,
        text: modCore[j],
      })
      j++
    }
  }
  while (i < n) {
    out.push({
      kind: 'delete',
      oldLine: oldOffset + i + 1,
      newLine: null,
      text: origCore[i],
    })
    i++
  }
  while (j < m) {
    out.push({
      kind: 'add',
      oldLine: null,
      newLine: newOffset + j + 1,
      text: modCore[j],
    })
    j++
  }

  return { lines: out, truncated: false }
}

/**
 * Compute unified diff hunks containing only changed lines and surrounding context lines.
 */
export function computeDiffHunks(
  originalContent: string,
  modifiedContent: string,
  contextLines: number = DEFAULT_CONTEXT_LINES,
): ComputeDiffHunksResult {
  const ctx = Math.max(0, Math.floor(contextLines))
  const origLines = splitLines(originalContent ?? '')
  const modLines = splitLines(modifiedContent ?? '')

  // Trim common prefix
  let prefix = 0
  const minLen = Math.min(origLines.length, modLines.length)
  while (prefix < minLen && origLines[prefix] === modLines[prefix]) {
    prefix++
  }

  if (prefix === origLines.length && prefix === modLines.length) {
    return { hunks: [], truncated: false }
  }

  // Trim common suffix
  let suffix = 0
  while (
    suffix < origLines.length - prefix &&
    suffix < modLines.length - prefix &&
    origLines[origLines.length - 1 - suffix] === modLines[modLines.length - 1 - suffix]
  ) {
    suffix++
  }

  const origCore = origLines.slice(prefix, origLines.length - suffix)
  const modCore = modLines.slice(prefix, modLines.length - suffix)

  const { lines: coreEdits, truncated } = computeCoreEdits(origCore, modCore, prefix, prefix)

  // Build full timeline only around prefix tail / core / suffix head to avoid unnecessary memory
  const prefixStart = Math.max(0, prefix - ctx)
  const suffixEnd = Math.min(suffix, ctx)

  const allLines: DiffHunkLine[] = []
  for (let p = prefixStart; p < prefix; p++) {
    allLines.push({
      kind: 'context',
      oldLine: p + 1,
      newLine: p + 1,
      text: origLines[p],
    })
  }
  for (const line of coreEdits) {
    allLines.push(line)
  }
  for (let s = 0; s < suffixEnd; s++) {
    const oldIdx = origLines.length - suffix + s
    const newIdx = modLines.length - suffix + s
    allLines.push({
      kind: 'context',
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: origLines[oldIdx],
    })
  }

  // Find indices of changed lines
  const changedIndices: number[] = []
  for (let idx = 0; idx < allLines.length; idx++) {
    if (allLines[idx].kind !== 'context') {
      changedIndices.push(idx)
    }
  }

  if (changedIndices.length === 0) {
    return { hunks: [], truncated }
  }

  // Group nearby changes into hunks separated by more than 2 * ctx context lines
  const ranges: Array<{ start: number; end: number }> = []
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - ctx)
    const end = Math.min(allLines.length - 1, idx + ctx)
    const prev = ranges[ranges.length - 1]
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const hunks: DiffHunk[] = ranges.map(({ start, end }) => {
    const slice = allLines.slice(start, end + 1)
    let oldStart = 0
    let newStart = 0
    let oldCount = 0
    let newCount = 0

    for (const line of slice) {
      if (line.oldLine !== null) {
        if (oldStart === 0) oldStart = line.oldLine
        oldCount++
      }
      if (line.newLine !== null) {
        if (newStart === 0) newStart = line.newLine
        newCount++
      }
    }

    if (oldStart === 0) oldStart = prefix
    if (newStart === 0) newStart = prefix

    return {
      oldStart,
      oldCount,
      newStart,
      newCount,
      header: buildHunkHeader(oldStart, oldCount, newStart, newCount),
      lines: slice,
    }
  })

  return { hunks, truncated }
}
