import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { nextCheck, type IntegrationService } from "./integrations.js";
import type { WorkspaceKey } from "./types.js";
import type { MemoryService } from "./memory.js";
import type { TaskService } from "./tasks.js";
import type { ScheduledTaskRunner } from "./task-runner.js";
import { AppError } from "./errors.js";
import { z } from "zod";

export class MonitorScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private running?: {
    id: string;
    controller: AbortController;
    done: Promise<unknown>;
  };
  private runningTask?: {
    id: string;
    controller: AbortController;
    done: Promise<unknown>;
  };
  private maintenance?: Promise<void>;
  private lastMaintenance = 0;
  canMaintain: () => boolean = () => true;
  onChange: (workspace: WorkspaceKey) => void = () => {};
  constructor(
    private readonly database: Database.Database,
    private readonly integrations: IntegrationService,
    private readonly memory: MemoryService,
    private readonly tasks?: TaskService,
    private readonly taskRunner?: ScheduledTaskRunner,
  ) {
    integrations.onPause = (id) => {
      if (this.running?.id === id) this.running.controller.abort();
    };
    if (tasks) {
      tasks.onAbort = (taskId) => {
        if (this.runningTask?.id === taskId) {
          this.runningTask.controller.abort();
        }
      };
    }
  }
  jobs(workspace: WorkspaceKey) {
    return this.database
      .prepare(
        "SELECT jobs.*, COALESCE(integrations.workspace_id, reminders.workspace_id) AS workspace_id, reminders.text FROM jobs LEFT JOIN integrations ON integrations.id = jobs.integration_id LEFT JOIN reminders ON reminders.job_id = jobs.id WHERE COALESCE(integrations.workspace_id, reminders.workspace_id) = ? ORDER BY next_run",
      )
      .all(workspace);
  }
  createReminder(
    workspace: WorkspaceKey,
    id: string,
    text: string,
    due: string,
  ) {
    z.uuid().parse(id);
    text = z.string().trim().min(1).max(1000).parse(text);
    const next = new Date(z.iso.datetime().parse(due)).toISOString();
    const existing = this.jobs(workspace).find(
      (row) => (row as { id: string }).id === id,
    ) as { text: string; next_run: string } | undefined;
    if (existing) {
      if (existing.text !== text || existing.next_run !== next)
        throw new AppError(409, "Reminder ID already has another request");
      return existing;
    }
    const pending = this.database
      .prepare(
        "SELECT COUNT(*) AS count FROM reminders JOIN jobs ON jobs.id = reminders.job_id WHERE workspace_id = ? AND status IN ('scheduled', 'paused')",
      )
      .get(workspace) as { count: number };
    if (pending.count >= 100)
      throw new AppError(409, "Workspace reminder limit reached");
    this.database.transaction(() => {
      if (this.database.prepare("SELECT 1 FROM jobs WHERE id = ?").get(id))
        throw new AppError(409, "Reminder ID is unavailable");
      this.database
        .prepare(
          "INSERT INTO jobs VALUES (?, NULL, 'scheduled', ?, NULL, ?, NULL)",
        )
        .run(id, next, `reminder:${workspace}:${id}`);
      this.database
        .prepare("INSERT INTO reminders VALUES (?, ?, ?)")
        .run(id, workspace, text);
    })();
    this.onChange(workspace);
    return this.jobs(workspace).find(
      (row) => (row as { id: string }).id === id,
    );
  }
  controlReminder(
    workspace: WorkspaceKey,
    id: string,
    action: "pause" | "resume" | "cancel",
  ) {
    const job = this.jobs(workspace).find(
      (row) => (row as { id: string }).id === id,
    ) as { integration_id: string | null; status: string } | undefined;
    if (!job || job.integration_id)
      throw new AppError(404, "Reminder not found in workspace");
    if (["completed", "cancelled"].includes(job.status))
      throw new AppError(409, "Reminder has already finished");
    this.database
      .prepare("UPDATE jobs SET status = ? WHERE id = ?")
      .run(
        action === "cancel"
          ? "cancelled"
          : action === "pause"
            ? "paused"
            : "scheduled",
        id,
      );
    this.onChange(workspace);
    return this.jobs(workspace).find(
      (row) => (row as { id: string }).id === id,
    );
  }
  private deliverReminders(now: Date) {
    const due = this.database
      .prepare(
        "SELECT jobs.id, jobs.next_run, reminders.workspace_id, reminders.text FROM jobs JOIN reminders ON reminders.job_id = jobs.id WHERE jobs.status = 'scheduled' AND jobs.next_run <= ? ORDER BY jobs.next_run LIMIT 50",
      )
      .all(now.toISOString()) as {
      id: string;
      next_run: string;
      workspace_id: WorkspaceKey;
      text: string;
    }[];
    this.database.transaction(() => {
      for (const reminder of due) {
        this.database
          .prepare(
            "INSERT OR IGNORE INTO notifications VALUES (?, ?, NULL, ?, '[]', ?, NULL)",
          )
          .run(
            reminder.id,
            reminder.workspace_id,
            `Reminder (due ${reminder.next_run})\n${reminder.text}`,
            now.toISOString(),
          );
        this.database
          .prepare(
            "UPDATE jobs SET status = 'completed', last_run = ?, result = ? WHERE id = ?",
          )
          .run(
            now.toISOString(),
            JSON.stringify({
              delivered: true,
              notificationId: reminder.id,
              reasoningCalls: 0,
            }),
            reminder.id,
          );
      }
    })();
    for (const workspace of new Set(
      due.map((reminder) => reminder.workspace_id),
    ))
      this.onChange(workspace);
  }
  notifications(workspace: WorkspaceKey) {
    return this.database
      .prepare(
        "SELECT * FROM notifications WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100",
      )
      .all(workspace);
  }
  start() {
    if (!this.timer) {
      this.timer = setInterval(() => {
        void this.tick();
      }, 10000);
      this.timer.unref();
    }
  }
  async close() {
    clearInterval(this.timer);
    this.running?.controller.abort();
    this.runningTask?.controller.abort();
    await Promise.allSettled([
      this.running?.done,
      this.runningTask?.done,
      this.maintenance,
    ]);
  }
  async tick(now = new Date()) {
    this.deliverReminders(now);
    if (this.running || this.runningTask || this.maintenance) return;

    // Check due scheduled tasks
    if (this.tasks && this.taskRunner) {
      for (const workspace of ["personal", "lunna"] as const) {
        const dueTask = this.tasks
          .listTasks(workspace)
          .find(
            (t) =>
              t.status === "scheduled" &&
              t.nextRun &&
              t.nextRun <= now.toISOString(),
          );
        if (dueTask) {
          await this.runScheduledTask(
            workspace,
            dueTask.id,
            dueTask.nextRun,
            "scheduled",
          ).catch(() => {});
          return;
        }
      }
    }

    for (const workspace of ["personal", "lunna"] as const) {
      const due = this.integrations
        .list(workspace)
        .find(
          (integration) =>
            ["active", "degraded"].includes(integration.status) &&
            integration.nextRun &&
            integration.nextRun <= now.toISOString(),
        );
      if (due) {
        await this.check(workspace, due.id).catch(() => {});
        return;
      }
    }
    if (this.canMaintain() && Date.now() - this.lastMaintenance >= 60000) {
      this.lastMaintenance = Date.now();
      this.maintenance = (async () => {
        for (const workspace of ["personal", "lunna"] as const)
          await this.memory.maintain(workspace);
      })();
      try {
        await this.maintenance;
      } catch {
      } finally {
        this.maintenance = undefined;
      }
    }
  }

  isTaskRunning(taskId?: string): boolean {
    return taskId
      ? this.runningTask?.id === taskId
      : Boolean(this.runningTask);
  }

  async runScheduledTask(
    workspace: WorkspaceKey,
    taskId: string,
    scheduledSlot: string | null = null,
    triggerType: "scheduled" | "manual" = "manual",
  ) {
    if (!this.tasks || !this.taskRunner) {
      throw new AppError(503, "Task runner is not configured");
    }
    if (this.runningTask) {
      throw new AppError(409, "A scheduled task is already running");
    }

    const controller = new AbortController();
    const done = Promise.resolve()
      .then(() =>
        this.taskRunner!.executeTask(
          workspace,
          taskId,
          scheduledSlot,
          triggerType,
          controller.signal,
        ),
      )
      .finally(() => {
        this.runningTask = undefined;
      });

    this.runningTask = { id: taskId, controller, done };
    return done;
  }
  check(workspace: WorkspaceKey, id: string) {
    const integration = this.integrations.require(workspace, id);
    if (!["active", "degraded"].includes(integration.status))
      throw new AppError(409, "Monitor is not active");
    if (this.running) throw new AppError(409, "Monitor worker is busy");
    const controller = new AbortController();
    const done = Promise.resolve()
      .then(() => this.run(workspace, id, controller.signal))
      .finally(() => {
        this.running = undefined;
      });
    this.running = { id, controller, done };
    return done;
  }
  private async run(workspace: WorkspaceKey, id: string, signal: AbortSignal) {
    const integration = this.integrations.require(workspace, id);
    this.database
      .prepare(
        "UPDATE jobs SET status = 'running', last_run = ? WHERE integration_id = ?",
      )
      .run(new Date().toISOString(), id);
    try {
      const connector = this.integrations.connectors.get(id);
      if (!connector)
        throw new AppError(
          401,
          "Authorised connector unavailable; owner action required",
        );
      const progress = this.database
        .prepare(
          "SELECT continuation FROM poll_progress WHERE integration_id = ?",
        )
        .get(id) as { continuation: string } | undefined;
      const result = await connector.poll(
        progress?.continuation ?? integration.checkpoint,
        AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      );
      signal.throwIfAborted();
      if (result.accountId !== integration.accountId)
        throw new AppError(403, "Connector returned another account");
      const timestamp = new Date().toISOString();
      const receipt = this.database.transaction(() => {
        if (result.complete)
          this.database
            .prepare("DELETE FROM poll_progress WHERE integration_id = ?")
            .run(id);
        else if (result.continuation)
          this.database
            .prepare("INSERT OR REPLACE INTO poll_progress VALUES (?, ?)")
            .run(id, result.continuation);
        const added: { id: string; text: string }[] = [];
        const settings = this.integrations.monitoring(workspace, id);
        for (const item of result.items) {
          if (
            this.database
              .prepare(
                "SELECT 1 FROM seen_items WHERE integration_id = ? AND external_id = ?",
              )
              .get(id, item.id)
          )
            continue;
          const sourceId = `mail:${id}:${item.id}`;
          const matched = settings.keywords.filter((keyword) =>
            `${item.subject} ${item.from} ${item.preview}`
              .toLocaleLowerCase()
              .includes(keyword.toLocaleLowerCase()),
          );
          const text = `${matched.length ? `Keyword match: ${matched.join(", ")}\n` : ""}${item.subject}\nFrom: ${item.from}\nReceived: ${item.receivedAt ?? "Unknown from browser preview"}\n${item.preview}`;
          try {
            this.memory.addSource(workspace, text, "observed", null, sourceId);
          } catch (error) {
            if (error instanceof AppError && error.statusCode === 409) continue;
            throw error;
          }
          this.database
            .prepare("INSERT INTO mail_receipts VALUES (?, ?, ?, ?)")
            .run(id, item.id, sourceId, JSON.stringify(item));
          this.database
            .prepare("INSERT INTO seen_items VALUES (?, ?, ?)")
            .run(id, item.id, timestamp);
          added.push({ id: sourceId, text });
        }
        if (added.length)
          this.database
            .prepare(
              "INSERT INTO notifications VALUES (?, ?, ?, ?, ?, ?, NULL)",
            )
            .run(
              randomUUID(),
              workspace,
              id,
              `${added.length} new ${integration.provider === "fixture" ? "fixture " : ""}message(s)\n\n${added.map((item) => item.text).join("\n\n")}`.slice(
                0,
                32000,
              ),
              JSON.stringify(added.map((item) => item.id)),
              timestamp,
            );
        this.database
          .prepare(
            "UPDATE integrations SET checkpoint = ?, status = ?, last_error = ?, coverage = ? WHERE id = ?",
          )
          .run(
            result.complete ? result.checkpoint : integration.checkpoint,
            result.complete ? "active" : "degraded",
            result.complete
              ? null
              : "Incomplete coverage; saved visible items, checkpoint held",
            result.coverage,
            id,
          );
        const next = nextCheck(new Date(), settings);
        this.database
          .prepare(
            "UPDATE integration_config SET last_check = ?, next_run = ?, attempts = 0 WHERE integration_id = ?",
          )
          .run(timestamp, next, id);
        const receipt = {
          newItems: added.length,
          complete: result.complete,
          checkpoint: result.complete
            ? result.checkpoint
            : integration.checkpoint,
          checkedAt: timestamp,
          reasoningCalls: 0,
        };
        this.database
          .prepare(
            "UPDATE jobs SET status = 'scheduled', next_run = ?, result = ? WHERE integration_id = ?",
          )
          .run(next, JSON.stringify(receipt), id);
        return receipt;
      })();
      return receipt;
    } catch (error) {
      if (signal.aborted) {
        this.database
          .prepare(
            "UPDATE jobs SET status = 'interrupted', result = ? WHERE integration_id = ? AND status = 'running'",
          )
          .run(
            JSON.stringify({
              error: "Check interrupted; checkpoint unchanged",
            }),
            id,
          );
      }
      if (!signal.aborted) {
        const attempts = (integration.attempts ?? 0) + 1;
        const status =
          error instanceof AppError && [401, 403].includes(error.statusCode)
            ? "needs_user"
            : attempts >= 3
              ? "paused"
              : "degraded";
        const message =
          error instanceof AppError
            ? error.message
            : "Mailbox check failed; checkpoint unchanged";
        const next = new Date(
          Date.now() + Math.min(60, 5 * 2 ** attempts) * 60000,
        ).toISOString();
        this.database.transaction(() => {
          this.database
            .prepare(
              "UPDATE integrations SET status = ?, last_error = ?, coverage = 'Last check failed; coverage is stale' WHERE id = ?",
            )
            .run(status, message, id);
          this.database
            .prepare(
              "UPDATE integration_config SET attempts = ?, next_run = ? WHERE integration_id = ?",
            )
            .run(attempts, next, id);
          this.database
            .prepare(
              "UPDATE jobs SET status = ?, next_run = ?, result = ? WHERE integration_id = ?",
            )
            .run(
              status,
              next,
              JSON.stringify({ error: message, attempts }),
              id,
            );
          if (["needs_user", "paused"].includes(status))
            this.database
              .prepare(
                "INSERT INTO notifications VALUES (?, ?, ?, ?, '[]', ?, NULL)",
              )
              .run(
                randomUUID(),
                workspace,
                id,
                message,
                new Date().toISOString(),
              );
        })();
      }
      throw error;
    } finally {
      this.integrations.onChange(workspace);
      this.onChange(workspace);
    }
  }
}
