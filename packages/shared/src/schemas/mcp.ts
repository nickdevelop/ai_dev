import { z } from "zod";

export const CreateMcpServerSchema = z.object({
  name: z.string().min(1).max(100),
  transport: z.enum(["stdio", "http"]),
  commandOrUrl: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string()).default({}),
  enabled: z.boolean().default(true),
});

export const UpdateMcpServerSchema = CreateMcpServerSchema.partial();

export type CreateMcpServer = z.infer<typeof CreateMcpServerSchema>;
export type UpdateMcpServer = z.infer<typeof UpdateMcpServerSchema>;

export const EmployeeMcpToolNameSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, "工具名须以字母开头，仅支持字母、数字、_ 与 -（最多 64 位）");

export const CreateEmployeeMcpToolSchema = z.object({
  toolName: EmployeeMcpToolNameSchema,
  roleId: z.number().int().positive(),
  description: z.string().max(2000).default(""),
  tags: z.array(z.string().trim().min(1).max(32)).default([]),
  enabled: z.boolean().default(true),
  timeoutSeconds: z.number().int().min(15).max(1800).default(300),
});

export const UpdateEmployeeMcpToolSchema = CreateEmployeeMcpToolSchema.partial();

export type CreateEmployeeMcpTool = z.infer<typeof CreateEmployeeMcpToolSchema>;
export type UpdateEmployeeMcpTool = z.infer<typeof UpdateEmployeeMcpToolSchema>;
