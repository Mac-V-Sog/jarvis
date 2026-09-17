import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { MemoryRecord, WorkspaceKey } from "./types.js";
import { AppError } from "./errors.js";

export interface EmbeddingProvider {
  model: string;
  dimensions: number;
  embed(texts: string[], workspace: WorkspaceKey): Promise<number[][]>;
}
export type MemoryInput = Omit<
  MemoryRecord,
  "id" | "recordedAt" | "revision" | "status" | "supersedesId"
> &
  Partial<Pick<MemoryRecord, "status" | "supersedesId">>;
type Source = {
  id: string;
  workspace_id: WorkspaceKey;
  kind: "user" | "observed";
  text: string;
  conversation_id: string | null;
};
const sourceId = (reference: string) =>
  reference.startsWith("memory:")
    ? reference.slice(7).split("@")[0]
    : reference;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const words = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const asJson = (value: string) => JSON.parse(value) as string[];
const now = () => new Date().toISOString();

export class MemoryService {
  onChange: (
    workspace: WorkspaceKey,
    forgottenConversations: string[],
  ) => void = () => {};
  constructor(
    private readonly database: Database.Database,
    private readonly options: {
      embedding?: EmbeddingProvider;
      approvedWorkspaces?: WorkspaceKey[];
      hardContextTokens?: number;
    } = {},
  ) {}

  addSource(
    workspace: WorkspaceKey,
    text: string,
    kind: "user" | "observed",
    conversationId: string | null = null,
    id: string = randomUUID(),
  ) {
    if (!text.trim() || text.length > 32000)
      throw new AppError(400, "Invalid source length");
    if (
      this.database
        .prepare(
          "SELECT 1 FROM suppressed_sources WHERE workspace_id = ? AND source_hash = ?",
        )
        .get(workspace, hash(id))
    )
      throw new AppError(409, "Source was forgotten");
    if (
      conversationId &&
      !this.database
        .prepare(
          "SELECT 1 FROM conversations WHERE id = ? AND workspace_id = ?",
        )
        .get(conversationId, workspace)
    )
      throw new AppError(404, "Conversation not found in workspace");
    this.database
      .prepare("INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, workspace, kind, text, conversationId, now());
    return id;
  }

  source(workspace: WorkspaceKey, id: string) {
    const result = this.database
      .prepare("SELECT * FROM sources WHERE id = ? AND workspace_id = ?")
      .get(id, workspace) as Source | undefined;
    if (!result) throw new AppError(404, "Source not found in workspace");
    return result;
  }

  remember(input: MemoryInput) {
    this.validate(input);
    const id = randomUUID();
    const recordedAt = now();
    const record: MemoryRecord = {
      ...input,
      id,
      recordedAt,
      revision: 0,
      status:
        input.evidenceClass === "inference"
          ? "tentative"
          : (input.status ?? "active"),
      supersedesId: input.supersedesId ?? null,
    };
    const insert = this.database.transaction(() => {
      record.revision = this.nextRevision(input.workspaceId);
      this.database
        .prepare(
          "INSERT INTO memories VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          record.id,
          record.workspaceId,
          record.kind,
          record.text,
          JSON.stringify(record.subjects),
          record.occurredAt,
          record.recordedAt,
          JSON.stringify(record.sourceRefs),
          record.evidenceClass,
          record.status,
          record.supersedesId,
          record.revision,
        );
      if (record.status === "active")
        this.database
          .prepare("INSERT INTO memories_fts VALUES (?, ?, ?, ?)")
          .run(
            record.id,
            record.workspaceId,
            record.text,
            record.subjects.join(" "),
          );
    });
    insert();
    if (!this.database.inTransaction) this.onChange(record.workspaceId, []);
    return record;
  }

  correct(id: string, expectedRevision: number, replacement: MemoryInput) {
    const current = this.require(replacement.workspaceId, id, expectedRevision);
    if (current.status === "superseded")
      throw new AppError(409, "Memory was superseded");
    this.validate(replacement);
    const transaction = this.database.transaction(() => {
      this.invalidateSummaries(new Set([id]), current.workspaceId);
      this.database
        .prepare("UPDATE memories SET status = 'superseded' WHERE id = ?")
        .run(id);
      this.removeIndex(id);
      return this.remember({
        ...replacement,
        status: "active",
        supersedesId: id,
      });
    });
    const result = transaction();
    this.onChange(current.workspaceId, []);
    return result;
  }

  forget(id: string, expectedRevision: number, workspace?: WorkspaceKey) {
    const record = this.get(id);
    if (!record || (workspace && record.workspaceId !== workspace))
      throw new AppError(404, "Memory not found in workspace");
    if (record.revision !== expectedRevision)
      throw new AppError(409, "Memory revision conflict");
    const conversations = new Set<string>();
    this.database.transaction(() => {
      const records = (
        this.database
          .prepare("SELECT * FROM memories WHERE workspace_id = ?")
          .all(record.workspaceId) as Record<string, string>[]
      ).map((row) => this.map(row));
      const removed = new Set([id]);
      const removedSources = new Set<string>();
      let changed = true;
      while (changed) {
        changed = false;
        for (const candidate of records) {
          if (
            candidate.supersedesId &&
            (removed.has(candidate.id) || removed.has(candidate.supersedesId))
          ) {
            for (const linked of [candidate.id, candidate.supersedesId]) {
              if (!removed.has(linked)) {
                removed.add(linked);
                changed = true;
              }
            }
          }
          if (
            candidate.sourceRefs.some(
              (source) =>
                removed.has(sourceId(source)) || removedSources.has(source),
            ) &&
            !removed.has(candidate.id)
          ) {
            removed.add(candidate.id);
            changed = true;
          }
          if (removed.has(candidate.id)) {
            for (const reference of candidate.sourceRefs.filter(
              (source) => !source.startsWith("memory:"),
            )) {
              if (!removedSources.has(reference)) {
                removedSources.add(reference);
                changed = true;
              }
            }
          }
        }
        for (const removedId of removed) {
          const usage = this.database
            .prepare(
              "SELECT conversation_id FROM memory_usage WHERE memory_id = ?",
            )
            .all(removedId) as { conversation_id: string }[];
          usage.forEach((row) => conversations.add(row.conversation_id));
        }
        for (const reference of removedSources) {
          const source = this.database
            .prepare(
              "SELECT conversation_id FROM sources WHERE id = ? AND workspace_id = ?",
            )
            .get(reference, record.workspaceId) as
            { conversation_id: string | null } | undefined;
          if (source?.conversation_id)
            conversations.add(source.conversation_id);
          const usage = this.database
            .prepare(
              "SELECT conversation_id FROM source_usage WHERE source_id = ?",
            )
            .all(reference) as { conversation_id: string }[];
          usage.forEach((row) => conversations.add(row.conversation_id));
        }
        for (const conversation of conversations) {
          const sources = this.database
            .prepare(
              "SELECT id FROM sources WHERE conversation_id = ? AND workspace_id = ?",
            )
            .all(conversation, record.workspaceId) as { id: string }[];
          for (const source of sources)
            if (!removedSources.has(source.id)) {
              removedSources.add(source.id);
              changed = true;
            }
        }
      }
      for (const removedId of removed) {
        const usage = this.database
          .prepare(
            "SELECT conversation_id FROM memory_usage WHERE memory_id = ?",
          )
          .all(removedId) as { conversation_id: string }[];
        usage.forEach((row) => conversations.add(row.conversation_id));
        this.database
          .prepare("DELETE FROM memory_usage WHERE memory_id = ?")
          .run(removedId);
        this.database
          .prepare("DELETE FROM memories WHERE id = ?")
          .run(removedId);
        this.removeIndex(removedId);
      }
      for (const reference of removedSources) {
        const source = this.database
          .prepare(
            "SELECT conversation_id FROM sources WHERE id = ? AND workspace_id = ?",
          )
          .get(reference, record.workspaceId) as
          { conversation_id: string | null } | undefined;
        if (source?.conversation_id) conversations.add(source.conversation_id);
        this.database
          .prepare("INSERT OR IGNORE INTO suppressed_sources VALUES (?, ?)")
          .run(record.workspaceId, hash(reference));
        this.database
          .prepare("DELETE FROM sources WHERE id = ? AND workspace_id = ?")
          .run(reference, record.workspaceId);
        this.database
          .prepare("DELETE FROM source_usage WHERE source_id = ?")
          .run(reference);
      }
      for (const conversation of conversations) {
        this.database
          .prepare(
            "UPDATE turns SET answer = '', error = 'Content removed by forget', status = CASE WHEN status = 'running' THEN 'stopped' ELSE status END WHERE conversation_id = ? AND workspace_id = ?",
          )
          .run(conversation, record.workspaceId);
        this.database
          .prepare("DELETE FROM messages WHERE conversation_id = ?")
          .run(conversation);
        this.database
          .prepare(
            "UPDATE sources SET text = '[Removed with forgotten conversation]' WHERE conversation_id = ?",
          )
          .run(conversation);
      }
      this.database
        .prepare(
          "DELETE FROM mail_receipts WHERE source_id NOT IN (SELECT id FROM sources)",
        )
        .run();
      this.database
        .prepare(
          "DELETE FROM notifications WHERE workspace_id = ? AND EXISTS (SELECT 1 FROM json_each(notifications.source_refs) WHERE value NOT IN (SELECT id FROM sources))",
        )
        .run(record.workspaceId);
      this.database
        .prepare("DELETE FROM maintenance WHERE workspace_id = ?")
        .run(record.workspaceId);
      this.nextRevision(record.workspaceId);
    })();
    this.onChange(record.workspaceId, [...conversations]);
  }

  search(workspaceId: WorkspaceKey, query: string) {
    const terms = [...new Set(words(query))]
      .slice(0, 24)
      .map((term) => `"${term}"*`)
      .join(" OR ");
    const keyword = terms
      ? (
          this.database
            .prepare(
              "SELECT m.* FROM memories_fts JOIN memories m ON m.id = memories_fts.id WHERE m.workspace_id = ? AND memories_fts MATCH ? AND m.status = 'active' ORDER BY bm25(memories_fts) LIMIT 50",
            )
            .all(workspaceId, terms) as Record<string, string>[]
        ).map((row) => this.map(row))
      : [];
    const exact = this.readableRecords(workspaceId).filter(
      (record) =>
        record.id === query ||
        record.subjects.some(
          (subject) => subject.toLowerCase() === query.toLowerCase(),
        ),
    );
    const candidates = new Map<
      string,
      { record: MemoryRecord; score: number }
    >();
    keyword.forEach((record, index) =>
      candidates.set(record.id, { record, score: 1 / (60 + index) }),
    );
    exact.forEach((record) => candidates.set(record.id, { record, score: 1 }));
    const ranked = [...candidates.values()].sort(
      (left, right) =>
        right.score - left.score ||
        Number(Boolean(right.record.supersedesId)) -
          Number(Boolean(left.record.supersedesId)) ||
        Number(right.record.evidenceClass === "user") -
          Number(left.record.evidenceClass === "user"),
    );
    return {
      records: this.pack(ranked.map((candidate) => candidate.record)),
      semantic: {
        enabled: false,
        reason:
          "Keyword-only retrieval; semantic processing requires an approved provider and current embeddings.",
      },
    };
  }

  async hybridSearch(workspaceId: WorkspaceKey, query: string) {
    const keyword = this.search(workspaceId, query);
    const provider = this.options.embedding;
    if (!provider || !this.options.approvedWorkspaces?.includes(workspaceId))
      return keyword;
    try {
      const revision = this.revision(workspaceId);
      const rows = this.database
        .prepare(
          "SELECT e.*, m.* FROM embeddings e JOIN memories m ON m.id = e.memory_id AND m.revision = e.revision WHERE m.workspace_id = ? AND m.status = 'active' AND e.model = ? AND e.dimensions = ? LIMIT 2000",
        )
        .all(workspaceId, provider.model, provider.dimensions) as Record<
        string,
        string
      >[];
      if (!rows.length)
        return {
          ...keyword,
          semantic: {
            enabled: false,
            reason:
              "Embedding index is empty or rebuilding; keyword retrieval is active.",
          },
        };
      const [vector] = await provider.embed(
        [query.slice(0, 8000)],
        workspaceId,
      );
      this.validateVector(vector, provider.dimensions);
      if (revision !== this.revision(workspaceId))
        return this.search(workspaceId, query);
      const semantic = rows
        .map((row) => ({
          record: this.map(row),
          similarity: this.cosine(vector, JSON.parse(row.vector)),
        }))
        .filter((candidate) => candidate.similarity > 0.35)
        .sort((left, right) => right.similarity - left.similarity)
        .slice(0, 30);
      const ranked = new Map(
        keyword.records.map((record, index) => [
          record.id,
          {
            record,
            score:
              1 / (60 + index) +
              (record.id === query ||
              record.subjects.some(
                (subject) => subject.toLowerCase() === query.toLowerCase(),
              )
                ? 1
                : 0),
          },
        ]),
      );
      semantic.forEach(({ record }, index) =>
        ranked.set(record.id, {
          record,
          score: (ranked.get(record.id)?.score ?? 0) + 1 / (60 + index),
        }),
      );
      return {
        records: this.pack(
          [...ranked.values()]
            .sort((left, right) => right.score - left.score)
            .map(({ record }) => record),
        ),
        semantic: {
          enabled: true,
          reason: `Hybrid retrieval: ${provider.model}; bounded to 2,000 indexed cards.`,
        },
      };
    } catch {
      return {
        ...this.search(workspaceId, query),
        semantic: {
          enabled: false,
          reason:
            "Embedding provider unavailable or allowance exhausted; keyword retrieval is active.",
        },
      };
    }
  }

  async rebuildEmbeddings(workspace: WorkspaceKey, reset = false) {
    const provider = this.options.embedding;
    if (!provider || !this.options.approvedWorkspaces?.includes(workspace))
      return 0;
    if (reset)
      this.database
        .prepare(
          "DELETE FROM embeddings WHERE memory_id IN (SELECT id FROM memories WHERE workspace_id = ?)",
        )
        .run(workspace);
    const pending = (
      this.database
        .prepare(
          "SELECT m.* FROM memories m LEFT JOIN embeddings e ON e.memory_id = m.id AND e.revision = m.revision AND e.model = ? AND e.dimensions = ? WHERE m.workspace_id = ? AND m.status = 'active' AND m.kind != 'summary' AND e.memory_id IS NULL LIMIT 50",
        )
        .all(provider.model, provider.dimensions, workspace) as Record<
        string,
        string
      >[]
    ).map((row) => this.map(row));
    if (!pending.length) return 0;
    const vectors = await provider.embed(
      pending.map((record) => record.text),
      workspace,
    );
    if (vectors.length !== pending.length)
      throw new AppError(502, "Invalid embedding batch");
    let count = 0;
    this.database.transaction(() =>
      pending.forEach((record, index) => {
        this.validateVector(vectors[index], provider.dimensions);
        const current = this.get(record.id);
        if (
          !current ||
          current.status !== "active" ||
          current.revision !== record.revision
        )
          return;
        this.database
          .prepare("INSERT OR REPLACE INTO embeddings VALUES (?, ?, ?, ?, ?)")
          .run(
            record.id,
            record.revision,
            provider.model,
            provider.dimensions,
            JSON.stringify(vectors[index]),
          );
        count++;
      }),
    )();
    return count;
  }

  require(workspace: WorkspaceKey, id: string, revision?: number) {
    const record = this.get(id);
    if (!record || record.workspaceId !== workspace)
      throw new AppError(404, "Memory not found in workspace");
    if (revision !== undefined && record.revision !== revision)
      throw new AppError(409, "Memory revision conflict");
    return record;
  }

  get(id: string) {
    const row = this.database
      .prepare("SELECT * FROM memories WHERE id = ?")
      .get(id) as Record<string, string> | undefined;
    return row ? this.map(row) : undefined;
  }

  refreshSummary(workspaceId: WorkspaceKey, subject: string) {
    const records = this.readableRecords(workspaceId)
      .filter(
        (record) =>
          record.kind !== "summary" && record.subjects.includes(subject),
      )
      .slice(0, 50);
    if (!records.length) return null;
    const refs = records.map(
      (record) => `memory:${record.id}@${record.revision}`,
    );
    const previous = this.readableRecords(workspaceId).find(
      (record) =>
        record.kind === "summary" && record.subjects.includes(subject),
    );
    if (
      previous &&
      JSON.stringify(previous.sourceRefs) === JSON.stringify(refs)
    )
      return previous;
    const result = this.database.transaction(() => {
      if (previous) {
        this.database
          .prepare("UPDATE memories SET status = 'superseded' WHERE id = ?")
          .run(previous.id);
        this.removeIndex(previous.id);
      }
      return this.remember({
        workspaceId,
        kind: "summary",
        text: records
          .map((record) => record.text)
          .join("\n")
          .slice(0, 2000),
        subjects: [subject],
        occurredAt: null,
        sourceRefs: refs,
        evidenceClass: "observed",
      });
    })();
    this.onChange(workspaceId, []);
    return result;
  }

  readableRecords(workspaceId: WorkspaceKey) {
    const rows = this.database
      .prepare(
        "SELECT * FROM memories WHERE workspace_id = ? AND status = 'active' ORDER BY recorded_at DESC, id",
      )
      .all(workspaceId) as Record<string, string>[];
    return rows.map((row) => this.map(row));
  }

  async maintain(workspace: WorkspaceKey) {
    const state = this.database
      .prepare("SELECT * FROM maintenance WHERE workspace_id = ?")
      .get(workspace) as
      { revision: number; pending_subjects: string } | undefined;
    const changed = (
      this.database
        .prepare(
          "SELECT * FROM memories WHERE workspace_id = ? AND revision > ? AND kind != 'summary' ORDER BY revision LIMIT 50",
        )
        .all(workspace, state?.revision ?? 0) as Record<string, string>[]
    ).map((row) => this.map(row));
    const pending = new Set<string>(
      JSON.parse(state?.pending_subjects ?? "[]"),
    );
    changed.forEach((record) =>
      record.subjects.forEach((subject) => pending.add(subject)),
    );
    if (!changed.length && !pending.size) return;
    const subject = [...pending][0];
    if (subject) {
      this.refreshSummary(workspace, subject);
      pending.delete(subject);
    }
    const cards = changed.filter((record) => record.status === "active");
    const duplicates = cards
      .filter(
        (record, index) =>
          cards.findIndex(
            (candidate) =>
              candidate.text.trim().toLowerCase() ===
                record.text.trim().toLowerCase() &&
              JSON.stringify(candidate.subjects) ===
                JSON.stringify(record.subjects),
          ) !== index,
      )
      .map((record) => record.id);
    const contradictionCandidates: string[][] = [];
    const signature = (text: string) =>
      text
        .toLowerCase()
        .replace(/\b(?:not|never)\s+/g, "")
        .replace(/\d+(?:\.\d+)?/g, "#")
        .replace(/\s+/g, " ")
        .trim();
    for (const [index, card] of cards.entries()) {
      for (const other of cards.slice(index + 1)) {
        if (
          card.kind === other.kind &&
          card.occurredAt === other.occurredAt &&
          card.subjects.length &&
          JSON.stringify([...card.subjects].sort()) ===
            JSON.stringify([...other.subjects].sort()) &&
          card.text.toLowerCase().trim() !== other.text.toLowerCase().trim() &&
          signature(card.text) === signature(other.text)
        )
          contradictionCandidates.push([card.id, other.id]);
      }
    }
    let indexed = 0;
    let status = "complete";
    try {
      indexed = await this.rebuildEmbeddings(workspace);
    } catch {
      status = "degraded_embeddings";
    }
    const revision =
      status === "complete"
        ? (changed.at(-1)?.revision ?? state?.revision ?? 0)
        : (state?.revision ?? 0);
    this.database
      .prepare(
        "INSERT INTO maintenance VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET revision = excluded.revision, pending_subjects = excluded.pending_subjects, status = excluded.status, last_run = excluded.last_run, result = excluded.result",
      )
      .run(
        workspace,
        revision,
        JSON.stringify([...pending]),
        status,
        now(),
        JSON.stringify({
          changed: changed.length,
          summarySubject: subject ?? null,
          indexed,
          duplicateCandidates: duplicates,
          contradictionCandidates,
          synthesisCalls: 0,
        }),
      );
  }
  maintenanceStatus(workspace: WorkspaceKey) {
    const row = this.database
      .prepare(
        "SELECT status, last_run, result FROM maintenance WHERE workspace_id = ?",
      )
      .get(workspace) as
      { status: string; last_run: string; result: string } | undefined;
    return row
      ? { status: row.status, lastRun: row.last_run, ...JSON.parse(row.result) }
      : {
          status: "pending",
          contradictionCandidates: [],
          duplicateCandidates: [],
        };
  }

  list(workspace: WorkspaceKey) {
    return (
      this.database
        .prepare(
          "SELECT * FROM memories WHERE workspace_id = ? AND status != 'superseded' ORDER BY recorded_at DESC",
        )
        .all(workspace) as Record<string, string>[]
    ).map((row) => this.map(row));
  }
  revision(workspace: WorkspaceKey) {
    return (
      (
        this.database
          .prepare(
            "SELECT revision FROM workspace_revisions WHERE workspace_id = ?",
          )
          .get(workspace) as { revision: number } | undefined
      )?.revision ?? 0
    );
  }

  private validate(input: MemoryInput) {
    if (
      !input.text.trim() ||
      input.text.length > 2000 ||
      !input.sourceRefs.length ||
      input.sourceRefs.length > 50 ||
      input.subjects.length > 12 ||
      input.subjects.some((subject) => subject.length > 100)
    )
      throw new AppError(400, "Invalid memory shape");
    for (const reference of input.sourceRefs) {
      if (reference.startsWith("memory:")) {
        const parent = this.require(input.workspaceId, sourceId(reference));
        if (
          input.kind !== "summary" ||
          parent.kind === "summary" ||
          parent.status !== "active" ||
          reference !== `memory:${parent.id}@${parent.revision}`
        )
          throw new AppError(400, "Invalid summary evidence");
      } else {
        const source = this.source(input.workspaceId, reference);
        if (input.evidenceClass === "user" && source.kind !== "user")
          throw new AppError(400, "Observed material is not a user statement");
      }
    }
  }
  private pack(records: MemoryRecord[]) {
    let bytes = 0;
    return records
      .filter((record) => {
        const size = Buffer.byteLength(JSON.stringify(record));
        if (bytes + size > (this.options.hardContextTokens ?? 4000))
          return false;
        bytes += size;
        return true;
      })
      .slice(0, 12);
  }
  private removeIndex(id: string) {
    this.database.prepare("DELETE FROM memories_fts WHERE id = ?").run(id);
    this.database.prepare("DELETE FROM embeddings WHERE memory_id = ?").run(id);
  }
  private validateVector(vector: number[], dimensions: number) {
    if (
      !Array.isArray(vector) ||
      vector.length !== dimensions ||
      !vector.every(Number.isFinite) ||
      !vector.some((value) => value !== 0)
    )
      throw new AppError(502, "Invalid embedding dimensions or values");
  }
  private cosine(left: number[], right: number[]) {
    return (
      left.reduce((sum, value, index) => sum + value * right[index], 0) /
      (Math.hypot(...left) * Math.hypot(...right))
    );
  }

  private nextRevision(workspaceId: WorkspaceKey) {
    this.database
      .prepare(
        "INSERT INTO workspace_revisions(workspace_id, revision) VALUES (?, 1) ON CONFLICT(workspace_id) DO UPDATE SET revision = revision + 1",
      )
      .run(workspaceId);
    return (
      this.database
        .prepare(
          "SELECT revision FROM workspace_revisions WHERE workspace_id = ?",
        )
        .get(workspaceId) as { revision: number }
    ).revision;
  }

  private invalidateSummaries(changed: Set<string>, workspaceId: WorkspaceKey) {
    const summaries = (
      this.database
        .prepare(
          "SELECT * FROM memories WHERE workspace_id = ? AND kind = 'summary' AND status = 'active'",
        )
        .all(workspaceId) as Record<string, string>[]
    ).map((row) => this.map(row));
    for (const summary of summaries) {
      if (
        summary.sourceRefs.some((source) =>
          changed.has(source.slice(7).split("@")[0]),
        )
      ) {
        this.database
          .prepare("UPDATE memories SET status = 'superseded' WHERE id = ?")
          .run(summary.id);
        this.removeIndex(summary.id);
        this.invalidateSummaries(new Set([summary.id]), workspaceId);
      }
    }
  }

  private map(row: Record<string, string>): MemoryRecord {
    return {
      id: row.id,
      workspaceId: row.workspace_id as WorkspaceKey,
      kind: row.kind as MemoryRecord["kind"],
      text: row.text,
      subjects: asJson(row.subjects),
      occurredAt: row.occurred_at,
      recordedAt: row.recorded_at,
      sourceRefs: asJson(row.source_refs),
      evidenceClass: row.evidence_class as MemoryRecord["evidenceClass"],
      status: row.status as MemoryRecord["status"],
      supersedesId: row.supersedes_id,
      revision: Number(row.revision),
    };
  }
}
