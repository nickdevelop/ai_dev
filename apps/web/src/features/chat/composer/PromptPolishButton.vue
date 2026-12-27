<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { ArrowDown, MagicStick, Promotion } from '@element-plus/icons-vue'
import {
  streamEphemeralChat,
  type AttachedPolishPrompt,
  type EphemeralChatMessage,
} from '../../../api/chats'
import { describeApiError } from '../../../api/client'
import { useSettingsStore } from '../../../stores/settings'

const props = defineProps<{
  draftText: string
  conversationContext?: string
  attachedPrompts?: AttachedPolishPrompt[]
}>()

const emit = defineEmits<{
  confirm: [text: string]
}>()

const settings = useSettingsStore()
const { promptPolish } = storeToRefs(settings)

const enabled = computed(
  () => !!promptPolish.value.enabled && (promptPolish.value.modelId || 0) > 0,
)
const canOpen = computed(() => enabled.value && props.draftText.trim().length > 0)
const trimmedContext = computed(() => props.conversationContext?.trim() ?? '')
const hasContext = computed(() => trimmedContext.value.length > 0)

const open = ref(false)
const menuOpen = ref(false)
const streaming = ref(false)
const errorText = ref('')
const followUpText = ref('')
const activeContext = ref('')
const messages = ref<EphemeralChatMessage[]>([])
const scrollEl = ref<HTMLElement | null>(null)
const splitGroupEl = ref<HTMLElement | null>(null)

let abortController: AbortController | null = null

const lastAssistantText = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    if (messages.value[i].role === 'assistant') {
      return messages.value[i].text
    }
  }
  return ''
})

const canConfirm = computed(() => !streaming.value && lastAssistantText.value.trim().length > 0)

function scrollToBottom() {
  void nextTick(() => {
    if (scrollEl.value) {
      scrollEl.value.scrollTop = scrollEl.value.scrollHeight
    }
  })
}

function stopStream() {
  if (abortController) {
    abortController.abort()
    abortController = null
  }
  streaming.value = false
}

async function runStream(requestMessages: EphemeralChatMessage[]) {
  stopStream()
  errorText.value = ''
  streaming.value = true
  abortController = new AbortController()

  messages.value.push({ role: 'assistant', text: '' })
  const assistantIndex = messages.value.length - 1
  scrollToBottom()

  try {
    await streamEphemeralChat(0, requestMessages, {
      signal: abortController.signal,
      context: activeContext.value || undefined,
      attachedPrompts:
        props.attachedPrompts && props.attachedPrompts.length > 0
          ? props.attachedPrompts
          : undefined,
      onDelta: (delta) => {
        messages.value[assistantIndex].text += delta
        scrollToBottom()
      },
    })
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') {
      return
    }
    const msg = err instanceof Error ? err.message : ''
    errorText.value = msg ? describeApiError(err, msg) : '润色请求失败，请检查润色助手配置'
    if (messages.value[assistantIndex]?.text === '') {
      messages.value.pop()
    }
  } finally {
    streaming.value = false
    abortController = null
  }
}

function toggleMenu() {
  if (!canOpen.value || !hasContext.value) return
  menuOpen.value = !menuOpen.value
}

function onOpen(withContext = false) {
  menuOpen.value = false
  if (!canOpen.value) return
  if (open.value && !withContext) {
    onCancel()
    return
  }
  const initialText = props.draftText.trim()
  activeContext.value = withContext ? trimmedContext.value : ''
  messages.value = [{ role: 'user', text: initialText }]
  followUpText.value = ''
  errorText.value = ''
  open.value = true
  void runStream([{ role: 'user', text: initialText }])
}

function onSendFollowUp() {
  const text = followUpText.value.trim()
  if (!text || streaming.value) return
  followUpText.value = ''
  const history = messages.value.filter((m) => m.text.trim().length > 0)
  const requestMessages: EphemeralChatMessage[] = [...history, { role: 'user', text }]
  messages.value.push({ role: 'user', text })
  void runStream(requestMessages)
}

function onRetry() {
  if (streaming.value) return
  const history = messages.value.filter((m) => m.text.trim().length > 0)
  if (history.length === 0) return
  void runStream(history)
}

function onCancel() {
  stopStream()
  open.value = false
  menuOpen.value = false
  activeContext.value = ''
  messages.value = []
  followUpText.value = ''
  errorText.value = ''
}

function onConfirm() {
  if (!canConfirm.value) return
  const result = lastAssistantText.value.trim()
  stopStream()
  open.value = false
  menuOpen.value = false
  activeContext.value = ''
  messages.value = []
  followUpText.value = ''
  errorText.value = ''
  emit('confirm', result)
}

function onPopoverKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    onCancel()
  }
}

function onDocumentClick(e: MouseEvent) {
  if (!menuOpen.value) return
  const target = e.target as Node | null
  if (splitGroupEl.value && target && splitGroupEl.value.contains(target)) {
    return
  }
  menuOpen.value = false
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick)
  stopStream()
})
</script>

<template>
  <el-popover
    v-if="enabled"
    :visible="open"
    placement="top-end"
    :width="440"
    :show-arrow="false"
    :teleported="true"
  >
    <template #reference>
      <div
        v-if="hasContext"
        ref="splitGroupEl"
        class="polish-split-group"
        :class="{ 'is-disabled': !canOpen }"
        data-test="prompt-polish-split-group"
      >
        <div class="polish-split-surface">
          <button
            type="button"
            class="polish-split-btn polish-main-btn"
            :disabled="!canOpen"
            aria-label="润色提示词"
            :title="canOpen ? '润色当前输入的提示词' : '请先在输入框中输入内容'"
            data-test="prompt-polish-btn"
            @click="onOpen(false)"
          >
            <el-icon><MagicStick /></el-icon>
          </button>
          <button
            type="button"
            class="polish-split-btn polish-dropdown-trigger"
            :disabled="!canOpen"
            aria-label="更多润色选项"
            title="更多润色选项"
            data-test="prompt-polish-menu-toggle"
            @click.stop="toggleMenu"
          >
            <el-icon><ArrowDown /></el-icon>
          </button>
        </div>

        <div v-if="menuOpen" class="polish-dropdown-menu" data-test="prompt-polish-menu">
          <button
            type="button"
            class="polish-menu-item"
            data-test="prompt-polish-with-context"
            @click="onOpen(true)"
          >
            附带当前会话信息润色
          </button>
        </div>
      </div>
      <button
        v-else
        type="button"
        class="polish-single-btn"
        :disabled="!canOpen"
        aria-label="润色提示词"
        :title="canOpen ? '润色当前输入的提示词' : '请先在输入框中输入内容'"
        data-test="prompt-polish-btn"
        @click="onOpen(false)"
      >
        <el-icon><MagicStick /></el-icon>
      </button>
    </template>

    <div
      class="polish-popover"
      data-test="prompt-polish-popover"
      @keydown="onPopoverKeydown"
    >
      <div class="polish-head">
        <div class="polish-head-left">
          <span class="polish-head-title">提示词润色</span>
          <span
            v-if="activeContext"
            class="polish-context-badge"
            data-test="prompt-polish-context-badge"
          >
            已参考当前会话
          </span>
        </div>
        <span v-if="streaming" class="polish-head-status">生成中…</span>
      </div>

      <div ref="scrollEl" class="polish-messages">
        <div
          v-for="(msg, idx) in messages"
          :key="idx"
          class="polish-msg"
          :class="msg.role === 'user' ? 'is-user' : 'is-assistant'"
        >
          <div class="polish-msg-body">{{ msg.text || (streaming && msg.role === 'assistant' ? '正在润色…' : '') }}</div>
        </div>

        <div v-if="errorText" class="polish-error" data-test="prompt-polish-error">
          <span>{{ errorText }}</span>
          <el-button link type="primary" size="small" @click="onRetry">重试</el-button>
        </div>
      </div>

      <div class="polish-followup">
        <el-input
          v-model="followUpText"
          size="small"
          placeholder="不满意？输入修改意见继续微调（Enter 发送）"
          :disabled="streaming"
          data-test="prompt-polish-followup"
          @keydown.enter.prevent="onSendFollowUp"
        />
        <el-button
          size="small"
          :disabled="streaming || !followUpText.trim()"
          aria-label="发送微调意见"
          data-test="prompt-polish-followup-send"
          @click="onSendFollowUp"
        >
          <el-icon><Promotion /></el-icon>
        </el-button>
      </div>

      <div class="polish-footer">
        <el-button size="small" data-test="prompt-polish-cancel" @click="onCancel">
          取消
        </el-button>
        <el-button
          size="small"
          type="primary"
          :disabled="!canConfirm"
          data-test="prompt-polish-confirm"
          @click="onConfirm"
        >
          确定
        </el-button>
      </div>
    </div>
  </el-popover>
</template>

<style scoped>
.polish-single-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  width: 28px;
  padding: 0;
  border: 1px solid var(--color-border-strong);
  border-radius: 6px;
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: var(--text-size-13);
  cursor: pointer;
  transition: all 0.15s ease;
}

.polish-single-btn:hover:not(:disabled) {
  border-color: var(--color-primary);
  background: var(--color-surface);
}

.polish-single-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.polish-split-group {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.polish-split-surface {
  display: inline-flex;
  align-items: stretch;
  height: 28px;
  border: 1px solid var(--color-border-strong);
  border-radius: 6px;
  background: var(--color-surface-muted);
  overflow: hidden;
  transition: border-color 0.15s ease;
}

.polish-split-group:not(.is-disabled) .polish-split-surface:hover {
  border-color: var(--color-primary);
}

.polish-split-group.is-disabled .polish-split-surface {
  opacity: 0.45;
}

.polish-split-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
  transition: background 0.15s ease;
}

.polish-split-btn:hover:not(:disabled) {
  background: var(--color-surface);
}

.polish-split-btn:disabled {
  cursor: not-allowed;
}

.polish-main-btn {
  width: 28px;
  font-size: var(--text-size-13);
}

.polish-dropdown-trigger {
  width: 18px;
  border-left: 1px solid var(--color-border-strong);
  font-size: var(--text-size-11);
}

.polish-dropdown-menu {
  position: absolute;
  bottom: calc(100% + 4px);
  right: 0;
  min-width: 170px;
  background: var(--color-surface);
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  padding: 4px;
  z-index: 100;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.polish-menu-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-size-12);
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
}

.polish-menu-item:hover {
  background: var(--color-surface-muted);
}

.polish-popover {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.polish-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--color-border);
}

.polish-head-left {
  display: flex;
  align-items: center;
  gap: 6px;
}

.polish-context-badge {
  font-size: var(--text-size-11);
  color: var(--color-primary);
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  padding: 1px 6px;
}

.polish-head-title {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.polish-head-status {
  font-size: var(--text-size-11);
  color: var(--color-accent);
}

.polish-messages {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 240px;
  overflow-y: auto;
  padding: 2px 0;
}

.polish-msg {
  display: flex;
}

.polish-msg.is-user {
  justify-content: flex-end;
}

.polish-msg.is-assistant {
  justify-content: flex-start;
}

.polish-msg-body {
  max-width: 92%;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: var(--text-size-12);
  line-height: 1.5;
  color: var(--color-text);
}

.polish-msg.is-user .polish-msg-body {
  padding: 6px 10px;
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  border: 1px solid var(--color-border);
  color: var(--color-text-muted);
}

.polish-msg.is-assistant .polish-msg-body {
  padding: 2px 0;
}

.polish-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--radius);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-size-11);
}

.polish-followup {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-top: 6px;
  border-top: 1px solid var(--color-border);
}

.polish-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
</style>
