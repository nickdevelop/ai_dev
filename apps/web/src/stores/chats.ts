// Pinia store for the pure-chat area. It owns the conversation list, the
// active transcript and the live SSE subscription state. Browser EventSource
// handles live in features/chat/pure/useChatStream, never in reactive state.

import { defineStore } from 'pinia'
import {
  createChat,
  createChatGroup,
  deleteChat,
  deleteChatGroup,
  resetChatGroupPrompt,
  editChatMessage,
  getChat,
  listChatGroups,
  listChats,
  regenerateChat,
  sendChatMessage,
  stopChat,
  updateChat,
  updateChatGroup,
  type Chat,
  type ChatDelta,
  type ChatGroup,
  type ChatGroupInput,
  type ChatMessage,
  type ChatSnapshot,
  type ChatTurn,
} from '../api/chats'
import { ApiError, describeApiError, UnauthorizedError } from '../api/client'
import type { ImageAttachment } from '../api/messageTypes'
import type { ChatEntry, StreamStatus } from '../shared/chat/entry'
import {
  applyDelta,
  entriesFromMessages,
  settleStreaming,
  upsertMessage,
} from '../shared/chat/chatEntries'
import { closeChatStream, openChatStream } from '../shared/chat/useChatStream'

export const useChatsStore = defineStore('chats', {
  state: () => ({
    groups: [] as ChatGroup[],
    groupsLoading: false,
    groupsError: '',
    selectedGroupId: null as number | null,
    // Persistent left-column filter for the /chat workbench so navigating
    // between /chat and /chat/:chatId never resets the selected assistant.
    assistantFilter: 'all' as 'all' | number,
    chats: [] as Chat[],
    total: 0,
    loading: false,
    chatsLoadingMore: false,
    chatsOffset: 0,
    loadedGroupId: null as number | null,
    listError: '',
    listRequest: 0,
    // Bumped when another surface (the quick-assistant popover) creates or
    // removes a chat. The chat sidebar watches it and reloads its list.
    listNonce: 0,
    activeId: null as number | null,
    active: null as Chat | null,
    messages: {} as Record<number, ChatEntry[]>,
    streamStatus: {} as Record<number, StreamStatus>,
    running: {} as Record<number, boolean>,
    truncated: {} as Record<number, boolean>,
    loadError: '',
    actionError: '',
    sendError: '',
    closedReason: '',
    // The selected model belongs to the /chat (no id) page only. Active
    // conversations keep their composer state in the mounted panel.
    draftModelId: null as number | null,
    // Bumped by "new chat" so an already mounted /chat panel clears its local
    // composer without needing a route change.
    draftNonce: 0,
  }),

  getters: {
    hasMoreChats: (state) => state.chats.length < state.total,
    floatingAssistants: (state) => state.groups.filter((g) => g.showInFloat === true),
    selectedGroup: (state) =>
      state.selectedGroupId !== null
        ? (state.groups.find((g) => g.id === state.selectedGroupId) ?? null)
        : null,
    groupById: (state) => (id: number) => state.groups.find((g) => g.id === id),
    chatsByGroup: (state) => (groupId: number) =>
      state.chats.filter((c) => (c.groupId ?? 0) === groupId),
    ungroupedChats: (state) => state.chats.filter((c) => !c.groupId || c.groupId === 0),
    messagesFor: (state) => (chatId: number) => state.messages[chatId] ?? [],
    runningFor: (state) => (chatId: number) => state.running[chatId] === true,
    statusFor: (state) => (chatId: number) => state.streamStatus[chatId] ?? 'idle',
    truncatedFor: (state) => (chatId: number) => state.truncated[chatId] === true,
    isRunning(state): boolean {
      if (state.activeId === null) return false
      return state.running[state.activeId] === true
    },
    activeModelId(state): number | null {
      if (state.activeId === null) return null
      return state.active?.modelId ?? null
    },
    // The last settled assistant message is the only one regeneration may
    // replace. Its entry id carries the numeric message id.
    lastAssistantMessageId(state): number | null {
      if (state.activeId === null) return null
      const list = state.messages[state.activeId] ?? []
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const entry = list[i]
        if (entry.kind !== 'message' || entry.role !== 'assistant') continue
        if (entry.streaming) return null
        const match = /^msg:(\d+)$/.exec(entry.id)
        return match ? Number(match[1]) : null
      }
      return null
    },
  },

  actions: {
    clearErrors() {
      this.actionError = ''
      this.sendError = ''
      this.loadError = ''
      this.closedReason = ''
    },

    // invalidateList tells other mounted chat surfaces that the persisted
    // conversation list changed outside this store.
    invalidateList() {
      this.listNonce++
    },

    setAssistantFilter(filter: 'all' | number) {
      this.assistantFilter = filter
    },

    async loadChats(groupId?: number) {
      const request = ++this.listRequest
      this.loading = true
      this.chatsOffset = 0
      const targetGroupId = groupId !== undefined ? groupId : (this.selectedGroupId ?? undefined)
      this.loadedGroupId = targetGroupId ?? null
      try {
        const result = await listChats(20, 0, targetGroupId)
        if (request !== this.listRequest) return
        const rawChats = Array.isArray(result?.chats) ? result.chats : []
        this.chats = rawChats
        this.total = typeof result?.total === 'number' ? result.total : rawChats.length
        this.chatsOffset = rawChats.length
        this.listError = ''
        if (this.activeId !== null) {
          const found = rawChats.find((chat) => chat.id === this.activeId)
          if (found) this.active = found
        }
      } catch (error) {
        if (request !== this.listRequest) return
        if (error instanceof UnauthorizedError) return
        this.listError = describeApiError(error)
      } finally {
        if (request === this.listRequest) this.loading = false
      }
    },

    async loadMoreChats() {
      if (this.chatsLoadingMore || this.chats.length >= this.total) return
      this.chatsLoadingMore = true
      try {
        const result = await listChats(20, this.chatsOffset, this.loadedGroupId ?? undefined)
        const incoming = Array.isArray(result?.chats) ? result.chats : []
        this.total = typeof result?.total === 'number' ? result.total : this.total
        const existingIds = new Set(this.chats.map((c) => c.id))
        const newChats = incoming.filter((c) => !existingIds.has(c.id))
        this.chats = [...this.chats, ...newChats]
        this.chatsOffset += incoming.length
        this.listError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.listError = describeApiError(error)
      } finally {
        this.chatsLoadingMore = false
      }
    },

    async loadGroups() {
      this.groupsLoading = true
      try {
        const result = await listChatGroups()
        this.groups = result?.groups ?? []
        this.groupsError = ''
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.groupsError = describeApiError(error)
      } finally {
        this.groupsLoading = false
      }
    },

    async createGroup(input: ChatGroupInput | string): Promise<ChatGroup | null> {
      this.actionError = ''
      try {
        const payload: ChatGroupInput = typeof input === 'string' ? { name: input } : input
        const created = await createChatGroup(payload)
        this.groups.push(created)
        return created
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.actionError = describeApiError(error)
        return null
      }
    },

    async updateGroup(id: number, input: ChatGroupInput): Promise<boolean> {
      this.actionError = ''
      try {
        const updated = await updateChatGroup(id, input)
        const idx = this.groups.findIndex((g) => g.id === id)
        if (idx >= 0) this.groups[idx] = updated
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.actionError = describeApiError(error)
        return false
      }
    },

    async renameGroup(id: number, name: string): Promise<boolean> {
      const existing = this.groupById(id)
      return this.updateGroup(id, {
        name,
        defaultModelId: existing?.defaultModelId,
        promptId: existing?.promptId,
        systemPrompt: existing?.systemPrompt,
        icon: existing?.icon,
        showInFloat: existing?.showInFloat,
        enablePlatformTools: existing?.enablePlatformTools,
        maxToolSteps: existing?.maxToolSteps,
        enableMcp: existing?.enableMcp,
        enabledMcpServers: existing?.enabledMcpServers,
      })
    },

    async resetGroupPrompt(id: number): Promise<ChatGroup | null> {
      this.actionError = ''
      try {
        const updated = await resetChatGroupPrompt(id)
        const idx = this.groups.findIndex((g) => g.id === id)
        if (idx >= 0) this.groups[idx] = updated
        return updated
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.actionError = describeApiError(error)
        return null
      }
    },

    async deleteGroup(id: number): Promise<boolean> {
      this.actionError = ''
      try {
        await deleteChatGroup(id)
        this.groups = this.groups.filter((g) => g.id !== id)
        this.chats = this.chats.filter((c) => c.groupId !== id)
        if (this.active?.groupId === id) {
          this.activeId = null
          this.active = null
        }
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.actionError = describeApiError(error)
        return false
      }
    },

    async moveChatToGroup(chatId: number, groupId: number): Promise<boolean> {
      this.actionError = ''
      try {
        const updated = await updateChat(chatId, { groupId })
        const idx = this.chats.findIndex((c) => c.id === chatId)
        if (idx >= 0) this.chats[idx] = updated
        if (this.activeId === chatId) {
          this.active = updated
        }
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.actionError = describeApiError(error)
        return false
      }
    },

    startNewChat(groupId?: number) {
      closeChatStream(this)
      this.activeId = null
      this.active = null
      this.selectedGroupId = groupId !== undefined ? groupId : null
      if (this.selectedGroupId !== null) {
        const targetGroup = this.groups.find((g) => g.id === this.selectedGroupId)
        if (targetGroup?.defaultModelId) {
          this.draftModelId = targetGroup.defaultModelId
        }
      }
      this.closedReason = ''
      this.loadError = ''
      this.sendError = ''
      this.actionError = ''
      this.draftNonce++
    },

    async openChat(chatId: number) {
      if (this.activeId === chatId && this.active) {
        openChatStream(this, chatId)
        return
      }
      closeChatStream(this)
      this.activeId = chatId
      this.active = null
      this.loadError = ''
      this.sendError = ''
      this.actionError = ''
      this.streamStatus = { ...this.streamStatus, [chatId]: 'connecting' }
      try {
        const chat = await getChat(chatId)
        if (this.activeId !== chatId) return
        this.active = chat
        this.running = { ...this.running, [chatId]: chat.running }
        openChatStream(this, chatId)
      } catch (error) {
        if (error instanceof UnauthorizedError) return
        this.loadError = describeApiError(error, '对话不存在或已删除。')
        this.activeId = null
      }
    },

    closeActive() {
      closeChatStream(this)
      this.activeId = null
      this.active = null
    },

    // createAndSend creates the conversation on its first send. The caller
    // navigates to the returned id; the SSE snapshot supplies the transcript.
    async createAndSend(
      text: string,
      images: ImageAttachment[],
      modelId: number,
      groupId?: number,
      thinkingLevel?: string,
    ): Promise<Chat | null> {
      this.sendError = ''
      this.actionError = ''
      try {
        const targetGroupId =
          groupId !== undefined
            ? groupId
            : this.selectedGroupId !== null
              ? this.selectedGroupId
              : undefined
        const chat = await createChat({
          modelId,
          text,
          images,
          groupId: targetGroupId,
          ...(thinkingLevel ? { thinkingLevel } : {}),
        })
        this.chats = [chat, ...this.chats.filter((entry) => entry.id !== chat.id)]
        this.activeId = chat.id
        this.active = chat
        this.running = { ...this.running, [chat.id]: true }
        this.selectedGroupId = null
        return chat
      } catch (error) {
        if (error instanceof UnauthorizedError) return null
        this.sendError = describeApiError(error)
        this.actionError = error instanceof ApiError ? error.code : ''
        return null
      }
    },

    async sendMessage(
      text: string,
      images: ImageAttachment[],
      modelId?: number,
      thinkingLevel?: string,
    ): Promise<boolean> {
      const chatId = this.activeId
      if (chatId === null) return false
      this.sendError = ''
      this.actionError = ''
      try {
        const chat = await sendChatMessage(chatId, {
          text,
          images,
          modelId,
          ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
        })
        this.active = chat
        this.running = { ...this.running, [chatId]: true }
        this.touch(chat)
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.sendError = describeApiError(error)
        this.actionError = error instanceof ApiError ? error.code : ''
        return false
      }
    },

    async stop(): Promise<boolean> {
      const chatId = this.activeId
      if (chatId === null) return false
      this.actionError = ''
      try {
        await stopChat(chatId)
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.sendError = describeApiError(error)
        return false
      }
    },

    async regenerate(): Promise<boolean> {
      const chatId = this.activeId
      if (chatId === null) return false
      this.sendError = ''
      this.actionError = ''
      try {
        const chat = await regenerateChat(chatId)
        this.active = chat
        this.running = { ...this.running, [chatId]: true }
        this.touch(chat)
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.sendError = describeApiError(error)
        this.actionError = error instanceof ApiError ? error.code : ''
        return false
      }
    },

    async editAndResend(
      messageId: number,
      text: string,
      images: ImageAttachment[],
    ): Promise<boolean> {
      const chatId = this.activeId
      if (chatId === null) return false
      this.sendError = ''
      this.actionError = ''
      try {
        const chat = await editChatMessage(chatId, messageId, { text, images })
        this.active = chat
        this.running = { ...this.running, [chatId]: true }
        this.touch(chat)
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.sendError = describeApiError(error)
        this.actionError = error instanceof ApiError ? error.code : ''
        return false
      }
    },

    async rename(title: string): Promise<boolean> {
      const chatId = this.activeId
      if (chatId === null) return false
      this.actionError = ''
      try {
        const chat = await updateChat(chatId, { title })
        this.active = chat
        this.touch(chat)
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.actionError = describeApiError(error)
        return false
      }
    },

    async setModel(modelId: number): Promise<boolean> {
      const chatId = this.activeId
      if (chatId === null) {
        this.draftModelId = modelId
        return true
      }
      this.actionError = ''
      try {
        const chat = await updateChat(chatId, { modelId })
        this.active = chat
        this.touch(chat)
        return true
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.actionError = describeApiError(error)
        return false
      }
    },

    async deleteChat(chatId: number): Promise<boolean> {
      this.actionError = ''
      try {
        await deleteChat(chatId)
      } catch (error) {
        if (error instanceof UnauthorizedError) return false
        this.actionError = describeApiError(error)
        return false
      }
      this.chats = this.chats.filter((chat) => chat.id !== chatId)
      if (this.total > 0) this.total--
      const messages = { ...this.messages }
      delete messages[chatId]
      this.messages = messages
      if (this.activeId === chatId) {
        this.startNewChat()
      }
      return true
    },

    async removeActive(): Promise<boolean> {
      const chatId = this.activeId
      if (chatId === null) return false
      return this.deleteChat(chatId)
    },

    // --- Stream callbacks -------------------------------------------------

    applySnapshot(snapshot: ChatSnapshot) {
      const chat = snapshot.conversation
      this.activeId = chat.id
      this.active = chat
      this.messages = { ...this.messages, [chat.id]: entriesFromMessages(snapshot.messages) }
      this.running = { ...this.running, [chat.id]: snapshot.running }
      this.truncated = { ...this.truncated, [chat.id]: snapshot.truncated }
      this.streamStatus = { ...this.streamStatus, [chat.id]: 'open' }
      this.loadError = ''
      this.touch(chat)
    },

    applyDelta(chatId: number, delta: ChatDelta) {
      this.messages = {
        ...this.messages,
        [chatId]: applyDelta(this.messages[chatId] ?? [], delta),
      }
    },

    applyMessageUpdate(chatId: number, message: ChatMessage) {
      this.messages = {
        ...this.messages,
        [chatId]: upsertMessage(this.messages[chatId] ?? [], message),
      }
      if (message.status !== 'pending') {
        this.running = { ...this.running, [chatId]: false }
      }
    },

    applyConversation(chat: Chat) {
      if (this.activeId === chat.id) this.active = chat
      this.running = { ...this.running, [chat.id]: chat.running }
      this.touch(chat)
    },

    applyTurn(chatId: number, turn: ChatTurn) {
      if (turn.phase === 'started') {
        this.running = { ...this.running, [chatId]: true }
        return
      }
      this.running = { ...this.running, [chatId]: false }
      this.messages = {
        ...this.messages,
        [chatId]: settleStreaming(this.messages[chatId] ?? []),
      }
    },

    handleClosed(chatId: number, reason: string) {
      this.closedReason = reason
      this.running = { ...this.running, [chatId]: false }
      if (reason !== 'deleted') return
      this.chats = this.chats.filter((chat) => chat.id !== chatId)
      if (this.activeId !== chatId) return
      this.active = null
      this.activeId = null
    },

    touch(chat: Chat) {
      const next = [chat, ...this.chats.filter((entry) => entry.id !== chat.id)]
      next.sort((left, right) => {
        const delta = Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
        return Number.isNaN(delta) || delta === 0 ? right.id - left.id : delta
      })
      this.chats = next
      if (this.activeId === chat.id) this.active = chat
    },
  },
})
