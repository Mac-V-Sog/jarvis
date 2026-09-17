import { join } from "node:path";
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import {
  serializerCompiler,
  validatorCompiler,
  jsonSchemaTransform,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { registerAuth } from "./auth.js";
import { ChatService } from "./chat.js";
import { readConfig, type Config } from "./config.js";
import { AppError } from "./errors.js";
import type { IntegrationService } from "./integrations.js";
import type { MemoryService } from "./memory.js";
import type { JarvisRuntime } from "./runtime.js";
import { UsageLedger } from "./usage.js";
import { writeReadableViews } from "./views.js";
import type { MailboxFixture } from "./mailbox.js";
import { FixtureApiConnector } from "./mailbox.js";
import type { ManagedBrowser } from "./browser.js";
import { MonitorScheduler } from "./scheduler.js";
import { taskTools } from "./tools.js";
import type { GraphSetup } from "./graph.js";
import multipart from "@fastify/multipart";
import { VoiceService, maxAudioBytes } from "./voice.js";
import { PreparationService } from "./preparation.js";
import { monitoringSchema } from "./integrations.js";
import { outlookOrigin, type OutlookBrowser } from "./outlook-browser.js";
import { TaskService, taskSourceSchema } from "./tasks.js";
import { TaskBrowser } from "./task-browser.js";
import { ScheduledTaskRunner } from "./task-runner.js";

export const workspaceSchema = z.enum(["personal", "lunna"]);
const scopedQuery = z.object({ workspaceId: workspaceSchema });
const idParams = z.object({ id: z.string().min(1).max(200) });
const memoryBody = z.object({
  workspaceId: workspaceSchema,
  kind: z.enum(["fact", "preference", "event"]),
  text: z.string().min(1).max(2000),
  subjects: z.array(z.string().max(100)).max(12).default([]),
  occurredAt: z.iso.datetime().nullable().default(null),
});
export type Dependencies = {
  memory: MemoryService;
  integrations: IntegrationService;
  runtime: JarvisRuntime;
  database: import("better-sqlite3").Database;
  config?: Config;
  chat?: ChatService;
  ledger?: UsageLedger;
  voice?: VoiceService;
  fixture?: MailboxFixture;
  browser?: ManagedBrowser;
  scheduler?: MonitorScheduler;
  graph?: GraphSetup;
  outlook?: OutlookBrowser;
  tasks?: TaskService;
  taskBrowser?: TaskBrowser;
  taskRunner?: ScheduledTaskRunner;
};

export async function createApp(dependencies: Dependencies) {
  const config = dependencies.config ?? readConfig();
  const raw = Fastify({
    logger: false,
    bodyLimit: 128 * 1024,
    trustProxy: ["loopback"],
  });
  raw.setValidatorCompiler(validatorCompiler);
  raw.setSerializerCompiler(serializerCompiler);
  raw.setErrorHandler((error, request, reply) => {
    const reportedStatus = (error as { statusCode?: number }).statusCode;
    const status =
      error instanceof AppError
        ? error.statusCode
        : error instanceof z.ZodError ||
            (error as { validation?: unknown }).validation
          ? 400
          : reportedStatus && reportedStatus >= 400 && reportedStatus < 500
            ? reportedStatus
            : 500;
    reply.code(status).send({
      error:
        error instanceof AppError
          ? error.message
          : status === 400
            ? "Invalid request"
            : "Request failed",
      requestId: request.id,
    });
  });
  await registerAuth(raw, config, dependencies.database);
  await raw.register(multipart, {
    limits: { fileSize: maxAudioBytes, files: 1, fields: 0, parts: 1 },
  });
  await raw.register(swagger, {
    openapi: { info: { title: "Jarvis", version: "0.2.0" } },
    transform: jsonSchemaTransform,
  });
  const app = raw.withTypeProvider<ZodTypeProvider>();
  const chat =
    dependencies.chat ??
    new ChatService(
      dependencies.database,
      dependencies.memory,
      dependencies.runtime,
    );
  const ledger =
    dependencies.ledger ??
    new UsageLedger(
      dependencies.database,
      Math.round(config.JARVIS_METERED_GBP * 100),
      config.JARVIS_GBP_PER_USD,
    );
  const taskBrowser =
    dependencies.taskBrowser ?? new TaskBrowser(config.dataDir);
  const tasks =
    dependencies.tasks ?? new TaskService(dependencies.database);
  tasks.recover();
  const taskRunner =
    dependencies.taskRunner ??
    new ScheduledTaskRunner({
      database: dependencies.database,
      tasks,
      taskBrowser,
      runtime: dependencies.runtime,
    });
  const scheduler =
    dependencies.scheduler ??
    new MonitorScheduler(
      dependencies.database,
      dependencies.integrations,
      dependencies.memory,
      tasks,
      taskRunner,
    );
  scheduler.canMaintain = () => !chat.busy;
  const preparation = new PreparationService(
    config,
    dependencies.database,
    dependencies.integrations,
  );
  const voice = dependencies.voice ?? new VoiceService(config, ledger);
  await voice.expire();
  const audioExpiry = setInterval(() => {
    void voice.expire().catch(() => {});
  }, 60000);
  audioExpiry.unref();
  chat.tools = (input, signal) =>
    taskTools(
      input,
      signal,
      dependencies.memory,
      dependencies.integrations,
      scheduler,
      chat,
      preparation,
      dependencies.graph,
      dependencies.fixture,
      dependencies.browser,
      config.JARVIS_MODE === "live" ? dependencies.outlook : undefined,
      tasks,
      taskBrowser,
    );
  dependencies.memory.onChange = (workspace, forgotten) => {
    voice.close(workspace);
    void dependencies.outlook?.close();
    for (const integration of dependencies.integrations.list(workspace))
      dependencies.browser?.clearScreenshot(integration.id);
    chat.invalidate(workspace, forgotten);
    dependencies.database
      .prepare(
        "DELETE FROM mail_receipts WHERE source_id NOT IN (SELECT id FROM sources)",
      )
      .run();
    dependencies.database
      .prepare(
        "DELETE FROM notifications WHERE workspace_id = ? AND EXISTS (SELECT 1 FROM json_each(notifications.source_refs) WHERE value NOT IN (SELECT id FROM sources))",
      )
      .run(workspace);
    writeReadableViews(
      join(config.dataDir, "views"),
      workspace,
      dependencies.memory,
      dependencies.integrations,
    );
  };
  dependencies.integrations.onChange = (workspace) => {
    writeReadableViews(
      join(config.dataDir, "views"),
      workspace,
      dependencies.memory,
      dependencies.integrations,
    );
    chat.publish(workspace, { type: "integrations" });
  };
  scheduler.onChange = (workspace) =>
    chat.publish(workspace, { type: "notifications" });
  tasks.onChange = (workspace) =>
    chat.publish(workspace, { type: "tasks" });
  for (const workspace of ["personal", "lunna"] as const)
    writeReadableViews(
      join(config.dataDir, "views"),
      workspace,
      dependencies.memory,
      dependencies.integrations,
    );
  app.addHook("onClose", async () => {
    clearInterval(audioExpiry);
    voice.close();
    await chat.close();
    await scheduler.close();
    await taskBrowser.close();
    await dependencies.browser?.close();
    await dependencies.outlook?.close();
    await dependencies.graph?.close();
  });
  app.get("/health/live", async () => ({ status: "ok" }));
  app.get("/health/ready", async () => {
    dependencies.database.prepare("SELECT 1").get();
    return {
      status: "ready",
      mode: config.JARVIS_MODE,
      runtime: dependencies.runtime.mode,
    };
  });
  app.get("/api/schema", async () => app.swagger());
  app.get("/api/settings", async () => ({
    mode: config.JARVIS_MODE,
    runtime: dependencies.runtime.mode,
    model: config.JARVIS_MODEL ?? null,
    timezone: "Europe/Oslo",
    workspaces: ["personal", "lunna"],
    usage: ledger.totals(),
    embeddings: config.JARVIS_EMBEDDINGS,
    embeddingWorkspaces: config.approvedWorkspaces,
    voice: {
      enabled: config.JARVIS_VOICE,
      workspaces: config.voiceWorkspaces,
      model: config.JARVIS_TTS_MODEL,
      voice: config.JARVIS_TTS_VOICE,
    },
    graphConfigured: Boolean(dependencies.graph),
    browserConfigured: config.JARVIS_MODE === "live" && Boolean(dependencies.outlook),
    execution: "trusted_connectors_only",
  }));
  app.post(
    "/api/voice/:id/transcribe",
    {
      schema: { params: z.object({ id: z.uuid() }), querystring: scopedQuery },
    },
    async (request) => {
      if (
        !config.JARVIS_VOICE ||
        !config.voiceWorkspaces.includes(request.query.workspaceId)
      )
        throw new AppError(
          403,
          "Voice processing not approved for this workspace",
        );
      const file = await request.file();
      if (!file) throw new AppError(400, "Recording is required");
      const buffer = await file.toBuffer();
      return voice.transcribe(
        request.query.workspaceId,
        request.params.id,
        buffer,
        file.mimetype,
      );
    },
  );
  app.post(
    "/api/voice/:id/speak",
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        body: scopedQuery.extend({ turnId: z.uuid() }),
      },
    },
    async (request, reply) => {
      const turn = chat.turn(request.body.workspaceId, request.body.turnId);
      if (turn.status !== "completed")
        throw new AppError(409, "Only completed replies can be spoken");
      const audio = await voice.speak(
        request.body.workspaceId,
        request.params.id,
        turn.answer,
      );
      if (
        chat.turn(request.body.workspaceId, request.body.turnId).answer !==
        turn.answer
      )
        throw new AppError(409, "Reply changed while audio was generated");
      return reply.type("audio/mpeg").send(audio);
    },
  );
  app.post(
    "/api/voice/:id/cancel",
    { schema: { params: z.object({ id: z.uuid() }), body: scopedQuery } },
    async (request) => {
      voice.cancel(request.body.workspaceId, request.params.id);
      return { cancelled: true };
    },
  );
  app.get(
    "/api/conversations",
    { schema: { querystring: scopedQuery } },
    async (request) => chat.list(request.query.workspaceId),
  );
  app.get(
    "/api/conversations/:id",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) =>
      chat.conversation(request.query.workspaceId, request.params.id),
  );
  app.post(
    "/api/chat",
    {
      schema: {
        body: z.object({
          workspaceId: workspaceSchema,
          conversationId: z.uuid().optional(),
          turnId: z.uuid(),
          message: z.string().trim().min(1).max(8000),
          integrationId: z.uuid().optional(),
          allowPreparation: z.boolean().default(false),
          allowMarkRead: z.boolean().default(false),
        }),
      },
    },
    async (request, reply) => reply.code(202).send(chat.start(request.body)),
  );
  app.get(
    "/api/chat/:id",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) => chat.turn(request.query.workspaceId, request.params.id),
  );
  app.post(
    "/api/chat/:id/stop",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => chat.stop(request.body.workspaceId, request.params.id),
  );
  const streams = new Set<() => void>();
  app.addHook("onResponse", async (request, reply) => {
    if (request.url === "/api/auth/logout" && reply.statusCode === 200) {
      for (const close of streams) close();
      await chat.close();
    }
  });
  app.addHook("preClose", async () => {
    for (const close of streams) close();
  });
  app.get(
    "/api/events",
    { schema: { querystring: scopedQuery } },
    async (request, reply) => {
      if (streams.size >= 8)
        throw new AppError(429, "Too many open event streams");
      reply.hijack();
      for (const [name, value] of Object.entries(reply.getHeaders()))
        if (value !== undefined) reply.raw.setHeader(name, value);
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      const authorised = () =>
        config.JARVIS_MODE === "development" ||
        Boolean(
          dependencies.database
            .prepare(
              "SELECT 1 FROM auth_sessions WHERE id = ? AND owner = ? AND expires_at > ?",
            )
            .get(
              request.session.get("id") ?? "",
              config.JARVIS_OWNER,
              Date.now(),
            ),
        );
      const send = (event: unknown) => {
        if (authorised() && !reply.raw.destroyed)
          reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      };
      send({ type: "sync" });
      chat.events.on(request.query.workspaceId, send);
      const heartbeat = setInterval(() => {
        if (!authorised()) close();
        else if (!reply.raw.destroyed) reply.raw.write(": heartbeat\n\n");
      }, 15000);
      const close = () => {
        clearInterval(heartbeat);
        chat.events.off(request.query.workspaceId, send);
        streams.delete(close);
        reply.raw.end();
      };
      streams.add(close);
      request.raw.on("close", close);
    },
  );
  app.get(
    "/api/memory",
    { schema: { querystring: scopedQuery } },
    async (request) => dependencies.memory.list(request.query.workspaceId),
  );
  app.get(
    "/api/memory/search",
    {
      schema: {
        querystring: scopedQuery.extend({ q: z.string().min(1).max(2000) }),
      },
    },
    async (request) =>
      dependencies.memory.hybridSearch(
        request.query.workspaceId,
        request.query.q,
      ),
  );
  app.get(
    "/api/sources/:id",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) =>
      request.params.id.startsWith("memory:")
        ? dependencies.memory.require(
            request.query.workspaceId,
            request.params.id.slice(7).split("@")[0],
          )
        : dependencies.memory.source(
            request.query.workspaceId,
            request.params.id,
          ),
  );
  app.post("/api/memory", { schema: { body: memoryBody } }, async (request) => {
    const source = dependencies.memory.addSource(
      request.body.workspaceId,
      request.body.text,
      "user",
    );
    return dependencies.memory.remember({
      ...request.body,
      sourceRefs: [source],
      evidenceClass: "user",
    });
  });
  app.put(
    "/api/memory/:id",
    {
      schema: {
        params: idParams,
        body: memoryBody.extend({
          expectedRevision: z.number().int().positive(),
        }),
      },
    },
    async (request) => {
      dependencies.memory.require(
        request.body.workspaceId,
        request.params.id,
        request.body.expectedRevision,
      );
      const source = dependencies.memory.addSource(
        request.body.workspaceId,
        request.body.text,
        "user",
      );
      return dependencies.memory.correct(
        request.params.id,
        request.body.expectedRevision,
        { ...request.body, sourceRefs: [source], evidenceClass: "user" },
      );
    },
  );
  app.delete(
    "/api/memory/:id",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({
          expectedRevision: z.number().int().positive(),
        }),
      },
    },
    async (request) => {
      const record = dependencies.memory.require(
        request.body.workspaceId,
        request.params.id,
      );
      if (record.revision !== request.body.expectedRevision)
        throw new AppError(409, "Memory revision conflict");
      dependencies.memory.forget(
        request.params.id,
        request.body.expectedRevision,
        request.body.workspaceId,
      );
      return { forgotten: true };
    },
  );
  app.post(
    "/api/memory/summary",
    {
      schema: {
        body: scopedQuery.extend({ subject: z.string().min(1).max(100) }),
      },
    },
    async (request) => ({
      summary: dependencies.memory.refreshSummary(
        request.body.workspaceId,
        request.body.subject,
      ),
    }),
  );
  app.get(
    "/api/memory/maintenance",
    { schema: { querystring: scopedQuery } },
    async (request) =>
      dependencies.memory.maintenanceStatus(request.query.workspaceId),
  );
  app.post(
    "/api/memory/reindex",
    { schema: { body: scopedQuery } },
    async (request) => ({
      indexed: await dependencies.memory.rebuildEmbeddings(
        request.body.workspaceId,
        true,
      ),
    }),
  );
  app.get(
    "/api/integrations",
    { schema: { querystring: scopedQuery } },
    async (request) =>
      dependencies.integrations.list(request.query.workspaceId),
  );
  app.get(
    "/api/jobs",
    { schema: { querystring: scopedQuery } },
    async (request) => scheduler.jobs(request.query.workspaceId),
  );
  app.get(
    "/api/notifications",
    { schema: { querystring: scopedQuery } },
    async (request) => scheduler.notifications(request.query.workspaceId),
  );
  app.post(
    "/api/jobs/reminder",
    {
      schema: {
        body: scopedQuery.extend({
          id: z.uuid(),
          text: z.string().trim().min(1).max(1000),
          due: z.iso.datetime(),
        }),
      },
    },
    async (request) =>
      scheduler.createReminder(
        request.body.workspaceId,
        request.body.id,
        request.body.text,
        request.body.due,
      ),
  );
  app.post(
    "/api/jobs/:id/control",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({
          action: z.enum(["pause", "resume", "cancel"]),
        }),
      },
    },
    async (request) =>
      scheduler.controlReminder(
        request.body.workspaceId,
        request.params.id,
        request.body.action,
      ),
  );

  // ----------------------------------------------------
  // Scheduled Tasks API
  // ----------------------------------------------------
  app.get(
    "/api/tasks",
    { schema: { querystring: scopedQuery } },
    async (request) => tasks.listTasks(request.query.workspaceId),
  );
  app.post(
    "/api/tasks",
    {
      schema: {
        body: scopedQuery.extend({
          title: z.string().trim().min(1).max(120),
          instructions: z.string().trim().min(1).max(8000),
          scheduleType: z
            .enum(["one_off", "daily", "weekdays", "weekly"])
            .default("daily"),
          scheduleTime: z
            .string()
            .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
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
        }),
      },
    },
    async (request) => tasks.createTask(request.body.workspaceId, request.body),
  );
  app.get(
    "/api/tasks/:id",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) =>
      tasks.getTask(request.query.workspaceId, request.params.id),
  );
  app.put(
    "/api/tasks/:id",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({
          title: z.string().trim().min(1).max(120).optional(),
          instructions: z.string().trim().min(1).max(8000).optional(),
          scheduleType: z
            .enum(["one_off", "daily", "weekdays", "weekly"])
            .optional(),
          scheduleTime: z
            .string()
            .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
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
        }),
      },
    },
    async (request) =>
      tasks.updateTask(
        request.body.workspaceId,
        request.params.id,
        request.body,
      ),
  );
  app.post(
    "/api/tasks/:id/activate",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) =>
      tasks.activateTask(request.body.workspaceId, request.params.id),
  );
  app.post(
    "/api/tasks/:id/pause",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) =>
      tasks.pauseTask(request.body.workspaceId, request.params.id),
  );
  app.post(
    "/api/tasks/:id/resume",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) =>
      tasks.resumeTask(request.body.workspaceId, request.params.id),
  );
  app.post(
    "/api/tasks/:id/archive",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) =>
      tasks.archiveTask(request.body.workspaceId, request.params.id),
  );
  app.post(
    "/api/tasks/:id/run",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      await scheduler.runScheduledTask(
        request.body.workspaceId,
        request.params.id,
        null,
        "manual",
      );
      return { triggered: true };
    },
  );
  app.delete(
    "/api/tasks/:id",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      tasks.deleteTask(request.body.workspaceId, request.params.id);
      return { deleted: true };
    },
  );
  app.get(
    "/api/tasks/:id/runs",
    {
      schema: {
        params: idParams,
        querystring: scopedQuery.extend({
          limit: z.coerce.number().int().min(1).max(50).default(20),
        }),
      },
    },
    async (request) =>
      tasks.listTaskRuns(
        request.query.workspaceId,
        request.params.id,
        request.query.limit,
      ),
  );
  app.get(
    "/api/tasks/runs/:id",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) =>
      tasks.getTaskRun(request.query.workspaceId, request.params.id),
  );

  // ----------------------------------------------------
  // Browser Sessions API
  // ----------------------------------------------------
  app.get(
    "/api/browser-sessions",
    { schema: { querystring: scopedQuery } },
    async (request) => tasks.listBrowserSessions(request.query.workspaceId),
  );
  app.post(
    "/api/browser-sessions",
    {
      schema: {
        body: scopedQuery.extend({
          label: z.string().trim().min(1).max(100),
          startUrl: z.string().url().max(1000),
          channel: z.enum(["chromium", "msedge"]).default("chromium"),
        }),
      },
    },
    async (request) =>
      tasks.createBrowserSession(request.body.workspaceId, request.body),
  );
  app.post(
    "/api/browser-sessions/:id/login",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      const session = tasks.getBrowserSession(
        request.body.workspaceId,
        request.params.id,
      );
      return taskBrowser.beginOwnerLogin(
        request.body.workspaceId,
        request.params.id,
        session.startUrl,
        session.channel,
      );
    },
  );
  app.post(
    "/api/browser-sessions/:id/complete",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      await taskBrowser.finishOwnerLogin(
        request.body.workspaceId,
        request.params.id,
      );
      return tasks.updateBrowserSession(
        request.body.workspaceId,
        request.params.id,
        {
          status: "ready",
        },
      );
    },
  );
  app.delete(
    "/api/browser-sessions/:id",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      taskBrowser
        .getProfiles()
        .resetProfile(request.body.workspaceId, request.params.id);
      tasks.deleteBrowserSession(
        request.body.workspaceId,
        request.params.id,
      );
      return { deleted: true };
    },
  );
  app.get(
    "/api/integrations/:id/monitoring",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) =>
      dependencies.integrations.monitoring(
        request.query.workspaceId,
        request.params.id,
      ),
  );
  app.put(
    "/api/integrations/:id/monitoring",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({ settings: monitoringSchema }),
      },
    },
    async (request) =>
      dependencies.integrations.configureMonitoring(
        request.body.workspaceId,
        request.params.id,
        request.body.settings,
      ),
  );
  app.post(
    "/api/integrations/:id/resume",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) =>
      dependencies.integrations.resume(
        request.body.workspaceId,
        request.params.id,
      ),
  );
  app.post(
    "/api/notifications/:id/read",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      dependencies.database
        .prepare(
          "UPDATE notifications SET read_at = ? WHERE id = ? AND workspace_id = ?",
        )
        .run(
          new Date().toISOString(),
          request.params.id,
          request.body.workspaceId,
        );
      return { read: true };
    },
  );
  app.post(
    "/api/integrations/mailbox",
    {
      schema: {
        body: scopedQuery.extend({
          accountLabel: z.string().min(1).max(100),
          route: z.enum(["api", "browser"]).default("api"),
          provider: z.enum(["fixture", "graph", "outlook-browser"]).default("fixture"),
          personal: z.boolean().default(false),
          browserChannel: z.enum(["chromium", "msedge"]).optional(),
        }),
      },
    },
    async (request) => {
      if (request.body.provider === "outlook-browser") {
        if (!dependencies.outlook || config.JARVIS_MODE !== "live")
          throw new AppError(403, "Real browser accounts require owner-authenticated live mode");
        return dependencies.integrations.prepareOutlook(request.body.workspaceId, request.body.accountLabel, request.body.personal, request.body.browserChannel);
      }
      if (request.body.provider === "fixture" && config.JARVIS_MODE !== "development")
        throw new AppError(403, "Test mailboxes are development-only");
      if (request.body.provider === "graph" && !dependencies.graph)
        throw new AppError(
          503,
          "Configure a Microsoft application registration and live owner authentication first",
        );
      return dependencies.integrations.beginMailboxSetup(
        request.body.workspaceId,
        request.body.accountLabel,
        request.body.route,
        request.body.provider,
      );
    },
  );
  app.get(
    "/api/integrations/:id/handoff",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) => {
      dependencies.integrations.require(
        request.query.workspaceId,
        request.params.id,
      );
      return (
        dependencies.graph?.state(
          request.query.workspaceId,
          request.params.id,
        ) ?? { status: "not_configured" }
      );
    },
  );
  app.post(
    "/api/integrations/:id/browser-login",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      if (!dependencies.outlook || config.JARVIS_MODE !== "live")
        throw new AppError(403, "Real browser accounts require owner-authenticated live mode");
      const integration = dependencies.integrations.require(request.body.workspaceId, request.params.id);
      outlookOrigin(integration);
      dependencies.integrations.needsLogin(request.body.workspaceId, integration.id);
      return dependencies.outlook.beginLogin(integration);
    },
  );
  app.put(
    "/api/integrations/:id/browser-setup",
    { schema: { params: idParams, body: scopedQuery.extend({ accountLabel: z.email().max(100), personal: z.boolean(), browserChannel: z.enum(["chromium", "msedge"]) }) } },
    async (request) => {
      if (!dependencies.outlook || config.JARVIS_MODE !== "live")
        throw new AppError(403, "Real browser accounts require owner-authenticated live mode");
      const integration = dependencies.integrations.require(request.body.workspaceId, request.params.id);
      return dependencies.integrations.updateOutlook(
        request.body.workspaceId,
        integration.id,
        request.body.accountLabel,
        request.body.personal,
        request.body.browserChannel,
        async (identityChanged) => {
          if (identityChanged) await dependencies.outlook!.resetProfile(integration);
          else await dependencies.outlook!.closeAccount(integration.id);
        },
      );
    },
  );
  app.post(
    "/api/integrations/:id/browser-verify",
    { schema: { params: idParams, body: scopedQuery.extend({ approveRead: z.literal(true) }) } },
    async (request) => {
      if (!dependencies.outlook || config.JARVIS_MODE !== "live")
        throw new AppError(403, "Real browser accounts require owner-authenticated live mode");
      const integration = dependencies.integrations.require(request.body.workspaceId, request.params.id);
      return dependencies.integrations.activate(request.body.workspaceId, integration.id, dependencies.outlook.connector(integration), "browser", outlookOrigin(integration));
    },
  );
  app.post(
    "/api/integrations/:id/authorise-graph",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({
          approveRead: z.literal(true),
          rescan: z.boolean().default(false),
        }),
      },
    },
    async (request) => {
      if (!dependencies.graph)
        throw new AppError(503, "Microsoft Graph is not configured");
      return dependencies.graph.begin(
        request.body.workspaceId,
        request.params.id,
        request.body.rescan,
      );
    },
  );
  app.post(
    "/api/integrations/:id/browser-browse",
    { schema: { params: idParams, body: scopedQuery.extend({ action: z.enum(["inbox", "snapshot", "search", "open", "folder", "scroll"]), value: z.string().max(300).default(""), allowMarkRead: z.boolean().default(false) }) } },
    async (request) => {
      if (!dependencies.outlook || config.JARVIS_MODE !== "live")
        throw new AppError(403, "Real browser accounts require owner-authenticated live mode");
      const integration = dependencies.integrations.require(request.body.workspaceId, request.params.id);
      if (!integration.grantedOperations.includes("read") || !["active", "degraded"].includes(integration.status))
        throw new AppError(403, "Verify the account's read access before browsing");
      return dependencies.outlook.browse(integration, AbortSignal.timeout(120000), request.body.action, request.body.value, request.body.allowMarkRead);
    },
  );
  app.post(
    "/api/integrations/:id/authorise-fixture",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({
          route: z.enum(["api", "browser"]),
          approveRead: z.literal(true),
        }),
      },
    },
    async (request) => {
      const integration = dependencies.integrations.require(
        request.body.workspaceId,
        request.params.id,
      );
      if (!dependencies.fixture || integration.provider !== "fixture")
        throw new AppError(503, "Fixture not available");
      const token = await dependencies.fixture.grant(request.body.workspaceId);
      const connector =
        request.body.route === "browser"
          ? dependencies.browser?.connector(
              request.body.workspaceId,
              integration.id,
              dependencies.fixture.origin,
              token,
            )
          : new FixtureApiConnector(
              dependencies.fixture,
              request.body.workspaceId,
              token,
            );
      if (!connector) throw new AppError(503, "Managed browser unavailable");
      return dependencies.integrations.activate(
        request.body.workspaceId,
        integration.id,
        connector,
        request.body.route,
        dependencies.fixture.origin,
      );
    },
  );
  app.post(
    "/api/integrations/:id/pause",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) => {
      dependencies.graph?.cancel(request.body.workspaceId, request.params.id);
      dependencies.integrations.pause(
        request.body.workspaceId,
        request.params.id,
      );
      if (dependencies.integrations.require(request.body.workspaceId, request.params.id).provider === "outlook-browser")
        await dependencies.outlook?.close();
      return { paused: true };
    },
  );
  app.post(
    "/api/integrations/:id/check",
    { schema: { params: idParams, body: scopedQuery } },
    async (request) =>
      scheduler.check(request.body.workspaceId, request.params.id),
  );
  app.get(
    "/api/integrations/:id/screenshot",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request, reply) => {
      dependencies.integrations.require(
        request.query.workspaceId,
        request.params.id,
      );
      const image = dependencies.browser?.screenshot(request.params.id);
      if (!image)
        throw new AppError(404, "No browser capture for this account");
      return reply.type("image/png").send(image);
    },
  );
  app.post(
    "/api/fixture/deliver",
    { schema: { body: scopedQuery } },
    async (request) => {
      if (config.JARVIS_MODE !== "development" || !dependencies.fixture)
        throw new AppError(403, "Fixture injection is development-only");
      return dependencies.fixture.deliver(
        request.body.workspaceId,
        "Fixture arrival",
        "colleague@example.test",
        "A new fixture message for the next monitor check.",
      );
    },
  );
  app.get(
    "/api/integrations/:id/preparation",
    { schema: { params: idParams, querystring: scopedQuery } },
    async (request) =>
      preparation.list(request.query.workspaceId, request.params.id),
  );
  app.post(
    "/api/integrations/:id/preparation",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({
          plan: z.string().min(1).max(8000),
          source: z.string().min(1).max(32000),
        }),
      },
    },
    async (request) =>
      preparation.prepare(
        request.body.workspaceId,
        request.params.id,
        request.body.plan,
        request.body.source,
      ),
  );
  app.post(
    "/api/integrations/:id/preparation/test",
    {
      schema: {
        params: idParams,
        body: scopedQuery.extend({ preparationId: z.uuid() }),
      },
    },
    async (request) =>
      preparation.test(
        request.body.workspaceId,
        request.params.id,
        request.body.preparationId,
        AbortSignal.timeout(60000),
      ),
  );
  return app;
}
