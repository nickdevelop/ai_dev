import { createRouter, createWebHistory } from 'vue-router'
import { setOnUnauthorized } from './api/client'
import { useAuthStore } from './stores/auth'
import AppShell from './features/workspace/AppShell.vue'
import EmptyWorkspace from './features/workspace/EmptyWorkspace.vue'
import LoginView from './views/LoginView.vue'
import NewSessionPanel from './features/chat/composer/NewSessionPanel.vue'
import SessionChatPanel from './features/chat/SessionChatPanel.vue'
import ChatPanel from './features/chat/pure/ChatPanel.vue'
import McpSettingsView from './features/mcp/McpSettingsView.vue'
import McpView from './features/mcp/McpView.vue'
import OrganizationView from './features/organization/OrganizationView.vue'
import AssistantListView from './features/organization/assistants/AssistantListView.vue'
import OrgPromptsView from './features/prompts/OrgPromptsView.vue'
import StandaloneQuickAssistantView from './features/chat/quick/StandaloneQuickAssistantView.vue'

export function createAppRouter() {
  const router = createRouter({
    history: createWebHistory(),
    routes: [
      {
        path: '/',
        component: AppShell,
        meta: { requiresAuth: true },
        children: [
          { path: '', name: 'home', component: EmptyWorkspace },
          { path: 'projects/:projectId', redirect: { name: 'home' } },
          { path: 'projects/management', name: 'projects-management', component: EmptyWorkspace },
          { path: 'projects/:projectId/settings', name: 'project-settings', component: EmptyWorkspace },
          {
            path: 'chat',
            name: 'chat',
            component: ChatPanel,
            meta: { chat: true, fullHeight: true },
          },
          {
            path: 'chat/:chatId',
            name: 'chat-detail',
            component: ChatPanel,
            meta: { chat: true, fullHeight: true },
            props: (route) => ({ chatId: Number(route.params.chatId) }),
          },
          {
            path: 'org',
            component: OrganizationView,
            meta: { org: true, fullHeight: true },
            children: [
              { path: '', name: 'org', redirect: { name: 'org-prompts' } },
              {
                path: 'prompts',
                name: 'org-prompts',
                component: OrgPromptsView,
                meta: { org: true, prompts: true, fullHeight: true },
              },
              {
                path: 'assistants',
                name: 'org-assistants',
                component: AssistantListView,
                meta: { org: true, assistants: true, fullHeight: true },
              },
            ],
          },
          { path: 'prompts', name: 'prompts', redirect: { name: 'org-prompts' } },
          { path: 'prompts/:promptId', redirect: { name: 'org-prompts' } },
          { path: 'assistants', name: 'assistants', redirect: { name: 'org-assistants' } },
          {
            path: 'models',
            component: EmptyWorkspace,
            meta: { models: true, fullHeight: true },
            children: [
              { path: '', name: 'models', component: EmptyWorkspace },
              { path: ':serviceId', name: 'models-service', component: EmptyWorkspace },
            ],
          },
          {
            path: 'mcp',
            component: McpView,
            meta: { mcp: true, fullHeight: true },
            children: [
              { path: '', name: 'mcp', redirect: { name: 'mcp-gateway' } },
              { path: 'gateway', name: 'mcp-gateway', component: McpSettingsView, props: { section: 'gateway' } },
              { path: 'services', name: 'mcp-services', component: McpSettingsView, props: { section: 'services' } },
              { path: 'tools', name: 'mcp-tools', component: McpSettingsView, props: { section: 'tools' } },
              { path: 'agent-sync', name: 'mcp-agent-sync', component: McpSettingsView, props: { section: 'agent-sync' } },
              { path: 'skills', name: 'mcp-skills', component: McpSettingsView, props: { section: 'skills' } },
              { path: 'builtin', name: 'mcp-builtin', component: McpSettingsView, props: { section: 'builtin' } },
              { path: 'external', name: 'mcp-external', component: McpSettingsView, props: { section: 'external' } },
            ],
          },
          {
            path: 'agents',
            component: EmptyWorkspace,
            meta: { agents: true },
            children: [
              { path: '', name: 'agents', redirect: { name: 'agents-section', params: { section: 'general' } } },
              { path: ':section', name: 'agents-section', component: EmptyWorkspace },
            ],
          },
          {
            path: 'settings',
            component: EmptyWorkspace,
            meta: { settings: true },
            children: [
              { path: '', redirect: { name: 'settings-appearance' } },
              { path: 'appearance', name: 'settings-appearance', component: EmptyWorkspace },
              { path: 'prompts', name: 'settings-prompts', redirect: { name: 'org-prompts' } },
              { path: 'models', name: 'settings-models', redirect: { name: 'models' } },
              { path: 'agents', redirect: { name: 'agents' } },
              { path: 'connections', name: 'settings-connections', component: EmptyWorkspace },
              { path: 'shortcuts', name: 'settings-shortcuts', component: EmptyWorkspace },
            ],
          },
          {
            path: 'projects/:projectId/sessions/new',
            name: 'session-new',
            component: NewSessionPanel,
            props: (route) => ({ projectId: Number(route.params.projectId) }),
          },
          {
            path: 'sessions/new',
            name: 'session-new-global',
            component: NewSessionPanel,
          },
          {
            path: 'projects/:projectId/sessions/:sessionId',
            name: 'session',
            component: SessionChatPanel,
            meta: { fullHeight: true },
            props: (route) => ({
              projectId: Number(route.params.projectId),
              sessionId: String(route.params.sessionId),
            }),
          },
        ],
      },
      {
        path: '/standalone/assistant',
        name: 'standalone-assistant',
        component: StandaloneQuickAssistantView,
        meta: { requiresAuth: true, standalone: true },
      },
      {
        path: '/login',
        name: 'login',
        component: LoginView,
      },
      {
        path: '/:pathMatch(.*)*',
        redirect: { name: 'home' },
      },
    ],
  })

  setOnUnauthorized(() => {
    useAuthStore().reset()
    void router.push({ name: 'login' })
  })

  router.beforeEach(async (to) => {
    if (to.meta.requiresAuth !== true) return
    const auth = useAuthStore()
    await auth.ensureSession()
    if (!auth.isAuthenticated) {
      return { name: 'login' }
    }
  })

  return router
}
