import type { Prompt } from '../../../../../api/prompts'
import { promptKindLabel } from '../../../../../shared/utils/promptBlock'
import type { DropdownItem, DropdownSource, TriggerMatch } from '../types'

export class PromptMentionSource implements DropdownSource {
  readonly id = 'prompt-mention'
  readonly trigger = '@' as const

  constructor(
    private readonly getPrompts: () => readonly Prompt[],
    private readonly allowRole: () => boolean,
    private readonly onSelectPrompt: (prompt: Prompt) => void,
  ) {}

  match(text: string, cursor: number): TriggerMatch | null {
    const before = text.slice(0, cursor)
    const atIndex = before.lastIndexOf('@')
    if (atIndex < 0) return null

    if (atIndex > 0 && !/\s/.test(before[atIndex - 1])) return null

    const query = before.slice(atIndex + 1)
    if (/\s/.test(query)) return null
    if (/^\[(?:\\[\\\]]|[^\]\\\r\n])*\]\([^\s)]+\)/.test(query)) return null

    return {
      trigger: '@',
      query,
      start: atIndex,
      end: cursor,
      atLineStart: atIndex === 0 || before[atIndex - 1] === '\n',
    }
  }

  load(match: TriggerMatch, signal: AbortSignal): readonly DropdownItem[] {
    if (signal.aborted) return []

    const canUseRole = this.allowRole()
    const q = match.query.toLowerCase().trim()

    return this.getPrompts()
      .filter((p) => canUseRole || p.type === 'flow')
      .filter((p) => {
        if (!q) return true
        const nameMatch = p.name.toLowerCase().includes(q)
        const descMatch = p.description?.toLowerCase().includes(q)
        const kindMatch = promptKindLabel(p.type).includes(q)
        return nameMatch || descMatch || kindMatch
      })
      .slice(0, 20)
      .map((p): DropdownItem => ({
        id: `prompt:${p.id}`,
        label: p.name,
        detail: p.description?.trim() || p.content.trim().slice(0, 48),
        kind: 'prompt',
        badge: promptKindLabel(p.type),
        replacement: '',
        action: () => this.onSelectPrompt(p),
      }))
  }

  select(item: DropdownItem, _match: TriggerMatch): string {
    return item.replacement
  }
}
