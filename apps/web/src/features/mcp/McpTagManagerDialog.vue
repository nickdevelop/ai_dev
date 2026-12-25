<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useMcpStore } from '../../stores/mcp'
import { ApiError } from '../../api/client'
import type { McpTagItem } from '../../api/mcp'

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

const mcpStore = useMcpStore()

const COLOR_PRESETS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#64748b',
]

const createForm = reactive({
  name: '',
  code: '',
  color: '#3b82f6',
})

const editingCode = ref('')
const editForm = reactive({
  name: '',
  color: '',
})

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
})

const tagItems = computed(() => mcpStore.tagItems)

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      editingCode.value = ''
      createForm.name = ''
      createForm.code = ''
      createForm.color = '#3b82f6'
      void mcpStore.loadTags()
    }
  },
)

function startEdit(tag: McpTagItem) {
  editingCode.value = tag.code
  editForm.name = tag.name
  editForm.color = tag.color || (tag.code === 'global' ? '' : '#64748b')
}

function cancelEdit() {
  editingCode.value = ''
}

async function handleCreate() {
  const name = createForm.name.trim()
  if (!name) {
    ElMessage.warning('请输入标签名称')
    return
  }
  try {
    await mcpStore.createTag({
      name,
      ...(createForm.code.trim() ? { code: createForm.code.trim() } : {}),
      color: createForm.color || '',
    })
    ElMessage.success('标签已创建')
    createForm.name = ''
    createForm.code = ''
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '创建标签失败')
  }
}

async function handleSaveEdit(code: string) {
  const name = editForm.name.trim()
  if (!name) {
    ElMessage.warning('标签名称不能为空')
    return
  }
  try {
    await mcpStore.updateTag(code, {
      name,
      color: editForm.color || '',
    })
    ElMessage.success('标签已更新')
    editingCode.value = ''
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '更新标签失败')
  }
}

async function handleDelete(tag: McpTagItem) {
  if (tag.kind === 'system') return
  try {
    await mcpStore.removeTag(tag.code, false)
    ElMessage.success(`已删除标签「${tag.name}」`)
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const count = tag.usageCount
      try {
        await ElMessageBox.confirm(
          err.detail ||
            `标签「${tag.name}」正在被 ${count} 个工具使用。确定删除后，将自动从相关工具中移除该标签。`,
          '确认级联删除',
          {
            type: 'warning',
            confirmButtonText: '确认删除',
            cancelButtonText: '取消',
          },
        )
        await mcpStore.removeTag(tag.code, true)
        ElMessage.success(`已删除标签「${tag.name}」并从相关工具中移除`)
      } catch {
        // cancelled
      }
      return
    }
    ElMessage.error(err instanceof Error ? err.message : '删除标签失败')
  }
}

function getTagSwatchStyle(tag: McpTagItem) {
  if (tag.code === 'global' && !tag.color) {
    return { backgroundColor: 'var(--color-accent)' }
  }
  if (tag.color) {
    return { backgroundColor: tag.color }
  }
  return { backgroundColor: 'var(--color-text-muted)' }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    title="MCP 标签管理"
    width="680px"
    destroy-on-close
    append-to-body
  >
    <div class="tag-mgr-body">
      <div class="tag-mgr-create">
        <el-input
          v-model="createForm.name"
          placeholder="标签名称（如：编码、办公）"
          style="width: 190px"
          maxlength="32"
          @keyup.enter="handleCreate"
        />
        <el-input
          v-model="createForm.code"
          placeholder="编码（可选，留空自动生成）"
          style="flex: 1; min-width: 160px"
          maxlength="48"
          @keyup.enter="handleCreate"
        />
        <el-color-picker
          v-model="createForm.color"
          :predefine="COLOR_PRESETS"
          size="default"
        />
        <el-button
          type="primary"
          :loading="mcpStore.savingTag"
          @click="handleCreate"
        >
          添加标签
        </el-button>
      </div>

      <p class="tag-mgr-hint">
        内置「默认（global）」标签始终对所有普通会话生效；选择其他标签时会自动叠加「默认」工具集。编码（code）创建后不可修改。
      </p>

      <el-table :data="tagItems" size="small" style="width: 100%" max-height="360">
        <el-table-column label="颜色" width="68" align="center">
          <template #default="{ row }">
            <el-color-picker
              v-if="editingCode === row.code"
              v-model="editForm.color"
              :predefine="COLOR_PRESETS"
              size="small"
            />
            <span v-else class="tag-mgr-swatch" :style="getTagSwatchStyle(row as McpTagItem)" />
          </template>
        </el-table-column>

        <el-table-column label="名称" min-width="150">
          <template #default="{ row }">
            <el-input
              v-if="editingCode === row.code"
              v-model="editForm.name"
              size="small"
              maxlength="32"
              @keyup.enter="handleSaveEdit(row.code)"
            />
            <div v-else class="tag-mgr-name">
              <span>{{ row.name }}</span>
              <span v-if="row.kind === 'system'" class="tag-mgr-badge">内置</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="编码 (code)" prop="code" min-width="140">
          <template #default="{ row }">
            <code class="tag-mgr-code">{{ row.code }}</code>
          </template>
        </el-table-column>

        <el-table-column label="工具数" width="76" align="center">
          <template #default="{ row }">
            <span>{{ row.usageCount }}</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="140" align="right">
          <template #default="{ row }">
            <template v-if="editingCode === row.code">
              <el-button link type="primary" size="small" @click="handleSaveEdit(row.code)">
                保存
              </el-button>
              <el-button link size="small" @click="cancelEdit">取消</el-button>
            </template>
            <template v-else>
              <el-button link type="primary" size="small" @click="startEdit(row as McpTagItem)">
                编辑
              </el-button>
              <el-button
                v-if="row.kind !== 'system'"
                link
                type="danger"
                size="small"
                @click="handleDelete(row as McpTagItem)"
              >
                删除
              </el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <template #footer>
      <el-button @click="visible = false">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.tag-mgr-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tag-mgr-create {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tag-mgr-hint {
  margin: 0;
  font-size: var(--text-size-xs);
  color: var(--color-text-muted);
  line-height: 1.5;
}

.tag-mgr-swatch {
  display: inline-block;
  width: 14px;
  height: 14px;
  border-radius: 999px;
  vertical-align: middle;
  border: 1px solid var(--color-border-light);
}

.tag-mgr-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tag-mgr-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--color-surface-hover);
  color: var(--color-text-secondary);
}

.tag-mgr-code {
  font-family: var(--font-mono);
  font-size: var(--text-size-xs);
  color: var(--color-text-secondary);
}
</style>
