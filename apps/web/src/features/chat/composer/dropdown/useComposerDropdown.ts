import { ref, type Ref } from 'vue'
import type { DropdownItem, DropdownSource, MentionSubMode, TriggerKind, TriggerMatch } from './types'

export interface UseComposerDropdownOptions {
  sources: DropdownSource[]
  text: Ref<string>
  onApplyText: (newText: string, newCursor: number) => void
  defaultMentionSubMode?: MentionSubMode
}

const ENTRY_PROMPT_ID = '__entry:prompt'
const ENTRY_SESSION_ID = '__entry:session'
const ENTRY_KNOWLEDGE_ID = '__entry:knowledge'

export function useComposerDropdown(options: UseComposerDropdownOptions) {
  const isOpen = ref(false)
  const items = ref<readonly DropdownItem[]>([])
  const activeTrigger = ref<TriggerKind | null>(null)
  const mentionSubMode = ref<MentionSubMode>('default')
  const selectedIndex = ref(0)
  const loading = ref(false)

  const activeMatch = ref<TriggerMatch | null>(null)
  const activeSource = ref<DropdownSource | null>(null)
  let itemSourceMap = new Map<string, DropdownSource>()

  let abortController: AbortController | null = null
  let isComposing = false

  function onCompositionStart() {
    isComposing = true
  }

  function onCompositionEnd(textarea: HTMLTextAreaElement) {
    isComposing = false
    return onInput(textarea)
  }

  function buildMentionEntries(
    query: string,
    hasPromptSource: boolean,
    hasSessionSource: boolean,
    hasKnowledgeSource: boolean,
  ): DropdownItem[] {
    const q = query.trim().toLowerCase()
    const entries: DropdownItem[] = []
    if (hasPromptSource && (!q || '提示词'.includes(q) || 'prompt'.includes(q))) {
      entries.push({
        id: ENTRY_PROMPT_ID,
        label: '@提示词',
        detail: '选择角色或流程提示词',
        kind: 'category',
        badge: '入口',
        replacement: '',
      })
    }
    if (hasSessionSource && (!q || '会话'.includes(q) || 'session'.includes(q))) {
      entries.push({
        id: ENTRY_SESSION_ID,
        label: '@会话',
        detail: '引用历史会话上下文',
        kind: 'category',
        badge: '入口',
        replacement: '',
      })
    }
    if (
      hasKnowledgeSource &&
      (!q || '知识库'.includes(q) || 'knowledge'.includes(q) || 'kb'.includes(q))
    ) {
      entries.push({
        id: ENTRY_KNOWLEDGE_ID,
        label: '@知识库',
        detail: '引用知识库文档',
        kind: 'category',
        badge: '入口',
        replacement: '',
      })
    }
    return entries
  }

  async function loadMatched(
    textVal: string,
    cursor: number,
  ) {
    const matched: Array<{ source: DropdownSource; match: TriggerMatch }> = []
    let primaryTrigger: TriggerKind | null = null

    for (const source of options.sources) {
      const match = source.match(textVal, cursor)
      if (match) {
        if (primaryTrigger === null) {
          primaryTrigger = match.trigger
        }
        if (match.trigger === primaryTrigger) {
          matched.push({ source, match })
        }
      }
    }

    if (matched.length === 0) {
      close()
      return
    }

    if (activeTrigger.value !== primaryTrigger) {
      mentionSubMode.value = options.defaultMentionSubMode ?? 'default'
    }
    activeTrigger.value = primaryTrigger

    const hasPromptSource = matched.some((m) => m.source.id === 'prompt-mention')
    const hasSessionSource = matched.some((m) => m.source.id === 'session-mention')
    const hasKnowledgeSource = matched.some((m) => m.source.id === 'knowledge-mention')

    let activeMatched = matched
    if (primaryTrigger === '@') {
      if (mentionSubMode.value === 'prompt') {
        activeMatched = matched.filter((m) => m.source.id === 'prompt-mention')
      } else if (mentionSubMode.value === 'session') {
        activeMatched = matched.filter((m) => m.source.id === 'session-mention')
      } else if (mentionSubMode.value === 'knowledge') {
        activeMatched = matched.filter((m) => m.source.id === 'knowledge-mention')
      } else {
        activeMatched = matched.filter(
          (m) =>
            m.source.id !== 'prompt-mention' &&
            m.source.id !== 'session-mention' &&
            m.source.id !== 'knowledge-mention',
        )
      }
    }

    activeSource.value = activeMatched[0]?.source ?? matched[0].source
    activeMatch.value = activeMatched[0]?.match ?? matched[0].match

    abortController?.abort()
    const ac = new AbortController()
    abortController = ac

    loading.value = true
    try {
      const results = await Promise.all(
        activeMatched.map(async ({ source, match }) => {
          try {
            const loaded = await source.load(match, ac.signal)
            return { source, items: loaded }
          } catch {
            return { source, items: [] as readonly DropdownItem[] }
          }
        }),
      )
      if (ac.signal.aborted) return

      const combined: DropdownItem[] = []
      const map = new Map<string, DropdownSource>()

      if (primaryTrigger === '@' && mentionSubMode.value === 'default') {
        const entries = buildMentionEntries(
          matched[0].match.query,
          hasPromptSource,
          hasSessionSource,
          hasKnowledgeSource,
        )
        for (const entry of entries) {
          map.set(entry.id, matched[0].source)
          combined.push(entry)
        }
      }

      for (const res of results) {
        for (const item of res.items) {
          if (!map.has(item.id)) {
            map.set(item.id, res.source)
            combined.push(item)
          }
        }
      }

      itemSourceMap = map
      items.value = combined
      selectedIndex.value = 0
      isOpen.value = combined.length > 0 || mentionSubMode.value !== 'default'
    } catch {
      if (!ac.signal.aborted) {
        items.value = []
        isOpen.value = false
      }
    } finally {
      if (!ac.signal.aborted) {
        loading.value = false
      }
    }
  }

  async function onInput(textarea: HTMLTextAreaElement) {
    if (isComposing) return
    const cursor = textarea.selectionStart ?? 0
    const textVal = textarea.value
    await loadMatched(textVal, cursor)
  }

  function exitSubMode() {
    if (mentionSubMode.value === 'default') return
    mentionSubMode.value = 'default'
    const match = activeMatch.value
    if (!match) {
      close()
      return
    }
    const currentText = options.text.value
    const newText = currentText.slice(0, match.start) + '@' + currentText.slice(match.end)
    const newCursor = match.start + 1
    options.onApplyText(newText, newCursor)
    void loadMatched(newText, newCursor)
  }

  function close() {
    abortController?.abort()
    abortController = null
    isOpen.value = false
    items.value = []
    activeTrigger.value = null
    mentionSubMode.value = 'default'
    itemSourceMap = new Map()
    selectedIndex.value = 0
    activeMatch.value = null
    activeSource.value = null
    loading.value = false
  }

  function selectItem(index: number) {
    const item = items.value[index]
    const match = activeMatch.value
    if (!item || !match) return

    if (
      item.id === ENTRY_PROMPT_ID ||
      item.id === ENTRY_SESSION_ID ||
      item.id === ENTRY_KNOWLEDGE_ID
    ) {
      mentionSubMode.value =
        item.id === ENTRY_PROMPT_ID
          ? 'prompt'
          : item.id === ENTRY_SESSION_ID
            ? 'session'
            : 'knowledge'
      const currentText = options.text.value
      const newText = currentText.slice(0, match.start) + '@' + currentText.slice(match.end)
      const newCursor = match.start + 1
      options.onApplyText(newText, newCursor)
      void loadMatched(newText, newCursor)
      return
    }

    const source = itemSourceMap.get(item.id) || activeSource.value
    if (!source) return

    const replacement = source.select(item, match)
    const currentText = options.text.value
    const before = currentText.slice(0, match.start)
    const after = currentText.slice(match.end)

    const insertText = typeof replacement === 'string' ? replacement : item.replacement
    const newText = before + insertText + after
    const newCursor = before.length + insertText.length

    close()
    options.onApplyText(newText, newCursor)

    if (item.action) {
      void Promise.resolve(item.action()).catch(() => undefined)
    }
  }

  function onKeydown(event: KeyboardEvent): boolean {
    if (!isOpen.value) return false

    const baseMode = options.defaultMentionSubMode ?? 'default'
    if (
      event.key === 'Backspace' &&
      activeTrigger.value === '@' &&
      mentionSubMode.value !== baseMode &&
      activeMatch.value?.query === ''
    ) {
      event.preventDefault()
      exitSubMode()
      return true
    }

    if (items.value.length === 0) {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (mentionSubMode.value !== baseMode) {
          exitSubMode()
        } else {
          close()
        }
        return true
      }
      return false
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      selectedIndex.value = (selectedIndex.value + 1) % items.value.length
      return true
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault()
      selectedIndex.value = (selectedIndex.value - 1 + items.value.length) % items.value.length
      return true
    }

    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      selectItem(selectedIndex.value)
      return true
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      if (mentionSubMode.value !== 'default') {
        exitSubMode()
      } else {
        close()
      }
      return true
    }

    return false
  }

  return {
    isOpen,
    items,
    activeTrigger,
    mentionSubMode,
    selectedIndex,
    loading,
    exitSubMode,
    onInput,
    onKeydown,
    onCompositionStart,
    onCompositionEnd,
    selectItem,
    close,
  }
}
