import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PreparationService } from "./preparation.js";
import { readConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { IntegrationService } from "./integrations.js";
import { taskTools } from "./tools.js";
import { MemoryService } from "./memory.js";
import { MonitorScheduler } from "./scheduler.js";
import { ChatService } from "./chat.js";
import { JarvisRuntime } from "./runtime.js";
import { MailboxFixture } from "./mailbox.js";
import { OutlookBrowser } from "./outlook-browser.js";
import { ManagedBrowserProfiles } from "./browser.js";
import { outlookTestLauncher } from "./test-fixtures.js";

it("prepares and uses Outlook from an empty registry through durable chat tool wiring", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-chat-outlook-"));
  const database = openDatabase(":memory:");
  const config = readConfig({ JARVIS_DATA_DIR: directory });
  const integrations = new IntegrationService(database);
  const memory = new MemoryService(database);
  const scheduler = new MonitorScheduler(database, integrations, memory);
  const preparation = new PreparationService(config, database, integrations);
  const outlook = new OutlookBrowser(new ManagedBrowserProfiles(join(directory, "profiles")), async () => {}, outlookTestLauncher());
  const invoked: string[] = [];
  const chat = new ChatService(database, memory, {
    respond: async (input) => {
      const bundle = input.mcpServers!.jarvis as unknown as { instance: { _registeredTools: Record<string, { handler: (args: unknown) => Promise<{ content: { text: string }[] }> }> } };
      const call = async (name: string, args: unknown = {}) => {
        expect(input.toolGuard!(`mcp__jarvis__${name}`, args)).toBe(true);
        invoked.push(name);
        const response = await bundle.instance._registeredTools[name].handler(args);
        return JSON.parse(response.content[0].text);
      };
      await call("prepare_monitor", { provider: "outlook-browser", accountLabel: "owner@example.test", route: "browser", personal: false });
      expect(integrations.list("personal")[0].status).toBe("needs_user");
      expect(integrations.list("lunna")).toHaveLength(0);
      await expect(call("prepare_monitor", { provider: "outlook-browser", accountLabel: "other@example.test", route: "browser", personal: false })).rejects.toThrow("cannot change the account");
      await call("start_browser_login");
      await expect(call("browse_mailbox", { action: "snapshot", value: "" })).rejects.toThrow("Verify this account");
      await call("verify_browser_session");
      const observation = await call("browse_mailbox", { action: "snapshot", value: "" });
      expect(observation.items).toHaveLength(1);
      expect(observation.sourceRefs).toHaveLength(1);
      await expect(call("browse_mailbox", { action: "open", value: observation.items[0].id })).rejects.toThrow("explicit task grant");
      await call("configure_monitor", { settings: { pollMinutes: 30, startHour: 9, endHour: 18, keywords: ["meeting"] } });
      await call("control_monitor", { action: "pause" });
      expect(input.toolGuard!("Bash", {})).toBe(false);
      return "Controlled browser setup completed and paused.";
    },
  });
  chat.tools = (input, signal) => taskTools(input, signal, memory, integrations, scheduler, chat, preparation, undefined, undefined, undefined, outlook);
  try {
    const turn = chat.start({ workspaceId: "personal", turnId: crypto.randomUUID(), message: "Set up my Outlook mailbox for owner@example.test", allowPreparation: true });
    await chat.idle();
    expect(chat.turn("personal", turn.id)).toMatchObject({ status: "completed", error: null });
    const integration = integrations.list("personal")[0];
    expect(integration.status).toBe("paused");
    expect(integration.checkpoint).not.toBeNull();
    expect(integrations.monitoring("personal", integration.id).pollMinutes).toBe(30);
    expect(invoked).toContain("start_browser_login");
    expect(database.prepare("SELECT count(*) AS count FROM source_usage").get()).toMatchObject({ count: 1 });
    await expect(integrations.activate("personal", integration.id, outlook.connector(integration), "browser", "https://outlook.office.com", AbortSignal.abort())).rejects.toThrow();
    expect(integrations.require("personal", integration.id).status).toBe("needs_user");
  } finally {
    await chat.close();
    await scheduler.close();
    await outlook.close();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);

it("prepares versioned files without activation and requires a pinned isolated runner", () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-prep-"));
  const database = openDatabase(":memory:");
  try {
    const config = readConfig({ JARVIS_DATA_DIR: directory });
    const integrations = new IntegrationService(database);
    const integration = integrations.beginMailboxSetup("personal", "fixture");
    const preparation = new PreparationService(config, database, integrations);
    const memory = new MemoryService(database);
    const scheduler = new MonitorScheduler(database, integrations, memory);
    const chat = new ChatService(database, memory, new JarvisRuntime(config));
    const input = {
      workspaceId: "personal" as const,
      turnId: crypto.randomUUID(),
      integrationId: integration.id,
      message: "Prepare this mailbox",
      allowPreparation: true,
    };
    const controller = new AbortController();
    const tools = taskTools(
      input,
      controller.signal,
      memory,
      integrations,
      scheduler,
      chat,
      preparation,
    );
    expect(tools.tools).toContain("mcp__jarvis__prepare_adapter");
    expect(tools.tools).toContain("mcp__jarvis__research_integration");
    expect(tools.tools).toContain("mcp__jarvis__list_integrations");
    expect(tools.tools).toContain("mcp__jarvis__list_jobs");
    expect(tools.tools).toContain("mcp__jarvis__create_reminder");
    expect(tools.tools).toContain("mcp__jarvis__control_reminder");
    expect(tools.tools).not.toContain("mcp__jarvis__start_owner_consent");
    expect(tools.tools).toContain("mcp__jarvis__prepare_monitor");
    expect(tools.tools).not.toContain("mcp__jarvis__inspect_mailbox");
    expect(tools.toolGuard("Bash")).toBe(false);
    expect(() =>
      taskTools(
        { ...input, allowPreparation: false },
        controller.signal,
        memory,
        integrations,
        scheduler,
        chat,
        preparation,
      ),
    ).toThrow("no active read grant");
    const prepared = integrations.prepareMailbox(
      "personal",
      "fixture",
      "api",
      "fixture",
    );
    expect(prepared.status).toBe("needs_user");
    expect(prepared.workspaceId).toBe("personal");
    integrations.prepareMailbox("personal", "owner@example.test", "api", "graph");
    expect(() => integrations.prepareMailbox("personal", "other@example.test", "api", "graph")).toThrow("different mailbox");
    expect(() =>
      taskTools(
        { ...input, workspaceId: "lunna" },
        controller.signal,
        memory,
        integrations,
        scheduler,
        chat,
        preparation,
      ),
    ).toThrow();
    controller.abort();
    expect(tools.toolGuard("mcp__jarvis__prepare_adapter")).toBe(false);
    const draft = preparation.prepare(
      "personal",
      integration.id,
      "Test read-only mailbox parsing",
      "export function parseMailbox(value, account) { if (value.accountId !== account) throw new Error('account'); return value; }",
    );
    expect(integrations.require("personal", integration.id).status).toBe(
      "needs_user",
    );
    expect(
      readFileSync(
        join(directory, "preparation/personal", draft.id, "adapter.test.mjs"),
        "utf8",
      ),
    ).toContain("foreign account rejected");
    expect(() =>
      preparation.prepare("lunna", integration.id, "bad", "bad"),
    ).toThrow();
    expect(() => preparation.command("personal", draft.id)).toThrow("sha256");
    const configured = new PreparationService(
      { ...config, JARVIS_RUNNER_IMAGE: `node@sha256:${"a".repeat(64)}` },
      database,
      integrations,
    );
    const command = configured.command("personal", draft.id);
    expect(command).toContain("--network=none");
    expect(command).toContain("--read-only");
    expect(command).toContain("--pull=never");
    expect(command.some((value) => value.includes("API_KEY"))).toBe(false);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
it("researches fixed official destinations without credentials and scopes before fetching", async () => {
  const database = openDatabase(":memory:");
  try {
    const integrations = new IntegrationService(database);
    const integration = integrations.beginMailboxSetup("personal", "fixture");
    const called: string[] = [];
    const service = new PreparationService(
      readConfig({}),
      database,
      integrations,
      async (url, options) => {
        called.push(String(url));
        expect(options?.headers).toEqual({ Accept: "text/html" });
        return new Response(
          "<main><h1>Incremental mail</h1><script>not documentation</script><p>Use delegated read scopes.</p></main>",
        );
      },
    );
    await expect(
      service.research(
        "lunna",
        integration.id,
        "consent",
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow();
    expect(called).toHaveLength(0);
    const result = await service.research(
      "personal",
      integration.id,
      "incremental-mail",
      AbortSignal.timeout(5000),
    );
    expect(result.text).toContain("delegated read");
    expect(result.text).not.toContain("not documentation");
    expect(called).toEqual([
      "https://learn.microsoft.com/en-us/graph/delta-query-messages",
    ]);
    expect(integrations.require("personal", integration.id).status).toBe(
      "needs_user",
    );
  } finally {
    database.close();
  }
});
it("exposes fixture authorisation only with the explicit setup grant", async () => {
  const database = openDatabase(":memory:");
  const fixture = await new MailboxFixture(database).start();
  try {
    const config = readConfig({});
    const integrations = new IntegrationService(database);
    const integration = integrations.beginMailboxSetup("personal", "fixture");
    const memory = new MemoryService(database);
    const scheduler = new MonitorScheduler(database, integrations, memory);
    const chat = new ChatService(database, memory, new JarvisRuntime(config));
    const preparation = new PreparationService(config, database, integrations);
    const turnId = crypto.randomUUID();
    const conversationId = crypto.randomUUID();
    database.prepare("INSERT INTO conversations VALUES (?, 'personal', ?)").run(conversationId, new Date().toISOString());
    database.prepare("INSERT INTO turns VALUES (?, 'personal', ?, 'fixture-request', 'running', '', NULL, ?)").run(turnId, conversationId, new Date().toISOString());
    const tools = taskTools(
      {
        workspaceId: "personal",
        turnId,
        integrationId: integration.id,
        message: "Set up the fixture mailbox",
        allowPreparation: true,
      },
      new AbortController().signal,
      memory,
      integrations,
      scheduler,
      chat,
      preparation,
      undefined,
      fixture,
    );
    expect(tools.tools).toContain("mcp__jarvis__authorise_fixture_monitor");
    expect(tools.tools).toContain("mcp__jarvis__repair_fixture_route");
    expect(tools.tools).toContain("mcp__jarvis__inspect_mailbox");
    expect(tools.tools).not.toContain("mcp__jarvis__start_owner_consent");
    const registered = tools.mcpServers.jarvis.instance as unknown as {
      _registeredTools: Record<
        string,
        { handler: (input: unknown) => Promise<unknown> }
      >;
    };
    const activation = await registered._registeredTools.authorise_fixture_monitor.handler({ route: "api" });
    const envelope = activation as { content: { text: string }[] };
    const activationResult = JSON.parse(envelope.content[0].text) as { integration: { status: string } };
    expect(activationResult.integration.status).toBe("active");
    expect(integrations.require("personal", integration.id).status).toBe("active");
    const inspection = await registered._registeredTools.inspect_mailbox.handler({});
    const inspectionEnvelope = inspection as { content: { text: string }[] };
    const inspectionResult = JSON.parse(inspectionEnvelope.content[0].text) as { receipt: { newItems: number } };
    expect(inspectionResult.receipt.newItems).toBe(3);
    const sourceId = memory.addSource(
      "personal",
      "Project review occurred on the agreed date.",
      "user",
      null,
      `user:${turnId}`,
    );
    await registered._registeredTools.propose_memory.handler({
      text: "The project review occurred on the agreed date.",
      kind: "event",
      subjects: ["Project review"],
      sourceRefs: [sourceId],
      occurredAt: "2026-09-18T10:00:00.000Z",
    });
    tools.commitMemories?.();
    expect(
      memory.list("personal").find((record) => record.text.startsWith("The project review")),
    ).toMatchObject({ occurredAt: "2026-09-18T10:00:00.000Z", status: "tentative" });
  } finally {
    await fixture.close();
    database.close();
  }
});
