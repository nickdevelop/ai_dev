<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { Connection, Delete, Plus } from '@element-plus/icons-vue'
import EntityFormDialog from '../../shared/components/EntityFormDialog.vue'
import { useMcpStore } from '../../stores/mcp'
import type { McpServer, McpServerInput, McpToolSummary } from '../../api/mcp'

interface KvRow {
  key: string
  value: string
}

const props = defineProps<{
  server?: McpServer | null
}>()

const emit = defineEmits<{
  cancel: []
  saved: [server: McpServer]
}>()

const mcpStore = useMcpStore()
const formRef = ref<FormInstance>()
const testing = ref(false)
const submitting = ref(false)
const testTools = ref<McpToolSummary[] | null>(null)
const testError = ref('')

const isEdit = computed(() => Boolean(props.server && props.server.id > 0))

const form = reactive({
  name: '',
  slug: '',
  description: '',
  transport: 'stdio' as 'stdio' | 'http',
  enabled: true,
  command: '',
  argsText: '',
  cwd: '',
  url: '',
  timeoutSeconds: 30,
  envRows: [] as KvRow[],
  headerRows: [] as KvRow[],
})

const transportOptions = [
  { label: 'Stdio 本地进程', value: 'stdio' },
  { label: 'Streamable HTTP', value: 'http' },
]

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
}

watch(
  () => form.name,
  (val, prev) => {
    if (isEdit.value) return
    const prevSuggested = slugify(prev || '')
    if (!form.slug || form.slug === prevSuggested) {
      form.slug = slugify(val)
    }
  },
)

watch(
  () => props.server,
  (srv) => {
    formRef.value?.clearValidate()
    testTools.value = null
    testError.value = ''
    if (srv) {
      form.name = srv.name
      form.slug = srv.slug
      form.description = srv.description || ''
      form.transport = srv.transport === 'http' ? 'http' : 'stdio'
      form.enabled = srv.enabled ?? true
      form.command = srv.command || ''
      form.argsText = (srv.args ?? []).join('\n')
      form.cwd = srv.cwd || ''
      form.url = srv.url || ''
      form.timeoutSeconds = srv.timeoutSeconds || 30
      form.envRows = (srv.envKeys ?? []).map((key) => ({ key, value: '' }))
      form.headerRows = (srv.headerKeys ?? []).map((key) => ({ key, value: '' }))
    } else {
      form.name = ''
      form.slug = ''
      form.description = ''
      form.transport = 'stdio'
      form.enabled = true
      form.command = ''
      form.argsText = ''
      form.cwd = ''
      form.url = ''
      form.timeoutSeconds = 30
      form.envRows = []
      form.headerRows = []
    }
  },
  { immediate: true },
)

const rules = computed<FormRules>(() => ({
  name: [{ required: true, message: '请输入 MCP 服务名称', trigger: 'blur' }],
  slug: [
    { required: true, message: '请输入唯一标识 Slug', trigger: 'blur' },
    {
      pattern: /^[a-z0-9][a-z0-9_-]*$/,
      message: 'Slug 仅支持小写字母、数字、- 与 _',
      trigger: 'blur',
    },
  ],
  command:
    form.transport === 'stdio'
      ? [{ required: true, message: '请输入启动命令', trigger: 'blur' }]
      : [],
  url:
    form.transport === 'http'
      ? [
          { required: true, message: '请输入远程 HTTP 端点 URL', trigger: 'blur' },
          {
            pattern: /^https?:\/\/.+/,
            message: 'URL 需以 http:// 或 https:// 开头',
            trigger: 'blur',
          },
        ]
      : [],
}))

function addEnvRow() {
  form.envRows.push({ key: '', value: '' })
}

function removeEnvRow(index: number) {
  form.envRows.splice(index, 1)
}

function addHeaderRow() {
  form.headerRows.push({ key: '', value: '' })
}

function removeHeaderRow(index: number) {
  form.headerRows.splice(index, 1)
}

function toKvMap(rows: KvRow[]): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  let count = 0
  for (const row of rows) {
    const key = row.key.trim()
    if (!key) continue
    // 编辑模式下留空代表保留已存储的密钥；新增密钥需填入值。
    if (isEdit.value && row.value === '') continue
    out[key] = row.value
    count++
  }
  return count > 0 ? out : undefined
}

function buildPayload(): McpServerInput {
  const args = form.argsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  return {
    slug: form.slug.trim(),
    name: form.name.trim(),
    description: form.description.trim(),
    transport: form.transport,
    enabled: form.enabled,
    command: form.transport === 'stdio' ? form.command.trim() : '',
    args: form.transport === 'stdio' ? args : [],
    cwd: form.transport === 'stdio' ? form.cwd.trim() : '',
    url: form.transport === 'http' ? form.url.trim() : '',
    timeoutSeconds: Number(form.timeoutSeconds) || 30,
    env: form.transport === 'stdio' ? toKvMap(form.envRows) : undefined,
    headers: form.transport === 'http' ? toKvMap(form.headerRows) : undefined,
  }
}

async function handleTest() {
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  testing.value = true
  testTools.value = null
  testError.value = ''
  try {
    const payload = buildPayload()
    if (isEdit.value && props.server) {
      payload.serverId = props.server.id
    }
    const res = await mcpStore.testServer(payload)
    testTools.value = res.tools ?? []
    ElMessage.success(`连接成功，发现 ${testTools.value.length} 个工具`)
  } catch (err: any) {
    testError.value = err?.message || mcpStore.error || '测试连接失败'
    ElMessage.error(testError.value)
  } finally {
    testing.value = false
  }
}

async function handleSave() {
  if (submitting.value) return
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) return

  submitting.value = true
  try {
    const payload = buildPayload()
    const saved =
      isEdit.value && props.server
        ? await mcpStore.updateServer(props.server.id, payload)
        : await mcpStore.createServer(payload)
    ElMessage.success(isEdit.value ? `已更新 MCP 服务「${saved.name}」` : `已添加 MCP 服务「${saved.name}」`)
    emit('saved', saved)
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '保存 MCP 服务失败')
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    :title="isEdit ? `编辑 MCP 服务 · ${server?.name}` : '新增外部 MCP 服务'"
    subtitle="接入兼容 MCP 协议的本地 Stdio 工具进程或远程 Streamable HTTP 服务。"
    :identifier="isEdit ? server?.id : null"
    :saving="submitting"
    save-test="btn-save-mcp-server"
    :width="720"
    data-test="mcp-server-dialog"
    @save="handleSave"
    @cancel="emit('cancel')"
  >
    <template #head-extra>
      <el-button
        size="small"
        :icon="Connection"
        :loading="testing"
        data-test="btn-test-mcp-server"
        @click="handleTest"
      >
        测试连接
      </el-button>
    </template>

    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-position="top"
      @submit.prevent="handleSave"
    >
      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">
            <span class="entity-section-num font-mono">01</span>
            <span>基本信息</span>
          </h3>
        </header>

        <div class="entity-grid-2">
          <el-form-item label="服务名称" prop="name">
            <el-input
              v-model="form.name"
              placeholder="例如 GitHub MCP / 企业知识库"
              data-test="input-mcp-name"
            />
          </el-form-item>

          <el-form-item label="唯一标识（Slug）" prop="slug">
            <el-input
              v-model="form.slug"
              placeholder="例如 github-mcp"
              class="font-mono"
              data-test="input-mcp-slug"
            />
          </el-form-item>

          <el-form-item label="服务说明" class="entity-col-span-2">
            <el-input
              v-model="form.description"
              placeholder="简要描述该 MCP 服务提供的工具与适用场景（可选）"
              data-test="input-mcp-desc"
            />
          </el-form-item>

          <el-form-item label="接入协议">
            <el-segmented v-model="form.transport" :options="transportOptions" />
          </el-form-item>

          <el-form-item label="请求超时（秒）">
            <el-input-number v-model="form.timeoutSeconds" :min="5" :max="600" :step="5" />
          </el-form-item>
        </div>

        <div class="entity-switch-row">
          <div>
            <div class="entity-switch-title">启用该 MCP 服务</div>
            <div class="entity-switch-desc">
              启用后工具将自动汇总至平台统一网关与编码 Agent，并可在助手 / 渠道中勾选。
            </div>
          </div>
          <el-switch v-model="form.enabled" data-test="switch-mcp-enabled" />
        </div>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">
            <span class="entity-section-num font-mono">02</span>
            <span>{{ form.transport === 'stdio' ? 'Stdio 进程配置' : 'Streamable HTTP 配置' }}</span>
          </h3>
        </header>

        <template v-if="form.transport === 'stdio'">
          <div class="entity-grid-2">
            <el-form-item label="启动命令（Command）" prop="command">
              <el-input
                v-model="form.command"
                placeholder="例如 npx / uvx / /usr/local/bin/mcp-server"
                class="font-mono"
                data-test="input-mcp-command"
              />
            </el-form-item>

            <el-form-item label="工作目录（可选）">
              <el-input
                v-model="form.cwd"
                placeholder="默认继承平台工作目录"
                class="font-mono"
                data-test="input-mcp-cwd"
              />
            </el-form-item>

            <el-form-item label="命令参数（每行一个参数）" class="entity-col-span-2">
              <el-input
                v-model="form.argsText"
                type="textarea"
                :rows="3"
                placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;/data/docs"
                class="entity-mono-input"
                data-test="input-mcp-args"
              />
            </el-form-item>
          </div>

          <div class="kv-editor">
            <div class="kv-editor-head">
              <div>
                <div class="entity-switch-title">环境变量（Env Secrets）</div>
                <div class="entity-field-hint">
                  密钥值由平台加密存储。{{ isEdit && server?.hasEnvSecrets ? '编辑时留空将保留已保存的密钥值。' : '' }}
                </div>
              </div>
              <el-button size="small" :icon="Plus" @click="addEnvRow">添加变量</el-button>
            </div>
            <div v-if="form.envRows.length > 0" class="kv-rows">
              <div v-for="(row, idx) in form.envRows" :key="idx" class="kv-row">
                <el-input v-model="row.key" placeholder="变量名（如 GITHUB_TOKEN）" class="font-mono" />
                <el-input
                  v-model="row.value"
                  type="password"
                  show-password
                  :placeholder="isEdit ? '留空保持原值' : '输入变量值'"
                  class="font-mono"
                />
                <el-button size="small" link type="danger" :icon="Delete" @click="removeEnvRow(idx)" />
              </div>
            </div>
          </div>
        </template>

        <template v-else>
          <el-form-item label="服务端点 URL" prop="url">
            <el-input
              v-model="form.url"
              placeholder="https://mcp.example.com/mcp"
              class="font-mono"
              data-test="input-mcp-url"
            />
          </el-form-item>

          <div class="kv-editor">
            <div class="kv-editor-head">
              <div>
                <div class="entity-switch-title">HTTP 请求头（Headers）</div>
                <div class="entity-field-hint">
                  例如 Authorization: Bearer ...。{{ isEdit && server?.hasHeaderSecrets ? '编辑时留空将保留已保存的请求头。' : '' }}
                </div>
              </div>
              <el-button size="small" :icon="Plus" @click="addHeaderRow">添加请求头</el-button>
            </div>
            <div v-if="form.headerRows.length > 0" class="kv-rows">
              <div v-for="(row, idx) in form.headerRows" :key="idx" class="kv-row">
                <el-input v-model="row.key" placeholder="Header 名称" class="font-mono" />
                <el-input
                  v-model="row.value"
                  type="password"
                  show-password
                  :placeholder="isEdit ? '留空保持原值' : 'Header 值'"
                  class="font-mono"
                />
                <el-button size="small" link type="danger" :icon="Delete" @click="removeHeaderRow(idx)" />
              </div>
            </div>
          </div>
        </template>
      </section>

      <section v-if="testTools !== null || testError" class="entity-form-section">
        <div v-if="testError" class="test-result test-result--error">
          连接检测失败：{{ testError }}
        </div>
        <div v-else-if="testTools" class="test-result test-result--ok">
          <div class="test-result-title">连接成功 · 已发现 {{ testTools.length }} 个工具</div>
          <div v-if="testTools.length > 0" class="test-tools-list">
            <el-tag
              v-for="tool in testTools"
              :key="tool.name"
              effect="light"
              disable-transitions
            >
              {{ tool.rawName || tool.name }}
            </el-tag>
          </div>
        </div>
      </section>
    </el-form>
  </EntityFormDialog>
</template>

<style scoped>
.kv-editor {
  margin-top: 8px;
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.kv-editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.kv-rows {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.kv-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) auto;
  gap: 8px;
  align-items: center;
}

.test-result {
  padding: 10px 12px;
  border-radius: var(--radius);
  border: 1px solid var(--color-border);
  font-size: var(--text-size-12);
}

.test-result--ok {
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.test-result--error {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

.test-result-title {
  font-weight: 600;
  margin-bottom: 6px;
}

.test-tools-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
