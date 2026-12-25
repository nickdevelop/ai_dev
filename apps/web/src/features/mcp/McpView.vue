<script setup lang="ts">
// McpView: Top-level container for MCP & Skills center.
// Hosts unified .page-header (with persistent Refresh + Add External MCP actions)
// + grouped 5-tab bar above McpSettingsView.
import { computed, ref } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { Plus, Refresh } from '@element-plus/icons-vue'
import { useMcpStore } from '../../stores/mcp'
import McpServerDialog from './McpServerDialog.vue'
import McpTagManagerDialog from './McpTagManagerDialog.vue'

const route = useRoute()
const router = useRouter()
const mcpStore = useMcpStore()

const showCreateDialog = ref(false)
const showTagManager = ref(false)

const totalToolsCount = computed(() =>
  mcpStore.servers.reduce((sum, s) => sum + (s.toolCount ?? s.tools?.length ?? 0), 0),
)
const syncedAgentCount = computed(
  () => mcpStore.agents.filter((a) => a.supportsMcp && a.status?.synced).length,
)
const supportedAgentCount = computed(
  () => mcpStore.agents.filter((a) => a.supportsMcp).length,
)

interface McpTab {
  name: string
  path: string
  label: string
  count?: () => string | null
  sepBefore?: boolean
}

const tabs: McpTab[] = [
  { name: 'mcp-gateway', path: '/mcp/gateway', label: '总览与网关' },
  {
    name: 'mcp-services',
    path: '/mcp/services',
    label: '服务与能力',
    count: () => (mcpStore.servers.length > 0 ? String(mcpStore.servers.length) : null),
  },
  {
    name: 'mcp-tools',
    path: '/mcp/tools',
    label: '全部工具',
    count: () => (totalToolsCount.value > 0 ? String(totalToolsCount.value) : null),
  },
  {
    name: 'mcp-agent-sync',
    path: '/mcp/agent-sync',
    label: 'Agent 同步',
    count: () =>
      supportedAgentCount.value > 0
        ? `${syncedAgentCount.value}/${supportedAgentCount.value}`
        : null,
  },
  { name: 'mcp-skills', path: '/mcp/skills', label: '技能库', sepBefore: true },
]

const activeTab = computed(() => {
  if (route.path.startsWith('/mcp/builtin') || route.path.startsWith('/mcp/external')) {
    return 'mcp-services'
  }
  const matched = tabs.find((t) => route.path.startsWith(t.path))
  return matched ? matched.name : 'mcp-gateway'
})

function onSelectTab(name: string) {
  const target = tabs.find((t) => t.name === name)
  if (target && !route.path.startsWith(target.path)) {
    void router.push({ name: target.name })
  }
}

function handleServerSaved() {
  showCreateDialog.value = false
  void mcpStore.loadOverview()
}
</script>

<template>
  <div class="mcp-view-container" data-test="mcp-workbench">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">MCP 与技能</h1>
        </div>
        <p class="page-subtitle">
          统一聚合平台内置能力与外部 MCP 服务，提供网关入口、Agent 同步与三层技能目录说明
        </p>
      </div>
      <div class="page-header-actions">
        <el-button data-test="btn-header-manage-mcp-tags" @click="showTagManager = true">
          标签管理
        </el-button>
        <el-button :icon="Refresh" :loading="mcpStore.loading" @click="mcpStore.loadOverview()">
          刷新状态
        </el-button>
        <el-button
          type="primary"
          :icon="Plus"
          data-test="btn-header-add-mcp"
          @click="showCreateDialog = true"
        >
          新增外部 MCP
        </el-button>
      </div>
    </header>

    <nav class="mcp-tabs-bar" aria-label="MCP 与技能子导航" data-test="mcp-subnav">
      <template v-for="tab in tabs" :key="tab.name">
        <span v-if="tab.sepBefore" class="mcp-tab-sep" aria-hidden="true" />
        <button
          type="button"
          class="mcp-tab-btn"
          :class="{ 'is-active': activeTab === tab.name }"
          :data-test="`mcp-tab-${tab.name}`"
          @click="onSelectTab(tab.name)"
        >
          <span>{{ tab.label }}</span>
          <span v-if="tab.count && tab.count() !== null" class="mcp-tab-count font-mono">
            {{ tab.count() }}
          </span>
        </button>
      </template>
    </nav>

    <div class="mcp-content-slot">
      <RouterView v-slot="{ Component }">
        <component :is="Component" :hide-header="true" />
      </RouterView>
    </div>

    <McpServerDialog
      v-if="showCreateDialog"
      :server="null"
      @cancel="showCreateDialog = false"
      @saved="handleServerSaved"
    />

    <McpTagManagerDialog v-model="showTagManager" />
  </div>
</template>

<style scoped>
.mcp-view-container {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.mcp-tabs-bar {
  flex: none;
  display: flex;
  align-items: stretch;
  gap: 2px;
  height: 38px;
  padding: 0 var(--page-pad-x);
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-border);
  overflow-x: auto;
}

.mcp-tab-sep {
  flex: none;
  width: 1px;
  margin: 10px 8px;
  background: var(--color-border-strong);
}

.mcp-tab-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  font-family: inherit;
  font-size: var(--text-size-12);
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.12s ease-out;
}

.mcp-tab-btn:hover {
  color: var(--color-text);
}

.mcp-tab-btn.is-active {
  color: var(--color-text);
  font-weight: 600;
}

.mcp-tab-btn.is-active::after {
  content: '';
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 0;
  height: 2px;
  background: var(--color-accent);
}

.mcp-tab-count {
  padding: 0 4px;
  height: 16px;
  line-height: 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: var(--text-size-10);
}

.mcp-content-slot {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
