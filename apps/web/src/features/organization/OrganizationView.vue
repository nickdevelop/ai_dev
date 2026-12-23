<script setup lang="ts">
// OrganizationView: Main container for Organization center.
// Hosts unified .page-header + grouped .org-tabs-bar (AI 提示词、记忆库、AI 助手、AI 员工、AI 团队、消息渠道)
// above the routed organization views.
import { computed, onMounted } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { usePromptsStore } from '../../stores/prompts'
import { useMemoriesStore } from '../../stores/memories'
import { useChatsStore } from '../../stores/chats'
import { useRolesStore } from '../../stores/roles'
import { useGroupsStore } from '../../stores/groups'
import { useBotStore } from '../../stores/bot'

const route = useRoute()
const router = useRouter()

const promptsStore = usePromptsStore()
const memoriesStore = useMemoriesStore()
const chatsStore = useChatsStore()
const rolesStore = useRolesStore()
const groupsStore = useGroupsStore()
const botStore = useBotStore()

onMounted(() => {
  // Best-effort lightweight count warm-up; individual pages still own loading.
  if (promptsStore.prompts.length === 0 && !promptsStore.loading) void promptsStore.loadPrompts()
  if (memoriesStore.memories.length === 0 && !memoriesStore.loading) void memoriesStore.loadMemories()
  if (chatsStore.groups.length === 0 && !chatsStore.groupsLoading) void chatsStore.loadGroups()
  if (rolesStore.roles.length === 0 && !rolesStore.loading) void rolesStore.loadRoles()
  if (groupsStore.groups.length === 0 && !groupsStore.loading) void groupsStore.loadGroups()
  if (botStore.channels.length === 0 && !botStore.loading) void botStore.loadAll()
})

interface OrgTabItem {
  name: string
  path: string
  label: string
  group: 'asset' | 'workforce' | 'channel'
  count: () => number | null
}

const tabs: OrgTabItem[] = [
  {
    name: 'org-prompts',
    path: '/org/prompts',
    label: 'AI 提示词',
    group: 'asset',
    count: () => promptsStore.prompts.length || null,
  },
  {
    name: 'org-memories',
    path: '/org/memories',
    label: '记忆库',
    group: 'asset',
    count: () => memoriesStore.total || memoriesStore.memories.length || null,
  },
  {
    name: 'org-assistants',
    path: '/org/assistants',
    label: 'AI 助手',
    group: 'workforce',
    count: () => chatsStore.groups.length || null,
  },
  {
    name: 'org-employees',
    path: '/org/employees',
    label: 'AI 员工',
    group: 'workforce',
    count: () => rolesStore.roles.length || null,
  },
  {
    name: 'org-teams',
    path: '/org/teams',
    label: 'AI 团队',
    group: 'workforce',
    count: () => groupsStore.groups.length || null,
  },
  {
    name: 'org-channels',
    path: '/org/channels',
    label: '消息渠道',
    group: 'channel',
    count: () => botStore.channels.length || null,
  },
]

const activeTab = computed(() => {
  const matched = tabs.find((t) => route.path.startsWith(t.path))
  return matched ? matched.name : 'org-prompts'
})

function onSelectTab(name: string) {
  const target = tabs.find((t) => t.name === name)
  if (target && !route.path.startsWith(target.path)) {
    void router.push({ name: target.name })
  }
}

function showSeparatorBefore(index: number): boolean {
  if (index === 0) return false
  return tabs[index].group !== tabs[index - 1].group
}
</script>

<template>
  <main class="org-workbench" data-test="org-workbench">
    <header class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">组织与团队</h1>
        </div>
        <p class="page-subtitle">
          统一治理提示词、长期记忆、AI 助手、专职数字员工、多专家团队与外部消息渠道
        </p>
      </div>
    </header>

    <nav class="org-tabs-bar" aria-label="组织与团队子导航" data-test="org-subnav">
      <template v-for="(tab, idx) in tabs" :key="tab.name">
        <span v-if="showSeparatorBefore(idx)" class="org-tab-sep" aria-hidden="true" />
        <button
          type="button"
          class="org-tab-btn"
          :class="{ 'is-active': activeTab === tab.name }"
          :data-test="`org-tab-${tab.name}`"
          @click="onSelectTab(tab.name)"
        >
          <span>{{ tab.label }}</span>
          <span v-if="tab.count() !== null" class="org-tab-count font-mono">
            {{ tab.count() }}
          </span>
        </button>
      </template>
    </nav>

    <div class="org-content-slot">
      <RouterView v-slot="{ Component }">
        <component :is="Component" :hide-header="true" />
      </RouterView>
    </div>
  </main>
</template>

<style scoped>
.org-workbench {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.org-tabs-bar {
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

.org-tab-sep {
  flex: none;
  width: 1px;
  margin: 10px 8px;
  background: var(--color-border-strong);
}

.org-tab-btn {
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

.org-tab-btn:hover {
  color: var(--color-text);
}

.org-tab-btn.is-active {
  color: var(--color-text);
  font-weight: 600;
}

.org-tab-btn.is-active::after {
  content: '';
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 0;
  height: 2px;
  background: var(--color-accent);
}

.org-tab-count {
  padding: 0 4px;
  height: 16px;
  line-height: 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  color: var(--color-text-muted);
  font-size: var(--text-size-10);
}

.org-content-slot {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
</style>
