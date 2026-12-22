<script setup lang="ts">
import { computed } from 'vue'

import type {
  AttachedKnowledgeDocTag,
  AttachedPromptTag,
  AttachedSessionTag,
} from '../../../shared/types/composer'
export type { AttachedKnowledgeDocTag, AttachedPromptTag, AttachedSessionTag }

const props = defineProps<{
  rolePrompt?: AttachedPromptTag | null
  flowPrompt?: AttachedPromptTag | null
  sessions?: readonly AttachedSessionTag[]
  knowledgeDocs?: readonly AttachedKnowledgeDocTag[]
  disabledBySlash?: boolean
}>()

const emit = defineEmits<{
  'remove-role': []
  'remove-flow': []
  'remove-session': [id: string]
  'remove-knowledge': [kbSlug: string, path: string]
}>()

const hasAny = computed(
  () =>
    Boolean(props.rolePrompt) ||
    Boolean(props.flowPrompt) ||
    (props.sessions?.length ?? 0) > 0 ||
    (props.knowledgeDocs?.length ?? 0) > 0,
)
</script>

<template>
  <div
    v-if="hasAny"
    class="composer-attachment-tags"
    :class="{ 'is-slash-disabled': disabledBySlash }"
    data-test="composer-attachment-tags"
  >
    <span
      v-if="rolePrompt"
      class="attachment-tag attachment-tag--role"
      data-test="attachment-tag-role"
      :title="rolePrompt.content"
    >
      <span class="tag-kind">角色</span>
      <span class="tag-sep" aria-hidden="true">|</span>
      <span class="tag-name">{{ rolePrompt.name }}</span>
      <button
        type="button"
        class="tag-remove"
        aria-label="移除角色提示词"
        title="移除角色提示词"
        data-test="remove-role-tag"
        @click.stop="emit('remove-role')"
      >
        ×
      </button>
    </span>

    <span
      v-if="flowPrompt"
      class="attachment-tag attachment-tag--flow"
      data-test="attachment-tag-flow"
      :title="flowPrompt.content"
    >
      <span class="tag-kind">流程</span>
      <span class="tag-sep" aria-hidden="true">|</span>
      <span class="tag-name">{{ flowPrompt.name }}</span>
      <button
        type="button"
        class="tag-remove"
        aria-label="移除流程提示词"
        title="移除流程提示词"
        data-test="remove-flow-tag"
        @click.stop="emit('remove-flow')"
      >
        ×
      </button>
    </span>

    <span
      v-for="session in sessions"
      :key="session.id"
      class="attachment-tag attachment-tag--session"
      data-test="attachment-tag-session"
      :title="`引用会话：${session.title}`"
    >
      <span class="tag-kind">会话</span>
      <span class="tag-sep" aria-hidden="true">|</span>
      <span class="tag-name">{{ session.title }}</span>
      <button
        type="button"
        class="tag-remove"
        :aria-label="`移除会话 ${session.title}`"
        title="移除引用会话"
        data-test="remove-session-tag"
        @click.stop="emit('remove-session', session.id)"
      >
        ×
      </button>
    </span>

    <span
      v-for="doc in knowledgeDocs"
      :key="`${doc.kbSlug}:${doc.path}`"
      class="attachment-tag attachment-tag--knowledge"
      data-test="attachment-tag-knowledge"
      :title="`知识库：${doc.kbName} / ${doc.path}`"
    >
      <span class="tag-kind">知识库</span>
      <span class="tag-sep" aria-hidden="true">|</span>
      <span class="tag-name">{{ doc.kbName }} / {{ doc.name }}</span>
      <button
        type="button"
        class="tag-remove"
        :aria-label="`移除知识库文档 ${doc.name}`"
        title="移除知识库文档"
        data-test="remove-knowledge-tag"
        @click.stop="emit('remove-knowledge', doc.kbSlug, doc.path)"
      >
        ×
      </button>
    </span>

    <span v-if="disabledBySlash" class="slash-disabled-hint" data-test="slash-disabled-hint">
      命令模式下不附加提示词与引用
    </span>
  </div>
</template>

<style scoped>
.composer-attachment-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  padding: 0.375rem 0.625rem;
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
  border-top-left-radius: inherit;
  border-top-right-radius: inherit;
  width: 100%;
  box-sizing: border-box;
}

.composer-attachment-tags.is-slash-disabled .attachment-tag {
  opacity: 0.48;
}

.attachment-tag {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  max-width: 100%;
  padding: 0.125rem 0.375rem;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-11);
  line-height: 1.4;
}

.attachment-tag--role {
  border-color: var(--color-accent);
  background: var(--color-primary-soft);
}

.attachment-tag--flow {
  border-color: var(--color-border-strong);
}

.attachment-tag--session {
  border-color: var(--color-border-strong);
}

.attachment-tag--knowledge {
  border-color: var(--color-border-strong);
}

.tag-kind {
  font-weight: 600;
  color: var(--color-accent);
  flex-shrink: 0;
}

.attachment-tag--flow .tag-kind,
.attachment-tag--session .tag-kind,
.attachment-tag--knowledge .tag-kind {
  color: var(--color-text-muted);
}

.tag-sep {
  color: var(--color-border-strong);
  flex-shrink: 0;
}

.tag-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 14rem;
}

.tag-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 0.125rem;
  padding: 0 0.15rem;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
  line-height: 1;
  cursor: pointer;
  border-radius: 2px;
  transition: color 0.12s ease-out, background-color 0.12s ease-out;
}

.tag-remove:hover {
  color: var(--color-danger);
  background: var(--color-surface-muted);
}

.slash-disabled-hint {
  margin-left: auto;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}
</style>
