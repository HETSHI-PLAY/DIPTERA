/* Unified Diptera Server — Static assets + dual-workspace (ASOC & SOC) counters & history API.
 *
 * Fitur backend ringan:
 *   - Whitelist file aplikasi statis + /healthz + /config.js dinamis dari env
 *   - Counter bersama lintas user terpisah per workspace (asoc & soc) di data/counters.json (auto-migrate v1 -> v2)
 *   - Riwayat bersama lintas user terpisah per workspace (metadata + markdown, TANPA raw alert) di data/history.json
 *   - Webhook callback /api/n8n-callback untuk Alpha Reporter v2 (update otomatis walau browser tutup)
 */
'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const numbering = require('./services/numbering.js');
const extract = require('./services/extract.js');
const wazuhService = require('./services/wazuh.js');
const { createQueueWorker } = require('./services/queueWorker.js');
const db = require('./config/db.js');
const auth = require('./middleware/auth.js');

const ROOT = path.resolve(__dirname, '..');

function loadEnvFallback(filePath) {
  if (typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(filePath);
      return;
    } catch {
      return;
    }
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch {
    // .env opsional
  }
}

loadEnvFallback(path.join(ROOT, '.env'));

const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT) || 8787;
const DEFAULT_DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const MAX_HISTORY = 1000;
const MAX_APPROVALS = 1000;
const MAX_REJECTIONS = 500;
const MAX_QUEUE_JOBS = 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_LOG_BODY_BYTES = 10 * 1024 * 1024;
const MAX_RAW_LOG_CHARS = 8 * 1024 * 1024;
const DEFAULT_RAW_LOG_TTL_MS = 24 * 60 * 60 * 1000;
const RAW_LOG_PRUNE_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_APPROVAL_RESUME_TIMEOUT_MS = 45000;
const WORKSPACES = ['asoc', 'soc', 'poc'];

const APP_FILES = {
  '/': 'public/index.html',
  '/index.html': 'public/index.html',
  '/css/styles.css': 'public/css/styles.css',
  '/css/tenants.css': 'public/css/tenants.css',
  '/js/app.js': 'public/js/app.js',
  '/js/extract.js': 'src/services/extract.js',
  '/js/markdown.js': 'src/services/markdown.js',
  '/js/numbering.js': 'src/services/numbering.js',
  '/config.js': 'src/config/config.js',
  '/favicon.svg': 'public/favicon.svg',
  '/favicon.ico': 'public/favicon.svg',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function normalizeWorkspace(val, fallback = 'asoc') {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'soc' || s === 'charlie') return 'soc';
  if (s === 'poc') return 'poc';
  if (s === 'asoc' || s === 'alpha') return 'asoc';
  return fallback;
}

function isLocalHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h === '0.0.0.0';
}

function isVirtualInterface(name) {
  return /^(lo|docker|br-|veth|virbr|vmnet|vboxnet|tun|tap)/i.test(String(name || ''));
}

function lanUrls(port, interfaces) {
  const candidates = [];
  for (const [name, addrs] of Object.entries(interfaces || os.networkInterfaces())) {
    if (isVirtualInterface(name)) continue;
    for (const addr of addrs || []) {
      const family = typeof addr.family === 'string' ? addr.family : addr.family === 4 ? 'IPv4' : 'IPv6';
      if (family !== 'IPv4' || addr.internal) continue;
      candidates.push({ name, url: 'http://' + addr.address + ':' + port });
    }
  }
  candidates.sort((a, b) => Number(!/^(wl|en|eth)/i.test(a.name)) - Number(!/^(wl|en|eth)/i.test(b.name)));
  return candidates.map((c) => c.url);
}

function inContainer() {
  return process.env.IRIS_IN_CONTAINER === '1' || fs.existsSync('/.dockerenv');
}

function parseJsonArray(raw, fallback = []) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(String(raw).trim());
    if (Array.isArray(parsed)) return parsed.map((t) => String(t).trim()).filter(Boolean);
  } catch {}
  return fallback;
}

function parseJsonObject(raw, fallback = {}) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(String(raw).trim());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  return fallback;
}

function parseBoolEnv(val) {
  const s = String(val || '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function parseRewriteResumeMode(val) {
  if (val === undefined || val === null || String(val).trim() === '') return 'port';
  const s = String(val).trim().toLowerCase();
  if (s === 'always' || s === 'all' || s === 'force') return 'always';
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return 'false';
  if (s === 'port') return 'port';
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on' || s === 'localhost' || s === 'auto') return 'auto';
  return 'port';
}

function parseHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

function execIdFromResumeUrl(rawUrl) {
  const m = String(rawUrl || '').match(/\/(?:webhook-waiting|form-waiting)\/([^/?#]+)/);
  return m ? m[1] : null;
}

function isHostAllowed(urlObj, allowedHosts) {
  if (!Array.isArray(allowedHosts) || !allowedHosts.length) return true;
  const host = String(urlObj.host || '').toLowerCase();
  const hostname = String(urlObj.hostname || '').toLowerCase();
  return allowedHosts.includes(host) || allowedHosts.includes(hostname);
}

function resolveResumeUrl(rawUrl, wsBaseUrl, rewriteMode, extraBaseUrls = []) {
  const u = parseHttpUrl(rawUrl);
  if (!u) return null;
  const mode = rewriteMode === true
    ? 'auto'
    : (rewriteMode === false || rewriteMode === 'false' || !rewriteMode ? 'false' : String(rewriteMode));
  if (mode === 'false') return u.toString();

  const candidates = [wsBaseUrl, ...(Array.isArray(extraBaseUrls) ? extraBaseUrls : [])]
    .map(parseHttpUrl)
    .filter(Boolean);
  if (!candidates.length) return u.toString();

  if (mode === 'always') {
    const b = candidates[0];
    u.protocol = b.protocol;
    u.host = b.host;
    return u.toString();
  }

  const targetHost = u.hostname.toLowerCase();
  const sameHost = candidates.find(
    (b) => b.hostname.toLowerCase() === targetHost && b.host.toLowerCase() !== u.host.toLowerCase(),
  );
  if (sameHost) {
    u.protocol = sameHost.protocol;
    u.host = sameHost.host;
    return u.toString();
  }

  if (mode === 'auto' && isLocalHostname(u.hostname)) {
    const remote = candidates.find((b) => !isLocalHostname(b.hostname));
    if (remote) {
      u.protocol = remote.protocol;
      u.host = remote.host;
    }
  }
  return u.toString();
}

function sendWebhookResume({ url, method = 'POST', payload = {}, timeoutMs = DEFAULT_APPROVAL_RESUME_TIMEOUT_MS, allowInsecureTls = false }) {
  return new Promise((resolve, reject) => {
    const target = parseHttpUrl(url);
    if (!target) {
      return reject(Object.assign(new Error('resumeUrl tidak valid'), { status: 400 }));
    }
    const httpMethod = String(method || 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST';
    let bodyBuf = null;
    const headers = {
      'user-agent': 'diptera-approval-proxy',
    };

    if (httpMethod === 'GET') {
      const queryKeys = [
        'approvalId',
        'decision',
        'approved',
        'status',
        'approvalStatus',
        'reason',
        'decidedBy',
        'decidedAt',
        'workspace',
        'caseId',
        'jobId',
      ];
      for (const k of queryKeys) {
        if (payload[k] !== undefined && payload[k] !== null && payload[k] !== '') {
          target.searchParams.set(k, String(payload[k]));
        }
      }
    } else {
      bodyBuf = Buffer.from(JSON.stringify(payload), 'utf8');
      headers['content-type'] = 'application/json';
      headers['content-length'] = bodyBuf.length;
    }

    const lib = target.protocol === 'https:' ? https : http;
    const reqOpts = {
      method: httpMethod,
      headers,
      timeout: timeoutMs,
    };
    if (target.protocol === 'https:') {
      reqOpts.rejectUnauthorized = !allowInsecureTls;
    }

    const req = lib.request(target, reqOpts, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        if (size < 65536) {
          chunks.push(chunk);
          size += chunk.length;
        }
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8').slice(0, 2000);
        resolve({ statusCode: res.statusCode || 0, body: text });
      });
    });

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Timeout menghubungi webhook n8n (' + timeoutMs + ' ms)'), { status: 504 }));
    });
    req.on('error', (err) => {
      reject(Object.assign(new Error('Gagal menghubungi webhook n8n: ' + err.message), { status: err.status || 502 }));
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function summarizeWebhookErrorBody(rawBody) {
  const raw = String(rawBody || '').trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const parts = [parsed.message, parsed.hint, parsed.error]
        .map((v) => (v == null ? '' : String(v).trim()))
        .filter(Boolean);
      if (parts.length) return parts.join(' — ').slice(0, 240);
    }
  } catch {}
  return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}

function checkApprovalSecret(req, secret, secretHash = '') {
  if (!secret && !secretHash) return true;
  const provided = String(req.headers['x-diptera-secret'] || '').trim();
  if (!provided) return false;
  if (secretHash) {
    return auth.verifyApiSecretHash(provided, secretHash);
  }
  if (provided.length !== secret.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(secret));
}

function parseEnvConfig(env = process.env) {
  const defaultWorkspace = normalizeWorkspace(env.DEFAULT_WORKSPACE, 'asoc');

  const asocTenantsDefault = ['wicida', 'instikibali', 'petra', 'praditauniversity', 'sgu', 'ikmicirebon'];
  const socTenantsDefault = ['petra', 'praditauniversity', 'wicida', 'instikibali', 'ikmicirebon', 'sgu'];
  const pocTenantsDefault = ['prasetiyamulya', 'harkatnegeri'];

  const asocTenants = parseJsonArray(env.ASOC_TENANT_OPTIONS || env.TENANT_OPTIONS, asocTenantsDefault);
  const asocTickets = parseJsonObject(env.ASOC_INITIAL_TICKETS || env.INITIAL_TICKETS, {});
  const asocInitMap = parseJsonObject(env.ASOC_INITIAL_TENANTS || env.INITIAL_TENANTS, null);

  const socTenants = parseJsonArray(env.SOC_TENANT_OPTIONS, socTenantsDefault);
  const socTickets = parseJsonObject(env.SOC_INITIAL_TICKETS, {});
  const socInitMap = parseJsonObject(env.SOC_INITIAL_TENANTS, null);

  const asoc = {
    baseUrl: String(env.ASOC_N8N_BASE_URL || env.N8N_BASE_URL || 'http://10.20.100.65:5678').trim().replace(/\/+$/, ''),
    webhookBaseUrl: String(env.ASOC_WEBHOOK_BASE_URL || env.N8N_WEBHOOK_BASE_URL || '').trim().replace(/\/+$/, ''),
    formPath: String(env.ASOC_FORM_PATH || env.DIPTERA_FORM_PATH || 'alpha-form').trim(),
    irisBaseUrl: String(env.ASOC_IRIS_BASE_URL || env.IRIS_BASE_URL || 'https://10.20.100.66').trim().replace(/\/+$/, ''),
    callbackUrl: String(env.ASOC_CALLBACK_URL || env.DIPTERA_CALLBACK_URL || '').trim(),
    caseIdMode: String(env.ASOC_CASE_ID_MODE || env.CASE_ID_MODE || 'auto_iris').trim() === 'manual' ? 'manual' : 'auto_iris',
    initialCaseId: String(env.ASOC_INITIAL_CASE_ID || env.INITIAL_CASE_ID || '').trim() || null,
    tenantOptions: asocInitMap ? Object.keys(asocInitMap).map((t) => String(t).trim()).filter(Boolean) : asocTenants,
    initialTickets: asocInitMap || asocTickets,
  };

  const soc = {
    baseUrl: String(env.SOC_N8N_BASE_URL || 'http://10.20.100.134:5678').trim().replace(/\/+$/, ''),
    webhookBaseUrl: String(env.SOC_WEBHOOK_BASE_URL || '').trim().replace(/\/+$/, ''),
    formPath: String(env.SOC_FORM_PATH || 'Job-Creator').trim(),
    irisBaseUrl: String(env.SOC_IRIS_BASE_URL || '').trim().replace(/\/+$/, ''),
    callbackUrl: String(env.SOC_CALLBACK_URL || '').trim(),
    caseIdMode: 'manual',
    initialCaseId: String(env.SOC_INITIAL_CASE_ID || '').trim() || null,
    tenantOptions: socInitMap ? Object.keys(socInitMap).map((t) => String(t).trim()).filter(Boolean) : socTenants,
    initialTickets: socInitMap || socTickets,
  };

  const pocTenants = parseJsonArray(env.POC_TENANT_OPTIONS, pocTenantsDefault);
  const pocTickets = parseJsonObject(env.POC_INITIAL_TICKETS, {});
  const pocInitMap = parseJsonObject(env.POC_INITIAL_TENANTS, null);

  const poc = {
    baseUrl: String(env.POC_N8N_BASE_URL || env.ASOC_N8N_BASE_URL || env.N8N_BASE_URL || 'http://10.20.100.65:5678').trim().replace(/\/+$/, ''),
    webhookBaseUrl: String(env.POC_WEBHOOK_BASE_URL || env.ASOC_WEBHOOK_BASE_URL || env.N8N_WEBHOOK_BASE_URL || '').trim().replace(/\/+$/, ''),
    formPath: String(env.POC_FORM_PATH || env.ASOC_FORM_PATH || 'alpha-form').trim(),
    irisBaseUrl: String(env.POC_IRIS_BASE_URL || env.ASOC_IRIS_BASE_URL || env.IRIS_BASE_URL || 'https://10.20.100.66').trim().replace(/\/+$/, ''),
    callbackUrl: String(env.POC_CALLBACK_URL || env.ASOC_CALLBACK_URL || env.DIPTERA_CALLBACK_URL || '').trim(),
    caseIdMode: String(env.POC_CASE_ID_MODE || env.ASOC_CASE_ID_MODE || 'auto_iris').trim() === 'manual' ? 'manual' : 'auto_iris',
    initialCaseId: String(env.POC_INITIAL_CASE_ID || '').trim() || null,
    tenantOptions: pocInitMap ? Object.keys(pocInitMap).map((t) => String(t).trim()).filter(Boolean) : pocTenants,
    initialTickets: pocInitMap || pocTickets,
  };

  const approvalAllowedHosts = String(env.APPROVAL_ALLOWED_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  const hasPgConfig = db.hasPostgresConfig(env);
  const authExplicit = env.AUTH_ENABLED !== undefined && String(env.AUTH_ENABLED).trim() !== '';
  const authEnabled = authExplicit ? parseBoolEnv(env.AUTH_ENABLED) : hasPgConfig;

  return {
    defaultWorkspace,
    publicUrl: String(env.DIPTERA_PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    approvalSecret: String(env.APPROVAL_API_SECRET || '').trim(),
    approvalSecretHash: String(env.APPROVAL_API_SECRET_HASH || '').trim(),
    approvalAllowedHosts,
    approvalRewriteResumeHost: parseRewriteResumeMode(env.APPROVAL_REWRITE_RESUME_HOST),
    approvalAllowInsecureTls: parseBoolEnv(env.APPROVAL_ALLOW_INSECURE_TLS),
    approvalResumeTimeoutMs: Math.max(2000, Number(env.APPROVAL_RESUME_TIMEOUT_MS) || DEFAULT_APPROVAL_RESUME_TIMEOUT_MS),
    hasPgConfig,
    authEnabled,
    sessionTtlHours: Math.max(1, Number(env.SESSION_TTL_HOURS) || 168),
    cookieSecure: parseBoolEnv(env.COOKIE_SECURE),
    adminUsername: String(env.ADMIN_USERNAME || 'admin').trim() || 'admin',
    adminDisplayName: String(env.ADMIN_DISPLAY_NAME || 'Administrator').trim() || 'Administrator',
    gpuUrls: {
      a30: String(env.OLLAMA_A30_URL || 'http://10.20.100.10:11434').trim().replace(/\/+$/, ''),
      gtx: String(env.OLLAMA_GTX_URL || 'http://192.168.30.178:11434').trim().replace(/\/+$/, ''),
    },
    irisClassificationWebhookPath: String(env.IRIS_CLASSIFICATION_WEBHOOK_PATH || 'diptera-iris-classification').trim().replace(/^\/+|\/+$/g, '') || 'diptera-iris-classification',
    irisClassificationWebhookUrl: String(env.IRIS_CLASSIFICATION_WEBHOOK_URL || '').trim().replace(/\/+$/, ''),
    wazuh: {
      indexerUrl: String(env.WAZUH_INDEXER_URL || '').trim().replace(/\/+$/, ''),
      username: String(env.WAZUH_USERNAME || '').trim(),
      password: String(env.WAZUH_PASSWORD || ''),
      indexPattern: String(env.WAZUH_INDEX_PATTERN || 'wazuh-alerts-*').trim() || 'wazuh-alerts-*',
      verifyTls: parseBoolEnv(env.WAZUH_VERIFY_TLS),
    },
    mecopteraPeerUrl: String(env.MECOPTERA_PEER_URL || '').trim().replace(/\/+$/, ''),
    peerInternalSecret: String(env.PEER_INTERNAL_SECRET || '').trim(),
    workspaces: { asoc, soc, poc },
  };
}

const CLASSIFICATION_ALIASES = {
  'true positive': 'True Positive',
  tp: 'True Positive',
  'true positive with impact': 'True Positive',
  'tp with impact': 'True Positive',
  'true positive without impact': 'True Positive',
  'tp without impact': 'True Positive',
  'false positive': 'False Positive',
  fp: 'False Positive',
};

function normalizeClassificationValue(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return CLASSIFICATION_ALIASES[s] || null;
}

function classificationToIrisStatusId(cls) {
  const norm = normalizeClassificationValue(cls);
  if (norm === 'False Positive') return 1;
  return 3;
}

function rewriteMarkdownClassification(markdown, nextCls) {
  const md = String(markdown || '');
  const norm = normalizeClassificationValue(nextCls);
  if (!md || !norm) return md;
  const isFp = norm === 'False Positive';
  const nextShort = isFp ? 'FP' : 'TP';

  let out = md.replace(
    /(\|\s*\*\*Klasifikasi\*\*\s*\|\s*)([^|\r\n]+?)(\s*(?:\||\r?\n|$))/gi,
    (_, p1, _old, p3) => `${p1}${norm}${p3}`,
  );
  out = out.replace(
    /(\|\s*Klasifikasi(?:\s+Final)?\s*\|\s*)([^|\r\n]+?)(\s*(?:\||\r?\n|$))/gi,
    (_, p1, _old, p3) => `${p1}${norm}${p3}`,
  );
  out = out.replace(
    /\b(?:True|False)\s+Positive(?:\s+(?:with|without)\s+impact)?\b/gi,
    norm,
  );
  out = out.replace(/\(\s*(?:TP|FP)\s*\)/g, `(${nextShort})`);

  if (isFp) {
    out = out.replace(
      /\|\s*Sumber aktivitas terdeteksi pada alert \(diverifikasi (?:True|False) Positive oleh analisis SOC\)\s*\|/gi,
      '| Sumber request teramati (bukan IoC aktif pada klasifikasi False Positive) |',
    );
  } else {
    out = out.replace(
      /\|\s*(?:Bukan IoC pada klasifikasi False Positive; tetap dicatat sebagai sumber request|Sumber request teramati \(bukan IoC aktif pada klasifikasi (?:True|False) Positive\))\s*\|/gi,
      '| Sumber aktivitas terdeteksi pada alert (diverifikasi True Positive oleh analisis SOC) |',
    );
  }
  return out;
}

function countAlertsInRawPayload(rawInput) {
  if (rawInput == null) return 1;
  if (Array.isArray(rawInput)) return rawInput.length > 0 ? rawInput.length : 1;
  if (typeof rawInput === 'object') {
    if (Array.isArray(rawInput.alerts)) return rawInput.alerts.length > 0 ? rawInput.alerts.length : 1;
    if (Array.isArray(rawInput.hits?.hits)) return rawInput.hits.hits.length > 0 ? rawInput.hits.hits.length : 1;
    if (Array.isArray(rawInput.items)) return rawInput.items.length > 0 ? rawInput.items.length : 1;
    return 1;
  }
  const text = String(rawInput).trim();
  if (!text) return 1;
  try {
    const parsed = JSON.parse(text);
    return countAlertsInRawPayload(parsed);
  } catch {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let objCount = 0;
    for (const line of lines) {
      if (line.startsWith('{')) {
        try {
          JSON.parse(line);
          objCount += 1;
        } catch {}
      }
    }
    return objCount > 0 ? objCount : 1;
  }
}

function inferAlertCountFromMarkdown(md) {
  const text = String(md || '');
  if (!text) return 1;
  const rowMatch = text.match(/\|\s*(?:\*\*)?(?:Jumlah\s+(?:Alert|Event)|Total\s+(?:Alert|Event))\s*(?:\*\*)?\s*\|\s*(\d+)/i);
  if (rowMatch) {
    const n = Number(rowMatch[1]);
    if (Number.isFinite(n) && n >= 1 && n <= 50000) return n;
  }
  const matches = Array.from(text.matchAll(/\b(\d+)\s+(?:event|alert)\b/gi))
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 50000);
  if (matches.length) {
    return Math.max(...matches);
  }
  return 1;
}

const WIB_OFFSET_MS = 7 * 3600 * 1000;
const WIB_DAY_LABELS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function toWibDateKey(isoOrMs = Date.now()) {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(String(isoOrMs || ''));
  const baseMs = Number.isFinite(ms) ? ms : Date.now();
  const d = new Date(baseMs + WIB_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateKeyUtcNoonMs(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || '').trim());
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function shiftWibDateKey(dateKey, deltaDays) {
  const noon = parseDateKeyUtcNoonMs(dateKey);
  if (!Number.isFinite(noon)) return toWibDateKey();
  const d = new Date(noon + deltaDays * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function wibDayOfWeek(dateKey) {
  const noon = parseDateKeyUtcNoonMs(dateKey);
  if (!Number.isFinite(noon)) return 1;
  return new Date(noon).getUTCDay();
}

function isWibWeekend(dateKey) {
  const d = wibDayOfWeek(dateKey);
  return d === 0 || d === 6;
}

function wibPeriodRange(period = 'all', nowMs = Date.now()) {
  const p = String(period || 'all').trim().toLowerCase();
  const todayKey = toWibDateKey(nowMs);
  if (p === 'today' || p === 'hari_ini') {
    return { period: 'today', startKey: todayKey, endKey: todayKey };
  }
  if (p === '7d') {
    return { period: '7d', startKey: shiftWibDateKey(todayKey, -6), endKey: todayKey };
  }
  if (p === '30d') {
    return { period: '30d', startKey: shiftWibDateKey(todayKey, -29), endKey: todayKey };
  }
  if (p === 'week' || p === 'minggu') {
    const dow = wibDayOfWeek(todayKey);
    const diffToMon = dow === 0 ? -6 : 1 - dow;
    return { period: 'week', startKey: shiftWibDateKey(todayKey, diffToMon), endKey: todayKey };
  }
  if (p === 'month' || p === 'bulan') {
    return { period: 'month', startKey: `${todayKey.slice(0, 7)}-01`, endKey: todayKey };
  }
  if (p === 'year' || p === 'tahun') {
    return { period: 'year', startKey: `${todayKey.slice(0, 4)}-01-01`, endKey: todayKey };
  }
  return { period: 'all', startKey: null, endKey: null };
}

function onlyWeekendBetween(prevKey, currKey) {
  let cursor = shiftWibDateKey(prevKey, 1);
  let steps = 0;
  while (cursor < currKey && steps < 4000) {
    if (!isWibWeekend(cursor)) return false;
    cursor = shiftWibDateKey(cursor, 1);
    steps += 1;
  }
  return cursor === currKey;
}

function computeWeekdayStreak(activeDateKeys, todayWibKey = toWibDateKey(), persistedBest = 0) {
  const validKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || ''));
  const todayKey = validKey(todayWibKey) ? String(todayWibKey) : toWibDateKey();
  const activeSet = new Set(
    Array.from(activeDateKeys || [])
      .map((k) => String(k || '').trim())
      .filter((k) => validKey(k) && k <= todayKey),
  );
  const sorted = Array.from(activeSet).sort();

  let bestComputed = 0;
  let bestStart = null;
  let bestEnd = null;
  let runLen = 0;
  let runStart = null;
  let prev = null;

  for (const dk of sorted) {
    if (!prev) {
      runLen = 1;
      runStart = dk;
    } else if (onlyWeekendBetween(prev, dk)) {
      runLen += 1;
    } else {
      runLen = 1;
      runStart = dk;
    }
    if (runLen >= bestComputed) {
      bestComputed = runLen;
      bestStart = runStart;
      bestEnd = dk;
    }
    prev = dk;
  }

  let currentStreak = 0;
  const activeToday = activeSet.has(todayKey);
  let cursor = todayKey;

  if (!activeToday) {
    cursor = shiftWibDateKey(todayKey, -1);
    let skipGuard = 0;
    while (skipGuard < 7 && isWibWeekend(cursor) && !activeSet.has(cursor)) {
      cursor = shiftWibDateKey(cursor, -1);
      skipGuard += 1;
    }
  }

  let guard = 0;
  while (guard < 4000) {
    if (activeSet.has(cursor)) {
      currentStreak += 1;
      cursor = shiftWibDateKey(cursor, -1);
    } else if (isWibWeekend(cursor)) {
      const lookback = shiftWibDateKey(cursor, -1);
      const lookback2 = isWibWeekend(lookback) ? shiftWibDateKey(lookback, -1) : lookback;
      const hasEarlierInCluster = activeSet.has(lookback) || activeSet.has(lookback2);
      if (!hasEarlierInCluster) break;
      cursor = shiftWibDateKey(cursor, -1);
    } else {
      break;
    }
    guard += 1;
  }

  let streakStatus = 'broken';
  if (activeToday) {
    streakStatus = 'lit';
  } else if (currentStreak > 0) {
    streakStatus = isWibWeekend(todayKey) ? 'lit' : 'pending_today';
  }

  const dowToday = wibDayOfWeek(todayKey);
  const diffToMon = dowToday === 0 ? -6 : 1 - dowToday;
  const monKey = shiftWibDateKey(todayKey, diffToMon);
  const weekStrip = [];
  for (let i = 0; i < 7; i += 1) {
    const dk = shiftWibDateKey(monKey, i);
    const wd = wibDayOfWeek(dk);
    weekStrip.push({
      dateKey: dk,
      label: WIB_DAY_LABELS[wd],
      isWeekend: wd === 0 || wd === 6,
      isToday: dk === todayKey,
      isFuture: dk > todayKey,
      active: activeSet.has(dk),
    });
  }

  const bestStreak = Math.max(bestComputed, Math.max(0, Number(persistedBest) || 0));
  return {
    todayKey,
    currentStreak,
    bestStreak,
    bestComputed,
    bestStart,
    bestEnd,
    activeToday,
    streakStatus,
    activeDatesCount: sorted.length,
    weekStrip,
  };
}

function extractSummaryFromMarkdown(md) {
  const text = String(md || '');
  if (!text.trim()) return null;
  const m = text.match(/(?:##\s*)?\*{0,2}\s*1\.\s*RINGKASAN INSIDEN\s*\*{0,2}\s*\r?\n+([\s\S]*?)(?:\r?\n-{3,}|\r?\n(?:##\s*)?\*{0,2}\s*2\.)/i);
  let sum = m && m[1] && m[1].trim() ? m[1].trim() : text.slice(0, 600);
  sum = sum.replace(/[*_`~]/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1').trim();
  if (sum.length > 600) {
    sum = sum.slice(0, 600);
    const sp = sum.lastIndexOf(' ');
    if (sp > 0) sum = sum.slice(0, sp);
    sum += '...';
  }
  return sum || null;
}

function severityRank(sev) {
  const s = String(sev || '').trim().toUpperCase();
  if (s === 'CRITICAL') return 4;
  if (s === 'HIGH') return 3;
  if (s === 'MEDIUM') return 2;
  if (s === 'LOW') return 1;
  return 0;
}

function normalizeCaseIdValue(val) {
  if (val == null) return null;
  const s = String(val).trim();
  if (!s || /^auto$/i.test(s) || /^n\/a$/i.test(s)) return null;
  return s.startsWith('#') ? s : (/^\d+$/.test(s) ? '#' + s : s);
}

function numericTail(val) {
  const n = numbering.lastNumber(val);
  return n ? n.value : null;
}

function shouldAdvance(currentVal, candidateVal, force) {
  if (!candidateVal) return false;
  if (force) return true;
  if (!currentVal) return true;
  const curNum = numericTail(currentVal);
  const nextNum = numericTail(candidateVal);
  if (curNum == null || nextNum == null) return true;
  return nextNum >= curNum;
}

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = filePath + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2, 7) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function createStore(dataDir = DEFAULT_DATA_DIR, env = process.env, storeOpts = {}) {
  const countersPath = path.join(dataDir, 'counters.json');
  const historyPath = path.join(dataDir, 'history.json');
  const historyLogsPath = path.join(dataDir, 'history-logs.json');
  const approvalsPath = path.join(dataDir, 'approvals.json');
  const rejectionsPath = path.join(dataDir, 'rejections.json');
  const settingsPath = path.join(dataDir, 'workspace-settings.json');
  const queueJobsPath = path.join(dataDir, 'queue-jobs.json');
  const statsActivityPath = path.join(dataDir, 'stats-activity.json');
  const rawLogTtlMsRaw = Number(env.RAW_LOG_TTL_MS);
  const rawLogTtlHoursRaw = Number(env.RAW_LOG_TTL_HOURS);
  const rawLogTtlMs = (Number.isFinite(rawLogTtlMsRaw) && rawLogTtlMsRaw > 0)
    ? rawLogTtlMsRaw
    : ((Number.isFinite(rawLogTtlHoursRaw) && rawLogTtlHoursRaw > 0) ? rawLogTtlHoursRaw * 3600 * 1000 : DEFAULT_RAW_LOG_TTL_MS);
  const envCfg = parseEnvConfig(env);
  const pgBackend = storeOpts.pgBackend !== undefined
    ? storeOpts.pgBackend
    : (envCfg.hasPgConfig ? db.createPostgresBackend({ env }) : null);
  const ownsPgBackend = Boolean(pgBackend && storeOpts.pgBackend === undefined);

  if (!pgBackend) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  function defaultWorkspaceCounters(ws) {
    const cfg = envCfg.workspaces[ws];
    const tickets = {};
    for (const [k, v] of Object.entries(cfg.initialTickets || {})) {
      const key = String(k).trim();
      const val = String(v ?? '').trim();
      if (key && val) tickets[key] = val;
    }
    return {
      lastIrisCaseId: normalizeCaseIdValue(cfg.initialCaseId),
      ticketsByTenant: tickets,
      tenants: Array.from(new Set([...(cfg.tenantOptions || []), ...Object.keys(tickets)])),
      updatedAt: new Date().toISOString(),
      updatedBy: 'seed',
    };
  }

  function mergeWorkspaceCounters(ws, rawBucket) {
    const base = defaultWorkspaceCounters(ws);
    if (!rawBucket || typeof rawBucket !== 'object') return base;
    const mergedTickets = { ...base.ticketsByTenant, ...(rawBucket.ticketsByTenant || {}) };
    const mergedTenants = Array.isArray(rawBucket.tenants) && rawBucket.tenants.length
      ? rawBucket.tenants.map((t) => String(t).trim()).filter(Boolean)
      : base.tenants;
    return {
      lastIrisCaseId: rawBucket.lastIrisCaseId !== undefined ? normalizeCaseIdValue(rawBucket.lastIrisCaseId) : base.lastIrisCaseId,
      ticketsByTenant: mergedTickets,
      tenants: Array.from(new Set([...mergedTenants, ...Object.keys(mergedTickets)])),
      updatedAt: rawBucket.updatedAt || base.updatedAt,
      updatedBy: rawBucket.updatedBy || 'persisted',
    };
  }

  function readLegacyJsonCounters() {
    try {
      const raw = fs.readFileSync(countersPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === 2 && (parsed.asoc || parsed.soc || parsed.poc)) {
        return {
          version: 2,
          asoc: mergeWorkspaceCounters('asoc', parsed.asoc),
          soc: mergeWorkspaceCounters('soc', parsed.soc),
          poc: mergeWorkspaceCounters('poc', parsed.poc),
        };
      }
      const migrated = {
        version: 2,
        asoc: mergeWorkspaceCounters('asoc', parsed),
        soc: defaultWorkspaceCounters('soc'),
        poc: defaultWorkspaceCounters('poc'),
      };
      migrated.asoc.updatedBy = 'migrated-v1';
      return migrated;
    } catch {
      return null;
    }
  }

  function loadCounters() {
    const existing = readLegacyJsonCounters();
    if (existing) {
      if (existing.asoc?.updatedBy === 'migrated-v1' && !pgBackend) {
        atomicWriteJson(countersPath, existing);
      }
      return existing;
    }
    const seeded = {
      version: 2,
      asoc: defaultWorkspaceCounters('asoc'),
      soc: defaultWorkspaceCounters('soc'),
      poc: defaultWorkspaceCounters('poc'),
    };
    if (!pgBackend) atomicWriteJson(countersPath, seeded);
    return seeded;
  }

  function normalizeHistoryItems(list) {
    if (!Array.isArray(list)) return [];
    return list.map((item) => ({
      ...item,
      workspace: normalizeWorkspace(item.workspace, 'asoc'),
      sourceEngine: item.sourceEngine || (String(item.id || '').startsWith('run_') ? 'mecoptera' : 'diptera'),
    }));
  }

  function normalizeApprovalItems(list) {
    if (!Array.isArray(list)) return [];
    const allowedStatus = new Set(['pending', 'approved', 'denied', 'revised', 'expired', 'deleted', 'cancelled']);
    return list.map((item) => {
      const rawStatus = item.status === 'rejected' ? 'denied' : item.status;
      const status = allowedStatus.has(rawStatus) ? rawStatus : 'pending';
      const sourceEngine = item.sourceEngine || ((String(item.jobId || '').startsWith('run_') || (!item.resumeUrl && String(item.id || '').startsWith('apr_20'))) ? 'mecoptera' : 'diptera');
      return {
        ...item,
        workspace: normalizeWorkspace(item.workspace, 'asoc'),
        status,
        sourceEngine,
        isExpired: Boolean(item.isExpired || status === 'expired'),
      };
    });
  }

  function normalizeRejectionItems(list) {
    if (!Array.isArray(list)) return [];
    const allowedStatus = new Set(['open', 'acknowledged', 'resolved']);
    return list.map((item) => ({
      ...item,
      workspace: normalizeWorkspace(item.workspace, 'asoc'),
      status: allowedStatus.has(item.status) ? item.status : 'open',
      sourceEngine: item.sourceEngine || (String(item.jobId || '').startsWith('run_') ? 'mecoptera' : 'diptera'),
    }));
  }

  function loadHistory() {
    try {
      const raw = fs.readFileSync(historyPath, 'utf8');
      return normalizeHistoryItems(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  function loadApprovals() {
    try {
      const raw = fs.readFileSync(approvalsPath, 'utf8');
      return normalizeApprovalItems(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  function loadRejections() {
    try {
      const raw = fs.readFileSync(rejectionsPath, 'utf8');
      return normalizeRejectionItems(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  function normalizeQueueJobItem(item) {
    if (!item || typeof item !== 'object' || !item.id) return null;
    const allowedStatus = new Set(['queued', 'running', 'done', 'error', 'cancelled']);
    const ws = normalizeWorkspace(item.workspace, 'asoc');
    const mode = item.mode === 'repeating' ? 'repeating' : 'reporting';
    return {
      id: String(item.id),
      workspace: ws,
      mode,
      gpuProfile: item.gpuProfile === 'gtx' ? 'gtx' : 'a30',
      templateProfile: item.templateProfile === 'soc' || ws === 'soc' ? 'soc' : 'asoc',
      status: allowedStatus.has(item.status) ? item.status : 'queued',
      submitMode: item.submitMode === 'parallel' ? 'parallel' : 'sequential',
      entersApproval: item.entersApproval !== undefined ? Boolean(item.entersApproval) : (ws === 'asoc' && mode === 'reporting'),
      dismissedFromQueue: Boolean(item.dismissedFromQueue),
      tenant: item.tenant || null,
      ticketNumber: item.ticketNumber || null,
      irisCaseId: item.irisCaseId || null,
      historyId: item.historyId || String(item.id),
      execId: item.execId || null,
      waitingUrl: item.waitingUrl || null,
      payload: item.payload && typeof item.payload === 'object' ? item.payload : {},
      result: item.result && typeof item.result === 'object' ? item.result : null,
      errorInfo: item.errorInfo && typeof item.errorInfo === 'object' ? item.errorInfo : null,
      createdByUserId: item.createdByUserId || null,
      createdByName: item.createdByName || null,
      sourceEngine: item.sourceEngine || (String(item.id || '').startsWith('run_') ? 'mecoptera' : 'diptera'),
      currentStep: item.currentStep || null,
      readonly: Boolean(item.readonly || item.sourceEngine === 'mecoptera' || String(item.id || '').startsWith('run_')),
      createdAt: item.createdAt || new Date().toISOString(),
      startedAt: item.startedAt || null,
      finishedAt: item.finishedAt || null,
      updatedAt: item.updatedAt || new Date().toISOString(),
    };
  }

  function normalizeQueueJobs(list) {
    if (!Array.isArray(list)) return [];
    return list.map(normalizeQueueJobItem).filter(Boolean);
  }

  function loadQueueJobsFromFile() {
    try {
      const raw = fs.readFileSync(queueJobsPath, 'utf8');
      return normalizeQueueJobs(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  function loadSavedSettings() {
    const empty = {
      publicUrl: undefined,
      approvalRewriteMode: undefined,
      gpuUrls: {},
      irisClassificationWebhookUrl: undefined,
      wazuh: {},
      workspaces: { asoc: {}, soc: {}, poc: {} },
      updatedAt: null,
      updatedBy: null,
    };
    try {
      const raw = fs.readFileSync(settingsPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return empty;
      return {
        publicUrl: typeof parsed.publicUrl === 'string' ? parsed.publicUrl : undefined,
        approvalRewriteMode: typeof parsed.approvalRewriteMode === 'string' ? parsed.approvalRewriteMode : undefined,
        gpuUrls: parsed.gpuUrls && typeof parsed.gpuUrls === 'object' ? { ...parsed.gpuUrls } : {},
        irisClassificationWebhookUrl: typeof parsed.irisClassificationWebhookUrl === 'string' ? parsed.irisClassificationWebhookUrl : undefined,
        wazuh: parsed.wazuh && typeof parsed.wazuh === 'object' ? { ...parsed.wazuh } : {},
        workspaces: {
          asoc: parsed.workspaces?.asoc && typeof parsed.workspaces.asoc === 'object' ? { ...parsed.workspaces.asoc } : {},
          soc: parsed.workspaces?.soc && typeof parsed.workspaces.soc === 'object' ? { ...parsed.workspaces.soc } : {},
          poc: parsed.workspaces?.poc && typeof parsed.workspaces.poc === 'object' ? { ...parsed.workspaces.poc } : {},
        },
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        updatedBy: typeof parsed.updatedBy === 'string' ? parsed.updatedBy : null,
      };
    } catch {
      return empty;
    }
  }

  let savedSettings = loadSavedSettings();

  function validateOptionalHttpUrl(raw, label, { allowEmpty = true } = {}) {
    const s = String(raw ?? '').trim();
    if (!s) {
      if (allowEmpty) return '';
      throw Object.assign(new Error(label + ' tidak boleh kosong'), { status: 400 });
    }
    if (!parseHttpUrl(s)) {
      throw Object.assign(new Error(label + ' harus diawali http:// atau https:// yang valid'), { status: 400 });
    }
    return s.replace(/\/+$/, '');
  }

  function getWorkspaceSettings() {
    const liveEnv = parseEnvConfig(env);
    const buildWs = (ws) => {
      const ov = (savedSettings.workspaces && savedSettings.workspaces[ws]) || {};
      const base = liveEnv.workspaces[ws];
      return {
        baseUrl: ov.baseUrl !== undefined ? ov.baseUrl : base.baseUrl,
        webhookBaseUrl: ov.webhookBaseUrl !== undefined ? ov.webhookBaseUrl : base.webhookBaseUrl,
        formPath: ov.formPath !== undefined ? ov.formPath : base.formPath,
        irisBaseUrl: ov.irisBaseUrl !== undefined ? ov.irisBaseUrl : base.irisBaseUrl,
        callbackUrl: ov.callbackUrl !== undefined ? ov.callbackUrl : base.callbackUrl,
        caseIdMode: (ws === 'asoc' || ws === 'poc')
          ? ((ov.caseIdMode !== undefined ? ov.caseIdMode : base.caseIdMode) === 'manual' ? 'manual' : 'auto_iris')
          : 'manual',
      };
    };
    const gpuOv = savedSettings.gpuUrls || {};
    const wOv = savedSettings.wazuh || {};
    const wEnv = liveEnv.wazuh || {};
    const effWazuhUrl = wOv.indexerUrl !== undefined ? wOv.indexerUrl : (wEnv.indexerUrl || '');
    const effWazuhUser = wOv.username !== undefined ? wOv.username : (wEnv.username || '');
    const effWazuhPass = wOv.password !== undefined ? wOv.password : (wEnv.password || '');
    const effWazuhPattern = wOv.indexPattern !== undefined ? wOv.indexPattern : (wEnv.indexPattern || 'wazuh-alerts-*');
    const effWazuhTls = wOv.verifyTls !== undefined ? Boolean(wOv.verifyTls) : Boolean(wEnv.verifyTls);
    const effTenantIndexers = wazuhService.normalizeTenantIndexers(wOv.tenantIndexers, { fallbackToDefault: true });
    const effTenantGroups = wazuhService.normalizeTenantGroups(wOv.tenantGroups, effTenantIndexers);
    return {
      publicUrl: savedSettings.publicUrl !== undefined ? savedSettings.publicUrl : liveEnv.publicUrl,
      approvalRewriteMode: savedSettings.approvalRewriteMode !== undefined
        ? parseRewriteResumeMode(savedSettings.approvalRewriteMode)
        : liveEnv.approvalRewriteResumeHost,
      gpuUrls: {
        a30: gpuOv.a30 ? gpuOv.a30 : liveEnv.gpuUrls.a30,
        gtx: gpuOv.gtx ? gpuOv.gtx : liveEnv.gpuUrls.gtx,
      },
      irisClassificationWebhookUrl: savedSettings.irisClassificationWebhookUrl !== undefined
        ? savedSettings.irisClassificationWebhookUrl
        : liveEnv.irisClassificationWebhookUrl,
      wazuh: {
        indexerUrl: effWazuhUrl,
        username: effWazuhUser,
        indexPattern: effWazuhPattern || 'wazuh-alerts-*',
        verifyTls: effWazuhTls,
        passwordSet: Boolean(effWazuhPass),
        configured: Boolean(effWazuhUrl),
        tenantIndexers: effTenantIndexers,
        tenantGroups: effTenantGroups,
      },
      updatedAt: savedSettings.updatedAt || null,
      updatedBy: savedSettings.updatedBy || null,
      workspaces: {
        asoc: buildWs('asoc'),
        soc: buildWs('soc'),
        poc: buildWs('poc'),
      },
    };
  }

  function getWazuhRuntimeConfig() {
    const liveEnv = parseEnvConfig(env);
    const wOv = savedSettings.wazuh || {};
    const wEnv = liveEnv.wazuh || {};
    const effTenantIndexers = wazuhService.normalizeTenantIndexers(wOv.tenantIndexers, { fallbackToDefault: true });
    const effTenantGroups = wazuhService.normalizeTenantGroups(wOv.tenantGroups, effTenantIndexers);
    return {
      indexerUrl: wOv.indexerUrl !== undefined ? wOv.indexerUrl : (wEnv.indexerUrl || ''),
      username: wOv.username !== undefined ? wOv.username : (wEnv.username || ''),
      password: wOv.password !== undefined ? wOv.password : (wEnv.password || ''),
      indexPattern: (wOv.indexPattern !== undefined ? wOv.indexPattern : (wEnv.indexPattern || 'wazuh-alerts-*')) || 'wazuh-alerts-*',
      verifyTls: wOv.verifyTls !== undefined ? Boolean(wOv.verifyTls) : Boolean(wEnv.verifyTls),
      tenantIndexers: effTenantIndexers,
      tenantGroups: effTenantGroups,
    };
  }

  function resolveEffectiveResumeTarget(record, payload = {}) {
    const eff = getWorkspaceSettings();
    const recWs = normalizeWorkspace(record.workspace, 'asoc');
    const wsEff = eff.workspaces[recWs] || {};
    const hasExplicitWebhookBase = Boolean(wsEff.webhookBaseUrl);
    const wsBase = wsEff.webhookBaseUrl || wsEff.baseUrl;
    const effectiveMode = hasExplicitWebhookBase && eff.approvalRewriteMode !== 'false'
      ? 'always'
      : eff.approvalRewriteMode;
    const allWsBases = [
      wsEff.webhookBaseUrl,
      wsEff.baseUrl,
      eff.workspaces.asoc?.webhookBaseUrl,
      eff.workspaces.asoc?.baseUrl,
      eff.workspaces.soc?.webhookBaseUrl,
      eff.workspaces.soc?.baseUrl,
      eff.workspaces.poc?.webhookBaseUrl,
      eff.workspaces.poc?.baseUrl,
      payload?.n8nBaseUrl,
    ].filter(Boolean);
    return resolveResumeUrl(record.resumeUrl, wsBase, effectiveMode, allWsBases);
  }

  let counters = pgBackend
    ? { version: 2, asoc: defaultWorkspaceCounters('asoc'), soc: defaultWorkspaceCounters('soc'), poc: defaultWorkspaceCounters('poc') }
    : loadCounters();
  let history = pgBackend ? [] : loadHistory();
  let approvals = pgBackend ? [] : loadApprovals();
  let rejections = pgBackend ? [] : loadRejections();
  let queueJobs = pgBackend ? [] : loadQueueJobsFromFile();
  let queueNotifier = null;
  const activityDaysMap = new Map();
  const streakStatsMap = new Map();

  function activityMapKey(userId, dateKey, ws) {
    return `${userId}|${dateKey}|${normalizeWorkspace(ws, 'asoc')}`;
  }

  function saveStatsActivityFile() {
    if (pgBackend) return;
    atomicWriteJson(statsActivityPath, {
      version: 1,
      activityDays: Array.from(activityDaysMap.values()),
      streakStats: Array.from(streakStatsMap.values()),
    });
  }

  function loadStatsActivityFile() {
    if (pgBackend) return;
    try {
      const raw = fs.readFileSync(statsActivityPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.activityDays)) {
        for (const r of parsed.activityDays) {
          if (!r || !r.userId || !r.activityDate) continue;
          const row = {
            userId: String(r.userId),
            activityDate: String(r.activityDate),
            workspace: normalizeWorkspace(r.workspace, 'asoc'),
            alertsSubmitted: Math.max(0, Number(r.alertsSubmitted) || 0),
            casesCreated: Math.max(0, Number(r.casesCreated) || 0),
            reviewsCompleted: Math.max(0, Number(r.reviewsCompleted) || 0),
            reviewDurationMsTotal: Math.max(0, Number(r.reviewDurationMsTotal) || 0),
            updatedAt: r.updatedAt || new Date().toISOString(),
          };
          activityDaysMap.set(activityMapKey(row.userId, row.activityDate, row.workspace), row);
        }
      }
      if (Array.isArray(parsed?.streakStats)) {
        for (const s of parsed.streakStats) {
          if (!s || !s.userId) continue;
          streakStatsMap.set(String(s.userId), {
            userId: String(s.userId),
            bestStreak: Math.max(0, Number(s.bestStreak) || 0),
            bestStreakStart: s.bestStreakStart || null,
            bestStreakEnd: s.bestStreakEnd || null,
            updatedAt: s.updatedAt || new Date().toISOString(),
          });
        }
      }
    } catch {
      // stats-activity.json opsional
    }
  }

  function persistActivityRow(row) {
    if (pgBackend && typeof pgBackend.upsertActivityDay === 'function') {
      queuePg(() => pgBackend.upsertActivityDay(row));
    } else {
      saveStatsActivityFile();
    }
  }

  function persistStreakRow(row) {
    if (pgBackend && typeof pgBackend.upsertStreakStat === 'function') {
      queuePg(() => pgBackend.upsertStreakStat(row));
    } else {
      saveStatsActivityFile();
    }
  }

  if (!pgBackend) loadStatsActivityFile();
  const rawLogMeta = new Map();
  const rawLogBodies = new Map();

  function isRawLogActive(meta, nowMs = Date.now()) {
    if (!meta || !meta.expiresAt) return false;
    const exp = Date.parse(meta.expiresAt);
    return Number.isFinite(exp) && exp > nowMs;
  }

  function writeJsonRawLogs() {
    if (pgBackend) return;
    atomicWriteJson(historyLogsPath, Array.from(rawLogBodies.values()));
  }

  function loadJsonRawLogs() {
    if (pgBackend) return;
    try {
      const raw = fs.readFileSync(historyLogsPath, 'utf8');
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      const nowMs = Date.now();
      let dropped = false;
      for (const item of arr) {
        if (!item || !item.historyId || typeof item.rawLog !== 'string') continue;
        if (!isRawLogActive(item, nowMs)) {
          dropped = true;
          continue;
        }
        const id = String(item.historyId);
        const rec = {
          historyId: id,
          workspace: normalizeWorkspace(item.workspace, 'asoc'),
          rawLog: item.rawLog,
          sizeBytes: Number(item.sizeBytes) || Buffer.byteLength(item.rawLog, 'utf8'),
          createdAt: item.createdAt || new Date().toISOString(),
          expiresAt: item.expiresAt,
        };
        rawLogBodies.set(id, rec);
        rawLogMeta.set(id, {
          historyId: id,
          workspace: rec.workspace,
          sizeBytes: rec.sizeBytes,
          createdAt: rec.createdAt,
          expiresAt: rec.expiresAt,
        });
      }
      if (dropped) writeJsonRawLogs();
    } catch {
      // history-logs.json opsional
    }
  }

  if (!pgBackend) loadJsonRawLogs();

  function attachRawLogMeta(item) {
    if (!item || typeof item !== 'object') return item;
    const out = { ...item };
    delete out.rawLog;
    delete out.hadRawLog;
    const meta = rawLogMeta.get(item.id);
    if (meta && isRawLogActive(meta)) {
      out.hasRawLog = true;
      out.rawLogExpiresAt = meta.expiresAt;
    } else {
      if (meta) {
        rawLogMeta.delete(item.id);
        if (!pgBackend && rawLogBodies.delete(item.id)) writeJsonRawLogs();
      }
      out.hasRawLog = false;
      out.rawLogExpiresAt = null;
    }
    return out;
  }

  function stageSaveRawLog(historyId, rawLogText, workspace = 'asoc') {
    if (!historyId || typeof rawLogText !== 'string') return null;
    if (!rawLogText.trim()) return null;
    const trimmedLog = rawLogText.length > MAX_RAW_LOG_CHARS
      ? rawLogText.slice(0, MAX_RAW_LOG_CHARS)
      : rawLogText;
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + rawLogTtlMs).toISOString();
    const sizeBytes = Buffer.byteLength(trimmedLog, 'utf8');
    const ws = normalizeWorkspace(workspace, 'asoc');
    const meta = {
      historyId: String(historyId),
      workspace: ws,
      sizeBytes,
      createdAt,
      expiresAt,
    };
    rawLogMeta.set(meta.historyId, meta);
    if (pgBackend) {
      queuePg(() => pgBackend.upsertHistoryRawLog({
        historyId: meta.historyId,
        workspace: ws,
        rawLog: trimmedLog,
        sizeBytes,
        createdAt,
        expiresAt,
      }));
    } else {
      rawLogBodies.set(meta.historyId, { ...meta, rawLog: trimmedLog });
      writeJsonRawLogs();
    }
    return meta;
  }

  function resolveActivityActorId(userId, username, displayName) {
    if (userId && String(userId).trim()) return String(userId).trim();
    const u = String(username || '').trim().toLowerCase();
    if (u) return 'name:' + u;
    const d = String(displayName || '').trim().toLowerCase();
    if (d) return 'name:' + d;
    return null;
  }

  function resolveUserDirectoryMatch(idOrName, usersList = []) {
    const raw = String(idOrName || '').trim();
    if (!raw) return null;
    const low = raw.toLowerCase();
    const withoutPrefix = low.startsWith('name:') ? low.slice(5) : low;
    for (const u of usersList) {
      if (String(u.id) === raw) return u.id;
      if (u.username && String(u.username).trim().toLowerCase() === withoutPrefix) return u.id;
      if (u.displayName && String(u.displayName).trim().toLowerCase() === withoutPrefix) return u.id;
    }
    return raw;
  }

  function updateStreakForUser(userId, extraDateKeys = [], meta = {}) {
    if (!userId) return;
    const dateSet = new Set(extraDateKeys.filter(Boolean));
    for (const row of activityDaysMap.values()) {
      if (row.userId === userId && (row.casesCreated > 0 || row.reviewsCompleted > 0)) {
        dateSet.add(row.activityDate);
      }
    }
    const prev = streakStatsMap.get(userId);
    const st = computeWeekdayStreak(dateSet, toWibDateKey(), prev?.bestStreak || 0);
    if (!prev || st.bestStreak > prev.bestStreak || (!prev.displayName && meta.displayName)) {
      const nextStat = {
        userId,
        username: meta.username || prev?.username || null,
        displayName: meta.displayName || prev?.displayName || null,
        bestStreak: Math.max(prev?.bestStreak || 0, st.bestStreak),
        bestStreakStart: st.bestStart || prev?.bestStreakStart || null,
        bestStreakEnd: st.bestEnd || prev?.bestStreakEnd || null,
        updatedAt: new Date().toISOString(),
      };
      streakStatsMap.set(userId, nextStat);
      persistStreakRow(nextStat);
    }
  }

  function recordCaseActivityFromRecord(rec) {
    if (!rec || (rec.status !== 'done' && rec.status !== 'awaiting_approval' && rec.status !== 'running')) return;
    if (!rec.createdByUserId && !rec.createdByUsername && !rec.createdByName) return;
    const actorId = resolveActivityActorId(rec.createdByUserId, rec.createdByUsername, rec.createdByName);
    if (!actorId) return;
    const ws = normalizeWorkspace(rec.workspace, 'asoc');
    const dateKey = toWibDateKey(rec.createdAt || rec.updatedAt);

    // Count exact totals from current history for this (actor, dateKey, ws) to stay idempotent
    let casesCnt = 0;
    let alertsCnt = 0;
    for (const h of history) {
      if (normalizeWorkspace(h.workspace, 'asoc') !== ws) continue;
      if (toWibDateKey(h.createdAt || h.updatedAt) !== dateKey) continue;
      const hActor = resolveActivityActorId(h.createdByUserId, h.createdByUsername, h.createdByName);
      if (hActor !== actorId) continue;
      if (h.status === 'done' || h.status === 'awaiting_approval') {
        casesCnt += 1;
        alertsCnt += Number(h.alertCount) > 0 ? Number(h.alertCount) : inferAlertCountFromMarkdown(h.markdown);
      }
    }
    if (casesCnt === 0 && (rec.status === 'running' || rec.status === 'done')) {
      casesCnt = rec.status === 'done' ? 1 : 0;
      alertsCnt = Number(rec.alertCount) > 0 ? Number(rec.alertCount) : 1;
    }

    const k = activityMapKey(actorId, dateKey, ws);
    const prev = activityDaysMap.get(k);
    const nextRow = {
      userId: actorId,
      username: rec.createdByUsername || prev?.username || null,
      displayName: rec.createdByName || rec.createdByUsername || prev?.displayName || null,
      activityDate: dateKey,
      workspace: ws,
      alertsSubmitted: Math.max(prev?.alertsSubmitted || 0, alertsCnt),
      casesCreated: Math.max(prev?.casesCreated || 0, casesCnt),
      reviewsCompleted: prev?.reviewsCompleted || 0,
      reviewDurationMsTotal: prev?.reviewDurationMsTotal || 0,
      updatedAt: new Date().toISOString(),
    };
    activityDaysMap.set(k, nextRow);
    persistActivityRow(nextRow);
    if (nextRow.casesCreated > 0) updateStreakForUser(actorId, [dateKey], { username: nextRow.username, displayName: nextRow.displayName });
  }

  function recordReviewActivityFromApproval(appr) {
    if (!appr || !appr.decidedAt || !['approved', 'denied', 'revised'].includes(appr.status)) return;
    const actorId = resolveActivityActorId(appr.decidedByUserId, appr.decidedByUsername, appr.decidedBy);
    if (!actorId) return;
    const ws = normalizeWorkspace(appr.workspace, 'asoc');
    const dateKey = toWibDateKey(appr.decidedAt);

    let revCnt = 0;
    let revDurTotal = 0;
    for (const a of approvals) {
      if (normalizeWorkspace(a.workspace, 'asoc') !== ws) continue;
      if (!a.decidedAt || !['approved', 'denied', 'revised'].includes(a.status)) continue;
      if (toWibDateKey(a.decidedAt) !== dateKey) continue;
      const aActor = resolveActivityActorId(a.decidedByUserId, a.decidedByUsername, a.decidedBy);
      if (aActor !== actorId) continue;
      revCnt += 1;
      const startMs = Date.parse(a.createdAt || '');
      const endMs = Date.parse(a.decidedAt || '');
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        revDurTotal += (endMs - startMs);
      }
    }

    const k = activityMapKey(actorId, dateKey, ws);
    const prev = activityDaysMap.get(k);
    const nextRow = {
      userId: actorId,
      activityDate: dateKey,
      workspace: ws,
      alertsSubmitted: prev?.alertsSubmitted || 0,
      casesCreated: prev?.casesCreated || 0,
      reviewsCompleted: Math.max(prev?.reviewsCompleted || 0, revCnt),
      reviewDurationMsTotal: Math.max(prev?.reviewDurationMsTotal || 0, revDurTotal),
      updatedAt: new Date().toISOString(),
    };
    activityDaysMap.set(k, nextRow);
    persistActivityRow(nextRow);
    if (nextRow.reviewsCompleted > 0) updateStreakForUser(actorId, [dateKey]);
  }

  async function syncActivityBackfillInternal() {
    const grouped = new Map();
    const touch = (userId, dateKey, ws) => {
      const k = activityMapKey(userId, dateKey, ws);
      if (!grouped.has(k)) {
        grouped.set(k, {
          userId,
          activityDate: dateKey,
          workspace: normalizeWorkspace(ws, 'asoc'),
          alertsSubmitted: 0,
          casesCreated: 0,
          reviewsCompleted: 0,
          reviewDurationMsTotal: 0,
        });
      }
      return grouped.get(k);
    };

    for (const h of history) {
      if (h.status !== 'done' && h.status !== 'awaiting_approval') continue;
      const uid = resolveActivityActorId(h.createdByUserId, h.createdByUsername, h.createdByName);
      if (!uid) continue;
      const dk = toWibDateKey(h.createdAt || h.updatedAt);
      const cell = touch(uid, dk, h.workspace);
      cell.casesCreated += 1;
      cell.alertsSubmitted += Number(h.alertCount) > 0 ? Number(h.alertCount) : inferAlertCountFromMarkdown(h.markdown);
    }

    for (const a of approvals) {
      if (!a.decidedAt || !['approved', 'denied', 'revised'].includes(a.status)) continue;
      const uid = resolveActivityActorId(a.decidedByUserId, a.decidedByUsername, a.decidedBy);
      if (!uid) continue;
      const dk = toWibDateKey(a.decidedAt);
      const cell = touch(uid, dk, a.workspace);
      cell.reviewsCompleted += 1;
      const startMs = Date.parse(a.createdAt || '');
      const endMs = Date.parse(a.decidedAt || '');
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        cell.reviewDurationMsTotal += (endMs - startMs);
      }
    }

    const touchedUsers = new Set();
    for (const [k, agg] of grouped.entries()) {
      const prev = activityDaysMap.get(k);
      const merged = {
        userId: agg.userId,
        activityDate: agg.activityDate,
        workspace: agg.workspace,
        alertsSubmitted: Math.max(prev?.alertsSubmitted || 0, agg.alertsSubmitted),
        casesCreated: Math.max(prev?.casesCreated || 0, agg.casesCreated),
        reviewsCompleted: Math.max(prev?.reviewsCompleted || 0, agg.reviewsCompleted),
        reviewDurationMsTotal: Math.max(prev?.reviewDurationMsTotal || 0, agg.reviewDurationMsTotal),
        updatedAt: new Date().toISOString(),
      };
      if (
        !prev ||
        merged.alertsSubmitted > prev.alertsSubmitted ||
        merged.casesCreated > prev.casesCreated ||
        merged.reviewsCompleted > prev.reviewsCompleted
      ) {
        activityDaysMap.set(k, merged);
        if (pgBackend && typeof pgBackend.upsertActivityDay === 'function') {
          await pgBackend.upsertActivityDay(merged);
        }
      }
      touchedUsers.add(agg.userId);
    }
    if (!pgBackend && touchedUsers.size > 0) saveStatsActivityFile();

    for (const uid of touchedUsers) {
      const dateSet = new Set();
      for (const row of activityDaysMap.values()) {
        if (row.userId === uid && (row.casesCreated > 0 || row.reviewsCompleted > 0)) {
          dateSet.add(row.activityDate);
        }
      }
      const prevBest = streakStatsMap.get(uid)?.bestStreak || 0;
      const st = computeWeekdayStreak(dateSet, toWibDateKey(), prevBest);
      if (!streakStatsMap.has(uid) || st.bestStreak > prevBest) {
        const sRow = {
          userId: uid,
          bestStreak: st.bestStreak,
          bestStreakStart: st.bestStart || streakStatsMap.get(uid)?.bestStreakStart || null,
          bestStreakEnd: st.bestEnd || streakStatsMap.get(uid)?.bestStreakEnd || null,
          updatedAt: new Date().toISOString(),
        };
        streakStatsMap.set(uid, sRow);
        if (pgBackend && typeof pgBackend.upsertStreakStat === 'function') {
          await pgBackend.upsertStreakStat(sRow);
        }
      }
    }
    if (!pgBackend && touchedUsers.size > 0) saveStatsActivityFile();
  }

  if (!pgBackend) {
    syncActivityBackfillInternal().catch(() => {});
  }

  const inFlightDecisions = new Set();
  const inFlightRejectionResumes = new Set();
  const pendingDeleteWaiters = new Map();
  let lock = Promise.resolve();
  let pgPending = [];

  function withLock(fn) {
    const run = lock.then(async () => {
      const result = await fn();
      await flushPg();
      return result;
    });
    lock = run.catch(() => {});
    return run;
  }

  function queuePg(fn) {
    if (!pgBackend) return;
    pgPending.push(fn);
  }

  async function flushPg() {
    if (!pgBackend || !pgPending.length) return;
    const tasks = pgPending.splice(0, pgPending.length);
    for (const fn of tasks) {
      await fn();
    }
  }

  let stopSyncListener = null;

  const ready = (async () => {
    if (!pgBackend) return;
    await pgBackend.connectWithRetry();
    await pgBackend.initSchema();
    const dbData = await pgBackend.loadAllDomainData();

    if (Object.keys(dbData.countersByWs).length === 0) {
      const jsonCounters = readLegacyJsonCounters();
      counters = jsonCounters || {
        version: 2,
        asoc: defaultWorkspaceCounters('asoc'),
        soc: defaultWorkspaceCounters('soc'),
        poc: defaultWorkspaceCounters('poc'),
      };
      await pgBackend.upsertWorkspaceCounter('asoc', counters.asoc);
      await pgBackend.upsertWorkspaceCounter('soc', counters.soc);
      await pgBackend.upsertWorkspaceCounter('poc', counters.poc);
    } else {
      counters = {
        version: 2,
        asoc: mergeWorkspaceCounters('asoc', dbData.countersByWs.asoc),
        soc: mergeWorkspaceCounters('soc', dbData.countersByWs.soc),
        poc: mergeWorkspaceCounters('poc', dbData.countersByWs.poc),
      };
      if (!dbData.countersByWs.asoc) await pgBackend.upsertWorkspaceCounter('asoc', counters.asoc);
      if (!dbData.countersByWs.soc) await pgBackend.upsertWorkspaceCounter('soc', counters.soc);
      if (!dbData.countersByWs.poc) await pgBackend.upsertWorkspaceCounter('poc', counters.poc);
    }

    if (dbData.history.length === 0) {
      const jsonHist = loadHistory().slice(0, MAX_HISTORY);
      history = jsonHist;
      for (const h of jsonHist) await pgBackend.upsertHistory(h);
    } else {
      history = normalizeHistoryItems(dbData.history);
    }

    if (dbData.approvals.length === 0) {
      const jsonAppr = loadApprovals().slice(0, MAX_APPROVALS);
      approvals = jsonAppr;
      for (const a of jsonAppr) await pgBackend.upsertApproval(a);
    } else {
      approvals = normalizeApprovalItems(dbData.approvals);
    }

    if (dbData.rejections.length === 0) {
      const jsonRej = loadRejections().slice(0, MAX_REJECTIONS);
      rejections = jsonRej;
      for (const r of jsonRej) await pgBackend.upsertRejection(r);
    } else {
      rejections = normalizeRejectionItems(dbData.rejections);
    }

    await pgBackend.pruneExpiredRawLogs();
    const metaRows = await pgBackend.loadRawLogMeta();
    rawLogMeta.clear();
    for (const row of metaRows) {
      if (isRawLogActive(row)) rawLogMeta.set(row.historyId, row);
    }

    if (typeof pgBackend.loadQueueJobs === 'function') {
      try {
        const pgJobs = await pgBackend.loadQueueJobs();
        if (pgJobs.length === 0) {
          const jsonJobs = loadQueueJobsFromFile().slice(0, MAX_QUEUE_JOBS);
          queueJobs = jsonJobs;
          for (const j of jsonJobs) await pgBackend.upsertQueueJob(j);
        } else {
          queueJobs = normalizeQueueJobs(pgJobs);
        }
      } catch {
        queueJobs = [];
      }
    }

    if (typeof pgBackend.loadActivityDays === 'function') {
      try {
        const rows = await pgBackend.loadActivityDays();
        for (const r of rows) {
          activityDaysMap.set(activityMapKey(r.userId, r.activityDate, r.workspace), r);
        }
      } catch {}
    }

    if (typeof pgBackend.loadStreakStats === 'function') {
      try {
        const rows = await pgBackend.loadStreakStats();
        for (const r of rows) {
          streakStatsMap.set(r.userId, r);
        }
      } catch {}
    }

    await syncActivityBackfillInternal();
    if (pgBackend && typeof pgBackend.startSyncListener === 'function') {
      stopSyncListener = pgBackend.startSyncListener((ws) => {
        reloadWorkspaceFromDb(ws).catch(() => {});
      });
    }
  })();

  async function reloadWorkspaceFromDb(wsInput) {
    if (!pgBackend || typeof pgBackend.loadWorkspaceDomainData !== 'function') return false;
    const ws = normalizeWorkspace(wsInput, 'asoc');
    const slice = await pgBackend.loadWorkspaceDomainData(ws);
    return withLock(() => {
      if (slice.countersByWs && slice.countersByWs[ws]) {
        counters[ws] = mergeWorkspaceCounters(ws, slice.countersByWs[ws]);
      }
      history = normalizeHistoryItems([
        ...history.filter((x) => normalizeWorkspace(x.workspace, 'asoc') !== ws),
        ...(slice.history || []),
      ]).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, MAX_HISTORY);

      approvals = normalizeApprovalItems([
        ...approvals.filter((x) => normalizeWorkspace(x.workspace, 'asoc') !== ws),
        ...(slice.approvals || []),
      ]).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, MAX_APPROVALS);

      rejections = normalizeRejectionItems([
        ...rejections.filter((x) => normalizeWorkspace(x.workspace, 'asoc') !== ws),
        ...(slice.rejections || []),
      ]).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, MAX_REJECTIONS);

      queueJobs = normalizeQueueJobs([
        ...queueJobs.filter((x) => normalizeWorkspace(x.workspace, 'asoc') !== ws),
        ...(slice.queueJobs || []),
      ]).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || ''))).slice(-MAX_QUEUE_JOBS);

      if (Array.isArray(slice.activityDays)) {
        for (const key of Array.from(activityDaysMap.keys())) {
          if (key.endsWith(`|${ws}`)) activityDaysMap.delete(key);
        }
        for (const r of slice.activityDays) {
          activityDaysMap.set(activityMapKey(r.userId, r.activityDate, r.workspace), r);
        }
      }
      if (Array.isArray(slice.rawLogMeta)) {
        for (const [k, meta] of Array.from(rawLogMeta.entries())) {
          if (normalizeWorkspace(meta.workspace, 'asoc') === ws) rawLogMeta.delete(k);
        }
        for (const r of slice.rawLogMeta) {
          if (isRawLogActive(r)) rawLogMeta.set(r.historyId, r);
        }
      }
      return true;
    });
  }

  const rawLogPruneTimer = setInterval(() => {
    pruneExpiredRawLogs().catch(() => {});
  }, RAW_LOG_PRUNE_INTERVAL_MS);
  if (rawLogPruneTimer.unref) rawLogPruneTimer.unref();

  async function pruneExpiredRawLogs() {
    return withLock(async () => {
      const nowMs = Date.now();
      let changedJson = false;
      for (const [id, meta] of rawLogMeta.entries()) {
        if (!isRawLogActive(meta, nowMs)) {
          rawLogMeta.delete(id);
          if (rawLogBodies.delete(id)) changedJson = true;
        }
      }
      if (!pgBackend) {
        for (const [id, rec] of rawLogBodies.entries()) {
          if (!isRawLogActive(rec, nowMs)) {
            rawLogBodies.delete(id);
            changedJson = true;
          }
        }
        if (changedJson) writeJsonRawLogs();
        return { ok: true, prunedCount: changedJson ? 1 : 0 };
      }
      const prunedIds = await pgBackend.pruneExpiredRawLogs();
      for (const id of prunedIds) rawLogMeta.delete(id);
      return { ok: true, prunedCount: prunedIds.length };
    });
  }

  function sanitizeHistoryPatch(input) {
    // Sengaja hanya menerima field metadata + markdown; raw alert TIDAK pernah disimpan.
    const out = {};
    const str = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
    if (input.workspace !== undefined) out.workspace = normalizeWorkspace(input.workspace, 'asoc');
    if (input.mode !== undefined) out.mode = input.mode === 'repeating' ? 'repeating' : 'reporting';
    if (input.repeatOptions !== undefined && input.repeatOptions && typeof input.repeatOptions === 'object') {
      out.repeatOptions = {
        caseIdMode: String(input.repeatOptions.caseIdMode || 'auto_iris'),
        createIrisCase: Boolean(input.repeatOptions.createIrisCase),
        updateIrisSummary: Boolean(input.repeatOptions.updateIrisSummary),
        requireApproval: Boolean(input.repeatOptions.requireApproval),
        sendEmailPdf: Boolean(input.repeatOptions.sendEmailPdf),
        uploadGdoc: Boolean(input.repeatOptions.uploadGdoc),
        appendSheet: Boolean(input.repeatOptions.appendSheet),
        returnMarkdown: input.repeatOptions.returnMarkdown !== false,
        gpuProfile: input.repeatOptions.gpuProfile === 'gtx' ? 'gtx' : 'a30',
        templateProfile: input.repeatOptions.templateProfile === 'soc' ? 'soc' : 'asoc',
      };
    }
    if (input.tenant !== undefined) out.tenant = str(input.tenant, 120);
    if (input.ticketNumber !== undefined) out.ticketNumber = str(input.ticketNumber, 120);
    if (input.irisCaseId !== undefined) out.irisCaseId = normalizeCaseIdValue(input.irisCaseId);
    if (input.caseName !== undefined) out.caseName = str(input.caseName, 300);
    if (input.severity !== undefined) out.severity = str(input.severity, 32)?.toUpperCase() || null;
    if (input.classification !== undefined) out.classification = str(input.classification, 64);
    if (input.status !== undefined) {
      const allowed = new Set(['queued', 'running', 'awaiting_approval', 'done', 'error', 'cancelled']);
      out.status = allowed.has(input.status) ? input.status : 'running';
    }
    if (input.execId !== undefined) out.execId = str(input.execId, 120);
    if (input.waitingUrl !== undefined) out.waitingUrl = str(input.waitingUrl, 600);
    if (input.errorMsg !== undefined) out.errorMsg = str(input.errorMsg, 500);
    if (input.markdown !== undefined) {
      out.markdown = input.markdown == null ? null : String(input.markdown).slice(0, 300000);
    }
    if (input.source !== undefined) out.source = str(input.source, 64);
    if (input.approvalId !== undefined) out.approvalId = str(input.approvalId, 120);
    if (input.approvalStatus !== undefined) {
      const allowedAppr = new Set(['pending', 'approved', 'denied', 'revised', 'expired', 'deleted', 'cancelled']);
      out.approvalStatus = allowedAppr.has(input.approvalStatus) ? input.approvalStatus : null;
    }
    if (input.rejectionId !== undefined) out.rejectionId = str(input.rejectionId, 120);
    if (input.rejectionReason !== undefined) out.rejectionReason = str(input.rejectionReason, 2000);
    if (input.createdByUserId !== undefined) out.createdByUserId = str(input.createdByUserId, 120);
    if (input.createdByUsername !== undefined) out.createdByUsername = str(input.createdByUsername, 120);
    if (input.createdByName !== undefined) out.createdByName = str(input.createdByName, 160);
    if (input.reviewedByUserId !== undefined) out.reviewedByUserId = str(input.reviewedByUserId, 120);
    if (input.reviewedByUsername !== undefined) out.reviewedByUsername = str(input.reviewedByUsername, 120);
    if (input.reviewedByName !== undefined) out.reviewedByName = str(input.reviewedByName, 160);
    if (input.reviewedAt !== undefined) out.reviewedAt = str(input.reviewedAt, 64);
    if (input.reviewDecision !== undefined) out.reviewDecision = str(input.reviewDecision, 32);
    if (input.startedAt !== undefined) out.startedAt = str(input.startedAt, 64);
    if (input.finishedAt !== undefined) out.finishedAt = str(input.finishedAt, 64);
    if (input.durationMs !== undefined && input.durationMs !== null && input.durationMs !== '') {
      const dur = Number(input.durationMs);
      if (Number.isFinite(dur) && dur >= 0) out.durationMs = Math.round(dur);
    }
    if (input.alertCount !== undefined && input.alertCount !== null && input.alertCount !== '') {
      const ac = Number(input.alertCount);
      if (Number.isFinite(ac) && ac >= 1) out.alertCount = Math.min(50000, Math.round(ac));
    }
    return out;
  }

  function sanitizeAlertData(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      try {
        const parsed = JSON.parse(trimmed);
        const serialized = JSON.stringify(parsed);
        if (serialized.length <= 50000) return parsed;
        return serialized.slice(0, 50000) + '… [truncated]';
      } catch {
        return trimmed.slice(0, 50000);
      }
    }
    if (typeof raw === 'object') {
      try {
        const serialized = JSON.stringify(raw);
        if (serialized.length <= 50000) return JSON.parse(serialized);
        return serialized.slice(0, 50000) + '… [truncated]';
      } catch {
        return null;
      }
    }
    return String(raw).slice(0, 50000);
  }

  function sanitizeMetadataMap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw)) {
      if (count >= 30) break;
      const key = String(k || '').trim().slice(0, 80);
      if (!key) continue;
      const val = v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
      out[key] = val.slice(0, 500);
      count++;
    }
    return count ? out : null;
  }

  function saveCounters(ws, updatedBy) {
    if (ws && counters[ws]) {
      counters[ws].updatedAt = new Date().toISOString();
      counters[ws].updatedBy = updatedBy || 'api';
      if (pgBackend) {
        const snap = JSON.parse(JSON.stringify(counters[ws]));
        queuePg(() => pgBackend.upsertWorkspaceCounter(ws, snap));
      }
    } else if (pgBackend) {
      for (const w of WORKSPACES) {
        const snap = JSON.parse(JSON.stringify(counters[w]));
        queuePg(() => pgBackend.upsertWorkspaceCounter(w, snap));
      }
    }
    if (!pgBackend) atomicWriteJson(countersPath, counters);
  }

  function saveHistory(changedEntry = null, deletedId = null) {
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    if (pgBackend) {
      if (changedEntry) {
        const snap = JSON.parse(JSON.stringify(changedEntry));
        queuePg(() => pgBackend.upsertHistory(snap));
      }
      if (deletedId) {
        queuePg(() => pgBackend.deleteHistory(deletedId));
      }
      return;
    }
    atomicWriteJson(historyPath, history);
  }

  function saveApprovals(changedEntry = null, deletedId = null) {
    if (approvals.length > MAX_APPROVALS) approvals = approvals.slice(0, MAX_APPROVALS);
    if (pgBackend) {
      if (changedEntry) {
        const snap = JSON.parse(JSON.stringify(changedEntry));
        queuePg(() => pgBackend.upsertApproval(snap));
      }
      if (deletedId) {
        queuePg(() => pgBackend.deleteApproval(deletedId));
      }
      return;
    }
    atomicWriteJson(approvalsPath, approvals);
  }

  function saveRejections(changedEntry = null, deletedId = null) {
    if (rejections.length > MAX_REJECTIONS) rejections = rejections.slice(0, MAX_REJECTIONS);
    if (pgBackend) {
      if (changedEntry) {
        const snap = JSON.parse(JSON.stringify(changedEntry));
        queuePg(() => pgBackend.upsertRejection(snap));
      }
      if (deletedId) {
        queuePg(() => pgBackend.deleteRejection(deletedId));
      }
      return;
    }
    atomicWriteJson(rejectionsPath, rejections);
  }

  function saveQueueJob(changedJob = null, deletedId = null, clearedWs = null) {
    if (queueJobs.length > MAX_QUEUE_JOBS) queueJobs = queueJobs.slice(-MAX_QUEUE_JOBS);
    if (pgBackend && typeof pgBackend.upsertQueueJob === 'function') {
      if (clearedWs !== null && typeof pgBackend.clearQueueJobs === 'function') {
        queuePg(() => pgBackend.clearQueueJobs(clearedWs));
        return;
      }
      if (changedJob) {
        const snap = JSON.parse(JSON.stringify(changedJob));
        queuePg(() => pgBackend.upsertQueueJob(snap));
      }
      if (deletedId && typeof pgBackend.deleteQueueJob === 'function') {
        queuePg(() => pgBackend.deleteQueueJob(deletedId));
      }
      return;
    }
    if (!pgBackend) {
      atomicWriteJson(queueJobsPath, queueJobs);
    }
  }

  function queueCounts() {
    const counts = {
      asoc: { queued: 0, running: 0, done: 0, error: 0, active: 0 },
      soc: { queued: 0, running: 0, done: 0, error: 0, active: 0 },
      poc: { queued: 0, running: 0, done: 0, error: 0, active: 0 },
    };
    for (const j of queueJobs) {
      if (j.dismissedFromQueue) continue;
      const ws = normalizeWorkspace(j.workspace, 'asoc');
      if (j.status === 'queued') { counts[ws].queued++; counts[ws].active++; }
      else if (j.status === 'running') { counts[ws].running++; counts[ws].active++; }
      else if (j.status === 'done') counts[ws].done++;
      else if (j.status === 'error') counts[ws].error++;
    }
    return counts;
  }

  function sanitizeQueueJobPublic(job) {
    if (!job) return null;
    const rawValues = job.payload?.values && typeof job.payload.values === 'object' ? job.payload.values : {};
    const rawAlert = String(rawValues['field-3'] || '');
    const { 'field-3': _droppedAlert, ...lightValues } = rawValues;
    return {
      id: job.id,
      workspace: job.workspace,
      mode: job.mode,
      gpuProfile: job.gpuProfile,
      templateProfile: job.templateProfile,
      status: job.status,
      submitMode: job.submitMode,
      entersApproval: Boolean(job.entersApproval),
      dismissedFromQueue: Boolean(job.dismissedFromQueue),
      tenant: job.tenant || lightValues['field-1'] || null,
      ticketNumber: job.ticketNumber || lightValues['field-0'] || null,
      irisCaseId: job.irisCaseId || lightValues['field-2'] || null,
      historyId: job.historyId || job.id,
      execId: job.execId || null,
      waitingUrl: job.waitingUrl || null,
      values: lightValues,
      hasRawAlert: Boolean(rawAlert.trim()),
      alertBytes: Buffer.byteLength(rawAlert, 'utf8'),
      repeatOptions: job.payload?.repeatOptions || null,
      forceManualCaseId: Boolean(job.payload?.forceManualCaseId),
      result: job.result || null,
      errorInfo: job.errorInfo || null,
      createdByUserId: job.createdByUserId || null,
      createdByName: job.createdByName || null,
      sourceEngine: job.sourceEngine || (String(job.id || '').startsWith('run_') ? 'mecoptera' : 'diptera'),
      currentStep: job.currentStep || null,
      readonly: Boolean(job.readonly || job.sourceEngine === 'mecoptera' || String(job.id || '').startsWith('run_')),
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      updatedAt: job.updatedAt,
    };
  }

  function rejectionCounts() {
    let open = 0;
    let acknowledged = 0;
    let resolved = 0;
    const openItems = [];
    for (const item of rejections) {
      if (item.status === 'open') {
        open++;
        if (openItems.length < 10) {
          openItems.push({
            id: item.id,
            workspace: normalizeWorkspace(item.workspace, 'asoc'),
            approvalId: item.approvalId || null,
            jobId: item.jobId || null,
            execId: item.execId || null,
            irisCaseId: item.irisCaseId || null,
            caseUrl: item.caseUrl || null,
            caseName: item.caseName || null,
            tenant: item.tenant || null,
            clientName: item.clientName || null,
            ticketNumber: item.ticketNumber || null,
            severity: item.severity || null,
            classification: item.classification || null,
            reason: item.reason || null,
            createdByName: item.createdByName || null,
            decidedBy: item.decidedBy || null,
            retryInMinutes: item.retryInMinutes ?? null,
            nextRetryAt: item.nextRetryAt || null,
            deadlineAt: item.deadlineAt || null,
            hasResumeUrl: Boolean(item.resumeUrl),
            lastError: item.lastError || null,
            createdAt: item.createdAt,
          });
        }
      } else if (item.status === 'acknowledged') {
        acknowledged++;
      } else if (item.status === 'resolved') {
        resolved++;
      }
    }
    return {
      open,
      acknowledged,
      resolved,
      total: rejections.length,
      openItems,
    };
  }

  function resolveOpenRejectionsFor({ execId, jobId, irisCaseId, workspace, resolvedReason }) {
    const ws = normalizeWorkspace(workspace, 'asoc');
    const nowIso = new Date().toISOString();
    let rejChanged = false;
    let apprChanged = false;
    for (const item of rejections) {
      if (item.status !== 'open') continue;
      const match = (execId && item.execId && item.execId === execId) ||
        (jobId && item.jobId && item.jobId === jobId) ||
        (irisCaseId && item.irisCaseId && item.workspace === ws && item.irisCaseId === irisCaseId);
      if (!match) continue;
      item.status = 'resolved';
      item.resolvedAt = nowIso;
      item.resolvedReason = resolvedReason || 'resolved';
      item.updatedAt = nowIso;
      rejChanged = true;
      if (pgBackend) saveRejections(item);
    }
    for (const appr of approvals) {
      if (appr.status !== 'denied') continue;
      const matchAppr = (execId && appr.execId && appr.execId === execId) ||
        (jobId && appr.jobId && appr.jobId === jobId) ||
        (irisCaseId && appr.irisCaseId && appr.workspace === ws && appr.irisCaseId === irisCaseId);
      if (!matchAppr) continue;
      appr.status = 'revised';
      appr.rejectionStatus = 'resolved';
      appr.revisedAt = nowIso;
      appr.updatedAt = nowIso;
      apprChanged = true;
      if (pgBackend) saveApprovals(appr);
    }
    if (!pgBackend && rejChanged) saveRejections();
    if (!pgBackend && apprChanged) saveApprovals();
    return rejChanged || apprChanged;
  }

  function recordRejectionInternal(payload = {}) {
    const str = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
    const ws = normalizeWorkspace(payload.workspace, 'asoc');
    const rawResumeUrl = String(payload.resumeUrl || payload.resume_url || payload.webhookUrl || payload.resumeURL || '').trim();
    let resumeUrl = null;
    if (rawResumeUrl) {
      const parsedResume = parseHttpUrl(rawResumeUrl);
      if (!parsedResume) {
        throw Object.assign(new Error('resumeUrl penolakan tidak valid (harus http/https)'), { status: 400 });
      }
      if (!isHostAllowed(parsedResume, envCfg.approvalAllowedHosts)) {
        throw Object.assign(new Error('Host resumeUrl tidak diizinkan oleh APPROVAL_ALLOWED_HOSTS'), { status: 403 });
      }
      resumeUrl = parsedResume.toString();
    }
    const resumeMethod = String(payload.resumeMethod || payload.resume_method || 'POST').trim().toUpperCase() === 'GET' ? 'GET' : 'POST';

    const approvalId = str(payload.approvalId, 120);
    const jobId = str(payload.jobId || payload.dipteraJobId, 120);
    const execId = str(payload.execId || payload.executionId, 120);
    const rawCaseInput = payload.caseId ?? payload.irisCaseId ?? payload.case_id;
    const irisCaseId = normalizeCaseIdValue(rawCaseInput);
    const rawCaseId = rawCaseInput == null
      ? null
      : (String(rawCaseInput).trim().replace(/^#+/, '').trim() || null);
    const rawCaseUrl = payload.caseUrl || payload.case_url || payload.linkUrl || payload.link_url || '';
    const parsedCaseUrl = parseHttpUrl(rawCaseUrl);
    const caseUrl = parsedCaseUrl ? parsedCaseUrl.toString() : null;
    const caseName = str(payload.caseName || payload.title, 300) || (irisCaseId ? 'Case ' + irisCaseId : 'Case Ditolak');
    const tenant = str(payload.tenant || payload.organization, 120);
    const clientName = str(payload.clientName || payload.customer_name || payload.client, 200);
    const ticketNumber = str(payload.ticketNumber || payload.reportNumber || payload.ticket, 120);
    const severity = str(payload.severity || payload.level, 32)?.toUpperCase() || null;
    const classification = str(payload.classification || payload.outcome, 120);
    const openDate = str(payload.openDate || payload.open_date, 64);
    const reason = str(payload.reason ?? payload.Reason, 2000) || 'Tidak ada alasan yang diberikan.';
    const decidedBy = str(payload.decidedBy ?? payload.reviewer, 120);
    const parsedRetryMin = Number(payload.retryInMinutes);
    const retryInMinutes = Number.isFinite(parsedRetryMin) ? Math.max(0, Math.round(parsedRetryMin)) : 10;

    let nextRetryAt = null;
    if (payload.nextRetryAt) {
      const ms = Date.parse(String(payload.nextRetryAt));
      if (!Number.isNaN(ms)) nextRetryAt = new Date(ms).toISOString();
    } else if (retryInMinutes > 0) {
      nextRetryAt = new Date(Date.now() + retryInMinutes * 60000).toISOString();
    }

    let deadlineAt = null;
    const rawDeadline = payload.deadlineAt || payload.approvalDeadline || null;
    if (rawDeadline) {
      const ms = Date.parse(String(rawDeadline));
      if (!Number.isNaN(ms)) deadlineAt = new Date(ms).toISOString();
    }

    const now = new Date().toISOString();
    const id = String(payload.id || '').trim() || ('rej_' + crypto.randomBytes(6).toString('hex'));

    // Link ke approval dan history lebih awal untuk warisi pembuat & reviewer case
    let linkedAppr = approvalId ? approvals.find((a) => a.id === approvalId) : null;
    if (!linkedAppr) {
      linkedAppr = approvals.find((a) => a.status === 'denied' && (
        (execId && a.execId === execId) ||
        (jobId && a.jobId === jobId) ||
        (irisCaseId && a.irisCaseId === irisCaseId && a.workspace === ws)
      ));
    }

    let linkedHist = jobId ? history.find((h) => h.id === jobId) : null;
    if (!linkedHist && irisCaseId) {
      linkedHist = history.find((h) => h.workspace === ws && h.irisCaseId === irisCaseId);
    }

    const createdByUserId = str(payload.createdByUserId, 120) || linkedAppr?.createdByUserId || linkedHist?.createdByUserId || null;
    const createdByUsername = str(payload.createdByUsername, 120) || linkedAppr?.createdByUsername || linkedHist?.createdByUsername || null;
    const createdByName = str(payload.createdByName || payload.createdBy, 160) || linkedAppr?.createdByName || linkedHist?.createdByName || null;
    const decidedByUserId = str(payload.decidedByUserId, 120) || linkedAppr?.decidedByUserId || null;
    const decidedByUsername = str(payload.decidedByUsername, 120) || linkedAppr?.decidedByUsername || null;
    const finalDecidedBy = decidedBy || linkedAppr?.decidedBy || null;

    const record = {
      id,
      workspace: ws,
      status: 'open',
      approvalId,
      jobId,
      execId,
      irisCaseId,
      caseUrl,
      caseName,
      tenant,
      clientName,
      ticketNumber,
      severity,
      classification,
      openDate,
      reason,
      createdByUserId,
      createdByUsername,
      createdByName,
      decidedByUserId,
      decidedByUsername,
      decidedBy: finalDecidedBy,
      retryInMinutes,
      nextRetryAt,
      deadlineAt,
      resumeUrl,
      resumeMethod,
      resumeHttpStatus: null,
      resumeResponse: null,
      lastError: null,
      source: str(payload.source, 64) || 'n8n-rejection',
      acknowledgedBy: null,
      acknowledgedAt: null,
      completedByUserId: null,
      completedByUsername: null,
      completedBy: null,
      completedAt: null,
      resolvedAt: null,
      resolvedReason: null,
      createdAt: now,
      updatedAt: now,
    };

    rejections.unshift(record);
    saveRejections(record);

    if (linkedAppr) {
      linkedAppr.rejectionId = record.id;
      linkedAppr.rejectionNotifiedAt = now;
      linkedAppr.nextRetryAt = nextRetryAt;
      linkedAppr.rejectionStatus = 'open';
      linkedAppr.updatedAt = now;
      saveApprovals(linkedAppr);
    }

    if (linkedHist) {
      linkedHist.rejectionId = record.id;
      linkedHist.rejectionReason = reason;
      linkedHist.approvalStatus = 'denied';
      if (finalDecidedBy && !linkedHist.reviewedByName) {
        linkedHist.reviewedByUserId = decidedByUserId;
        linkedHist.reviewedByUsername = decidedByUsername;
        linkedHist.reviewedByName = finalDecidedBy;
        linkedHist.reviewedAt = linkedAppr?.decidedAt || now;
        linkedHist.reviewDecision = 'deny';
      }
      linkedHist.updatedAt = now;
      saveHistory(linkedHist);
    }

    return {
      ok: true,
      rejection: record,
      case_id: rawCaseId,
      counts: rejectionCounts(),
    };
  }

  function refreshExpiredApprovals() {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let changed = false;
    let histChanged = false;
    for (const item of approvals) {
      if (item.status !== 'pending' || !item.deadlineAt) continue;
      const dlMs = Date.parse(item.deadlineAt);
      if (!Number.isNaN(dlMs) && nowMs >= dlMs && !item.isExpired) {
        item.isExpired = true;
        item.expiredAt = item.expiredAt || nowIso;
        item.updatedAt = nowIso;
        changed = true;
        if (pgBackend) saveApprovals(item);
        const ws = normalizeWorkspace(item.workspace, 'asoc');
        const h = item.jobId
          ? history.find((x) => x.id === item.jobId)
          : (item.irisCaseId ? history.find((x) => normalizeWorkspace(x.workspace, 'asoc') === ws && x.irisCaseId === item.irisCaseId) : null);
        if (h && h.approvalStatus !== 'expired') {
          h.approvalId = item.id;
          h.approvalStatus = 'expired';
          h.updatedAt = nowIso;
          histChanged = true;
          if (pgBackend) saveHistory(h);
        }
      }
    }
    if (!pgBackend && changed) saveApprovals();
    if (!pgBackend && histChanged) saveHistory();
    return changed;
  }

  function approvalCounts() {
    const counts = {
      pending: 0,
      approved: 0,
      denied: 0,
      revised: 0,
      expired: 0,
      deleted: 0,
      cancelled: 0,
      total: approvals.length,
      byWorkspace: {
        asoc: { pending: 0, total: 0 },
        soc: { pending: 0, total: 0 },
        poc: { pending: 0, total: 0 },
      },
    };
    for (const item of approvals) {
      const ws = normalizeWorkspace(item.workspace, 'asoc');
      counts.byWorkspace[ws].total++;
      if (item.status === 'pending') {
        counts.pending++;
        counts.byWorkspace[ws].pending++;
        if (item.isExpired) counts.expired++;
      } else if (item.status === 'approved') {
        counts.approved++;
      } else if (item.status === 'denied') {
        counts.denied++;
      } else if (item.status === 'revised') {
        counts.revised++;
      } else if (item.status === 'expired') {
        counts.expired++;
      } else if (item.status === 'deleted') {
        counts.deleted++;
      } else if (item.status === 'cancelled') {
        counts.cancelled++;
      }
    }
    return counts;
  }

  function syncHistoryApprovalStatus(item) {
    if (!item) return false;
    const ws = normalizeWorkspace(item.workspace, 'asoc');
    let h = item.jobId ? history.find((x) => x.id === item.jobId) : null;
    if (!h && item.irisCaseId) {
      h = history.find((x) => normalizeWorkspace(x.workspace, 'asoc') === ws && x.irisCaseId === item.irisCaseId);
    }
    if (!h) return false;
    h.approvalId = item.id;
    h.approvalStatus = (item.status === 'pending' && item.isExpired) ? 'expired' : item.status;
    if (item.decidedBy || item.decidedByUserId) {
      h.reviewedByUserId = item.decidedByUserId || h.reviewedByUserId || null;
      h.reviewedByUsername = item.decidedByUsername || h.reviewedByUsername || null;
      h.reviewedByName = item.decidedBy || h.reviewedByName || null;
      h.reviewedAt = item.decidedAt || item.updatedAt || new Date().toISOString();
      h.reviewDecision = item.decision || h.reviewDecision || null;
    }
    if (item.createdByName && !h.createdByName) {
      h.createdByUserId = item.createdByUserId || null;
      h.createdByUsername = item.createdByUsername || null;
      h.createdByName = item.createdByName;
    }
    h.updatedAt = new Date().toISOString();
    saveHistory(h);
    return true;
  }

  async function sendCancelSignal(item, reason = 'cancelled') {
    if (!item || !item.resumeUrl) return { ok: false, skipped: true };
    const targetUrl = resolveEffectiveResumeTarget(item);
    const parsedTarget = parseHttpUrl(targetUrl);
    if (!parsedTarget || !isHostAllowed(parsedTarget, envCfg.approvalAllowedHosts)) {
      return { ok: false, skipped: true };
    }
    try {
      const resp = await sendWebhookResume({
        url: parsedTarget.toString(),
        method: item.resumeMethod || 'POST',
        payload: {
          approvalId: item.id || null,
          decision: 'cancel',
          cancelled: true,
          status: 'cancelled',
          reason,
          workspace: normalizeWorkspace(item.workspace, 'asoc'),
          caseId: item.irisCaseId || null,
          execId: item.execId || null,
          jobId: item.jobId || null,
        },
        timeoutMs: Math.min(envCfg.approvalResumeTimeoutMs, 8000),
        allowInsecureTls: envCfg.approvalAllowInsecureTls,
      });
      return { ok: resp.statusCode >= 200 && resp.statusCode < 300, statusCode: resp.statusCode };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  function countHistoryByWs(ws) {
    return history.filter((item) => normalizeWorkspace(item.workspace, 'asoc') === ws).length;
  }

  return {
    ready,
    hasPostgres: Boolean(pgBackend),
    reloadWorkspaceFromDb,

    async close() {
      clearInterval(rawLogPruneTimer);
      if (typeof stopSyncListener === 'function') {
        try { stopSyncListener(); } catch {}
        stopSyncListener = null;
      }
      await ready.catch(() => {});
      await withLock(() => {}).catch(() => {});
      if (ownsPgBackend && pgBackend) {
        await pgBackend.close();
      }
    },
    getState() {
      refreshExpiredApprovals();
      const asocCounters = JSON.parse(JSON.stringify(counters.asoc));
      const socCounters = JSON.parse(JSON.stringify(counters.soc));
      const pocCounters = JSON.parse(JSON.stringify(counters.poc || defaultWorkspaceCounters('poc')));
      const asocCount = countHistoryByWs('asoc');
      const socCount = countHistoryByWs('soc');
      const pocCount = countHistoryByWs('poc');
      const eff = getWorkspaceSettings();
      return {
        defaultWorkspace: envCfg.defaultWorkspace,
        workspaces: {
          asoc: { counters: asocCounters, historyCount: asocCount, settings: eff.workspaces.asoc },
          soc: { counters: socCounters, historyCount: socCount, settings: eff.workspaces.soc },
          poc: { counters: pocCounters, historyCount: pocCount, settings: eff.workspaces.poc },
        },
        globalSettings: {
          publicUrl: eff.publicUrl,
          approvalRewriteMode: eff.approvalRewriteMode,
          gpuUrls: eff.gpuUrls,
          irisClassificationWebhookUrl: eff.irisClassificationWebhookUrl,
          updatedAt: eff.updatedAt,
          updatedBy: eff.updatedBy,
        },
        queue: queueCounts(),
        approvals: approvalCounts(),
        rejections: rejectionCounts(),
        // Backward-compatible aliases pointing to ASOC
        counters: asocCounters,
        historyCount: asocCount,
        serverTime: new Date().toISOString(),
      };
    },

    getWorkspaceSettings,
    getWazuhRuntimeConfig,

    updateWorkspaceSettings(payload = {}, actorName = null) {
      return withLock(() => {
        const next = {
          publicUrl: savedSettings.publicUrl,
          approvalRewriteMode: savedSettings.approvalRewriteMode,
          gpuUrls: { ...(savedSettings.gpuUrls || {}) },
          irisClassificationWebhookUrl: savedSettings.irisClassificationWebhookUrl,
          wazuh: { ...(savedSettings.wazuh || {}) },
          workspaces: {
            asoc: { ...(savedSettings.workspaces?.asoc || {}) },
            soc: { ...(savedSettings.workspaces?.soc || {}) },
            poc: { ...(savedSettings.workspaces?.poc || {}) },
          },
          updatedAt: savedSettings.updatedAt || null,
          updatedBy: savedSettings.updatedBy || null,
        };

        const applyWsPatch = (ws, src) => {
          if (!src || typeof src !== 'object') return;
          if (src.resetWorkspace === true) {
            next.workspaces[ws] = {};
            return;
          }
          const target = next.workspaces[ws];
          if (src.baseUrl !== undefined) {
            target.baseUrl = validateOptionalHttpUrl(src.baseUrl, 'n8n Base URL', { allowEmpty: false });
          }
          if (src.webhookBaseUrl !== undefined) {
            target.webhookBaseUrl = validateOptionalHttpUrl(src.webhookBaseUrl, 'n8n Webhook Resume Base URL', { allowEmpty: true });
          }
          if (src.formPath !== undefined) {
            const fp = String(src.formPath ?? '').trim();
            if (!fp) {
              throw Object.assign(new Error('Form path tidak boleh kosong'), { status: 400 });
            }
            target.formPath = fp;
          }
          if (src.irisBaseUrl !== undefined) {
            target.irisBaseUrl = validateOptionalHttpUrl(src.irisBaseUrl, 'IRIS Base URL', { allowEmpty: true });
          }
          if (src.callbackUrl !== undefined) {
            target.callbackUrl = validateOptionalHttpUrl(src.callbackUrl, 'Diptera Callback URL', { allowEmpty: true });
          }
          if (src.caseIdMode !== undefined) {
            target.caseIdMode = (ws === 'asoc' || ws === 'poc')
              ? (String(src.caseIdMode).trim() === 'manual' ? 'manual' : 'auto_iris')
              : 'manual';
          }
        };

        if (payload.workspace !== undefined) {
          const singleWs = normalizeWorkspace(payload.workspace, 'asoc');
          applyWsPatch(singleWs, payload);
        }
        if (payload.workspaces && typeof payload.workspaces === 'object') {
          if (payload.workspaces.asoc) applyWsPatch('asoc', payload.workspaces.asoc);
          if (payload.workspaces.soc) applyWsPatch('soc', payload.workspaces.soc);
          if (payload.workspaces.poc) applyWsPatch('poc', payload.workspaces.poc);
        }
        if (payload.publicUrl !== undefined) {
          next.publicUrl = validateOptionalHttpUrl(payload.publicUrl, 'Diptera Public URL', { allowEmpty: true });
        }
        if (payload.approvalRewriteMode !== undefined) {
          const rawMode = String(payload.approvalRewriteMode ?? '').trim().toLowerCase();
          if (!['auto', 'port', 'always', 'false'].includes(rawMode)) {
            throw Object.assign(new Error('Mode penyesuaian webhook harus salah satu dari: auto, port, always, false'), { status: 400 });
          }
          next.approvalRewriteMode = rawMode;
        }
        if (payload.gpuUrls && typeof payload.gpuUrls === 'object') {
          if (payload.gpuUrls.a30 !== undefined) {
            next.gpuUrls.a30 = validateOptionalHttpUrl(payload.gpuUrls.a30, 'Ollama A30 URL', { allowEmpty: true });
          }
          if (payload.gpuUrls.gtx !== undefined) {
            next.gpuUrls.gtx = validateOptionalHttpUrl(payload.gpuUrls.gtx, 'Ollama GTX URL', { allowEmpty: true });
          }
        }
        if (payload.irisClassificationWebhookUrl !== undefined) {
          next.irisClassificationWebhookUrl = validateOptionalHttpUrl(
            payload.irisClassificationWebhookUrl,
            'Webhook Klasifikasi IRIS URL',
            { allowEmpty: true },
          );
        }
        if (payload.wazuh && typeof payload.wazuh === 'object') {
          const wSrc = payload.wazuh;
          if (wSrc.indexerUrl !== undefined) {
            next.wazuh.indexerUrl = validateOptionalHttpUrl(wSrc.indexerUrl, 'Wazuh Indexer URL', { allowEmpty: true });
          }
          if (wSrc.username !== undefined) {
            next.wazuh.username = String(wSrc.username ?? '').trim().slice(0, 200);
          }
          if (wSrc.indexPattern !== undefined) {
            const pat = String(wSrc.indexPattern ?? '').trim() || 'wazuh-alerts-*';
            next.wazuh.indexPattern = wazuhService.validateWazuhConfig({ indexPattern: pat }, { requireUrl: false }).indexPattern;
          }
          if (wSrc.verifyTls !== undefined) {
            next.wazuh.verifyTls = Boolean(wSrc.verifyTls);
          }
          if (wSrc.clearPassword === true) {
            next.wazuh.password = '';
          } else if (typeof wSrc.password === 'string' && wSrc.password !== '') {
            next.wazuh.password = wSrc.password;
          }
          if (wSrc.resetTenantIndexers === true) {
            next.wazuh.tenantIndexers = wazuhService.normalizeTenantIndexers(undefined, { fallbackToDefault: true });
          } else if (wSrc.tenantIndexers !== undefined) {
            next.wazuh.tenantIndexers = wazuhService.normalizeTenantIndexers(wSrc.tenantIndexers, { fallbackToDefault: false });
          }
          const validIndexers = wazuhService.normalizeTenantIndexers(next.wazuh.tenantIndexers, { fallbackToDefault: true });
          if (wSrc.tenantGroups !== undefined) {
            next.wazuh.tenantGroups = wazuhService.normalizeTenantGroups(wSrc.tenantGroups, validIndexers);
          } else if (wSrc.tenantIndexers !== undefined || wSrc.resetTenantIndexers === true) {
            next.wazuh.tenantGroups = wazuhService.normalizeTenantGroups(next.wazuh.tenantGroups, validIndexers);
          }
        }

        next.updatedAt = new Date().toISOString();
        next.updatedBy = String(actorName || payload.updatedBy || '').trim().slice(0, 120) || null;
        savedSettings = next;
        atomicWriteJson(settingsPath, savedSettings);
        return {
          ok: true,
          settings: getWorkspaceSettings(),
        };
      });
    },

    syncCounters(payload = {}) {
      return withLock(() => {
        const ws = normalizeWorkspace(payload.workspace, 'asoc');
        const bucket = counters[ws];
        const force = Boolean(payload.force);
        const replace = Boolean(payload.replace);
        let changed = false;

        if (payload.lastIrisCaseId !== undefined) {
          const norm = normalizeCaseIdValue(payload.lastIrisCaseId);
          if (force && norm === null) {
            bucket.lastIrisCaseId = null;
            changed = true;
          } else if (norm && shouldAdvance(bucket.lastIrisCaseId, norm, force)) {
            bucket.lastIrisCaseId = norm;
            changed = true;
          }
        }

        if (Array.isArray(payload.tenants)) {
          const clean = Array.from(new Set(payload.tenants.map((t) => String(t).trim()).filter(Boolean)));
          bucket.tenants = clean;
          changed = true;
        }

        if (payload.ticketsByTenant && typeof payload.ticketsByTenant === 'object') {
          const nextMap = replace ? {} : { ...bucket.ticketsByTenant };
          for (const [rawT, rawNum] of Object.entries(payload.ticketsByTenant)) {
            const tenant = String(rawT).trim();
            const val = String(rawNum ?? '').trim();
            if (!tenant) continue;
            if (!val) {
              if (force || replace) {
                delete nextMap[tenant];
                changed = true;
              }
              continue;
            }
            if (shouldAdvance(nextMap[tenant], val, force || replace)) {
              nextMap[tenant] = val;
              if (!bucket.tenants.includes(tenant)) bucket.tenants.push(tenant);
              changed = true;
            }
          }
          bucket.ticketsByTenant = nextMap;
        }

        if (changed) saveCounters(ws, payload.updatedBy || 'sync');
        return { workspace: ws, counters: JSON.parse(JSON.stringify(bucket)) };
      });
    },

    reserveNext(payload = {}) {
      return withLock(() => {
        const ws = normalizeWorkspace(payload.workspace, 'asoc');
        const bucket = counters[ws];
        const tenant = String(payload.tenant || '').trim();
        const wantTicket = payload.reserveTicket !== false && Boolean(tenant);
        const wantCaseId = Boolean(payload.reserveCaseId);
        let reservedTicket = null;
        let reservedCaseId = null;
        let changed = false;

        if (wantTicket && bucket.ticketsByTenant[tenant]) {
          const next = numbering.nextValue(bucket.ticketsByTenant[tenant]);
          if (next) {
            bucket.ticketsByTenant[tenant] = next;
            reservedTicket = next;
            changed = true;
          }
        }

        if (wantCaseId && bucket.lastIrisCaseId) {
          const next = numbering.nextValue(bucket.lastIrisCaseId);
          if (next) {
            bucket.lastIrisCaseId = next;
            reservedCaseId = next;
            changed = true;
          }
        }

        if (changed) saveCounters(ws, 'reserve');
        return {
          workspace: ws,
          ticketNumber: reservedTicket,
          irisCaseId: reservedCaseId,
          counters: JSON.parse(JSON.stringify(bucket)),
        };
      });
    },

    listHistory(filters = {}) {
      const limit = Math.min(Math.max(Number(filters.limit) || 150, 1), MAX_HISTORY);
      const wsRaw = String(filters.workspace || 'asoc').trim().toLowerCase();
      const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
      const tenant = String(filters.tenant || '').trim().toLowerCase();
      const mode = String(filters.mode || '').trim().toLowerCase();
      const status = String(filters.status || '').trim().toLowerCase();
      const datePresetRaw = String(filters.datePreset || filters.date || 'all').trim().toLowerCase();
      const creatorFilter = String(filters.creator || '').trim().toLowerCase();
      const q = String(filters.q || '').trim().toLowerCase();

      const range = wibPeriodRange(datePresetRaw);
      const creatorMap = new Map();
      for (const item of history) {
        const itemWs = normalizeWorkspace(item.workspace, 'asoc');
        if (wsFilter && itemWs !== wsFilter) continue;
        const label = String(item.createdByName || item.createdByUsername || '').trim();
        if (!label) continue;
        const key = String(item.createdByUserId || item.createdByUsername || label).trim().toLowerCase();
        if (!creatorMap.has(key)) {
          creatorMap.set(key, { key, label });
        }
      }
      const creators = Array.from(creatorMap.values()).sort((a, b) => a.label.localeCompare(b.label, 'id'));

      const filtered = history.filter((item) => {
        const itemWs = normalizeWorkspace(item.workspace, 'asoc');
        if (wsFilter && itemWs !== wsFilter) return false;
        if (tenant && String(item.tenant || '').toLowerCase() !== tenant) return false;
        if (mode && String(item.mode || '').toLowerCase() !== mode) return false;
        if (status && String(item.status || '').toLowerCase() !== status) return false;
        if (range.startKey && range.endKey) {
          const itemDay = toWibDateKey(item.createdAt || item.updatedAt);
          if (itemDay < range.startKey || itemDay > range.endKey) return false;
        }
        if (creatorFilter) {
          const cands = [item.createdByUserId, item.createdByUsername, item.createdByName]
            .filter(Boolean)
            .map((v) => String(v).trim().toLowerCase());
          if (!cands.includes(creatorFilter)) return false;
        }
        if (q) {
          const hay = [
            item.caseName,
            item.irisCaseId,
            item.ticketNumber,
            item.tenant,
            item.severity,
            item.classification,
            item.createdByName,
            item.createdByUsername,
            item.reviewedByName,
            item.reviewedByUsername,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const filteredAlerts = filtered.reduce((sum, item) => {
        const ac = Number(item.alertCount) > 0 ? Number(item.alertCount) : inferAlertCountFromMarkdown(item.markdown);
        return sum + ac;
      }, 0);

      const activeWs = wsFilter || 'asoc';
      return {
        workspace: activeWs,
        items: filtered.slice(0, limit).map(attachRawLogMeta),
        total: filtered.length,
        creators,
        filteredSummary: {
          totalCases: filtered.length,
          totalAlerts: filteredAlerts,
        },
        counts: {
          asoc: countHistoryByWs('asoc'),
          soc: countHistoryByWs('soc'),
        },
        counters: JSON.parse(JSON.stringify(counters[activeWs])),
      };
    },

    getHistoryById(id) {
      const rec = history.find((x) => x.id === id) || null;
      return rec ? attachRawLogMeta(rec) : null;
    },

    saveHistoryRawLog(id, rawLogText, workspace = null) {
      return withLock(() => {
        const rec = history.find((x) => x.id === id);
        if (!rec) return null;
        const ws = normalizeWorkspace(workspace || rec.workspace, 'asoc');
        if (!rec.hadRawLog) {
          rec.hadRawLog = true;
          saveHistory(rec);
        }
        return stageSaveRawLog(id, rawLogText, ws);
      });
    },

    async getHistoryRawLog(id) {
      if (pgBackend) await ready;
      const key = String(id || '').trim();
      if (!key) return { status: 'not_found' };
      const histRec = history.find((x) => x.id === key);
      const meta = rawLogMeta.get(key);
      if (meta && !isRawLogActive(meta)) {
        await withLock(() => {
          rawLogMeta.delete(key);
          if (pgBackend) queuePg(() => pgBackend.deleteHistoryRawLog(key));
          else if (rawLogBodies.delete(key)) writeJsonRawLogs();
        });
        return { status: 'expired' };
      }
      if (pgBackend) {
        const row = await pgBackend.getHistoryRawLog(key);
        if (!row) {
          if (meta) {
            rawLogMeta.delete(key);
            await withLock(() => queuePg(() => pgBackend.deleteHistoryRawLog(key)));
            return { status: 'expired' };
          }
          if (histRec?.hadRawLog) return { status: 'expired' };
          return { status: 'not_found' };
        }
        return {
          status: 'ok',
          id: String(row.history_id),
          rawLog: String(row.raw_log),
          sizeBytes: Number(row.size_bytes) || Buffer.byteLength(String(row.raw_log), 'utf8'),
          createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
          expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
        };
      }
      const rec = rawLogBodies.get(key);
      if (!rec) return { status: (meta || histRec?.hadRawLog) ? 'expired' : 'not_found' };
      if (!isRawLogActive(rec)) {
        await withLock(() => {
          rawLogMeta.delete(key);
          if (rawLogBodies.delete(key)) writeJsonRawLogs();
        });
        return { status: 'expired' };
      }
      return {
        status: 'ok',
        id: rec.historyId,
        rawLog: rec.rawLog,
        sizeBytes: rec.sizeBytes,
        createdAt: rec.createdAt,
        expiresAt: rec.expiresAt,
      };
    },

    pruneExpiredRawLogs,

    createHistory(payload = {}, actorUser = null) {
      return withLock(() => {
        const ws = normalizeWorkspace(payload.workspace, 'asoc');
        const bucket = counters[ws];
        const clean = sanitizeHistoryPatch({ ...payload, workspace: ws });
        const now = new Date().toISOString();
        const id = String(payload.id || '').trim() || ('job_' + crypto.randomBytes(6).toString('hex'));
        const existingIdx = history.findIndex((x) => x.id === id);

        const actorId = actorUser?.id || clean.createdByUserId || null;
        const actorUsername = actorUser?.username || clean.createdByUsername || null;
        const actorName = (actorUser ? (actorUser.displayName || actorUser.username) : null) || clean.createdByName || null;

        const derivedAlertCount = clean.alertCount || (typeof payload.rawLog === 'string' && payload.rawLog.trim() ? countAlertsInRawPayload(payload.rawLog) : null) || (clean.markdown ? inferAlertCountFromMarkdown(clean.markdown) : 1);
        const startRef = clean.startedAt || now;
        const entry = {
          id,
          workspace: ws,
          createdAt: now,
          updatedAt: now,
          startedAt: startRef,
          finishedAt: clean.finishedAt || (clean.status === 'done' ? now : null),
          durationMs: clean.durationMs !== undefined ? clean.durationMs : null,
          alertCount: derivedAlertCount,
          mode: clean.mode || 'reporting',
          repeatOptions: clean.repeatOptions || null,
          tenant: clean.tenant || null,
          ticketNumber: clean.ticketNumber || null,
          irisCaseId: clean.irisCaseId || null,
          caseName: clean.caseName || null,
          severity: clean.severity || null,
          classification: clean.classification || null,
          status: clean.status || 'running',
          execId: clean.execId || null,
          waitingUrl: clean.waitingUrl || null,
          errorMsg: clean.errorMsg || null,
          markdown: clean.markdown || null,
          source: clean.source || ('diptera-' + ws),
          createdByUserId: actorId,
          createdByUsername: actorUsername,
          createdByName: actorName,
          reviewedByUserId: clean.reviewedByUserId || null,
          reviewedByUsername: clean.reviewedByUsername || null,
          reviewedByName: clean.reviewedByName || null,
          reviewedAt: clean.reviewedAt || null,
          reviewDecision: clean.reviewDecision || null,
        };

        let savedRecord;
        if (existingIdx >= 0) {
          const prev = history[existingIdx];
          const mergedStart = clean.startedAt || prev.startedAt || prev.createdAt || now;
          const isTerminal = clean.status === 'done' || clean.status === 'error' || clean.status === 'cancelled';
          const mergedFin = clean.finishedAt || prev.finishedAt || (isTerminal ? now : null);
          let mergedDur = clean.durationMs !== undefined ? clean.durationMs : prev.durationMs;
          if (mergedDur == null && isTerminal && mergedFin && Number.isFinite(Date.parse(mergedStart))) {
            mergedDur = Math.max(0, Date.parse(mergedFin) - Date.parse(mergedStart));
          }
          savedRecord = {
            ...prev,
            ...clean,
            workspace: ws,
            startedAt: mergedStart,
            finishedAt: mergedFin,
            durationMs: mergedDur,
            alertCount: clean.alertCount || prev.alertCount || derivedAlertCount,
            createdByUserId: prev.createdByUserId || actorId,
            createdByUsername: prev.createdByUsername || actorUsername,
            createdByName: prev.createdByName || actorName,
            updatedAt: now,
          };
          history[existingIdx] = savedRecord;
        } else {
          history.unshift(entry);
          savedRecord = entry;
        }

        let countersChanged = false;
        if (savedRecord.mode === 'reporting') {
          if (savedRecord.tenant && savedRecord.ticketNumber && shouldAdvance(bucket.ticketsByTenant[savedRecord.tenant], savedRecord.ticketNumber, false)) {
            bucket.ticketsByTenant[savedRecord.tenant] = savedRecord.ticketNumber;
            if (!bucket.tenants.includes(savedRecord.tenant)) bucket.tenants.push(savedRecord.tenant);
            countersChanged = true;
          }
          if (savedRecord.irisCaseId && shouldAdvance(bucket.lastIrisCaseId, savedRecord.irisCaseId, false)) {
            bucket.lastIrisCaseId = savedRecord.irisCaseId;
            countersChanged = true;
          }
        }
        const hasIncomingRawLog = typeof payload.rawLog === 'string' && Boolean(payload.rawLog.trim());
        if (hasIncomingRawLog) savedRecord.hadRawLog = true;
        if (countersChanged) saveCounters(ws, 'history-create');
        saveHistory(savedRecord);
        if (savedRecord.status === 'done' || savedRecord.status === 'awaiting_approval' || savedRecord.status === 'running') {
          recordCaseActivityFromRecord(savedRecord);
        }
        if (hasIncomingRawLog) {
          stageSaveRawLog(savedRecord.id, payload.rawLog, ws);
        }
        return attachRawLogMeta(savedRecord);
      });
    },

    updateHistory(id, payload = {}) {
      return withLock(() => {
        const idx = history.findIndex((x) => x.id === id);
        if (idx === -1) return null;
        const ws = normalizeWorkspace(payload.workspace || history[idx].workspace, 'asoc');
        const bucket = counters[ws];
        const clean = sanitizeHistoryPatch(payload);
        const prev = history[idx];
        const updNow = new Date().toISOString();
        const updStart = clean.startedAt || prev.startedAt || prev.createdAt || updNow;
        const isTerminal = (clean.status || prev.status) === 'done' || (clean.status || prev.status) === 'error' || (clean.status || prev.status) === 'cancelled';
        const updFin = clean.finishedAt || prev.finishedAt || (isTerminal && !prev.finishedAt ? updNow : null);
        let updDur = clean.durationMs !== undefined ? clean.durationMs : prev.durationMs;
        if (updDur == null && isTerminal && updFin && Number.isFinite(Date.parse(updStart))) {
          updDur = Math.max(0, Date.parse(updFin) - Date.parse(updStart));
        }
        const updAlertCount = clean.alertCount || prev.alertCount || (typeof payload.rawLog === 'string' && payload.rawLog.trim() ? countAlertsInRawPayload(payload.rawLog) : null) || (clean.markdown ? inferAlertCountFromMarkdown(clean.markdown) : null);
        const updated = {
          ...prev,
          ...clean,
          workspace: ws,
          startedAt: updStart,
          finishedAt: updFin,
          durationMs: updDur ?? null,
          alertCount: updAlertCount || prev.alertCount || 1,
          createdByUserId: prev.createdByUserId || clean.createdByUserId || null,
          createdByUsername: prev.createdByUsername || clean.createdByUsername || null,
          createdByName: prev.createdByName || clean.createdByName || null,
          updatedAt: updNow,
        };
        history[idx] = updated;

        let countersChanged = false;
        const allowCounterUpdate = updated.mode === 'reporting' || Boolean(updated.repeatOptions?.createIrisCase);
        if (allowCounterUpdate) {
          if (updated.irisCaseId && shouldAdvance(bucket.lastIrisCaseId, updated.irisCaseId, false)) {
            bucket.lastIrisCaseId = updated.irisCaseId;
            countersChanged = true;
          }
          if (updated.mode === 'reporting' && updated.tenant && updated.ticketNumber && shouldAdvance(bucket.ticketsByTenant[updated.tenant], updated.ticketNumber, false)) {
            bucket.ticketsByTenant[updated.tenant] = updated.ticketNumber;
            if (!bucket.tenants.includes(updated.tenant)) bucket.tenants.push(updated.tenant);
            countersChanged = true;
          }
        }
        const hasIncomingRawLog = typeof payload.rawLog === 'string' && Boolean(payload.rawLog.trim());
        if (hasIncomingRawLog) updated.hadRawLog = true;
        if (countersChanged) saveCounters(ws, 'history-update');
        saveHistory(updated);
        if (updated.status === 'done' || updated.status === 'awaiting_approval') {
          recordCaseActivityFromRecord(updated);
        }
        if (hasIncomingRawLog) {
          stageSaveRawLog(updated.id, payload.rawLog, ws);
        }
        return attachRawLogMeta(updated);
      });
    },

    deleteHistory(id) {
      return withLock(() => {
        const before = history.length;
        history = history.filter((x) => x.id !== id);
        if (history.length !== before) {
          rawLogMeta.delete(id);
          if (!pgBackend && rawLogBodies.delete(id)) writeJsonRawLogs();
          saveHistory(null, id);
          return true;
        }
        return false;
      });
    },

    clearHistory(workspace = 'all') {
      return withLock(() => {
        const wsRaw = String(workspace || 'all').trim().toLowerCase();
        const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
        const removed = [];
        const kept = [];
        for (const item of history) {
          if (!wsFilter || normalizeWorkspace(item.workspace, 'asoc') === wsFilter) {
            removed.push(item);
          } else {
            kept.push(item);
          }
        }
        history = kept;
        let logsChanged = false;
        for (const item of removed) {
          rawLogMeta.delete(item.id);
          if (rawLogBodies.delete(item.id)) logsChanged = true;
        }
        if (pgBackend) {
          for (const item of removed) queuePg(() => pgBackend.deleteHistory(item.id));
        } else {
          if (removed.length > 0 || wsFilter === null) {
            atomicWriteJson(historyPath, history);
          }
          if (logsChanged || wsFilter === null) {
            if (wsFilter === null) {
              rawLogMeta.clear();
              rawLogBodies.clear();
            }
            writeJsonRawLogs();
          }
        }
        return {
          ok: true,
          deletedCount: removed.length,
          total: history.length,
        };
      });
    },

    handleN8nCallback(payload = {}) {
      return withLock(() => {
        const event = String(payload.event || 'report_ready').trim();
        const jobId = String(payload.jobId || '').trim();
        const existingIdx = jobId ? history.findIndex((x) => x.id === jobId) : -1;
        const ws = normalizeWorkspace(
          payload.workspace || (existingIdx >= 0 ? history[existingIdx].workspace : null),
          'asoc',
        );
        const bucket = counters[ws];

        if (event === 'approval_expired') {
          const approvalId = String(payload.approvalId || '').trim();
          const execId = String(payload.execId || payload.executionId || '').trim();
          const nowIso = new Date().toISOString();
          let expiredCount = 0;
          for (const item of approvals) {
            if (item.status !== 'pending') continue;
            const match = (approvalId && item.id === approvalId) ||
              (jobId && item.jobId === jobId) ||
              (execId && item.execId === execId);
            if (match) {
              item.status = 'expired';
              item.updatedAt = nowIso;
              expiredCount++;
              if (pgBackend) saveApprovals(item);
              syncHistoryApprovalStatus(item);
            }
          }
          if (!pgBackend && expiredCount > 0) saveApprovals();
          return {
            ok: true,
            workspace: ws,
            event,
            expiredCount,
            approvals: approvalCounts(),
          };
        }

        if (event === 'approval_rejected') {
          return recordRejectionInternal({ ...payload, workspace: ws });
        }

        const caseId = normalizeCaseIdValue(payload.caseId);
        const tenant = payload.tenant ? String(payload.tenant).trim() : null;
        const ticketNumber = payload.reportNumber ? String(payload.reportNumber).trim() : null;
        const runMode = payload.runMode === 'repeating' ? 'repeating' : 'reporting';
        const now = new Date().toISOString();

        const cbStatus = event === 'case_created' ? 'running' : (payload.status || 'done');
        const cbAlertCount = Number(payload.alertCount) > 0
          ? Number(payload.alertCount)
          : (payload.markdown ? inferAlertCountFromMarkdown(payload.markdown) : undefined);
        const patch = sanitizeHistoryPatch({
          workspace: ws,
          mode: runMode,
          repeatOptions: payload.runOptions,
          tenant: tenant || undefined,
          ticketNumber: ticketNumber || undefined,
          irisCaseId: caseId || undefined,
          caseName: payload.caseName || undefined,
          severity: payload.severity || undefined,
          classification: payload.classification || undefined,
          markdown: payload.markdown || undefined,
          alertCount: cbAlertCount,
          finishedAt: cbStatus === 'done' ? now : undefined,
          status: cbStatus,
          source: 'n8n-callback',
          createdByUserId: payload.createdByUserId || undefined,
          createdByName: payload.createdBy || payload.createdByName || undefined,
        });

        let record = null;
        if (existingIdx >= 0) {
          const prev = history[existingIdx];
          const cbStart = prev.startedAt || prev.createdAt || now;
          const cbFin = patch.finishedAt || prev.finishedAt || (cbStatus === 'done' ? now : null);
          let cbDur = prev.durationMs;
          if (cbDur == null && cbStatus === 'done' && cbFin && Number.isFinite(Date.parse(cbStart))) {
            cbDur = Math.max(0, Date.parse(cbFin) - Date.parse(cbStart));
          }
          record = {
            ...prev,
            ...patch,
            workspace: ws,
            startedAt: cbStart,
            finishedAt: cbFin,
            durationMs: cbDur ?? null,
            alertCount: patch.alertCount || prev.alertCount || 1,
            createdByUserId: prev.createdByUserId || patch.createdByUserId || null,
            createdByUsername: prev.createdByUsername || patch.createdByUsername || null,
            createdByName: prev.createdByName || patch.createdByName || null,
            reviewedByUserId: prev.reviewedByUserId || null,
            reviewedByUsername: prev.reviewedByUsername || null,
            reviewedByName: prev.reviewedByName || null,
            updatedAt: now,
          };
          history[existingIdx] = record;
        } else {
          const id = jobId || ('n8n_' + crypto.randomBytes(6).toString('hex'));
          record = {
            id,
            workspace: ws,
            createdAt: now,
            updatedAt: now,
            mode: runMode,
            repeatOptions: patch.repeatOptions || null,
            tenant: patch.tenant || null,
            ticketNumber: patch.ticketNumber || null,
            irisCaseId: patch.irisCaseId || null,
            caseName: patch.caseName || null,
            severity: patch.severity || null,
            classification: patch.classification || null,
            status: patch.status || (event === 'case_created' ? 'running' : 'done'),
            execId: null,
            waitingUrl: null,
            errorMsg: null,
            markdown: patch.markdown || null,
            source: 'n8n-callback',
            createdByUserId: patch.createdByUserId || null,
            createdByUsername: patch.createdByUsername || null,
            createdByName: patch.createdByName || null,
            reviewedByUserId: null,
            reviewedByUsername: null,
            reviewedByName: null,
            reviewedAt: null,
            reviewDecision: null,
          };
          history.unshift(record);
        }

        let countersChanged = false;
        const createdNewCase = runMode === 'reporting' || Boolean(payload.irisCaseCreated) || Boolean(payload.runOptions?.createIrisCase);
        if (createdNewCase && caseId && shouldAdvance(bucket.lastIrisCaseId, caseId, false)) {
          bucket.lastIrisCaseId = caseId;
          countersChanged = true;
        }
        if (runMode === 'reporting' && tenant && ticketNumber && shouldAdvance(bucket.ticketsByTenant[tenant], ticketNumber, false)) {
          bucket.ticketsByTenant[tenant] = ticketNumber;
          if (!bucket.tenants.includes(tenant)) bucket.tenants.push(tenant);
          countersChanged = true;
        }

        if (countersChanged) saveCounters(ws, 'n8n-callback:' + event);
        saveHistory(record);
        if (record.status === 'done' || event === 'case_created') {
          recordCaseActivityFromRecord(record);
        }
        if (queueNotifier && record.id) {
          setImmediate(() => { try { queueNotifier(record.id); } catch {} });
        }
        return {
          ok: true,
          workspace: ws,
          event,
          record,
          counters: JSON.parse(JSON.stringify(bucket)),
        };
      });
    },

    setQueueNotifier(fn) {
      queueNotifier = typeof fn === 'function' ? fn : null;
    },

    getRawQueueJobs() {
      return queueJobs.slice();
    },

    getQueueJobById(id) {
      return queueJobs.find((x) => x.id === String(id)) || null;
    },

    hasApprovalForJob(jobId, irisCaseId = null, ws = 'asoc') {
      const targetWs = normalizeWorkspace(ws, 'asoc');
      const cid = normalizeCaseIdValue(irisCaseId);
      return approvals.some((a) =>
        (jobId && a.jobId === String(jobId))
        || (cid && a.irisCaseId === cid && normalizeWorkspace(a.workspace, 'asoc') === targetWs),
      );
    },

    listQueueJobs(filters = {}) {
      const wsRaw = String(filters.workspace || 'all').trim().toLowerCase();
      const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
      const includeDismissed = Boolean(filters.includeDismissed);
      const items = queueJobs
        .filter((j) => {
          if (!includeDismissed && j.dismissedFromQueue) return false;
          if (wsFilter && j.workspace !== wsFilter) return false;
          return true;
        })
        .map(sanitizeQueueJobPublic);
      return {
        ok: true,
        items,
        counts: queueCounts(),
      };
    },

    enqueueQueueJobs(payload = {}, actorUser = null) {
      return withLock(() => {
        const list = Array.isArray(payload.jobs)
          ? payload.jobs
          : (Array.isArray(payload.cards) ? payload.cards : [payload]);
        if (!list.length) {
          throw Object.assign(new Error('Minimal satu form harus dikirim'), { status: 400 });
        }
        const defaultWs = normalizeWorkspace(payload.workspace, 'asoc');
        const defaultSubmitMode = payload.submitMode === 'parallel' ? 'parallel' : 'sequential';
        const effSettings = getWorkspaceSettings();
        const actorId = actorUser?.id || null;
        const actorName = actorUser ? (actorUser.displayName || actorUser.username) : (String(payload.createdBy || '').trim() || null);
        const now = new Date().toISOString();
        const created = [];

        for (const rawItem of list) {
          if (!rawItem || typeof rawItem !== 'object') continue;
          const ws = normalizeWorkspace(rawItem.workspace || defaultWs, defaultWs);
          const mode = (ws === 'asoc' || ws === 'poc') && rawItem.mode === 'repeating' ? 'repeating' : 'reporting';
          const gpuProfile = (rawItem.gpuProfile || payload.gpuProfile) === 'gtx' ? 'gtx' : 'a30';
          const templateProfile = (rawItem.templateProfile || payload.templateProfile || ws) === 'soc' ? 'soc' : 'asoc';
          const values = rawItem.values && typeof rawItem.values === 'object' ? { ...rawItem.values } : {};
          const rawAlert = String(values['field-3'] || '').trim();
          if (!rawAlert) {
            throw Object.assign(new Error('Raw Alert JSON wajib diisi sebelum mengirim ke antrean'), { status: 400 });
          }

          const rep = rawItem.repeatOptions && typeof rawItem.repeatOptions === 'object' ? { ...rawItem.repeatOptions } : null;
          const entersApproval = (ws === 'asoc' || ws === 'poc') && (mode === 'reporting' || Boolean(rep?.requireApproval));
          const gpuUrls = effSettings.gpuUrls || {};
          const ollamaBaseUrl = rawItem.ollamaBaseUrl || payload.ollamaBaseUrl || (gpuProfile === 'gtx' ? gpuUrls.gtx : gpuUrls.a30);

          const id = String(rawItem.historyId || rawItem.id || '').startsWith('job_')
            ? String(rawItem.historyId || rawItem.id)
            : ('job_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'));

          const job = normalizeQueueJobItem({
            id,
            workspace: ws,
            mode,
            gpuProfile,
            templateProfile,
            status: 'queued',
            submitMode: rawItem.submitMode || defaultSubmitMode,
            entersApproval,
            dismissedFromQueue: false,
            tenant: String(values['field-1'] || '').trim() || null,
            ticketNumber: String(values['field-0'] || '').trim() || null,
            irisCaseId: normalizeCaseIdValue(values['field-2']),
            historyId: id,
            payload: {
              values,
              alertCount: countAlertsInRawPayload(rawAlert),
              repeatOptions: rep,
              forceManualCaseId: Boolean(rawItem.forceManualCaseId),
              ollamaBaseUrl,
              callbackUrl: rawItem.callbackUrl || payload.callbackUrl || null,
              autoNumber: rawItem.autoNumber !== false && payload.autoNumber !== false,
              autoResume: rawItem.autoResume !== false && payload.autoResume !== false,
              rewriteHost: rawItem.rewriteHost !== false && payload.rewriteHost !== false,
              timeoutMin: rawItem.timeoutMin || payload.timeoutMin || 30,
              forceLegacyCharlie: Boolean(rawItem.forceLegacyCharlie || payload.forceLegacyCharlie),
            },
            createdByUserId: actorId,
            createdByName: actorName,
            createdAt: now,
            updatedAt: now,
          });

          queueJobs.push(job);
          saveQueueJob(job);
          created.push(sanitizeQueueJobPublic(job));
        }

        return {
          ok: true,
          jobs: created,
          counts: queueCounts(),
        };
      });
    },

    updateQueueJob(id, patch = {}) {
      return withLock(() => {
        const idx = queueJobs.findIndex((x) => x.id === String(id));
        if (idx === -1) return null;
        const prev = queueJobs[idx];
        const next = normalizeQueueJobItem({
          ...prev,
          ...patch,
          id: prev.id,
          updatedAt: new Date().toISOString(),
        });
        queueJobs[idx] = next;
        saveQueueJob(next);
        return sanitizeQueueJobPublic(next);
      });
    },

    cancelQueueJob(id) {
      return withLock(() => {
        const idx = queueJobs.findIndex((x) => x.id === String(id));
        if (idx === -1) return null;
        const job = queueJobs[idx];
        if (job.readonly || job.sourceEngine === 'mecoptera' || String(job.id || '').startsWith('run_')) {
          throw Object.assign(new Error('Job ini dijalankan oleh Mecoptera; kelola melalui antrean Mecoptera'), { status: 400 });
        }
        if (job.status === 'queued' || job.status === 'running') {
          job.status = 'cancelled';
          job.finishedAt = new Date().toISOString();
          job.updatedAt = job.finishedAt;
          job.errorInfo = { message: 'Dibatalkan oleh pengguna', hint: '', detail: '' };
          saveQueueJob(job);
        }
        return { ok: true, job: sanitizeQueueJobPublic(job), counts: queueCounts() };
      });
    },

    retryQueueJob(id) {
      return withLock(() => {
        const idx = queueJobs.findIndex((x) => x.id === String(id));
        if (idx === -1) return null;
        const job = queueJobs[idx];
        if (job.readonly || job.sourceEngine === 'mecoptera' || String(job.id || '').startsWith('run_')) {
          throw Object.assign(new Error('Job ini dijalankan oleh Mecoptera; kelola melalui antrean Mecoptera'), { status: 400 });
        }
        const rawAlert = String(job.payload?.values?.['field-3'] || '').trim();
        if (!rawAlert) {
          throw Object.assign(new Error('Raw alert tidak lagi ada di antrean (gunakan Salin Log dari Riwayat)'), { status: 400 });
        }
        job.status = 'queued';
        job.dismissedFromQueue = false;
        job.errorInfo = null;
        job.result = null;
        job.finishedAt = null;
        job.updatedAt = new Date().toISOString();
        saveQueueJob(job);
        return { ok: true, job: sanitizeQueueJobPublic(job), counts: queueCounts() };
      });
    },

    deleteQueueJob(id) {
      return withLock(() => {
        const before = queueJobs.length;
        const target = queueJobs.find((x) => x.id === String(id));
        if (!target) return null;
        if (target.readonly || target.sourceEngine === 'mecoptera' || String(target.id || '').startsWith('run_')) {
          throw Object.assign(new Error('Job ini dijalankan oleh Mecoptera; hapus melalui antrean Mecoptera'), { status: 400 });
        }
        queueJobs = queueJobs.filter((x) => x.id !== String(id));
        if (queueJobs.length !== before) {
          saveQueueJob(null, String(id), null);
        }
        return { ok: true, counts: queueCounts() };
      });
    },

    purgeQueueJobs({ workspace = 'all', confirmPhrase = '' } = {}) {
      if (String(confirmPhrase || '').trim() !== 'PURGE ANTRIAN') {
        throw Object.assign(new Error('Frasa konfirmasi harus persis "PURGE ANTRIAN"'), { status: 400 });
      }
      return withLock(() => {
        const wsRaw = String(workspace || 'all').trim().toLowerCase();
        const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
        const removed = [];
        const kept = [];
        for (const j of queueJobs) {
          if (!wsFilter || j.workspace === wsFilter) removed.push(j);
          else kept.push(j);
        }
        queueJobs = kept;
        if (!wsFilter) {
          saveQueueJob(null, null, 'all');
        } else {
          saveQueueJob(null, null, wsFilter);
        }
        return {
          ok: true,
          purgedCount: removed.length,
          removedIds: removed.map((j) => j.id),
          counts: queueCounts(),
        };
      });
    },

    resolveApprovalCreator(item) {
      if (!item || typeof item !== 'object') return null;
      if (item.createdByName || item.createdByUsername) {
        return {
          createdByUserId: item.createdByUserId || null,
          createdByUsername: item.createdByUsername || null,
          createdByName: item.createdByName || null,
        };
      }
      const itemWs = normalizeWorkspace(item.workspace, 'asoc');
      const linked = (item.jobId && history.find((h) => h.id === item.jobId))
        || (item.irisCaseId && history.find((h) => normalizeWorkspace(h.workspace, 'asoc') === itemWs && h.irisCaseId === item.irisCaseId))
        || (item.tenant && item.ticketNumber && history.find((h) =>
          normalizeWorkspace(h.workspace, 'asoc') === itemWs
          && String(h.tenant || '').toLowerCase() === String(item.tenant).toLowerCase()
          && String(h.ticketNumber || '') === String(item.ticketNumber),
        ));
      if (linked && (linked.createdByName || linked.createdByUsername)) {
        return {
          createdByUserId: linked.createdByUserId || null,
          createdByUsername: linked.createdByUsername || null,
          createdByName: linked.createdByName || null,
        };
      }
      return null;
    },

    listApprovals(filters = {}, actorUser = null, extraOpts = {}) {
      refreshExpiredApprovals();
      const limit = Math.min(Math.max(Number(filters.limit) || 200, 1), MAX_APPROVALS);
      const wsRaw = String(filters.workspace || 'all').trim().toLowerCase();
      const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
      const statusRaw = String(filters.status || 'all').trim().toLowerCase();
      const statusFilter = statusRaw === 'all' ? null : statusRaw;
      const tenant = String(filters.tenant || '').trim().toLowerCase();
      const severity = String(filters.severity || '').trim().toUpperCase();
      const classFilter = String(filters.classification || '').trim().toLowerCase();
      const createdByRaw = String(filters.createdBy || filters.creator || '').trim();
      const createdByLower = createdByRaw.toLowerCase();
      const currentAnalyst = String(filters.currentAnalyst || '').trim();
      const sortRaw = String(filters.sort || 'newest').trim().toLowerCase();
      const sortMode = new Set(['newest', 'oldest', 'case_desc', 'case_asc', 'sev_desc', 'sev_asc']).has(sortRaw) ? sortRaw : 'newest';
      const q = String(filters.q || '').trim().toLowerCase();
      const resolveAvatar = typeof extraOpts?.resolveAvatar === 'function' ? extraOpts.resolveAvatar : null;

      const enriched = approvals.map((item) => {
        const resolved = this.resolveApprovalCreator(item);
        const base = resolved ? { ...item, ...resolved } : { ...item };
        if (resolveAvatar) {
          base.createdByAvatarUrl = resolveAvatar({
            userId: base.createdByUserId,
            username: base.createdByUsername,
            name: base.createdByName,
          }) || null;
          if (base.decidedBy || base.decidedByUserId) {
            base.decidedByAvatarUrl = resolveAvatar({
              userId: base.decidedByUserId,
              username: base.decidedByUsername,
              name: base.decidedBy,
            }) || null;
          }
        }
        return base;
      });

      const selfIdentity = actorUser
        ? {
            id: actorUser.id || null,
            username: actorUser.username || null,
            name: actorUser.displayName || actorUser.username || null,
          }
        : (currentAnalyst ? { id: null, username: currentAnalyst, name: currentAnalyst } : null);

      const matchesCreatorIdentity = (item, identity) => {
        if (!identity) return false;
        const itemId = item.createdByUserId ? String(item.createdByUserId) : '';
        const itemUser = item.createdByUsername ? String(item.createdByUsername).toLowerCase() : '';
        const itemName = item.createdByName ? String(item.createdByName).toLowerCase() : '';
        if (identity.id && itemId && itemId === String(identity.id)) return true;
        if (identity.username && itemUser && itemUser === String(identity.username).toLowerCase()) return true;
        if (identity.name && itemName && itemName === String(identity.name).toLowerCase()) return true;
        if (identity.username && itemName && itemName === String(identity.username).toLowerCase()) return true;
        return false;
      };

      const creatorKeyOf = (item) => {
        if (item.createdByUserId) return String(item.createdByUserId);
        if (item.createdByUsername) return String(item.createdByUsername).toLowerCase();
        if (item.createdByName) return String(item.createdByName).toLowerCase();
        return null;
      };

      const creatorMap = new Map();
      let hasUnknownCreator = false;
      for (const item of enriched) {
        const itemWs = normalizeWorkspace(item.workspace, 'asoc');
        if (wsFilter && itemWs !== wsFilter) continue;
        const cKey = creatorKeyOf(item);
        if (!cKey) {
          hasUnknownCreator = true;
          continue;
        }
        let entry = creatorMap.get(cKey);
        if (!entry) {
          entry = {
            key: cKey,
            userId: item.createdByUserId || null,
            username: item.createdByUsername || null,
            name: item.createdByName || item.createdByUsername || item.createdByUserId || cKey,
            avatarUrl: item.createdByAvatarUrl || null,
            pendingCount: 0,
            totalCount: 0,
          };
          creatorMap.set(cKey, entry);
        } else {
          if (!entry.username && item.createdByUsername) entry.username = item.createdByUsername;
          if (!entry.userId && item.createdByUserId) entry.userId = item.createdByUserId;
          if (item.createdByName && entry.name === entry.key) entry.name = item.createdByName;
        }
        entry.totalCount += 1;
        if (String(item.status || '').toLowerCase() === 'pending') {
          entry.pendingCount += 1;
        }
      }
      const creators = Array.from(creatorMap.values()).sort((a, b) =>
        String(a.name || '').localeCompare(String(b.name || ''), 'id', { sensitivity: 'base' }),
      );

      const filtered = enriched.filter((item) => {
        const itemWs = normalizeWorkspace(item.workspace, 'asoc');
        if (wsFilter && itemWs !== wsFilter) return false;
        if (statusFilter) {
          const itemSt = String(item.status || '').toLowerCase();
          if (statusFilter === 'expired') {
            if (!((itemSt === 'pending' && Boolean(item.isExpired)) || itemSt === 'expired')) return false;
          } else if (itemSt !== statusFilter) {
            return false;
          }
        }
        if (tenant && String(item.tenant || '').toLowerCase() !== tenant) return false;
        if (severity && String(item.severity || '').toUpperCase() !== severity) return false;
        if (classFilter) {
          const itemCls = String(item.classification || '').trim().toLowerCase();
          if (classFilter === 'tp' || classFilter === 'true positive') {
            if (!itemCls.includes('true positive') && itemCls !== 'tp') return false;
          } else if (classFilter === 'fp' || classFilter === 'false positive') {
            if (!itemCls.includes('false positive') && itemCls !== 'fp') return false;
          } else if (itemCls !== classFilter) {
            return false;
          }
        }
        if (createdByLower) {
          if (createdByLower === 'others' || createdByLower === 'not_me') {
            if (selfIdentity && matchesCreatorIdentity(item, selfIdentity)) return false;
          } else if (createdByLower === 'me') {
            if (!selfIdentity || !matchesCreatorIdentity(item, selfIdentity)) return false;
          } else if (createdByLower === 'unknown' || createdByLower === '__system__') {
            if (creatorKeyOf(item) !== null) return false;
          } else {
            const cKey = creatorKeyOf(item);
            const matchDirect =
              (cKey && cKey.toLowerCase() === createdByLower) ||
              (item.createdByUserId && String(item.createdByUserId).toLowerCase() === createdByLower) ||
              (item.createdByUsername && String(item.createdByUsername).toLowerCase() === createdByLower) ||
              (item.createdByName && String(item.createdByName).toLowerCase() === createdByLower);
            if (!matchDirect) return false;
          }
        }
        if (q) {
          const hay = [
            item.id,
            item.caseName,
            item.irisCaseId,
            item.ticketNumber,
            item.tenant,
            item.clientName,
            item.workflowName,
            item.classification,
            item.summary,
            item.reason,
            item.createdByName,
            item.createdByUsername,
            item.decidedBy,
            item.decidedByUsername,
            item.execId,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const parseNumericCaseId = (val) => {
        const m = String(val ?? '').match(/(\d+)/);
        return m ? Number(m[1]) : null;
      };
      const compareTime = (a, b) => {
        const ta = Date.parse(a.createdAt || '');
        const tb = Date.parse(b.createdAt || '');
        if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
        return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      };
      const compareCaseNum = (a, b, desc) => {
        const na = parseNumericCaseId(a.irisCaseId);
        const nb = parseNumericCaseId(b.irisCaseId);
        if (na === null && nb === null) return 0;
        if (na === null) return 1;
        if (nb === null) return -1;
        return desc ? (nb - na) : (na - nb);
      };

      const sorted = filtered.slice().sort((a, b) => {
        if (sortMode === 'oldest') {
          return compareTime(a, b) || compareCaseNum(a, b, false);
        }
        if (sortMode === 'case_desc') {
          return compareCaseNum(a, b, true) || compareTime(b, a);
        }
        if (sortMode === 'case_asc') {
          return compareCaseNum(a, b, false) || compareTime(a, b);
        }
        if (sortMode === 'sev_desc') {
          return (severityRank(b.severity) - severityRank(a.severity)) || compareTime(b, a);
        }
        if (sortMode === 'sev_asc') {
          return (severityRank(a.severity) - severityRank(b.severity)) || compareTime(a, b);
        }
        return compareTime(b, a) || compareCaseNum(a, b, true);
      });

      return {
        items: sorted.slice(0, limit),
        total: sorted.length,
        counts: approvalCounts(),
        creators,
        hasUnknownCreator,
      };
    },

    getApprovalById(id) {
      refreshExpiredApprovals();
      const rec = approvals.find((x) => x.id === id) || null;
      if (!rec) return null;
      const resolved = this.resolveApprovalCreator(rec);
      return resolved ? { ...rec, ...resolved } : rec;
    },

    async createApproval(payload = {}) {
      const prep = await withLock(() => {
        refreshExpiredApprovals();
        const str = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
        const rawResumeUrl = payload.resumeUrl || payload.resume_url || payload.webhookUrl || payload.resumeURL || '';
        const parsedResume = parseHttpUrl(rawResumeUrl);
        if (!parsedResume) {
          throw Object.assign(new Error('resumeUrl tidak valid atau kosong (harus http/https)'), { status: 400 });
        }
        if (!isHostAllowed(parsedResume, envCfg.approvalAllowedHosts)) {
          throw Object.assign(new Error('Host resumeUrl tidak diizinkan oleh APPROVAL_ALLOWED_HOSTS'), { status: 403 });
        }

        const resumeUrl = parsedResume.toString();
        const resumeMethod = String(payload.resumeMethod || payload.resume_method || 'POST').trim().toUpperCase() === 'GET' ? 'GET' : 'POST';
        const ws = normalizeWorkspace(payload.workspace, 'asoc');
        const workflowName = str(payload.workflowName || payload.workflow, 160) || 'n8n Workflow';
        const source = str(payload.source, 64) || 'n8n';
        const execId = str(payload.execId || payload.executionId || execIdFromResumeUrl(resumeUrl), 120);
        const jobId = str(payload.jobId || payload.dipteraJobId, 120);
        const irisCaseId = normalizeCaseIdValue(payload.caseId ?? payload.irisCaseId ?? payload.case_id);
        const rawCaseUrl = payload.caseUrl || payload.case_url || payload.linkUrl || payload.link_url || '';
        const parsedCaseUrl = parseHttpUrl(rawCaseUrl);
        const caseUrl = parsedCaseUrl ? parsedCaseUrl.toString() : null;
        const caseName = str(payload.caseName || payload.title || payload.alertTitle || payload.subject, 300)
          || (irisCaseId ? 'Case ' + irisCaseId : 'Permintaan Approval');
        const tenant = str(payload.tenant || payload.organization, 120);
        const clientName = str(payload.clientName || payload.customer_name || payload.client, 200);
        const ticketNumber = str(payload.ticketNumber || payload.reportNumber || payload.ticket, 120);
        const severity = str(payload.severity || payload.level, 32)?.toUpperCase() || null;
        const classification = str(payload.classification || payload.outcome || payload.verdict, 120);
        const openDate = str(payload.openDate || payload.open_date, 64);
        const summary = str(payload.summary || payload.message || payload.description, 4000);
        const rawMd = payload.markdown ?? payload.case_description ?? payload.reportMarkdown ?? payload.report ?? null;
        const markdown = rawMd == null ? null : (String(rawMd).slice(0, 300000) || null);
        const alertData = sanitizeAlertData(payload.alertData ?? payload.alert ?? payload.payload ?? null);
        const metadata = sanitizeMetadataMap(payload.metadata);

        const rawDeadline = payload.deadlineAt || payload.approvalDeadline || payload.expiresAt || null;
        let deadlineAt = null;
        if (rawDeadline) {
          const ms = Date.parse(String(rawDeadline));
          if (!Number.isNaN(ms)) deadlineAt = new Date(ms).toISOString();
        }

        const now = new Date().toISOString();
        const isExpiredFlag = Boolean(payload.isExpired || (deadlineAt && Date.now() >= Date.parse(deadlineAt)));
        const expiredAtVal = isExpiredFlag ? (str(payload.expiredAt, 64) || now) : null;
        const expiredNotifiedByN8n = Boolean(payload.expiredNotifiedByN8n);

        let linkedHist = jobId ? history.find((h) => h.id === jobId) : null;
        if (!linkedHist && irisCaseId) {
          linkedHist = history.find((h) => normalizeWorkspace(h.workspace, 'asoc') === ws && h.irisCaseId === irisCaseId);
        }
        if (!linkedHist && tenant && ticketNumber) {
          linkedHist = history.find((h) =>
            normalizeWorkspace(h.workspace, 'asoc') === ws
            && String(h.tenant || '').toLowerCase() === tenant.toLowerCase()
            && String(h.ticketNumber || '') === ticketNumber,
          );
        }
        const createdByUserId = str(payload.createdByUserId, 120) || linkedHist?.createdByUserId || null;
        const createdByUsername = str(payload.createdByUsername, 120) || linkedHist?.createdByUsername || null;
        const createdByName = str(payload.createdByName || payload.createdBy, 160) || linkedHist?.createdByName || null;

        const existingPending = approvals.find((x) => x.status === 'pending' && x.resumeUrl === resumeUrl);
        if (existingPending) {
          if (caseName) existingPending.caseName = caseName;
          if (summary !== null) existingPending.summary = summary;
          if (markdown !== null) existingPending.markdown = markdown;
          if (classification !== null) existingPending.classification = classification;
          if (severity !== null) existingPending.severity = severity;
          if (deadlineAt !== null) existingPending.deadlineAt = deadlineAt;
          if (tenant !== null) existingPending.tenant = tenant;
          if (clientName !== null) existingPending.clientName = clientName;
          if (ticketNumber !== null) existingPending.ticketNumber = ticketNumber;
          if (irisCaseId !== null) existingPending.irisCaseId = irisCaseId;
          if (caseUrl !== null) existingPending.caseUrl = caseUrl;
          if (alertData !== null) existingPending.alertData = alertData;
          if (metadata !== null) existingPending.metadata = metadata;
          if (isExpiredFlag) {
            existingPending.isExpired = true;
            existingPending.expiredAt = existingPending.expiredAt || expiredAtVal;
          }
          if (expiredNotifiedByN8n) existingPending.expiredNotifiedByN8n = true;
          if (!existingPending.createdByName && createdByName) {
            existingPending.createdByUserId = createdByUserId;
            existingPending.createdByUsername = createdByUsername;
            existingPending.createdByName = createdByName;
          }
          existingPending.resumeMethod = resumeMethod;
          existingPending.updatedAt = now;
          saveApprovals(existingPending);
          syncHistoryApprovalStatus(existingPending);
          return {
            deduplicated: true,
            approval: existingPending,
            cancelTargets: [],
            counts: approvalCounts(),
          };
        }

        // Auto-cancel approval & rejection lama untuk irisCaseId yang sama (Batch 2 menimpa Batch 1)
        const cancelTargets = [];
        const seenResumeUrls = new Set([resumeUrl]);
        if (irisCaseId) {
          for (const oldAppr of approvals) {
            if (oldAppr.workspace !== ws || oldAppr.irisCaseId !== irisCaseId) continue;
            if (oldAppr.status !== 'pending' && oldAppr.status !== 'expired') continue;
            if (execId && oldAppr.execId && oldAppr.execId === execId) continue;
            if (oldAppr.resumeUrl === resumeUrl) continue;

            oldAppr.status = 'cancelled';
            oldAppr.decision = 'cancel';
            oldAppr.reason = `Dibatalkan otomatis karena digantikan approval baru untuk Case ${irisCaseId}`;
            oldAppr.decidedAt = now;
            oldAppr.updatedAt = now;
            saveApprovals(oldAppr);
            if (oldAppr.resumeUrl && !seenResumeUrls.has(oldAppr.resumeUrl)) {
              seenResumeUrls.add(oldAppr.resumeUrl);
              cancelTargets.push({ ...oldAppr });
            }
          }
          for (const oldRej of rejections) {
            if (oldRej.status !== 'open') continue;
            if (normalizeWorkspace(oldRej.workspace, 'asoc') !== ws || oldRej.irisCaseId !== irisCaseId) continue;
            if (execId && oldRej.execId && oldRej.execId === execId) continue;
            if (oldRej.resumeUrl && !seenResumeUrls.has(oldRej.resumeUrl)) {
              seenResumeUrls.add(oldRej.resumeUrl);
              cancelTargets.push({
                id: oldRej.approvalId || oldRej.id,
                workspace: ws,
                resumeUrl: oldRej.resumeUrl,
                resumeMethod: oldRej.resumeMethod || 'POST',
                irisCaseId: oldRej.irisCaseId,
                execId: oldRej.execId,
                jobId: oldRej.jobId,
              });
            }
          }
        }

        const explicitAttempt = Number(payload.attempt);
        let attempt = Number.isFinite(explicitAttempt) && explicitAttempt >= 1 ? Math.floor(explicitAttempt) : 0;
        if (!attempt) {
          const prevMatches = approvals.filter((x) => {
            if (execId && x.execId && x.execId === execId) return true;
            if (jobId && x.jobId && x.jobId === jobId) return true;
            if (irisCaseId && x.irisCaseId && x.workspace === ws && x.irisCaseId === irisCaseId && x.resumeUrl === resumeUrl) return true;
            return false;
          });
          attempt = prevMatches.length + 1;
        }

        const id = String(payload.id || '').trim() || ('apr_' + crypto.randomBytes(6).toString('hex'));
        const record = {
          id,
          workspace: ws,
          status: 'pending',
          workflowName,
          source,
          execId,
          jobId,
          irisCaseId,
          caseUrl,
          caseName,
          tenant,
          clientName,
          ticketNumber,
          severity,
          classification,
          openDate,
          summary,
          markdown,
          alertData,
          metadata,
          createdByUserId,
          createdByUsername,
          createdByName,
          resumeUrl,
          resumeMethod,
          deadlineAt,
          isExpired: isExpiredFlag,
          expiredAt: expiredAtVal,
          expiredNotifiedByN8n,
          deleteState: null,
          deleteBlocked: false,
          deleteBlockedReason: null,
          irisCaseState: null,
          attempt,
          decision: null,
          reason: null,
          decidedByUserId: null,
          decidedByUsername: null,
          decidedBy: null,
          decidedAt: null,
          resumeHttpStatus: null,
          resumeResponse: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };

        approvals.unshift(record);
        saveApprovals(record);
        syncHistoryApprovalStatus(record);
        resolveOpenRejectionsFor({
          execId,
          jobId,
          irisCaseId,
          workspace: ws,
          resolvedReason: 'reapproval_requested',
        });

        return {
          deduplicated: false,
          approval: record,
          cancelTargets,
          counts: approvalCounts(),
        };
      });

      let cancelledSuperseded = 0;
      if (prep.cancelTargets.length > 0) {
        const cancelResults = await Promise.allSettled(
          prep.cancelTargets.map((t) => sendCancelSignal(t, 'superseded_by_new_approval')),
        );
        cancelledSuperseded = cancelResults.filter((r) => r.status === 'fulfilled' && r.value?.ok).length;
      }

      if (queueNotifier && prep.approval?.jobId) {
        setImmediate(() => { try { queueNotifier(prep.approval.jobId); } catch {} });
      }

      return {
        ok: true,
        approval: prep.approval,
        deduplicated: prep.deduplicated,
        cancelledSuperseded,
        counts: prep.counts,
      };
    },

    async markApprovalExpired(payload = {}) {
      const str = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
      const rawResumeUrl = payload.resumeUrl || payload.resume_url || payload.webhookUrl || payload.resumeURL || '';
      let validatedResumeUrl = null;
      if (rawResumeUrl) {
        const parsedResume = parseHttpUrl(rawResumeUrl);
        if (!parsedResume) {
          throw Object.assign(new Error('resumeUrl tidak valid (harus http/https)'), { status: 400 });
        }
        if (!isHostAllowed(parsedResume, envCfg.approvalAllowedHosts)) {
          throw Object.assign(new Error('Host resumeUrl tidak diizinkan oleh APPROVAL_ALLOWED_HOSTS'), { status: 403 });
        }
        validatedResumeUrl = parsedResume.toString();
      }

      const existingRes = await withLock(() => {
        const ws = normalizeWorkspace(payload.workspace, 'asoc');
        const approvalId = str(payload.approvalId, 120);
        const execId = str(payload.execId || payload.executionId || execIdFromResumeUrl(validatedResumeUrl), 120);
        const jobId = str(payload.jobId || payload.dipteraJobId, 120);
        const irisCaseId = normalizeCaseIdValue(payload.caseId ?? payload.irisCaseId ?? payload.case_id);
        const nowIso = new Date().toISOString();

        let target = approvalId ? approvals.find((x) => x.id === approvalId) : null;
        if (!target && execId) {
          target = approvals.find((x) => (x.status === 'pending' || x.status === 'expired') && x.execId === execId);
        }
        if (!target && validatedResumeUrl) {
          target = approvals.find((x) => (x.status === 'pending' || x.status === 'expired') && x.resumeUrl === validatedResumeUrl);
        }
        if (!target && jobId) {
          target = approvals.find((x) => (x.status === 'pending' || x.status === 'expired') && x.jobId === jobId);
        }
        if (!target && irisCaseId) {
          target = approvals.find((x) => (x.status === 'pending' || x.status === 'expired') && x.workspace === ws && x.irisCaseId === irisCaseId);
        }
        if (!target) return null;

        if (target.status === 'expired') target.status = 'pending';
        target.isExpired = true;
        target.expiredAt = target.expiredAt || str(payload.expiredAt, 64) || nowIso;
        target.expiredNotifiedByN8n = true;
        if (validatedResumeUrl) {
          target.resumeUrl = validatedResumeUrl;
          target.resumeMethod = String(payload.resumeMethod || target.resumeMethod || 'POST').trim().toUpperCase() === 'GET' ? 'GET' : 'POST';
        }
        target.updatedAt = nowIso;
        saveApprovals(target);
        syncHistoryApprovalStatus(target);
        return {
          ok: true,
          approval: target,
          counts: approvalCounts(),
        };
      });

      if (existingRes) return existingRes;
      if (!validatedResumeUrl) {
        throw Object.assign(new Error('Approval tidak ditemukan dan resumeUrl kosong'), { status: 404 });
      }
      return this.createApproval({
        ...payload,
        resumeUrl: validatedResumeUrl,
        isExpired: true,
        expiredNotifiedByN8n: true,
      });
    },

    handleDeleteResult(payload = {}) {
      return withLock(() => {
        const str = (v, max = 500) => (v == null ? null : String(v).trim().slice(0, max) || null);
        const ws = normalizeWorkspace(payload.workspace, 'asoc');
        const approvalId = str(payload.approvalId, 120);
        const execId = str(payload.execId || payload.executionId, 120);
        const irisCaseId = normalizeCaseIdValue(payload.caseId ?? payload.irisCaseId ?? payload.case_id);
        const nowIso = new Date().toISOString();

        let target = approvalId ? approvals.find((x) => x.id === approvalId) : null;
        if (!target && execId) {
          target = approvals.find((x) => x.execId === execId && ['pending', 'expired'].includes(x.status));
        }
        if (!target && irisCaseId) {
          target = approvals.find((x) => x.workspace === ws && x.irisCaseId === irisCaseId && ['pending', 'expired'].includes(x.status));
        }
        if (!target) {
          return { ok: false, error: 'Approval tidak ditemukan', counts: approvalCounts() };
        }

        const isBlocked = payload.status === 'delete_blocked' || payload.blocked === true || payload.deleted === false;
        const irisCaseState = str(payload.irisCaseState || payload.caseState, 64) || (isBlocked ? 'Closed' : 'Deleted');

        if (isBlocked) {
          const warning = str(payload.warning || payload.reason || payload.message, 2000)
            || `Case ${target.irisCaseId || ''} sudah berstatus Closed di DFIR-IRIS dan tidak boleh dihapus.`;
          target.status = 'expired';
          target.isExpired = true;
          target.deleteState = 'blocked';
          target.deleteBlocked = true;
          target.deleteBlockedReason = warning;
          target.irisCaseState = irisCaseState;
          target.lastError = warning;
          target.updatedAt = nowIso;
          saveApprovals(target);
          syncHistoryApprovalStatus(target);

          const waiter = pendingDeleteWaiters.get(target.id);
          if (waiter) {
            clearTimeout(waiter.timer);
            pendingDeleteWaiters.delete(target.id);
            waiter.resolve({ blocked: true, deleted: false, warning, approval: target });
          }
          return { ok: true, blocked: true, warning, approval: target, counts: approvalCounts() };
        }

        target.status = 'deleted';
        target.decision = 'delete';
        target.deleteState = 'deleted';
        target.deleteBlocked = false;
        target.deleteBlockedReason = null;
        target.irisCaseState = irisCaseState;
        target.decidedAt = target.decidedAt || nowIso;
        target.lastError = null;
        target.updatedAt = nowIso;
        saveApprovals(target);
        syncHistoryApprovalStatus(target);

        const waiter = pendingDeleteWaiters.get(target.id);
        if (waiter) {
          clearTimeout(waiter.timer);
          pendingDeleteWaiters.delete(target.id);
          waiter.resolve({ blocked: false, deleted: true, approval: target });
        }
        return { ok: true, deleted: true, approval: target, counts: approvalCounts() };
      });
    },

    async decideApproval(id, payload = {}, actorUser = null, reqHeaders = {}) {
      const rawDecision = String(payload.decision ?? payload.action ?? payload.approvalStatus ?? '').trim().toLowerCase();
      let decision = null;
      if (['approve', 'approved', 'yes', 'true', '✅ approve'].includes(rawDecision)) {
        decision = 'approve';
      } else if (['deny', 'denied', 'decline', 'declined', 'reject', 'rejected', 'false', '❌ decline'].includes(rawDecision)) {
        decision = 'deny';
      } else if (['delete', 'delete_case', 'remove_case'].includes(rawDecision)) {
        decision = 'delete';
      } else if (['cancel', 'cancelled', 'canceled'].includes(rawDecision)) {
        decision = 'cancel';
      }
      if (!decision) {
        throw Object.assign(new Error('Decision harus "approve", "deny", "delete", atau "cancel"'), { status: 400 });
      }

      const reason = String(payload.reason ?? payload.notes ?? '').trim().slice(0, 2000) || null;
      const decidedByUserId = actorUser?.id || null;
      const decidedByUsername = actorUser?.username || null;
      const decidedBy = (actorUser ? (actorUser.displayName || actorUser.username) : null)
        || String(payload.decidedBy ?? payload.analyst ?? '').trim().slice(0, 120)
        || null;

      const prep = await withLock(() => {
        refreshExpiredApprovals();
        const record = approvals.find((x) => x.id === id);
        if (!record) {
          throw Object.assign(new Error('Approval tidak ditemukan'), { status: 404 });
        }
        if (record.status !== 'pending' && record.status !== 'expired') {
          throw Object.assign(new Error(`Approval sudah berstatus ${record.status}`), {
            status: 409,
            body: { ok: false, error: `Approval sudah berstatus ${record.status}`, approval: record, counts: approvalCounts() },
          });
        }
        if (decision === 'delete' && (record.deleteBlocked || String(record.irisCaseState || '').toLowerCase() === 'closed')) {
          const warn = record.deleteBlockedReason || `Case ${record.irisCaseId || ''} sudah berstatus Closed di DFIR-IRIS dan tidak boleh dihapus.`;
          throw Object.assign(new Error(warn), {
            status: 409,
            body: { ok: false, blocked: true, warning: warn, error: warn, approval: record, counts: approvalCounts() },
          });
        }
        if (inFlightDecisions.has(id)) {
          throw Object.assign(new Error('Approval sedang diproses oleh permintaan lain'), {
            status: 409,
            body: { ok: false, error: 'Approval sedang diproses oleh permintaan lain', approval: record, counts: approvalCounts() },
          });
        }
        const isMecopteraOwned = record.sourceEngine === 'mecoptera' || (!record.resumeUrl && (String(record.jobId || '').startsWith('run_') || String(record.id || '').startsWith('apr_20')));
        if (isMecopteraOwned && !reqHeaders['x-peer-proxy']) {
          inFlightDecisions.add(id);
          return {
            snapshot: { ...record },
            proxiedToMecoptera: true,
          };
        }
        const targetUrl = resolveEffectiveResumeTarget(record, payload);
        const parsedTarget = parseHttpUrl(targetUrl);
        if (!parsedTarget) {
          throw Object.assign(new Error('resumeUrl approval tidak valid'), { status: 400 });
        }
        if (!isHostAllowed(parsedTarget, envCfg.approvalAllowedHosts)) {
          throw Object.assign(new Error('Host resumeUrl tidak diizinkan oleh APPROVAL_ALLOWED_HOSTS'), { status: 403 });
        }
        inFlightDecisions.add(id);
        return {
          snapshot: { ...record },
          targetUrl: parsedTarget.toString(),
        };
      });

      const decidedAt = new Date().toISOString();
      const rec = prep.snapshot;

      if (prep.proxiedToMecoptera) {
        const peerBase = String(envCfg.mecopteraPeerUrl || '').trim().replace(/\/+$/, '');
        if (!peerBase) {
          inFlightDecisions.delete(id);
          throw Object.assign(new Error('MECOPTERA_PEER_URL belum dikonfigurasi'), { status: 502 });
        }
        let targetUrl = '';
        let method = 'POST';
        let fwdBody = {};
        if (decision === 'approve') {
          targetUrl = `${peerBase}/api/approvals/${encodeURIComponent(id)}/decide`;
          fwdBody = { decision: 'approve', reason: reason || '' };
        } else if (decision === 'deny') {
          targetUrl = `${peerBase}/api/approvals/${encodeURIComponent(id)}/decide`;
          fwdBody = { decision: 'reject', reason: reason || '' };
        } else if (decision === 'cancel') {
          targetUrl = `${peerBase}/api/approvals/${encodeURIComponent(id)}/cancel`;
          fwdBody = { confirmPhrase: 'CANCEL CASE' };
        } else if (decision === 'delete') {
          targetUrl = `${peerBase}/api/approvals/${encodeURIComponent(id)}`;
          method = 'DELETE';
          fwdBody = { confirmPhrase: 'HAPUS CASE' };
        }
        const headers = {
          'Content-Type': 'application/json',
          'X-Peer-Proxy': 'diptera',
        };
        if (envCfg.peerInternalSecret) headers['X-Peer-Secret'] = envCfg.peerInternalSecret;
        if (reqHeaders.cookie) headers.Cookie = reqHeaders.cookie;
        if (reqHeaders.authorization) headers.Authorization = reqHeaders.authorization;

        let peerResp = null;
        let peerBodyText = '';
        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 25000);
          try {
            peerResp = await fetch(targetUrl, {
              method,
              headers,
              body: JSON.stringify(fwdBody),
              signal: ctrl.signal,
            });
            peerBodyText = await peerResp.text();
          } finally {
            clearTimeout(timer);
          }
        } catch (err) {
          inFlightDecisions.delete(id);
          throw Object.assign(new Error('Gagal menghubungi Mecoptera untuk approval case ini: ' + err.message), { status: 502 });
        } finally {
          inFlightDecisions.delete(id);
        }

        let peerJson = null;
        try { peerJson = JSON.parse(peerBodyText); } catch {}
        if (!peerResp.ok) {
          const errMsg = peerJson?.error || peerJson?.message || peerBodyText || ('HTTP ' + peerResp.status);
          throw Object.assign(new Error('Mecoptera: ' + errMsg), {
            status: peerResp.status,
            body: { ok: false, error: 'Mecoptera: ' + errMsg, approval: rec, counts: approvalCounts() },
          });
        }
        await reloadWorkspaceFromDb(rec.workspace).catch(() => {});
        const latest = approvals.find((x) => x.id === id) || peerJson?.approval || rec;
        return {
          ok: true,
          proxiedTo: 'mecoptera',
          deleted: decision === 'delete',
          approval: latest,
          counts: approvalCounts(),
        };
      }
      const statusStr = decision === 'approve'
        ? 'approved'
        : (decision === 'deny' ? 'denied' : (decision === 'delete' ? 'delete_requested' : 'cancelled'));
      const approvalStatusLabel = decision === 'approve'
        ? '✅ Approve'
        : (decision === 'deny' ? '❌ Decline' : (decision === 'delete' ? '🗑️ Delete' : '🛑 Cancel'));
      const webhookPayload = {
        approvalId: rec.id,
        decision,
        action: decision,
        approved: decision === 'approve',
        deleteCase: decision === 'delete',
        cancelled: decision === 'cancel',
        status: statusStr,
        approvalStatus: approvalStatusLabel,
        'Approval Status': approvalStatusLabel,
        reason: reason || '',
        Reason: reason || '',
        decidedBy: decidedBy || '',
        decidedAt,
        classification: rec.classification || '',
        workspace: rec.workspace,
        caseId: rec.irisCaseId || null,
        ticketNumber: rec.ticketNumber || null,
        tenant: rec.tenant || null,
        jobId: rec.jobId || null,
      };

      let deleteWaiterPromise = null;
      if (decision === 'delete') {
        const oldWaiter = pendingDeleteWaiters.get(id);
        if (oldWaiter) {
          clearTimeout(oldWaiter.timer);
          pendingDeleteWaiters.delete(id);
        }
        deleteWaiterPromise = new Promise((resolve) => {
          const timer = setTimeout(() => {
            pendingDeleteWaiters.delete(id);
            resolve(null);
          }, 5500);
          pendingDeleteWaiters.set(id, { resolve, timer });
        });
      }

      let resp = null;
      let netErr = null;
      try {
        resp = await sendWebhookResume({
          url: prep.targetUrl,
          method: rec.resumeMethod,
          payload: webhookPayload,
          timeoutMs: envCfg.approvalResumeTimeoutMs,
          allowInsecureTls: envCfg.approvalAllowInsecureTls,
        });
      } catch (err) {
        netErr = err;
      } finally {
        inFlightDecisions.delete(id);
      }

      if (!netErr && resp && resp.statusCode >= 200 && resp.statusCode < 300) {
        if (decision === 'delete') {
          const deleteOutcome = deleteWaiterPromise ? await deleteWaiterPromise : null;
          if (deleteOutcome && deleteOutcome.blocked) {
            await withLock(() => {
              const target = approvals.find((x) => x.id === id);
              if (target) {
                target.decidedByUserId = decidedByUserId;
                target.decidedByUsername = decidedByUsername;
                target.decidedBy = decidedBy;
                target.resumeHttpStatus = resp.statusCode;
                target.resumeResponse = String(resp.body || '').slice(0, 500) || null;
                target.updatedAt = new Date().toISOString();
                saveApprovals(target);
              }
            });
            const latest = approvals.find((x) => x.id === id) || rec;
            throw Object.assign(new Error(deleteOutcome.warning), {
              status: 409,
              body: {
                ok: false,
                blocked: true,
                warning: deleteOutcome.warning,
                error: deleteOutcome.warning,
                approval: latest,
                counts: approvalCounts(),
              },
            });
          }

          return withLock(() => {
            const target = approvals.find((x) => x.id === id);
            if (!target) throw Object.assign(new Error('Approval tidak ditemukan'), { status: 404 });
            if (target.deleteState !== 'deleted' && target.deleteState !== 'blocked') {
              target.deleteState = 'checking';
            }
            if ((target.status === 'pending' || target.status === 'expired') && deleteOutcome?.deleted) {
              target.status = 'deleted';
              target.deleteState = 'deleted';
            }
            target.decision = 'delete';
            target.reason = reason;
            target.decidedByUserId = decidedByUserId;
            target.decidedByUsername = decidedByUsername;
            target.decidedBy = decidedBy;
            target.decidedAt = decidedAt;
            target.resumeHttpStatus = resp.statusCode;
            target.resumeResponse = String(resp.body || '').slice(0, 500) || null;
            if (!target.deleteBlocked) target.lastError = null;
            target.updatedAt = new Date().toISOString();
            saveApprovals(target);
            syncHistoryApprovalStatus(target);
            return {
              ok: true,
              deleted: target.status === 'deleted',
              pendingCheck: target.deleteState === 'checking',
              approval: target,
              n8nStatus: resp.statusCode,
              counts: approvalCounts(),
            };
          });
        }

        return withLock(() => {
          const target = approvals.find((x) => x.id === id);
          if (!target) throw Object.assign(new Error('Approval tidak ditemukan'), { status: 404 });
          target.status = decision === 'approve' ? 'approved' : (decision === 'deny' ? 'denied' : 'cancelled');
          target.decision = decision;
          target.reason = reason;
          target.decidedByUserId = decidedByUserId;
          target.decidedByUsername = decidedByUsername;
          target.decidedBy = decidedBy;
          target.decidedAt = decidedAt;
          target.resumeHttpStatus = resp.statusCode;
          target.resumeResponse = String(resp.body || '').slice(0, 500) || null;
          target.lastError = null;
          target.updatedAt = decidedAt;
          saveApprovals(target);
          syncHistoryApprovalStatus(target);
          recordReviewActivityFromApproval(target);
          if (decision === 'approve' || decision === 'cancel') {
            resolveOpenRejectionsFor({
              execId: target.execId,
              jobId: target.jobId,
              irisCaseId: target.irisCaseId,
              workspace: target.workspace,
              resolvedReason: decision === 'approve' ? 'approved' : 'cancelled',
            });
          }
          return {
            ok: true,
            approval: target,
            n8nStatus: resp.statusCode,
            counts: approvalCounts(),
          };
        });
      }

      const pendingWaiter = pendingDeleteWaiters.get(id);
      if (pendingWaiter) {
        clearTimeout(pendingWaiter.timer);
        pendingDeleteWaiters.delete(id);
      }

      const n8nStatus = resp?.statusCode ?? null;
      const bodyDetail = resp?.body ? summarizeWebhookErrorBody(resp.body) : '';
      const methodLabel = String(rec.resumeMethod || 'POST').toUpperCase();
      const errMsg = netErr
        ? `${netErr.message} (${methodLabel} ${prep.targetUrl})`
        : `Webhook n8n membalas HTTP ${n8nStatus} (${methodLabel} ${prep.targetUrl})${bodyDetail ? ' — ' + bodyDetail : ''}`;
      const expiredHint = [404, 409, 410].includes(n8nStatus);

      const updatedRecord = await withLock(() => {
        const target = approvals.find((x) => x.id === id);
        if (target) {
          target.resumeHttpStatus = n8nStatus;
          target.resumeResponse = resp?.body ? String(resp.body).slice(0, 500) : null;
          target.lastError = errMsg;
          target.updatedAt = new Date().toISOString();
          saveApprovals(target);
        }
        return target || rec;
      });

      throw Object.assign(new Error(errMsg), {
        status: 502,
        body: {
          ok: false,
          error: errMsg,
          n8nStatus,
          expiredHint,
          targetUrl: prep.targetUrl,
          approval: updatedRecord,
          counts: approvalCounts(),
        },
      });
    },

    updateApproval(id, payload = {}) {
      return withLock(() => {
        refreshExpiredApprovals();
        const target = approvals.find((x) => x.id === id);
        if (!target) return null;
        const allowed = new Set(['pending', 'approved', 'denied', 'revised', 'expired', 'deleted', 'cancelled']);
        if (payload.status !== undefined && allowed.has(payload.status)) {
          target.status = payload.status;
          if (payload.status === 'expired') {
            target.isExpired = true;
            target.expiredAt = target.expiredAt || new Date().toISOString();
          }
          if (payload.status === 'revised') {
            target.revisedAt = new Date().toISOString();
            target.rejectionStatus = 'resolved';
          }
        }
        if (payload.isExpired !== undefined) {
          target.isExpired = Boolean(payload.isExpired);
        }
        if (payload.lastError !== undefined) {
          target.lastError = payload.lastError == null ? null : String(payload.lastError).slice(0, 500);
        }
        if (payload.reason !== undefined) {
          target.reason = payload.reason == null ? null : String(payload.reason).slice(0, 2000);
        }
        target.updatedAt = new Date().toISOString();
        saveApprovals(target);
        syncHistoryApprovalStatus(target);
        return {
          ok: true,
          approval: target,
          counts: approvalCounts(),
        };
      });
    },

    async deleteApproval(id) {
      const prep = await withLock(() => {
        const target = approvals.find((x) => x.id === id);
        if (!target) return null;
        approvals = approvals.filter((x) => x.id !== id);
        saveApprovals(null, id);
        const shouldCancel = (target.status === 'pending' || target.status === 'expired') && Boolean(target.resumeUrl);
        return {
          cancelTarget: shouldCancel ? { ...target } : null,
          counts: approvalCounts(),
        };
      });
      if (!prep) return null;

      let cancelledExecutions = 0;
      if (prep.cancelTarget) {
        const res = await sendCancelSignal(prep.cancelTarget, 'deleted_from_diptera_approvals');
        if (res.ok) cancelledExecutions = 1;
      }
      return {
        ok: true,
        cancelledExecutions,
        counts: prep.counts,
      };
    },

    async clearApprovals({ workspace = 'all', status = 'all' } = {}) {
      const prep = await withLock(() => {
        refreshExpiredApprovals();
        const wsRaw = String(workspace || 'all').trim().toLowerCase();
        const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
        const stRaw = String(status || 'all').trim().toLowerCase();
        const stFilter = stRaw === 'all' ? null : stRaw;

        const removedAppr = [];
        const keptAppr = [];
        for (const item of approvals) {
          const matchWs = !wsFilter || normalizeWorkspace(item.workspace, 'asoc') === wsFilter;
          const itemSt = String(item.status || '').toLowerCase();
          const matchSt = !stFilter
            || (stFilter === 'expired' ? ((itemSt === 'pending' && Boolean(item.isExpired)) || itemSt === 'expired') : itemSt === stFilter);
          if (matchWs && matchSt) removedAppr.push(item);
          else keptAppr.push(item);
        }
        approvals = keptAppr;

        const removedRej = [];
        if (!stFilter || stFilter === 'denied') {
          const keptRej = [];
          for (const rej of rejections) {
            const matchWs = !wsFilter || normalizeWorkspace(rej.workspace, 'asoc') === wsFilter;
            if (matchWs) removedRej.push(rej);
            else keptRej.push(rej);
          }
          rejections = keptRej;
        }

        if (pgBackend) {
          for (const item of removedAppr) queuePg(() => pgBackend.deleteApproval(item.id));
          for (const item of removedRej) queuePg(() => pgBackend.deleteRejection(item.id));
        } else {
          if (removedAppr.length > 0 || !wsFilter) atomicWriteJson(approvalsPath, approvals);
          if (removedRej.length > 0 || (!wsFilter && (!stFilter || stFilter === 'denied'))) {
            atomicWriteJson(rejectionsPath, rejections);
          }
        }

        const cancelTargets = [];
        const seenUrls = new Set();
        for (const item of removedAppr) {
          if ((item.status === 'pending' || item.status === 'expired') && item.resumeUrl && !seenUrls.has(item.resumeUrl)) {
            seenUrls.add(item.resumeUrl);
            cancelTargets.push({ ...item });
          }
        }

        return {
          deletedCount: removedAppr.length,
          deletedRejections: removedRej.length,
          cancelTargets,
          counts: approvalCounts(),
          rejectionCounts: rejectionCounts(),
        };
      });

      let cancelledExecutions = 0;
      if (prep.cancelTargets.length > 0) {
        const res = await Promise.allSettled(
          prep.cancelTargets.map((t) => sendCancelSignal(t, 'cleared_from_diptera_approvals')),
        );
        cancelledExecutions = res.filter((r) => r.status === 'fulfilled' && r.value?.ok).length;
      }

      return {
        ok: true,
        deletedCount: prep.deletedCount,
        deletedRejections: prep.deletedRejections,
        cancelledExecutions,
        counts: prep.counts,
        rejectionCounts: prep.rejectionCounts,
      };
    },

    async purgeApprovals({ workspace = 'all', status = 'all', confirmPhrase = '' } = {}) {
      if (String(confirmPhrase || '').trim() !== 'PURGE APPROVAL') {
        throw Object.assign(new Error('Frasa konfirmasi harus persis "PURGE APPROVAL"'), { status: 400 });
      }
      return this.clearApprovals({ workspace, status });
    },

    async updateApprovalClassification(id, payload = {}, actorUser = null) {
      const nextClass = normalizeClassificationValue(payload.classification ?? payload.value);
      if (!nextClass) {
        throw Object.assign(
          new Error('Klasifikasi harus salah satu dari: True Positive atau False Positive'),
          { status: 400 },
        );
      }

      const actorName = (actorUser ? (actorUser.displayName || actorUser.username) : null)
        || String(payload.updatedBy || '').trim().slice(0, 120)
        || null;
      const nowIso = new Date().toISOString();

      const updatedSnap = await withLock(() => {
        refreshExpiredApprovals();
        const target = approvals.find((x) => x.id === id);
        if (!target) throw Object.assign(new Error('Approval tidak ditemukan'), { status: 404 });

        target.classification = nextClass;
        if (target.markdown) {
          target.markdown = rewriteMarkdownClassification(target.markdown, nextClass);
          target.summary = extractSummaryFromMarkdown(target.markdown) || target.summary;
        }
        target.classificationUpdatedBy = actorName;
        target.classificationUpdatedAt = nowIso;
        target.updatedAt = nowIso;
        saveApprovals(target);

        const hist = (target.jobId && history.find((h) => h.id === target.jobId))
          || (target.irisCaseId && history.find((h) => h.workspace === target.workspace && h.irisCaseId === target.irisCaseId))
          || null;
        if (hist) {
          hist.classification = nextClass;
          if (hist.markdown) hist.markdown = rewriteMarkdownClassification(hist.markdown, nextClass);
          hist.updatedAt = nowIso;
          saveHistory(hist);
        }

        return {
          approval: { ...target },
          eff: getWorkspaceSettings(),
        };
      });

      const rec = updatedSnap.approval;
      const numericCaseId = rec.irisCaseId ? String(rec.irisCaseId).replace(/^#+/, '').trim() : '';
      let irisSynced = false;
      let irisHttpStatus = null;
      let irisSyncError = null;

      if (/^\d+$/.test(numericCaseId)) {
        const eff = updatedSnap.eff;
        const asocSet = eff.workspaces?.asoc || {};
        const webhookUrl = eff.irisClassificationWebhookUrl
          || ((asocSet.webhookBaseUrl || asocSet.baseUrl || '').replace(/\/+$/, '') + '/webhook/' + (envCfg.irisClassificationWebhookPath || 'diptera-iris-classification'));
        const statusId = classificationToIrisStatusId(nextClass);
        const secret = String(envCfg.approvalSecret || '').trim();
        const headers = { 'Content-Type': 'application/json' };
        if (secret) headers['X-Diptera-Secret'] = secret;

        try {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), Math.min(envCfg.approvalResumeTimeoutMs || 15000, 15000));
          try {
            const resp = await fetch(webhookUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                caseId: Number(numericCaseId),
                irisCaseId: rec.irisCaseId,
                classification: nextClass,
                statusId,
                markdown: rec.markdown || '',
                updatedBy: actorName || '',
                workspace: rec.workspace,
                approvalId: rec.id,
              }),
              signal: ctrl.signal,
            });
            irisHttpStatus = resp.status;
            if (resp.ok) {
              irisSynced = true;
            } else {
              const txt = await resp.text().catch(() => '');
              irisSyncError = `Webhook IRIS membalas HTTP ${resp.status}${txt ? ': ' + txt.slice(0, 200) : ''}`;
            }
          } finally {
            clearTimeout(timer);
          }
        } catch (err) {
          irisSyncError = err?.message || 'Gagal menghubungi webhook n8n klasifikasi IRIS';
        }

        await withLock(() => {
          const t = approvals.find((x) => x.id === id);
          if (t) {
            t.irisSyncStatus = irisSynced ? 'synced' : 'error';
            t.irisSyncError = irisSyncError;
            t.irisSyncedAt = irisSynced ? new Date().toISOString() : (t.irisSyncedAt || null);
            saveApprovals(t);
          }
        });
      }

      const finalApproval = approvals.find((x) => x.id === id) || rec;
      return {
        ok: true,
        approval: finalApproval,
        classification: nextClass,
        irisSynced,
        irisHttpStatus,
        irisSyncError,
        counts: approvalCounts(),
      };
    },

    listRejections(filters = {}) {
      const limit = Math.min(Math.max(Number(filters.limit) || 100, 1), MAX_REJECTIONS);
      const wsRaw = String(filters.workspace || 'all').trim().toLowerCase();
      const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
      const statusRaw = String(filters.status || 'all').trim().toLowerCase();
      const statusFilter = statusRaw === 'all' ? null : statusRaw;
      const q = String(filters.q || '').trim().toLowerCase();

      const filtered = rejections.filter((item) => {
        const itemWs = normalizeWorkspace(item.workspace, 'asoc');
        if (wsFilter && itemWs !== wsFilter) return false;
        if (statusFilter && String(item.status || '').toLowerCase() !== statusFilter) return false;
        if (q) {
          const hay = [
            item.id,
            item.caseName,
            item.irisCaseId,
            item.ticketNumber,
            item.tenant,
            item.clientName,
            item.classification,
            item.reason,
            item.decidedBy,
            item.execId,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const sorted = filtered.slice().sort((a, b) => {
        if (!statusFilter) {
          const aOpen = a.status === 'open' ? 0 : 1;
          const bOpen = b.status === 'open' ? 0 : 1;
          if (aOpen !== bOpen) return aOpen - bOpen;
        }
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });

      return {
        items: sorted.slice(0, limit),
        total: sorted.length,
        counts: rejectionCounts(),
      };
    },

    getRejectionById(id) {
      return rejections.find((x) => x.id === id) || null;
    },

    createRejection(payload = {}) {
      return withLock(() => recordRejectionInternal(payload));
    },

    updateRejection(id, payload = {}) {
      return withLock(() => {
        const target = rejections.find((x) => x.id === id);
        if (!target) return null;
        const nowIso = new Date().toISOString();
        const allowed = new Set(['open', 'acknowledged', 'resolved']);
        let nextStatus = null;
        if (payload.status !== undefined && allowed.has(payload.status)) {
          nextStatus = payload.status;
        } else if (payload.acknowledged === true) {
          nextStatus = 'acknowledged';
        }
        if (nextStatus) {
          target.status = nextStatus;
          if (nextStatus === 'acknowledged') {
            target.acknowledgedAt = nowIso;
            const ackBy = payload.acknowledgedBy != null ? String(payload.acknowledgedBy).trim().slice(0, 120) : '';
            if (ackBy) target.acknowledgedBy = ackBy;
          } else if (nextStatus === 'resolved') {
            target.resolvedAt = nowIso;
          }
        }
        target.updatedAt = nowIso;
        saveRejections(target);

        if (target.approvalId) {
          const appr = approvals.find((a) => a.id === target.approvalId);
          if (appr) {
            appr.rejectionStatus = target.status;
            appr.updatedAt = nowIso;
            saveApprovals(appr);
          }
        }

        return {
          ok: true,
          rejection: target,
          counts: rejectionCounts(),
        };
      });
    },

    deleteRejection(id) {
      return withLock(() => {
        const before = rejections.length;
        rejections = rejections.filter((x) => x.id !== id);
        if (rejections.length === before) return null;
        saveRejections(null, id);
        return {
          ok: true,
          counts: rejectionCounts(),
        };
      });
    },

    async completeRejection(id, payload = {}, actorUser = null) {
      const completedByUserId = actorUser?.id || null;
      const completedByUsername = actorUser?.username || null;
      const completedBy = (actorUser ? (actorUser.displayName || actorUser.username) : null)
        || String(payload.completedBy ?? payload.analyst ?? '').trim().slice(0, 120)
        || null;
      const skipResume = Boolean(payload.skipResume);

      const prep = await withLock(() => {
        const record = rejections.find((x) => x.id === id);
        if (!record) {
          throw Object.assign(new Error('Notifikasi penolakan tidak ditemukan'), { status: 404 });
        }
        if (record.status === 'resolved') {
          throw Object.assign(new Error('Revisi sudah ditandai selesai sebelumnya'), {
            status: 409,
            body: { ok: false, error: 'Revisi sudah ditandai selesai sebelumnya', rejection: record, counts: rejectionCounts() },
          });
        }
        if (inFlightRejectionResumes.has(id)) {
          throw Object.assign(new Error('Permintaan penyelesaian sedang diproses'), {
            status: 409,
            body: { ok: false, error: 'Permintaan penyelesaian sedang diproses', rejection: record, counts: rejectionCounts() },
          });
        }

        const needResume = Boolean(record.resumeUrl) && !skipResume;
        let targetUrl = null;
        if (needResume) {
          targetUrl = resolveEffectiveResumeTarget(record, payload);
          const parsedTarget = parseHttpUrl(targetUrl);
          if (!parsedTarget) {
            throw Object.assign(new Error('resumeUrl penolakan tidak valid'), { status: 400 });
          }
          if (!isHostAllowed(parsedTarget, envCfg.approvalAllowedHosts)) {
            throw Object.assign(new Error('Host resumeUrl tidak diizinkan oleh APPROVAL_ALLOWED_HOSTS'), { status: 403 });
          }
          targetUrl = parsedTarget.toString();
          inFlightRejectionResumes.add(id);
        }

        return {
          snapshot: { ...record },
          needResume,
          targetUrl,
        };
      });

      const completedAt = new Date().toISOString();
      const rec = prep.snapshot;
      let resp = null;
      let netErr = null;

      if (prep.needResume) {
        const rawCaseId = rec.irisCaseId ? String(rec.irisCaseId).replace(/^#+/, '').trim() : null;
        const webhookPayload = {
          action: 'revision_completed',
          event: 'revision_completed',
          rejectionId: rec.id,
          approvalId: rec.approvalId || null,
          completedBy: completedBy || '',
          completedAt,
          workspace: rec.workspace,
          case_id: rawCaseId,
          caseId: rec.irisCaseId || null,
          ticketNumber: rec.ticketNumber || null,
          tenant: rec.tenant || null,
          jobId: rec.jobId || null,
        };
        try {
          resp = await sendWebhookResume({
            url: prep.targetUrl,
            method: rec.resumeMethod || 'POST',
            payload: webhookPayload,
            timeoutMs: envCfg.approvalResumeTimeoutMs,
            allowInsecureTls: envCfg.approvalAllowInsecureTls,
          });
        } catch (err) {
          netErr = err;
        } finally {
          inFlightRejectionResumes.delete(id);
        }

        if (netErr || !resp || resp.statusCode < 200 || resp.statusCode >= 300) {
          const n8nStatus = resp?.statusCode ?? null;
          const bodyDetail = resp?.body ? summarizeWebhookErrorBody(resp.body) : '';
          const methodLabel = String(rec.resumeMethod || 'POST').toUpperCase();
          const errMsg = netErr
            ? `${netErr.message} (${methodLabel} ${prep.targetUrl})`
            : `Webhook n8n membalas HTTP ${n8nStatus} (${methodLabel} ${prep.targetUrl})${bodyDetail ? ' — ' + bodyDetail : ''}`;
          const expiredHint = [404, 409, 410].includes(n8nStatus);
          const updatedRecord = await withLock(() => {
            const target = rejections.find((x) => x.id === id);
            if (target) {
              target.resumeHttpStatus = n8nStatus;
              target.resumeResponse = resp?.body ? String(resp.body).slice(0, 500) : null;
              target.lastError = errMsg;
              target.updatedAt = new Date().toISOString();
              saveRejections(target);
            }
            return target || rec;
          });
          throw Object.assign(new Error(errMsg), {
            status: 502,
            body: {
              ok: false,
              error: errMsg,
              n8nStatus,
              expiredHint,
              rejection: updatedRecord,
              counts: rejectionCounts(),
            },
          });
        }
      }

      return withLock(() => {
        const target = rejections.find((x) => x.id === id);
        if (!target) throw Object.assign(new Error('Notifikasi penolakan tidak ditemukan'), { status: 404 });

        target.status = 'resolved';
        target.resolvedReason = skipResume ? 'manual_complete' : 'revision_completed';
        target.acknowledgedBy = completedBy || target.acknowledgedBy;
        target.acknowledgedAt = target.acknowledgedAt || completedAt;
        target.completedByUserId = completedByUserId;
        target.completedByUsername = completedByUsername;
        target.completedBy = completedBy;
        target.completedAt = completedAt;
        target.resolvedAt = completedAt;
        target.resumeHttpStatus = resp?.statusCode ?? null;
        target.resumeResponse = resp?.body ? String(resp.body).slice(0, 500) : null;
        target.lastError = null;
        target.updatedAt = completedAt;
        saveRejections(target);

        const ws = normalizeWorkspace(target.workspace, 'asoc');
        let apprChanged = false;
        for (const appr of approvals) {
          const isMatch = (target.approvalId && appr.id === target.approvalId) ||
            (appr.status === 'denied' && (
              (target.execId && appr.execId === target.execId) ||
              (target.jobId && appr.jobId === target.jobId) ||
              (target.irisCaseId && appr.irisCaseId === target.irisCaseId && appr.workspace === ws)
            ));
          if (!isMatch) continue;
          if (appr.status === 'denied') {
            appr.status = 'revised';
            appr.revisedAt = completedAt;
            appr.revisedByUserId = completedByUserId;
            appr.revisedBy = completedBy;
          }
          appr.rejectionStatus = 'resolved';
          appr.updatedAt = completedAt;
          apprChanged = true;
          if (pgBackend) saveApprovals(appr);
        }
        if (!pgBackend && apprChanged) saveApprovals();

        let histChanged = false;
        const hist = target.jobId
          ? history.find((h) => h.id === target.jobId)
          : (target.irisCaseId ? history.find((h) => h.workspace === ws && h.irisCaseId === target.irisCaseId) : null);
        if (hist && hist.approvalStatus === 'denied') {
          hist.approvalStatus = 'revised';
          hist.updatedAt = completedAt;
          histChanged = true;
          if (pgBackend) saveHistory(hist);
        }
        if (!pgBackend && histChanged) saveHistory();

        return {
          ok: true,
          resumedN8n: Boolean(prep.needResume),
          n8nStatus: resp?.statusCode ?? null,
          rejection: target,
          counts: rejectionCounts(),
          approvalCounts: approvalCounts(),
        };
      });
    },

    getStats({ period = 'today', workspace = 'all', usersList = [], currentUser = null, nowMs = Date.now() } = {}) {
      const wsRaw = String(workspace || 'all').trim().toLowerCase();
      const wsFilter = wsRaw === 'all' ? null : normalizeWorkspace(wsRaw, 'asoc');
      const todayKey = toWibDateKey(nowMs);
      const validPeriods = ['today', 'week', 'month', 'year'];
      const activePeriod = validPeriods.includes(String(period).toLowerCase()) ? String(period).toLowerCase() : 'today';

      // Build user directory index: when Manajemen User directory is active, restrict leaderboard to active registered users
      const hasUserDirectory = Array.isArray(usersList) && usersList.length > 0;
      const userMap = new Map();
      for (const u of (usersList || [])) {
        if (!u || u.isActive === false) continue;
        userMap.set(String(u.id), {
          userId: String(u.id),
          username: u.username || String(u.id),
          displayName: u.displayName || u.username || String(u.id),
          role: u.role || 'analyst',
          avatarUrl: u.avatarUrl || null,
        });
      }

      const ensureEntry = (uid, fallbackName) => {
        if (!userMap.has(uid)) {
          userMap.set(uid, {
            userId: uid,
            username: fallbackName || uid,
            displayName: fallbackName || uid.replace(/^name:/, ''),
            role: 'analyst',
            avatarUrl: null,
          });
        }
        return userMap.get(uid);
      };

      const resolveCanonicalId = (rawId, rawUsername, rawName) => {
        const direct = resolveUserDirectoryMatch(rawId, usersList);
        if (direct && userMap.has(direct)) return direct;
        const byUsername = resolveUserDirectoryMatch(rawUsername, usersList);
        if (byUsername && userMap.has(byUsername)) return byUsername;
        const byName = resolveUserDirectoryMatch(rawName, usersList);
        if (byName && userMap.has(byName)) return byName;
        if (hasUserDirectory) return null;
        const fallback = resolveActivityActorId(rawId, rawUsername, rawName);
        if (fallback) {
          ensureEntry(fallback, rawName || rawUsername || rawId);
        }
        return fallback;
      };

      const computeRangeMetrics = (startKey, endKey) => {
        // Per canonical user per day per ws: merge live records and persisted activityDays floor via Math.max
        const liveCells = new Map();
        const getCell = (uid, dk, ws) => {
          const k = `${uid}|${dk}|${ws}`;
          if (!liveCells.has(k)) {
            liveCells.set(k, { alertsSubmitted: 0, casesCreated: 0, reviewsCompleted: 0, reviewDurationMsTotal: 0 });
          }
          return liveCells.get(k);
        };

        for (const h of history) {
          const hWs = normalizeWorkspace(h.workspace, 'asoc');
          if (wsFilter && hWs !== wsFilter) continue;
          if (h.status !== 'done' && h.status !== 'awaiting_approval') continue;
          const dk = toWibDateKey(h.createdAt || h.updatedAt);
          if (startKey && (dk < startKey || dk > endKey)) continue;
          const uid = resolveCanonicalId(h.createdByUserId, h.createdByUsername, h.createdByName);
          if (!uid) continue;
          const c = getCell(uid, dk, hWs);
          c.casesCreated += 1;
          c.alertsSubmitted += Number(h.alertCount) > 0 ? Number(h.alertCount) : inferAlertCountFromMarkdown(h.markdown);
        }

        for (const a of approvals) {
          const aWs = normalizeWorkspace(a.workspace, 'asoc');
          if (wsFilter && aWs !== wsFilter) continue;
          if (!a.decidedAt || !['approved', 'denied', 'revised'].includes(a.status)) continue;
          const dk = toWibDateKey(a.decidedAt);
          if (startKey && (dk < startKey || dk > endKey)) continue;
          const uid = resolveCanonicalId(a.decidedByUserId, a.decidedByUsername, a.decidedBy);
          if (!uid) continue;
          const c = getCell(uid, dk, aWs);
          c.reviewsCompleted += 1;
          const sMs = Date.parse(a.createdAt || '');
          const eMs = Date.parse(a.decidedAt || '');
          if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs >= sMs) {
            c.reviewDurationMsTotal += (eMs - sMs);
          }
        }

        const mergedCells = new Map(liveCells);
        for (const row of activityDaysMap.values()) {
          if (wsFilter && row.workspace !== wsFilter) continue;
          if (startKey && (row.activityDate < startKey || row.activityDate > endKey)) continue;
          const uid = resolveCanonicalId(row.userId, row.username || row.userId, row.displayName || null);
          if (!uid) continue;
          const k = `${uid}|${row.activityDate}|${row.workspace}`;
          const cur = mergedCells.get(k) || { alertsSubmitted: 0, casesCreated: 0, reviewsCompleted: 0, reviewDurationMsTotal: 0 };
          mergedCells.set(k, {
            alertsSubmitted: Math.max(cur.alertsSubmitted, row.alertsSubmitted),
            casesCreated: Math.max(cur.casesCreated, row.casesCreated),
            reviewsCompleted: Math.max(cur.reviewsCompleted, row.reviewsCompleted),
            reviewDurationMsTotal: Math.max(cur.reviewDurationMsTotal, row.reviewDurationMsTotal),
          });
        }

        const totalsByUser = new Map();
        for (const [k, val] of mergedCells.entries()) {
          const uid = k.split('|')[0];
          if (!totalsByUser.has(uid)) {
            totalsByUser.set(uid, { alertsSubmitted: 0, casesCreated: 0, reviewsCompleted: 0, reviewDurationMsTotal: 0 });
          }
          const t = totalsByUser.get(uid);
          t.alertsSubmitted += val.alertsSubmitted;
          t.casesCreated += val.casesCreated;
          t.reviewsCompleted += val.reviewsCompleted;
          t.reviewDurationMsTotal += val.reviewDurationMsTotal;
        }
        return totalsByUser;
      };

      // Streak per user across all workspaces (streak reflects overall analyst workdays)
      const activeDatesByUser = new Map();
      const addActiveDate = (uid, dk) => {
        if (!uid || !dk) return;
        if (!activeDatesByUser.has(uid)) activeDatesByUser.set(uid, new Set());
        activeDatesByUser.get(uid).add(dk);
      };
      for (const h of history) {
        if (h.status !== 'done' && h.status !== 'awaiting_approval') continue;
        const uid = resolveCanonicalId(h.createdByUserId, h.createdByUsername, h.createdByName);
        if (uid) addActiveDate(uid, toWibDateKey(h.createdAt || h.updatedAt));
      }
      for (const a of approvals) {
        if (!a.decidedAt || !['approved', 'denied', 'revised'].includes(a.status)) continue;
        const uid = resolveCanonicalId(a.decidedByUserId, a.decidedByUsername, a.decidedBy);
        if (uid) addActiveDate(uid, toWibDateKey(a.decidedAt));
      }
      for (const row of activityDaysMap.values()) {
        if (row.casesCreated > 0 || row.reviewsCompleted > 0) {
          const uid = resolveCanonicalId(row.userId, row.username || row.userId, row.displayName || null);
          if (uid) addActiveDate(uid, row.activityDate);
        }
      }
      for (const sRow of streakStatsMap.values()) {
        if (sRow.bestStreak > 0) {
          resolveCanonicalId(sRow.userId, sRow.username || sRow.userId, sRow.displayName || null);
        }
      }

      const streakByUser = new Map();
      for (const uid of userMap.keys()) {
        let persistedBest = streakStatsMap.get(uid)?.bestStreak || 0;
        for (const [sUid, sRow] of streakStatsMap.entries()) {
          if (resolveUserDirectoryMatch(sUid, usersList) === uid) {
            persistedBest = Math.max(persistedBest, sRow.bestStreak || 0);
          }
        }
        const st = computeWeekdayStreak(activeDatesByUser.get(uid) || [], todayKey, persistedBest);
        streakByUser.set(uid, st);
      }

      const activeRange = wibPeriodRange(activePeriod, nowMs);
      const selectedMetrics = computeRangeMetrics(activeRange.startKey, activeRange.endKey);

      const leaderboard = [];
      for (const [uid, info] of userMap.entries()) {
        const m = selectedMetrics.get(uid) || { alertsSubmitted: 0, casesCreated: 0, reviewsCompleted: 0, reviewDurationMsTotal: 0 };
        const st = streakByUser.get(uid) || computeWeekdayStreak([], todayKey, 0);
        const avgReviewMs = m.reviewsCompleted > 0 ? Math.round(m.reviewDurationMsTotal / m.reviewsCompleted) : null;
        leaderboard.push({
          ...info,
          alertsSubmitted: m.alertsSubmitted,
          casesCreated: m.casesCreated,
          casesReviewed: m.reviewsCompleted,
          avgReviewMs,
          currentStreak: st.currentStreak,
          bestStreak: st.bestStreak,
          streakStatus: st.streakStatus,
          activeToday: st.activeToday,
        });
      }

      const meId = currentUser
        ? resolveCanonicalId(currentUser.id, currentUser.username, currentUser.displayName)
        : (leaderboard[0]?.userId || null);

      const personalPeriods = {};
      for (const pKey of validPeriods) {
        const rng = wibPeriodRange(pKey, nowMs);
        const pMetrics = computeRangeMetrics(rng.startKey, rng.endKey);
        const my = (meId && pMetrics.get(meId)) || { alertsSubmitted: 0, casesCreated: 0, reviewsCompleted: 0, reviewDurationMsTotal: 0 };
        personalPeriods[pKey] = {
          period: pKey,
          startDate: rng.startKey,
          endDate: rng.endKey,
          alertsSubmitted: my.alertsSubmitted,
          casesCreated: my.casesCreated,
          casesReviewed: my.reviewsCompleted,
          avgReviewMs: my.reviewsCompleted > 0 ? Math.round(my.reviewDurationMsTotal / my.reviewsCompleted) : null,
        };
      }

      const meInfo = (meId && userMap.get(meId)) || (currentUser ? {
        userId: currentUser.id,
        username: currentUser.username,
        displayName: currentUser.displayName || currentUser.username,
        role: currentUser.role || 'analyst',
        avatarUrl: currentUser.avatarUrl || null,
      } : null);
      const meStreak = (meId && streakByUser.get(meId)) || computeWeekdayStreak([], todayKey, 0);

      const recentActivitiesRaw = [];
      for (const a of approvals) {
        const aWs = normalizeWorkspace(a.workspace, 'asoc');
        if (wsFilter && aWs !== wsFilter) continue;
        const subtitle = [a.irisCaseId ? `IRIS #${a.irisCaseId}` : (a.ticketNumber || a.tenant || 'Case'), a.ruleTitle || a.tenant]
          .filter(Boolean)
          .join(' — ');
        if (a.decidedAt && ['approved', 'denied', 'revised'].includes(a.status)) {
          const title = a.status === 'approved'
            ? 'Laporan disetujui'
            : (a.status === 'denied' ? 'Laporan ditolak' : 'Revisi selesai');
          recentActivitiesRaw.push({
            type: a.status,
            title,
            subtitle,
            timestamp: a.decidedAt,
            actorName: a.decidedBy || a.decidedByUsername || null,
            workspace: aWs,
            irisCaseId: a.irisCaseId || null,
          });
        }
        if (a.classificationUpdatedAt && a.classification) {
          recentActivitiesRaw.push({
            type: 'classification',
            title: `Klasifikasi diubah ke ${a.classification}`,
            subtitle,
            timestamp: a.classificationUpdatedAt,
            actorName: a.classificationUpdatedBy || a.decidedBy || null,
            workspace: aWs,
            irisCaseId: a.irisCaseId || null,
          });
        }
      }
      for (const h of history) {
        const hWs = normalizeWorkspace(h.workspace, 'asoc');
        if (wsFilter && hWs !== wsFilter) continue;
        if (h.status !== 'done' && h.status !== 'awaiting_approval') continue;
        const ts = h.finishedAt || h.updatedAt || h.createdAt;
        if (!ts) continue;
        const alerts = Number(h.alertCount) > 0 ? Number(h.alertCount) : inferAlertCountFromMarkdown(h.markdown);
        recentActivitiesRaw.push({
          type: 'case',
          title: h.status === 'done' ? 'Case selesai diproses' : 'Case menunggu approval',
          subtitle: `${h.irisCaseId ? `IRIS #${h.irisCaseId}` : (h.ticketNumber || h.tenant || 'Case')} · ${alerts} alert`,
          timestamp: ts,
          actorName: h.createdByName || h.createdByUsername || null,
          workspace: hWs,
          irisCaseId: h.irisCaseId || null,
        });
      }
      recentActivitiesRaw.sort((a, b) => (Date.parse(b.timestamp || '') || 0) - (Date.parse(a.timestamp || '') || 0));
      const recentActivities = recentActivitiesRaw.slice(0, 6);

      return {
        ok: true,
        period: activePeriod,
        workspace: wsFilter || 'all',
        todayWib: todayKey,
        personal: {
          user: meInfo,
          current: personalPeriods[activePeriod],
          periods: personalPeriods,
          streak: meStreak,
        },
        leaderboard,
        recentActivities,
      };
    },

    recordCaseActivityFromRecord,
    recordReviewActivityFromApproval,
    syncActivityBackfillInternal,
  };
}

function configScript(store, env = process.env) {
  const cfg = parseEnvConfig(env);
  const st = store.getState();
  const eff = typeof store.getWorkspaceSettings === 'function' ? store.getWorkspaceSettings() : null;

  const buildWsClient = (ws) => {
    const c = cfg.workspaces[ws];
    const ec = eff?.workspaces?.[ws] || c;
    const sc = st.workspaces[ws].counters;
    return {
      baseUrl: ec.baseUrl || undefined,
      webhookBaseUrl: ec.webhookBaseUrl || undefined,
      formPath: ec.formPath,
      irisBaseUrl: ec.irisBaseUrl || undefined,
      callbackUrl: ec.callbackUrl || undefined,
      caseIdMode: ec.caseIdMode,
      tenantOptions: sc.tenants.length ? sc.tenants : c.tenantOptions,
      initialCaseId: sc.lastIrisCaseId || c.initialCaseId || undefined,
      initialTickets: Object.keys(sc.ticketsByTenant || {}).length ? sc.ticketsByTenant : c.initialTickets,
    };
  };

  const clientCfg = {
    defaultWorkspace: cfg.defaultWorkspace,
    publicUrl: (eff ? eff.publicUrl : cfg.publicUrl) || undefined,
    approvalRewriteMode: eff ? eff.approvalRewriteMode : cfg.approvalRewriteResumeHost,
    gpuUrls: eff?.gpuUrls || cfg.gpuUrls,
    irisClassificationWebhookUrl: eff?.irisClassificationWebhookUrl || undefined,
    wazuh: eff?.wazuh || {
      indexerUrl: cfg.wazuh.indexerUrl,
      username: cfg.wazuh.username,
      indexPattern: cfg.wazuh.indexPattern,
      verifyTls: cfg.wazuh.verifyTls,
      passwordSet: Boolean(cfg.wazuh.password),
      configured: Boolean(cfg.wazuh.indexerUrl),
      tenantIndexers: wazuhService.normalizeTenantIndexers(undefined, { fallbackToDefault: true }),
      tenantGroups: [],
    },
    settingsUpdatedAt: eff?.updatedAt || undefined,
    authEnabled: cfg.authEnabled,
    workspaces: {
      asoc: buildWsClient('asoc'),
      soc: buildWsClient('soc'),
      poc: buildWsClient('poc'),
    },
  };
  return 'window.DIPTERA_CONFIG = ' + JSON.stringify(clientCfg) + ';\n';
}

function send(res, method, status, type, body, extraHeaders = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, {
    'content-type': type,
    'content-length': buf.length,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  if (method === 'HEAD') res.end();
  else res.end(buf);
}

function sendJson(res, method, status, obj, extraHeaders = {}) {
  send(res, method, status, MIME['.json'], JSON.stringify(obj), {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'Content-Type, X-Diptera-Secret, Authorization',
    ...extraHeaders,
  });
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload terlalu besar (maks ' + Math.round(maxBytes / (1024 * 1024)) + ' MB)'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error('Body JSON tidak valid'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function createServer(options = {}) {
  const dataDir = options.dataDir || DEFAULT_DATA_DIR;
  const env = options.env || process.env;
  const envCfg = parseEnvConfig(env);
  const pgBackend = options.pgBackend !== undefined
    ? options.pgBackend
    : (options.pool
      ? db.createPostgresBackend({ env, pool: options.pool })
      : (envCfg.hasPgConfig ? db.createPostgresBackend({ env }) : null));
  const ownsPgBackend = Boolean(pgBackend && options.pgBackend === undefined && !options.pool);
  const store = options.store || createStore(dataDir, env, { pgBackend });
  const authStore = envCfg.authEnabled
    ? (options.authStore || auth.createAuthStore({ pgBackend, env }))
    : null;
  const queueWorker = options.queueWorker || createQueueWorker({ store, extract });
  if (typeof store.setQueueNotifier === 'function') {
    store.setQueueNotifier((jobId) => queueWorker.onJobCallback(jobId));
  }

  let seedInfo = { seeded: false, username: null, usingDefaultPassword: false };
  const ready = (async () => {
    if (store.ready) await store.ready;
    if (authStore) {
      seedInfo = await authStore.ensureDefaultAdmin();
      if (typeof authStore.refreshAvatarIndex === 'function') {
        await authStore.refreshAvatarIndex().catch(() => {});
      }
    }
    queueWorker.kick();
    return { seedInfo };
  })();

  const server = http.createServer(async (req, res) => {
    const method = req.method === 'HEAD' ? 'HEAD' : req.method;

    let urlObj;
    let pathname;
    try {
      urlObj = new URL(req.url, 'http://localhost');
      pathname = decodeURIComponent(urlObj.pathname);
    } catch {
      return send(res, method, 400, 'text/plain; charset=utf-8', 'Bad Request\n');
    }

    if (pathname.startsWith('/api/')) {
      if (method === 'OPTIONS') {
        return sendJson(res, 'GET', 200, { ok: true });
      }
      try {
        await ready;
        const curEnvCfg = parseEnvConfig(env);

        // Public Auth Endpoints
        if (method === 'GET' && pathname === '/api/auth/me') {
          if (!curEnvCfg.authEnabled || !authStore) {
            return sendJson(res, method, 200, {
              ok: true,
              authEnabled: false,
              authenticated: true,
              user: null,
            });
          }
          const user = await authStore.authenticateRequest(req);
          return sendJson(res, method, 200, {
            ok: true,
            authEnabled: true,
            authenticated: Boolean(user),
            user,
          });
        }

        if (method === 'POST' && pathname === '/api/auth/login') {
          if (!curEnvCfg.authEnabled || !authStore) {
            return sendJson(res, method, 400, { ok: false, error: 'Autentikasi belum diaktifkan pada server ini' });
          }
          const body = await readJsonBody(req);
          const clientIp = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
          const result = await authStore.login({
            username: body.username,
            password: body.password,
            userAgent: req.headers['user-agent'] || '',
            clientIp,
          });
          const cookie = auth.buildSessionCookie(result.token, {
            maxAgeSec: result.maxAgeSec,
            secure: curEnvCfg.cookieSecure,
            persistent: body.remember !== false,
          });
          return sendJson(res, method, 200, { ok: true, user: result.user }, { 'Set-Cookie': cookie });
        }

        if (method === 'POST' && pathname === '/api/auth/logout') {
          if (authStore) {
            const token = auth.extractSessionToken(req);
            if (token) await authStore.logout(token);
          }
          const clearCookie = auth.buildClearSessionCookie({ secure: curEnvCfg.cookieSecure });
          return sendJson(res, method, 200, { ok: true }, { 'Set-Cookie': clearCookie });
        }

        // Machine-to-Machine n8n Endpoints (tidak memerlukan cookie browser)
        if (method === 'POST' && pathname === '/api/n8n-callback') {
          const body = await readJsonBody(req);
          const result = await store.handleN8nCallback(body);
          return sendJson(res, method, 200, result);
        }
        if (method === 'POST' && pathname === '/api/approvals') {
          if (!checkApprovalSecret(req, curEnvCfg.approvalSecret, curEnvCfg.approvalSecretHash)) {
            return sendJson(res, method, 401, { error: 'Unauthorized: invalid X-Diptera-Secret' });
          }
          const body = await readJsonBody(req);
          const result = await store.createApproval(body);
          return sendJson(res, method, result.deduplicated ? 200 : 201, result);
        }
        if (method === 'POST' && pathname === '/api/approvals/expired') {
          if (!checkApprovalSecret(req, curEnvCfg.approvalSecret, curEnvCfg.approvalSecretHash)) {
            return sendJson(res, method, 401, { error: 'Unauthorized: invalid X-Diptera-Secret' });
          }
          const body = await readJsonBody(req);
          const result = await store.markApprovalExpired(body);
          return sendJson(res, method, 200, result);
        }
        if (method === 'POST' && pathname === '/api/approvals/delete-result') {
          if (!checkApprovalSecret(req, curEnvCfg.approvalSecret, curEnvCfg.approvalSecretHash)) {
            return sendJson(res, method, 401, { error: 'Unauthorized: invalid X-Diptera-Secret' });
          }
          const body = await readJsonBody(req);
          const result = await store.handleDeleteResult(body);
          return sendJson(res, method, result.ok ? 200 : 404, result);
        }
        if (method === 'POST' && pathname === '/api/rejections') {
          if (!checkApprovalSecret(req, curEnvCfg.approvalSecret, curEnvCfg.approvalSecretHash)) {
            return sendJson(res, method, 401, { error: 'Unauthorized: invalid X-Diptera-Secret' });
          }
          const body = await readJsonBody(req);
          const result = await store.createRejection(body);
          return sendJson(res, method, 201, result);
        }

        // Auth Guard untuk seluruh endpoint web / operator
        let reqUser = null;
        if (curEnvCfg.authEnabled && authStore) {
          reqUser = await authStore.authenticateRequest(req);
          if (!reqUser) {
            return sendJson(res, method, 401, {
              ok: false,
              error: 'Silakan login terlebih dahulu',
              code: 'AUTH_REQUIRED',
            });
          }
        }

        if (method === 'POST' && pathname === '/api/auth/password') {
          if (!curEnvCfg.authEnabled || !authStore || !reqUser) {
            return sendJson(res, method, 400, { error: 'Autentikasi tidak aktif' });
          }
          const body = await readJsonBody(req);
          const currentToken = auth.extractSessionToken(req);
          const result = await authStore.changeOwnPassword(reqUser.id, {
            currentPassword: body.currentPassword,
            newPassword: body.newPassword,
            currentToken,
          });
          return sendJson(res, method, 200, result);
        }

        if (pathname === '/api/auth/avatar') {
          if (!curEnvCfg.authEnabled || !authStore || !reqUser) {
            return sendJson(res, method, 400, { error: 'Foto profil membutuhkan autentikasi aktif' });
          }
          if (method === 'POST') {
            const body = await readJsonBody(req);
            const { buffer, mime } = auth.parseAvatarUploadPayload(body);
            const user = await authStore.setUserAvatar(reqUser.id, buffer, mime);
            return sendJson(res, method, 200, { ok: true, user });
          }
          if (method === 'DELETE') {
            const user = await authStore.clearUserAvatar(reqUser.id);
            return sendJson(res, method, 200, { ok: true, user });
          }
          return sendJson(res, method, 405, { error: 'Method tidak diizinkan' });
        }

        const avatarMatch = pathname.match(/^\/api\/users\/([^/]+)\/avatar$/);
        if (avatarMatch && (method === 'GET' || method === 'HEAD')) {
          if (!curEnvCfg.authEnabled || !authStore) {
            return send(res, method, 404, 'text/plain; charset=utf-8', 'Not found\n');
          }
          const av = await authStore.getUserAvatar(avatarMatch[1]);
          if (!av || !av.data) {
            return send(res, method, 404, 'text/plain; charset=utf-8', 'Avatar tidak ditemukan\n');
          }
          const etag = '"' + crypto.createHash('sha1').update(av.data).digest('hex').slice(0, 16) + '"';
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, max-age=3600' });
            return res.end();
          }
          return send(res, method, 200, av.mime, av.data, {
            ETag: etag,
            'Cache-Control': 'private, max-age=3600',
          });
        }

        // User Management (Admin Only)
        if (pathname === '/api/users' || pathname.startsWith('/api/users/')) {
          if (!curEnvCfg.authEnabled || !authStore || !reqUser) {
            return sendJson(res, method, 400, { error: 'Manajemen user membutuhkan autentikasi aktif' });
          }
          if (reqUser.role !== 'admin') {
            return sendJson(res, method, 403, { error: 'Akses ditolak: hanya admin yang dapat mengelola user' });
          }
          if (pathname === '/api/users') {
            if (method === 'GET') {
              const users = await authStore.listUsers();
              return sendJson(res, method, 200, { ok: true, users });
            }
            if (method === 'POST') {
              const body = await readJsonBody(req);
              const user = await authStore.createUser({
                username: body.username,
                displayName: body.displayName,
                password: body.password,
                role: body.role,
              });
              return sendJson(res, method, 201, { ok: true, user });
            }
          } else {
            const targetId = pathname.slice('/api/users/'.length);
            if (!targetId || targetId.includes('/')) {
              return sendJson(res, method, 400, { error: 'ID user tidak valid' });
            }
            if (method === 'PATCH') {
              const body = await readJsonBody(req);
              const currentToken = auth.extractSessionToken(req);
              const user = await authStore.updateUser(targetId, body, reqUser, currentToken);
              return sendJson(res, method, 200, { ok: true, user });
            }
            if (method === 'DELETE') {
              const result = await authStore.deleteUser(targetId, reqUser);
              return sendJson(res, method, 200, result);
            }
          }
          return sendJson(res, method, 405, { error: 'Method tidak diizinkan' });
        }

        if (method === 'GET' && pathname === '/api/state') {
          return sendJson(res, method, 200, store.getState());
        }
        if (method === 'GET' && pathname === '/api/settings') {
          return sendJson(res, method, 200, { ok: true, settings: store.getWorkspaceSettings() });
        }
        if (method === 'POST' && pathname === '/api/settings') {
          const body = await readJsonBody(req);
          const actor = reqUser ? (reqUser.displayName || reqUser.username) : (body.updatedBy || null);
          const result = await store.updateWorkspaceSettings(body, actor);
          return sendJson(res, method, 200, result);
        }
        if (method === 'POST' && pathname === '/api/counters/sync') {
          const body = await readJsonBody(req);
          const result = await store.syncCounters({
            ...body,
            updatedBy: reqUser ? reqUser.username : body.updatedBy,
          });
          return sendJson(res, method, 200, { ok: true, ...result });
        }
        if (method === 'POST' && pathname === '/api/counters/reserve') {
          const body = await readJsonBody(req);
          const reserved = await store.reserveNext(body);
          return sendJson(res, method, 200, { ok: true, ...reserved });
        }
        if (method === 'GET' && pathname === '/api/history') {
          const data = store.listHistory({
            workspace: urlObj.searchParams.get('workspace') || 'asoc',
            limit: urlObj.searchParams.get('limit'),
            tenant: urlObj.searchParams.get('tenant'),
            mode: urlObj.searchParams.get('mode'),
            status: urlObj.searchParams.get('status'),
            datePreset: urlObj.searchParams.get('datePreset') || urlObj.searchParams.get('date'),
            creator: urlObj.searchParams.get('creator'),
            q: urlObj.searchParams.get('q'),
          });
          return sendJson(res, method, 200, data);
        }
        if (method === 'POST' && pathname === '/api/wazuh/hits') {
          const body = await readJsonBody(req);
          const result = await wazuhService.queryWazuhHits(store.getWazuhRuntimeConfig(), body);
          return sendJson(res, method, 200, result);
        }
        if (method === 'POST' && pathname === '/api/wazuh/test') {
          const body = await readJsonBody(req);
          const saved = store.getWazuhRuntimeConfig();
          const testCfg = {
            indexerUrl: body.indexerUrl !== undefined ? body.indexerUrl : saved.indexerUrl,
            username: body.username !== undefined ? body.username : saved.username,
            password: (typeof body.password === 'string' && body.password !== '') ? body.password : saved.password,
            indexPattern: body.indexPattern !== undefined ? body.indexPattern : saved.indexPattern,
            verifyTls: body.verifyTls !== undefined ? body.verifyTls : saved.verifyTls,
          };
          const result = await wazuhService.testWazuhConnection(testCfg);
          return sendJson(res, method, 200, result);
        }
        if (method === 'GET' && pathname === '/api/stats') {
          const usersList = authStore && typeof authStore.listUsers === 'function'
            ? await authStore.listUsers().catch(() => [])
            : [];
          const stats = store.getStats({
            period: urlObj.searchParams.get('period') || 'today',
            workspace: urlObj.searchParams.get('workspace') || 'all',
            usersList,
            currentUser: reqUser,
          });
          return sendJson(res, method, 200, stats);
        }
        if (method === 'DELETE' && pathname === '/api/history') {
          const ws = urlObj.searchParams.get('workspace') || 'all';
          const result = await store.clearHistory(ws);
          return sendJson(res, method, 200, result);
        }
        if (method === 'POST' && pathname === '/api/history') {
          const body = await readJsonBody(req, MAX_LOG_BODY_BYTES);
          const record = await store.createHistory(body, reqUser);
          const ws = normalizeWorkspace(record.workspace, 'asoc');
          return sendJson(res, method, 201, {
            ok: true,
            record,
            counters: store.getState().workspaces[ws].counters,
          });
        }
        const logMatch = pathname.match(/^\/api\/history\/([^/]+)\/log$/);
        if (logMatch) {
          const id = logMatch[1];
          if (method === 'GET') {
            const logRes = await store.getHistoryRawLog(id);
            if (logRes.status === 'expired') {
              return sendJson(res, method, 410, {
                error: 'Log sudah kedaluwarsa (>24 jam) dan telah dihapus.',
                expired: true,
              });
            }
            if (logRes.status !== 'ok') {
              return sendJson(res, method, 404, { error: 'Log tidak tersedia untuk riwayat ini.' });
            }
            return sendJson(res, method, 200, {
              ok: true,
              id: logRes.id,
              rawLog: logRes.rawLog,
              sizeBytes: logRes.sizeBytes,
              createdAt: logRes.createdAt,
              expiresAt: logRes.expiresAt,
            });
          }
          if (method === 'PUT') {
            const body = await readJsonBody(req, MAX_LOG_BODY_BYTES);
            if (typeof body.rawLog !== 'string' || !body.rawLog.trim()) {
              return sendJson(res, method, 400, { error: 'rawLog wajib diisi.' });
            }
            const meta = await store.saveHistoryRawLog(id, body.rawLog);
            if (!meta) return sendJson(res, method, 404, { error: 'Riwayat tidak ditemukan.' });
            return sendJson(res, method, 200, {
              ok: true,
              id,
              hasRawLog: true,
              rawLogExpiresAt: meta.expiresAt,
            });
          }
        }
        if (pathname.startsWith('/api/history/')) {
          const id = pathname.slice('/api/history/'.length);
          if (!id || id.includes('/')) return sendJson(res, method, 400, { error: 'Invalid history ID' });
          if (method === 'GET') {
            const record = store.getHistoryById(id);
            if (!record) return sendJson(res, method, 404, { error: 'Not found' });
            return sendJson(res, method, 200, { ok: true, record });
          }
          if (method === 'PATCH') {
            const body = await readJsonBody(req);
            const record = await store.updateHistory(id, body);
            if (!record) return sendJson(res, method, 404, { error: 'Not found' });
            const ws = normalizeWorkspace(record.workspace, 'asoc');
            return sendJson(res, method, 200, {
              ok: true,
              record,
              counters: store.getState().workspaces[ws].counters,
            });
          }
          if (method === 'DELETE') {
            const deleted = await store.deleteHistory(id);
            if (!deleted) return sendJson(res, method, 404, { error: 'Not found' });
            return sendJson(res, method, 200, { ok: true });
          }
        }
        if (method === 'GET' && pathname === '/api/queue') {
          const data = store.listQueueJobs({
            workspace: urlObj.searchParams.get('workspace') || 'all',
            includeDismissed: urlObj.searchParams.get('includeDismissed') === '1',
          });
          return sendJson(res, method, 200, data);
        }
        if (method === 'POST' && pathname === '/api/queue/enqueue') {
          const body = await readJsonBody(req, MAX_LOG_BODY_BYTES);
          const result = await store.enqueueQueueJobs(body, reqUser);
          queueWorker.kick();
          return sendJson(res, method, 201, result);
        }
        if (method === 'POST' && pathname === '/api/queue/purge') {
          const body = await readJsonBody(req);
          const ws = body.workspace || urlObj.searchParams.get('workspace') || 'all';
          if (String(body.confirmPhrase || '').trim() !== 'PURGE ANTRIAN') {
            return sendJson(res, method, 400, { error: 'Frasa konfirmasi harus persis "PURGE ANTRIAN"' });
          }
          const aborted = queueWorker.cancelWorkspace(ws);
          const result = await store.purgeQueueJobs({
            workspace: ws,
            confirmPhrase: body.confirmPhrase,
          });
          return sendJson(res, method, 200, { ...result, aborted });
        }
        if (pathname.startsWith('/api/queue/')) {
          const rest = pathname.slice('/api/queue/'.length);
          const parts = rest.split('/').filter(Boolean);
          if (parts.length === 2 && parts[1] === 'cancel' && method === 'POST') {
            queueWorker.cancelJob(parts[0]);
            const result = await store.cancelQueueJob(parts[0]);
            if (!result) return sendJson(res, method, 404, { error: 'Job antrean tidak ditemukan' });
            return sendJson(res, method, 200, result);
          }
          if (parts.length === 2 && parts[1] === 'retry' && method === 'POST') {
            const result = await store.retryQueueJob(parts[0]);
            if (!result) return sendJson(res, method, 404, { error: 'Job antrean tidak ditemukan' });
            queueWorker.kick();
            return sendJson(res, method, 200, result);
          }
          if (parts.length === 1 && method === 'DELETE') {
            queueWorker.cancelJob(parts[0]);
            const result = await store.deleteQueueJob(parts[0]);
            if (!result) return sendJson(res, method, 404, { error: 'Job antrean tidak ditemukan' });
            return sendJson(res, method, 200, result);
          }
          return sendJson(res, method, 400, { error: 'Endpoint antrean tidak valid' });
        }

        if (method === 'GET' && pathname === '/api/approvals') {
          const data = store.listApprovals(
            {
              workspace: urlObj.searchParams.get('workspace') || 'all',
              status: urlObj.searchParams.get('status') || 'all',
              tenant: urlObj.searchParams.get('tenant'),
              severity: urlObj.searchParams.get('severity'),
              classification: urlObj.searchParams.get('classification'),
              createdBy: urlObj.searchParams.get('createdBy'),
              creator: urlObj.searchParams.get('creator'),
              currentAnalyst: urlObj.searchParams.get('currentAnalyst'),
              sort: urlObj.searchParams.get('sort') || 'newest',
              q: urlObj.searchParams.get('q'),
              limit: urlObj.searchParams.get('limit'),
            },
            reqUser,
            { resolveAvatar: authStore?.resolveAvatarUrl },
          );
          return sendJson(res, method, 200, data);
        }
        if (method === 'POST' && pathname === '/api/approvals/purge') {
          const body = await readJsonBody(req);
          const result = await store.purgeApprovals({
            workspace: body.workspace || urlObj.searchParams.get('workspace') || 'all',
            status: body.status || urlObj.searchParams.get('status') || 'all',
            confirmPhrase: body.confirmPhrase,
          });
          return sendJson(res, method, 200, result);
        }
        if (method === 'DELETE' && pathname === '/api/approvals') {
          const result = await store.clearApprovals({
            workspace: urlObj.searchParams.get('workspace') || 'all',
            status: urlObj.searchParams.get('status') || 'all',
          });
          return sendJson(res, method, 200, result);
        }
        if (pathname.startsWith('/api/approvals/')) {
          const rest = pathname.slice('/api/approvals/'.length);
          const parts = rest.split('/').filter(Boolean);
          if (parts.length === 2 && parts[1] === 'decide' && method === 'POST') {
            const body = await readJsonBody(req);
            const result = await store.decideApproval(parts[0], body, reqUser, {
              cookie: req.headers.cookie || '',
              authorization: req.headers.authorization || '',
              'x-peer-proxy': req.headers['x-peer-proxy'] || '',
            });
            return sendJson(res, method, 200, result);
          }
          if (parts.length === 2 && parts[1] === 'classification' && method === 'POST') {
            const body = await readJsonBody(req);
            const result = await store.updateApprovalClassification(parts[0], body, reqUser);
            return sendJson(res, method, 200, result);
          }
          if (parts.length === 1) {
            const id = parts[0];
            if (method === 'GET') {
              const record = store.getApprovalById(id);
              if (!record) return sendJson(res, method, 404, { error: 'Approval not found' });
              return sendJson(res, method, 200, { ok: true, approval: record });
            }
            if (method === 'PATCH') {
              const body = await readJsonBody(req);
              const result = await store.updateApproval(id, body);
              if (!result) return sendJson(res, method, 404, { error: 'Approval not found' });
              return sendJson(res, method, 200, result);
            }
            if (method === 'DELETE') {
              const result = await store.deleteApproval(id);
              if (!result) return sendJson(res, method, 404, { error: 'Approval not found' });
              return sendJson(res, method, 200, result);
            }
          }
          return sendJson(res, method, 400, { error: 'Invalid approval endpoint' });
        }
        if (method === 'GET' && pathname === '/api/rejections') {
          const data = store.listRejections({
            workspace: urlObj.searchParams.get('workspace') || 'all',
            status: urlObj.searchParams.get('status') || 'all',
            q: urlObj.searchParams.get('q'),
            limit: urlObj.searchParams.get('limit'),
          });
          return sendJson(res, method, 200, data);
        }
        if (pathname.startsWith('/api/rejections/')) {
          const rest = pathname.slice('/api/rejections/'.length);
          const parts = rest.split('/').filter(Boolean);
          if (parts.length === 2 && parts[1] === 'complete' && method === 'POST') {
            const body = await readJsonBody(req);
            const result = await store.completeRejection(parts[0], body, reqUser);
            return sendJson(res, method, 200, result);
          }
          if (parts.length === 1) {
            const id = parts[0];
            if (method === 'GET') {
              const record = store.getRejectionById(id);
              if (!record) return sendJson(res, method, 404, { error: 'Rejection not found' });
              return sendJson(res, method, 200, { ok: true, rejection: record });
            }
            if (method === 'PATCH') {
              const body = await readJsonBody(req);
              const result = await store.updateRejection(id, body);
              if (!result) return sendJson(res, method, 404, { error: 'Rejection not found' });
              return sendJson(res, method, 200, result);
            }
            if (method === 'DELETE') {
              const result = await store.deleteRejection(id);
              if (!result) return sendJson(res, method, 404, { error: 'Rejection not found' });
              return sendJson(res, method, 200, result);
            }
          }
          return sendJson(res, method, 400, { error: 'Invalid rejection endpoint' });
        }

        return sendJson(res, method, 404, { error: 'API endpoint not found' });
      } catch (err) {
        return sendJson(res, method, err.status || 500, err.body || { error: err.message || 'Internal Server Error' });
      }
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      return send(res, method, 405, 'text/plain; charset=utf-8', 'Method Not Allowed\n');
    }

    if (pathname === '/healthz') {
      return send(res, method, 200, 'text/plain; charset=utf-8', 'ok\n');
    }

    if (pathname === '/config.js') {
      await ready.catch(() => {});
      return send(res, method, 200, MIME['.js'], configScript(store, env));
    }

    const rel = APP_FILES[pathname];
    if (!rel) {
      return send(
        res,
        method,
        404,
        'text/plain; charset=utf-8',
        '404 — hanya file aplikasi yang dilayani. Buka / untuk halaman utama.\n',
      );
    }

    const full = path.join(ROOT, rel);
    fs.readFile(full, (err, buf) => {
      if (err) {
        return send(res, method, 500, 'text/plain; charset=utf-8', 'Gagal membaca ' + rel + '\n');
      }
      send(res, method, 200, MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', buf);
    });
  });

  server.ready = ready;
  server.store = store;
  server.authStore = authStore;
  server.queueWorker = queueWorker;
  server.on('close', () => {
    if (queueWorker && typeof queueWorker.close === 'function') {
      queueWorker.close();
    }
    if (!options.store && store && typeof store.close === 'function') {
      store.close().catch(() => {});
    }
    if (ownsPgBackend && pgBackend) {
      pgBackend.close().catch(() => {});
    }
  });

  return server;
}

function printBanner(port, host, info = {}) {
  const local = 'http://localhost:' + port;
  const container = inContainer();
  const lans = container ? [] : lanUrls(port);
  const envCfg = parseEnvConfig(process.env);
  console.log('');
  console.log('  Diptera Unified (ASOC + SOC)');
  console.log('  ' + '-'.repeat(48));
  console.log('  Lokal     : ' + local);
  if (container) {
    console.log('  Jaringan  : http://<IP-PC>:' + port + ' (port host yang dipetakan)');
  } else if (lans.length) {
    for (const url of lans) console.log('  Jaringan  : ' + url);
  }
  console.log('  Storage   : ' + (envCfg.hasPgConfig ? 'PostgreSQL' : ('JSON lokal (' + DEFAULT_DATA_DIR + ')')));
  console.log('  Auth      : ' + (envCfg.authEnabled ? 'Aktif (Login Wajib)' : 'Nonaktif (Mode Terbuka)'));
  if (info.seedInfo?.seeded) {
    console.log('  Admin awal: ' + info.seedInfo.username + (info.seedInfo.usingDefaultPassword ? ' (password default: admin123 — segera ganti!)' : ''));
  }
  console.log('  ' + '-'.repeat(48));
  console.log('');
}

if (require.main === module) {
  const server = createServer();
  server.ready
    .then((info) => {
      server.listen(PORT, HOST, () => printBanner(PORT, HOST, info));
    })
    .catch((err) => {
      console.error('\n  Gagal inisialisasi Diptera:', err.message, '\n');
      process.exit(1);
    });
  server.on('error', (err) => {
    console.error('\n  Gagal menjalankan Diptera:', err.message, '\n');
    process.exit(1);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createServer, createStore, parseEnvConfig, normalizeWorkspace, resolveResumeUrl, lanUrls, isLocalHostname, isVirtualInterface, inContainer, normalizeClassificationValue, classificationToIrisStatusId, rewriteMarkdownClassification, countAlertsInRawPayload, toWibDateKey, wibPeriodRange, computeWeekdayStreak };
