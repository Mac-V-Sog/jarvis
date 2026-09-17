import { describe, expect, it } from "vitest";
import { openDatabase } from "./database.js";
import {
  TaskService,
  calculateNextTaskRun,
  briefingPreset,
} from "./tasks.js";
import { taskTools } from "./tools.js";
import { MemoryService } from "./memory.js";
import { IntegrationService } from "./integrations.js";
import { MonitorScheduler } from "./scheduler.js";
import { ChatService } from "./chat.js";
import { PreparationService } from "./preparation.js";
import { readConfig } from "./config.js";
import { JarvisRuntime } from "./runtime.js";
import { TaskBrowser } from "./task-browser.js";

describe("TaskService and Schedule Calculation", () => {
  it("calculates next task runs across daily, weekdays, and weekly schedules", () => {
    const monday = new Date("2026-09-21T07:00:00Z"); // Monday morning
    const dailyNext = calculateNextTaskRun("daily", "08:00", "Europe/Oslo", monday);
    expect(dailyNext).toBeTruthy();
    expect(new Date(dailyNext!).getTime()).toBeGreaterThan(monday.getTime());

    const weekdaysNext = calculateNextTaskRun(
      "weekdays",
      "09:00",
      "Europe/Oslo",
      monday,
    );
    expect(weekdaysNext).toBeTruthy();

    const weeklyNext = calculateNextTaskRun(
      "weekly",
      "10:00",
      "Europe/Oslo",
      monday,
    );
    expect(weeklyNext).toBeTruthy();

    const oneOffNext = calculateNextTaskRun(
      "one_off",
      "12:00",
      "Europe/Oslo",
      monday,
    );
    expect(oneOffNext).toBeTruthy();
  });

  it("manages browser sessions with strict workspace scoping", () => {
    const db = openDatabase(":memory:");
    try {
      const service = new TaskService(db);
      const session = service.createBrowserSession("personal", {
        label: "Mercell Scandinavia",
        channel: "chromium",
        startUrl: "https://app.mercell.com/search",
      });
      expect(session.label).toBe("Mercell Scandinavia");
      expect(session.status).toBe("needs_user");

      // Verify workspace scoping
      expect(service.listBrowserSessions("personal")).toHaveLength(1);
      expect(service.listBrowserSessions("lunna")).toHaveLength(0);
      expect(() => service.getBrowserSession("lunna", session.id)).toThrow(
        "Browser session not found in workspace",
      );

      // Update session status to ready
      const updated = service.updateBrowserSession("personal", session.id, {
        status: "ready",
      });
      expect(updated.status).toBe("ready");
      expect(updated.lastLoginAt).toBeTruthy();

      // Delete session
      service.deleteBrowserSession("personal", session.id);
      expect(service.listBrowserSessions("personal")).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("enforces task lifecycle, optimistic concurrency, and approval grants", () => {
    const db = openDatabase(":memory:");
    try {
      const service = new TaskService(db);
      const aborted: string[] = [];
      service.onAbort = (id) => aborted.push(id);

      // 1. Create a draft task
      const draft = service.createTask("personal", {
        title: "Daily Defence Tenders Monitor",
        instructions:
          "Open Mercell search, filter by defence, and report new tenders.",
        scheduleType: "daily",
        scheduleTime: "08:30",
        timezone: "Europe/Oslo",
        maxSpendUsd: 0.25,
        activate: false,
      });
      expect(draft.status).toBe("draft");
      expect(draft.activeGrantRevision).toBeNull();
      expect(draft.nextRun).toBeNull();

      // Attempting to claim a run for an unapproved draft throws 403
      expect(() =>
        service.claimRun("personal", draft.id, null, "manual"),
      ).toThrow("no active approval grant");

      // 2. Activate task
      const active = service.activateTask("personal", draft.id);
      expect(active.status).toBe("scheduled");
      expect(active.activeGrantRevision).toBe(1);
      expect(active.nextRun).toBeTruthy();

      // 3. Optimistic concurrency check
      expect(() =>
        service.updateTask("personal", active.id, {
          title: "Conflicting Edit",
          expectedRevision: 99,
        }),
      ).toThrow("Task was modified concurrently");

      // 4. Critical edit resets scheduled task to draft unless reapproved
      const edited = service.updateTask("personal", active.id, {
        instructions:
          "Expanded scope: also search infrastructure and maritime notices.",
        expectedRevision: 1,
      });
      expect(edited.status).toBe("draft");
      expect(edited.activeGrantRevision).toBeNull();
      expect(edited.revision).toBe(2);
      expect(aborted).toContain(draft.id);

      // Re-activate with new revision
      const reapproved = service.activateTask("personal", edited.id);
      expect(reapproved.status).toBe("scheduled");
      expect(reapproved.activeGrantRevision).toBe(2);

      // 5. Pause and resume
      service.pauseTask("personal", reapproved.id);
      expect(service.getTask("personal", reapproved.id).status).toBe("paused");
      expect(service.getTask("personal", reapproved.id).nextRun).toBeNull();

      service.resumeTask("personal", reapproved.id);
      expect(service.getTask("personal", reapproved.id).status).toBe("scheduled");
      expect(service.getTask("personal", reapproved.id).nextRun).toBeTruthy();

      // 6. Runs lifecycle: claim, complete, fail
      const run = service.claimRun(
        "personal",
        reapproved.id,
        "2026-09-22T06:30:00.000Z",
        "scheduled",
      );
      expect(run.status).toBe("running");
      expect(run.grantRevision).toBe(2);

      // Concurrent claim rejected
      expect(() =>
        service.claimRun("personal", reapproved.id, null, "manual"),
      ).toThrow("A run is already active for this task");

      const completed = service.completeRun("personal", run.id, {
        summary: "Found 2 new defence opportunities.",
        findings: [
          {
            title: "Naval Sonar System",
            link: "https://example.com/1",
            deadline: "2026-11-01",
          },
        ],
        changed: true,
        usagePence: 8,
      });
      expect(completed.status).toBe("completed");
      expect(completed.summary).toContain("Found 2 new defence opportunities");
      expect(completed.findings).toHaveLength(1);

      const history = service.listTaskRuns("personal", reapproved.id);
      expect(history).toHaveLength(1);
      expect(history[0].id).toBe(run.id);

      // 7. Morning briefing preset creates cleanly
      const briefing = service.createTask("personal", {
        ...briefingPreset,
        activate: false,
      });
      expect(briefing.title).toBe("Morning Briefing");
      expect(briefing.modelRole).toBe("briefing");

      // Verify existing tables and queries remain untouched
      db.prepare(
        "INSERT INTO messages (id, conversation_id, role, content, created_at, valid_context) VALUES ('m-1', 'c-1', 'user', 'hi', '2026-09-17T00:00:00Z', 1)",
      ).run();
      const msg = db.prepare("SELECT * FROM messages WHERE id = 'm-1'").get() as {
        content: string;
      };
      expect(msg.content).toBe("hi");
    } finally {
      db.close();
    }
  });

  it("wires scheduled task tools into chat turns and performs create, list, and control", async () => {
    const db = openDatabase(":memory:");
    try {
      const config = readConfig({});
      const memory = new MemoryService(db);
      const integrations = new IntegrationService(db);
      const tasks = new TaskService(db);
      const scheduler = new MonitorScheduler(db, integrations, memory, tasks);
      const chat = new ChatService(db, memory, new JarvisRuntime(config));
      const preparation = new PreparationService(config, db, integrations);
      const taskBrowser = new TaskBrowser();

      const turnId = crypto.randomUUID();
      const convId = crypto.randomUUID();
      db.prepare("INSERT INTO conversations VALUES (?, 'personal', datetime('now'))").run(convId);
      db.prepare(
        "INSERT INTO turns (id, workspace_id, conversation_id, request_hash, status, created_at) VALUES (?, 'personal', ?, 'req-1', 'running', datetime('now'))",
      ).run(turnId, convId);

      const controller = new AbortController();
      const toolsBundle = taskTools(
        {
          workspaceId: "personal",
          turnId,
          conversationId: convId,
          message: "Please schedule a daily briefing at 08:00",
        },
        controller.signal,
        memory,
        integrations,
        scheduler,
        chat,
        preparation,
        undefined,
        undefined,
        undefined,
        undefined,
        tasks,
        taskBrowser,
      );

      expect(toolsBundle.tools).toContain("mcp__jarvis__create_scheduled_task");
      expect(toolsBundle.tools).toContain("mcp__jarvis__list_scheduled_tasks");
      expect(toolsBundle.tools).toContain("mcp__jarvis__control_scheduled_task");
      expect(toolsBundle.tools).toContain("mcp__jarvis__read_task_runs");

      const serverInstance = toolsBundle.mcpServers.jarvis.instance as unknown as {
        _registeredTools: Record<
          string,
          { handler: (args: unknown) => Promise<{ content: [{ text: string }] }> }
        >;
      };

      // 1. Create task via tool
      const createRes = await serverInstance._registeredTools.create_scheduled_task.handler({
        title: "Daily Morning Briefing",
        instructions: "Gather briefing from emails, reminders, and news.",
        scheduleType: "daily",
        scheduleTime: "08:00",
        activate: false,
      });
      const createdData = JSON.parse(createRes.content[0].text);
      expect(createdData.task.title).toBe("Daily Morning Briefing");
      expect(createdData.task.status).toBe("draft");
      expect(createdData.approvalNeeded).toBe(true);

      const taskId = createdData.task.id;

      // 2. List tasks via tool
      const listRes = await serverInstance._registeredTools.list_scheduled_tasks.handler({});
      const listData = JSON.parse(listRes.content[0].text);
      expect(listData.tasks).toHaveLength(1);
      expect(listData.tasks[0].id).toBe(taskId);

      // 3. Control task (activate) via tool
      const controlRes = await serverInstance._registeredTools.control_scheduled_task.handler({
        id: taskId,
        action: "activate",
      });
      const controlData = JSON.parse(controlRes.content[0].text);
      expect(controlData.task.status).toBe("scheduled");
      expect(controlData.task.activeGrantRevision).toBe(1);

      // 4. Control task (pause) via tool
      const pauseRes = await serverInstance._registeredTools.control_scheduled_task.handler({
        id: taskId,
        action: "pause",
      });
      const pauseData = JSON.parse(pauseRes.content[0].text);
      expect(pauseData.task.status).toBe("paused");
    } finally {
      db.close();
    }
  });
});
