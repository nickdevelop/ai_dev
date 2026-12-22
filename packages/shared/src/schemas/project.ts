import { z } from "zod";
import { EngineTypeSchema } from "./config";

export const CreateProjectSchema = z.object({
  name: z.string().min(1).max(120),
  rootPath: z.string().min(1),
  defaultEngine: EngineTypeSchema.default("pi-code"),
  settings: z.record(z.unknown()).default({}),
});

export const UpdateProjectSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  defaultEngine: EngineTypeSchema.optional(),
  settings: z.record(z.unknown()).optional(),
});

export const WriteFileRequestSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});

export const FileEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.enum(["file", "dir"]),
  size: z.number().optional(),
});

export type CreateProject = z.infer<typeof CreateProjectSchema>;
export type UpdateProject = z.infer<typeof UpdateProjectSchema>;
export type WriteFileRequest = z.infer<typeof WriteFileRequestSchema>;
export type FileEntry = z.infer<typeof FileEntrySchema>;
