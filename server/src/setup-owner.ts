import password from "@inquirer/password";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { parse } from "dotenv";
import { resolve } from "node:path";
import { passwordHash } from "./auth.js";

if (process.argv.includes("--help")) {
  console.log(
    "Run npm run setup:owner in your own terminal. Enter a password of at least 12 characters directly into its hidden prompt. Secrets are written to ignored .env, never printed. Existing owner credentials require --rotate to replace; the master encryption key is preserved.",
  );
} else {
  if (!process.stdin.isTTY)
    throw new Error(
      "Owner setup requires an interactive terminal; do not pass passwords through command arguments",
    );
  const filename = resolve(process.env.DOTENV_CONFIG_PATH ?? ".env");
  const existing = existsSync(filename) ? readFileSync(filename, "utf8") : "";
  const values = parse(existing);
  if (values.JARVIS_PASSWORD_HASH && !process.argv.includes("--rotate"))
    throw new Error(
      "Owner already configured. Use --rotate explicitly to revoke existing sessions and change the password",
    );
  const secret = await password({
    message: "New Jarvis owner password",
    mask: "*",
    validate: (value) => value.length >= 12 || "Use at least 12 characters",
  });
  const confirmation = await password({
    message: "Confirm owner password",
    mask: "*",
  });
  if (secret !== confirmation)
    throw new Error("Passwords do not match; no configuration changed");
  const additions: Record<string, string> = {
    JARVIS_PASSWORD_HASH: await passwordHash(secret),
    JARVIS_SESSION_KEY: randomBytes(32).toString("hex"),
  };
  if (!values.JARVIS_MASTER_KEY)
    additions.JARVIS_MASTER_KEY = randomBytes(32).toString("hex");
  if (!values.JARVIS_OWNER) additions.JARVIS_OWNER = "owner";
  appendFileSync(
    filename,
    `${existing.endsWith("\n") || !existing ? "" : "\n"}${Object.entries(
      additions,
    )
      .map(([name, value]) => `${name}=${value}`)
      .join("\n")}\n`,
    { mode: 0o600 },
  );
  console.log(
    process.argv.includes("--live")
      ? "Owner credentials saved locally. Continuing live startup. Keep the configuration file private."
      : "Owner credentials saved locally. Run npm run start:live to start Jarvis. Keep the configuration file private.",
  );
}
