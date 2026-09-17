import {
  PublicClientApplication,
  type DeviceCodeRequest,
} from "@azure/msal-node";
import { z } from "zod";
import type Database from "better-sqlite3";
import type { Config } from "./config.js";
import { AppError } from "./errors.js";
import { CredentialVault } from "./vault.js";
import type { MailMessage, MailboxConnector, MailResult } from "./mailbox.js";
import type { WorkspaceKey } from "./types.js";
import type { IntegrationService } from "./integrations.js";

const initialDelta =
  "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$select=id,subject,from,bodyPreview,receivedDateTime,isRead&$top=50";
const scopes = [
  "https://graph.microsoft.com/Mail.Read",
  "https://graph.microsoft.com/User.Read",
];
const identitySchema = z.object({
  id: z.string().min(1),
  mail: z.string().nullable().optional(),
  userPrincipalName: z.string(),
});
const deltaSchema = z.object({
  value: z.array(
    z.object({
      id: z.string(),
      subject: z.string().optional(),
      from: z
        .object({ emailAddress: z.object({ address: z.string() }) })
        .optional(),
      bodyPreview: z.string().optional(),
      receivedDateTime: z.iso.datetime().optional(),
      isRead: z.boolean().optional(),
      "@removed": z.unknown().optional(),
    }),
  ),
  "@odata.nextLink": z.string().optional(),
  "@odata.deltaLink": z.string().optional(),
});
export class GraphMailboxConnector implements MailboxConnector {
  constructor(
    private readonly accountId: string,
    private readonly token: () => Promise<string>,
    private readonly request: typeof fetch = fetch,
    private readonly startedAt: string = new Date().toISOString(),
  ) {}
  permits(url: string) {
    try {
      const target = new URL(url);
      return (
        target.origin === "https://graph.microsoft.com" &&
        !target.username &&
        !target.password &&
        !target.hash &&
        [
          "/v1.0/me/mailFolders/inbox/messages/delta",
          "/v1.0/me/mailFolders('inbox')/messages/delta",
        ].includes(target.pathname)
      );
    } catch {
      return false;
    }
  }
  private async headers(signal: AbortSignal) {
    const accessToken = await this.token();
    signal.throwIfAborted();
    const headers = {
      Authorization: `Bearer ${accessToken}`,
      Prefer: 'IdType="ImmutableId"',
    };
    const identityResponse = await this.request(
      "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName",
      { headers, redirect: "error", signal },
    );
    if (!identityResponse.ok)
      throw new AppError(
        401,
        "Graph consent expired or unavailable; owner action required",
      );
    const identity = identitySchema.parse(await identityResponse.json());
    if (`graph:${identity.id}` !== this.accountId)
      throw new AppError(403, "Graph token belongs to another account");
    return headers;
  }
  async probe(signal: AbortSignal): Promise<MailResult> {
    const headers = await this.headers(signal);
    const response = await this.request(
      "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$select=id,subject,receivedDateTime&$top=5&$orderby=receivedDateTime%20desc",
      { headers, signal, redirect: "error" },
    );
    if (!response.ok)
      throw new AppError(
        [401, 403].includes(response.status) ? 401 : 502,
        "Graph small-sample read test failed",
      );
    const data = deltaSchema.parse(await response.json());
    if (data.value.length > 5)
      throw new AppError(502, "Graph sample exceeded requested bound");
    return {
      accountId: this.accountId,
      items: [],
      checkpoint: null,
      complete: true,
      coverage: `Verified read sample (${data.value.length} items); monitoring arrivals from ${this.startedAt}; unread state preserved`,
    };
  }
  async poll(
    checkpoint: string | null,
    signal: AbortSignal,
  ): Promise<MailResult> {
    const headers = await this.headers(signal);
    const start = `${initialDelta}&$filter=${encodeURIComponent(`receivedDateTime ge ${z.iso.datetime().parse(this.startedAt)}`)}`;
    let next = checkpoint ?? start;
    const items: MailMessage[] = [];
    for (let page = 0; page < 50; page++) {
      signal.throwIfAborted();
      if (!this.permits(next))
        throw new AppError(
          403,
          "Graph continuation URL is outside the granted mailbox",
        );
      const response = await this.request(next, {
        headers,
        redirect: "error",
        signal,
      });
      if ([401, 403, 410].includes(response.status))
        throw new AppError(
          401,
          response.status === 410
            ? "Graph checkpoint expired; explicit rescan required"
            : "Graph consent unavailable; browser fallback is not authorised",
        );
      if (!response.ok)
        throw new AppError(502, "Graph read failed; checkpoint unchanged");
      const data = deltaSchema.parse(await response.json());
      for (const message of data.value) {
        if (
          message["@removed"] !== undefined ||
          !message.receivedDateTime ||
          Date.parse(message.receivedDateTime) < Date.parse(this.startedAt)
        )
          continue;
        items.push({
          id: message.id,
          subject: (message.subject ?? "(no subject)").slice(0, 500),
          from: (message.from?.emailAddress.address ?? "Unknown sender").slice(
            0,
            320,
          ),
          preview: (message.bodyPreview ?? "").slice(0, 2000),
          receivedAt: message.receivedDateTime,
          sequence: 0,
          unread: !message.isRead,
        });
      }
      if (data["@odata.nextLink"]) {
        next = data["@odata.nextLink"];
        continue;
      }
      const delta = data["@odata.deltaLink"];
      if (!delta || !this.permits(delta))
        throw new AppError(502, "Graph returned no valid checkpoint");
      return {
        accountId: this.accountId,
        items,
        checkpoint: delta,
        complete: true,
        coverage: `Complete Graph inbox delta from ${this.startedAt}; immutable IDs; unread state preserved`,
      };
    }
    return {
      accountId: this.accountId,
      items,
      checkpoint,
      continuation: next,
      complete: false,
      coverage:
        "Graph 50-page cap reached; saved-page cursor retained, final checkpoint held",
    };
  }
}

type Handoff = {
  status: "waiting" | "testing" | "complete" | "needs_user";
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  error?: string;
};
export class GraphSetup {
  private readonly vault: CredentialVault;
  private readonly pending = new Map<
    string,
    { handoff: Handoff; cancel: { cancel: boolean }; done: Promise<void> }
  >();
  constructor(
    private readonly config: Config,
    private readonly database: Database.Database,
    private readonly integrations: IntegrationService,
  ) {
    this.vault = new CredentialVault(database, config.JARVIS_MASTER_KEY ?? "");
  }
  state(workspace: WorkspaceKey, id: string) {
    this.integrations.require(workspace, id);
    return this.pending.get(id)?.handoff ?? { status: "needs_user" };
  }
  begin(workspace: WorkspaceKey, id: string, rescan = false) {
    const integration = this.integrations.require(workspace, id);
    if (integration.provider !== "graph")
      throw new AppError(403, "Not a Graph integration");
    if (
      this.pending.has(id) &&
      ["waiting", "testing"].includes(this.pending.get(id)!.handoff.status)
    )
      return this.state(workspace, id);
    this.integrations.pause(workspace, id);
    this.database
      .prepare(
        "UPDATE integrations SET status = 'needs_user', coverage = 'Waiting for Microsoft delegated read consent' WHERE id = ?",
      )
      .run(id);
    const handoff: Handoff = { status: "waiting" };
    const client = this.client(workspace, id);
    const cancel: DeviceCodeRequest & { cancel: boolean } = {
      scopes,
      cancel: false,
      deviceCodeCallback: (device) => {
        handoff.userCode = device.userCode;
        handoff.verificationUri = device.verificationUri;
        handoff.expiresAt = Date.now() + device.expiresIn * 1000;
        this.integrations.onChange(workspace);
      },
    };
    const done = client
      .acquireTokenByDeviceCode(cancel)
      .then(async (result) => {
        if (!result?.account || cancel.cancel)
          throw new AppError(401, "Authorisation cancelled or expired");
        const response = await fetch(
          "https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName",
          {
            headers: { Authorization: `Bearer ${result.accessToken}` },
            redirect: "error",
            signal: AbortSignal.timeout(30000),
          },
        );
        if (!response.ok)
          throw new AppError(401, "Graph identity check failed");
        const identity = identitySchema.parse(await response.json());
        if (cancel.cancel) throw new AppError(401, "Authorisation cancelled");
        if (
          ![identity.mail, identity.userPrincipalName].some(
            (value) =>
              value?.toLowerCase() === integration.accountLabel.toLowerCase(),
          )
        )
          throw new AppError(
            403,
            "Signed-in account does not match the requested mailbox",
          );
        if (
          integration.accountId &&
          integration.accountId !== `graph:${identity.id}`
        )
          throw new AppError(
            403,
            "Account binding cannot be changed by reauthorisation",
          );
        this.vault.put(
          workspace,
          `graph-account:${id}`,
          result.account.homeAccountId,
        );
        this.database
          .prepare(
            "UPDATE integration_config SET account_id = ? WHERE integration_id = ?",
          )
          .run(`graph:${identity.id}`, id);
        if (rescan)
          this.database
            .prepare("UPDATE integrations SET checkpoint = NULL WHERE id = ?")
            .run(id);
        if (rescan)
          this.database
            .prepare("DELETE FROM poll_progress WHERE integration_id = ?")
            .run(id);
        this.database
          .prepare("INSERT OR IGNORE INTO mailbox_boundaries VALUES (?, ?)")
          .run(id, new Date().toISOString());
        handoff.status = "testing";
        delete handoff.userCode;
        await this.integrations.activate(
          workspace,
          id,
          this.connector(workspace, id),
          "api",
          "https://graph.microsoft.com",
        );
        this.database
          .prepare(
            "UPDATE integration_config SET credential_ref = ? WHERE integration_id = ?",
          )
          .run(`graph-cache:${id}`, id);
        handoff.status = "complete";
      })
      .catch((error) => {
        handoff.status = "needs_user";
        handoff.error =
          error instanceof AppError
            ? error.message
            : "Graph authorisation did not complete";
        delete handoff.userCode;
      })
      .finally(() => this.integrations.onChange(workspace));
    this.pending.set(id, { handoff, cancel, done });
    return handoff;
  }
  restore() {
    for (const workspace of ["personal", "lunna"] as const)
      for (const integration of this.integrations.list(workspace))
        if (integration.provider === "graph" && integration.accountId)
          this.integrations.connectors.set(
            integration.id,
            this.connector(workspace, integration.id),
          );
  }
  cancel(workspace: WorkspaceKey, id: string) {
    this.integrations.require(workspace, id);
    const pending = this.pending.get(id);
    if (pending) {
      pending.cancel.cancel = true;
      pending.handoff.status = "needs_user";
      delete pending.handoff.userCode;
    }
  }
  async close() {
    for (const pending of this.pending.values()) pending.cancel.cancel = true;
    await Promise.all(
      [...this.pending.values()].map((pending) => pending.done),
    );
  }
  private connector(workspace: WorkspaceKey, id: string) {
    const integration = this.integrations.require(workspace, id);
    const client = this.client(workspace, id);
    this.database
      .prepare("INSERT OR IGNORE INTO mailbox_boundaries VALUES (?, ?)")
      .run(id, new Date().toISOString());
    const boundary = this.database
      .prepare(
        "SELECT started_at FROM mailbox_boundaries WHERE integration_id = ?",
      )
      .get(id) as { started_at: string };
    return new GraphMailboxConnector(
      integration.accountId!,
      async () => {
        if (
          !["active", "degraded", "testing"].includes(
            this.integrations.require(workspace, id).status,
          )
        )
          throw new AppError(403, "Graph read grant is paused");
        const home = this.vault.get(workspace, `graph-account:${id}`);
        const account = (await client.getTokenCache().getAllAccounts()).find(
          (entry) => entry.homeAccountId === home,
        );
        if (!account)
          throw new AppError(401, "Graph account needs reauthorisation");
        try {
          const result = await client.acquireTokenSilent({ scopes, account });
          return result.accessToken;
        } catch {
          throw new AppError(
            401,
            "Graph consent expired; reauthorisation required",
          );
        }
      },
      fetch,
      boundary.started_at,
    );
  }
  private client(workspace: WorkspaceKey, id: string) {
    if (!this.config.JARVIS_GRAPH_CLIENT_ID)
      throw new AppError(503, "Graph application registration not configured");
    return new PublicClientApplication({
      auth: {
        clientId: this.config.JARVIS_GRAPH_CLIENT_ID,
        authority: `https://login.microsoftonline.com/${this.config.JARVIS_GRAPH_TENANT}`,
      },
      cache: {
        cachePlugin: {
          beforeCacheAccess: async (context) => {
            const value = this.vault.get(workspace, `graph-cache:${id}`);
            if (value) context.tokenCache.deserialize(value);
          },
          afterCacheAccess: async (context) => {
            if (context.cacheHasChanged)
              this.vault.put(
                workspace,
                `graph-cache:${id}`,
                context.tokenCache.serialize(),
              );
          },
        },
      },
      system: {
        loggerOptions: { piiLoggingEnabled: false, loggerCallback: () => {} },
      },
    });
  }
}
