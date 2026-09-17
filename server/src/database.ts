import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDatabase(filename: string) {
  if (filename !== ":memory:")
    mkdirSync(dirname(filename), { recursive: true });
  const database = new Database(filename);
  database.pragma("journal_mode = WAL");
  database.exec(`
    CREATE TABLE IF NOT EXISTS workspace_revisions (workspace_id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, subjects TEXT NOT NULL, occurred_at TEXT, recorded_at TEXT NOT NULL, source_refs TEXT NOT NULL, evidence_class TEXT NOT NULL, status TEXT NOT NULL, supersedes_id TEXT, revision INTEGER NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(id UNINDEXED, workspace_id UNINDEXED, text, subjects);
    CREATE TABLE IF NOT EXISTS integrations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, account_label TEXT NOT NULL, purpose TEXT NOT NULL, route TEXT NOT NULL, status TEXT NOT NULL, documentation_url TEXT, granted_operations TEXT NOT NULL, schedule TEXT, checkpoint TEXT, last_successful_test TEXT, last_error TEXT, coverage TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, integration_id TEXT, status TEXT NOT NULL, next_run TEXT, last_run TEXT, deduplication_key TEXT UNIQUE, result TEXT);
    CREATE TABLE IF NOT EXISTS reminders (job_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS monitor_settings (integration_id TEXT PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS browser_settings (integration_id TEXT PRIMARY KEY, channel TEXT NOT NULL CHECK(channel IN ('chromium', 'msedge')));
    CREATE TABLE IF NOT EXISTS mailbox_boundaries (integration_id TEXT PRIMARY KEY, started_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS poll_progress (integration_id TEXT PRIMARY KEY, continuation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS seen_items (integration_id TEXT NOT NULL, external_id TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY(integration_id, external_id));
    CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, conversation_id TEXT, recorded_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS suppressed_sources (workspace_id TEXT NOT NULL, source_hash TEXT NOT NULL, PRIMARY KEY(workspace_id, source_hash));
    CREATE TABLE IF NOT EXISTS embeddings (memory_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, model TEXT NOT NULL, dimensions INTEGER NOT NULL, vector TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memory_usage (memory_id TEXT NOT NULL, conversation_id TEXT NOT NULL, PRIMARY KEY(memory_id, conversation_id));
    CREATE TABLE IF NOT EXISTS source_usage (source_id TEXT NOT NULL, conversation_id TEXT NOT NULL, PRIMARY KEY(source_id, conversation_id));
    CREATE TABLE IF NOT EXISTS usage (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, provider TEXT NOT NULL, period TEXT NOT NULL, reserved_pence INTEGER NOT NULL, actual_pence INTEGER, actual_usd REAL, fx REAL NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_sessions (id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, conversation_id TEXT NOT NULL, request_hash TEXT NOT NULL, status TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', error TEXT, created_at TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS one_running_turn ON turns(conversation_id) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS integration_config (integration_id TEXT PRIMARY KEY, provider TEXT NOT NULL, account_id TEXT NOT NULL, credential_ref TEXT, allowed_destinations TEXT NOT NULL, adapter_version TEXT NOT NULL, next_run TEXT, last_check TEXT, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS mail_receipts (integration_id TEXT NOT NULL, external_id TEXT NOT NULL, source_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(integration_id, external_id));
    CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, integration_id TEXT, text TEXT NOT NULL, source_refs TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT);
    CREATE TABLE IF NOT EXISTS fixture_messages (workspace_id TEXT NOT NULL, sequence INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(workspace_id, sequence));
    CREATE TABLE IF NOT EXISTS maintenance (workspace_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, pending_subjects TEXT NOT NULL, status TEXT NOT NULL, last_run TEXT, result TEXT);
    CREATE TABLE IF NOT EXISTS credentials (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, encrypted TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS preparations (id TEXT PRIMARY KEY, integration_id TEXT NOT NULL, workspace_id TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL, plan TEXT NOT NULL, result TEXT, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS scheduled_tasks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, title TEXT NOT NULL, instructions TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'browser_agent', status TEXT NOT NULL DEFAULT 'draft', schedule_type TEXT NOT NULL DEFAULT 'daily', schedule_time TEXT NOT NULL DEFAULT '08:00', timezone TEXT NOT NULL DEFAULT 'Europe/Oslo', model_role TEXT NOT NULL DEFAULT 'main', max_runtime_seconds INTEGER NOT NULL DEFAULT 300, max_tool_steps INTEGER NOT NULL DEFAULT 40, max_spend_usd REAL NOT NULL DEFAULT 0.25, result_policy TEXT NOT NULL DEFAULT 'all', notify_policy TEXT NOT NULL DEFAULT 'in_app', sources TEXT NOT NULL DEFAULT '[]', upstream_task_ids TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 1, active_grant_revision INTEGER, next_run TEXT, last_run TEXT, last_status TEXT, created_at TEXT NOT NULL, created_by_turn_id TEXT);
    CREATE TABLE IF NOT EXISTS task_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, workspace_id TEXT NOT NULL, scheduled_slot TEXT, trigger_type TEXT NOT NULL, status TEXT NOT NULL, grant_revision INTEGER NOT NULL, operation_id TEXT NOT NULL UNIQUE, summary TEXT, findings TEXT, observations TEXT, changed INTEGER NOT NULL DEFAULT 1, error TEXT, usage_pence INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, finished_at TEXT, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS browser_sessions (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, label TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'chromium', start_url TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'needs_user', last_login_at TEXT, created_at TEXT NOT NULL);
  `);
  const columns = database.prepare("PRAGMA table_info(messages)").all() as {
    name: string;
  }[];
  if (!columns.some((column) => column.name === "valid_context"))
    database.exec(
      "ALTER TABLE messages ADD COLUMN valid_context INTEGER NOT NULL DEFAULT 1",
    );
  return database;
}
