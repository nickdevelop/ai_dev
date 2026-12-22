import { listProjectSessions, type AgentSession, type ListSessionsOptions } from '../../../../../api/sessions'
import type { DropdownItem, DropdownSource, TriggerMatch } from '../types'
import { formatSessionMention } from '../../sessionMentionResolver'

export type SessionListFetcher = (
  projectId: number,
  options?: ListSessionsOptions,
) => Promise<{ sessions: AgentSession[] }>

function formatSessionUpdatedAt(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return hhmm
  const mmdd = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  if (d.getFullYear() === now.getFullYear()) return `${mmdd} ${hhmm}`
  return `${d.getFullYear()}-${mmdd} ${hhmm}`
}

export class SessionMentionSource implements DropdownSource {
  readonly id = 'session-mention'
  readonly trigger = '@' as const

  constructor(
    private readonly getProjectId: () => number,
    private readonly getCurrentSessionId: () => string,
    private readonly onSelectSession?: (session: { id: string; title: string }) => void,
    private readonly isEnabled: () => boolean = () => true,
    private readonly fetchSessions: SessionListFetcher = listProjectSessions,
  ) {}

  match(text: string, cursor: number): TriggerMatch | null {
    if (!this.isEnabled()) return null

    const before = text.slice(0, cursor)
    const atIndex = before.lastIndexOf('@')
    if (atIndex < 0) return null

    // Trigger must be preceded by whitespace or at the start of text
    if (atIndex > 0 && !/\s/.test(before[atIndex - 1])) return null

    const query = before.slice(atIndex + 1)
    if (/\s/.test(query)) return null

    // If query looks like completed markdown mention token @[...](...), do not match
    if (/^\[(?:\\[\\\]]|[^\]\\\r\n])*\]\([^\s)]+\)/.test(query)) return null

    return {
      trigger: '@',
      query,
      start: atIndex,
      end: cursor,
      atLineStart: atIndex === 0 || before[atIndex - 1] === '\n',
    }
  }

  async load(match: TriggerMatch, signal: AbortSignal): Promise<readonly DropdownItem[]> {
    if (signal.aborted || !this.isEnabled()) return []

    const projectId = this.getProjectId()
    if (!projectId) return []

    const currentId = this.getCurrentSessionId()
    const q = match.query.trim()

    const res = await this.fetchSessions(projectId, {
      limit: 20,
      q: q || undefined,
      kind: 'agent',
      excludeSource: 'bot',
    })
    if (signal.aborted) return []

    return (res.sessions || [])
      .filter((s) => s.id !== currentId && s.kind !== 'collab' && s.source !== 'bot')
      .slice(0, 20)
      .map((s): DropdownItem => {
        const title = s.title || `会话 ${s.id.slice(0, 8)}`
        const timeStr = formatSessionUpdatedAt(s.updatedAt || s.createdAt)
        const metaParts = [timeStr, s.backend, s.id.slice(0, 8)].filter(Boolean)
        return {
          id: `session:${s.id}`,
          label: this.onSelectSession ? title : `@${title}`,
          detail: metaParts.join(' · '),
          kind: 'session',
          badge: '会话',
          replacement: this.onSelectSession ? '' : formatSessionMention(title, s.id),
          action: this.onSelectSession
            ? () => this.onSelectSession!({ id: s.id, title })
            : undefined,
        }
      })
  }

  select(item: DropdownItem, _match: TriggerMatch): string {
    return item.replacement
  }
}
