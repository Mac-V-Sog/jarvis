import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { ManagedBrowser, ManagedBrowserProfiles } from "./browser.js";
import { MailboxFixture } from "./mailbox.js";
import type { BrowserContext } from "playwright";
import { OutlookBrowser, permitsOutlookRequest } from "./outlook-browser.js";
import type { Integration } from "./types.js";
import { outlookTestLauncher } from "./test-fixtures.js";

it("reuses an Outlook profile, binds the account and gates message opening", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-outlook-"));
  const account: Integration = {
    id: randomUUID(), workspaceId: "personal", accountLabel: "owner@example.test",
    accountId: "owner@example.test", provider: "outlook-browser", route: "browser",
    purpose: "Mailbox monitoring", status: "needs_user", documentationUrl: null,
    grantedOperations: ["read", "navigate"], schedule: "test", checkpoint: null,
    lastSuccessfulTest: null, lastError: null, coverage: "unverified",
    allowedDestinations: ["https://outlook.office.com"],
  };
  const launched: string[] = [];
  let context: BrowserContext;
  const launch = vi.fn(outlookTestLauncher(async (path, created) => {
    launched.push(path);
    context = created;
    if (launched.length === 2)
      expect((await context.cookies()).some((cookie) => cookie.name === "saved_session")).toBe(true);
  }));
  const profiles = new ManagedBrowserProfiles(directory);
  const browser = new OutlookBrowser(profiles, async () => {}, launch);
  try {
    expect(permitsOutlookRequest("https://outlook.office.com.evil.test/mail/")).toBe(false);
    expect(permitsOutlookRequest("http://outlook.office.com/mail/")).toBe(false);
    expect(permitsOutlookRequest("https://login.microsoftonline.com/common")).toBe(true);
    await browser.beginLogin(account);
    await expect(browser.browse(account, AbortSignal.timeout(10000), "snapshot")).rejects.toThrow("Finish owner login");
    const sample = await browser.verify(account, AbortSignal.timeout(10000));
    expect(sample.items).toHaveLength(1);
    await expect(browser.browse(account, AbortSignal.timeout(10000), "open", sample.items[0].id)).rejects.toThrow("explicit task grant");
    const opened = await browser.browse(account, AbortSignal.timeout(10000), "open", sample.items[0].id, true);
    expect(opened).toMatchObject({ text: expect.stringContaining("Observed full message body") });
    await context!.pages()[0].locator('[role="option"]').evaluate((element) => element.setAttribute("data-item-id", "replacement"));
    await expect(browser.browse(account, AbortSignal.timeout(10000), "open", sample.items[0].id, true)).rejects.toThrow("Message list changed");
    await expect(browser.verify({ ...account, accountLabel: "other@example.test" }, AbortSignal.timeout(20000))).rejects.toThrow("account not verified");
    expect(sample.items[0].receivedAt).toBeNull();
    expect(sample.items[0].unread).toBeNull();
    await browser.close();
    await browser.verify(account, AbortSignal.timeout(10000));
    expect(launched).toHaveLength(2);
    expect(launched[0]).toBe(launched[1]);
    const poll = await browser.connector(account).poll(JSON.stringify([sample.items[0].id]), AbortSignal.timeout(10000));
    expect(poll.items).toHaveLength(0);
    expect(poll.complete).toBe(false);
    await expect(browser.browse(account, AbortSignal.abort(), "inbox")).rejects.toThrow();
    await browser.beginLogin({ ...account, browserChannel: "msedge" });
    expect(launch.mock.lastCall?.[1]).toMatchObject({ channel: "msedge", headless: false });
    expect(launch.mock.lastCall?.[0]).toBe(join(launched[0], "msedge"));
    const otherProfile = profiles.profilePath("lunna", account.id);
    await browser.resetProfile(account);
    expect(existsSync(launched[0])).toBe(false);
    expect(existsSync(otherProfile)).toBe(true);
  } finally {
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 40000);

it("reports a blocked selected browser without silently launching another", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-browser-denied-"));
  const launch = vi.fn(async () => { throw new Error("Browser blocked by device policy"); });
  const browser = new OutlookBrowser(new ManagedBrowserProfiles(directory), async () => {}, launch);
  try {
    await expect(browser.beginLogin({ id: randomUUID(), workspaceId: "personal", provider: "outlook-browser", allowedDestinations: ["https://outlook.office.com"], browserChannel: "msedge" } as Integration)).rejects.toThrow("Microsoft Edge could not start");
    expect(launch).toHaveBeenCalledTimes(1);
  } finally {
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("extracts the real fixture DOM in a dedicated browser and refuses foreign effects", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-browser-"));
  const fixture = await new MailboxFixture().start();
  const browser = new ManagedBrowser(new ManagedBrowserProfiles(directory));
  try {
    const id = randomUUID();
    const token = await fixture.grant("personal");
    const result = await browser
      .connector("personal", id, fixture.origin, token)
      .poll(null, AbortSignal.timeout(20000));
    expect(result.complete).toBe(true);
    expect(result.items).toHaveLength(3);
    expect(browser.screenshot(id)!.byteLength).toBeGreaterThan(5000);
    expect(
      browser.permits(
        `${fixture.origin}/inbox?workspaceId=lunna`,
        "GET",
        fixture.origin,
        "personal",
      ),
    ).toBe(false);
    expect(
      browser.permits(
        `${fixture.origin}/inbox?workspaceId=personal`,
        "POST",
        fixture.origin,
        "personal",
      ),
    ).toBe(false);
    expect(
      browser.permits("https://example.com", "GET", fixture.origin, "personal"),
    ).toBe(false);
    fixture.revoke(token);
    await expect(
      browser
        .connector("personal", id, fixture.origin, token)
        .poll(null, AbortSignal.timeout(10000)),
    ).rejects.toThrow("login expired");
  } finally {
    await browser.close();
    await fixture.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 40000);
