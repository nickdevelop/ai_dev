<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import {
  Brush,
  Close,
  Connection,
  Cpu,
  Document,
  Key,
  Plus,
  Search,
  Setting,
} from '@element-plus/icons-vue'
import { isDesktopApp } from '../../shared/desktop'
import { useModelsStore } from '../../stores/models'
import { useSettingsStore } from '../../stores/settings'
import { useAgentsStore } from '../../stores/agents'
import AppearanceSettings from './AppearanceSettings.vue'
import ConnectionSettings from './ConnectionSettings.vue'
import ShortcutSettings from './ShortcutSettings.vue'
import ModelServiceView from '../models/ModelServiceView.vue'
import AgentSettingsView from '../agents/AgentSettingsView.vue'

const props = withDefaults(
  defineProps<{
    visible: boolean
    activeTab?: string
    activeSubKey?: string
  }>(),
  {
    activeTab: 'appearance',
    activeSubKey: '',
  },
)

const emit = defineEmits<{
  'update:visible': [val: boolean]
  'update:activeTab': [tab: string]
  'update:activeSubKey': [subKey: string]
}>()

const modelsStore = useModelsStore()
const settingsStore = useSettingsStore()
const agentsStore = useAgentsStore()

const searchQuery = ref('')
const modelServiceRef = ref<InstanceType<typeof ModelServiceView> | null>(null)

const isDesktop = computed(
  () => isDesktopApp || (typeof window !== 'undefined' && Boolean(window.desktopAPI?.getShortcuts)),
)

const currentTab = computed(() => props.activeTab || 'appearance')
const normalizedQuery = computed(() => searchQuery.value.trim().toLowerCase())

interface NavItem {
  key: string
  label: string
  desc: string
  icon: unknown
  keywords: string
  badge?: string | number
  desktopOnly?: boolean
}

const prefItems = computed<NavItem[]>(() => {
  const items: NavItem[] = [
    {
      key: 'appearance',
      label: '外观与显示',
      desc: '主题配色与界面字号即时生效并同步至服务端',
      icon: Brush,
      keywords: '外观 主题 配色 字号 字体 light warm midnight',
    },
    {
      key: 'writing',
      label: '文档与写作',
      desc: '管理 PlantUML 图表渲染模式与提示词润色设置',
      icon: Document,
      keywords: '文档 写作 plantuml 润色 提示词 渲染',
    },
  ]
  if (isDesktop.value) {
    items.push({
      key: 'shortcuts',
      label: '快捷键',
      desc: '配置桌面端全局呼出快捷助手与独立终端的组合键',
      icon: Key,
      keywords: '快捷键 全局 shortcut alt',
      badge: '桌面',
    })
  }
  return items
})

const envItems = computed<NavItem[]>(() => [
  {
    key: 'connections',
    label: '服务连接',
    desc: '管理桌面端并行运行的本地内置引擎与远程团队服务',
    icon: Connection,
    keywords: '连接 远程 本地 desktop 服务',
  },
])

const aiItems = computed<NavItem[]>(() => [
  {
    key: 'models',
    label: '模型服务',
    desc: '顶部快切服务，主体专注模型清单与能力配置',
    icon: Cpu,
    keywords: '模型 服务 openai deepseek ollama embedding llm',
    badge: modelsStore.services.length > 0 ? modelsStore.services.length : undefined,
  },
  {
    key: 'agents',
    label: 'Agent 配置',
    desc: '切换全局系统规则与各已注册 Agent 后端参数',
    icon: Setting,
    keywords: 'agent 配置 全局 agents.md 权限 诊断 用量 模型目录',
    badge: settingsStore.agents.length > 0 ? settingsStore.agents.length + 1 : undefined,
  },
])

function filterNavItems(items: NavItem[]): NavItem[] {
  const q = normalizedQuery.value
  if (!q) return items
  return items.filter(
    (item) => item.label.toLowerCase().includes(q) || item.keywords.includes(q),
  )
}

const visiblePrefItems = computed(() => filterNavItems(prefItems.value))
const visibleEnvItems = computed(() => filterNavItems(envItems.value))
const visibleAiItems = computed(() => filterNavItems(aiItems.value))

const allNavItems = computed(() => [...prefItems.value, ...envItems.value, ...aiItems.value])

const modelSubItems = computed(() =>
  modelsStore.services.map((s) => ({
    key: String(s.id),
    id: s.id,
    label: s.name,
    count: s.models?.length ?? 0,
    enabled: s.enabled,
  })),
)

const agentSubItems = computed(() => [
  { key: 'general', label: '全局规则', enabled: true },
  ...settingsStore.agents.map((a) => ({
    key: a.backend,
    label: agentsStore.backendLabel(a.backend),
    enabled: a.enabled,
  })),
])

const activeModelServiceId = computed<number | undefined>(() => {
  if (currentTab.value !== 'models') return undefined
  const raw = Number(props.activeSubKey)
  if (!Number.isNaN(raw) && modelsStore.services.some((s) => s.id === raw)) {
    return raw
  }
  return modelsStore.services[0]?.id
})

const activeAgentSection = computed<string>(() => {
  if (currentTab.value !== 'agents') return 'general'
  return props.activeSubKey || 'general'
})

const currentHeaderMeta = computed(() => {
  const found = allNavItems.value.find((i) => i.key === currentTab.value)
  if (found) {
    return { title: found.label, desc: found.desc }
  }
  return { title: '设置', desc: '管理平台偏好、环境连接与 AI 能力配置' }
})

function ensureDataLoaded() {
  if (modelsStore.services.length === 0 && !modelsStore.loading) {
    void modelsStore.load()
  }
  if (settingsStore.agents.length === 0) {
    void settingsStore.loadAgents()
  }
  if (agentsStore.orderedBackends.length === 0) {
    void agentsStore.loadBackends()
  }
}

onMounted(() => {
  if (props.visible) {
    ensureDataLoaded()
  }
})

watch(
  () => props.visible,
  (open) => {
    if (open) {
      searchQuery.value = ''
      ensureDataLoaded()
    }
  },
)

function selectTab(key: string) {
  emit('update:activeTab', key)
  if (key === 'models') {
    emit('update:activeSubKey', modelsStore.services[0] ? String(modelsStore.services[0].id) : '')
  } else if (key === 'agents') {
    emit('update:activeSubKey', 'general')
  } else {
    emit('update:activeSubKey', '')
  }
}

function selectSubItem(groupKey: 'models' | 'agents', subKey: string) {
  emit('update:activeTab', groupKey)
  emit('update:activeSubKey', subKey)
}

async function openCreateModelService() {
  emit('update:activeTab', 'models')
  await nextTick()
  modelServiceRef.value?.openCreateService()
}

function onModelServiceSelected(id: number) {
  emit('update:activeSubKey', id > 0 ? String(id) : '')
}
</script>

<template>
  <el-dialog
    :model-value="visible"
    class="settings-modal-dialog"
    :show-close="false"
    :teleported="false"
    destroy-on-close
    data-test="settings-modal"
    @update:model-value="emit('update:visible', $event)"
  >
    <div class="settings-modal-layout">
      <!-- Fixed Left Navigation Rail (204px, L2 muted surface) -->
      <aside class="settings-nav-col" aria-label="设置导航" data-test="settings-modal-nav">
        <div class="settings-nav-brand">
          <span class="settings-nav-brand-title">设置</span>
        </div>

        <div class="settings-search-box">
          <el-input
            v-model="searchQuery"
            size="small"
            :prefix-icon="Search"
            clearable
            placeholder="搜索设置项…"
            aria-label="搜索设置项"
            data-test="settings-search-input"
          />
        </div>

        <div class="settings-nav-scroll">
          <div v-if="visiblePrefItems.length > 0" class="settings-group">
            <div class="settings-group-title">偏好与交互</div>
            <button
              v-for="item in visiblePrefItems"
              :key="item.key"
              type="button"
              class="settings-nav-item"
              :class="{ active: currentTab === item.key }"
              :data-test="`settings-nav-${item.key}`"
              @click="selectTab(item.key)"
            >
              <el-icon class="nav-item-icon"><component :is="item.icon" /></el-icon>
              <span class="flex-1 truncate">{{ item.label }}</span>
              <span v-if="item.badge !== undefined" class="nav-item-badge">{{ item.badge }}</span>
            </button>
          </div>

          <div v-if="visibleEnvItems.length > 0" class="settings-group">
            <div class="settings-group-title">环境与连接</div>
            <button
              v-for="item in visibleEnvItems"
              :key="item.key"
              type="button"
              class="settings-nav-item"
              :class="{ active: currentTab === item.key }"
              :data-test="`settings-nav-${item.key}`"
              @click="selectTab(item.key)"
            >
              <el-icon class="nav-item-icon"><component :is="item.icon" /></el-icon>
              <span class="flex-1 truncate">{{ item.label }}</span>
              <span v-if="item.badge !== undefined" class="nav-item-badge">{{ item.badge }}</span>
            </button>
          </div>

          <div v-if="visibleAiItems.length > 0" class="settings-group">
            <div class="settings-group-title">AI 能力配置</div>
            <button
              v-for="item in visibleAiItems"
              :key="item.key"
              type="button"
              class="settings-nav-item"
              :class="{ active: currentTab === item.key }"
              :data-test="`settings-nav-${item.key}`"
              @click="selectTab(item.key)"
            >
              <el-icon class="nav-item-icon"><component :is="item.icon" /></el-icon>
              <span class="flex-1 truncate">{{ item.label }}</span>
              <span v-if="item.badge !== undefined" class="nav-item-badge font-mono">{{ item.badge }}</span>
            </button>
          </div>

          <div
            v-if="visiblePrefItems.length === 0 && visibleEnvItems.length === 0 && visibleAiItems.length === 0"
            class="settings-nav-empty"
          >
            无匹配设置项
          </div>
        </div>

        <div class="settings-nav-foot">
          <span>Esc 关闭</span>
        </div>
      </aside>

      <!-- Right Content Pane -->
      <div class="settings-content-col">
        <header class="settings-content-head">
          <div class="settings-head-text">
            <h2 class="settings-head-title" data-test="settings-modal-title">
              {{ currentHeaderMeta.title }}
            </h2>
            <p class="settings-head-desc">{{ currentHeaderMeta.desc }}</p>
          </div>
          <el-button
            link
            size="small"
            :icon="Close"
            title="关闭设置 (Esc)"
            aria-label="关闭设置"
            data-test="settings-modal-close"
            @click="emit('update:visible', false)"
          />
        </header>

        <!-- Sub-navigation strip for multi-entity sections (Models / Agents) -->
        <div v-if="currentTab === 'models'" class="settings-substrip settings-substrip--pills">
          <div class="settings-substrip-scroll">
            <button
              v-for="srv in modelSubItems"
              :key="srv.key"
              type="button"
              class="settings-service-pill"
              :class="{ active: String(activeModelServiceId) === srv.key }"
              :data-test="`settings-sub-model-${srv.key}`"
              @click="selectSubItem('models', srv.key)"
            >
              <span
                class="status-dot-sm"
                :class="srv.enabled ? '' : 'status-dot-sm--muted'"
              />
              <span class="truncate">{{ srv.label }}</span>
              <span class="pill-count font-mono">({{ srv.count }})</span>
            </button>
          </div>
          <el-button
            size="small"
            :icon="Plus"
            class="shrink-0"
            data-test="settings-sub-add-model"
            @click="openCreateModelService"
          >
            新增服务
          </el-button>
        </div>

        <div v-else-if="currentTab === 'agents'" class="settings-substrip settings-substrip--tabs">
          <button
            v-for="ag in agentSubItems"
            :key="ag.key"
            type="button"
            class="settings-subtab"
            :class="{ active: activeAgentSection === ag.key }"
            :data-test="`settings-sub-agent-${ag.key}`"
            @click="selectSubItem('agents', ag.key)"
          >
            <span
              v-if="ag.key !== 'general'"
              class="status-dot-sm"
              :class="ag.enabled ? '' : 'status-dot-sm--muted'"
            />
            <span>{{ ag.label }}</span>
          </button>
        </div>

        <div class="settings-content-body">
          <AppearanceSettings v-if="currentTab === 'appearance'" :hide-header="true" section="appearance" />
          <AppearanceSettings v-else-if="currentTab === 'writing'" :hide-header="true" section="writing" />
          <ConnectionSettings v-else-if="currentTab === 'connections'" :hide-header="true" />
          <ShortcutSettings v-else-if="currentTab === 'shortcuts'" :hide-header="true" />
          <ModelServiceView
            v-else-if="currentTab === 'models'"
            ref="modelServiceRef"
            :service-id="activeModelServiceId"
            :hide-header="true"
            @service-selected="onModelServiceSelected"
          />
          <AgentSettingsView
            v-else-if="currentTab === 'agents'"
            :section="activeAgentSection"
            :hide-header="true"
          />
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped>
.settings-modal-layout {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  display: flex;
  overflow: hidden;
  background: var(--color-surface);
}

.settings-nav-col {
  width: 204px;
  flex: 0 0 204px;
  background: var(--color-surface-muted);
  border-right: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.settings-nav-brand {
  height: 52px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
}

.settings-nav-brand-title {
  font-size: var(--text-size-13);
  font-weight: 600;
  color: var(--color-text);
}

.settings-search-box {
  padding: 10px 10px 6px;
  flex-shrink: 0;
}

.settings-nav-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.settings-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.settings-group-title {
  font-size: var(--text-size-11);
  font-weight: 600;
  color: var(--color-text-muted);
  padding: 0 8px 4px;
}

.settings-nav-item {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border-radius: var(--radius);
  border: none;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-size-12);
  color: var(--color-text);
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease-out, color 0.12s ease-out;
}

.settings-nav-item:hover {
  background: color-mix(in srgb, var(--color-surface) 75%, transparent);
}

.settings-nav-item.active {
  background: var(--color-surface);
  color: var(--color-primary);
  font-weight: 600;
  box-shadow: inset 2px 0 0 var(--color-accent);
}

.nav-item-icon {
  font-size: var(--text-size-14);
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.settings-nav-item.active .nav-item-icon {
  color: var(--color-primary);
}

.nav-item-badge {
  flex-shrink: 0;
  height: 16px;
  line-height: 14px;
  padding: 0 5px;
  border-radius: var(--radius);
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  font-size: var(--text-size-10);
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.settings-nav-empty {
  padding: 16px 8px;
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  text-align: center;
}

.settings-nav-foot {
  padding: 8px 14px;
  border-top: 1px solid var(--color-border);
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.settings-content-col {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.settings-content-head {
  height: 52px;
  padding: 0 24px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.settings-head-text {
  min-width: 0;
}

.settings-head-title {
  margin: 0;
  font-size: var(--text-size-14);
  font-weight: 600;
  line-height: 1.25;
  color: var(--color-text);
}

.settings-head-desc {
  margin: 2px 0 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.settings-substrip {
  padding: 0 24px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface);
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.settings-substrip--tabs {
  gap: 20px;
  overflow-x: auto;
}

.settings-subtab {
  height: 36px;
  padding: 0 2px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-size-12);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  transition: color 0.12s ease-out, border-color 0.12s ease-out;
}

.settings-subtab:hover {
  color: var(--color-text);
}

.settings-subtab.active {
  color: var(--color-primary);
  font-weight: 600;
  border-bottom-color: var(--color-accent);
}

.settings-substrip--pills {
  padding-top: 8px;
  padding-bottom: 8px;
  justify-content: space-between;
  gap: 10px;
  background: var(--color-bg);
}

.settings-substrip-scroll {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  min-width: 0;
}

.settings-service-pill {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  font-size: var(--text-size-12);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: border-color 0.12s ease-out, background-color 0.12s ease-out, color 0.12s ease-out;
}

.settings-service-pill:hover {
  border-color: var(--color-border-strong);
}

.settings-service-pill.active {
  border-color: var(--color-accent);
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-weight: 600;
}

.pill-count {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-weight: 400;
}

.settings-content-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.settings-content-body > :deep(*) {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
