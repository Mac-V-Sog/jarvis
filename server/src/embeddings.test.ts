import { expect, it } from "vitest";
import { HostedEmbeddings } from "./embeddings.js";
import { readConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { UsageLedger } from "./usage.js";

it("filters approval before outbound processing and validates ordered vectors", async () => {
  const database = openDatabase(":memory:");
  let calls = 0;
  try {
    const config = {
      ...readConfig({}),
      JARVIS_EMBEDDINGS: true,
      OPENAI_API_KEY: "fixture-key",
      approvedWorkspaces: ["personal" as const],
      JARVIS_EMBEDDING_DIMENSIONS: 2,
    };
    const provider = new HostedEmbeddings(
      config,
      new UsageLedger(database, 100, 0.8),
      async () => {
        calls++;
        return Response.json({
          data: [
            { index: 1, embedding: [0, 1] },
            { index: 0, embedding: [1, 0] },
          ],
          usage: { total_tokens: 5 },
        });
      },
    );
    await expect(
      provider.embed(["private Lunna card"], "lunna"),
    ).rejects.toThrow();
    expect(calls).toBe(0);
    expect(await provider.embed(["first", "second"], "personal")).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(calls).toBe(1);
  } finally {
    database.close();
  }
});
