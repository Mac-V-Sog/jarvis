import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { VoiceService } from "./voice.js";
import { readConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { UsageLedger } from "./usage.js";
import { wav } from "./test-fixtures.js";
it("inspects actual recording duration, enforces workspace policy and removes transient audio", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-voice-"));
  const database = openDatabase(":memory:");
  let calls = 0;
  try {
    const config = {
      ...readConfig({ JARVIS_DATA_DIR: directory }),
      JARVIS_VOICE: true,
      voiceWorkspaces: ["personal" as const],
      OPENAI_API_KEY: "fixture-key",
    };
    const service = new VoiceService(
      config,
      new UsageLedger(database, 100, 0.8),
      async () => {
        calls++;
        return Response.json({ text: "Reviewed fixture transcript" });
      },
    );
    await expect(
      service.transcribe("lunna", randomUUID(), wav(1), "audio/wav"),
    ).rejects.toThrow("not approved");
    await expect(
      service.transcribe("personal", randomUUID(), wav(61), "audio/wav"),
    ).rejects.toThrow("60 seconds");
    await expect(
      service.transcribe("personal", randomUUID(), wav(60.01), "audio/wav"),
    ).rejects.toThrow("60 seconds");
    expect(calls).toBe(0);
    const submittedId = randomUUID();
    expect(
      await service.transcribe("personal", submittedId, wav(1), "audio/wav"),
    ).toMatchObject({
      text: "Reviewed fixture transcript",
      reviewRequired: true,
      duration: 1,
    });
    expect(calls).toBe(1);
    const restarted = new VoiceService(
      config,
      new UsageLedger(database, 100, 0.8),
      async () => {
        calls++;
        return Response.json({ text: "must not replay" });
      },
    );
    await expect(
      restarted.transcribe("personal", submittedId, wav(1), "audio/wav"),
    ).rejects.toThrow("already submitted");
    expect(calls).toBe(1);
    expect(readdirSync(join(directory, "audio"))).toHaveLength(0);
  } finally {
    database.close();
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
}, 30000);
