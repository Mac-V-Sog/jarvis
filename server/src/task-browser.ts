import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";
import { AppError } from "./errors.js";
import type { WorkspaceKey } from "./types.js";

export const allowedBrowserToolNames = [
  "browser_navigate",
  "browser_navigate_back",
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_press_key",
  "browser_fill_form",
  "browser_select_option",
  "browser_hover",
  "browser_wait_for",
  "browser_tabs",
  "browser_take_screenshot",
] as const;

export type AllowedBrowserToolName = (typeof allowedBrowserToolNames)[number];

export const deniedBrowserToolNames = [
  "browser_evaluate",
  "browser_run_code_unsafe",
  "browser_file_upload",
  "browser_drop",
  "browser_network_requests",
  "browser_network_request",
  "browser_webmcp_list",
  "browser_webmcp_call",
  "browser_drag",
  "browser_resize",
  "browser_close",
] as const;

export interface TaskBrowserSessionConfig {
  workspaceId: WorkspaceKey;
  sessionId: string;
  channel?: "chromium" | "msedge";
  headless?: boolean;
  allowedOrigins?: string[];
  blockedOrigins?: string[];
  outputDir?: string;
}

export function validateBrowserNavigation(
  rawUrl: string,
  allowedOrigins?: string[],
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError(400, "Invalid browser destination URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new AppError(
      403,
      `Navigation to protocol '${parsed.protocol}' is denied`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new AppError(403, "Credentials in URLs are not permitted");
  }
  if (
    parsed.hostname === "169.254.169.254" ||
    parsed.hostname === "metadata.google.internal"
  ) {
    throw new AppError(403, "Cloud metadata services are blocked");
  }
  if (allowedOrigins && allowedOrigins.length > 0) {
    const matched = allowedOrigins.some((originPattern) => {
      try {
        const patternUrl = new URL(originPattern);
        return (
          parsed.protocol === patternUrl.protocol &&
          parsed.hostname === patternUrl.hostname &&
          (patternUrl.port === "" || parsed.port === patternUrl.port)
        );
      } catch {
        return false;
      }
    });
    if (!matched) {
      throw new AppError(
        403,
        `Navigation to origin '${parsed.origin}' is not in approved sources`,
      );
    }
  }
  return parsed;
}

export class TaskBrowserProfiles {
  constructor(
    private readonly root = join(process.cwd(), "data", "task-browser-profiles"),
  ) {}

  profilePath(workspaceId: WorkspaceKey, sessionId: string) {
    const path = join(this.root, workspaceId, sessionId);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
  }

  resetProfile(workspaceId: WorkspaceKey, sessionId: string) {
    const path = join(this.root, workspaceId, sessionId);
    rmSync(path, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  }
}

export class TaskBrowserLeases {
  private readonly active = new Map<
    string,
    { heldAt: number; purpose: string }
  >();

  private key(workspaceId: WorkspaceKey, sessionId: string) {
    return `${workspaceId}:${sessionId}`;
  }

  acquire(workspaceId: WorkspaceKey, sessionId: string, purpose: string) {
    const k = this.key(workspaceId, sessionId);
    if (this.active.has(k)) {
      throw new AppError(
        409,
        `Browser session '${sessionId}' is in use (${this.active.get(k)!.purpose})`,
      );
    }
    this.active.set(k, { heldAt: Date.now(), purpose });
  }

  release(workspaceId: WorkspaceKey, sessionId: string) {
    this.active.delete(this.key(workspaceId, sessionId));
  }

  isLocked(workspaceId: WorkspaceKey, sessionId: string) {
    return this.active.has(this.key(workspaceId, sessionId));
  }
}

export class TaskBrowser {
  private readonly profiles: TaskBrowserProfiles;
  private readonly leases: TaskBrowserLeases;
  private activeLoginContext?: {
    context: BrowserContext;
    page: Page;
    workspaceId: WorkspaceKey;
    sessionId: string;
  };

  constructor(
    dataDir: string = process.cwd(),
    profiles?: TaskBrowserProfiles,
    leases?: TaskBrowserLeases,
  ) {
    this.profiles =
      profiles ??
      new TaskBrowserProfiles(join(dataDir, "task-browser-profiles"));
    this.leases = leases ?? new TaskBrowserLeases();
  }

  getProfiles(): TaskBrowserProfiles {
    return this.profiles;
  }

  getLeases(): TaskBrowserLeases {
    return this.leases;
  }

  buildMcpConfig(config: TaskBrowserSessionConfig): {
    command: string;
    args: string[];
  } {
    const profileDir = this.profiles.profilePath(
      config.workspaceId,
      config.sessionId,
    );
    const cliPath = join(
      process.cwd(),
      "node_modules",
      "@playwright",
      "mcp",
      "cli.js",
    );
    const channel = config.channel ?? "chromium";
    const args: string[] = [
      cliPath,
      ...(config.headless !== false ? ["--headless"] : []),
      `--user-data-dir=${profileDir}`,
      "--block-service-workers",
    ];

    if (channel === "msedge") {
      args.push("--browser=msedge");
    } else {
      args.push(`--executable-path=${chromium.executablePath()}`);
    }

    if (config.outputDir) {
      args.push(`--output-dir=${config.outputDir}`);
    }
    if (config.allowedOrigins && config.allowedOrigins.length > 0) {
      args.push(`--allowed-origins=${config.allowedOrigins.join(";")}`);
    }
    if (config.blockedOrigins && config.blockedOrigins.length > 0) {
      args.push(`--blocked-origins=${config.blockedOrigins.join(";")}`);
    }

    return {
      command: process.execPath,
      args,
    };
  }

  toolGuard(
    allowedOrigins?: string[],
    signal?: AbortSignal,
  ): (name: string, input: unknown) => boolean {
    return (name: string, input: unknown) => {
      if (signal?.aborted) return false;
      const prefix = "mcp__playwright__";
      if (!name.startsWith(prefix)) return false;
      const baseName = name.slice(prefix.length) as AllowedBrowserToolName;
      if (
        !allowedBrowserToolNames.includes(baseName) ||
        deniedBrowserToolNames.includes(baseName as never)
      ) {
        return false;
      }
      if (baseName === "browser_navigate") {
        const rawUrl = (input as { url?: string })?.url;
        if (!rawUrl) return false;
        try {
          validateBrowserNavigation(rawUrl, allowedOrigins);
        } catch {
          return false;
        }
      }
      return true;
    };
  }

  async beginOwnerLogin(
    workspaceId: WorkspaceKey,
    sessionId: string,
    startUrl: string,
    channel: "chromium" | "msedge" = "chromium",
  ): Promise<{ status: "needs_user"; action: string }> {
    validateBrowserNavigation(startUrl);
    this.leases.acquire(workspaceId, sessionId, "owner-login");
    try {
      const profilePath = this.profiles.profilePath(workspaceId, sessionId);
      const context = await chromium.launchPersistentContext(profilePath, {
        headless: false,
        channel: channel === "msedge" ? "msedge" : undefined,
        acceptDownloads: false,
        serviceWorkers: "block",
        viewport: { width: 1280, height: 900 },
      });
      const page = context.pages()[0] ?? (await context.newPage());
      this.activeLoginContext = { context, page, workspaceId, sessionId };
      await page.goto(startUrl, { waitUntil: "domcontentloaded" });
      return {
        status: "needs_user",
        action:
          "Complete login in the opened browser window. When finished, select Complete sign-in in Jarvis.",
      };
    } catch (error) {
      this.leases.release(workspaceId, sessionId);
      throw error;
    }
  }

  async finishOwnerLogin(workspaceId: WorkspaceKey, sessionId: string) {
    if (
      !this.activeLoginContext ||
      this.activeLoginContext.workspaceId !== workspaceId ||
      this.activeLoginContext.sessionId !== sessionId
    ) {
      this.leases.release(workspaceId, sessionId);
      return;
    }
    const { context } = this.activeLoginContext;
    this.activeLoginContext = undefined;
    try {
      await context.close();
    } finally {
      this.leases.release(workspaceId, sessionId);
    }
  }

  async close() {
    if (this.activeLoginContext) {
      const { context, workspaceId, sessionId } = this.activeLoginContext;
      this.activeLoginContext = undefined;
      try {
        await context.close();
      } finally {
        this.leases.release(workspaceId, sessionId);
      }
    }
  }
}
