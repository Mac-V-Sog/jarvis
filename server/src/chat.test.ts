import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./database.js";
import { MemoryService } from "./memory.js";
import { ChatService } from "./chat.js";

const databases: ReturnType<typeof openDatabase>[] = [];
afterEach(() => databases.splice(0).forEach((database) => database.close()));
function setup(respond = async () => "fixture reply") {
  const database = openDatabase(":memory:");
  databases.push(database);
  const memory = new MemoryService(database);
  const chat = new ChatService(database, memory, { respond });
  return { database, memory, chat };
}
const input = {
  workspaceId: "personal" as const,
  turnId: "turn-1",
  message: "Hello",
};
describe("Durable chat", () => {
  it("claims duplicate turns before launching the runtime and restores canonical state", async () => {
    let calls = 0;
    const { database, memory, chat } = setup(async () => {
      calls++;
      return "hello";
    });
    const first = chat.start(input);
    expect(chat.start(input).conversation_id).toBe(first.conversation_id);
    await chat.idle();
    const restarted = new ChatService(database, memory, {
      respond: async () => {
        throw new Error("must not replay");
      },
    });
    expect(restarted.start(input).status).toBe("completed");
    expect(
      restarted.conversation("personal", first.conversation_id).messages,
    ).toHaveLength(2);
    expect(calls).toBe(1);
  });
  it("rejects cross-workspace conversation IDs and conflicting turn IDs", async () => {
    const { chat } = setup();
    const first = chat.start(input);
    await chat.idle();
    expect(() =>
      chat.start({
        ...input,
        workspaceId: "lunna",
        turnId: "other",
        conversationId: first.conversation_id,
      }),
    ).toThrow();
    expect(() => chat.start({ ...input, message: "different" })).toThrow();
    expect(() => chat.conversation("lunna", first.conversation_id)).toThrow();
  });
  it("discards late responses after Stop", async () => {
    let release: (text: string) => void = () => {};
    const { chat } = setup(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    let commits = 0;
    chat.tools = () => ({
      commitMemories: () => {
        commits++;
      },
    });
    chat.start(input);
    await new Promise<void>((resolve) => setImmediate(resolve));
    chat.stop("personal", input.turnId);
    release("late result");
    await chat.idle();
    expect(chat.turn("personal", input.turnId)).toMatchObject({
      status: "stopped",
      answer: "",
    });
    expect(commits).toBe(0);
  });
  it("commits bounded tool proposals only after a successful response", async () => {
    const { chat, memory } = setup();
    let commits = 0;
    chat.tools = (turn) => ({
      commitMemories: () => {
        commits++;
        chat.mutate(turn.turnId, () =>
          memory.remember({
            workspaceId: "personal",
            kind: "preference",
            text: "Tentative fixture preference",
            subjects: ["Owner"],
            occurredAt: null,
            sourceRefs: [`user:${turn.turnId}`],
            evidenceClass: "inference",
            status: "tentative",
          }),
        );
      },
    });
    chat.start(input);
    expect(memory.list("personal")).toHaveLength(0);
    await chat.idle();
    expect(commits).toBe(1);
    expect(memory.list("personal")[0].status).toBe("tentative");
    chat.start(input);
    expect(commits).toBe(1);
  });
});
