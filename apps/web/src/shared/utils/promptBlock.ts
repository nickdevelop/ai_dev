// Role/Flow prompt blocks and referenced session blocks: the platform convention
// for assembling and rendering user messages with attached prompts and sessions.
//
// Assembled shape (when not starting with a slash command):
//
//	<Role name="name">
//	prompt body
//	</Role>
//	<Flow name="name">
//	prompt body
//	</Flow>
//	---
//	user input text
//	---
//	<referenced_session id="..." title="...">
//	...
//	</referenced_session>

export type PromptKind = 'role' | 'flow'

export interface PromptBlock {
  kind: PromptKind
  // Prompt display name, with attribute escaping undone.
  name: string
  // Prompt content between the tags.
  body: string
  // The user's own message after the block.
  rest: string
}

export interface ReferencedSessionBlock {
  id: string
  title: string
  body: string
  unavailable?: boolean
}

export interface ReferencedKnowledgeDocBlock {
  kb: string
  path: string
  title: string
}

export interface ParsedUserMessage {
  role: PromptBlock | null
  flow: PromptBlock | null
  sessions: ReferencedSessionBlock[]
  knowledgeDocs: ReferencedKnowledgeDocBlock[]
  rest: string
}

export interface PromptInputSpec {
  name: string
  type: PromptKind
  content: string
}

export interface AssembleComposerMessageOptions {
  role?: PromptInputSpec | null
  flow?: PromptInputSpec | null
  userText: string
  sessionContexts?: string[]
  knowledgeContexts?: string[]
}

const TAG_BY_KIND: Record<PromptKind, 'Role' | 'Flow'> = {
  role: 'Role',
  flow: 'Flow',
}

const KIND_BY_TAG: Record<string, PromptKind> = {
  Role: 'role',
  Flow: 'flow',
}

// The trailing \s* consumes the separator between the block and the user's
// message; only a leading block is recognised.
const PROMPT_BLOCK_RE = /^\s*<(Role|Flow)\s+name="([^"]*)"\s*>([\s\S]*?)<\/\1>\s*/
const PROMPT_NAME_BREAKS_RE = /[\r\n\t]/g

const REFERENCED_SESSION_SELF_CLOSING_RE =
  /<referenced_session\s+id="([^"]*)"\s+title="([^"]*)"(?:\s+unavailable="(true|false)")?\s*\/>/g
const REFERENCED_SESSION_BLOCK_RE =
  /<referenced_session\s+id="([^"]*)"\s+title="([^"]*)"(?:\s+unavailable="(true|false)")?\s*>([\s\S]*?)<\/referenced_session>/g
const KNOWLEDGE_DOC_SELF_CLOSING_RE =
  /<knowledge_doc\s+kb="([^"]*)"\s+path="([^"]*)"\s+title="([^"]*)"\s*\/>/g

function escapePromptName(name: string): string {
  return name
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(PROMPT_NAME_BREAKS_RE, ' ')
}

function decodePromptName(name: string): string {
  // Decode &amp; last so an escaped entity sequence survives round-tripping.
  return name
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function formatPromptTag(prompt: PromptInputSpec): string {
  const tag = TAG_BY_KIND[prompt.type] ?? 'Role'
  const body = prompt.content.trim()
  return `<${tag} name="${escapePromptName(prompt.name)}">\n${body}\n</${tag}>`
}

/**
 * Returns true when the raw user input starts with a slash command (`/...`).
 * In slash command mode, prompts and referenced sessions are NOT attached.
 */
export function isSlashCommandInput(text: string): boolean {
  return text.trimStart().startsWith('/')
}

export type ShellCommandMode = 'none' | 'context' | 'local'

export interface ShellCommandInput {
  mode: 'context' | 'local'
  command: string
}

/**
 * Parses leading `!` (included in LLM context) or `!!` (local only, excluded
 * from LLM context) shell command input from the composer text.
 */
export function parseShellCommandInput(text: string): ShellCommandInput | null {
  const trimmed = text.trimStart()
  if (trimmed.startsWith('!!')) {
    return { mode: 'local', command: trimmed.slice(2).trimStart() }
  }
  if (trimmed.startsWith('!')) {
    return { mode: 'context', command: trimmed.slice(1).trimStart() }
  }
  return null
}

/**
 * Builds the first user message for a session that selected a role or flow
 * prompt. The prompt block comes first; the user's own text follows after one
 * blank line. An empty user text leaves the block alone.
 */
export function buildPromptMessage(
  prompt: PromptInputSpec,
  userText: string,
): string {
  const block = formatPromptTag(prompt)
  const rest = userText.trim()
  return rest === '' ? block : `${block}\n\n${rest}`
}

export interface ReferencedKnowledgeDocItem {
  kbSlug: string
  kbName?: string
  path: string
  name: string
}

export function formatKnowledgeDocTag(doc: ReferencedKnowledgeDocItem): string {
  const safeKb = escapePromptName(doc.kbSlug)
  const safePath = escapePromptName(doc.path)
  const displayTitle = doc.kbName ? `${doc.kbName} / ${doc.name}` : doc.name
  const safeTitle = escapePromptName(displayTitle)
  return `<knowledge_doc kb="${safeKb}" path="${safePath}" title="${safeTitle}" />`
}

export function buildKnowledgeDocTags(docs: readonly ReferencedKnowledgeDocItem[]): string[] {
  const tags: string[] = []
  const seen = new Set<string>()
  for (const doc of docs) {
    if (!doc.kbSlug || !doc.path) continue
    const key = `${doc.kbSlug}:${doc.path}`
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(formatKnowledgeDocTag(doc))
  }
  return tags
}

/**
 * Assembles the final user message sent to an Agent:
 * - If userText starts with `/`, returns userText unchanged (raw pass-through).
 * - Otherwise puts <Role> and <Flow> first, followed by `---` and userText,
 *   followed by `---` and `<referenced_session>` / `<knowledge_doc>` context blocks at the end.
 */
export function assembleComposerMessage(options: AssembleComposerMessageOptions): string {
  const rawText = options.userText
  if (isSlashCommandInput(rawText)) {
    return rawText
  }

  const headBlocks: string[] = []
  if (options.role) {
    headBlocks.push(formatPromptTag({ ...options.role, type: 'role' }))
  }
  if (options.flow) {
    headBlocks.push(formatPromptTag({ ...options.flow, type: 'flow' }))
  }

  const trimmedUser = rawText.trim()
  const sessionContexts = (options.sessionContexts ?? []).map((s) => s.trim()).filter(Boolean)
  const knowledgeContexts = (options.knowledgeContexts ?? []).map((s) => s.trim()).filter(Boolean)
  const tailContexts = [...sessionContexts, ...knowledgeContexts]

  const sections: string[] = []
  if (headBlocks.length > 0) {
    sections.push(headBlocks.join('\n'))
  }
  if (trimmedUser !== '') {
    sections.push(trimmedUser)
  }

  let result = sections.join('\n\n')
  if (tailContexts.length > 0) {
    const tailSection = tailContexts.join('\n\n')
    result = result !== '' ? `${result}\n\n---\n\n${tailSection}` : tailSection
  }

  return result
}

/**
 * Parses a leading Role/Flow prompt block. Returns null for ordinary messages
 * or a malformed block so the caller can render the text unchanged.
 */
export function parsePromptMessage(text: string): PromptBlock | null {
  const match = PROMPT_BLOCK_RE.exec(text)
  if (!match) return null
  const kind = KIND_BY_TAG[match[1]]
  if (!kind) return null
  return {
    kind,
    name: decodePromptName(match[2]),
    body: match[3].trim(),
    rest: text.slice(match[0].length).trim(),
  }
}

/**
 * Parses leading <Role> / <Flow> blocks and trailing <referenced_session> blocks
 * from an assembled user message, returning clean metadata and remaining user text.
 */
export function parseUserMessageBlocks(text: string): ParsedUserMessage {
  let remaining = text
  let role: PromptBlock | null = null
  let flow: PromptBlock | null = null

  // Consume up to two leading prompt blocks (<Role> and/or <Flow>)
  for (let i = 0; i < 2; i += 1) {
    const match = PROMPT_BLOCK_RE.exec(remaining)
    if (!match) break
    const kind = KIND_BY_TAG[match[1]]
    if (!kind) break
    const block: PromptBlock = {
      kind,
      name: decodePromptName(match[2]),
      body: match[3].trim(),
      rest: '',
    }
    if (kind === 'role' && !role) {
      role = block
    } else if (kind === 'flow' && !flow) {
      flow = block
    } else {
      break
    }
    remaining = remaining.slice(match[0].length)
  }

  if (role || flow) {
    remaining = remaining.replace(/^\s*---\s*/, '')
  }

  const sessions: ReferencedSessionBlock[] = []

  // Extract <referenced_session ...>...</referenced_session> and self-closing variants
  remaining = remaining.replace(
    REFERENCED_SESSION_BLOCK_RE,
    (_full, id: string, title: string, unavailable: string | undefined, body: string) => {
      sessions.push({
        id: decodePromptName(id),
        title: decodePromptName(title),
        body: body.trim(),
        unavailable: unavailable === 'true',
      })
      return ''
    },
  )

  remaining = remaining.replace(
    REFERENCED_SESSION_SELF_CLOSING_RE,
    (_full, id: string, title: string, unavailable: string | undefined) => {
      sessions.push({
        id: decodePromptName(id),
        title: decodePromptName(title),
        body: '',
        unavailable: unavailable === 'true',
      })
      return ''
    },
  )

  const knowledgeDocs: ReferencedKnowledgeDocBlock[] = []
  remaining = remaining.replace(
    KNOWLEDGE_DOC_SELF_CLOSING_RE,
    (_full, kb: string, path: string, title: string) => {
      knowledgeDocs.push({
        kb: decodePromptName(kb),
        path: decodePromptName(path),
        title: decodePromptName(title),
      })
      return ''
    },
  )

  if (sessions.length > 0 || knowledgeDocs.length > 0) {
    // Strip trailing separator and optional legacy heading
    remaining = remaining.replace(/(?:\s*---\s*(?:\*\*引用会话上下文：\*\*)?\s*)+$/g, '')
  }

  return {
    role,
    flow,
    sessions,
    knowledgeDocs,
    rest: remaining.trim(),
  }
}

/** The session-view label for a parsed prompt block. */
export function promptBlockLabel(block: Pick<PromptBlock, 'kind' | 'name'>): string {
  return `${promptKindLabel(block.kind)} | ${block.name}`
}

/** The short type label used by prompt pickers. */
export function promptKindLabel(kind: PromptKind): string {
  return kind === 'role' ? '角色' : '流程'
}
