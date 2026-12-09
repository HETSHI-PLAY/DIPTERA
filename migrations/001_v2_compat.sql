-- Diptera v2 Compatibility Schema (10 existing tables)
-- Safe and idempotent on existing Diptera v2 PostgreSQL databases.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'analyst' CHECK (role IN ('admin', 'analyst')),
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data BYTEA;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_mime TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS workspace_counters (
  workspace TEXT PRIMARY KEY,
  last_iris_case_id TEXT,
  tickets_by_tenant JSONB NOT NULL DEFAULT '{}'::jsonb,
  tenants JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS history_entries (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL DEFAULT 'asoc',
  mode TEXT NOT NULL DEFAULT 'reporting',
  tenant TEXT,
  ticket_number TEXT,
  iris_case_id TEXT,
  case_name TEXT,
  severity TEXT,
  status TEXT,
  created_by_user_id TEXT,
  created_by_name TEXT,
  reviewed_by_user_id TEXT,
  reviewed_by_name TEXT,
  reviewed_at TIMESTAMPTZ,
  approval_id TEXT,
  approval_status TEXT,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_history_ws_created ON history_entries (workspace, created_at DESC);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL DEFAULT 'asoc',
  status TEXT NOT NULL DEFAULT 'pending',
  job_id TEXT,
  exec_id TEXT,
  iris_case_id TEXT,
  case_name TEXT,
  tenant TEXT,
  severity TEXT,
  resume_url TEXT,
  created_by_user_id TEXT,
  created_by_name TEXT,
  decided_by_user_id TEXT,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  decision TEXT,
  reason TEXT,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_approvals_status_created ON approvals (status, created_at DESC);

CREATE TABLE IF NOT EXISTS rejections (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL DEFAULT 'asoc',
  status TEXT NOT NULL DEFAULT 'open',
  approval_id TEXT,
  job_id TEXT,
  exec_id TEXT,
  iris_case_id TEXT,
  case_name TEXT,
  tenant TEXT,
  decided_by_user_id TEXT,
  decided_by TEXT,
  completed_by_user_id TEXT,
  completed_by TEXT,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rejections_status_created ON rejections (status, created_at DESC);

CREATE TABLE IF NOT EXISTS history_raw_logs (
  history_id TEXT PRIMARY KEY REFERENCES history_entries(id) ON DELETE CASCADE,
  workspace TEXT NOT NULL DEFAULT 'asoc',
  raw_log TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_history_raw_logs_expires ON history_raw_logs (expires_at);

CREATE TABLE IF NOT EXISTS case_queue_jobs (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL DEFAULT 'asoc',
  mode TEXT NOT NULL DEFAULT 'reporting',
  gpu_profile TEXT NOT NULL DEFAULT 'a30',
  template_profile TEXT NOT NULL DEFAULT 'asoc',
  status TEXT NOT NULL DEFAULT 'queued',
  submit_mode TEXT NOT NULL DEFAULT 'sequential',
  enters_approval BOOLEAN NOT NULL DEFAULT TRUE,
  dismissed_from_queue BOOLEAN NOT NULL DEFAULT FALSE,
  tenant TEXT,
  ticket_number TEXT,
  iris_case_id TEXT,
  history_id TEXT,
  exec_id TEXT,
  waiting_url TEXT,
  payload JSONB NOT NULL,
  result JSONB,
  error_info JSONB,
  created_by_user_id TEXT,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_case_queue_ws_status ON case_queue_jobs (workspace, status, created_at);

CREATE TABLE IF NOT EXISTS user_activity_days (
  user_id TEXT NOT NULL,
  activity_date TEXT NOT NULL,
  workspace TEXT NOT NULL DEFAULT 'asoc',
  alerts_submitted INTEGER NOT NULL DEFAULT 0,
  cases_created INTEGER NOT NULL DEFAULT 0,
  reviews_completed INTEGER NOT NULL DEFAULT 0,
  review_duration_ms_total BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, activity_date, workspace)
);
CREATE INDEX IF NOT EXISTS idx_user_activity_date ON user_activity_days (activity_date DESC);

CREATE TABLE IF NOT EXISTS user_streak_stats (
  user_id TEXT PRIMARY KEY,
  best_streak INTEGER NOT NULL DEFAULT 0,
  best_streak_start TEXT,
  best_streak_end TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
