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

export const GLOBAL_MCP_TAG_CODE = "global";

export function getEmployeeHiddenTagCode(roleId: number): string {
  return `emp_role_${roleId}`;
}

export const McpTagCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/, "标签编码须以字母或数字开头，仅支持字母、数字、_ 与 -（最多 48 位）");

export const CreateMcpTagSchema = z.object({
  code: McpTagCodeSchema.optional(),
  name: z.string().trim().min(1, "标签名称不能为空").max(32),
  color: z.string().trim().max(32).default(""),
});

export const UpdateMcpTagSchema = z.object({
  name: z.string().trim().min(1, "标签名称不能为空").max(32).optional(),
  color: z.string().trim().max(32).optional(),
});

export type CreateMcpTag = z.infer<typeof CreateMcpTagSchema>;
export type UpdateMcpTag = z.infer<typeof UpdateMcpTagSchema>;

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
  timeoutSeconds: z.number().int().min(60).max(1800).default(900),
});

export const UpdateEmployeeMcpToolSchema = CreateEmployeeMcpToolSchema.partial();

export type CreateEmployeeMcpTool = z.infer<typeof CreateEmployeeMcpToolSchema>;
export type UpdateEmployeeMcpTool = z.infer<typeof UpdateEmployeeMcpToolSchema>;
