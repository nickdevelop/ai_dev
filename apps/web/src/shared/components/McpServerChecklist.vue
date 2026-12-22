<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useMcpStore } from '../../stores/mcp'

const props = withDefaults(
  defineProps<{
    enabled: boolean
    selected: string[]
    title?: string
    desc?: string
    dataTestPrefix?: string
  }>(),
  {
    title: '启用 MCP 工具能力',
    desc: '允许在对话中调用已勾选的内置及外部 MCP 工具（含记忆检索引擎等）',
    dataTestPrefix: 'mcp-checklist',
  },
)

const emit = defineEmits<{
  'update:enabled': [value: boolean]
  'update:selected': [value: string[]]
}>()

const mcpStore = useMcpStore()

onMounted(() => {
  if (!mcpStore.overview) {
    void mcpStore.loadOverview()
  }
})

const availableServers = computed(() => mcpStore.selectableServers)

const selectedValue = computed({
  get: () => props.selected ?? [],
  set: (val: string[]) => emit('update:selected', val),
})
</script>

<template>
  <div class="mcp-checklist-box" :data-test="dataTestPrefix">
    <div class="entity-switch-item">
      <div class="entity-switch-info">
        <span class="entity-switch-title">{{ title }}</span>
        <span class="entity-switch-desc">{{ desc }}</span>
      </div>
      <div class="entity-switch-ctrl">
        <el-switch
          :model-value="enabled"
          :data-test="`${dataTestPrefix}-switch`"
          @update:model-value="emit('update:enabled', Boolean($event))"
        />
      </div>
    </div>

    <div v-if="enabled" class="mcp-checklist-body">
      <div v-if="availableServers.length === 0" class="entity-field-hint">
        暂无已启用的 MCP 服务，请先在「MCP 管理」中检查或接入。
      </div>
      <template v-else>
        <div class="entity-field-hint">选择要挂载的 MCP 服务：</div>
        <el-checkbox-group
          v-model="selectedValue"
          class="mcp-checkbox-grid"
          :data-test="`${dataTestPrefix}-group`"
        >
          <el-checkbox
            v-for="srv in availableServers"
            :key="srv.slug"
            :value="srv.slug"
            :data-test="`${dataTestPrefix}-item-${srv.slug}`"
          >
            <span class="mcp-opt-label">
              <span>{{ srv.name }}</span>
              <span class="mcp-opt-meta font-mono">{{ srv.slug }} · {{ srv.toolCount }} 工具</span>
            </span>
          </el-checkbox>
        </el-checkbox-group>
      </template>
    </div>
  </div>
</template>

<style scoped>
.mcp-checklist-body {
  padding: 10px 12px 12px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.mcp-checkbox-grid {
  margin-top: 6px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
}

.mcp-opt-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.mcp-opt-meta {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

@media (max-width: 640px) {
  .mcp-checkbox-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
