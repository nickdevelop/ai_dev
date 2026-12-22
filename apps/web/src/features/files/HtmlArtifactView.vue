<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { FullScreen } from '@element-plus/icons-vue'
import { createPreviewTicket, getPreviewFileUrl } from '../../api/files'
import ArtifactToolbar from './ArtifactToolbar.vue'
import CodeView from './CodeView.vue'
import HtmlPreviewModal from './HtmlPreviewModal.vue'
import type { CodeCommentCard } from './types'

const props = defineProps<{
  projectId: number
  filePath: string
  content: string
  fileSize?: number
  lines?: number
  worktreeId?: number
  editable?: boolean
  saving?: boolean
  saveError?: string
  readonlyReason?: string
}>()

const emit = defineEmits<{
  'add-comment': [card: CodeCommentCard]
  save: [content: string]
  'dirty-change': [dirty: boolean]
}>()

const mode = ref<'preview' | 'source'>('source')
const isModalVisible = ref(false)
const previewUrl = ref('')
const isLoadingTicket = ref(false)
const errorMessage = ref('')
let ticketSeq = 0

const fileName = computed(() => {
  const parts = props.filePath.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] || props.filePath
})

async function ensurePreviewUrl(force = false): Promise<string> {
  if (!force && previewUrl.value) return previewUrl.value
  const seq = ++ticketSeq
  isLoadingTicket.value = true
  errorMessage.value = ''
  try {
    const ticket = await createPreviewTicket(props.projectId, props.worktreeId)
    if (seq !== ticketSeq) return ''
    const url = getPreviewFileUrl(props.projectId, ticket, props.filePath)
    previewUrl.value = url
    return url
  } catch (err) {
    if (seq !== ticketSeq) return ''
    previewUrl.value = ''
    errorMessage.value = err instanceof Error ? err.message : '获取预览凭据失败'
    return ''
  } finally {
    if (seq === ticketSeq) {
      isLoadingTicket.value = false
    }
  }
}

watch(
  [mode, () => props.projectId, () => props.worktreeId, () => props.filePath],
  ([nextMode], [prevMode, prevProj, prevWt, prevPath]) => {
    const targetChanged =
      props.projectId !== prevProj ||
      props.worktreeId !== prevWt ||
      props.filePath !== prevPath

    if (targetChanged) {
      previewUrl.value = ''
      errorMessage.value = ''
    }

    if (nextMode === 'preview' && (targetChanged || prevMode !== 'preview' || !previewUrl.value)) {
      void ensurePreviewUrl(true)
    }
  },
)

// Refresh inline preview after a file save completes while in preview mode.
watch(
  () => props.content,
  (next, prev) => {
    if (next !== prev && mode.value === 'preview') {
      void ensurePreviewUrl(true)
    }
  },
)

async function openPopoutModal() {
  const url = await ensurePreviewUrl(false)
  if (url) {
    isModalVisible.value = true
  }
}
</script>

<template>
  <div class="html-artifact-view" data-test="html-artifact-view">
    <ArtifactToolbar
      v-model:mode="mode"
      :size="props.fileSize"
      :lines="props.lines"
      :file-path="props.filePath"
    >
      <template #actions>
        <el-button
          v-if="mode === 'preview'"
          size="small"
          :icon="FullScreen"
          :disabled="isLoadingTicket"
          title="弹出弹窗预览此 HTML 页面"
          data-test="popout-preview-btn"
          @click="openPopoutModal"
        >
          弹出
        </el-button>
      </template>
    </ArtifactToolbar>

    <div class="view-content">
      <CodeView
        v-if="mode === 'source'"
        :content="props.content"
        :file-path="props.filePath"
        :editable="props.editable"
        :saving="props.saving"
        :save-error="props.saveError"
        :readonly-reason="props.readonlyReason"
        @add-comment="emit('add-comment', $event)"
        @save="emit('save', $event)"
        @dirty-change="emit('dirty-change', $event)"
      />

      <div v-else class="html-preview-stage" data-test="html-inline-preview">
        <div v-if="isLoadingTicket" class="preview-state" role="status">
          正在准备预览…
        </div>
        <div v-else-if="errorMessage" class="preview-state is-error" role="alert">
          <span>{{ errorMessage }}</span>
          <el-button size="small" @click="ensurePreviewUrl(true)">重试</el-button>
        </div>
        <iframe
          v-else-if="previewUrl"
          class="html-inline-frame"
          :src="previewUrl"
          sandbox="allow-scripts allow-forms allow-modals"
          data-test="html-inline-preview-frame"
        />
      </div>
    </div>

    <!-- HTML Preview Modal (opened via '弹出' button) -->
    <HtmlPreviewModal
      :visible="isModalVisible"
      :file-name="fileName"
      :preview-url="previewUrl"
      :file-path="props.filePath"
      @close="isModalVisible = false"
    />
  </div>
</template>

<style scoped>
.html-artifact-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--color-surface);
  overflow: hidden;
}

.view-content {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
}

.html-preview-stage {
  height: 100%;
  width: 100%;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
}

.preview-state {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.preview-state.is-error {
  color: var(--color-danger);
}

.html-inline-frame {
  width: 100%;
  height: 100%;
  border: none;
  display: block;
  background: #ffffff;
}
</style>
