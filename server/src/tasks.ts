import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { CronExpressionParser } from "cron-parser";
import { z } from "zod";
import { AppError } from "./errors.js";
import type {
  BrowserSessionRecord,
  ScheduledTask,
  TaskModelRole,
  TaskNotifyPolicy,
  TaskResultPolicy,
  TaskRun,
  TaskRunFinding,
  TaskRunObservation,
  TaskScheduleType,
  TaskStatus,
  WorkspaceKey,
} from "./types.js";

export const taskSourceSchema = z.object({
  id: z.string().default(() => randomUUID()),
  label: z.string().trim().min(1).max(100),
  url: z.string().url().max(1000),
  sessionId: z.string().min(1).max(100),
  allowedOrigins: z.array(z.string().url()).max(10).default([]),
  freshnessHours: z.number().int().min(1).max(168).optional(),
});

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(120),
  instructions: z.string().trim().min(1).max(8000),
  scheduleType: z
    .enum(["one_off", "daily", "weekdays", "weekly"])
    .default("daily"),
  scheduleTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:mm (e.g. 08:00)")
    .default("08:00"),
  timezone: z.string().min(1).max(50).default("Europe/Oslo"),
  modelRole: z.enum(["main", "economy", "briefing"]).default("main"),
  maxRuntimeSeconds: z.number().int().min(30).max(1800).default(300),
  maxToolSteps: z.number().int().min(5).max(100).default(40),
  maxSpendUsd: z.number().positive().max(5).default(0.25),
  resultPolicy: z.enum(["all", "changes_only"]).default("all"),
  notifyPolicy: z.enum(["in_app", "none"]).default("in_app"),
  sources: z.array(taskSourceSchema).max(10).default([]),
  upstreamTaskIds: z.array(z.string().uuid()).max(10).default([]),
  activate: z.boolean().default(false),
  createdByTurnId: z.string().uuid().optional(),
});

export type CreateTaskInput = z.input<typeof createTaskSchema>;

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  instructions: z.string().trim().min(1).max(8000).optional(),
  scheduleType: z.enum(["one_off", "daily", "weekdays", "weekly"]).optional(),
  scheduleTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:mm (e.g. 08:00)")
    .optional(),
  timezone: z.string().min(1).max(50).optional(),
  modelRole: z.enum(["main", "economy", "briefing"]).optional(),
  maxRuntimeSeconds: z.number().int().min(30).max(1800).optional(),
  maxToolSteps: z.number().int().min(5).max(100).optional(),
  maxSpendUsd: z.number().positive().max(5).optional(),
  resultPolicy: z.enum(["all", "changes_only"]).optional(),
  notifyPolicy: z.enum(["in_app", "none"]).optional(),
  sources: z.array(taskSourceSchema).max(10).optional(),
  upstreamTaskIds: z.array(z.string().uuid()).max(10).optional(),
  expectedRevision: z.number().int().positive().optional(),
  reapprove: z.boolean().default(false),
});

export type UpdateTaskInput = z.input<typeof updateTaskSchema>;

export function calculateNextTaskRun(
  scheduleType: TaskScheduleType,
  scheduleTime: string,
  timezone: string,
  from = new Date(),
): string | null {
  const [hourStr, minuteStr] = scheduleTime.split(":");
  const hour = parseInt(hourStr, 10);
  const minute = parseInt(minuteStr, 10);

  if (scheduleType === "one_off") {
    // Today at hour:minute in timezone
    try {
      const todayCron = CronExpressionParser.parse(
        `${minute} ${hour} * * *`,
        { currentDate: from, tz: timezone },
      );
      return todayCron.next().toISOString();
    } catch {
      return null;
    }
  }

  let cronPattern: string;
  if (scheduleType === "daily") {
    cronPattern = `${minute} ${hour} * * *`;
  } else if (scheduleType === "weekdays") {
    cronPattern = `${minute} ${hour} * * 1-5`;
  } else if (scheduleType === "weekly") {
    cronPattern = `${minute} ${hour} * * 1`; // Monday
  } else {
    cronPattern = `${minute} ${hour} * * *`;
  }

  try {
    const cron = CronExpressionParser.parse(cronPattern, {
      currentDate: from,
      tz: timezone,
    });
    return cron.next().toISOString();
  } catch {
    return null;
  }
}

export const briefingPreset: CreateTaskInput = {
  title: "Morning Briefing",
  instructions:
    "Review approved sources: examine recent task reports, upcoming calendar or agenda items, new emails, and active reminders. Summarize key priorities, deadlines, and notable updates.",
  scheduleType: "daily",
  scheduleTime: "08:00",
  timezone: "Europe/Oslo",
  modelRole: "briefing",
  resultPolicy: "all",
  notifyPolicy: "in_app",
  maxRuntimeSeconds: 300,
  maxToolSteps: 40,
  maxSpendUsd: 0.35,
  sources: [],
  upstreamTaskIds: [],
  activate: false,
};

export class TaskService {
  onChange: (workspace: WorkspaceKey) => void = () => {};
  onAbort: (taskId: string) => void = () => {};

  constructor(private readonly database: Database.Database) {}

  recover(): void {
    const now = new Date().toISOString();
    this.database
      .prepare(
        "UPDATE task_runs SET status = 'interrupted', finished_at = ?, error = 'Host restarted' WHERE status = 'running'",
      )
      .run(now);
    this.database
      .prepare(
        "UPDATE scheduled_tasks SET last_status = 'interrupted' WHERE last_status = 'running'",
      )
      .run();
  }

  // ----------------------------------------------------
  // Browser Sessions
  // ----------------------------------------------------

  listBrowserSessions(workspaceId: WorkspaceKey): BrowserSessionRecord[] {
    const rows = this.database
      .prepare(
        "SELECT * FROM browser_sessions WHERE workspace_id = ? ORDER BY created_at DESC",
      )
      .all(workspaceId) as Record<string, string>[];
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id as WorkspaceKey,
      label: r.label,
      channel: r.channel as "chromium" | "msedge",
      startUrl: r.start_url,
      status: r.status as "needs_user" | "ready",
      lastLoginAt: r.last_login_at || null,
      createdAt: r.created_at,
    }));
  }

  getBrowserSession(
    workspaceId: WorkspaceKey,
    id: string,
  ): BrowserSessionRecord {
    const r = this.database
      .prepare(
        "SELECT * FROM browser_sessions WHERE id = ? AND workspace_id = ?",
      )
      .get(id, workspaceId) as Record<string, string> | undefined;
    if (!r) throw new AppError(404, "Browser session not found in workspace");
    return {
      id: r.id,
      workspaceId: r.workspace_id as WorkspaceKey,
      label: r.label,
      channel: r.channel as "chromium" | "msedge",
      startUrl: r.start_url,
      status: r.status as "needs_user" | "ready",
      lastLoginAt: r.last_login_at || null,
      createdAt: r.created_at,
    };
  }

  createBrowserSession(
    workspaceId: WorkspaceKey,
    input: {
      label: string;
      channel?: "chromium" | "msedge";
      startUrl: string;
    },
  ): BrowserSessionRecord {
    const id = randomUUID();
    const label = input.label.trim();
    if (!label) throw new AppError(400, "Session label is required");
    const channel = input.channel ?? "chromium";
    const startUrl = input.startUrl.trim();
    new URL(startUrl); // validate format

    const now = new Date().toISOString();
    this.database
      .prepare(
        "INSERT INTO browser_sessions (id, workspace_id, label, channel, start_url, status, last_login_at, created_at) VALUES (?, ?, ?, ?, ?, 'needs_user', NULL, ?)",
      )
      .run(id, workspaceId, label, channel, startUrl, now);

    this.onChange(workspaceId);
    return this.getBrowserSession(workspaceId, id);
  }

  updateBrowserSession(
    workspaceId: WorkspaceKey,
    id: string,
    input: {
      label?: string;
      channel?: "chromium" | "msedge";
      startUrl?: string;
      status?: "needs_user" | "ready";
    },
  ): BrowserSessionRecord {
    const existing = this.getBrowserSession(workspaceId, id);
    const label = input.label !== undefined ? input.label.trim() : existing.label;
    const channel = input.channel ?? existing.channel;
    const startUrl =
      input.startUrl !== undefined ? input.startUrl.trim() : existing.startUrl;
    if (startUrl) new URL(startUrl);
    const status = input.status ?? existing.status;
    const lastLoginAt =
      status === "ready" ? new Date().toISOString() : existing.lastLoginAt;

    this.database
      .prepare(
        "UPDATE browser_sessions SET label = ?, channel = ?, start_url = ?, status = ?, last_login_at = ? WHERE id = ? AND workspace_id = ?",
      )
      .run(label, channel, startUrl, status, lastLoginAt, id, workspaceId);

    this.onChange(workspaceId);
    return this.getBrowserSession(workspaceId, id);
  }

  deleteBrowserSession(workspaceId: WorkspaceKey, id: string): void {
    this.getBrowserSession(workspaceId, id);
    this.database
      .prepare(
        "DELETE FROM browser_sessions WHERE id = ? AND workspace_id = ?",
      )
      .run(id, workspaceId);
    this.onChange(workspaceId);
  }

  // ----------------------------------------------------
  // Scheduled Tasks
  // ----------------------------------------------------

  listTasks(workspaceId: WorkspaceKey): ScheduledTask[] {
    const rows = this.database
      .prepare(
        "SELECT * FROM scheduled_tasks WHERE workspace_id = ? AND status != 'archived' ORDER BY created_at DESC",
      )
      .all(workspaceId) as Record<string, unknown>[];
    return rows.map((r) => this.mapTask(r));
  }

  getTask(workspaceId: WorkspaceKey, id: string): ScheduledTask {
    const r = this.database
      .prepare("SELECT * FROM scheduled_tasks WHERE id = ? AND workspace_id = ?")
      .get(id, workspaceId) as Record<string, unknown> | undefined;
    if (!r) throw new AppError(404, "Scheduled task not found in workspace");
    return this.mapTask(r);
  }

  createTask(
    workspaceId: WorkspaceKey,
    rawInput: CreateTaskInput,
  ): ScheduledTask {
    const input = createTaskSchema.parse(rawInput);
    const id = randomUUID();
    const now = new Date();
    const nowIso = now.toISOString();

    const status: TaskStatus = input.activate ? "scheduled" : "draft";
    const nextRun = input.activate
      ? calculateNextTaskRun(
          input.scheduleType,
          input.scheduleTime,
          input.timezone,
          now,
        )
      : null;
    const activeGrantRevision = input.activate ? 1 : null;

    this.database
      .prepare(
        `INSERT INTO scheduled_tasks (
          id, workspace_id, title, instructions, kind, status,
          schedule_type, schedule_time, timezone, model_role,
          max_runtime_seconds, max_tool_steps, max_spend_usd,
          result_policy, notify_policy, sources, upstream_task_ids,
          revision, active_grant_revision, next_run, last_run,
          last_status, created_at, created_by_turn_id
        ) VALUES (
          ?, ?, ?, ?, 'browser_agent', ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?,
          1, ?, ?, NULL,
          NULL, ?, ?
        )`,
      )
      .run(
        id,
        workspaceId,
        input.title,
        input.instructions,
        status,
        input.scheduleType,
        input.scheduleTime,
        input.timezone,
        input.modelRole,
        input.maxRuntimeSeconds,
        input.maxToolSteps,
        input.maxSpendUsd,
        input.resultPolicy,
        input.notifyPolicy,
        JSON.stringify(input.sources),
        JSON.stringify(input.upstreamTaskIds),
        activeGrantRevision,
        nextRun,
        nowIso,
        input.createdByTurnId ?? null,
      );

    this.onChange(workspaceId);
    return this.getTask(workspaceId, id);
  }

  updateTask(
    workspaceId: WorkspaceKey,
    id: string,
    rawInput: UpdateTaskInput,
  ): ScheduledTask {
    const task = this.getTask(workspaceId, id);
    const input = updateTaskSchema.parse(rawInput);

    if (
      input.expectedRevision !== undefined &&
      task.revision !== input.expectedRevision
    ) {
      throw new AppError(
        409,
        `Task was modified concurrently (expected revision ${input.expectedRevision}, current is ${task.revision})`,
      );
    }

    const title = input.title ?? task.title;
    const instructions = input.instructions ?? task.instructions;
    const scheduleType = input.scheduleType ?? task.scheduleType;
    const scheduleTime = input.scheduleTime ?? task.scheduleTime;
    const timezone = input.timezone ?? task.timezone;
    const modelRole = input.modelRole ?? task.modelRole;
    const maxRuntimeSeconds =
      input.maxRuntimeSeconds ?? task.maxRuntimeSeconds;
    const maxToolSteps = input.maxToolSteps ?? task.maxToolSteps;
    const maxSpendUsd = input.maxSpendUsd ?? task.maxSpendUsd;
    const resultPolicy = input.resultPolicy ?? task.resultPolicy;
    const notifyPolicy = input.notifyPolicy ?? task.notifyPolicy;
    const sources = input.sources ?? task.sources;
    const upstreamTaskIds = input.upstreamTaskIds ?? task.upstreamTaskIds;

    const criticalChanged =
      instructions !== task.instructions ||
      modelRole !== task.modelRole ||
      maxSpendUsd !== task.maxSpendUsd ||
      JSON.stringify(sources) !== JSON.stringify(task.sources);

    const newRevision = task.revision + 1;

    let newStatus = task.status;
    let newActiveGrantRevision = task.activeGrantRevision;

    if (criticalChanged) {
      if (input.reapprove) {
        newActiveGrantRevision = newRevision;
      } else if (task.status === "scheduled") {
        newStatus = "draft";
        newActiveGrantRevision = null;
        this.onAbort(id);
      }
    }

    const nextRun =
      newStatus === "scheduled"
        ? calculateNextTaskRun(scheduleType, scheduleTime, timezone, new Date())
        : null;

    this.database
      .prepare(
        `UPDATE scheduled_tasks SET
          title = ?, instructions = ?, schedule_type = ?, schedule_time = ?, timezone = ?,
          model_role = ?, max_runtime_seconds = ?, max_tool_steps = ?, max_spend_usd = ?,
          result_policy = ?, notify_policy = ?, sources = ?, upstream_task_ids = ?,
          revision = ?, active_grant_revision = ?, status = ?, next_run = ?
        WHERE id = ? AND workspace_id = ?`,
      )
      .run(
        title,
        instructions,
        scheduleType,
        scheduleTime,
        timezone,
        modelRole,
        maxRuntimeSeconds,
        maxToolSteps,
        maxSpendUsd,
        resultPolicy,
        notifyPolicy,
        JSON.stringify(sources),
        JSON.stringify(upstreamTaskIds),
        newRevision,
        newActiveGrantRevision,
        newStatus,
        nextRun,
        id,
        workspaceId,
      );

    this.onChange(workspaceId);
    return this.getTask(workspaceId, id);
  }

  activateTask(workspaceId: WorkspaceKey, id: string): ScheduledTask {
    const task = this.getTask(workspaceId, id);
    const nextRun = calculateNextTaskRun(
      task.scheduleType,
      task.scheduleTime,
      task.timezone,
      new Date(),
    );

    this.database
      .prepare(
        `UPDATE scheduled_tasks SET
          status = 'scheduled',
          active_grant_revision = revision,
          next_run = ?
        WHERE id = ? AND workspace_id = ?`,
      )
      .run(nextRun, id, workspaceId);

    this.onChange(workspaceId);
    return this.getTask(workspaceId, id);
  }

  pauseTask(workspaceId: WorkspaceKey, id: string): ScheduledTask {
    this.getTask(workspaceId, id);
    this.onAbort(id);

    this.database
      .prepare(
        "UPDATE scheduled_tasks SET status = 'paused', next_run = NULL WHERE id = ? AND workspace_id = ?",
      )
      .run(id, workspaceId);

    this.onChange(workspaceId);
    return this.getTask(workspaceId, id);
  }

  resumeTask(workspaceId: WorkspaceKey, id: string): ScheduledTask {
    const task = this.getTask(workspaceId, id);
    if (!task.activeGrantRevision) {
      throw new AppError(
        400,
        "Task has never been activated with an owner grant; select Activate to approve it",
      );
    }

    const nextRun = calculateNextTaskRun(
      task.scheduleType,
      task.scheduleTime,
      task.timezone,
      new Date(),
    );

    this.database
      .prepare(
        "UPDATE scheduled_tasks SET status = 'scheduled', next_run = ? WHERE id = ? AND workspace_id = ?",
      )
      .run(nextRun, id, workspaceId);

    this.onChange(workspaceId);
    return this.getTask(workspaceId, id);
  }

  archiveTask(workspaceId: WorkspaceKey, id: string): ScheduledTask {
    this.getTask(workspaceId, id);
    this.onAbort(id);

    this.database
      .prepare(
        "UPDATE scheduled_tasks SET status = 'archived', next_run = NULL WHERE id = ? AND workspace_id = ?",
      )
      .run(id, workspaceId);

    this.onChange(workspaceId);
    return this.getTask(workspaceId, id);
  }

  deleteTask(workspaceId: WorkspaceKey, id: string): void {
    this.getTask(workspaceId, id);
    this.onAbort(id);

    this.database.transaction(() => {
      this.database
        .prepare(
          "DELETE FROM task_runs WHERE task_id = ? AND workspace_id = ?",
        )
        .run(id, workspaceId);
      this.database
        .prepare(
          "DELETE FROM scheduled_tasks WHERE id = ? AND workspace_id = ?",
        )
        .run(id, workspaceId);
    })();

    this.onChange(workspaceId);
  }

  // ----------------------------------------------------
  // Task Runs
  // ----------------------------------------------------

  listTaskRuns(
    workspaceId: WorkspaceKey,
    taskId: string,
    limit = 20,
  ): TaskRun[] {
    const rows = this.database
      .prepare(
        "SELECT * FROM task_runs WHERE task_id = ? AND workspace_id = ? ORDER BY started_at DESC LIMIT ?",
      )
      .all(taskId, workspaceId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapRun(r));
  }

  getTaskRun(workspaceId: WorkspaceKey, runId: string): TaskRun {
    const r = this.database
      .prepare("SELECT * FROM task_runs WHERE id = ? AND workspace_id = ?")
      .get(runId, workspaceId) as Record<string, unknown> | undefined;
    if (!r) throw new AppError(404, "Task run record not found");
    return this.mapRun(r);
  }

  claimRun(
    workspaceId: WorkspaceKey,
    taskId: string,
    scheduledSlot: string | null,
    triggerType: "scheduled" | "manual",
  ): TaskRun {
    const task = this.getTask(workspaceId, taskId);
    if (triggerType === "scheduled" && task.status !== "scheduled") {
      throw new AppError(409, "Task is not in scheduled state");
    }
    if (!task.activeGrantRevision) {
      throw new AppError(403, "Task has no active approval grant");
    }

    const running = this.database
      .prepare(
        "SELECT id FROM task_runs WHERE task_id = ? AND status = 'running'",
      )
      .get(taskId);
    if (running) {
      throw new AppError(409, "A run is already active for this task");
    }

    const runId = randomUUID();
    const operationId = `task_run:${taskId}:${scheduledSlot ?? randomUUID()}`;
    const now = new Date().toISOString();

    this.database
      .prepare(
        `INSERT INTO task_runs (
          id, task_id, workspace_id, scheduled_slot, trigger_type,
          status, grant_revision, operation_id, summary, findings,
          observations, changed, error, usage_pence, started_at,
          finished_at, created_at
        ) VALUES (
          ?, ?, ?, ?, ?,
          'running', ?, ?, NULL, NULL,
          NULL, 1, NULL, 0, ?,
          NULL, ?
        )`,
      )
      .run(
        runId,
        taskId,
        workspaceId,
        scheduledSlot,
        triggerType,
        task.activeGrantRevision,
        operationId,
        now,
        now,
      );

    this.database
      .prepare(
        "UPDATE scheduled_tasks SET last_run = ?, last_status = 'running' WHERE id = ?",
      )
      .run(now, taskId);

    this.onChange(workspaceId);
    return this.getTaskRun(workspaceId, runId);
  }

  completeRun(
    workspaceId: WorkspaceKey,
    runId: string,
    result: {
      summary: string;
      findings?: TaskRunFinding[];
      observations?: TaskRunObservation[];
      changed?: boolean;
      usagePence?: number;
    },
  ): TaskRun {
    const run = this.getTaskRun(workspaceId, runId);
    const task = this.getTask(workspaceId, run.taskId);
    const now = new Date();
    const nowIso = now.toISOString();

    const nextRun =
      task.status === "scheduled"
        ? calculateNextTaskRun(
            task.scheduleType,
            task.scheduleTime,
            task.timezone,
            now,
          )
        : null;

    this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE task_runs SET
            status = 'completed',
            summary = ?,
            findings = ?,
            observations = ?,
            changed = ?,
            usage_pence = ?,
            finished_at = ?
          WHERE id = ? AND workspace_id = ?`,
        )
        .run(
          result.summary,
          result.findings ? JSON.stringify(result.findings) : null,
          result.observations ? JSON.stringify(result.observations) : null,
          result.changed !== false ? 1 : 0,
          result.usagePence ?? 0,
          nowIso,
          runId,
          workspaceId,
        );

      this.database
        .prepare(
          "UPDATE scheduled_tasks SET last_run = ?, last_status = 'completed', next_run = ? WHERE id = ?",
        )
        .run(nowIso, nextRun, run.taskId);
    })();

    this.onChange(workspaceId);
    return this.getTaskRun(workspaceId, runId);
  }

  failRun(
    workspaceId: WorkspaceKey,
    runId: string,
    error: string,
    isInterrupted = false,
  ): TaskRun {
    const run = this.getTaskRun(workspaceId, runId);
    const task = this.getTask(workspaceId, run.taskId);
    const now = new Date();
    const nowIso = now.toISOString();
    const status = isInterrupted ? "interrupted" : "failed";

    const nextRun =
      task.status === "scheduled"
        ? calculateNextTaskRun(
            task.scheduleType,
            task.scheduleTime,
            task.timezone,
            now,
          )
        : null;

    this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE task_runs SET
            status = ?,
            error = ?,
            finished_at = ?
          WHERE id = ? AND workspace_id = ?`,
        )
        .run(status, error, nowIso, runId, workspaceId);

      this.database
        .prepare(
          "UPDATE scheduled_tasks SET last_run = ?, last_status = ?, next_run = ? WHERE id = ?",
        )
        .run(nowIso, status, nextRun, run.taskId);
    })();

    this.onChange(workspaceId);
    return this.getTaskRun(workspaceId, runId);
  }

  // ----------------------------------------------------
  // Internal Mapping Helpers
  // ----------------------------------------------------

  private mapTask(r: Record<string, unknown>): ScheduledTask {
    return {
      id: String(r.id),
      workspaceId: r.workspace_id as WorkspaceKey,
      title: String(r.title),
      instructions: String(r.instructions),
      kind: "browser_agent",
      status: r.status as TaskStatus,
      scheduleType: r.schedule_type as TaskScheduleType,
      scheduleTime: String(r.schedule_time),
      timezone: String(r.timezone),
      modelRole: r.model_role as TaskModelRole,
      maxRuntimeSeconds: Number(r.max_runtime_seconds),
      maxToolSteps: Number(r.max_tool_steps),
      maxSpendUsd: Number(r.max_spend_usd),
      resultPolicy: r.result_policy as TaskResultPolicy,
      notifyPolicy: r.notify_policy as TaskNotifyPolicy,
      sources: JSON.parse(String(r.sources || "[]")),
      upstreamTaskIds: JSON.parse(String(r.upstream_task_ids || "[]")),
      revision: Number(r.revision),
      activeGrantRevision:
        r.active_grant_revision !== null
          ? Number(r.active_grant_revision)
          : null,
      nextRun: r.next_run ? String(r.next_run) : null,
      lastRun: r.last_run ? String(r.last_run) : null,
      lastStatus: r.last_status ? String(r.last_status) : null,
      createdAt: String(r.created_at),
      createdByTurnId: r.created_by_turn_id ? String(r.created_by_turn_id) : null,
    };
  }

  private mapRun(r: Record<string, unknown>): TaskRun {
    return {
      id: String(r.id),
      taskId: String(r.task_id),
      workspaceId: r.workspace_id as WorkspaceKey,
      scheduledSlot: r.scheduled_slot ? String(r.scheduled_slot) : null,
      triggerType: r.trigger_type as "scheduled" | "manual",
      status: r.status as TaskRun["status"],
      grantRevision: Number(r.grant_revision),
      operationId: String(r.operation_id),
      summary: r.summary ? String(r.summary) : null,
      findings: r.findings ? JSON.parse(String(r.findings)) : null,
      observations: r.observations ? JSON.parse(String(r.observations)) : null,
      changed: Boolean(r.changed),
      error: r.error ? String(r.error) : null,
      usagePence: Number(r.usage_pence || 0),
      startedAt: String(r.started_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      createdAt: String(r.created_at),
    };
  }
}
