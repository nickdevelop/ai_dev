<script setup lang="ts">
import ModelSelect from '../../../shared/components/ModelSelect.vue'
import type { BackendId, ModelInfo } from '../../../api/agents'

const props = defineProps<{
  backend: BackendId
  modelSelection: boolean
  modelValue: string
  liveModels?: ModelInfo[]
  prewarmLoading?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [id: string]
  picked: [id: string]
  'selected-model': [model: ModelInfo | null]
  'models-loaded': [models: ModelInfo[]]
  status: [ok: boolean]
  failed: [failed: boolean]
  'intersection-empty': [empty: boolean]
}>()
</script>

<template>
  <ModelSelect
    :backend="props.backend"
    :model-selection="props.modelSelection"
    :model-value="props.modelValue"
    :live-models="props.liveModels"
    :prewarm-loading="props.prewarmLoading"
    @update:model-value="(id: string) => emit('update:modelValue', id)"
    @picked="(id: string) => emit('picked', id)"
    @selected-model="(m: ModelInfo | null) => emit('selected-model', m)"
    @models-loaded="(list: ModelInfo[]) => emit('models-loaded', list)"
    @status="(ok: boolean) => emit('status', ok)"
    @failed="(failed: boolean) => emit('failed', failed)"
    @intersection-empty="(empty: boolean) => emit('intersection-empty', empty)"
  />
</template>
