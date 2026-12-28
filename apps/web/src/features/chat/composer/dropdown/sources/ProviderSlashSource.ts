import type { PlatformCommand } from '../../../../../api/sessions'
import { listProjectCommands, listSessionCommands } from '../../../../../api/sessions'
import type { DropdownItem, DropdownSource, TriggerMatch } from '../types'

export interface SessionCommandCacheAdapter {
  get: (sessionId: string) => PlatformCommand[] | undefined
  load: (projectId: number, sessionId: string, force?: boolean) => Promise<PlatformCommand[]>
  clear?: (sessionId?: string) => void
}

export class ProviderSlashSource implements DropdownSource {
  readonly id = 'platform-slash'
  readonly trigger = '/' as const

  private readonly cache = new Map<string, PlatformCommand[]>()

  constructor(
    private readonly getProjectId: () => number,
    private readonly getSessionId: () => string,
    private readonly getBackend?: () => string | undefined,
    private readonly getWorktreeId?: () => number | undefined,
    private readonly getPrewarmCommands?: () => PlatformCommand[] | undefined,
    private readonly externalSessionCache?: SessionCommandCacheAdapter,
  ) {}

  match(text: string, cursor: number): TriggerMatch | null {
    const before = text.slice(0, cursor)
    const lastNewline = before.lastIndexOf('\n')
    const lineStart = lastNewline === -1 ? 0 : lastNewline + 1
    const lineBefore = before.slice(lineStart)

    if (!lineBefore.startsWith('/')) return null

    const query = lineBefore.slice(1)
    if (/\s/.test(query)) return null

    return {
      trigger: '/',
      query,
      start: lineStart,
      end: cursor,
      atLineStart: true,
    }
  }

  async load(match: TriggerMatch, signal: AbortSignal): Promise<readonly DropdownItem[]> {
    const projectId = this.getProjectId()
    const sessionId = this.getSessionId()
    const backend = this.getBackend?.() || ''
    const worktreeId = this.getWorktreeId?.()

    let commands: PlatformCommand[] | undefined

    if (projectId && sessionId) {
      if (this.externalSessionCache) {
        commands = this.externalSessionCache.get(sessionId)
        if (!commands || commands.length === 0) {
          try {
            const loaded = await this.externalSessionCache.load(projectId, sessionId)
            if (signal.aborted) return []
            commands = loaded || []
          } catch {
            commands = []
          }
        }
      } else {
        const cacheKey = `${projectId}:${sessionId}`
        commands = this.cache.get(cacheKey)

        if (!commands || commands.length === 0) {
          try {
            const resp = await listSessionCommands(projectId, sessionId)
            if (signal.aborted) return []
            commands = resp.commands || []
            if (commands.length > 0) {
              this.cache.set(cacheKey, commands)
            }
          } catch {
            commands = []
          }
        }
      }
    } else if (projectId) {
      const prewarmed = this.getPrewarmCommands?.()
      if (prewarmed !== undefined) {
        commands = prewarmed
      } else {
        const cacheKey = `project:${projectId}:${backend}:${worktreeId ?? 0}`
        commands = this.cache.get(cacheKey)

        if (!commands) {
          try {
            const resp = await listProjectCommands(projectId, worktreeId, backend || undefined)
            if (signal.aborted) return []
            commands = resp.commands || []
            this.cache.set(cacheKey, commands)
          } catch {
            commands = []
          }
        }
      }
    } else {
      commands = []
    }

    if (!commands || signal.aborted) return []

    const q = match.query.toLowerCase().trim()
    return commands
      .filter((cmd) => {
        if (!q) return true
        return (
          cmd.name.toLowerCase().includes(q) ||
          cmd.description.toLowerCase().includes(q)
        )
      })
      .map((cmd): DropdownItem => {
        const detail = cmd.argumentHint
          ? `${cmd.description} · ${cmd.argumentHint}`
          : cmd.description

        return {
          id: `platform:${cmd.name}`,
          label: `/${cmd.name}`,
          detail,
          kind: 'command',
          badge: cmd.name.startsWith('skill:') ? '技能' : '命令',
          replacement: `/${cmd.name} `,
        }
      })
  }

  select(item: DropdownItem, _match: TriggerMatch): string {
    return item.replacement
  }

  clearCache(sessionId?: string): void {
    this.externalSessionCache?.clear?.(sessionId)
    if (sessionId) {
      for (const key of this.cache.keys()) {
        if (key.endsWith(`:${sessionId}`)) {
          this.cache.delete(key)
        }
      }
    } else {
      this.cache.clear()
    }
  }
}
