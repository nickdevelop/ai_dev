<script setup lang="ts">
import { ref } from 'vue'
import ArtifactToolbar from './ArtifactToolbar.vue'
import CodeView from './CodeView.vue'
import MarkdownPreview from '../../shared/components/MarkdownPreview.vue'
import type { CodeCommentCard } from './types'

const props = defineProps<{
  projectId: number
  filePath: string
  content: string
  fileSize?: number
  lines?: number
  editable?: boolean
  saving?: boolean
  saveError?: string
  readonlyReason?: string
}>()

const emit = defineEmits<{
  'open-file': [path: string]
  'add-comment': [card: CodeCommentCard]
  save: [content: string]
  'dirty-change': [dirty: boolean]
}>()

const mode = ref<'preview' | 'source'>('source')
</script>

<template>
  <div class="markdown-artifact-view" data-test="markdown-artifact-view">
    <ArtifactToolbar
      v-model:mode="mode"
      :size="props.fileSize"
      :lines="props.lines"
      :file-path="props.filePath"
    />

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

      <MarkdownPreview
        v-else
        :content="props.content"
        :file-path="props.filePath"
        :project-id="props.projectId"
        @open-file="emit('open-file', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.markdown-artifact-view {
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
}
</style>
