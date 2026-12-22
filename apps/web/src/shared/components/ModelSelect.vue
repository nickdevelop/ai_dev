<script setup lang="ts">
// Model picker for the composer, laid out like the opencode desktop client: a
// compact button shows the current model and opens a searchable list on click,
// instead of an always-visible dropdown. The platform persists one model
// snapshot per backend, so the list is available without a project or a running
// instance.
//
// The picker shows the last list seen for this backend the moment it mounts,
// then reads the platform's persisted snapshot. It never asks the agent for a
// refresh: only the platform settings page can do that. A failed read with a
// cache present is silent: the user already has models and sending stays
// enabled. With no cache, a failure is reported and sending is gated so a
// free-text model is never used.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { listAgentBackendModels, type BackendId, type ModelInfo } from '../../api/agents'
import { cachedModels, rememberModels } from '../modelCache'

const props = defineProps<{
  backend: BackendId
  modelSelection: boolean
  modelValue: string
  liveModels?: ModelInfo[]
  prewarmLoading?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [id: string]
  // picked fires only when the user chose from the list, so the parent can tell
  // a deliberate choice from the picker's own first-model fallback.
  picked: [id: string]
  status: [ok: boolean]
  failed: [failed: boolean]
  'intersection-empty': [empty: boolean]
}>()

const platformModels = ref<ModelInfo[]>([])
const models = ref<ModelInfo[]>([])
const loading = ref(false)
const failed = ref(false)
// A token per request: a response that arrives after a newer one was issued is
// discarded, so switching sessions can never show the previous session's models.
let requestToken = 0

// Popover state. The list is rendered only while open, which is the point of
// the redesign: the composer stays compact until the user asks for the models.
const open = ref(false)
const query = ref('')
const root = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
// Above this many models a search field is worth the space; below it the list
// is short enough to scan directly.
const SEARCH_THRESHOLD = 6

function intersectWithLiveModels(enabledPlatform: ModelInfo[], liveList?: ModelInfo[]): { list: ModelInfo[]; intersectionEmpty: boolean } {
  if (liveList === undefined) {
    return { list: enabledPlatform, intersectionEmpty: false }
  }
  const liveById = new Map<string, ModelInfo>()
  for (const lm of liveList) {
    if (lm.enabled !== false && lm.id) {
      liveById.set(lm.id, lm)
    }
  }
  const intersected: ModelInfo[] = []
  for (const pm of enabledPlatform) {
    const lm = liveById.get(pm.id)
    if (!lm) continue
    let variants = pm.variants
    if (pm.variants && pm.variants.length > 0 && lm.variants && lm.variants.length > 0) {
      const liveVariantSet = new Set(lm.variants)
      const shared = pm.variants.filter((v) => liveVariantSet.has(v))
      if (shared.length === 0) continue
      variants = shared
    }
    intersected.push({
      ...pm,
      variants,
      supportsImages: lm.supportsImages ?? pm.supportsImages,
    })
  }
  const empty = intersected.length === 0 && (enabledPlatform.length > 0 || liveList.length > 0)
  return { list: intersected, intersectionEmpty: empty }
}

// applyModels shows a list and keeps the selection valid: an unknown previous
// value falls back to the first model, and an empty snapshot clears it so a
// stale model is never sent to a backend that no longer offers it.
// Disabled models are excluded from the picker.
function applyModels(list: ModelInfo[]) {
  platformModels.value = list
  const enabledList = list.filter((model) => model.enabled !== false)
  const { list: effectiveList, intersectionEmpty } = intersectWithLiveModels(enabledList, props.liveModels)
  models.value = effectiveList
  emit('intersection-empty', intersectionEmpty)
  const current = props.modelValue
  const base = current.split('#')[0]
  const currentValid = effectiveList.some((model) => {
    if (model.id === current) return true
    if (model.id !== base) return false
    const variant = current.includes('#') ? current.slice(current.indexOf('#') + 1) : ''
    return !variant || !model.variants?.length || model.variants.includes(variant)
  })
  const next = currentValid ? current : (effectiveList[0]?.id ?? '')
  if (next !== current) emit('update:modelValue', next)
}

// refresh loads the platform's persisted snapshot for this backend.
// surfaceFailure distinguishes the first load (no cache: a failure is shown and
// gates sending) from a background read (cache present: a failure is silent).
async function refresh(surfaceFailure: boolean) {
  const token = ++requestToken
  loading.value = true
  try {
    const list = await listAgentBackendModels(props.backend)
    if (token !== requestToken) return
    failed.value = false
    applyModels(list.models)
    rememberModels(props.backend, list.models)
    emit('failed', false)
    emit('status', true)
  } catch {
    if (token !== requestToken) return
    if (surfaceFailure) {
      models.value = []
      failed.value = true
      emit('failed', true)
      emit('status', false)
    }
  } finally {
    if (token === requestToken) loading.value = false
  }
}

async function load() {
  if (!props.modelSelection) return
  const cached = cachedModels(props.backend)
  if (cached && cached.length > 0) {
    applyModels(cached)
    emit('status', true)
    void refresh(false)
    return
  }
  await refresh(true)
}

onMounted(() => {
  document.addEventListener('mousedown', onDocumentClick)
  void load()
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocumentClick)
})
watch(() => [props.backend, props.modelSelection], load)
watch(() => props.liveModels, () => {
  if (props.modelSelection) {
    applyModels(platformModels.value)
  }
})

// When the parent has no selection for the current session (a session never opened
// before), default to the first model so the picker is never left blank. A session
// that already chose one keeps it: the parent's value survives a session switch.
watch(
  () => props.modelValue,
  (value) => {
    if (props.modelSelection && value === '' && models.value.length > 0) {
      emit('update:modelValue', models.value[0].id)
    }
  },
)

// activeId is the model the composer would send right now: the parent's value
// when it is still in the list, otherwise the first model (the same fallback
// applyModels emits).
const activeId = computed(() => {
  if (props.modelValue) {
    const base = props.modelValue.split('#')[0]
    if (models.value.some((model) => model.id === props.modelValue || model.id === base)) {
      return props.modelValue
    }
  }
  return models.value[0]?.id ?? props.modelValue
})

// Parse base model id and variant from activeId, e.g. "gemini-2.5-flash#thinking"
const parsedSelection = computed(() => {
  const raw = activeId.value || ''
  const hashIndex = raw.indexOf('#')
  if (hashIndex === -1) {
    return { baseId: raw, variant: '' }
  }
  return {
    baseId: raw.slice(0, hashIndex),
    variant: raw.slice(hashIndex + 1),
  }
})

const selected = computed(() => {
  const base = parsedSelection.value.baseId
  return models.value.find((model) => model.id === base || model.id === activeId.value) ?? null
})

const selectedLabel = computed(() => {
  if (selected.value) return selected.value.name || selected.value.id
  if (props.modelValue !== '') return parsedSelection.value.baseId
  if (loading.value || props.prewarmLoading) return '加载模型…'
  return models.value.length === 0 ? '暂无模型' : '选择模型'
})

const activeVariant = computed(() => parsedSelection.value.variant)
const showSearch = computed(() => models.value.length > SEARCH_THRESHOLD)
const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (q === '') return models.value
  return models.value.filter((model) => {
    const name = (model.name || model.id).toLowerCase()
    return name.includes(q) || model.id.toLowerCase().includes(q)
  })
})

function toggle() {
  if (props.modelSelection && (loading.value || props.prewarmLoading) && models.value.length === 0) return
  open.value = !open.value
  query.value = ''
  if (open.value) void nextTick(() => searchInput.value?.focus())
}

function close() {
  open.value = false
  query.value = ''
}

function choose(id: string) {
  emit('update:modelValue', id)
  emit('picked', id)
  close()
}

// A click anywhere outside the picker dismisses the popover, so the list does
// not linger over the conversation.
function onDocumentClick(event: MouseEvent) {
  if (!open.value) return
  const el = root.value
  if (el && !el.contains(event.target as Node)) close()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) {
    event.stopPropagation()
    close()
  }
}
</script>

<template>
  <div v-if="props.modelSelection" ref="root" class="model-select composer-select" @keydown="onKeydown">
    <p v-if="failed" class="model-error" role="alert">模型列表加载失败</p>
    <template v-else>
      <button
        type="button"
        class="model-trigger composer-select-trigger"
        :class="{ open }"
        :disabled="(loading || props.prewarmLoading) && models.length === 0"
        aria-haspopup="listbox"
        :aria-expanded="open"
        aria-label="模型"
        data-test="model-trigger"
        @click="toggle"
      >
        <span class="model-trigger-name">{{ selectedLabel }}</span>
        <span v-if="activeVariant" class="model-variant-badge" :title="`当前变种: ${activeVariant}`">
          {{ activeVariant }}
        </span>
        <span class="model-trigger-caret composer-select-caret" aria-hidden="true">▾</span>
      </button>

      <div v-if="open" class="model-menu composer-select-menu" role="listbox" aria-label="模型列表" data-test="model-menu">
        <input
          v-if="showSearch"
          ref="searchInput"
          v-model="query"
          class="model-search"
          type="search"
          placeholder="搜索模型"
          aria-label="搜索模型"
        />
        <ul class="model-list">
          <li v-for="model in filtered" :key="model.id" class="model-item">
            <button
              type="button"
              class="model-option composer-select-option"
              :class="{ selected: model.id === parsedSelection.baseId && !activeVariant }"
              role="option"
              :aria-selected="model.id === parsedSelection.baseId && !activeVariant"
              :data-model-id="model.id"
              @click="choose(model.id)"
            >
              <span class="model-option-name">{{ model.name || model.id }}</span>
              <span v-if="model.name" class="model-option-id">{{ model.id }}</span>
            </button>
            <div v-if="model.variants && model.variants.length > 0" class="model-variants">
              <span class="variants-title">变种:</span>
              <button
                v-for="v in model.variants"
                :key="v"
                type="button"
                class="variant-btn"
                :class="{ selected: model.id === parsedSelection.baseId && activeVariant === v }"
                :data-variant="v"
                :title="`选择 ${model.name || model.id} · ${v}`"
                @click.stop="choose(`${model.id}#${v}`)"
              >
                {{ v }}
              </button>
            </div>
          </li>
        </ul>
        <p v-if="models.length === 0" class="model-empty">
          {{
            props.liveModels !== undefined
              ? '平台已启用模型与当前后端可用模型无交集，请在平台设置 → Agent 中刷新或启用模型。'
              : '尚未同步模型，请在平台设置 → Agent 中刷新。'
          }}
        </p>
        <p v-else-if="filtered.length === 0" class="model-empty">没有匹配的模型</p>
      </div>
    </template>
  </div>
</template>

<style scoped src="../styles/composer-select.css"></style>

<style scoped>
.model-variant-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.08rem 0.32rem;
  border-radius: 4px;
  font-size: var(--text-size-meta);
  line-height: 1;
  font-weight: 500;
  background: var(--color-primary-soft, rgba(59, 130, 246, 0.15));
  color: var(--color-primary, #2563eb);
}

.model-trigger-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-search {
  margin: 0.1rem 0.1rem 0.35rem;
  padding: 0.3rem 0.5rem;
  border: 1px solid var(--color-border-strong);
  border-radius: 6px;
  background: var(--color-surface-muted);
  color: var(--color-text);
  font: inherit;
  font-size: 0.85rem;
}

.model-search:focus {
  outline: none;
  border-color: var(--color-primary);
}

.model-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.model-item {
  display: flex;
  flex-direction: column;
}

.model-variants {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.25rem;
  padding: 0.15rem 0.5rem 0.35rem 1rem;
}

.variants-title {
  font-size: var(--text-size-meta);
  color: var(--color-text-muted);
}

.variant-btn {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.35rem;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-surface);
  color: var(--color-text);
  font: inherit;
  font-size: var(--text-size-meta);
  cursor: pointer;
  transition: all 0.12s ease;
}

.variant-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.variant-btn.selected {
  border-color: var(--color-primary);
  background: var(--color-primary-soft, rgba(59, 130, 246, 0.15));
  color: var(--color-primary, #2563eb);
  font-weight: 500;
}

.model-option-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.model-option-id {
  color: var(--color-text-muted);
  font-size: var(--text-size-meta);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.model-empty {
  margin: 0.35rem 0.5rem;
  color: var(--color-text-muted);
  font-size: 0.8rem;
}

.model-error {
  margin: 0;
  color: var(--color-danger);
  font-size: 0.8rem;
}
</style>
