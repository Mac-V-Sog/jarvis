import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Integration, WorkspaceKey } from "./types.js";
import { CronExpressionParser } from "cron-parser";
import { AppError } from "./errors.js";
import type { MailboxConnector } from "./mailbox.js";
import { z } from "zod";
import { outlookOrigins } from "./outlook-browser.js";

export const monitoringSchema = z
  .object({
    pollMinutes: z
      .union([z.literal(15), z.literal(30), z.literal(60)])
      .default(15),
    startHour: z.number().int().min(0).max(23).default(8),
    endHour: z.number().int().min(1).max(24).default(20),
    keywords: z
      .array(z.string().trim().min(1).max(60))
      .max(10)
      .default(["please", "deadline", "meeting"]),
  })
  .refine(
    (value) => value.endHour > value.startHour,
    "End hour must be later than start hour",
  );

export function nextCheck(
  now = new Date(),
  settings = monitoringSchema.parse({}),
) {
  const minutes =
    settings.pollMinutes === 60 ? "0" : `*/${settings.pollMinutes}`;
  return CronExpressionParser.parse(
    `${minutes} ${settings.startHour}-${settings.endHour - 1} * * *`,
    {
      currentDate: now,
      tz: "Europe/Oslo",
    },
  )
    .next()
    .toISOString();
}

export class IntegrationService {
  readonly connectors = new Map<string, MailboxConnector>();
  onChange: (workspace: WorkspaceKey) => void = () => {};
  onPause: (id: string) => void = () => {};
  constructor(private readonly database: Database.Database) {}
  list(workspaceId: WorkspaceKey) {
    return this.database
      .prepare(
        "SELECT * FROM integrations WHERE workspace_id = ? ORDER BY purpose",
      )
      .all(workspaceId)
      .map((row) => this.map(row as Record<string, string>));
  }
  prepareMailbox(
    workspaceId: WorkspaceKey,
    accountLabel: string,
    route: Integration["route"],
    provider: "fixture" | "graph" | "outlook-browser",
  ) {
    const existing = this.list(workspaceId).find(
      (integration) => integration.provider === provider,
    );
    if (existing && existing.accountLabel.toLowerCase() !== accountLabel.toLowerCase() && provider !== "fixture")
      throw new AppError(409, "A different mailbox is already registered for this provider in the workspace");
    return this.beginMailboxSetup(workspaceId, accountLabel, route, provider);
  }
  beginMailboxSetup(
    workspaceId: WorkspaceKey,
    accountLabel: string,
    route: Integration["route"] = "api",
    provider: "fixture" | "graph" | "outlook-browser" = "fixture",
  ) {
    const existing = this.list(workspaceId).find(
      (integration) => integration.provider === provider,
    );
    if (existing) return existing;
    if (provider === "outlook-browser" && (route !== "browser" || !z.email().safeParse(accountLabel).success))
      throw new AppError(400, "Outlook browser requires an email address and browser route");
    if (
      provider === "graph" &&
      (route !== "api" || !accountLabel.includes("@"))
    )
      throw new AppError(400, "Graph requires an email address and API route");
    const integration: Integration = {
      id: randomUUID(),
      workspaceId,
      accountLabel:
        provider === "fixture" ? `Fixture: ${accountLabel}` : accountLabel,
      purpose: "Mailbox monitoring",
      route,
      status: "needs_user",
      documentationUrl:
        provider === "graph"
          ? "https://learn.microsoft.com/en-us/graph/delta-query-messages"
          : null,
      grantedOperations: provider === "graph" ? ["read"] : ["read", "navigate"],
      schedule: "Every 15 minutes, 08:00-20:00 Europe/Oslo",
      checkpoint: null,
      lastSuccessfulTest: null,
      lastError: null,
      coverage:
        provider === "fixture"
          ? "Not connected. Confirm fixture read access to test this route."
          : provider === "outlook-browser"
            ? "Not connected. Sign in in the dedicated desktop browser, then verify the session."
            : "Not connected. Delegated Microsoft read consent required.",
    };
    this.database.transaction(() => {
      this.database
        .prepare(
          "INSERT INTO integrations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          integration.id,
          integration.workspaceId,
          integration.accountLabel,
          integration.purpose,
          integration.route,
          integration.status,
          integration.documentationUrl,
          JSON.stringify(integration.grantedOperations),
          integration.schedule,
          integration.checkpoint,
          integration.lastSuccessfulTest,
          integration.lastError,
          integration.coverage,
        );
      this.database
        .prepare(
          "INSERT INTO integration_config VALUES (?, ?, ?, NULL, '[]', ?, ?, NULL, 0)",
        )
        .run(
          integration.id,
          provider,
          provider === "fixture" ? `fixture:${workspaceId}` : provider === "outlook-browser" ? accountLabel.toLowerCase() : "",
          `${provider}-v1`,
          nextCheck(),
        );
      this.database
        .prepare(
          "INSERT INTO jobs VALUES (?, ?, 'needs_user', ?, NULL, ?, NULL)",
        )
        .run(
          `monitor:${integration.id}`,
          integration.id,
          nextCheck(),
          `monitor:${integration.id}`,
        );
    })();
    this.onChange(workspaceId);
    return this.require(workspaceId, integration.id);
  }
  require(workspace: WorkspaceKey, id: string) {
    const integration = this.list(workspace).find((entry) => entry.id === id);
    if (!integration)
      throw new AppError(404, "Integration not found in workspace");
    return integration;
  }
  prepareOutlook(workspace: WorkspaceKey, email: string, personal = false, browserChannel?: Integration["browserChannel"]) {
    if (browserChannel) z.enum(["chromium", "msedge"]).parse(browserChannel);
    const account = this.prepareMailbox(workspace, email, "browser", "outlook-browser");
    const origin = outlookOrigins[personal ? 1 : 0];
    if (account.allowedDestinations?.length && account.allowedDestinations[0] !== origin)
      throw new AppError(409, "This browser account already has a different Outlook account type");
    const saved = this.database.prepare("SELECT channel FROM browser_settings WHERE integration_id = ?").get(account.id) as { channel: string } | undefined;
    if (saved && browserChannel && saved.channel !== browserChannel)
      throw new AppError(409, "Use Edit setup to change the browser for this account");
    this.database.prepare("INSERT OR IGNORE INTO browser_settings VALUES (?, ?)").run(account.id, browserChannel ?? "chromium");
    this.database.prepare("UPDATE integration_config SET allowed_destinations = ? WHERE integration_id = ?")
      .run(JSON.stringify([origin]), account.id);
    this.onChange(workspace);
    return this.require(workspace, account.id);
  }
  async updateOutlook(
    workspace: WorkspaceKey,
    id: string,
    email: string,
    personal: boolean,
    browserChannel: NonNullable<Integration["browserChannel"]>,
    resetSession: (identityChanged: boolean) => Promise<void>,
  ) {
    const account = this.require(workspace, id);
    if (account.provider !== "outlook-browser")
      throw new AppError(400, "This editor is for Outlook browser connections");
    if (account.status === "testing")
      throw new AppError(409, "Wait for verification to finish before editing setup");
    const address = z.email().max(100).parse(email.trim());
    z.enum(["chromium", "msedge"]).parse(browserChannel);
    const origin = outlookOrigins[personal ? 1 : 0];
    const identityChanged = account.accountLabel.toLowerCase() !== address.toLowerCase() || account.allowedDestinations?.[0] !== origin;
    if (identityChanged && (account.lastSuccessfulTest || account.checkpoint || this.database.prepare("SELECT 1 FROM seen_items WHERE integration_id = ? LIMIT 1").get(id)))
      throw new AppError(409, "A verified mailbox identity cannot be replaced in place. Its history and checkpoints belong to that account; only its browser can be changed here.");
    if (!identityChanged && account.browserChannel === browserChannel) return account;
    this.needsLogin(workspace, id);
    this.connectors.delete(id);
    await resetSession(identityChanged);
    this.database.transaction(() => {
      this.database.prepare("UPDATE integrations SET account_label = ?, last_successful_test = NULL, last_error = NULL, coverage = 'Setup changed; sign in and verify this connection before monitoring' WHERE id = ?").run(address, id);
      this.database.prepare("UPDATE integration_config SET account_id = ?, allowed_destinations = ?, credential_ref = NULL, attempts = 0, next_run = NULL WHERE integration_id = ?")
        .run(address.toLowerCase(), JSON.stringify([origin]), id);
      this.database.prepare("INSERT OR REPLACE INTO browser_settings VALUES (?, ?)").run(id, browserChannel);
      this.database.prepare("UPDATE jobs SET status = 'needs_user', next_run = NULL WHERE integration_id = ?").run(id);
    })();
    this.onChange(workspace);
    return this.require(workspace, id);
  }
  needsLogin(workspace: WorkspaceKey, id: string) {
    this.require(workspace, id);
    this.onPause(id);
    this.database.prepare("UPDATE integrations SET status = 'needs_user', coverage = 'Desktop login and session verification required' WHERE id = ?").run(id);
    this.database.prepare("UPDATE jobs SET status = 'needs_user' WHERE integration_id = ?").run(id);
    this.onChange(workspace);
  }
  monitoring(workspace: WorkspaceKey, id: string) {
    this.require(workspace, id);
    const row = this.database
      .prepare("SELECT settings FROM monitor_settings WHERE integration_id = ?")
      .get(id) as { settings: string } | undefined;
    return monitoringSchema.parse(row ? JSON.parse(row.settings) : {});
  }
  configureMonitoring(
    workspace: WorkspaceKey,
    id: string,
    input: z.input<typeof monitoringSchema>,
  ) {
    this.require(workspace, id);
    const settings = monitoringSchema.parse(input);
    const next = nextCheck(new Date(), settings);
    this.database.transaction(() => {
      this.database
        .prepare("INSERT OR REPLACE INTO monitor_settings VALUES (?, ?)")
        .run(id, JSON.stringify(settings));
      this.database
        .prepare("UPDATE integrations SET schedule = ? WHERE id = ?")
        .run(
          `Every ${settings.pollMinutes} minutes, ${String(settings.startHour).padStart(2, "0")}:00-${String(settings.endHour).padStart(2, "0")}:00 Europe/Oslo`,
          id,
        );
      this.database
        .prepare(
          "UPDATE integration_config SET next_run = ? WHERE integration_id = ?",
        )
        .run(next, id);
      this.database
        .prepare("UPDATE jobs SET next_run = ? WHERE integration_id = ?")
        .run(next, id);
    })();
    this.onChange(workspace);
    return settings;
  }
  resume(workspace: WorkspaceKey, id: string) {
    const integration = this.require(workspace, id);
    if (!integration.lastSuccessfulTest || !this.connectors.has(id))
      throw new AppError(
        409,
        "Reauthorise and test this route before resuming",
      );
    if (integration.status !== "paused")
      throw new AppError(409, "Only a paused monitor can resume");
    this.database.transaction(() => {
      this.database
        .prepare(
          "UPDATE integrations SET status = 'degraded', last_error = NULL, coverage = 'Resumed; awaiting fresh check' WHERE id = ?",
        )
        .run(id);
      this.database
        .prepare(
          "UPDATE integration_config SET attempts = 0, next_run = ? WHERE integration_id = ?",
        )
        .run(new Date().toISOString(), id);
      this.database
        .prepare(
          "UPDATE jobs SET status = 'scheduled', next_run = ? WHERE integration_id = ?",
        )
        .run(new Date().toISOString(), id);
    })();
    this.onChange(workspace);
    return this.require(workspace, id);
  }
  pause(workspace: WorkspaceKey, id: string) {
    this.require(workspace, id);
    this.onPause(id);
    this.database
      .prepare(
        "UPDATE integrations SET status = 'paused', coverage = 'Paused by owner' WHERE id = ?",
      )
      .run(id);
    this.database
      .prepare("UPDATE jobs SET status = 'paused' WHERE integration_id = ?")
      .run(id);
    this.onChange(workspace);
  }
  async activate(
    workspace: WorkspaceKey,
    id: string,
    connector: MailboxConnector,
    route: Integration["route"],
    destination: string,
    taskSignal?: AbortSignal,
  ) {
    const previous = this.require(workspace, id);
    const working = this.connectors.get(id);
    this.onPause(id);
    this.database
      .prepare(
        "UPDATE integrations SET status = 'testing', coverage = 'Testing authorised read route' WHERE id = ?",
      )
      .run(id);
    this.onChange(workspace);
    try {
      const signal = taskSignal ? AbortSignal.any([taskSignal, AbortSignal.timeout(120000)]) : AbortSignal.timeout(120000);
      signal.throwIfAborted();
      const result = connector.probe
        ? await connector.probe(signal)
        : await connector.poll(null, signal);
      signal.throwIfAborted();
      if (this.require(workspace, id).status !== "testing")
        throw new AppError(409, "Setup paused");
      if (
        result.accountId !== this.require(workspace, id).accountId ||
        !result.complete
      )
        throw new AppError(
          502,
          "Route test did not prove complete account coverage",
        );
      this.connectors.set(id, connector);
      this.database.transaction(() => {
        if (previous.provider === "outlook-browser" && !previous.checkpoint)
          this.database.prepare("UPDATE integrations SET checkpoint = ? WHERE id = ?").run(result.checkpoint, id);
        if (previous.route !== route)
          this.database
            .prepare("DELETE FROM poll_progress WHERE integration_id = ?")
            .run(id);
        this.database
          .prepare(
            "UPDATE integrations SET route = ?, status = 'active', last_successful_test = ?, last_error = NULL, coverage = ? WHERE id = ?",
          )
          .run(route, new Date().toISOString(), result.coverage, id);
        this.database
          .prepare(
            "UPDATE integration_config SET credential_ref = ?, allowed_destinations = ?, next_run = ?, attempts = 0 WHERE integration_id = ?",
          )
          .run(
            previous.provider === "outlook-browser" ? `profile:${id}` : `ephemeral:${id}`,
            JSON.stringify([destination]),
            new Date().toISOString(),
            id,
          );
        this.database
          .prepare(
            "UPDATE jobs SET status = 'scheduled', next_run = ?, result = ? WHERE integration_id = ?",
          )
          .run(
            new Date().toISOString(),
            JSON.stringify({ tested: true, count: result.items.length }),
            id,
          );
        if (previous.provider === "outlook-browser")
          this.database.prepare("UPDATE integrations SET status = 'degraded' WHERE id = ?").run(id);
      })();
    } catch (error) {
      if (working) this.connectors.set(id, working);
      if (this.require(workspace, id).status === "testing")
        this.database
          .prepare(
            "UPDATE integrations SET status = ?, last_error = ?, coverage = ? WHERE id = ?",
          )
          .run(
            working &&
              ["active", "degraded"].includes(previous.status) &&
              !(
                error instanceof AppError &&
                [401, 403].includes(error.statusCode)
              )
              ? previous.status
              : "needs_user",
            error instanceof AppError ? error.message : "Route test failed",
            working
              ? "New route failed; last tested route retained"
              : "Setup not complete",
            id,
          );
      throw error;
    } finally {
      this.onChange(workspace);
    }
    return this.require(workspace, id);
  }
  recover() {
    this.database
      .prepare(
        "UPDATE integrations SET status = 'needs_user', coverage = 'Host restarted; authorise this ephemeral fixture again' WHERE id IN (SELECT integration_id FROM integration_config WHERE provider = 'fixture') AND status NOT IN ('paused', 'needs_user')",
      )
      .run();
    this.database
      .prepare(
        "UPDATE jobs SET status = 'interrupted', result = '{\"reason\":\"Host restarted\"}' WHERE status = 'running'",
      )
      .run();
  }
  private map(row: Record<string, string>): Integration {
    const config = this.database
      .prepare("SELECT * FROM integration_config WHERE integration_id = ?")
      .get(row.id) as Record<string, string | number> | undefined;
    return {
      id: row.id,
      workspaceId: row.workspace_id as WorkspaceKey,
      accountLabel: row.account_label,
      purpose: row.purpose,
      route: row.route as Integration["route"],
      status: row.status as Integration["status"],
      documentationUrl: row.documentation_url,
      grantedOperations: JSON.parse(row.granted_operations),
      schedule: row.schedule,
      checkpoint: row.checkpoint,
      lastSuccessfulTest: row.last_successful_test,
      lastError: row.last_error,
      coverage: row.coverage,
      provider: String(config?.provider ?? "unconfigured"),
      accountId: String(config?.account_id ?? ""),
      credentialRef: config?.credential_ref as string | null,
      allowedDestinations: JSON.parse(
        String(config?.allowed_destinations ?? "[]"),
      ),
      adapterVersion: String(config?.adapter_version ?? "unverified"),
      nextRun: config?.next_run as string | null,
      lastCheck: config?.last_check as string | null,
      attempts: Number(config?.attempts ?? 0),
      browserChannel: (this.database.prepare("SELECT channel FROM browser_settings WHERE integration_id = ?").get(row.id) as { channel: Integration["browserChannel"] } | undefined)?.channel ?? "chromium",
    };
  }
}
