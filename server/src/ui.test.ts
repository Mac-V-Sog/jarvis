import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";
import staticFiles from "@fastify/static";
import { expect, it, vi } from "vitest";
import { openDatabase } from "./database.js";
import { readConfig } from "./config.js";
import { createApp } from "./app.js";
import { MemoryService } from "./memory.js";
import { IntegrationService } from "./integrations.js";
import { JarvisRuntime } from "./runtime.js";
import { MailboxFixture } from "./mailbox.js";
import { ManagedBrowser, ManagedBrowserProfiles } from "./browser.js";
import { VoiceService } from "./voice.js";
import { UsageLedger } from "./usage.js";
import { wav, outlookTestLauncher } from "./test-fixtures.js";
import { OutlookBrowser } from "./outlook-browser.js";
import { passwordHash } from "./auth.js";
import { TaskService } from "./tasks.js";
import { TaskBrowser } from "./task-browser.js";
import { ScheduledTaskRunner } from "./task-runner.js";

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}
it("sets up a real-browser route through owner UI and scopes message opening", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-live-ui-"));
  const port = await freePort();
  const config = readConfig({ PORT: String(port), JARVIS_ORIGIN: `http://127.0.0.1:${port}`, JARVIS_DATA_DIR: directory, JARVIS_MODE: "live", JARVIS_PASSWORD_HASH: await passwordHash("test-owner-password"), JARVIS_SESSION_KEY: "ab".repeat(32) });
  const database = openDatabase(":memory:");
  const launch = vi.fn(outlookTestLauncher());
  const outlook = new OutlookBrowser(new ManagedBrowserProfiles(join(directory, "profiles")), async () => {}, launch);
  const app = await createApp({ config, database, memory: new MemoryService(database), integrations: new IntegrationService(database), runtime: new JarvisRuntime(config), outlook });
  await app.register(staticFiles, { root: join(process.cwd(), "client/dist") });
  await app.listen({ port, host: "127.0.0.1" });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  try {
    await page.goto(config.origin);
    await page.locator('input[type="password"]').fill("test-owner-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByRole("button", { name: "Mailbox", exact: true }).click();
    expect(await page.getByText("Test mailbox", { exact: true }).count()).toBe(0);
    await page.getByLabel("Email address", { exact: true }).fill("typo@example.test");
    await page.getByRole("button", { name: "Open desktop sign-in", exact: true }).click();
    await page.getByRole("button", { name: "Edit setup", exact: true }).click();
    await page.getByLabel("Email address", { exact: true }).fill("owner@example.test");
    await page.getByLabel("Account type", { exact: true }).selectOption("personal");
    await page.getByLabel("Browser", { exact: true }).selectOption("msedge");
    mkdirSync(join(process.cwd(), "artifacts"), { recursive: true });
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: join(process.cwd(), "artifacts", `outlook-setup-edit-${width}.png`), fullPage: true });
    }
    await page.getByRole("button", { name: "Save setup", exact: true }).click();
    await page.getByText("Microsoft Edge (installed)", { exact: true }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Mailbox", exact: true }).click();
    await page.getByRole("button", { name: "Edit setup", exact: true }).click();
    expect(await page.getByLabel("Email address", { exact: true }).inputValue()).toBe("owner@example.test");
    expect(await page.getByLabel("Account type", { exact: true }).inputValue()).toBe("personal");
    expect(await page.getByLabel("Browser", { exact: true }).inputValue()).toBe("msedge");
    await page.getByLabel("Email address", { exact: true }).fill("discard@example.test");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Edit setup", exact: true }).click();
    expect(await page.getByLabel("Email address", { exact: true }).inputValue()).toBe("owner@example.test");
    await page.getByLabel("Account type", { exact: true }).selectOption("work");
    await page.getByRole("button", { name: "Save setup", exact: true }).click();
    await page.getByRole("button", { name: "Open desktop sign-in", exact: true }).click();
    expect(launch.mock.lastCall?.[1]).toMatchObject({ channel: "msedge" });
    await page.getByRole("button", { name: "Verify session & monitor", exact: true }).click();
    await page.getByText("degraded", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Edit setup", exact: true }).click();
    expect(await page.getByLabel("Email address", { exact: true }).isDisabled()).toBe(true);
    expect(await page.getByLabel("Account type", { exact: true }).isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Inbox", exact: true }).click();
    await page.getByRole("heading", { name: "Subject", exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Open message", exact: true }).isDisabled()).toBe(true);
    await page.getByLabel("Allow opening messages, which may mark them read", { exact: true }).check();
    await page.getByRole("button", { name: "Open message", exact: true }).click();
    await page.getByText(/Observed full message body/).waitFor();
    await page.getByLabel("Search mailbox", { exact: true }).fill("Subject");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("heading", { name: "Subject", exact: true }).waitFor();
    const artifacts = join(process.cwd(), "artifacts");
    mkdirSync(artifacts, { recursive: true });
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: join(artifacts, `outlook-ui-${width}.png`), fullPage: true });
    }
    await page.getByRole("button", { name: "Use in chat", exact: true }).click();
    expect(await page.getByRole("combobox", { name: "Mailbox grant", exact: true }).inputValue()).not.toBe("");
    expect(await page.getByLabel("Allow opening messages, which may mark them read", { exact: true }).isChecked()).toBe(false);
    await page.getByRole("button", { name: "Mailbox", exact: true }).click();
    await page.locator(".browser-panel").getByRole("button", { name: "Pause", exact: true }).click();
    await page.getByText("paused", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Inbox", exact: true }).isDisabled()).toBe(true);
    expect(failures).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 60000);

it("manages scheduled tasks, morning briefing preset, manual run, and report inspection in the UI", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-tasks-ui-"));
  const port = await freePort();
  const config = readConfig({
    PORT: String(port),
    JARVIS_ORIGIN: `http://127.0.0.1:${port}`,
    JARVIS_DATA_DIR: directory,
    JARVIS_MODE: "live",
    JARVIS_PASSWORD_HASH: await passwordHash("test-owner-password"),
    JARVIS_SESSION_KEY: "ab".repeat(32),
  });
  const database = openDatabase(":memory:");
  const tasks = new TaskService(database);
  const taskBrowser = new TaskBrowser(directory);
  const runtime = {
    respond: async () =>
      "**Briefing Summary**\n- **Schedule:** 08:00\n- **Status:** Active",
  } as unknown as JarvisRuntime;
  const taskRunner = new ScheduledTaskRunner({
    database,
    tasks,
    taskBrowser,
    runtime,
  });
  const app = await createApp({
    config,
    database,
    memory: new MemoryService(database),
    integrations: new IntegrationService(database),
    runtime,
    tasks,
    taskBrowser,
    taskRunner,
  });
  await app.register(staticFiles, { root: join(process.cwd(), "client/dist") });
  await app.listen({ port, host: "127.0.0.1" });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  try {
    await page.goto(config.origin);
    await page.locator('input[type="password"]').fill("test-owner-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();

    // 1. Navigate to Tasks tab
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    await page.getByRole("heading", { name: "Scheduled Tasks", exact: true }).waitFor();

    // 2. Open create task modal and apply Morning Briefing preset
    await page.getByRole("button", { name: "New Task", exact: true }).click();
    await page.getByRole("button", { name: "Morning Briefing Preset", exact: true }).click();

    // Verify fields populated
    expect(await page.getByLabel("Title", { exact: true }).inputValue()).toBe("Daily Morning Briefing");
    expect(await page.getByLabel("Task Instructions", { exact: true }).inputValue()).toContain("Review approved sources");

    // 3. Save and activate
    await page.getByRole("button", { name: "Save and Activate", exact: true }).click();
    await page.getByRole("heading", { name: "Daily Morning Briefing", exact: true }).waitFor();
    await page.getByText("scheduled", { exact: true }).waitFor();

    // 4. Trigger Run Now
    await page.getByRole("button", { name: "Run Now", exact: true }).click();
    await page.waitForTimeout(1000);

    // 5. Open Reports & History
    await page.getByRole("button", { name: "Reports & History", exact: true }).click();
    await page.getByRole("heading", { name: "Execution History & Reports", exact: true }).waitFor();
    await page.getByText("Briefing Summary").waitFor();
    expect(await page.locator(".notice strong", { hasText: "Briefing Summary" }).count()).toBe(1);

    // 6. Test responsive viewports
    const artifacts = join(process.cwd(), "artifacts");
    mkdirSync(artifacts, { recursive: true });
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: join(artifacts, `tasks-ui-${width}.png`), fullPage: true });
    }

    // Close modal
    await page.locator('.modal').getByRole("button").first().click();

    // 7. Pause and Resume task
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.getByText("paused", { exact: true }).waitFor();

    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await page.getByText("scheduled", { exact: true }).waitFor();

    // 8. Test typing in the chat to interact with the assistant
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill("Can you check what scheduled tasks are active?");
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();

    // Verify user message appears in chat
    await page
      .getByText("Can you check what scheduled tasks are active?", {
        exact: true,
      })
      .waitFor();

    // Verify assistant responds in chat with rendered markdown formatting (bold and lists)
    await page
      .locator(".message.assistant strong", { hasText: "Briefing Summary" })
      .waitFor();
    expect(
      await page
        .locator(".message.assistant strong", { hasText: "Schedule:" })
        .count(),
    ).toBe(1);
    expect(
      await page.locator(".message.assistant li", { hasText: "Active" }).count(),
    ).toBe(1);
    const messageHtml = await page
      .locator(".message.assistant .markdown-body")
      .first()
      .innerHTML();
    expect(messageHtml).not.toContain("**Schedule:**");
    expect(messageHtml).toContain("<strong>Schedule:</strong>");

    expect(failures).toEqual([]);
  } finally {
    await browser.close();
    await app.close();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 60000);

it("runs chat, scoped memory and a managed-browser mailbox through the responsive UI", async () => {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-ui-"));
  const port = await freePort();
  const config = {
    ...readConfig({
      PORT: String(port),
      JARVIS_ORIGIN: `http://127.0.0.1:${port}`,
      JARVIS_DATA_DIR: directory,
    }),
    JARVIS_VOICE: true,
    voiceWorkspaces: ["personal" as const],
    OPENAI_API_KEY: "fixture-key",
  };
  const database = openDatabase(join(directory, "test.sqlite"));
  let releaseSpeech: () => void = () => {};
  let speechCalls = 0;
  const voice = new VoiceService(
    config,
    new UsageLedger(database, 100, 0.8),
    async (url) => {
      if (String(url).endsWith("/transcriptions"))
        return Response.json({ text: "Fixture voice note for review" });
      speechCalls++;
      if (speechCalls === 1)
        await new Promise<void>((resolve) => {
          releaseSpeech = resolve;
        });
      return new Response(new Uint8Array(wav(5)), {
        headers: { "content-type": "audio/wav" },
      });
    },
  );
  const fixture = await new MailboxFixture(database).start();
  const managed = new ManagedBrowser(
    new ManagedBrowserProfiles(join(directory, "profiles")),
  );
  const app = await createApp({
    config,
    database,
    memory: new MemoryService(database),
    integrations: new IntegrationService(database),
    runtime: new JarvisRuntime(config),
    fixture,
    browser: managed,
    voice,
  });
  await app.register(staticFiles, { root: join(process.cwd(), "client/dist") });
  await app.listen({ port, host: "127.0.0.1" });
  const browser = await chromium.launch({
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(15000);
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await page.addInitScript(() => {
    const OriginalAudio = window.Audio;
    window.Audio = class extends OriginalAudio {
      constructor(source?: string) {
        super(source);
        (window as unknown as { lastAudio: HTMLAudioElement }).lastAudio = this;
      }
    };
  });
  try {
    await page.goto(config.origin);
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill("remember: Alex owns a 5090");
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    await page
      .getByText("Remembered in this workspace.", { exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "Record voice note", exact: true })
      .click();
    await page.getByText("1 / 60 s", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "Finish recording", exact: true })
      .click();
    await page.getByRole("button", { name: "Transcribe", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Transcript", exact: true })
      .fill("Edited fixture voice note");
    await page
      .getByRole("button", { name: "Use transcript", exact: true })
      .click();
    expect(
      await page
        .getByRole("textbox", { name: "Message", exact: true })
        .inputValue(),
    ).toBe("Edited fixture voice note");
    await page
      .getByRole("button", { name: "Speak latest reply", exact: true })
      .click();
    await page.getByText("Processing audio", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "Cancel audio", exact: true })
      .click();
    releaseSpeech();
    await page
      .getByRole("button", { name: "Speak latest reply", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        (window as unknown as { lastAudio?: HTMLAudioElement }).lastAudio
          ?.paused === false,
    );
    await page
      .getByRole("button", { name: "Cancel audio", exact: true })
      .click();
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { lastAudio: HTMLAudioElement }).lastAudio
            .paused,
      ),
    ).toBe(true);
    await page.reload();
    await page
      .getByText("Remembered in this workspace.", { exact: true })
      .waitFor();
    await page
      .getByRole("combobox", { name: "Workspace", exact: true })
      .selectOption("lunna");
    await page.getByText("Good day.", { exact: true }).waitFor();
    expect(
      await page.getByText("Alex owns a 5090", { exact: true }).count(),
    ).toBe(0);
    await page
      .getByRole("combobox", { name: "Workspace", exact: true })
      .selectOption("personal");
    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await page.getByText("Alex owns a 5090", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "Correct memory", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Record", exact: true })
      .fill("Alex owns a 4090");
    await page
      .getByRole("button", { name: "Save memory", exact: true })
      .click();
    await page.getByText("Alex owns a 4090", { exact: true }).waitFor();
    expect(
      await page.getByText("Alex owns a 5090", { exact: true }).count(),
    ).toBe(0);
    await page.getByRole("button", { name: "Mailbox", exact: true }).click();
    await page.getByText("Test mailbox", { exact: true }).click();
    await page
      .getByRole("combobox", { name: "Route", exact: true })
      .selectOption("browser");
    await page
      .getByRole("button", { name: "Prepare mailbox", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Authorise fixture & test", exact: true })
      .click();
    await page
      .getByText("Complete fixture list/preview; unread state preserved", {
        exact: true,
      })
      .waitFor();
    await page.getByRole("button", { name: "Check now", exact: true }).click();
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await page.getByText(/3 new fixture message\(s\)/).waitFor();
    await page
      .getByRole("textbox", { name: "Reminder", exact: true })
      .fill("Review fixture report");
    await page
      .getByLabel("Due (local time)", { exact: true })
      .fill("2030-01-01T12:00");
    await page
      .getByRole("button", { name: "Create reminder", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Pause reminder", exact: true })
      .click();
    await page.reload();
    await page.getByRole("button", { name: "Activity", exact: true }).click();
    await page
      .getByRole("button", { name: "Resume reminder", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Cancel reminder", exact: true })
      .click();
    await page.getByRole("cell", { name: "cancelled", exact: true }).waitFor();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page
      .getByRole("combobox", { name: "Check interval", exact: true })
      .selectOption("30");
    await page
      .getByRole("button", { name: "Save monitor settings", exact: true })
      .click();
    await page.getByRole("button", { name: "Mailbox", exact: true }).click();
    await page.getByText("Test mailbox", { exact: true }).click();
    await page
      .getByRole("button", { name: "Browser capture", exact: true })
      .click();
    const image = page.getByRole("img", {
      name: "Last managed fixture mailbox capture",
    });
    await image.waitFor();
    await image.evaluate((element) => (element as HTMLImageElement).decode());
    expect(
      await image.evaluate(
        (element) => (element as HTMLImageElement).naturalWidth,
      ),
    ).toBe(1100);
    await page
      .getByRole("button", { name: "Close inspection", exact: true })
      .click();
    const artifacts = join(process.cwd(), "artifacts");
    mkdirSync(artifacts, { recursive: true });
    await page.screenshot({
      path: join(artifacts, "desktop-mailbox.png"),
      fullPage: true,
    });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const view of [
        "Chat",
        "Memory",
        "Mailbox",
        "Activity",
        "Settings",
      ]) {
        await page.getByRole("button", { name: view, exact: true }).click();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        expect(
          await page
            .locator("button")
            .evaluateAll((buttons) =>
              buttons
                .filter((button) => button.getBoundingClientRect().width > 0)
                .every(
                  (button) => button.scrollWidth <= button.clientWidth + 2,
                ),
            ),
        ).toBe(true);
      }
    }
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    await page.screenshot({
      path: join(artifacts, "mobile-chat.png"),
      fullPage: true,
    });
    expect(failures).toEqual([]);
  } finally {
    releaseSpeech();
    await browser.close();
    await app.close();
    await fixture.close();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 120000);
