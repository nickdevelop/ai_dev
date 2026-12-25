<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  ArrowDown,
  Connection,
  CopyDocument,
  Plus,
  Refresh,
  RefreshRight,
  Right,
  Search,
  View,
} from '@element-plus/icons-vue'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import McpServerDialog from './McpServerDialog.vue'
import McpToolList from './McpToolList.vue'
import McpToolEditDialog from './McpToolEditDialog.vue'
import McpToolSchemaDialog from './McpToolSchemaDialog.vue'
import McpTagManagerDialog from './McpTagManagerDialog.vue'
import { useMcpStore } from '../../stores/mcp'
import type { McpServer, McpToolSummary } from '../../api/mcp'

const props = withDefaults(
  defineProps<{
    section?: string
    hideHeader?: boolean
  }>(),
  {
    hideHeader: false,
  },
)

const route = useRoute()
const router = useRouter()
const mcpStore = useMcpStore()

type McpSection =
  | 'gateway'
  | 'services'
  | 'tools'
  | 'agent-sync'
  | 'skills'
  | 'builtin'
  | 'external'

const activeSection = computed<McpSection>(() => {
  const raw = props.section ?? route?.params?.section
  if (
    raw === 'services' ||
    raw === 'tools' ||
    raw === 'agent-sync' ||
    raw === 'skills' ||
    raw === 'builtin' ||
    raw === 'external'
  ) {
    return raw
  }
  return 'gateway'
})

const SECTION_META: Record<McpSection, { title: string; desc: string }> = {
  gateway: {
    title: '统一对外 MCP 网关',
    desc: '平台将内置 MCP 能力与已启用的外部 MCP 聚合为单个 Streamable HTTP 网关与 Stdio 桥接入口。',
  },
  services: {
    title: '服务与能力',
    desc: '统一管理平台内置 MCP 能力与外部 Stdio / Streamable HTTP 服务，右侧直接查看与配置工具。',
  },
  tools: {
    title: '全部工具索引',
    desc: '跨全部内置与外部服务聚合检索 MCP 工具，快速核查启用状态、别称与输入参数定义。',
  },
  'agent-sync': {
    title: '外部编码 Agent 自动配置状态',
    desc: '所有已启用的编码 Agent 会自动挂载平台统一网关（dev_platform）；无原生 MCP 配置文件的后端如实标记为不支持。',
  },
  skills: {
    title: '技能库与发现作用域',
    desc: '只读展示平台三层技能目录契约与不同 Agent 后端的可见性边界。',
  },
  builtin: {
    title: '平台内置 MCP 能力',
    desc: '平台原生提供的 MCP 工具，默认暴露于内置 Agent 与统一网关，并可在 AI 助手与消息渠道中按需勾选。',
  },
  external: {
    title: '外部 MCP 服务',
    desc: '管理通过 Stdio 或 Streamable HTTP 接入的第三方 MCP 服务；工具名将自动以 Slug 命名空间隔离。',
  },
}

const gatewayEnabled = ref(true)
const autoSyncAgents = ref(true)
const showDialog = ref(false)
const showTagManager = ref(false)
const editingServer = ref<McpServer | null>(null)
const testingId = ref(0)
const serversTableRef = ref<any>(null)
const expandedBuiltinSlugs = ref<Record<string, boolean>>({})

// Services Master-Detail state
const serviceKindFilter = ref<'all' | 'builtin' | 'external'>('all')
const serviceSearch = ref('')
const selectedServiceSlug = ref<string>('')

// All Tools Explorer state
const toolSearch = ref('')
const toolKindFilter = ref<'all' | 'builtin' | 'external'>('all')
const toolEnabledFilter = ref<'all' | 'enabled' | 'disabled'>('all')
const editingToolCtx = ref<{ server: McpServer; tool: McpToolSummary } | null>(null)
const inspectingToolCtx = ref<{ serverName: string; tool: McpToolSummary } | null>(null)
const showToolSchemaDialog = ref(false)

// Skills read-only architecture docs
interface SkillLayer {
  id: string
  label: string
  scopeTag: string
  path: string
  visibility: string
  summary: string
  commandHint: string
  note: string
}

const skillLayers: SkillLayer[] = [
  {
    id: 'project',
    label: '项目级技能目录',
    scopeTag: '项目级',
    path: '.skills/<skill-name>/SKILL.md',
    visibility: '当前项目内可见（参与斜杠补全）',
    summary: '随代码仓库版本化的团队约定、发布门禁与排障流程技能。',
    commandHint: '/<skill-name>',
    note: '所有已接入该项目的 Agent 均可从项目根目录发现并补全。',
  },
  {
    id: 'user',
    label: '用户级技能目录',
    scopeTag: '用户级',
    path: '~/.agents/skills/<skill-name>/SKILL.md',
    visibility: '跨项目对所有 Agent 可见（参与斜杠补全）',
    summary: '个人常用工具、图表规范与通用工程习惯技能。',
    commandHint: '/<skill-name>',
    note: '未提供原生命令列表的后端也会自动从该目录补全斜杠技能。',
  },
  {
    id: 'platform',
    label: '平台级技能目录',
    scopeTag: '平台级',
    path: '<dataDir>/skills/<skill-name>/SKILL.md',
    visibility: '仅内置 Agent 可见（系统提示词注入）',
    summary: '平台内置托管的专有技能资产。',
    commandHint: '内置 Agent 自动读取',
    note: '不会向外部 Agent 暴露斜杠补全，避免产生无法解析的幽灵命令。',
  },
]
const selectedSkillLayerId = ref<string>('project')
const activeSkillLayer = computed(
  () => skillLayers.find((s) => s.id === selectedSkillLayerId.value) ?? skillLayers[0],
)

watch(
  () => mcpStore.overview,
  (ov) => {
    if (!ov) return
    gatewayEnabled.value = ov.gatewayEnabled
    autoSyncAgents.value = ov.autoSyncAgents
  },
  { immediate: true },
)

onMounted(() => {
  void mcpStore.loadOverview()
})

const overview = computed(() => mcpStore.overview)

const displayedToken = computed(() => {
  if (mcpStore.revealedToken) return mcpStore.revealedToken
  return overview.value?.tokenMasked || '未生成'
})

// Topology metrics
const totalToolsCount = computed(() =>
  mcpStore.servers.reduce((sum, s) => sum + (s.toolCount ?? s.tools?.length ?? 0), 0),
)
const enabledToolsCount = computed(() =>
  mcpStore.servers.reduce(
    (sum, s) =>
      sum +
      (s.enabledToolCount ??
        (s.tools ? s.tools.filter((t) => t.enabled).length : s.toolCount ?? 0)),
    0,
  ),
)
const errorExternalCount = computed(
  () => mcpStore.externalServers.filter((s) => s.status === 'error').length,
)
const supportedAgents = computed(() => mcpStore.agents.filter((a) => a.supportsMcp))
const syncedAgentsCount = computed(
  () => supportedAgents.value.filter((a) => a.status.synced).length,
)

// Services Master-Detail computed
const filteredServices = computed(() => {
  const kw = serviceSearch.value.trim().toLowerCase()
  return mcpStore.servers.filter((s) => {
    if (serviceKindFilter.value === 'builtin' && s.kind !== 'builtin') return false
    if (serviceKindFilter.value === 'external' && s.kind === 'builtin') return false
    if (!kw) return true
    return (
      s.name.toLowerCase().includes(kw) ||
      s.slug.toLowerCase().includes(kw) ||
      (s.description || '').toLowerCase().includes(kw)
    )
  })
})

watch(
  filteredServices,
  (list) => {
    if (list.length === 0) {
      selectedServiceSlug.value = ''
      return
    }
    if (!selectedServiceSlug.value || !list.some((s) => s.slug === selectedServiceSlug.value)) {
      selectedServiceSlug.value = list[0].slug
    }
  },
  { immediate: true },
)

const activeService = computed<McpServer | null>(
  () => filteredServices.value.find((s) => s.slug === selectedServiceSlug.value) ?? null,
)

// All Tools Explorer computed
interface AggregatedToolRow extends McpToolSummary {
  server: McpServer
  serverName: string
  transport: string
  rowKey: string
}

const allAggregatedTools = computed<AggregatedToolRow[]>(() => {
  const rows: AggregatedToolRow[] = []
  for (const srv of mcpStore.servers) {
    for (const tool of srv.tools || []) {
      rows.push({
        ...tool,
        server: srv,
        serverName: srv.name,
        transport: srv.transport,
        rowKey: `${srv.slug}:${tool.rawName}`,
      })
    }
  }
  return rows
})

const filteredTools = computed(() => {
  const kw = toolSearch.value.trim().toLowerCase()
  return allAggregatedTools.value.filter((row) => {
    if (toolKindFilter.value === 'builtin' && row.server.kind !== 'builtin') return false
    if (toolKindFilter.value === 'external' && row.server.kind === 'builtin') return false
    if (toolEnabledFilter.value === 'enabled' && !row.enabled) return false
    if (toolEnabledFilter.value === 'disabled' && row.enabled) return false
    if (!kw) return true
    return (
      row.name.toLowerCase().includes(kw) ||
      row.rawName.toLowerCase().includes(kw) ||
      (row.description || '').toLowerCase().includes(kw) ||
      row.serverName.toLowerCase().includes(kw) ||
      row.server.slug.toLowerCase().includes(kw)
    )
  })
})

function goToSection(name: string) {
  void router.push({ name })
}

async function saveGateway() {
  const ok = await mcpStore.saveGatewaySettings(gatewayEnabled.value, autoSyncAgents.value)
  if (ok) {
    ElMessage.success('统一 MCP 网关设置已保存')
  } else {
    ElMessage.error(mcpStore.error || '保存统一 MCP 网关设置失败')
  }
}

async function copyText(text: string, label: string) {
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success(`已复制${label}`)
  } catch {
    ElMessage.warning('浏览器不支持自动复制，请手动选择复制')
  }
}

async function handleRevealToken() {
  try {
    const token = await mcpStore.revealToken()
    if (token) {
      ElMessage.success('已显示完整网关 Token')
    }
  } catch (err: any) {
    ElMessage.error(err?.message || '获取网关 Token 失败')
  }
}

async function handleCopyToken() {
  try {
    const token = mcpStore.revealedToken || (await mcpStore.revealToken())
    if (token) await copyText(token, '网关 Token')
  } catch (err: any) {
    ElMessage.error(err?.message || '复制网关 Token 失败')
  }
}

async function handleRotateToken() {
  try {
    await ElMessageBox.confirm(
      '轮换后旧 Token 将立即失效。若已开启自动同步，平台会尝试把新配置写入支持 MCP 的外部 Agent；否则需要手动重新同步。',
      '轮换网关 Bearer Token？',
      { type: 'warning', confirmButtonText: '确认轮换', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    await mcpStore.rotateToken()
    ElMessage.success('网关 Token 已轮换')
  } catch (err: any) {
    ElMessage.error(err?.message || '轮换网关 Token 失败')
  }
}

async function handleSyncAgent(backend: string, label: string) {
  try {
    const item = await mcpStore.syncAgent(backend)
    if (item?.status?.synced) {
      ElMessage.success(`已将统一网关同步至 ${label}`)
    } else {
      ElMessage.warning(item?.status?.lastError || `同步 ${label} 未完成`)
    }
  } catch (err: any) {
    ElMessage.error(err?.message || `同步 ${label} 失败`)
  }
}

async function handleUnsyncAgent(backend: string, label: string) {
  try {
    await mcpStore.unsyncAgent(backend)
    ElMessage.success(`已从 ${label} 移除 dev_platform MCP 配置`)
  } catch (err: any) {
    ElMessage.error(err?.message || `移除 ${label} 配置失败`)
  }
}

function openCreate() {
  editingServer.value = null
  showDialog.value = true
}

function openEdit(server: McpServer) {
  editingServer.value = server
  showDialog.value = true
}

async function handleReconnect(server: McpServer) {
  try {
    const updated = await mcpStore.reconnectServer(server.id)
    if (updated.status === 'connected') {
      ElMessage.success(`「${server.name}」重连成功（${updated.toolCount} 个工具）`)
    } else {
      ElMessage.warning(updated.lastError || `「${server.name}」状态：${updated.status}`)
    }
  } catch (err: any) {
    ElMessage.error(err?.message || `重连「${server.name}」失败`)
  }
}

async function handleTestExisting(server: McpServer) {
  testingId.value = server.id
  try {
    const res = await mcpStore.testServer({
      serverId: server.id,
      slug: server.slug,
      name: server.name,
      description: server.description,
      transport: server.transport === 'http' ? 'http' : 'stdio',
      enabled: server.enabled,
      command: server.command,
      args: server.args,
      cwd: server.cwd,
      url: server.url,
      timeoutSeconds: server.timeoutSeconds,
    })
    ElMessage.success(`「${server.name}」连通正常，共 ${res.tools?.length ?? 0} 个工具`)
  } catch (err: any) {
    ElMessage.error(err?.message || `测试「${server.name}」失败`)
  } finally {
    testingId.value = 0
  }
}

async function handleServerMoreCommand(cmd: string, server: McpServer) {
  if (cmd === 'reconnect') {
    await handleReconnect(server)
  } else if (cmd === 'delete') {
    await handleDelete(server)
  }
}

async function handleDelete(server: McpServer) {
  try {
    await ElMessageBox.confirm(
      `删除后，该外部 MCP 提供的工具将从平台内置 Agent 与统一网关中移除。`,
      `删除 MCP 服务「${server.name}」？`,
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonType: 'danger' },
    )
  } catch {
    return
  }
  try {
    await mcpStore.removeServer(server.id)
    ElMessage.success(`已删除「${server.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || `删除「${server.name}」失败`)
  }
}

async function handleToggleBuiltinServer(server: McpServer, nextVal: boolean) {
  try {
    await mcpStore.setBuiltinServerEnabled(server.slug, nextVal)
    ElMessage.success(nextVal ? `已启用内置能力「${server.name}」` : `已停用内置能力「${server.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '切换内置能力状态失败')
  }
}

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

async function handleToolTagsChange(row: AggregatedToolRow, nextTags: string[]) {
  try {
    await mcpStore.updateToolConfig(row.server.slug, {
      rawName: row.rawName,
      tags: nextTags,
    })
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '更新标签失败')
  }
}

async function handleToggleTool(row: AggregatedToolRow, nextVal: boolean) {
  try {
    await mcpStore.updateToolConfig(row.server.slug, {
      rawName: row.rawName,
      enabled: nextVal,
    })
    ElMessage.success(nextVal ? `已启用工具「${row.name}」` : `已停用工具「${row.name}」`)
  } catch (err: any) {
    ElMessage.error(err?.message || mcpStore.error || '切换工具状态失败')
  }
}

function openToolSchema(row: AggregatedToolRow) {
  inspectingToolCtx.value = { serverName: row.serverName, tool: row }
  showToolSchemaDialog.value = true
}

function openToolEdit(row: AggregatedToolRow) {
  editingToolCtx.value = { server: row.server, tool: row }
}

function toggleBuiltinTools(slug: string) {
  expandedBuiltinSlugs.value[slug] = !expandedBuiltinSlugs.value[slug]
}

function handleServerExpandChange(row: McpServer, expandedOrRows: McpServer[] | boolean) {
  const isExpanded = Array.isArray(expandedOrRows)
    ? expandedOrRows.some((r) => r.id === row.id)
    : Boolean(expandedOrRows)
  if (isExpanded && row.enabled && row.status === 'disconnected' && mcpStore.reconnectingId !== row.id) {
    void mcpStore.reconnectServer(row.id).catch(() => {})
  }
}

function toggleExternalRow(row: McpServer) {
  serversTableRef.value?.toggleRowExpansion(row)
}

function statusTagType(status: string): 'success' | 'danger' | 'info' | 'warning' {
  switch (status) {
    case 'connected':
      return 'success'
    case 'error':
      return 'danger'
    case 'disabled':
      return 'info'
    default:
      return 'warning'
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'connected':
      return '已连接'
    case 'error':
      return '异常'
    case 'disabled':
      return '已停用'
    case 'disconnected':
      return '未连接'
    default:
      return status
  }
}

function statusDotClass(status: string): string {
  if (status === 'connected') return 'is-ok'
  if (status === 'error') return 'is-err'
  if (status === 'disabled') return 'is-muted'
  return 'is-warn'
}
</script>

<template>
  <div class="mcp-settings-view" data-test="mcp-settings-view">
    <header v-if="!props.hideHeader" class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">{{ SECTION_META[activeSection].title }}</h1>
        </div>
        <p class="page-subtitle">
          {{ SECTION_META[activeSection].desc }}
        </p>
      </div>
      <div class="page-header-actions">
        <el-button data-test="btn-manage-mcp-tags" @click="showTagManager = true">
          标签管理
        </el-button>
        <el-button :icon="Refresh" :loading="mcpStore.loading" @click="mcpStore.loadOverview()">
          刷新状态
        </el-button>
        <el-button
          v-if="activeSection === 'external' || activeSection === 'services'"
          type="primary"
          :icon="Plus"
          data-test="btn-add-mcp-server"
          @click="openCreate"
        >
          新增外部 MCP
        </el-button>
      </div>
    </header>

    <!-- ========== 1. 总览与网关 ========== -->
    <div v-if="activeSection === 'gateway'" class="page-scroll-body">
      <div class="topo-strip" aria-label="MCP 聚合拓扑流向">
        <button
          type="button"
          class="topo-node"
          data-test="topo-node-services"
          @click="goToSection('mcp-services')"
        >
          <span class="topo-step">① 能力源（点击管理）</span>
          <span class="topo-main font-mono">
            内置 {{ mcpStore.internalServers.length }} · 外部 {{ mcpStore.externalServers.length }}
          </span>
          <span class="topo-sub">
            聚合 {{ enabledToolsCount }}/{{ totalToolsCount }} 个工具
            <template v-if="errorExternalCount > 0">
              · <span class="topo-err">{{ errorExternalCount }} 个异常</span>
            </template>
          </span>
        </button>

        <el-icon class="topo-arrow" :size="14" aria-hidden="true"><Right /></el-icon>

        <div class="topo-node topo-node--active">
          <div class="topo-node-top">
            <span class="topo-step">② 统一对外网关</span>
            <el-tag
              :type="gatewayEnabled ? 'success' : 'info'"
              effect="light"
              disable-transitions
            >
              {{ gatewayEnabled ? '已启用' : '已停用' }}
            </el-tag>
          </div>
          <span class="topo-main">Streamable HTTP + Stdio</span>
          <span class="topo-sub font-mono">{{ overview?.gatewayUrl || '加载中…' }}</span>
        </div>

        <el-icon class="topo-arrow" :size="14" aria-hidden="true"><Right /></el-icon>

        <button
          type="button"
          class="topo-node"
          data-test="topo-node-sync"
          @click="goToSection('mcp-agent-sync')"
        >
          <span class="topo-step">③ 外部 Agent 挂载</span>
          <span class="topo-main font-mono">
            {{ syncedAgentsCount }} / {{ supportedAgents.length }} 已挂载
          </span>
          <span class="topo-sub">点击查看各后端配置路径与同步状态</span>
        </button>
      </div>

      <section class="surface-card" data-test="mcp-gateway-panel">
        <div class="surface-card-head">
          <div>
            <h2 class="surface-card-title">统一对外 MCP 网关</h2>
            <p class="surface-card-desc">
              平台将内置 MCP 能力与已启用的外部 MCP 聚合为单个 Streamable HTTP 网关与 Stdio 桥接入口。
            </p>
          </div>
          <el-button
            type="primary"
            size="small"
            :loading="mcpStore.savingGateway"
            data-test="btn-save-mcp-gateway"
            @click="saveGateway"
          >
            保存网关设置
          </el-button>
        </div>

        <div class="gateway-grid">
          <div class="inset-switch-row">
            <div>
              <div class="inset-switch-title">启用统一 MCP 网关</div>
              <div class="inset-switch-desc">
                开启后，外部编码 Agent 与外部 MCP 客户端可通过 Bearer Token 访问平台聚合网关。
              </div>
            </div>
            <el-switch v-model="gatewayEnabled" data-test="switch-gateway-enabled" />
          </div>

          <div class="inset-switch-row">
            <div>
              <div class="inset-switch-title">自动同步配置至外部编码 Agent</div>
              <div class="inset-switch-desc">
                当 MCP 服务增删改或轮换网关 Token 时，自动更新本机 OpenCode、Pi、Antigravity 的 MCP 配置。
              </div>
            </div>
            <el-switch v-model="autoSyncAgents" data-test="switch-auto-sync-agents" />
          </div>
        </div>

        <div v-if="overview" class="gateway-endpoints">
          <div class="endpoint-row">
            <span class="endpoint-label">HTTP 网关端点</span>
            <code class="endpoint-code font-mono">{{ overview.gatewayUrl }}</code>
            <el-button
              size="small"
              :icon="CopyDocument"
              @click="copyText(overview.gatewayUrl, '网关 URL')"
            >
              复制
            </el-button>
          </div>

          <div class="endpoint-row">
            <span class="endpoint-label">Bearer Token</span>
            <code class="endpoint-code font-mono" data-test="gateway-token-display">{{ displayedToken }}</code>
            <div class="endpoint-actions">
              <el-button size="small" :icon="View" @click="handleRevealToken">查看</el-button>
              <el-button size="small" :icon="CopyDocument" @click="handleCopyToken">复制</el-button>
              <el-button size="small" :icon="RefreshRight" @click="handleRotateToken">轮换</el-button>
            </div>
          </div>

          <div class="endpoint-row">
            <span class="endpoint-label">HTTP 探测示例</span>
            <code class="endpoint-code font-mono">{{ overview.stdioBridgeCommand }}</code>
            <el-button
              size="small"
              :icon="CopyDocument"
              @click="copyText(overview.stdioBridgeCommand, 'HTTP 探测命令')"
            >
              复制
            </el-button>
          </div>
        </div>
      </section>
    </div>

    <!-- ========== 2. 服务与能力（内置 + 外部 Master-Detail） ========== -->
    <div v-else-if="activeSection === 'services'" class="page-list-body">
      <section class="services-split surface-card surface-card--flush" data-test="mcp-services-panel">
        <aside class="services-left">
          <div class="services-left-head">
            <el-segmented
              v-model="serviceKindFilter"
              size="small"
              block
              :options="[
                { label: '全部', value: 'all' },
                { label: '内置', value: 'builtin' },
                { label: '外部', value: 'external' },
              ]"
            />
            <el-input
              v-model="serviceSearch"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="筛选服务名称或 slug…"
            />
          </div>

          <div class="services-list">
            <button
              v-for="srv in filteredServices"
              :key="srv.slug"
              type="button"
              class="service-item"
              :class="{ 'is-active': activeService?.slug === srv.slug }"
              :data-test="`mcp-service-item-${srv.slug}`"
              @click="selectedServiceSlug = srv.slug"
            >
              <div class="service-item-top">
                <span class="service-item-name">
                  <span class="srv-dot" :class="statusDotClass(srv.status)" aria-hidden="true" />
                  <span class="truncate">{{ srv.name }}</span>
                </span>
                <span class="service-item-count font-mono">
                  {{ srv.enabledToolCount ?? srv.toolCount }}/{{ srv.toolCount }}
                </span>
              </div>
              <div class="service-item-sub font-mono">
                {{ srv.kind === 'builtin' ? 'builtin' : srv.transport }} · {{ srv.slug }}
              </div>
            </button>

            <div v-if="filteredServices.length === 0" class="services-empty">
              未找到匹配的 MCP 服务
            </div>
          </div>
        </aside>

        <div class="services-right">
          <template v-if="activeService">
            <header class="service-detail-head">
              <div class="service-detail-meta">
                <div class="service-detail-title-row">
                  <h2 class="service-detail-title">{{ activeService.name }}</h2>
                  <el-tag
                    :class="[
                      'entity-chip',
                      activeService.kind === 'builtin'
                        ? 'entity-chip--mcp-internal'
                        : activeService.transport === 'http'
                          ? 'entity-chip--transport-http'
                          : 'entity-chip--transport-stdio',
                    ]"
                    effect="light"
                    disable-transitions
                  >
                    {{
                      activeService.kind === 'builtin'
                        ? '内置'
                        : activeService.transport === 'http'
                          ? 'HTTP'
                          : 'Stdio'
                    }}
                  </el-tag>
                  <el-tag :type="statusTagType(activeService.status)" effect="light" disable-transitions>
                    {{ statusLabel(activeService.status) }}
                  </el-tag>
                </div>
                <p class="service-detail-desc">
                  {{ activeService.description || '无描述' }}
                  <template v-if="activeService.kind !== 'builtin'">
                    ·
                    <code class="font-mono">
                      {{
                        activeService.transport === 'http'
                          ? activeService.url
                          : `${activeService.command || ''} ${(activeService.args || []).join(' ')}`.trim() || '—'
                      }}
                    </code>
                  </template>
                </p>
              </div>

              <div class="service-detail-actions">
                <template v-if="activeService.kind === 'builtin'">
                  <el-switch
                    size="small"
                    :model-value="activeService.enabled"
                    :loading="mcpStore.updatingBuiltinSlug === activeService.slug"
                    :aria-label="activeService.enabled ? '停用内置能力' : '启用内置能力'"
                    :data-test="`switch-mcp-builtin-${activeService.slug}`"
                    @update:model-value="(val: string | number | boolean) => handleToggleBuiltinServer(activeService as McpServer, Boolean(val))"
                  />
                  <el-button
                    v-if="activeService.slug === 'knowledge'"
                    size="small"
                    @click="router.push('/knowledge')"
                  >
                    管理知识库
                  </el-button>
                  <el-button
                    v-else-if="activeService.slug === 'memory'"
                    size="small"
                    @click="router.push('/org/memories')"
                  >
                    管理记忆库
                  </el-button>
                </template>
                <template v-else>
                  <el-button
                    size="small"
                    :loading="testingId === activeService.id"
                    @click="handleTestExisting(activeService)"
                  >
                    测试连接
                  </el-button>
                  <el-button
                    size="small"
                    :loading="mcpStore.reconnectingId === activeService.id"
                    @click="handleReconnect(activeService)"
                  >
                    重连
                  </el-button>
                  <el-button size="small" type="primary" @click="openEdit(activeService)">编辑</el-button>
                  <el-button size="small" @click="handleDelete(activeService)">删除</el-button>
                </template>
              </div>
            </header>

            <div class="service-detail-body">
              <McpToolList :server="activeService" />
            </div>
          </template>

          <div v-else class="services-detail-empty">
            <ListEmptyState
              :state="mcpStore.loading ? 'loading' : 'empty'"
              :icon="Connection"
              title="选择或新增一个 MCP 服务"
              hint="左侧统一列出平台内置能力与外部 Stdio / HTTP 服务，右侧直接管理其全部工具。"
            >
              <el-button type="primary" :icon="Plus" @click="openCreate">新增外部 MCP</el-button>
            </ListEmptyState>
          </div>
        </div>
      </section>
    </div>

    <!-- ========== 3. 全部工具索引 ========== -->
    <div v-else-if="activeSection === 'tools'" class="page-list-body">
      <section class="surface-card surface-card--flush" data-test="mcp-tools-panel">
        <div class="list-band-toolbar tools-toolbar">
          <div class="tools-toolbar-left">
            <el-segmented
              v-model="toolKindFilter"
              size="small"
              :options="[
                { label: '全部来源', value: 'all' },
                { label: '内置', value: 'builtin' },
                { label: '外部', value: 'external' },
              ]"
            />
            <el-select v-model="toolEnabledFilter" size="small" class="tools-filter-select">
              <el-option label="全部状态" value="all" />
              <el-option label="已启用" value="enabled" />
              <el-option label="已停用" value="disabled" />
            </el-select>
          </div>
          <div class="tools-toolbar-right">
            <el-input
              v-model="toolSearch"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="搜索工具名 / 别称 / 描述…"
              class="tools-search-input"
            />
          </div>
        </div>

        <div class="list-band-table">
          <el-table :data="filteredTools" row-key="rowKey" height="100%" data-test="mcp-all-tools-table">
            <el-table-column label="启用" width="64">
              <template #default="{ row }">
                <el-tooltip
                  :disabled="row.server.enabled"
                  content="所属能力已停用，请先启用该能力"
                  placement="top"
                >
                  <span>
                    <el-switch
                      size="small"
                      :model-value="row.server.enabled && row.enabled"
                      :disabled="!row.server.enabled"
                      :loading="mcpStore.updatingToolKey === `${row.server.slug}:${row.rawName}`"
                      @update:model-value="(val: string | number | boolean) => handleToggleTool(row as AggregatedToolRow, Boolean(val))"
                    />
                  </span>
                </el-tooltip>
              </template>
            </el-table-column>

            <el-table-column label="工具名称 / 摘要" min-width="280" show-overflow-tooltip>
              <template #default="{ row }">
                <div class="srv-name-cell">
                  <div class="tool-name-inline">
                    <code class="font-mono srv-name">{{ row.name }}</code>
                    <el-tag v-if="row.alias" type="warning" effect="light" disable-transitions>别称</el-tag>
                    <el-tag v-if="row.readOnly" type="info" effect="plain" disable-transitions>只读</el-tag>
                  </div>
                  <span class="srv-slug truncate">
                    <template v-if="row.alias">
                      <span class="font-mono">原名: {{ row.rawName }}</span>
                      <span v-if="row.description"> · {{ row.description }}</span>
                    </template>
                    <template v-else>{{ row.description || '—' }}</template>
                  </span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="所属服务" width="160" show-overflow-tooltip>
              <template #default="{ row }">
                <div class="srv-name-cell">
                  <span class="srv-name">{{ row.serverName }}</span>
                  <span class="srv-slug font-mono">{{ row.server.slug }}</span>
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
                  :disabled="mcpStore.updatingToolKey === `${row.server.slug}:${row.rawName}`"
                  :data-test="`all-tools-inline-tags-${row.server.slug}-${row.rawName}`"
                  @update:model-value="(val: string[]) => handleToolTagsChange(row as AggregatedToolRow, val)"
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

            <el-table-column label="操作" width="120" align="right" fixed="right">
              <template #default="{ row }">
                <div class="inline-flex items-center">
                  <el-button link size="small" type="primary" @click="openToolSchema(row as AggregatedToolRow)">
                    查看定义
                  </el-button>
                  <el-button link size="small" type="primary" @click="openToolEdit(row as AggregatedToolRow)">
                    编辑
                  </el-button>
                </div>
              </template>
            </el-table-column>

            <template #empty>
              <ListEmptyState
                :state="mcpStore.loading ? 'loading' : 'empty'"
                :icon="Connection"
                title="暂无匹配的 MCP 工具"
                hint="请确认相关外部服务已连接或调整筛选条件。"
              />
            </template>
          </el-table>
        </div>

        <div class="list-band-footer tools-footer">
          <span>跨服务扁平聚合</span>
          <span class="font-mono">显示 {{ filteredTools.length }} / {{ allAggregatedTools.length }} 个工具</span>
        </div>
      </section>
    </div>

    <!-- ========== 4. Agent 同步 ========== -->
    <div v-else-if="activeSection === 'agent-sync'" class="page-scroll-body">
      <section class="surface-card" data-test="mcp-agent-sync-panel">
        <div class="surface-card-head">
          <div>
            <h2 class="surface-card-title">外部编码 Agent 自动配置状态</h2>
            <p class="surface-card-desc">
              所有已启用的编码 Agent 会自动挂载平台统一网关（dev_platform）；无原生 MCP 配置文件的后端如实标记为不支持。
            </p>
          </div>
          <span class="builtin-count font-mono">
            {{ syncedAgentsCount }} / {{ supportedAgents.length }} 已挂载
          </span>
        </div>

        <div class="agent-sync-grid">
          <div
            v-for="agent in mcpStore.agents"
            :key="agent.backend"
            class="agent-sync-card"
            :data-test="`mcp-agent-card-${agent.backend}`"
          >
            <div class="agent-sync-top">
              <div class="agent-sync-name-wrap">
                <span class="agent-sync-name">{{ agent.label }}</span>
                <span class="agent-sync-backend font-mono">{{ agent.backend }}</span>
              </div>
              <el-tag
                v-if="!agent.supportsMcp"
                type="info"
                effect="light"
                disable-transitions
              >
                不支持 MCP
              </el-tag>
              <el-tag
                v-else
                :type="agent.status.synced ? 'success' : 'warning'"
                effect="light"
                disable-transitions
              >
                {{ agent.status.synced ? '已挂载' : '未同步' }}
              </el-tag>
            </div>

            <p class="agent-sync-detail">
              {{
                agent.status.lastError ||
                agent.status.detail ||
                (agent.status.autoMounted
                  ? '会话创建时自动注入平台统一网关'
                  : agent.supportsMcp
                    ? '准备就绪'
                    : '该后端暂无原生 MCP 配置机制')
              }}
            </p>
            <p v-if="agent.status.configPath" class="agent-sync-path font-mono" :title="agent.status.configPath">
              {{ agent.status.configPath }}
            </p>

            <div v-if="agent.supportsMcp && !agent.status.autoMounted" class="agent-sync-actions">
              <el-button
                size="small"
                type="primary"
                :loading="mcpStore.syncingBackend === agent.backend"
                :data-test="`btn-sync-agent-${agent.backend}`"
                @click="handleSyncAgent(agent.backend, agent.label)"
              >
                {{ agent.status.synced ? '重新同步' : '一键同步' }}
              </el-button>
              <el-button
                v-if="agent.status.synced"
                size="small"
                :loading="mcpStore.syncingBackend === agent.backend"
                @click="handleUnsyncAgent(agent.backend, agent.label)"
              >
                移除配置
              </el-button>
            </div>
          </div>
        </div>
      </section>
    </div>

    <!-- ========== 5. 技能库（三层作用域只读说明） ========== -->
    <div v-else-if="activeSection === 'skills'" class="page-list-body">
      <section class="services-split surface-card surface-card--flush" data-test="mcp-skills-panel">
        <aside class="services-left">
          <div class="services-left-head">
            <span class="skills-left-title">三层技能发现目录</span>
          </div>
          <div class="services-list">
            <button
              v-for="layer in skillLayers"
              :key="layer.id"
              type="button"
              class="service-item"
              :class="{ 'is-active': activeSkillLayer.id === layer.id }"
              @click="selectedSkillLayerId = layer.id"
            >
              <div class="service-item-top">
                <span class="service-item-name">{{ layer.label }}</span>
                <el-tag effect="light" disable-transitions>{{ layer.scopeTag }}</el-tag>
              </div>
              <div class="service-item-sub font-mono">{{ layer.path }}</div>
            </button>
          </div>
        </aside>

        <div class="services-right">
          <header class="service-detail-head">
            <div class="service-detail-meta">
              <div class="service-detail-title-row">
                <h2 class="service-detail-title">{{ activeSkillLayer.label }}</h2>
                <el-tag effect="light" disable-transitions>{{ activeSkillLayer.scopeTag }}</el-tag>
                <el-tag type="info" effect="plain" disable-transitions>只读契约</el-tag>
              </div>
              <p class="service-detail-desc">{{ activeSkillLayer.visibility }}</p>
            </div>
            <el-button
              size="small"
              :icon="CopyDocument"
              @click="copyText(activeSkillLayer.path, '技能目录路径')"
            >
              复制路径
            </el-button>
          </header>

          <div class="skills-detail-body">
            <div class="skills-info-grid">
              <div class="skills-info-card">
                <span class="skills-info-label">目录约定</span>
                <code class="font-mono">{{ activeSkillLayer.path }}</code>
              </div>
              <div class="skills-info-card">
                <span class="skills-info-label">调用方式</span>
                <code class="font-mono">{{ activeSkillLayer.commandHint }}</code>
              </div>
            </div>

            <div class="skills-note-box">
              <p class="skills-note-title">职责说明</p>
              <p class="skills-note-text">{{ activeSkillLayer.summary }}</p>
              <p class="skills-note-text">{{ activeSkillLayer.note }}</p>
            </div>

            <el-alert
              type="info"
              :closable="false"
              show-icon
              title="提示：当前后端尚未提供跨目录技能列表 API，此页面如实展示平台技能目录发现规则与可见性边界；在会话输入框中输入 / 可实时补全当前项目可见的技能。"
            />
          </div>
        </div>
      </section>
    </div>

    <!-- ========== 兼容旧路由：内置能力 ========== -->
    <div v-else-if="activeSection === 'builtin'" class="page-scroll-body">
      <section class="surface-card" data-test="mcp-builtin-panel">
        <div class="surface-card-head">
          <div>
            <h2 class="surface-card-title">平台内置 MCP 能力</h2>
            <p class="surface-card-desc">
              平台原生提供的 MCP 工具，默认暴露于内置 Agent 与统一网关，并可在 AI 助手与消息渠道中按需勾选。
            </p>
          </div>
          <el-button size="small" @click="router.push('/org/memories')">管理记忆库</el-button>
        </div>

        <div class="builtin-list">
          <div
            v-for="srv in mcpStore.internalServers"
            :key="srv.slug"
            class="builtin-card"
            :data-test="`mcp-builtin-${srv.slug}`"
          >
            <div class="builtin-card-head">
              <div class="builtin-title-group">
                <span class="builtin-title">{{ srv.name }}</span>
                <el-tag class="entity-chip entity-chip--mcp-internal" effect="light" disable-transitions>
                  内置 · {{ srv.slug }}
                </el-tag>
                <el-tag :type="statusTagType(srv.status)" effect="light" disable-transitions>
                  {{ statusLabel(srv.status) }}
                </el-tag>
              </div>
              <div class="builtin-head-actions">
                <el-switch
                  size="small"
                  :model-value="srv.enabled"
                  :loading="mcpStore.updatingBuiltinSlug === srv.slug"
                  :aria-label="srv.enabled ? '停用内置能力' : '启用内置能力'"
                  :data-test="`switch-mcp-builtin-${srv.slug}`"
                  @update:model-value="(val: string | number | boolean) => handleToggleBuiltinServer(srv, Boolean(val))"
                />
                <span class="builtin-count font-mono">
                  {{ srv.enabledToolCount ?? srv.toolCount }} / {{ srv.toolCount }} 个工具
                </span>
                <el-button link type="primary" size="small" @click="toggleBuiltinTools(srv.slug)">
                  {{ expandedBuiltinSlugs[srv.slug] ? '收起工具列表' : '管理与查看工具' }}
                </el-button>
              </div>
            </div>
            <p class="surface-card-desc">{{ srv.description }}</p>
            <McpToolList v-if="expandedBuiltinSlugs[srv.slug]" :server="srv" />
            <div v-else class="builtin-tools">
              <el-tooltip
                v-for="tool in srv.tools"
                :key="tool.rawName"
                :content="tool.description || tool.name"
                placement="top"
              >
                <el-tag :type="tool.enabled ? undefined : 'info'" effect="plain" disable-transitions>
                  {{ tool.name }}
                </el-tag>
              </el-tooltip>
            </div>
          </div>
        </div>
      </section>
    </div>

    <!-- ========== 兼容旧路由：外部服务 ========== -->
    <div v-else class="page-scroll-body">
      <section class="surface-card" data-test="mcp-external-panel">
        <div class="surface-card-head">
          <div>
            <h2 class="surface-card-title">外部 MCP 服务</h2>
            <p class="surface-card-desc">
              管理通过 Stdio 或 Streamable HTTP 接入的第三方 MCP 服务；工具名将自动以 Slug 命名空间隔离。
            </p>
          </div>
          <el-button
            v-if="props.hideHeader"
            type="primary"
            size="small"
            :icon="Plus"
            data-test="btn-add-mcp-server"
            @click="openCreate"
          >
            新增外部 MCP
          </el-button>
        </div>

        <el-table
          ref="serversTableRef"
          :data="mcpStore.externalServers"
          row-key="id"
          data-test="mcp-servers-table"
          @expand-change="handleServerExpandChange"
        >
          <el-table-column type="expand" width="40">
            <template #default="{ row }">
              <McpToolList :server="row as McpServer" />
            </template>
          </el-table-column>

          <el-table-column label="服务名称" min-width="170">
            <template #default="{ row }">
              <div class="srv-name-cell">
                <span class="srv-name">{{ row.name }}</span>
                <span class="srv-slug font-mono">{{ row.slug }}</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="协议" width="80">
            <template #default="{ row }">
              <el-tag
                :class="['entity-chip', row.transport === 'http' ? 'entity-chip--transport-http' : 'entity-chip--transport-stdio']"
                effect="light"
                disable-transitions
              >
                {{ row.transport === 'http' ? 'HTTP' : 'Stdio' }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column label="接入目标" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">
              <span class="font-mono text-platform-text-muted">
                {{ row.transport === 'http' ? row.url : `${row.command || ''} ${(row.args || []).join(' ')}`.trim() || '—' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="状态" width="84">
            <template #default="{ row }">
              <el-tooltip :disabled="!row.lastError" :content="row.lastError" placement="top">
                <el-tag :type="statusTagType(row.status)" effect="light" disable-transitions>
                  {{ statusLabel(row.status) }}
                </el-tag>
              </el-tooltip>
            </template>
          </el-table-column>

          <el-table-column label="工具数" width="86" align="right">
            <template #default="{ row }">
              <el-button link size="small" type="primary" class="font-mono" @click="toggleExternalRow(row as McpServer)">
                {{ row.enabledToolCount ?? row.toolCount ?? 0 }}/{{ row.toolCount ?? 0 }}
              </el-button>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="152" align="right">
            <template #default="{ row }">
              <div class="inline-flex items-center">
                <el-button
                  link
                  size="small"
                  type="primary"
                  :loading="testingId === row.id"
                  @click="handleTestExisting(row as McpServer)"
                >
                  测试
                </el-button>
                <el-button link size="small" type="primary" @click="openEdit(row as McpServer)">编辑</el-button>
                <el-dropdown
                  trigger="click"
                  @command="(cmd: string) => handleServerMoreCommand(cmd, row as McpServer)"
                >
                  <el-button link size="small" aria-label="更多操作">
                    更多<el-icon><ArrowDown /></el-icon>
                  </el-button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="reconnect" :disabled="mcpStore.reconnectingId === row.id">
                        重连
                      </el-dropdown-item>
                      <el-dropdown-item command="delete" divided>
                        删除
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </template>
          </el-table-column>

          <template #empty>
            <ListEmptyState
              :state="mcpStore.loading ? 'loading' : 'empty'"
              :icon="Connection"
              title="暂未配置外部 MCP 服务"
              hint="可接入 GitHub、文件系统、数据库或自建 MCP 服务，启用后自动聚合到统一网关与智能体工具中。"
              :rows="4"
            >
              <el-button type="primary" :icon="Plus" @click="openCreate">新增外部 MCP</el-button>
            </ListEmptyState>
          </template>
        </el-table>
      </section>
    </div>

    <McpServerDialog
      v-if="showDialog"
      :server="editingServer"
      @cancel="showDialog = false"
      @saved="showDialog = false"
    />

    <McpToolEditDialog
      v-if="editingToolCtx"
      :server-slug="editingToolCtx.server.slug"
      :server-name="editingToolCtx.server.name"
      :tool="editingToolCtx.tool"
      @cancel="editingToolCtx = null"
      @saved="editingToolCtx = null"
    />

    <McpToolSchemaDialog
      v-model:visible="showToolSchemaDialog"
      :server-name="inspectingToolCtx?.serverName || ''"
      :tool="inspectingToolCtx?.tool || null"
    />

    <McpTagManagerDialog v-model="showTagManager" />
  </div>
</template>

<style scoped src="./McpSettingsView.css"></style>
