<script setup lang="ts">
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import type { McpToolSummary } from '../../api/mcp'

const props = defineProps<{
  visible: boolean
  serverName: string
  tool: McpToolSummary | null
}>()

const emit = defineEmits<{
  'update:visible': [value: boolean]
}>()

const formattedSchema = computed(() => {
  const schema = props.tool?.inputSchema
  if (!schema) return '{\n  "type": "object"\n}'
  try {
    if (typeof schema === 'string') {
      return JSON.stringify(JSON.parse(schema), null, 2)
    }
    return JSON.stringify(schema, null, 2)
  } catch {
    return String(schema)
  }
})

async function copySchema() {
  try {
    await navigator.clipboard.writeText(formattedSchema.value)
    ElMessage.success('已复制工具定义 Schema')
  } catch {
    ElMessage.warning('浏览器不支持自动复制，请手动选择复制')
  }
}
</script>

<template>
  <el-dialog
    :model-value="visible"
    :width="640"
    :title="tool ? `工具定义 · ${tool.name}` : '工具定义'"
    data-test="mcp-tool-schema-dialog"
    @update:model-value="emit('update:visible', $event)"
  >
    <div v-if="tool" class="schema-body">
      <div class="schema-meta-grid">
        <div class="schema-meta-item">
          <span class="schema-meta-label">生效名称</span>
          <code class="font-mono schema-meta-value">{{ tool.name }}</code>
        </div>
        <div class="schema-meta-item">
          <span class="schema-meta-label">原始名称</span>
          <code class="font-mono schema-meta-value">{{ tool.rawName }}</code>
        </div>
        <div class="schema-meta-item">
          <span class="schema-meta-label">所属服务</span>
          <span class="schema-meta-value">{{ serverName }} ({{ tool.serverSlug }})</span>
        </div>
        <div class="schema-meta-item">
          <span class="schema-meta-label">状态 / 属性</span>
          <div class="schema-meta-tags">
            <el-tag :type="tool.enabled ? 'success' : 'info'" effect="light" disable-transitions>
              {{ tool.enabled ? '已启用' : '已停用' }}
            </el-tag>
            <el-tag v-if="tool.readOnly" type="info" effect="plain" disable-transitions>
              只读
            </el-tag>
            <el-tag v-if="tool.alias" type="warning" effect="light" disable-transitions>
              已设别称
            </el-tag>
          </div>
        </div>
      </div>

      <div class="schema-desc-block">
        <div class="schema-block-title">生效描述</div>
        <p class="schema-desc-text">{{ tool.description || '（无描述）' }}</p>
        <template v-if="tool.customDescription && tool.rawDescription">
          <div class="schema-block-sub">原始描述：{{ tool.rawDescription }}</div>
        </template>
      </div>

      <div class="schema-code-block">
        <div class="schema-code-head">
          <span class="schema-block-title">输入参数定义（inputSchema）</span>
          <el-button size="small" :icon="CopyDocument" @click="copySchema">复制 Schema</el-button>
        </div>
        <pre class="schema-code font-mono">{{ formattedSchema }}</pre>
      </div>
    </div>

    <template #footer>
      <el-button @click="emit('update:visible', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.schema-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.schema-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 16px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.schema-meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.schema-meta-label {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.schema-meta-value {
  font-size: var(--text-size-12);
  color: var(--color-text);
  word-break: break-all;
}

.schema-meta-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.schema-desc-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.schema-block-title {
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
}

.schema-desc-text {
  margin: 0;
  font-size: var(--text-size-12);
  color: var(--color-text);
  line-height: 1.5;
  word-break: break-word;
}

.schema-block-sub {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  word-break: break-word;
}

.schema-code-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.schema-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.schema-code {
  margin: 0;
  padding: 10px 12px;
  max-height: 280px;
  overflow: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-12);
  line-height: 1.45;
  color: var(--color-text);
}
</style>
