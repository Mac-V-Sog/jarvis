import "dotenv/config";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { lockInstance } from "./instance.js";
import { readConfig } from "./config.js";
import { openDatabase } from "./database.js";

const execute = promisify(execFile);
if (process.argv.includes("--help")) {
  console.log(
    "Stop Jarvis, configure an existing encrypted Restic repository with RESTIC_REPOSITORY and RESTIC_PASSWORD_FILE, then run npm run backup. The command holds Jarvis's instance lock and backs up the consistent SQLite database and generated views. It excludes browser profiles, runtime sessions, audio and .env. No repository is created automatically.",
  );
} else {
  const config = readConfig();
  if (!process.env.RESTIC_REPOSITORY || !process.env.RESTIC_PASSWORD_FILE)
    throw new Error(
      "An approved existing Restic repository and password file are required",
    );
  await execute("restic", ["version"], {
    timeout: 10000,
    windowsHide: true,
  }).catch(() => {
    throw new Error(
      "Install the maintained Restic CLI before backup; no snapshot created",
    );
  });
  if (!existsSync(config.databasePath))
    throw new Error("No existing Jarvis database to back up");
  const release = await lockInstance(config);
  try {
    const database = openDatabase(config.databasePath);
    try {
      database.exec("VACUUM");
      database.pragma("wal_checkpoint(TRUNCATE)");
    } finally {
      database.close();
    }
    const paths = [config.databasePath, join(config.dataDir, "views")].filter(
      existsSync,
    );
    const result = await execute(
      "restic",
      ["backup", "--json", "--tag", "jarvis", ...paths],
      { timeout: 600000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );
    const summaries = result.stdout
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as { message_type: string; snapshot_id?: string },
      )
      .filter((event) => event.message_type === "summary");
    console.log(
      JSON.stringify({
        status: "encrypted_snapshot_created",
        snapshotId: summaries.at(-1)?.snapshot_id ?? "consult_restic",
        browserReauthenticationRequiredAfterRestore: true,
      }),
    );
  } finally {
    await release();
  }
}
