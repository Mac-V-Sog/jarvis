import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import secureSession from "@fastify/secure-session";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { z } from "zod";
import type { Config } from "./config.js";
import { AppError } from "./errors.js";

const derive = promisify(scrypt);
declare module "@fastify/secure-session" {
  interface SessionData {
    id: string;
    csrf: string;
  }
}
export async function passwordHash(
  password: string,
  salt = randomBytes(16).toString("hex"),
) {
  const digest = (await derive(password, salt, 64)) as Buffer;
  return `${salt}:${digest.toString("hex")}`;
}
export async function registerAuth(
  app: FastifyInstance,
  config: Config,
  database: Database.Database,
) {
  const development = config.JARVIS_MODE === "development";
  await app.register(secureSession, {
    key: config.JARVIS_SESSION_KEY
      ? Buffer.from(config.JARVIS_SESSION_KEY, "hex")
      : randomBytes(32),
    cookieName: "jarvis-session",
    expiry: 86400,
    cookie: {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: config.origin.startsWith("https:"),
    },
  });
  await app.register(rateLimit, { global: false });
  const origins = new Set([
    config.origin,
    ...(development ? ["http://127.0.0.1:5173", "http://localhost:5173"] : []),
  ]);
  app.addHook("onRequest", async (request, reply) => {
    const pathname = request.url.split("?")[0];
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      throw new AppError(400, "Invalid request path");
    }
    if (
      !decoded.startsWith("/") ||
      decoded.startsWith("//") ||
      decoded.includes("\\") ||
      new URL(decoded, config.origin).pathname !== decoded ||
      (decoded.startsWith("/api/") && !pathname.startsWith("/api/"))
    )
      throw new AppError(400, "Noncanonical request path");
    const host = request.headers.host;
    if (!host || ![...origins].some((origin) => new URL(origin).host === host))
      throw new AppError(403, "Unrecognised host");
    if (
      development &&
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.ip)
    )
      throw new AppError(403, "Development access is loopback-only");
    if (
      !development &&
      config.origin.startsWith("https:") &&
      request.protocol !== "https"
    )
      throw new AppError(403, "HTTPS required");
    if (request.headers.origin && !origins.has(request.headers.origin))
      throw new AppError(403, "Cross-origin request denied");
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY");
    if (pathname.startsWith("/api/")) reply.header("Cache-Control", "no-store");
    if (!pathname.startsWith("/api/")) return;
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      if (
        !request.headers.origin ||
        !request.session.get("csrf") ||
        request.headers["x-jarvis-csrf"] !== request.session.get("csrf")
      )
        throw new AppError(403, "Invalid mutation token");
    }
    if (["/api/auth/session", "/api/auth/login"].includes(pathname)) return;
    if (development) return;
    const session = database
      .prepare(
        "SELECT owner FROM auth_sessions WHERE id = ? AND expires_at > ?",
      )
      .get(request.session.get("id") ?? "", Date.now()) as
      { owner: string } | undefined;
    if (!session || session.owner !== config.JARVIS_OWNER)
      throw new AppError(401, "Sign in required");
  });
  app.get("/api/auth/session", async (request) => {
    let csrf = request.session.get("csrf") as string | undefined;
    if (!csrf) {
      csrf = randomBytes(32).toString("hex");
      request.session.set("csrf", csrf);
    }
    const session = database
      .prepare(
        "SELECT owner FROM auth_sessions WHERE id = ? AND expires_at > ?",
      )
      .get(request.session.get("id") ?? "", Date.now()) as
      { owner: string } | undefined;
    return {
      csrf,
      authenticated: development || session?.owner === config.JARVIS_OWNER,
      mode: config.JARVIS_MODE,
      owner: development || session ? config.JARVIS_OWNER : null,
    };
  });
  app.post(
    "/api/auth/login",
    { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (request) => {
      const { owner, password } = z
        .object({
          owner: z.string().max(100),
          password: z.string().min(1).max(1024),
        })
        .parse(request.body);
      const [salt, expected] = (config.JARVIS_PASSWORD_HASH ?? "").split(":");
      const candidate = await passwordHash(password, salt || "0".repeat(32));
      const actual = Buffer.from(candidate.split(":")[1], "hex");
      const correct = Buffer.from(expected || "0".repeat(128), "hex");
      if (owner !== config.JARVIS_OWNER || !timingSafeEqual(actual, correct))
        throw new AppError(401, "Invalid owner or password");
      database
        .prepare("DELETE FROM auth_sessions WHERE expires_at <= ? OR id = ?")
        .run(Date.now(), request.session.get("id") ?? "");
      request.session.regenerate();
      const id = randomUUID();
      const csrf = randomBytes(32).toString("hex");
      database
        .prepare("INSERT INTO auth_sessions VALUES (?, ?, ?)")
        .run(id, owner, Date.now() + 86400000);
      request.session.set("id", id);
      request.session.set("csrf", csrf);
      return { authenticated: true, csrf };
    },
  );
  app.post("/api/auth/logout", async (request) => {
    database
      .prepare("DELETE FROM auth_sessions WHERE id = ?")
      .run(request.session.get("id") ?? "");
    request.session.delete();
    return { authenticated: false };
  });
}
