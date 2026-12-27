import { z } from "zod";
import { FormInfoSchema, SessionStatusSchema, UsageSchema } from "./schemas/session";

export const ToolKindSchema = z.enum([
  "read",
  "edit",
  "write",
  "bash",
  "search",
  "fetch",
  "subagent",
  "question",
  "mcp",
  "other",
]);
export type ToolKind = z.infer<typeof ToolKindSchema>;

export const ToolStatusSchema = z.enum(["pending", "running", "completed", "failed", "cancelled"]);
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

export const FileDiffInfoSchema = z.object({
  file: z.string(),
  patch: z.string().optional(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  status: z.enum(["added", "deleted", "modified"]).optional(),
});
export type FileDiffInfo = z.infer<typeof FileDiffInfoSchema>;

export const SseEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.status"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    status: SessionStatusSchema,
  }),
  z.object({
    type: z.literal("message.delta"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    blockId: z.string(),
    kind: z.enum(["text", "thinking"]),
    delta: z.string(),
  }),
  z.object({
    type: z.literal("tool.start"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    toolCallId: z.string(),
    name: z.string(),
    args: z.record(z.unknown()),
  }),
  z.object({
    type: z.literal("tool.end"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    toolCallId: z.string(),
    output: z.string(),
    isError: z.boolean().default(false),
    truncated: z.boolean().default(false),
    blobRef: z.string().optional(),
  }),
  z.object({
    type: z.literal("form.request"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    form: FormInfoSchema,
  }),
  z.object({
    type: z.literal("form.resolved"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    formId: z.string(),
    status: z.enum(["submitted", "cancelled"]),
  }),
  z.object({
    type: z.literal("turn.done"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    usage: UsageSchema.optional(),
  }),
  z.object({
    type: z.literal("turn.error"),
    sessionId: z.string(),
    seq: z.number().int().nonnegative(),
    message: z.string(),
    code: z.string().optional(),
  }),
]);

export type SseEvent = z.infer<typeof SseEventSchema>;
