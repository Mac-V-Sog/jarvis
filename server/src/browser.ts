import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type BrowserContext } from "playwright";
import { z } from "zod";
import { AppError } from "./errors.js";
import {
  messageSchema,
  type MailMessage,
  type MailResult,
  type MailboxConnector,
} from "./mailbox.js";
import type { WorkspaceKey } from "./types.js";

export class ManagedBrowserProfiles {
  constructor(
    private readonly root = join(process.cwd(), "data", "browser-profiles"),
  ) {}
  profilePath(workspaceId: string, accountId: string) {
    z.enum(["personal", "lunna"]).parse(workspaceId);
    z.uuid().parse(accountId);
    const path = join(this.root, workspaceId, accountId);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    return path;
  }
}

export class ManagedBrowser {
  private context?: BrowserContext;
  private account?: string;
  private busy = false;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private readonly screenshots = new Map<string, Buffer>();
  constructor(private readonly profiles: ManagedBrowserProfiles) {}
  permits(
    url: string,
    method: string,
    origin: string,
    workspace: WorkspaceKey,
  ) {
    try {
      const destination = new URL(url);
      return (
        method === "GET" &&
        destination.origin === origin &&
        destination.pathname === "/inbox" &&
        destination.searchParams.get("workspaceId") === workspace &&
        !destination.username &&
        !destination.password
      );
    } catch {
      return false;
    }
  }
  connector(
    workspace: WorkspaceKey,
    account: string,
    origin: string,
    token: string,
  ): MailboxConnector {
    return {
      poll: (checkpoint, signal) =>
        this.inspect(workspace, account, origin, token, checkpoint, signal),
    };
  }
  screenshot(account: string) {
    return this.screenshots.get(account);
  }
  clearScreenshot(account: string) {
    this.screenshots.delete(account);
  }
  async close() {
    clearTimeout(this.idleTimer);
    const context = this.context;
    this.context = undefined;
    this.account = undefined;
    await context?.close();
  }
  private async inspect(
    workspace: WorkspaceKey,
    account: string,
    origin: string,
    token: string,
    checkpoint: string | null,
    signal: AbortSignal,
  ): Promise<MailResult> {
    if (new URL(origin).hostname !== "127.0.0.1")
      throw new AppError(
        403,
        "Only the approved local fixture connector is installed",
      );
    if (this.busy)
      throw new AppError(
        409,
        "Managed browser is in use; retry after the current task",
      );
    this.busy = true;
    clearTimeout(this.idleTimer);
    const abort = () => {
      void this.close();
    };
    try {
      signal.throwIfAborted();
      if (this.account !== account || !this.context) {
        await this.close();
        this.context = await chromium.launchPersistentContext(
          this.profiles.profilePath(workspace, account),
          {
            headless: true,
            acceptDownloads: false,
            serviceWorkers: "block",
            permissions: [],
            viewport: { width: 1100, height: 780 },
          },
        );
        this.account = account;
        await this.context.route("**/*", async (route) =>
          this.permits(
            route.request().url(),
            route.request().method(),
            origin,
            workspace,
          )
            ? route.continue()
            : route.abort("blockedbyclient"),
        );
        await this.context.routeWebSocket("**/*", (socket) => socket.close());
        this.context.on("page", (page) =>
          page.on("dialog", (dialog) => {
            void dialog.dismiss();
          }),
        );
      }
      signal.throwIfAborted();
      signal.addEventListener("abort", abort, { once: true });
      await this.context.addCookies([
        {
          name: "fixture_session",
          value: token,
          url: origin,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const page = this.context.pages()[0] ?? (await this.context.newPage());
      page.setDefaultTimeout(5000);
      let next: string | null =
        `${origin}/inbox?workspaceId=${workspace}&after=${encodeURIComponent(checkpoint ?? "0")}`;
      const items: MailMessage[] = [];
      let latest = checkpoint ?? "0";
      let complete = true;
      for (let pageNumber = 0; next && pageNumber < 50; pageNumber++) {
        signal.throwIfAborted();
        if (!this.permits(next, "GET", origin, workspace))
          throw new AppError(403, "Mailbox navigation left the granted scope");
        await page.goto(next, { waitUntil: "domcontentloaded" });
        if (await page.locator("[data-login-required]").count())
          throw new AppError(
            401,
            "Managed mailbox login expired; owner action required",
          );
        const main = page.locator("main[data-account-id]");
        if (
          (await main.getAttribute("data-account-id")) !==
          `fixture:${workspace}`
        )
          throw new AppError(403, "Browser mailbox account mismatch");
        latest = (await main.getAttribute("data-checkpoint")) ?? "";
        complete =
          complete && (await main.getAttribute("data-complete")) === "true";
        const extracted = await page
          .locator("article[data-message-id]")
          .evaluateAll((elements) =>
            elements.map((element) => ({
              id: element.getAttribute("data-message-id"),
              sequence: Number(element.getAttribute("data-sequence")),
              unread: element.getAttribute("data-unread") === "true",
              subject: element.querySelector("h2")?.textContent,
              from: element.querySelector("address")?.textContent,
              receivedAt: element
                .querySelector("time")
                ?.getAttribute("datetime"),
              preview: element.querySelector("p")?.textContent,
            })),
          );
        items.push(...z.array(messageSchema).parse(extracted));
        const link = page.locator('a[rel="next"]');
        next = (await link.count())
          ? new URL((await link.getAttribute("href"))!, origin).href
          : null;
      }
      this.screenshots.set(account, await page.screenshot({ type: "png" }));
      if (next) complete = false;
      return {
        accountId: `fixture:${workspace}`,
        items,
        checkpoint: latest,
        complete,
        coverage: complete
          ? "Complete fixture list/preview; unread state preserved"
          : "Partial browser coverage; checkpoint held",
      };
    } finally {
      signal.removeEventListener("abort", abort);
      this.busy = false;
      this.idleTimer = setTimeout(() => {
        void this.close();
      }, 60000);
      this.idleTimer.unref();
    }
  }
}
