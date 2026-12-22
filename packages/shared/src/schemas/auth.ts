import { z } from "zod";

export const LoginRequestSchema = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(4).max(128),
});

export const RegisterUserRequestSchema = z.object({
  username: z.string().min(2).max(64),
  password: z.string().min(6).max(128),
  role: z.enum(["admin", "user"]).default("user"),
});

export const AuthUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  role: z.enum(["admin", "user"]),
  createdAt: z.number(),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;
export type RegisterUserRequest = z.infer<typeof RegisterUserRequestSchema>;
export type AuthUser = z.infer<typeof AuthUserSchema>;
