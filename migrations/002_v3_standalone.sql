-- Diptera v3 Standalone Schema (12 tables for Go engine, Studio, Actor/IP index & Observability)

CREATE TABLE IF NOT EXISTS gpu_hosts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  concurrency_limit INT NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  auto_failover BOOLEAN NOT NULL DEFAULT FALSE,
  fallback_gpu_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  gpu_host_id TEXT NOT NULL REFERENCES gpu_hosts(id),
  description TEXT,
  stages_json JSONB NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workspace_profiles (
  workspace TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  case_id_mode TEXT NOT NULL DEFAULT 'auto_iris',
  has_repeating BOOLEAN NOT NULL DEFAULT FALSE,
  header_template_key TEXT NOT NULL,
  tenants_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  delivery_defaults_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  sheet_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pipeline_configs (
  key TEXT PRIMARY KEY,
  value_json JSONB NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prompt_templates (
  key TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  current_version INT NOT NULL DEFAULT 1,
  content TEXT NOT NULL,
  variables_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prompt_template_versions (
  id BIGSERIAL PRIMARY KEY,
  template_key TEXT NOT NULL REFERENCES prompt_templates(key) ON DELETE CASCADE,
  version_num INT NOT NULL,
  content TEXT NOT NULL,
  change_note TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (template_key, version_num)
);

CREATE TABLE IF NOT EXISTS encrypted_secrets (
  key TEXT PRIMARY KEY,
  ciphertext TEXT NOT NULL,
  description TEXT,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'reporting',
  tenant TEXT,
  ticket_number TEXT,
  iris_case_id TEXT,
  alert_fingerprint TEXT,
  gpu_host_id TEXT,
  stage_models_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  repeat_options_json JSONB,
  status TEXT NOT NULL DEFAULT 'queued',
  current_step TEXT,
  is_dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  locked_by TEXT,
  lease_expires_at TIMESTAMPTZ,
  error_summary TEXT,
  created_by_user_id TEXT,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_status_gpu ON pipeline_runs (status, gpu_host_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_fingerprint ON pipeline_runs (tenant, alert_fingerprint, created_at DESC);

CREATE TABLE IF NOT EXISTS pipeline_step_logs (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  attempt INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  duration_ms BIGINT NOT NULL DEFAULT 0,
  gpu_used TEXT,
  model_used TEXT,
  tokens_per_sec DOUBLE PRECISION,
  http_status INT,
  input_redacted_json JSONB,
  prompt_sent TEXT,
  raw_output TEXT,
  error_message TEXT,
  payload_pruned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pipeline_step_logs_run ON pipeline_step_logs (run_id, created_at);

CREATE TABLE IF NOT EXISTS delivery_channel_states (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  idempotency_key TEXT NOT NULL UNIQUE,
  attempt_count INT NOT NULL DEFAULT 0,
  external_ref TEXT,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, channel)
);

CREATE TABLE IF NOT EXISTS case_indicators (
  id BIGSERIAL PRIMARY KEY,
  ip_address INET NOT NULL,
  subnet_24 CIDR,
  indicator_type TEXT NOT NULL DEFAULT 'source_ip',
  history_entry_id TEXT,
  run_id TEXT,
  iris_case_id TEXT,
  workspace TEXT NOT NULL DEFAULT 'asoc',
  tenant TEXT,
  classification TEXT,
  severity TEXT,
  rule_description TEXT,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_case_indicators_ip_btree ON case_indicators (ip_address);
CREATE INDEX IF NOT EXISTS idx_case_indicators_ip_gist ON case_indicators USING GIST (ip_address inet_ops);
CREATE INDEX IF NOT EXISTS idx_case_indicators_tenant_seen ON case_indicators (tenant, seen_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id TEXT,
  actor_name TEXT,
  actor_type TEXT NOT NULL DEFAULT 'user',
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  before_json JSONB,
  after_json JSONB,
  reason TEXT,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_resource ON audit_logs (resource_type, resource_id);
