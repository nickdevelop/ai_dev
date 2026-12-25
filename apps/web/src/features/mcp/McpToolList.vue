<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus } from '@element-plus/icons-vue'
import { useMcpStore } from '../../stores/mcp'
import type { McpServer, McpToolSummary } from '../../api/mcp'
import EmployeeMcpToolDialog from './EmployeeMcpToolDialog.vue'
import McpToolEditDialog from './McpToolEditDialog.vue'
import McpToolSchemaDialog from './McpToolSchemaDialog.vue'

const props = defineProps<{
  server: McpServer
}>()

const mcpStore = useMcpStore()
const editingTool = ref<McpToolSummary | null>(null)
const editingEmployeeTool = ref<McpToolSummary | null>(null)
const showCreateEmployeeTool = ref(false)
const inspectingTool = ref<McpToolSummary | null>(null)
const showSchemaDialog = ref(false)

const isEmployeesServer = computed(() => props.server.slug === 'employees')

const tagItemMap = computed(() => {
  const m = new Map<string, { code: string; name: string; color: string }>()
  for (const item of mcpStore.tagItems) {
    m.set(item.code, { code: item.code, name: item.name, color: item.color })
  }
  return m
})

const availableTagOptions = computed(() => mcpStore.tagItems)

function tagDotStyle(code: string) {
  const info = tagItemMap.value.get(code)
  if (code === 'global' && !info?.color) {
    return { backgroundColor: 'var(--color-accent)' }
  }
  if (info?.color) {
    return { backgroundColor: info.color }
  }
  return { backgroundColor: 'var(--color-text-muted)' }
}

function tagDisplayName(code: string): string {
  const info = tagItemMap.value.get(code)
  if (info) return info.name
  return code === 'global' ? '默认' : code
}

async function handleTagsChange(tool: McpToolSummary, nextTags: string[]) {
  try {
    await mcpStore.updateToolConfig(props.server.slug, {
      rawName: tool.rawName,
      tags: nextTags,
    })
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '更新标签失败')
  }
}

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
  if (isEmployeesServer.value) {
    editingEmployeeTool.value = tool
    return
  }
  editingTool.value = tool
}

async function handleDeleteEmployeeTool(tool: McpToolSummary) {
  if (!tool.employeeToolId) return
  try {
    await ElMessageBox.confirm(
      `确定删除员工 MCP 工具「${tool.name}」吗？删除后新会话将不再注入此工具。`,
      '删除员工工具',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
        type: 'warning',
      },
    )
    await mcpStore.removeEmployeeTool(tool.employeeToolId)
    ElMessage.success(`已删除工具「${tool.name}」`)
  } catch {
    // cancelled or error shown by store
  }
}
</script>

<template>
  <div class="mcp-tool-list" :data-test="`mcp-tool-list-${server.slug}`">
    <div v-if="isEmployeesServer" class="emp-tool-bar">
      <span class="emp-tool-bar-hint">
        按需将 AI 员工映射为受控 MCP 工具；不会暴露原始创建会话接口，子会话严禁套娃。
      </span>
      <el-button
        type="primary"
        size="small"
        :icon="Plus"
        data-test="btn-add-employee-mcp-tool"
        @click="showCreateEmployeeTool = true"
      >
        新增员工工具
      </el-button>
    </div>

    <div v-if="!server.tools || server.tools.length === 0" class="mcp-tool-empty">
      <span v-if="isEmployeesServer">
        当前未映射任何 AI 员工工具（默认为空）。点击右上角「新增员工工具」创建一个定制工具，例如将「代码探索」映射为 <code>explore</code>。
      </span>
      <span v-else-if="server.status === 'disconnected'">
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
              <el-tag v-if="row.roleName" type="success" effect="light" disable-transitions>
                {{ row.roleName }}
              </el-tag>
              <el-tag v-if="row.readOnly" type="info" effect="plain" disable-transitions>
                只读
              </el-tag>
            </div>
            <span class="tool-raw-sub truncate">
              <template v-if="row.roleName">
                <span class="font-mono">{{ row.roleBackend }}{{ row.roleModel ? ` · ${row.roleModel}` : '' }}</span>
                <span v-if="row.rawDescription"> · {{ row.rawDescription }}</span>
              </template>
              <template v-else-if="row.alias">
                <span class="font-mono">原名: {{ row.rawName }}</span>
                <span v-if="row.description"> · {{ row.description }}</span>
              </template>
              <template v-else>{{ row.description || '—' }}</template>
            </span>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="标签" min-width="210">
        <template #default="{ row }">
          <el-select
            :model-value="row.tags || []"
            multiple
            collapse-tags
            collapse-tags-tooltip
            size="small"
            placeholder="选择标签"
            class="tool-tag-select"
            :disabled="isToggling(row as McpToolSummary)"
            :data-test="`inline-tags-mcp-tool-${row.rawName}`"
            @update:model-value="(val: string[]) => handleTagsChange(row as McpToolSummary, val)"
          >
            <el-option
              v-for="tag in availableTagOptions"
              :key="tag.code"
              :label="tag.name"
              :value="tag.code"
            >
              <span class="tool-tag-option">
                <span class="tool-tag-dot" :style="tagDotStyle(tag.code)" />
                <span>{{ tag.name }}</span>
              </span>
            </el-option>
            <template #tag>
              <span
                v-for="code in (row.tags || [])"
                :key="code"
                class="tool-tag-chip"
              >
                <span class="tool-tag-dot" :style="tagDotStyle(code)" />
                <span>{{ tagDisplayName(code) }}</span>
              </span>
            </template>
          </el-select>
        </template>
      </el-table-column>

      <el-table-column label="操作" :width="isEmployeesServer ? 168 : 120" align="right">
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
            <el-button
              v-if="isEmployeesServer"
              link
              size="small"
              type="danger"
              :data-test="`btn-delete-employee-tool-${row.rawName}`"
              @click="handleDeleteEmployeeTool(row as McpToolSummary)"
            >
              删除
            </el-button>
          </div>
        </template>
      </el-table-column>
    </el-table>

    <EmployeeMcpToolDialog
      v-if="showCreateEmployeeTool || editingEmployeeTool"
      :tool="editingEmployeeTool"
      @cancel="showCreateEmployeeTool = false; editingEmployeeTool = null"
      @saved="showCreateEmployeeTool = false; editingEmployeeTool = null"
    />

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

.emp-tool-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 2px 10px;
}

.emp-tool-bar-hint {
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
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

.tool-tag-select {
  width: 100%;
  max-width: 240px;
}

.tool-tag-option {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tool-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 1.2;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--color-surface-hover);
  color: var(--color-text);
  margin-right: 4px;
}

.tool-tag-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}
</style>
