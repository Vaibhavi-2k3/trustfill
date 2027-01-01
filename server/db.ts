import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { STORAGE_DIR } from './env.js';
import { hashPassword, verifyPassword } from './security.js';

let dbInstance: DatabaseSync | null = null;

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'security_lead', 'sales_engineer', 'viewer')),
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id                    TEXT PRIMARY KEY,
  thread_id             TEXT NOT NULL,
  file_name             TEXT NOT NULL,
  sheet_name            TEXT NOT NULL,
  question_column       TEXT NOT NULL,
  columns_json          TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_signoff', 'completed', 'failed')),
  engine_mode           TEXT NOT NULL,
  total_questions       INTEGER NOT NULL,
  stats_json            TEXT NOT NULL,
  node_summaries_json   TEXT NOT NULL,
  idempotency_key       TEXT UNIQUE,
  created_by            TEXT,
  committed_to_kb_count INTEGER,
  exported_at           TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_status_created ON runs (status, created_at DESC);

CREATE TABLE IF NOT EXISTS run_rows (
  run_id                TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  row_index             INTEGER NOT NULL,
  external_id           TEXT NOT NULL,
  category              TEXT NOT NULL,
  priority              TEXT NOT NULL,
  original_question     TEXT NOT NULL,
  sub_questions_json    TEXT NOT NULL,
  original_row_json     TEXT NOT NULL,
  citations_json        TEXT NOT NULL,
  draft_answer          TEXT NOT NULL,
  confidence            INTEGER NOT NULL,
  flag                  TEXT NOT NULL CHECK (flag IN ('AUTO_READY', 'NEEDS_REVIEW', 'POLICY_STALE', 'CONFLICT', 'MISSING_INFO')),
  flag_reasons_json     TEXT NOT NULL,
  conflicts_json        TEXT NOT NULL,
  missing_topics_json   TEXT NOT NULL,
  retrieval_attempts    INTEGER NOT NULL DEFAULT 1,
  rewritten_query       TEXT,
  trace_json            TEXT NOT NULL,
  decision              TEXT NOT NULL CHECK (decision IN ('pending', 'approved', 'edited_approved', 'rejected', 'escalated')),
  final_answer          TEXT NOT NULL,
  reviewer_name         TEXT,
  reviewer_note         TEXT,
  reviewed_at           TEXT,
  PRIMARY KEY (run_id, row_index)
);

CREATE INDEX IF NOT EXISTS idx_run_rows_flag ON run_rows (run_id, flag);
CREATE INDEX IF NOT EXISTS idx_run_rows_decision ON run_rows (run_id, decision);

CREATE TABLE IF NOT EXISTS kb_documents (
  id              TEXT PRIMARY KEY,
  file_name       TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  doc_type        TEXT NOT NULL,
  version         TEXT NOT NULL,
  effective_date  TEXT NOT NULL,
  status          TEXT NOT NULL,
  supersedes      TEXT,
  owner           TEXT NOT NULL,
  chunk_count     INTEGER NOT NULL,
  size_bytes      INTEGER NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_queue (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'DLQ')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 3,
  last_error    TEXT,
  next_run_at   TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_job_queue_poll ON job_queue (status, next_run_at);

CREATE TABLE IF NOT EXISTS audit_events (
  id              TEXT PRIMARY KEY,
  event_type      TEXT NOT NULL,
  actor           TEXT NOT NULL,
  aggregate_type  TEXT NOT NULL,
  aggregate_id    TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_events (created_at DESC);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  target_url    TEXT NOT NULL,
  event_filter  TEXT NOT NULL DEFAULT '*',
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
  event_type      TEXT NOT NULL,
  signature       TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('DELIVERED', 'FAILED', 'DLQ')),
  http_status     INTEGER,
  created_at      TEXT NOT NULL
);
`;

export const DEMO_USERS = [
  { id: 'usr-sec', email: 'security@cloudvault.ai', name: 'Ananya (Security Lead)', role: 'security_lead' },
  { id: 'usr-se', email: 'saleseng@cloudvault.ai', name: 'Rohan (Sales Engineer)', role: 'sales_engineer' },
  { id: 'usr-view', email: 'viewer@cloudvault.ai', name: 'Meera (Deal Desk Viewer)', role: 'viewer' },
  { id: 'usr-admin', email: 'admin@cloudvault.ai', name: 'Platform Admin', role: 'admin' },
] as const;

export function initDb(customPath?: string): DatabaseSync {
  const target = customPath || process.env.DB_PATH || path.join(STORAGE_DIR, 'trustfill.sqlite');
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(target), { recursive: true });
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
  }
  dbInstance = new DatabaseSync(target);
  dbInstance.exec(SCHEMA_SQL);
  seedDefaults(dbInstance);
  return dbInstance;
}

export const DEMO_PASSWORD = process.env.DEMO_USER_PASSWORD || 'Demo@123';

function seedDefaults(db: DatabaseSync): void {
  const now = new Date().toISOString();
  const countUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  if (Number(countUsers.c) === 0) {
    const ins = db.prepare(
      `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    );
    const pwd = hashPassword(DEMO_PASSWORD);
    for (const u of DEMO_USERS) {
      ins.run(u.id, u.email, pwd, u.name, u.role, now);
    }
  } else {
    // Ensure existing built-in demo accounts comply with the updated password policy
    const upd = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?');
    for (const u of DEMO_USERS) {
      const existing = db
        .prepare('SELECT id, password_hash FROM users WHERE id = ?')
        .get(u.id) as { id: string; password_hash: string } | undefined;
      if (existing && !verifyPassword(DEMO_PASSWORD, existing.password_hash)) {
        upd.run(hashPassword(DEMO_PASSWORD), u.id);
      }
    }
  }

  const countHooks = db.prepare('SELECT COUNT(*) AS c FROM webhook_subscriptions').get() as { c: number };
  if (Number(countHooks.c) === 0) {
    db.prepare(
      `INSERT INTO webhook_subscriptions (id, name, target_url, event_filter, is_active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    ).run('wh-slack', 'Slack #enterprise-deals', 'simulated://slack/enterprise-deals', 'run.finalized', now);
    db.prepare(
      `INSERT INTO webhook_subscriptions (id, name, target_url, event_filter, is_active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    ).run('wh-crm', 'HubSpot Deal Sync', 'simulated://hubspot/rfp-updates', '*', now);
  }
}

export function getDb(): DatabaseSync {
  if (!dbInstance) return initDb();
  return dbInstance;
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

export function withTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
}
