import { defineStore } from 'pinia'
import { describeApiError, UnauthorizedError } from '../api/client'
import {
  fetchMcpOverview,
  updateMcpGatewaySettings,
  revealMcpGatewayToken,
  rotateMcpGatewayToken,
  syncMcpAgent,
  unsyncMcpAgent,
  createMcpServer,
  updateMcpServer,
  testMcpServer,
  reconnectMcpServer,
  deleteMcpServer,
  updateBuiltinMcpEnabled,
  updateMcpToolConfig,
  fetchMcpTags,
  createMcpTag,
  updateMcpTag,
  deleteMcpTag,
  listEmployeeMcpTools,
  createEmployeeMcpTool,
  updateEmployeeMcpTool,
  deleteEmployeeMcpTool,
  type McpOverview,
  type McpServer,
  type McpServerInput,
  type McpToolConfigInput,
  type McpAgentSyncItem,
  type McpTestResult,
  type McpTagItem,
  type McpTagInput,
  type EmployeeMcpTool,
  type EmployeeMcpToolInput,
} from '../api/mcp'

export const useMcpStore = defineStore('mcp', {
  state: () => ({
    overview: null as McpOverview | null,
    tags: [] as string[],
    tagItems: [] as McpTagItem[],
    employeeTools: [] as EmployeeMcpTool[],
    revealedToken: '',
    loading: false,
    savingGateway: false,
    syncingBackend: '',
    savingServer: false,
    savingTag: false,
    savingEmployeeTool: false,
    reconnectingId: 0,
    updatingBuiltinSlug: '',
    updatingToolKey: '',
    error: '',
  }),

  getters: {
    servers: (state): McpServer[] => state.overview?.servers ?? [],
    internalServers: (state): McpServer[] =>
      (state.overview?.servers ?? []).filter((s) => s.kind === 'builtin'),
    externalServers: (state): McpServer[] =>
      (state.overview?.servers ?? []).filter((s) => s.kind === 'external'),
    selectableServers: (state): McpServer[] =>
      (state.overview?.servers ?? []).filter((s) => s.enabled !== false),
    agents: (state): McpAgentSyncItem[] => state.overview?.agents ?? [],
  },

  actions: {
    async loadOverview() {
      this.loading = true
      try {
        this.overview = await fetchMcpOverview()
        void this.loadTags()
        this.error = ''
      } catch (err) {
        if (err instanceof UnauthorizedError) return
        this.error = describeApiError(err)
      } finally {
        this.loading = false
      }
    },

    async loadTags() {
      try {
        const res = await fetchMcpTags()
        this.tags = Array.isArray(res.tags) ? res.tags : []
        this.tagItems = Array.isArray(res.items)
          ? res.items
          : this.tags.map((code) => ({
              code,
              name: code === 'global' ? '默认' : code,
              color: '',
              kind: code === 'global' ? ('system' as const) : ('custom' as const),
              usageCount: 0,
              createdAt: '',
              updatedAt: '',
            }))
      } catch (err) {
        if (err instanceof UnauthorizedError) return
      }
    },

    async createTag(input: McpTagInput): Promise<McpTagItem> {
      this.savingTag = true
      try {
        const created = await createMcpTag(input)
        await this.loadTags()
        this.error = ''
        return created
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.savingTag = false
      }
    },

    async updateTag(code: string, input: Omit<McpTagInput, 'code'>): Promise<McpTagItem> {
      this.savingTag = true
      try {
        const updated = await updateMcpTag(code, input)
        await this.loadTags()
        this.error = ''
        return updated
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.savingTag = false
      }
    },

    async removeTag(code: string, force = false): Promise<{ ok: boolean; usageCount: number }> {
      this.savingTag = true
      try {
        const res = await deleteMcpTag(code, force)
        await this.loadTags()
        await this.loadOverview()
        this.error = ''
        return res
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.savingTag = false
      }
    },

    async loadEmployeeTools() {
      try {
        const res = await listEmployeeMcpTools()
        this.employeeTools = Array.isArray(res.tools) ? res.tools : []
      } catch (err) {
        if (err instanceof UnauthorizedError) return
        this.error = describeApiError(err)
      }
    },

    async createEmployeeTool(input: EmployeeMcpToolInput): Promise<EmployeeMcpTool> {
      this.savingEmployeeTool = true
      try {
        const created = await createEmployeeMcpTool(input)
        await this.loadOverview()
        await this.loadEmployeeTools()
        this.error = ''
        return created
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.savingEmployeeTool = false
      }
    },

    async updateEmployeeTool(id: number, input: EmployeeMcpToolInput): Promise<EmployeeMcpTool> {
      this.savingEmployeeTool = true
      try {
        const updated = await updateEmployeeMcpTool(id, input)
        await this.loadOverview()
        await this.loadEmployeeTools()
        this.error = ''
        return updated
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.savingEmployeeTool = false
      }
    },

    async removeEmployeeTool(id: number): Promise<void> {
      try {
        await deleteEmployeeMcpTool(id)
        await this.loadOverview()
        await this.loadEmployeeTools()
        this.error = ''
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      }
    },

    async saveGatewaySettings(enabled: boolean, autoSyncAgents: boolean) {
      this.savingGateway = true
      try {
        this.overview = await updateMcpGatewaySettings({ enabled, autoSyncAgents })
        this.error = ''
        return true
      } catch (err) {
        if (err instanceof UnauthorizedError) return false
        this.error = describeApiError(err)
        return false
      } finally {
        this.savingGateway = false
      }
    },

    async revealToken(): Promise<string> {
      try {
        const res = await revealMcpGatewayToken()
        this.revealedToken = res.token
        this.error = ''
        return res.token
      } catch (err) {
        if (err instanceof UnauthorizedError) return ''
        this.error = describeApiError(err)
        throw err
      }
    },

    async rotateToken(): Promise<string> {
      try {
        const res = await rotateMcpGatewayToken()
        this.revealedToken = res.token
        if (this.overview) {
          this.overview.tokenMasked = res.tokenMasked
        }
        this.error = ''
        return res.token
      } catch (err) {
        if (err instanceof UnauthorizedError) return ''
        this.error = describeApiError(err)
        throw err
      }
    },

    async syncAgent(backend: string) {
      this.syncingBackend = backend
      try {
        const item = await syncMcpAgent(backend)
        if (this.overview) {
          this.overview.agents = this.overview.agents.map((a) =>
            a.backend === backend ? item : a,
          )
        }
        this.error = ''
        return item
      } catch (err) {
        if (err instanceof UnauthorizedError) return null
        this.error = describeApiError(err)
        throw err
      } finally {
        this.syncingBackend = ''
      }
    },

    async unsyncAgent(backend: string) {
      this.syncingBackend = backend
      try {
        const item = await unsyncMcpAgent(backend)
        if (this.overview) {
          this.overview.agents = this.overview.agents.map((a) =>
            a.backend === backend ? item : a,
          )
        }
        this.error = ''
        return item
      } catch (err) {
        if (err instanceof UnauthorizedError) return null
        this.error = describeApiError(err)
        throw err
      } finally {
        this.syncingBackend = ''
      }
    },

    async createServer(input: McpServerInput): Promise<McpServer> {
      this.savingServer = true
      try {
        const created = await createMcpServer(input)
        await this.loadOverview()
        return created
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.savingServer = false
      }
    },

    async updateServer(id: number, input: McpServerInput): Promise<McpServer> {
      this.savingServer = true
      try {
        const updated = await updateMcpServer(id, input)
        await this.loadOverview()
        return updated
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.savingServer = false
      }
    },

    async testServer(input: McpServerInput): Promise<McpTestResult> {
      try {
        return await testMcpServer(input)
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      }
    },

    async reconnectServer(id: number): Promise<McpServer> {
      this.reconnectingId = id
      try {
        const updated = await reconnectMcpServer(id)
        await this.loadOverview()
        return updated
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.reconnectingId = 0
      }
    },

    async removeServer(id: number): Promise<void> {
      try {
        await deleteMcpServer(id)
        await this.loadOverview()
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      }
    },

    async setBuiltinServerEnabled(slug: string, enabled: boolean): Promise<McpServer> {
      this.updatingBuiltinSlug = slug
      try {
        const updated = await updateBuiltinMcpEnabled(slug, enabled)
        if (this.overview) {
          this.overview.servers = this.overview.servers.map((srv) =>
            srv.slug === updated.slug ? updated : srv,
          )
        }
        this.error = ''
        return updated
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.updatingBuiltinSlug = ''
      }
    },

    async updateToolConfig(slug: string, input: McpToolConfigInput): Promise<McpServer> {
      const key = `${slug}:${input.rawName}`
      this.updatingToolKey = key
      try {
        const updated = await updateMcpToolConfig(slug, input)
        if (this.overview) {
          this.overview.servers = this.overview.servers.map((srv) =>
            srv.slug === updated.slug ? updated : srv,
          )
        }
        void this.loadTags()
        this.error = ''
        return updated
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) {
          this.error = describeApiError(err)
        }
        throw err
      } finally {
        this.updatingToolKey = ''
      }
    },
  },
})
