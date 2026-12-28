<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { TurnFileDiffResponse } from '../../api/sessions'
import type { CodeCommentCard } from './types'
import { computeDiffHunks, type DiffHunkLine } from './diffHunks'

const props = withDefaults(
  defineProps<{
    filePath: string
    diff: TurnFileDiffResponse | null
    loading: boolean
    error: string
    contextLines?: number
  }>(),
  {
    contextLines: 3,
  },
)

const emit = defineEmits<{
  retry: []
  'add-comment': [card: CodeCommentCard]
}>()

const activeCommentLine = ref<DiffHunkLine | null>(null)
const commentText = ref('')
const commentInputRef = ref<HTMLTextAreaElement | null>(null)

const fileName = computed(() => {
  const parts = props.filePath.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] || props.filePath
})

const computedDiff = computed(() => {
  if (!props.diff || props.diff.isBinary) {
    return { hunks: [], truncated: false }
  }
  return computeDiffHunks(
    props.diff.originalContent ?? '',
    props.diff.modifiedContent ?? '',
    props.contextLines,
  )
})

function openComment(line: DiffHunkLine) {
  if (line.newLine === null) return
  activeCommentLine.value = line
  commentText.value = ''
  void nextTick(() => {
    commentInputRef.value?.focus()
  })
}

function closeComment() {
  activeCommentLine.value = null
  commentText.value = ''
}

function submitComment() {
  const text = commentText.value.trim()
  const line = activeCommentLine.value
  if (!text || !line || line.newLine === null) return
  emit('add-comment', {
    id: `diff-comment-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    filePath: props.filePath,
    fileName: fileName.value,
    startLine: line.newLine,
    endLine: line.newLine,
    codeSnippet: line.text,
    comment: text,
    createdAt: Date.now(),
  })
  closeComment()
}

function onCommentKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    closeComment()
  } else if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    submitComment()
  }
}

function isCommentingLine(line: DiffHunkLine): boolean {
  return (
    activeCommentLine.value !== null &&
    activeCommentLine.value.newLine === line.newLine &&
    activeCommentLine.value.kind === line.kind &&
    activeCommentLine.value.oldLine === line.oldLine
  )
}
</script>

<template>
  <div class="tfd-body" data-test="turn-file-diff-hunks">
    <div v-if="props.loading" class="tfd-state">
      正在加载文件变更…
    </div>

    <div v-else-if="props.error" class="tfd-state is-error">
      <span>{{ props.error }}</span>
      <button type="button" class="tfd-retry-btn" @click="emit('retry')">重试</button>
    </div>

    <div v-else-if="props.diff?.isBinary" class="tfd-state">
      二进制文件变更，无法展示文本差异。
    </div>

    <div v-else-if="!props.diff || computedDiff.hunks.length === 0" class="tfd-state">
      该文件在此轮中没有文本变更。
    </div>

    <div v-else class="tfd-hunks">
      <div
        v-for="(hunk, hunkIdx) in computedDiff.hunks"
        :key="`${hunkIdx}:${hunk.header}`"
        class="tfd-hunk"
      >
        <div class="tfd-hunk-header">{{ hunk.header }}</div>

        <template v-for="(line, lineIdx) in hunk.lines" :key="`${hunkIdx}:${lineIdx}`">
          <div class="tfd-line" :class="`is-${line.kind}`">
            <span class="tfd-gutter tfd-gutter-old">{{ line.oldLine ?? '' }}</span>
            <span class="tfd-gutter tfd-gutter-new">{{ line.newLine ?? '' }}</span>
            <span class="tfd-sign" aria-hidden="true">{{
              line.kind === 'add' ? '+' : line.kind === 'delete' ? '-' : ' '
            }}</span>
            <code class="tfd-code">{{ line.text || ' ' }}</code>
            <button
              v-if="line.newLine !== null"
              type="button"
              class="tfd-comment-btn"
              :title="`在第 ${line.newLine} 行添加评论`"
              aria-label="添加评论"
              @click.stop="openComment(line)"
            >
              +
            </button>
          </div>

          <div
            v-if="isCommentingLine(line)"
            class="tfd-comment-editor"
            data-test="hunk-inline-comment"
            @click.stop
          >
            <div class="tfd-comment-meta">
              <span>{{ fileName }} · L{{ line.newLine }}</span>
              <button type="button" class="tfd-comment-close" @click="closeComment">×</button>
            </div>
            <textarea
              ref="commentInputRef"
              v-model="commentText"
              class="tfd-comment-textarea"
              rows="2"
              placeholder="输入修改意见… (Enter 确认，回填聊天输入框)"
              @keydown="onCommentKeydown"
            ></textarea>
            <div class="tfd-comment-actions">
              <span class="tfd-comment-tip">Enter 确认 · Esc 取消</span>
              <div class="tfd-comment-btns">
                <button type="button" class="tfd-btn-cancel" @click="closeComment">取消</button>
                <button type="button" class="tfd-btn-submit" @click="submitComment">添加到对话</button>
              </div>
            </div>
          </div>
        </template>
      </div>

      <div v-if="computedDiff.truncated" class="tfd-truncated">
        文件变更过大，仅展示部分差异行。
      </div>
    </div>
  </div>
</template>

<style scoped>
.tfd-body {
  background: var(--color-surface);
  font-family: var(--font-mono);
  font-size: var(--text-size-12);
  line-height: 1.5;
  overflow-x: hidden;
}

.tfd-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 16px 12px;
  color: var(--color-text-muted);
  font-family: var(--font-sans);
  font-size: var(--text-size-12);
}

.tfd-state.is-error {
  color: var(--color-danger);
}

.tfd-retry-btn {
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: var(--text-size-11);
  cursor: pointer;
}

.tfd-hunks {
  display: flex;
  flex-direction: column;
}

.tfd-hunk-header {
  padding: 3px 10px;
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  border-top: 1px solid var(--color-border);
  border-bottom: 1px solid var(--color-border);
  font-size: var(--text-size-11);
  user-select: none;
}

.tfd-hunk:first-child .tfd-hunk-header {
  border-top: none;
}

.tfd-line {
  position: relative;
  display: flex;
  align-items: flex-start;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding-right: 6px;
}

.tfd-line.is-add {
  background: color-mix(in srgb, var(--color-success) 12%, transparent);
}

.tfd-line.is-delete {
  background: color-mix(in srgb, var(--color-danger) 11%, transparent);
}

.tfd-gutter {
  flex-shrink: 0;
  width: 40px;
  padding: 0 6px;
  text-align: right;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  user-select: none;
  opacity: 0.78;
}

.tfd-sign {
  flex-shrink: 0;
  width: 16px;
  text-align: center;
  user-select: none;
  color: var(--color-text-muted);
}

.tfd-line.is-add .tfd-sign {
  color: var(--color-success);
}

.tfd-line.is-delete .tfd-sign {
  color: var(--color-danger);
}

.tfd-code {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  color: var(--color-text);
  font-family: inherit;
}

.tfd-comment-btn {
  flex-shrink: 0;
  margin-left: 6px;
  margin-top: 1px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid var(--color-primary);
  background: var(--color-primary);
  color: #fff;
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s;
}

.tfd-line:hover .tfd-comment-btn,
.tfd-comment-btn:focus-visible {
  opacity: 1;
}

.tfd-comment-editor {
  margin: 6px 10px;
  padding: 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  font-family: var(--font-sans);
}

.tfd-comment-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.tfd-comment-close {
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  font-size: 14px;
}

.tfd-comment-textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  padding: 6px 8px;
  background: var(--color-surface-muted);
  color: var(--color-text);
  font-size: var(--text-size-12);
  resize: vertical;
}

.tfd-comment-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 6px;
}

.tfd-comment-tip {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.tfd-comment-btns {
  display: flex;
  gap: 6px;
}

.tfd-btn-cancel,
.tfd-btn-submit {
  padding: 3px 10px;
  border-radius: 4px;
  font-size: var(--text-size-12);
  cursor: pointer;
}

.tfd-btn-cancel {
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-muted);
}

.tfd-btn-submit {
  border: 1px solid var(--color-primary);
  background: var(--color-primary);
  color: #fff;
}

.tfd-truncated {
  padding: 6px 10px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-family: var(--font-sans);
  font-size: var(--text-size-11);
}
</style>
