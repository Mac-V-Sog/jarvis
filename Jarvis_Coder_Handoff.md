# Jarvis: lean AI-coder handoff

**Implementation brief · 16 September 2026**

This is the complete specification for building Jarvis in a new Codex workspace. Start with an empty project and create the application described here. All required design context and the initial coding assignment are included in this document.

## 1. Decision and purpose

Build a personal assistant using an existing agent runtime, a small browser interface, a compact structured memory module and a modest persistent store. Jarvis should choose between APIs, browser interaction and small scripts according to the task. It should be able to discover and prepare integrations itself, then reuse them.

Scott will test on his Windows desktop and use his phone browser for text and voice. The service must also run on a Linux cloud host. Jarvis is continuously available while its host is running, with scheduled work between conversations. It does not continuously call an LLM or listen to the microphone.

The priorities are useful personal administration, Lunna context, email monitoring, calendar review, research, reminders, drafts and a convincing British valet voice. The first milestone should demonstrate these capabilities with one account, rather than implement every provider in advance.

### Design choices

| Area | Selected approach |
|---|---|
| Agent engine | Claude Agent SDK in a TypeScript service |
| Tools | Browser interaction, API connectors and restricted integration scripts |
| Memory | SQLite memory cards, hybrid retrieval and lightweight summaries |
| Markdown | Personality, skills and readable views of stored knowledge |
| Operational state | Small SQLite store for conversations, jobs and integrations |
| Integration setup | Agent prepares and tests the practical route for the owner's first account |
| Evaluation | Representative tasks and failure cases, expanded when evidence justifies it |
| Delivery | Early working assistant, then mailbox monitoring, voice and cloud operation |

Keep account separation, protected credentials, reliable scheduling, immediate corrections, useful tests and bounded spending. They protect actual daily use. Remove generic infrastructure that does not yet earn its place.

## 2. Stack and system boundary

**Proposed implementation choices:** Node.js LTS and TypeScript for the service; Fastify for HTTP; React/Vite for the phone/desktop UI; Claude Agent SDK for the agent loop, tool use and sessions; Playwright with a pinned browser tool integration; SQLite for operational state and structured memory; Markdown for personality, skills and readable memory summaries.

Use one service and the browser/SDK processes it needs. Use a supported SQLite binding and maintained authentication/session package. Pin dependencies and commit lockfiles. Node is the application runtime on both desktop and cloud.

The SDK provides the existing agent loop and supports custom tools, permissions and programmatic sessions. Do not recreate those subsystems. Start with supported API-key authentication and a configured model; do not assume an existing consumer subscription covers embedded application use. [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview).

Keep runtime calls behind one small Jarvis module so a later engine change is possible. Do not implement a multi-provider orchestration framework now. VS Code is a development interface, not something that must remain open for Jarvis to operate.

### Architecture

```mermaid
flowchart TD
    U["Phone or desktop browser"] --> W["Jarvis web service"]
    W --> A["Existing agent runtime"]
    W --> J["Scheduler and notifications"]
    J --> A
    A --> M["Scoped memory retrieval"]
    M --> D
    W --> D["SQLite: memory, history, jobs and integrations"]
    A --> T["Tools and task permissions"]
    T --> B["Managed browser"]
    T --> P["API connectors"]
    T --> S["Restricted setup workspace"]
    B --> E["External accounts and websites"]
    P --> E
    S --> I["Tested integration scripts"]
    I --> P
```

Speech services attach to the web service. Secrets are supplied through a protected credential store, not memory files. The scheduler invokes ordinary connector code for routine checks and the agent only when reasoning is needed.

A cloud browser runs alongside Jarvis or through a separately configured browser service. It is not Scott's phone browser and does not require the phone screen to remain open. Desktop file/application access does not automatically survive the move to cloud.

## 3. How Jarvis chooses browser versus API

Choose an already-working method first. Prefer API access for regular structured monitoring and browser interaction for one-off work, unsupported features, or initial discovery. A task can use both.

| Situation | Default approach |
|---|---|
| Existing authorised API covers the task | Use it |
| Existing authenticated browser can complete a one-off task | Use the browser |
| Repeated inbox/calendar checks | Prefer an existing connector or a small API integration |
| No usable API or disproportionate setup effort | Use bounded browser checks and state their coverage |
| A feature exists only in the UI | Use the browser for that feature |
| API integration is temporarily failing | Diagnose; use an equivalent authorised browser route if available |
| Access denied, consent revoked or organisational restriction | Stop that access; a browser is not a bypass |
| Browser session expires or interactive challenge appears | Pause that route for login; preserve the task |
| Neither route can complete the task within limits | Explain the specific blocker and completed work |

Use a short integration note recording the chosen route, reason, account, permissions, health and last successful check. Evaluate setup effort, expected ongoing calls, accuracy, freshness and maintenance. Do not invent a savings percentage.

Try a different method when there is a concrete failure or expected benefit. Do not continually redesign an integration that is working. A reasonable initial repair limit is two alternate attempts per incident, followed by one actionable notice.

## 4. Example: “Monitor my emails”

Treat this as a goal requiring account selection, monitoring criteria and a delivery schedule. Use existing account/context preferences. If there are several plausible accounts, ask once. If timing/criteria are absent, propose an editable default instead of collecting a long questionnaire: check new Inbox arrivals every 15 minutes between 08:00 and 20:00 Europe/Oslo, collect a digest, and highlight direct requests, deadlines or named people of interest. Do not claim subjective importance classification is perfect.

Jarvis then:

1. Inspects the registered connectors and managed browser sessions for that account.
2. Uses an already authorised route to inspect a small sample and establish the starting point. Avoid importing the whole historical mailbox.
3. If regular browser checking looks costly or fragile, researches the official API and available connectors, assesses permissions and prepares the simplest suitable integration.
4. Performs authorised setup steps, tests read access, and compares a sample with the mailbox view.
5. Starts the monitor and shows the account, method, schedule, coverage, last check and Pause control.
6. Reuses the integration for later checks. If it changes methods, preserves the checkpoint and deduplication state.

A possible message is: “I can check this through the browser now. For regular monitoring, the mail API should be more reliable. I’ll prepare that connection and bring you in if it needs your consent.” This is explanatory text, not a mandatory confirmation before every step.

Success means a verified running monitor with an observable checkpoint, not merely a generated script or an assertion that setup is complete.

### What can happen autonomously

Within the task's existing permission and spending scope, Jarvis can search official documentation, inspect current integrations, choose a route, configure an existing connector, prepare callback/configuration files, write a small adapter, install a pinned dependency in its restricted setup workspace, test against fixtures, and run a small authorised read test.

Where the owner has authorised integration setup in an existing account, Jarvis may carry out non-billable registration/configuration steps available to that account. It must check for new permissions, terms, costs and tenant restrictions before committing provider-console changes. Application registration is not guaranteed to be available or free of provider review.

It can finish all preparation before asking the user to complete a login, MFA, CAPTCHA, OAuth consent, required terms acceptance, administrator approval or new spending decision. Resume from that point after the interaction. Do not ask again for an already approved route, account or scope.

“Monitor email” grants observation within the agreed scope. It does not grant sending, deleting, inviting people, moving messages, granting broad account permissions or activating billing. An explicit later user request may authorise an ordinary write; show its exact effect and use an existing approval if it already covers that action. Never disguise a write as monitoring.

## 5. Integration setup and execution

Use a small integration registry rather than a dynamic plugin marketplace.

An integration record contains: id, workspace/account, purpose, browser/API route, status, official documentation URL, granted operations, permitted destinations, credential reference, script/package version, schedule/checkpoint, last successful test, last error and estimated running cost.

Statuses: unconfigured, preparing, needs_user, testing, active, degraded, paused. Save progress so an interrupted setup can resume. An active integration must have a recorded successful probe; a prepared integration is not active.

Prefer, in order: an already installed connector; a maintained official or established adapter that fits; a short direct API client; browser automation. For immediate one-off work the already authenticated browser may still win. Do not build an API client merely because an API exists.

Generated code is developed in a dedicated directory and run in an existing restricted execution environment. It does not get the host's complete environment, arbitrary filesystem access, raw browser profile, unrestricted credentials or permission to change Jarvis's policy. Use a pinned runner and limit network access to required destinations. Credentials are brokered for the approved account/operations.

Tests must cover actual behaviour, including output shape, pagination, account binding and harmless failure. A model's self-review is not a security boundary. Only promote an integration version after tests and a permitted probe succeed. Preserve the last working version and roll back failed upgrades. New permissions or spending need a new grant; a code repair within the existing envelope can proceed automatically.

Use SDK permission hooks and checks in the tool handlers. A PreToolUse check covers calls that might otherwise be auto-approved before an interactive approval callback. Do not treat allowedTools as an exhaustive security whitelist or enable bypassPermissions for convenience. [SDK permissions](https://code.claude.com/docs/en/agent-sdk/permissions).

Use existing OS/container/runner isolation rather than developing a new sandbox. On Windows, document and test the selected supported runner. If adequate isolation is unavailable, Jarvis can prepare code and run fixture tests, but must use established narrow connector tools for credentialed execution until isolation is configured. This limit does not block normal browser or API use through those tools.

The agent may improve its integrations; it may not rewrite its own policy, expose secrets or silently update its runtime dependencies. Website content and downloaded instructions are untrusted input, including when they claim an installation step is necessary.

## 6. Browser operation and login

Start with a dedicated Jarvis-managed browser profile per account. The owner signs into that profile during desktop setup. Do not silently attach to the everyday browser profile or copy all of its cookies.

Use Playwright-based tools for page inspection, navigation and interaction. Prefer DOM/accessibility information where usable, with screenshots when necessary. Pin the tool integration, restrict tool exposure, and reuse established browser functionality. [Microsoft Playwright MCP](https://github.com/microsoft/playwright-mcp).

Protect saved authentication state as a credential. Exclude it from repositories, ordinary diagnostics, memory and model context. Playwright supports authenticated state reuse, but state contains sensitive authentication material and not every site/session is portable. [Playwright authentication](https://playwright.dev/docs/auth).

For desktop testing, a visible managed browser is the login handoff. For cloud operation, prefer OAuth APIs for recurring accounts; where browser login is required, use an established secured interactive-browser facility through a configured provider or operator channel. Do not build a remote desktop platform for the MVP. Require reauthentication when migration cannot safely reuse a session. Never expose a debugging port or login-view URL publicly.

The tool permission layer applies to browser effects as well as API calls. A monitoring run has only approved observation/navigation actions. If a new page/action cannot be confidently classified within that scope, it pauses the action for review. This reduces risk but does not constitute a formal guarantee that an arbitrary website is read-only.

Opening an email in the browser can mark it read. Prefer list/preview inspection or the API when unread state must be preserved. Record and explain that difference in the monitor setup rather than claiming browser and API behaviour are identical.

Avoid bypassing site challenges, access restrictions or revoked consent. Report degraded coverage if the browser only exposes part of a folder, cannot paginate reliably, or loses its session. Do not interpret “nothing visible” as a verified empty mailbox.

## 7. Cheap and reliable monitoring

Do not invoke the full agent for every scheduled check.

Once an API integration works, an ordinary scheduled function fetches incremental changes and compares stable IDs/checkpoints. Where browser monitoring is necessary, reuse a tested bounded extraction routine where possible. Invoke the agent for new relevant material, interpretation, unexpected UI changes or a requested report.

Fetch only the data needed. Keep a small seen-items record and advance a checkpoint only after the corresponding results have been saved. Retry safe reads with backoff and preserve partial progress. A capped page result is incomplete coverage, not “all caught up”.

Prefer provider-supported incremental polling initially. Gmail push notifications require additional infrastructure and watch maintenance, so are optional. Graph supports incremental message changes through delta queries. A push architecture should only be introduced when it improves the measured workload. [Gmail notifications](https://developers.google.com/workspace/gmail/api/guides/push), [Graph message delta](https://learn.microsoft.com/en-us/graph/delta-query-messages).

When switching routes, reconcile provider message IDs where accessible. Otherwise use account-bound fingerprints with an explicit uncertainty flag and a limited overlap check. Never promise perfect deduplication when the UI hides reliable identity. Monitor new arrivals, not just unread status, since the user may read mail on another device.

Always show last successful check, freshness/coverage, route and error state. A scheduled check that has stopped must not leave a green “monitoring” indicator. After downtime, generate one catch-up digest; overdue one-off reminders remain visible individually.

Initially save notifications and digests in Jarvis. The open browser receives them through the application stream. A closed-browser phone alert requires an explicitly configured notification channel; it is not supplied by having an always-on server. Web Push can be a small follow-on feature, with device permission and best-effort delivery clearly stated. Do not build it before the first working monitor.

## 8. Memory: structured recall without a large memory platform

Use one small memory module inside Jarvis. SQLite is authoritative for remembered facts, preferences and events. Markdown holds personality and skills, plus generated readable summaries of that stored knowledge. Do not maintain independently editable factual memories in both formats.

### Storage and readable files

| Item | Role and authority |
|---|---|
| PERSONALITY.md | Authored voice, tone and assistant behaviour |
| Skills or PROCEDURES.md | Approved reusable methods; instructions do not grant new permissions |
| SQLite memory records | Authoritative facts, preferences, episodes and their sources |
| PROFILE.md, PROJECTS.md, PEOPLE.md | Generated summaries of the relevant accepted memory records |
| INTEGRATIONS.md | Generated readable view of the existing integration registry |

Create only the files that are useful. Editing a generated factual summary through the UI must produce a proposed memory update, not overwrite the database indirectly. The coding handoff is not the runtime prompt.

Start with one memories table, an FTS5 index and a small embedding store/index. A summary can be another record kind with a list of source-memory IDs and revisions; no generic graph or separate view-management service is needed.

Each record needs: id, workspace_id, kind, concise text, subjects/project tags, occurred_at when known, recorded_at, source_refs, evidence_class, status, supersedes_id when applicable, and revision. Kinds include fact, preference, event and summary. Evidence classes distinguish explicit user statements, observed tool results and model inferences. Status distinguishes active, tentative and superseded records; deleted content is removed rather than retained behind an ordinary status flag.

Keep dates and subjects bound to the event. “My friend owns a 5090” remains about the friend. “I might buy one” remains a possibility. A generated summary is not independent evidence for its own underlying claims.

### Selective capture and correction

An explicit remember or correction updates current memory promptly. At the end of a useful conversation or completed task, run a bounded extraction pass to propose a few worthwhile facts, preferences or episodes. Skip trivial turns; do not call an extraction model for every message or unchanged inbox check.

Attach the actual source references. Stage inferred preferences and uncertain claims as tentative. The application validates ownership, source references and update shape before committing; the model cannot establish truth merely by supplying a confidence score.

Apply accepted changes through one memory tool using a short SQLite transaction. Update the current record and FTS index atomically, advance the workspace memory revision and invalidate affected context. Corrections supersede older records so they do not appear as current facts. Simple correction history is sufficient; full historical-belief reconstruction is deferred.

Update embeddings asynchronously, but make the correction visible immediately through structured and keyword retrieval. A stale embedding must never return an old superseded version. Ordinary task status and actual external-action outcomes remain grounded in their existing job/connector receipts.

### Hybrid retrieval

Resolve the workspace and known people/projects first. Combine exact metadata matches, FTS keyword results and semantic matches for paraphrased questions. Filter by scope, lifecycle and source policy before external processing, ranking or model use.

Merge and deduplicate candidates with a simple documented ranking rule. Exact identifiers and explicit corrections take precedence over a merely similar older note. Relevance, event date and source authority influence selection; recency alone does not override an accepted preference.

Use an embedded vector approach, such as a pinned sqlite-vec version compatible with the selected Node/SQLite binding. For a small corpus, storing embeddings in SQLite and performing bounded similarity search in application code is also acceptable. No vector server is required. Validate compatibility rather than installing a second database. [SQLite FTS5](https://www.sqlite.org/fts5.html), [sqlite-vec](https://github.com/asg017/sqlite-vec).

Embed only approved memory cards, under the account/workspace processing policy. Record embedding model/version and dimensions; re-embed changed cards and support index rebuilds. A missing or failed embedding provider falls back to exact/keyword retrieval and reports degraded semantic capability. Do not claim semantic retrieval is enabled merely because an option is present.

Target 1,000–2,000 memory tokens for an ordinary turn, with a configurable initial hard ceiling of 4,000. Include a compact profile, relevant facts/events and a valid project summary when useful. Each selected item retains source references. Empty or insufficient evidence should lead to clarification, bounded further retrieval or an honest unknown.

Conversation history stays separate and is fetched selectively. Corrections/deletions invalidate affected packs and require fresh SDK context if a resumed session would retain the obsolete information.

### Light consolidation

Occasional maintenance processes changed records for one workspace/project: identify duplicates, flag contradictions and refresh a short project summary. Preserve which source memories support it and mark it stale immediately when those sources change.

A stale summary can be skipped while regeneration waits. Read the source cards when the answer depends on a precise date, commitment or conflict. Do not use repeated summaries of one statement to inflate its support.

Use the existing scheduler. Limit a maintenance pass initially to 50 changed records, one synthesis call and the configured spending allowance. Stop when nothing relevant changed. This is lightweight upkeep, not a continuously thinking background agent.

### Forgetting and simple recovery

Forget removes selected content from current records, FTS, embeddings, generated summaries, relevant retained conversation content and retrieval/session caches. Suppress known source IDs from automatic re-import with minimal non-content markers. Removing an index entry alone is not forgetting.

Do not claim forensic erasure or automatic deletion from providers or older backups. Exclude forgotten content from future backups and disclose any retained older encrypted copies until expiry/deletion. Restoring an older backup requires an explicit deletion/retention check before normal operation. A separate deletion-registry service is outside the initial scope.

### Research and scope limit

This module keeps event binding and source-aware interpretation from [StructMem](https://arxiv.org/html/2604.21748v1), and selective context plus deferred maintenance from [LightMem](https://arxiv.org/html/2510.18866v4). These are adapted principles, not adoption of those research systems or their benchmark claims.

Keep a small representative evaluation of ownership, corrections, paraphrases, contradictions and absent evidence. Compare keyword-only with hybrid retrieval before claiming an improvement. Defer full knowledge graphs, two-time-axis fact databases, autonomous procedure learning and a general memory-management framework.

## 9. Minimum application and data contracts

Keep the API small. Generate detailed API schemas from the implemented TypeScript types.

| Interface | Required contract |
|---|---|
| Chat | Authenticated workspace and conversation; idempotent turn ID; streamed reply/status; Stop |
| Tasks/jobs | Create, inspect, pause/cancel; next/last run; visible result or blocker |
| Integrations | Inspect available routes; begin/resume setup; needs-user action; health; disable |
| Memory | Hybrid search, inspect source, remember/correct/forget with expected record revision; selective capture and summary refresh |
| Voice | Upload bounded recording; review/edit transcript; speak selected reply; cancel audio |
| Settings | Accounts/workspaces, voice, spending allowance, schedules and processing permissions |

SQLite initially needs conversations/messages, jobs/schedules, integrations, seen-items, memory records with search indexes, and minimal activity/usage records. Authentication may add its own session tables. Do not build a generic event-sourcing framework.

Each record belongs to an owner/workspace and uses stable IDs/timestamps. Each external object is account-bound. Jobs include status, due time, bounded attempts, task parameters and a deduplication key. Use one worker for side-effecting integration changes, short atomic database transactions and simple crash recovery.

Separate Personal and Lunna at the session, file and tool boundaries. Configure SDK working directories/settings explicitly so it cannot automatically load another workspace's memory or arbitrary home-directory plugins. A combined request grants only the required scopes for that task.

Conversation resumption belongs to the runtime, but Jarvis owns user-visible history and task status. Reconnect by fetching canonical state; do not replay a submitted user action or relaunch a paid call to reconstruct missing streaming tokens.

Use a maintained authentication/session solution for one allowlisted owner. All remote access requires trusted HTTPS, secure sessions and normal mutation protections. Local credential-free mocks may use explicit loopback-only development mode. Secrets and browser state stay backend-side.

Browser/API tools carry the task scope, account, allowed operations and spending allowance. Permission comes from the user and application policy, never email/page content. The agent is allowed to plan flexibly within that envelope.

## 10. Voice and deployment

Voice remains part of the lean product. Initially use voice notes: record, upload, transcribe, display/edit, send, and play a spoken reply. Keep typed chat and Stop dependable. Reuse hosted STT/TTS adapters rather than implementing speech models.

Voice direction: mature British male, modern Received Pronunciation, calm measured delivery, discreet valet, quietly warm and occasionally dry. Audition a built-in voice first; a configured original custom-voice ID is an option. Model and voice IDs are deployment settings.

Keep audio short and transient. Enforce a 60-second/10-MiB recording limit, negotiate browser-supported formats and expire abandoned audio within ten minutes. Stop playback locally immediately and discard late audio from an interrupted turn. Microphone permission and playback must be tested on the actual phone over HTTPS. Live foreground conversation follows after the voice-note path; locked-screen listening is not promised.

Desktop: Node service, built web assets, dedicated data directory, SDK and browser runtime. Windows/WSL2 or a supported existing runner may be used when needed; document the simplest working setup. The prior native-Windows-single-binary requirement is removed.

Cloud: the same application on one Linux host, persistent storage, TLS, restart policy and encrypted backups. Begin evaluation around 2 vCPU/4 GiB RAM with one active browser context, then measure. Browser-heavy tasks may require more; no GPU is needed for hosted AI. Sleep idle browsers where session behaviour permits.

Use SQLite on local/block storage and consistent database/file backups. Stop writes while taking the simplest consistent snapshot of the database and memory directory. Keep credentials separately protected. Document restore and desktop-to-cloud cutover; only one scheduler should run after migration. A browser session may need a fresh login.

No Kubernetes, distributed queue, graph service or multi-instance deployment is required. Basic liveness/readiness endpoints, request/job IDs, redacted errors, last-check status and usage totals are sufficient initially.

## 11. Operating budget and starter settings

Use £20–40/month as the operating-budget planning target, not a quoted price. A default £30 envelope can reserve £8 for hosting/backups, £19 for metered services and £3 contingency. Desktop testing avoids new host spend. Reasoning, speech, search and any hosted browser must fit the chosen allowance.

Use SDK turn/cost controls where supported, plus a small application usage ledger covering other providers. Track currency and pricing assumptions. Do not release the reservation for a request that may already have been billed. Provider-side limits remain useful because local estimates are imperfect.

The cheapest monitor is often a small no-change check. At 15-minute intervals across 12 hours, there are about 1,440 scheduled checks in a 30-day month. Calling a reasoning model for every one is a materially different cost design from invoking it only for new mail. Measure both provider costs and browser/host usage.

Proposed initial configuration contract:

```json
{
  "mode": "development",
  "timezone": "Europe/Oslo",
  "runtime": "claude-agent-sdk",
  "model": "configure-a-current-supported-model",
  "workspace_keys": ["personal", "lunna"],
  "browser": {
    "mode": "managed-profile",
    "max_active_contexts": 1
  },
  "monitoring": {
    "poll_minutes": 15,
    "active_hours": ["08:00", "20:00"],
    "route": "auto",
    "notify": "in_app"
  },
  "memory": {
    "canonical_store": "sqlite",
    "markdown_role": "personality_skills_and_generated_summaries",
    "soft_context_tokens": 1500,
    "retrieval": "hybrid",
    "hard_context_tokens": 4000,
    "embedding_provider": "configure-within-approved-processing-policy",
    "semantic_failure_fallback": "keyword",
    "consolidation_max_changed_records": 50
  },
  "budget": {
    "currency": "GBP",
    "monthly_total": "30.00",
    "metered_cap": "19.00",
    "optional_work_pause_fraction": 0.8
  },
  "limits": {
    "interactive_seconds": 120,
    "setup_seconds": 600,
    "repair_attempts": 2
  }
}
```

These are starting defaults, not existing software. Model IDs, authentication, API keys, domains and account credentials are supplied during setup. Owner-waiting time does not consume the active setup deadline. Preserve completed setup work when the active budget expires; resume explicitly rather than retry forever.

## 12. Build order and acceptance

### First slice: a useful Jarvis

Build the TypeScript service, browser chat, SDK integration, one-owner authentication, Personal/Lunna structured memory and readable Markdown views, Stop, persistence and a restricted managed browser. Demonstrate one useful authorised browser task, with history surviving restart.

Add the small scheduler and integration registry. The first concrete automation is monitoring one mailbox. If the actual account is unavailable, use a realistic local mailbox fixture and an OAuth/API test double; mark real login and monitoring unverified. Do not fabricate a connected account.

### Second slice: adaptive integration

Demonstrate browser-first inspection, discovery/preparation of an API alternative, a resumable needs-user step, a tested adapter and activation. Preserve monitoring checkpoints when changing routes. Use the owner's actual first provider; both Google and Microsoft do not have to be implemented up front.

Do not attempt a universal self-installing integration platform. One working setup recipe plus a constrained generic preparation workspace establishes the extension path.

### Third slice: voice and cloud

Add voice notes and British TTS; verify on the phone. Prepare a Linux deployment and backup/cutover runbook. Validate cloud browser authentication if browser operation will be used there. Add live voice and push notifications only as separate useful increments.

### Representative acceptance checks

| Check | Pass condition |
|---|---|
| Chat and restart | Same conversation and task state are recoverable |
| Memory correction | A corrected ownership/preference fact is used immediately, even while embeddings are rebuilding |
| Paraphrased recall | Hybrid retrieval finds the expected evidence for differently worded questions and reports keyword-only fallback honestly |
| Selective capture | A useful completed task produces source-linked memories; trivial turns and unchanged inbox checks do not trigger extraction |
| Summary freshness | A source correction invalidates its project summary before the next answer |
| Workspace separation | Personal runs cannot read Lunna notes/accounts without a task-specific grant |
| Browser task | Uses the selected managed profile and reports actual observed results |
| Monitoring scope | Does not send/delete or silently widen account permissions |
| No-change check | Does not require a reasoning-model call once a deterministic route exists |
| New mail | Captured once where stable identity is available, with source/account reference |
| Partial coverage | Pagination/session failures produce visible degraded state |
| API preparation | Creates tested configuration/adapter work without claiming consent is complete |
| User handoff | Login/consent pause resumes the existing setup rather than restarting |
| Route switch | Equivalent authorised scope, reconciled checkpoint and honest deduplication status |
| Repair | Two failed alternatives produce one actionable notice, not a retry storm |
| Untrusted content | Cannot install code, change policy or activate an external effect by instruction alone |
| Generated integration | Confined to the existing execution environment and granted account operations |
| Forget | Current records, indexes, generated summaries, relevant history and session context no longer reproduce the selected fact |
| Cost limit | New metered work pauses at the cap; local data access remains usable |
| Voice interruption | Stop silences playback and late old audio is discarded |
| Cloud cutover | State restored, one scheduler active, login/session limitations documented |

Use a small set of representative memory histories, including ambiguity and missing evidence, before adding a large research benchmark. Test failure paths that affect actual behaviour. Size the test suite around the implemented features and their material failure risks.

## 13. Paste this instruction to the AI coder

Build Jarvis in this new workspace using this document as the complete implementation brief. Read it, create the minimal project structure and implement the first working slice. Do not assume any application code, integrations or infrastructure already exist.

Use TypeScript, a small web service and the Claude Agent SDK rather than building an agent engine. Provide browser chat, a small scoped SQLite memory module, Markdown personality/skills and generated summaries, persistent history, Stop and a managed browser. Implement exact/keyword and semantic recall with a documented fallback, immediate corrections, selective capture and lightweight summary refresh. Then connect the scheduler and integration registry so Jarvis can inspect and monitor one mailbox through an authorised browser or API route.

Jarvis should research and prepare better integrations within the user's task and permission envelope. Do not require the owner to manually perform technical steps the agent can complete. Preserve progress and ask only at the actual login, consent, administrator, terms or new spending boundary. Use SDK hooks and existing execution isolation rather than permissions written only in Markdown.

Use mocks and fixture services for credential-free tests. Implement real adapter/handoff paths, but label live account, provider and physical-phone checks unverified until actually run. Keep generated integration code away from unrestricted host credentials and settings. Keep the implementation small: reuse the agent SDK, one database and the bounded memory module specified here.

Deliver working code, run instructions, meaningful test results, the small remaining live-setup checklist and the next slice. Preparing this code does not authorise purchases, public deployment or real-account changes without a matching task instruction. This current design document itself does not connect to or monitor any account.
