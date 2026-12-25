<script setup lang="ts">
// Pure-chat three-column workbench:
//   Left column:   Assistants list (all / each assistant / ungrouped)
//   Center column: Active conversation transcript + composer
//   Right column:  Conversations list scoped to the selected assistant
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ChatDotRound,
  Edit,
  Plus,
  Refresh,
  Search,
} from '@element-plus/icons-vue'
import type { Chat, ChatGroup } from '../../../api/chats'
import type { ImageAttachment } from '../../../api/messageTypes'
import type { ChatEntry } from '../state/entry'
import { useChatsStore } from '../../../stores/chats'
import { useModelsStore } from '../../../stores/models'
import { useViewportStore } from '../../../stores/viewport'
import { useBottomFollow } from '../../../shared/scrollFollow'
import { isUsableTextModel } from '../../../shared/utils/modelOptions'
import { clampToOptions, getSelectableThinkingLevels } from '../../../shared/utils/thinkingLevels'
import { assembleComposerMessage, buildKnowledgeDocTags } from '../../../shared/utils/promptBlock'
import { reconnectChatStream } from '../../../shared/chat/useChatStream'
import ListEmptyState from '../../../shared/components/ListEmptyState.vue'
import MessageView from '../rendering/MessageView.vue'
import ChatComposer from './ChatComposer.vue'
import type { AttachedKnowledgeDocTag } from '../composer/ComposerAttachmentTags.vue'

// 'all' queries all conversations; 0 queries ungrouped; >0 queries a specific assistant.
type AssistantFilter = 'all' | number

const props = defineProps<{ chatId?: number }>()

const chats = useChatsStore()
const models = useModelsStore()
const viewportStore = useViewportStore()
const router = useRouter()

// Persisted in chats store so navigating between /chat and /chat/:chatId
// (or remounting via KeepAlive) never resets the selected assistant.
const selectedAssistantFilter = computed<AssistantFilter>({
  get: () => chats.assistantFilter,
  set: (value) => chats.setAssistantFilter(value),
})
const assistantSearch = ref('')
const sessionSearch = ref('')

const text = ref('')
const images = ref<ImageAttachment[]>([])
const knowledgeDocs = ref<AttachedKnowledgeDocTag[]>([])
const modelId = ref<number | null>(null)
const thinkingLevel = ref('')
const editingMessageId = ref<number | null>(null)
const localNotice = ref('')

const renameOpen = ref(false)
const renameTitle = ref('')
const renameSaving = ref(false)

const scroll = ref<HTMLElement | null>(null)

const active = computed(() => chats.active)
const activeID = computed(() => props.chatId ?? null)
const messages = computed<ChatEntry[]>(() =>
  activeID.value === null ? [] : chats.messagesFor(activeID.value),
)
const running = computed(() => (activeID.value === null ? false : chats.runningFor(activeID.value)))
const streamStatus = computed(() =>
  activeID.value === null ? 'idle' : chats.statusFor(activeID.value),
)
const truncated = computed(() =>
  activeID.value === null ? false : chats.truncatedFor(activeID.value),
)
const streamBroken = computed(
  () => streamStatus.value === 'reconnecting' || streamStatus.value === 'error',
)
const isEditing = computed(() => editingMessageId.value !== null)

const usableModels = computed(() =>
  (models.services ?? []).flatMap((service) =>
    (service.models ?? [])
      .filter(isUsableTextModel)
      .map((model) => ({
        id: model.id,
        name: model.name || model.modelId,
        supportsImage: model.supportsImage,
        reasoning: Boolean(model.reasoning),
        defaultThinkingLevel: model.defaultThinkingLevel,
        thinkingLevelMap: model.thinkingLevelMap,
      })),
  ),
)
const hasModels = computed(() => usableModels.value.length > 0)
const selectedModel = computed(
  () => usableModels.value.find((model) => model.id === modelId.value) ?? null,
)
const activeThinkingLevels = computed(() => getSelectableThinkingLevels(selectedModel.value))

watch(
  [selectedModel, () => active.value?.id, () => active.value?.thinkingLevel, () => models.defaultThinkingLevel],
  ([model, , sessionLevel, globalDefault]) => {
    const opts = getSelectableThinkingLevels(model)
    if (opts.length === 0) {
      thinkingLevel.value = ''
      return
    }
    const preferred =
      (thinkingLevel.value && opts.includes(thinkingLevel.value as any) ? thinkingLevel.value : '') ||
      sessionLevel ||
      model?.defaultThinkingLevel ||
      globalDefault
    thinkingLevel.value = clampToOptions(opts, preferred)
  },
  { immediate: true },
)

watch(
  () => active.value?.id,
  () => {
    const model = selectedModel.value
    const opts = getSelectableThinkingLevels(model)
    if (opts.length === 0) {
      thinkingLevel.value = ''
      return
    }
    const preferred =
      active.value?.thinkingLevel || model?.defaultThinkingLevel || models.defaultThinkingLevel
    thinkingLevel.value = clampToOptions(opts, preferred)
  },
)
const supportsImage = computed(() => selectedModel.value?.supportsImage === true)
const modelAvailable = computed(() => modelId.value !== null && selectedModel.value !== null)
const invalidModel = computed(() => hasModels.value && !modelAvailable.value)
const modelFallbackLabel = computed(() => active.value?.modelName ?? '')

const filteredAssistants = computed(() => {
  const kw = assistantSearch.value.trim().toLowerCase()
  if (!kw) return chats.groups
  return chats.groups.filter((g) => g.name.toLowerCase().includes(kw))
})

const selectedAssistant = computed<ChatGroup | null>(() => {
  if (typeof selectedAssistantFilter.value !== 'number' || selectedAssistantFilter.value <= 0) {
    return null
  }
  return chats.groupById(selectedAssistantFilter.value) ?? null
})

const currentHeaderAssistant = computed<ChatGroup | null>(() => {
  if (active.value?.groupId && active.value.groupId > 0) {
    return chats.groupById(active.value.groupId) ?? selectedAssistant.value
  }
  return selectedAssistant.value
})

const rightColumnTitle = computed(() => selectedAssistant.value?.name ?? '对话')

const TIME_BUCKETS = ['今天', '昨天', '本周', '本月', '更久之前'] as const
type TimeBucket = (typeof TIME_BUCKETS)[number]

function classifyTimeBucket(isoString: string | undefined, now = new Date()): TimeBucket {
  if (!isoString) return '更久之前'
  const ts = Date.parse(isoString)
  if (Number.isNaN(ts)) return '更久之前'

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayMs = 24 * 60 * 60 * 1000
  const yesterdayStart = todayStart - dayMs

  if (ts >= todayStart) return '今天'
  if (ts >= yesterdayStart) return '昨天'

  // Week starts on Monday (local time).
  const dayOffset = (now.getDay() + 6) % 7
  const weekStart = todayStart - dayOffset * dayMs
  if (ts >= weekStart) return '本周'

  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  if (ts >= monthStart) return '本月'

  return '更久之前'
}

const filteredChats = computed<Chat[]>(() => {
  const kw = sessionSearch.value.trim().toLowerCase()
  if (!kw) return chats.chats
  return chats.chats.filter(
    (c) =>
      (c.title || '').toLowerCase().includes(kw) ||
      (c.modelName || '').toLowerCase().includes(kw),
  )
})

const groupedFilteredChats = computed<{ label: TimeBucket; items: Chat[] }[]>(() => {
  const buckets = new Map<TimeBucket, Chat[]>()
  for (const label of TIME_BUCKETS) buckets.set(label, [])
  const now = new Date()
  for (const item of filteredChats.value) {
    const label = classifyTimeBucket(item.updatedAt || item.createdAt, now)
    buckets.get(label)!.push(item)
  }
  return TIME_BUCKETS.map((label) => ({ label, items: buckets.get(label)! })).filter(
    (group) => group.items.length > 0,
  )
})

const sessionEmptyMode = computed<'loading' | 'filtered' | 'empty'>(() => {
  if (chats.loading && chats.chats.length === 0) return 'loading'
  if (sessionSearch.value.trim() !== '' && filteredChats.value.length === 0) return 'filtered'
  return 'empty'
})

const signature = computed(() => {
  let open = 0
  for (const entry of messages.value) if (entry.streaming) open += entry.text.length
  return `${activeID.value ?? 'new'}:${messages.value.length}:${open}`
})
const follow = useBottomFollow(scroll, signature)
const jump = follow.showJump

const lastAssistantEntryId = computed(() => {
  const id = chats.lastAssistantMessageId
  return id === null ? null : `msg:${id}`
})

const streamBanner = computed(() => {
  if (streamStatus.value === 'reconnecting') return '连接中断，正在重连…'
  if (streamStatus.value === 'error') return '事件流已断开，无法接收新消息。'
  return ''
})

let isDeactivated = false

function assistantInitial(group: { name?: string; icon?: string }): string {
  if (group.icon && group.icon.trim()) return group.icon.trim()
  const name = (group.name ?? '').trim()
  return name ? Array.from(name)[0].toUpperCase() : '助'
}

function groupIdParamForFilter(filter: AssistantFilter): number | undefined {
  return filter === 'all' ? undefined : filter
}

function ensureDraftModel() {
  if (activeID.value !== null) {
    if (active.value?.modelId) {
      modelId.value = active.value.modelId
    }
    return
  }
  const assistantDefault = selectedAssistant.value?.defaultModelId
  if (assistantDefault && usableModels.value.some((m) => m.id === assistantDefault)) {
    modelId.value = assistantDefault
    chats.draftModelId = assistantDefault
    return
  }
  if (chats.draftModelId !== null && usableModels.value.some((m) => m.id === chats.draftModelId)) {
    modelId.value = chats.draftModelId
    return
  }
  if (modelId.value !== null && usableModels.value.some((m) => m.id === modelId.value)) {
    return
  }
  modelId.value = usableModels.value[0]?.id ?? null
}

function resetComposerDraft() {
  text.value = ''
  images.value = []
  knowledgeDocs.value = []
  editingMessageId.value = null
  localNotice.value = ''
}

function restoreChatScroll() {
  const apply = () => {
    if (props.chatId === undefined || !scroll.value) return
    const savedScroll = viewportStore.getChatScroll(props.chatId)
    if (savedScroll && !savedScroll.pinned) {
      scroll.value.scrollTop = savedScroll.scrollTop
      follow.pinned.value = false
      follow.showJump.value = true
    } else {
      follow.scrollToBottom(false)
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

function onScroll() {
  if (isDeactivated) return
  follow.onScroll()
  if (
    props.chatId !== undefined &&
    scroll.value &&
    scroll.value.clientHeight > 0 &&
    scroll.value.scrollHeight > 0
  ) {
    viewportStore.saveChatScroll(props.chatId, scroll.value.scrollTop, follow.pinned.value)
  }
}

async function focusComposer() {
  await nextTick()
  const el = document.getElementById('pure-chat-message') as HTMLElement | null
  el?.focus()
}

async function loadRightColumnChats() {
  await chats.loadChats(groupIdParamForFilter(selectedAssistantFilter.value))
}

async function syncRouteChat(chatId: number | undefined) {
  resetComposerDraft()
  if (chatId === undefined || Number.isNaN(chatId)) {
    const gid =
      typeof selectedAssistantFilter.value === 'number' && selectedAssistantFilter.value > 0
        ? selectedAssistantFilter.value
        : undefined
    chats.startNewChat(gid)
    ensureDraftModel()
    await nextTick()
    follow.scrollToBottom(false)
    return
  }
  await chats.openChat(chatId)
  if (chats.active?.modelId) {
    modelId.value = chats.active.modelId
  }
  await nextTick()
  restoreChatScroll()
}

async function selectAssistant(filter: AssistantFilter) {
  if (selectedAssistantFilter.value === filter && activeID.value === null) {
    return
  }
  selectedAssistantFilter.value = filter
  sessionSearch.value = ''
  await loadRightColumnChats()
  if (activeID.value === null) {
    const gid = typeof filter === 'number' && filter > 0 ? filter : undefined
    chats.startNewChat(gid)
    ensureDraftModel()
    await focusComposer()
  }
}

async function startNewConversation() {
  resetComposerDraft()
  const gid =
    typeof selectedAssistantFilter.value === 'number' && selectedAssistantFilter.value > 0
      ? selectedAssistantFilter.value
      : undefined
  chats.startNewChat(gid)
  ensureDraftModel()
  if (props.chatId !== undefined) {
    await router.push({ name: 'chat' })
  }
  await focusComposer()
}

async function openConversation(chatId: number) {
  if (props.chatId === chatId) {
    await chats.openChat(chatId)
    return
  }
  await router.push({ name: 'chat-detail', params: { chatId } })
}

async function onModelChange(value: number) {
  localNotice.value = ''
  modelId.value = value
  const nextModel = usableModels.value.find((m) => m.id === value) ?? null
  const opts = getSelectableThinkingLevels(nextModel)
  thinkingLevel.value =
    opts.length > 0
      ? clampToOptions(opts, nextModel?.defaultThinkingLevel || models.defaultThinkingLevel)
      : ''
  const ok = await chats.setModel(value)
  if (!ok) {
    localNotice.value = chats.actionError || '模型切换失败，请重试。'
  }
}

async function submit() {
  if (running.value) {
    await chats.stop()
    return
  }
  localNotice.value = ''
  const rawContent = text.value.trim()
  if (rawContent === '' && images.value.length === 0 && knowledgeDocs.value.length === 0) return
  if (!modelAvailable.value || modelId.value === null) {
    localNotice.value = '当前模型不可用，请先选择模型。'
    return
  }

  const knowledgeTags = buildKnowledgeDocTags(knowledgeDocs.value)
  const content = assembleComposerMessage({
    userText: rawContent,
    knowledgeContexts: knowledgeTags,
  })

  if (editingMessageId.value !== null && activeID.value !== null) {
    const ok = await chats.editAndResend(editingMessageId.value, content, images.value)
    if (!ok) return
    resetComposerDraft()
    await nextTick()
    follow.scrollToBottom(false)
    return
  }

  const effectiveThinking =
    activeThinkingLevels.value.length > 0 ? thinkingLevel.value || undefined : undefined

  if (activeID.value === null) {
    const targetGroupId =
      typeof selectedAssistantFilter.value === 'number' && selectedAssistantFilter.value > 0
        ? selectedAssistantFilter.value
        : undefined
    const created = await chats.createAndSend(
      content,
      images.value,
      modelId.value,
      targetGroupId,
      effectiveThinking,
    )
    if (!created) return
    resetComposerDraft()
    await router.push({ name: 'chat-detail', params: { chatId: created.id } })
    return
  }

  const ok = await chats.sendMessage(content, images.value, modelId.value, effectiveThinking)
  if (!ok) return
  resetComposerDraft()
  await nextTick()
  follow.scrollToBottom(false)
}

function onEditEntry(entry: ChatEntry) {
  const match = /^msg:(\d+)$/.exec(entry.id)
  if (!match) return
  editingMessageId.value = Number(match[1])
  text.value = entry.text
  images.value = entry.images ? [...entry.images] : []
  knowledgeDocs.value = []
  void focusComposer()
}

function cancelEdit() {
  resetComposerDraft()
}

async function onRegenerate() {
  if (running.value || activeID.value === null) return
  const ok = await chats.regenerate()
  if (!ok) {
    ElMessage.error(chats.sendError || '重新生成失败，请重试。')
  }
}

function openRenameDialog() {
  if (!active.value) return
  renameTitle.value = active.value.title || ''
  renameOpen.value = true
}

async function confirmRename() {
  const title = renameTitle.value.trim()
  if (!title) {
    ElMessage.warning('标题不能为空')
    return
  }
  renameSaving.value = true
  try {
    const ok = await chats.rename(title)
    if (!ok) {
      ElMessage.error(chats.actionError || '重命名失败，请重试。')
      return
    }
    renameOpen.value = false
    ElMessage.success('已重命名')
  } finally {
    renameSaving.value = false
  }
}

async function confirmDeleteChat(chat: Chat) {
  try {
    await ElMessageBox.confirm(
      `确定删除对话「${chat.title || '新对话'}」吗？删除后无法恢复。`,
      '删除对话',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonType: 'danger',
        type: 'warning',
      },
    )
  } catch {
    return
  }
  const wasActive = props.chatId === chat.id
  const ok = await chats.deleteChat(chat.id)
  if (!ok) {
    ElMessage.error(chats.actionError || '删除失败，请重试。')
    return
  }
  ElMessage.success('对话已删除')
  if (wasActive) {
    await router.push({ name: 'chat' })
  }
}

function reconnect() {
  if (activeID.value !== null) {
    reconnectChatStream(chats, activeID.value)
  }
}

function resetSessionSearch() {
  sessionSearch.value = ''
}

watch(
  () => props.chatId,
  (nextId) => {
    void syncRouteChat(nextId)
  },
)

watch(
  () => chats.listNonce,
  () => {
    void loadRightColumnChats()
  },
)

watch(
  () => active.value?.modelId,
  (nextModelId) => {
    if (activeID.value !== null && typeof nextModelId === 'number') {
      modelId.value = nextModelId
    }
  },
)

watch(usableModels, () => {
  ensureDraftModel()
})

watch(
  () => messages.value.length,
  () => {
    if (follow.pinned.value) void nextTick(() => follow.scrollToBottom(false))
  },
)

function ensureValidAssistantSelection() {
  const current = selectedAssistantFilter.value
  const exists =
    typeof current === 'number' &&
    current > 0 &&
    chats.groups.some((g) => g.id === current)
  if (!exists && chats.groups.length > 0) {
    selectedAssistantFilter.value = chats.groups[0].id
  }
}

onMounted(async () => {
  const tasks: Promise<unknown>[] = [chats.loadGroups()]
  if (models.services.length === 0) tasks.push(models.load())
  await Promise.all(tasks)
  ensureValidAssistantSelection()
  await loadRightColumnChats()
  await syncRouteChat(props.chatId)
  ensureDraftModel()
})

onActivated(() => {
  isDeactivated = false
  if (props.chatId !== undefined) {
    void chats.openChat(props.chatId)
    restoreChatScroll()
  }
})

onDeactivated(() => {
  isDeactivated = true
})

onBeforeUnmount(() => {
  chats.closeActive()
})
</script>

<template>
  <section class="chat-workbench" data-test="chat-page">
    <!-- Left Column: Assistants list -->
    <aside class="chat-col-assistants" aria-label="助手清单" data-test="chat-assistants-col">
      <div class="col-header">
        <span class="col-title">助手</span>
        <el-button
          link
          size="small"
          :icon="Refresh"
          title="刷新助手清单"
          aria-label="刷新助手清单"
          data-test="chat-refresh-assistants"
          @click="chats.loadGroups()"
        />
      </div>

      <div class="col-search">
        <el-input
          v-model="assistantSearch"
          size="small"
          :prefix-icon="Search"
          clearable
          placeholder="筛选助手…"
          aria-label="筛选助手"
          data-test="chat-assistant-search"
        />
      </div>

      <div class="col-list" data-test="chat-assistant-list">
        <button
          v-for="group in filteredAssistants"
          :key="group.id"
          type="button"
          class="assistant-item"
          :class="{ active: selectedAssistantFilter === group.id }"
          :data-test="`assistant-item-${group.id}`"
          @click="selectAssistant(group.id)"
        >
          <span class="assistant-badge">{{ assistantInitial(group) }}</span>
          <span class="assistant-meta">
            <span class="assistant-name">{{ group.name }}</span>
          </span>
        </button>

        <p
          v-if="chats.groupsError"
          class="col-error"
          role="alert"
        >
          {{ chats.groupsError }}
        </p>
        <p
          v-else-if="!chats.groupsLoading && filteredAssistants.length === 0"
          class="col-hint"
        >
          {{ assistantSearch.trim() !== '' ? '未找到匹配的助手' : '暂无可用助手' }}
        </p>
      </div>
    </aside>

    <!-- Center Column: Conversation interface (aligned with SessionChatPanel layout) -->
    <section class="chat-col-main" aria-label="对话界面" data-test="chat-main-col">
      <header class="chat-main-header">
        <div class="chat-main-heading">
          <span v-if="currentHeaderAssistant" class="header-assistant-chip">
            {{ currentHeaderAssistant.name }}
          </span>
          <h1 class="chat-main-title" data-test="chat-main-title">
            {{ active ? (active.title || '新对话') : '新对话' }}
          </h1>
        </div>

        <div v-if="active" class="chat-main-actions">
          <el-button
            link
            size="small"
            :icon="Edit"
            data-test="chat-rename-btn"
            @click="openRenameDialog"
          >
            重命名
          </el-button>
          <el-button
            size="small"
            type="danger"
            plain
            data-test="chat-delete-btn"
            @click="confirmDeleteChat(active)"
          >
            删除
          </el-button>
        </div>
      </header>

      <div class="conversation-area">
        <div
          ref="scroll"
          class="conversation-scroll"
          data-test="chat-scroll"
          @scroll.passive="onScroll"
        >
          <div class="conversation-inner">
          <p v-if="chats.loadError" class="chat-banner-error" role="alert">
            {{ chats.loadError }}
          </p>

          <div
            v-else-if="activeID === null"
            class="chat-welcome"
            data-test="chat-welcome"
          >
            <div class="chat-welcome-icon">
              <el-icon><ChatDotRound /></el-icon>
            </div>
            <h2 class="chat-welcome-title">
              {{ selectedAssistant ? `你好，我是${selectedAssistant.name}` : '开始一段新对话' }}
            </h2>
            <p class="chat-welcome-desc">
              在下方输入消息即可发起纯文本或多模态对话，支持 @ 引用知识库文档。
            </p>
          </div>

          <p
            v-else-if="!active"
            class="chat-status-note"
            role="status"
          >
            正在加载对话…
          </p>

          <MessageView
            v-else
            :messages="messages"
            :capabilities="null"
            :stream-status="streamStatus"
            display="chat"
            log-label="对话消息"
            :can-edit-user-messages="!running"
            :can-regenerate-entry-id="running ? null : lastAssistantEntryId"
            @edit="onEditEntry"
            @regenerate="onRegenerate"
          />

          <p v-if="truncated" class="chat-status-note" data-test="chat-truncated">
            仅显示最近的消息记录。
          </p>

          <div v-if="streamBroken" class="chat-reconnect-wrap">
            <el-button size="small" data-test="chat-reconnect-btn" @click="reconnect">
              重新连接事件流
            </el-button>
          </div>
          </div>
        </div>

        <button
          v-if="jump"
          type="button"
          class="jump-latest"
          title="滚动到最新消息"
          aria-label="滚动到最新消息"
          data-test="chat-jump-bottom"
          @click="follow.scrollToBottom(true)"
        >
          ↓ 滚动到最新消息
        </button>
      </div>

      <div class="chat-main-composer">
        <p v-if="streamBanner" class="chat-composer-status" role="status">
          {{ streamBanner }}
        </p>
        <p v-if="localNotice" class="chat-composer-error" role="alert">
          {{ localNotice }}
        </p>
        <p v-else-if="invalidModel" class="chat-composer-error" role="alert">
          当前模型不可用，请选择其他模型。
        </p>
        <p v-if="chats.sendError" class="chat-composer-error" role="alert">
          {{ chats.sendError }}
        </p>
        <p v-else-if="chats.actionError" class="chat-composer-error" role="alert">
          {{ chats.actionError }}
        </p>

        <ChatComposer
          :text="text"
          :images="images"
          :model-id="modelId"
          :thinking-level="thinkingLevel"
          :thinking-levels="activeThinkingLevels"
          :running="running"
          :has-models="hasModels"
          :supports-image="supportsImage"
          :editing="isEditing"
          :model-fallback-label="modelFallbackLabel"
          :enable-knowledge-mention="true"
          :knowledge-docs="knowledgeDocs"
          input-id="pure-chat-message"
          @update:text="text = $event"
          @update:images="images = $event"
          @update:model-id="onModelChange"
          @update:thinking-level="thinkingLevel = $event"
          @update:knowledge-docs="knowledgeDocs = $event"
          @send="submit"
          @stop="chats.stop()"
          @cancel-edit="cancelEdit"
        />
      </div>
    </section>

    <!-- Right Column: Conversations list of the selected assistant -->
    <aside class="chat-col-sessions" aria-label="会话清单" data-test="chat-sessions-col">
      <div class="col-header">
        <span class="col-title" :title="rightColumnTitle">{{ rightColumnTitle }}</span>
        <el-button
          type="primary"
          size="small"
          :icon="Plus"
          data-test="chat-new-btn"
          @click="startNewConversation"
        >
          新对话
        </el-button>
      </div>

      <div class="col-search">
        <el-input
          v-model="sessionSearch"
          size="small"
          :prefix-icon="Search"
          clearable
          placeholder="搜索对话…"
          aria-label="搜索对话"
          data-test="chat-session-search"
        />
      </div>

      <div class="col-list" data-test="chat-session-list">
        <p v-if="chats.listError" class="col-error" role="alert">
          {{ chats.listError }}
        </p>

        <template v-else-if="groupedFilteredChats.length > 0">
          <div
            v-for="group in groupedFilteredChats"
            :key="group.label"
            class="session-time-group"
            :data-test="`chat-time-group-${group.label}`"
          >
            <div class="session-group-label">{{ group.label }}</div>
            <div
              v-for="item in group.items"
              :key="item.id"
              class="session-card"
              :class="{ active: activeID === item.id }"
              :data-test="`chat-session-item-${item.id}`"
              @click="openConversation(item.id)"
            >
              <span
                v-if="chats.runningFor(item.id) || item.running"
                class="status-dot-sm session-card-dot"
                title="正在生成"
              />
              <span class="session-card-title" :title="item.title || '新对话'">
                {{ item.title || '新对话' }}
              </span>
            </div>
          </div>

          <div v-if="chats.hasMoreChats && sessionSearch.trim() === ''" class="load-more-wrap">
            <el-button
              link
              size="small"
              :loading="chats.chatsLoadingMore"
              data-test="chat-load-more"
              @click="chats.loadMoreChats()"
            >
              加载更多（{{ chats.chats.length }} / {{ chats.total }}）
            </el-button>
          </div>
        </template>

        <ListEmptyState
          v-else
          :state="sessionEmptyMode"
          :icon="ChatDotRound"
          dense
          :title="
            sessionEmptyMode === 'filtered'
              ? '没有匹配的对话'
              : (selectedAssistantFilter === 'all' ? '暂无对话' : `暂无「${rightColumnTitle}」对话`)
          "
          :hint="
            sessionEmptyMode === 'filtered'
              ? '试试更换或清空关键词。'
              : '点击右上角「新对话」或在中间直接发消息开始。'
          "
          @reset="resetSessionSearch"
        />
      </div>
    </aside>

    <!-- Rename Dialog -->
    <el-dialog
      v-model="renameOpen"
      title="重命名对话"
      width="480px"
      :close-on-click-modal="false"
    >
      <el-form @submit.prevent="confirmRename">
        <el-form-item label="对话标题">
          <el-input
            v-model="renameTitle"
            maxlength="120"
            placeholder="请输入对话标题"
            autofocus
            data-test="chat-rename-input"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="renameOpen = false">取消</el-button>
        <el-button
          type="primary"
          :loading="renameSaving"
          data-test="chat-rename-confirm"
          @click="confirmRename"
        >
          保存
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped src="./ChatPanel.css"></style>
