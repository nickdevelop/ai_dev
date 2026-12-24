<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useMcpStore } from '../../stores/mcp'
import type { McpServer, McpToolSummary } from '../../api/mcp'
import McpToolEditDialog from './McpToolEditDialog.vue'
import McpToolSchemaDialog from './McpToolSchemaDialog.vue'

const props = defineProps<{
  server: McpServer
}>()

const mcpStore = useMcpStore()
const editingTool = ref<McpToolSummary | null>(null)
const inspectingTool = ref<McpToolSummary | null>(null)
const showSchemaDialog = ref(false)

function isToggling(tool: McpToolSummary): boolean {
  return mcpStore.updatingToolKey === `${props.server.slug}:${tool.rawName}`
}

async function handleToggle(tool: McpToolSummary, nextVal: boolean) {
  try {
    await mcpStore.updateToolConfig(props.server.slug, {
      rawName: tool.rawName,
      enabled: nextVal,
    })
    ElMessage.success(nextVal ? `已启用工具「${tool.name}」` : `已停用工具「${tool.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '切换工具状态失败')
  }
}

function openSchema(tool: McpToolSummary) {
  inspectingTool.value = tool
  showSchemaDialog.value = true
}

function openEdit(tool: McpToolSummary) {
  editingTool.value = tool
}
</script>

<template>
  <div class="mcp-tool-list" :data-test="`mcp-tool-list-${server.slug}`">
    <div v-if="!server.tools || server.tools.length === 0" class="mcp-tool-empty">
      <span v-if="server.status === 'disconnected'">
        当前服务尚未建立连接，点击「重连」后即可拉取工具列表。
      </span>
      <span v-else-if="server.status === 'disabled'">
        当前服务已停用。
      </span>
      <span v-else-if="server.status === 'error'">
        连接异常：{{ server.lastError || '请检查服务配置后重试' }}
      </span>
      <span v-else>
        该服务未声明任何可用工具。
      </span>
    </div>

    <el-table v-else :data="server.tools" row-key="rawName" size="small">
      <el-table-column label="启用" width="64">
        <template #default="{ row }">
          <el-tooltip
            :disabled="server.enabled"
            content="所属能力已停用，请先启用该能力"
            placement="top"
          >
            <span>
              <el-switch
                size="small"
                :model-value="server.enabled && row.enabled"
                :disabled="!server.enabled"
                :loading="isToggling(row as McpToolSummary)"
                :data-test="`switch-mcp-tool-${row.rawName}`"
                @update:model-value="(val: string | number | boolean) => handleToggle(row as McpToolSummary, Boolean(val))"
              />
            </span>
          </el-tooltip>
        </template>
      </el-table-column>

      <el-table-column label="工具名称 / 摘要" min-width="280" show-overflow-tooltip>
        <template #default="{ row }">
          <div class="tool-name-cell">
            <div class="tool-name-line">
              <code class="font-mono tool-exposed-name">{{ row.name }}</code>
              <el-tag v-if="row.alias" type="warning" effect="light" disable-transitions>
                别称
              </el-tag>
              <el-tag v-if="row.readOnly" type="info" effect="plain" disable-transitions>
                只读
              </el-tag>
            </div>
            <span class="tool-raw-sub truncate">
              <template v-if="row.alias">
                <span class="font-mono">原名: {{ row.rawName }}</span>
                <span v-if="row.description"> · {{ row.description }}</span>
              </template>
              <template v-else>{{ row.description || '—' }}</template>
            </span>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="120" align="right">
        <template #default="{ row }">
          <div class="inline-flex items-center">
            <el-button link size="small"
              type="primary"
              :data-test="`btn-view-tool-${row.rawName}`"
              @click="openSchema(row as McpToolSummary)"
            >
              查看定义
            </el-button>
            <el-button link size="small"
              type="primary"
              :data-test="`btn-edit-tool-${row.rawName}`"
              @click="openEdit(row as McpToolSummary)"
            >
              编辑
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <McpToolEditDialog
      v-if="editingTool"
      :server-slug="server.slug"
      :server-name="server.name"
      :tool="editingTool"
      @cancel="editingTool = null"
      @saved="editingTool = null"
    />

    <McpToolSchemaDialog
      v-model:visible="showSchemaDialog"
      :server-name="server.name"
      :tool="inspectingTool"
    />
  </div>
</template>

<style scoped>
.mcp-tool-list {
  padding: 6px 12px 10px;
  background: var(--color-surface-muted);
  border-radius: var(--radius);
}

.mcp-tool-empty {
  padding: 10px 4px;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
}

.tool-name-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  line-height: 1.3;
}

.tool-name-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.tool-exposed-name {
  font-size: var(--text-size-12);
  color: var(--color-text);
}

.tool-raw-sub {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}
</style>
