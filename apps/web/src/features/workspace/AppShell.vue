<script setup lang="ts">
// Minimal 3-column workbench shell (v4):
//   Col 1: UnifiedLeftNav (248px, collapsible, primary entries + cross-project recent + single-expand projects + footer)
//   Col 2: CenterStage (RouterView for sessions, new-session, tasks, knowledge, org, mcp, empty)
//   Col 3: WorkspaceDockPanel (only on session / new-session routes, includes FileSidebar(full) + file/diff viewers)
//   Modal: SettingsModal (mounts /settings/*, /models/*, /agents/* without replacing the workbench)
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import { useAgentsStore } from '../../stores/agents'
import { useAuthStore } from '../../stores/auth'
import { useProjectsStore } from '../../stores/projects'
import { useSessionsStore } from '../../stores/sessions'
import { useOpenTabsStore, setOpenTabsTrimGuard, type OpenTab } from '../../stores/openTabs'
import { useSettingsStore } from '../../stores/settings'
import { useDraftsStore } from '../../stores/drafts'
import { useInteractionsStore } from '../../stores/interactions'
import { useWorkspaceDockStore } from '../../stores/workspaceDock'
import { useFileTreeStateStore } from '../../stores/fileTreeState'
import { isDesktopApp, isStandaloneWindow } from '../../shared/desktop'
import UnifiedLeftNav from './UnifiedLeftNav.vue'
import WorkspaceDockPanel from './WorkspaceDockPanel.vue'
import ProjectsManagementDialog from '../projects/ProjectsManagementDialog.vue'
import ProjectSettingsDialog from '../projects/ProjectSettingsDialog.vue'
import SettingsModal from '../settings/SettingsModal.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const projects = useProjectsStore()
const agents = useAgentsStore()
const sessions = useSessionsStore()
const openTabs = useOpenTabsStore()
const fileTreeState = useFileTreeStateStore()
const settings = useSettingsStore()
const drafts = useDraftsStore()
const interactions = useInteractionsStore()
const workspaceDock = useWorkspaceDockStore()

// Protect tabs whose session is mid-turn or waiting on user interactions from
// automatic capacity trimming so the headless SSE pool keeps live status accurate.
setOpenTabsTrimGuard((tab) => {
  if (tab.kind !== 'session') return false
  if (sessions.sessionTurns[tab.sessionId] === 'running') return true
  const permCount = interactions.permissions[tab.sessionId]?.length ?? 0
  const formCount = interactions.forms[tab.sessionId]?.length ?? 0
  return permCount + formCount > 0
})

const ready = ref(false)
const projectsManagementOpen = ref(false)
const projectSettingsOpen = ref(false)
const targetProjectSettingsId = ref<number | null>(null)

// Settings modal state & route synchronization
const settingsModalOpen = ref(false)
const settingsModalTab = ref('appearance')
const settingsModalSubKey = ref('')
const lastWorkbenchPath = ref('/')

// Left column width & collapse persistence (default 248px, range 200-320px)
const SIDEBAR_STORAGE_KEY = 'dev-platform-sidebar-v1'
const SIDEBAR_WIDTH_STORAGE_KEY = 'dev-platform-sidebar-width-v4'
const DEFAULT_SIDEBAR_WIDTH = 248
const MIN_SIDEBAR_WIDTH = 200
const MAX_SIDEBAR_WIDTH = 320

const sidebarWidth = ref(DEFAULT_SIDEBAR_WIDTH)
try {
  const savedWidth = parseInt(localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY) || '', 10)
  if (!isNaN(savedWidth)) {
    sidebarWidth.value = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, savedWidth))
  }
} catch {
  sidebarWidth.value = DEFAULT_SIDEBAR_WIDTH
}

const isSidebarResizing = ref(false)
let sidebarDragStartX = 0
let sidebarDragStartWidth = DEFAULT_SIDEBAR_WIDTH

function persistSidebarWidth(width: number) {
  try {
    localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width))
  } catch {
    // Persistence is best-effort only.
  }
}

function onSidebarResizerMouseDown(e: MouseEvent) {
  if (e.button !== 0) return
  e.preventDefault()
  isSidebarResizing.value = true
  sidebarDragStartX = e.clientX
  sidebarDragStartWidth = sidebarWidth.value
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'

  const onMouseMove = (ev: MouseEvent) => {
    if (!isSidebarResizing.value) return
    const delta = ev.clientX - sidebarDragStartX
    const rightUsed = showWorkspaceDock.value ? workspaceDock.previewWidth : 0
    const maxAllowed = Math.max(
      MIN_SIDEBAR_WIDTH,
      Math.min(MAX_SIDEBAR_WIDTH, window.innerWidth - rightUsed - 360),
    )
    sidebarWidth.value = Math.round(
      Math.min(maxAllowed, Math.max(MIN_SIDEBAR_WIDTH, sidebarDragStartWidth + delta)),
    )
  }

  const onMouseUp = () => {
    if (!isSidebarResizing.value) return
    isSidebarResizing.value = false
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    window.removeEventListener('mousemove', onMouseMove)
    window.removeEventListener('mouseup', onMouseUp)
    persistSidebarWidth(sidebarWidth.value)
  }

  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onMouseUp)
}

function resetSidebarWidth() {
  sidebarWidth.value = DEFAULT_SIDEBAR_WIDTH
  persistSidebarWidth(DEFAULT_SIDEBAR_WIDTH)
}

const sidebarCollapsed = ref(false)
try {
  sidebarCollapsed.value = localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'collapsed'
} catch {
  sidebarCollapsed.value = false
}

function setSidebarCollapsed(collapsed: boolean) {
  sidebarCollapsed.value = collapsed
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? 'collapsed' : 'expanded')
  } catch {
    // Persistence is best-effort only.
  }
}

function toggleSidebar() {
  setSidebarCollapsed(!sidebarCollapsed.value)
}

// Route state helpers
const projectId = computed<number | null>(() =>
  route.params.projectId === undefined ? null : Number(route.params.projectId),
)
const sessionId = computed<string | null>(() =>
  route.params.sessionId === undefined ? null : String(route.params.sessionId),
)
const projectsManagementRoute = computed(() => route.name === 'projects-management')
const projectSettingsRoute = computed(() => route.name === 'project-settings')
const newSessionRoute = computed(
  () => route.name === 'session-new' || route.name === 'session-new-global',
)
const sessionRoute = computed(() => route.name === 'session')

const settingsModalRoute = computed(
  () =>
    route.meta.settings === true ||
    route.meta.models === true ||
    route.meta.agents === true ||
    route.path.startsWith('/settings') ||
    route.path.startsWith('/models') ||
    route.path.startsWith('/agents'),
)

const isWorkspaceDockRoute = computed(
  () => sessionRoute.value || newSessionRoute.value,
)

const showWorkspaceDock = computed(
  () => isWorkspaceDockRoute.value && !workspaceDock.previewCollapsed,
)

const rightDockStyle = computed(() => {
  if (!showWorkspaceDock.value) return undefined
  if (workspaceDock.maximized) {
    return {
      left: sidebarCollapsed.value ? '0px' : `${sidebarWidth.value}px`,
    }
  }
  return {
    width: `${workspaceDock.previewWidth}px`,
    flex: `0 0 ${workspaceDock.previewWidth}px`,
  }
})

const missingProject = computed(
  () =>
    ready.value &&
    projectId.value !== null &&
    !sessionRoute.value &&
    !projects.byId(projectId.value),
)
const routeViewKey = computed(() => {
  if (route.meta.chat === true) return 'chat-workbench'
  if (route.meta.org === true) return 'org-workbench'
  if (route.meta.mcp === true) return 'mcp-workbench'
  if (route.meta.knowledge === true) return 'knowledge-workbench'
  if (route.meta.tasks === true) return 'tasks-workbench'
  if (route.name === 'session-new' || route.name === 'session-new-global') {
    // 新建会话表单使用单一全局缓存，项目切换不应产生多个 KeepAlive 实例。
    return 'new-session'
  }
  return route.fullPath
})

const fullHeightPane = computed(() => route.meta.fullHeight === true)

function onAddCodeCommentFromDock(card: any) {
  if (sessionId.value) {
    const existing = drafts.getSessionDraft(sessionId.value)
    const cards = existing.commentCards ? [...existing.commentCards, card] : [card]
    drafts.setSessionDraft(sessionId.value, { commentCards: cards })
  } else if (newSessionRoute.value) {
    const existing = drafts.getNewSessionDraft(null)
    const cards = existing.commentCards ? [...existing.commentCards, card] : [card]
    drafts.setNewSessionDraft({ commentCards: cards }, null)
  }
}

// Global shell keyboard shortcuts
function onAppShellKeydown(e: KeyboardEvent) {
  // Alt+1: Toggle left navigation column
  if (e.altKey && (e.key === '1' || e.code === 'Digit1')) {
    e.preventDefault()
    e.stopPropagation()
    toggleSidebar()
    return
  }

  // Alt+2: Toggle right workspace dock
  if (e.altKey && (e.key === '2' || e.code === 'Digit2')) {
    if (!isWorkspaceDockRoute.value) return
    e.preventDefault()
    e.stopPropagation()
    workspaceDock.setPreviewCollapsed(!workspaceDock.previewCollapsed)
    return
  }

  // Ctrl+N / Cmd+N: Open new session page in workspace mode
  if (
    !e.isComposing &&
    !e.repeat &&
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    !e.shiftKey &&
    (e.code === 'KeyN' || e.key.toLowerCase() === 'n')
  ) {
    e.preventDefault()
    e.stopPropagation()
    openNewSession(projectId.value ?? undefined)
  }
}

// Desktop activity reporting
let desktopActivityTimer: ReturnType<typeof setTimeout> | null = null
let removeDesktopNavigateListener: (() => void) | null = null

function computeDesktopActivity() {
  const runningSessions = sessions.runningSessionIds.length
  const pendingPermissions = Object.values(interactions.permissions).reduce(
    (sum, list) => sum + list.length,
    0,
  )
  const pendingForms = Object.values(interactions.forms).reduce(
    (sum, list) => sum + list.length,
    0,
  )
  return {
    runningSessions,
    pendingInteractions: pendingPermissions + pendingForms,
  }
}

function scheduleDesktopActivityReport() {
  if (!(isDesktopApp || (typeof window !== 'undefined' && Boolean(window.desktopAPI))) || isStandaloneWindow()) {
    return
  }
  if (desktopActivityTimer) {
    clearTimeout(desktopActivityTimer)
  }
  desktopActivityTimer = setTimeout(() => {
    desktopActivityTimer = null
    window.desktopAPI?.reportActivity?.(computeDesktopActivity())
  }, 300)
}

watch(computeDesktopActivity, () => {
  scheduleDesktopActivityReport()
})

onMounted(async () => {
  window.addEventListener('keydown', onAppShellKeydown, true)
  if ((isDesktopApp || (typeof window !== 'undefined' && Boolean(window.desktopAPI))) && !isStandaloneWindow()) {
    window.desktopAPI?.reportActivity?.(computeDesktopActivity())
    if (window.desktopAPI?.onNavigate) {
      removeDesktopNavigateListener = window.desktopAPI.onNavigate((routePath) => {
        if (routePath) {
          void router.push(routePath)
        }
      })
    }
  }
  void agents.loadBackends()
  await projects.load()
  ready.value = true
  void settings.loadAppearance()
  void settings.loadQuickAssistant()
  void settings.loadPromptPolish()
  syncRouteState()

  // Warm up sessions for headless openTabs pool restored from storage
  const openProjectIds = new Set(
    openTabs.tabs
      .filter((tab): tab is OpenTab & { kind: 'session' } => tab.kind === 'session')
      .map((tab) => tab.projectId),
  )
  for (const pId of openProjectIds) {
    if (!sessions.sessionsByProject[pId]) {
      void sessions.refreshSessions(pId)
    }
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', onAppShellKeydown, true)
  if (desktopActivityTimer) {
    clearTimeout(desktopActivityTimer)
    desktopActivityTimer = null
  }
  if (removeDesktopNavigateListener) {
    removeDesktopNavigateListener()
    removeDesktopNavigateListener = null
  }
})

function syncWorkspaceScope() {
  if (!isWorkspaceDockRoute.value) return
  if (sessionId.value && projectId.value !== null) {
    const known = sessions.sessionById(sessionId.value)
    workspaceDock.setSessionScope(projectId.value, known?.worktreeId ?? 0, sessionId.value)
  } else if (newSessionRoute.value) {
    const scoped = drafts.getNewSessionDraft(null)
    const scopeProjectId = projectId.value ?? scoped.projectId ?? null
    if (scopeProjectId !== null) {
      workspaceDock.setSessionScope(scopeProjectId, scoped.worktreeId ?? 0)
    }
  }
}

function resolveSettingsModalFromRoute() {
  if (route.path.startsWith('/models')) {
    settingsModalTab.value = 'models'
    settingsModalSubKey.value = route.params.serviceId ? String(route.params.serviceId) : ''
    settingsModalOpen.value = true
    return
  }
  if (route.path.startsWith('/agents')) {
    settingsModalTab.value = 'agents'
    settingsModalSubKey.value = route.params.section ? String(route.params.section) : 'general'
    settingsModalOpen.value = true
    return
  }
  if (route.path.startsWith('/settings')) {
    const seg = route.path.split('/')[2] || 'appearance'
    settingsModalTab.value = seg
    settingsModalSubKey.value = ''
    settingsModalOpen.value = true
  }
}

function syncRouteState() {
  if (settingsModalRoute.value) {
    resolveSettingsModalFromRoute()
    return
  }

  lastWorkbenchPath.value = route.fullPath || '/'

  if (projectsManagementRoute.value) {
    projectsManagementOpen.value = true
    void router.replace({ name: 'home' })
    return
  }
  if (projectSettingsRoute.value && projectId.value !== null) {
    openProjectSettings(projectId.value)
    void router.replace({ name: 'home' })
    return
  }

  if (isWorkspaceDockRoute.value) {
    syncWorkspaceScope()
    if (newSessionRoute.value) {
      openTabs.openNewSession()
      return
    }
    if (projectId.value !== null && sessionId.value !== null) {
      const known = sessions.sessionById(sessionId.value)
      openTabs.openTab(projectId.value, sessionId.value, known?.title ?? '', known?.backend ?? '')
    }
  }
}

watch(() => route.fullPath, syncRouteState)

// Keep headless fileTreeState scoped to active openTabs pool
watch(
  () => openTabs.tabs.flatMap((tab) => (tab.kind === 'session' ? [tab.sessionId] : [])).join(','),
  (key) => fileTreeState.retainOnly(key === '' ? [] : key.split(',')),
  { immediate: true },
)

// Keep openTabs pool metadata synced with session store titles and backends
watch(
  () => sessions.sessions.map((entry) => `${entry.id}:${entry.title ?? ''}:${entry.backend}`).join(','),
  () => {
    for (const entry of sessions.sessions) {
      if (entry.title) openTabs.updateTitle(entry.id, entry.title)
      openTabs.setSessionBackend(entry.id, entry.backend)
    }
    if (isWorkspaceDockRoute.value) {
      syncWorkspaceScope()
    }
  },
)

// Automatically unsubscribe from SSE streams when a session leaves the openTabs pool
watch(
  () =>
    openTabs.tabs
      .filter((t): t is Extract<OpenTab, { kind: 'session' }> => t.kind === 'session')
      .map((t) => t.sessionId),
  (currentIds, oldIds) => {
    if (!oldIds) return
    const currentSet = new Set(currentIds)
    for (const oldId of oldIds) {
      if (!currentSet.has(oldId)) {
        sessions.unsubscribe(oldId)
        sessions.evictInactiveSession(oldId)
      }
    }
  },
)

// Refresh cross-project recent list whenever session index changes or a running turn settles
watch(
  () => `${sessions.revision}:${sessions.runningSessionIds.join(',')}`,
  () => {
    if (ready.value) {
      void sessions.refreshRecentSessions({ limit: 20, includeRunning: true })
    }
  },
)

function onSettingsModalVisibilityChange(visible: boolean) {
  settingsModalOpen.value = visible
  if (!visible && settingsModalRoute.value) {
    const fallback = lastWorkbenchPath.value && !lastWorkbenchPath.value.startsWith('/settings')
      ? lastWorkbenchPath.value
      : '/'
    void router.push(fallback)
  }
}

function openSettingsModal(tab = 'appearance') {
  settingsModalTab.value = tab
  settingsModalSubKey.value = ''
  settingsModalOpen.value = true
}

function openProjectSettings(id: number) {
  targetProjectSettingsId.value = id
  projectSettingsOpen.value = true
}

function openSession(id: number, sid: string) {
  const sess = sessions.sessionById(sid)
  workspaceDock.setSessionScope(id, sess?.worktreeId ?? 0, sid)
  void router.push({ name: 'session', params: { projectId: String(id), sessionId: sid } })
}

function onDeleteSession(_id: number, sid: string) {
  const tab = openTabs.tabs.find((t) => t.kind === 'session' && t.sessionId === sid)
  if (tab) {
    sessions.unsubscribe(sid)
    sessions.evictInactiveSession(sid)
    openTabs.closeTabByKey(sid)
  }
  if (sessionId.value === sid) {
    void router.push({ name: 'home' })
  }
}

function onCreated(sid: string, targetProjectId?: number) {
  const pId = targetProjectId ?? projectId.value
  if (pId === null || pId === undefined) return
  const known = sessions.sessionById(sid)
  workspaceDock.setSessionScope(pId, known?.worktreeId ?? 0, sid)
  openTabs.promoteNewSession(pId, sid, known?.title ?? '', known?.backend ?? '')
  void router.push({ name: 'session', params: { projectId: String(pId), sessionId: sid } })
}

function pushNewSessionRoute(projectId: number | null) {
  if (projectId !== null) {
    void router.push({ name: 'session-new', params: { projectId: String(projectId) } })
  } else {
    void router.push({ name: 'session-new-global' })
  }
}

// 常规入口：仅在新建会话尚未选择项目时，用当前项目作为默认值；
// 已选过项目则保留原有选择。
function openNewSession(id?: number) {
  const draft = drafts.getNewSessionDraft(null)
  const hasSelectedProject = draft.projectId !== null && draft.projectId !== undefined
  const targetProjectId = hasSelectedProject
    ? Number(draft.projectId)
    : id !== undefined && id !== null
      ? Number(id)
      : null
  if (!hasSelectedProject && targetProjectId !== null) {
    drafts.setNewSessionDraft({ projectId: targetProjectId }, null)
  }
  if (targetProjectId !== null) {
    workspaceDock.setSessionScope(targetProjectId, draft.worktreeId ?? 0)
  }
  pushNewSessionRoute(targetProjectId)
}

// 项目行后的「新建会话」按钮：显式将新建会话的项目改为该按钮对应的项目。
function openNewSessionForProject(projectId: number) {
  const draft = drafts.getNewSessionDraft(null)
  const patch: Partial<{ projectId: number | null; worktreeId: number }> = {
    projectId: Number(projectId),
  }
  if (Number(draft.projectId) !== Number(projectId)) {
    patch.worktreeId = 0
  }
  drafts.setNewSessionDraft(patch, null)
  workspaceDock.setSessionScope(Number(projectId), patch.worktreeId ?? draft.worktreeId ?? 0)
  pushNewSessionRoute(Number(projectId))
}

async function logout() {
  try {
    await auth.logout()
  } catch {
    // Logout failures are never fatal for the UI; state is reset either way.
  }
  await router.push({ name: 'login' })
}
</script>

<template>
  <div
    class="app-shell-v4"
    :class="{ 'is-sidebar-resizing': isSidebarResizing }"
    data-test="app-shell"
  >
    <!-- Column 1: Unified Left Navigation -->
    <UnifiedLeftNav
      v-if="!sidebarCollapsed"
      :active-project-id="projectId"
      :active-session-id="sessionId"
      :width="sidebarWidth"
      :is-resizing="isSidebarResizing"
      @collapse="setSidebarCollapsed(true)"
      @open-settings="openSettingsModal"
      @open-projects-management="projectsManagementOpen = true"
      @open-project-settings="openProjectSettings"
      @select-session="openSession"
      @new-session="openNewSession"
      @new-session-for-project="openNewSessionForProject"
      @delete-session="onDeleteSession"
      @logout="logout"
      @resize-start="onSidebarResizerMouseDown"
      @resize-reset="resetSidebarWidth"
    />

    <!-- Floating restore button in top-left corner when left navigation is hidden -->
    <button
      v-else
      type="button"
      class="left-restore-fab"
      data-test="restore-left-nav-btn"
      title="展开左侧导航栏 (Alt+1)"
      aria-label="展开左侧导航栏"
      @click="setSidebarCollapsed(false)"
    >
      <svg class="restore-icon" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <line x1="9" y1="4" x2="9" y2="20" />
      </svg>
    </button>

    <!-- Column 2: Center Main Stage -->
    <main class="center-stage" :class="{ 'pane-full': fullHeightPane }">
      <p v-if="projects.error" class="page-error" role="alert">{{ projects.error }}</p>
      <p v-else-if="projectId !== null && !ready" class="loading">加载中…</p>
      <div v-else-if="missingProject" class="missing">
        <p>项目不存在或已移除。</p>
        <RouterLink :to="{ name: 'home' }">返回</RouterLink>
      </div>
      <RouterView v-else v-slot="{ Component }">
        <KeepAlive :max="10">
          <component
            :is="Component"
            v-if="Component"
            :key="routeViewKey"
            :hide-side-rail="true"
            @created="onCreated"
          />
        </KeepAlive>
      </RouterView>
    </main>

    <!-- Column 3: Right Workspace Dock Panel (only on session / new-session) -->
    <div
      v-if="showWorkspaceDock"
      class="workbench-right-dock"
      :class="{ 'is-maximized': workspaceDock.maximized }"
      :style="rightDockStyle"
      data-test="workbench-right-dock"
    >
      <WorkspaceDockPanel @add-comment="onAddCodeCommentFromDock" />
    </div>

    <ProjectsManagementDialog
      v-model:visible="projectsManagementOpen"
      @open-settings="openProjectSettings"
    />

    <ProjectSettingsDialog
      v-model:visible="projectSettingsOpen"
      :project-id="targetProjectSettingsId"
    />

    <SettingsModal
      :visible="settingsModalOpen"
      v-model:active-tab="settingsModalTab"
      v-model:active-sub-key="settingsModalSubKey"
      @update:visible="onSettingsModalVisibilityChange"
    />
  </div>
</template>

<style scoped>
.app-shell-v4 {
  display: flex;
  height: 100%;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  position: relative;
  background: var(--color-bg);
  color: var(--color-text);
  font-family: var(--font-family);
}

.left-restore-fab {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 40;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
  cursor: pointer;
  transition: background-color 0.12s ease-out, border-color 0.12s ease-out, color 0.12s ease-out;
}

.left-restore-fab:hover {
  background: var(--color-primary-soft);
  border-color: var(--color-accent);
  color: var(--color-accent);
}

.restore-icon {
  width: 16px;
  height: 16px;
  stroke: currentColor;
  stroke-width: 1.9;
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.center-stage {
  flex: 1 1 0;
  min-width: 360px;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: auto;
  background: var(--color-surface);
}

.center-stage.pane-full {
  overflow: hidden;
}

.workbench-right-dock {
  display: flex;
  align-items: stretch;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.workbench-right-dock.is-maximized {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: auto !important;
  flex: none !important;
  z-index: 30;
}

.page-error {
  padding: 16px 24px;
  color: var(--color-danger);
}

.loading {
  padding: 16px 24px;
  color: var(--color-text-muted);
}

.missing {
  padding: 16px 24px;
  color: var(--color-text-muted);
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
}
</style>
