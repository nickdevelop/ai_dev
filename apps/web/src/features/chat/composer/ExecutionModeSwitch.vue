<script setup lang="ts">
import type { ExecutionMode } from '../../../api/sessions'

const props = withDefaults(
  defineProps<{
    modelValue: ExecutionMode
    disabled?: boolean
  }>(),
  {
    disabled: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: ExecutionMode]
}>()

function selectMode(mode: ExecutionMode) {
  if (props.disabled || props.modelValue === mode) return
  emit('update:modelValue', mode)
}
</script>

<template>
  <div
    class="exec-mode-switch"
    role="group"
    aria-label="执行模式"
    data-test="execution-mode-switch"
  >
    <button
      type="button"
      class="exec-mode-btn"
      :class="{ 'is-active': props.modelValue === 'build' }"
      :disabled="props.disabled"
      title="Build 模式：正常读写工程文件与执行命令"
      data-test="exec-mode-build"
      @click="selectMode('build')"
    >
      Build
    </button>
    <button
      type="button"
      class="exec-mode-btn"
      :class="{ 'is-active': props.modelValue === 'plan' }"
      :disabled="props.disabled"
      title="Plan 模式：只读探索与对齐实施方案，禁止改写代码"
      data-test="exec-mode-plan"
      @click="selectMode('plan')"
    >
      Plan
    </button>
  </div>
</template>

<style scoped>
.exec-mode-switch {
  display: inline-flex;
  align-items: center;
  height: var(--control-height);
  padding: 2px;
  gap: 2px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.exec-mode-btn {
  height: 100%;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.12s ease-out, color 0.12s ease-out, border-color 0.12s ease-out;
}

.exec-mode-btn:hover:not(:disabled):not(.is-active) {
  color: var(--color-text);
}

.exec-mode-btn.is-active {
  background: var(--color-surface);
  color: var(--color-accent);
  border-color: var(--color-border);
  font-weight: 600;
}

.exec-mode-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
