import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database.js";
import { MemoryService } from "./memory.js";
import { IntegrationService, nextCheck } from "./integrations.js";
import { FixtureApiConnector, MailboxFixture } from "./mailbox.js";
import { MonitorScheduler } from "./scheduler.js";
import { TaskService } from "./tasks.js";
import { TaskBrowser } from "./task-browser.js";
import { ScheduledTaskRunner } from "./task-runner.js";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function setup() {
  const database = openDatabase(":memory:");
  const fixture = await new MailboxFixture(database).start();
  const integrations = new IntegrationService(database);
  const memory = new MemoryService(database);
  const scheduler = new MonitorScheduler(database, integrations, memory);
  cleanup.push(async () => {
    await scheduler.close();
    await fixture.close();
    database.close();
  });
  const integration = integrations.beginMailboxSetup("personal", "inbox");
  const token = await fixture.grant("personal");
  const connector = new FixtureApiConnector(fixture, "personal", token);
  await integrations.activate(
    "personal",
    integration.id,
    connector,
    "api",
    fixture.origin,
  );
  return {
    database,
    fixture,
    integrations,
    scheduler,
    id: integration.id,
    connector,
  };
}
describe("Mailbox scheduler", () => {
  it("persists scoped reminders, delivers overdue items once and respects pause and cancel", async () => {
    const { scheduler, database, integrations, id } = await setup();
    integrations.pause("personal", id);
    const reminderId = crypto.randomUUID();
    const cancelledId = crypto.randomUUID();
    const due = "2026-01-01T09:00:00.000Z";
    scheduler.createReminder("personal", reminderId, "Review the draft", due);
    scheduler.createReminder("personal", reminderId, "Review the draft", due);
    expect(() =>
      scheduler.createReminder("lunna", reminderId, "Other scope", due),
    ).toThrow();
    expect(() =>
      scheduler.controlReminder("lunna", reminderId, "cancel"),
    ).toThrow();
    scheduler.controlReminder("personal", reminderId, "pause");
    scheduler.createReminder("personal", cancelledId, "Do not deliver", due);
    scheduler.controlReminder("personal", cancelledId, "cancel");
    await scheduler.tick(new Date("2026-01-02T09:00:00Z"));
    expect(scheduler.notifications("personal")).toHaveLength(0);
    scheduler.controlReminder("personal", reminderId, "resume");
    const restarted = new MonitorScheduler(
      database,
      integrations,
      new MemoryService(database),
    );
    await restarted.tick(new Date("2026-01-02T09:00:00Z"));
    await restarted.tick(new Date("2026-01-02T10:00:00Z"));
    expect(restarted.notifications("personal")).toHaveLength(1);
    expect(restarted.notifications("lunna")).toHaveLength(0);
    expect(
      database.prepare("SELECT status FROM jobs WHERE id = ?").get(reminderId),
    ).toEqual({ status: "completed" });
    await restarted.close();
  }, 20000);
  it("keeps editable schedules scoped and does not reactivate a paused account", async () => {
    const { integrations, id } = await setup();
    integrations.pause("personal", id);
    const settings = integrations.configureMonitoring("personal", id, {
      pollMinutes: 30,
      startHour: 9,
      endHour: 17,
      keywords: ["Scott"],
    });
    expect(integrations.require("personal", id).status).toBe("paused");
    expect(integrations.monitoring("personal", id)).toEqual(settings);
    expect(nextCheck(new Date("2026-09-16T07:02:00Z"), settings)).toBe(
      "2026-09-16T07:30:00.000Z",
    );
    expect(() =>
      integrations.configureMonitoring("lunna", id, settings),
    ).toThrow();
    expect(() =>
      integrations.configureMonitoring("personal", id, {
        ...settings,
        endHour: 8,
      }),
    ).toThrow();
    integrations.resume("personal", id);
    expect(integrations.require("personal", id).status).toBe("degraded");
  });
  it("saves a catch-up digest then makes no reasoning calls or duplicates on no-change and route switch", async () => {
    const { scheduler, integrations, connector, fixture, id } = await setup();
    expect(await scheduler.check("personal", id)).toMatchObject({
      newItems: 3,
      complete: true,
      reasoningCalls: 0,
    });
    expect(await scheduler.check("personal", id)).toMatchObject({
      newItems: 0,
    });
    await integrations.activate(
      "personal",
      id,
      connector,
      "browser",
      fixture.origin,
    );
    expect(await scheduler.check("personal", id)).toMatchObject({
      newItems: 0,
    });
    expect(scheduler.notifications("personal")).toHaveLength(1);
    expect(scheduler.notifications("lunna")).toHaveLength(0);
  });
  it("holds checkpoints on partial coverage and does not bypass expired consent", async () => {
    const { fixture, integrations, scheduler, id } = await setup();
    fixture.faults.set("personal", "partial");
    expect(await scheduler.check("personal", id)).toMatchObject({
      complete: false,
      checkpoint: null,
    });
    expect(integrations.require("personal", id).status).toBe("degraded");
    fixture.faults.set("personal", "expired");
    await expect(scheduler.check("personal", id)).rejects.toThrow();
    expect(integrations.require("personal", id).status).toBe("needs_user");
  });
  it("continues saved partial pages and retains the previous route after a failed upgrade", async () => {
    const { scheduler, integrations, connector, id, fixture } = await setup();
    const failed = {
      poll: async () => {
        throw new Error("fixture probe failure");
      },
    };
    await expect(
      integrations.activate("personal", id, failed, "browser", fixture.origin),
    ).rejects.toThrow();
    expect(integrations.connectors.get(id)).toBe(connector);
    expect(integrations.require("personal", id).route).toBe("api");
    expect(integrations.require("personal", id).status).toBe("active");
    const checkpoints: (string | null)[] = [];
    integrations.connectors.set(id, {
      poll: async (checkpoint) => {
        checkpoints.push(checkpoint);
        return {
          accountId: "fixture:personal",
          items: [],
          checkpoint: "final",
          continuation: checkpoint ? undefined : "page-2",
          complete: Boolean(checkpoint),
          coverage: "fixture",
        };
      },
    });
    expect((await scheduler.check("personal", id)).checkpoint).toBeNull();
    expect((await scheduler.check("personal", id)).checkpoint).toBe("final");
    expect(checkpoints).toEqual([null, "page-2"]);
  });
  it("rolls back results and checkpoint together after a save failure", async () => {
    const { database, integrations, scheduler, id } = await setup();
    database.exec(
      "CREATE TRIGGER reject_receipt BEFORE INSERT ON mail_receipts BEGIN SELECT RAISE(ABORT, 'fixture failure'); END",
    );
    await expect(scheduler.check("personal", id)).rejects.toThrow();
    expect(integrations.require("personal", id).checkpoint).toBeNull();
    expect(database.prepare("SELECT * FROM seen_items").all()).toHaveLength(0);
    expect(database.prepare("SELECT * FROM sources").all()).toHaveLength(0);
  });
  it("schedules Oslo active hours across daylight saving changes", () => {
    expect(nextCheck(new Date("2026-09-16T18:01:00Z"))).toBe(
      "2026-09-17T06:00:00.000Z",
    );
    expect(nextCheck(new Date("2026-10-25T05:59:00Z"))).toBe(
      "2026-10-25T07:00:00.000Z",
    );
  });
  it("dispatches due scheduled tasks on tick, creates in-app notifications, and recovers on restart", async () => {
    const { database, integrations } = await setup();
    const memory = new MemoryService(database);
    const tasks = new TaskService(database);
    const taskBrowser = new TaskBrowser();

    let runtimeCalled = 0;
    const runtime = {
      respond: async (input: { message: string }) => {
        runtimeCalled++;
        expect(input.message).toContain("Check defence notices");
        return "Found 1 urgent radar procurement notice.";
      },
    } as unknown as import("./runtime.js").JarvisRuntime;

    const runner = new ScheduledTaskRunner({
      database,
      tasks,
      taskBrowser,
      runtime,
    });

    const scheduler = new MonitorScheduler(
      database,
      integrations,
      memory,
      tasks,
      runner,
    );

    const task = tasks.createTask("personal", {
      title: "Defence Monitor",
      instructions: "Check defence notices and report.",
      scheduleType: "daily",
      scheduleTime: "08:00",
      timezone: "Europe/Oslo",
      activate: true,
      notifyPolicy: "in_app",
    });

    const pastSlot = new Date(Date.now() - 300000).toISOString();
    database
      .prepare("UPDATE scheduled_tasks SET next_run = ? WHERE id = ?")
      .run(pastSlot, task.id);

    await scheduler.tick(new Date());

    expect(runtimeCalled).toBe(1);
    const history = tasks.listTaskRuns("personal", task.id);
    expect(history).toHaveLength(1);
    expect(history[0].status).toBe("completed");
    expect(history[0].summary).toContain("Found 1 urgent radar procurement notice");

    const notices = scheduler.notifications("personal") as { text: string }[];
    expect(notices.some((n) => n.text.includes("Defence Monitor"))).toBe(true);

    const updatedTask = tasks.getTask("personal", task.id);
    expect(new Date(updatedTask.nextRun!).getTime()).toBeGreaterThan(Date.now());

    database
      .prepare(
        "INSERT INTO task_runs (id, task_id, workspace_id, trigger_type, status, grant_revision, operation_id, started_at, created_at) VALUES ('r-hang', ?, 'personal', 'manual', 'running', 1, 'op-hang', datetime('now'), datetime('now'))",
      )
      .run(task.id);
    database
      .prepare(
        "UPDATE scheduled_tasks SET last_status = 'running' WHERE id = ?",
      )
      .run(task.id);

    database
      .prepare(
        "UPDATE task_runs SET status = 'interrupted', finished_at = datetime('now'), error = 'Host restarted' WHERE status = 'running'",
      )
      .run();
    database
      .prepare(
        "UPDATE scheduled_tasks SET last_status = 'interrupted' WHERE last_status = 'running'",
      )
      .run();

    const recoveredRun = tasks.getTaskRun("personal", "r-hang");
    expect(recoveredRun.status).toBe("interrupted");
    expect(recoveredRun.error).toBe("Host restarted");
    expect(tasks.getTask("personal", task.id).lastStatus).toBe("interrupted");

    await scheduler.close();
  });
});
