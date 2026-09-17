import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TaskService } from "./tasks.js";
import {
  allowedBrowserToolNames,
  type TaskBrowser,
} from "./task-browser.js";
import type { JarvisRuntime, RuntimeInput } from "./runtime.js";
import type { TaskRunFinding, WorkspaceKey } from "./types.js";

export interface TaskRunnerDependencies {
  database: Database.Database;
  tasks: TaskService;
  taskBrowser: TaskBrowser;
  runtime: JarvisRuntime;
}

export class ScheduledTaskRunner {
  constructor(private readonly deps: TaskRunnerDependencies) {}

  async executeTask(
    workspaceId: WorkspaceKey,
    taskId: string,
    scheduledSlot: string | null,
    triggerType: "scheduled" | "manual",
    signal: AbortSignal,
  ) {
    const task = this.deps.tasks.getTask(workspaceId, taskId);
    const run = this.deps.tasks.claimRun(
      workspaceId,
      taskId,
      scheduledSlot,
      triggerType,
    );

    const acquiredSessions: string[] = [];
    const internalTools: NonNullable<
      Parameters<typeof createSdkMcpServer>[0]["tools"]
    > = [];
    const mcpServers: NonNullable<RuntimeInput["mcpServers"]> = {};
    const tools: string[] = [];

    // Helper to result JSON
    const result = (value: unknown) => ({
      content: [{ type: "text" as const, text: JSON.stringify(value) }],
    });

    try {
      signal.throwIfAborted();

      // 1. Acquire browser profile leases for task sources
      for (const source of task.sources) {
        if (!acquiredSessions.includes(source.sessionId)) {
          this.deps.taskBrowser
            .getLeases()
            .acquire(
              workspaceId,
              source.sessionId,
              `task-run:${run.id}`,
            );
          acquiredSessions.push(source.sessionId);
        }
      }

      // 2. Build internal tools for briefing/task synthesis
      internalTools.push(
        tool(
          "read_recent_task_reports",
          "Read completed reports and findings from other scheduled tasks or prior runs in this workspace.",
          { limit: z.number().int().min(1).max(20).default(5) },
          async ({ limit }) => {
            signal.throwIfAborted();
            const targetTaskIds =
              task.upstreamTaskIds.length > 0
                ? task.upstreamTaskIds
                : this.deps.tasks
                    .listTasks(workspaceId)
                    .filter((t) => t.id !== taskId)
                    .map((t) => t.id);

            const reports: Array<{
              taskId: string;
              taskTitle: string;
              finishedAt: string | null;
              summary: string | null;
              findings: TaskRunFinding[] | null;
            }> = [];

            for (const id of targetTaskIds) {
              const upstreamTask = this.deps.tasks
                .listTasks(workspaceId)
                .find((t) => t.id === id);
              const runs = this.deps.tasks.listTaskRuns(workspaceId, id, 1);
              if (runs.length > 0 && runs[0].status === "completed") {
                reports.push({
                  taskId: id,
                  taskTitle: upstreamTask?.title || id,
                  finishedAt: runs[0].finishedAt,
                  summary: runs[0].summary,
                  findings: runs[0].findings,
                });
              }
            }

            return result({
              reports: reports.slice(0, limit),
              count: reports.length,
            });
          },
        ),
        tool(
          "read_active_reminders",
          "Read active one-off reminders scheduled for this workspace.",
          {},
          async () => {
            signal.throwIfAborted();
            const rows = this.deps.database
              .prepare(
                "SELECT jobs.id, jobs.next_run, reminders.text FROM jobs JOIN reminders ON reminders.job_id = jobs.id WHERE reminders.workspace_id = ? AND jobs.status IN ('scheduled', 'completed') ORDER BY jobs.next_run DESC LIMIT 20",
              )
              .all(workspaceId);
            return result({ reminders: rows });
          },
        ),
        tool(
          "read_recent_emails",
          "Read recent email notifications and observed mail headers received in this workspace.",
          { limit: z.number().int().min(1).max(20).default(10) },
          async ({ limit }) => {
            signal.throwIfAborted();
            const notifications = this.deps.database
              .prepare(
                "SELECT text, created_at FROM notifications WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?",
              )
              .all(workspaceId, limit);
            return result({ recentEmails: notifications });
          },
        ),
      );

      // Register internal tools in SDK MCP server
      mcpServers.task_internal = createSdkMcpServer({
        name: "task_internal",
        version: "1.0.0",
        tools: internalTools,
      });
      tools.push(...internalTools.map((t) => `mcp__task_internal__${t.name}`));

      // 3. Connect browser MCP server if sources are configured
      let browserToolGuard: ((name: string, input: unknown) => boolean) | undefined;
      if (task.sources.length > 0) {
        const allowedOrigins = task.sources.flatMap((s) => [
          new URL(s.url).origin,
          ...(s.allowedOrigins || []).map((o) => {
            try {
              return new URL(o).origin;
            } catch {
              return o;
            }
          }),
        ]);

        const primarySource = task.sources[0];
        const mcpConfig = this.deps.taskBrowser.buildMcpConfig({
          workspaceId,
          sessionId: primarySource.sessionId,
          allowedOrigins,
        });

        mcpServers.playwright = mcpConfig;
        tools.push(...allowedBrowserToolNames.map((t) => `mcp__playwright__${t}`));
        browserToolGuard = this.deps.taskBrowser.toolGuard(
          allowedOrigins,
          signal,
        );
      }

      // 4. Combined toolGuard
      const toolGuard = (name: string, input: unknown) => {
        if (signal.aborted) return false;
        if (name.startsWith("mcp__task_internal__")) {
          return tools.includes(name);
        }
        if (name.startsWith("mcp__playwright__")) {
          return browserToolGuard ? browserToolGuard(name, input) : false;
        }
        return false;
      };

      const systemPromptExtension = `You are executing an autonomous scheduled task in Jarvis.
Task: ${task.title}
Instructions: ${task.instructions}
Result Policy: ${task.resultPolicy}
When complete, return a concise, factual summary of findings with references, dates, and deadlines. Distinguish verified observations from inferences. If any source failed or was unreachable, explicitly report it.`;

      // 5. Execute Claude Agent SDK
      const answer = await this.deps.runtime.respond({
        workspaceId,
        message: `Execute task '${task.title}': ${task.instructions}`,
        memories: [],
        abortSignal: signal,
        mcpServers,
        tools,
        toolGuard,
        modelRole: task.modelRole,
        maxBudgetUsd: task.maxSpendUsd,
        maxTurns: task.maxToolSteps,
        timeoutSeconds: task.maxRuntimeSeconds,
        operationId: run.operationId,
        systemPromptExtension,
      });

      // 6. Complete task run
      this.deps.tasks.completeRun(workspaceId, run.id, {
        summary: answer,
        changed: true,
      });

      // 7. Deliver in-app notification if policy requests it
      if (task.notifyPolicy === "in_app") {
        const noticeId = randomUUID();
        const noticeText = `Task: ${task.title}\n\n${answer}`;
        this.deps.database
          .prepare(
            "INSERT INTO notifications (id, workspace_id, integration_id, text, source_refs, created_at, read_at) VALUES (?, ?, NULL, ?, '[]', ?, NULL)",
          )
          .run(noticeId, workspaceId, noticeText.slice(0, 32000), new Date().toISOString());
      }
    } catch (error) {
      const isInterrupted = signal.aborted;
      const message =
        error instanceof Error ? error.message : "Task execution failed";
      this.deps.tasks.failRun(workspaceId, run.id, message, isInterrupted);
      throw error;
    } finally {
      // Release all acquired profile leases
      for (const sessionId of acquiredSessions) {
        this.deps.taskBrowser.getLeases().release(workspaceId, sessionId);
      }
    }
  }
}
