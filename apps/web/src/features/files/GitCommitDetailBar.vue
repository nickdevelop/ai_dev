<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, CopyDocument } from '@element-plus/icons-vue'
import type { GitCommitItem } from './types'
import { formatCommitDate } from './changeTreeUtil'

const props = defineProps<{
  commit?: GitCommitItem
}>()

const emit = defineEmits<{
  reset: []
}>()

const formattedDate = computed(() =>
  props.commit ? formatCommitDate(props.commit.date, props.commit.timestamp) : '',
)

const displayShortHash = computed(() => {
  if (!props.commit) return ''
  return props.commit.shortHash || props.commit.hash.slice(0, 7)
})

const messageParts = computed(() => {
  const raw = (props.commit?.message || '').replace(/\r\n/g, '\n').trim()
  if (!raw) {
    return { subject: '(无提交说明)', body: '' }
  }
  const idx = raw.indexOf('\n')
  if (idx === -1) {
    return { subject: raw, body: '' }
  }
  return {
    subject: raw.slice(0, idx).trim(),
    body: raw.slice(idx + 1).trim(),
  }
})

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | undefined

async function copyHash() {
  if (!props.commit?.hash) return
  try {
    await navigator.clipboard.writeText(props.commit.hash)
    copied.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    // Clipboard permission or fallback
  }
}
</script>

<template>
  <div class="git-commit-detail-bar" data-test="git-commit-detail-bar">
    <div v-if="props.commit" class="detail-card">
      <!-- Header strip: short hash copy chip + return action -->
      <div class="detail-head">
        <button
          type="button"
          class="hash-chip"
          :title="`点击复制完整 Hash: ${props.commit.hash}`"
          :aria-label="`复制提交 Hash ${displayShortHash}`"
          data-test="copy-commit-hash-btn"
          @click="copyHash"
        >
          <svg
            class="hash-dot-icon"
            viewBox="0 0 16 16"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="3" />
            <line x1="8" y1="1" x2="8" y2="5" />
            <line x1="8" y1="11" x2="8" y2="15" />
          </svg>
          <span class="font-mono">{{ displayShortHash }}</span>
          <el-icon class="copy-icon">
            <Check v-if="copied" />
            <CopyDocument v-else />
          </el-icon>
          <span v-if="copied" class="copied-label">已复制</span>
        </button>

        <el-button
          link
          type="primary"
          size="small"
          title="返回当前未提交工作区变更"
          data-test="btn-reset-to-working"
          @click="emit('reset')"
        >
          返回未提交
        </el-button>
      </div>

      <!-- Message body: bold subject + optional details -->
      <div class="detail-body" data-test="commit-message-box">
        <div class="commit-subject">{{ messageParts.subject }}</div>
        <div v-if="messageParts.body" class="commit-body-text">{{ messageParts.body }}</div>
      </div>

      <!-- Single metadata footer: author + date -->
      <div class="detail-footer">
        <span class="author-name" :title="props.commit.author">
          {{ props.commit.author }}
        </span>
        <span class="commit-date font-mono">
          {{ formattedDate || props.commit.date }}
        </span>
      </div>
    </div>

    <div v-else class="detail-card detail-empty" data-test="commit-detail-empty">
      未选择或未找到提交信息
    </div>
  </div>
</template>

<style scoped>
.git-commit-detail-bar {
  padding: 8px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  flex-shrink: 0;
}

.detail-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
}

.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
}

.hash-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-11);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: border-color 0.12s ease-out, color 0.12s ease-out, background-color 0.12s ease-out;
}

.hash-chip:hover {
  border-color: var(--color-accent);
  color: var(--color-accent);
}

.hash-dot-icon {
  flex-shrink: 0;
  color: var(--color-text-muted);
}

.hash-chip:hover .hash-dot-icon {
  color: var(--color-accent);
}

.copy-icon {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.copied-label {
  font-size: var(--text-size-10);
  color: var(--color-success);
}

.detail-body {
  padding: 8px 9px;
  max-height: 120px;
  overflow-y: auto;
  user-select: text;
}

.commit-subject {
  font-size: var(--text-size-12);
  font-weight: 600;
  line-height: 1.45;
  color: var(--color-text);
  word-break: break-word;
}

.commit-body-text {
  margin-top: 4px;
  font-size: var(--text-size-11);
  line-height: 1.5;
  color: var(--color-text-muted);
  white-space: pre-wrap;
  word-break: break-word;
}

.detail-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.author-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.commit-date {
  flex-shrink: 0;
  white-space: nowrap;
}

.detail-empty {
  padding: 12px 8px;
  text-align: center;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}
</style>
