import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database.js";
import { MemoryService } from "./memory.js";

const databases: ReturnType<typeof openDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((database) => database.close()));
function setup() {
  const database = openDatabase(":memory:");
  databases.push(database);
  const memory = new MemoryService(database);
  memory.addSource(
    "personal",
    "Alex owns a 5090",
    "user",
    null,
    "conversation:1",
  );
  memory.addSource(
    "personal",
    "Alex owns a 4090",
    "user",
    null,
    "conversation:2",
  );
  return { database, memory };
}
const fact = {
  workspaceId: "personal" as const,
  kind: "fact" as const,
  text: "Alex owns a 5090",
  subjects: ["Alex"],
  occurredAt: null,
  sourceRefs: ["conversation:1"],
  evidenceClass: "user" as const,
};

describe("MemoryService", () => {
  it("flags numeric conflicts without resolving or conflating subjects", async () => {
    const { memory } = setup();
    const first = memory.remember(fact);
    const second = memory.remember({
      ...fact,
      text: "Alex owns a 4090",
      sourceRefs: ["conversation:2"],
    });
    memory.remember({
      ...fact,
      text: "Alex owns a 3090",
      subjects: ["Another Alex"],
    });
    await memory.maintain("personal");
    expect(
      memory.maintenanceStatus("personal").contradictionCandidates,
    ).toEqual([[first.id, second.id]]);
    expect(
      memory.list("personal").filter((record) => record.kind === "fact"),
    ).toHaveLength(3);
    expect(memory.maintenanceStatus("lunna").contradictionCandidates).toEqual(
      [],
    );
    memory.forget(first.id, first.revision, "personal");
    expect(
      memory.maintenanceStatus("personal").contradictionCandidates,
    ).toEqual([]);
  });
  it("forgets other paraphrases captured from an affected conversation", () => {
    const { memory, database } = setup();
    database
      .prepare("INSERT INTO conversations VALUES ('chat', 'personal', ?)")
      .run(new Date().toISOString());
    const firstSource = memory.addSource(
      "personal",
      "Alex owns a 5090",
      "user",
      "chat",
    );
    const otherSource = memory.addSource(
      "personal",
      "Alex's graphics hardware is a 5090",
      "user",
      "chat",
    );
    const first = memory.remember({ ...fact, sourceRefs: [firstSource] });
    database
      .prepare("INSERT INTO conversations VALUES ('tool-chat', 'personal', ?)")
      .run(new Date().toISOString());
    const toolSource = memory.addSource(
      "personal",
      "A paraphrase in a tool-informed chat",
      "user",
      "tool-chat",
    );
    memory.remember({ ...fact, sourceRefs: [toolSource] });
    database
      .prepare("INSERT INTO source_usage VALUES (?, 'tool-chat')")
      .run(firstSource);
    memory.remember({
      ...fact,
      text: "Alex's graphics hardware is a 5090",
      sourceRefs: [otherSource],
    });
    memory.forget(first.id, first.revision, "personal");
    expect(memory.list("personal")).toHaveLength(0);
    expect(database.prepare("SELECT * FROM source_usage").all()).toHaveLength(
      0,
    );
    expect(
      database
        .prepare("SELECT * FROM sources WHERE conversation_id = 'chat'")
        .all(),
    ).toHaveLength(0);
    expect(() =>
      memory.addSource("personal", "paraphrase", "user", "chat", otherSource),
    ).toThrow("forgotten");
  });
  it("keeps corrections current and scoped", () => {
    const { memory } = setup();
    const first = memory.remember({
      workspaceId: "personal",
      kind: "fact",
      text: "Alex owns a 5090",
      subjects: ["Alex"],
      occurredAt: null,
      sourceRefs: ["conversation:1"],
      evidenceClass: "user",
    });
    const corrected = memory.correct(first.id, first.revision, {
      workspaceId: "personal",
      kind: "fact",
      text: "Alex owns a 4090",
      subjects: ["Alex"],
      occurredAt: null,
      sourceRefs: ["conversation:2"],
      evidenceClass: "user",
    });
    expect(
      memory
        .search("personal", "Alex owns")
        .records.map((record) => record.text),
    ).toEqual(["Alex owns a 4090"]);
    expect(memory.search("lunna", "Alex").records).toEqual([]);
    expect(corrected.supersedesId).toBe(first.id);
  });

  it("invalidates summaries before a corrected fact is retrieved", () => {
    const { memory } = setup();
    const first = memory.remember(fact);
    memory.refreshSummary("personal", "Alex");
    memory.correct(first.id, first.revision, {
      ...fact,
      text: "Alex owns a 4090",
    });
    expect(
      memory.search("personal", "Alex").records.map((record) => record.text),
    ).toEqual(["Alex owns a 4090"]);
  });

  it("forgets every version and its dependent summaries and indexes", () => {
    const { memory, database } = setup();
    const first = memory.remember(fact);
    memory.refreshSummary("personal", "Alex");
    const corrected = memory.correct(first.id, first.revision, {
      ...fact,
      text: "Alex owns a 4090",
    });
    memory.refreshSummary("personal", "Alex");
    memory.forget(corrected.id, corrected.revision);
    expect(memory.search("personal", "Alex").records).toEqual([]);
    expect(memory.get(first.id)).toBeUndefined();
    expect(
      database.prepare("SELECT count(*) AS count FROM memories_fts").get(),
    ).toEqual({ count: 0 });
  });

  it("rejects corrections into another workspace", () => {
    const { memory } = setup();
    const first = memory.remember(fact);
    expect(() =>
      memory.correct(first.id, first.revision, {
        ...fact,
        workspaceId: "lunna",
      }),
    ).toThrow();
    expect(memory.get(first.id)?.status).toBe("active");
  });

  it("validates sources and stages inferences", () => {
    const { memory } = setup();
    expect(() =>
      memory.remember({ ...fact, sourceRefs: ["invented"] }),
    ).toThrow();
    expect(() => memory.remember({ ...fact, workspaceId: "lunna" })).toThrow();
    expect(
      memory.remember({ ...fact, evidenceClass: "inference" }).status,
    ).toBe("tentative");
    expect(memory.search("personal", "Alex").records).toEqual([]);
  });

  it("finds paraphrases only with approved embeddings and never resurrects corrections", async () => {
    const { database } = setup();
    const provider = {
      model: "fixture-v1",
      dimensions: 3,
      embed: async (texts: string[]) =>
        texts.map((text) => (text.includes("4090") ? [0, 1, 0] : [1, 0, 0])),
    };
    const memory = new MemoryService(database, {
      embedding: provider,
      approvedWorkspaces: ["personal"],
    });
    const original = memory.remember(fact);
    expect(memory.search("personal", "graphics hardware").records).toEqual([]);
    await memory.rebuildEmbeddings("personal");
    expect(
      (await memory.hybridSearch("personal", "graphics hardware")).records[0]
        .id,
    ).toBe(original.id);
    expect(
      (await memory.hybridSearch("lunna", "graphics hardware")).semantic
        .enabled,
    ).toBe(false);
    memory.correct(original.id, original.revision, {
      ...fact,
      text: "Alex owns a 4090",
    });
    expect(
      (await memory.hybridSearch("personal", "graphics hardware")).records,
    ).toEqual([]);
  });

  it("falls back if the embedding provider fails", async () => {
    const { database } = setup();
    let failing = false;
    const memory = new MemoryService(database, {
      approvedWorkspaces: ["personal"],
      embedding: {
        model: "fixture-v1",
        dimensions: 2,
        embed: async (texts) => {
          if (failing) throw new Error("offline");
          return texts.map(() => [1, 0]);
        },
      },
    });
    memory.remember(fact);
    await memory.rebuildEmbeddings("personal");
    failing = true;
    const result = await memory.hybridSearch("personal", "Alex");
    expect(result.semantic.enabled).toBe(false);
    expect(result.records).toHaveLength(1);
  });

  it("suppresses forgotten source IDs and does not repeat unchanged consolidation", () => {
    const { memory } = setup();
    const original = memory.remember(fact);
    const summary = memory.refreshSummary("personal", "Alex");
    expect(memory.refreshSummary("personal", "Alex")?.id).toBe(summary?.id);
    memory.forget(original.id, original.revision);
    expect(() =>
      memory.addSource("personal", fact.text, "user", null, "conversation:1"),
    ).toThrow();
  });
});
