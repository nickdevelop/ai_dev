import { eq } from "drizzle-orm";
import { agentRoles, type AppDb } from "../../db/index.ts";

export interface AgentRoleDto {
  id: number;
  name: string;
  description: string;
  backend: string;
  model: string;
  promptId: number;
  systemPrompt: string;
  icon?: string;
  color?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoleInput {
  name?: string;
  description?: string;
  backend?: string;
  model?: string;
  promptId?: number;
  systemPrompt?: string;
  icon?: string;
  color?: string;
}

export interface RoleMcpHooks {
  ensureEmployeeTag: (roleId: number, roleName: string) => string;
  removeEmployeeTag: (roleId: number) => void;
}

export class RoleService {
  private mcpHooks?: RoleMcpHooks;

  constructor(private readonly appDb: AppDb) {}

  setMcpHooks(hooks: RoleMcpHooks): void {
    this.mcpHooks = hooks;
  }

  private toDto(row: typeof agentRoles.$inferSelect): AgentRoleDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      backend: row.backend,
      model: row.model,
      promptId: row.promptId,
      systemPrompt: row.systemPrompt,
      ...(row.icon ? { icon: row.icon } : {}),
      ...(row.color ? { color: row.color } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  listRoles(keyword?: string): AgentRoleDto[] {
    let rows = this.appDb.db.select().from(agentRoles).all();
    if (keyword?.trim()) {
      const kw = keyword.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(kw) ||
          r.description.toLowerCase().includes(kw) ||
          r.backend.toLowerCase().includes(kw),
      );
    }
    rows.sort((a, b) => a.id - b.id);
    return rows.map((r) => this.toDto(r));
  }

  getRole(id: number): AgentRoleDto | null {
    const row = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.id, id)).get();
    return row ? this.toDto(row) : null;
  }

  createRole(input: RoleInput): AgentRoleDto {
    const name = (input.name ?? "").trim();
    if (!name) throw new Error("name_required");
    const existing = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.name, name)).get();
    if (existing) throw new Error("already_exists");

    const now = new Date().toISOString();
    const inserted = this.appDb.db
      .insert(agentRoles)
      .values({
        name,
        description: (input.description ?? "").trim(),
        backend: (input.backend ?? "builtin").trim() || "builtin",
        model: (input.model ?? "").trim(),
        promptId: Number(input.promptId) || 0,
        systemPrompt: input.systemPrompt ?? "",
        icon: (input.icon ?? "").trim(),
        color: (input.color ?? "").trim(),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    this.mcpHooks?.ensureEmployeeTag(inserted.id, inserted.name);
    return this.toDto(inserted);
  }

  updateRole(id: number, input: RoleInput): AgentRoleDto | null {
    const existing = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.id, id)).get();
    if (!existing) return null;

    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (!name) throw new Error("name_required");
    if (name !== existing.name) {
      const dup = this.appDb.db.select().from(agentRoles).where(eq(agentRoles.name, name)).get();
      if (dup && dup.id !== id) throw new Error("already_exists");
    }

    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(agentRoles)
      .set({
        name,
        description: input.description !== undefined ? input.description.trim() : existing.description,
        backend: input.backend !== undefined ? input.backend.trim() || "builtin" : existing.backend,
        model: input.model !== undefined ? input.model.trim() : existing.model,
        promptId: input.promptId !== undefined ? Number(input.promptId) || 0 : existing.promptId,
        systemPrompt: input.systemPrompt !== undefined ? input.systemPrompt : existing.systemPrompt,
        icon: input.icon !== undefined ? input.icon.trim() : existing.icon,
        color: input.color !== undefined ? input.color.trim() : existing.color,
        updatedAt: now,
      })
      .where(eq(agentRoles.id, id))
      .returning()
      .get();
    this.mcpHooks?.ensureEmployeeTag(updated.id, updated.name);
    return this.toDto(updated);
  }

  deleteRole(id: number): boolean {
    const res = this.appDb.db.delete(agentRoles).where(eq(agentRoles.id, id)).returning().all();
    if (res.length > 0) {
      this.mcpHooks?.removeEmployeeTag(id);
      return true;
    }
    return false;
  }
}
