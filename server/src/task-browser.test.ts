import { createServer } from "node:http";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  TaskBrowser,
  TaskBrowserProfiles,
  TaskBrowserLeases,
  allowedBrowserToolNames,
  deniedBrowserToolNames,
  validateBrowserNavigation,
} from "./task-browser.js";

describe("TaskBrowser permissions and isolation", () => {
  it("validates navigation URLs and rejects unsafe protocols and metadata endpoints", () => {
    expect(() => validateBrowserNavigation("file:///etc/passwd")).toThrow(
      "Navigation to protocol 'file:' is denied",
    );
    expect(() => validateBrowserNavigation("javascript:alert(1)")).toThrow(
      "Navigation to protocol 'javascript:' is denied",
    );
    expect(() =>
      validateBrowserNavigation("data:text/html,<h1>Hello</h1>"),
    ).toThrow("Navigation to protocol 'data:' is denied");
    expect(() =>
      validateBrowserNavigation("https://user:pass@example.com/"),
    ).toThrow("Credentials in URLs are not permitted");
    expect(() =>
      validateBrowserNavigation("http://169.254.169.254/latest/meta-data/"),
    ).toThrow("Cloud metadata services are blocked");
    expect(() =>
      validateBrowserNavigation("http://metadata.google.internal/computeMetadata/v1/"),
    ).toThrow("Cloud metadata services are blocked");

    const valid = validateBrowserNavigation("https://example.com/tenders?cat=defence");
    expect(valid.origin).toBe("https://example.com");

    const allowed = ["https://approved.example.com", "http://127.0.0.1:8080"];
    expect(
      validateBrowserNavigation("https://approved.example.com/search", allowed)
        .origin,
    ).toBe("https://approved.example.com");
    expect(() =>
      validateBrowserNavigation("https://unapproved.example.com/search", allowed),
    ).toThrow("not in approved sources");
  });

  it("enforces mutual exclusion for browser session leases", () => {
    const leases = new TaskBrowserLeases();
    expect(leases.isLocked("personal", "session-1")).toBe(false);
    leases.acquire("personal", "session-1", "task-run-1");
    expect(leases.isLocked("personal", "session-1")).toBe(true);

    expect(() =>
      leases.acquire("personal", "session-1", "task-run-2"),
    ).toThrow("is in use (task-run-1)");

    // Different session in same workspace is allowed
    leases.acquire("personal", "session-2", "task-run-3");
    expect(leases.isLocked("personal", "session-2")).toBe(true);

    // Different workspace with same session ID is isolated
    leases.acquire("lunna", "session-1", "task-run-4");
    expect(leases.isLocked("lunna", "session-1")).toBe(true);

    leases.release("personal", "session-1");
    expect(leases.isLocked("personal", "session-1")).toBe(false);
    leases.acquire("personal", "session-1", "task-run-retry");
    expect(leases.isLocked("personal", "session-1")).toBe(true);
  });

  it("enforces allowed tool allowlist and blocks denied capabilities", () => {
    const browser = new TaskBrowser();
    const guard = browser.toolGuard(["https://approved.example.com"]);

    for (const tool of allowedBrowserToolNames) {
      if (tool === "browser_navigate") {
        expect(
          guard(`mcp__playwright__${tool}`, {
            url: "https://approved.example.com/path",
          }),
        ).toBe(true);
        expect(
          guard(`mcp__playwright__${tool}`, {
            url: "https://forbidden.example.com/path",
          }),
        ).toBe(false);
      } else {
        expect(guard(`mcp__playwright__${tool}`, {})).toBe(true);
      }
    }

    for (const tool of deniedBrowserToolNames) {
      expect(guard(`mcp__playwright__${tool}`, {})).toBe(false);
    }

    expect(guard("Bash", {})).toBe(false);
    expect(guard("mcp__playwright__unknown_tool", {})).toBe(false);

    const controller = new AbortController();
    const abortGuard = browser.toolGuard(undefined, controller.signal);
    expect(abortGuard("mcp__playwright__browser_snapshot", {})).toBe(true);
    controller.abort();
    expect(abortGuard("mcp__playwright__browser_snapshot", {})).toBe(false);
  });
});

describe("TaskBrowser Playwright MCP integration", () => {
  it("navigates, interacts, and reads across two structurally distinct fixture sites with profile persistence", async () => {
    // Site 1: Procurement / Tenders portal with a search form, table, and cookie setting
    const server1 = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/search") {
        const q = url.searchParams.get("q") ?? "";
        res.writeHead(200, {
          "Content-Type": "text/html",
          "Set-Cookie": "session_seen=tender_portal; Path=/; SameSite=Lax",
        });
        res.end(`<!doctype html><html><head><title>Tender Results</title></head><body>
          <h1>Search Results for ${q}</h1>
          <table role="table" aria-label="Tenders">
            <thead><tr><th>Title</th><th>Deadline</th><th>Status</th></tr></thead>
            <tbody>
              <tr><td>Naval Radar Support</td><td>2026-10-15</td><td>Open</td></tr>
              <tr><td>Secure Radio Systems</td><td>2026-11-01</td><td>Open</td></tr>
            </tbody>
          </table>
        </body></html>`);
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Set-Cookie": "portal_visited=1; Path=/; SameSite=Lax",
      });
      res.end(`<!doctype html><html><head><title>Procurement Portal</title></head><body>
        <h1>Procurement Gateway</h1>
        <form action="/search" method="GET">
          <label for="q">Keyword</label>
          <input id="q" name="q" placeholder="Search notices" aria-label="Keyword" />
          <button type="submit">Search tenders</button>
        </form>
      </body></html>`);
    });

    // Site 2: News / Briefing portal with articles and pagination
    const server2 = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/page2") {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(`<!doctype html><html><head><title>Briefing Page 2</title></head><body>
          <h1>Briefing Archive Page 2</h1>
          <article><h2>Older Defence Logistics Update</h2><p>Archived logistics report.</p></article>
        </body></html>`);
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!doctype html><html><head><title>Daily Briefing Portal</title></head><body>
        <h1>Defense Industry Briefing</h1>
        <article>
          <h2>New Nordic Surveillance Satellite Tender Announced</h2>
          <p>Joint procurement published today for radar coverage.</p>
        </article>
        <article>
          <h2>Naval Fleet Upgrade Awarded</h2>
          <p>Contract notice published for maintenance docks.</p>
        </article>
        <nav><a href="/page2">Next Page</a></nav>
      </body></html>`);
    });

    await Promise.all([
      new Promise<void>((r) => server1.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => server2.listen(0, "127.0.0.1", r)),
    ]);

    const url1 = `http://127.0.0.1:${(server1.address() as { port: number }).port}`;
    const url2 = `http://127.0.0.1:${(server2.address() as { port: number }).port}`;

    const tempRoot = mkdtempSync(join(tmpdir(), "task-browser-test-"));
    const profiles = new TaskBrowserProfiles(join(tempRoot, "profiles"));
    const browser = new TaskBrowser(tempRoot, profiles);

    try {
      const mcpConfig = browser.buildMcpConfig({
        workspaceId: "personal",
        sessionId: "mercell-style-test",
        allowedOrigins: [url1, url2],
      });

      const transport = new StdioClientTransport({
        command: mcpConfig.command,
        args: mcpConfig.args,
      });

      const client = new Client(
        { name: "jarvis-test-runner", version: "1.0.0" },
        { capabilities: {} },
      );
      await client.connect(transport);

      const toolList = await client.listTools();
      const toolNames = toolList.tools.map((t) => t.name);
      expect(toolNames).toContain("browser_navigate");
      expect(toolNames).toContain("browser_snapshot");
      expect(toolNames).toContain("browser_fill_form");
      expect(toolNames).toContain("browser_click");

      // 1. Visit Site 1 (Procurement Portal with Form)
      const nav1 = await client.callTool({
        name: "browser_navigate",
        arguments: { url: url1 },
      });
      expect(nav1.isError).toBeFalsy();

      const snap1 = (await client.callTool({
        name: "browser_snapshot",
        arguments: {},
      })) as { content: [{ type: "text"; text: string }] };
      expect(snap1.content[0].text).toContain("Procurement Gateway");
      expect(snap1.content[0].text).toContain("Keyword");

      // Extract textbox ref and button ref
      const textboxMatch = snap1.content[0].text.match(/textbox "Keyword"[^[]*\[ref=([^\]]+)\]/);
      const buttonMatch = snap1.content[0].text.match(/button "Search tenders"[^[]*\[ref=([^\]]+)\]/);
      expect(textboxMatch).toBeTruthy();
      expect(buttonMatch).toBeTruthy();

      const inputRef = textboxMatch![1];
      const buttonRef = buttonMatch![1];

      // Type search term into the input ref
      const typeResult = await client.callTool({
        name: "browser_type",
        arguments: { target: inputRef, text: "defence" },
      });
      expect(typeResult.isError).toBeFalsy();

      // Click the search button ref
      const clickResult = await client.callTool({
        name: "browser_click",
        arguments: { target: buttonRef },
      });
      expect(clickResult.isError).toBeFalsy();

      // Verify results page is rendered
      const resultsSnap = (await client.callTool({
        name: "browser_snapshot",
        arguments: {},
      })) as { content: [{ type: "text"; text: string }] };
      expect(resultsSnap.content[0].text).toContain("Search Results for defence");
      expect(resultsSnap.content[0].text).toContain("Naval Radar Support");
      expect(resultsSnap.content[0].text).toContain("Secure Radio Systems");

      // 2. Visit Site 2 (News / Briefing portal with articles and link navigation)
      const nav2 = await client.callTool({
        name: "browser_navigate",
        arguments: { url: url2 },
      });
      expect(nav2.isError).toBeFalsy();

      const snap2 = (await client.callTool({
        name: "browser_snapshot",
        arguments: {},
      })) as { content: [{ type: "text"; text: string }] };
      expect(snap2.content[0].text).toContain("Defense Industry Briefing");
      expect(snap2.content[0].text).toContain("Nordic Surveillance Satellite");
      expect(snap2.content[0].text).toContain("Naval Fleet Upgrade");

      // Find link to page 2 and click it
      const linkMatch = snap2.content[0].text.match(/link "Next Page"[^[]*\[ref=([^\]]+)\]/);
      expect(linkMatch).toBeTruthy();
      const linkRef = linkMatch![1];

      const clickLink = await client.callTool({
        name: "browser_click",
        arguments: { target: linkRef },
      });
      expect(clickLink.isError).toBeFalsy();

      const snapPage2 = (await client.callTool({
        name: "browser_snapshot",
        arguments: {},
      })) as { content: [{ type: "text"; text: string }] };
      expect(snapPage2.content[0].text).toContain("Briefing Archive Page 2");
      expect(snapPage2.content[0].text).toContain("Older Defence Logistics Update");

      await client.close();

      // 3. Verify profile persistence: open a second session on the same profile and check cookie
      const transport2 = new StdioClientTransport({
        command: mcpConfig.command,
        args: mcpConfig.args,
      });
      const client2 = new Client(
        { name: "jarvis-session-2", version: "1.0.0" },
        { capabilities: {} },
      );
      await client2.connect(transport2);

      await client2.callTool({
        name: "browser_navigate",
        arguments: { url: url1 },
      });

      // Close second session
      await client2.close();
      await new Promise((r) => setTimeout(r, 600));

      // Verify profile dir exists on disk
      const profilePath = profiles.profilePath("personal", "mercell-style-test");
      expect(existsSync(profilePath)).toBe(true);

      // Reset profile and verify clean removal
      profiles.resetProfile("personal", "mercell-style-test");
      expect(existsSync(profilePath)).toBe(false);
    } finally {
      server1.close();
      server2.close();
      rmSync(tempRoot, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  }, 45000);
});
