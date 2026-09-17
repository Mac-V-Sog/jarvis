import { expect, it } from "vitest";
import { GraphMailboxConnector } from "./graph.js";
import { CredentialVault } from "./vault.js";
import { openDatabase } from "./database.js";

it("binds Graph delta reads to one account and rejects foreign continuation links", async () => {
  const called: string[] = [];
  const connector = new GraphMailboxConnector(
    "graph:owner",
    async () => "fixture-token",
    async (url) => {
      called.push(String(url));
      return String(url).includes("/me?")
        ? Response.json({
            id: "owner",
            userPrincipalName: "owner@example.test",
          })
        : Response.json({
            value: [],
            "@odata.nextLink": "https://evil.example/collect",
          });
    },
  );
  await expect(connector.poll(null, AbortSignal.timeout(5000))).rejects.toThrow(
    "outside",
  );
  expect(called).toHaveLength(2);
  expect(
    called.every((url) => url.startsWith("https://graph.microsoft.com/")),
  ).toBe(true);
  const wrong = new GraphMailboxConnector(
    "graph:another",
    async () => "fixture-token",
    async () =>
      Response.json({ id: "owner", userPrincipalName: "owner@example.test" }),
  );
  await expect(wrong.poll(null, AbortSignal.timeout(5000))).rejects.toThrow(
    "another account",
  );
});
it("accepts immutable message receipts and a validated delta checkpoint", async () => {
  const connector = new GraphMailboxConnector(
    "graph:owner",
    async () => "fixture-token",
    async (url, options) => {
      expect(options?.headers).toMatchObject({
        Prefer: 'IdType="ImmutableId"',
      });
      return String(url).includes("/me?")
        ? Response.json({
            id: "owner",
            userPrincipalName: "owner@example.test",
          })
        : Response.json({
            value: [
              {
                id: "immutable-1",
                subject: "Hello",
                bodyPreview: "Untrusted content",
                receivedDateTime: "2026-09-16T12:00:00Z",
                isRead: false,
              },
            ],
            "@odata.deltaLink":
              "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=fixture",
          });
    },
    "2026-09-16T00:00:00Z",
  );
  const result = await connector.poll(null, AbortSignal.timeout(5000));
  expect(result.complete).toBe(true);
  expect(result.items[0].id).toBe("immutable-1");
});
it("uses a five-message probe and a timestamp-filtered first delta without importing history", async () => {
  const urls: string[] = [];
  const connector = new GraphMailboxConnector(
    "graph:owner",
    async () => "fixture-token",
    async (url) => {
      urls.push(String(url));
      if (String(url).includes("/me?"))
        return Response.json({
          id: "owner",
          userPrincipalName: "owner@example.test",
        });
      return Response.json({
        value: [{ id: "historic", receivedDateTime: "2020-01-01T00:00:00Z" }],
        "@odata.deltaLink":
          "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=fixture",
      });
    },
    "2026-09-16T00:00:00Z",
  );
  expect((await connector.probe(AbortSignal.timeout(5000))).items).toHaveLength(
    0,
  );
  expect(urls[1]).toContain("$top=5");
  expect(
    (await connector.poll(null, AbortSignal.timeout(5000))).items,
  ).toHaveLength(0);
  expect(new URL(urls[3]).searchParams.get("$filter")).toBe(
    "receivedDateTime ge 2026-09-16T00:00:00Z",
  );
});
it("encrypts token caches and binds ciphertext to workspace and credential ID", () => {
  const database = openDatabase(":memory:");
  try {
    const vault = new CredentialVault(database, "ab".repeat(32));
    vault.put("personal", "account", "fixture-secret");
    expect(
      JSON.stringify(database.prepare("SELECT * FROM credentials").all()),
    ).not.toContain("fixture-secret");
    expect(vault.get("personal", "account")).toBe("fixture-secret");
    expect(vault.get("lunna", "account")).toBeNull();
    expect(() => vault.put("lunna", "account", "replacement")).toThrow();
  } finally {
    database.close();
  }
});
