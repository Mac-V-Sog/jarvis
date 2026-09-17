import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

const bool = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");
const environment = z.object({
  JARVIS_MODE: z.enum(["development", "live"]).default("development"),
  JARVIS_RUNTIME: z.enum(["mock", "claude"]).default("mock"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1024).max(65535).default(3000),
  JARVIS_ORIGIN: z.url().default("http://127.0.0.1:3000"),
  JARVIS_DATA_DIR: z.string().optional(),
  JARVIS_DATABASE: z.string().optional(),
  JARVIS_OWNER: z.string().min(1).default("owner"),
  JARVIS_PASSWORD_HASH: z.string().optional(),
  JARVIS_SESSION_KEY: z.string().optional(),
  JARVIS_MASTER_KEY: z.string().optional(),
  JARVIS_MODEL: z.string().optional(),
  JARVIS_ECONOMY_MODEL: z.string().optional(),
  JARVIS_BRIEFING_MODEL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  JARVIS_PROVIDER: z.enum(["anthropic", "openrouter"]).default("anthropic"),
  OPENROUTER_API_KEY: z.string().optional(),
  JARVIS_METERED_GBP: z.coerce.number().min(0).max(1000).default(19),
  JARVIS_CALL_USD: z.coerce.number().positive().max(5).default(0.25),
  JARVIS_GBP_PER_USD: z.coerce.number().positive().max(10).default(0.8),
  JARVIS_INTERACTIVE_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .max(600)
    .default(120),
  JARVIS_EMBEDDINGS: bool,
  OPENAI_API_KEY: z.string().optional(),
  JARVIS_EMBEDDING_WORKSPACES: z.string().default(""),
  JARVIS_EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  JARVIS_EMBEDDING_DIMENSIONS: z.coerce
    .number()
    .int()
    .min(2)
    .max(3072)
    .default(1536),
  JARVIS_EMBEDDING_USD_PER_MILLION: z.coerce.number().positive().default(0.02),
  JARVIS_MEMORY_HARD_TOKENS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(8000)
    .default(4000),
  JARVIS_VOICE: bool,
  JARVIS_VOICE_WORKSPACES: z.string().default(""),
  JARVIS_STT_MODEL: z.string().default("whisper-1"),
  JARVIS_TTS_MODEL: z.string().default("gpt-4o-mini-tts"),
  JARVIS_TTS_VOICE: z.string().default("onyx"),
  JARVIS_VOICE_CALL_USD: z.coerce.number().positive().max(1).default(0.1),
  JARVIS_GRAPH_CLIENT_ID: z.string().optional(),
  JARVIS_GRAPH_TENANT: z.string().default("common"),
  JARVIS_GRAPH_CLIENT_SECRET: z.string().optional(),
  JARVIS_RUNNER_IMAGE: z.string().optional(),
});

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = environment.safeParse(env);
  if (!parsed.success)
    throw new Error(
      `Invalid configuration: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
    );
  const value = parsed.data;
  const origin = new URL(value.JARVIS_ORIGIN);
  const loopback = ["localhost", "127.0.0.1", "[::1]"];
  if (
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    origin.username ||
    origin.password
  )
    throw new Error(
      "JARVIS_ORIGIN must be an origin without path or credentials",
    );
  if (
    value.JARVIS_MODE === "development" &&
    (!loopback.includes(value.HOST) ||
      !loopback.includes(origin.hostname) ||
      value.JARVIS_RUNTIME !== "mock" ||
      value.JARVIS_EMBEDDINGS ||
      value.JARVIS_VOICE)
  )
    throw new Error("Development mode is loopback-only and credential-free");
  if (!loopback.includes(origin.hostname) && origin.protocol !== "https:")
    throw new Error("Remote access requires HTTPS");
  if (
    value.JARVIS_MODE === "live" &&
    (!/^[a-f0-9]{64}$/i.test(value.JARVIS_SESSION_KEY ?? "") ||
      !/^[a-f0-9]{32}:[a-f0-9]{128}$/i.test(value.JARVIS_PASSWORD_HASH ?? ""))
  )
    throw new Error(
      "Live mode requires an owner password hash and 32-byte session key",
    );
  if (
    value.JARVIS_RUNTIME === "claude" &&
    (!(value.JARVIS_PROVIDER === "openrouter"
      ? value.OPENROUTER_API_KEY
      : value.ANTHROPIC_API_KEY) ||
      !value.JARVIS_MODEL)
  )
    throw new Error(
      "Claude runtime requires an approved provider API key and explicit model",
    );
  if (value.JARVIS_EMBEDDINGS && !value.OPENAI_API_KEY)
    throw new Error("Embeddings require an approved API key");
  if (value.JARVIS_VOICE && !value.OPENAI_API_KEY)
    throw new Error("Voice requires an approved speech API key");
  if (!/^[a-zA-Z0-9-]+$/.test(value.JARVIS_GRAPH_TENANT))
    throw new Error("Invalid Graph tenant");
  if (
    value.JARVIS_GRAPH_CLIENT_ID &&
    (value.JARVIS_MODE !== "live" ||
      !/^[a-f0-9]{64}$/i.test(value.JARVIS_MASTER_KEY ?? ""))
  )
    throw new Error(
      "Graph requires live mode and a protected 32-byte master key",
    );
  const approvedWorkspaces = z
    .array(z.enum(["personal", "lunna"]))
    .parse(value.JARVIS_EMBEDDING_WORKSPACES.split(",").filter(Boolean));
  const voiceWorkspaces = z
    .array(z.enum(["personal", "lunna"]))
    .parse(value.JARVIS_VOICE_WORKSPACES.split(",").filter(Boolean));
  const dataDir = resolve(
    value.JARVIS_DATA_DIR ??
      join(process.env.LOCALAPPDATA ?? homedir(), "Jarvis", value.JARVIS_MODE),
  );
  return {
    ...value,
    origin: origin.origin,
    dataDir,
    databasePath: resolve(
      value.JARVIS_DATABASE ?? join(dataDir, "jarvis.sqlite"),
    ),
    approvedWorkspaces,
    voiceWorkspaces,
  };
}
export function readLiveConfig(
  env: NodeJS.ProcessEnv = process.env,
  noAi = false,
) {
  const port = env.PORT ?? "3001";
  const provider = env.JARVIS_PROVIDER ??
    (env.OPENROUTER_API_KEY && !env.ANTHROPIC_API_KEY ? "openrouter" : "anthropic");
  return readConfig({
    ...env,
    PORT: port,
    JARVIS_ORIGIN: env.JARVIS_ORIGIN ?? `http://127.0.0.1:${port}`,
    JARVIS_MODE: "live",
    JARVIS_RUNTIME: noAi ? "mock" : "claude",
    JARVIS_PROVIDER: provider,
    JARVIS_MODEL: env.JARVIS_MODEL ??
      (provider === "openrouter" ? "anthropic/claude-haiku-4.5" : undefined),
    JARVIS_ECONOMY_MODEL: env.JARVIS_ECONOMY_MODEL,
    JARVIS_BRIEFING_MODEL: env.JARVIS_BRIEFING_MODEL,
  });
}

export function resolveModelRole(
  config: Config,
  role: "main" | "economy" | "briefing" = "main",
): string | undefined {
  if (role === "economy" && config.JARVIS_ECONOMY_MODEL) {
    return config.JARVIS_ECONOMY_MODEL;
  }
  if (role === "briefing" && config.JARVIS_BRIEFING_MODEL) {
    return config.JARVIS_BRIEFING_MODEL;
  }
  return config.JARVIS_MODEL;
}

export type Config = ReturnType<typeof readConfig>;
