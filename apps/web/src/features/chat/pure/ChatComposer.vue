<script setup lang="ts">
// Composer for the pure-chat area. It keeps only what a chat needs: text,
// optional images, a model picker, send and stop. Agent-only controls
// (approval mode, slash commands, workspace mentions, context meter) are
// deliberately absent. The box, the elastic textarea and the send/stop split
// button are shared with the agent surfaces through ChatComposerFrame.
import { computed, nextTick, ref } from 'vue'
import type { ImageAttachment } from '../../../api/messageTypes'
import ChatComposerFrame from '../composer/ChatComposerFrame.vue'
import ComposerAttachmentTags, {
  type AttachedKnowledgeDocTag,
} from '../composer/ComposerAttachmentTags.vue'
import ComposerDropdown from '../composer/dropdown/ComposerDropdown.vue'
import { useComposerDropdown } from '../composer/dropdown/useComposerDropdown'
import ComposerImageTray from '../composer/ComposerImageTray.vue'
import ImagePreviewModal from '../rendering/ImagePreviewModal.vue'
import ThinkingLevelSelect from '../../../shared/components/ThinkingLevelSelect.vue'
import ChatModelSelect from './ChatModelSelect.vue'
import {
  imageAttachmentFromFile,
  imageValidationError,
} from '../composer/imageFiles'
import { useComposerKeyboard } from '../composer/useComposerKeyboard'

const MAX_IMAGES = 4

const props = defineProps<{
  text: string
  images: ImageAttachment[]
  modelId: number | null
  thinkingLevel?: string
  thinkingLevels?: string[]
  running: boolean
  disabled?: boolean
  hasModels: boolean
  supportsImage: boolean
  editing?: boolean
  modelFallbackLabel?: string
  // compact hides the drag-to-resize handle and caps the textarea for a
  // constrained surface such as the quick-assistant popover.
  compact?: boolean
  // inputId keeps label/for association unique when two composers are mounted
  // at once (main Chat page + quick-assistant popover).
  inputId?: string
  placeholder?: string
  enableKnowledgeMention?: boolean
  knowledgeDocs?: readonly AttachedKnowledgeDocTag[]
}>()

const emit = defineEmits<{
  'update:text': [value: string]
  'update:images': [value: ImageAttachment[]]
  'update:modelId': [value: number]
  'update:thinkingLevel': [value: string]
  'update:knowledgeDocs': [value: AttachedKnowledgeDocTag[]]
  send: []
  stop: []
  'cancel-edit': []
}>()

const fileInput = ref<HTMLInputElement | null>(null)
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const preview = ref<ImageAttachment | null>(null)
const previewVisible = ref(false)
const notice = ref('')

const imageModeBlocked = computed(() => props.images.length > 0 && !props.supportsImage)
const resolvedInputId = computed(() => props.inputId ?? 'pure-chat-message')
const resolvedPlaceholder = computed(() => {
  if (props.running) return '正在生成回复…'
  if (props.placeholder) return props.placeholder
  return sendShortcut.value === 'ctrl-enter'
    ? '给 Chat 发送消息 (Ctrl+Enter 发送，Enter 换行)'
    : '给 Chat 发送消息 (Enter 发送，Shift+Enter 换行)'
})
// 紧凑浮窗里 6 行封顶，主聊天页与会话面板同档 3~10 行。
const minLines = computed(() => (props.compact ? 2 : 3))
const maxLines = computed(() => (props.compact ? 6 : 10))
const canSend = computed(
  () =>
    !props.running &&
    !props.disabled &&
    props.hasModels &&
    props.modelId !== null &&
    !imageModeBlocked.value &&
    (props.text.trim() !== '' || props.images.length > 0 || (props.knowledgeDocs?.length ?? 0) > 0),
)

function attachKnowledgeDocTag(doc: AttachedKnowledgeDocTag) {
  if (!props.enableKnowledgeMention) return
  const current = props.knowledgeDocs ?? []
  if (current.some((d) => d.kbSlug === doc.kbSlug && d.path === doc.path)) return
  emit('update:knowledgeDocs', [...current, { ...doc }])
}

function removeKnowledgeDocTag(kbSlug: string, path: string) {
  const current = props.knowledgeDocs ?? []
  emit(
    'update:knowledgeDocs',
    current.filter((d) => !(d.kbSlug === kbSlug && d.path === path)),
  )
}

// KnowledgeMentionSource removed in v1
const dropdown = useComposerDropdown({
  sources: [],
  text: computed(() => props.text),
  defaultMentionSubMode: 'knowledge',
  onApplyText(newText, newCursor) {
    emit('update:text', newText)
    void nextTick(() => {
      if (textareaRef.value) {
        textareaRef.value.focus()
        textareaRef.value.setSelectionRange(newCursor, newCursor)
      }
    })
  },
})

function onComposerReady(el: HTMLTextAreaElement) {
  textareaRef.value = el
}

function onTextareaInput() {
  if (props.enableKnowledgeMention && textareaRef.value) {
    void dropdown.onInput(textareaRef.value)
  }
}

function onCompositionEnd() {
  if (props.enableKnowledgeMention && textareaRef.value) {
    dropdown.onCompositionEnd(textareaRef.value)
  }
}

function interceptComposerKeydown(event: KeyboardEvent): boolean {
  if (!props.enableKnowledgeMention) return false
  return dropdown.onKeydown(event)
}

// The send shortcut and its split-button menu mirror the agent session's
// composer: the choice is persisted globally so both composers always offer the
// same submit key. The frame renders the menu and reads the key on keydown.
const { sendShortcut, sendMenuOpen, setShortcut } = useComposerKeyboard(() => submit())

function onSendMenuOpenChange(open: boolean) {
  sendMenuOpen.value = open
}

const composerLabel = computed(() => (props.running ? '停止' : '发送'))
const sendButtonTitle = computed(() => {
  if (props.running) return '停止'
  return sendShortcut.value === 'ctrl-enter' ? '发送 (Ctrl+Enter)' : '发送 (Enter)'
})

function submit() {
  if (props.running) {
    emit('stop')
    return
  }
  if (!canSend.value) return
  emit('send')
}

function onText(value: string) {
  emit('update:text', value)
}

function triggerFileInput() {
  fileInput.value?.click()
}

async function addFiles(files: FileList | File[]) {
  notice.value = ''
  const next = [...props.images]
  for (const file of Array.from(files)) {
    if (next.length >= MAX_IMAGES) {
      notice.value = `单次最多添加 ${MAX_IMAGES} 张图片`
      break
    }
    if (!file.type.startsWith('image/')) {
      notice.value = `仅支持图片: ${file.name || '未命名文件'}`
      continue
    }
    const validationError = imageValidationError(file)
    if (validationError !== null) {
      notice.value = validationError
      continue
    }
    try {
      next.push(await imageAttachmentFromFile(file))
    } catch {
      notice.value = `读取图片失败: ${file.name || '未命名图片'}`
    }
  }
  emit('update:images', next)
}

function onFileInput(event: Event) {
  const target = event.target as HTMLInputElement
  if (target.files && target.files.length > 0) void addFiles(target.files)
  target.value = ''
}

function onPaste(event: ClipboardEvent) {
  const files = event.clipboardData?.files
  if (files && files.length > 0) {
    event.preventDefault()
    void addFiles(files)
  }
}

function onDrop(event: DragEvent) {
  if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
    event.preventDefault()
    void addFiles(event.dataTransfer.files)
  }
}

function removeImage(id: string) {
  emit(
    'update:images',
    props.images.filter((image) => image.id !== id),
  )
}

function openPreview(image: ImageAttachment) {
  preview.value = image
  previewVisible.value = true
}

function closePreview() {
  previewVisible.value = false
  preview.value = null
}
</script>

<template>
  <form class="chat-composer flex flex-col gap-2" @submit.prevent="submit">
    <div
      v-if="props.editing"
      class="chat-edit-banner flex items-center justify-between gap-3 px-3 py-1.5 rounded bg-warning-soft border border-warning text-xs text-warning"
      data-test="chat-edit-banner"
      role="status"
    >
      <span>正在编辑历史消息；发送后将删除该消息之后的内容。</span>
      <button type="button" class="chat-edit-cancel font-medium text-accent hover:underline" @click="emit('cancel-edit')">取消</button>
    </div>

    <el-alert
      v-if="!props.hasModels"
      type="warning"
      :closable="false"
      show-icon
      class="chat-composer-note"
      title="尚未配置可用模型，请先到「设置 → 模型管理」添加并启用模型。"
    />
    <el-alert
      v-else-if="imageModeBlocked"
      type="warning"
      :closable="false"
      show-icon
      class="chat-composer-note"
      title="当前模型不支持图片输入，请更换模型或移除图片。"
    />
    <el-alert
      v-if="notice"
      type="warning"
      :closable="false"
      show-icon
      class="chat-composer-note"
      :title="notice"
    />

    <ChatComposerFrame
      :model-value="props.text"
      :input-id="resolvedInputId"
      :placeholder="resolvedPlaceholder"
      :min-lines="minLines"
      :max-lines="maxLines"
      :resizable="!props.compact"
      :running="props.running"
      :can-send="props.running || canSend"
      :send-label="composerLabel"
      :send-title="sendButtonTitle"
      :send-shortcut="sendShortcut"
      :send-menu-open="sendMenuOpen"
      :intercept-keydown="interceptComposerKeydown"
      input-test="chat-input"
      send-test="chat-send-btn"
      @update:model-value="onText"
      @update:send-menu-open="onSendMenuOpenChange"
      @set-shortcut="setShortcut"
      @submit="submit"
      @input="onTextareaInput"
      @compositionstart="dropdown.onCompositionStart"
      @compositionend="onCompositionEnd"
      @paste="onPaste"
      @drop="onDrop"
      @ready="onComposerReady"
    >
      <template v-if="props.enableKnowledgeMention" #overlay>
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

      <template v-if="props.enableKnowledgeMention && (props.knowledgeDocs?.length ?? 0) > 0" #tags>
        <ComposerAttachmentTags
          :knowledge-docs="props.knowledgeDocs"
          @remove-knowledge="removeKnowledgeDocTag"
        />
      </template>

      <template #attachments>
        <ComposerImageTray :images="props.images" @remove="removeImage" @preview="openPreview" />
      </template>

      <template #bar-left>
        <button
          type="button"
          class="chat-attach-btn w-7 h-7 flex items-center justify-center rounded border border-platform-border hover:border-platform-border-strong hover:bg-platform-surface-muted text-platform-text-muted hover:text-platform-text disabled:opacity-40 disabled:cursor-not-allowed transition-colors duration-150"
          :disabled="!props.supportsImage || props.images.length >= MAX_IMAGES"
          :title="props.supportsImage ? '添加图片' : '当前模型不支持图片'"
          aria-label="添加图片"
          data-test="chat-attach-btn"
          @click="triggerFileInput"
        >
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="8" y1="3" x2="8" y2="13" />
            <line x1="3" y1="8" x2="13" y2="8" />
          </svg>
        </button>
        <input
          ref="fileInput"
          type="file"
          accept="image/*"
          multiple
          class="hidden-file-input hidden"
          data-test="chat-file-input"
          @change="onFileInput"
        />
        <ChatModelSelect
          :model-value="props.modelId"
          :disabled="props.running"
          :fallback-label="props.modelFallbackLabel"
          @update:model-value="emit('update:modelId', $event)"
        />
        <ThinkingLevelSelect
          v-if="props.thinkingLevels && props.thinkingLevels.length > 0"
          :model-value="props.thinkingLevel ?? ''"
          :options="props.thinkingLevels"
          :disabled="props.running"
          @update:model-value="emit('update:thinkingLevel', $event)"
        />
      </template>

      <template v-if="$slots['bar-right']" #bar-right>
        <slot name="bar-right" />
      </template>
    </ChatComposerFrame>

    <ImagePreviewModal :image="preview" :visible="previewVisible" @close="closePreview" />
  </form>
</template>
