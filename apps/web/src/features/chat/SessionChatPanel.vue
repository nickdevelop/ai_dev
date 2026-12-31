<script setup lang="ts">
// Session conversation for the right pane of the shell. The session is an agent
// session of the project. Several sessions can stay open at once via the tab bar:
// each session keeps its own cached transcript and live streams, so switching
// tabs never loses state. The composer is the only place a turn is sent or
// stopped; the send action becomes 停止 while the session's turn is running.
// The pane is split in two: the left column shows only user/agent messages,
// confirmations and the composer, while the right pane shows only
// thinking/tool activity as a flat list with its own independent scroller
// (thinking/edit/shell/question fold and start expanded; other tools are a summary line).
// A slim rail on the right of the split carries both pane toggles: the file
// tree and the activity pane (with its count inside the pane title). Both
// toggles stay visible when their panes are collapsed, so the header only
// carries the session identity and the delete action. The preview divider drags
// to resize the activity pane (width persisted); collapsing hides the pane
// entirely so the messages take the full width. Below 900px the pane overlays
// the messages instead of squeezing them.
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, toRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useAgentsStore } from '../../stores/agents'
import { useProjectsStore } from '../../stores/projects'
import { useSessionsStore, type ChatEntry } from '../../stores/sessions'
import { useWorktreesStore } from '../../stores/worktrees'
import { useInteractionsStore } from '../../stores/interactions'
import { useActivityPane } from './pane/useActivityPane'
import { useComposerContext } from './composer/useComposerContext'
import { useSessionInteractions } from './interactions/useSessionInteractions'
import { useBottomFollow } from '../../shared/scrollFollow'
import { useOpenTabsStore } from '../../stores/openTabs'
import { useDraftsStore } from '../../stores/drafts'
import { useViewportStore } from '../../stores/viewport'
import { useFileTreeStateStore } from '../../stores/fileTreeState'
import { useWorkspaceDockStore } from '../../stores/workspaceDock'
import type { GitInfo } from '../../api/git'
import { cachedModels } from '../../shared/modelCache'
import { ellipsisMiddle, formatTokens } from '../../shared/format'
import SessionHeader from './pane/SessionHeader.vue'
import { resolveMarkdownFileTarget } from './rendering/resolveMarkdownFileTarget'
import CollabSessionChatView from '../groups/CollabSessionChatView.vue'
import MessageView from './rendering/MessageView.vue'
import CapabilityControls from './CapabilityControls.vue'
import ModelSelect from './composer/ModelSelect.vue'
import ThinkingLevelSelect from '../../shared/components/ThinkingLevelSelect.vue'
import { useModelsStore } from '../../stores/models'
import { clampToOptions } from '../../shared/utils/thinkingLevels'
import type { ModelInfo } from '../../api/agents'
import ContextUsageMeter from './composer/ContextUsageMeter.vue'
import ComposerImageTray from './composer/ComposerImageTray.vue'
import ChatComposerFrame from './composer/ChatComposerFrame.vue'
import ComposerCommentCards from './composer/ComposerCommentCards.vue'
import ComposerAttachmentTags, {
  type AttachedKnowledgeDocTag,
  type AttachedPromptTag,
  type AttachedSessionTag,
} from './composer/ComposerAttachmentTags.vue'
import PromptPolishButton from './composer/PromptPolishButton.vue'
import { buildAttachedPolishPrompts, buildPolishConversationContext } from './composer/polishContext'
import { buildCodeCommentsMessage } from '../../shared/utils/codeCommentBlock'
import {
  assembleComposerMessage,
  buildKnowledgeDocTags,
  isSlashCommandInput,
  parseShellCommandInput,
} from '../../shared/utils/promptBlock'
import { usePromptsStore } from '../../stores/prompts'
import type { CodeCommentCard } from '../files/types'
import ImagePreviewModal from './rendering/ImagePreviewModal.vue'
import QuestionQueue from './interactions/QuestionQueue.vue'
import ComposerDropdown from './composer/dropdown/ComposerDropdown.vue'
import { useComposerDropdown } from './composer/dropdown/useComposerDropdown'
import { ProviderSlashSource as PlatformSlashSource } from './composer/dropdown/sources/ProviderSlashSource'
import { WorkspaceFileSource } from './composer/dropdown/sources/WorkspaceFileSource'
import { PromptMentionSource } from './composer/dropdown/sources/PromptMentionSource'
import { SessionMentionSource } from './composer/dropdown/sources/SessionMentionSource'
import { buildReferencedSessionTags, resolveSessionMentions } from './composer/sessionMentionResolver'
import { getSessionHistory, type ExecutionMode } from '../../api/sessions'
import type { ImageAttachment } from '../../api/messageTypes'
import {
  type SendShortcut,
} from './composer/sendShortcut'
import { useAttachmentUploader } from './composer/useAttachmentUploader'
import { useComposerKeyboard } from './composer/useComposerKeyboard'

const props = withDefaults(
  defineProps<{
    projectId: number
    sessionId: string
    hideSideRail?: boolean
    stayOnDelete?: boolean
  }>(),
  {
    hideSideRail: false,
    stayOnDelete: false,
  },
)

const emit = defineEmits<{
  deleted: [sessionId: string]
  'open-file': [path: string]
}>()

const agents = useAgentsStore()
const projectsStore = useProjectsStore()
const sessions = useSessionsStore()
const interactions = useInteractionsStore()
const worktreesStore = useWorktreesStore()
const draftsStore = useDraftsStore()
const viewportStore = useViewportStore()
const fileTreeState = useFileTreeStateStore()
const workspaceDock = useWorkspaceDockStore()
const router = useRouter()

let currentSessionId = props.sessionId
let isRestoringDraft = false

const promptsStore = usePromptsStore()
const modelsStore = useModelsStore()
const activeModelInfo = ref<ModelInfo | null>(null)
const selectedThinkingLevel = ref('')

onMounted(() => {
  if (!modelsStore.services.length) {
    void modelsStore.loadDefaults()
  }
})
const initialSessionDraft = draftsStore.getSessionDraft(props.sessionId)

const viewingChildSessionId = ref<string | null>(null)

function openChildSession(sessionId: string) {
  viewingChildSessionId.value = sessionId
}

function openFileInPreview(
  filePath: string,
  options?: { mode?: 'view' | 'diff'; commitRef?: string; commitMessage?: string; initialLine?: number },
) {
  let cleanPath = filePath.replace(/\\/g, '/')
  const isAbs = cleanPath.startsWith('/')
  if (!isAbs) {
    cleanPath = cleanPath.replace(/^\/+/, '')
  }
  if (!cleanPath) return

  workspaceDock.openFile({
    projectId: props.projectId,
    worktreeId: activeWorktreeId.value,
    path: cleanPath,
    mode: options?.mode || 'view',
    commitRef: options?.commitRef,
    commitMessage: options?.commitMessage,
    initialLine: options?.initialLine,
  })
  if (previewCollapsed.value) {
    setPreviewCollapsed(false)
  }
}

function onOpenFileFromMarkdown(href: string) {
  const candidates: string[] = []
  if (instance.value?.directory) candidates.push(instance.value.directory)
  if (activeWorktreeId.value) {
    const wt = worktreesStore.byId(props.projectId, activeWorktreeId.value)
    if (wt?.path) candidates.push(wt.path)
  }
  const proj = projectsStore.byId(props.projectId)
  if (proj?.path) candidates.push(proj.path)

  const resolved = resolveMarkdownFileTarget(href, candidates)
  if (resolved) {
    emit('open-file', resolved.path)
    openFileInPreview(resolved.path, { initialLine: resolved.initialLine })
  }
}

const ready = ref(false)
const loadError = ref('')
const sendError = ref('')
const sending = ref(false)
const busy = ref(false)
// The delete confirmation is a modal inside the pane: the session leaves the
// platform index only after the user confirms.
const confirmingDelete = ref(false)
const deleteTempFiles = ref(true)
const deleting = ref(false)
const deleteError = ref('')
// preparing covers the window in which the session is being re-attached and its
// history replayed, so the pane says what it is waiting for instead of looking
// like an empty conversation.
const preparing = ref(false)
const messageText = ref(initialSessionDraft.messageText || '')
// The composer frame hands its textarea back through `@ready`: the mention
// dropdown and the polish button both need to read and focus it.
const textareaRef = ref<HTMLTextAreaElement | null>(null)

function onComposerReady(element: HTMLTextAreaElement) {
  textareaRef.value = element
}

const platformSlashSource = new PlatformSlashSource(
  () => props.projectId,
  () => props.sessionId,
  () => activeSession.value?.backend,
  () => activeSession.value?.worktreeId,
  undefined,
  {
    get: (sid) => sessions.getSessionCommandsCache(sid),
    load: (pId, sid, force) => sessions.loadSessionCommandsCached(pId, sid, force),
    clear: (sid) => sessions.clearSessionCommandsCache(sid),
  },
)
const attachedRolePrompt = ref<AttachedPromptTag | null>(initialSessionDraft.attachedRolePrompt ?? null)
const attachedFlowPrompt = ref<AttachedPromptTag | null>(initialSessionDraft.attachedFlowPrompt ?? null)
const attachedSessions = ref<AttachedSessionTag[]>(
  Array.isArray(initialSessionDraft.attachedSessions) ? [...initialSessionDraft.attachedSessions] : [],
)
const attachedKnowledgeDocs = ref<AttachedKnowledgeDocTag[]>(
  Array.isArray(initialSessionDraft.attachedKnowledgeDocs) ? [...initialSessionDraft.attachedKnowledgeDocs] : [],
)
const isSlashMode = computed(() => isSlashCommandInput(messageText.value))
const shellCommand = computed(() => parseShellCommandInput(messageText.value))
const shellMode = computed(() => shellCommand.value?.mode ?? 'none')
const allowRolePrompt = computed(
  () => !activeMessages.value.some((entry) => entry.kind === 'message' && entry.role === 'user'),
)

function attachPromptTag(prompt: { id: number; name: string; type: 'role' | 'flow'; content: string }) {
  const tag: AttachedPromptTag = {
    id: prompt.id,
    name: prompt.name,
    type: prompt.type,
    content: prompt.content,
  }
  if (prompt.type === 'role') {
    if (!allowRolePrompt.value) return
    attachedRolePrompt.value = tag
  } else {
    attachedFlowPrompt.value = tag
  }
}

function attachSessionTag(session: { id: string; title: string }) {
  if (attachedSessions.value.some((s) => s.id === session.id)) return
  attachedSessions.value = [...attachedSessions.value, { id: session.id, title: session.title }]
}

function removeSessionTag(id: string) {
  attachedSessions.value = attachedSessions.value.filter((s) => s.id !== id)
}

function attachKnowledgeDocTag(doc: AttachedKnowledgeDocTag) {
  if (attachedKnowledgeDocs.value.some((d) => d.kbSlug === doc.kbSlug && d.path === doc.path)) return
  attachedKnowledgeDocs.value = [...attachedKnowledgeDocs.value, { ...doc }]
}

function removeKnowledgeDocTag(kbSlug: string, path: string) {
  attachedKnowledgeDocs.value = attachedKnowledgeDocs.value.filter(
    (d) => !(d.kbSlug === kbSlug && d.path === path),
  )
}

const fileSource = new WorkspaceFileSource(
  () => props.projectId,
  () => sessions.sessionById(props.sessionId)?.worktreeId ?? 0,
)

const promptSource = new PromptMentionSource(
  () => promptsStore.prompts ?? [],
  () => allowRolePrompt.value,
  attachPromptTag,
)

const sessionSource = new SessionMentionSource(
  () => props.projectId,
  () => props.sessionId,
  attachSessionTag,
  () => activeSession.value?.capabilities?.sessionReference === true,
)

// KnowledgeMentionSource removed in v1

const dropdown = useComposerDropdown({
  sources: [platformSlashSource, fileSource, promptSource, sessionSource, ],
  text: messageText,
  onApplyText(newText, newCursor) {
    messageText.value = newText
    void nextTick(() => {
      if (textareaRef.value) {
        textareaRef.value.focus()
        textareaRef.value.setSelectionRange(newCursor, newCursor)
      }
    })
  },
})

function onTextareaInput() {
  if (textareaRef.value) {
    void dropdown.onInput(textareaRef.value)
  }
}

function onCompositionEnd() {
  if (textareaRef.value) {
    dropdown.onCompositionEnd(textareaRef.value)
  }
}

// 提交快捷键的状态留在面板（占位文案也要读它），菜单与按键判定交给 composer frame。
const { sendShortcut, sendMenuOpen, setShortcut } = useComposerKeyboard(() => void onSubmit())

function onSendMenuOpenChange(open: boolean) {
  sendMenuOpen.value = open
}

const composerPlaceholder = computed(() => {
  if (sendShortcut.value === 'ctrl-enter') {
    return '向 Agent 发送消息… (Ctrl+Enter 发送，Enter 换行，! 命令 / !! 本地命令，/ 斜杠，@ 引用)'
  }
  return '向 Agent 发送消息… (Enter 发送，Shift+Enter 换行，! 命令 / !! 本地命令，/ 斜杠，@ 引用)'
})

const sendButtonTitle = computed(() => {
  if (isRunning.value) return '停止'
  return sendShortcut.value === 'ctrl-enter' ? '发送 (Ctrl+Enter)' : '发送 (Enter)'
})

// Image attachments support
const {
  attachedImages,
  previewModalImage,
  fileInputRef,
  removeImage,
  openImagePreview,
  triggerFileInput,
  handleUploadedFiles,
  onFileInput: handleFileInput,
  onPaste,
  onDragOver,
  onDrop: handleDrop,
} = useAttachmentUploader({
  initialImages: initialSessionDraft.attachedImages,
  onNotice: (msg) => {
    toolNotice.value = msg
  },
})

watch(messageText, (val) => {
  if (isRestoringDraft) return
  if (!currentSessionId) return
  draftsStore.setSessionDraft(currentSessionId, { messageText: val })
})

watch(
  attachedImages,
  (val) => {
    if (isRestoringDraft) return
    if (!currentSessionId) return
    draftsStore.setSessionDraft(currentSessionId, { attachedImages: val })
  },
  { deep: true },
)

const commentCards = ref<CodeCommentCard[]>(
  initialSessionDraft.commentCards ? [...initialSessionDraft.commentCards] : [],
)

watch(
  commentCards,
  (val) => {
    if (isRestoringDraft) return
    if (!currentSessionId) return
    draftsStore.setSessionDraft(currentSessionId, { commentCards: val })
  },
  { deep: true },
)

watch(
  [attachedRolePrompt, attachedFlowPrompt, attachedSessions, attachedKnowledgeDocs],
  ([role, flow, refs, knowledgeDocs]) => {
    if (isRestoringDraft) return
    if (!currentSessionId) return
    draftsStore.setSessionDraft(currentSessionId, {
      attachedRolePrompt: role,
      attachedFlowPrompt: flow,
      attachedSessions: refs,
      attachedKnowledgeDocs: knowledgeDocs,
    })
  },
  { deep: true },
)

watch(
  () => draftsStore.getSessionDraft(props.sessionId).commentCards,
  (cards) => {
    if (cards && Array.isArray(cards) && cards.length !== commentCards.value.length) {
      commentCards.value = [...cards]
    }
  },
  { deep: true },
)

function onAddCodeComment(card: CodeCommentCard) {
  commentCards.value.push(card)
}

function onRemoveCodeComment(id: string) {
  commentCards.value = commentCards.value.filter((c) => c.id !== id)
}

function onLocateCodeComment(card: CodeCommentCard) {
  openFileInPreview(card.filePath, { initialLine: card.startLine })
}

const currentModelSupportsImages = computed<boolean>(() => {
  const session = activeSession.value
  if (!session) return false
  const model = selectedModel.value
  if (!model) return false
  const cached = cachedModels(session.backend)
  const base = model.split('#')[0]
  const found = cached?.find((entry) => entry.id === model || entry.id === base)
  if (found && typeof found.supportsImages === 'boolean') {
    return found.supportsImages
  }
  const lower = model.toLowerCase()
  return (
    lower.includes('gpt-4o') ||
    lower.includes('gpt-4-turbo') ||
    lower.includes('claude-3') ||
    lower.includes('gemini') ||
    lower.includes('vision') ||
    lower.includes('vl') ||
    lower.includes('llava') ||
    lower.includes('pixtral')
  )
})

function onFileInput(event: Event) {
  handleFileInput(event, (snippet) => {
    const prefix = messageText.value.trim() ? '\n\n' : ''
    messageText.value += `${prefix}${snippet}`
  })
}

function onDrop(event: DragEvent) {
  const textData = event.dataTransfer?.getData('text/plain')
  if (textData && textData.startsWith('@')) {
    event.preventDefault()
    const prefix = messageText.value.length > 0 && !messageText.value.endsWith(' ') ? ' ' : ''
    messageText.value += `${prefix}${textData} `
    return
  }

  handleDrop(event, (snippet) => {
    const prefix = messageText.value.trim() ? '\n\n' : ''
    messageText.value += `${prefix}${snippet}`
  })
}
// Scrolling follows the newest entry only while the user is at the bottom;
// both panes share that rule through shared/scrollFollow. The log scrolls by
// hand in jsdom tests, so every read and write of the scroller geometry goes
// through the element itself.
const logScroll = ref<HTMLElement | null>(null)
const { previewCollapsed, setPreviewCollapsed } = useActivityPane()

// "At the bottom" tolerates a small rounding gap so subpixel layouts, and a
// wheel that stops a hair short, still count as following the conversation.
const FOLLOW_THRESHOLD_PX = 24
// The picker, so a send the backend refused can ask it to re-read the catalog.


const activeSession = computed(() => sessions.sessionById(props.sessionId))
const isCollabSession = computed(() => activeSession.value?.kind === 'collab')
const activeWorktreeId = computed(() => activeSession.value?.worktreeId ?? 0)
const selectedExecutionMode = ref<ExecutionMode>('build')

watch(
  () => [activeSession.value?.id, activeSession.value?.executionMode] as const,
  ([, mode]) => {
    selectedExecutionMode.value = mode === 'plan' ? 'plan' : 'build'
  },
  { immediate: true },
)

watch(
  [() => props.projectId, activeWorktreeId, () => props.sessionId],
  ([pId, wtId, sId]) => {
    if (pId) {
      workspaceDock.setSessionScope(pId, wtId ?? 0, sId)
    }
  },
  { immediate: true },
)

onActivated(() => {
  if (props.projectId) {
    workspaceDock.setSessionScope(props.projectId, activeWorktreeId.value ?? 0, props.sessionId)
  }
})

watch(
  () => props.projectId,
  (projectId) => {
    if (projectId) void worktreesStore.load(projectId)
  },
  { immediate: true },
)

watch(activeWorktreeId, () => {
  if (activeSession.value) void loadGit(true)
})
const activeMessages = computed<ChatEntry[]>(() => sessions.messagesFor(props.sessionId))

// The composer context (model choice, workdir row, context meter) lives in the
// composer layer; the panel passes the session's resolved signals in.
const {
  selectedModel,
  onModelPicked,
  modelOk,
  instance,
  shortDirectory,
  gitInfo,
  copiedPath,
  loadGit,
  branchLabel,
  branchTitle,
  copyDirectory,
  modelLimit,
  refreshModelLimit,
  onModelStatus,
  contextUsage,
  sessionTokenStats,
  showContextLine,
  contextMain,
  contextDetail,
  contextBarClass,
  contextBarWidth,
} = useComposerContext({
  projectId: toRef(props, 'projectId'),
  worktreeId: activeWorktreeId,
  sessionId: toRef(props, 'sessionId'),
  activeSession,
  activeMessages,
})

const availableThinkingOptions = computed<string[]>(() => {
  const info = activeModelInfo.value
  const backend = activeSession.value?.backend
  if (!info || !backend) return []
  if (backend === 'builtin') {
    return info.reasoning ? (info.thinkingLevels ?? info.variants ?? []) : []
  }
  return info.variants ?? []
})

watch(
  [
    activeModelInfo,
    () => activeSession.value?.id,
    () => activeSession.value?.backend,
    () => activeSession.value?.thinkingLevel,
    () => modelsStore.defaultThinkingLevel,
  ],
  ([info, , backend, sessionThinking, globalDefault]) => {
    const opts =
      backend === 'builtin'
        ? info?.reasoning
          ? (info.thinkingLevels ?? info.variants ?? [])
          : []
        : (info?.variants ?? [])
    if (opts.length === 0) {
      selectedThinkingLevel.value = ''
      return
    }
    const rawHash = selectedModel.value.includes('#')
      ? selectedModel.value.slice(selectedModel.value.lastIndexOf('#') + 1)
      : ''
    const preferred =
      (selectedThinkingLevel.value && opts.includes(selectedThinkingLevel.value)
        ? selectedThinkingLevel.value
        : '') ||
      sessionThinking ||
      rawHash ||
      info?.defaultThinkingLevel ||
      (backend === 'builtin' ? globalDefault : opts[0])
    selectedThinkingLevel.value = clampToOptions(opts, preferred)
  },
  { immediate: true },
)

watch(
  () => activeSession.value?.id,
  () => {
    const info = activeModelInfo.value
    const backend = activeSession.value?.backend
    const opts =
      backend === 'builtin'
        ? info?.reasoning
          ? (info.thinkingLevels ?? info.variants ?? [])
          : []
        : (info?.variants ?? [])
    if (opts.length === 0) {
      selectedThinkingLevel.value = ''
      return
    }
    const rawHash = selectedModel.value.includes('#')
      ? selectedModel.value.slice(selectedModel.value.lastIndexOf('#') + 1)
      : ''
    const preferred =
      activeSession.value?.thinkingLevel ||
      rawHash ||
      info?.defaultThinkingLevel ||
      (backend === 'builtin' ? modelsStore.defaultThinkingLevel : opts[0])
    selectedThinkingLevel.value = clampToOptions(opts, preferred)
  },
)
// A cheap change signal for the log: a new entry changes the length, and a
// streaming delta changes the text of an entry still open. Settled entries are
// immutable, so watching only the open ones catches every visible change
// without deep-watching the whole transcript.
const logSignature = computed(() => {
  const list = activeMessages.value
  let open = 0
  for (const entry of list) {
    if (entry.streaming) open += entry.text.length
  }
  return `${props.sessionId}:${list.length}:${open}`
})
const streamStatus = computed(() => sessions.statusFor(props.sessionId))
const historyError = computed(() => sessions.historyError[props.sessionId] ?? '')
const historyTruncated = computed(() => sessions.historyTruncated[props.sessionId] === true)
const historyHasMore = computed(() => sessions.historyHasMore[props.sessionId] === true)
const historyOlderLoading = computed(() => sessions.historyOlderLoading[props.sessionId] === true)
const historyOlderError = computed(() => sessions.historyOlderError[props.sessionId] ?? '')
// The message column follows its scroller: reaching the bottom resumes
// following and hides the jump button; scrolling away parks the view. See shared/scrollFollow.
const logFollow = useBottomFollow(logScroll, logSignature)
const polishConversationContext = computed(() =>
  buildPolishConversationContext(activeSession.value?.title, activeMessages.value),
)
const polishAttachedPrompts = computed(() =>
  buildAttachedPolishPrompts(
    allowRolePrompt.value ? attachedRolePrompt.value : null,
    attachedFlowPrompt.value,
  ),
)

async function loadOlderHistory() {
  const scroller = logScroll.value
  const previousHeight = scroller?.scrollHeight ?? 0
  const previousTop = scroller?.scrollTop ?? 0
  await sessions.loadOlderHistory(props.projectId, props.sessionId)
  await nextTick()
  if (scroller) {
    // Keep the user's reading position: the prepended page adds height above.
    scroller.scrollTop = previousTop + (scroller.scrollHeight - previousHeight)
  }
}

let isDeactivated = false

function restoreScrollPosition() {
  const apply = () => {
    if (!props.sessionId || !logScroll.value) return
    const savedLogState = viewportStore.getSessionScroll(props.sessionId)
    if (savedLogState && !savedLogState.pinned) {
      logScroll.value.scrollTop = savedLogState.scrollTop
      pinnedToBottom.value = false
      showJumpToLatest.value = true
    } else {
      scrollToBottom(false)
    }
  }

  apply()
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      apply()
      window.requestAnimationFrame(apply)
    })
  }
}

function onLogScroll() {
  if (isDeactivated) return
  logFollow.onScroll()
  if (props.sessionId && logScroll.value && logScroll.value.clientHeight > 0 && logScroll.value.scrollHeight > 0) {
    viewportStore.saveSessionScroll(props.sessionId, logScroll.value.scrollTop, pinnedToBottom.value)
  }
}

// The activity pane's change signal mirrors the message log but counts only
const scrollToBottom = logFollow.scrollToBottom
const showJumpToLatest = logFollow.showJump
const pinnedToBottom = logFollow.pinned

function onJumpToLatest() {
  scrollToBottom(true)
  if (props.sessionId && logScroll.value) {
    viewportStore.saveSessionScroll(props.sessionId, logScroll.value.scrollHeight, true)
  }
}

const modelSelection = computed(() => activeSession.value?.capabilities.modelSelection === true)
const isRunning = computed(() => activeSession.value?.turn === 'running')
const canInterrupt = computed(() => activeSession.value?.capabilities.interrupt === true)
// The composer is gated on the session itself. Opening a session repairs a
// stopped instance, so an instance's status is no longer a precondition the
// user has to fix from another pane.
const interactEnabled = computed(() => activeSession.value?.status === 'active')
// A session that is still not usable after opening says so, with the reason
// the backend gave, instead of leaving the user with a dead composer.
const unavailable = computed(
  () => activeSession.value !== null && activeSession.value.status === 'disconnected',
)
// For a session whose backend runs a machine-level service, "disconnected" has one
const unavailableMessage = computed(() => sessions.error || '会话当前不可用，请重试。')

const composerLabel = computed(() => {
  if (isRunning.value && canInterrupt.value) return '停止'
  if (shellMode.value === 'context') return '执行'
  if (shellMode.value === 'local') return '本地执行'
  return '发送'
})
const composerDisabled = computed(() => {
  if (!activeSession.value || !interactEnabled.value) return true
  if (isRunning.value) return !canInterrupt.value || busy.value
  const hasContent =
    messageText.value.trim() !== '' ||
    attachedImages.value.length > 0 ||
    commentCards.value.length > 0 ||
    (!isSlashMode.value &&
      (attachedRolePrompt.value !== null ||
        attachedFlowPrompt.value !== null ||
        attachedSessions.value.length > 0 ||
        attachedKnowledgeDocs.value.length > 0))
  return sending.value || !hasContent || !modelOk.value
})

// The tool call awaiting confirmation and the pending question forms are the
// interaction layer's concern (see ./interactions/useSessionInteractions.ts);
// the panel renders whatever that layer reports.

let isInitialMount = true

onMounted(() => {
  if (!projectsStore.byId(props.projectId)) {
    void projectsStore.load()
  }
  if ((promptsStore.prompts ?? []).length === 0) {
    void promptsStore.loadPrompts()
  }
  void open()
  void nextTick(() => {
    isInitialMount = false
  })
})

onActivated(() => {
  if (isInitialMount) return
  isDeactivated = false
  // If the session data was evicted (e.g. tab closed and reopened while kept alive)
  // or stream is not open, re-open to reload history and re-subscribe.
  if (
    !sessions.historyLoaded[props.sessionId] ||
    !sessions.messages[props.sessionId] ||
    sessions.streamStatus[props.sessionId] !== 'open'
  ) {
    void open()
  } else {
    sessions.activeSessionId = props.sessionId
    void nextTick(() => {
      restoreScrollPosition()
    })
  }
})

onDeactivated(() => {
  isDeactivated = true
  if (currentSessionId && logScroll.value && logScroll.value.clientHeight > 0 && logScroll.value.scrollHeight > 0) {
    viewportStore.saveSessionScroll(currentSessionId, logScroll.value.scrollTop, pinnedToBottom.value)
  }
  if (currentSessionId && !isRestoringDraft) {
    draftsStore.setSessionDraft(currentSessionId, {
      messageText: messageText.value,
      attachedImages: attachedImages.value,
      commentCards: commentCards.value,
      attachedRolePrompt: attachedRolePrompt.value,
      attachedFlowPrompt: attachedFlowPrompt.value,
      attachedSessions: attachedSessions.value,
      attachedKnowledgeDocs: attachedKnowledgeDocs.value,
    })
  }
})

watch(() => [props.projectId, props.sessionId], open)
watch(
  () => props.sessionId,
  (newSessionId, oldSessionId) => {
    const prevId = oldSessionId || currentSessionId
    if (prevId && prevId !== newSessionId) {
      draftsStore.setSessionDraft(prevId, {
        messageText: messageText.value,
        attachedImages: attachedImages.value,
        commentCards: commentCards.value,
        attachedRolePrompt: attachedRolePrompt.value,
        attachedFlowPrompt: attachedFlowPrompt.value,
        attachedSessions: attachedSessions.value,
        attachedKnowledgeDocs: attachedKnowledgeDocs.value,
      })
    }
    currentSessionId = newSessionId
    if (newSessionId) {
      isRestoringDraft = true
      const draft = draftsStore.getSessionDraft(newSessionId)
      messageText.value = draft.messageText || ''
      attachedImages.value = Array.isArray(draft.attachedImages) ? [...draft.attachedImages] : []
      commentCards.value = Array.isArray(draft.commentCards) ? [...draft.commentCards] : []
      attachedRolePrompt.value = draft.attachedRolePrompt ?? null
      attachedFlowPrompt.value = draft.attachedFlowPrompt ?? null
      attachedSessions.value = Array.isArray(draft.attachedSessions) ? [...draft.attachedSessions] : []
      attachedKnowledgeDocs.value = Array.isArray(draft.attachedKnowledgeDocs)
        ? [...draft.attachedKnowledgeDocs]
        : []
      void nextTick(() => {
        isRestoringDraft = false
      })
    }
  },
)
const {
  toolNotice,
  pendingToolCall,
  pendingForms,
  answeringForm,
  confirmTool: onConfirmTool,
  denyTool: onDenyTool,
  answerForm: onAnswerForm,
} = useSessionInteractions({
  projectId: toRef(props, 'projectId'),
  sessionId: toRef(props, 'sessionId'),
  activeSession,
  activeMessages,
  afterFormAnswer: () => {
    void nextTick(() => scrollToBottom(false))
  },
})

onBeforeUnmount(() => {
  // Tabs keep other sessions alive: unmounting this panel must not close other
  // sessions' streams. The session's own subscriptions stay open so returning
  // via a tab is instant; they are released when the tab closes or the session
  // is deleted.
  if (currentSessionId) {
    if (logScroll.value) {
      viewportStore.saveSessionScroll(currentSessionId, logScroll.value.scrollTop, pinnedToBottom.value)
    }
  }
  if (currentSessionId && !isRestoringDraft) {
    draftsStore.setSessionDraft(currentSessionId, {
      messageText: messageText.value,
      attachedImages: attachedImages.value,
      commentCards: commentCards.value,
      attachedRolePrompt: attachedRolePrompt.value,
      attachedFlowPrompt: attachedFlowPrompt.value,
      attachedSessions: attachedSessions.value,
      attachedKnowledgeDocs: attachedKnowledgeDocs.value,
    })
  }
})
// A finished turn may have switched branches (the agent commits) or consumed
// context, so the workdir row refreshes exactly then instead of polling.
watch(isRunning, (running, was) => {
  if (was === true && running === false) {
    void loadGit(true)
    // The agent may have changed files: the next open of the tree loads them again.
    if (currentSessionId) fileTreeState.invalidateData(currentSessionId)
  }
})
// The limit follows the composer's current model: switching models re-reads
// the picker's cached catalog entry the new model reports.
watch([() => activeSession.value?.backend, selectedModel], () => {
  refreshModelLimit()
})
// The follow-scroll watches live inside shared/scrollFollow. A directly opened session URL arrives before the project's sessions are loaded,
// so the list and the instances are fetched first. A failed load is reported as
// such; an id absent from a successful list is never opened. The model choice
// survives session switches: it is kept per session in the store, not reset here.
//
// Opening goes through the store's openSession, which re-attaches the session
// (starting a backend instance when none is running), replays the agent-native
// history, and only then subscribes — in that order.
async function open() {
  ready.value = false
  loadError.value = ''
  sendError.value = ''
  sessions.error = ''
  modelOk.value = true

  const savedLogState = viewportStore.getSessionScroll(props.sessionId)

  if (savedLogState && !savedLogState.pinned) {
    pinnedToBottom.value = false
    showJumpToLatest.value = true
  } else {
    pinnedToBottom.value = true
    showJumpToLatest.value = false
  }

  // The instance list is loaded only to label the conversation's working
  // directory — the user never sees or operates an instance itself.
  // Avoid re-fetching sessions and instances if already populated for this project.
  const needsProjectSessions =
    !sessions.sessionsByProject[props.projectId] ||
    !sessions.sessionById(props.sessionId)
  const needsInstances =
    agents.projectId !== props.projectId || agents.instances.length === 0

  const preloads: Promise<unknown>[] = []
  if (needsProjectSessions) preloads.push(sessions.loadSessions(props.projectId))
  if (needsInstances) preloads.push(agents.loadInstances(props.projectId))
  if (preloads.length > 0) {
    await Promise.all(preloads)
  }
  ready.value = true
  if (sessions.error) {
    loadError.value = sessions.error
    return
  }
  const session = sessions.sessionById(props.sessionId)
  if (!session) return
  if (session.kind === 'collab') {
    sessions.activeSessionId = props.sessionId
    preparing.value = false
    void loadGit()
    await nextTick()
    restoreScrollPosition()
    return
  }
  preparing.value = true
  toolNotice.value = ''
  // A first message the create request could not admit keeps its text here:
  // the composer is pre-filled and the failure is reported, so sending again
  // needs no retyping.
  const failedFirstMessage = sessions.consumeFirstMessageFailure(props.sessionId)
  if (failedFirstMessage) {
    messageText.value = failedFirstMessage.text
    sendError.value = '首条消息未能随会话一起发送，已保留文本，请重新发送。'
  }
  try {
    // Opening subscribes the session's stream, whose first frame carries the
    // pending confirmations and forms; no separate approval load is needed.
    if (sessions.historyLoaded[props.sessionId] && sessions.streamStatus[props.sessionId] === 'open') {
      sessions.activeSessionId = props.sessionId
    } else {
      await sessions.openSession(props.projectId, props.sessionId)
    }
    // The workdir row is per-session metadata: it loads with the session and
    // never blocks the conversation. The context limit refreshes from the
    // picker's cache once its catalog lands (via onModelStatus).
    void loadGit()
    refreshModelLimit()
    // Opening a session lands on its newest entry, or restores previous scroll
    // position if the user previously scrolled away from bottom.
    await nextTick()
    restoreScrollPosition()
  } finally {
    preparing.value = false
  }
}

// retryOpen re-runs the whole open path, which is what the unavailable note and
// the history retry need: both failures come from the same repair attempt.
function retryOpen() {
  void open()
}

async function send() {
  const session = activeSession.value
  if (!session || composerDisabled.value) return

  // Direct shell command (`!` / `!!`): bypass LLM completely.
  if (shellCommand.value) {
    const cmd = shellCommand.value.command.trim()
    if (!cmd) return
    sending.value = true
    sendError.value = ''
    const res = await sessions.runBashCommand(
      props.projectId,
      session.id,
      cmd,
      shellCommand.value.mode === 'local',
    )
    if (res) {
      messageText.value = ''
      draftsStore.clearSessionDraft(session.id)
      await nextTick()
      scrollToBottom(false)
    } else {
      sendError.value = sessions.error || '命令执行失败，请重试。'
    }
    sending.value = false
    return
  }

  const hasImages = attachedImages.value.length > 0
  const hasCards = commentCards.value.length > 0
  const hasAttachments =
    !isSlashMode.value &&
    (attachedRolePrompt.value !== null ||
      attachedFlowPrompt.value !== null ||
      attachedSessions.value.length > 0 ||
      attachedKnowledgeDocs.value.length > 0)
  if (messageText.value.trim() === '' && !hasImages && !hasCards && !hasAttachments) return
  sending.value = true
  sendError.value = ''
  const rawModel = modelSelection.value && selectedModel.value !== '' ? selectedModel.value : undefined
  const baseModel = rawModel && rawModel.includes('#') ? rawModel.slice(0, rawModel.lastIndexOf('#')) : rawModel
  const effectiveThinking =
    availableThinkingOptions.value.length > 0 && selectedThinkingLevel.value
      ? selectedThinkingLevel.value
      : undefined
  const model =
    baseModel && session.backend !== 'builtin' && effectiveThinking
      ? `${baseModel}#${effectiveThinking}`
      : baseModel
  let textToSend: string
  if (isSlashMode.value) {
    textToSend = messageText.value
  } else {
    const resolvedText = await resolveSessionMentions(props.projectId, messageText.value, (targetId, options) =>
      getSessionHistory(props.projectId, targetId, options),
    )
    const textWithCards = buildCodeCommentsMessage(commentCards.value, resolvedText)
    const sessionContexts =
      attachedSessions.value.length > 0 && activeSession.value?.capabilities?.sessionReference === true
        ? buildReferencedSessionTags(attachedSessions.value)
        : []
    const knowledgeContexts =
      attachedKnowledgeDocs.value.length > 0
        ? buildKnowledgeDocTags(attachedKnowledgeDocs.value)
        : []
    textToSend = assembleComposerMessage({
      role: allowRolePrompt.value ? attachedRolePrompt.value : null,
      flow: attachedFlowPrompt.value,
      userText: textWithCards,
      sessionContexts,
      knowledgeContexts,
    })
  }
  const execMode =
    activeSession.value?.capabilities?.planMode === true ? selectedExecutionMode.value : undefined
  const updated = await sessions.sendMessage(
    props.projectId,
    session.id,
    textToSend,
    model,
    attachedImages.value,
    execMode,
    effectiveThinking,
  )
  // The text is kept on failure so the user can retry without retyping it.
  if (updated) {
    messageText.value = ''
    attachedImages.value = []
    commentCards.value = []
    attachedRolePrompt.value = null
    attachedFlowPrompt.value = null
    attachedSessions.value = []
    attachedKnowledgeDocs.value = []
    draftsStore.clearSessionDraft(session.id)
    // Sending means "look here": the view returns to the turn just made even
    // when it had been parked mid-history.
    await nextTick()
    scrollToBottom(false)
  } else {
    sendError.value = sessions.error || '发送失败，请重试。'
  }
  sending.value = false
}

async function stop() {
  const session = activeSession.value
  if (!session || !canInterrupt.value) return
  busy.value = true
  await sessions.interrupt(props.projectId, session.id)
  busy.value = false
}

async function onSubmit() {
  if (isRunning.value) {
    await stop()
    return
  }
  await send()
}

function reconnect() {
  if (activeSession.value) sessions.resubscribe(props.projectId, activeSession.value.id)
}

const activeTurnProgress = computed(() => sessions.progressFor(props.sessionId))

// removeSession deletes the platform index entry and returns to the project. The
// agent-native transcript is untouched, which the confirmation says. The
// deleted session also leaves the tab bar and releases its streams.
async function removeSession() {
  const session = activeSession.value
  if (!session || deleting.value) return
  deleting.value = true
  deleteError.value = ''
  const removed = await sessions.deleteSession(
    props.projectId,
    session.id,
    session.isTemporary ? { deleteFiles: deleteTempFiles.value } : undefined,
  )
  deleting.value = false
  if (!removed) {
    deleteError.value = sessions.error || '删除失败，请重试。'
    return
  }
  confirmingDelete.value = false
  draftsStore.clearSessionDraft(session.id)
  try {
    useOpenTabsStore().closeTab(session.id)
  } catch {
    // Tab cleanup is best-effort; navigation still happens.
  }
  emit('deleted', session.id)
  if (!props.stayOnDelete) {
    void router.push({ name: 'home' })
  }
}
</script>

<template>
  <section
    class="session-chat"
    aria-label="会话对话"
    data-test="conversation"
    :data-stream-session="activeSession ? props.sessionId : ''"
    :data-stream-status="streamStatus"
  >
    <template v-if="activeSession">
      <div
        class="conversation-split"
        data-test="conversation-split"
        :class="{
          'activity-collapsed': previewCollapsed,
          'preview-collapsed': previewCollapsed,
        }"
      >
        <!-- Collab Session IM View when kind is collab -->
        <CollabSessionChatView
          v-if="isCollabSession && activeSession"
          :project-id="props.projectId"
          :session-id="props.sessionId"
          :session="activeSession"
          @delete="deleteTempFiles = true; confirmingDelete = true"
          @open-session="openChildSession"
        />

        <div v-else class="message-column">
          <div class="session-header-wrap">
            <SessionHeader
              :session="activeSession"
              @delete="deleteTempFiles = true; confirmingDelete = true"
            />
          </div>

          <div
            v-if="preparing || historyTruncated || historyError || unavailable"
            class="chat-measure session-notes-inner"
          >
            <p v-if="preparing" class="history-note" data-test="preparing" role="status" aria-live="polite">
              正在准备 agent…
            </p>

            <p v-if="historyTruncated" class="history-note" data-test="history-truncated">
              仅显示最近的历史记录。
            </p>

            <p v-if="historyError" class="history-error" role="alert" data-test="history-error">
              {{ historyError }}
              <button type="button" class="retry" data-test="history-retry" @click="retryOpen">重试</button>
            </p>

            <p v-if="unavailable" class="instance-note" role="alert" data-test="session-unavailable">
              {{ unavailableMessage }}
              <button type="button" class="retry" data-test="session-retry" @click="retryOpen">重试</button>
            </p>
          </div>

          <div class="conversation-area">
            <div
              class="conversation-scroll"
              data-test="conversation-scroll"
              ref="logScroll"
              @scroll.passive="onLogScroll"
            >
              <div class="chat-measure conversation-inner">
                <button
                  v-if="historyHasMore"
                  type="button"
                  class="load-older"
                  data-test="load-older-history"
                  :disabled="historyOlderLoading"
                  @click="loadOlderHistory"
                >
                  {{ historyOlderLoading ? '正在加载更早的消息…' : '加载更早的消息' }}
                </button>
                <p v-if="historyOlderError" class="history-error" data-test="history-older-error" role="alert">
                  {{ historyOlderError }}
                </p>

                <MessageView
                  :messages="activeMessages"
                  :capabilities="activeSession.capabilities"
                  :stream-status="streamStatus"
                  :running="isRunning"
                  :turn-progress="activeTurnProgress"
                  :turn-changes="sessions.turnChangesFor(activeSession.id)"
                  display="all"
                  @open-file="onOpenFileFromMarkdown"
                  @review-turn="(turnId, filePath) => workspaceDock.openTurnReview({
                    projectId: activeSession!.projectId,
                    worktreeId: activeSession!.worktreeId ?? 0,
                    sessionId: activeSession!.id,
                    turnId,
                    activePath: filePath,
                  })"
                />

                <button
                  v-if="streamStatus === 'error' || streamStatus === 'reconnecting'"
                  type="button"
                  class="reconnect"
                  data-test="stream-reconnect"
                  @click="reconnect"
                >
                  重新连接事件流
                </button>
              </div>
            </div>

            <button
              v-if="showJumpToLatest"
              type="button"
              class="jump-latest"
              data-test="jump-latest"
              @click="onJumpToLatest"
            >
              ↓ 滚动到最新消息
            </button>
          </div>

          <div class="chat-measure session-composer-inner">
          <CapabilityControls
            :capabilities="activeSession.capabilities"
            :pending-tool-call="pendingToolCall"
            @confirm-tool="onConfirmTool"
            @deny-tool="onDenyTool"
          />

          <QuestionQueue
            v-if="pendingForms.length > 0"
            :forms="pendingForms"
            :busy="answeringForm"
            @submit="(formId, answer) => onAnswerForm(formId, answer)"
            @cancel="(formId) => onAnswerForm(formId, {}, 'cancel')"
          />

          <p v-if="toolNotice" class="tool-notice" role="alert">{{ toolNotice }}</p>

          <p v-if="sendError" class="send-error" role="alert">{{ sendError }}</p>

          <form class="send composer" @submit.prevent="onSubmit">
            <ChatComposerFrame
              v-model="messageText"
              input-id="message-text"
              label="发送消息"
              :placeholder="composerPlaceholder"
              :min-lines="3"
              :max-lines="10"
              :running="isRunning"
              :can-send="!composerDisabled"
              :send-label="composerLabel"
              :send-title="sendButtonTitle"
              :send-shortcut="sendShortcut"
              :send-menu-open="sendMenuOpen"
              :shell-mode="shellMode"
              :intercept-keydown="dropdown.onKeydown"
              @update:send-menu-open="onSendMenuOpenChange"
              @set-shortcut="setShortcut"
              @submit="onSubmit"
              @input="onTextareaInput"
              @compositionstart="dropdown.onCompositionStart"
              @compositionend="onCompositionEnd"
              @paste="onPaste"
              @dragover="onDragOver"
              @drop="onDrop"
              @ready="onComposerReady"
            >
              <template #overlay>
                <ComposerDropdown
                  v-if="dropdown.isOpen.value"
                  :items="dropdown.items.value"
                  :selected-index="dropdown.selectedIndex.value"
                  :loading="dropdown.loading.value"
                  :sub-mode="dropdown.mentionSubMode.value"
                  @select="dropdown.selectItem"
                  @exit-sub-mode="dropdown.exitSubMode"
                />
              </template>

              <template #tags>
                <ComposerAttachmentTags
                  :role-prompt="allowRolePrompt ? attachedRolePrompt : null"
                  :flow-prompt="attachedFlowPrompt"
                  :sessions="attachedSessions"
                  :knowledge-docs="attachedKnowledgeDocs"
                  :disabled-by-slash="isSlashMode"
                  @remove-role="attachedRolePrompt = null"
                  @remove-flow="attachedFlowPrompt = null"
                  @remove-session="removeSessionTag"
                  @remove-knowledge="removeKnowledgeDocTag"
                />
                <ComposerCommentCards
                  :cards="commentCards"
                  @remove="onRemoveCodeComment"
                  @locate="onLocateCodeComment"
                />
              </template>

              <template #attachments>
                <ComposerImageTray
                  :images="attachedImages"
                  @remove="removeImage"
                  @preview="openImagePreview"
                />
              </template>

              <template #bar-left>
                <button
                  type="button"
                  class="composer-tool-btn composer-plus-btn"
                  title="添加图片或文件"
                  aria-label="添加图片或文件"
                  data-test="attach-image-btn"
                  @click="triggerFileInput"
                >
                  +
                </button>
                <input
                  ref="fileInputRef"
                  type="file"
                  multiple
                  style="display: none;"
                  data-test="file-input"
                  @change="onFileInput"
                />
                <ModelSelect
                  :key="`${activeSession.backend}-${activeSession.id}`"
                  v-model="selectedModel"
                  :backend="activeSession.backend"
                  :model-selection="activeSession.capabilities?.modelSelection"
                  @selected-model="activeModelInfo = $event"
                  @status="onModelStatus"
                  @picked="onModelPicked"
                />
                <ThinkingLevelSelect
                  v-if="activeSession.capabilities?.modelSelection && availableThinkingOptions.length > 0"
                  v-model="selectedThinkingLevel"
                  :options="availableThinkingOptions"
                  :disabled="isRunning"
                />
                <ContextUsageMeter
                  :usage="contextUsage"
                  :session-stats="sessionTokenStats"
                  :context-detail="contextDetail"
                />
              </template>

              <template #bar-right>
                <PromptPolishButton
                  :draft-text="messageText"
                  :conversation-context="polishConversationContext"
                  :attached-prompts="polishAttachedPrompts"
                  @confirm="(text) => { messageText = text; textareaRef?.focus() }"
                />
              </template>
            </ChatComposerFrame>
          </form>
          </div>
        </div>
      </div>

      <!-- Child Agent Session Inspector Dialog (opened from CollabSessionChatView) -->
      <el-dialog
        :model-value="Boolean(viewingChildSessionId)"
        width="840px"
        :title="viewingChildSessionId ? `协同子会话: ${viewingChildSessionId}` : ''"
        destroy-on-close
        @close="viewingChildSessionId = null"
      >
        <div v-if="viewingChildSessionId" class="h-[68vh] min-h-[420px] flex flex-col overflow-hidden">
          <SessionChatPanel
            :key="viewingChildSessionId"
            :project-id="props.projectId"
            :session-id="viewingChildSessionId"
            :hide-side-rail="true"
          />
        </div>
      </el-dialog>

      <!-- Delete Session Confirmation Dialog -->
      <el-dialog
        v-if="confirmingDelete"
        :model-value="confirmingDelete"
        title="删除会话"
        width="480px"
        destroy-on-close
        data-test="delete-session-dialog"
        @update:model-value="(val: boolean) => { if (!val) confirmingDelete = false }"
        @close="confirmingDelete = false"
      >
        <div class="confirm-content flex flex-col gap-3 py-1">
          <p class="confirm-title text-sm font-medium text-platform-text">
            确定删除{{ activeSession.isTemporary ? '临时任务' : '会话' }}「{{ activeSession.title || activeSession.id }}」吗？
          </p>
          <template v-if="activeSession.isTemporary">
            <el-checkbox v-model="deleteTempFiles" data-test="delete-temp-files-checkbox">
              同时删除任务目录及文件<span v-if="activeSession.tempFileCount && activeSession.tempFileCount > 0">（共 {{ activeSession.tempFileCount }} 个文件）</span>
            </el-checkbox>
            <p class="confirm-hint text-xs text-platform-text-muted">
              取消勾选后将仅删除任务记录，保留磁盘中的文件。
            </p>
          </template>
          <p v-else class="confirm-hint text-xs text-platform-text-muted">
            仅从平台列表移除；Agent 原生会话仍保留，重新扫描可能再次出现。
          </p>
          <p v-if="deleteError" class="confirm-error text-xs text-red-500" role="alert">{{ deleteError }}</p>
        </div>
        <template #footer>
          <div class="confirm-actions flex items-center justify-end gap-2">
            <el-button class="confirm-cancel" @click="confirmingDelete = false">
              取消
            </el-button>
            <el-button
              type="danger"
              class="confirm-delete"
              data-test="confirm-delete"
              :disabled="deleting"
              :loading="deleting"
              @click="removeSession"
            >
              {{ deleting ? '删除中…' : '删除' }}
            </el-button>
          </div>
        </template>
      </el-dialog>
    </template>
    <template v-else-if="loadError">
      <p class="empty" role="alert">{{ loadError }}</p>
      <RouterLink :to="{ name: 'home' }">返回工作台</RouterLink>
    </template>
    <template v-else-if="ready">
      <p class="empty">会话不存在或已被移除。</p>
      <RouterLink :to="{ name: 'home' }">返回工作台</RouterLink>
    </template>
    <p v-else class="loading">加载中…</p>

    <ImagePreviewModal
      :image="previewModalImage"
      :visible="previewModalImage !== null"
      @close="previewModalImage = null"
    />
  </section>
</template>

<style scoped src="./SessionChatPanel.css"></style>
