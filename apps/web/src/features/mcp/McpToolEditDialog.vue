<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { useMcpStore } from '../../stores/mcp'
import type { McpToolSummary } from '../../api/mcp'

const props = defineProps<{
  serverSlug: string
  serverName: string
  tool: McpToolSummary
}>()

const emit = defineEmits<{
  cancel: []
  saved: []
}>()

const mcpStore = useMcpStore()
const formRef = ref<FormInstance>()
const saving = ref(false)

const form = reactive({
  alias: '',
  description: '',
  tags: [] as string[],
})

const tagOptions = computed(() => {
  const map = new Map<string, { code: string; name: string }>()
  for (const item of mcpStore.tagItems) {
    map.set(item.code, { code: item.code, name: item.name })
  }
  for (const code of form.tags) {
    if (!map.has(code)) map.set(code, { code, name: code === 'global' ? '默认' : code })
  }
  return [...map.values()]
})

onMounted(() => {
  if (mcpStore.tags.length === 0) {
    void mcpStore.loadTags()
  }
})

watch(
  () => props.tool,
  (t) => {
    formRef.value?.clearValidate()
    form.alias = t.alias || ''
    form.description = t.customDescription || ''
    form.tags = Array.isArray(t.tags) ? [...t.tags] : []
  },
  { immediate: true },
)

const rules: FormRules = {
  alias: [
    {
      pattern: /^(|[A-Za-z0-9][A-Za-z0-9_-]{0,63})$/,
      message: '别称仅支持字母、数字、_ 与 -，且须以字母或数字开头（最多 64 位）',
      trigger: 'blur',
    },
  ],
}

async function handleSave() {
  if (saving.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  saving.value = true
  try {
    await mcpStore.updateToolConfig(props.serverSlug, {
      rawName: props.tool.rawName,
      alias: form.alias.trim(),
      description: form.description.trim(),
      tags: form.tags.map((t) => t.trim()).filter(Boolean),
    })
    ElMessage.success(`已更新工具「${props.tool.rawName}」配置`)
    emit('saved')
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '保存工具配置失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="`编辑 MCP 工具 · ${tool.rawName}`"
    :subtitle="`服务「${serverName}」(${serverSlug}) — 设置平台别称与描述，对内与对外 MCP 网关同步生效。`"
    :saving="saving"
    save-test="btn-save-mcp-tool"
    :width="480"
    data-test="mcp-tool-edit-dialog"
    @save="handleSave"
    @cancel="emit('cancel')"
  >
    <el-form ref="formRef" :model="form" :rules="rules" label-position="top">
      <section class="entity-section">
        <div class="entity-section-head">
          <div>
            <h3 class="entity-section-title">原始工具信息</h3>
            <p class="entity-section-desc">以下信息来自 MCP 服务端原始声明，不可更改。</p>
          </div>
        </div>
        <div class="tool-readonly-box">
          <div class="tool-readonly-row">
            <span class="tool-readonly-label">原始工具名</span>
            <code class="font-mono">{{ tool.rawName }}</code>
          </div>
          <div class="tool-readonly-row">
            <span class="tool-readonly-label">默认暴露名</span>
            <code class="font-mono">{{ tool.kind === 'builtin' ? tool.rawName : `${serverSlug}__${tool.rawName}` }}</code>
          </div>
          <div class="tool-readonly-row">
            <span class="tool-readonly-label">原始描述</span>
            <span class="tool-readonly-desc">{{ tool.rawDescription || '（无描述）' }}</span>
          </div>
        </div>
      </section>

      <section class="entity-section">
        <div class="entity-section-head">
          <div>
            <h3 class="entity-section-title">平台覆盖配置</h3>
            <p class="entity-section-desc">留空则恢复使用服务端默认名称与描述。</p>
          </div>
        </div>

        <el-form-item label="工具别称（暴露名）" prop="alias">
          <el-input
            v-model="form.alias"
            placeholder="例如：search_docs（留空使用默认名称）"
            clearable
            data-test="input-mcp-tool-alias"
          />
        </el-form-item>

        <el-form-item label="自定义描述" prop="description">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="3"
            placeholder="输入修改后的工具描述，供内置智能体、AI 助手与外部 MCP 客户端识别"
            data-test="input-mcp-tool-desc"
          />
        </el-form-item>

        <el-form-item label="工具标签（多选）">
          <el-select
            v-model="form.tags"
            multiple
            filterable
            placeholder="请选择已创建的标签（可在顶部「标签管理」中维护）"
            style="width: 100%"
            data-test="select-mcp-tool-tags"
          >
            <el-option
              v-for="tag in tagOptions"
              :key="tag.code"
              :label="tag.name"
              :value="tag.code"
            />
          </el-select>
        </el-form-item>
      </section>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.tool-readonly-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.tool-readonly-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  font-size: var(--text-size-12);
}

.tool-readonly-label {
  flex: 0 0 80px;
  color: var(--color-text-muted);
}

.tool-readonly-desc {
  color: var(--color-text);
  word-break: break-word;
}
</style>
