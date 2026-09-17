import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";
import type { Config } from "./config.js";

export async function lockInstance(
  config: Pick<Config, "dataDir" | "databasePath">,
) {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(dirname(config.databasePath), { recursive: true, mode: 0o700 });
  const releaseDirectory = await lockfile.lock(config.dataDir, {
    realpath: true,
    retries: 0,
  });
  try {
    const releaseDatabase = await lockfile.lock(config.databasePath, {
      realpath: false,
      retries: 0,
    });
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try {
        await releaseDatabase();
      } finally {
        await releaseDirectory();
      }
    };
  } catch (error) {
    await releaseDirectory();
    throw error;
  }
}
