/* Diptera PostgreSQL Backend — Split Core + Workspace DBs (asoc/soc/poc) & LISTEN/NOTIFY sync.
 *
 * Activated automatically when DATABASE_URL or PGHOST is configured.
 * Supports:
 *   - Split mode (when PGDATABASE_ASOC/SOC/POC is set):
 *       * corePool: users, sessions, user_streak_stats
 *       * wsPools[asoc|soc|poc]: workspace_counters, history_entries, approvals, rejections,
 *         history_raw_logs, case_queue_jobs, user_activity_days (+ read-only pipeline_runs)
 *   - Single-DB fallback (when split env vars are unset or options.pool is passed in tests).
 */
'use strict';

const WORKSPACES = ['asoc', 'soc', 'poc'];

function normWs(val, fallback = 'asoc') {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'soc' || s === 'charlie') return 'soc';
  if (s === 'poc') return 'poc';
  if (s === 'asoc' || s === 'alpha') return 'asoc';
  return fallback;
}

const CORE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'analyst' CHECK (role IN ('admin', 'analyst')),
    password_hash TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username))`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data BYTEA`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_mime TEXT`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_agent TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at)`,
  `CREATE TABLE IF NOT EXISTS user_streak_stats (
    user_id TEXT PRIMARY KEY,
    best_streak INTEGER NOT NULL DEFAULT 0,
    best_streak_start TEXT,
    best_streak_end TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
];

const WORKSPACE_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS workspace_counters (
    workspace TEXT PRIMARY KEY,
    last_iris_case_id TEXT,
    tickets_by_tenant JSONB NOT NULL DEFAULT '{}'::jsonb,
    tenants JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS history_entries (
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
    source_engine TEXT DEFAULT 'diptera',
    data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `ALTER TABLE history_entries ADD COLUMN IF NOT EXISTS source_engine TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_history_ws_created ON history_entries (workspace, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS approvals (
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
    source_engine TEXT DEFAULT 'diptera',
    data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `ALTER TABLE approvals ADD COLUMN IF NOT EXISTS source_engine TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_approvals_status_created ON approvals (status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS rejections (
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
    source_engine TEXT DEFAULT 'diptera',
    data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `ALTER TABLE rejections ADD COLUMN IF NOT EXISTS source_engine TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_rejections_status_created ON rejections (status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS history_raw_logs (
    history_id TEXT PRIMARY KEY REFERENCES history_entries(id) ON DELETE CASCADE,
    workspace TEXT NOT NULL DEFAULT 'asoc',
    raw_log TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_history_raw_logs_expires ON history_raw_logs (expires_at)`,
  `CREATE TABLE IF NOT EXISTS case_queue_jobs (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_case_queue_ws_status ON case_queue_jobs (workspace, status, created_at)`,
  `CREATE TABLE IF NOT EXISTS user_activity_days (
    user_id TEXT NOT NULL,
    activity_date TEXT NOT NULL,
    workspace TEXT NOT NULL DEFAULT 'asoc',
    alerts_submitted INTEGER NOT NULL DEFAULT 0,
    cases_created INTEGER NOT NULL DEFAULT 0,
    reviews_completed INTEGER NOT NULL DEFAULT 0,
    review_duration_ms_total BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, activity_date, workspace)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_activity_date ON user_activity_days (activity_date DESC)`,
];

const SCHEMA_STATEMENTS = [...CORE_SCHEMA_STATEMENTS, ...WORKSPACE_SCHEMA_STATEMENTS];

function hasPostgresConfig(env = process.env) {
  return Boolean(
    String(env.DATABASE_URL || '').trim() ||
    String(env.PGHOST || '').trim()
  );
}

function hasSplitWorkspaceDbs(env = process.env) {
  return Boolean(
    String(env.PGDATABASE_ASOC || '').trim() ||
    String(env.PGDATABASE_SOC || '').trim() ||
    String(env.PGDATABASE_POC || '').trim()
  );
}

function buildPoolConfig(env = process.env, overrideDb = null) {
  const connStr = String(env.DATABASE_URL || '').trim();
  let cfg;
  if (connStr) {
    if (overrideDb) {
      try {
        const u = new URL(connStr);
        u.pathname = '/' + encodeURIComponent(String(overrideDb));
        cfg = { connectionString: u.toString() };
      } catch {
        cfg = { connectionString: connStr };
      }
    } else {
      cfg = { connectionString: connStr };
    }
  } else {
    cfg = {
      host: String(env.PGHOST || '127.0.0.1').trim(),
      port: Number(env.PGPORT) || 5432,
      database: String(overrideDb || env.PGDATABASE_CORE || env.PGDATABASE || env.POSTGRES_DB || 'diptera').trim(),
      user: String(env.PGUSER || env.POSTGRES_USER || 'diptera').trim(),
      password: String(env.PGPASSWORD || env.POSTGRES_PASSWORD || ''),
    };
  }

  const sslRaw = String(env.PGSSL || '').trim().toLowerCase();
  if (sslRaw === 'true' || sslRaw === '1' || sslRaw === 'yes') {
    cfg.ssl = { rejectUnauthorized: false };
  }

  cfg.max = Number(env.PGPOOL_MAX) || 10;
  cfg.idleTimeoutMillis = 30000;
  cfg.connectionTimeoutMillis = 5000;
  return cfg;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asIso(val, fallback) {
  if (!val) return fallback || new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  const s = String(val).trim();
  return s || fallback || new Date().toISOString();
}

function parseJsonValue(val, fallback) {
  if (val == null) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(String(val));
  } catch {
    return fallback;
  }
}

function mapMecoApprovalStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'rejected') return 'denied';
  return s || 'pending';
}

function mergeHistoryRow(row, fallbackWs = 'asoc') {
  const data = parseJsonValue(row.data, null);
  const base = data && typeof data === 'object' ? { ...data } : {};
  const id = String(row.id || base.id || '');
  const sourceEngine = row.source_engine
    || base.sourceEngine
    || (id.startsWith('run_') ? 'mecoptera' : 'diptera');
  return {
    ...base,
    id: id || base.id,
    workspace: normWs(row.workspace || base.workspace || fallbackWs),
    mode: row.mode || base.mode || 'reporting',
    tenant: row.tenant !== undefined && row.tenant !== null ? row.tenant : (base.tenant || null),
    ticketNumber: row.ticket_number !== undefined && row.ticket_number !== null ? row.ticket_number : (base.ticketNumber || null),
    irisCaseId: row.iris_case_id !== undefined && row.iris_case_id !== null ? row.iris_case_id : (base.irisCaseId || null),
    caseName: row.case_name !== undefined && row.case_name !== null ? row.case_name : (base.caseName || null),
    severity: row.severity !== undefined && row.severity !== null ? row.severity : (base.severity || null),
    status: row.status || base.status || 'done',
    createdByUserId: row.created_by_user_id || base.createdByUserId || null,
    createdByName: row.created_by_name || base.createdByName || null,
    reviewedByUserId: row.reviewed_by_user_id || base.reviewedByUserId || null,
    reviewedByName: row.reviewed_by_name || base.reviewedByName || null,
    reviewedAt: row.reviewed_at ? asIso(row.reviewed_at) : (base.reviewedAt || null),
    approvalId: row.approval_id || base.approvalId || null,
    approvalStatus: row.approval_status ? mapMecoApprovalStatus(row.approval_status) : (base.approvalStatus ? mapMecoApprovalStatus(base.approvalStatus) : null),
    sourceEngine,
    createdAt: row.created_at ? asIso(row.created_at) : (base.createdAt || null),
    updatedAt: row.updated_at ? asIso(row.updated_at) : (base.updatedAt || null),
  };
}

function mergeApprovalRow(row, fallbackWs = 'asoc') {
  const data = parseJsonValue(row.data, null);
  const base = data && typeof data === 'object' ? { ...data } : {};
  const id = String(row.id || base.id || '');
  const jobId = row.job_id || base.jobId || null;
  const resumeUrl = row.resume_url || base.resumeUrl || null;
  const sourceEngine = row.source_engine
    || base.sourceEngine
    || (String(jobId || '').startsWith('run_') || (!resumeUrl && id.startsWith('apr_20')) ? 'mecoptera' : 'diptera');
  const status = mapMecoApprovalStatus(row.status || base.status || 'pending');
  return {
    ...base,
    id: id || base.id,
    workspace: normWs(row.workspace || base.workspace || fallbackWs),
    status,
    jobId,
    execId: row.exec_id || base.execId || null,
    irisCaseId: row.iris_case_id || base.irisCaseId || null,
    caseName: row.case_name || base.caseName || null,
    tenant: row.tenant || base.tenant || null,
    severity: row.severity || base.severity || null,
    resumeUrl,
    createdByUserId: row.created_by_user_id || base.createdByUserId || null,
    createdByName: row.created_by_name || base.createdByName || null,
    decidedByUserId: row.decided_by_user_id || base.decidedByUserId || null,
    decidedBy: row.decided_by || base.decidedBy || null,
    decidedAt: row.decided_at ? asIso(row.decided_at) : (base.decidedAt || null),
    decision: row.decision || base.decision || null,
    reason: row.reason !== undefined && row.reason !== null ? row.reason : (base.reason || null),
    sourceEngine,
    createdAt: row.created_at ? asIso(row.created_at) : (base.createdAt || null),
    updatedAt: row.updated_at ? asIso(row.updated_at) : (base.updatedAt || null),
  };
}

function mergeRejectionRow(row, fallbackWs = 'asoc') {
  const data = parseJsonValue(row.data, null);
  const base = data && typeof data === 'object' ? { ...data } : {};
  const jobId = row.job_id || base.jobId || null;
  const sourceEngine = row.source_engine
    || base.sourceEngine
    || (String(jobId || '').startsWith('run_') ? 'mecoptera' : 'diptera');
  return {
    ...base,
    id: String(row.id || base.id || ''),
    workspace: normWs(row.workspace || base.workspace || fallbackWs),
    status: row.status || base.status || 'open',
    approvalId: row.approval_id || base.approvalId || null,
    jobId,
    execId: row.exec_id || base.execId || null,
    irisCaseId: row.iris_case_id || base.irisCaseId || null,
    caseName: row.case_name || base.caseName || null,
    tenant: row.tenant || base.tenant || null,
    decidedByUserId: row.decided_by_user_id || base.decidedByUserId || null,
    decidedBy: row.decided_by || base.decidedBy || null,
    completedByUserId: row.completed_by_user_id || base.completedByUserId || null,
    completedBy: row.completed_by || base.completedBy || null,
    sourceEngine,
    createdAt: row.created_at ? asIso(row.created_at) : (base.createdAt || null),
    updatedAt: row.updated_at ? asIso(row.updated_at) : (base.updatedAt || null),
  };
}

function mapMecoRunStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'queued') return 'queued';
  if (s === 'running' || s === 'awaiting_approval') return 'running';
  if (s === 'completed' || s === 'done') return 'done';
  if (s === 'failed' || s === 'error') return 'error';
  if (s === 'cancelled') return 'cancelled';
  return 'running';
}

function createPostgresBackend(options = {}) {
  const env = options.env || process.env;
  let corePool = options.pool || null;
  const ownsPools = !options.pool;
  const splitMode = !options.pool && hasSplitWorkspaceDbs(env);
  const wsPools = {};
  const wsDbNames = {};
  const syncClients = [];
  let closed = false;

  function ensurePools() {
    if (!corePool) {
      const { Pool } = require('pg');
      const coreDbName = String(env.PGDATABASE_CORE || env.PGDATABASE || env.POSTGRES_DB || 'diptera').trim();
      corePool = new Pool(buildPoolConfig(env, coreDbName));
      wsDbNames.core = coreDbName;
    }
    if (splitMode) {
      const { Pool } = require('pg');
      const mapping = {
        asoc: String(env.PGDATABASE_ASOC || 'diptera_asoc').trim(),
        soc: String(env.PGDATABASE_SOC || 'diptera_soc').trim(),
        poc: String(env.PGDATABASE_POC || 'diptera_poc').trim(),
      };
      for (const ws of WORKSPACES) {
        if (!wsPools[ws]) {
          wsPools[ws] = new Pool(buildPoolConfig(env, mapping[ws]));
          wsDbNames[ws] = mapping[ws];
        }
      }
    } else {
      for (const ws of WORKSPACES) {
        wsPools[ws] = corePool;
      }
    }
  }

  function getCorePool() {
    ensurePools();
    return corePool;
  }

  function getWorkspacePool(ws) {
    ensurePools();
    return wsPools[normWs(ws)] || corePool;
  }

  function getUniqueWorkspaceEntries() {
    ensurePools();
    if (!splitMode) {
      return [{ ws: 'all', pool: corePool, dbName: wsDbNames.core || null }];
    }
    const entries = [];
    const seen = new Set();
    for (const ws of WORKSPACES) {
      const p = wsPools[ws];
      if (!p || seen.has(p)) continue;
      seen.add(p);
      entries.push({ ws, pool: p, dbName: wsDbNames[ws] || null });
    }
    return entries;
  }

  async function query(sql, params = []) {
    return getCorePool().query(sql, params);
  }

  async function connectWithRetry(maxAttempts = 15, delayMs = 1000) {
    ensurePools();
    const poolsToPing = [corePool];
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      if (!poolsToPing.includes(p)) poolsToPing.push(p);
    }
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        for (const p of poolsToPing) {
          await p.query('SELECT 1');
        }
        return true;
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts) await sleep(delayMs);
      }
    }
    throw lastErr || new Error('Gagal terhubung ke PostgreSQL');
  }

  async function initSchema() {
    ensurePools();
    if (!splitMode) {
      for (const stmt of SCHEMA_STATEMENTS) {
        await corePool.query(stmt);
      }
      return;
    }
    for (const stmt of CORE_SCHEMA_STATEMENTS) {
      await corePool.query(stmt);
    }
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      for (const stmt of WORKSPACE_SCHEMA_STATEMENTS) {
        await p.query(stmt);
      }
    }
  }

  function mapQueueJobRow(row, fallbackWs = 'asoc') {
    if (!row) return null;
    return {
      id: String(row.id),
      workspace: normWs(row.workspace || fallbackWs),
      mode: String(row.mode || 'reporting'),
      gpuProfile: String(row.gpu_profile || 'a30'),
      templateProfile: String(row.template_profile || row.workspace || fallbackWs),
      status: String(row.status || 'queued'),
      submitMode: String(row.submit_mode || 'sequential'),
      entersApproval: Boolean(row.enters_approval),
      dismissedFromQueue: Boolean(row.dismissed_from_queue),
      tenant: row.tenant || null,
      ticketNumber: row.ticket_number || null,
      irisCaseId: row.iris_case_id || null,
      historyId: row.history_id || null,
      execId: row.exec_id || null,
      waitingUrl: row.waiting_url || null,
      payload: parseJsonValue(row.payload, {}),
      result: row.result ? parseJsonValue(row.result, null) : null,
      errorInfo: row.error_info ? parseJsonValue(row.error_info, null) : null,
      createdByUserId: row.created_by_user_id || null,
      createdByName: row.created_by_name || null,
      sourceEngine: 'diptera',
      readonly: false,
      createdAt: asIso(row.created_at),
      startedAt: row.started_at ? asIso(row.started_at) : null,
      finishedAt: row.finished_at ? asIso(row.finished_at) : null,
      updatedAt: asIso(row.updated_at),
    };
  }

  function mapPipelineRunAsQueueJob(row, fallbackWs = 'asoc') {
    if (!row) return null;
    const ws = normWs(row.workspace || fallbackWs);
    const errMsg = String(row.error_summary || '').trim();
    return {
      id: String(row.id),
      workspace: ws,
      mode: String(row.mode || 'reporting'),
      gpuProfile: String(row.gpu_host_id || 'a30').toLowerCase() === 'gtx' ? 'gtx' : 'a30',
      templateProfile: ws === 'soc' ? 'soc' : 'asoc',
      status: mapMecoRunStatus(row.status),
      submitMode: 'sequential',
      entersApproval: ws !== 'soc',
      dismissedFromQueue: Boolean(row.queue_dismissed_at),
      tenant: row.tenant || null,
      ticketNumber: row.ticket_number || null,
      irisCaseId: row.iris_case_id || null,
      historyId: String(row.id),
      execId: null,
      waitingUrl: null,
      payload: { values: {} },
      result: row.case_name || row.severity ? {
        caseName: row.case_name || null,
        severity: row.severity || null,
        classification: row.classification || null,
        caseId: row.iris_case_id || null,
      } : null,
      errorInfo: errMsg ? { message: errMsg } : null,
      createdByUserId: row.created_by_user_id || null,
      createdByName: row.created_by_name || null,
      sourceEngine: 'mecoptera',
      currentStep: row.current_step || null,
      readonly: true,
      createdAt: asIso(row.created_at),
      startedAt: row.started_at ? asIso(row.started_at) : null,
      finishedAt: row.finished_at ? asIso(row.finished_at) : null,
      updatedAt: asIso(row.updated_at),
    };
  }

  async function queryQueueJobsOnPool(pool, wsFilter = null) {
    const fallbackWs = wsFilter && wsFilter !== 'all' ? normWs(wsFilter) : 'asoc';
    const hasFilter = wsFilter && wsFilter !== 'all' && !splitMode;
    const dipRes = await pool.query(
      `SELECT id, workspace, mode, gpu_profile, template_profile, status, submit_mode,
              enters_approval, dismissed_from_queue, tenant, ticket_number, iris_case_id,
              history_id, exec_id, waiting_url, payload, result, error_info,
              created_by_user_id, created_by_name, created_at, started_at, finished_at, updated_at
       FROM case_queue_jobs
       ${hasFilter ? 'WHERE workspace = $1' : ''}
       ORDER BY created_at ASC
       LIMIT 1000`,
      hasFilter ? [fallbackWs] : [],
    );
    const out = (dipRes.rows || []).map((r) => mapQueueJobRow(r, fallbackWs)).filter(Boolean);

    try {
      const mecoRes = await pool.query(
        `SELECT id, workspace, mode, tenant, ticket_number, iris_case_id, case_name,
                classification, severity, gpu_host_id, status, current_step, error_summary,
                created_by_user_id, created_by_name, queue_dismissed_at,
                created_at, started_at, finished_at, updated_at
         FROM pipeline_runs
         WHERE queue_dismissed_at IS NULL
           ${hasFilter ? 'AND workspace = $1' : ''}
           AND (status IN ('queued', 'running', 'awaiting_approval') OR created_at > NOW() - INTERVAL '7 days')
         ORDER BY created_at DESC
         LIMIT 200`,
        hasFilter ? [fallbackWs] : [],
      );
      for (const r of (mecoRes.rows || [])) {
        const mapped = mapPipelineRunAsQueueJob(r, fallbackWs);
        if (mapped) out.push(mapped);
      }
    } catch {
      // pipeline_runs is optional in isolated single-DB / mock unit tests
    }
    return out;
  }

  async function loadWorkspaceDomainData(wsInput) {
    const ws = normWs(wsInput);
    const pool = getWorkspacePool(ws);
    const filterSql = splitMode ? '' : 'WHERE workspace = $1';
    const filterParams = splitMode ? [] : [ws];

    const [wsRes, histRes, apprRes, rejRes, actRes, rawMetaRes, qJobs] = await Promise.all([
      pool.query(`SELECT workspace, last_iris_case_id, tickets_by_tenant, tenants, updated_at, updated_by FROM workspace_counters ${filterSql}`, filterParams),
      pool.query(
        `SELECT id, workspace, mode, tenant, ticket_number, iris_case_id, case_name, severity, status,
                created_by_user_id, created_by_name, reviewed_by_user_id, reviewed_by_name, reviewed_at,
                approval_id, approval_status, source_engine, data, created_at, updated_at
         FROM history_entries ${filterSql}
         ORDER BY created_at DESC LIMIT 1000`,
        filterParams,
      ),
      pool.query(
        `SELECT id, workspace, status, job_id, exec_id, iris_case_id, case_name, tenant, severity, resume_url,
                created_by_user_id, created_by_name, decided_by_user_id, decided_by, decided_at, decision, reason,
                source_engine, data, created_at, updated_at
         FROM approvals ${filterSql}
         ORDER BY created_at DESC LIMIT 1000`,
        filterParams,
      ),
      pool.query(
        `SELECT id, workspace, status, approval_id, job_id, exec_id, iris_case_id, case_name, tenant,
                decided_by_user_id, decided_by, completed_by_user_id, completed_by, source_engine, data,
                created_at, updated_at
         FROM rejections ${filterSql}
         ORDER BY created_at DESC LIMIT 500`,
        filterParams,
      ),
      pool.query(
        `SELECT user_id, activity_date, workspace, alerts_submitted, cases_created,
                reviews_completed, review_duration_ms_total, updated_at
         FROM user_activity_days ${filterSql}`,
        filterParams,
      ),
      pool.query(
        `SELECT history_id, workspace, size_bytes, created_at, expires_at
         FROM history_raw_logs
         WHERE expires_at > NOW() ${splitMode ? '' : 'AND workspace = $1'}`,
        filterParams,
      ),
      queryQueueJobsOnPool(pool, ws),
    ]);

    const countersByWs = {};
    for (const row of wsRes.rows || []) {
      const w = normWs(row.workspace || ws);
      countersByWs[w] = {
        lastIrisCaseId: row.last_iris_case_id || null,
        ticketsByTenant: parseJsonValue(row.tickets_by_tenant, {}),
        tenants: Array.isArray(parseJsonValue(row.tenants, [])) ? parseJsonValue(row.tenants, []) : [],
        updatedAt: asIso(row.updated_at),
        updatedBy: row.updated_by || 'postgres',
      };
    }

    return {
      workspace: ws,
      countersByWs,
      history: (histRes.rows || []).map((r) => mergeHistoryRow(r, ws)),
      approvals: (apprRes.rows || []).map((r) => mergeApprovalRow(r, ws)),
      rejections: (rejRes.rows || []).map((r) => mergeRejectionRow(r, ws)),
      queueJobs: qJobs,
      activityDays: (actRes.rows || []).map((r) => ({
        userId: String(r.user_id),
        activityDate: String(r.activity_date),
        workspace: normWs(r.workspace || ws),
        alertsSubmitted: Number(r.alerts_submitted) || 0,
        casesCreated: Number(r.cases_created) || 0,
        reviewsCompleted: Number(r.reviews_completed) || 0,
        reviewDurationMsTotal: Number(r.review_duration_ms_total) || 0,
        updatedAt: asIso(r.updated_at),
      })),
      rawLogMeta: (rawMetaRes.rows || []).map((r) => ({
        historyId: String(r.history_id),
        workspace: normWs(r.workspace || ws),
        sizeBytes: Number(r.size_bytes) || 0,
        createdAt: asIso(r.created_at),
        expiresAt: asIso(r.expires_at),
      })),
    };
  }

  async function loadAllDomainData() {
    if (!splitMode) {
      const pool = getCorePool();
      const [wsRes, histRes, apprRes, rejRes] = await Promise.all([
        pool.query('SELECT workspace, last_iris_case_id, tickets_by_tenant, tenants, updated_at, updated_by FROM workspace_counters'),
        pool.query(
          `SELECT id, workspace, mode, tenant, ticket_number, iris_case_id, case_name, severity, status,
                  created_by_user_id, created_by_name, reviewed_by_user_id, reviewed_by_name, reviewed_at,
                  approval_id, approval_status, source_engine, data, created_at, updated_at
           FROM history_entries ORDER BY created_at DESC LIMIT 1000`,
        ),
        pool.query(
          `SELECT id, workspace, status, job_id, exec_id, iris_case_id, case_name, tenant, severity, resume_url,
                  created_by_user_id, created_by_name, decided_by_user_id, decided_by, decided_at, decision, reason,
                  source_engine, data, created_at, updated_at
           FROM approvals ORDER BY created_at DESC LIMIT 1000`,
        ),
        pool.query(
          `SELECT id, workspace, status, approval_id, job_id, exec_id, iris_case_id, case_name, tenant,
                  decided_by_user_id, decided_by, completed_by_user_id, completed_by, source_engine, data,
                  created_at, updated_at
           FROM rejections ORDER BY created_at DESC LIMIT 500`,
        ),
      ]);
      const countersByWs = {};
      for (const row of wsRes.rows || []) {
        const ws = String(row.workspace || '').trim().toLowerCase();
        if (!ws) continue;
        countersByWs[ws] = {
          lastIrisCaseId: row.last_iris_case_id || null,
          ticketsByTenant: parseJsonValue(row.tickets_by_tenant, {}),
          tenants: Array.isArray(parseJsonValue(row.tenants, [])) ? parseJsonValue(row.tenants, []) : [],
          updatedAt: asIso(row.updated_at),
          updatedBy: row.updated_by || 'postgres',
        };
      }
      return {
        countersByWs,
        history: (histRes.rows || []).map((r) => mergeHistoryRow(r, r.workspace || 'asoc')),
        approvals: (apprRes.rows || []).map((r) => mergeApprovalRow(r, r.workspace || 'asoc')),
        rejections: (rejRes.rows || []).map((r) => mergeRejectionRow(r, r.workspace || 'asoc')),
      };
    }

    const slices = await Promise.all(WORKSPACES.map((ws) => loadWorkspaceDomainData(ws)));
    const countersByWs = {};
    const history = [];
    const approvals = [];
    const rejections = [];
    for (const s of slices) {
      Object.assign(countersByWs, s.countersByWs);
      history.push(...s.history);
      approvals.push(...s.approvals);
      rejections.push(...s.rejections);
    }
    history.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    approvals.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    rejections.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { countersByWs, history, approvals, rejections };
  }

  async function upsertWorkspaceCounter(ws, bucket) {
    const norm = normWs(ws);
    await getWorkspacePool(norm).query(
      `INSERT INTO workspace_counters (workspace, last_iris_case_id, tickets_by_tenant, tenants, updated_at, updated_by)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::timestamptz, $6)
       ON CONFLICT (workspace) DO UPDATE SET
         last_iris_case_id = EXCLUDED.last_iris_case_id,
         tickets_by_tenant = EXCLUDED.tickets_by_tenant,
         tenants = EXCLUDED.tenants,
         updated_at = EXCLUDED.updated_at,
         updated_by = EXCLUDED.updated_by`,
      [
        norm,
        bucket.lastIrisCaseId || null,
        JSON.stringify(bucket.ticketsByTenant || {}),
        JSON.stringify(Array.isArray(bucket.tenants) ? bucket.tenants : []),
        asIso(bucket.updatedAt),
        bucket.updatedBy || 'api',
      ],
    );
  }

  async function upsertHistory(entry) {
    const now = new Date().toISOString();
    const ws = normWs(entry.workspace || 'asoc');
    const sourceEngine = entry.sourceEngine || (String(entry.id || '').startsWith('run_') ? 'mecoptera' : 'diptera');
    await getWorkspacePool(ws).query(
      `INSERT INTO history_entries (
         id, workspace, mode, tenant, ticket_number, iris_case_id, case_name, severity, status,
         created_by_user_id, created_by_name, reviewed_by_user_id, reviewed_by_name, reviewed_at,
         approval_id, approval_status, source_engine, data, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::timestamptz, $15, $16, $17, $18::jsonb, $19::timestamptz, $20::timestamptz)
       ON CONFLICT (id) DO UPDATE SET
         workspace = EXCLUDED.workspace,
         mode = EXCLUDED.mode,
         tenant = EXCLUDED.tenant,
         ticket_number = EXCLUDED.ticket_number,
         iris_case_id = EXCLUDED.iris_case_id,
         case_name = EXCLUDED.case_name,
         severity = EXCLUDED.severity,
         status = EXCLUDED.status,
         created_by_user_id = EXCLUDED.created_by_user_id,
         created_by_name = EXCLUDED.created_by_name,
         reviewed_by_user_id = EXCLUDED.reviewed_by_user_id,
         reviewed_by_name = EXCLUDED.reviewed_by_name,
         reviewed_at = EXCLUDED.reviewed_at,
         approval_id = EXCLUDED.approval_id,
         approval_status = EXCLUDED.approval_status,
         source_engine = COALESCE(NULLIF(history_entries.source_engine, ''), EXCLUDED.source_engine),
         data = EXCLUDED.data,
         updated_at = EXCLUDED.updated_at`,
      [
        entry.id,
        ws,
        entry.mode || 'reporting',
        entry.tenant || null,
        entry.ticketNumber || null,
        entry.irisCaseId || null,
        entry.caseName || null,
        entry.severity || null,
        entry.status || 'running',
        entry.createdByUserId || null,
        entry.createdByName || null,
        entry.reviewedByUserId || null,
        entry.reviewedByName || null,
        entry.reviewedAt || null,
        entry.approvalId || null,
        entry.approvalStatus || null,
        sourceEngine,
        JSON.stringify({ ...entry, workspace: ws, sourceEngine }),
        asIso(entry.createdAt, now),
        asIso(entry.updatedAt, now),
      ],
    );
  }

  async function deleteHistory(id, ws = null) {
    if (ws) {
      await getWorkspacePool(ws).query('DELETE FROM history_entries WHERE id = $1', [id]);
      return;
    }
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      await p.query('DELETE FROM history_entries WHERE id = $1', [id]);
    }
  }

  async function upsertApproval(entry) {
    const now = new Date().toISOString();
    const ws = normWs(entry.workspace || 'asoc');
    const sourceEngine = entry.sourceEngine || (String(entry.jobId || '').startsWith('run_') ? 'mecoptera' : 'diptera');
    await getWorkspacePool(ws).query(
      `INSERT INTO approvals (
         id, workspace, status, job_id, exec_id, iris_case_id, case_name, tenant, severity, resume_url,
         created_by_user_id, created_by_name, decided_by_user_id, decided_by, decided_at, decision, reason,
         source_engine, data, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::timestamptz, $16, $17, $18, $19::jsonb, $20::timestamptz, $21::timestamptz)
       ON CONFLICT (id) DO UPDATE SET
         workspace = EXCLUDED.workspace,
         status = EXCLUDED.status,
         job_id = EXCLUDED.job_id,
         exec_id = EXCLUDED.exec_id,
         iris_case_id = EXCLUDED.iris_case_id,
         case_name = EXCLUDED.case_name,
         tenant = EXCLUDED.tenant,
         severity = EXCLUDED.severity,
         resume_url = EXCLUDED.resume_url,
         created_by_user_id = EXCLUDED.created_by_user_id,
         created_by_name = EXCLUDED.created_by_name,
         decided_by_user_id = EXCLUDED.decided_by_user_id,
         decided_by = EXCLUDED.decided_by,
         decided_at = EXCLUDED.decided_at,
         decision = EXCLUDED.decision,
         reason = EXCLUDED.reason,
         source_engine = COALESCE(NULLIF(approvals.source_engine, ''), EXCLUDED.source_engine),
         data = EXCLUDED.data,
         updated_at = EXCLUDED.updated_at`,
      [
        entry.id,
        ws,
        entry.status || 'pending',
        entry.jobId || null,
        entry.execId || null,
        entry.irisCaseId || null,
        entry.caseName || null,
        entry.tenant || null,
        entry.severity || null,
        entry.resumeUrl || null,
        entry.createdByUserId || null,
        entry.createdByName || null,
        entry.decidedByUserId || null,
        entry.decidedBy || null,
        entry.decidedAt || null,
        entry.decision || null,
        entry.reason || null,
        sourceEngine,
        JSON.stringify({ ...entry, workspace: ws, sourceEngine }),
        asIso(entry.createdAt, now),
        asIso(entry.updatedAt, now),
      ],
    );
  }

  async function deleteApproval(id, ws = null) {
    if (ws) {
      await getWorkspacePool(ws).query('DELETE FROM approvals WHERE id = $1', [id]);
      return;
    }
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      await p.query('DELETE FROM approvals WHERE id = $1', [id]);
    }
  }

  async function upsertRejection(entry) {
    const now = new Date().toISOString();
    const ws = normWs(entry.workspace || 'asoc');
    const sourceEngine = entry.sourceEngine || (String(entry.jobId || '').startsWith('run_') ? 'mecoptera' : 'diptera');
    await getWorkspacePool(ws).query(
      `INSERT INTO rejections (
         id, workspace, status, approval_id, job_id, exec_id, iris_case_id, case_name, tenant,
         decided_by_user_id, decided_by, completed_by_user_id, completed_by, source_engine, data, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::timestamptz, $17::timestamptz)
       ON CONFLICT (id) DO UPDATE SET
         workspace = EXCLUDED.workspace,
         status = EXCLUDED.status,
         approval_id = EXCLUDED.approval_id,
         job_id = EXCLUDED.job_id,
         exec_id = EXCLUDED.exec_id,
         iris_case_id = EXCLUDED.iris_case_id,
         case_name = EXCLUDED.case_name,
         tenant = EXCLUDED.tenant,
         decided_by_user_id = EXCLUDED.decided_by_user_id,
         decided_by = EXCLUDED.decided_by,
         completed_by_user_id = EXCLUDED.completed_by_user_id,
         completed_by = EXCLUDED.completed_by,
         source_engine = COALESCE(NULLIF(rejections.source_engine, ''), EXCLUDED.source_engine),
         data = EXCLUDED.data,
         updated_at = EXCLUDED.updated_at`,
      [
        entry.id,
        ws,
        entry.status || 'open',
        entry.approvalId || null,
        entry.jobId || null,
        entry.execId || null,
        entry.irisCaseId || null,
        entry.caseName || null,
        entry.tenant || null,
        entry.decidedByUserId || null,
        entry.decidedBy || null,
        entry.completedByUserId || null,
        entry.completedBy || null,
        sourceEngine,
        JSON.stringify({ ...entry, workspace: ws, sourceEngine }),
        asIso(entry.createdAt, now),
        asIso(entry.updatedAt, now),
      ],
    );
  }

  async function deleteRejection(id, ws = null) {
    if (ws) {
      await getWorkspacePool(ws).query('DELETE FROM rejections WHERE id = $1', [id]);
      return;
    }
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      await p.query('DELETE FROM rejections WHERE id = $1', [id]);
    }
  }

  async function upsertHistoryRawLog({ historyId, workspace = 'asoc', rawLog, sizeBytes = 0, createdAt, expiresAt }) {
    const now = new Date().toISOString();
    const ws = normWs(workspace || 'asoc');
    await getWorkspacePool(ws).query(
      `INSERT INTO history_raw_logs (history_id, workspace, raw_log, size_bytes, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz)
       ON CONFLICT (history_id) DO UPDATE SET
         workspace = EXCLUDED.workspace,
         raw_log = EXCLUDED.raw_log,
         size_bytes = EXCLUDED.size_bytes,
         expires_at = EXCLUDED.expires_at`,
      [
        String(historyId),
        ws,
        String(rawLog),
        Number(sizeBytes) || Buffer.byteLength(String(rawLog), 'utf8'),
        asIso(createdAt, now),
        asIso(expiresAt, new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()),
      ],
    );
  }

  async function getHistoryRawLog(historyId) {
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      const res = await p.query(
        `SELECT history_id, workspace, raw_log, size_bytes, created_at, expires_at
         FROM history_raw_logs
         WHERE history_id = $1 AND expires_at > NOW()`,
        [String(historyId)],
      );
      if (res.rows?.[0]) return res.rows[0];
    }
    return null;
  }

  async function loadRawLogMeta() {
    const out = [];
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      const res = await p.query(
        `SELECT history_id, workspace, size_bytes, created_at, expires_at
         FROM history_raw_logs
         WHERE expires_at > NOW()`,
      );
      for (const row of res.rows || []) {
        out.push({
          historyId: String(row.history_id),
          workspace: normWs(row.workspace || 'asoc'),
          sizeBytes: Number(row.size_bytes) || 0,
          createdAt: asIso(row.created_at),
          expiresAt: asIso(row.expires_at),
        });
      }
    }
    return out;
  }

  async function deleteHistoryRawLog(historyId) {
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      await p.query('DELETE FROM history_raw_logs WHERE history_id = $1', [String(historyId)]);
    }
  }

  async function pruneExpiredRawLogs() {
    const pruned = [];
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      const res = await p.query(
        `DELETE FROM history_raw_logs
         WHERE expires_at <= NOW()
         RETURNING history_id`,
      );
      for (const r of res.rows || []) {
        pruned.push(String(r.history_id));
      }
    }
    return pruned;
  }

  async function loadQueueJobs() {
    const all = [];
    for (const { ws, pool: p } of getUniqueWorkspaceEntries()) {
      const rows = await queryQueueJobsOnPool(p, splitMode ? ws : null);
      all.push(...rows);
    }
    all.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    return all;
  }

  async function upsertQueueJob(job) {
    if (!job || job.readonly || job.sourceEngine === 'mecoptera' || String(job.id || '').startsWith('run_')) {
      return;
    }
    const now = new Date().toISOString();
    const ws = normWs(job.workspace || 'asoc');
    await getWorkspacePool(ws).query(
      `INSERT INTO case_queue_jobs (
         id, workspace, mode, gpu_profile, template_profile, status, submit_mode,
         enters_approval, dismissed_from_queue, tenant, ticket_number, iris_case_id,
         history_id, exec_id, waiting_url, payload, result, error_info,
         created_by_user_id, created_by_name, created_at, started_at, finished_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, $18::jsonb, $19, $20, $21::timestamptz, $22::timestamptz, $23::timestamptz, $24::timestamptz)
       ON CONFLICT (id) DO UPDATE SET
         workspace = EXCLUDED.workspace,
         mode = EXCLUDED.mode,
         gpu_profile = EXCLUDED.gpu_profile,
         template_profile = EXCLUDED.template_profile,
         status = EXCLUDED.status,
         submit_mode = EXCLUDED.submit_mode,
         enters_approval = EXCLUDED.enters_approval,
         dismissed_from_queue = EXCLUDED.dismissed_from_queue,
         tenant = EXCLUDED.tenant,
         ticket_number = EXCLUDED.ticket_number,
         iris_case_id = EXCLUDED.iris_case_id,
         history_id = EXCLUDED.history_id,
         exec_id = EXCLUDED.exec_id,
         waiting_url = EXCLUDED.waiting_url,
         payload = EXCLUDED.payload,
         result = EXCLUDED.result,
         error_info = EXCLUDED.error_info,
         created_by_user_id = EXCLUDED.created_by_user_id,
         created_by_name = EXCLUDED.created_by_name,
         started_at = EXCLUDED.started_at,
         finished_at = EXCLUDED.finished_at,
         updated_at = EXCLUDED.updated_at`,
      [
        String(job.id),
        ws,
        String(job.mode || 'reporting'),
        String(job.gpuProfile || 'a30'),
        String(job.templateProfile || ws),
        String(job.status || 'queued'),
        String(job.submitMode || 'sequential'),
        Boolean(job.entersApproval),
        Boolean(job.dismissedFromQueue),
        job.tenant || null,
        job.ticketNumber || null,
        job.irisCaseId || null,
        job.historyId || null,
        job.execId || null,
        job.waitingUrl || null,
        JSON.stringify(job.payload || {}),
        job.result ? JSON.stringify(job.result) : null,
        job.errorInfo ? JSON.stringify(job.errorInfo) : null,
        job.createdByUserId || null,
        job.createdByName || null,
        asIso(job.createdAt, now),
        job.startedAt ? asIso(job.startedAt) : null,
        job.finishedAt ? asIso(job.finishedAt) : null,
        asIso(job.updatedAt, now),
      ],
    );
  }

  async function deleteQueueJob(id, ws = null) {
    if (ws) {
      await getWorkspacePool(ws).query('DELETE FROM case_queue_jobs WHERE id = $1', [String(id)]);
      return;
    }
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      await p.query('DELETE FROM case_queue_jobs WHERE id = $1', [String(id)]);
    }
  }

  async function clearQueueJobs(workspace = 'all') {
    const wsRaw = String(workspace || 'all').trim().toLowerCase();
    if (wsRaw === 'all') {
      for (const { pool: p } of getUniqueWorkspaceEntries()) {
        await p.query('DELETE FROM case_queue_jobs');
      }
    } else {
      const ws = normWs(wsRaw);
      await getWorkspacePool(ws).query('DELETE FROM case_queue_jobs WHERE workspace = $1', [ws]);
    }
  }

  async function loadActivityDays() {
    const out = [];
    for (const { pool: p } of getUniqueWorkspaceEntries()) {
      const res = await p.query(
        `SELECT user_id, activity_date, workspace, alerts_submitted, cases_created,
                reviews_completed, review_duration_ms_total, updated_at
         FROM user_activity_days`,
      );
      for (const r of res.rows || []) {
        out.push({
          userId: String(r.user_id),
          activityDate: String(r.activity_date),
          workspace: normWs(r.workspace || 'asoc'),
          alertsSubmitted: Number(r.alerts_submitted) || 0,
          casesCreated: Number(r.cases_created) || 0,
          reviewsCompleted: Number(r.reviews_completed) || 0,
          reviewDurationMsTotal: Number(r.review_duration_ms_total) || 0,
          updatedAt: asIso(r.updated_at),
        });
      }
    }
    return out;
  }

  async function upsertActivityDay(row) {
    const now = new Date().toISOString();
    const ws = normWs(row.workspace || 'asoc');
    await getWorkspacePool(ws).query(
      `INSERT INTO user_activity_days (
         user_id, activity_date, workspace, alerts_submitted, cases_created,
         reviews_completed, review_duration_ms_total, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
       ON CONFLICT (user_id, activity_date, workspace) DO UPDATE SET
         alerts_submitted = GREATEST(user_activity_days.alerts_submitted, EXCLUDED.alerts_submitted),
         cases_created = GREATEST(user_activity_days.cases_created, EXCLUDED.cases_created),
         reviews_completed = GREATEST(user_activity_days.reviews_completed, EXCLUDED.reviews_completed),
         review_duration_ms_total = GREATEST(user_activity_days.review_duration_ms_total, EXCLUDED.review_duration_ms_total),
         updated_at = EXCLUDED.updated_at`,
      [
        String(row.userId),
        String(row.activityDate),
        ws,
        Math.max(0, Number(row.alertsSubmitted) || 0),
        Math.max(0, Number(row.casesCreated) || 0),
        Math.max(0, Number(row.reviewsCompleted) || 0),
        Math.max(0, Number(row.reviewDurationMsTotal) || 0),
        asIso(row.updatedAt, now),
      ],
    );
  }

  async function loadStreakStats() {
    const res = await getCorePool().query(
      `SELECT user_id, best_streak, best_streak_start, best_streak_end, updated_at
       FROM user_streak_stats`,
    );
    return (res.rows || []).map((r) => ({
      userId: String(r.user_id),
      bestStreak: Number(r.best_streak) || 0,
      bestStreakStart: r.best_streak_start || null,
      bestStreakEnd: r.best_streak_end || null,
      updatedAt: asIso(r.updated_at),
    }));
  }

  async function upsertStreakStat(row) {
    const now = new Date().toISOString();
    await getCorePool().query(
      `INSERT INTO user_streak_stats (user_id, best_streak, best_streak_start, best_streak_end, updated_at)
       VALUES ($1, $2, $3, $4, $5::timestamptz)
       ON CONFLICT (user_id) DO UPDATE SET
         best_streak = GREATEST(user_streak_stats.best_streak, EXCLUDED.best_streak),
         best_streak_start = CASE WHEN EXCLUDED.best_streak >= user_streak_stats.best_streak THEN COALESCE(EXCLUDED.best_streak_start, user_streak_stats.best_streak_start) ELSE user_streak_stats.best_streak_start END,
         best_streak_end = CASE WHEN EXCLUDED.best_streak >= user_streak_stats.best_streak THEN COALESCE(EXCLUDED.best_streak_end, user_streak_stats.best_streak_end) ELSE user_streak_stats.best_streak_end END,
         updated_at = EXCLUDED.updated_at`,
      [
        String(row.userId),
        Math.max(0, Number(row.bestStreak) || 0),
        row.bestStreakStart || null,
        row.bestStreakEnd || null,
        asIso(row.updatedAt, now),
      ],
    );
  }

  function startSyncListener(onWorkspaceChange) {
    if (!ownsPools || typeof onWorkspaceChange !== 'function') return () => {};
    ensurePools();
    const { Client } = require('pg');
    const debounceTimers = new Map();

    function scheduleReload(ws, payload) {
      const targetWs = normWs(ws, 'asoc');
      const existing = debounceTimers.get(targetWs);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        debounceTimers.delete(targetWs);
        Promise.resolve(onWorkspaceChange(targetWs, payload)).catch(() => {});
      }, 250);
      if (timer.unref) timer.unref();
      debounceTimers.set(targetWs, timer);
    }

    function attachWorkspaceListener(wsLabel, dbName) {
      let currentClient = null;
      let retryTimer = null;
      let backoffMs = 1000;

      const handle = {
        stop: async () => {
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = null;
          if (currentClient) {
            const c = currentClient;
            currentClient = null;
            try { await c.end(); } catch {}
          }
        },
      };
      syncClients.push(handle);

      async function connectLoop() {
        if (closed) return;
        const cfg = buildPoolConfig(env, dbName);
        delete cfg.max;
        delete cfg.idleTimeoutMillis;
        const client = new Client(cfg);
        currentClient = client;

        client.on('notification', (msg) => {
          if (msg.channel !== 'soc_sync') return;
          const payload = parseJsonValue(msg.payload, {});
          const targetWs = wsLabel !== 'all'
            ? wsLabel
            : normWs(payload?.workspace || 'asoc', 'asoc');
          scheduleReload(targetWs, payload);
        });

        const scheduleReconnect = () => {
          if (closed) return;
          if (currentClient === client) currentClient = null;
          try { client.end().catch(() => {}); } catch {}
          if (retryTimer) return;
          const wait = backoffMs;
          backoffMs = Math.min(backoffMs * 2, 15000);
          retryTimer = setTimeout(() => {
            retryTimer = null;
            connectLoop().catch(() => {});
          }, wait);
          if (retryTimer.unref) retryTimer.unref();
        };

        client.on('error', scheduleReconnect);
        client.on('end', scheduleReconnect);

        try {
          await client.connect();
          await client.query('LISTEN soc_sync');
          backoffMs = 1000;
        } catch {
          scheduleReconnect();
        }
      }

      connectLoop().catch(() => {});
    }

    for (const entry of getUniqueWorkspaceEntries()) {
      attachWorkspaceListener(entry.ws, entry.dbName);
    }

    return () => {
      for (const t of debounceTimers.values()) clearTimeout(t);
      debounceTimers.clear();
    };
  }

  async function close() {
    if (closed) return;
    closed = true;
    for (const handle of syncClients.splice(0, syncClients.length)) {
      await handle.stop().catch(() => {});
    }
    if (!ownsPools) return;
    const ended = new Set();
    for (const p of [corePool, ...Object.values(wsPools)]) {
      if (p && !ended.has(p) && typeof p.end === 'function') {
        ended.add(p);
        await p.end().catch(() => {});
      }
    }
  }

  return {
    query,
    connectWithRetry,
    initSchema,
    loadWorkspaceDomainData,
    loadAllDomainData,
    upsertWorkspaceCounter,
    upsertHistory,
    deleteHistory,
    upsertHistoryRawLog,
    getHistoryRawLog,
    loadRawLogMeta,
    deleteHistoryRawLog,
    pruneExpiredRawLogs,
    upsertApproval,
    deleteApproval,
    upsertRejection,
    deleteRejection,
    loadQueueJobs,
    upsertQueueJob,
    deleteQueueJob,
    clearQueueJobs,
    loadActivityDays,
    upsertActivityDay,
    loadStreakStats,
    upsertStreakStat,
    startSyncListener,
    close,
  };
}

module.exports = {
  SCHEMA_STATEMENTS,
  CORE_SCHEMA_STATEMENTS,
  WORKSPACE_SCHEMA_STATEMENTS,
  hasPostgresConfig,
  hasSplitWorkspaceDbs,
  buildPoolConfig,
  createPostgresBackend,
};
