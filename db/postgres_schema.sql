-- Production PostgreSQL 16 Schema for TrustFill (Security Questionnaire & RFP Responder)
-- Mirrors the normalized SQLite runtime schema in server/db.ts.

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'security_lead', 'sales_engineer', 'viewer')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS runs (
  id                    TEXT PRIMARY KEY,
  thread_id             TEXT NOT NULL,
  file_name             TEXT NOT NULL,
  sheet_name            TEXT NOT NULL,
  question_column       TEXT NOT NULL,
  columns_json          JSONB NOT NULL DEFAULT '[]'::jsonb,
  status                TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_signoff', 'completed', 'failed')),
  engine_mode           TEXT NOT NULL,
  total_questions       INTEGER NOT NULL,
  stats_json            JSONB NOT NULL,
  node_summaries_json   JSONB NOT NULL,
  idempotency_key       TEXT UNIQUE,
  created_by            TEXT REFERENCES users(id),
  committed_to_kb_count INTEGER,
  exported_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_runs_status_created ON runs (status, created_at DESC);

CREATE TABLE IF NOT EXISTS run_rows (
  run_id                TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  row_index             INTEGER NOT NULL,
  external_id           TEXT NOT NULL,
  category              TEXT NOT NULL,
  priority              TEXT NOT NULL,
  original_question     TEXT NOT NULL,
  sub_questions_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
  original_row_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
  citations_json        JSONB NOT NULL DEFAULT '[]'::jsonb,
  draft_answer          TEXT NOT NULL,
  confidence            INTEGER NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  flag                  TEXT NOT NULL CHECK (flag IN ('AUTO_READY', 'NEEDS_REVIEW', 'POLICY_STALE', 'CONFLICT', 'MISSING_INFO')),
  flag_reasons_json     JSONB NOT NULL DEFAULT '[]'::jsonb,
  conflicts_json        JSONB NOT NULL DEFAULT '[]'::jsonb,
  missing_topics_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
  retrieval_attempts    INTEGER NOT NULL DEFAULT 1,
  rewritten_query       TEXT,
  trace_json            JSONB NOT NULL DEFAULT '[]'::jsonb,
  decision              TEXT NOT NULL CHECK (decision IN ('pending', 'approved', 'edited_approved', 'rejected', 'escalated')),
  final_answer          TEXT NOT NULL,
  reviewer_name         TEXT,
  reviewer_note         TEXT,
  reviewed_at           TIMESTAMPTZ,
  PRIMARY KEY (run_id, row_index)
);

CREATE INDEX IF NOT EXISTS idx_run_rows_flag ON run_rows (run_id, flag);
CREATE INDEX IF NOT EXISTS idx_run_rows_citations_gin ON run_rows USING GIN (citations_json);

CREATE TABLE IF NOT EXISTS kb_documents (
  id              TEXT PRIMARY KEY,
  file_name       TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  doc_type        TEXT NOT NULL,
  version         TEXT NOT NULL,
  effective_date  DATE NOT NULL,
  status          TEXT NOT NULL,
  supersedes      TEXT,
  owner           TEXT NOT NULL,
  chunk_count     INTEGER NOT NULL,
  size_bytes      INTEGER NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS job_queue (
  id            TEXT PRIMARY KEY,
  type          TEXT NOT NULL,
  payload_json  JSONB NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'DLQ')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 3,
  last_error    TEXT,
  next_run_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_job_queue_poll ON job_queue (status, next_run_at);

CREATE TABLE IF NOT EXISTS audit_events (
  id              TEXT PRIMARY KEY,
  event_type      TEXT NOT NULL,
  actor           TEXT NOT NULL,
  aggregate_type  TEXT NOT NULL,
  aggregate_id    TEXT NOT NULL,
  payload_json    JSONB NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_subscriptions (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  target_url    TEXT NOT NULL,
  event_filter  TEXT NOT NULL DEFAULT '*',
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
  event_type      TEXT NOT NULL,
  signature       TEXT NOT NULL,
  payload_json    JSONB NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('DELIVERED', 'FAILED', 'DLQ')),
  http_status     INTEGER,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
