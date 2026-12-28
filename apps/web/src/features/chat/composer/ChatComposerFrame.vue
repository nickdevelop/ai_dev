<script setup lang="ts">
// One composer for every chat surface: the agent session panel, the new-session
// page, and the pure-chat / quick-assistant popover. It owns the bordered box,
// the elastic textarea (see useComposerAutosize), the drag handle and the
// send/stop split button with its submit-key menu — the parts those three
// surfaces used to each re-implement.
//
// Everything agent- or page-specific stays outside and arrives through slots:
// the `@` / slash dropdown (`overlay`), prompt and session tags (`tags`), the
// image tray (`attachments`), and the toolbar controls (`bar-left` /
// `bar-right`). The dropdown needs the textarea, so it gets it through the
// `ready` event instead of the composer learning about mention sources.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { type SendShortcut, shouldSubmitOnKeydown } from './sendShortcut'
import { useComposerAutosize } from './useComposerAutosize'
import type { ShellCommandMode } from '../../../shared/utils/promptBlock'

const props = withDefaults(
  defineProps<{
    modelValue: string
    /** textarea 的 DOM id，同时用于 label 的 for 关联（`#message-text` 等选择器由此而来）。 */
    inputId: string
    label?: string
    placeholder?: string
    disabled?: boolean
    /** 自适应下限与上限（行）；超过上限内部滚动。 */
    minLines?: number
    maxLines?: number
    /** 隐藏拖拽手柄（紧凑悬浮面板用），不影响弹性高度。 */
    resizable?: boolean
    /** 生成中：主按钮呈停止态（文案与配色由调用方通过 sendLabel/sendTitle 决定）。 */
    running?: boolean
    /** 主按钮是否可点（发送与停止共用同一个开关，语义由调用方持有）。 */
    canSend?: boolean
    sendLabel?: string
    sendTitle?: string
    /** 提交快捷键：状态由调用方经 useComposerKeyboard 持有（占位文案也要用它）。 */
    sendShortcut: SendShortcut
    sendMenuOpen?: boolean
    showShortcutMenu?: boolean
    inputTest?: string
    sendTest?: string
    /** 补全浮层优先取用按键（方向键 / Enter / Esc），返回 true 表示已被消费。 */
    interceptKeydown?: (event: KeyboardEvent) => boolean
    /** Shell 命令模式标识：`!` 入上下文（context），`!!` 仅本地（local）。 */
    shellMode?: ShellCommandMode
  }>(),
  {
    label: '发送消息',
    placeholder: '',
    disabled: false,
    minLines: 3,
    maxLines: 10,
    resizable: true,
    running: false,
    canSend: true,
    sendMenuOpen: false,
    showShortcutMenu: true,
    shellMode: 'none',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  submit: []
  'update:sendMenuOpen': [open: boolean]
  'set-shortcut': [shortcut: SendShortcut]
  input: [event: Event]
  compositionstart: []
  compositionend: [event: Event]
  paste: [event: ClipboardEvent]
  dragover: [event: DragEvent]
  drop: [event: DragEvent]
  ready: [element: HTMLTextAreaElement]
}>()

const textareaEl = ref<HTMLTextAreaElement | null>(null)

const { sizeStyle, beginResize, resetHeight, measure } = useComposerAutosize(textareaEl, {
  minLines: () => props.minLines,
  maxLines: () => props.maxLines,
})

const sendButtonClass = computed(() => {
  if (props.running) return 'stop-button'
  if (props.shellMode === 'context') return 'shell-context-button'
  if (props.shellMode === 'local') return 'shell-local-button'
  return 'send-button'
})
const sendTriggerClass = computed(() => {
  if (props.running) return 'stop-trigger'
  if (props.shellMode === 'context') return 'shell-context-trigger'
  if (props.shellMode === 'local') return 'shell-local-trigger'
  return 'send-trigger'
})

const resolvedSendLabel = computed(() => props.sendLabel ?? (props.running ? '停止' : '发送'))
const resolvedSendTitle = computed(
  () =>
    props.sendTitle ??
    (props.running
      ? '停止'
      : `发送 (${props.sendShortcut === 'ctrl-enter' ? 'Ctrl+Enter' : 'Enter'})`),
)

// 调用方在提交前自行决定这是发送还是打断（会话面板运行中的主按钮就是「停止」）。
function submit() {
  emit('submit')
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (props.interceptKeydown?.(event)) return
  if (shouldSubmitOnKeydown(event, props.sendShortcut)) {
    event.preventDefault()
    emit('submit')
  }
}

function onInput(event: Event) {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
  emit('input', event)
  void nextTick(measure)
}

function onCompositionEnd(event: Event) {
  emit('compositionend', event)
  void nextTick(measure)
}

function onPaste(event: ClipboardEvent) {
  emit('paste', event)
  void nextTick(measure)
}

function onDragOver(event: DragEvent) {
  emit('dragover', event)
}

function onDrop(event: DragEvent) {
  emit('drop', event)
  void nextTick(measure)
}

function toggleSendMenu() {
  emit('update:sendMenuOpen', !props.sendMenuOpen)
}

function chooseShortcut(shortcut: SendShortcut) {
  emit('set-shortcut', shortcut)
}

function focus() {
  textareaEl.value?.focus()
}

// 润色回填、外部清空、草稿恢复都会绕过 input 事件。
watch(
  () => props.modelValue,
  () => {
    void nextTick(measure)
  },
)

function onWindowClick(event: MouseEvent) {
  if (!props.sendMenuOpen) return
  const target = event.target as Element | null
  if (target && !target.closest('.send-split-group')) {
    emit('update:sendMenuOpen', false)
  }
}

onMounted(() => {
  window.addEventListener('click', onWindowClick)
  if (textareaEl.value) emit('ready', textareaEl.value)
})

onBeforeUnmount(() => {
  window.removeEventListener('click', onWindowClick)
})

defineExpose({ focus, textarea: textareaEl })
</script>

<template>
  <div
    class="composer-frame"
    :class="{
      'is-shell-context': shellMode === 'context',
      'is-shell-local': shellMode === 'local',
    }"
    :data-shell-mode="shellMode"
    @dragover.prevent="onDragOver"
    @drop.prevent="onDrop"
  >
    <div
      v-if="resizable"
      class="composer-resizer"
      data-test="composer-resizer"
      title="拖拽调整输入框高度，双击恢复自适应"
      @mousedown="beginResize"
      @dblclick="resetHeight"
    >
      <span class="resizer-handle"></span>
    </div>

    <slot name="overlay" />
    <slot name="tags" />

    <label class="composer-label" :for="inputId">{{ label }}</label>
    <textarea
      :id="inputId"
      ref="textareaEl"
      class="composer-textarea"
      :class="{
        'is-shell-context': shellMode === 'context',
        'is-shell-local': shellMode === 'local',
      }"
      :rows="minLines"
      :value="modelValue"
      :disabled="disabled"
      :placeholder="placeholder"
      :style="sizeStyle"
      :data-test="inputTest"
      @input="onInput"
      @keydown="onKeydown"
      @paste="onPaste"
      @compositionstart="emit('compositionstart')"
      @compositionend="onCompositionEnd"
    ></textarea>

    <slot name="attachments" />

    <div class="composer-bar">
      <div v-if="$slots['bar-left']" class="composer-tools">
        <slot name="bar-left" />
      </div>
      <div v-else class="composer-tools is-empty"></div>
      <div class="composer-actions">
        <slot name="bar-right" />
        <div class="send-split-group" data-test="send-split-group">
          <button
            type="button"
            class="composer-action send-main-btn"
            :class="sendButtonClass"
            :disabled="!canSend"
            :title="resolvedSendTitle"
            :data-test="sendTest ?? 'composer-send-btn'"
            @click="submit"
          >
            {{ resolvedSendLabel }}
          </button>
          <button
            v-if="showShortcutMenu"
            type="button"
            class="send-dropdown-trigger"
            :class="[sendTriggerClass, { 'is-open': sendMenuOpen }]"
            data-test="send-shortcut-toggle"
            aria-label="选择发送快捷键"
            title="选择发送快捷键"
            @click.stop="toggleSendMenu"
          >
            <svg class="dropdown-arrow" viewBox="0 0 24 24" width="10" height="10" fill="currentColor">
              <path d="M7 10l5 5 5-5z" />
            </svg>
          </button>
          <div
            v-if="showShortcutMenu && sendMenuOpen"
            class="send-dropdown-menu"
            data-test="send-shortcut-menu"
          >
            <button
              type="button"
              class="send-menu-item"
              :class="{ selected: sendShortcut === 'enter' }"
              data-test="shortcut-enter"
              @click="chooseShortcut('enter')"
            >
              <span class="menu-check">
                <svg v-if="sendShortcut === 'enter'" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="3 8 6 11 13 4" />
                </svg>
              </span>
              <span class="menu-content">
                <span class="menu-label">Enter 发送</span>
                <span class="menu-hint">Shift+Enter 换行</span>
              </span>
            </button>
            <button
              type="button"
              class="send-menu-item"
              :class="{ selected: sendShortcut === 'ctrl-enter' }"
              data-test="shortcut-ctrl-enter"
              @click="chooseShortcut('ctrl-enter')"
            >
              <span class="menu-check">
                <svg v-if="sendShortcut === 'ctrl-enter'" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="3 8 6 11 13 4" />
                </svg>
              </span>
              <span class="menu-content">
                <span class="menu-label">Ctrl+Enter 发送</span>
                <span class="menu-hint">Enter 换行</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 输入区外壳：会话面板 / 新建会话 / 纯聊天共用一份，弹性高度以 --composer-line-height
   换算，「N 行」跟随真实行高而不是硬编码像素表。 */
.composer-frame {
  --composer-line-height: 1.5;

  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  transition: border-color 0.15s ease-out;
}

.composer-frame:focus-within {
  border-color: var(--color-accent);
}

.composer-frame.is-shell-context {
  border-color: var(--color-warning-border);
  border-left: 3px solid var(--color-warning);
  background: var(--color-warning-soft);
}

.composer-frame.is-shell-context:focus-within {
  border-color: var(--color-warning);
}

.composer-frame.is-shell-local {
  border-color: var(--color-success-border);
  border-left: 3px solid var(--color-success);
  background: var(--color-success-soft);
}

.composer-frame.is-shell-local:focus-within {
  border-color: var(--color-success);
}

.composer-textarea.is-shell-context,
.composer-textarea.is-shell-local {
  font-family: var(--font-mono);
}

.composer-textarea.is-shell-context {
  caret-color: var(--color-warning);
}

.composer-textarea.is-shell-local {
  caret-color: var(--color-success);
}

.composer-resizer {
  height: 8px;
  margin: -4px -8px 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: ns-resize;
  user-select: none;
}

.composer-resizer .resizer-handle {
  width: 36px;
  height: 3px;
  border-radius: 2px;
  background: var(--color-border-strong);
  opacity: 0.55;
  transition: opacity 0.15s ease, background-color 0.15s ease;
}

.composer-resizer:hover .resizer-handle {
  opacity: 1;
  background: var(--color-primary);
}

.composer-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.composer-textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 2px 0;
  border: none;
  outline: none;
  resize: none;
  overflow-y: auto;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-size-14);
  line-height: var(--composer-line-height);
}

.composer-textarea::placeholder {
  color: var(--color-text-muted);
}

.composer-textarea:disabled {
  cursor: default;
}

.composer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
  border-top: 1px solid var(--color-border);
  min-height: var(--control-height);
}

.composer-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex-wrap: wrap;
}

.composer-tools.is-empty {
  display: none;
}

.composer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 发送 / 停止主按钮 + 提交快捷键菜单 */
.send-split-group {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.send-split-group .send-main-btn {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
  border-right: none;
}

.composer-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--control-height);
  min-width: 48px;
  padding: 0 12px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  cursor: pointer;
  font: inherit;
  font-size: var(--text-size-12);
  font-weight: 500;
  transition: all 0.15s ease;
}

.composer-action.send-button {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-surface);
}

.composer-action.send-button:disabled {
  background: var(--color-info-border);
  border-color: var(--color-info-border);
  cursor: default;
}

.composer-action.shell-context-button {
  background: var(--color-warning);
  border-color: var(--color-warning);
  color: var(--color-surface);
}

.composer-action.shell-context-button:disabled {
  opacity: 0.55;
  cursor: default;
}

.composer-action.shell-local-button {
  background: var(--color-success);
  border-color: var(--color-success);
  color: var(--color-surface);
}

.composer-action.shell-local-button:disabled {
  opacity: 0.55;
  cursor: default;
}

.composer-action.stop-button {
  color: var(--color-danger);
  border-color: var(--color-danger-border);
}

.send-dropdown-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: var(--control-height);
  width: 20px;
  padding: 0;
  border: 1px solid var(--color-border-strong);
  border-top-right-radius: var(--radius);
  border-bottom-right-radius: var(--radius);
  cursor: pointer;
  transition: all 0.15s ease;
}

.send-dropdown-trigger.send-trigger {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-surface);
  border-left: 1px solid var(--color-primary-hover);
}

.send-dropdown-trigger.shell-context-trigger {
  background: var(--color-warning);
  border-color: var(--color-warning);
  color: var(--color-surface);
  border-left: 1px solid var(--color-warning-border);
}

.send-dropdown-trigger.shell-local-trigger {
  background: var(--color-success);
  border-color: var(--color-success);
  color: var(--color-surface);
  border-left: 1px solid var(--color-success-border);
}

.send-dropdown-trigger.stop-trigger {
  background: var(--color-surface);
  border-color: var(--color-danger-border);
  color: var(--color-danger);
  border-left: 1px solid var(--color-danger-border);
}

.send-dropdown-menu {
  position: absolute;
  bottom: calc(100% + 4px);
  right: 0;
  min-width: 176px;
  background: var(--color-surface);
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
  padding: 4px;
  z-index: 100;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.send-menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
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
  transition: background 0.15s ease;
}

.send-menu-item:hover {
  background: var(--color-surface-muted);
}

.send-menu-item.selected {
  font-weight: 600;
  color: var(--color-primary);
}

.menu-check {
  width: 12px;
  display: inline-flex;
  align-items: center;
  color: var(--color-primary);
}

.menu-content {
  display: flex;
  flex-direction: column;
}

.menu-hint {
  font-size: var(--text-size-meta);
  color: var(--color-text-muted);
}
</style>
