<script setup lang="ts" generic="V extends string | number">
// 紧凑的 Label + 下拉面板选择器，用于新建会话输入框下方的上下文选择条
// （Agent / 协同团队 → 项目 → 工作树）。
//
// 设计契约（对照 docs/architecture/frontend-ui-system.md & Data Terminal）：
// - 触发器静止态无阴影，采用微圆角 --radius 与 1px 强边线；未选中为虚线弱化占位态。
// - 弹出面板为脱离文档流的 1px 强边线 + 短距边界阴影，禁用 backdrop-filter。
// - 选中项使用左缘 2px accent 标尺线与 --color-accent-soft 软底。
// - 搜索过滤同时匹配主标题、次级说明与标签；禁用项置灰不可选。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface ContextPickerOption<T extends string | number = string | number> {
  value: T
  label: string
  sublabel?: string
  tag?: string
  tagTone?: 'default' | 'git'
  disabled?: boolean
  testId?: string
  backend?: string
}

const props = withDefaults(
  defineProps<{
    modelValue: V | null | undefined
    options: ContextPickerOption<V>[]
    placeholder: string
    searchPlaceholder?: string
    noDataText?: string
    monoSub?: boolean
    clearable?: boolean
    footerText?: string
    footerActionLabel?: string
    dataTest?: string
    ariaLabel?: string
    disabled?: boolean
    showSearch?: boolean
    align?: 'left' | 'right'
    placement?: 'bottom' | 'top'
    compact?: boolean
  }>(),
  {
    searchPlaceholder: '搜索…',
    noDataText: '没有匹配的选项',
    monoSub: false,
    clearable: false,
    footerText: '',
    footerActionLabel: '',
    showSearch: true,
    disabled: false,
    align: 'left',
    placement: 'bottom',
    compact: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: V]
  clear: []
  'footer-action': []
}>()

const rootEl = ref<HTMLElement | null>(null)
const searchEl = ref<HTMLInputElement | null>(null)
const isOpen = ref(false)
const query = ref('')
const activeIndex = ref(-1)

const selectedOption = computed(() =>
  props.options.find((opt) => opt.value === props.modelValue) ?? null,
)

const isPlaceholder = computed(() => selectedOption.value === null)

const triggerText = computed(() => selectedOption.value?.label ?? props.placeholder)

const filteredOptions = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.options
  return props.options.filter((opt) => {
    const label = opt.label.toLowerCase()
    const sub = (opt.sublabel ?? '').toLowerCase()
    const tag = (opt.tag ?? '').toLowerCase()
    return label.includes(q) || sub.includes(q) || tag.includes(q)
  })
})

function open() {
  if (props.disabled) return
  isOpen.value = true
  query.value = ''
  const selectedIdx = filteredOptions.value.findIndex((o) => o.value === props.modelValue && !o.disabled)
  activeIndex.value = selectedIdx >= 0 ? selectedIdx : filteredOptions.value.findIndex((o) => !o.disabled)
  void nextTick(() => {
    if (props.showSearch) {
      searchEl.value?.focus()
    }
  })
}

function close() {
  isOpen.value = false
  query.value = ''
  activeIndex.value = -1
}

function toggle() {
  if (isOpen.value) {
    close()
  } else {
    open()
  }
}

function selectOption(option: ContextPickerOption<V>) {
  if (option.disabled) return
  emit('update:modelValue', option.value)
  close()
}

function onClear() {
  emit('clear')
  close()
}

function onFooterAction() {
  emit('footer-action')
  close()
}

function moveActive(delta: number) {
  const list = filteredOptions.value
  if (list.length === 0) {
    activeIndex.value = -1
    return
  }
  let idx = activeIndex.value
  for (let step = 0; step < list.length; step++) {
    idx = (idx + delta + list.length) % list.length
    if (!list[idx]?.disabled) {
      activeIndex.value = idx
      return
    }
  }
}

function onKeydown(event: KeyboardEvent) {
  if (!isOpen.value) {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      if (event.target === rootEl.value?.querySelector('.context-label-btn')) {
        event.preventDefault()
        open()
      }
    }
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    close()
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveActive(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveActive(-1)
    return
  }
  if (event.key === 'Enter') {
    const candidate = filteredOptions.value[activeIndex.value]
    if (candidate && !candidate.disabled) {
      event.preventDefault()
      selectOption(candidate)
    }
  }
}

watch(query, () => {
  activeIndex.value = filteredOptions.value.findIndex((o) => !o.disabled)
})

function onDocumentClick(event: MouseEvent) {
  if (!isOpen.value) return
  const target = event.target as Node | null
  if (rootEl.value && target && !rootEl.value.contains(target)) {
    close()
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick)
})

defineExpose({ open, close, isOpen, filteredOptions })
</script>

<template>
  <div
    ref="rootEl"
    class="context-picker"
    :data-test="dataTest"
    @keydown="onKeydown"
  >
    <button
      type="button"
      class="context-label-btn"
      :class="{ 'is-open': isOpen, 'is-placeholder': isPlaceholder }"
      :disabled="disabled"
      :aria-label="ariaLabel || placeholder"
      aria-haspopup="listbox"
      :aria-expanded="isOpen ? 'true' : 'false'"
      :data-test="dataTest ? `${dataTest}-trigger` : undefined"
      @click.stop="toggle"
    >
      <span v-if="$slots.icon" class="context-label-icon">
        <slot name="icon" :selected="selectedOption" />
      </span>
      <span class="context-label-text">{{ triggerText }}</span>
      <svg
        class="context-label-chevron"
        width="12"
        height="12"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.7"
        aria-hidden="true"
      >
        <path d="M4 6l4 4 4-4" />
      </svg>
    </button>

    <div
      v-if="isOpen"
      class="context-popover"
      :class="{
        'is-align-right': align === 'right',
        'is-placement-top': placement === 'top',
        'is-compact': compact,
      }"
      role="listbox"
      :aria-label="ariaLabel || placeholder"
      :data-test="dataTest ? `${dataTest}-menu` : undefined"
      @click.stop
    >
      <div v-if="showSearch" class="context-popover-head">
        <div class="context-search-wrap">
          <svg
            class="context-search-icon"
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            aria-hidden="true"
          >
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" />
          </svg>
          <input
            ref="searchEl"
            v-model="query"
            type="text"
            class="context-search-input"
            :placeholder="searchPlaceholder"
            :data-test="dataTest ? `${dataTest}-search` : undefined"
          />
        </div>
      </div>

      <div class="context-list">
        <button
          v-for="(opt, idx) in filteredOptions"
          :key="String(opt.value)"
          type="button"
          role="option"
          class="context-option"
          :class="{
            'is-selected': opt.value === modelValue,
            'is-active': idx === activeIndex,
          }"
          :aria-selected="opt.value === modelValue ? 'true' : 'false'"
          :disabled="opt.disabled"
          :data-value="String(opt.value)"
          :data-backend="opt.backend"
          :data-test="opt.testId"
          @mouseenter="activeIndex = opt.disabled ? activeIndex : idx"
          @click="selectOption(opt)"
        >
          <span v-if="$slots['option-icon']" class="context-option-icon">
            <slot name="option-icon" :option="opt" />
          </span>
          <span class="context-option-main">
            <span class="context-option-title-row">
              <span class="context-option-title">{{ opt.label }}</span>
              <span
                v-if="opt.tag"
                class="context-option-tag"
                :class="{ 'is-git': opt.tagTone === 'git' }"
              >
                {{ opt.tag }}
              </span>
            </span>
            <span
              v-if="opt.sublabel"
              class="context-option-sub"
              :class="{ 'font-mono': monoSub }"
            >
              {{ opt.sublabel }}
            </span>
          </span>
          <svg
            v-if="opt.value === modelValue"
            class="context-option-check"
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <polyline points="3 8.5 6.5 12 13 4.5" />
          </svg>
        </button>

        <div v-if="filteredOptions.length === 0" class="context-empty">
          {{ noDataText }}
        </div>
      </div>

      <div
        v-if="footerText || (clearable && !isPlaceholder) || footerActionLabel"
        class="context-popover-foot"
      >
        <span class="context-foot-text">{{ footerText }}</span>
        <div class="context-foot-actions">
          <button
            v-if="clearable && !isPlaceholder"
            type="button"
            class="context-foot-link"
            :data-test="dataTest ? `${dataTest}-clear` : undefined"
            @click="onClear"
          >
            清空选择
          </button>
          <button
            v-if="footerActionLabel"
            type="button"
            class="context-foot-link"
            :data-test="dataTest ? `${dataTest}-footer-action` : undefined"
            @click="onFooterAction"
          >
            {{ footerActionLabel }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.context-picker {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.context-label-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: var(--control-height);
  max-width: 16rem;
  padding: 0 9px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-size-12);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.12s ease-out, background-color 0.12s ease-out, color 0.12s ease-out;
}

.context-label-btn:hover:not(:disabled) {
  border-color: var(--color-accent);
  background: var(--color-surface-muted);
}

.context-label-btn.is-open {
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.context-label-btn.is-placeholder {
  color: var(--color-text-muted);
  font-weight: 400;
  border-style: dashed;
}

.context-label-btn.is-placeholder:hover:not(:disabled),
.context-label-btn.is-placeholder.is-open {
  color: var(--color-text);
  border-style: solid;
  border-color: var(--color-accent);
  background: var(--color-accent-soft);
}

.context-label-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.context-label-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.context-label-btn:not(.is-placeholder) .context-label-icon {
  color: var(--color-text);
}

.context-label-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.context-label-chevron {
  color: var(--color-text-muted);
  flex-shrink: 0;
  transition: transform 0.12s ease-out;
}

.context-label-btn.is-open .context-label-chevron {
  transform: rotate(180deg);
}

.context-popover {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  width: 300px;
  max-width: min(22rem, calc(100vw - 2rem));
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16), 0 1px 2px rgba(15, 23, 42, 0.08);
  overflow: hidden;
}

.context-popover.is-align-right {
  left: auto;
  right: 0;
}

.context-popover.is-placement-top {
  top: auto;
  bottom: calc(100% + 6px);
}

.context-popover.is-compact {
  width: max-content;
  min-width: 160px;
  max-width: min(22rem, calc(100vw - 2rem));
}

.context-popover-head {
  padding: 8px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.context-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.context-search-icon {
  position: absolute;
  left: 8px;
  color: var(--color-text-muted);
  pointer-events: none;
}

.context-search-input {
  width: 100%;
  height: 26px;
  padding: 0 8px 0 26px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-size-12);
  outline: none;
  transition: border-color 0.12s ease-out;
}

.context-search-input:focus {
  border-color: var(--color-accent);
}

.context-list {
  max-height: 264px;
  overflow-y: auto;
  padding: 4px 0;
}

.context-option {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 7px 12px;
  border: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease-out;
}

.context-option:hover:not(:disabled),
.context-option.is-active:not(:disabled) {
  background: var(--color-surface-muted);
}

.context-option.is-selected {
  background: var(--color-accent-soft);
}

.context-option.is-selected::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--color-accent);
}

.context-option:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.context-option-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
  flex-shrink: 0;
}

.context-option-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.context-option-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.context-option-title {
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.context-option-sub {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.context-option-tag {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 4px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: var(--text-size-10);
  font-family: var(--font-mono);
  line-height: 14px;
  flex-shrink: 0;
}

.context-option-tag.is-git {
  border-color: var(--color-info-border);
  background: var(--color-info-soft);
  color: var(--color-info);
}

.context-option-check {
  color: var(--color-accent);
  flex-shrink: 0;
  margin-top: 2px;
}

.context-empty {
  padding: 16px 12px;
  text-align: center;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.context-popover-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.context-foot-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.context-foot-link {
  border: none;
  background: none;
  padding: 0;
  color: var(--color-primary);
  font: inherit;
  font-size: var(--text-size-11);
  cursor: pointer;
}

.context-foot-link:hover {
  text-decoration: underline;
}
</style>
