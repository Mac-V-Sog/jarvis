import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readConfig, readLiveConfig } from "./config.js";
import { JarvisRuntime } from "./runtime.js";
import { UsageLedger } from "./usage.js";
import { openDatabase } from "./database.js";
import { lockInstance } from "./instance.js";

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((action) => action()));
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-test-"));
  const database = openDatabase(":memory:");
  cleanup.push(() => {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { database, config: readConfig({ JARVIS_DATA_DIR: directory }) };
}
describe("Runtime safety", () => {
  it("separates the live launcher port from development and preserves explicit settings", () => {
    const owner = {
      JARVIS_PASSWORD_HASH: `${"ab".repeat(16)}:${"cd".repeat(64)}`,
      JARVIS_SESSION_KEY: "ef".repeat(32),
      OPENROUTER_API_KEY: "fixture-only-key",
    };
    const live = readLiveConfig(owner);
    expect(readConfig({})).toMatchObject({ PORT: 3000, origin: "http://127.0.0.1:3000" });
    expect(live).toMatchObject({ PORT: 3001, origin: "http://127.0.0.1:3001", JARVIS_RUNTIME: "claude", JARVIS_PROVIDER: "openrouter" });
    expect(live.JARVIS_PASSWORD_HASH).toBe(owner.JARVIS_PASSWORD_HASH);
    expect(live.JARVIS_SESSION_KEY).toBe(owner.JARVIS_SESSION_KEY);
    expect(readLiveConfig({ ...owner, PORT: "4200" })).toMatchObject({ PORT: 4200, origin: "http://127.0.0.1:4200" });
    expect(readLiveConfig({ ...owner, PORT: "4200", JARVIS_ORIGIN: "https://jarvis.example.test" })).toMatchObject({ PORT: 4200, origin: "https://jarvis.example.test" });
    expect(readLiveConfig(owner, true).JARVIS_RUNTIME).toBe("mock");
  });
  it("locks the database even when a second process uses a different data directory", async () => {
    const { config } = setup();
    const release = await lockInstance(config);
    const other = { ...config, dataDir: join(config.dataDir, "other") };
    try {
      await expect(lockInstance(other)).rejects.toThrow("already being held");
    } finally {
      await release();
    }
    const next = await lockInstance(other);
    await next();
    await next();
  });
  it("rejects non-loopback mocks and unconfigured live operation", () => {
    expect(() => readConfig({ HOST: "0.0.0.0" })).toThrow();
    expect(() => readConfig({ JARVIS_RUNTIME: "claude" })).toThrow();
    expect(() => readConfig({ JARVIS_MODE: "live" })).toThrow();
  });
  it("disables implicit tools and settings and gates even auto-approved calls", async () => {
    const { config } = setup();
    const runtime = new JarvisRuntime(config);
    const controller = new AbortController();
    const options = runtime.options(
      {
        workspaceId: "personal",
        message: "hello",
        memories: [],
        abortSignal: controller.signal,
      },
      controller,
    );
    expect(options.tools).toEqual([]);
    expect(options.settingSources).toEqual([]);
    expect(options.persistSession).toBe(false);
    expect(options.env?.OPENAI_API_KEY).toBeUndefined();
    expect(options.cwd).toContain("personal");
    const hook = options.hooks!.PreToolUse![0].hooks[0];
    const result = await hook(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "echo bad" },
        tool_use_id: "test",
        session_id: "test",
        transcript_path: "",
        cwd: "",
      },
      "test",
      { signal: controller.signal },
    );
    expect(result).toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });
  it("retains uncertain reservations and blocks new work at the cap", () => {
    const { database } = setup();
    const ledger = new UsageLedger(database, 20, 0.8);
    const reservation = ledger.reserve("personal", "claude", 0.25);
    ledger.uncertain(reservation);
    expect(ledger.totals().used).toBe(20);
    expect(() => ledger.reserve("lunna", "claude", 0.01)).toThrow();
    ledger.settle(reservation, 0.1);
    expect(ledger.totals().used).toBe(8);
  });
  it("routes OpenRouter credentials only into the explicitly selected SDK gateway", () => {
    const { config } = setup();
    const controller = new AbortController();
    const runtime = new JarvisRuntime({
      ...config,
      JARVIS_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: "fixture-token",
      ANTHROPIC_API_KEY: "must-not-use",
    });
    const options = runtime.options(
      {
        workspaceId: "personal",
        message: "hello",
        memories: [],
        abortSignal: controller.signal,
      },
      controller,
    );
    expect(options.env).toMatchObject({
      ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
      ANTHROPIC_AUTH_TOKEN: "fixture-token",
      ANTHROPIC_API_KEY: "",
    });
  });
  it("passes cancellation to the SDK and retains possible billing", async () => {
    const { config, database } = setup();
    const ledger = new UsageLedger(database, 100, 0.8);
    const controller = new AbortController();
    const runtime = new JarvisRuntime(
      { ...config, JARVIS_RUNTIME: "claude" },
      ledger,
      async function* ({ options }) {
        yield* [];
        controller.abort();
        expect(options.abortController!.signal.aborted).toBe(true);
        options.abortController!.signal.throwIfAborted();
      },
    );
    await expect(
      runtime.respond({
        workspaceId: "personal",
        message: "hello",
        memories: [],
        abortSignal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(ledger.totals().uncertain).toBe(20);
  });
  it("resolves model roles, applies task bounds, and rejects duplicate operationId replays", async () => {
    const { config, database } = setup();
    const ledger = new UsageLedger(database, 100, 0.8);
    const controller = new AbortController();
    const runtime = new JarvisRuntime(
      {
        ...config,
        JARVIS_MODEL: "claude-main",
        JARVIS_ECONOMY_MODEL: "claude-economy",
        JARVIS_BRIEFING_MODEL: "claude-briefing",
        JARVIS_RUNTIME: "claude",
      },
      ledger,
      async function* ({ options }) {
        expect(options.model).toBe("claude-briefing");
        expect(options.maxBudgetUsd).toBe(0.35);
        expect(options.maxTurns).toBe(20);
        yield {
          type: "result",
          subtype: "success",
          is_error: false,
          result: "Briefing complete",
          total_cost_usd: 0.1,
        } as never;
      },
    );

    const input = {
      workspaceId: "personal" as const,
      message: "Run morning briefing",
      memories: [],
      abortSignal: controller.signal,
      modelRole: "briefing" as const,
      maxBudgetUsd: 0.35,
      maxTurns: 20,
      timeoutSeconds: 300,
      operationId: "task_run:test_briefing:2026-09-22T06:00:00Z",
    };

    const res = await runtime.respond(input);
    expect(res).toBe("Briefing complete");

    // Second call with same operationId rejected by ledger replay protection
    await expect(runtime.respond(input)).rejects.toThrow(
      "Metered request was already submitted",
    );
  });
});
