import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { FixtureApiConnector, MailboxFixture } from "./mailbox.js";
import { openDatabase } from "./database.js";
import { IntegrationService } from "./integrations.js";
const fixtures: MailboxFixture[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
});
async function setup() {
  const fixture = await new MailboxFixture().start();
  fixtures.push(fixture);
  return fixture;
}
describe("Mailbox protocol fixture", () => {
  it("edits pending Outlook setup and changes browsers without relabelling verified history", async () => {
    const database = openDatabase(":memory:");
    const integrations = new IntegrationService(database);
    const resets: boolean[] = [];
    const reset = async (identityChanged: boolean) => { resets.push(identityChanged); };
    try {
      const initial = integrations.prepareOutlook("personal", "typo@example.test", true);
      await expect(integrations.updateOutlook("lunna", initial.id, "owner@example.test", false, "msedge", reset)).rejects.toThrow("workspace");
      expect(resets).toEqual([]);
      const edited = await integrations.updateOutlook("personal", initial.id, "owner@example.test", false, "msedge", reset);
      expect(edited).toMatchObject({ id: initial.id, accountLabel: "owner@example.test", status: "needs_user", browserChannel: "msedge", allowedDestinations: ["https://outlook.office.com"] });
      expect(resets).toEqual([true]);
      expect(integrations.list("personal")).toHaveLength(1);
      expect(new IntegrationService(database).require("personal", initial.id).browserChannel).toBe("msedge");
      const connector = { poll: async () => ({ accountId: "owner@example.test", items: [], checkpoint: "[]", complete: true, coverage: "Controlled test probe" }) };
      await integrations.activate("personal", initial.id, connector, "browser", "https://outlook.office.com");
      await expect(integrations.updateOutlook("personal", initial.id, "other@example.test", false, "msedge", reset)).rejects.toThrow("verified mailbox identity");
      const switched = await integrations.updateOutlook("personal", initial.id, "owner@example.test", false, "chromium", reset);
      expect(switched).toMatchObject({ checkpoint: "[]", browserChannel: "chromium", status: "needs_user", lastSuccessfulTest: null });
      await expect(integrations.updateOutlook("personal", initial.id, "other@example.test", false, "chromium", reset)).rejects.toThrow("verified mailbox identity");
      expect(resets).toEqual([true, false]);
      expect(integrations.connectors.has(initial.id)).toBe(false);
      expect(() => integrations.resume("personal", initial.id)).toThrow("Reauthorise");
      expect(database.prepare("SELECT status, next_run FROM jobs WHERE integration_id = ?").get(initial.id)).toEqual({ status: "needs_user", next_run: null });
    } finally {
      database.close();
    }
  });
  it("paginates new arrivals, preserves unread state and rejects a different account", async () => {
    const fixture = await setup();
    const token = await fixture.grant("personal");
    const api = new FixtureApiConnector(fixture, "personal", token);
    const initial = await api.poll(null, AbortSignal.timeout(5000));
    expect(initial.items).toHaveLength(3);
    expect(initial.items.every((item) => item.unread)).toBe(true);
    expect(
      (await api.poll(initial.checkpoint, AbortSignal.timeout(5000))).items,
    ).toHaveLength(0);
    fixture.deliver(
      "personal",
      "New arrival",
      "sender@example.test",
      "New mail",
    );
    expect(
      (await api.poll(initial.checkpoint, AbortSignal.timeout(5000))).items,
    ).toHaveLength(1);
    await expect(
      new FixtureApiConnector(fixture, "lunna", token).poll(
        null,
        AbortSignal.timeout(5000),
      ),
    ).rejects.toThrow();
    fixture.revoke(token);
    await expect(api.poll(null, AbortSignal.timeout(5000))).rejects.toThrow();
  });
  it("rejects wrong PKCE and reused authorisation codes", async () => {
    const fixture = await setup();
    const code = fixture.authorization(
      "personal",
      createHash("sha256").update("correct-verifier").digest("base64url"),
    );
    for (const verifier of ["wrong-verifier", "correct-verifier"]) {
      const response = await fetch(`${fixture.origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          code_verifier: verifier,
          grant_type: "authorization_code",
          scope: "Mail.Read",
        }),
      });
      expect(response.status).toBe(400);
    }
  });
});
