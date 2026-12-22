import { z } from "zod";
import { EngineTypeSchema } from "./config";

export const SessionStatusSchema = z.enum(["idle", "running", "awaiting_input", "error"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const FormFieldSchema = z.object({
  name: z.string(),
  label: z.string(),
  type: z.enum(["text", "textarea", "select", "multiselect", "boolean", "number"]),
  required: z.boolean().default(false),
  description: z.string().optional(),
  options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
  defaultValue: z.unknown().optional(),
});

export const FormInfoSchema = z.object({
  formId: z.string(),
  title: z.string(),
  description: z.string().optional(),
  fields: z.array(FormFieldSchema),
});

export const MessageBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("thinking"), text: z.string() }),
  z.object({
    type: z.literal("tool_call"),
    id: z.string(),
    name: z.string(),
    args: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal("tool_result"),
    toolCallId: z.string(),
    output: z.string(),
    isError: z.boolean().default(false),
    truncated: z.boolean().default(false),
    blobRef: z.string().optional(),
  }),
  z.object({
    type: z.literal("form_request"),
    form: FormInfoSchema,
    status: z.enum(["pending", "submitted", "cancelled"]).default("pending"),
  }),
  z.object({
    type: z.literal("form_response"),
    formId: z.string(),
    values: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    code: z.string().optional(),
  }),
]);

export type FormField = z.infer<typeof FormFieldSchema>;
export type FormInfo = z.infer<typeof FormInfoSchema>;
export type MessageBlock = z.infer<typeof MessageBlockSchema>;

export const CreateSessionSchema = z.object({
  title: z.string().min(1).max(200).default("新会话"),
  engine: EngineTypeSchema.default("pi-code"),
  modelProviderId: z.string().optional(),
  modelId: z.string().optional(),
});

export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  cachedTokens: z.number().int().nonnegative().default(0),
});

export type CreateSession = z.infer<typeof CreateSessionSchema>;
export type Usage = z.infer<typeof UsageSchema>;
