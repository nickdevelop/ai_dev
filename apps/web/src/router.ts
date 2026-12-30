import { createRouter, createWebHistory } from 'vue-router'
import { describeApiError, setOnUnauthorized } from './api/client'
import { useAuthStore } from './stores/auth'
import AppShell from './features/workspace/AppShell.vue'
import EmptyWorkspace from './features/workspace/EmptyWorkspace.vue'
import LoginView from './views/LoginView.vue'
import ConnectionErrorView from './views/ConnectionErrorView.vue'
import NewSessionPanel from './features/chat/composer/NewSessionPanel.vue'
import SessionChatPanel from './features/chat/SessionChatPanel.vue'
import ChatPanel from './features/chat/pure/ChatPanel.vue'
import McpSettingsView from './features/mcp/McpSettingsView.vue'
import McpView from './features/mcp/McpView.vue'
import OrganizationView from './features/organization/OrganizationView.vue'
import AssistantListView from './features/organization/assistants/AssistantListView.vue'
import EmployeeListView from './features/organization/employees/EmployeeListView.vue'
import TeamListView from './features/organization/teams/TeamListView.vue'
import ChannelListView from './features/organization/channels/ChannelListView.vue'
import MemoryListView from './features/organization/memories/MemoryListView.vue'
import OrgPromptsView from './features/prompts/OrgPromptsView.vue'
import TasksView from './features/tasks/TasksView.vue'
import KnowledgeView from './features/knowledge/KnowledgeView.vue'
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
                path: 'memories',
                name: 'org-memories',
                component: MemoryListView,
                meta: { org: true, memories: true, fullHeight: true },
              },
              {
                path: 'memories/new',
                redirect: { name: 'org-memories', query: { action: 'new' } },
              },
              {
                path: 'memories/:memoryId',
                redirect: (route) => ({ name: 'org-memories', query: { edit: route.params.memoryId } }),
              },
              {
                path: 'assistants',
                name: 'org-assistants',
                component: AssistantListView,
                meta: { org: true, assistants: true, fullHeight: true },
              },
              {
                path: 'assistants/new',
                redirect: { name: 'org-assistants', query: { action: 'new' } },
              },
              {
                path: 'assistants/:assistantId',
                redirect: (route) => ({ name: 'org-assistants', query: { edit: route.params.assistantId } }),
              },
              {
                path: 'employees',
                name: 'org-employees',
                component: EmployeeListView,
                meta: { org: true, employees: true, fullHeight: true },
              },
              {
                path: 'employees/new',
                redirect: { name: 'org-employees', query: { action: 'new' } },
              },
              {
                path: 'employees/:employeeId',
                redirect: (route) => ({ name: 'org-employees', query: { edit: route.params.employeeId } }),
              },
              {
                path: 'teams',
                name: 'org-teams',
                component: TeamListView,
                meta: { org: true, teams: true, fullHeight: true },
              },
              {
                path: 'teams/new',
                redirect: { name: 'org-teams', query: { action: 'new' } },
              },
              {
                path: 'teams/:teamId',
                redirect: (route) => ({ name: 'org-teams', query: { edit: route.params.teamId } }),
              },
              {
                path: 'channels',
                name: 'org-channels',
                component: ChannelListView,
                meta: { org: true, channels: true, fullHeight: true },
              },
              {
                path: 'channels/new',
                redirect: { name: 'org-channels', query: { action: 'new' } },
              },
              {
                path: 'channels/:channelId',
                redirect: (route) => ({ name: 'org-channels', query: { edit: route.params.channelId } }),
              },
            ],
          },
          { path: 'prompts', name: 'prompts', redirect: { name: 'org-prompts' } },
          { path: 'prompts/:promptId', redirect: { name: 'org-prompts' } },
          { path: 'assistants', name: 'assistants', redirect: { name: 'org-assistants' } },
          { path: 'groups', redirect: { name: 'org-teams' } },
          { path: 'groups/new', redirect: { name: 'org-teams', query: { action: 'new' } } },
          {
            path: 'groups/:groupId',
            redirect: (route) => ({ name: 'org-teams', query: { edit: route.params.groupId } }),
          },
          {
            path: 'tasks',
            name: 'tasks',
            component: TasksView,
            meta: { tasks: true, fullHeight: true },
          },
          {
            path: 'tasks/new',
            name: 'task-new',
            component: TasksView,
            meta: { tasks: true, fullHeight: true },
          },
          {
            path: 'tasks/:taskId/edit',
            name: 'task-edit',
            component: TasksView,
            meta: { tasks: true, fullHeight: true },
          },
          {
            path: 'tasks/:taskId',
            name: 'task-detail',
            component: TasksView,
            meta: { tasks: true, fullHeight: true },
          },
          {
            path: 'knowledge',
            name: 'knowledge',
            component: KnowledgeView,
            meta: { knowledge: true, fullHeight: true },
          },
          {
            path: 'knowledge/:kbSlug',
            name: 'knowledge-base',
            component: KnowledgeView,
            meta: { knowledge: true, fullHeight: true },
          },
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
              { path: 'skills/:skillId', name: 'mcp-skill-detail', component: McpSettingsView, props: { section: 'skills' } },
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
              { path: 'roles', redirect: { name: 'org-employees' } },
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
        path: '/connection-error',
        name: 'connection-error',
        component: ConnectionErrorView,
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
    try {
      await auth.ensureSession()
    } catch (error) {
      auth.setSessionError(describeApiError(error, '无法连接到后端服务，请检查网络或服务状态。'))
      return {
        name: 'connection-error',
        query: to.fullPath && to.fullPath !== '/' ? { redirect: to.fullPath } : undefined,
      }
    }
    if (!auth.isAuthenticated) {
      return { name: 'login' }
    }
  })

  return router
}
