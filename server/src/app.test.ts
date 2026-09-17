import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { get, type IncomingMessage } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { readConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { MemoryService } from "./memory.js";
import { IntegrationService } from "./integrations.js";
import { JarvisRuntime } from "./runtime.js";
import { passwordHash } from "./auth.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const action of cleanup.splice(0)) await action();
});
async function setup(live = false) {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-api-"));
  const config = readConfig({
    JARVIS_DATA_DIR: directory,
    ...(live
      ? {
          JARVIS_MODE: "live",
          JARVIS_SESSION_KEY: "ab".repeat(32),
          JARVIS_PASSWORD_HASH: await passwordHash("fixture-password"),
        }
      : {}),
  });
  const database = openDatabase(":memory:");
  const app = await createApp({
    config,
    database,
    memory: new MemoryService(database),
    integrations: new IntegrationService(database),
    runtime: new JarvisRuntime(config),
  });
  cleanup.push(async () => {
    await app.close();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const session = await app.inject({
    url: "/api/auth/session",
    headers: { host: "127.0.0.1:3000" },
  });
  const headers = {
    host: "127.0.0.1:3000",
    origin: "http://127.0.0.1:3000",
    cookie: session.cookies
      .map((cookie) => `${cookie.name}=${encodeURIComponent(cookie.value)}`)
      .join("; "),
    "x-jarvis-csrf": session.json().csrf as string,
  };
  return { app, headers, directory };
}
describe("Authenticated workspace API", () => {
  it("does not permit real Outlook sessions in credential-free development mode", async () => {
    const { app, headers } = await setup();
    const response = await app.inject({ method: "POST", url: "/api/integrations/mailbox", headers, payload: { workspaceId: "personal", accountLabel: "owner@example.test", route: "browser", provider: "outlook-browser" } });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toContain("owner-authenticated live mode");
    const edit = await app.inject({ method: "PUT", url: `/api/integrations/${randomUUID()}/browser-setup`, headers, payload: { workspaceId: "personal", accountLabel: "owner@example.test", personal: false, browserChannel: "msedge" } });
    expect(edit.statusCode).toBe(403);
  });
  it("blocks missing CSRF, foreign origins, and DNS rebinding hosts", async () => {
    const { app, headers } = await setup();
    const payload = {
      workspaceId: "personal",
      turnId: randomUUID(),
      message: "hello",
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/chat",
          payload,
          headers: { host: headers.host },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          url: "/api/conversations?workspaceId=personal",
          headers: { ...headers, origin: "https://evil.example" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          url: "/api/conversations?workspaceId=personal",
          headers: { ...headers, host: "evil.example" },
        })
      ).statusCode,
    ).toBe(403);
  });
  it("requires owner login in live mode and revokes logout sessions", async () => {
    const { app, headers } = await setup(true);
    expect(
      (await app.inject({ url: "/api/settings", headers })).statusCode,
    ).toBe(401);
    for (const url of [
      "/%61pi/settings",
      "/api%2Fsettings",
      "/api/../api/settings",
      "//api/settings",
    ])
      expect((await app.inject({ url, headers })).statusCode).not.toBe(200);
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers,
      payload: { owner: "owner", password: "fixture-password" },
    });
    expect(login.statusCode).toBe(200);
    const authenticated = {
      ...headers,
      cookie: login.cookies
        .map((cookie) => `${cookie.name}=${encodeURIComponent(cookie.value)}`)
        .join("; "),
      "x-jarvis-csrf": login.json().csrf,
    };
    expect(
      (await app.inject({ url: "/api/settings", headers: authenticated }))
        .statusCode,
    ).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/integrations/mailbox", headers: authenticated, payload: { workspaceId: "personal", accountLabel: "fixture", provider: "fixture" } })).statusCode).toBe(403);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const stream = await new Promise<IncomingMessage>((resolve, reject) =>
      get(
        `${address}/api/events?workspaceId=personal`,
        { headers: authenticated, signal: AbortSignal.timeout(5000) },
        resolve,
      ).on("error", reject),
    );
    const reader = stream[Symbol.asyncIterator]();
    expect(new TextDecoder().decode((await reader.next()).value)).toContain(
      "sync",
    );
    await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: authenticated,
    });
    expect((await reader.next()).done).toBe(true);
    expect(
      (await app.inject({ url: "/api/settings", headers: authenticated }))
        .statusCode,
    ).toBe(401);
  });
  it("regenerates readable views after correction and forget", async () => {
    const { app, headers, directory } = await setup();
    const integration = await app.inject({
      method: "POST",
      url: "/api/integrations/mailbox",
      headers,
      payload: { workspaceId: "personal", accountLabel: "fixture" },
    });
    const preparation = await app.inject({
      method: "POST",
      url: `/api/integrations/${integration.json().id}/preparation`,
      headers,
      payload: {
        workspaceId: "personal",
        plan: "Keep this fixture adapter draft",
        source: "export function parseMailbox(value) { return value; }",
      },
    });
    const payload = {
      workspaceId: "personal",
      kind: "fact",
      text: "Alex owns a 5090",
      subjects: ["Alex"],
    };
    const created = await app.inject({
      method: "POST",
      url: "/api/memory",
      headers,
      payload,
    });
    expect(created.statusCode).toBe(200);
    const memory = created.json();
    const corrected = await app.inject({
      method: "PUT",
      url: `/api/memory/${memory.id}`,
      headers,
      payload: {
        ...payload,
        text: "Alex owns a 4090",
        expectedRevision: memory.revision,
      },
    });
    expect(corrected.statusCode).toBe(200);
    expect(
      readFileSync(join(directory, "views/personal/PEOPLE.md"), "utf8"),
    ).not.toContain("5090");
    const next = corrected.json();
    const forgotten = await app.inject({
      method: "DELETE",
      url: `/api/memory/${next.id}`,
      headers,
      payload: { workspaceId: "personal", expectedRevision: next.revision },
    });
    expect(forgotten.statusCode).toBe(200);
    expect(
      readFileSync(join(directory, "views/personal/PEOPLE.md"), "utf8"),
    ).not.toContain("4090");
    const drafts = await app.inject({
      url: `/api/integrations/${integration.json().id}/preparation?workspaceId=personal`,
      headers,
    });
    expect(drafts.json()).toHaveLength(1);
    expect(drafts.json()[0].id).toBe(preparation.json().id);
  });
});
