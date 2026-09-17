import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { WorkspaceKey } from "./types.js";
import { AppError } from "./errors.js";

export class UsageLedger {
  constructor(
    private readonly database: Database.Database,
    public readonly capPence: number,
    public readonly gbpPerUsd: number,
  ) {}
  totals(period = new Date().toISOString().slice(0, 7)) {
    const result = this.database
      .prepare(
        "SELECT COALESCE(SUM(COALESCE(actual_pence, reserved_pence)), 0) AS used, COALESCE(SUM(CASE WHEN actual_pence IS NULL THEN reserved_pence ELSE 0 END), 0) AS uncertain FROM usage WHERE period = ?",
      )
      .get(period) as { used: number; uncertain: number };
    return {
      ...result,
      period,
      capPence: this.capPence,
      currency: "GBP",
      gbpPerUsd: this.gbpPerUsd,
      optionalPaused: result.used >= this.capPence * 0.8,
    };
  }
  reserve(
    workspace: WorkspaceKey,
    provider: string,
    usd: number,
    optional = false,
    operationId?: string,
  ) {
    if (!Number.isFinite(usd) || usd <= 0)
      throw new AppError(400, "Invalid reservation");
    return this.database.transaction(() => {
      const id = operationId ?? randomUUID();
      if (this.database.prepare("SELECT 1 FROM usage WHERE id = ?").get(id))
        throw new AppError(
          409,
          "Metered request was already submitted; it will not be replayed",
        );
      const pence = Math.ceil(Number((usd * this.gbpPerUsd * 100).toFixed(8)));
      const total = this.totals();
      if (
        total.used + pence > this.capPence ||
        (optional && total.optionalPaused)
      )
        throw new AppError(
          402,
          "Metered allowance reached; local work remains available",
        );
      this.database
        .prepare(
          "INSERT INTO usage VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 'reserved', ?)",
        )
        .run(
          id,
          workspace,
          provider,
          total.period,
          pence,
          this.gbpPerUsd,
          new Date().toISOString(),
        );
      return id;
    })();
  }
  settle(id: string, usd: number) {
    if (!Number.isFinite(usd) || usd < 0)
      throw new AppError(502, "Invalid provider cost");
    this.database
      .prepare(
        "UPDATE usage SET actual_pence = CAST(ceil(round(? * fx * 100, 8)) AS INTEGER), actual_usd = ?, status = 'settled' WHERE id = ?",
      )
      .run(usd, usd, id);
  }
  uncertain(id: string) {
    this.database
      .prepare(
        "UPDATE usage SET status = 'unknown' WHERE id = ? AND actual_pence IS NULL",
      )
      .run(id);
  }
}
