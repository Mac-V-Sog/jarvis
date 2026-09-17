import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { Config } from "./config.js";
import type { UsageLedger } from "./usage.js";
import type { WorkspaceKey } from "./types.js";
import { AppError } from "./errors.js";

const probe = createRequire(import.meta.url)("@ffprobe-installer/ffprobe") as {
  path: string;
};
const execute = promisify(execFile);
export const maxAudioBytes = 10 * 1024 * 1024;
export class VoiceService {
  private readonly active = new Map<
    string,
    { workspace: WorkspaceKey; controller: AbortController }
  >();
  private readonly root: string;
  private readonly used = new Map<
    string,
    { workspace: WorkspaceKey; expires: number }
  >();
  constructor(
    private readonly config: Config,
    private readonly ledger: UsageLedger,
    private readonly request: typeof fetch = fetch,
  ) {
    this.root = join(config.dataDir, "audio");
  }
  async inspect(filename: string, signal: AbortSignal) {
    const { stdout } = await execute(
      probe.path,
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-count_frames",
        "-show_entries",
        "format=duration:stream=codec_type,duration:packet=pts_time,duration_time",
        "-of",
        "json",
        filename,
      ],
      { timeout: 15000, signal, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );
    const value = z
      .object({
        format: z.object({ duration: z.string().optional() }).optional(),
        streams: z.array(
          z.object({ codec_type: z.string(), duration: z.string().optional() }),
        ),
        packets: z
          .array(
            z.object({
              pts_time: z.string().optional(),
              duration_time: z.string().optional(),
            }),
          )
          .max(20000)
          .optional(),
      })
      .parse(JSON.parse(stdout));
    const packetDuration = Math.max(
      0,
      ...(value.packets ?? []).map(
        (packet) =>
          Number(packet.pts_time ?? 0) + Number(packet.duration_time ?? 0),
      ),
    );
    const duration = Math.max(
      packetDuration,
      Number(
        value.format?.duration ??
          value.streams.find((stream) => stream.codec_type === "audio")
            ?.duration ??
          0,
      ),
    );
    if (
      !value.streams.some((stream) => stream.codec_type === "audio") ||
      value.streams.some((stream) => stream.codec_type !== "audio") ||
      !Number.isFinite(duration) ||
      duration <= 0 ||
      duration > 60
    )
      throw new AppError(
        400,
        "Audio must contain only audio with a measurable duration of at most 60 seconds",
      );
    return duration;
  }
  async transcribe(
    workspace: WorkspaceKey,
    id: string,
    buffer: Buffer,
    mime: string,
  ) {
    this.approved(workspace);
    z.uuid().parse(id);
    if (!buffer.length || buffer.length > maxAudioBytes)
      throw new AppError(413, "Recording exceeds 10 MiB");
    const extension = (
      {
        "audio/webm": "webm",
        "audio/mp4": "m4a",
        "audio/mpeg": "mp3",
        "audio/wav": "wav",
        "audio/ogg": "ogg",
      } as Record<string, string>
    )[mime.split(";")[0]];
    if (!extension) throw new AppError(415, "Unsupported recording format");
    const controller = this.claim(workspace, id);
    const filename = join(this.root, `${id}.${extension}`);
    let reservation: string | undefined;
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await writeFile(filename, buffer, { mode: 0o600, flag: "wx" });
      const duration = await this.inspect(filename, controller.signal);
      controller.signal.throwIfAborted();
      reservation = this.ledger.reserve(
        workspace,
        "openai-stt",
        this.config.JARVIS_VOICE_CALL_USD,
        false,
        `audio:${id}`,
      );
      const form = new FormData();
      form.set("model", this.config.JARVIS_STT_MODEL);
      form.set(
        "file",
        new Blob([new Uint8Array(buffer)], { type: mime }),
        `voice.${extension}`,
      );
      const response = await this.request(
        "https://api.openai.com/v1/audio/transcriptions",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${this.config.OPENAI_API_KEY}` },
          body: form,
          redirect: "error",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(60000),
          ]),
        },
      );
      if (!response.ok)
        throw new AppError(502, "Transcription provider unavailable");
      const result = z
        .object({ text: z.string().max(8000) })
        .parse(await response.json());
      controller.signal.throwIfAborted();
      return { text: result.text, duration, reviewRequired: true };
    } finally {
      if (reservation) this.ledger.uncertain(reservation);
      try {
        await rm(filename, {
          force: true,
          recursive: true,
          maxRetries: 3,
          retryDelay: 100,
        });
      } finally {
        this.active.delete(id);
      }
    }
  }
  async speak(workspace: WorkspaceKey, id: string, text: string) {
    this.approved(workspace);
    z.uuid().parse(id);
    if (!text || text.length > 4000)
      throw new AppError(400, "Spoken reply limit is 4,000 characters");
    const controller = this.claim(workspace, id);
    let reservation: string | undefined;
    try {
      reservation = this.ledger.reserve(
        workspace,
        "openai-tts",
        this.config.JARVIS_VOICE_CALL_USD,
        false,
        `audio:${id}`,
      );
      const response = await this.request(
        "https://api.openai.com/v1/audio/speech",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.OPENAI_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: this.config.JARVIS_TTS_MODEL,
            voice: this.config.JARVIS_TTS_VOICE,
            input: text,
            response_format: "mp3",
            instructions:
              "Mature British male, modern Received Pronunciation. Calm, measured, discreetly warm. Do not rush.",
          }),
          redirect: "error",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(60000),
          ]),
        },
      );
      if (!response.ok || !response.body)
        throw new AppError(502, "Speech provider unavailable");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        controller.signal.throwIfAborted();
        size += chunk.byteLength;
        if (size > maxAudioBytes) {
          controller.abort();
          throw new AppError(413, "Spoken audio exceeds limit");
        }
        chunks.push(Buffer.from(chunk));
      }
      controller.signal.throwIfAborted();
      return Buffer.concat(chunks);
    } finally {
      if (reservation) this.ledger.uncertain(reservation);
      this.active.delete(id);
    }
  }
  cancel(workspace: WorkspaceKey, id: string) {
    z.uuid().parse(id);
    const used = this.used.get(id);
    if (used && used.workspace !== workspace)
      throw new AppError(404, "Audio task not found in workspace");
    this.used.set(id, { workspace, expires: Date.now() + 600000 });
    const active = this.active.get(id);
    if (active && active.workspace !== workspace)
      throw new AppError(404, "Audio task not found in workspace");
    active?.controller.abort();
  }
  async expire() {
    for (const [id, task] of this.used)
      if (task.expires <= Date.now() && !this.active.has(id))
        this.used.delete(id);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    for (const filename of await readdir(this.root))
      if (
        /^[a-f0-9-]{36}\.(wav|webm|m4a|mp3|ogg)$/.test(filename) &&
        (await stat(join(this.root, filename))).mtimeMs < Date.now() - 600000
      )
        await rm(join(this.root, filename), { force: true });
  }
  close(workspace?: WorkspaceKey) {
    for (const active of this.active.values())
      if (!workspace || active.workspace === workspace)
        active.controller.abort();
  }
  private approved(workspace: WorkspaceKey) {
    if (
      !this.config.JARVIS_VOICE ||
      !this.config.voiceWorkspaces.includes(workspace) ||
      !this.config.OPENAI_API_KEY
    )
      throw new AppError(
        403,
        "Voice processing not approved for this workspace",
      );
  }
  private claim(workspace: WorkspaceKey, id: string) {
    if (this.used.has(id) || this.active.size >= 2)
      throw new AppError(
        409,
        "Audio task is already running or capacity is full",
      );
    const controller = new AbortController();
    this.used.set(id, { workspace, expires: Date.now() + 600000 });
    this.active.set(id, { workspace, controller });
    return controller;
  }
}
