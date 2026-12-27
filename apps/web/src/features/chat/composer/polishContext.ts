import type { AttachedPolishPrompt } from '../../../api/chats'
import type { AttachedPromptTag } from '../../../shared/types/composer'
import type { ChatEntry } from '../state/entry'

// buildAttachedPolishPrompts collects the full content of attached role/flow
// prompts so prompt polishing respects active constraints without summarizing.
export function buildAttachedPolishPrompts(
  rolePrompt?: AttachedPromptTag | null,
  flowPrompt?: AttachedPromptTag | null,
): AttachedPolishPrompt[] {
  const result: AttachedPolishPrompt[] = []
  if (rolePrompt?.content?.trim()) {
    result.push({
      kind: 'role',
      name: rolePrompt.name?.trim() || undefined,
      content: rolePrompt.content.trim(),
    })
  }
  if (flowPrompt?.content?.trim()) {
    result.push({
      kind: 'flow',
      name: flowPrompt.name?.trim() || undefined,
      content: flowPrompt.content.trim(),
    })
  }
  return result
}

const MAX_CODE_BLOCK_LINES = 10
const MAX_ASSISTANT_CHARS = 800
const HEAD_TAIL_CHARS = 400

// collapseLongCodeBlocks replaces fenced code blocks exceeding MAX_CODE_BLOCK_LINES
// lines with a compact placeholder so polish prompts stay focused on intent.
export function collapseLongCodeBlocks(text: string): string {
  return text.replace(/```[^\n]*\n([\s\S]*?)```/g, (full, body: string) => {
    const lines = body.split('\n')
    // A trailing newline before ``` creates one extra empty element.
    const lineCount = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length
    if (lineCount > MAX_CODE_BLOCK_LINES) {
      return '[已省略代码块]'
    }
    return full
  })
}

// trimAssistantReply collapses oversized code blocks and keeps only the head
// and tail when the remaining reply exceeds MAX_ASSISTANT_CHARS characters.
export function trimAssistantReply(raw: string): string {
  const collapsed = collapseLongCodeBlocks(raw.trim())
  const chars = Array.from(collapsed)
  if (chars.length <= MAX_ASSISTANT_CHARS) {
    return collapsed
  }
  const head = chars.slice(0, HEAD_TAIL_CHARS).join('').trimEnd()
  const tail = chars.slice(chars.length - HEAD_TAIL_CHARS).join('').trimStart()
  return `${head}\n...(已省略中间内容)...\n${tail}`
}

// buildPolishConversationContext extracts a compact summary of the active
// session (title, first user prompt, latest user prompt deduplicated, and
// trimmed latest assistant reply). Returns '' when no message history exists.
export function buildPolishConversationContext(
  title: string | undefined,
  entries: readonly ChatEntry[],
): string {
  const userMessages: string[] = []
  let lastAssistant = ''

  for (const entry of entries) {
    if (entry.kind !== 'message') continue
    const text = entry.text.trim()
    if (!text) continue
    if (entry.role === 'user') {
      userMessages.push(text)
    } else if (entry.role === 'assistant') {
      lastAssistant = text
    }
  }

  if (userMessages.length === 0 && !lastAssistant) {
    return ''
  }

  const parts: string[] = []
  const cleanTitle = title?.trim()
  if (cleanTitle) {
    parts.push(`会话名称：${cleanTitle}`)
  }
  if (userMessages.length > 0) {
    parts.push(`首轮用户输入：${userMessages[0]}`)
  }
  if (userMessages.length > 1) {
    parts.push(`最后一轮用户输入：${userMessages[userMessages.length - 1]}`)
  }
  if (lastAssistant) {
    parts.push(`最后一轮助手回复：${trimAssistantReply(lastAssistant)}`)
  }

  return parts.join('\n\n')
}
