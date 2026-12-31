<script setup lang="ts">
// New session form for the right pane of the shell, laid out like the opencode
// new-session view: the project and the agent backend each occupy their own row
// (the backend as a segmented switch), a centered composer holds the first
// message, and its toolbar carries the model picker and the create action. A
// session names only an agent backend: the server reuses
// or starts the project's instance for that backend. The title is never
// entered here — the server derives it from the first message — so an
// optional message rides along with the create request and the waiting is
// visible on this form instead of a frozen composer. On success the shell
// navigates to the new session.
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useAgentsStore } from '../../../stores/agents'
import { useProjectsStore } from '../../../stores/projects'
import { useSessionsStore } from '../../../stores/sessions'
import { useWorktreesStore } from '../../../stores/worktrees'
import { usePromptsStore } from '../../../stores/prompts'
import { useDraftsStore } from '../../../stores/drafts'
import { useGroupsStore } from '../../../stores/groups'
import { useModelsStore } from '../../../stores/models'
import { useMcpStore } from '../../../stores/mcp'
import { clampToOptions } from '../../../shared/utils/thinkingLevels'
import ThinkingLevelSelect from '../../../shared/components/ThinkingLevelSelect.vue'
import {
  assembleComposerMessage,
  buildKnowledgeDocTags,
  isSlashCommandInput,
} from '../../../shared/utils/promptBlock'
import ComposerAttachmentTags, {
  type AttachedKnowledgeDocTag,
  type AttachedPromptTag,
  type AttachedSessionTag,
} from './ComposerAttachmentTags.vue'
import type { ModelInfo } from '../../../api/agents'
import {
  discardPrewarmSession,
  getSessionHistory,
  prewarmSession,
  type BackendId,
  type ImageAttachment,
  type PlatformCommand,
} from '../../../api/sessions'
import ContextLabelPicker, { type ContextPickerOption } from './ContextLabelPicker.vue'
import BackendIcon from '../../../shared/components/BackendIcon.vue'
import ModelSelect from './ModelSelect.vue'
import ComposerDropdown from './dropdown/ComposerDropdown.vue'
import { useComposerDropdown } from './dropdown/useComposerDropdown'
import { ProviderSlashSource } from './dropdown/sources/ProviderSlashSource'
import { WorkspaceFileSource } from './dropdown/sources/WorkspaceFileSource'
import { PromptMentionSource } from './dropdown/sources/PromptMentionSource'
import { SessionMentionSource } from './dropdown/sources/SessionMentionSource'
import { buildReferencedSessionTags, resolveSessionMentions } from './sessionMentionResolver'
import ComposerImageTray from './ComposerImageTray.vue'
import ChatComposerFrame from './ChatComposerFrame.vue'
import ComposerCommentCards from './ComposerCommentCards.vue'
import PromptPolishButton from './PromptPolishButton.vue'
import { buildAttachedPolishPrompts } from './polishContext'
import { useActivityPane } from '../pane/useActivityPane'
import { useWorkspaceDockStore } from '../../../stores/workspaceDock'
import { buildCodeCommentsMessage } from '../../../shared/utils/codeCommentBlock'
import type { CodeCommentCard } from '../../files/types'
import ImagePreviewModal from '../rendering/ImagePreviewModal.vue'
import { useAttachmentUploader } from './useAttachmentUploader'
import { useComposerKeyboard } from './useComposerKeyboard'

const props = withDefaults(
  defineProps<{
    projectId?: number
    hideSideRail?: boolean
  }>(),
  {
    hideSideRail: false,
  },
)

const emit = defineEmits<{
  created: [sessionId: string, projectId?: number]
  manage: [kind: 'register' | 'create', project: null]
}>()

const agents = useAgentsStore()
const projectsStore = useProjectsStore()
const sessions = useSessionsStore()
const worktreesStore = useWorktreesStore()
const promptsStore = usePromptsStore()
const draftsStore = useDraftsStore()
const groupsStore = useGroupsStore()
const modelsStore = useModelsStore()
const mcpStore = useMcpStore()
const workspaceDock = useWorkspaceDockStore()
const router = useRouter()
const route = useRoute()

// MCP tag for the new session: single select, defaults to built-in `global` ("默认").
const selectedMcpTag = ref<string>('global')

const mcpTagOptions = computed(() => {
  if (mcpStore.tagItems.length > 0) return mcpStore.tagItems
  return [
    {
      code: 'global',
      name: '默认',
      color: '',
      kind: 'system' as const,
      usageCount: 0,
      createdAt: '',
      updatedAt: '',
    },
  ]
})

const mcpTagPickerOptions = computed<ContextPickerOption<string>[]>(() =>
  mcpTagOptions.value.map((tag) => ({
    value: tag.code,
    label: tag.name,
  })),
)

function mcpTagDotStyle(code: string) {
  const item = mcpTagOptions.value.find((t) => t.code === code)
  if (code === 'global' && !item?.color) {
    return { backgroundColor: 'var(--color-accent)' }
  }
  if (item?.color) {
    return { backgroundColor: item.color }
  }
  return { backgroundColor: 'var(--color-text-muted)' }
}

const resolveRouteProjectId = (): number | null => {
  if (props.projectId !== undefined && props.projectId !== null) {
    return Number(props.projectId)
  }
  const param = route?.params?.projectId
  if (param !== undefined && param !== null && param !== '') {
    const num = Number(param)
    return isNaN(num) ? null : num
  }
  return null
}

// 新建会话使用单一全局缓存：输入内容与「已选项目」都保存在全局草稿里。
// 仅当路由显式携带项目（项目行按钮/直接链接）时才覆盖缓存中的项目选择。
const initialDraft = draftsStore.getNewSessionDraft(null)
const routeProjectId = resolveRouteProjectId()
const initialProjectId = routeProjectId ?? initialDraft.projectId ?? null
if (routeProjectId !== null && initialDraft.projectId !== routeProjectId) {
  draftsStore.setNewSessionDraft({ projectId: routeProjectId }, null)
}

let isRestoringDraft = false

const sessionMode = ref<'agent' | 'collab'>('agent')
const selectedGroupId = ref<number | null>(null)

const groupOptions = computed<ContextPickerOption<number>[]>(() => {
  return (groupsStore.groups ?? []).map((g) => ({
    value: g.id,
    label: g.name,
    sublabel: g.description || (g.orchestratorModel ? `中枢: ${g.orchestratorModel}` : undefined),
    tag: g.memberCount ? `${g.memberCount} 人` : undefined,
  }))
})

const selectedGroup = computed(() => {
  if (!selectedGroupId.value) return null
  return groupsStore.groupById(selectedGroupId.value) ?? null
})

const attachedRolePrompt = ref<AttachedPromptTag | null>(initialDraft.attachedRolePrompt ?? null)
const attachedFlowPrompt = ref<AttachedPromptTag | null>(initialDraft.attachedFlowPrompt ?? null)
const attachedSessions = ref<AttachedSessionTag[]>(
  Array.isArray(initialDraft.attachedSessions) ? [...initialDraft.attachedSessions] : [],
)
const attachedKnowledgeDocs = ref<AttachedKnowledgeDocTag[]>(
  Array.isArray(initialDraft.attachedKnowledgeDocs) ? [...initialDraft.attachedKnowledgeDocs] : [],
)
const isSlashMode = computed(() => isSlashCommandInput(messageText.value))

function attachPromptTag(prompt: { id: number; name: string; type: 'role' | 'flow'; content: string }) {
  const tag: AttachedPromptTag = {
    id: prompt.id,
    name: prompt.name,
    type: prompt.type,
    content: prompt.content,
  }
  if (prompt.type === 'role') {
    attachedRolePrompt.value = tag
  } else {
    attachedFlowPrompt.value = tag
  }
}

function removeRoleTag() {
  attachedRolePrompt.value = null
}

function removeFlowTag() {
  attachedFlowPrompt.value = null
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

const {
  sendShortcut,
  sendMenuOpen,
  sendShortcutHint,
  setShortcut: chooseSendShortcut,
} = useComposerKeyboard(() => void createSession())

function onSendMenuOpenChange(open: boolean) {
  sendMenuOpen.value = open
}

const composerHint = computed(
  () => `输入 / 使用命令，@ 引用文件或会话 · ${sendShortcutHint.value}`,
)

const textareaPlaceholder = computed(() => {
  if (sessionMode.value === 'collab') {
    return `输入协同任务目标与需求描述，将自动交由中控调度大脑分解并分派各专家协同推进… (${sendShortcutHint.value})`
  }
  if (attachedRolePrompt.value !== null || attachedFlowPrompt.value !== null) {
    return `输入的内容将追加在所选提示词之后发送给 Agent… (可选；${composerHint.value})`
  }
  return `描述会话，例如：帮我检查构建失败的原因… (${composerHint.value})`
})

const selectedProjectId = ref<number | null>(initialProjectId)
const selectedWorktreeId = ref<number>(
  routeProjectId !== null && initialDraft.projectId !== routeProjectId
    ? 0
    : (initialDraft.worktreeId ?? 0),
)

watch(
  [selectedProjectId, selectedWorktreeId],
  ([pId, wtId]) => {
    if (pId !== null) {
      draftsStore.setActiveNewSessionProject(Number(pId))
      workspaceDock.setSessionScope(Number(pId), wtId ?? 0)
    }
  },
  { immediate: true },
)

onActivated(() => {
  // 单个缓存实例被复用时，以全局草稿中的项目与输入内容为准，并清除上次残留的创建错误。
  sessions.createError = ''
  sessions.createErrorCode = ''
  const draft = draftsStore.getNewSessionDraft(null)
  const cachedProjectId = draft.projectId ?? null
  if (cachedProjectId !== selectedProjectId.value) {
    selectedProjectId.value = cachedProjectId
  }
  if ((draft.messageText ?? '') !== messageText.value) {
    messageText.value = draft.messageText ?? ''
  }
  if (selectedProjectId.value !== null) {
    workspaceDock.setSessionScope(Number(selectedProjectId.value), selectedWorktreeId.value ?? 0)
  }
})

const selectedProject = computed(() =>
  selectedProjectId.value === null ? undefined : projectsStore.byId(Number(selectedProjectId.value)),
)

const projectIsGit = computed(() => selectedProject.value?.isGit === true)

// Code Comment Cards in composer
const commentCards = ref<CodeCommentCard[]>(
  initialDraft.commentCards ? [...initialDraft.commentCards] : [],
)

watch(
  commentCards,
  (cards) => {
    if (isRestoringDraft) return
    draftsStore.setNewSessionDraft({ commentCards: cards }, null)
  },
  { deep: true },
)

watch(
  () => draftsStore.getNewSessionDraft(null).commentCards,
  (cards) => {
    const next = Array.isArray(cards) ? cards : []
    const changed =
      next.length !== commentCards.value.length ||
      next.some((c, idx) => c.id !== commentCards.value[idx]?.id)
    if (changed) {
      commentCards.value = [...next]
    }
  },
  { deep: true },
)

function onRemoveCodeComment(id: string) {
  commentCards.value = commentCards.value.filter((c) => c.id !== id)
}

const { previewCollapsed, setPreviewCollapsed } = useActivityPane()

function onLocateCodeComment(card: CodeCommentCard) {
  if (selectedProjectId.value === null) return
  workspaceDock.openFile({
    projectId: Number(selectedProjectId.value),
    worktreeId: selectedWorktreeId.value,
    path: card.filePath.replace(/\\/g, '/').replace(/^\/+/, ''),
    mode: 'view',
    initialLine: card.startLine,
  })
  if (previewCollapsed.value) {
    setPreviewCollapsed(false)
  }
}

const projectWorktrees = computed(() =>
  selectedProjectId.value === null ? [] : worktreesStore.forProject(Number(selectedProjectId.value)),
)

const worktreeOptions = computed<ContextPickerOption<number>[]>(() => {
  const project = selectedProject.value
  const options: ContextPickerOption<number>[] = [
    {
      value: 0,
      label: '主工作区',
      sublabel: project?.path,
      tag: 'main',
    },
  ]
  for (const worktree of projectWorktrees.value) {
    options.push({
      value: worktree.id,
      label: worktree.branch,
      sublabel: worktree.available ? worktree.path : `${worktree.path}（路径缺失）`,
      tag: worktree.available ? 'worktree' : '路径缺失',
      disabled: !worktree.available,
    })
  }
  return options
})

const worktreeFooterText = computed(() => {
  if (projectWorktrees.value.length === 0) return '暂无额外工作树'
  return `共 ${projectWorktrees.value.length + 1} 个工作树`
})

// A restored draft may name a worktree that was removed or belongs to a
// non-git project: fall back to the main checkout rather than sending an id
// the server must reject.
function clampWorktreeSelection() {
  if (!projectIsGit.value || selectedWorktreeId.value === 0) {
    selectedWorktreeId.value = 0
    return
  }
  const exists = projectWorktrees.value.some(
    (entry) => entry.id === selectedWorktreeId.value && entry.available,
  )
  if (!exists) selectedWorktreeId.value = 0
}

watch(selectedProjectId, (id) => {
  if (id === null) {
    selectedWorktreeId.value = 0
    return
  }
  if (projectsStore.byId(Number(id))?.isGit) {
    void worktreesStore.load(Number(id)).then(clampWorktreeSelection)
  } else {
    selectedWorktreeId.value = 0
  }
})

watch(projectWorktrees, clampWorktreeSelection)

watch(projectIsGit, (isGit) => {
  if (!isGit) {
    selectedWorktreeId.value = 0
    return
  }
  if (selectedProjectId.value !== null) {
    void worktreesStore.load(Number(selectedProjectId.value)).then(clampWorktreeSelection)
  }
})

const projectOptions = computed<ContextPickerOption<number>[]>(() => {
  return (projectsStore.projects ?? []).map((p) => ({
    value: p.id,
    label: p.name,
    sublabel: p.path,
    tag: p.isGit ? 'git' : undefined,
    tagTone: p.isGit ? 'git' : undefined,
  }))
})

const projectFooterText = computed(() => {
  const count = projectsStore.projects?.length ?? 0
  return `共 ${count} 个项目`
})

function onClearProject() {
  selectedProjectId.value = null
  selectedWorktreeId.value = 0
  if (selectedBackend.value !== '' && selectedBackend.value !== 'builtin') {
    selectedBackend.value = defaultSelectableBackend()
    selectedModel.value = ''
    modelOk.value = false
  }
}

function onManageWorktrees() {
  if (selectedProjectId.value === null) return
  void router.push({
    name: 'project-settings',
    params: { projectId: String(selectedProjectId.value) },
  })
}

// 三个下拉的「输入即过滤 + 命中高亮 + 两行选项 + 触发器次级说明」整套契约由
// shared/components/SearchableSelect.vue 负责（关键词一份一射，状态在组件内部），
// 这里只准备各自的 SelectOption 列表。

// A kept-alive panel keeps its watchers while another page is shown; it must
// not follow route changes made for that page. 只有显式携带项目的
// session-new 路由才覆盖项目选择；global 路由保留全局缓存里的项目。
const isNewSessionRouteActive = () =>
  route?.name === 'session-new' || route?.name === 'session-new-global'

watch(
  () => [route?.name, route?.params?.projectId],
  () => {
    if (!isNewSessionRouteActive()) return
    if (route?.name !== 'session-new') return
    const raw = route?.params?.projectId
    if (raw === undefined || raw === null || raw === '') return
    const num = Number(raw)
    if (!isNaN(num) && selectedProjectId.value !== num) {
      selectedProjectId.value = num
    }
  },
)

const selectedBackend = ref<BackendId | ''>('')
const messageText = ref(initialDraft.messageText ?? '')
const selectedModel = ref('')
const activeModelInfo = ref<ModelInfo | null>(null)
const selectedThinkingLevel = ref('')

const availableThinkingOptions = computed<string[]>(() => {
  const info = activeModelInfo.value
  if (!info) return []
  if (selectedBackend.value === 'builtin') {
    return info.reasoning ? (info.thinkingLevels ?? info.variants ?? []) : []
  }
  return info.variants ?? []
})

watch(
  [activeModelInfo, () => selectedBackend.value, () => modelsStore.defaultThinkingLevel],
  ([info, backend, globalDefault]) => {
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
    const preferredFromHash = selectedModel.value.includes('#')
      ? selectedModel.value.slice(selectedModel.value.lastIndexOf('#') + 1)
      : ''
    const preferred =
      preferredFromHash ||
      (selectedThinkingLevel.value && opts.includes(selectedThinkingLevel.value)
        ? selectedThinkingLevel.value
        : '') ||
      info?.defaultThinkingLevel ||
      (backend === 'builtin' ? globalDefault : opts[0])
    selectedThinkingLevel.value = clampToOptions(opts, preferred)
  },
  { immediate: true },
)

onMounted(() => {
  if (!modelsStore.services.length) {
    void modelsStore.loadDefaults()
  }
})
const modelOk = ref(false)
const modelFailed = ref(false)
const modelIntersectionEmpty = ref(false)
const creating = ref(false)
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const toolNotice = ref('')

// Prewarmed draft session state (Option B: pre-open on capable backends like ACP).
const prewarmDraftId = ref('')
const prewarmProjectId = ref<number | null>(null)
const prewarmModels = ref<ModelInfo[] | undefined>(undefined)
const prewarmCommands = ref<PlatformCommand[] | undefined>(undefined)
const prewarmLoading = ref(false)
let prewarmToken = 0

async function discardActivePrewarm() {
  const draftId = prewarmDraftId.value
  const projId = prewarmProjectId.value ?? selectedProjectId.value
  prewarmDraftId.value = ''
  prewarmProjectId.value = null
  if (draftId && projId) {
    try {
      await discardPrewarmSession(Number(projId), draftId)
    } catch {
      // Best-effort cleanup
    }
  }
}

async function runPrewarmIfSupported() {
  const token = ++prewarmToken
  const projId = selectedProjectId.value
  const backend = selectedBackend.value
  const wtId = projectIsGit.value && selectedWorktreeId.value > 0 ? selectedWorktreeId.value : 0
  const caps = selectedCapabilities.value

  if (
    sessionMode.value !== 'agent' ||
    projId === null ||
    backend === '' ||
    !selectedEnabled.value ||
    !caps?.sessionPrewarm
  ) {
    prewarmModels.value = undefined
    prewarmCommands.value = undefined
    prewarmLoading.value = false
    modelIntersectionEmpty.value = false
    await discardActivePrewarm()
    return
  }

  const prevDraft = prewarmDraftId.value
  prewarmDraftId.value = ''
  prewarmProjectId.value = null
  prewarmLoading.value = true
  try {
    const res = await prewarmSession(Number(projId), {
      backend,
      worktreeId: wtId,
      ...(prevDraft ? { previousDraftId: prevDraft } : {}),
    })
    if (token !== prewarmToken) {
      if (res.draftId) {
        void discardPrewarmSession(Number(projId), res.draftId).catch(() => {})
      }
      return
    }
    if (res.supported && res.draftId) {
      prewarmDraftId.value = res.draftId
      prewarmProjectId.value = Number(projId)
      prewarmModels.value = res.models ?? []
      prewarmCommands.value = res.commands ?? []
      if (selectedModel.value === '' && res.defaultModel) {
        selectedModel.value = res.defaultModel
      }
    } else {
      prewarmModels.value = undefined
      prewarmCommands.value = undefined
    }
  } catch {
    if (token !== prewarmToken) return
    prewarmModels.value = undefined
    prewarmCommands.value = undefined
  } finally {
    if (token === prewarmToken) {
      prewarmLoading.value = false
    }
  }
}

watch(selectedProjectId, (newId, oldId) => {
  if (newId === null && selectedBackend.value !== '' && selectedBackend.value !== 'builtin') {
    selectedBackend.value = defaultSelectableBackend()
    selectedModel.value = ''
    modelOk.value = false
  }
  // 切换项目不得改动 Agent 选择与输入框全局内容；只同步项目选择、工作树与路由。
  if (newId !== oldId) {
    selectedWorktreeId.value = 0
  }
  draftsStore.setNewSessionDraft(
    {
      projectId: newId === null ? null : Number(newId),
      worktreeId: selectedWorktreeId.value ?? 0,
    },
    null,
  )
  if (newId && projectsStore.byId(Number(newId))?.isGit) {
    void worktreesStore.load(Number(newId)).then(clampWorktreeSelection)
  } else {
    selectedWorktreeId.value = 0
  }

  if (isNewSessionRouteActive() && router && typeof router.replace === 'function') {
    if (newId !== null) {
      if (route?.name !== 'session-new' || Number(route?.params?.projectId) !== Number(newId)) {
        void router.replace({
          name: 'session-new',
          params: { projectId: String(newId) },
        })
      }
    } else if (route?.name !== 'session-new-global') {
      void router.replace({ name: 'session-new-global' })
    }
  }
})

watch(
  () => draftsStore.getNewSessionDraft(null).projectId,
  (projectId) => {
    const next = projectId ?? null
    if (next !== selectedProjectId.value) selectedProjectId.value = next
  },
)

watch(messageText, (val) => {
  if (isRestoringDraft) return
  draftsStore.setNewSessionDraft({ messageText: val }, null)
})

watch(
  () => draftsStore.getNewSessionDraft(null).messageText,
  (val) => {
    const next = val ?? ''
    if (next !== messageText.value) messageText.value = next
  },
)

watch(
  [attachedRolePrompt, attachedFlowPrompt, attachedSessions, attachedKnowledgeDocs],
  ([role, flow, refs, knowledgeDocs]) => {
    if (isRestoringDraft) return
    draftsStore.setNewSessionDraft(
      {
        attachedRolePrompt: role,
        attachedFlowPrompt: flow,
        attachedSessions: refs,
        attachedKnowledgeDocs: knowledgeDocs,
      },
      null,
    )
  },
  { deep: true },
)

watch(selectedWorktreeId, (val) => {
  if (isRestoringDraft) return
  draftsStore.setNewSessionDraft({ worktreeId: val }, null)
})

const selectedCapabilities = computed(() =>
  selectedBackend.value === '' ? null : agents.capabilitiesFor(selectedBackend.value),
)

const selectedEnabled = computed(
  () => selectedBackend.value !== '' && agents.backendEnabledFor(selectedBackend.value),
)

watch(
  () => [
    sessionMode.value,
    selectedProjectId.value,
    selectedWorktreeId.value,
    selectedBackend.value,
    selectedCapabilities.value?.sessionPrewarm,
    selectedEnabled.value,
  ],
  () => {
    void runPrewarmIfSupported()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  ++prewarmToken
  void discardActivePrewarm()
})

// Dropdown autocomplete for slash commands, workspace files (@) and session mentions (@)
const dropdown = useComposerDropdown({
  sources: [
    new ProviderSlashSource(
      () => selectedProjectId.value ?? 0,
      () => '',
      () => selectedBackend.value || '',
      () => selectedWorktreeId.value,
      () => prewarmCommands.value,
    ),
    new WorkspaceFileSource(
      () => selectedProjectId.value ?? 0,
      () => selectedWorktreeId.value,
    ),
    new PromptMentionSource(
      () => promptsStore.prompts ?? [],
      () => true,
      attachPromptTag,
    ),
    // Session references query the project's live backend session list and are
    // gated by the selected backend's sessionReference capability.
    new SessionMentionSource(
      () => selectedProjectId.value ?? 0,
      () => '',
      attachSessionTag,
      () => sessionMode.value !== 'collab' && selectedCapabilities.value?.sessionReference === true,
    ),
  ],
  text: messageText,
  onApplyText: (newText, newCursor) => {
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

function interceptComposerKeydown(event: KeyboardEvent) {
  // 交给 frame 的 interceptKeydown：补全浮层优先取用方向键 / Enter / Esc。
  return dropdown.onKeydown(event)
}

function onComposerReady(element: HTMLTextAreaElement) {
  textareaRef.value = element
}

// Image and file attachment support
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
  initialImages: initialDraft.attachedImages,
  onNotice: (msg) => {
    toolNotice.value = msg
  },
})

watch(
  attachedImages,
  (val) => {
    if (isRestoringDraft) return
    draftsStore.setNewSessionDraft({ attachedImages: val }, null)
  },
  { deep: true },
)

function onFileInput(event: Event) {
  handleFileInput(event, (snippet) => {
    const prefix = messageText.value.trim() ? '\n\n' : ''
    messageText.value += `${prefix}${snippet}`
  })
}

function onDrop(event: DragEvent) {
  handleDrop(event, (snippet) => {
    const prefix = messageText.value.trim() ? '\n\n' : ''
    messageText.value += `${prefix}${snippet}`
  })
}

const hasContent = computed(
  () =>
    messageText.value.trim() !== '' ||
    attachedImages.value.length > 0 ||
    commentCards.value.length > 0 ||
    (!isSlashMode.value &&
      (attachedRolePrompt.value !== null ||
        attachedFlowPrompt.value !== null ||
        attachedSessions.value.length > 0 ||
        attachedKnowledgeDocs.value.length > 0)),
)

// A first message that needs a model (the backend supports choosing one) waits
// for the model list, which is always available: a backend's catalog is scoped to
// the project, not to a running instance, so creating the very first session of a
// project can still name a model. Until the list arrives the create is held back
// rather than silently sending on the backend's default model.
const firstMessageReady = computed(() => {
  if (!hasContent.value) return true
  if (!selectedCapabilities.value?.modelSelection) return true
  if (modelOk.value && selectedModel.value !== '') return true
  if (modelFailed.value) return true
  return false
})

// Only platform-enabled backends may be chosen for a new session. The server also
// enforces this, and disabled backends are not offered in the switch at all.
const selectableBackends = computed(() => agents.backends.filter((entry) => entry.enabled !== false))

const sortedBackends = computed(() =>
  [...selectableBackends.value].sort((a, b) => a.order - b.order),
)

const agentOptions = computed<ContextPickerOption<string>[]>(() =>
  sortedBackends.value.map((entry) => {
    const isExternalLocked =
      selectedProjectId.value === null && entry.backend !== 'builtin'
    return {
      value: entry.backend,
      label: entry.label || entry.backend,
      sublabel: isExternalLocked ? '需先选择项目' : undefined,
      disabled: isExternalLocked,
      backend: entry.backend,
      testId: `agent-option-${entry.backend}`,
    }
  }),
)

const selectedAgentModelValue = computed<string | null>(() =>
  selectedBackend.value === '' ? null : selectedBackend.value,
)

function onPickBackend(backend: string) {
  if (selectedProjectId.value === null && backend !== 'builtin') {
    toolNotice.value = '使用外部 Agent 需先选择项目'
    return
  }
  selectBackend(backend as BackendId)
}

function defaultSelectableBackend(): BackendId | '' {
  if (selectableBackends.value.some((entry) => entry.backend === 'builtin')) {
    return 'builtin'
  }
  return sortedBackends.value[0]?.backend ?? ''
}

// A disabled backend may no longer be chosen: fall back to the default selectable one.
watch(selectableBackends, (list) => {
  if (selectedBackend.value === '') return
  if (!list.some((entry) => entry.backend === selectedBackend.value)) {
    selectedBackend.value = defaultSelectableBackend()
    selectedModel.value = ''
    modelOk.value = false
  }
})

const canCreate = computed(() => {
  if (creating.value) return false
  if (sessionMode.value === 'collab') {
    return selectedProjectId.value !== null && selectedGroupId.value !== null && hasContent.value
  }
  if (selectedProjectId.value === null && selectedBackend.value !== 'builtin') {
    return false
  }
  return (
    selectedBackend.value !== '' &&
    selectedEnabled.value &&
    firstMessageReady.value
  )
})

const createLabel = computed(() => {
  if (creating.value) return sessionMode.value === 'collab' ? '启动中…' : '创建中…'
  if (sessionMode.value === 'collab') return '创建并启动协同'
  return hasContent.value ? '创建并开始对话' : '新建会话'
})

// 关联项目与协同团队现在都可能空着，发送按钮的 title 要说清缺的是哪一项，
// 否则按钮只是按不下去，用户以为坏了。
const createBlockReason = computed(() => {
  if (creating.value) return ''
  if (sessionMode.value === 'collab') {
    if (selectedProjectId.value === null) return '请先选择关联的项目'
    if (selectedGroupId.value === null) return '请先选择协同团队'
    if (!hasContent.value) return '请输入协同任务目标'
    return ''
  }
  if (selectedProjectId.value === null && selectedBackend.value !== 'builtin') {
    return '未选择项目时仅支持使用内置 Agent'
  }
  if (selectedBackend.value === '' || !selectedEnabled.value) return '请先选择可用的 Agent'
  if (!firstMessageReady.value) return '请输入首条消息（或等模型列表就绪）'
  return ''
})

const sendTitle = computed(() =>
  createBlockReason.value || (sendShortcut.value === 'enter' ? '发送 (Enter)' : '发送 (Ctrl+Enter)'),
)

onMounted(async () => {
  void promptsStore.loadPrompts()
  void mcpStore.loadTags()
  // 协同团队同样不替用户挑：自动选中第一个团队会让协同会话静默建到没选过的团队上。
  void groupsStore.loadGroups().catch(() => {})
  await agents.loadBackends()
  if (Array.isArray(projectsStore.projects) && projectsStore.projects.length === 0) {
    await projectsStore.load()
  }
  if (
    selectedBackend.value === '' ||
    !selectableBackends.value.some((entry) => entry.backend === selectedBackend.value)
  ) {
    selectedBackend.value = defaultSelectableBackend()
  }
  textareaRef.value?.focus()
})

function selectBackend(backend: BackendId) {
  if (!agents.backendEnabledFor(backend)) return
  if (selectedBackend.value === backend) return
  selectedBackend.value = backend
  selectedModel.value = ''
  modelOk.value = false
}

// The panel can stay mounted after a session is created (kept alive), so the
// composer's own state is cleared too, not only the stored draft.
function resetComposer() {
  isRestoringDraft = true
  messageText.value = ''
  attachedImages.value = []
  commentCards.value = []
  attachedRolePrompt.value = null
  attachedFlowPrompt.value = null
  attachedSessions.value = []
  attachedKnowledgeDocs.value = []
  selectedMcpTag.value = 'global'
  selectedBackend.value = defaultSelectableBackend()
  selectedModel.value = ''
  modelOk.value = false
  void nextTick(() => {
    isRestoringDraft = false
  })
}

async function createSession() {
  const targetProjectId = selectedProjectId.value

  if (sessionMode.value === 'collab') {
    if (!targetProjectId) {
      toolNotice.value = '请先选择关联的项目'
      return
    }
    if (!selectedGroupId.value) {
      toolNotice.value = '请先选择协同团队'
      return
    }
    const rawText = messageText.value.trim()
    if (!rawText) {
      toolNotice.value = '请输入协同任务目标'
      return
    }
    creating.value = true
    toolNotice.value = ''
    try {
      let finalPrompt: string
      if (isSlashCommandInput(rawText)) {
        finalPrompt = messageText.value
      } else {
        const textToSend = await resolveSessionMentions(targetProjectId, rawText, (targetId, options) =>
          getSessionHistory(targetProjectId, targetId, options),
        )
        const textWithCards = buildCodeCommentsMessage(commentCards.value, textToSend)
        const sessionContexts: string[] = []
        const knowledgeContexts =
          attachedKnowledgeDocs.value.length > 0
            ? buildKnowledgeDocTags(attachedKnowledgeDocs.value)
            : []
        finalPrompt = assembleComposerMessage({
          role: attachedRolePrompt.value,
          flow: attachedFlowPrompt.value,
          userText: textWithCards,
          sessionContexts,
          knowledgeContexts,
        })
      }

      const res = await groupsStore.createCollabSession(selectedGroupId.value, {
        projectId: targetProjectId,
        worktreeId: projectIsGit.value && selectedWorktreeId.value > 0 ? selectedWorktreeId.value : 0,
        prompt: finalPrompt,
      })
      creating.value = false
      if (res && res.session) {
        const sessionId = res.session.id || (res.session as any).ID
        draftsStore.clearNewSessionDraft(null)
        resetComposer()
        emit('created', sessionId, targetProjectId)
      }
    } catch (err: any) {
      creating.value = false
      toolNotice.value = err?.message || '创建协同会话失败'
    }
    return
  }

  if (targetProjectId === null && selectedBackend.value !== 'builtin') {
    toolNotice.value = '未选择项目时仅支持使用内置 Agent'
    return
  }
  if (selectedBackend.value === '' || creating.value || !selectedEnabled.value) return
  if (!firstMessageReady.value) return
  creating.value = true
  toolNotice.value = ''
  const rawText = messageText.value.trim()
  let textToSend = ''
  let finalMessage = ''
  if (isSlashCommandInput(rawText)) {
    textToSend = messageText.value
    finalMessage = messageText.value
  } else {
    textToSend =
      rawText !== '' && targetProjectId !== null
        ? await resolveSessionMentions(targetProjectId, rawText, (targetId, options) =>
            getSessionHistory(targetProjectId, targetId, options),
          )
        : rawText
    const textWithCards = buildCodeCommentsMessage(commentCards.value, textToSend)
    const sessionContexts =
      attachedSessions.value.length > 0 && selectedCapabilities.value?.sessionReference === true
        ? buildReferencedSessionTags(attachedSessions.value)
        : []
    const knowledgeContexts =
      attachedKnowledgeDocs.value.length > 0
        ? buildKnowledgeDocTags(attachedKnowledgeDocs.value)
        : []
    finalMessage = assembleComposerMessage({
      role: attachedRolePrompt.value,
      flow: attachedFlowPrompt.value,
      userText: textWithCards,
      sessionContexts,
      knowledgeContexts,
    })
  }
  // The model is part of the session's identity, not only of its first turn, so
  // it rides the create request even when no message is sent: the session is
  // created on the model the user saw, and the conversation opens on it.
  const withModel =
    selectedCapabilities.value?.modelSelection === true &&
    modelOk.value &&
    selectedModel.value !== ''
  const draftToPromote = prewarmDraftId.value
  const promotedCommands = prewarmCommands.value ? [...prewarmCommands.value] : undefined
  const rawBaseModel = selectedModel.value.includes('#')
    ? selectedModel.value.slice(0, selectedModel.value.lastIndexOf('#'))
    : selectedModel.value
  const effectiveThinking =
    availableThinkingOptions.value.length > 0 ? selectedThinkingLevel.value : ''
  const wireModel =
    selectedBackend.value !== 'builtin' && effectiveThinking
      ? `${rawBaseModel}#${effectiveThinking}`
      : rawBaseModel
  const created = await sessions.createSession(
    targetProjectId,
    {
      backend: selectedBackend.value,
      ...(projectIsGit.value && selectedWorktreeId.value > 0
        ? { worktreeId: selectedWorktreeId.value }
        : {}),
      ...(finalMessage !== '' ? { message: finalMessage } : {}),
      rawMessage: rawText,
      ...(withModel ? { model: wireModel } : {}),
      ...(withModel && effectiveThinking ? { thinkingLevel: effectiveThinking } : {}),
      ...(attachedImages.value.length > 0 ? { images: attachedImages.value } : {}),
      ...(selectedMcpTag.value ? { mcpTags: [selectedMcpTag.value] } : {}),
      ...(draftToPromote ? { draftId: draftToPromote } : {}),
    },
    // A failed first message re-opens the composer with the user's own text
    // only, never the prompt block that rides in front of it.
    { userMessage: textToSend },
  )
  creating.value = false
  if (created) {
    if (draftToPromote && prewarmDraftId.value === draftToPromote) {
      prewarmDraftId.value = ''
      prewarmProjectId.value = null
      prewarmCommands.value = undefined
    }
    if (draftToPromote && promotedCommands && promotedCommands.length > 0) {
      sessions.setSessionCommandsCache(created.id, promotedCommands)
    }
    draftsStore.clearNewSessionDraft(null)
    resetComposer()
    emit('created', created.id, created.projectId)
  }
}
</script>

<template>
  <div class="new-session-layout" data-test="new-session-layout">
    <div class="new-session-main">
      <section class="new-session" aria-label="新建会话">
    <div class="new-session-inner">
      <div class="new-session-header flex items-center justify-between mb-4">
        <div>
          <h1>新建会话</h1>
          <p class="subtitle">描述你要做的事；不选项目将自动创建临时任务目录（仅支持内置 Agent）</p>
        </div>
        <div class="session-mode-switch-group">
          <div class="mode-switch" role="tablist" aria-label="会话模式">
            <button
              type="button"
              class="mode-btn"
              :class="{ 'is-active': sessionMode === 'agent' }"
              role="tab"
              :aria-selected="sessionMode === 'agent' ? 'true' : 'false'"
              data-test="mode-agent"
              @click="sessionMode = 'agent'"
            >
              会话
            </button>
            <button
              type="button"
              class="mode-btn"
              :class="{ 'is-active': sessionMode === 'collab' }"
              role="tab"
              :aria-selected="sessionMode === 'collab' ? 'true' : 'false'"
              data-test="mode-collab"
              @click="sessionMode = 'collab'"
            >
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6">
                <circle cx="8" cy="8" r="2.8" />
                <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" />
              </svg>
              <span>协同</span>
            </button>
          </div>
        </div>
      </div>

      <form class="create-session" @submit.prevent="createSession">
        <div
          v-if="sessionMode === 'collab' && selectedGroup"
          class="collab-summary"
          data-test="collab-summary"
        >
          <div class="collab-summary-left">
            <span class="collab-status-dot" />
            <span class="collab-summary-name">{{ selectedGroup.name }}</span>
            <span class="collab-summary-meta font-mono">中枢: {{ selectedGroup.orchestratorModel }}</span>
          </div>
          <span class="collab-summary-meta font-mono">
            {{ selectedGroup.memberCount }} 位协同专家 · 自动执行
          </span>
        </div>

        <ChatComposerFrame
          v-model="messageText"
          input-id="first-message"
          label="会话描述"
          :placeholder="textareaPlaceholder"
          :min-lines="5"
          :max-lines="10"
          :can-send="canCreate"
          :send-label="creating ? '创建中…' : '发送'"
          :send-title="sendTitle"
          :send-shortcut="sendShortcut"
          :send-menu-open="sendMenuOpen"
          :intercept-keydown="interceptComposerKeydown"
          @update:send-menu-open="onSendMenuOpenChange"
          @set-shortcut="chooseSendShortcut"
          @submit="createSession"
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
              :role-prompt="attachedRolePrompt"
              :flow-prompt="attachedFlowPrompt"
              :sessions="attachedSessions"
              :knowledge-docs="attachedKnowledgeDocs"
              :disabled-by-slash="isSlashMode"
              @remove-role="removeRoleTag"
              @remove-flow="removeFlowTag"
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
              v-if="sessionMode === 'agent' && selectedCapabilities?.modelSelection && selectedBackend !== ''"
              v-model="selectedModel"
              :key="selectedBackend"
              :backend="selectedBackend"
              :model-selection="true"
              :live-models="prewarmModels"
              :prewarm-loading="prewarmLoading"
              @selected-model="activeModelInfo = $event"
              @status="modelOk = $event"
              @failed="modelFailed = $event"
              @intersection-empty="modelIntersectionEmpty = $event"
            />
            <ThinkingLevelSelect
              v-if="sessionMode === 'agent' && selectedCapabilities?.modelSelection && availableThinkingOptions.length > 0"
              v-model="selectedThinkingLevel"
              :options="availableThinkingOptions"
            />
          </template>

          <template #bar-right>
            <PromptPolishButton
              :draft-text="messageText"
              :attached-prompts="buildAttachedPolishPrompts(attachedRolePrompt, attachedFlowPrompt)"
              @confirm="(text) => { messageText = text; textareaRef?.focus() }"
            />
          </template>
        </ChatComposerFrame>

        <div class="context-picker-row" aria-label="会话上下文选择" data-test="context-picker-row">
          <div class="context-picker-left">
            <ContextLabelPicker
              v-model="selectedProjectId"
              :options="projectOptions"
              placeholder="项目"
              search-placeholder="搜索项目名称或路径…"
              no-data-text="暂无可选项目"
              mono-sub
              clearable
              :footer-text="projectFooterText"
              :footer-action-label="Array.isArray(projectsStore.projects) && projectsStore.projects.length === 0 ? '新建项目' : undefined"
              placement="top"
              data-test="project-select"
              aria-label="选择项目"
              @clear="onClearProject"
              @footer-action="emit('manage', 'create', null)"
            >
              <template #icon>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                  <path d="M2 4a1 1 0 0 1 1-1h3.5l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4z" />
                </svg>
              </template>
            </ContextLabelPicker>

            <template v-if="projectIsGit">
              <span class="picker-sep" aria-hidden="true">/</span>
              <div class="worktree-picker-wrap" data-test="worktree-selector">
                <ContextLabelPicker
                  v-model="selectedWorktreeId"
                  :options="worktreeOptions"
                  placeholder="主工作区"
                  search-placeholder="搜索分支或路径…"
                  no-data-text="没有匹配的工作树"
                  mono-sub
                  :footer-text="worktreeFooterText"
                  footer-action-label="管理工作树"
                  placement="top"
                  data-test="worktree-select"
                  aria-label="选择工作树"
                  @footer-action="onManageWorktrees"
                >
                  <template #icon>
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                      <circle cx="4.5" cy="4" r="1.7" />
                      <circle cx="4.5" cy="12" r="1.7" />
                      <circle cx="11.5" cy="5.5" r="1.7" />
                      <path d="M4.5 5.7v4.6M11.5 7.2c0 2.8-3.8 2.8-7 2.8" />
                    </svg>
                  </template>
                </ContextLabelPicker>
              </div>
            </template>
          </div>

          <div class="context-picker-right">
            <div
              v-if="sessionMode === 'agent' && mcpTagOptions.length > 0"
              class="mcp-tags-picker-wrap"
            >
              <ContextLabelPicker
                v-model="selectedMcpTag"
                :options="mcpTagPickerOptions"
                placeholder="默认"
                search-placeholder="搜索 MCP 标签…"
                no-data-text="没有匹配的标签"
                :show-search="mcpTagOptions.length > 6"
                compact
                align="right"
                placement="top"
                data-test="mcp-tags-picker"
                aria-label="选择本次会话注入的 MCP 工具标签"
              >
                <template #icon="{ selected }">
                  <span
                    class="inline-block w-2 h-2 rounded-full"
                    :style="mcpTagDotStyle(selected?.value || selectedMcpTag || 'global')"
                  />
                </template>
                <template #option-icon="{ option }">
                  <span
                    class="inline-block w-2 h-2 rounded-full"
                    :style="mcpTagDotStyle(option.value)"
                  />
                </template>
              </ContextLabelPicker>
            </div>

            <ContextLabelPicker
              v-if="sessionMode === 'agent'"
              :model-value="selectedAgentModelValue"
              :options="agentOptions"
              :placeholder="agents.backendsLoaded ? 'Agent' : '加载中…'"
              search-placeholder="搜索 Agent…"
              no-data-text="没有匹配的 Agent"
              compact
              align="right"
              placement="top"
              data-test="agent-picker"
              aria-label="选择 Agent"
              @update:model-value="onPickBackend"
            >
              <template #icon="{ selected }">
                <BackendIcon
                  v-if="selected?.backend"
                  :backend="selected.backend as BackendId"
                  size="sm"
                />
                <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                  <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
                  <path d="M5.5 7l1.8 1.5L5.5 10M8.5 10h2.5" />
                </svg>
              </template>
              <template #option-icon="{ option }">
                <BackendIcon
                  v-if="option.backend"
                  :backend="option.backend as BackendId"
                  size="sm"
                />
              </template>
            </ContextLabelPicker>

            <ContextLabelPicker
              v-else
              v-model="selectedGroupId"
              :options="groupOptions"
              placeholder="协同团队"
              search-placeholder="搜索协同团队…"
              no-data-text="没有匹配的协同团队"
              align="right"
              placement="top"
              data-test="group-select"
              aria-label="选择协同团队"
            >
              <template #icon>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
                  <circle cx="8" cy="8" r="2.8" />
                  <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" />
                </svg>
              </template>
            </ContextLabelPicker>
          </div>
        </div>

        <div
          v-if="sessionMode === 'collab' && (groupsStore.groups ?? []).length === 0 && !groupsStore.loading"
          class="hint"
        >
          暂无协同团队，可前往 <RouterLink to="/org/teams">AI 团队</RouterLink> 创建。
        </div>
        <div
          v-if="Array.isArray(projectsStore.projects) && projectsStore.projects.length === 0"
          class="no-projects-hint"
          data-test="no-projects-hint"
        >
          <span>暂无可用项目：</span>
          <button
            type="button"
            class="btn-proj-link"
            data-test="btn-create-project"
            @click="emit('manage', 'create', null)"
          >
            新建项目
          </button>
        </div>

        <p v-if="toolNotice" class="notice-bar" role="status">{{ toolNotice }}</p>
        <p v-if="hasContent && !firstMessageReady" class="hint" data-test="model-required-hint">
          模型列表尚未就绪，暂时无法发送首条消息。
        </p>
        <p v-if="modelIntersectionEmpty" class="hint" data-test="model-intersection-empty-hint">
          平台已启用模型与后端当前可用模型无交集，请前往
          <RouterLink :to="{ name: 'agents' }" data-test="model-refresh-link">Agent 设置</RouterLink>
          刷新或启用模型。
        </p>

        <!-- A refused session usually means the machine-wide service is not running.
             The platform will not start it for you, so the refusal says where to. -->
        <p v-if="sessions.createError" class="page-error" role="alert" data-test="new-session-error">
          {{ sessions.createError }}
          <RouterLink
            v-if="sessions.createErrorCode === 'service_not_running'"
            :to="{ name: 'agents' }"
            data-test="new-session-service-link"
            >前往 Agent 配置</RouterLink
          >
        </p>
      </form>
    </div>

    <ImagePreviewModal
      v-if="previewModalImage"
      :image="previewModalImage"
      :visible="true"
      @close="previewModalImage = null"
    />
      </section>
    </div>
  </div>
</template>

<style scoped>
.new-session-layout {
  display: flex;
  flex-direction: row;
  height: 100%;
  width: 100%;
  overflow: hidden;
  position: relative;
}

.new-session-main {
  flex: 1 1 0%;
  min-width: 0;
  height: 100%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.new-session {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 2rem 1rem;
  min-height: 100%;
  box-sizing: border-box;
}

.new-session-inner {
  width: min(48rem, 100%);
  margin: auto 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.new-session h1 {
  font-size: 1.25rem;
  font-weight: 600;
  letter-spacing: -0.02em;
  margin: 0;
  text-align: left;
}

.subtitle {
  margin: 0.25rem 0 0.75rem;
  text-align: left;
  color: var(--color-text-muted);
  font-size: 0.75rem;
}

.mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--color-border-strong);
  border-radius: calc(var(--radius) + 1px);
  background: var(--color-surface-muted);
  user-select: none;
}

.mode-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-size-12);
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s ease-out, background-color 0.12s ease-out, border-color 0.12s ease-out;
}

.mode-btn:hover {
  color: var(--color-text);
}

.mode-btn.is-active {
  background: var(--color-surface);
  border-color: var(--color-border-strong);
  color: var(--color-text);
}

.collab-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  font-size: var(--text-size-12);
}

.collab-summary-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.collab-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--color-accent);
  flex-shrink: 0;
}

.collab-summary-name {
  font-weight: 500;
  color: var(--color-text);
}

.collab-summary-meta {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  white-space: nowrap;
}

.context-picker-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding-top: 2px;
}

.context-picker-left,
.context-picker-right {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.context-picker-right {
  margin-left: auto;
}

.worktree-picker-wrap {
  display: inline-flex;
  align-items: center;
}

.picker-sep {
  color: var(--color-text-muted);
  opacity: 0.55;
  font-size: var(--text-size-12);
  user-select: none;
  margin: 0 -1px;
}

.no-projects-hint {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  white-space: nowrap;
}

.btn-proj-link {
  background: none;
  border: none;
  color: var(--color-primary);
  cursor: pointer;
  padding: 0;
  font: inherit;
  font-size: var(--text-size-12);
  text-decoration: underline;
}

.btn-proj-link:hover {
  color: var(--color-primary-hover);
}

.create-session {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}

.composer-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  width: 28px;
  padding: 0;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: 0.88rem;
  cursor: pointer;
  transition: all 0.15s ease;
}

.composer-tool-btn:hover:not(:disabled) {
  border-color: var(--color-primary);
  background: var(--color-surface);
}

.composer-plus-btn {
  font-size: 1.15rem;
  font-weight: 500;
  line-height: 1;
}

.hint {
  margin: 0;
  font-size: 0.8rem;
  color: var(--color-text-muted);
}

.notice-bar {
  margin: 0;
  padding: 0.35rem 0.75rem;
  border-radius: 6px;
  background: var(--color-warning-soft, rgba(234, 179, 8, 0.15));
  color: var(--color-warning, #ca8a04);
  font-size: 0.82rem;
}

.page-error {
  margin: 0;
  padding: 0.6rem 0.8rem;
  border-radius: 8px;
  background: var(--color-danger-soft, #fee2e2);
  color: var(--color-danger, #b91c1c);
  font-size: 0.85rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.page-error a {
  color: inherit;
  font-weight: 600;
  text-decoration: underline;
}
</style>
