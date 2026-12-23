import { desc, eq } from "drizzle-orm";
import { taskRuns, tasks, type AppDb } from "../../db/index.ts";
import type { UnifiedEventBus } from "../events/bus.ts";
import type { CodingSessionService } from "../sessions/service.ts";
import { computeTaskNextRunAt, validateCronExpr } from "./scheduler.ts";

export interface TaskDto {
  id: number;
  title: string;
  description: string;
  taskType: "standard";
  projectId: number;
  worktreeId: number;
  backend: string;
  model: string;
  promptTemplate: string;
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

export interface TaskRunDto {
  id: number;
  taskId: number;
  sessionId: string;
  triggerType: "manual" | "once" | "cron";
  status: "running" | "success" | "failed";
  prompt: string;
  error?: string;
  triggeredAt: string;
  finishedAt?: string;
  createdAt: string;
}

export class TaskService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private runningTaskIds = new Set<number>();
  private shutdownController = new AbortController();

  constructor(
    private readonly appDb: AppDb,
    private readonly sessions: CodingSessionService,
    private readonly bus: UnifiedEventBus,
  ) {}

  startScheduler(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tickScheduler();
    }, 15_000);
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  reconcileOrphans(): number {
    const now = new Date().toISOString();
    const staleRuns = this.appDb.db
      .select()
      .from(taskRuns)
      .where(eq(taskRuns.status, "running"))
      .all();
    for (const r of staleRuns) {
      this.appDb.db
        .update(taskRuns)
        .set({ status: "failed", error: "interrupted", finishedAt: now })
        .where(eq(taskRuns.id, r.id))
        .run();
      this.appDb.db
        .update(tasks)
        .set({ lastRunStatus: "failed", updatedAt: now })
        .where(eq(tasks.id, r.taskId))
        .run();
    }
    return staleRuns.length;
  }

  stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.shutdownController.abort();
    this.shutdownController = new AbortController();
  }

  private async tickScheduler(): Promise<void> {
    const nowMs = Date.now();
    const rows = this.appDb.db.select().from(tasks).all();
    for (const row of rows) {
      if (row.status !== "active" || !row.scheduleEnabled) continue;
      if (row.scheduleType !== "once" && row.scheduleType !== "cron") continue;
      if (!row.nextRunAt) continue;
      const dueMs = Date.parse(row.nextRunAt);
      if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;
      if (this.runningTaskIds.has(row.id)) continue;

      try {
        this.triggerTask(row.id, row.scheduleType as "once" | "cron");
      } catch (err) {
        console.error(`[tasks] scheduled trigger failed for task #${row.id}:`, err);
      }
    }
  }

  private toDto(row: typeof tasks.$inferSelect): TaskDto {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      taskType: "standard",
      projectId: row.projectId,
      worktreeId: row.worktreeId,
      backend: row.backend,
      model: row.model,
      promptTemplate: row.promptTemplate,
      scheduleType: (row.scheduleType as TaskDto["scheduleType"]) || "manual",
      ...(row.scheduledAt ? { scheduledAt: row.scheduledAt } : {}),
      ...(row.cronExpr ? { cronExpr: row.cronExpr } : {}),
      scheduleEnabled: row.scheduleEnabled,
      ...(row.lastRunAt ? { lastRunAt: row.lastRunAt } : {}),
      ...(row.nextRunAt ? { nextRunAt: row.nextRunAt } : {}),
      lastRunStatus: (row.lastRunStatus as TaskDto["lastRunStatus"]) || "idle",
      status: (row.status as TaskDto["status"]) || "active",
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunDto(row: typeof taskRuns.$inferSelect): TaskRunDto {
    return {
      id: row.id,
      taskId: row.taskId,
      sessionId: row.sessionId,
      triggerType: (row.triggerType as TaskRunDto["triggerType"]) || "manual",
      status: (row.status as TaskRunDto["status"]) || "running",
      prompt: row.prompt,
      ...(row.error ? { error: row.error } : {}),
      triggeredAt: row.triggeredAt,
      ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
      createdAt: row.createdAt,
    };
  }

  listTasks(filter?: {
    projectId?: number;
    status?: string;
    keyword?: string;
  }): TaskDto[] {
    let rows = this.appDb.db.select().from(tasks).orderBy(desc(tasks.updatedAt)).all();
    if (filter?.projectId && filter.projectId > 0) {
      rows = rows.filter((r) => r.projectId === filter.projectId);
    }
    if (filter?.status) {
      rows = rows.filter((r) => r.status === filter.status);
    }
    if (filter?.keyword?.trim()) {
      const kw = filter.keyword.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          r.title.toLowerCase().includes(kw) ||
          r.description.toLowerCase().includes(kw) ||
          r.promptTemplate.toLowerCase().includes(kw),
      );
    }
    return rows.map((r) => this.toDto(r));
  }

  getTask(id: number): TaskDto | null {
    const row = this.appDb.db.select().from(tasks).where(eq(tasks.id, id)).get();
    return row ? this.toDto(row) : null;
  }

  createTask(input: {
    title: string;
    description?: string;
    projectId: number;
    worktreeId?: number;
    backend?: string;
    model?: string;
    promptTemplate: string;
    scheduleType?: "manual" | "once" | "cron";
    scheduledAt?: string;
    cronExpr?: string;
    scheduleEnabled?: boolean;
  }): TaskDto {
    const title = (input.title ?? "").trim();
    if (!title) throw new Error("title_required");
    if (!input.projectId || input.projectId <= 0) throw new Error("project_required");
    const scheduleType = input.scheduleType || "manual";
    if (scheduleType === "cron" && input.cronExpr && !validateCronExpr(input.cronExpr)) {
      throw new Error("invalid_cron_expr");
    }

    const scheduleEnabled = Boolean(input.scheduleEnabled && scheduleType !== "manual");
    const nextRunAt = computeTaskNextRunAt({
      scheduleType,
      scheduledAt: input.scheduledAt,
      cronExpr: input.cronExpr,
      scheduleEnabled,
      status: "active",
    });

    const now = new Date().toISOString();
    const inserted = this.appDb.db
      .insert(tasks)
      .values({
        title,
        description: (input.description ?? "").trim(),
        taskType: "standard",
        projectId: input.projectId,
        worktreeId: Number(input.worktreeId) || 0,
        backend: (input.backend || "builtin").trim(),
        model: (input.model ?? "").trim(),
        promptTemplate: input.promptTemplate ?? "",
        scheduleType,
        scheduledAt: input.scheduledAt ?? "",
        cronExpr: (input.cronExpr ?? "").trim(),
        scheduleEnabled,
        lastRunAt: "",
        nextRunAt,
        lastRunStatus: "idle",
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
    return this.toDto(inserted);
  }

  updateTask(
    id: number,
    input: {
      title?: string;
      description?: string;
      projectId?: number;
      worktreeId?: number;
      backend?: string;
      model?: string;
      promptTemplate?: string;
      scheduleType?: "manual" | "once" | "cron";
      scheduledAt?: string;
      cronExpr?: string;
      scheduleEnabled?: boolean;
      status?: "active" | "disabled";
    },
  ): TaskDto | null {
    const existing = this.appDb.db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!existing) return null;

    const scheduleType = input.scheduleType ?? (existing.scheduleType as "manual" | "once" | "cron");
    const cronExpr = input.cronExpr !== undefined ? input.cronExpr.trim() : existing.cronExpr;
    if (scheduleType === "cron" && cronExpr && !validateCronExpr(cronExpr)) {
      throw new Error("invalid_cron_expr");
    }
    const scheduledAt = input.scheduledAt !== undefined ? input.scheduledAt : existing.scheduledAt;
    const scheduleEnabled =
      input.scheduleEnabled !== undefined
        ? Boolean(input.scheduleEnabled && scheduleType !== "manual")
        : existing.scheduleEnabled;
    const status = input.status ?? (existing.status as "active" | "disabled");

    const nextRunAt = computeTaskNextRunAt({
      scheduleType,
      scheduledAt,
      cronExpr,
      scheduleEnabled,
      status,
    });

    const now = new Date().toISOString();
    const updated = this.appDb.db
      .update(tasks)
      .set({
        title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
        description: input.description !== undefined ? input.description.trim() : existing.description,
        projectId: input.projectId !== undefined ? Number(input.projectId) || existing.projectId : existing.projectId,
        worktreeId: input.worktreeId !== undefined ? Number(input.worktreeId) || 0 : existing.worktreeId,
        backend: input.backend !== undefined ? input.backend.trim() || existing.backend : existing.backend,
        model: input.model !== undefined ? input.model.trim() : existing.model,
        promptTemplate: input.promptTemplate !== undefined ? input.promptTemplate : existing.promptTemplate,
        scheduleType,
        scheduledAt,
        cronExpr,
        scheduleEnabled,
        nextRunAt,
        status,
        updatedAt: now,
      })
      .where(eq(tasks.id, id))
      .returning()
      .get();

    return this.toDto(updated);
  }

  deleteTask(id: number): boolean {
    const res = this.appDb.db.delete(tasks).where(eq(tasks.id, id)).returning().all();
    return res.length > 0;
  }

  triggerTask(id: number, triggerType: "manual" | "once" | "cron" = "manual"): TaskRunDto {
    const task = this.appDb.db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!task) throw new Error("not_found");

    const now = new Date().toISOString();
    const prompt = task.promptTemplate.trim() || task.title;
    let sessionId = "";
    let status: "running" | "success" | "failed" = "running";
    let errorMsg = "";

    this.runningTaskIds.add(id);
    try {
      const created = this.sessions.createSession(task.projectId, {
        backend: task.backend || "builtin",
        worktreeId: task.worktreeId || undefined,
        title: `[任务] ${task.title}`,
        model: task.model || undefined,
        message: prompt,
      });
      sessionId = created.session.id;
      if (created.messageError) {
        status = "failed";
        errorMsg = created.messageError;
      }
    } catch (err) {
      status = "failed";
      errorMsg = err instanceof Error ? err.message : String(err);
    }

    if (status === "failed") {
      this.runningTaskIds.delete(id);
    }

    const finishedAt = status === "running" ? "" : new Date().toISOString();
    const run = this.appDb.db
      .insert(taskRuns)
      .values({
        taskId: task.id,
        sessionId,
        triggerType,
        status,
        prompt,
        error: errorMsg,
        triggeredAt: now,
        finishedAt,
        createdAt: now,
      })
      .returning()
      .get();

    // Update task lastRunAt, lastRunStatus, and nextRunAt (disable once schedule after firing)
    const nextScheduleEnabled = task.scheduleType === "once" && triggerType === "once" ? false : task.scheduleEnabled;
    const nextRunAt = computeTaskNextRunAt({
      scheduleType: task.scheduleType,
      scheduledAt: task.scheduledAt,
      cronExpr: task.cronExpr,
      scheduleEnabled: nextScheduleEnabled,
      status: task.status,
    });

    this.appDb.db
      .update(tasks)
      .set({
        lastRunAt: now,
        lastRunStatus: status,
        scheduleEnabled: nextScheduleEnabled,
        nextRunAt,
        updatedAt: now,
      })
      .where(eq(tasks.id, task.id))
      .run();

    const dto = this.toRunDto(run);
    this.bus.publish("tasks", String(task.id), "task_run", dto);

    if (status === "running" && sessionId) {
      void this.trackTaskRun(task.id, task.projectId, run.id, sessionId);
    }

    return dto;
  }

  private async trackTaskRun(
    taskId: number,
    projectId: number,
    runId: number,
    sessionId: string,
  ): Promise<void> {
    let finalStatus: "success" | "failed" = "failed";
    let errorMsg = "";
    try {
      const res = await this.sessions.waitForTurn(projectId, sessionId, {
        timeoutMs: 30 * 60_000,
        autoResolveInteractions: true,
        signal: this.shutdownController.signal,
      });
      finalStatus = res.status === "completed" ? "success" : "failed";
      if (res.error) errorMsg = res.error;
    } catch (err) {
      finalStatus = "failed";
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      this.runningTaskIds.delete(taskId);
    }

    if (this.shutdownController.signal.aborted) {
      return;
    }

    const finishedAt = new Date().toISOString();
    try {
      const updated = this.appDb.db
        .update(taskRuns)
        .set({
          status: finalStatus,
          error: errorMsg,
          finishedAt,
        })
        .where(eq(taskRuns.id, runId))
        .returning()
        .get();
      this.appDb.db
        .update(tasks)
        .set({
          lastRunStatus: finalStatus,
          updatedAt: finishedAt,
        })
        .where(eq(tasks.id, taskId))
        .run();
      if (updated) {
        this.bus.publish("tasks", String(taskId), "task_run", this.toRunDto(updated));
      }
    } catch {
      // Ignore DB writes if runtime already closed
    }
  }

  listTaskRuns(taskId: number): TaskRunDto[] {
    const rows = this.appDb.db
      .select()
      .from(taskRuns)
      .where(eq(taskRuns.taskId, taskId))
      .orderBy(desc(taskRuns.id))
      .all();
    return rows.map((r) => this.toRunDto(r));
  }

  listTaskSessionIds(projectId?: number): string[] {
    const allTasks = this.appDb.db.select().from(tasks).all();
    const allowedTaskIds =
      projectId && projectId > 0
        ? new Set(allTasks.filter((t) => t.projectId === projectId).map((t) => t.id))
        : null;
    const runs = this.appDb.db.select().from(taskRuns).all();
    const ids = new Set<string>();
    for (const r of runs) {
      if (!r.sessionId) continue;
      if (allowedTaskIds && !allowedTaskIds.has(r.taskId)) continue;
      ids.add(r.sessionId);
    }
    return Array.from(ids);
  }
}
