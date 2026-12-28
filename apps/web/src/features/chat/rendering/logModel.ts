// Pure render model for a session's message log, provider-neutral. It knows
// nothing about Vue components: it takes plain ChatEntry lists (and small
// lookups) and returns what the renderer should draw. The step-group logic
// mirrors the opencode desktop client's collapsible turn cards, and the
// question/edit/shell primitives mirror its tool cards.

import type { Capabilities } from '../../../api/sessions'
import type { MessageModel } from '../../../api/messageTypes'
import type { ChatEntry } from '../state/entry'
import { isQuestionCall } from '../state/sessionLog'

export type ResultLookup = (entry: ChatEntry) => ChatEntry | undefined

// modelLabel is the small tag under an agent reply: the model that produced
// it, with the named variant appended when one ran.
export function modelLabel(model: MessageModel): string {
  return model.variant ? `${model.id}#${model.variant}` : model.id
}

// Whether a reply is finished with. An event stream that died without a
// turn-ending event leaves its entry flagged as streaming forever, and a
// diagram fence in that reply would wait for a closing token that can never
// arrive — once the stream is gone, what is on screen is all there is.
export function settled(entry: ChatEntry, streamStatus: string | undefined): boolean {
  return entry.streaming !== true || streamStatus === 'error'
}

export function toolName(entry: ChatEntry): string {
  return entry.name ?? entry.text ?? ''
}

// The argument keys that name what a tool acted on, in preference order, so the
// collapsed line reads like `read /path` or `bash ls`. Description wins over a
// full prompt (subagent/question cards read like the TUI), and unknown tools
// fall back to their first string argument.
const ARGUMENT_KEYS = [
  'path',
  'filePath',
  'file_path',
  'targetFile',
  'target_file',
  'absolutePath',
  'absolute_path',
  'file',
  'filename',
  'directory',
  'directoryPath',
  'command',
  'cmd',
  'commandLine',
  'script',
  'pattern',
  'query',
  'searchTerm',
  'searchPath',
  'searchDirectory',
  'url',
  'description',
  'prompt',
  'skill',
  'skillName',
  'skill_name',
  'name',
]

function parseToolInputRecord(input: unknown): Record<string, unknown> | null {
  let current = input
  for (let i = 0; i < 2 && typeof current === 'string'; i += 1) {
    const trimmed = current.trim()
    if (!trimmed.startsWith('{')) break
    try {
      current = JSON.parse(trimmed)
    } catch {
      break
    }
  }
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    return current as Record<string, unknown>
  }
  return null
}

function unwrapOuterQuotes(value: string): string {
  let current = value.trim()
  while (
    current.length >= 2 &&
    ((current.startsWith('"') && current.endsWith('"')) ||
      (current.startsWith("'") && current.endsWith("'")))
  ) {
    current = current.slice(1, -1).trim()
  }
  return current
}

function lookupInputString(record: Record<string, unknown>, keys: string[], unwrapQuotes: boolean): string {
  for (const key of keys) {
    let raw = record[key]
    if (raw === undefined) {
      const lower = key.toLowerCase()
      const matchedKey = Object.keys(record).find((k) => k.toLowerCase() === lower)
      if (matchedKey) raw = record[matchedKey]
    }
    if (typeof raw === 'string' && raw.trim() !== '') {
      const val = unwrapQuotes ? unwrapOuterQuotes(raw) : raw.trim()
      if (val !== '') return val
    }
  }
  return ''
}

export function toolArgument(entry: ChatEntry): string {
  if (entry.targets && entry.targets.length > 0 && entry.targets[0].trim() !== '') {
    return entry.targets[0].trim()
  }
  const input = entry.input
  if (input === null || input === undefined) return ''
  const unwrapQuotes = !isShellCall(entry)
  const record = parseToolInputRecord(input)
  if (record) {
    const matched = lookupInputString(record, ARGUMENT_KEYS, unwrapQuotes)
    if (matched !== '') return matched
    for (const value of Object.values(record)) {
      if (typeof value === 'string' && value.trim() !== '') {
        const val = unwrapQuotes ? unwrapOuterQuotes(value) : value.trim()
        if (val !== '') return val
      }
    }
    return ''
  }
  if (typeof input === 'string') return input
  return ''
}

// Tool entries are gated on the capability, exactly like the live controls: a
// backend that does not report tool events must not show tool activity.
export function toolEventsVisible(capabilities: Capabilities | null | undefined): boolean {
  return capabilities?.toolCallEvents === true
}

// A tool call and its result are one block, keyed by the call id. An agent can
// report a result more than once; only the latest is kept so a call never
// renders several results.
export interface LogModel {
  resultsByCall: Map<string, ChatEntry>
  callIds: Set<string>
  resultForCall: ResultLookup
  visibleEntries: ChatEntry[]
}

function isAggregatedToolResult(entry: ChatEntry): boolean {
  return (
    entry.kind === 'tool_result' &&
    Boolean(
      entry.name ||
        entry.title ||
        entry.toolKind ||
        (entry.targets && entry.targets.length > 0) ||
        entry.input !== undefined,
    )
  )
}

export function buildLogModel(messages: ChatEntry[]): LogModel {
  const resultsByCall = new Map<string, ChatEntry>()
  for (const entry of messages) {
    if (entry.kind === 'tool_result' && entry.callId) resultsByCall.set(entry.callId, entry)
  }
  const callIds = new Set<string>()
  for (const entry of messages) {
    if (entry.kind === 'tool_call' && entry.callId) callIds.add(entry.callId)
  }
  const resultForCall: ResultLookup = (entry) =>
    entry.callId ? resultsByCall.get(entry.callId) : undefined

  const seenCalls = new Set<string>()
  const visibleEntries: ChatEntry[] = []
  for (const entry of messages) {
    if (entry.kind === 'tool_result' && entry.callId !== undefined && callIds.has(entry.callId)) {
      continue
    }
    if (entry.kind === 'tool_call') {
      if (entry.callId) {
        if (seenCalls.has(entry.callId)) continue
        seenCalls.add(entry.callId)
      }
      const res = entry.callId ? resultsByCall.get(entry.callId) : undefined
      if (res) {
        // Enrich live tool_call card with canonical fields from the aggregated terminal result
        visibleEntries.push({
          ...entry,
          name: res.name || entry.name,
          title: res.title || entry.title,
          toolKind: res.toolKind || entry.toolKind,
          targets: res.targets && res.targets.length > 0 ? res.targets : entry.targets,
          input: res.input !== undefined ? res.input : entry.input,
          status: res.status || entry.status,
        })
      } else {
        visibleEntries.push(entry)
      }
      continue
    }
    // Option B: promote standalone aggregated tool_result into a full tool_call card
    // paired with itself in resultsByCall so every view renders it uniformly.
    if (isAggregatedToolResult(entry)) {
      const syntheticCallId = entry.callId || `agg:${entry.id}`
      if (entry.callId && !resultsByCall.has(entry.callId)) {
        resultsByCall.set(entry.callId, entry)
      } else if (!entry.callId) {
        resultsByCall.set(syntheticCallId, entry)
      }
      visibleEntries.push({
        id: `${entry.id}:call`,
        kind: 'tool_call',
        role: 'assistant',
        text: entry.name || entry.title || 'tool',
        streaming: false,
        timestamp: entry.timestamp,
        sequence: entry.sequence,
        callId: syntheticCallId,
        name: entry.name || entry.title || 'tool',
        title: entry.title,
        toolKind: entry.toolKind,
        targets: entry.targets,
        status: entry.status ?? (entry.isError ? 'failed' : 'completed'),
        input: entry.input,
      })
      continue
    }
    visibleEntries.push(entry)
  }
  return { resultsByCall, callIds, resultForCall, visibleEntries }
}

// pendingToolLabel names a tool call that has no result yet. While the turn
// runs it is still working; once the turn ended nothing will answer it, and
// saying "running" forever would leave the user waiting on a call that is gone.
export function pendingToolLabel(running: boolean): string {
  return running ? '运行中…' : '未完成'
}

// --- Step grouping (opencode desktop style) ---

export type RenderBlock =
  | { kind: 'entry'; entry: ChatEntry }
  | { kind: 'step'; id: string; entries: ChatEntry[] }

export function isActivity(entry: ChatEntry): boolean {
  return entry.kind === 'thinking' || entry.kind === 'tool_call' || entry.kind === 'tool_result'
}

// Consecutive thinking/tool entries between messages form one step group, so
// a long agent turn reads as one collapsible card instead of a flat list of
// blocks. Activity entries are accepted (they passed the capability gate
// already, see toolEventsVisible); everything else ends the group.
//
// The group id is built from its first entry's id: entries are only ever
// appended to a running group, so the first member is stable while the group
// grows. A key that changed on every append would make Vue re-create the
// <details> and drop the open state the user chose.
export function groupEntryBlocks(visibleEntries: ChatEntry[]): RenderBlock[] {
  const blocks: RenderBlock[] = []
  let current: ChatEntry[] | null = null
  const flush = () => {
    if (current && current.length > 0) {
      blocks.push({ kind: 'step', id: `step:${current[0].id}`, entries: current })
      current = null
    }
  }
  for (const entry of visibleEntries) {
    if (isQuestionCall(entry)) {
      flush()
      blocks.push({ kind: 'entry', entry })
      continue
    }
    if (isActivity(entry)) {
      if (!current) current = []
      current.push(entry)
    } else {
      flush()
      blocks.push({ kind: 'entry', entry })
    }
  }
  flush()
  return blocks
}

// The split log reuses the same grouping: display="messages" keeps only
// message/error/notice entries and user-facing question tools for the left column,
// display="activity" keeps only the thinking/tool step groups for the right pane.
// display="all" keeps the legacy interleaved log.
export function blocksForDisplay(blocks: RenderBlock[], display: string): RenderBlock[] {
  if (display === 'messages') {
    return blocks.filter(
      (block) =>
        block.kind === 'entry' &&
        (block.entry.kind === 'message' ||
          block.entry.kind === 'error' ||
          block.entry.kind === 'notice' ||
          block.entry.kind === 'bash_execution' ||
          isQuestionCall(block.entry)),
    )
  }
  if (display === 'activity') {
    return blocks.filter((block) => block.kind === 'step')
  }
  if (display === 'chat') {
    // Pure chat has no tools: keep messages, errors, notices and thinking
    // groups, never a tool-only step card.
    return blocks.filter((block) => {
      if (block.kind === 'entry') {
        return (
          block.entry.kind === 'message' ||
          block.entry.kind === 'error' ||
          block.entry.kind === 'notice'
        )
      }
      return block.entries.some((entry) => entry.kind === 'thinking')
    })
  }
  return blocks
}

// The activity pane's flat list: the same visible thinking/tool entries in
// transcript order, with no step grouping and no collapsing. A tool result
// whose call is present is already merged into that call's card (see
// buildLogModel), so it is not listed twice.

export interface StepCategoryCount {
  label: string
  count: number
}

const SKILL_TOOL_NAMES = new Set([
  'skill',
  'load_skill',
  'use_skill',
  'read_skill',
  'invoke_skill',
  'invoked_skill',
])

export function isSkillCall(entry: ChatEntry): boolean {
  if (entry.kind !== 'tool_call') return false
  const name = (entry.name ?? entry.text ?? '').toLowerCase()
  return SKILL_TOOL_NAMES.has(name) || name.includes('skill')
}

export function toolCategoryLabel(entry: ChatEntry): string {
  if (isSkillCall(entry)) return '技能'
  if (isQuestionCall(entry)) return '确认'
  if (entry.toolKind === 'read') return '文件读取'
  if (entry.toolKind === 'edit') return '文件编辑'
  if (entry.toolKind === 'write') return '文件写入'
  if (entry.toolKind === 'bash') return 'Shell'
  if (entry.toolKind === 'search') return '搜索'
  if (entry.toolKind === 'fetch') return '网页获取'
  if (entry.toolKind === 'subagent') return '子任务'
  if (entry.toolKind === 'question') return '确认'
  if (isShellCall(entry)) return 'Shell'
  const kind = toolKind(entry)
  if (kind === 'read') return '文件读取'
  if (kind === 'edit') return '文件编辑'
  if (kind === 'bash') return 'Shell'
  if (kind === 'search') return '搜索'
  if (kind === 'fetch') return '网页获取'
  const name = (entry.name ?? entry.text ?? '').toLowerCase()
  if (name.includes('task') || name.includes('agent')) return '子任务'
  return entry.title || toolName(entry) || '工具'
}

export function stepCategoryCounts(entries: ChatEntry[]): StepCategoryCount[] {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    if (entry.kind !== 'tool_call') continue
    const label = toolCategoryLabel(entry)
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return Array.from(counts.entries()).map(([label, count]) => ({ label, count }))
}

export function formatThinkingLabel(durationMs?: number): string {
  if (!durationMs || durationMs <= 0) return '思考过程'
  const seconds = Math.max(1, Math.round(durationMs / 1000))
  return `思考 ${seconds} 秒`
}

export function formatToolStepPrefix(entry: ChatEntry): string {
  if (isSkillCall(entry)) return '已加载技能'
  return toolCategoryLabel(entry)
}

export function formatToolStepTarget(entry: ChatEntry): string {
  if (isEditCall(entry)) return (editPathFor(entry) || toolArgument(entry)).trim()
  return toolArgument(entry).trim()
}

export function stepSummary(entries: ChatEntry[], resultForCall: ResultLookup, turnRunning = true): string {
  const counts = stepCategoryCounts(entries)
  const thinkings = entries.filter((entry) => entry.kind === 'thinking')
  let base = 'Agent 活动'
  if (counts.length > 0) {
    base = `使用了 ${counts.map((c) => `${c.count} 个 ${c.label}`).join('、')}`
  } else if (thinkings.length > 0) {
    const totalMs = thinkings.reduce((acc, entry) => acc + (entry.durationMs ?? 0), 0)
    base = formatThinkingLabel(totalMs > 0 ? totalMs : undefined)
  }
  // An unanswered call is "running" only while its turn is alive: once the
  // turn ended nothing can answer it, so the group reads as unfinished too.
  const pending = entries.some((entry) => entry.kind === 'tool_call' && !resultForCall(entry))
  const suffix = pending ? (turnRunning ? ' · 运行中' : ' · 未完成') : ''
  return base + suffix
}

// --- Subagent popup ---

const SUBAGENT_NAMES = new Set(['task', 'subagent', 'Task', 'Subagent', 'delegate', 'spawn'])

export function isSubagentCall(entry: ChatEntry, resultForCall: ResultLookup): boolean {
  if (entry.kind !== 'tool_call') return false
  const name = (entry.name ?? entry.text ?? '').toLowerCase()
  if (SUBAGENT_NAMES.has(entry.name ?? '') || SUBAGENT_NAMES.has(name)) return true
  const result = resultForCall(entry)
  const haystack = `${typeof entry.input === 'string' ? entry.input : JSON.stringify(entry.input ?? '')} ${result?.text ?? ''}`
  return haystack.includes('<subagent') || haystack.includes('sessionID=')
}

export function subagentSessionId(entry: ChatEntry, resultForCall: ResultLookup): string {
  const result = resultForCall(entry)
  const haystack = `${typeof entry.input === 'string' ? entry.input : JSON.stringify(entry.input ?? '')} ${result?.text ?? ''}`
  const match = haystack.match(/sessionID=["']([^"']+)["']/)
  return match?.[1] ?? ''
}

export function prettyInput(entry: ChatEntry): string {
  if (entry.input === null || entry.input === undefined) return ''
  if (typeof entry.input === 'string') return entry.input
  try {
    return JSON.stringify(entry.input, null, 2)
  } catch {
    return String(entry.input)
  }
}

// --- Desktop-style edit rendering (opencode + pi) ---

export function isEditCall(entry: ChatEntry): boolean {
  if (entry.kind !== 'tool_call') return false
  if (entry.toolKind === 'edit' || entry.toolKind === 'write') return true
  return (entry.name ?? entry.text ?? '').toLowerCase() === 'edit'
}

// The tool calls whose detail is worth the space: an edit's diff and a shell
// command's output. flatExpandable drives both the activity pane's fold and the
// default-expanded set; every other tool call is a summary line only.
const SHELL_TOOL_NAMES = new Set([
  'shell',
  'bash',
  'sh',
  'zsh',
  'pwsh',
  'powershell',
  'cmd',
  'command',
])

export function isShellCall(entry: ChatEntry): boolean {
  if (entry.kind !== 'tool_call') return false
  if (entry.toolKind === 'bash') return true
  return SHELL_TOOL_NAMES.has((entry.name ?? entry.text ?? '').toLowerCase())
}

// The question tool asks the user to choose among options. Its row folds like
// the other detail-worthy tools, and its body renders the questions readably
export { isQuestionCall } from '../state/sessionLog'

export interface QuestionOption {
  label: string
  description: string
}

export interface QuestionItem {
  id?: string
  header: string
  question: string
  options: QuestionOption[]
  multiple: boolean
}

// A question option is tolerated in either the opencode {label,description} shape
// or a bare value/label string, so a schema drift degrades to a readable list.
function questionOption(raw: unknown): QuestionOption | null {
  if (typeof raw === 'string') return { label: raw, description: '' }
  if (!raw || typeof raw !== 'object') return null
  const option = raw as Record<string, unknown>
  const label =
    typeof option.label === 'string'
      ? option.label
      : typeof option.value === 'string'
        ? option.value
        : ''
  if (label === '') return null
  return { label, description: typeof option.description === 'string' ? option.description : '' }
}

// questionItems reads the questions out of a question tool call's input. The
// opencode tool carries a `questions` array; a single question object (or a bare
// prompt) is tolerated as well. Unknown shapes yield no items and the caller
// falls back to the plain argument line.
export function questionItems(entry: ChatEntry): QuestionItem[] {
  let input = entry.input
  // Unwrap nested JSON strings if any (e.g. arguments serialized as string)
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input)
    } catch {
      // ignore
    }
  }
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input)
    } catch {
      // ignore
    }
  }

  if (!input || typeof input !== 'object' || Array.isArray(input)) return []
  const record = input as Record<string, unknown>
  const list = Array.isArray(record.questions)
    ? record.questions
    : record.question !== undefined || record.prompt !== undefined
      ? [record]
      : []
  const items: QuestionItem[] = []
  for (const raw of list) {
    if (typeof raw === 'string') {
      items.push({ header: '', question: raw, options: [], multiple: false })
      continue
    }
    if (!raw || typeof raw !== 'object') continue
    const question = raw as Record<string, unknown>
    const id = typeof question.id === 'string' ? question.id.trim() : undefined
    const text =
      typeof question.question === 'string'
        ? question.question
        : typeof question.prompt === 'string'
          ? question.prompt
          : typeof question.text === 'string'
            ? question.text
            : ''
    const options = Array.isArray(question.options)
      ? question.options
          .map(questionOption)
          .filter((option): option is QuestionOption => option !== null)
      : []
    const header =
      typeof question.header === 'string' && question.header.trim() !== ''
        ? question.header.trim()
        : typeof question.detail === 'string' && question.detail.trim() !== '' && text !== question.detail.trim()
          ? question.detail.trim()
          : ''
    const multiple =
      question.multiple === true ||
      question.multi_select === true ||
      question.multiSelect === true
    items.push({
      id,
      header,
      question: text,
      options,
      multiple,
    })
  }
  return items
}

// extractQuestionAnswers maps user answers to each question index for structured display.
export function extractQuestionAnswers(
  questions: QuestionItem[],
  result?: ChatEntry,
): Record<number, string> {
  const answers: Record<number, string> = {}
  if (!result || !result.text) return answers

  let raw = result.text.trim()
  raw = raw.replace(/^已回答[:：]\s*/, '')

  // 1. Try parsing as JSON (DeepSeek / standard form answers)
  try {
    let parsedJson: any = null
    if (raw.startsWith('{') || raw.startsWith('[')) {
      parsedJson = JSON.parse(raw)
    } else {
      const jsonStart = raw.indexOf('{') >= 0 ? raw.indexOf('{') : raw.indexOf('[')
      if (jsonStart >= 0) {
        parsedJson = JSON.parse(raw.slice(jsonStart))
      }
    }
    if (parsedJson) {
      const answerList = Array.isArray(parsedJson)
        ? parsedJson
        : Array.isArray(parsedJson.answers)
          ? parsedJson.answers
          : null

      if (answerList) {
        for (let i = 0; i < answerList.length; i++) {
          const item = answerList[i]
          if (item === null || item === undefined) continue

          let ansText = ''
          let id = ''

          if (typeof item === 'object') {
            id = (item.id || item.key || item.name || '').trim?.() ?? ''
            const selected = Array.isArray(item.selected)
              ? item.selected.filter(Boolean)
              : typeof item.selected === 'string' && item.selected.trim()
                ? [item.selected.trim()]
                : []
            const custom = typeof item.custom === 'string' && item.custom.trim() ? item.custom.trim() : ''
            const parts = [...selected]
            if (custom && !parts.includes(custom)) {
              parts.push(custom)
            }
            ansText = parts.join('、')
            if (!ansText && typeof item.answer === 'string') {
              ansText = item.answer
            } else if (!ansText && typeof item.value === 'string') {
              ansText = item.value
            } else if (!ansText && typeof item.text === 'string') {
              ansText = item.text
            }
          } else {
            ansText = String(item)
          }

          // Match by id or index
          let targetIdx = -1
          if (id) {
            targetIdx = questions.findIndex(
              (q) => q.id === id || (q.header && q.header === id) || (q.question && q.question === id),
            )
          }
          if (targetIdx === -1 && i < questions.length) {
            targetIdx = i
          }
          if (targetIdx >= 0) {
            answers[targetIdx] = ansText
          }
        }
        if (Object.keys(answers).length > 0) {
          return answers
        }
      } else if (typeof parsedJson === 'object' && parsedJson !== null) {
        // Simple key-value object: { "q1": "val1", ... }
        for (let i = 0; i < questions.length; i++) {
          const q = questions[i]
          const val =
            (q.id && parsedJson[q.id]) ||
            (q.header && parsedJson[q.header]) ||
            (q.question && parsedJson[q.question]) ||
            parsedJson[String(i)]
          if (val !== undefined && val !== null) {
            answers[i] = Array.isArray(val) ? val.join('、') : String(val)
          }
        }
        if (Object.keys(answers).length > 0) {
          return answers
        }
      }
    }
  } catch {
    // Ignore JSON parse errors and continue to text patterns
  }

  // 2. Try OpenCode "Question"="Answer" regex pattern
  // Example: User has answered your questions: "平时休息日您最喜欢怎么度过？"="不用继续了，测试..."
  const pairMatches = [...raw.matchAll(/"([^"]+)"\s*=\s*"([^"]*)"/g)]
  if (pairMatches.length > 0) {
    for (let i = 0; i < pairMatches.length; i++) {
      const qText = pairMatches[i][1]
      const aText = pairMatches[i][2]
      let targetIdx = questions.findIndex(
        (q) => q.question.includes(qText) || qText.includes(q.question) || (q.header && q.header === qText),
      )
      if (targetIdx === -1 && i < questions.length) {
        targetIdx = i
      }
      if (targetIdx >= 0) {
        answers[targetIdx] = aText
      }
    }
    if (Object.keys(answers).length > 0) {
      return answers
    }
  }

  // 3. If single question, assign full text
  if (questions.length === 1) {
    answers[0] = raw
    return answers
  }

  // 4. Fallback: if multiple lines, assign line i to question i
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean)
  if (lines.length === questions.length) {
    for (let i = 0; i < questions.length; i++) {
      answers[i] = lines[i]
    }
    return answers
  }

  return answers
}

export interface FormattedQuestionAnswer {
  index: number
  text: string
}

export function formatQuestionAnswersList(
  questions: QuestionItem[],
  result?: ChatEntry,
): FormattedQuestionAnswer[] {
  const map = extractQuestionAnswers(questions, result)
  const list: FormattedQuestionAnswer[] = []
  for (let i = 0; i < questions.length; i++) {
    if (map[i] !== undefined && map[i] !== null && String(map[i]).trim() !== '') {
      list.push({ index: i, text: String(map[i]).trim() })
    }
  }
  return list
}

export type ToolKind = 'question' | 'read' | 'edit' | 'bash' | 'search' | 'fetch' | 'tool'

export function toolKind(entry: ChatEntry): ToolKind {
  if (isQuestionCall(entry)) return 'question'
  if (entry.toolKind === 'read') return 'read'
  if (entry.toolKind === 'edit' || entry.toolKind === 'write') return 'edit'
  if (entry.toolKind === 'bash') return 'bash'
  if (entry.toolKind === 'search') return 'search'
  if (entry.toolKind === 'fetch') return 'fetch'
  if (entry.toolKind === 'question') return 'question'
  const name = (entry.name ?? entry.text ?? '').toLowerCase()
  if (name.includes('read')) return 'read'
  if (name.includes('edit') || name.includes('write')) return 'edit'
  if (
    name.includes('bash') ||
    name.includes('shell') ||
    name.includes('sh') ||
    name.includes('exec') ||
    name.includes('command')
  ) {
    return 'bash'
  }
  if (name.includes('grep') || name.includes('glob') || name.includes('search') || name.includes('find')) {
    return 'search'
  }
  if (name.includes('fetch') || name.includes('curl') || name.includes('http')) return 'fetch'
  return 'tool'
}

export function toolIcon(entry: ChatEntry): string {
  return toolKind(entry)
}

export function toolSummaryText(entry: ChatEntry, resultForCall?: ResultLookup): string {
  const res = resultForCall ? resultForCall(entry) : undefined
  if (res?.text) {
    return res.text
  }
  const name = toolName(entry).toLowerCase()
  const arg = toolArgument(entry)
  if (name.includes('read')) {
    return arg ? `读取 ${arg} 文件…` : '读取文件中…'
  }
  if (name.includes('write')) {
    return arg ? `写入 ${arg} 文件…` : '写入文件中…'
  }
  if (name.includes('edit')) {
    return arg ? `编辑 ${arg} 文件…` : '编辑文件中…'
  }
  if (
    name.includes('bash') ||
    name.includes('shell') ||
    name.includes('sh') ||
    name.includes('exec') ||
    name.includes('command')
  ) {
    return arg ? `执行 ${arg} 命令…` : '执行命令中…'
  }
  if (name.includes('grep') || name.includes('glob') || name.includes('search') || name.includes('find')) {
    return arg ? `检索 ${arg}…` : '检索中…'
  }
  if (name.includes('fetch') || name.includes('curl') || name.includes('http')) {
    return arg ? `访问 ${arg}…` : '网络请求中…'
  }
  return arg ? `${toolName(entry)}: ${arg}` : `${toolName(entry)} 执行中…`
}

export function flatExpandable(entry: ChatEntry): boolean {
  if (entry.kind === 'thinking') return true
  if (entry.kind !== 'tool_call') return false
  return isEditCall(entry) || isShellCall(entry) || isQuestionCall(entry)
}

// The name a subagent row shows: the task's description names the job better
// than the generic tool name does, so it wins when present.
export function subagentName(entry: ChatEntry): string {
  return toolArgument(entry) || toolName(entry)
}

// The file an edit acted on. pi uses {path|file_path|file} with
// edits[{oldText,newText}]; opencode uses {path,oldString,newString}.
// Preference order matches the backend normalizers.
export function editPathFor(entry: ChatEntry): string {
  const record = parseToolInputRecord(entry.input)
  if (record) {
    const matched = lookupInputString(
      record,
      ['path', 'file_path', 'filePath', 'target_file', 'targetFile', 'absolute_path', 'absolutePath', 'file'],
      true,
    )
    if (matched !== '') return matched
  }
  return toolArgument(entry)
}

export function editDiffFor(entry: ChatEntry, resultForCall: ResultLookup): ChatEntry['diff'] {
  return resultForCall(entry)?.diff
}

export interface RunningActionInfo {
  label: string
  code?: string
  fullCode?: string
  kind: 'thinking' | 'bash' | 'edit' | 'read' | 'search' | 'task' | 'tool'
}

/**
 * deriveRunningAction derives the human-readable action label and parameters
 * from the most recent activity entry in the message log. This replaces the static
 * "正在运行..." indicator with live feedback such as "正在执行..." or "执行 git status".
 */
export function deriveRunningAction(messages: ChatEntry[]): RunningActionInfo {
  if (!messages || messages.length === 0) {
    return { label: '正在执行...', kind: 'thinking' }
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const entry = messages[i]
    if (entry.kind === 'thinking') {
      return { label: '正在执行...', kind: 'thinking' }
    }
    if (entry.kind === 'tool_call') {
      if (isQuestionCall(entry)) {
        return { label: '等待回答...', kind: 'tool' }
      }
      const kind = toolKind(entry)
      if (kind === 'bash' || isShellCall(entry)) {
        const arg = toolArgument(entry).trim()
        const code = arg.length > 50 ? arg.slice(0, 48) + '…' : arg
        return {
          label: '执行',
          code: code || undefined,
          fullCode: arg || undefined,
          kind: 'bash',
        }
      }
      if (kind === 'edit' || isEditCall(entry)) {
        const path = (editPathFor(entry) || toolArgument(entry)).trim()
        const code = path.length > 50 ? path.slice(0, 48) + '…' : path
        return {
          label: '编辑',
          code: code || undefined,
          fullCode: path || undefined,
          kind: 'edit',
        }
      }
      if (kind === 'read') {
        const path = toolArgument(entry).trim()
        const code = path.length > 50 ? path.slice(0, 48) + '…' : path
        return {
          label: '读取',
          code: code || undefined,
          fullCode: path || undefined,
          kind: 'read',
        }
      }
      if (kind === 'search') {
        const query = toolArgument(entry).trim()
        const code = query.length > 50 ? query.slice(0, 48) + '…' : query
        return {
          label: '搜索',
          code: code || undefined,
          fullCode: query || undefined,
          kind: 'search',
        }
      }
      const tName = (entry.name ?? entry.text ?? '').toLowerCase()
      if (SUBAGENT_NAMES.has(entry.name ?? '') || SUBAGENT_NAMES.has(tName)) {
        const name = (subagentName(entry) || toolArgument(entry)).trim()
        const code = name.length > 50 ? name.slice(0, 48) + '…' : name
        return {
          label: '执行子任务',
          code: code || undefined,
          fullCode: name || undefined,
          kind: 'task',
        }
      }
      const name = toolName(entry)
      const arg = toolArgument(entry).trim()
      const code = arg ? (arg.length > 40 ? arg.slice(0, 38) + '…' : arg) : undefined
      return {
        label: `调用 ${name}`,
        code,
        fullCode: arg || undefined,
        kind: 'tool',
      }
    }
    if (entry.kind === 'tool_result') {
      // Do not prematurely reset to "thinking"; continue scanning backwards
      // so the preceding tool_call action remains visible instead of flashing away.
      continue
    }
    if (entry.kind === 'message') {
      if (entry.role === 'user') {
        break
      }
      // Assistant messages in the turn continue scanning backwards for the last tool_call or thinking.
      continue
    }
  }

  return { label: '正在执行...', kind: 'thinking' }
}

