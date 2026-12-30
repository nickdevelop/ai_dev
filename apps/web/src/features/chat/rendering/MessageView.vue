<script setup lang="ts">
// Renders one session's message log. A user turn is a right-aligned bubble,
// agent replies are full-width markdown text, and agent activity (reasoning +
// tool calls) is grouped into collapsible step cards like the opencode desktop
// client: consecutive thinking/tool entries between two messages form one step
// group whose summary names the tools involved. Each tool call and its result
// is still one collapsed block inside the group. Tool activity shows only when
// the session's capabilities declare tool-call events. User turns, reasoning
// and tool output stay literal text; agent replies render as sanitized markdown
// (see ../markdown), so backend content cannot inject live markup. An agent
// reply is cut around its ```plantuml fences first (see ../markdown-segments).
// Subagent tool calls offer a popup dialog with the full input/output.

// The log can render split across the chat panel's two columns: display="messages"
// shows only user/agent message and error entries for the left column, while
// display="activity" shows only the thinking/tool entries for the right activity
// pane. The activity pane renders a flat list — no step grouping — where
// thinking, edit, shell and question cards fold (and start expanded) while every
// other tool call is a single summary line, and a subagent call is a named row
// with a button that opens its detail. A card body that carries a tool's output
// (a shell log, an edit diff) shows its first 15 rows with a centered ▼ that
// expands the rest, so a long output never dominates the pane. display="all"
// (the default) keeps the legacy interleaved log.
import { computed, reactive, ref } from 'vue'
import { copyToClipboard } from '../../../shared/clipboard'
import { formatMessageTime } from '../../../shared/format'
import { renderMarkdown } from '../../../shared/markdown'
import { handleCodeCopyClick } from '../../../shared/markdown-code-copy'
import { splitDiagramBlocks } from '../../../shared/markdown-segments'
import { imageSource } from '../../../shared/imageSource'
import PlantumlBlock from '../../../shared/components/diagrams/PlantumlBlock.vue'
import MermaidBlock from '../../../shared/components/diagrams/MermaidBlock.vue'
import FoldableUserText from './FoldableUserText.vue'
import SessionActivityLog from './SessionActivityLog.vue'
import EditToolBlock from './EditToolBlock.vue'
import ToolOutput from './ToolOutput.vue'
import TurnChangesCard from './TurnChangesCard.vue'
import ShellCommandCard from './ShellCommandCard.vue'
import ImagePreviewModal from './ImagePreviewModal.vue'
import RunningIndicator from '../../../shared/components/RunningIndicator.vue'
import {
  parseUserMessageBlocks,
  promptBlockLabel,
  type ParsedUserMessage,
} from '../../../shared/utils/promptBlock'
import type { Capabilities, TurnChangeSet, TurnProgress } from '../../../api/sessions'
import type { ImageAttachment } from '../../../api/messageTypes'
import type { ChatEntry } from '../state/entry'
import type { StreamStatus } from '../../../stores/sessions'
import * as log from './logModel'

const props = defineProps<{
  messages: ChatEntry[]
  capabilities?: Capabilities | null
  streamStatus?: StreamStatus
  display?: 'all' | 'messages' | 'activity' | 'chat'
  running?: boolean
  turnProgress?: TurnProgress | null
  turnChanges?: TurnChangeSet[]
  // Pure-chat message actions. Agent session panels leave these off.
  canEditUserMessages?: boolean
  canRegenerateEntryId?: string | null
  logLabel?: string
}>()

const emit = defineEmits<{
  edit: [entry: ChatEntry]
  regenerate: [entry: ChatEntry]
  'open-file': [filePath: string]
  'review-turn': [turnId: string, filePath?: string]
}>()

function handleFoldableOpenFile(filePath: string, line?: number) {
  const target = line ? `${filePath}#L${line}` : filePath
  emit('open-file', target)
}

function handleMarkdownContentClick(event: MouseEvent) {
  handleCodeCopyClick(event)

  const target = event.target as HTMLElement | null
  const link = target?.closest('a')
  if (!link) return

  const href = link.getAttribute('href')
  if (!href) return

  if (/^(?:https?:\/\/|mailto:|tel:)/i.test(href)) {
    if (!link.getAttribute('target')) {
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
    }
    return
  }

  // Intercept local or workspace file links to open directly in the file panel
  event.preventDefault()
  event.stopPropagation()
  emit('open-file', href)
}

// The whole render model — call/result joins, step groups, subagent facts and
// question payloads are derived by ./logModel; this component only owns the
// display mode, the manually-opened state and the flat-activity fold state.
const model = computed(() => log.buildLogModel(props.messages))
const resultForCall = (entry: ChatEntry) => model.value.resultForCall(entry)
// A call with no result reads "running" only while its turn is alive; after the
// turn ended nothing can answer it, so it reads as unfinished instead of
// spinning forever.
const pendingToolLabel = () => log.pendingToolLabel(props.running === true)

// A user message may open with a Role/Flow prompt block. Parsing is done once
// per entry so the template can ask for the block without re-parsing the full
// message on every expression.
const parsedUserMessages = computed(() => {
  const map = new Map<string, ParsedUserMessage>()
  for (const entry of props.messages) {
    if (entry.kind !== 'message' || entry.role !== 'user') continue
    const parsed = parseUserMessageBlocks(entry.text)
    if (parsed.role || parsed.flow || parsed.sessions.length > 0 || parsed.knowledgeDocs.length > 0) {
      map.set(entry.id, parsed)
    }
  }
  return map
})
const parsedUserMessageFor = (entry: ChatEntry): ParsedUserMessage | null =>
  parsedUserMessages.value.get(entry.id) ?? null

// Template-facing helpers: same names the template already uses, each backed
// by the pure model. The lookup-carrying ones (subagent facts, step summary,
// edit diffs) get the model's result lookup.
const toolName = (entry: ChatEntry) => log.toolName(entry)
const toolArgument = (entry: ChatEntry) => log.toolArgument(entry)
const prettyInput = (entry: ChatEntry) => log.prettyInput(entry)
function toolEventsVisible(): boolean {
  return log.toolEventsVisible(props.capabilities)
}
const modelLabel = (m: NonNullable<ChatEntry['model']>) => log.modelLabel(m)
const stepSummary = (entries: ChatEntry[]) => log.stepSummary(entries, resultForCall, props.running === true)
const stepCategoryCounts = (entries: ChatEntry[]) => log.stepCategoryCounts(entries)
const formatThinkingLabel = (durationMs?: number) => log.formatThinkingLabel(durationMs)
const formatToolStepPrefix = (entry: ChatEntry) => log.formatToolStepPrefix(entry)
const formatToolStepTarget = (entry: ChatEntry) => log.formatToolStepTarget(entry)
const stepPendingSuffix = (entries: ChatEntry[]) => {
  const pending = entries.some((entry) => entry.kind === 'tool_call' && !resultForCall(entry))
  return pending ? (props.running === true ? ' · 运行中' : ' · 未完成') : ''
}
const isSingleThinkingBlock = (entries: ChatEntry[]) =>
  entries.length === 1 && entries[0].kind === 'thinking'
const isSubagentCall = (entry: ChatEntry) => log.isSubagentCall(entry, resultForCall)
const subagentSessionId = (entry: ChatEntry) => log.subagentSessionId(entry, resultForCall)
const subagentName = (entry: ChatEntry) => log.subagentName(entry)
const editPathFor = (entry: ChatEntry) => log.editPathFor(entry)
const editDiffFor = (entry: ChatEntry) => log.editDiffFor(entry, resultForCall)
const toolIcon = (entry: ChatEntry) => log.toolIcon(entry)
const toolSummaryText = (entry: ChatEntry) => log.toolSummaryText(entry, resultForCall)
const isEditCall = log.isEditCall
const isShellCall = log.isShellCall
const isQuestionCall = log.isQuestionCall
const questionItems = log.questionItems
const questionAnswersFor = (entry: ChatEntry) => {
  const items = log.questionItems(entry)
  return log.extractQuestionAnswers(items, resultForCall(entry))
}
const questionAnswersList = (entry: ChatEntry) => {
  const items = log.questionItems(entry)
  return log.formatQuestionAnswersList(items, resultForCall(entry))
}
const rawQuestionAnswerText = (entry: ChatEntry) => {
  const res = resultForCall(entry)
  if (!res || !res.text) return ''
  return res.text.replace(/^已回答[:：]\s*/, '').trim() || res.text
}

const parseQuestionErrorText = (raw?: string): string => {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return ''
  try {
    const parsed = JSON.parse(trimmed) as { error?: unknown }
    if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim()
    }
  } catch {
    // Ignore non-JSON output
  }
  return ''
}

const isQuestionResultError = (entry: ChatEntry): boolean => {
  const res = resultForCall(entry)
  if (!res) return false
  if (res.isError) return true
  return parseQuestionErrorText(res.text) !== ''
}

const questionResultErrorText = (entry: ChatEntry): string => {
  const res = resultForCall(entry)
  if (!res) return ''
  return parseQuestionErrorText(res.text) || res.text.trim() || '提问未能展示给用户'
}

const displayMode = computed(() => props.display ?? 'all')
const runningAction = computed(() => log.deriveRunningAction(props.messages))
// Manually opened blocks stay open while the turn streams. A native <details>
// loses its `open` state whenever Vue re-creates the element, and a step group
// is re-created whenever an activity entry is appended to it, so the view owns
// the state instead: a step group and each inner thinking/tool block remember
// whether the user opened them, keyed by the group id / entry id. Without this,
// expanding a running step collapses it again on the next tool call.
const openSteps = reactive(new Set<string>())
const openItems = reactive(new Set<string>())

function onStepToggle(id: string, event: Event) {
  if ((event.target as HTMLDetailsElement).open) openSteps.add(id)
  else openSteps.delete(id)
}

function onItemToggle(id: string, event: Event) {
  if ((event.target as HTMLDetailsElement).open) openItems.add(id)
  else openItems.delete(id)
}

// Tool entries are gated on the capability, exactly like the live controls: a
// backend that does not report tool events must not show tool activity. A
// message or error entry always renders.
function toolEventsVisibleFor(entry: ChatEntry): boolean {
  if (entry.kind === 'message' || entry.kind === 'error') return true
  return toolEventsVisible()
}

function settled(entry: ChatEntry): boolean {
  return log.settled(entry, props.streamStatus)
}

const visibleEntries = computed(() => model.value.visibleEntries)
const renderBlocks = computed<log.RenderBlock[]>(() => log.groupEntryBlocks(visibleEntries.value))
const displayedBlocks = computed<log.RenderBlock[]>(() =>
  log.blocksForDisplay(renderBlocks.value, displayMode.value),
)

// Map each non-empty TurnChangeSet to the index of the last displayed block belonging to that turn.
const turnChangesAfterBlockIdx = computed(() => {
  const result = new Map<number, TurnChangeSet[]>()
  const changesList = (props.turnChanges ?? []).filter(
    (c) => Array.isArray(c.files) && c.files.length > 0 && c.status !== 'running',
  )
  if (changesList.length === 0 || displayedBlocks.value.length === 0) return result

  const blocks = displayedBlocks.value
  const blockTurnId = (b: log.RenderBlock): string => {
    if (b.kind === 'entry') return b.entry.turnId ?? ''
    for (let i = b.entries.length - 1; i >= 0; i -= 1) {
      if (b.entries[i].turnId) return b.entries[i].turnId!
    }
    return ''
  }
  const blockMaxSeq = (b: log.RenderBlock): number => {
    if (b.kind === 'entry') return b.entry.sequence ?? -1
    let max = -1
    for (const e of b.entries) {
      if (typeof e.sequence === 'number' && e.sequence > max) max = e.sequence
    }
    return max
  }

  const isUserMessageBlock = (b: log.RenderBlock): boolean =>
    b.kind === 'entry' && b.entry.kind === 'message' && b.entry.role === 'user'

  const sorted = [...changesList].sort((a, b) => (a.userEventSeq ?? 0) - (b.userEventSeq ?? 0))
  for (let ci = 0; ci < sorted.length; ci += 1) {
    const change = sorted[ci]
    const isLatestTurn = ci === sorted.length - 1
    let anchor = -1
    // 1. Prefer exact turnId match
    for (let bi = blocks.length - 1; bi >= 0; bi -= 1) {
      if (blockTurnId(blocks[bi]) === change.turnId) {
        anchor = bi
        break
      }
    }
    // 2. Fallback: match by userEventSeq range [this.userEventSeq, next.userEventSeq)
    //    without crossing into a subsequent turn's user message.
    if (anchor === -1 && typeof change.userEventSeq === 'number' && change.userEventSeq > 0) {
      const nextSeq = ci + 1 < sorted.length ? (sorted[ci + 1].userEventSeq ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER
      let limitIdx = blocks.length
      for (let bi = 0; bi < blocks.length; bi += 1) {
        const seq = blockMaxSeq(blocks[bi])
        if (isUserMessageBlock(blocks[bi]) && seq > change.userEventSeq && blockTurnId(blocks[bi]) !== change.turnId) {
          limitIdx = bi
          break
        }
      }
      for (let bi = limitIdx - 1; bi >= 0; bi -= 1) {
        const seq = blockMaxSeq(blocks[bi])
        if (seq >= change.userEventSeq && seq < nextSeq) {
          anchor = bi
          break
        }
      }
    }
    // Wait until the active turn fully finishes rendering before attaching its own card.
    // Do NOT hide a completed previous turn just because a newer user turn is now running.
    if (props.running && isLatestTurn) {
      const hasLaterUserMessage = anchor >= 0 && blocks.slice(anchor + 1).some(isUserMessageBlock)
      if (!hasLaterUserMessage) continue
    }
    if (anchor === -1) {
      anchor = blocks.length - 1
    }
    const existing = result.get(anchor) ?? []
    existing.push(change)
    result.set(anchor, existing)
  }
  return result
})

const previewImage = ref<ImageAttachment | null>(null)
const showPreviewModal = ref(false)

function openImagePreview(img: ImageAttachment) {
  previewImage.value = img
  showPreviewModal.value = true
}

function closeImagePreview() {
  showPreviewModal.value = false
  previewImage.value = null
}
// The subagent popup keeps the whole entry so the dialog can show the call and
// its result side by side.
const subagentModal = ref<ChatEntry | null>(null)

function openSubagent(entry: ChatEntry) {
  subagentModal.value = entry
}

function closeSubagent() {
  subagentModal.value = null
}

const copiedEntryId = ref<string | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null

async function editMessage(entry: ChatEntry) {
  emit('edit', entry)
}

function regenerateMessage(entry: ChatEntry) {
  emit('regenerate', entry)
}

async function copyMessage(entry: ChatEntry) {
  if (!entry.text) return
  const ok = await copyToClipboard(entry.text)
  if (!ok) return
  copiedEntryId.value = entry.id
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    if (copiedEntryId.value === entry.id) {
      copiedEntryId.value = null
    }
  }, 1500)
}

</script>

<template>
  <div class="message-view">
    <SessionActivityLog
      v-if="displayMode === 'activity'"
      :messages="props.messages"
      :capabilities="props.capabilities"
      :running="props.running"
    />

    <template v-else>
      <p
        v-if="displayMode !== 'chat' && (props.streamStatus === 'reconnecting' || props.streamStatus === 'error')"
        class="stream-status"
        role="status"
        aria-live="polite"
      >
        <template v-if="props.streamStatus === 'reconnecting'">事件流已断开，如未自行恢复可重新连接。</template>
        <template v-else>事件流已断开，无法接收新消息。</template>
      </p>

      <ol
        class="entries"
        role="log"
        aria-live="polite"
        :aria-label="props.logLabel ?? '会话消息'"
      >
      <li v-for="(block, blockIdx) in displayedBlocks" :key="block.kind === 'entry' ? block.entry.id : block.id" class="chat-entry" :class="block.kind === 'step' ? 'kind-step' : `kind-${block.entry.kind}`">
        <div
          v-if="blockIdx > 0 && block.kind === 'entry' && block.entry.kind === 'message' && block.entry.role === 'user'"
          class="turn-divider"
          data-test="turn-divider"
          aria-hidden="true"
        >
          <span class="turn-divider-mark"></span>
        </div>
        <template v-if="block.kind === 'entry'">
          <template v-if="block.entry.kind === 'message'">
            <div class="bubble" :class="block.entry.role === 'user' ? 'bubble-user' : 'bubble-agent'" data-test="bubble">
              <template v-if="block.entry.role === 'user'">
                <div v-if="block.entry.images && block.entry.images.length > 0" class="message-images-grid" data-test="message-images">
                  <div
                    v-for="img in block.entry.images"
                    :key="img.id"
                    class="message-image-item"
                    :title="img.name"
                    @click="openImagePreview(img)"
                  >
                    <img
                      v-if="imageSource(img)"
                      :src="imageSource(img)"
                      :alt="img.name"
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                </div>
                <template v-if="parsedUserMessageFor(block.entry)">
                  <div class="user-attachment-blocks" data-test="user-attachment-blocks">
                    <details
                      v-for="pBlock in [parsedUserMessageFor(block.entry)!.role, parsedUserMessageFor(block.entry)!.flow].filter(Boolean)"
                      :key="`${pBlock!.kind}:${pBlock!.name}`"
                      class="prompt-block"
                      data-test="prompt-block"
                    >
                      <summary
                        class="prompt-block-head"
                        data-test="prompt-block-head"
                        title="点击展开或收起提示词"
                      >
                        <span class="prompt-block-icon" aria-hidden="true">
                          <svg
                            v-if="pBlock!.kind === 'role'"
                            class="glyph-svg"
                            viewBox="0 0 16 16"
                            width="13"
                            height="13"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                          >
                            <circle cx="8" cy="5" r="2.5" />
                            <path d="M3 13c0-2.2 2.2-4 5-4s5 1.8 5 4" />
                          </svg>
                          <svg
                            v-else
                            class="glyph-svg"
                            viewBox="0 0 16 16"
                            width="13"
                            height="13"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                          >
                            <rect x="2.5" y="2.5" width="4" height="4" rx="1" />
                            <rect x="9.5" y="9.5" width="4" height="4" rx="1" />
                            <path d="M6.5 4.5h4a2 2 0 0 1 2 2v3" />
                          </svg>
                        </span>
                        <span class="prompt-block-label" data-test="prompt-block-label">
                          {{ promptBlockLabel(pBlock!) }}
                        </span>
                      </summary>
                      <pre class="prompt-block-body" data-test="prompt-block-body">{{ pBlock!.body }}</pre>
                    </details>
                    <template
                      v-for="sBlock in parsedUserMessageFor(block.entry)!.sessions"
                      :key="sBlock.id"
                    >
                      <details
                        v-if="sBlock.body || sBlock.unavailable"
                        class="prompt-block session-ref-block"
                        data-test="session-ref-block"
                      >
                        <summary
                          class="prompt-block-head"
                          data-test="session-ref-head"
                          title="点击展开或收起引用会话"
                        >
                          <span class="prompt-block-icon" aria-hidden="true">
                            <svg
                              class="glyph-svg"
                              viewBox="0 0 16 16"
                              width="13"
                              height="13"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.8"
                            >
                              <path d="M2 4h12v7H5l-3 3V4z" />
                            </svg>
                          </span>
                          <span class="prompt-block-label" data-test="session-ref-label">
                            会话 | {{ sBlock.title }}
                          </span>
                        </summary>
                        <pre class="prompt-block-body" data-test="session-ref-body">{{ sBlock.body || '引用会话不可用' }}</pre>
                      </details>
                      <div
                        v-else
                        class="prompt-block session-ref-block"
                        data-test="session-ref-block"
                      >
                        <div class="prompt-block-head" data-test="session-ref-head">
                          <span class="prompt-block-icon" aria-hidden="true">
                            <svg
                              class="glyph-svg"
                              viewBox="0 0 16 16"
                              width="13"
                              height="13"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.8"
                            >
                              <path d="M2 4h12v7H5l-3 3V4z" />
                            </svg>
                          </span>
                          <span class="prompt-block-label" data-test="session-ref-label">
                            会话 | {{ sBlock.title }}
                          </span>
                        </div>
                      </div>
                    </template>
                    <div
                      v-for="kBlock in parsedUserMessageFor(block.entry)!.knowledgeDocs"
                      :key="`${kBlock.kb}:${kBlock.path}`"
                      class="prompt-block session-ref-block"
                      data-test="knowledge-ref-block"
                    >
                      <div class="prompt-block-head" data-test="knowledge-ref-head">
                        <span class="prompt-block-icon" aria-hidden="true">
                          <svg
                            class="glyph-svg"
                            viewBox="0 0 16 16"
                            width="13"
                            height="13"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.6"
                          >
                            <path d="M3 2.5h4.5a1.5 1.5 0 0 1 1.5 1.5v9.5a1.5 1.5 0 0 0-1.5-1.5H3V2.5z" />
                            <path d="M13 2.5H8.5A1.5 1.5 0 0 0 7 4v9.5a1.5 1.5 0 0 1 1.5-1.5H13V2.5z" />
                          </svg>
                        </span>
                        <span class="prompt-block-label" data-test="knowledge-ref-label">
                          知识库 | {{ kBlock.title }}
                        </span>
                      </div>
                    </div>
                  </div>
                  <FoldableUserText
                    v-if="parsedUserMessageFor(block.entry)!.rest"
                    :text="parsedUserMessageFor(block.entry)!.rest"
                    data-test="prompt-block-rest"
                    @open-file="handleFoldableOpenFile"
                  />
                </template>
                <FoldableUserText
                  v-else-if="block.entry.text"
                  :text="block.entry.text"
                  @open-file="handleFoldableOpenFile"
                />
              </template>
              <div v-else class="message-text markdown-body" @click="handleMarkdownContentClick">
                <template v-for="(segment, index) in splitDiagramBlocks(block.entry.text)" :key="`${block.entry.id}:${index}`">
                  <div
                    v-if="segment.kind === 'markdown'"
                    class="markdown-seg"
                    v-html="renderMarkdown(segment.text)"
                  ></div>
                  <PlantumlBlock
                    v-else-if="segment.kind === 'plantuml'"
                    :source="segment.text"
                    :ready="segment.closed"
                    :finished="settled(block.entry)"
                  />
                  <MermaidBlock
                    v-else-if="segment.kind === 'mermaid'"
                    :source="segment.text"
                    :ready="segment.closed"
                    :finished="settled(block.entry)"
                  />
                </template>
              </div>
              <span v-if="block.entry.streaming" class="streaming-cursor" data-test="streaming" aria-hidden="true">…</span>
              <div
                v-if="block.entry.role !== 'user'"
                class="message-meta"
                data-test="message-meta"
              >
                <span
                  v-if="block.entry.model"
                  class="message-model"
                  data-test="message-model"
                >{{ modelLabel(block.entry.model) }}</span>
                <span
                  v-if="block.entry.timestamp"
                  class="message-time"
                  data-test="message-time"
                >{{ formatMessageTime(block.entry.timestamp) }}</span>
                <button
                  v-if="props.canRegenerateEntryId && block.entry.id === props.canRegenerateEntryId && !block.entry.streaming"
                  type="button"
                  class="message-action-btn"
                  data-test="message-regenerate-btn"
                  title="重新生成这条回复"
                  @click="regenerateMessage(block.entry)"
                >
                  重新生成
                </button>
                <button
                  type="button"
                  class="message-copy-btn"
                  :class="{ 'is-copied': copiedEntryId === block.entry.id }"
                  data-test="message-copy-btn"
                  :title="copiedEntryId === block.entry.id ? '已复制' : '复制本条消息'"
                  :aria-label="copiedEntryId === block.entry.id ? '已复制' : '复制本条消息'"
                  @click="copyMessage(block.entry)"
                >
                  <svg
                    v-if="copiedEntryId === block.entry.id"
                    class="copy-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="20 6 9 17 4 12"></polyline>
                  </svg>
                  <svg
                    v-else
                    class="copy-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                  </svg>
                </button>
              </div>
            </div>
            <div
              v-if="block.entry.role === 'user' && (block.entry.timestamp || block.entry.text)"
              class="user-message-meta"
              data-test="user-message-meta"
            >
              <span
                v-if="block.entry.timestamp"
                class="user-message-time"
                data-test="user-message-time"
              >{{ formatMessageTime(block.entry.timestamp) }}</span>
              <button
                v-if="props.canEditUserMessages && !block.entry.streaming"
                type="button"
                class="message-action-btn user-edit-btn"
                data-test="message-edit-btn"
                title="编辑这条消息并重新发送"
                @click="editMessage(block.entry)"
              >
                编辑
              </button>
              <button
                v-if="block.entry.text"
                type="button"
                class="message-copy-btn user-copy-btn"
                :class="{ 'is-copied': copiedEntryId === block.entry.id }"
                data-test="message-copy-btn"
                :title="copiedEntryId === block.entry.id ? '已复制' : '复制本条消息'"
                :aria-label="copiedEntryId === block.entry.id ? '已复制' : '复制本条消息'"
                @click="copyMessage(block.entry)"
              >
                <svg
                  v-if="copiedEntryId === block.entry.id"
                  class="copy-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
                <svg
                  v-else
                  class="copy-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              </button>
            </div>
          </template>

          <template v-else-if="block.entry.kind === 'error'">
            <p class="agent-error" data-test="agent-error">{{ block.entry.text }}</p>
          </template>

          <template v-else-if="block.entry.kind === 'bash_execution'">
            <ShellCommandCard :entry="block.entry" />
          </template>

          <template v-else-if="block.entry.kind === 'notice'">
            <div class="system-notice-row" data-test="system-notice">
              <span class="notice-line"></span>
              <span class="notice-pill">
                <span class="notice-icon" aria-hidden="true">
                  <svg class="glyph-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8">
                    <polyline points="10 3 14 3 14 7" />
                    <line x1="14" y1="3" x2="8" y2="9" />
                    <path d="M2 13l4-4" />
                  </svg>
                </span>
                <span class="notice-text">{{ block.entry.text }}</span>
              </span>
              <span class="notice-line"></span>
            </div>
          </template>

          <!-- 交互问答工具卡片：在主对话界面直接展示提问内容、选项及用户回答（在所有问题输出完成后，在后面输出答案） -->
          <template v-else-if="block.entry.kind === 'tool_call' && isQuestionCall(block.entry)">
            <div class="question-dialog-card" data-test="question-dialog-card">
              <div class="question-dialog-head">
                <span class="question-icon" aria-hidden="true">
                  <svg class="glyph-svg" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8">
                    <circle cx="8" cy="8" r="6.5" />
                    <path d="M6 6a2 2 0 1 1 3 1.73c-.5.3-.8.7-.8 1.27v.5" />
                    <circle cx="8" cy="11.5" r="0.5" fill="currentColor" />
                  </svg>
                </span>
                <span class="question-dialog-title">
                  {{ questionItems(block.entry)[0]?.header || 'Agent 提问' }}
                </span>
                <span v-if="questionItems(block.entry).length > 1" class="question-count-badge">
                  共 {{ questionItems(block.entry).length }} 题
                </span>
              </div>
              <div class="question-dialog-body">
                <!-- 1. 题目及选项列表 -->
                <div
                  v-for="(item, idx) in questionItems(block.entry)"
                  :key="idx"
                  class="question-item-block"
                  data-test="question-item"
                >
                  <div class="question-item-title-row">
                    <span v-if="questionItems(block.entry).length > 1" class="question-index">{{ idx + 1 }}.</span>
                    <span v-if="item.header && item.header !== questionItems(block.entry)[0]?.header" class="question-item-header">[{{ item.header }}]</span>
                    <span class="question-main-text" data-test="question-text">{{ item.question || item.header || '请选择或回答' }}</span>
                    <span v-if="item.multiple" class="question-opt-multiple">可多选</span>
                  </div>

                  <ul v-if="item.options.length > 0" class="question-options-list">
                    <li v-for="(opt, optIdx) in item.options" :key="optIdx" class="question-opt-item">
                      <span class="opt-bullet">•</span>
                      <span class="opt-label">{{ opt.label }}</span>
                      <span v-if="opt.description" class="opt-desc">（{{ opt.description }}）</span>
                    </li>
                  </ul>
                </div>

                <!-- 2. 所有问题输出完成后，在后面输出答案区域（或错误/跳过提示） -->
                <div
                  v-if="resultForCall(block.entry) && isQuestionResultError(block.entry)"
                  class="question-answer-section is-error"
                  data-test="question-error-section"
                >
                  <div class="question-answer-header">
                    <span class="answer-badge is-error">
                      <svg class="glyph-svg inline-block mr-1" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="4" y1="4" x2="12" y2="12" />
                        <line x1="12" y1="4" x2="4" y2="12" />
                      </svg>未回答：
                    </span>
                  </div>
                  <div class="question-answer-line fallback-answer" data-test="question-answer">
                    <span class="answer-text">{{ questionResultErrorText(block.entry) }}</span>
                  </div>
                </div>

                <div
                  v-else-if="resultForCall(block.entry)"
                  class="question-answer-section"
                  data-test="question-answer-section"
                >
                  <div class="question-answer-header">
                    <span class="answer-badge">
                      <svg class="glyph-svg inline-block mr-1" viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2">
                        <polyline points="3 8 6 11 13 4" />
                      </svg>回答：
                    </span>
                  </div>

                  <!-- 结构化解析出来的答案：每行填写一个答案，多题时用 1 2 3 代表题目 -->
                  <div v-if="questionAnswersList(block.entry).length > 0" class="question-answer-list">
                    <div
                      v-for="ans in questionAnswersList(block.entry)"
                      :key="ans.index"
                      class="question-answer-line"
                      data-test="question-answer"
                    >
                      <span v-if="questionItems(block.entry).length > 1" class="answer-num">{{ ans.index + 1 }}.</span>
                      <span class="answer-text">{{ ans.text }}</span>
                    </div>
                  </div>

                  <!-- 兜底：若未能匹配结构化答案，则展示原始回答文本 -->
                  <div
                    v-else
                    class="question-answer-line fallback-answer"
                    data-test="question-answer"
                  >
                    <span class="answer-text">{{ rawQuestionAnswerText(block.entry) }}</span>
                  </div>
                </div>

                <!-- 未回答时显示统一等待行 -->
                <div
                  v-else
                  class="question-waiting-row"
                  data-test="question-waiting"
                >
                  <span class="waiting-icon">
                    <svg class="glyph-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8">
                      <circle cx="8" cy="8" r="6.5" />
                      <polyline points="8 4 8 8 11 10" />
                    </svg>
                  </span>
                  <span class="waiting-text">等待回答…</span>
                </div>
              </div>
            </div>
          </template>

          <template v-else>
            <!-- Activity entries always render inside step groups; this fallback
                 only covers backends without tool events. -->
          </template>
        </template>

        <template v-else>
          <details
            v-if="displayMode !== 'chat' && isSingleThinkingBlock(block.entries)"
            class="thinking single-thinking"
            data-test="thinking"
            :open="openItems.has(block.entries[0].id)"
            @toggle="onItemToggle(block.entries[0].id, $event)"
          >
            <summary>
              <span class="thinking-title">{{ formatThinkingLabel(block.entries[0].durationMs) }}</span>
              <span v-if="block.entries[0].text" class="step-caret" aria-hidden="true">▾</span>
            </summary>
            <p class="thinking-text">{{ block.entries[0].text }}</p>
          </details>
          <details
            v-else
            class="step-group"
            data-test="step-group"
            :open="openSteps.has(block.id)"
            @toggle="onStepToggle(block.id, $event)"
          >
            <summary class="step-summary">
              <span v-if="displayMode === 'chat'" class="step-title">思考过程</span>
              <span v-else-if="stepCategoryCounts(block.entries).length > 0" class="step-title">
                使用了
                <template v-for="(item, idx) in stepCategoryCounts(block.entries)" :key="item.label">
                  <template v-if="idx > 0">、</template>{{ item.count }} 个 <strong class="step-category">{{ item.label }}</strong>
                </template>
                <span v-if="stepPendingSuffix(block.entries)" class="step-pending">{{ stepPendingSuffix(block.entries) }}</span>
              </span>
              <span v-else class="step-title">{{ stepSummary(block.entries) }}</span>
              <span class="step-caret" aria-hidden="true">▾</span>
            </summary>
            <div class="step-body">
              <template v-if="displayMode === 'chat'">
                <div
                  v-for="entry in block.entries.filter((item) => item.kind === 'thinking')"
                  :key="entry.id"
                  class="chat-thinking"
                  data-test="thinking"
                >
                  <p class="thinking-text">{{ entry.text }}</p>
                </div>
              </template>
              <template v-else v-for="entry in block.entries" :key="entry.id">
                <details
                  v-if="entry.kind === 'thinking'"
                  class="thinking"
                  data-test="thinking"
                  :open="openItems.has(entry.id)"
                  @toggle="onItemToggle(entry.id, $event)"
                >
                  <summary>
                    <span class="thinking-title">{{ formatThinkingLabel(entry.durationMs) }}</span>
                    <span v-if="entry.text" class="step-caret" aria-hidden="true">▾</span>
                  </summary>
                  <p class="thinking-text">{{ entry.text }}</p>
                </details>

                <details
                  v-else-if="entry.kind === 'tool_call' && toolEventsVisible()"
                  class="tool"
                  data-test="tool-call"
                  :open="openItems.has(entry.id)"
                  @toggle="onItemToggle(entry.id, $event)"
                >
                  <summary>
                    <span class="tool-name">{{ formatToolStepPrefix(entry) }}</span>
                    <span v-if="formatToolStepTarget(entry)" class="tool-arg">{{ formatToolStepTarget(entry) }}</span>
                    <span v-if="isSubagentCall(entry)" class="subagent-badge">子任务</span>
                  </summary>
                  <div class="tool-body">
                    <EditToolBlock
                      v-if="isEditCall(entry) && editDiffFor(entry)"
                      :file-path="editPathFor(entry)"
                      :additions="editDiffFor(entry)?.additions"
                      :deletions="editDiffFor(entry)?.deletions"
                      :patch="editDiffFor(entry)?.patch"
                      :output="resultForCall(entry)?.text"
                      :is-error="resultForCall(entry)?.isError"
                    />
                    <template v-else>
                      <pre v-if="prettyInput(entry)" class="tool-args" data-test="tool-input">{{ prettyInput(entry) }}</pre>
                      <pre v-else-if="toolArgument(entry)" class="tool-args">{{ toolArgument(entry) }}</pre>
                      <ToolOutput
                        v-if="resultForCall(entry)"
                        :text="resultForCall(entry)?.text ?? ''"
                        :is-error="resultForCall(entry)?.isError"
                      />
                      <p v-else class="tool-running" role="status">{{ pendingToolLabel() }}</p>
                    </template>
                    <button
                      v-if="isSubagentCall(entry)"
                      type="button"
                      class="subagent-open"
                      data-test="subagent-open"
                      @click="openSubagent(entry)"
                    >
                      查看子 Agent
                    </button>
                  </div>
                </details>

                <details
                  v-else-if="entry.kind === 'tool_result' && toolEventsVisible()"
                  class="tool"
                  data-test="tool-result"
                  :open="openItems.has(entry.id)"
                  @toggle="onItemToggle(entry.id, $event)"
                >
                  <summary>
                    <span class="tool-name">工具结果</span>
                  </summary>
                  <div class="tool-body">
                    <ToolOutput :text="entry.text" :is-error="entry.isError" />
                  </div>
                </details>
              </template>
            </div>
          </details>
        </template>

        <TurnChangesCard
          v-for="tc in turnChangesAfterBlockIdx.get(blockIdx) ?? []"
          :key="`tc:${tc.turnId}`"
          :changes="tc"
          @review="(turnId, filePath) => emit('review-turn', turnId, filePath)"
        />
      </li>

      <!-- Running indicator row when session turn is running -->
      <li v-if="props.running" class="chat-entry kind-running" data-test="running-entry">
        <div class="running-indicator-line" :class="`kind-${runningAction.kind}`">
          <RunningIndicator :label="props.turnProgress?.phaseLabel || runningAction.label" />
          <span
            class="running-text"
            data-test="running-label"
            :title="props.turnProgress?.phaseLabel || runningAction.label"
          >
            {{ props.turnProgress?.phaseLabel || runningAction.label }}
          </span>
          <code
            v-if="!props.turnProgress && runningAction.code"
            class="running-code"
            data-test="running-code"
            :title="runningAction.fullCode || runningAction.code"
          >{{ runningAction.code }}</code>
          <span
            v-if="props.turnProgress && props.turnProgress.totalSteps > 0"
            class="running-meta"
            data-test="running-step-count"
          >
            {{ props.turnProgress.completedSteps }}/{{ props.turnProgress.totalSteps }} 步
          </span>
        </div>
      </li>
    </ol>

    <p v-if="props.messages.length === 0" class="empty">尚无消息。</p>
    </template>

    <div
      v-if="subagentModal"
      class="subagent-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="子 Agent 详情"
      data-test="subagent-dialog"
      @click.self="closeSubagent"
    >
      <div class="subagent-panel">
        <div class="subagent-head">
          <p class="subagent-title">子 Agent · {{ toolName(subagentModal) }}</p>
          <button type="button" class="subagent-close" data-test="subagent-close" @click="closeSubagent">关闭</button>
        </div>
        <p v-if="subagentSessionId(subagentModal)" class="subagent-session">会话 {{ subagentSessionId(subagentModal) }}</p>
        <p v-if="toolArgument(subagentModal)" class="subagent-arg">{{ toolArgument(subagentModal) }}</p>
        <pre v-if="prettyInput(subagentModal)" class="subagent-input">{{ prettyInput(subagentModal) }}</pre>
        <pre
          v-if="resultForCall(subagentModal)"
          class="subagent-output"
          :class="{ 'is-error': resultForCall(subagentModal)?.isError }"
        >{{ resultForCall(subagentModal)?.text }}</pre>
        <p v-else class="tool-running">{{ pendingToolLabel() }}</p>
      </div>
    </div>

    <ImagePreviewModal
      :image="previewImage"
      :visible="showPreviewModal"
      @close="closeImagePreview"
    />
  </div>
</template>

<style scoped src="./MessageView.css"></style>
