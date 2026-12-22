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

export const ModelEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  contextWindow: z.number().int().positive().default(128000),
  maxTokens: z.number().int().positive().default(8192),
  reasoning: z.boolean().default(false),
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
