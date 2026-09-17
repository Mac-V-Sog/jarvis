# Jarvis

A single-owner TypeScript assistant: Fastify, React, SQLite, Claude Agent SDK, scoped memory and bounded mailbox connectors. The SDK owns reasoning/tool orchestration; Jarvis owns authentication, grants, history, receipts and usage reservations. The authoritative scope is [Jarvis_Coder_Handoff.md](Jarvis_Coder_Handoff.md); this is a working implementation with the remaining limitations below, not a claim that every acceptance check is complete.

## Run Locally

Use Node 22/24 LTS for a new installation. Development was also tested with Node 20.20.2 on Windows. SQLite, SDK and browser binaries must support the chosen platform.

```powershell
npm ci
npm --prefix client ci
npx playwright install chromium
npm run build
npm start
```

Open **http://127.0.0.1:3000**. One process serves the API and built UI. For development, run `npm run dev` and `npm --prefix client run dev -- --host 127.0.0.1` in separate terminals; Vite uses port 5173. If port 3000 is occupied, select another `PORT` and matching `JARVIS_ORIGIN`.

Defaults are **loopback-only mock operation**, even when a key exists. Mock replies are labelled and do not pretend to perform agent reasoning. Do not overwrite an existing private `.env` with [.env.example](.env.example); add the required settings to it. No private key belongs in the example.

Data defaults to `%LOCALAPPDATA%/Jarvis/development` or `.../live` on Windows, and `~/Jarvis/<mode>` elsewhere. Use local/block storage, not OneDrive/network storage. Changing mode changes the default data directory. Earlier scaffold data under `data/` is not migrated automatically; retain an intentional stopped-service copy before changing `JARVIS_DATABASE`.

## Owner And Provider

For native Windows use, run `npm run start:live`. It defaults to **http://127.0.0.1:3001**, separate from the development server on port 3000. Explicit `PORT` and `JARVIS_ORIGIN` settings take precedence; when only `PORT` is set, the default loopback origin uses that port. On first run it asks for an owner password in a hidden terminal prompt, then starts the authenticated application. Saved credentials are reused on subsequent starts, including after a failed launch. Wait for the printed `Jarvis live:` address before opening it. The existing protected provider/model settings are used; with only an OpenRouter key configured it selects `anthropic/claude-haiku-4.5`, the model used in the prior connectivity smoke. Startup makes no model call; submitted chat requests use the metered allowance. Use `npm run start:live -- --no-ai` for real browser/API controls without reasoning calls. Neither Docker nor WSL is required.

The manual configuration equivalent is:

1. Run `npm run setup:owner` in your own terminal. Enter the password directly into the hidden prompt. It writes a scrypt hash, session key and encryption master key without displaying them. `--rotate` replaces the password/session key while preserving the master key. Set `DOTENV_CONFIG_PATH` to an existing protected external environment file to keep long-lived secrets outside the synchronized workspace; setup and service startup both support it.
2. Set `JARVIS_MODE=live`, `JARVIS_RUNTIME=claude`, provider/model and the corresponding private key. OpenRouter uses `JARVIS_PROVIDER=openrouter`, `JARVIS_MODEL=anthropic/claude-haiku-4.5`, `OPENROUTER_API_KEY`. Direct Anthropic uses `JARVIS_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`.
3. Restart and sign in as the configured owner. Remote use requires HTTPS through a trusted loopback proxy and an exact `JARVIS_ORIGIN`. Never expose development mode publicly.
4. Review provider privacy/routing and set provider-side spending limits. A local reservation is not a hard billing guarantee.

`npm run smoke:provider -- --allow-paid` sends one synthetic SDK prompt with a USD 0.05 limit, no memories or mailbox data. Without the flag it makes no request. **Actually verified:** OpenRouter/`anthropic/claude-haiku-4.5` returned `Jarvis SDK gateway verified.` The ledger retained a 4p reservation; the provider invoice was not reconciled. This proves connectivity, not full live-agent behavior.

## Application

Personal and Lunna are data scopes for the same Jarvis personality/model, not separate assistants. The current interface keeps their conversations, memories and account grants separate as requested by the handoff. Either scope can be used alone; there is no requirement to configure both. A unified conversation with both scopes would need explicit cross-scope permissions rather than silently merging private and company data.

- Chat has workspace-specific history, streamed progress, durable idempotent turn IDs, reload/restart recovery and Stop. Reconnect fetches canonical state instead of replaying paid work. Interrupted/stopped turns cannot save late replies.
- Memory supports source inspection, revision-checked correction/forgetting, active/tentative records and generated Markdown. `remember: ...` captures immediately; the Memory editor handles explicit corrections. At the end of a useful nontrivial turn, the SDK can propose up to three source-linked tentative records. They commit only on successful completion; stopped turns cannot retain pending proposals. This reuses the main SDK call, with no per-message extraction call.
- Mailbox presents native Outlook browser access and Microsoft Graph API access. Development fixtures live under a separate Test mailbox section and are not started in live mode. A preparation-granted chat can create and select an Outlook or Graph account from an empty registry and initiate its owner handoff. Chat can configure and pause/resume the selected monitor. Browser navigation is scoped to the verified account; opening a message requires the separate may-mark-read grant.
- Activity shows persisted digests, jobs, timestamps, checkpoints and failures. Chat can inspect, create, pause, resume or cancel one-off reminders; overdue reminders are delivered individually once after restart. Notifications are in-app; a closed phone browser does not receive push alerts.
- Settings exposes runtime, budget reservations, FX assumption, processing policy, index rebuild and editable monitor intervals/hours/highlight keywords. Provider keys, processing permissions and spending limits are operator configuration, not model-editable policy.
- Voice provides bounded recording/upload, transcript review/edit, explicit use in chat, reply playback and cancellation. It stays disabled until separately approved/configured.

## Mailbox Routes

### Native Outlook Browser

In live mode, open Mailbox, enter the expected email address and choose Microsoft work/school or Outlook.com/Hotmail. Choose Bundled Chromium or Microsoft Edge (installed), then select Open desktop sign-in. Edge uses Playwright's maintained `msedge` channel and its own Jarvis profile; it is not installed automatically and device/organisation policy is not changed or bypassed. A launch failure is reported without silently switching browsers. Enter credentials and MFA directly in that dedicated browser window, never in Jarvis chat. Select Verify session & monitor after Outlook has loaded. Jarvis checks the account-control identity against the registered email and probes the visible message list. If the layout or identity cannot be verified, it reports a blocker rather than returning another account's mail.

Existing browser records have an Edit setup button. Before the first verified read, the email and account type can be corrected; changing either clears only that connection's saved login profile. The browser choice can also be changed later. Saving actual changes pauses polling and requires renewed verification, while preserving account-bound history/checkpoints. A verified mailbox's identity cannot be relabelled in place. Cancel leaves the saved configuration untouched. Edit/reload, scope restrictions, profile reset and channel selection are tested using controlled pages; installed Edge automation and real mailbox login on a company-managed machine remain unverified.

Saved cookies and browser storage remain in the account's persistent profile under the protected data directory. The everyday browser profile is not used. Closing and reopening the profile preserves persistent sessions, subject to Microsoft expiry and reauthentication requirements. This desktop login window appears on the service host, not on the phone; a cloud host needs a separately secured interactive-browser facility.

The owner UI offers Inbox, Search, opening a displayed message, Check, Pause/Resume and Use in chat. The SDK's `browse_mailbox` tool offers Inbox, snapshot, search, supported folder navigation, list scrolling and opening observed references. No arbitrary JavaScript, URLs, send/delete/move or settings tools are exposed. Opening messages may mark them read and requires an explicit owner grant. Both SDK hooks and handlers restrict access. Microsoft web applications need background HTTPS writes to operate, so the network layer is not claimed to make an arbitrary website formally read-only. Requests are restricted to installed Microsoft destinations; federated login outside those destinations is a blocker, not bypassed.

Monitoring reads at most 50 visible rows and remains **degraded/limited coverage**. Verification saves the initial visible-ID baseline without importing it. Later visible items are saved with account-bound hashed UI IDs; display-text fallback can change, so deduplication is explicitly uncertain. Received timestamps and unread state are unknown when the browser cannot extract them. It does not claim complete pagination, an empty inbox without an explicit empty state, or reliable full-mailbox new-arrival coverage. Prefer Graph for that recurring workload. Browser and Graph are separate route records; do not leave both monitors running for the same mailbox unless separate digests are intended. Automatic cross-route reconciliation for real Outlook UI identities is not implemented.

**Verified:** real Playwright profile/cookie reuse, account mismatch rejection, login handoff, controlled-page search and message opening, stale-reference rejection, owner UI, setup from an empty registry through durable chat tool wiring, pause and mark-read guards. Microsoft's public work-account sign-in page was also reached without credentials. **Not verified:** an authenticated real Outlook mailbox, organisation-specific login, current provider DOM/pagination, or a live SDK conversation using private email. The controlled pages are test responses, not a connected account.

### Development Tests And Microsoft API

The credential-free fixture is a real loopback HTTP service with PKCE exchange, pagination, stable message IDs, expiry/revocation/partial/rate-limit test cases and persisted arrivals. It includes an injection-test message. Tokens are ephemeral; restart asks for fixture reauthorisation. The browser uses a dedicated profile per workspace/integration, fixed read-only extraction, and blocks arbitrary hosts, writes, downloads, service workers and WebSockets. It is a fixture-specific browser connector, not an arbitrary-site web agent.

Polling defaults to every 15 minutes, 08:00-20:00 Europe/Oslo, editable in Settings. Highlighting uses explicitly labelled keyword matches, not subjective importance classification. One worker plus data-directory and database-path locks prevents overlapping instances. Seen IDs, sources, digest and checkpoint commit atomically. Partial coverage holds the final checkpoint; supported saved-page cursors resume only after their page results commit. Safe failures back off and pause after the initial attempt plus two same-route retries. A preparation-granted task can try at most two distinct already-installed fixture routes while preserving the same account and checkpoint; automatic scheduler repair and real-provider alternate routes remain unimplemented. No-change checks make zero reasoning calls. Stable fixture IDs permit deduplication across API/browser routes. A failed non-permission route upgrade retains the last tested connector; access denial still pauses access.

For Microsoft, reuse/create an approved public-client app registration with device-code flow and delegated `Mail.Read`/`User.Read`. Provide `JARVIS_GRAPH_CLIENT_ID`, `JARVIS_GRAPH_TENANT`, live authentication and `JARVIS_MASTER_KEY`. Tenant/admin restrictions may block consent. No public-client secret is required. Prepare the exact account address in Mailbox, then explicitly start Microsoft consent. The device code is owner-UI-only. MSAL refreshes an AES-GCM-encrypted, workspace-bound cache; the connector verifies identity, immutable IDs and continuation destinations and never writes mail. A lost delta token requires an explicit rescan through the authorisation API.

Graph activation probes at most five recent message headers without importing them. It persists a starting timestamp and filters incremental mail from that boundary, excluding older mail even if returned by a fixture/provider. Each check is capped at 50 pages; a saved-page cursor avoids restarting the same capped batch. **Not live-verified:** Microsoft login/consent/refresh, filtered delta behavior/coverage and migration. Injected HTTP tests do not prove these. No Gmail adapter or arbitrary-site browser access is implemented; native browser support targets Outlook.

## Memory Design

SQLite is authoritative. [PERSONALITY.md](PERSONALITY.md) and [PROCEDURES.md](PROCEDURES.md) are authored instructions. Generated profile/people/project/integration views live under the protected data directory, not alongside independently editable facts.

Exact/FTS5 recall works immediately. Hosted embeddings require `JARVIS_EMBEDDINGS=true`, `OPENAI_API_KEY` and explicitly approved `JARVIS_EMBEDDING_WORKSPACES`. Only approved scoped cards/queries leave the service. Model, dimensions and memory revision are recorded. Maintenance indexes at most 50 cards and refreshes one subject summary per pass; summaries are deterministic source-card consolidation, not claimed LLM synthesis. Duplicate and possible numeric/negation conflicts are reported for matching subjects/event dates. The conservative changed-batch check preserves both records, can miss linguistic conflicts and is not automatic contradiction resolution.

Hybrid recall considers at most 2,000 scoped active current-version vectors. Cosine candidates over 0.35 and FTS candidates merge via reciprocal rank fusion (`1/(60+rank)`), with exact-match boosts and ID deduplication. Provider/index/budget failures report keyword fallback. Up to 12 source-linked cards fit a conservative 4,000-UTF-8-byte ceiling, which upper-bounds tokens but is not a tokenizer or the handoff's 1,500-token optimiser. Synthetic vector tests prove the mechanism, not real semantic superiority.

Corrections immediately invalidate summaries/indexes and abort old-context turns. Each SDK request deliberately starts fresh from bounded canonical history; persistent SDK transcript resumption is disabled to avoid retaining forgotten context. This trades off the handoff's SDK session-resumption behavior.

Forget removes correction chains, dependent summaries/indexes, source-linked receipts/digests and affected conversations/cards, including references returned through MCP tools. Preparation drafts are separately managed artifacts and are not deleted by an unrelated memory forget operation. Captures and active audio are invalidated; hashed source IDs suppress reimport. **No forensic-erasure claim:** provider retention, SQLite free pages/WAL remnants and older encrypted backups need separate retention handling. Backup compacts the stopped database, but restore still requires reconciling later forgetting requests before polling resumes.

## Execution And Budget

SDK built-in tools, inherited settings/plugins and unrelated host secrets are disabled. PreToolUse and handler checks enforce task scope. Narrow MCP tools provide recall, tentative capture and the selected mailbox. The separate preparation checkbox works before account consent and permits bounded official-document research, versioned drafts and fixture tests, not mailbox reads or wider permissions. Research is limited to two credential-free requests per turn to fixed Microsoft documentation URLs, with response/time limits and parsed main content treated as untrusted evidence.

Preparation endpoints under `/api/integrations/:id/preparation` save drafts and application-owned tests. A preparation-granted chat can also fetch fixed official Microsoft documentation and create a local `needs_user` monitor. An existing approved `JARVIS_RUNNER_IMAGE` must be pinned by digest. Docker runs with no network/credentials, read-only mounts/root, non-root UID, dropped capabilities and CPU/memory/PID/time limits. No image is pulled. **Docker is unavailable here:** runner argument tests pass, actual container execution is unverified. Passing cannot promote generated code into credentialed execution; installed narrow connectors remain the execution route. Autonomous dependency installation, account registration and generated-version promotion are not implemented.

The GBP 30 planning envelope reserves GBP 8 hosting/backups, GBP 19 metered and GBP 3 contingency, not a vendor quote. Optional work pauses at 80% of the metered allowance. Defaults assume GBP 0.80/USD and configured embedding prices. Unknown gateway/speech costs retain reservations; direct SDK and embedding estimates can settle. Automated invoice reconciliation is not implemented.

## Voice

Set `JARVIS_VOICE=true`, `JARVIS_VOICE_WORKSPACES=personal`, an approved `OPENAI_API_KEY` and supported model/voice IDs. The OpenRouter reasoning key is not an OpenAI speech key. Built-in `onyx` is an audition candidate, not a verified British-voice match.

Recordings stop just before 60 seconds to allow container finalisation, with a 10 MiB cap; the server independently enforces at most 60 seconds using ffprobe. Upload files are removed after processing and abandoned audio expires within ten minutes. Cancellation silences local playback and discards late responses; possible charges remain reserved and paid request IDs prevent replay after restart. **Verified:** generated-WAV limits/cleanup and Chromium synthetic-microphone WebM recording, server inspection, transcript review, late-response cancellation and actual WAV playback stopping, all using injected speech responses. **Unverified:** live STT/TTS quality, real microphone and physical-phone HTTPS permissions. Locked-screen listening is not supplied.

## Verification And Operations

```powershell
npm run build
npm run lint
npm test
npm audit
npm --prefix client audit
```

Build before tests: the browser UI test serves the built client. Tests use temporary databases, profiles and provider fixtures; paid smoke is separate. Chromium is required. The UI test covers chat/reload, workspace switching, correction, browser fixture monitoring, digest/capture, reminders, monitor settings, voice fixtures and 320/390px layouts. Screenshots go to ignored `artifacts/`. Browser emulation is not a physical-phone check. Run `npm run setup:owner -- --help` and `npm run backup -- --help` for non-mutating operator-command guidance.

See [OPERATIONS.md](OPERATIONS.md) for Linux TLS/restart, encrypted backup, restore/deletion review and desktop-cloud cutover. Nothing has been purchased, publicly deployed or connected to a real mailbox.

Next acceptance work: bounded live Microsoft setup, actual isolated-runner execution, physical-phone voice over HTTPS and a Restic restore drill. Broader route discovery/alternate repair, arbitrary-site browser login, exact token-budget optimisation, SDK transcript resumption and automatic generated-version promotion remain limited or intentionally disabled as described above. No claim of semantic-retrieval quality or autonomous live setup is based solely on fixtures.