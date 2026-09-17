# Operating Jarvis

## Single Host

Evaluate one Linux host around 2 vCPU/4 GiB RAM and local/block storage; measure Chromium RSS, check duration and provider costs. No purchase/deployment is performed automatically. Install supported Node LTS, build with the README commands, and have an operator install browser dependencies using `npx playwright install --with-deps chromium`. The service does not elevate privileges.

Use an unprivileged `jarvis` account, protected `/var/lib/jarvis`, and mode-0600 `/etc/jarvis/jarvis.env`. Keep the environment/master key, credentials and browser profiles out of diagnostics and repositories. On Windows review NTFS ACLs: POSIX mode flags alone do not establish owner-only Windows permissions. This development repository is inside OneDrive, so move long-lived configuration to a protected external environment file (dotenv supports `DOTENV_CONFIG_PATH`). Earlier synchronized credential copies may remain in OneDrive history; moving/redacting the current file does not erase them.

## TLS And Restart

[deploy/jarvis.service](deploy/jarvis.service) and [deploy/Caddyfile](deploy/Caddyfile) are uninstalled examples. Replace the domain, validate DNS/TLS and enable them as an operator. Bind Node to loopback; proxy from Caddy on the same host. Set `JARVIS_ORIGIN` to the exact HTTPS origin. Only a loopback proxy is trusted for forwarded protocol/IP; firewall direct service access. Never expose Playwright debugging, fixture ports or a login desktop publicly.

Configure owner credentials before live mode. Keep `JARVIS_RUNTIME=mock` during TLS/login checks that need no paid reasoning. Check `/health/live`, `/health/ready`, then authenticated `/api/settings`. Readiness is not evidence of a connected mailbox.

The process holds `proper-lockfile` locks on both data directory and database path. A differently configured second data directory cannot launch another scheduler against the same database. Startup failures release acquired resources. Stop gracefully with SIGTERM: interrupted turns are not replayed and unknown billing remains reserved. Fixture routes require fresh authorisation; Graph refresh remains bound to its approved account.

## Encrypted Backup

Install the maintained Restic CLI and configure an existing, approved encrypted repository using `RESTIC_REPOSITORY` and `RESTIC_PASSWORD_FILE`. Protect the password independently. Jarvis does not initialize an account or purchase storage.

1. Stop Jarvis and confirm no desktop/cloud copy is running.
2. Run `npm run backup` with the same database/data-directory configuration. It takes both service locks, compacts the existing SQLite database with VACUUM, checkpoints WAL and holds the locks throughout backup.
3. Inspect the snapshot with `restic snapshots` and `restic check` in your own terminal. Restart only after backup finishes.

Snapshots include the database and generated views, not browser profiles, SDK homes, audio or `.env`. Encrypted credential rows still need a separately protected master key. Expect browser reauthentication. Agree a retention policy before pruning snapshots; older encrypted backups may contain subsequently forgotten facts. **Restic is unavailable here, so an actual encrypted snapshot/restore is not verified.**

## Restore And Cutover

1. Stop source and destination services. Retain a rollback snapshot and protected record of later forgetting/deletion requests and provider revocations.
2. Restore to staging, not over a running database. Validate SQLite `PRAGMA integrity_check` and expected workspace/job counts.
3. Reconcile every deletion after that snapshot before normal runtime or polling. An old backup does not automatically know later deletion intent. Remove forgotten source-linked records/conversations/views through the memory service before proceeding.
4. Recover the separately protected master key only if the restored caches remain authorised; otherwise remove caches and reauthorise. Rotate owner sessions and review scopes.
5. Start the destination against the restored database to regenerate views. Verify scoped history, corrections, forgetting and one manual mailbox read, keeping the source stopped.
6. Confirm exactly one scheduler and inspect its catch-up digest/checkpoint for duplicates. Never silently bind another mailbox.
7. Roll back only after stopping the destination and reconciling its checkpoint/seen-ID/deletion changes. Never run both copies for live comparison.

## Isolated Preparation

Generated code is never executed directly on the host. Use operator-managed Docker Desktop/WSL2 Linux containers on Windows, or an established Linux runtime, and an existing local Node image pinned by sha256 digest. No image pull, network, credentials or Docker-socket mount is granted to the container.

Inspect saved fixture-test results and test harmless cancellation/resource-limit cases before relying on this installation. Passing fixture tests is not a security proof or promotion approval. Actual Docker execution could not be tested on this development machine.

## Live Checklist

- Owner login/logout, CSRF, exact origin, secure cookies and intended-device HTTPS.
- Approved provider model/privacy, provider-side spending cap and invoice reconciliation.
- Approved mailbox identity/read scope, five-header probe, timestamp boundary, filtered-delta pagination/expiry behavior, unread effects and visible freshness.
- Actual phone microphone permission, bounded recording, transcript review, playback and Stop.
- One scheduler, successful encrypted backup/staged restore/deletion review and master-key recovery.
- Degraded/needs-user state retained for incomplete or unavailable access, never falsely active.