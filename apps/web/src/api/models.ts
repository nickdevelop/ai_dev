// Model management API calls. DTOs mirror docs/api/openapi.yaml model schemas
// and the server's modelconfig DTOs; the API key is write-only and never
// returned (services expose hasKey and an opaque secretRef).
import { get, mutate } from './client'

export type ModelType = 'llm' | 'embedding'

export type ModelThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type ModelApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export type ThinkingFormat =
  | 'openai'
  | 'deepseek'
  | 'qwen'
  | 'qwen-chat-template'
  | 'zai'
  | 'openrouter'
  | 'together'
  | 'baseten'
  | 'chat-template'
  | 'string-thinking'
  | 'ant-ling'

export type ThinkingLevelMap = Partial<Record<ModelThinkingLevel, string | null>>

export interface ModelCompat {
  thinkingFormat?: ThinkingFormat
  supportsReasoningEffort?: boolean
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'
}

export interface ModelDefaultsDto {
  defaultThinkingLevel: ModelThinkingLevel
}

export const MODEL_THINKING_LEVEL_OPTIONS: Array<{ label: string; value: ModelThinkingLevel }> = [
  { label: '关闭 (off)', value: 'off' },
  { label: '极低 (minimal)', value: 'minimal' },
  { label: '低 (low)', value: 'low' },
  { label: '中 (medium)', value: 'medium' },
  { label: '高 (high)', value: 'high' },
  { label: '超高 (xhigh)', value: 'xhigh' },
  { label: '最大 (max)', value: 'max' },
]

export const MODEL_THINKING_FORMAT_OPTIONS: Array<{ label: string; value: '' | ThinkingFormat }> = [
  { label: '自动探测 (auto)', value: '' },
  { label: 'OpenAI (reasoning_effort)', value: 'openai' },
  { label: 'DeepSeek (thinking + reasoning_effort)', value: 'deepseek' },
  { label: 'Qwen (enable_thinking)', value: 'qwen' },
  { label: 'Qwen Chat Template', value: 'qwen-chat-template' },
  { label: '智谱 Z.ai (thinking)', value: 'zai' },
  { label: 'OpenRouter (reasoning.effort)', value: 'openrouter' },
  { label: 'Together (reasoning.enabled)', value: 'together' },
  { label: 'Baseten (chat_template_args)', value: 'baseten' },
  { label: 'Chat Template', value: 'chat-template' },
  { label: 'String Thinking', value: 'string-thinking' },
  { label: 'Ant Ling', value: 'ant-ling' },
]

export const MODEL_API_OPTIONS: Array<{ label: string; value: '' | ModelApi }> = [
  { label: '自动推断', value: '' },
  { label: 'OpenAI Chat Completions (openai-completions)', value: 'openai-completions' },
  { label: 'OpenAI Responses (openai-responses)', value: 'openai-responses' },
  { label: 'Anthropic Messages (anthropic-messages)', value: 'anthropic-messages' },
  { label: 'Google Generative AI (google-generative-ai)', value: 'google-generative-ai' },
]

export interface ModelDto {
  id: number
  serviceId: number
  modelId: string
  name: string
  modelType: ModelType
  supportsText: boolean
  supportsImage: boolean
  supportsTools: boolean
  reasoning: boolean
  defaultThinkingLevel?: ModelThinkingLevel
  api?: ModelApi
  thinkingLevelMap?: ThinkingLevelMap
  compat?: ModelCompat
  contextTokens: number
  outputTokens: number
  dimensions: number
  enabled: boolean
  usable: boolean
}

export interface ServiceDto {
  id: number
  name: string
  baseUrl: string
  hasKey: boolean
  secretRef: string
  enabled: boolean
  models: ModelDto[]
}

export interface ServiceList {
  services: ServiceDto[]
}

export interface ServiceInput {
  name: string
  baseUrl: string
  apiKey: string
  enabled: boolean
}

export interface ModelInput {
  modelId: string
  name: string
  modelType: ModelType
  supportsText: boolean
  supportsImage: boolean
  supportsTools: boolean
  reasoning?: boolean
  defaultThinkingLevel?: ModelThinkingLevel | ''
  api?: ModelApi | ''
  thinkingLevelMap?: ThinkingLevelMap
  compat?: ModelCompat
  contextTokens: number
  outputTokens: number
  dimensions: number
  enabled: boolean
}

export interface ProbeInput {
  baseUrl: string
  apiKey?: string
  secretRef?: string
}

export interface TestInput extends ProbeInput {
  modelId: string
  modelType?: ModelType
  dimensions?: number
}

export interface RemoteModel {
  id: string
  name?: string
}

export interface ModelTestResult {
  modelId: string
  latencyMs: number
  dimensions?: number
}

export function listServices(): Promise<ServiceList> {
  return get<ServiceList>('/model-services')
}

export function createService(input: ServiceInput): Promise<ServiceDto> {
  return mutate<ServiceDto>('POST', '/model-services', input)
}

export function updateService(id: number, input: ServiceInput): Promise<ServiceDto> {
  return mutate<ServiceDto>('PUT', `/model-services/${id}`, input)
}

export function deleteService(id: number): Promise<void> {
  return mutate<void>('DELETE', `/model-services/${id}`)
}

export function addModel(serviceId: number, input: ModelInput): Promise<ModelDto> {
  return mutate<ModelDto>('POST', `/model-services/${serviceId}/models`, input)
}

export function updateModel(id: number, input: ModelInput): Promise<ModelDto> {
  return mutate<ModelDto>('PUT', `/models/${id}`, input)
}

export function deleteModel(id: number): Promise<void> {
  return mutate<void>('DELETE', `/models/${id}`)
}

// fetchModels is a POST even though it reads: it carries the service URL and
// key in the body and makes the server call the upstream /models endpoint.
// mutate() is what guarantees the CSRF header on that call.
export function fetchModels(input: ProbeInput): Promise<{ models: RemoteModel[] }> {
  return mutate<{ models: RemoteModel[] }>('POST', '/model-services/fetch-models', input)
}

export function testModel(input: TestInput): Promise<ModelTestResult> {
  return mutate<ModelTestResult>('POST', '/models/test', input)
}

export function getModelDefaults(): Promise<ModelDefaultsDto> {
  return get<ModelDefaultsDto>('/settings/model-defaults')
}

export function updateModelDefaults(input: ModelDefaultsDto): Promise<ModelDefaultsDto> {
  return mutate<ModelDefaultsDto>('PUT', '/settings/model-defaults', input)
}
