import "dotenv/config";
import { config as loadEnvironment } from "dotenv";
import { join } from "node:path";
import { existsSync } from "node:fs";
import fastifyStatic from "@fastify/static";
import { openDatabase } from "./database.js";
import { IntegrationService } from "./integrations.js";
import { MemoryService } from "./memory.js";
import { JarvisRuntime } from "./runtime.js";
import { createApp } from "./app.js";
import { readConfig, readLiveConfig } from "./config.js";
import { UsageLedger } from "./usage.js";
import { ManagedBrowser, ManagedBrowserProfiles } from "./browser.js";
import { MailboxFixture } from "./mailbox.js";
import { MonitorScheduler } from "./scheduler.js";
import { HostedEmbeddings } from "./embeddings.js";
import { GraphSetup } from "./graph.js";
import { lockInstance } from "./instance.js";
import { OutlookBrowser } from "./outlook-browser.js";
import { TaskService } from "./tasks.js";
import { TaskBrowser } from "./task-browser.js";
import { ScheduledTaskRunner } from "./task-runner.js";

async function start() {
  if (process.argv.includes("--help")) {
    console.log("npm start: configured mode (mock by default). npm run start:live: owner-authenticated native app, with a hidden first-run password prompt and Claude chat. Add -- --no-ai for browser/API controls without paid reasoning. Existing provider/model settings take precedence; an existing OpenRouter key defaults to anthropic/claude-haiku-4.5. Startup makes no AI call. Docker and WSL are not required.");
    return;
  }
  const live = process.argv.includes("--live");
  if (live && (!process.env.JARVIS_PASSWORD_HASH || !process.env.JARVIS_SESSION_KEY)) {
    await import("./setup-owner.js");
    loadEnvironment({ path: process.env.DOTENV_CONFIG_PATH, override: true });
  }
  const config = live
    ? readLiveConfig(process.env, process.argv.includes("--no-ai"))
    : readConfig();
  const release = await lockInstance(config);
  let database: ReturnType<typeof openDatabase> | undefined;
  let fixture: MailboxFixture | undefined;
  let browser: ManagedBrowser | undefined;
  let outlook: OutlookBrowser | undefined;
  let taskBrowser: TaskBrowser | undefined;
  let scheduler: MonitorScheduler | undefined;
  let graph: GraphSetup | undefined;
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      await Promise.allSettled([
        scheduler?.close(),
        graph?.close(),
        browser?.close(),
        outlook?.close(),
        taskBrowser?.close(),
        fixture?.close(),
      ]);
      if (database?.open) database.close();
    } finally {
      await release();
    }
  };
  try {
    database = openDatabase(config.databasePath);
    const ledger = new UsageLedger(
      database,
      Math.round(config.JARVIS_METERED_GBP * 100),
      config.JARVIS_GBP_PER_USD,
    );
    const memory = new MemoryService(database, {
      embedding: config.JARVIS_EMBEDDINGS
        ? new HostedEmbeddings(config, ledger)
        : undefined,
      approvedWorkspaces: config.approvedWorkspaces,
      hardContextTokens: config.JARVIS_MEMORY_HARD_TOKENS,
    });
    const integrations = new IntegrationService(database);
    integrations.recover();
    fixture = config.JARVIS_MODE === "development" ? await new MailboxFixture(database).start() : undefined;
    browser = new ManagedBrowser(
      new ManagedBrowserProfiles(join(config.dataDir, "browser-profiles")),
    );
    outlook = new OutlookBrowser(
      new ManagedBrowserProfiles(join(config.dataDir, "browser-profiles")),
      () => browser!.close(),
    );
    taskBrowser = new TaskBrowser(config.dataDir);
    const tasks = new TaskService(database);
    tasks.recover();
    const runtime = new JarvisRuntime(config, ledger);
    const taskRunner = new ScheduledTaskRunner({
      database,
      tasks,
      taskBrowser,
      runtime,
    });
    if (config.JARVIS_MODE === "live")
      for (const workspace of ["personal", "lunna"] as const)
        for (const integration of integrations.list(workspace))
          if (integration.provider === "outlook-browser" && integration.lastSuccessfulTest)
            integrations.connectors.set(integration.id, outlook.connector(integration));
    scheduler = new MonitorScheduler(
      database,
      integrations,
      memory,
      tasks,
      taskRunner,
    );
    graph = config.JARVIS_GRAPH_CLIENT_ID
      ? new GraphSetup(config, database, integrations)
      : undefined;
    graph?.restore();
    app = await createApp({
      config,
      ledger,
      database,
      memory,
      integrations,
      fixture,
      browser,
      outlook,
      scheduler,
      graph,
      runtime,
      tasks,
      taskBrowser,
      taskRunner,
    });
    const assets = join(process.cwd(), "client", "dist");
    if (existsSync(assets)) await app.register(fastifyStatic, { root: assets });
    app.addHook("onClose", close);
    await app.listen({ port: config.PORT, host: config.HOST });
    scheduler.start();
    console.log(`Jarvis ${config.JARVIS_MODE}: ${config.origin}`);
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      process.once(signal, () => {
        void app!.close().then(() => process.exit(0));
      });
  } catch (error) {
    await app?.close().catch(() => {});
    await close();
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EADDRINUSE")
      throw new Error(
        `Jarvis could not start: port ${config.PORT} is already in use. Stop the other service or set PORT and a matching JARVIS_ORIGIN. Your saved owner credentials have not been changed.`,
        { cause: error },
      );
    throw new Error(
      "Jarvis startup failed; verify configuration, data access and available port. Resources released.",
      { cause: error },
    );
  }
}
await start().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
