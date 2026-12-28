<script setup lang="ts">
// Distinct terminal-style card for user-triggered shell commands (`!` and `!!`).
// Visually separated from right-aligned user bubbles and borderless markdown
// agent replies so command input and output are immediately recognizable.
import { computed, ref } from 'vue'
import { copyToClipboard } from '../../../shared/clipboard'
import { formatMessageTime } from '../../../shared/format'
import type { ChatEntry } from '../state/entry'
import ToolOutput from './ToolOutput.vue'

const props = defineProps<{
  entry: ChatEntry
}>()

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

const isLocalOnly = computed(() => props.entry.excludeFromContext === true)
const modeClass = computed(() => (isLocalOnly.value ? 'is-local' : 'is-context'))
const modePrefix = computed(() => (isLocalOnly.value ? '!!' : '!'))
const modeLabel = computed(() => (isLocalOnly.value ? '仅本地' : '入上下文'))
const commandText = computed(() => props.entry.command ?? '')

const hasErrorExit = computed(
  () =>
    props.entry.isError === true ||
    (props.entry.exitCode !== undefined && props.entry.exitCode !== null && props.entry.exitCode !== 0),
)

const statusLabel = computed(() => {
  if (props.entry.streaming) return '运行中…'
  if (props.entry.cancelled) return '已取消'
  if (props.entry.exitCode === 0) return 'exit 0'
  if (props.entry.exitCode !== undefined && props.entry.exitCode !== null) {
    return `exit ${props.entry.exitCode}`
  }
  return ''
})

const statusClass = computed(() => {
  if (props.entry.streaming) return 'is-running'
  if (props.entry.cancelled) return 'is-cancelled'
  if (props.entry.exitCode === 0) return 'is-ok'
  if (hasErrorExit.value) return 'is-error'
  return ''
})

const durationLabel = computed(() => {
  const ms = props.entry.durationMs
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
})

async function copyCommand() {
  const text = props.entry.text
    ? `$ ${commandText.value}\n${props.entry.text}`
    : `$ ${commandText.value}`
  const ok = await copyToClipboard(text)
  if (!ok) return
  copied.value = true
  if (copyTimer) clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    copied.value = false
  }, 1500)
}
</script>

<template>
  <div
    class="shell-command-card"
    :class="[modeClass, { 'is-error': hasErrorExit }]"
    data-test="shell-command-card"
    :data-shell-mode="isLocalOnly ? 'local' : 'context'"
  >
    <div class="shell-card-head">
      <span class="shell-mode-badge" :class="modeClass" data-test="shell-mode-badge">
        <span class="shell-mode-prefix">{{ modePrefix }}</span>
        <span class="shell-mode-text">{{ modeLabel }}</span>
      </span>

      <code class="shell-command-line" data-test="shell-command-text">
        <span class="shell-prompt-glyph" aria-hidden="true">$</span>
        <span>{{ commandText }}</span>
      </code>

      <div class="shell-head-meta">
        <span v-if="statusLabel" class="shell-status-pill" :class="statusClass" data-test="shell-status">
          {{ statusLabel }}
        </span>
        <span v-if="durationLabel" class="shell-meta-text">{{ durationLabel }}</span>
        <span v-if="entry.timestamp" class="shell-meta-text">{{ formatMessageTime(entry.timestamp) }}</span>
        <button
          type="button"
          class="shell-copy-btn"
          :class="{ 'is-copied': copied }"
          data-test="shell-copy-btn"
          :title="copied ? '已复制' : '复制命令与输出'"
          :aria-label="copied ? '已复制' : '复制命令与输出'"
          @click="copyCommand"
        >
          <svg
            v-if="copied"
            viewBox="0 0 24 24"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
          <svg
            v-else
            viewBox="0 0 24 24"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        </button>
      </div>
    </div>

    <div v-if="entry.cwd" class="shell-cwd" :title="entry.cwd">{{ entry.cwd }}</div>

    <div v-if="entry.text || entry.streaming" class="shell-card-body" data-test="shell-command-output">
      <ToolOutput v-if="entry.text" :text="entry.text" :is-error="hasErrorExit" />
      <p v-else class="shell-running-hint" role="status">正在执行…</p>
    </div>
    <p v-else class="shell-empty-output">(无输出)</p>

    <div v-if="entry.truncated" class="shell-truncation-note" data-test="shell-truncation-note">
      输出已截断<template v-if="entry.fullOutputPath">，完整日志：<code>{{ entry.fullOutputPath }}</code></template>
    </div>
  </div>
</template>

<style scoped>
.shell-command-card {
  width: 100%;
  border: 1px solid var(--color-border-strong);
  border-left-width: 3px;
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  overflow: hidden;
  font-family: var(--font-mono);
}

.shell-command-card.is-context {
  border-left-color: var(--color-warning);
}

.shell-command-card.is-local {
  border-left-color: var(--color-success);
}

.shell-command-card.is-error {
  border-color: var(--color-danger-border);
  border-left-color: var(--color-danger);
}

.shell-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  flex-wrap: wrap;
}

.shell-mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: var(--radius);
  border: 1px solid transparent;
  font-size: var(--text-size-11);
  font-weight: 600;
  line-height: 1.4;
}

.shell-mode-badge.is-context {
  color: var(--color-warning);
  background: var(--color-warning-soft);
  border-color: var(--color-warning-border);
}

.shell-mode-badge.is-local {
  color: var(--color-success);
  background: var(--color-success-soft);
  border-color: var(--color-success-border);
}

.shell-mode-prefix {
  font-weight: 700;
}

.shell-command-line {
  flex: 1 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: var(--text-size-13);
  font-weight: 500;
  color: var(--color-text);
  word-break: break-word;
  white-space: pre-wrap;
}

.shell-prompt-glyph {
  flex-shrink: 0;
  color: var(--color-text-muted);
  user-select: none;
}

.shell-head-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  margin-left: auto;
}

.shell-status-pill {
  padding: 1px 6px;
  border-radius: var(--radius);
  font-size: var(--text-size-11);
  font-weight: 600;
  line-height: 1.3;
  border: 1px solid var(--color-border);
  color: var(--color-text-muted);
  background: var(--color-surface-muted);
}

.shell-status-pill.is-ok {
  color: var(--color-success);
  background: var(--color-success-soft);
  border-color: var(--color-success-border);
}

.shell-status-pill.is-error {
  color: var(--color-danger);
  background: var(--color-danger-soft);
  border-color: var(--color-danger-border);
}

.shell-status-pill.is-running {
  color: var(--color-info);
  background: var(--color-info-soft);
  border-color: var(--color-info-border);
}

.shell-status-pill.is-cancelled {
  color: var(--color-warning);
  background: var(--color-warning-soft);
  border-color: var(--color-warning-border);
}

.shell-meta-text {
  font-size: var(--text-size-meta);
  color: var(--color-text-muted);
}

.shell-copy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.shell-copy-btn:hover {
  color: var(--color-text);
  background: var(--color-surface-muted);
  border-color: var(--color-border);
}

.shell-copy-btn.is-copied {
  color: var(--color-success);
}

.shell-cwd {
  padding: 3px 10px 0;
  font-size: var(--text-size-meta);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell-card-body {
  padding: 8px 10px;
}

.shell-running-hint,
.shell-empty-output {
  margin: 0;
  padding: 6px 10px;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.shell-truncation-note {
  padding: 4px 10px 6px;
  border-top: 1px solid var(--color-border);
  font-size: var(--text-size-meta);
  color: var(--color-text-muted);
  word-break: break-all;
}
</style>
