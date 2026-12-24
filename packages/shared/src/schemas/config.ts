import { z } from "zod";

export const EngineTypeSchema = z.enum(["pi-chat", "pi-code", "acp-opencode", "acp-agy"]);
export type EngineType = z.infer<typeof EngineTypeSchema>;

export const SystemSettingsSchema = z.object({
  theme: z.enum(["light", "dark", "system"]).default("light"),
  defaultEngine: EngineTypeSchema.default("pi-code"),
  logLevel: z.enum(["debug", "info", "warn", "error"]).default("info"),
  maxToolOutputBytes: z.number().int().min(4096).max(524288).default(65536),
});
export type SystemSettings = z.infer<typeof SystemSettingsSchema>;

export const ProviderTypeSchema = z.enum(["openai", "anthropic", "google", "openai-compatible"]);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const MODEL_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export const ModelThinkingLevelSchema = z.enum(MODEL_THINKING_LEVELS);
export type ModelThinkingLevel = z.infer<typeof ModelThinkingLevelSchema>;

export const THINKING_FORMATS = [
  "openai",
  "deepseek",
  "qwen",
  "qwen-chat-template",
  "zai",
  "openrouter",
  "together",
  "baseten",
  "chat-template",
  "string-thinking",
  "ant-ling",
] as const;

export const ThinkingFormatSchema = z.enum(THINKING_FORMATS);
export type ThinkingFormat = z.infer<typeof ThinkingFormatSchema>;

export const MODEL_APIS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
  "google-generative-ai",
] as const;

export const ModelApiSchema = z.enum(MODEL_APIS);
export type ModelApi = z.infer<typeof ModelApiSchema>;

export const ThinkingLevelMapSchema = z.object({
  off: z.string().nullable().optional(),
  minimal: z.string().nullable().optional(),
  low: z.string().nullable().optional(),
  medium: z.string().nullable().optional(),
  high: z.string().nullable().optional(),
  xhigh: z.string().nullable().optional(),
  max: z.string().nullable().optional(),
});
export type ThinkingLevelMap = z.infer<typeof ThinkingLevelMapSchema>;

export const ModelCompatSchema = z.object({
  thinkingFormat: ThinkingFormatSchema.optional(),
  supportsReasoningEffort: z.boolean().optional(),
  maxTokensField: z.enum(["max_tokens", "max_completion_tokens"]).optional(),
});
export type ModelCompat = z.infer<typeof ModelCompatSchema>;

export const ModelDefaultsSchema = z.object({
  defaultThinkingLevel: ModelThinkingLevelSchema.default("medium"),
});
export type ModelDefaults = z.infer<typeof ModelDefaultsSchema>;

export const ModelEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  contextWindow: z.number().int().positive().default(128000),
  maxTokens: z.number().int().positive().default(8192),
  reasoning: z.boolean().default(false),
  defaultThinkingLevel: ModelThinkingLevelSchema.optional(),
  api: ModelApiSchema.optional(),
  thinkingLevelMap: ThinkingLevelMapSchema.optional(),
  compat: ModelCompatSchema.optional(),
});
export type ModelEntry = z.infer<typeof ModelEntrySchema>;

export const CreateModelProviderSchema = z.object({
  name: z.string().min(1).max(100),
  providerType: ProviderTypeSchema,
  baseUrl: z.string().url(),
  apiKey: z.string().min(1),
  models: z.array(ModelEntrySchema).default([]),
  isDefault: z.boolean().default(false),
});

export const UpdateModelProviderSchema = CreateModelProviderSchema.partial().extend({
  apiKey: z.string().min(1).optional(),
});

export const ModelProviderPublicSchema = z.object({
  id: z.string(),
  name: z.string(),
  providerType: ProviderTypeSchema,
  baseUrl: z.string(),
  apiKeyMasked: z.string(),
  models: z.array(ModelEntrySchema),
  isDefault: z.boolean(),
  updatedAt: z.number(),
});

export const CreatePromptTemplateSchema = z.object({
  name: z.string().min(1).max(100),
  scope: z.enum(["system", "chat", "code", "custom"]).default("custom"),
  content: z.string().min(1),
});

export const UpdatePromptTemplateSchema = CreatePromptTemplateSchema.partial();

export type CreateModelProvider = z.infer<typeof CreateModelProviderSchema>;
export type UpdateModelProvider = z.infer<typeof UpdateModelProviderSchema>;
export type ModelProviderPublic = z.infer<typeof ModelProviderPublicSchema>;
export type CreatePromptTemplate = z.infer<typeof CreatePromptTemplateSchema>;
export type UpdatePromptTemplate = z.infer<typeof UpdatePromptTemplateSchema>;
