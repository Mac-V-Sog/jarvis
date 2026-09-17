import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import type { WorkspaceKey } from "./types.js";
import { AppError } from "./errors.js";

export class CredentialVault {
  private readonly key: Buffer;
  constructor(
    private readonly database: Database.Database,
    key: string,
  ) {
    if (!/^[a-f0-9]{64}$/i.test(key))
      throw new AppError(503, "Credential master key is not configured");
    this.key = Buffer.from(key, "hex");
  }
  put(workspace: WorkspaceKey, id: string, value: string) {
    const existing = this.database
      .prepare("SELECT workspace_id FROM credentials WHERE id = ?")
      .get(id) as { workspace_id: string } | undefined;
    if (existing && existing.workspace_id !== workspace)
      throw new AppError(403, "Credential workspace mismatch");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(Buffer.from(`${workspace}:${id}`));
    const ciphertext = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);
    const encrypted = [nonce, cipher.getAuthTag(), ciphertext]
      .map((part) => part.toString("base64"))
      .join(".");
    this.database
      .prepare(
        "INSERT INTO credentials VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET encrypted = excluded.encrypted",
      )
      .run(id, workspace, encrypted);
  }
  get(workspace: WorkspaceKey, id: string) {
    const row = this.database
      .prepare(
        "SELECT encrypted FROM credentials WHERE id = ? AND workspace_id = ?",
      )
      .get(id, workspace) as { encrypted: string } | undefined;
    if (!row) return null;
    const [nonce, tag, value] = row.encrypted
      .split(".")
      .map((part) => Buffer.from(part, "base64"));
    const decipher = createDecipheriv("aes-256-gcm", this.key, nonce);
    decipher.setAAD(Buffer.from(`${workspace}:${id}`));
    decipher.setAuthTag(tag);
    try {
      return Buffer.concat([decipher.update(value), decipher.final()]).toString(
        "utf8",
      );
    } catch {
      throw new AppError(503, "Credential cache cannot be unlocked");
    }
  }
  delete(workspace: WorkspaceKey, id: string) {
    this.database
      .prepare("DELETE FROM credentials WHERE id = ? AND workspace_id = ?")
      .run(id, workspace);
  }
}
