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
