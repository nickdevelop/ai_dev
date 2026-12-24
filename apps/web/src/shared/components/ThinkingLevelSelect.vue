<script setup lang="ts">
// Standalone thinking-level / variant picker paired beside ModelSelect or ChatModelSelect.
// Hidden whenever the active model exposes no selectable levels (e.g. reasoning: false
// or an ACP model without variants).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { formatThinkingLevelLabel } from '../utils/thinkingLevels'

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: string[]
    disabled?: boolean
    title?: string
  }>(),
  {
    disabled: false,
    title: '思考级别',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const open = ref(false)
const root = ref<HTMLElement | null>(null)

const visible = computed(() => props.options.length > 0)

const activeValue = computed(() => {
  if (props.modelValue && props.options.includes(props.modelValue)) {
    return props.modelValue
  }
  return props.options[0] ?? ''
})

const triggerLabel = computed(() => {
  const val = activeValue.value
  if (!val) return ''
  return formatThinkingLevelLabel(val)
})

function toggle() {
  if (props.disabled || !visible.value) return
  open.value = !open.value
}

function close() {
  open.value = false
}

function choose(value: string) {
  emit('update:modelValue', value)
  close()
}

function onDocumentClick(event: MouseEvent) {
  if (!open.value) return
  if (root.value && !root.value.contains(event.target as Node)) close()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) {
    event.stopPropagation()
    close()
  }
}

onMounted(() => document.addEventListener('mousedown', onDocumentClick))
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocumentClick))
</script>

<template>
  <div v-if="visible" ref="root" class="thinking-select composer-select" @keydown="onKeydown">
    <button
      type="button"
      class="thinking-trigger composer-select-trigger"
      :class="{ open }"
      :disabled="props.disabled"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-label="props.title"
      :title="`${props.title}: ${activeValue}`"
      data-test="thinking-level-trigger"
      @click="toggle"
    >
      <span class="thinking-trigger-label">思考</span>
      <span class="thinking-trigger-value">{{ triggerLabel }}</span>
      <span class="composer-select-caret" aria-hidden="true">▾</span>
    </button>

    <div
      v-if="open"
      class="thinking-menu composer-select-menu"
      role="listbox"
      :aria-label="props.title"
      data-test="thinking-level-menu"
    >
      <ul class="thinking-list">
        <li v-for="level in props.options" :key="level">
          <button
            type="button"
            class="thinking-option composer-select-option"
            :class="{ selected: level === activeValue }"
            role="option"
            :aria-selected="level === activeValue"
            :data-thinking-level="level"
            @click="choose(level)"
          >
            <span class="thinking-option-label">{{ formatThinkingLevelLabel(level) }}</span>
            <span v-if="formatThinkingLevelLabel(level) !== level" class="thinking-option-raw">{{ level }}</span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.thinking-select {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.thinking-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: var(--control-height);
  padding: 0 8px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-12);
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease-out, border-color 0.12s ease-out;
}

.thinking-trigger:hover:not(:disabled),
.thinking-trigger.open {
  background: var(--color-surface-muted);
}

.thinking-trigger:disabled {
  opacity: 0.6;
  cursor: default;
}

.thinking-trigger-label {
  color: var(--color-text-muted);
}

.thinking-trigger-value {
  font-weight: 500;
  color: var(--color-text);
}

.thinking-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 6px);
  z-index: 60;
  min-width: 144px;
  padding: 4px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  box-shadow: var(--shadow-md, 0 8px 24px rgba(0, 0, 0, 0.12));
}

.thinking-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.thinking-option {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 8px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text);
  font-size: var(--text-size-12);
  text-align: left;
  cursor: pointer;
}

.thinking-option:hover {
  background: var(--color-surface-muted);
}

.thinking-option.selected {
  background: var(--color-accent-soft, var(--color-surface-muted));
  color: var(--color-accent);
  font-weight: 500;
}

.thinking-option-raw {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}
</style>
