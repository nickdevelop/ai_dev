<script setup lang="ts">
// OrganizationView: Main container for Organization center.
// Hosts unified .page-header + .org-tabs-bar (AI 提示词 & AI 助手) above the routed views.
import { computed, onMounted } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { usePromptsStore } from '../../stores/prompts'
import { useChatsStore } from '../../stores/chats'

const route = useRoute()
const router = useRouter()

const promptsStore = usePromptsStore()
const chatsStore = useChatsStore()

onMounted(() => {
  // Best-effort lightweight count warm-up; individual pages still own loading.
  if (promptsStore.prompts.length === 0 && !promptsStore.loading) void promptsStore.loadPrompts()
  if (chatsStore.groups.length === 0 && !chatsStore.groupsLoading) void chatsStore.loadGroups()
})

interface OrgTabItem {
  name: string
  path: string
  label: string
  group: 'asset' | 'workforce'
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
    name: 'org-assistants',
    path: '/org/assistants',
    label: 'AI 助手',
    group: 'workforce',
    count: () => chatsStore.groups.length || null,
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
          统一治理 AI 提示词与 AI 助手配置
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
