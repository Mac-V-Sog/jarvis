import "dotenv/config";
import { randomBytes } from "node:crypto";
import { readConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { UsageLedger } from "./usage.js";
import { JarvisRuntime } from "./runtime.js";

if (!process.argv.includes("--allow-paid")) {
  console.log(
    "No provider request made. Pass --allow-paid to permit one synthetic SDK turn with a USD 0.05 SDK budget; provider limits remain the final billing control.",
  );
} else {
  const config = readConfig({
    ...process.env,
    JARVIS_MODE: "live",
    JARVIS_RUNTIME: "claude",
    JARVIS_PROVIDER: "openrouter",
    JARVIS_MODEL: "anthropic/claude-haiku-4.5",
    JARVIS_CALL_USD: "0.05",
    JARVIS_INTERACTIVE_SECONDS: "45",
    JARVIS_EMBEDDINGS: "false",
    JARVIS_VOICE: "false",
    JARVIS_SESSION_KEY: randomBytes(32).toString("hex"),
    JARVIS_PASSWORD_HASH: `${randomBytes(16).toString("hex")}:${randomBytes(64).toString("hex")}`,
  });
  const database = openDatabase(config.databasePath);
  const ledger = new UsageLedger(
    database,
    Math.round(config.JARVIS_METERED_GBP * 100),
    config.JARVIS_GBP_PER_USD,
  );
  try {
    const runtime = new JarvisRuntime(config, ledger);
    const response = await runtime.respond({
      workspaceId: "personal",
      message:
        "This is a synthetic connectivity test. Reply with exactly: Jarvis SDK gateway verified.",
      memories: [],
      history: [],
      abortSignal: AbortSignal.timeout(45000),
    });
    console.log(
      JSON.stringify(
        {
          verified: response.trim() === "Jarvis SDK gateway verified.",
          reply: response.slice(0, 150),
          provider: "openrouter",
          model: config.JARVIS_MODEL,
          sdkBudgetUsd: config.JARVIS_CALL_USD,
          billing: "Reservation retained; gateway invoice not reconciled",
          usage: ledger.totals(),
        },
        null,
        2,
      ),
    );
  } catch {
    console.error(
      "SDK gateway test did not complete. Any potentially billed reservation remains held. Check provider availability, model access and key limits locally; no credentials logged.",
    );
    process.exitCode = 1;
  } finally {
    database.close();
  }
}
