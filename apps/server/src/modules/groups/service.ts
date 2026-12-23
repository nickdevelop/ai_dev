import { and, asc, desc, eq } from "drizzle-orm";
import {
  agentGroups,
  agentRoles,
  groupMembers,
  groupTasks,
  type AppDb,
} from "../../db/index.ts";
import type { AgentSessionDto, CodingSessionService } from "../sessions/service.ts";
import type { FlowEngine, FlowMessageDto, FlowRunDto } from "./flow-engine.ts";

export interface GroupDto {
  id: number;
  name: string;
  description: string;
  orchestratorModel: string;
  orchestratorPrompt: string;
  icon?: string;
  color?: string;
  memberCount: number;
  taskCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface GroupMemberDetailDto {
  id: number;
  groupId: number;
  roleId: number;
  sortOrder: number;
  name: string;
  description: string;
  backend: string;
  model: string;
  promptId: number;
  systemPrompt: string;
  icon?: string;
  color?: string;
  createdAt: string;
}

export interface GroupDetailDto extends GroupDto {
  members: GroupMemberDetailDto[];
}

export interface GroupTaskDto {
  id: number;
  groupId: number;
  title: string;
  description: string;
  projectId: number;
  worktreeId: number;
  prompt: string;
  scheduleType: "manual" | "once" | "cron";
  scheduledAt?: string;
  cronExpr?: string;
  scheduleEnabled: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  lastRunStatus?: "idle" | "running" | "success" | "failed";
  status: "active" | "disabled";
  createdAt: string;
  updatedAt: string;
}

export interface CollabSessionResponseDto {
  session: AgentSessionDto;
  task: GroupTaskDto;
  run: FlowRunDto;
}

export interface CollabSessionContextDto {
  session: AgentSessionDto;
  group: GroupDetailDto;
  task: GroupTaskDto;
  runs: FlowRunDto[];
  activeRun?: FlowRunDto | null;
}

function toTaskDto(row: typeof groupTasks.$inferSelect): GroupTaskDto {
  return {
    id: row.id,
    groupId: row.groupId,
    title: row.title,
    description: row.description,
    projectId: row.projectId,
    worktreeId: row.worktreeId,
    prompt: row.prompt,
    scheduleType: (row.scheduleType as GroupTaskDto["scheduleType"]) || "manual",
    ...(row.scheduledAt ? { scheduledAt: row.scheduledAt } : {}),
    ...(row.cronExpr ? { cronExpr: row.cronExpr } : {}),
    scheduleEnabled: row.scheduleEnabled,
    ...(row.lastRunAt ? { lastRunAt: row.lastRunAt } : {}),
    ...(row.nextRunAt ? { nextRunAt: row.nextRunAt } : {}),
    lastRunStatus: (row.lastRunStatus as GroupTaskDto["lastRunStatus"]) || "idle",
    status: (row.status as GroupTaskDto["status"]) || "active",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function deriveSessionTitle(prompt: string): string {
  const clean = prompt.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > 36 ? `${clean.slice(0, 36)}…` : clean;
}

export class GroupService {
  constructor(
    private readonly appDb: AppDb,
    private readonly flow: FlowEngine,
    private readonly sessions: CodingSessionService,
  ) {}

  private countMembersAndTasks(): { members: Map<number, number>; tasks: Map<number, number> } {
    const members = new Map<number, number>();
    for (const m of this.appDb.db.select().from(groupMembers).all()) {
      members.set(m.groupId, (members.get(m.groupId) ?? 0) + 1);
    }
    const tasks = new Map<number, number>();
    for (const t of this.appDb.db.select().from(groupTasks).all()) {
      tasks.set(t.groupId, (tasks.get(t.groupId) ?? 0) + 1);
    }
    return { members, tasks };
  }

  private toGroupDto(
    row: typeof agentGroups.$inferSelect,
    memberCount: number,
    taskCount: number,
  ): GroupDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      orchestratorModel: row.orchestratorModel,
      orchestratorPrompt: row.orchestratorPrompt,
      ...(row.icon ? { icon: row.icon } : {}),
      ...(row.color ? { color: row.color } : {}),
      memberCount,
      taskCount,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  listGroups(): GroupDto[] {
    const rows = this.appDb.db
      .select()
      .from(agentGroups)
      .orderBy(desc(agentGroups.id))
      .all();
    const counts = this.countMembersAndTasks();
    return rows.map((r) =>
      this.toGroupDto(r, counts.members.get(r.id) ?? 0, counts.tasks.get(r.id) ?? 0),
    );
  }

  listMembers(groupId: number): GroupMemberDetailDto[] {
    const mems = this.appDb.db
      .select()
      .from(groupMembers)
      .where(eq(groupMembers.groupId, groupId))
      .orderBy(asc(groupMembers.sortOrder), asc(groupMembers.id))
      .all();
    const roleRows = this.appDb.db.select().from(agentRoles).all();
    const roleMap = new Map(roleRows.map((r) => [r.id, r]));

    const out: GroupMemberDetailDto[] = [];
    for (const m of mems) {
      const r = roleMap.get(m.roleId);
      if (!r) continue;
      out.push({
        id: m.id,
        groupId: m.groupId,
        roleId: m.roleId,
        sortOrder: m.sortOrder,
        name: r.name,
        description: r.description,
        backend: r.backend,
        model: r.model,
        promptId: r.promptId,
        systemPrompt: r.systemPrompt,
        ...(r.icon ? { icon: r.icon } : {}),
        ...(r.color ? { color: r.color } : {}),
        createdAt: m.createdAt,
      });
    }
    return out;
  }

  getGroup(id: number): GroupDetailDto | null {
    const row = this.appDb.db.select().from(agentGroups).where(eq(agentGroups.id, id)).get();
    if (!row) return null;
    const members = this.listMembers(id);
    const taskCount = this.appDb.db
      .select()
      .from(groupTasks)
      .where(eq(groupTasks.groupId, id))
      .all().length;
    return {
      ...this.toGroupDto(row, members.length, taskCount),
      members,
    };
  }

  createGroup(input: {
    name: string;
    description?: string;
    orchestratorModel: string;
    orchestratorPrompt?: string;
    icon?: string;
    color?: string;
    roleIds?: number[];
  }): GroupDetailDto {
    const name = (input.name ?? "").trim();
    if (!name) throw new Error("invalid_group_name");
    const orchestratorModel = (input.orchestratorModel ?? "").trim();
    if (!orchestratorModel) throw new Error("invalid_orchestrator_model");

    const now = new Date().toISOString();
    const inserted = this.appDb.db
      .insert(agentGroups)
      .values({
        name,
        description: (input.description ?? "").trim(),
        orchestratorModel,
        orchestratorPrompt: (input.orchestratorPrompt ?? "").trim(),
        icon: (input.icon ?? "").trim(),
        color: (input.color ?? "").trim(),
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    if (Array.isArray(input.roleIds) && input.roleIds.length > 0) {
      this.setGroupMembers(inserted.id, input.roleIds);
    }

    return this.getGroup(inserted.id)!;
  }

  updateGroup(
    id: number,
    input: {
      name?: string;
      description?: string;
      orchestratorModel?: string;
      orchestratorPrompt?: string;
      icon?: string;
      color?: string;
    },
  ): GroupDto | null {
    const existing = this.appDb.db.select().from(agentGroups).where(eq(agentGroups.id, id)).get();
    if (!existing) return null;

    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (!name) throw new Error("invalid_group_name");
    const orchestratorModel =
      input.orchestratorModel !== undefined
        ? input.orchestratorModel.trim()
        : existing.orchestratorModel;
    if (!orchestratorModel) throw new Error("invalid_orchestrator_model");

    const updated = this.appDb.db
      .update(agentGroups)
      .set({
        name,
        description:
          input.description !== undefined ? input.description.trim() : existing.description,
        orchestratorModel,
        orchestratorPrompt:
          input.orchestratorPrompt !== undefined
            ? input.orchestratorPrompt.trim()
            : existing.orchestratorPrompt,
        icon: input.icon !== undefined ? input.icon.trim() : existing.icon,
        color: input.color !== undefined ? input.color.trim() : existing.color,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(agentGroups.id, id))
      .returning()
      .get();

    const counts = this.countMembersAndTasks();
    return this.toGroupDto(updated, counts.members.get(id) ?? 0, counts.tasks.get(id) ?? 0);
  }

  deleteGroup(id: number): boolean {
    const res = this.appDb.db
      .delete(agentGroups)
      .where(eq(agentGroups.id, id))
      .returning()
      .all();
    return res.length > 0;
  }

  setGroupMembers(groupId: number, roleIds: number[]): GroupMemberDetailDto[] {
    const existing = this.appDb.db
      .select()
      .from(agentGroups)
      .where(eq(agentGroups.id, groupId))
      .get();
    if (!existing) throw new Error("group_not_found");

    this.appDb.db.delete(groupMembers).where(eq(groupMembers.groupId, groupId)).run();

    const now = new Date().toISOString();
    const seen = new Set<number>();
    let order = 0;
    for (const rawId of roleIds ?? []) {
      const roleId = Number(rawId);
      if (!Number.isInteger(roleId) || roleId <= 0 || seen.has(roleId)) continue;
      const roleRow = this.appDb.db
        .select()
        .from(agentRoles)
        .where(eq(agentRoles.id, roleId))
        .get();
      if (!roleRow) continue;
      seen.add(roleId);
      this.appDb.db
        .insert(groupMembers)
        .values({
          groupId,
          roleId,
          sortOrder: order++,
          createdAt: now,
        })
        .run();
    }

    return this.listMembers(groupId);
  }

  listRunMessages(runId: number): FlowMessageDto[] {
    return this.flow.listMessages(runId);
  }

  postUserMessage(runId: number, content: string): FlowMessageDto {
    const text = content.trim();
    if (!text) throw new Error("content_required");
    return this.flow.postUserMessage(runId, text);
  }

  cancelRun(runId: number): void {
    this.flow.cancelRun(runId);
  }

  createCollabSession(
    groupId: number,
    input: { projectId: number; worktreeId?: number; title?: string; prompt: string },
  ): CollabSessionResponseDto {
    const groupDetail = this.getGroup(groupId);
    if (!groupDetail) throw new Error("group_not_found");
    if (groupDetail.members.length === 0) throw new Error("no_members_configured");
    if (!input.projectId || input.projectId <= 0) throw new Error("invalid_project_id");
    const prompt = (input.prompt ?? "").trim();
    if (!prompt) throw new Error("invalid_prompt");

    const title =
      (input.title ?? "").trim() ||
      deriveSessionTitle(prompt) ||
      `[${groupDetail.name}] 协同任务`;
    const now = new Date().toISOString();

    const taskRow = this.appDb.db
      .insert(groupTasks)
      .values({
        groupId,
        title,
        description: "项目工作区协同会话",
        projectId: input.projectId,
        worktreeId: input.worktreeId ?? 0,
        prompt,
        scheduleType: "manual",
        scheduledAt: "",
        cronExpr: "",
        scheduleEnabled: false,
        lastRunAt: "",
        nextRunAt: "",
        lastRunStatus: "idle",
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();

    const nativeSessionId = `gt-${taskRow.id}`;
    const session = this.sessions.indexCollabSession({
      projectId: input.projectId,
      groupId,
      taskId: taskRow.id,
      worktreeId: input.worktreeId ?? 0,
      nativeSessionId,
      title,
      model: groupDetail.orchestratorModel,
    });

    const run = this.flow.startGroupRun(groupId, taskRow.id, "manual", prompt);
    const refreshedTask = this.appDb.db
      .select()
      .from(groupTasks)
      .where(eq(groupTasks.id, taskRow.id))
      .get()!;
    this.sessions.touchCollabSession(nativeSessionId, title, "active");

    return {
      session,
      task: toTaskDto(refreshedTask),
      run,
    };
  }

  getCollabSessionContext(sessionId: string): CollabSessionContextDto {
    const sess = this.sessions.getCollabSession(sessionId);
    if (!sess) throw new Error("collab_session_not_found");
    if (!sess.nativeSessionId.startsWith("gt-")) throw new Error("collab_session_not_found");
    const taskId = Number(sess.nativeSessionId.slice(3));
    if (!Number.isInteger(taskId) || taskId <= 0) throw new Error("collab_session_not_found");

    const taskRow = this.appDb.db
      .select()
      .from(groupTasks)
      .where(and(eq(groupTasks.id, taskId)))
      .get();
    if (!taskRow) throw new Error("collab_session_not_found");

    const groupDetail = this.getGroup(taskRow.groupId);
    if (!groupDetail) throw new Error("collab_session_not_found");

    const runs = this.flow.listRunsByTask(taskRow.id);
    const activeRun =
      runs.find((r) => r.status === "running" || r.status === "waiting_user") ?? runs[0] ?? null;

    return {
      session: sess,
      group: groupDetail,
      task: toTaskDto(taskRow),
      runs,
      activeRun,
    };
  }
}
