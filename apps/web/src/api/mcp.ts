import { get, mutate } from './client'

export type McpTransport = 'stdio' | 'http' | 'builtin'
export type McpKind = 'builtin' | 'external'
export type McpStatus = 'connected' | 'disconnected' | 'disabled' | 'error'

export interface McpToolSummary {
  name: string
  rawName: string
  alias?: string
  description?: string
  rawDescription?: string
  customDescription?: string
  tags?: string[]
  inputSchema?: unknown
  readOnly: boolean
  enabled: boolean
  serverSlug: string
  kind: McpKind | string
  employeeToolId?: number
  roleId?: number
  roleName?: string
  roleBackend?: string
  roleModel?: string
  timeoutSeconds?: number
}

export interface McpToolConfigInput {
  rawName: string
  enabled?: boolean
  alias?: string
  description?: string
  tags?: string[]
}

export interface EmployeeMcpTool {
  id: number
  toolName: string
  roleId: number
  roleName: string
  roleBackend: string
  roleModel: string
  roleIcon?: string
  roleColor?: string
  description: string
  enabled: boolean
  tags: string[]
  timeoutSeconds: number
  createdAt: string
  updatedAt: string
}

export interface EmployeeMcpToolInput {
  toolName?: string
  roleId?: number
  description?: string
  enabled?: boolean
  tags?: string[]
  timeoutSeconds?: number
}

export interface McpServer {
  id: number
  kind: McpKind | string
  slug: string
  name: string
  description: string
  transport: McpTransport | string
  enabled: boolean
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  timeoutSeconds?: number
  envKeys?: string[]
  headerKeys?: string[]
  hasEnvSecrets: boolean
  hasHeaderSecrets: boolean
  status: McpStatus | string
  lastError?: string
  tools: McpToolSummary[]
  toolCount: number
  enabledToolCount: number
  createdAt?: string
  updatedAt?: string
}

export interface McpServerInput {
  serverId?: number
  slug: string
  name: string
  description?: string
  transport: 'stdio' | 'http'
  enabled: boolean
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  timeoutSeconds?: number
  env?: Record<string, string>
  headers?: Record<string, string>
}

export interface McpAgentSyncStatus {
  synced: boolean
  autoMounted?: boolean
  configPath?: string
  detail?: string
  lastError?: string
}

export interface McpAgentSyncItem {
  backend: string
  label: string
  supportsMcp: boolean
  status: McpAgentSyncStatus
}

export interface McpOverview {
  gatewayEnabled: boolean
  autoSyncAgents: boolean
  gatewayUrl: string
  tokenMasked: string
  stdioBridgeCommand: string
  servers: McpServer[]
  agents: McpAgentSyncItem[]
}

export interface McpTestResult {
  ok: boolean
  tools: McpToolSummary[]
}

export function fetchMcpOverview(): Promise<McpOverview> {
  return get<McpOverview>('/mcp/overview')
}

export function updateMcpGatewaySettings(input: {
  enabled: boolean
  autoSyncAgents: boolean
}): Promise<McpOverview> {
  return mutate<McpOverview>('PUT', '/mcp/gateway/settings', input)
}

export function revealMcpGatewayToken(): Promise<{ token: string }> {
  return mutate<{ token: string }>('POST', '/mcp/gateway/token', {})
}

export function rotateMcpGatewayToken(): Promise<{ token: string; tokenMasked: string }> {
  return mutate<{ token: string; tokenMasked: string }>('POST', '/mcp/gateway/rotate-token', {})
}

export function syncMcpAgent(backend: string): Promise<McpAgentSyncItem> {
  return mutate<McpAgentSyncItem>('POST', `/mcp/agents/${encodeURIComponent(backend)}/sync`, {})
}

export function unsyncMcpAgent(backend: string): Promise<McpAgentSyncItem> {
  return mutate<McpAgentSyncItem>('DELETE', `/mcp/agents/${encodeURIComponent(backend)}/sync`)
}

export function listMcpServers(): Promise<{ servers: McpServer[] }> {
  return get<{ servers: McpServer[] }>('/mcp/servers')
}

export function createMcpServer(input: McpServerInput): Promise<McpServer> {
  return mutate<McpServer>('POST', '/mcp/servers', input)
}

export function updateMcpServer(id: number, input: McpServerInput): Promise<McpServer> {
  return mutate<McpServer>('PUT', `/mcp/servers/${id}`, input)
}

export function testMcpServer(input: McpServerInput): Promise<McpTestResult> {
  return mutate<McpTestResult>('POST', '/mcp/servers/test', input)
}

export function reconnectMcpServer(id: number): Promise<McpServer> {
  return mutate<McpServer>('POST', `/mcp/servers/${id}/reconnect`, {})
}

export function deleteMcpServer(id: number): Promise<void> {
  return mutate<void>('DELETE', `/mcp/servers/${id}`)
}

export function updateBuiltinMcpEnabled(slug: string, enabled: boolean): Promise<McpServer> {
  return mutate<McpServer>('PUT', `/mcp/builtin/${encodeURIComponent(slug)}`, { enabled })
}

export function updateMcpToolConfig(slug: string, input: McpToolConfigInput): Promise<McpServer> {
  return mutate<McpServer>('PUT', `/mcp/server-tools/${encodeURIComponent(slug)}`, input)
}

export interface McpTagItem {
  code: string
  name: string
  color: string
  kind: 'system' | 'custom' | 'employee'
  roleId?: number
  usageCount: number
  createdAt: string
  updatedAt: string
}

export interface McpTagInput {
  code?: string
  name: string
  color?: string
}

export interface McpToolRef {
  serverSlug: string
  rawName: string
}

export function fetchMcpTags(): Promise<{ tags: string[]; items?: McpTagItem[] }> {
  return get<{ tags: string[]; items?: McpTagItem[] }>('/mcp/tags')
}

export function createMcpTag(input: McpTagInput): Promise<McpTagItem> {
  return mutate<McpTagItem>('POST', '/mcp/tags', input)
}

export function updateMcpTag(code: string, input: Omit<McpTagInput, 'code'>): Promise<McpTagItem> {
  return mutate<McpTagItem>('PUT', `/mcp/tags/${encodeURIComponent(code)}`, input)
}

export function deleteMcpTag(
  code: string,
  force = false,
): Promise<{ ok: boolean; usageCount: number }> {
  const qs = force ? '?force=1' : ''
  return mutate<{ ok: boolean; usageCount: number }>(
    'DELETE',
    `/mcp/tags/${encodeURIComponent(code)}${qs}`,
  )
}

export function fetchRoleMcpTools(roleId: number): Promise<{ tools: McpToolRef[] }> {
  return get<{ tools: McpToolRef[] }>(`/mcp/roles/${roleId}/tools`)
}

export function updateRoleMcpTools(
  roleId: number,
  tools: McpToolRef[],
): Promise<{ tools: McpToolRef[] }> {
  return mutate<{ tools: McpToolRef[] }>('PUT', `/mcp/roles/${roleId}/tools`, { tools })
}

export function listEmployeeMcpTools(): Promise<{ tools: EmployeeMcpTool[] }> {
  return get<{ tools: EmployeeMcpTool[] }>('/mcp/employee-tools')
}

export function createEmployeeMcpTool(input: EmployeeMcpToolInput): Promise<EmployeeMcpTool> {
  return mutate<EmployeeMcpTool>('POST', '/mcp/employee-tools', input)
}

export function updateEmployeeMcpTool(
  id: number,
  input: EmployeeMcpToolInput,
): Promise<EmployeeMcpTool> {
  return mutate<EmployeeMcpTool>('PUT', `/mcp/employee-tools/${id}`, input)
}

export function deleteEmployeeMcpTool(id: number): Promise<void> {
  return mutate<void>('DELETE', `/mcp/employee-tools/${id}`)
}
