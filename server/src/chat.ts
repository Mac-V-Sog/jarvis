import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type Database from "better-sqlite3";
import { AppError } from "./errors.js";
import type { MemoryService } from "./memory.js";
import type { JarvisRuntime, RuntimeInput } from "./runtime.js";
import type { WorkspaceKey } from "./types.js";

export type TurnInput = {
  workspaceId: WorkspaceKey;
  conversationId?: string;
  turnId: string;
  message: string;
  integrationId?: string;
  allowPreparation?: boolean;
  allowMarkRead?: boolean;
};
export type Turn = {
  id: string;
  workspace_id: WorkspaceKey;
  conversation_id: string;
  request_hash: string;
  status: "running" | "completed" | "stopped" | "failed" | "interrupted";
  answer: string;
  error: string | null;
  created_at: string;
};

export class ChatService {
  readonly events = new EventEmitter();
  private readonly active = new Map<
    string,
    {
      controller: AbortController;
      done: Promise<void>;
      workspace: WorkspaceKey;
    }
  >();
  private mutationTurn: string | undefined;
  tools: (
    input: TurnInput,
    signal: AbortSignal,
  ) => Pick<RuntimeInput, "tools" | "mcpServers" | "toolGuard"> & {
    commitMemories?: () => void;
  } = () => ({});
  constructor(
    private readonly database: Database.Database,
    private readonly memory: MemoryService,
    private readonly runtime: Pick<JarvisRuntime, "respond">,
  ) {
    database
      .prepare(
        "UPDATE turns SET status = 'interrupted', error = 'Host restarted; not replayed automatically' WHERE status = 'running'",
      )
      .run();
  }
  list(workspace: WorkspaceKey) {
    return this.database
      .prepare(
        "SELECT * FROM conversations WHERE workspace_id = ? ORDER BY created_at DESC",
      )
      .all(workspace);
  }
  conversation(workspace: WorkspaceKey, id: string) {
    if (
      !this.database
        .prepare(
          "SELECT 1 FROM conversations WHERE id = ? AND workspace_id = ?",
        )
        .get(id, workspace)
    )
      throw new AppError(404, "Conversation not found in workspace");
    return {
      id,
      workspaceId: workspace,
      messages: this.database
        .prepare(
          "SELECT id, role, content, created_at AS createdAt FROM messages WHERE conversation_id = ? ORDER BY rowid",
        )
        .all(id),
      turns: this.database
        .prepare("SELECT * FROM turns WHERE conversation_id = ? ORDER BY rowid")
        .all(id),
    };
  }
  turn(workspace: WorkspaceKey, id: string) {
    const turn = this.database
      .prepare("SELECT * FROM turns WHERE id = ? AND workspace_id = ?")
      .get(id, workspace) as Turn | undefined;
    if (!turn) throw new AppError(404, "Turn not found in workspace");
    return turn;
  }
  start(input: TurnInput) {
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify({
          workspace: input.workspaceId,
          conversation: input.conversationId ?? null,
          message: input.message,
          integration: input.integrationId ?? null,
          preparation: input.allowPreparation ?? false,
          markRead: input.allowMarkRead ?? false,
        }),
      )
      .digest("hex");
    const existing = this.database
      .prepare("SELECT * FROM turns WHERE id = ?")
      .get(input.turnId) as Turn | undefined;
    if (existing) {
      if (
        existing.workspace_id !== input.workspaceId ||
        existing.request_hash !== requestHash
      )
        throw new AppError(409, "Turn ID already used for a different request");
      return existing;
    }
    const conversationId = input.conversationId ?? randomUUID();
    if (input.conversationId)
      this.conversation(input.workspaceId, conversationId);
    if (
      this.database
        .prepare(
          "SELECT 1 FROM turns WHERE conversation_id = ? AND status = 'running'",
        )
        .get(conversationId)
    )
      throw new AppError(409, "This conversation already has a running turn");
    const timestamp = new Date().toISOString();
    this.database.transaction(() => {
      this.database
        .prepare("INSERT OR IGNORE INTO conversations VALUES (?, ?, ?)")
        .run(conversationId, input.workspaceId, timestamp);
      this.database
        .prepare(
          "INSERT INTO turns(id, workspace_id, conversation_id, request_hash, status, created_at) VALUES (?, ?, ?, ?, 'running', ?)",
        )
        .run(
          input.turnId,
          input.workspaceId,
          conversationId,
          requestHash,
          timestamp,
        );
      this.database
        .prepare(
          "INSERT INTO messages(id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)",
        )
        .run(`user:${input.turnId}`, conversationId, input.message, timestamp);
      this.memory.addSource(
        input.workspaceId,
        input.message,
        "user",
        conversationId,
        `user:${input.turnId}`,
      );
    })();
    const controller = new AbortController();
    const done = Promise.resolve()
      .then(() => this.run(input, conversationId, controller))
      .finally(() => this.active.delete(input.turnId));
    this.active.set(input.turnId, {
      controller,
      done,
      workspace: input.workspaceId,
    });
    return this.turn(input.workspaceId, input.turnId);
  }
  stop(workspace: WorkspaceKey, id: string) {
    const turn = this.turn(workspace, id);
    if (turn.status === "running") {
      this.active.get(id)?.controller.abort();
      this.database
        .prepare(
          "UPDATE turns SET status = 'stopped', answer = '' WHERE id = ?",
        )
        .run(id);
      this.publish(workspace, { type: "turn", turnId: id });
    }
    return this.turn(workspace, id);
  }
  invalidate(workspace: WorkspaceKey, forgottenConversations: string[] = []) {
    for (const [id, active] of this.active)
      if (active.workspace === workspace && id !== this.mutationTurn)
        this.stop(workspace, id);
    this.database
      .prepare(
        "UPDATE messages SET valid_context = 0 WHERE conversation_id IN (SELECT id FROM conversations WHERE workspace_id = ?)",
      )
      .run(workspace);
    for (const conversation of forgottenConversations) {
      this.database
        .prepare(
          "UPDATE turns SET answer = '', error = 'Content removed by forget' WHERE conversation_id = ? AND workspace_id = ?",
        )
        .run(conversation, workspace);
    }
    this.publish(workspace, { type: "invalidate" });
  }
  publish(workspace: WorkspaceKey, event: Record<string, unknown>) {
    this.events.emit(workspace, event);
  }
  recordEvidence(
    workspace: WorkspaceKey,
    turnId: string,
    memoryIds: string[],
    sourceIds: string[] = [],
  ) {
    const turn = this.turn(workspace, turnId);
    if (turn.status !== "running")
      throw new AppError(409, "Turn is no longer active");
    this.database.transaction(() => {
      for (const id of memoryIds) {
        this.memory.require(workspace, id);
        this.database
          .prepare("INSERT OR IGNORE INTO memory_usage VALUES (?, ?)")
          .run(id, turn.conversation_id);
      }
      for (const id of sourceIds) {
        this.memory.source(workspace, id);
        this.database
          .prepare("INSERT OR IGNORE INTO source_usage VALUES (?, ?)")
          .run(id, turn.conversation_id);
      }
    })();
  }
  async idle() {
    await Promise.all([...this.active.values()].map((active) => active.done));
  }
  get busy() {
    return this.active.size > 0;
  }
  mutate<T>(turnId: string, operation: () => T) {
    this.mutationTurn = turnId;
    try {
      return operation();
    } finally {
      this.mutationTurn = undefined;
    }
  }
  async close() {
    for (const [id, active] of this.active) this.stop(active.workspace, id);
    await this.idle();
  }

  private async run(
    input: TurnInput,
    conversationId: string,
    controller: AbortController,
  ) {
    try {
      const remembered = /^remember:\s*(.+)$/is.exec(input.message);
      if (remembered) {
        this.mutationTurn = input.turnId;
        try {
          this.memory.remember({
            workspaceId: input.workspaceId,
            kind: "fact",
            text: remembered[1].slice(0, 2000),
            subjects: [],
            occurredAt: null,
            sourceRefs: [`user:${input.turnId}`],
            evidenceClass: "user",
          });
        } finally {
          this.mutationTurn = undefined;
        }
        this.finish(input, conversationId, "Remembered in this workspace.");
        return;
      }
      const revision = this.memory.revision(input.workspaceId);
      const result = await this.memory.hybridSearch(
        input.workspaceId,
        input.message,
      );
      controller.signal.throwIfAborted();
      if (revision !== this.memory.revision(input.workspaceId))
        throw new AppError(409, "Memory changed; please submit a fresh turn");
      for (const record of result.records)
        this.database
          .prepare("INSERT OR IGNORE INTO memory_usage VALUES (?, ?)")
          .run(record.id, conversationId);
      const history = this.database
        .prepare(
          "SELECT role, content FROM messages WHERE conversation_id = ? AND valid_context = 1 AND id != ? ORDER BY rowid DESC LIMIT 12",
        )
        .all(conversationId, `user:${input.turnId}`) as {
        role: string;
        content: string;
      }[];
      let bytes = 0;
      const bounded = history
        .filter((message) => {
          bytes += Buffer.byteLength(message.content);
          return bytes < 8000;
        })
        .reverse();
      const { commitMemories, ...tools } = this.tools(input, controller.signal);
      const response = await this.runtime.respond({
        ...input,
        memories: result.records,
        history: bounded,
        abortSignal: controller.signal,
        ...tools,
        onDelta: (text) => {
          if (
            controller.signal.aborted ||
            this.turn(input.workspaceId, input.turnId).status !== "running"
          )
            return;
          this.database
            .prepare(
              "UPDATE turns SET answer = substr(answer || ?, 1, 32000) WHERE id = ?",
            )
            .run(text, input.turnId);
          this.publish(input.workspaceId, {
            type: "delta",
            turnId: input.turnId,
            text,
          });
        },
      });
      controller.signal.throwIfAborted();
      if (this.turn(input.workspaceId, input.turnId).status !== "running")
        return;
      commitMemories?.();
      this.finish(input, conversationId, response.slice(0, 32000));
    } catch (error) {
      if (this.turn(input.workspaceId, input.turnId).status === "running") {
        this.database
          .prepare("UPDATE turns SET status = ?, error = ? WHERE id = ?")
          .run(
            controller.signal.aborted ? "stopped" : "failed",
            error instanceof AppError
              ? error.message
              : "Turn interrupted or provider unavailable",
            input.turnId,
          );
      }
    } finally {
      this.publish(input.workspaceId, { type: "turn", turnId: input.turnId });
    }
  }
  private finish(input: TurnInput, conversationId: string, response: string) {
    if (this.turn(input.workspaceId, input.turnId).status !== "running") return;
    this.database.transaction(() => {
      this.database
        .prepare(
          "UPDATE turns SET status = 'completed', answer = ? WHERE id = ?",
        )
        .run(response, input.turnId);
      this.database
        .prepare(
          "INSERT INTO messages(id, conversation_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)",
        )
        .run(
          `assistant:${input.turnId}`,
          conversationId,
          response,
          new Date().toISOString(),
        );
    })();
  }
}
