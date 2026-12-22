<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Check } from '@element-plus/icons-vue'
import { commitGitChanges } from '../../api/files'
import type { GitCommitItem } from './types'

const props = defineProps<{
  projectId: number
  worktreeId?: number
  stagedCount: number
  unstagedCount: number
}>()

const emit = defineEmits<{
  committed: [commit: GitCommitItem]
  stageAllAndCommit: [message: string]
  error: [msg: string]
}>()

const commitMessage = ref('')
const committing = ref(false)
const localError = ref('')
const textareaRef = ref<HTMLTextAreaElement | null>(null)

const totalChangeCount = computed(() => props.stagedCount + props.unstagedCount)

const canCommit = computed(() => {
  return commitMessage.value.trim().length > 0 && totalChangeCount.value > 0
})

const statusLabel = computed(() => {
  if (props.stagedCount > 0) return `已暂存 ${props.stagedCount} 个文件`
  if (props.unstagedCount > 0) return `将自动暂存 ${props.unstagedCount} 个文件`
  return '工作区干净'
})

function resizeTextarea() {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  const nextHeight = Math.min(144, Math.max(48, el.scrollHeight))
  el.style.height = `${nextHeight}px`
}

watch(commitMessage, () => {
  void nextTick(resizeTextarea)
})

async function submitCommit() {
  const msg = commitMessage.value.trim()
  if (!msg || committing.value) return

  localError.value = ''

  // If no staged changes but there are unstaged changes, stage all and commit
  if (props.stagedCount === 0 && props.unstagedCount > 0) {
    emit('stageAllAndCommit', msg)
    commitMessage.value = ''
    return
  }

  committing.value = true
  try {
    const commit = await commitGitChanges(props.projectId, msg, props.worktreeId)
    commitMessage.value = ''
    emit('committed', commit)
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : '提交失败'
    localError.value = errorMsg
    emit('error', errorMsg)
  } finally {
    committing.value = false
  }
}

function onKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault()
    void submitCommit()
  }
}
</script>

<template>
  <div class="git-commit-bar" data-test="git-commit-bar">
    <div v-if="localError" class="commit-error" role="alert" :title="localError">
      {{ localError }}
    </div>

    <div class="commit-card" :class="{ 'is-disabled': committing }">
      <textarea
        ref="textareaRef"
        v-model="commitMessage"
        rows="2"
        class="commit-input"
        placeholder="输入提交说明 (Ctrl+Enter 提交)"
        aria-label="提交说明"
        :disabled="committing"
        @keydown="onKeydown"
      />

      <div class="commit-footer">
        <span class="commit-status" :class="{ 'has-staged': props.stagedCount > 0 }">
          <span
            class="status-dot-sm"
            :class="props.stagedCount > 0 ? '' : props.unstagedCount > 0 ? 'status-dot-sm--warning' : 'status-dot-sm--muted'"
            aria-hidden="true"
          />
          <span class="status-text">{{ statusLabel }}</span>
        </span>

        <el-button
          type="primary"
          size="small"
          :icon="Check"
          :loading="committing"
          :disabled="!canCommit || committing"
          data-test="commit-submit-btn"
          @click="submitCommit"
        >
          提交
        </el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.git-commit-bar {
  padding: 8px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex-shrink: 0;
  user-select: none;
}

.commit-error {
  padding: 5px 8px;
  border: 1px solid var(--color-danger-border);
  border-radius: var(--radius);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-size-11);
  line-height: 1.4;
  word-break: break-word;
}

.commit-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  overflow: hidden;
  transition: border-color 0.12s ease-out;
}

.commit-card:focus-within {
  border-color: var(--color-accent);
}

.commit-card.is-disabled {
  opacity: 0.72;
}

.commit-input {
  width: 100%;
  min-height: 48px;
  max-height: 144px;
  padding: 7px 9px;
  border: none;
  outline: none;
  resize: none;
  overflow-y: auto;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-family);
  font-size: var(--text-size-12);
  line-height: 1.5;
  box-sizing: border-box;
}

.commit-input::placeholder {
  color: var(--color-text-muted);
}

.commit-input:disabled {
  cursor: not-allowed;
}

.commit-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.commit-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.commit-status.has-staged {
  color: var(--color-text);
}

.status-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
