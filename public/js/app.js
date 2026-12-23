/* Diptera Unified — Multi-form SOC/ASOC intake untuk Alpha Reporter v2 & Charlie Reporter (n8n).
 * Fitur:
 *   - 1 platform dengan 2 workspace terisolasi: ASOC (Alpha Reporter) & SOC (Charlie Reporter)
 *   - Shared server-side counters & Riwayat Bersama terpisah per workspace
 *   - Auto-increment antrean nomor tiket per tenant (ASOC & SOC) + Case ID global (SOC)
 *   - ASOC: Auto-IRIS Case ID, Mode Reporting vs Mode Repeating, dual polling + callback
 *   - SOC: Manual Case ID (#1001 -> #1002), payload 4-field kompatibel Charlie Reporter
 */
'use strict';

(function () {
  const X = window.IrisExtract || {};
  const N = window.IrisNumbering || {};
  const STORAGE_KEY = 'diptera.unified.v3';
  const THEME_STORAGE_KEY = 'diptera.theme.v1';
  const IDB_NAME = 'diptera_state_v1';
  const IDB_STORE = 'kv';
  const IDB_STATE_KEY = 'app_state';
  const RAW_LOG_TTL_MS = 24 * 60 * 60 * 1000;
  const LS_MAX_FIELD_CHARS = 16384;
  const CONFIG = window.DIPTERA_CONFIG || {};

  const WORKSPACE_META = {
    asoc: {
      code: 'ASOC',
      subtitle: 'Alpha Reporter',
      defaultBaseUrl: 'http://10.20.100.65:5678',
      defaultFormPath: 'alpha-form',
      defaultIrisBaseUrl: 'https://10.20.100.66',
      defaultCaseIdMode: 'auto_iris',
      defaultTenants: ['wicida', 'instikibali', 'petra', 'praditauniversity', 'sgu', 'ikmicirebon'],
      hasRepeating: true,
      hasIrisAuto: true,
    },
    soc: {
      code: 'SOC',
      subtitle: 'Charlie Reporter',
      defaultBaseUrl: 'http://10.20.100.134:5678',
      defaultFormPath: 'Job-Creator',
      defaultIrisBaseUrl: '',
      defaultCaseIdMode: 'manual',
      defaultTenants: ['petra', 'praditauniversity', 'wicida', 'instikibali', 'ikmicirebon', 'sgu'],
      hasRepeating: false,
      hasIrisAuto: false,
    },
    poc: {
      code: 'POC',
      subtitle: 'Proof of Concept',
      defaultBaseUrl: 'http://10.20.100.65:5678',
      defaultFormPath: 'alpha-form',
      defaultIrisBaseUrl: 'https://10.20.100.66',
      defaultCaseIdMode: 'auto_iris',
      defaultTenants: ['prasetiyamulya', 'harkatnegeri'],
      hasRepeating: true,
      hasIrisAuto: true,
    },
  };

  const ALL_WORKSPACES = ['asoc', 'soc', 'poc'];

  function normWs(val, fallback = 'asoc') {
    const raw = String(val || '').trim().toLowerCase();
    if (raw === 'soc' || raw === 'charlie') return 'soc';
    if (raw === 'poc') return 'poc';
    if (raw === 'asoc' || raw === 'alpha') return 'asoc';
    return fallback;
  }

  function renderEnginePill(sourceEngine, id) {
    const isMeco = sourceEngine === 'mecoptera' || String(id || '').startsWith('run_');
    return isMeco
      ? '<span class="engine-pill engine-pill-mecoptera" title="Case ini diproses oleh engine Mecoptera (:8788)">Diproses dari Mecoptera</span>'
      : '<span class="engine-pill engine-pill-diptera" title="Case ini diproses oleh engine Diptera (:8787)">Diproses dari Diptera</span>';
  }

  const REPEAT_PRESETS = {
    md_only: {
      createIrisCase: false,
      updateIrisSummary: false,
      requireApproval: false,
      sendEmailPdf: false,
      uploadGdoc: false,
      appendSheet: false,
      returnMarkdown: true,
    },
    gdoc_sheet: {
      createIrisCase: false,
      updateIrisSummary: false,
      requireApproval: false,
      sendEmailPdf: false,
      uploadGdoc: true,
      appendSheet: true,
      returnMarkdown: true,
    },
    update_iris: {
      createIrisCase: false,
      updateIrisSummary: true,
      requireApproval: true,
      sendEmailPdf: true,
      uploadGdoc: true,
      appendSheet: true,
      returnMarkdown: true,
    },
  };

  function isLocalPage() {
    const host = String(window.location.hostname || '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || host === '0.0.0.0';
  }

  function guessBaseUrl() {
    try {
      const loc = window.location;
      if (!loc.hostname || isLocalPage()) return 'http://localhost:5678';
      return (loc.protocol === 'https:' ? 'https://' : 'http://') + loc.hostname + ':5678';
    } catch {
      return 'http://localhost:5678';
    }
  }

  function wsServerCfg(ws) {
    if (CONFIG.workspaces && CONFIG.workspaces[ws]) return CONFIG.workspaces[ws];
    return ws === 'asoc' ? CONFIG : {};
  }

  function buildDefaultFields(ws) {
    const sc = wsServerCfg(ws);
    const meta = WORKSPACE_META[ws];
    const tenants = Array.isArray(sc.tenantOptions) && sc.tenantOptions.length ? sc.tenantOptions : meta.defaultTenants;
    return [
      {
        key: 'field-0',
        label: 'Nomor Tiket',
        type: 'text',
        placeholder: ws === 'soc' ? 'Mis. 10101' : 'Mis. 30073',
        role: 'ticket',
      },
      {
        key: 'field-1',
        label: 'Tenant / Organisasi',
        type: 'select',
        options: tenants.slice(),
        role: 'tenant',
      },
      {
        key: 'field-2',
        label: 'IRIS Case ID',
        type: 'text',
        required: ws === 'soc',
        placeholder: 'Contoh: #412',
        role: 'caseId',
      },
      {
        key: 'field-3',
        label: 'Raw Alert JSON',
        type: 'textarea',
        required: true,
        json: true,
        placeholder: 'Tempel alert JSON atau NDJSON…',
        role: 'alert',
      },
    ];
  }

  function buildDefaultSettings(ws) {
    const sc = wsServerCfg(ws);
    const meta = WORKSPACE_META[ws];
    const baseUrl = (typeof sc.baseUrl === 'string' && sc.baseUrl.trim())
      ? sc.baseUrl.trim().replace(/\/+$/, '')
      : meta.defaultBaseUrl;
    const webhookBaseUrl = (typeof sc.webhookBaseUrl === 'string' && sc.webhookBaseUrl.trim())
      ? sc.webhookBaseUrl.trim().replace(/\/+$/, '')
      : '';
    const formPath = (typeof sc.formPath === 'string' && sc.formPath.trim())
      ? sc.formPath.trim()
      : meta.defaultFormPath;
    const irisBaseUrl = (typeof sc.irisBaseUrl === 'string')
      ? sc.irisBaseUrl.trim().replace(/\/+$/, '')
      : meta.defaultIrisBaseUrl;
    const callbackUrl = (typeof sc.callbackUrl === 'string' && sc.callbackUrl.trim())
      ? sc.callbackUrl.trim().replace(/\/+$/, '')
      : '';
    const caseIdMode = meta.hasIrisAuto
      ? (sc.caseIdMode === 'manual' ? 'manual' : 'auto_iris')
      : 'manual';

    return {
      baseUrl,
      webhookBaseUrl,
      formPath,
      irisBaseUrl,
      callbackUrl,
      caseIdMode,
      submitMode: 'sequential',
      timeoutMin: 30,
      autoCollapse: true,
      autoResume: true,
      rewriteHost: true,
      desktopNotify: false,
      autoNumber: true,
      fields: buildDefaultFields(ws),
    };
  }

  function buildInitialWorkspaceState(ws) {
    const sc = wsServerCfg(ws);
    const meta = WORKSPACE_META[ws];
    return {
      activeMode: 'reporting',
      gpuProfile: 'a30',
      repeatOptions: clone(REPEAT_PRESETS.md_only),
      settings: buildDefaultSettings(ws),
      counters: {
        lastIrisCaseId: sc.initialCaseId || null,
        ticketsByTenant: clone(sc.initialTickets || {}),
        tenants: Array.isArray(sc.tenantOptions) && sc.tenantOptions.length
          ? sc.tenantOptions.slice()
          : meta.defaultTenants.slice(),
        updatedAt: null,
      },
      cards: [],
      serverJobs: [],
      submitAllRunning: false,
    };
  }

  const STATUS_LABEL = {
    idle: 'Menunggu',
    queued: 'Antrian',
    running: 'Diproses',
    awaiting_approval: 'Menunggu Approval',
    done: 'Selesai',
    error: 'Gagal',
  };

  const SERVER_JOB_STATUS_LABEL = {
    queued: 'Antrian Server',
    running: 'Diproses Server',
    done: 'Selesai',
    error: 'Gagal',
    cancelled: 'Dibatalkan',
  };

  /* ---------------- Util ---------------- */

  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function renderMdSafe(markdown) {
    if (window.AlphaMarkdown && typeof window.AlphaMarkdown.renderMarkdown === 'function') {
      return window.AlphaMarkdown.renderMarkdown(markdown);
    }
    return `<pre class="md-pre">${esc(markdown)}</pre>`;
  }

  function buildMarkdownViewerHtml(markdown, { dataPreKind = '' } = {}) {
    const preAttr = dataPreKind ? ` data-pre-kind="${esc(dataPreKind)}"` : '';
    return `
      <div class="md-viewer">
        <div class="md-viewer-bar">
          <span class="md-viewer-title">Ringkasan Laporan</span>
          <div class="md-viewer-tabs" role="tablist">
            <button type="button" role="tab" class="md-mode-btn active" data-md-mode="rendered" aria-selected="true">Pratinjau</button>
            <button type="button" role="tab" class="md-mode-btn" data-md-mode="raw" aria-selected="false">Teks Markdown</button>
          </div>
        </div>
        <div class="md-rendered"${preAttr}>${renderMdSafe(markdown)}</div>
        <pre class="md-pre"${preAttr} hidden>${esc(markdown)}</pre>
      </div>
    `;
  }

  function wireMarkdownViewers(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('.md-viewer').forEach((viewer) => {
      const renderedEl = $('.md-rendered', viewer);
      const rawEl = $('.md-pre', viewer);
      const btns = viewer.querySelectorAll('.md-mode-btn');
      btns.forEach((btn) => {
        btn.addEventListener('click', () => {
          const isRaw = btn.dataset.mdMode === 'raw';
          if (renderedEl) renderedEl.hidden = isRaw;
          if (rawEl) rawEl.hidden = !isRaw;
          btns.forEach((b) => {
            const active = b === btn;
            b.classList.toggle('active', active);
            b.setAttribute('aria-selected', String(active));
          });
        });
      });
    });
  }
  const uid = () => 'c_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  const joinUrl = (base, p) => String(base || '').replace(/\/+$/, '') + p;
  const safeJson = (text) => { try { return JSON.parse(text); } catch { return null; } };
  const sleep = (ms, signal) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) {
        const onAbort = () => { clearTimeout(t); reject(new DOMException('Dibatalkan', 'AbortError')); };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  const abortErr = () => new DOMException('Dibatalkan', 'AbortError');

  function fmtDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    const s = Math.round(ms / 1000);
    if (s < 60) return s + 'd';
    const m = Math.floor(s / 60);
    return m + 'm ' + (s % 60) + 'd';
  }

  function fmtDurationCompact(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return null;
    const totalSec = Math.round(n / 1000);
    if (totalSec < 60) return `${totalSec}d`;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins < 60) return `${mins}m ${String(secs).padStart(2, '0')}d`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}j ${String(remMins).padStart(2, '0')}m`;
  }

  function fmtWib(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const wib = new Date(d.getTime() + 7 * 3600 * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(wib.getUTCDate())}/${p(wib.getUTCMonth() + 1)} ${p(wib.getUTCHours())}:${p(wib.getUTCMinutes())}`;
  }

  function fmtRemaining(iso) {
    if (!iso) return null;
    const targetMs = Date.parse(iso);
    if (Number.isNaN(targetMs)) return null;
    const diffMs = targetMs - Date.now();
    if (diffMs <= 0) return { text: 'Lewat batas waktu', cls: 'overdue' };
    const totalMin = Math.floor(diffMs / 60000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    const text = h > 0 ? `Batas ${h}j ${m}m` : `Batas ${Math.max(1, m)}m`;
    return { text, cls: diffMs <= 3600000 ? 'soon' : '' };
  }

  function fmtRetryCountdown(iso) {
    if (!iso) return null;
    const targetMs = Date.parse(iso);
    if (Number.isNaN(targetMs)) return null;
    const diffMs = targetMs - Date.now();
    if (diffMs <= 0) return 'Menunggu jadwal ulang…';
    const min = Math.max(1, Math.ceil(diffMs / 60000));
    return `Auto ulang ${min}m`;
  }

  function cleanCaseIdDigits(val) {
    return String(val ?? '').trim().replace(/^#+/, '').trim();
  }

  function formatCaseIdBadge(val) {
    const d = cleanCaseIdDigits(val);
    return d ? '#' + d : '—';
  }

  function isUsableUrl(raw) {
    const s = String(raw || '').trim();
    if (!s || /<[^>]+>/.test(s)) return false;
    return /^https?:\/\//i.test(s);
  }

  function effectiveCallbackUrl(ws = 'asoc') {
    const localCb = String(wsState(ws)?.settings?.callbackUrl || '').trim();
    if (isUsableUrl(localCb)) return localCb;
    const pub = String(state?.globalSettings?.publicUrl || CONFIG?.publicUrl || '').trim().replace(/\/+$/, '');
    if (isUsableUrl(pub)) return pub + '/api/n8n-callback';
    const sc = wsServerCfg(ws);
    if (sc && typeof sc.callbackUrl === 'string' && isUsableUrl(sc.callbackUrl)) {
      return sc.callbackUrl.trim();
    }
    return window.location.origin + '/api/n8n-callback';
  }

  function approvalEndpointUrl(previewPublicUrl = null) {
    const pub = previewPublicUrl !== null
      ? String(previewPublicUrl || '').trim().replace(/\/+$/, '')
      : String(state?.globalSettings?.publicUrl || CONFIG?.publicUrl || '').trim().replace(/\/+$/, '');
    if (pub) return pub + '/api/approvals';
    return window.location.origin + '/api/approvals';
  }

  function irisCaseLink(caseId, ws = state.activeWorkspace) {
    const d = cleanCaseIdDigits(caseId);
    if (!d) return null;
    const base = String(wsState(ws).settings.irisBaseUrl || '').trim().replace(/\/+$/, '');
    return base ? (base + '/case?cid=' + encodeURIComponent(d)) : null;
  }

  async function copyText(text, label, copyOpts = {}) {
    const str = String(text ?? '');
    if (!str) return false;
    let ok = false;
    if (navigator?.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(str);
        ok = true;
      } catch {}
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = str;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {}
    }
    const hidePreview = Boolean(copyOpts.hidePreview || label === 'Log');
    if (ok) {
      const bodyMsg = hidePreview
        ? `${(str.length / 1024).toFixed(1)} KB disalin ke clipboard.`
        : (str.length > 80 ? str.slice(0, 77) + '…' : str);
      toast({ type: 'success', title: (label || 'Teks') + ' disalin', body: bodyMsg });
    } else {
      toast({ type: 'error', title: 'Gagal menyalin', body: hidePreview ? 'Gagal mengakses clipboard browser.' : 'Silakan salin manual dari kotak teks.' });
    }
    return ok;
  }

  function getSavedTheme() {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  }

  function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    const csMeta = document.querySelector('meta[name="color-scheme"]');
    if (csMeta) csMeta.setAttribute('content', next);
    const btn = $('#btn-theme-toggle');
    if (btn) {
      btn.setAttribute('aria-pressed', String(next === 'dark'));
      const labelEl = $('#theme-toggle-label');
      if (labelEl) labelEl.textContent = next === 'dark' ? 'Light' : 'Dark';
      btn.title = next === 'dark' ? 'Beralih ke tema Light Glacier Sky' : 'Beralih ke tema Dark Glacier';
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {}
    return next;
  }

  /* ---------------- JSON inspector (advisory) ---------------- */

  function inspectJson(text) {
    const s = String(text ?? '').trim();
    if (!s) return { state: 'empty', msg: '' };
    try {
      const v = JSON.parse(s);
      const count = Array.isArray(v) ? v.length : Array.isArray(v?.hits?.hits) ? v.hits.hits.length : 1;
      return { state: 'ok', msg: `JSON valid (${count} alert · ${(s.length / 1024).toFixed(1)} KB)` };
    } catch {
      const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let okLines = 0;
      for (const l of lines) { try { JSON.parse(l); okLines++; } catch {} }
      if (okLines > 1) return { state: 'ok', msg: `NDJSON (${okLines} objek · ${(s.length / 1024).toFixed(1)} KB)` };
      if (/\{[\s\S]*\}/.test(s)) return { state: 'warn', msg: `JSON longgar / teks campuran (${(s.length / 1024).toFixed(1)} KB) — tetap bisa dikirim` };
      return { state: 'warn', msg: 'Bukan JSON standar — tetap bisa dikirim apa adanya ke n8n' };
    }
  }

  /* ---------------- State ---------------- */

  const defaultWs = normWs(CONFIG.defaultWorkspace, 'asoc');
  let state = {
    activeWorkspace: defaultWs,
    settingsWorkspace: defaultWs,
    historyWorkspace: defaultWs,
    view: 'queue',
    serverOnline: false,
    workspaces: {
      asoc: buildInitialWorkspaceState('asoc'),
      soc: buildInitialWorkspaceState('soc'),
      poc: buildInitialWorkspaceState('poc'),
    },
    globalSettings: {
      publicUrl: (typeof CONFIG.publicUrl === 'string' ? CONFIG.publicUrl.trim().replace(/\/+$/, '') : ''),
      approvalRewriteMode: CONFIG.approvalRewriteMode || 'auto',
      gpuUrls: {
        a30: CONFIG.gpuUrls?.a30 || 'http://10.20.100.10:11434',
        gtx: CONFIG.gpuUrls?.gtx || 'http://192.168.30.178:11434',
      },
      irisClassificationWebhookUrl: CONFIG.irisClassificationWebhookUrl || '',
      wazuh: {
        indexerUrl: CONFIG.wazuh?.indexerUrl || '',
        username: CONFIG.wazuh?.username || '',
        indexPattern: CONFIG.wazuh?.indexPattern || 'wazuh-alerts-*',
        verifyTls: Boolean(CONFIG.wazuh?.verifyTls),
        passwordSet: Boolean(CONFIG.wazuh?.passwordSet),
        configured: Boolean(CONFIG.wazuh?.configured),
        tenantIndexers: Array.isArray(CONFIG.wazuh?.tenantIndexers) ? CONFIG.wazuh.tenantIndexers : [],
        tenantGroups: Array.isArray(CONFIG.wazuh?.tenantGroups) ? CONFIG.wazuh.tenantGroups : [],
      },
      updatedAt: CONFIG.settingsUpdatedAt || null,
      updatedBy: null,
    },
    lastAppliedServerSettingsAt: CONFIG.settingsUpdatedAt || null,
    history: [],
    historyCounts: { asoc: 0, soc: 0, poc: 0 },
    historyDatePreset: 'all',
    historyCreatorFilter: '',
    historyCreators: [],
    historySummary: { totalCases: 0, totalAlerts: 0 },
    expandedHistoryId: null,
    statsPeriod: 'today',
    statsWorkspace: 'all',
    statsLeaderboardSort: 'alerts',
    statsData: null,
    settingsTab: 'workspace',
    settingsDirty: false,
    wazuh: {
      selectionMode: 'all',
      selectedTenantIds: [],
      selectedGroupId: '',
      inlineGroupEditor: { open: false, editingId: null, name: '', memberIds: [] },
      settingsGroupEditor: { open: false, editingId: null, name: '', memberIds: [] },
      preset: 'shift',
      from: '',
      to: '',
      severityMode: 'preset',
      severities: ['medium'],
      minLevel: '7',
      maxLevel: '',
      agentFilter: '',
      ruleId: '',
      loading: false,
      lastResult: null,
      lastError: '',
    },
    approvals: [],
    approvalCounts: {
      pending: 0,
      approved: 0,
      denied: 0,
      expired: 0,
      total: 0,
      byWorkspace: { asoc: { pending: 0, total: 0 }, soc: { pending: 0, total: 0 }, poc: { pending: 0, total: 0 } },
    },
    approvalStatusFilter: 'pending',
    approvalWorkspaceFilter: defaultWs,
    approvalSeverityFilter: '',
    approvalClassificationFilter: '',
    approvalCreatorFilter: '',
    approvalCreators: [],
    approvalHasUnknownCreator: false,
    approvalSort: 'newest',
    analystName: '',
    knownPendingApprovalIds: null,
    expandedApprovalMdIds: new Set(),
    expandedApprovalDataIds: new Set(),
    approvalDraftReasons: new Map(),
    openRejections: [],
    rejectionCounts: { open: 0, acknowledged: 0, resolved: 0, total: 0 },
    knownOpenRejectionIds: null,
    lastRejectionBannerSig: null,
    queueCounts: { asoc: 0, soc: 0 },
    knownServerJobStates: new Map(),
    purgeModal: null,
    authEnabled: Boolean(CONFIG.authEnabled),
    currentUser: null,
    appStarted: false,
    users: [],
    resetPwTargetUser: null,
  };

  let persistTimer = null;
  let sharedPollTimer = null;
  let approvalPollTimer = null;
  let queuePollTimer = null;
  let ticketPropagateTimer = null;
  const refs = new Map();

  const wsState = (ws = state.activeWorkspace) => state.workspaces[normWs(ws, 'asoc')];

  let idbPromise = null;
  function openStateDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function idbGet(key) {
    const db = await openStateDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function idbSet(key, val) {
    const db = await openStateDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        store.put(val, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  function normalizeCard(raw, ws = 'asoc') {
    const meta = WORKSPACE_META[ws];
    const mode = meta.hasRepeating && raw.mode === 'repeating' ? 'repeating' : 'reporting';
    const card = {
      id: raw.id || uid(),
      workspace: ws,
      mode,
      repeatOptions: mode === 'repeating'
        ? { ...clone(REPEAT_PRESETS.md_only), ...(raw.repeatOptions || {}) }
        : null,
      forceManualCaseId: Boolean(raw.forceManualCaseId),
      values: raw.values && typeof raw.values === 'object' ? { ...raw.values } : {},
      status: raw.status || 'idle',
      collapsed: Boolean(raw.collapsed),
      ticketAuto: Boolean(raw.ticketAuto),
      ticketFor: raw.ticketFor || '',
      caseIdAuto: Boolean(raw.caseIdAuto),
      busy: false,
      abort: null,
      historyId: raw.historyId || null,
      waitingUrl: raw.waitingUrl || null,
      execId: raw.execId || null,
      irisCaseId: raw.irisCaseId || null,
      nsStatus: raw.nsStatus || null,
      resumed: Boolean(raw.resumed),
      startedAt: raw.startedAt || null,
      elapsedMs: raw.elapsedMs ?? null,
      result: raw.result || null,
      errorMsg: raw.errorMsg || null,
      errorHint: raw.errorHint || null,
      errorDetail: raw.errorDetail || null,
      rawLogSavedAt: raw.rawLogSavedAt || null,
      rawLogExpiresAt: raw.rawLogExpiresAt || null,
      hasServerLog: Boolean(raw.hasServerLog),
      localLogPurged: Boolean(raw.localLogPurged),
    };
    if (card.status === 'running' && !card.waitingUrl && !card.historyId) {
      // Terhenti sesaat sebelum POST /api/history atau formWaitingUrl kembali; simpan isian untuk dikirim ulang
      card.status = 'idle';
      card.nsStatus = null;
    }
    return card;
  }

  function pruneExpiredCardLogs() {
    const now = Date.now();
    for (const ws of ['asoc', 'soc', 'poc']) {
      const w = state.workspaces[ws];
      const alertKey = (w.settings?.fields || []).find((f) => f.role === 'alert')?.key || 'field-3';
      for (const c of w.cards) {
        if (c.status === 'done' && c.rawLogExpiresAt && now >= c.rawLogExpiresAt) {
          if (c.values && alertKey in c.values) c.values[alertKey] = '';
          c.hasServerLog = false;
          c.localLogPurged = true;
        }
      }
    }
  }

  function mergeDeferredCardValues(primarySnap, secondarySnap) {
    if (!primarySnap || !secondarySnap) return primarySnap || secondarySnap;
    const secondaryCards = new Map();
    for (const ws of ['asoc', 'soc', 'poc']) {
      for (const c of secondarySnap.workspaces?.[ws]?.cards || []) {
        if (c?.id) secondaryCards.set(c.id, c);
      }
    }
    for (const ws of ['asoc', 'soc', 'poc']) {
      for (const c of primarySnap.workspaces?.[ws]?.cards || []) {
        if (!Array.isArray(c.__idbDeferredFields) || !c.__idbDeferredFields.length) continue;
        const backup = secondaryCards.get(c.id);
        if (!backup?.values) continue;
        if (!c.values || typeof c.values !== 'object') c.values = {};
        for (const fk of c.__idbDeferredFields) {
          if (!c.values[fk] && backup.values[fk]) {
            c.values[fk] = backup.values[fk];
          }
        }
        delete c.__idbDeferredFields;
      }
    }
    return primarySnap;
  }

  async function loadLocalState() {
    let lsSnap = null;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) lsSnap = JSON.parse(raw);
    } catch {}

    let idbSnap = null;
    try {
      idbSnap = await idbGet(IDB_STATE_KEY);
    } catch {}

    let saved = null;
    if (idbSnap && lsSnap) {
      const idbTs = Number(idbSnap.savedAt) || 0;
      const lsTs = Number(lsSnap.savedAt) || 0;
      saved = lsTs > idbTs ? mergeDeferredCardValues(lsSnap, idbSnap) : idbSnap;
    } else {
      saved = idbSnap || lsSnap;
    }
    if (!saved) return;

    try {
      if (ALL_WORKSPACES.includes(saved.activeWorkspace)) {
        state.activeWorkspace = saved.activeWorkspace;
        state.settingsWorkspace = saved.activeWorkspace;
        state.historyWorkspace = saved.activeWorkspace;
        state.approvalWorkspaceFilter = saved.activeWorkspace;
      }
      if (typeof saved.activeView === 'string' && saved.activeView) {
        state.view = saved.activeView;
      }
      if (typeof saved.analystName === 'string') {
        state.analystName = saved.analystName;
      }
      if (['newest', 'oldest', 'case_desc', 'case_asc', 'sev_desc', 'sev_asc'].includes(saved.approvalSort)) {
        state.approvalSort = saved.approvalSort;
      }
      if (['', 'tp', 'fp'].includes(saved.approvalClassificationFilter)) {
        state.approvalClassificationFilter = saved.approvalClassificationFilter;
      }
      for (const ws of ['asoc', 'soc', 'poc']) {
        const sWs = saved.workspaces?.[ws];
        if (!sWs) continue;
        const target = state.workspaces[ws];
        if (sWs.gpuProfile === 'gtx' || sWs.gpuProfile === 'a30') {
          target.gpuProfile = sWs.gpuProfile;
        }
        const defSet = buildDefaultSettings(ws);
        if (sWs.settings && typeof sWs.settings === 'object') {
          target.settings = {
            ...defSet,
            ...sWs.settings,
            fields: Array.isArray(sWs.settings.fields) && sWs.settings.fields.length
              ? sWs.settings.fields
              : defSet.fields,
          };
          if (CONFIG.settingsUpdatedAt) {
            target.settings.baseUrl = defSet.baseUrl;
            target.settings.webhookBaseUrl = defSet.webhookBaseUrl;
            target.settings.formPath = defSet.formPath;
            target.settings.irisBaseUrl = defSet.irisBaseUrl;
            target.settings.callbackUrl = defSet.callbackUrl;
            target.settings.caseIdMode = defSet.caseIdMode;
          }
          if (!WORKSPACE_META[ws].hasIrisAuto) target.settings.caseIdMode = 'manual';
        }
        if (WORKSPACE_META[ws].hasRepeating && sWs.activeMode === 'repeating') {
          target.activeMode = 'repeating';
        }
        if (sWs.repeatOptions && typeof sWs.repeatOptions === 'object') {
          target.repeatOptions = { ...clone(REPEAT_PRESETS.md_only), ...sWs.repeatOptions };
        }
        if (Array.isArray(sWs.cards)) {
          target.cards = sWs.cards.map((c) => normalizeCard(c, ws));
        }
      }
      pruneExpiredCardLogs();
    } catch {}
  }

  function serializeWorkspace(ws, { compact = false, stripResultMd = false } = {}) {
    const w = state.workspaces[ws];
    return {
      activeMode: w.activeMode,
      gpuProfile: w.gpuProfile === 'gtx' ? 'gtx' : 'a30',
      repeatOptions: w.repeatOptions,
      settings: w.settings,
      cards: w.cards.map((c) => {
        let valuesOut = c.values;
        let deferred = null;
        if (compact && c.values && typeof c.values === 'object') {
          valuesOut = {};
          for (const [k, v] of Object.entries(c.values)) {
            if (typeof v === 'string' && v.length > LS_MAX_FIELD_CHARS) {
              valuesOut[k] = '';
              deferred = deferred || [];
              deferred.push(k);
            } else {
              valuesOut[k] = v;
            }
          }
        }
        let resultOut = c.result;
        if (stripResultMd && c.result && typeof c.result === 'object' && typeof c.result.markdown === 'string' && c.result.markdown.length > LS_MAX_FIELD_CHARS) {
          resultOut = { ...c.result, markdown: c.result.markdown.slice(0, LS_MAX_FIELD_CHARS) };
        }
        const out = {
          id: c.id,
          workspace: ws,
          mode: c.mode,
          repeatOptions: c.repeatOptions,
          forceManualCaseId: c.forceManualCaseId,
          values: valuesOut,
          status: c.status,
          collapsed: c.collapsed,
          ticketAuto: c.ticketAuto,
          ticketFor: c.ticketFor,
          caseIdAuto: c.caseIdAuto,
          historyId: c.historyId,
          waitingUrl: c.waitingUrl,
          execId: c.execId,
          irisCaseId: c.irisCaseId,
          nsStatus: c.nsStatus,
          resumed: c.resumed,
          startedAt: c.startedAt,
          elapsedMs: c.elapsedMs,
          result: resultOut,
          errorMsg: c.errorMsg,
          errorHint: c.errorHint,
          errorDetail: c.errorDetail,
          rawLogSavedAt: c.rawLogSavedAt,
          rawLogExpiresAt: c.rawLogExpiresAt,
          hasServerLog: c.hasServerLog,
          localLogPurged: c.localLogPurged,
        };
        if (deferred) out.__idbDeferredFields = deferred;
        return out;
      }),
    };
  }

  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(flushPersist, 250);
  }

  function flushPersist() {
    clearTimeout(persistTimer);
    pruneExpiredCardLogs();
    const savedAt = Date.now();
    const fullSnapshot = {
      savedAt,
      activeWorkspace: state.activeWorkspace,
      activeView: state.view,
      analystName: state.analystName,
      approvalSort: state.approvalSort,
      approvalClassificationFilter: state.approvalClassificationFilter,
      workspaces: {
        asoc: serializeWorkspace('asoc'),
        soc: serializeWorkspace('soc'),
      },
    };
    idbSet(IDB_STATE_KEY, fullSnapshot).catch(() => {});
    try {
      const compactSnapshot = {
        savedAt,
        activeWorkspace: state.activeWorkspace,
        activeView: state.view,
        analystName: state.analystName,
        approvalSort: state.approvalSort,
        approvalClassificationFilter: state.approvalClassificationFilter,
        workspaces: {
          asoc: serializeWorkspace('asoc', { compact: true }),
          soc: serializeWorkspace('soc', { compact: true }),
        },
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(compactSnapshot));
    } catch {
      try {
        const trimmedSnapshot = {
          savedAt,
          activeWorkspace: state.activeWorkspace,
          activeView: state.view,
          analystName: state.analystName,
          approvalSort: state.approvalSort,
          approvalClassificationFilter: state.approvalClassificationFilter,
          workspaces: {
            asoc: serializeWorkspace('asoc', { compact: true, stripResultMd: true }),
            soc: serializeWorkspace('soc', { compact: true, stripResultMd: true }),
          },
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmedSnapshot));
      } catch {}
    }
  }

  /* ---------------- Server API (Dual-Workspace Counters & History) ---------------- */

  async function apiFetch(path, opts = {}) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      ...opts,
      headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    });
    const text = await res.text();
    const json = safeJson(text);
    if (res.status === 401 && json?.code === 'AUTH_REQUIRED') {
      handleUnauthorized();
    }
    if (!res.ok) {
      const err = new Error(json?.error || ('HTTP ' + res.status));
      err.status = res.status;
      err.code = json?.code || null;
      err.data = json || null;
      throw err;
    }
    return json;
  }

  function stopPollingTimers() {
    if (sharedPollTimer) {
      clearInterval(sharedPollTimer);
      sharedPollTimer = null;
    }
    if (approvalPollTimer) {
      clearInterval(approvalPollTimer);
      approvalPollTimer = null;
    }
    if (queuePollTimer) {
      clearInterval(queuePollTimer);
      queuePollTimer = null;
    }
  }

  function renderAvatarHtml({ avatarUrl, name, cls = 'user-avatar-img' } = {}) {
    if (avatarUrl) {
      return `<img src="${esc(avatarUrl)}" alt="" class="${esc(cls)}" loading="lazy" />`;
    }
    return esc(creatorInitials(name || '?'));
  }

  function renderAvatarEl(el, { avatarUrl, name } = {}) {
    if (!el) return;
    if (avatarUrl) {
      el.innerHTML = `<img src="${esc(avatarUrl)}" alt="" class="user-avatar-img" />`;
      el.classList.add('has-photo');
    } else {
      el.textContent = creatorInitials(name || '?');
      el.classList.remove('has-photo');
    }
  }

  async function compressImageToAvatarDataUrl(file) {
    if (!file || !file.type || !/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      throw new Error('Format foto harus PNG, JPEG, atau WebP.');
    }
    if (file.size > 6 * 1024 * 1024) {
      throw new Error('Ukuran file asli maksimal 6 MB.');
    }
    const imgUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('Gagal membaca berkas gambar.'));
        i.src = imgUrl;
      });
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const w = img.naturalWidth || img.width || size;
      const h = img.naturalHeight || img.height || size;
      const side = Math.min(w, h);
      const sx = Math.max(0, Math.floor((w - side) / 2));
      const sy = Math.max(0, Math.floor((h - side) / 2));
      ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
      let dataUrl = canvas.toDataURL('image/webp', 0.84);
      if (!dataUrl.startsWith('data:image/webp')) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      }
      if (dataUrl.length > 350 * 1024) {
        dataUrl = canvas.toDataURL('image/jpeg', 0.72);
      }
      return dataUrl;
    } finally {
      URL.revokeObjectURL(imgUrl);
    }
  }

  async function handleAvatarFileSelected(e) {
    const file = e.target?.files?.[0];
    if (e.target) e.target.value = '';
    if (!file) return;
    const msgEl = $('#avatar-msg');
    const uploadBtn = $('#btn-avatar-upload');
    if (uploadBtn) uploadBtn.disabled = true;
    showInlineMsg(msgEl, '', '');
    try {
      const dataUrl = await compressImageToAvatarDataUrl(file);
      const res = await apiFetch('/api/auth/avatar', {
        method: 'POST',
        body: JSON.stringify({ dataUrl }),
      });
      if (res?.user) {
        setAuthUiState(res.user, state.authEnabled);
        openUserModal($('#um-tab-users')?.classList.contains('active') ? 'users' : 'account');
      }
      showInlineMsg(msgEl, 'ok', 'Foto profil diperbarui.');
      toast({ type: 'success', title: 'Foto profil disimpan' });
      if (state.view === 'approvals') fetchApprovals(true, { notifyNew: false });
    } catch (err) {
      showInlineMsg(msgEl, 'err', err.message || 'Gagal mengunggah foto profil');
      toast({ type: 'error', title: 'Gagal mengunggah foto', body: err.message });
    } finally {
      if (uploadBtn) uploadBtn.disabled = false;
    }
  }

  async function handleAvatarRemove() {
    const msgEl = $('#avatar-msg');
    const rmBtn = $('#btn-avatar-remove');
    if (rmBtn) rmBtn.disabled = true;
    showInlineMsg(msgEl, '', '');
    try {
      const res = await apiFetch('/api/auth/avatar', { method: 'DELETE' });
      if (res?.user) {
        setAuthUiState(res.user, state.authEnabled);
        openUserModal($('#um-tab-users')?.classList.contains('active') ? 'users' : 'account');
      }
      showInlineMsg(msgEl, 'ok', 'Foto profil dihapus.');
      toast({ type: 'info', title: 'Foto profil dihapus' });
      if (state.view === 'approvals') fetchApprovals(true, { notifyNew: false });
    } catch (err) {
      showInlineMsg(msgEl, 'err', err.message || 'Gagal menghapus foto profil');
    } finally {
      if (rmBtn) rmBtn.disabled = false;
    }
  }

  function handleUnauthorized() {
    if (!state.authEnabled) return;
    const hadUser = Boolean(state.currentUser);
    state.currentUser = null;
    stopPollingTimers();
    setAuthUiState(null, true);
    if (hadUser) {
      toast({ type: 'info', title: 'Sesi berakhir', body: 'Silakan login kembali untuk melanjutkan.' });
    }
  }

  function setAuthUiState(user, authEnabled = state.authEnabled) {
    state.authEnabled = Boolean(authEnabled);
    state.currentUser = user || null;

    const topbar = $('.topbar');
    const appShell = $('#app-shell');
    const mainEl = $('main');
    const authScreen = $('#auth-screen');
    const userBar = $('#user-bar');
    const openFromSettingsBtn = $('#btn-open-user-modal-from-settings');
    const umTabUsers = $('#um-tab-users');
    const navUsersBtn = $('#nav-users');
    const analystInput = $('#appr-analyst-name');
    const reviewerWrap = $('#appr-reviewer-wrap');

    const lockedOut = state.authEnabled && !state.currentUser;
    if (authScreen) authScreen.hidden = !lockedOut;
    if (topbar) topbar.hidden = lockedOut;
    if (appShell) appShell.hidden = lockedOut;
    if (mainEl) mainEl.hidden = lockedOut;

    if (lockedOut) {
      if ($('#user-modal')) $('#user-modal').hidden = true;
      if ($('#view-settings')) $('#view-settings').hidden = true;
      startAuthFly3D();
      const uInp = $('#login-username');
      if (uInp) setTimeout(() => uInp.focus(), 30);
      return;
    }

    stopAuthFly3D();

    if (state.currentUser) {
      const u = state.currentUser;
      const display = u.displayName || u.username;
      if (userBar) userBar.hidden = false;
      renderAvatarEl($('#user-avatar'), { avatarUrl: u.avatarUrl, name: display });
      if ($('#user-display-name')) $('#user-display-name').textContent = display;
      const badge = $('#user-role-badge');
      if (badge) {
        badge.textContent = u.role === 'admin' ? 'Admin' : 'Analyst';
        badge.className = 'role-badge ' + (u.role === 'admin' ? 'role-admin' : 'role-analyst');
      }
      if (openFromSettingsBtn) openFromSettingsBtn.hidden = false;
      if (umTabUsers) umTabUsers.hidden = u.role !== 'admin';
      if (navUsersBtn) navUsersBtn.hidden = u.role !== 'admin';
      state.analystName = display;
      if (analystInput) analystInput.hidden = true;
      if (reviewerWrap) reviewerWrap.hidden = true;
    } else {
      if (userBar) userBar.hidden = true;
      if (openFromSettingsBtn) openFromSettingsBtn.hidden = true;
      if (umTabUsers) umTabUsers.hidden = true;
      if (navUsersBtn) navUsersBtn.hidden = true;
      if (analystInput) analystInput.hidden = false;
      if (reviewerWrap) reviewerWrap.hidden = false;
    }
  }

  function showInlineMsg(el, type, msg) {
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
      el.className = 'um-msg';
      return;
    }
    el.hidden = false;
    el.textContent = msg;
    el.className = 'um-msg ' + (type === 'ok' ? 'ok' : 'err');
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    const errEl = $('#login-error');
    const submitBtn = $('#btn-login-submit');
    const username = ($('#login-username')?.value || '').trim();
    const password = $('#login-password')?.value || '';

    if (!username || !password) {
      if (errEl) {
        errEl.textContent = 'Username dan password wajib diisi.';
        errEl.hidden = false;
      }
      return;
    }

    if (errEl) errEl.hidden = true;
    const labelEl = submitBtn?.querySelector('.auth-submit-label');
    if (submitBtn) {
      submitBtn.disabled = true;
      if (labelEl) labelEl.textContent = 'Signing in…';
    }
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username,
          password,
          remember: $('#login-remember') ? $('#login-remember').checked : true,
        }),
      });
      if ($('#login-password')) $('#login-password').value = '';
      setAuthUiState(res.user, true);
      await startAppSession();
      toast({ type: 'success', title: 'Login berhasil', body: `Selamat datang, ${res.user.displayName || res.user.username}.` });
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Gagal login';
        errEl.hidden = false;
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        if (labelEl) labelEl.textContent = 'Sign In';
      }
    }
  }

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: '{}' });
    } catch {}
    stopPollingTimers();
    state.users = [];
    state.knownPendingApprovalIds = null;
    state.knownOpenRejectionIds = null;
    setAuthUiState(null, state.authEnabled);
    toast({ type: 'info', title: 'Berhasil keluar' });
  }

  function switchUserModalTab(tab) {
    const isUsers = tab === 'users' && state.currentUser?.role === 'admin';
    $('#um-tab-account')?.classList.toggle('active', !isUsers);
    $('#um-tab-account')?.setAttribute('aria-selected', String(!isUsers));
    $('#um-tab-users')?.classList.toggle('active', isUsers);
    $('#um-tab-users')?.setAttribute('aria-selected', String(isUsers));
    if ($('#um-panel-account')) $('#um-panel-account').hidden = isUsers;
    if ($('#um-panel-users')) $('#um-panel-users').hidden = !isUsers;
    if (isUsers) fetchUsers();
  }

  function wireConfirmClick(btnEl, armedLabel, onConfirm) {
    if (!btnEl) return;
    const defaultLabel = btnEl.textContent;
    let timer = null;
    btnEl.addEventListener('click', async () => {
      if (btnEl.dataset.armed !== '1') {
        btnEl.dataset.armed = '1';
        btnEl.textContent = armedLabel;
        clearTimeout(timer);
        timer = setTimeout(() => {
          btnEl.dataset.armed = '0';
          btnEl.textContent = defaultLabel;
        }, 5000);
        return;
      }
      clearTimeout(timer);
      btnEl.dataset.armed = '0';
      btnEl.textContent = defaultLabel;
      await onConfirm();
    });
  }

  function openUserModal(defaultTab = 'account') {
    if (!state.currentUser) return;
    state.lastFocusBeforeModal = document.activeElement;
    const u = state.currentUser;
    const display = u.displayName || u.username;
    renderAvatarEl($('#um-profile-avatar'), { avatarUrl: u.avatarUrl, name: display });
    if ($('#btn-avatar-remove')) $('#btn-avatar-remove').hidden = !u.avatarUrl;
    if ($('#um-profile-name')) $('#um-profile-name').textContent = display;
    if ($('#um-profile-username')) $('#um-profile-username').textContent = '@' + u.username;
    const roleBadge = $('#um-profile-role');
    if (roleBadge) {
      roleBadge.textContent = u.role === 'admin' ? 'Admin' : 'Analyst';
      roleBadge.className = 'role-badge ' + (u.role === 'admin' ? 'role-admin' : 'role-analyst');
    }
    showInlineMsg($('#avatar-msg'), '', '');
    showInlineMsg($('#pw-msg'), '', '');
    showInlineMsg($('#create-user-msg'), '', '');
    if ($('#form-change-pw')) $('#form-change-pw').reset();
    if ($('#admin-reset-pw-box')) $('#admin-reset-pw-box').hidden = true;
    state.resetPwTargetUser = null;
    if ($('#user-modal')) $('#user-modal').hidden = false;
    switchUserModalTab(defaultTab);
    $('#btn-close-user-modal')?.focus();
  }

  function closeUserModal() {
    if ($('#user-modal')) $('#user-modal').hidden = true;
    state.resetPwTargetUser = null;
    if (state.lastFocusBeforeModal && typeof state.lastFocusBeforeModal.focus === 'function') {
      try { state.lastFocusBeforeModal.focus(); } catch {}
    }
    state.lastFocusBeforeModal = null;
  }

  async function handleChangeOwnPassword(e) {
    e.preventDefault();
    const msgEl = $('#pw-msg');
    const currentPassword = $('#pw-current')?.value || '';
    const newPassword = $('#pw-new')?.value || '';
    const confirmPassword = $('#pw-confirm')?.value || '';

    if (newPassword.length < 6) {
      showInlineMsg(msgEl, 'err', 'Password baru minimal 6 karakter.');
      return;
    }
    if (newPassword !== confirmPassword) {
      showInlineMsg(msgEl, 'err', 'Konfirmasi password baru tidak cocok.');
      return;
    }

    const btn = $('#btn-save-pw');
    if (btn) btn.disabled = true;
    try {
      await apiFetch('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if ($('#form-change-pw')) $('#form-change-pw').reset();
      showInlineMsg(msgEl, 'ok', 'Password berhasil diperbarui.');
      toast({ type: 'success', title: 'Password diperbarui' });
    } catch (err) {
      showInlineMsg(msgEl, 'err', err.message || 'Gagal mengganti password');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function fetchUsers() {
    if (state.currentUser?.role !== 'admin') return;
    const tbody = $('#users-tbody');
    if (tbody) tbody.innerHTML = '<tr><td colspan="5" class="hist-loading-cell">Memuat daftar user…</td></tr>';
    try {
      const res = await apiFetch('/api/users');
      state.users = Array.isArray(res?.users) ? res.users : [];
      renderUsersTable();
    } catch (err) {
      if (tbody) tbody.innerHTML = `<tr><td colspan="5" class="hist-loading-cell">${esc(err.message)}</td></tr>`;
    }
  }

  function renderUsersTable() {
    const tbody = $('#users-tbody');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (!state.users.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="hist-loading-cell">Belum ada user.</td></tr>';
      return;
    }
    const selfId = state.currentUser?.id;
    for (const u of state.users) {
      const isSelf = u.id === selfId;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>
          <div class="um-user-cell">
            <span class="um-user-avatar-sm${u.avatarUrl ? ' has-photo' : ''}" aria-hidden="true">${renderAvatarHtml({ avatarUrl: u.avatarUrl, name: u.displayName || u.username })}</span>
            <div>
              <div><strong>${esc(u.displayName || u.username)}</strong>${isSelf ? ' <span class="chip">Anda</span>' : ''}</div>
              <div class="mono field-hint">@${esc(u.username)}</div>
            </div>
          </div>
        </td>
        <td><span class="role-badge ${u.role === 'admin' ? 'role-admin' : 'role-analyst'}">${esc(u.role === 'admin' ? 'Admin' : 'Analyst')}</span></td>
        <td><span class="chip ${u.isActive ? 'appr-approved' : 'appr-denied'}">${u.isActive ? 'Aktif' : 'Nonaktif'}</span></td>
        <td class="mono">${esc(fmtWib(u.createdAt))}</td>
        <td>
          <div class="hist-actions">
            <button type="button" class="btn ghost btn-xs act-user-reset-pw">Ganti Password</button>
            <button type="button" class="btn ghost btn-xs act-user-role">${u.role === 'admin' ? 'Jadikan Analyst' : 'Jadikan Admin'}</button>
            ${!isSelf ? '<button type="button" class="btn danger btn-xs act-user-del">Hapus</button>' : ''}
          </div>
        </td>
      `;

      $('.act-user-reset-pw', tr)?.addEventListener('click', () => openAdminResetPw(u));
      $('.act-user-role', tr)?.addEventListener('click', () => handleToggleUserRole(u));
      const delBtn = $('.act-user-del', tr);
      if (delBtn) {
        delBtn.addEventListener('click', () => {
          if (delBtn.dataset.confirm !== '1') {
            delBtn.dataset.confirm = '1';
            delBtn.textContent = 'Yakin Hapus?';
            setTimeout(() => {
              delete delBtn.dataset.confirm;
              delBtn.textContent = 'Hapus';
            }, 3500);
            return;
          }
          handleDeleteUser(u);
        });
      }
      tbody.appendChild(tr);
    }
  }

  async function handleCreateUser(e) {
    e.preventDefault();
    const msgEl = $('#create-user-msg');
    const username = ($('#new-user-username')?.value || '').trim();
    const displayName = ($('#new-user-displayname')?.value || '').trim();
    const role = $('#new-user-role')?.value || 'analyst';
    const password = $('#new-user-password')?.value || '';

    const btn = $('#btn-create-user');
    if (btn) btn.disabled = true;
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username, displayName, role, password }),
      });
      if ($('#form-create-user')) $('#form-create-user').reset();
      showInlineMsg(msgEl, 'ok', `User "${username}" berhasil dibuat.`);
      toast({ type: 'success', title: 'User ditambahkan', body: `${displayName || username} (@${username})` });
      await fetchUsers();
    } catch (err) {
      showInlineMsg(msgEl, 'err', err.message || 'Gagal membuat user');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleToggleUserRole(u) {
    const nextRole = u.role === 'admin' ? 'analyst' : 'admin';
    try {
      const res = await apiFetch('/api/users/' + encodeURIComponent(u.id), {
        method: 'PATCH',
        body: JSON.stringify({ role: nextRole }),
      });
      if (u.id === state.currentUser?.id && res?.user) {
        setAuthUiState(res.user, true);
      }
      toast({ type: 'info', title: 'Role diperbarui', body: `@${u.username} sekarang ${nextRole === 'admin' ? 'Admin' : 'Analyst'}` });
      await fetchUsers();
    } catch (err) {
      toast({ type: 'error', title: 'Gagal mengubah role', body: err.message });
    }
  }

  function openAdminResetPw(u) {
    state.resetPwTargetUser = u;
    const box = $('#admin-reset-pw-box');
    const lbl = $('#reset-pw-target-label');
    const inp = $('#reset-pw-input');
    if (lbl) lbl.textContent = `Ganti password untuk ${u.displayName || u.username} (@${u.username})`;
    if (inp) inp.value = '';
    if (box) box.hidden = false;
    if (inp) inp.focus();
  }

  async function handleAdminResetPwSubmit() {
    const u = state.resetPwTargetUser;
    if (!u) return;
    const newPassword = $('#reset-pw-input')?.value || '';
    if (newPassword.length < 6) {
      toast({ type: 'error', title: 'Password terlalu pendek', body: 'Minimal 6 karakter.' });
      return;
    }
    const btn = $('#btn-reset-pw-confirm');
    if (btn) btn.disabled = true;
    try {
      await apiFetch('/api/users/' + encodeURIComponent(u.id), {
        method: 'PATCH',
        body: JSON.stringify({ password: newPassword }),
      });
      if ($('#admin-reset-pw-box')) $('#admin-reset-pw-box').hidden = true;
      state.resetPwTargetUser = null;
      toast({ type: 'success', title: 'Password di-reset', body: `Password @${u.username} berhasil diperbarui.` });
    } catch (err) {
      toast({ type: 'error', title: 'Gagal mengganti password', body: err.message });
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleDeleteUser(u) {
    try {
      await apiFetch('/api/users/' + encodeURIComponent(u.id), { method: 'DELETE' });
      toast({ type: 'info', title: 'User dihapus', body: `@${u.username} telah dihapus.` });
      await fetchUsers();
    } catch (err) {
      toast({ type: 'error', title: 'Gagal menghapus user', body: err.message });
    }
  }

  function applyServerSettingsPayload(settingsPayload) {
    if (!settingsPayload || typeof settingsPayload !== 'object') return;
    const prevUpdatedAt = state.lastAppliedServerSettingsAt;
    const nextUpdatedAt = settingsPayload.updatedAt || null;
    state.globalSettings = {
      publicUrl: typeof settingsPayload.publicUrl === 'string' ? settingsPayload.publicUrl.trim().replace(/\/+$/, '') : '',
      approvalRewriteMode: settingsPayload.approvalRewriteMode || 'auto',
      gpuUrls: {
        a30: String(settingsPayload.gpuUrls?.a30 || state.globalSettings.gpuUrls?.a30 || 'http://10.20.100.10:11434').trim().replace(/\/+$/, ''),
        gtx: String(settingsPayload.gpuUrls?.gtx || state.globalSettings.gpuUrls?.gtx || 'http://192.168.30.178:11434').trim().replace(/\/+$/, ''),
      },
      irisClassificationWebhookUrl: typeof settingsPayload.irisClassificationWebhookUrl === 'string'
        ? settingsPayload.irisClassificationWebhookUrl.trim()
        : (state.globalSettings.irisClassificationWebhookUrl || ''),
      wazuh: settingsPayload.wazuh && typeof settingsPayload.wazuh === 'object'
        ? {
            indexerUrl: String(settingsPayload.wazuh.indexerUrl || '').trim(),
            username: String(settingsPayload.wazuh.username || '').trim(),
            indexPattern: String(settingsPayload.wazuh.indexPattern || 'wazuh-alerts-*').trim() || 'wazuh-alerts-*',
            verifyTls: Boolean(settingsPayload.wazuh.verifyTls),
            passwordSet: Boolean(settingsPayload.wazuh.passwordSet),
            configured: Boolean(settingsPayload.wazuh.configured),
            tenantIndexers: Array.isArray(settingsPayload.wazuh.tenantIndexers)
              ? settingsPayload.wazuh.tenantIndexers
              : (state.globalSettings.wazuh?.tenantIndexers || []),
            tenantGroups: Array.isArray(settingsPayload.wazuh.tenantGroups)
              ? settingsPayload.wazuh.tenantGroups
              : (state.globalSettings.wazuh?.tenantGroups || []),
          }
        : state.globalSettings.wazuh,
      updatedAt: nextUpdatedAt,
      updatedBy: settingsPayload.updatedBy || null,
    };
    for (const ws of ['asoc', 'soc', 'poc']) {
      const srvWs = settingsPayload.workspaces?.[ws];
      if (!srvWs || typeof srvWs !== 'object') continue;
      const target = state.workspaces[ws].settings;
      if (srvWs.baseUrl !== undefined) target.baseUrl = srvWs.baseUrl || target.baseUrl;
      if (srvWs.webhookBaseUrl !== undefined) target.webhookBaseUrl = srvWs.webhookBaseUrl || '';
      if (srvWs.formPath !== undefined) target.formPath = srvWs.formPath || target.formPath;
      if (srvWs.irisBaseUrl !== undefined) target.irisBaseUrl = srvWs.irisBaseUrl || '';
      if (srvWs.callbackUrl !== undefined) target.callbackUrl = srvWs.callbackUrl || '';
      if (srvWs.caseIdMode !== undefined) {
        target.caseIdMode = WORKSPACE_META[ws].hasIrisAuto
          ? (srvWs.caseIdMode === 'manual' ? 'manual' : 'auto_iris')
          : 'manual';
      }
    }
    state.lastAppliedServerSettingsAt = nextUpdatedAt || prevUpdatedAt;
    const epEl = $('#appr-endpoint-url');
    if (epEl) epEl.textContent = 'POST ' + approvalEndpointUrl();
    updateFormLink();
    persist();
  }

  function applyServerSettings(data, { force = false } = {}) {
    const gs = data?.globalSettings;
    if (gs && typeof gs === 'object') {
      state.globalSettings = {
        publicUrl: typeof gs.publicUrl === 'string' ? gs.publicUrl.trim().replace(/\/+$/, '') : state.globalSettings.publicUrl,
        approvalRewriteMode: gs.approvalRewriteMode || state.globalSettings.approvalRewriteMode || 'auto',
        gpuUrls: {
          a30: String(gs.gpuUrls?.a30 || state.globalSettings.gpuUrls?.a30 || 'http://10.20.100.10:11434').trim().replace(/\/+$/, ''),
          gtx: String(gs.gpuUrls?.gtx || state.globalSettings.gpuUrls?.gtx || 'http://192.168.30.178:11434').trim().replace(/\/+$/, ''),
        },
        irisClassificationWebhookUrl: typeof gs.irisClassificationWebhookUrl === 'string'
          ? gs.irisClassificationWebhookUrl.trim()
          : (state.globalSettings.irisClassificationWebhookUrl || ''),
        wazuh: gs.wazuh && typeof gs.wazuh === 'object'
          ? {
              indexerUrl: String(gs.wazuh.indexerUrl || '').trim(),
              username: String(gs.wazuh.username || '').trim(),
              indexPattern: String(gs.wazuh.indexPattern || 'wazuh-alerts-*').trim() || 'wazuh-alerts-*',
              verifyTls: Boolean(gs.wazuh.verifyTls),
              passwordSet: Boolean(gs.wazuh.passwordSet),
              configured: Boolean(gs.wazuh.configured),
              tenantIndexers: Array.isArray(gs.wazuh.tenantIndexers)
                ? gs.wazuh.tenantIndexers
                : (state.globalSettings.wazuh?.tenantIndexers || []),
              tenantGroups: Array.isArray(gs.wazuh.tenantGroups)
                ? gs.wazuh.tenantGroups
                : (state.globalSettings.wazuh?.tenantGroups || []),
            }
          : state.globalSettings.wazuh,
        updatedAt: gs.updatedAt || null,
        updatedBy: gs.updatedBy || null,
      };
    }
    const serverUpdatedAt = gs?.updatedAt || null;
    const hasUpdate = Boolean(serverUpdatedAt && serverUpdatedAt !== state.lastAppliedServerSettingsAt);
    let changed = false;

    for (const ws of ['asoc', 'soc', 'poc']) {
      const srvWs = data?.workspaces?.[ws]?.settings;
      if (!srvWs || typeof srvWs !== 'object') continue;
      const target = state.workspaces[ws].settings;
      if (force || hasUpdate) {
        if (srvWs.baseUrl !== undefined) target.baseUrl = srvWs.baseUrl || target.baseUrl;
        if (srvWs.webhookBaseUrl !== undefined) target.webhookBaseUrl = srvWs.webhookBaseUrl || '';
        if (srvWs.formPath !== undefined) target.formPath = srvWs.formPath || target.formPath;
        if (srvWs.irisBaseUrl !== undefined) target.irisBaseUrl = srvWs.irisBaseUrl || '';
        if (srvWs.callbackUrl !== undefined) target.callbackUrl = srvWs.callbackUrl || '';
        if (srvWs.caseIdMode !== undefined) {
          target.caseIdMode = WORKSPACE_META[ws].hasIrisAuto
            ? (srvWs.caseIdMode === 'manual' ? 'manual' : 'auto_iris')
            : 'manual';
        }
        changed = true;
      } else {
        if (!target.baseUrl && srvWs.baseUrl) target.baseUrl = srvWs.baseUrl;
        if (target.webhookBaseUrl === undefined) target.webhookBaseUrl = srvWs.webhookBaseUrl || '';
        if (target.callbackUrl === undefined) target.callbackUrl = srvWs.callbackUrl || '';
      }
    }

    if (serverUpdatedAt && hasUpdate) {
      state.lastAppliedServerSettingsAt = serverUpdatedAt;
    }

    const epEl = $('#appr-endpoint-url');
    if (epEl && (state.view !== 'settings' || force || hasUpdate)) {
      epEl.textContent = 'POST ' + approvalEndpointUrl();
    }
    if (changed) {
      updateFormLink();
      persist();
      if (state.view === 'settings') {
        const panel = $('#settings-workspace-panel');
        const editingInPanel = panel && document.activeElement && panel.contains(document.activeElement);
        if (force || (hasUpdate && !editingInPanel)) {
          fillSettingsForm(state.settingsWorkspace);
        }
      }
    }
  }

  async function fetchSharedState(silent = false) {
    try {
      const data = await apiFetch('/api/state');
      state.serverOnline = true;
      applyServerSettings(data, { force: !silent });
      for (const ws of ['asoc', 'soc', 'poc']) {
        const wsData = data?.workspaces?.[ws];
        if (wsData?.counters) {
          state.workspaces[ws].counters = wsData.counters;
          applyTenantsFromServer(ws);
        }
        if (typeof wsData?.historyCount === 'number') {
          state.historyCounts[ws] = wsData.historyCount;
        }
      }
      if (data?.approvals) {
        const prevPending = state.approvalCounts?.pending ?? 0;
        state.approvalCounts = data.approvals;
        updateApprovalTabCounts();
        updateWorkspaceBadges();
        const shouldRefreshApprovals = state.view === 'approvals' || data.approvals.pending !== prevPending || data.approvals.pending > 0;
        if (shouldRefreshApprovals && state.knownPendingApprovalIds !== null) {
          if (state.view === 'approvals' && (state.approvalStatusFilter === 'pending' || state.approvalStatusFilter === 'all')) {
            fetchApprovals(true, { notifyNew: true });
          } else {
            checkPendingApprovalsBackground(state.view === 'approvals');
          }
        }
      }
      if (data?.rejections) {
        state.rejectionCounts = data.rejections;
        state.openRejections = Array.isArray(data.rejections.openItems) ? data.rejections.openItems : [];
        notifyNewRejections(state.openRejections);
        renderRejectionBanner();
        updateWorkspaceBadges();
      }
      renderSharedBar();
      updateHistoryTabCounts();
      recomputeQueueTickets(state.activeWorkspace, { noPersist: true });
      if (!silent) populateHistoryTenantFilter();
    } catch {
      state.serverOnline = false;
      renderSharedBar();
    }
  }

  function applyTenantsFromServer(ws) {
    const w = wsState(ws);
    const serverTenants = Array.isArray(w.counters.tenants) ? w.counters.tenants : [];
    if (!serverTenants.length) return;
    const tenantField = w.settings.fields.find((f) => f.role === 'tenant');
    if (tenantField) {
      tenantField.options = Array.from(new Set([...serverTenants, ...(tenantField.options || [])]));
    }
    if (ws !== state.activeWorkspace) return;
    populateHistoryTenantFilter();
    for (const card of w.cards) {
      const r = refs.get(card.id);
      const tField = w.settings.fields.find((f) => f.role === 'tenant');
      if (r && tField && r.inputs[tField.key]) {
        const sel = r.inputs[tField.key];
        const cur = card.values[tField.key] || '';
        const existing = Array.from(sel.options).map((o) => o.value);
        const wanted = ['', ...(tField.options || [])];
        if (existing.join('|') !== wanted.join('|')) {
          sel.innerHTML = '<option value="">— Pilih tenant —</option>' +
            (tField.options || []).map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
          sel.value = cur;
        }
      }
    }
  }

  function updateHistoryTabCounts() {
    const activeWs = state.activeWorkspace;
    $('#tab-history-label').textContent = 'Riwayat';
    const histTabCount = $('#tab-history-count');
    if (histTabCount) histTabCount.textContent = String(state.historyCounts[activeWs] ?? 0);
    $('#hist-count-asoc').textContent = String(state.historyCounts.asoc ?? 0);
    $('#hist-count-soc').textContent = String(state.historyCounts.soc ?? 0);
    const hPoc = $('#hist-count-poc');
    if (hPoc) hPoc.textContent = String(state.historyCounts.poc ?? 0);
  }

  function updateApprovalTabCounts() {
    const c = state.approvalCounts || {};
    const pending = Number(c.pending) || 0;
    const tabCount = $('#tab-approvals-count');
    if (tabCount) {
      tabCount.textContent = String(pending);
      tabCount.classList.toggle('has-pending', pending > 0);
    }
    const map = {
      '#appr-count-pending': pending,
      '#appr-count-approved': Number(c.approved) || 0,
      '#appr-count-denied': Number(c.denied) || 0,
      '#appr-count-expired': Number(c.expired) || 0,
      '#appr-count-all': Number(c.total) || 0,
    };
    for (const [sel, val] of Object.entries(map)) {
      const el = $(sel);
      if (el) el.textContent = String(val);
    }
  }

  function renderSharedBar() {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    const meta = WORKSPACE_META[ws];
    const caseEl = $('#shared-last-case');
    const caseLabelEl = $('#shared-case-label');
    const ticketsEl = $('#shared-tickets');
    const syncEl = $('#shared-sync-status');
    const toggleBtn = $('#btn-toggle-shared-tickets');
    const toggleLabel = $('#shared-tickets-count-label');

    if ($('#shared-ws-badge')) $('#shared-ws-badge').textContent = meta.code;
    if (caseLabelEl) {
      caseLabelEl.textContent = ws !== 'soc' ? 'IRIS' : 'Case';
      caseLabelEl.title = ws !== 'soc' ? 'Last IRIS Case' : 'Last Case ID';
    }

    const lastCase = w.counters.lastIrisCaseId;
    if (lastCase) {
      const href = irisCaseLink(lastCase, ws);
      caseEl.innerHTML = href
        ? `<a class="iris-link" href="${esc(href)}" target="_blank" rel="noopener">${esc(formatCaseIdBadge(lastCase))}</a>`
        : esc(formatCaseIdBadge(lastCase));
    } else {
      caseEl.textContent = 'Belum ada';
    }

    const map = w.counters.ticketsByTenant || {};
    const tenants = Array.from(new Set([...(w.counters.tenants || []), ...Object.keys(map)]));
    const chips = tenants
      .filter((t) => map[t])
      .map((t) => `<span class="ticket-ref-chip">${esc(t)} <strong>${esc(map[t])}</strong></span>`);
    ticketsEl.innerHTML = chips.length
      ? chips.join('')
      : '<span class="ticket-ref-empty">Belum ada nomor tiket tercatat di server</span>';

    if (toggleBtn && toggleLabel) {
      toggleBtn.hidden = chips.length === 0;
      toggleBtn.dataset.count = String(chips.length);
      const isExpanded = ticketsEl.classList.contains('is-expanded');
      toggleBtn.setAttribute('aria-expanded', String(isExpanded));
      toggleLabel.textContent = isExpanded ? 'Ringkas' : `${chips.length} tenant`;
    }

    if (state.serverOnline) {
      syncEl.className = 'sync-pill';
      const wibTime = w.counters.updatedAt ? fmtWib(w.counters.updatedAt) : '';
      syncEl.textContent = wibTime || 'Tersinkron';
      syncEl.title = wibTime ? `Tersinkron · ${wibTime} WIB` : 'Tersinkron dengan server';
    } else {
      syncEl.className = 'sync-pill offline';
      syncEl.textContent = 'Offline';
      syncEl.title = 'Offline (mode lokal)';
    }
  }

  function syncHistoryDateControls() {
    const preset = state.historyDatePreset || 'all';
    const btnToday = $('#hist-btn-today');
    if (btnToday) {
      const active = preset === 'today';
      btnToday.classList.toggle('active', active);
      btnToday.setAttribute('aria-pressed', String(active));
    }
    const selDate = $('#hist-filter-date');
    if (selDate && selDate.value !== preset) selDate.value = preset;
  }

  function syncHistoryFilterResetBtn() {
    const q = ($('#hist-search')?.value || '').trim();
    const isFiltered = (state.historyDatePreset || 'all') !== 'all'
      || Boolean(state.historyCreatorFilter)
      || Boolean(q)
      || Boolean($('#hist-filter-tenant')?.value)
      || Boolean($('#hist-filter-mode')?.value);
    const resetBtn = $('#btn-hist-reset-filters');
    if (resetBtn) resetBtn.hidden = !isFiltered;
    const kbd = $('#hist-search-kbd');
    if (kbd) kbd.hidden = Boolean(q);
  }

  function populateHistoryCreatorFilter() {
    const sel = $('#hist-filter-creator');
    if (!sel) return;
    const prev = state.historyCreatorFilter || '';
    const list = Array.isArray(state.historyCreators) ? state.historyCreators : [];
    sel.innerHTML = '<option value="">Semua Pembuat</option>' +
      list.map((c) => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join('');
    sel.value = list.some((c) => c.key === prev) ? prev : '';
    if (!sel.value) state.historyCreatorFilter = '';
  }

  function renderHistorySummaryPill() {
    const pill = $('#hist-summary-pill');
    if (!pill) return;
    const s = state.historySummary || { totalCases: 0, totalAlerts: 0 };
    const isFiltered = state.historyDatePreset !== 'all' || Boolean(state.historyCreatorFilter) || Boolean(($('#hist-search')?.value || '').trim()) || Boolean($('#hist-filter-tenant')?.value) || Boolean($('#hist-filter-mode')?.value);
    syncHistoryFilterResetBtn();
    if (!isFiltered && s.totalCases === 0) {
      pill.hidden = true;
      return;
    }
    pill.hidden = false;
    pill.textContent = `${Number(s.totalCases || 0).toLocaleString('id-ID')} case · ${Number(s.totalAlerts || 0).toLocaleString('id-ID')} alert`;
  }

  async function fetchHistory() {
    const ws = state.historyWorkspace;
    syncHistoryDateControls();
    const params = new URLSearchParams({ workspace: ws, limit: '200' });
    const q = ($('#hist-search')?.value || '').trim();
    const tenant = $('#hist-filter-tenant')?.value || '';
    const mode = $('#hist-filter-mode')?.value || '';
    const datePreset = state.historyDatePreset || 'all';
    const creator = state.historyCreatorFilter || '';
    if (q) params.set('q', q);
    if (tenant) params.set('tenant', tenant);
    if (mode && ws !== 'soc') params.set('mode', mode);
    if (datePreset && datePreset !== 'all') params.set('datePreset', datePreset);
    if (creator) params.set('creator', creator);

    const tbody = $('#history-tbody');
    const emptyEl = $('#history-empty');
    const wrap = $('.history-table-wrap');
    if (tbody && wrap) {
      wrap.hidden = false;
      if (emptyEl) emptyEl.hidden = true;
      tbody.innerHTML = `<tr><td colspan="9" class="hist-loading-cell">Memuat riwayat ${esc(WORKSPACE_META[ws].code)}…</td></tr>`;
    }

    try {
      const data = await apiFetch('/api/history?' + params.toString());
      state.history = Array.isArray(data.items) ? data.items : [];
      state.historyCreators = Array.isArray(data.creators) ? data.creators : [];
      state.historySummary = data.filteredSummary || { totalCases: state.history.length, totalAlerts: state.history.length };
      if (data.counts) {
        state.historyCounts = data.counts;
      } else if (typeof data.total === 'number') {
        state.historyCounts[ws] = data.total;
      }
      if (data.counters) {
        state.workspaces[ws].counters = data.counters;
        if (ws === state.activeWorkspace) renderSharedBar();
      }
      populateHistoryCreatorFilter();
      renderHistorySummaryPill();
      updateHistoryTabCounts();
      renderHistoryTable();
    } catch (e) {
      toast({ type: 'error', title: 'Gagal memuat riwayat', body: e.message });
    }
  }

  /* ---------------- Mode, Field Roles & Queue Numbering ---------------- */

  function roleKey(role, ws = state.activeWorkspace) {
    const f = wsState(ws).settings.fields.find((x) => x.role === role);
    return f ? f.key : null;
  }

  function readVal(card, role, ws = card.workspace || state.activeWorkspace) {
    const k = roleKey(role, ws);
    return k ? String(card.values[k] ?? '').trim() : '';
  }

  function effectiveRunOptions(card) {
    const ws = card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    if (ws !== 'soc' && card.mode === 'repeating') {
      const r = card.repeatOptions || w.repeatOptions;
      return {
        caseIdMode: r.createIrisCase ? w.settings.caseIdMode : 'manual',
        createIrisCase: Boolean(r.createIrisCase),
        updateIrisSummary: Boolean(r.updateIrisSummary),
        requireApproval: Boolean(r.requireApproval),
        sendEmailPdf: Boolean(r.sendEmailPdf),
        uploadGdoc: Boolean(r.uploadGdoc),
        appendSheet: Boolean(r.appendSheet),
        returnMarkdown: r.returnMarkdown !== false,
      };
    }
    return {
      caseIdMode: w.settings.caseIdMode,
      createIrisCase: true,
      updateIrisSummary: true,
      requireApproval: true,
      sendEmailPdf: true,
      uploadGdoc: true,
      appendSheet: true,
      returnMarkdown: true,
    };
  }

  function caseIdControlSpec(card) {
    const ws = card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    if (ws === 'soc') {
      return {
        showInput: true,
        required: true,
        hint: 'Mode SOC (Charlie Reporter) — wajib isi Case ID (otomatis berurutan jika acuan tersedia).',
      };
    }
    const opts = effectiveRunOptions(card);
    if (card.mode === 'repeating' && !opts.createIrisCase) {
      const needsExisting = opts.updateIrisSummary || opts.uploadGdoc || opts.appendSheet || opts.requireApproval;
      if (needsExisting) {
        return {
          showInput: true,
          required: true,
          hint: 'Wajib isi Case ID IRIS existing untuk target repeating yang dipilih.',
        };
      }
      return {
        showInput: false,
        required: false,
        canOverride: true,
        autoLabel: 'Tidak diperlukan (Markdown saja)',
        hint: 'Tidak membuat/mengubah case di IRIS.',
      };
    }
    if (w.settings.caseIdMode === 'auto_iris' && !card.forceManualCaseId) {
      return {
        showInput: false,
        required: false,
        canOverride: true,
        autoLabel: 'Otomatis dari IRIS',
        hint: '',
      };
    }
    return {
      showInput: true,
      required: true,
      canReturnAuto: w.settings.caseIdMode === 'auto_iris',
      hint: 'Mode manual — nilai dikirim sebagai IRIS Case ID.',
    };
  }

  function recomputeQueueTickets(ws = state.activeWorkspace, opts = {}) {
    const w = wsState(ws);
    const tk = roleKey('ticket', ws);
    const tn = roleKey('tenant', ws);
    const ck = roleKey('caseId', ws);
    const isActive = ws === state.activeWorkspace;

    // 1. Per-tenant ticket auto-increment
    if (tk && tn && N.computeQueueTickets) {
      const changedIds = N.computeQueueTickets(w.cards, w.counters.ticketsByTenant || {}, {
        autoNumber: w.settings.autoNumber !== false,
        ticketKey: tk,
        tenantKey: tn,
        skipCardId: opts.skipCardId || null,
      });
      if (isActive) {
        for (const id of changedIds) {
          const c = w.cards.find((x) => x.id === id);
          if (c) {
            syncCardInput(c, tk);
            refreshCard(c);
          }
        }
      }
    }

    // 2. Global Case ID auto-increment for SOC (manual Case ID workflow)
    if (ws === 'soc' && ck && N.nextValue && w.settings.autoNumber !== false) {
      let cursor = w.counters.lastIrisCaseId || null;
      for (const card of w.cards) {
        if (card.id === opts.skipCardId) {
          const v = String(card.values[ck] ?? '').trim();
          if (v && N.lastNumber(v) != null) cursor = v;
          continue;
        }
        const curVal = String(card.values[ck] ?? '').trim();
        const eligible = card.status === 'idle' && (card.caseIdAuto || !curVal);
        if (eligible && cursor) {
          const next = N.nextValue(cursor);
          if (next) {
            const changed = curVal !== next || !card.caseIdAuto;
            card.values[ck] = next;
            card.caseIdAuto = true;
            cursor = next;
            if (isActive && changed) {
              syncCardInput(card, ck);
              refreshCard(card);
            }
          }
        } else if (curVal && N.lastNumber(curVal) != null) {
          const curNum = N.lastNumber(curVal).value;
          const baseNum = cursor && N.lastNumber(cursor) ? N.lastNumber(cursor).value : null;
          if (!cursor || (card.status === 'idle' && !card.caseIdAuto) || baseNum == null || curNum >= baseNum) {
            cursor = curVal;
          }
        }
      }
    }

    if (!opts.noPersist) persist();
  }

  function syncCardInput(card, key) {
    const r = refs.get(card.id);
    const el = r && r.inputs[key];
    if (!el) return;
    const v = card.values[key] ?? '';
    if (el.value !== v) el.value = v;
  }

  /* ---------------- Mode & Workspace Switching ---------------- */

  function updateGpuRouteUi() {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    const gpu = w.gpuProfile === 'gtx' ? 'gtx' : 'a30';
    for (const key of ['a30', 'gtx']) {
      const btn = $('#gpu-' + key);
      if (btn) {
        const active = key === gpu;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    const pill = $('#queue-route-pill');
    if (pill) {
      const tplLabel = ws === 'soc' ? 'Template SOC' : 'Template ASOC';
      const gpuLabel = gpu === 'gtx' ? 'GTX' : 'A30';
      pill.textContent = `${tplLabel} → ${gpuLabel}`;
      pill.title = `Menggunakan ${tplLabel} dan diproses oleh Ollama ${gpuLabel}`;
    }
  }

  function switchGpuRoute(nextGpu) {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    const gpu = nextGpu === 'gtx' ? 'gtx' : 'a30';
    if (w.gpuProfile === gpu) return;
    w.gpuProfile = gpu;
    updateGpuRouteUi();
    persist();
  }

  function updateWorkspaceChrome() {
    const ws = state.activeWorkspace;
    const meta = WORKSPACE_META[ws];
    document.documentElement.dataset.workspace = ws;
    $('#brand-subtitle').textContent = meta.subtitle;

    for (const id of ALL_WORKSPACES) {
      const btn = $('#ws-' + id);
      if (!btn) continue;
      const active = id === ws;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    const wsBadge = $('#view-ws-badge');
    if (wsBadge) {
      wsBadge.textContent = meta.code;
      wsBadge.className = 'view-ws-badge ws-badge-' + ws;
    }

    $('#asoc-mode-switch').hidden = !meta.hasRepeating;
    $('#repeat-panel').hidden = !(meta.hasRepeating && wsState(ws).activeMode === 'repeating');

    $('#empty-state-desc').textContent = ws !== 'soc'
      ? 'Tambahkan form baru, atau ulangi laporan dari Riwayat.'
      : 'Tambahkan form baru, atau duplikat laporan dari Riwayat SOC.';

    updateGpuRouteUi();
    updateWorkspaceBadges();
    updateViewHeading();
  }

  function updateWorkspaceBadges() {
    for (const ws of ['asoc', 'soc', 'poc']) {
      const w = wsState(ws);
      const localRunning = w.cards.filter((c) => c.status === 'running' || c.status === 'queued').length;
      const srvRunning = (w.serverJobs || []).filter((j) => j.status === 'running' || j.status === 'queued').length;
      const running = localRunning + srvRunning;
      const badge = $('#ws-' + ws + '-running');
      if (badge) {
        badge.hidden = running === 0;
        badge.textContent = String(running);
      }
    }
    const totalRunning = ['asoc', 'soc', 'poc'].reduce((sum, ws) => {
      const w = wsState(ws);
      return sum
        + w.cards.filter((c) => c.status === 'running' || c.status === 'queued').length
        + (w.serverJobs || []).filter((j) => j.status === 'running' || j.status === 'queued').length;
    }, 0);
    const pendingAppr = Number(state.approvalCounts?.pending) || 0;
    const openRej = Number(state.rejectionCounts?.open) || 0;
    const titleParts = [];
    if (totalRunning > 0) titleParts.push(String(totalRunning));
    if (pendingAppr > 0) titleParts.push(`${pendingAppr} approval`);
    if (openRej > 0) titleParts.push(`${openRej} ditolak`);
    const prefix = titleParts.length ? `(${titleParts.join(' · ')}) ` : '';
    document.title = prefix + `Diptera — ${WORKSPACE_META[state.activeWorkspace].code} (${WORKSPACE_META[state.activeWorkspace].subtitle})`;
  }

  function switchWorkspace(nextWs) {
    const ws = normWs(nextWs, 'asoc');
    if (state.activeWorkspace === ws) return;
    state.activeWorkspace = ws;
    state.settingsWorkspace = ws;
    state.historyWorkspace = ws;
    state.approvalWorkspaceFilter = ws;

    updateWorkspaceChrome();
    setActiveMode(wsState(ws).activeMode, { skipPersist: true });
    updateFormLink();
    renderSharedBar();
    updateHistoryTabCounts();
    populateHistoryTenantFilter();
    renderServerQueueCards();
    renderAllCards();

    if (state.view === 'settings') {
      fillSettingsForm(ws);
    }
    if (state.view === 'history') {
      syncHistoryWorkspaceTabs();
      fetchHistory();
    }
    if (state.view === 'approvals') {
      syncApprovalFilterControls();
      fetchApprovals(false);
    }
    persist();
  }

  function updateRepeatDependencyHint() {
    const r = wsState('asoc').repeatOptions;
    const hint = $('#repeat-dependency-hint');
    if (!hint) return;
    const parts = [];
    if (!r.createIrisCase && (r.updateIrisSummary || r.uploadGdoc || r.appendSheet || r.requireApproval)) {
      parts.push('<strong>IRIS Case ID manual wajib diisi</strong> pada kartu karena opsi tidak membuat Case IRIS baru.');
    } else if (r.createIrisCase) {
      parts.push('Akan membuat <strong>Case IRIS baru</strong> dan memperbarui acuan Last IRIS Case di server.');
    } else {
      parts.push('Mode <strong>Markdown Saja</strong> — hasil langsung tampil di kartu Diptera tanpa menulis ke IRIS/Drive/Sheets.');
    }
    if (r.sendEmailPdf && !r.requireApproval) {
      parts.push('Email &amp; PDF akan menggunakan alamat fallback jika tanpa ambil kontak dari approval IRIS.');
    }
    hint.innerHTML = parts.join(' ');

    document.querySelectorAll('.preset-btn[data-preset]').forEach((btn) => {
      const p = REPEAT_PRESETS[btn.dataset.preset];
      const match = p && Object.keys(p).every((k) => Boolean(p[k]) === Boolean(r[k]));
      btn.classList.toggle('active', match);
    });
  }

  function syncRepeatPanelInputs() {
    const r = wsState('asoc').repeatOptions;
    $('#rep-create-iris').checked = Boolean(r.createIrisCase);
    $('#rep-update-iris').checked = Boolean(r.updateIrisSummary);
    $('#rep-approval').checked = Boolean(r.requireApproval);
    $('#rep-email').checked = Boolean(r.sendEmailPdf);
    $('#rep-gdoc').checked = Boolean(r.uploadGdoc);
    $('#rep-sheet').checked = Boolean(r.appendSheet);
    $('#rep-md').checked = r.returnMarkdown !== false;
    updateRepeatDependencyHint();
  }

  function setActiveMode(mode, opts = {}) {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    const meta = WORKSPACE_META[ws];
    const resolved = meta.hasRepeating && mode === 'repeating' ? 'repeating' : 'reporting';
    w.activeMode = resolved;
    const isRep = resolved === 'repeating';

    $('#mode-reporting').classList.toggle('active', !isRep);
    $('#mode-reporting').setAttribute('aria-pressed', String(!isRep));
    $('#mode-repeating').classList.toggle('active', isRep);
    $('#mode-repeating').setAttribute('aria-pressed', String(isRep));
    $('#repeat-panel').hidden = !(meta.hasRepeating && isRep);

    for (const card of w.cards) {
      if (card.status === 'idle' && !readVal(card, 'alert', ws)) {
        card.mode = resolved;
        card.repeatOptions = isRep ? clone(w.repeatOptions) : null;
        rebuildCardFields(card);
        refreshCard(card);
      }
    }
    recomputeQueueTickets(ws, { noPersist: true });
    updateToolbar();
    updateViewHeading();
    if (!opts.skipPersist) persist();
  }

  /* ---------------- Card Rendering ---------------- */

  function newCard(prefill = {}, ws = state.activeWorkspace) {
    const w = wsState(ws);
    const meta = WORKSPACE_META[ws];
    const mode = meta.hasRepeating ? (prefill.mode || w.activeMode) : 'reporting';
    const card = normalizeCard({
      id: uid(),
      workspace: ws,
      mode,
      repeatOptions: mode === 'repeating' ? clone(prefill.repeatOptions || w.repeatOptions) : null,
      forceManualCaseId: Boolean(prefill.forceManualCaseId),
      values: prefill.values ? clone(prefill.values) : {},
      status: 'idle',
      collapsed: false,
    }, ws);

    if (mode === 'reporting' && w.settings.autoNumber !== false && N.computeQueueTickets) {
      const tk = roleKey('ticket', ws);
      const tn = roleKey('tenant', ws);
      if (tk && tn && !readVal(card, 'ticket', ws)) {
        N.computeQueueTickets([...w.cards, card], w.counters.ticketsByTenant || {}, {
          autoNumber: true,
          ticketKey: tk,
          tenantKey: tn,
        });
      }
      if (ws === 'soc') {
        const ck = roleKey('caseId', ws);
        if (ck && !readVal(card, 'caseId', ws) && N.nextValue) {
          let cursor = w.counters.lastIrisCaseId || null;
          for (const prev of w.cards) {
            const pv = String(prev.values[ck] ?? '').trim();
            if (pv && N.lastNumber(pv) != null) cursor = pv;
          }
          const nextCid = cursor ? N.nextValue(cursor) : null;
          if (nextCid) {
            card.values[ck] = nextCid;
            card.caseIdAuto = true;
          }
        }
      }
    }
    return card;
  }

  function cardLabel(card) {
    const ws = card.workspace || state.activeWorkspace;
    const idx = wsState(ws).cards.indexOf(card) + 1;
    return 'Form #' + idx;
  }

  function buildCardElement(card) {
    const el = document.createElement('article');
    el.className = 'card';
    el.dataset.id = card.id;

    el.innerHTML = `
      <div class="card-head">
        <button class="card-head-toggle" type="button" aria-expanded="true">
          <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
          <span class="card-title"></span>
          <span class="chip mode-chip"></span>
          <span class="card-summary"></span>
        </button>
        <div class="card-head-right">
          <span class="chip case-chip" hidden></span>
          <span class="chip sev-chip" hidden></span>
          <span class="chip status-chip"></span>
          <button class="chip-del" type="button" title="Hapus form ini">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
            </svg>
            <span class="sr-only">Hapus</span>
          </button>
        </div>
      </div>
      <div class="card-body">
        <div class="card-form-wrap">
          <div class="card-fields"></div>
          <div class="card-actions">
            <button class="btn accent btn-sm btn-send-one" type="button" title="Kirim kartu ini (Ctrl+Enter)">Kirim</button>
            <button class="btn ghost btn-sm btn-dup" type="button">Duplikat</button>
            <button class="btn ghost btn-sm btn-recheck" type="button" hidden>Periksa Hasil Lagi</button>
            <span class="spacer"></span>
          </div>
        </div>
        <div class="error-box" hidden></div>
        <div class="result-box" hidden></div>
      </div>
    `;

    const ref = {
      el,
      head: $('.card-head', el),
      toggleBtn: $('.card-head-toggle', el),
      title: $('.card-title', el),
      modeChip: $('.mode-chip', el),
      summary: $('.card-summary', el),
      caseChip: $('.case-chip', el),
      sevChip: $('.sev-chip', el),
      statusChip: $('.status-chip', el),
      delBtn: $('.chip-del', el),
      formWrap: $('.card-form-wrap', el),
      fieldsWrap: $('.card-fields', el),
      sendBtn: $('.btn-send-one', el),
      dupBtn: $('.btn-dup', el),
      recheckBtn: $('.btn-recheck', el),
      errorBox: $('.error-box', el),
      resultBox: $('.result-box', el),
      inputs: {},
      msgs: {},
    };
    refs.set(card.id, ref);

    ref.toggleBtn.addEventListener('click', () => toggleCollapse(card));
    ref.delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeCard(card);
    });
    ref.sendBtn.addEventListener('click', () => submitCard(card));
    ref.dupBtn.addEventListener('click', () => duplicateCard(card));
    ref.recheckBtn.addEventListener('click', () => recheckCard(card));

    rebuildCardFields(card);
    refreshCard(card);
    return el;
  }

  function rebuildCardFields(card) {
    const r = refs.get(card.id);
    if (!r) return;
    const ws = card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    r.fieldsWrap.innerHTML = '';
    r.inputs = {};
    r.msgs = {};

    const caseSpec = caseIdControlSpec(card);

    for (const field of w.settings.fields) {
      const wrap = document.createElement('div');
      wrap.className = 'field' + (field.type === 'textarea' ? ' field-wide' : '');

      const labelEl = document.createElement('label');
      labelEl.className = 'field-label';
      const isCaseId = field.role === 'caseId';
      const isReq = isCaseId ? caseSpec.required : Boolean(field.required);
      labelEl.innerHTML = esc(field.label) + (isReq ? ' <span class="req-star">*</span>' : '');
      wrap.appendChild(labelEl);

      if (isCaseId && !caseSpec.showInput) {
        const box = document.createElement('div');
        box.className = 'auto-case-box';
        box.innerHTML = `
          <span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3v3m0 12v3M4.93 4.93l2.12 2.12m9.9 9.9 2.12 2.12M3 12h3m12 0h3M4.93 19.07l2.12-2.12m9.9-9.9 2.12-2.12" />
            </svg>
            ${esc(caseSpec.autoLabel)}
          </span>
        `;
        if (caseSpec.canOverride) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'link-btn';
          btn.textContent = 'Isi manual';
          btn.addEventListener('click', () => {
            card.forceManualCaseId = true;
            rebuildCardFields(card);
            const inp = refs.get(card.id)?.inputs[field.key];
            if (inp) inp.focus();
            persist();
          });
          box.appendChild(btn);
        }
        wrap.appendChild(box);
        const msg = document.createElement('div');
        msg.className = 'field-msg auto';
        msg.textContent = caseSpec.hint;
        msg.hidden = !caseSpec.hint;
        wrap.appendChild(msg);
        r.msgs[field.key] = msg;
        r.fieldsWrap.appendChild(wrap);
        continue;
      }

      const inputId = 'f-' + card.id + '-' + field.key;
      let control;
      if (field.type === 'select') {
        control = document.createElement('select');
        const opts = field.options || [];
        control.innerHTML = '<option value="">— Pilih tenant —</option>' +
          opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
        control.value = card.values[field.key] ?? '';
      } else if (field.type === 'textarea') {
        control = document.createElement('textarea');
        control.rows = 6;
        control.setAttribute('wrap', 'off');
        control.spellcheck = false;
        control.placeholder = field.placeholder || '';
        control.value = card.collapsed ? '' : (card.values[field.key] ?? '');
      } else {
        control = document.createElement('input');
        control.type = 'text';
        control.spellcheck = false;
        control.placeholder = field.placeholder || '';
        control.value = card.values[field.key] ?? '';
      }
      control.id = inputId;
      labelEl.htmlFor = inputId;

      if (isCaseId && caseSpec.canReturnAuto) {
        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'link-btn';
        backBtn.style.marginLeft = 'auto';
        backBtn.textContent = 'Kembali otomatis';
        backBtn.addEventListener('click', () => {
          card.forceManualCaseId = false;
          card.values[field.key] = '';
          rebuildCardFields(card);
          persist();
        });
        labelEl.appendChild(backBtn);
      }

      const msg = document.createElement('div');
      msg.className = 'field-msg';
      if (isCaseId && caseSpec.hint) msg.textContent = caseSpec.hint;
      msg.hidden = Boolean(isCaseId && !caseSpec.hint);

      control.addEventListener('input', () => onFieldChange(card, field, control, msg));
      control.addEventListener('change', () => onFieldChange(card, field, control, msg));

      r.inputs[field.key] = control;
      r.msgs[field.key] = msg;
      wrap.appendChild(control);
      wrap.appendChild(msg);
      r.fieldsWrap.appendChild(wrap);

      if (field.json) {
        const info = inspectJson(card.values[field.key] || '');
        msg.textContent = info.msg;
        msg.className = 'field-msg ' + (info.state === 'ok' ? 'ok' : info.state === 'warn' ? 'warn' : '');
      }
    }
  }

  function onFieldChange(card, field, control, msgEl) {
    const ws = card.workspace || state.activeWorkspace;
    card.values[field.key] = control.value;
    if (control.getAttribute('aria-invalid') === 'true') {
      control.removeAttribute('aria-invalid');
      if (msgEl && msgEl.classList.contains('err')) {
        msgEl.textContent = '';
        msgEl.className = 'field-msg';
      }
    }
    if (field.role === 'ticket') {
      card.ticketAuto = false;
      card.ticketFor = readVal(card, 'tenant', ws);
      control.classList.remove('input-auto');
      clearTimeout(ticketPropagateTimer);
      ticketPropagateTimer = setTimeout(() => {
        recomputeQueueTickets(ws, { skipCardId: card.id });
      }, 300);
    } else if (field.role === 'caseId') {
      card.caseIdAuto = false;
      control.classList.remove('input-auto');
      clearTimeout(ticketPropagateTimer);
      ticketPropagateTimer = setTimeout(() => {
        recomputeQueueTickets(ws, { skipCardId: card.id });
      }, 300);
    } else if (field.role === 'tenant') {
      recomputeQueueTickets(ws);
    }
    if (field.json) {
      const info = inspectJson(control.value);
      msgEl.textContent = info.msg;
      msgEl.className = 'field-msg ' + (info.state === 'ok' ? 'ok' : info.state === 'warn' ? 'warn' : '');
    }
    refreshCard(card);
    persist();
  }

  function refreshCard(card) {
    const r = refs.get(card.id);
    if (!r) return;
    const ws = card.workspace || state.activeWorkspace;

    r.el.className = `card status-${card.status} mode-${card.mode}` + (card.collapsed ? ' collapsed' : '');
    if (r.toggleBtn) r.toggleBtn.setAttribute('aria-expanded', String(!card.collapsed));
    r.title.textContent = cardLabel(card);

    r.modeChip.textContent = ws === 'soc' ? 'SOC' : (card.mode === 'repeating' ? 'Repeating' : 'Reporting');
    r.modeChip.className = 'chip mode-chip mode-' + card.mode;

    const tenant = readVal(card, 'tenant', ws);
    const ticket = readVal(card, 'ticket', ws);
    const summaryParts = [];
    if (card.result?.caseName) {
      summaryParts.push(card.result.caseName);
    } else {
      if (tenant) summaryParts.push(tenant);
      if (ticket) summaryParts.push('Tiket ' + ticket);
      const manualCid = readVal(card, 'caseId', ws);
      if (manualCid) summaryParts.push(formatCaseIdBadge(manualCid));
    }
    r.summary.textContent = summaryParts.join(' · ');
    r.summary.hidden = summaryParts.length === 0;

    const resolvedCid = card.irisCaseId || card.result?.caseId;
    if (resolvedCid) {
      r.caseChip.hidden = false;
      r.caseChip.textContent = (ws !== 'soc' ? 'IRIS ' : 'Case ') + formatCaseIdBadge(resolvedCid);
    } else {
      r.caseChip.hidden = true;
    }

    if (card.result?.severity) {
      r.sevChip.hidden = false;
      r.sevChip.textContent = card.result.severity;
      r.sevChip.className = 'chip sev-chip sev-' + card.result.severity;
    } else {
      r.sevChip.hidden = true;
    }

    const N8N_STATUS_LABEL = {
      'form-waiting': 'menunggu hasil',
      waiting: 'menunggu',
      running: 'berjalan',
      crashed: 'terhenti',
      error: 'error',
      success: 'selesai',
    };
    const dur = card.elapsedMs != null ? ' · ' + fmtDuration(card.elapsedMs) : '';
    const statusText = STATUS_LABEL[card.status] || card.status;
    const nsFriendly = card.nsStatus ? (N8N_STATUS_LABEL[card.nsStatus] || card.nsStatus) : '';
    r.statusChip.textContent = card.status === 'running' && nsFriendly
      ? `${statusText} (${nsFriendly})`
      : statusText + dur;
    r.statusChip.className = 'chip status-chip status-' + card.status;

    const tk = roleKey('ticket', ws);
    if (tk && r.inputs[tk]) {
      r.inputs[tk].classList.toggle('input-auto', Boolean(card.ticketAuto && card.mode === 'reporting'));
      if (r.msgs[tk]) {
        r.msgs[tk].textContent = card.ticketAuto && card.mode === 'reporting'
          ? `Otomatis lanjutan antrean (${card.ticketFor || tenant}) — bisa diubah`
          : '';
        r.msgs[tk].className = 'field-msg ' + (card.ticketAuto ? 'auto' : '');
      }
    }

    const ck = roleKey('caseId', ws);
    if (ws === 'soc' && ck && r.inputs[ck]) {
      r.inputs[ck].classList.toggle('input-auto', Boolean(card.caseIdAuto));
    }

    const editable = card.status === 'idle' || card.status === 'error';
    r.sendBtn.disabled = card.busy;
    r.sendBtn.textContent = card.status === 'error' ? 'Coba Lagi' : (card.mode === 'repeating' ? 'Jalankan Repeat' : 'Kirim');
    r.sendBtn.className = 'btn btn-sm btn-send-one ' + (card.mode === 'repeating' ? 'amber' : 'accent');
    r.recheckBtn.hidden = !(card.status === 'error' && (card.waitingUrl || card.historyId));

    const hideForm = card.status === 'done' && Boolean(card.result);
    r.formWrap.hidden = hideForm;
    for (const inp of Object.values(r.inputs)) {
      inp.disabled = !editable;
    }

    if (card.status === 'error' && card.errorMsg) {
      r.errorBox.hidden = false;
      r.errorBox.innerHTML =
        `<strong>${esc(card.errorMsg)}</strong>` +
        (card.errorHint ? `<div>${esc(card.errorHint)}</div>` : '') +
        (card.errorDetail ? `<div class="error-detail">${esc(card.errorDetail)}</div>` : '');
    } else {
      r.errorBox.hidden = true;
    }

    if (card.status === 'done' && card.result) {
      r.resultBox.hidden = false;
      const cid = card.irisCaseId || card.result.caseId || readVal(card, 'caseId', ws);
      const irisHref = irisCaseLink(cid, ws);
      const execHref = card.execId ? joinUrl(wsState(ws).settings.baseUrl, '/executions/' + encodeURIComponent(card.execId)) : null;
      const canCopyLog = hasActiveCardLog(card, ws);
      const approvalNote = (ws !== 'soc' && card.result.awaitingApproval)
        ? '<button class="chip status-queued act-open-approvals" type="button" title="Buka menu Approval di Diptera">Menunggu approval di Diptera ↗</button>'
        : '';

      r.resultBox.innerHTML = `
        <div class="result-meta">
          <div class="result-case-name">${esc(card.result.caseName || 'Laporan Selesai')}</div>
          <div class="result-badges">
            ${cid ? (irisHref
              ? `<a class="chip mode-reporting" href="${esc(irisHref)}" target="_blank" rel="noopener">IRIS ${esc(formatCaseIdBadge(cid))} ↗</a>`
              : `<span class="chip mode-reporting">${ws !== 'soc' ? 'IRIS ' : 'Case '}${esc(formatCaseIdBadge(cid))}</span>`) : ''}
            ${card.result.severity ? `<span class="chip sev-${esc(card.result.severity)}">${esc(card.result.severity)}</span>` : ''}
            ${card.result.classification ? `<span class="chip">${esc(card.result.classification)}</span>` : ''}
            ${approvalNote}
          </div>
        </div>
        <div class="result-actions">
          ${card.result.markdown ? '<button class="btn primary btn-sm act-copy-md" type="button">Salin Markdown</button>' : ''}
          ${canCopyLog ? '<button class="btn ghost btn-sm act-copy-log" type="button" title="Salin raw alert log ke clipboard (tersedia 24 jam)">Salin Log</button>' : ''}
          ${card.result.caseName ? '<button class="btn ghost btn-sm act-copy-title" type="button">Salin Case Name</button>' : ''}
          ${ws !== 'soc' ? '<button class="btn ghost btn-sm act-repeat-card" type="button">Ulangi (Repeat)</button>' : ''}
          ${execHref ? `<a class="btn ghost btn-sm" href="${esc(execHref)}" target="_blank" rel="noopener">Eksekusi n8n ↗</a>` : ''}
        </div>
        ${card.result.markdown
          ? buildMarkdownViewerHtml(card.result.markdown)
          : '<div class="field-hint">Workflow selesai tanpa halaman Markdown (cek n8n untuk detail).</div>'}
      `;

      wireMarkdownViewers(r.resultBox);
      const copyMdBtn = $('.act-copy-md', r.resultBox);
      if (copyMdBtn) copyMdBtn.addEventListener('click', () => copyText(card.result.markdown, 'Markdown'));
      const copyLogBtn = $('.act-copy-log', r.resultBox);
      if (copyLogBtn) copyLogBtn.addEventListener('click', () => copyCardRawLog(card, ws, copyLogBtn));
      const copyTitleBtn = $('.act-copy-title', r.resultBox);
      if (copyTitleBtn) copyTitleBtn.addEventListener('click', () => copyText(card.result.caseName, 'Case Name'));
      const repBtn = $('.act-repeat-card', r.resultBox);
      if (repBtn) repBtn.addEventListener('click', () => createRepeatFromMeta({
        workspace: ws,
        tenant: readVal(card, 'tenant', ws),
        ticketNumber: readVal(card, 'ticket', ws),
        irisCaseId: cid,
      }));
      const openApprBtn = $('.act-open-approvals', r.resultBox);
      if (openApprBtn) openApprBtn.addEventListener('click', () => switchView('approvals'));
    } else {
      r.resultBox.hidden = true;
    }
  }

  function hasActiveCardLog(card, ws = card.workspace || state.activeWorkspace) {
    if (!card || card.localLogPurged) return false;
    if (card.rawLogExpiresAt && Date.now() >= card.rawLogExpiresAt) {
      const alertKey = roleKey('alert', ws);
      if (alertKey && card.values && alertKey in card.values) card.values[alertKey] = '';
      card.hasServerLog = false;
      card.localLogPurged = true;
      return false;
    }
    if (card.hasServerLog && card.historyId) return true;
    return Boolean(readVal(card, 'alert', ws));
  }

  async function copyCardRawLog(card, ws = card.workspace || state.activeWorkspace, btn = null) {
    if (!hasActiveCardLog(card, ws)) {
      if (ws === state.activeWorkspace) refreshCard(card);
      persist();
      toast({ type: 'warn', title: 'Log sudah kedaluwarsa (>24 jam)', body: 'Raw log telah otomatis dihapus.' });
      return;
    }
    if (btn) btn.disabled = true;
    try {
      if (state.serverOnline && card.historyId && card.hasServerLog) {
        try {
          const res = await apiFetch('/api/history/' + encodeURIComponent(card.historyId) + '/log');
          if (res?.rawLog) {
            await copyText(res.rawLog, 'Log', { hidePreview: true });
            return;
          }
        } catch (err) {
          if (err?.status === 410 || err?.status === 404) {
            const alertKey = roleKey('alert', ws);
            if (alertKey && card.values && alertKey in card.values) card.values[alertKey] = '';
            card.hasServerLog = false;
            card.localLogPurged = true;
            if (ws === state.activeWorkspace) refreshCard(card);
            persist();
            toast({ type: 'warn', title: 'Log sudah kedaluwarsa (>24 jam)', body: 'Raw log telah otomatis dihapus dari server.' });
            return;
          }
        }
      }
      const localLog = readVal(card, 'alert', ws);
      if (localLog) {
        await copyText(localLog, 'Log', { hidePreview: true });
      } else {
        toast({ type: 'warn', title: 'Log tidak tersedia', body: 'Log sudah dibersihkan atau belum tersimpan.' });
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function renderAllCards() {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    const container = $('#cards');
    container.innerHTML = '';
    refs.clear();
    for (const card of w.cards) {
      container.appendChild(buildCardElement(card));
    }
    updateStats();
    updateToolbar();
  }

  function syncCardTextareas(card) {
    const ws = card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    const r = refs.get(card.id);
    if (!r) return;
    for (const field of w.settings.fields) {
      if (field.type === 'textarea' && r.inputs[field.key]) {
        r.inputs[field.key].value = card.collapsed ? '' : (card.values[field.key] ?? '');
      }
    }
  }

  function toggleCollapse(card) {
    card.collapsed = !card.collapsed;
    syncCardTextareas(card);
    refreshCard(card);
    updateToolbar();
    persist();
  }

  function removeCard(card) {
    const ws = card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    const r = refs.get(card.id);
    const isRunning = card.busy || card.status === 'running' || card.status === 'queued';
    if (isRunning && r && r.delBtn && r.delBtn.dataset.confirm !== '1') {
      r.delBtn.dataset.confirm = '1';
      r.delBtn.classList.add('confirming');
      r.delBtn.title = 'Klik lagi untuk menghentikan proses & menghapus kartu';
      clearTimeout(r.delBtn._confirmTimer);
      r.delBtn._confirmTimer = setTimeout(() => {
        if (!r.delBtn) return;
        delete r.delBtn.dataset.confirm;
        r.delBtn.classList.remove('confirming');
        r.delBtn.title = 'Hapus form ini';
      }, 4000);
      toast({
        type: 'info',
        title: `${cardLabel(card)} sedang diproses`,
        body: 'Klik ikon hapus sekali lagi dalam 4 detik untuk membatalkan & menghapus.',
      });
      return;
    }

    const removedIndex = w.cards.indexOf(card);
    const hadContent = !isRunning && Object.values(card.values || {}).some((v) => String(v || '').trim().length > 0);
    if (card.busy && card.abort) card.abort.abort();
    if (removedIndex >= 0) w.cards.splice(removedIndex, 1);
    if (r) r.el.remove();
    refs.delete(card.id);
    recomputeQueueTickets(ws, { noPersist: true });
    for (const c of w.cards) refreshCard(c);
    updateStats();
    updateToolbar();
    updateWorkspaceBadges();
    persist();

    if (hadContent && removedIndex >= 0) {
      toast({
        type: 'info',
        title: `Form dihapus (${WORKSPACE_META[ws].code})`,
        body: 'Data kartu dapat dikembalikan dalam beberapa detik.',
        actionLabel: 'Urungkan',
        onAction: () => {
          if (w.cards.includes(card)) return;
          const insertAt = Math.min(removedIndex, w.cards.length);
          w.cards.splice(insertAt, 0, card);
          if (ws === state.activeWorkspace) renderAllCards();
          recomputeQueueTickets(ws, { noPersist: true });
          updateStats();
          updateToolbar();
          updateWorkspaceBadges();
          persist();
        },
      });
    }
  }

  function duplicateCard(card) {
    const ws = card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    const nextValues = clone(card.values);
    const tk = roleKey('ticket', ws);
    const ck = roleKey('caseId', ws);
    const tenant = readVal(card, 'tenant', ws);
    if (card.mode === 'reporting' && tk) nextValues[tk] = '';
    if (ws === 'soc' && ck) nextValues[ck] = '';

    const copy = newCard({
      mode: card.mode,
      repeatOptions: card.repeatOptions,
      forceManualCaseId: card.forceManualCaseId,
      values: nextValues,
    }, ws);
    if (card.mode === 'reporting' && w.settings.autoNumber !== false && tenant) {
      copy.ticketAuto = true;
      copy.ticketFor = tenant;
    }
    w.cards.push(copy);
    if (ws === state.activeWorkspace) {
      $('#cards').appendChild(buildCardElement(copy));
    }
    recomputeQueueTickets(ws, { noPersist: true });
    updateStats();
    updateToolbar();
    persist();
  }

  function createRepeatFromMeta(meta) {
    const targetWs = normWs(meta.workspace, 'asoc');
    if (state.activeWorkspace !== targetWs) switchWorkspace(targetWs);
    switchView('queue');
    if (targetWs !== 'soc') setActiveMode('repeating');

    const values = {};
    const tk = roleKey('ticket', targetWs);
    const tn = roleKey('tenant', targetWs);
    const cidKey = roleKey('caseId', targetWs);
    if (tk && meta.ticketNumber) values[tk] = meta.ticketNumber;
    if (tn && meta.tenant) values[tn] = meta.tenant;
    if (cidKey && meta.irisCaseId) values[cidKey] = formatCaseIdBadge(meta.irisCaseId);

    const w = wsState(targetWs);
    for (const c of w.cards) {
      if (!c.collapsed) {
        c.collapsed = true;
        refreshCard(c);
      }
    }

    const card = newCard({
      mode: targetWs !== 'soc' ? 'repeating' : 'reporting',
      repeatOptions: targetWs !== 'soc' ? clone(w.repeatOptions) : null,
      forceManualCaseId: Boolean(meta.irisCaseId),
      values,
    }, targetWs);
    w.cards.unshift(card);
    renderAllCards();

    const alertKey = roleKey('alert', targetWs);
    const alertInp = alertKey ? refs.get(card.id)?.inputs[alertKey] : null;
    if (alertInp) {
      alertInp.focus();
      alertInp.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    toast({
      type: 'info',
      title: targetWs !== 'soc' ? 'Kartu Repeating siap' : 'Kartu SOC siap',
      body: 'Tempel Raw Alert JSON lalu kirim.',
    });
    persist();
  }

  /* ---------------- Validation & Submission ---------------- */

  function validateCard(card) {
    const ws = card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    const errors = [];
    const caseSpec = caseIdControlSpec(card);
    for (const field of w.settings.fields) {
      const isCaseId = field.role === 'caseId';
      const required = isCaseId ? caseSpec.required : Boolean(field.required);
      if (required && !String(card.values[field.key] ?? '').trim()) {
        errors.push({ field, message: field.label + ' wajib diisi.' });
      }
    }
    if (!w.settings.baseUrl || !w.settings.formPath) {
      errors.push({ message: `Base URL n8n dan Form path ${WORKSPACE_META[ws].code} belum diatur.` });
    }
    return errors;
  }

  async function fetchWithTimeout(url, opts, timeoutMs, outerSignal) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const onOuter = () => ctrl.abort();
    if (outerSignal) {
      if (outerSignal.aborted) { clearTimeout(timer); throw abortErr(); }
      outerSignal.addEventListener('abort', onOuter, { once: true });
    }
    try {
      return await fetch(url, { ...opts, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
      if (outerSignal) outerSignal.removeEventListener('abort', onOuter);
    }
  }

  async function runQueuedCards(ws, list) {
    const w = wsState(ws);
    if (!list.length || w.submitAllRunning) return;
    w.submitAllRunning = true;
    if (ws === state.activeWorkspace) updateToolbar();
    try {
      if (w.settings.submitMode === 'parallel') {
        await Promise.all(list.map((c) => submitCard(c, ws)));
      } else {
        for (const c of list) {
          if (!w.submitAllRunning) break;
          if (!w.cards.includes(c)) continue;
          await submitCard(c, ws);
        }
      }
    } finally {
      w.submitAllRunning = false;
      if (ws === state.activeWorkspace) updateToolbar();
      flushPersist();
    }
  }

  function buildServerEnqueueJobItem(card, ws) {
    const w = wsState(ws);
    const opts = effectiveRunOptions(card);
    return {
      id: card.id,
      workspace: ws,
      mode: card.mode,
      gpuProfile: w.gpuProfile === 'gtx' ? 'gtx' : 'a30',
      templateProfile: ws,
      submitMode: w.settings.submitMode === 'parallel' ? 'parallel' : 'sequential',
      values: { ...(card.values || {}) },
      repeatOptions: ws !== 'soc' && card.mode === 'repeating' ? opts : null,
      forceManualCaseId: Boolean(card.forceManualCaseId),
      callbackUrl: effectiveCallbackUrl(ws),
      autoNumber: w.settings.autoNumber !== false,
      autoResume: w.settings.autoResume !== false,
      rewriteHost: w.settings.rewriteHost !== false,
      timeoutMin: Math.max(1, Number(w.settings.timeoutMin) || 30),
    };
  }

  async function enqueueCardsToServer(cards, ws) {
    const w = wsState(ws);
    const gpuProfile = w.gpuProfile === 'gtx' ? 'gtx' : 'a30';
    const res = await apiFetch('/api/queue/enqueue', {
      method: 'POST',
      body: JSON.stringify({
        workspace: ws,
        gpuProfile,
        templateProfile: ws,
        submitMode: w.settings.submitMode === 'parallel' ? 'parallel' : 'sequential',
        callbackUrl: effectiveCallbackUrl(ws),
        autoNumber: w.settings.autoNumber !== false,
        autoResume: w.settings.autoResume !== false,
        rewriteHost: w.settings.rewriteHost !== false,
        timeoutMin: Math.max(1, Number(w.settings.timeoutMin) || 30),
        jobs: cards.map((c) => buildServerEnqueueJobItem(c, ws)),
      }),
    });
    const sentSet = new Set(cards);
    w.cards = w.cards.filter((c) => !sentSet.has(c));
    if (!w.cards.length) {
      w.cards.push(newCard({}, ws));
    }
    await fetchServerQueue(false);
    await fetchSharedState(true);
    if (ws === state.activeWorkspace) {
      renderAllCards();
    } else {
      updateWorkspaceBadges();
    }
    flushPersist();
    return res;
  }

  async function fetchServerQueue(silent = true) {
    if (!state.serverOnline && silent) return;
    try {
      const data = await apiFetch('/api/queue?workspace=all');
      const items = Array.isArray(data?.items) ? data.items : [];
      state.queueCounts = data?.counts || { asoc: 0, soc: 0 };

      const nextKnown = new Map();
      const autoDismissedDone = [];
      const retainedDone = [];

      for (const job of items) {
        nextKnown.set(job.id, {
          status: job.status,
          entersApproval: Boolean(job.entersApproval),
          workspace: job.workspace,
          tenant: job.tenant,
          caseName: job.result?.caseName || job.irisCaseId || job.ticketNumber || 'Case',
        });
        const prev = state.knownServerJobStates.get(job.id);
        if (prev && (prev.status === 'queued' || prev.status === 'running') && job.status === 'done' && !job.entersApproval) {
          retainedDone.push(job);
        }
      }

      if (state.knownServerJobStates.size > 0) {
        for (const [prevId, prev] of state.knownServerJobStates.entries()) {
          if ((prev.status === 'queued' || prev.status === 'running') && prev.entersApproval && !nextKnown.has(prevId)) {
            autoDismissedDone.push(prev);
          }
        }
      }
      state.knownServerJobStates = nextKnown;

      state.workspaces.asoc.serverJobs = items.filter((j) => normWs(j.workspace, 'asoc') === 'asoc');
      state.workspaces.soc.serverJobs = items.filter((j) => normWs(j.workspace, 'asoc') === 'soc');
      state.workspaces.poc.serverJobs = items.filter((j) => normWs(j.workspace, 'asoc') === 'poc');

      renderServerQueueCards();
      updateStats();
      updateToolbar();

      if (autoDismissedDone.length) {
        toast({
          type: 'success',
          title: autoDismissedDone.length === 1
            ? `Case selesai & masuk Approval (${autoDismissedDone[0].tenant || 'ASOC'})`
            : `${autoDismissedDone.length} case selesai & dipindahkan ke Approval`,
          body: 'Otomatis dihapus dari daftar Antrian karena sudah masuk Approval.',
          actionLabel: 'Buka Approval',
          onAction: () => switchView('approvals'),
        });
        fetchSharedState(true);
        fetchApprovals(true, { notifyNew: true });
      }
      if (retainedDone.length) {
        const first = retainedDone[0];
        toast({
          type: 'success',
          title: `[${String(first.workspace || 'soc').toUpperCase()}] Case selesai (${first.tenant || '—'})`,
          body: first.result?.caseName || 'Laporan siap — tetap tersimpan di Antrian sesuai aturan.',
        });
        fetchSharedState(true);
      }
    } catch {}
  }

  function renderServerQueueCards() {
    const ws = state.activeWorkspace;
    const jobs = wsState(ws).serverJobs || [];
    const wrap = $('#server-queue-cards');
    const banner = $('#queue-server-banner');
    const bannerText = $('#queue-server-banner-text');
    const anyActiveGlobal = ['asoc', 'soc', 'poc'].some((w) =>
      (wsState(w).serverJobs || []).some((j) => j.status === 'queued' || j.status === 'running'),
    );
    if (banner) {
      banner.hidden = !anyActiveGlobal;
      if (bannerText) {
        const activeCount = ['asoc', 'soc', 'poc'].reduce(
          (sum, w) => sum + (wsState(w).serverJobs || []).filter((j) => j.status === 'queued' || j.status === 'running').length,
          0,
        );
        bannerText.textContent = `${activeCount} berjalan di server · aman ditutup`;
        banner.title = `${activeCount} case berjalan/antre di server — aman jika laptop atau browser ditutup.`;
      }
    }
    if (!wrap) return;
    if (!jobs.length) {
      wrap.hidden = true;
      wrap.replaceChildren();
      return;
    }

    wrap.hidden = false;
    const frag = document.createDocumentFragment();
    for (const job of jobs) {
      const cardEl = document.createElement('article');
      const cssStatus = job.status === 'cancelled' ? 'error' : (job.status || 'queued');
      cardEl.className = `card server-job-card is-${cssStatus}`;
      cardEl.dataset.serverJobId = job.id;

      const tplLabel = job.templateProfile === 'soc' ? 'Template SOC' : 'Template ASOC';
      const gpuLabel = job.gpuProfile === 'gtx' ? 'GTX' : 'A30';
      const cidText = job.result?.caseId || job.irisCaseId;
      const summaryParts = [job.tenant, job.ticketNumber ? 'Tiket ' + job.ticketNumber : null, job.result?.caseName].filter(Boolean);
      const sev = job.result?.severity;
      const md = job.result?.markdown;
      const isActive = job.status === 'queued' || job.status === 'running';
      const isReadonlyMeco = Boolean(job.readonly || job.sourceEngine === 'mecoptera' || String(job.id || '').startsWith('run_'));
      const enginePillHtml = renderEnginePill(job.sourceEngine, job.id);

      cardEl.innerHTML = `
        <div class="card-head">
          <div class="card-head-toggle" role="presentation">
            <span class="card-title">Antrian Server</span>
            ${enginePillHtml}
            <span class="chip mode-chip ${job.mode === 'repeating' ? 'mode-repeating' : 'mode-reporting'}">${esc(job.mode === 'repeating' ? 'Repeating' : 'Reporting')}</span>
            <span class="chip gpu-badge">${esc(tplLabel)} → ${esc(gpuLabel)}</span>
            <span class="card-summary">${esc(summaryParts.join(' · ') || job.id)}</span>
          </div>
          <div class="card-head-right">
            ${cidText ? `<span class="chip case-chip">${esc(formatCaseIdBadge(cidText))}</span>` : ''}
            ${sev ? `<span class="chip sev-chip sev-${esc(sev)}">${esc(sev)}</span>` : ''}
            <span class="chip status-chip status-${esc(cssStatus)}">${esc(SERVER_JOB_STATUS_LABEL[job.status] || job.status)}</span>
            ${isReadonlyMeco ? '' : (isActive
              ? '<button class="btn danger btn-xs act-srv-cancel" type="button" title="Batalkan proses server">Batalkan</button>'
              : `<button class="btn ghost btn-xs act-srv-retry" type="button" title="Kirim ulang ke antrean server">Ulangi</button>`)}
            ${isReadonlyMeco ? '' : `<button class="chip-del act-srv-del" type="button" title="Hapus dari antrean server">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
              </svg>
              <span class="sr-only">Hapus</span>
            </button>`}
          </div>
        </div>
        ${(job.errorInfo?.message || md || job.waitingUrl) ? `
          <div class="card-body">
            ${job.errorInfo?.message ? `
              <div class="error-box">
                <strong>${esc(job.errorInfo.message)}</strong>
                ${job.errorInfo.hint ? `<div>${esc(job.errorInfo.hint)}</div>` : ''}
                ${job.errorInfo.detail ? `<pre class="md-pre">${esc(job.errorInfo.detail)}</pre>` : ''}
              </div>
            ` : ''}
            ${md ? `
              <div class="result-box">
                <div class="result-head">
                  <div class="result-meta">${esc(job.result?.caseName || 'Laporan siap')}</div>
                  <div class="result-actions">
                    <button class="btn ghost btn-xs act-srv-copy-md" type="button">Salin Markdown</button>
                  </div>
                </div>
                ${buildMarkdownViewerHtml(md)}
              </div>
            ` : ''}
          </div>
        ` : ''}
      `;

      wireMarkdownViewers(cardEl);
      $('.act-srv-copy-md', cardEl)?.addEventListener('click', () => copyText(md, 'Markdown'));
      $('.act-srv-cancel', cardEl)?.addEventListener('click', async () => {
        try {
          await apiFetch('/api/queue/' + encodeURIComponent(job.id) + '/cancel', { method: 'POST', body: '{}' });
          toast({ type: 'info', title: 'Job server dibatalkan' });
          await fetchServerQueue(false);
        } catch (err) {
          toast({ type: 'error', title: 'Gagal membatalkan job', body: err.message });
        }
      });
      $('.act-srv-retry', cardEl)?.addEventListener('click', async () => {
        try {
          await apiFetch('/api/queue/' + encodeURIComponent(job.id) + '/retry', { method: 'POST', body: '{}' });
          toast({ type: 'info', title: 'Job dimasukkan kembali ke antrean server' });
          await fetchServerQueue(false);
        } catch (err) {
          toast({ type: 'error', title: 'Gagal mengulang job', body: err.message });
        }
      });
      $('.act-srv-del', cardEl)?.addEventListener('click', async () => {
        try {
          await apiFetch('/api/queue/' + encodeURIComponent(job.id), { method: 'DELETE' });
          await fetchServerQueue(false);
        } catch (err) {
          toast({ type: 'error', title: 'Gagal menghapus job', body: err.message });
        }
      });

      frag.appendChild(cardEl);
    }
    wrap.replaceChildren(frag);
  }

  async function submitAll() {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    if (w.submitAllRunning) return;
    const list = w.cards.filter((c) => c.status === 'idle' || c.status === 'error' || c.status === 'queued');
    if (!list.length) return;

    if (state.serverOnline) {
      for (const card of list) {
        const errors = validateCard(card);
        if (errors.length) {
          card.collapsed = false;
          syncCardTextareas(card);
          refreshCard(card);
          toast({ type: 'error', title: `[${WORKSPACE_META[ws].code}] ${cardLabel(card)} belum lengkap`, body: errors[0].message });
          return;
        }
      }
      try {
        await enqueueCardsToServer(list, ws);
        toast({
          type: 'success',
          title: `${list.length} case masuk Antrian Server (${WORKSPACE_META[ws].code})`,
          body: `Diproses ke ${w.gpuProfile === 'gtx' ? 'GTX' : 'A30'} — aman jika browser atau laptop ditutup.`,
        });
      } catch (err) {
        toast({ type: 'error', title: 'Gagal mengirim ke antrean server', body: err.message });
      }
      return;
    }

    for (const c of list) {
      c.status = 'queued';
      c.errorMsg = c.errorHint = c.errorDetail = null;
      refreshCard(c);
    }
    updateStats();
    updateWorkspaceBadges();
    flushPersist();
    await runQueuedCards(ws, list);
  }

  async function resumeQueuedBatch(ws, runningPromises = []) {
    const w = wsState(ws);
    const queued = w.cards.filter((c) => c.status === 'queued' && !c.busy);
    if (!queued.length) return;
    toast({
      type: 'info',
      title: `Melanjutkan antrean (${WORKSPACE_META[ws].code})`,
      body: `${queued.length} case yang tertunda sedang dilanjutkan otomatis.`,
    });
    if (w.settings.submitMode !== 'parallel' && runningPromises.length) {
      await Promise.allSettled(runningPromises);
    }
    await runQueuedCards(ws, queued);
  }

  async function cancelAll() {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    w.submitAllRunning = false;
    for (const c of w.cards) {
      if (c.busy && c.abort) c.abort.abort();
      else if (c.status === 'queued') {
        c.status = 'idle';
        refreshCard(c);
      }
    }
    if (state.serverOnline) {
      const activeServerJobs = (w.serverJobs || []).filter((j) => j.status === 'queued' || j.status === 'running');
      for (const j of activeServerJobs) {
        await apiFetch('/api/queue/' + encodeURIComponent(j.id) + '/cancel', { method: 'POST', body: '{}' }).catch(() => {});
      }
      await fetchServerQueue(true);
    }
    updateStats();
    updateToolbar();
    updateWorkspaceBadges();
    flushPersist();
  }

  async function submitCard(card, explicitWs) {
    const ws = explicitWs || card.workspace || state.activeWorkspace;
    const w = wsState(ws);
    if (card.busy || !w.cards.includes(card)) return;

    const errors = validateCard(card);
    if (errors.length) {
      card.collapsed = false;
      if (ws === state.activeWorkspace) {
        syncCardTextareas(card);
        refreshCard(card);
        const r = refs.get(card.id);
        if (r) {
          let focused = false;
          for (const err of errors) {
            if (!err.field) continue;
            const inp = r.inputs[err.field.key];
            const msg = r.msgs[err.field.key];
            if (inp) {
              inp.setAttribute('aria-invalid', 'true');
              if (!focused) {
                inp.focus();
                focused = true;
              }
            }
            if (msg) {
              msg.textContent = err.message;
              msg.className = 'field-msg err';
            }
          }
        }
      }
      toast({ type: 'error', title: `[${WORKSPACE_META[ws].code}] ${cardLabel(card)} belum lengkap`, body: errors[0].message });
      return;
    }

    if (state.serverOnline && !explicitWs) {
      try {
        await enqueueCardsToServer([card], ws);
        toast({
          type: 'success',
          title: `Case masuk Antrian Server (${WORKSPACE_META[ws].code})`,
          body: `Rute ${ws.toUpperCase()} → ${w.gpuProfile === 'gtx' ? 'GTX' : 'A30'} · proses lanjut walau laptop ditutup.`,
        });
      } catch (err) {
        toast({ type: 'error', title: 'Gagal mengirim ke antrean server', body: err.message });
      }
      return;
    }

    const opts = effectiveRunOptions(card);
    const tenant = readVal(card, 'tenant', ws);
    const tk = roleKey('ticket', ws);
    const ck = roleKey('caseId', ws);

    // Atomic server ticket/caseId reservation
    if (card.mode === 'reporting' && state.serverOnline && (
      (tenant && tk && (card.ticketAuto || !readVal(card, 'ticket', ws))) ||
      (ws === 'soc' && ck && card.caseIdAuto)
    )) {
      try {
        const resv = await apiFetch('/api/counters/reserve', {
          method: 'POST',
          body: JSON.stringify({
            workspace: ws,
            tenant,
            reserveTicket: Boolean(tenant && tk && (card.ticketAuto || !readVal(card, 'ticket', ws))),
            reserveCaseId: Boolean(ws === 'soc' && ck && card.caseIdAuto),
          }),
        });
        if (tk && resv?.ticketNumber) {
          const localCur = readVal(card, 'ticket', ws);
          const resvNum = N.lastNumber ? N.lastNumber(resv.ticketNumber)?.value : null;
          const localNum = N.lastNumber ? N.lastNumber(localCur)?.value : null;
          if (localNum == null || (resvNum != null && resvNum >= localNum)) {
            card.values[tk] = resv.ticketNumber;
            card.ticketAuto = false;
            if (ws === state.activeWorkspace) syncCardInput(card, tk);
          } else if (localCur) {
            card.ticketAuto = false;
          }
        }
        if (ws === 'soc' && ck && resv?.irisCaseId) {
          const localCid = readVal(card, 'caseId', ws);
          const resvCidNum = N.lastNumber ? N.lastNumber(resv.irisCaseId)?.value : null;
          const localCidNum = N.lastNumber ? N.lastNumber(localCid)?.value : null;
          if (localCidNum == null || (resvCidNum != null && resvCidNum >= localCidNum)) {
            card.values[ck] = resv.irisCaseId;
            card.caseIdAuto = false;
            if (ws === state.activeWorkspace) syncCardInput(card, ck);
          } else {
            card.caseIdAuto = false;
          }
        }
        if (resv?.counters) {
          w.counters = resv.counters;
          if (ws === state.activeWorkspace) renderSharedBar();
        }
      } catch {}
    }

    const ticketNumber = readVal(card, 'ticket', ws);
    const manualCid = caseIdControlSpec(card).showInput ? readVal(card, 'caseId', ws) : '';
    const rawAlertText = readVal(card, 'alert', ws);
    const nowMs = Date.now();
    card.rawLogSavedAt = nowMs;
    card.rawLogExpiresAt = nowMs + RAW_LOG_TTL_MS;
    card.localLogPurged = false;
    card.hasServerLog = false;

    card.historyId = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    if (state.serverOnline) {
      try {
        const created = await apiFetch('/api/history', {
          method: 'POST',
          body: JSON.stringify({
            id: card.historyId,
            workspace: ws,
            mode: card.mode,
            repeatOptions: ws !== 'soc' && card.mode === 'repeating' ? opts : null,
            tenant: tenant || null,
            ticketNumber: ticketNumber || null,
            irisCaseId: manualCid || null,
            status: 'running',
            rawLog: rawAlertText || null,
          }),
        });
        card.hasServerLog = Boolean(created?.record?.hasRawLog ?? rawAlertText);
        if (created?.counters) {
          w.counters = created.counters;
          if (ws === state.activeWorkspace) renderSharedBar();
        }
      } catch {}
    }

    card.busy = true;
    card.status = 'running';
    card.nsStatus = 'mengirim ke n8n';
    card.errorMsg = card.errorHint = card.errorDetail = null;
    card.result = null;
    card.waitingUrl = card.execId = null;
    card.irisCaseId = manualCid || null;
    card.resumed = false;
    card.startedAt = Date.now();
    card.elapsedMs = null;

    if (w.settings.autoCollapse) {
      card.collapsed = true;
      const r = refs.get(card.id);
      if (r) {
        for (const f of w.settings.fields) {
          if (f.type === 'textarea' && r.inputs[f.key]) r.inputs[f.key].value = '';
        }
      }
    }
    if (ws === state.activeWorkspace) {
      refreshCard(card);
      updateStats();
      updateToolbar();
    }
    updateWorkspaceBadges();
    flushPersist();

    const ctrl = new AbortController();
    card.abort = ctrl;

    try {
      const formUrl = joinUrl(w.settings.baseUrl, '/form/' + encodeURIComponent(w.settings.formPath));
      const fd = new FormData();
      for (const field of w.settings.fields) {
        if (ws !== 'soc' && field.role === 'caseId' && !caseIdControlSpec(card).showInput) {
          fd.append(field.key, '');
        } else {
          fd.append(field.key, card.values[field.key] ?? '');
        }
      }
      // Hanya ASOC & POC (Alpha Reporter v2) yang menerima field-4..field-6; SOC (Charlie Reporter) murni 4-field!
      if (ws !== 'soc') {
        fd.append('field-4', card.mode);
        fd.append('field-5', JSON.stringify(opts));
        fd.append('field-6', JSON.stringify({
          jobId: card.historyId,
          workspace: ws,
          callbackUrl: effectiveCallbackUrl(ws),
          createdBy: state.currentUser ? (state.currentUser.displayName || state.currentUser.username) : null,
          createdByUsername: state.currentUser?.username || null,
          createdByUserId: state.currentUser?.id || null,
        }));
      }

      const res = await fetchWithTimeout(formUrl, { method: 'POST', body: fd }, 180000, ctrl.signal);
      const text = await res.text();
      if (!res.ok) {
        throw {
          message: 'n8n membalas HTTP ' + res.status,
          hint: `Cek Base URL n8n & Form path (${w.settings.formPath}) di Pengaturan ${WORKSPACE_META[ws].code}.`,
          detail: (X.stripTags ? X.stripTags(text) : text).slice(0, 800),
        };
      }

      const json = safeJson(text);
      if (json && json.formWaitingUrl) {
        card.waitingUrl = X.resolveResultUrl(json.formWaitingUrl, w.settings.baseUrl, w.settings.rewriteHost);
        card.execId = X.execIdFromWaitingUrl(card.waitingUrl);
        card.nsStatus = 'workflow berjalan';
        if (state.serverOnline && card.historyId) {
          apiFetch('/api/history/' + encodeURIComponent(card.historyId), {
            method: 'PATCH',
            body: JSON.stringify({
              workspace: ws,
              status: 'running',
              waitingUrl: card.waitingUrl,
              execId: card.execId,
            }),
          }).catch(() => {});
        }
        if (ws === state.activeWorkspace) refreshCard(card);
        flushPersist();
        const parsed = await pollForResult(card, ctrl.signal, opts, ws);
        await finishCardDone(card, parsed, ws);
      } else {
        const parsed = X.parse ? X.parse(text) : { found: false };
        if (parsed.found) {
          await finishCardDone(card, parsed, ws);
        } else if (ws !== 'soc' && json && (json.status === 200 || json.status === '200')) {
          const cbResult = await pollServerCallbackOnly(card, ctrl.signal, opts, ws);
          await finishCardDone(card, cbResult, ws);
        } else if (X.looksLikeError && X.looksLikeError(text)) {
          throw {
            message: 'Workflow gagal di n8n',
            hint: 'Periksa log eksekusi n8n.',
            detail: (parsed.pageText || text).slice(0, 800),
          };
        } else {
          throw {
            message: 'Respons n8n tidak dikenali',
            hint: `Pastikan workflow ${WORKSPACE_META[ws].subtitle} aktif di n8n.`,
            detail: (parsed.pageText || text).slice(0, 800),
          };
        }
      }
    } catch (e) {
      await failCard(card, e, ws);
    } finally {
      card.busy = false;
      card.abort = null;
      if (ws === state.activeWorkspace) {
        refreshCard(card);
        updateStats();
        updateToolbar();
      }
      updateWorkspaceBadges();
      persist();
      fetchSharedState(true);
    }
  }

  async function checkHistoryCallback(card, opts) {
    if (!state.serverOnline || !card.historyId) return null;
    try {
      const data = await apiFetch('/api/history/' + encodeURIComponent(card.historyId));
      const rec = data?.record;
      if (!rec) return null;
      if (rec.irisCaseId && rec.irisCaseId !== card.irisCaseId) {
        card.irisCaseId = rec.irisCaseId;
        if ((card.workspace || state.activeWorkspace) === state.activeWorkspace) refreshCard(card);
        fetchSharedState(true);
      }
      if (rec.waitingUrl && !card.waitingUrl) card.waitingUrl = rec.waitingUrl;
      if (rec.execId && !card.execId) card.execId = rec.execId;
      if (rec.hasRawLog != null) card.hasServerLog = Boolean(rec.hasRawLog);
      if (rec.status === 'done' && (rec.markdown || rec.caseName || rec.irisCaseId)) {
        return {
          found: true,
          caseId: rec.irisCaseId || card.irisCaseId,
          caseName: rec.caseName,
          severity: rec.severity,
          classification: rec.classification,
          markdown: rec.markdown,
          awaitingApproval: rec.approvalStatus ? rec.approvalStatus === 'pending' : Boolean(opts.requireApproval),
          fromCallback: true,
        };
      }
    } catch {}
    return null;
  }

  async function pollServerCallbackOnly(card, signal, opts, ws) {
    const w = wsState(ws);
    const started = card.startedAt || Date.now();
    const budget = Math.max(1, Number(w.settings.timeoutMin) || 30) * 60000;
    let interval = 1500;
    for (;;) {
      if (signal?.aborted) throw abortErr();
      const cb = await checkHistoryCallback(card, opts);
      if (cb) return cb;
      if (Date.now() - started > budget) {
        return { found: false, noOutput: true, caseId: card.irisCaseId, caseName: null, severity: null, markdown: null };
      }
      await sleep(interval, signal);
      interval = Math.min(Math.round(interval * 1.2), 5000);
    }
  }

  async function pollForResult(card, signal, opts, ws) {
    const w = wsState(ws);
    const started = card.startedAt || Date.now();
    const budget = Math.max(1, Number(w.settings.timeoutMin) || 30) * 60000;
    const statusUrl = (() => {
      try {
        const u = new URL(card.waitingUrl);
        u.pathname = u.pathname.replace(/\/+$/, '') + '/n8n-execution-status';
        return u.toString();
      } catch {
        return null;
      }
    })();

    let interval = 1200;
    for (;;) {
      if (signal?.aborted) throw abortErr();
      if (Date.now() - started > budget) {
        throw {
          message: 'Melebihi batas tunggu ' + w.settings.timeoutMin + ' menit',
          hint: 'Workflow mungkin masih memproses LLM atau menunggu approval. Klik "Periksa Hasil Lagi".',
        };
      }

      if (ws !== 'soc') {
        const cbResult = await checkHistoryCallback(card, opts);
        if (cbResult) return cbResult;
      }

      if (statusUrl) {
        try {
          const stRes = await fetchWithTimeout(statusUrl, { method: 'GET' }, 15000, signal);
          if (stRes.ok) {
            const stText = (await stRes.text()).trim().replace(/^"|"$/g, '').toLowerCase();
            if (stText && stText !== card.nsStatus) {
              card.nsStatus = stText;
              if (ws === state.activeWorkspace) refreshCard(card);
            }
            if (stText === 'form-waiting' || stText === 'success') {
              const htmlRes = await fetchWithTimeout(card.waitingUrl, { method: 'GET' }, 20000, signal);
              const html = await htmlRes.text();
              const parsed = X.parse ? X.parse(html) : { found: false };
              if (parsed.found) {
                if (w.settings.autoResume && !card.resumed) {
                  card.resumed = true;
                  fetchWithTimeout(card.waitingUrl, { method: 'POST' }, 15000, null).catch(() => {});
                }
                return parsed;
              }
              if (stText === 'success') {
                if (ws !== 'soc') {
                  const finalCb = await checkHistoryCallback(card, opts);
                  if (finalCb) return finalCb;
                }
                return { found: false, noOutput: true, caseId: card.irisCaseId, caseName: null, severity: null, markdown: null };
              }
            } else if (['error', 'crashed', 'canceled', 'null'].includes(stText)) {
              throw {
                message: 'Workflow ' + stText + ' di n8n',
                hint: 'Periksa node yang error pada eksekusi #' + (card.execId || '?') + ' di n8n.',
              };
            }
          }
        } catch (e) {
          if (e?.name === 'AbortError' || e?.message?.startsWith('Workflow ')) throw e;
        }
      }

      await sleep(interval, signal);
      interval = Math.min(Math.round(interval * 1.2), 5000);
    }
  }

  async function finishCardDone(card, parsed, ws = card.workspace || state.activeWorkspace) {
    const w = wsState(ws);
    if (!w.cards.includes(card)) return;
    card.status = 'done';
    card.result = parsed;
    if (parsed?.caseId) card.irisCaseId = parsed.caseId;
    card.elapsedMs = Date.now() - (card.startedAt || Date.now());
    card.errorMsg = card.errorHint = card.errorDetail = null;

    if (state.serverOnline && card.historyId && !parsed?.fromCallback) {
      try {
        await apiFetch('/api/history/' + encodeURIComponent(card.historyId), {
          method: 'PATCH',
          body: JSON.stringify({
            workspace: ws,
            status: 'done',
            irisCaseId: card.irisCaseId || readVal(card, 'caseId', ws) || null,
            caseName: parsed?.caseName || null,
            severity: parsed?.severity || null,
            classification: parsed?.classification || null,
            markdown: parsed?.markdown || null,
            execId: card.execId || null,
          }),
        });
      } catch {}
    }

    if (ws === state.activeWorkspace) refreshCard(card);
    toast({
      type: 'success',
      title: `[${WORKSPACE_META[ws].code}] ${cardLabel(card)} selesai` + (parsed?.severity ? ' · ' + parsed.severity : ''),
      body: parsed?.caseName || 'Laporan siap',
    });
    if (w.settings.desktopNotify && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification(`Diptera ${WORKSPACE_META[ws].code} · ${cardLabel(card)} selesai`, { body: parsed?.caseName || 'Laporan siap' }); } catch {}
    }
    fetchSharedState(true);
    flushPersist();
  }

  async function failCard(card, e, ws = card.workspace || state.activeWorkspace) {
    const w = wsState(ws);
    if (!w.cards.includes(card)) return;
    const isAbort = e && e.name === 'AbortError';
    card.status = 'error';
    card.errorMsg = isAbort ? 'Dibatalkan' : (e?.message || 'Tidak bisa menghubungi n8n');
    card.errorHint = isAbort
      ? 'Klik "Periksa Hasil Lagi" jika workflow di n8n masih berjalan.'
      : (e?.hint || 'Pastikan n8n berjalan dan Base URL benar.');
    card.errorDetail = e?.detail || null;
    card.elapsedMs = Date.now() - (card.startedAt || Date.now());

    if (state.serverOnline && card.historyId && !isAbort) {
      apiFetch('/api/history/' + encodeURIComponent(card.historyId), {
        method: 'PATCH',
        body: JSON.stringify({ workspace: ws, status: 'error', errorMsg: card.errorMsg }),
      }).catch(() => {});
    }

    if (ws === state.activeWorkspace) refreshCard(card);
    toast({ type: 'error', title: `[${WORKSPACE_META[ws].code}] ${cardLabel(card)} gagal`, body: card.errorMsg });
    flushPersist();
  }

  async function recheckCard(card) {
    const ws = card.workspace || state.activeWorkspace;
    if (card.busy || (!card.waitingUrl && !card.historyId)) return;
    card.busy = true;
    card.status = 'running';
    card.errorMsg = card.errorDetail = card.errorHint = null;
    if (ws === state.activeWorkspace) {
      refreshCard(card);
      updateStats();
    }
    updateWorkspaceBadges();
    const ctrl = new AbortController();
    card.abort = ctrl;
    try {
      const opts = effectiveRunOptions(card);
      const parsed = card.waitingUrl
        ? await pollForResult(card, ctrl.signal, opts, ws)
        : await pollServerCallbackOnly(card, ctrl.signal, opts, ws);
      await finishCardDone(card, parsed, ws);
    } catch (e) {
      await failCard(card, e, ws);
    } finally {
      card.busy = false;
      card.abort = null;
      if (ws === state.activeWorkspace) {
        refreshCard(card);
        updateStats();
        updateToolbar();
      }
      updateWorkspaceBadges();
      persist();
    }
  }

  /* ---------------- Shared History View ---------------- */

  function syncHistoryWorkspaceTabs() {
    for (const ws of ALL_WORKSPACES) {
      const btn = $('#hist-ws-' + ws);
      if (!btn) continue;
      const active = state.historyWorkspace === ws;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    const modeFilter = $('#hist-filter-mode');
    if (modeFilter) {
      modeFilter.hidden = state.historyWorkspace === 'soc';
      if (state.historyWorkspace === 'soc') modeFilter.value = '';
    }
    populateHistoryTenantFilter();
  }

  function populateHistoryTenantFilter() {
    const sel = $('#hist-filter-tenant');
    if (!sel) return;
    const ws = state.view === 'history' ? state.historyWorkspace : state.activeWorkspace;
    const w = wsState(ws);
    const prev = sel.value;
    const tenants = Array.from(new Set([
      ...(w.counters.tenants || []),
      ...(w.settings.fields.find((f) => f.role === 'tenant')?.options || []),
    ]));
    sel.innerHTML = '<option value="">Semua Tenant</option>' +
      tenants.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    sel.value = tenants.includes(prev) ? prev : '';
  }

  function renderHistoryTable() {
    const tbody = $('#history-tbody');
    const emptyEl = $('#history-empty');
    const wrap = $('.history-table-wrap');
    if (!tbody) return;

    const ws = state.historyWorkspace;
    if (!state.history.length) {
      tbody.innerHTML = '';
      wrap.hidden = true;
      emptyEl.hidden = false;
      return;
    }

    wrap.hidden = false;
    emptyEl.hidden = true;
    tbody.innerHTML = '';

    for (const item of state.history) {
      const tr = document.createElement('tr');
      const itemWs = normWs(item.workspace, 'asoc');
      const cidHref = irisCaseLink(item.irisCaseId, itemWs);
      const cidHtml = item.irisCaseId
        ? (cidHref
          ? `<a class="iris-link" href="${esc(cidHref)}" target="_blank" rel="noopener">${esc(formatCaseIdBadge(item.irisCaseId))}</a>`
          : `<span class="mono">${esc(formatCaseIdBadge(item.irisCaseId))}</span>`)
        : '<span class="field-hint">—</span>';

      const apprLabels = { pending: 'Approval', approved: 'Approved', denied: 'Denied', revised: 'Diperbaiki', expired: 'Expired', deleted: 'Case Dihapus', cancelled: 'Dibatalkan' };
      const apprBadge = item.approvalStatus
        ? ` <span class="chip appr-${esc(item.approvalStatus)}">${esc(apprLabels[item.approvalStatus] || item.approvalStatus)}</span>`
        : '';

      const creatorName = item.createdByName || item.createdByUsername || '';
      const reviewerName = item.reviewedByName || item.reviewedByUsername || '';
      const actorsHtml = (creatorName || reviewerName)
        ? `<div class="hist-actors">
            ${creatorName ? `<div class="actor-line" title="Dibuat oleh ${esc(creatorName)}"><span class="actor-tag">Buat</span><span class="actor-name">${esc(creatorName)}</span></div>` : ''}
            ${reviewerName ? `<div class="actor-line" title="Direview oleh ${esc(reviewerName)}${item.reviewedAt ? ' · ' + fmtWib(item.reviewedAt) : ''}"><span class="actor-tag">Review</span><span class="actor-name">${esc(reviewerName)}</span></div>` : ''}
          </div>`
        : '<span class="field-hint">—</span>';

      const histHasLog = Boolean(item.hasRawLog) && (!item.rawLogExpiresAt || Date.parse(item.rawLogExpiresAt) > Date.now());

      const itemDurationText = item.durationMs != null
        ? fmtDurationCompact(item.durationMs)
        : (item.startedAt && item.finishedAt ? fmtDurationCompact(Date.parse(item.finishedAt) - Date.parse(item.startedAt)) : null);
      const durationSubHtml = itemDurationText
        ? `<span class="hist-duration" title="Lama pembuatan case: ${esc(itemDurationText)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>${esc(itemDurationText)}</span>`
        : '';

      tr.innerHTML = `
        <td class="hist-time-cell">
          <span class="hist-time-main mono">${esc(fmtWib(item.createdAt))}</span>
          ${durationSubHtml}
        </td>
        <td><span class="chip mode-${esc(item.mode)}">${itemWs === 'soc' ? 'SOC' : (item.mode === 'repeating' ? 'Repeating' : 'Reporting')}</span></td>
        <td>${esc(item.tenant || '—')}</td>
        <td class="mono">${esc(item.ticketNumber || '—')}</td>
        <td>${cidHtml}</td>
        <td class="hist-case-cell">
          <span class="hist-case-title" title="${esc(item.caseName || '')}">${esc(item.caseName || '(Menunggu hasil AI)')}</span>
          <span class="hist-case-sub">
            ${renderEnginePill(item.sourceEngine, item.id)}
            ${item.severity ? `<span class="chip sev-${esc(item.severity)}">${esc(item.severity)}</span>` : ''}
            ${item.classification ? `<span class="field-hint">${esc(item.classification)}</span>` : ''}
          </span>
        </td>
        <td><span class="chip status-${esc(item.status)}">${esc(STATUS_LABEL[item.status] || item.status)}</span>${apprBadge}</td>
        <td>${actorsHtml}</td>
        <td>
          <div class="hist-actions">
            ${item.markdown ? `<button class="btn ghost btn-xs act-toggle-md" type="button">${state.expandedHistoryId === item.id ? 'Tutup MD' : 'Lihat MD'}</button>` : ''}
            ${item.markdown ? '<button class="btn ghost btn-xs act-copy-md" type="button">Salin MD</button>' : ''}
            ${histHasLog ? '<button class="btn ghost btn-xs act-copy-log" type="button" title="Salin raw alert log ke clipboard (tersedia 24 jam)">Salin Log</button>' : ''}
            <button class="btn ghost btn-xs act-repeat" type="button">${ws !== 'soc' ? 'Ulangi' : 'Duplikat'}</button>
          </div>
        </td>
      `;

      const toggleBtn = $('.act-toggle-md', tr);
      if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
          state.expandedHistoryId = state.expandedHistoryId === item.id ? null : item.id;
          renderHistoryTable();
        });
      }
      const copyBtn = $('.act-copy-md', tr);
      if (copyBtn) copyBtn.addEventListener('click', () => copyText(item.markdown, 'Markdown'));
      const copyLogBtn = $('.act-copy-log', tr);
      if (copyLogBtn) {
        copyLogBtn.addEventListener('click', async () => {
          copyLogBtn.disabled = true;
          const prevLabel = copyLogBtn.textContent;
          copyLogBtn.textContent = 'Menyalin…';
          try {
            const res = await apiFetch('/api/history/' + encodeURIComponent(item.id) + '/log');
            await copyText(res?.rawLog || '', 'Log', { hidePreview: true });
          } catch (err) {
            if (err?.status === 410 || err?.status === 404) {
              item.hasRawLog = false;
              item.rawLogExpiresAt = null;
              renderHistoryTable();
              toast({ type: 'warn', title: 'Log sudah kedaluwarsa (>24 jam)', body: 'Raw log telah otomatis dihapus.' });
            } else {
              toast({ type: 'error', title: 'Gagal mengambil log', body: err?.message || 'Coba lagi sebentar.' });
            }
          } finally {
            copyLogBtn.disabled = false;
            copyLogBtn.textContent = prevLabel;
          }
        });
      }
      const repeatBtn = $('.act-repeat', tr);
      if (repeatBtn) {
        repeatBtn.addEventListener('click', () => createRepeatFromMeta({
          workspace: itemWs,
          tenant: item.tenant,
          ticketNumber: item.ticketNumber,
          irisCaseId: item.irisCaseId,
        }));
      }
      tbody.appendChild(tr);

      if (state.expandedHistoryId === item.id && item.markdown) {
        const mdTr = document.createElement('tr');
        mdTr.className = 'hist-md-row';
        mdTr.innerHTML = `<td colspan="9">${buildMarkdownViewerHtml(item.markdown)}</td>`;
        wireMarkdownViewers(mdTr);
        tbody.appendChild(mdTr);
      }
    }
  }

  /* ---------------- Approval Center View ---------------- */

  const APPROVAL_STATUS_LABEL = {
    pending: 'Menunggu',
    approved: 'Disetujui',
    denied: 'Ditolak',
    revised: 'Diperbaiki',
    expired: 'Kedaluwarsa',
    deleted: 'Case Dihapus',
    cancelled: 'Dibatalkan',
  };

  function safeExternalHref(rawUrl) {
    if (!rawUrl) return null;
    try {
      const u = new URL(String(rawUrl));
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
    } catch {
      return null;
    }
  }

  function findApprovalCardEl(id) {
    const cards = document.querySelectorAll('#approvals-list .approval-card');
    for (const el of cards) {
      if (el.dataset.apprId === id) return el;
    }
    return null;
  }

  function isApprovalCreatedBySelf(item) {
    if (!item) return false;
    const itemUser = String(item.createdByUsername || '').trim().toLowerCase();
    const itemName = String(item.createdByName || '').trim().toLowerCase();
    if (state.currentUser) {
      if (state.currentUser.id && item.createdByUserId && String(item.createdByUserId) === String(state.currentUser.id)) {
        return true;
      }
      const u = String(state.currentUser.username || '').trim().toLowerCase();
      const d = String(state.currentUser.displayName || '').trim().toLowerCase();
      if (u && (itemUser === u || itemName === u)) return true;
      if (d && itemName === d) return true;
      return false;
    }
    const manual = String(state.analystName || '').trim().toLowerCase();
    if (!manual) return false;
    return itemUser === manual || itemName === manual;
  }

  function renderApprovalCreatorOptions() {
    const sel = $('#appr-filter-creator');
    const othersBtn = $('#btn-appr-others-only');
    const hasSelf = Boolean(state.currentUser || String(state.analystName || '').trim());

    if (othersBtn) {
      othersBtn.hidden = !hasSelf;
      const othersActive = state.approvalCreatorFilter === 'others';
      othersBtn.classList.toggle('is-active', othersActive);
      othersBtn.setAttribute('aria-pressed', String(othersActive));
      othersBtn.textContent = othersActive ? 'Hanya Analis Lain ✓' : 'Hanya Analis Lain';
    }

    if (!sel) return;
    const curVal = state.approvalCreatorFilter || '';
    const frag = document.createDocumentFragment();

    const optAll = document.createElement('option');
    optAll.value = '';
    optAll.textContent = 'Semua Pembuat';
    frag.appendChild(optAll);

    if (hasSelf) {
      const optOthers = document.createElement('option');
      optOthers.value = 'others';
      optOthers.textContent = 'Bukan Saya (Analis Lain)';
      frag.appendChild(optOthers);

      const optMe = document.createElement('option');
      optMe.value = 'me';
      optMe.textContent = 'Dibuat oleh Saya';
      frag.appendChild(optMe);
    }

    const creators = Array.isArray(state.approvalCreators) ? state.approvalCreators : [];
    if (creators.length) {
      const grp = document.createElement('optgroup');
      grp.label = 'Per Pembuat';
      for (const c of creators) {
        const opt = document.createElement('option');
        opt.value = c.key;
        const countSuffix = c.pendingCount > 0 ? `${c.pendingCount} menunggu` : `${c.totalCount}`;
        opt.textContent = `${c.name} (${countSuffix})`;
        grp.appendChild(opt);
      }
      frag.appendChild(grp);
    }

    if (state.approvalHasUnknownCreator) {
      const optUnk = document.createElement('option');
      optUnk.value = 'unknown';
      optUnk.textContent = 'Tanpa Info Pembuat';
      frag.appendChild(optUnk);
    }

    sel.replaceChildren(frag);
    if (curVal && !Array.from(sel.options).some((o) => o.value === curVal)) {
      const fallbackOpt = document.createElement('option');
      fallbackOpt.value = curVal;
      fallbackOpt.textContent = curVal === 'others'
        ? 'Bukan Saya (Analis Lain)'
        : (curVal === 'me' ? 'Dibuat oleh Saya' : curVal);
      sel.appendChild(fallbackOpt);
    }
    sel.value = curVal;
  }

  function creatorInitials(name) {
    const parts = String(name || '').trim().split(/[\s._-]+/).filter(Boolean);
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function creatorToneIndex(name) {
    const s = String(name || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
    return h % 6;
  }

  const SORT_LABELS = {
    newest: 'Waktu: Terbaru → Terlama',
    oldest: 'Waktu: Terlama → Terbaru',
    case_desc: 'IRIS ID: Besar → Kecil',
    case_asc: 'IRIS ID: Kecil → Besar',
    sev_desc: 'Severity: Tertinggi → Terendah',
    sev_asc: 'Severity: Terendah → Tertinggi',
  };

  function renderApprovalFilterPills() {
    const wrap = $('#appr-active-pills');
    const badge = $('#appr-filter-badge');
    const pills = [];
    if (state.approvalWorkspaceFilter && state.approvalWorkspaceFilter !== 'all') {
      pills.push({ key: 'ws', label: 'Workspace: ' + state.approvalWorkspaceFilter.toUpperCase() });
    }
    if (state.approvalSeverityFilter) {
      pills.push({ key: 'sev', label: 'Severity: ' + state.approvalSeverityFilter });
    }
    if (state.approvalClassificationFilter) {
      pills.push({
        key: 'class',
        label: 'Klasifikasi: ' + (state.approvalClassificationFilter === 'fp' ? 'False Positive' : 'True Positive'),
      });
    }
    if (state.approvalCreatorFilter) {
      let cLabel = state.approvalCreatorFilter;
      if (cLabel === 'others') cLabel = 'Analis Lain';
      else if (cLabel === 'me') cLabel = 'Dibuat Saya';
      else if (cLabel === 'unknown') cLabel = 'Tanpa Pembuat';
      else {
        const found = (state.approvalCreators || []).find((c) => c.key === cLabel);
        if (found) cLabel = found.name;
      }
      pills.push({ key: 'creator', label: 'Pembuat: ' + cLabel });
    }
    if (badge) {
      badge.hidden = pills.length === 0;
      badge.textContent = String(pills.length);
    }
    if (!wrap) return;
    if (!pills.length) {
      wrap.hidden = true;
      wrap.replaceChildren();
      return;
    }
    wrap.hidden = false;
    wrap.innerHTML = pills
      .map((p) => `<button type="button" class="appr-active-pill" data-clear-filter="${esc(p.key)}" title="Klik untuk hapus filter ini">${esc(p.label)} <span aria-hidden="true">×</span></button>`)
      .join('');
    wrap.querySelectorAll('.appr-active-pill[data-clear-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.clearFilter;
        if (k === 'ws') state.approvalWorkspaceFilter = 'all';
        else if (k === 'sev') state.approvalSeverityFilter = '';
        else if (k === 'class') state.approvalClassificationFilter = '';
        else if (k === 'creator') state.approvalCreatorFilter = '';
        syncApprovalFilterControls();
        flushPersist();
        fetchApprovals(false);
      });
    });
  }

  function syncApprovalFilterControls() {
    document.querySelectorAll('.appr-status-btn[data-appr-status]').forEach((btn) => {
      const active = btn.dataset.apprStatus === state.approvalStatusFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const sort = state.approvalSort || 'newest';
    const isAsc = sort === 'oldest' || sort === 'case_asc' || sort === 'sev_asc';
    const activeField = sort.startsWith('case_') ? 'case' : (sort.startsWith('sev_') ? 'sev' : 'time');

    document.querySelectorAll('#appr-sort-chips [data-sort-field]').forEach((btn) => {
      const f = btn.dataset.sortField;
      const active = f === activeField;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      const arrow = $('.sort-arrow', btn);
      if (arrow) arrow.textContent = active ? (isAsc ? '↑' : '↓') : '↕';
    });

    document.querySelectorAll('#appr-ws-chips [data-ws-filter]').forEach((btn) => {
      const active = (btn.dataset.wsFilter || 'all') === (state.approvalWorkspaceFilter || 'all');
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    document.querySelectorAll('#appr-sev-chips [data-sev-filter]').forEach((btn) => {
      const active = (btn.dataset.sevFilter || '') === (state.approvalSeverityFilter || '');
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    document.querySelectorAll('#appr-class-chips [data-class-filter]').forEach((btn) => {
      const active = (btn.dataset.classFilter || '') === (state.approvalClassificationFilter || '');
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const othersBtn = $('#btn-appr-others-only');
    if (othersBtn) {
      const active = state.approvalCreatorFilter === 'others';
      othersBtn.classList.toggle('active', active);
      othersBtn.setAttribute('aria-pressed', String(active));
    }

    renderApprovalCreatorOptions();

    const quickSortBtn = $('#btn-appr-quick-sort');
    const quickSortLabel = $('#appr-quick-sort-label');
    if (quickSortLabel) quickSortLabel.textContent = SORT_LABELS[sort] || SORT_LABELS.newest;
    if (quickSortBtn) quickSortBtn.dataset.dir = isAsc ? 'asc' : 'desc';

    renderApprovalFilterPills();
  }

  function notifyNewApprovals(pendingItems) {
    if (state.knownPendingApprovalIds === null) {
      state.knownPendingApprovalIds = new Set(pendingItems.map((x) => x.id));
      return;
    }
    const fresh = pendingItems.filter((x) => !state.knownPendingApprovalIds.has(x.id));
    state.knownPendingApprovalIds = new Set(pendingItems.map((x) => x.id));
    if (!fresh.length) return;

    const first = fresh[0];
    const title = fresh.length === 1
      ? `Approval baru: ${first.caseName || formatCaseIdBadge(first.irisCaseId)}`
      : `${fresh.length} permintaan approval baru`;
    const body = [first.tenant, first.severity, first.workflowName].filter(Boolean).join(' · ') || 'Klik untuk meninjau di menu Approval.';

    toast({
      type: 'info',
      title,
      body,
      actionLabel: 'Buka Approval',
      onAction: () => switchView('approvals'),
    });

    const w = wsState(first.workspace || state.activeWorkspace);
    if (w.settings.desktopNotify && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification('Diptera · ' + title, { body }); } catch {}
    }
  }

  async function checkPendingApprovalsBackground(alsoRefreshView = false) {
    try {
      const data = await apiFetch('/api/approvals?status=pending&limit=200');
      const items = Array.isArray(data?.items) ? data.items : [];
      if (data?.counts) {
        state.approvalCounts = data.counts;
        updateApprovalTabCounts();
        updateWorkspaceBadges();
      }
      notifyNewApprovals(items);
      if (alsoRefreshView && state.view === 'approvals') {
        fetchApprovals(true, { notifyNew: false });
      }
    } catch {}
  }

  function updateApprovalCountdownsInPlace(items) {
    for (const item of items) {
      const cardEl = findApprovalCardEl(item.id);
      if (!cardEl) continue;
      const dlEl = $('.approval-deadline', cardEl);
      if (dlEl && item.deadlineAt) {
        const rem = fmtRemaining(item.deadlineAt);
        if (rem) {
          dlEl.textContent = rem.text;
          dlEl.className = 'approval-deadline' + (rem.cls ? ' ' + rem.cls : '');
        }
      }
      const retryEl = $('.rejection-retry-pill', cardEl);
      if (retryEl && item.nextRetryAt) {
        const retryLabel = fmtRetryCountdown(item.nextRetryAt);
        if (retryLabel) retryEl.textContent = retryLabel;
      }
    }
  }

  async function fetchApprovals(silent = false, opts = {}) {
    const status = state.approvalStatusFilter || 'pending';
    const ws = state.approvalWorkspaceFilter || 'all';
    const sev = state.approvalSeverityFilter || '';
    const clsFilter = state.approvalClassificationFilter || '';
    const creator = state.approvalCreatorFilter || '';
    const sort = state.approvalSort || 'newest';
    const q = ($('#appr-search')?.value || '').trim();

    const params = new URLSearchParams({
      status,
      workspace: ws,
      sort,
      limit: '200',
    });
    if (sev) params.set('severity', sev);
    if (clsFilter) params.set('classification', clsFilter);
    if (creator) params.set('createdBy', creator);
    if (!state.currentUser && String(state.analystName || '').trim()) {
      params.set('currentAnalyst', String(state.analystName || '').trim());
    }
    if (q) params.set('q', q);

    const listEl = $('#approvals-list');
    const emptyEl = $('#approvals-empty');

    const activeEl = document.activeElement;
    const typingTextarea = activeEl && activeEl.tagName === 'TEXTAREA' && activeEl.closest('#approvals-list');
    const activeCardId = typingTextarea ? typingTextarea.closest('.approval-card')?.dataset?.apprId : null;
    const selStart = typingTextarea ? typingTextarea.selectionStart : null;
    const selEnd = typingTextarea ? typingTextarea.selectionEnd : null;
    const apprSig = (list, sMode = sort, cFilter = creator) =>
      `${sMode}|${cFilter}|${clsFilter}|` + list.map((x) => `${x.id}:${x.status}:${x.updatedAt}:${x.classification || ''}:${x.lastError || ''}:${x.rejectionStatus || ''}:${x.decidedBy || ''}:${x.createdByName || ''}:${x.createdByUsername || ''}:${x.createdByAvatarUrl || ''}`).join('|');
    const prevSig = apprSig(state.approvals, state.lastApprRenderSort || sort, state.lastApprRenderCreator ?? creator);

    if (!silent && listEl) {
      if (emptyEl) emptyEl.hidden = true;
      listEl.hidden = false;
      listEl.innerHTML = '<div class="hist-loading-cell">Memuat daftar approval…</div>';
    }

    try {
      const data = await apiFetch('/api/approvals?' + params.toString());
      const nextItems = Array.isArray(data?.items) ? data.items : [];
      state.approvalCreators = Array.isArray(data?.creators) ? data.creators : [];
      state.approvalHasUnknownCreator = Boolean(data?.hasUnknownCreator);
      renderApprovalCreatorOptions();

      const nextSig = apprSig(nextItems, sort, creator);
      const domAlreadyRendered = nextItems.length === 0
        ? Boolean(emptyEl && !emptyEl.hidden)
        : Boolean(listEl && !listEl.hidden && listEl.querySelectorAll('.approval-card').length === nextItems.length && !listEl.querySelector('.hist-loading-cell'));

      state.approvals = nextItems;
      state.lastApprRenderSort = sort;
      state.lastApprRenderCreator = creator;
      if (Array.isArray(data?.creators)) {
        state.approvalCreators = data.creators;
        syncApprovalFilterControls();
      }
      if (data?.counts) {
        state.approvalCounts = data.counts;
        updateApprovalTabCounts();
        updateWorkspaceBadges();
      }

      const isUnfilteredPendingSet = ws === 'all' && !sev && !clsFilter && !creator && !q && (status === 'pending' || status === 'all');
      if (isUnfilteredPendingSet) {
        const pendingOnly = nextItems.filter((x) => x.status === 'pending');
        if (opts.notifyNew === false && state.knownPendingApprovalIds === null) {
          state.knownPendingApprovalIds = new Set(pendingOnly.map((x) => x.id));
        } else {
          notifyNewApprovals(pendingOnly);
        }
      }

      if (silent && prevSig === nextSig && domAlreadyRendered) {
        updateApprovalCountdownsInPlace(nextItems);
        return;
      }

      renderApprovalsList({ preserveScroll: silent });
      if (activeCardId) {
        const cardEl = findApprovalCardEl(activeCardId);
        const nextTa = cardEl ? $('.appr-reason-input', cardEl) : null;
        if (nextTa) {
          nextTa.focus({ preventScroll: true });
          if (selStart != null && selEnd != null) {
            try { nextTa.setSelectionRange(selStart, selEnd); } catch {}
          }
        }
      }
    } catch (e) {
      if (!silent) {
        toast({ type: 'error', title: 'Gagal memuat approval', body: e.message });
      }
    }
  }

  function renderApprovalsList(opts = {}) {
    const listEl = $('#approvals-list');
    const emptyEl = $('#approvals-empty');
    if (!listEl || !emptyEl) return;

    const preserveScroll = opts.preserveScroll !== false;
    const savedWinX = typeof window.scrollX === 'number' ? window.scrollX : 0;
    const savedWinY = typeof window.scrollY === 'number' ? window.scrollY : 0;
    const preScrollMap = new Map();
    listEl.querySelectorAll('.approval-card').forEach((card) => {
      const id = card.dataset.apprId;
      if (!id) return;
      card.querySelectorAll('[data-pre-kind]').forEach((pre) => {
        if (pre.hidden) return;
        preScrollMap.set(`${id}:${pre.dataset.preKind}`, {
          scrollTop: pre.scrollTop,
          scrollLeft: pre.scrollLeft,
        });
      });
    });

    if (!state.approvals.length) {
      listEl.replaceChildren();
      listEl.hidden = true;
      emptyEl.hidden = false;
      const hasFilters = Boolean(($('#appr-search')?.value || '').trim() || state.approvalWorkspaceFilter !== 'all' || state.approvalSeverityFilter || state.approvalClassificationFilter || state.approvalCreatorFilter);
      const titleMap = {
        pending: 'Tidak ada permintaan approval menunggu',
        approved: 'Belum ada approval yang disetujui',
        denied: 'Belum ada approval yang ditolak',
        expired: 'Tidak ada approval kedaluwarsa',
        all: 'Belum ada data approval tersimpan',
      };
      $('#approvals-empty-title').textContent = hasFilters
        ? 'Tidak ada approval yang cocok dengan filter'
        : (titleMap[state.approvalStatusFilter] || titleMap.all);
      $('#approvals-empty-desc').textContent = hasFilters
        ? 'Ubah kata kunci atau filter workspace/severity/pembuat.'
        : 'Permintaan approval dari workflow n8n akan terkumpul di sini.';
      return;
    }

    emptyEl.hidden = true;
    listEl.hidden = false;
    const frag = document.createDocumentFragment();

    for (const item of state.approvals) {
      const cardEl = document.createElement('article');
      cardEl.className = `approval-card appr-${item.status || 'pending'}`;
      cardEl.dataset.apprId = item.id;

      const itemWs = normWs(item.workspace, 'asoc');
      const wsMeta = WORKSPACE_META[itemWs];
      const caseHref = safeExternalHref(item.caseUrl) || irisCaseLink(item.irisCaseId, itemWs);
      const execHref = item.execId && wsState(itemWs).settings.baseUrl
        ? safeExternalHref(joinUrl(wsState(itemWs).settings.baseUrl, '/executions/' + encodeURIComponent(item.execId)))
        : null;

      const rem = item.status === 'pending' && item.deadlineAt ? fmtRemaining(item.deadlineAt) : null;
      const mdOpen = state.expandedApprovalMdIds.has(item.id);
      const dataOpen = state.expandedApprovalDataIds.has(item.id);
      const hasData = Boolean(item.alertData || item.metadata);
      const formattedData = hasData
        ? JSON.stringify(item.alertData ?? item.metadata, null, 2)
        : '';
      const draftReason = state.approvalDraftReasons.has(item.id)
        ? state.approvalDraftReasons.get(item.id)
        : (item.reason || '');

      const isOwn = isApprovalCreatedBySelf(item);
      const creatorName = String(item.createdByName || item.createdByUsername || '').trim();
      const creatorKey = item.createdByUserId
        ? String(item.createdByUserId)
        : (item.createdByUsername
          ? String(item.createdByUsername).toLowerCase()
          : (creatorName ? creatorName.toLowerCase() : 'unknown'));
      const creatorBadgeHtml = creatorName
        ? `<button type="button" class="appr-creator-badge tone-${creatorToneIndex(creatorName)}${isOwn ? ' appr-creator-self' : ''}" data-creator-filter="${esc(creatorKey)}" title="Dibuat oleh ${esc(creatorName)} — klik untuk filter">${'<span class="appr-creator-avatar" aria-hidden="true">' + renderAvatarHtml({ avatarUrl: item.createdByAvatarUrl, name: creatorName, cls: 'avatar-img' }) + '</span>'}<span class="appr-creator-name">Oleh: ${esc(creatorName)}</span>${isOwn ? '<span class="appr-creator-you">Anda</span>' : ''}</button>`
        : `<button type="button" class="appr-creator-badge appr-creator-system" data-creator-filter="unknown" title="Case masuk otomatis dari workflow n8n tanpa user Diptera">n8n / Otomatis</button>`;

      const kvParts = [];
      if (item.workflowName) kvParts.push(`<span class="approval-kv-item"><strong>Workflow:</strong> ${esc(item.workflowName)}</span>`);
      if (item.tenant) kvParts.push(`<span class="approval-kv-item"><strong>Tenant:</strong> ${esc(item.tenant)}</span>`);
      if (item.clientName) kvParts.push(`<span class="approval-kv-item"><strong>Client:</strong> ${esc(item.clientName)}</span>`);
      if (item.ticketNumber) kvParts.push(`<span class="approval-kv-item"><strong>Tiket:</strong> <span class="mono">${esc(item.ticketNumber)}</span></span>`);
      if (item.openDate) kvParts.push(`<span class="approval-kv-item"><strong>Dibuat:</strong> ${esc(item.openDate)}</span>`);

      const auditActionLabel = item.status === 'approved'
        ? 'Disetujui'
        : (item.status === 'denied'
          ? 'Ditolak'
          : (item.status === 'revised'
            ? 'Diperbaiki'
            : (item.status === 'deleted'
              ? 'Case Dihapus'
              : (item.status === 'cancelled' ? 'Dibatalkan' : 'Kedaluwarsa'))));
      const auditMetaParts = [
        auditActionLabel,
        item.decidedBy ? `oleh ${item.decidedBy}` : '',
        item.decidedAt || item.updatedAt ? `pada ${fmtWib(item.decidedAt || item.updatedAt)}` : '',
        item.resumeHttpStatus ? `HTTP ${item.resumeHttpStatus}` : '',
      ].filter(Boolean).join(' ');

      let rejectionInlineHtml = '';
      if (item.status === 'denied' && item.rejectionId) {
        if (item.rejectionStatus === 'open') {
          const retryLabel = fmtRetryCountdown(item.nextRetryAt);
          rejectionInlineHtml = `
            <span class="approval-kv-row mt-4">
              ${retryLabel ? `<span class="rejection-retry-pill" title="n8n otomatis meminta approval ulang, atau klik Tandai Selesai untuk langsung meminta approval sekarang">${esc(retryLabel)}</span>` : ''}
            </span>`;
        } else if (item.rejectionStatus === 'acknowledged') {
          rejectionInlineHtml = '<span class="chip appr-approved align-start mt-4">Sudah ditangani</span>';
        } else if (item.rejectionStatus === 'resolved') {
          rejectionInlineHtml = '<span class="chip appr-expired align-start mt-4">Sudah diajukan ulang</span>';
        }
      }

      const isExpiredItem = Boolean(item.isExpired || item.status === 'expired');
      const canApproveOrDeny = item.status === 'pending' || (item.status === 'expired' && !item.deleteBlocked);
      const showDeleteCaseBtn = isExpiredItem && (item.status === 'pending' || item.status === 'expired');
      const rawClassVal = String(item.classification || '').trim();
      const curClassVal = rawClassVal
        ? (rawClassVal.toLowerCase().includes('false') || rawClassVal.toLowerCase() === 'fp' ? 'False Positive' : 'True Positive')
        : '';
      const classToneCls = curClassVal === 'False Positive' ? 'is-fp' : (curClassVal ? 'is-tp' : '');
      const classOptions = ['True Positive', 'False Positive'];
      const classEditorHtml = `
        <span class="appr-class-editor">
          <select class="appr-class-select ${classToneCls}" aria-label="Ubah klasifikasi TP atau FP (sinkron ke IRIS)" title="Ubah klasifikasi TP ↔ FP &amp; sinkronkan ke DFIR-IRIS">
            ${!curClassVal ? '<option value="">— Klasifikasi —</option>' : ''}
            ${classOptions.map((opt) => `<option value="${esc(opt)}"${opt.toLowerCase() === curClassVal.toLowerCase() ? ' selected' : ''}>${esc(opt)}</option>`).join('')}
          </select>
        </span>
      `;

      cardEl.innerHTML = `
        <div class="approval-card-head">
          <div class="approval-card-badges">
            <span class="shared-ws-pill">${esc(wsMeta.code)}</span>
            ${renderEnginePill(item.sourceEngine, item.jobId || item.id)}
            <span class="chip appr-${esc(item.status)}">${esc(APPROVAL_STATUS_LABEL[item.status] || item.status)}</span>
            ${creatorBadgeHtml}
            ${isExpiredItem && item.status === 'pending' ? '<span class="chip appr-denied">Kedaluwarsa (&gt;18:00)</span>' : ''}
            ${item.deleteBlocked ? '<span class="chip appr-denied">Closed di IRIS</span>' : ''}
            ${item.severity ? `<span class="chip sev-${esc(item.severity)}">${esc(item.severity)}</span>` : ''}
            ${classEditorHtml}
            ${item.irisCaseId ? (caseHref
              ? `<a class="chip mode-reporting" href="${esc(caseHref)}" target="_blank" rel="noopener">IRIS ${esc(formatCaseIdBadge(item.irisCaseId))} ↗</a>`
              : `<span class="chip mode-reporting">Case ${esc(formatCaseIdBadge(item.irisCaseId))}</span>`) : ''}
            ${item.attempt > 1 ? `<span class="chip mode-repeating">Percobaan #${esc(item.attempt)}</span>` : ''}
          </div>
          <div class="approval-card-time">
            <span class="mono">${esc(fmtWib(item.createdAt))}</span>
            ${rem ? `<span class="approval-deadline${rem.cls ? ' ' + esc(rem.cls) : ''}" title="Deadline: ${esc(fmtWib(item.deadlineAt))}">${esc(rem.text)}</span>` : ''}
            ${item.execId ? (execHref
              ? `<a class="iris-link" href="${esc(execHref)}" target="_blank" rel="noopener">n8n #${esc(item.execId)} ↗</a>`
              : `<span class="mono">n8n #${esc(item.execId)}</span>`) : ''}
          </div>
        </div>

        <h3 class="approval-card-title">${esc(item.caseName || 'Permintaan Approval')}</h3>

        ${kvParts.length ? `<div class="approval-kv-row">${kvParts.join('')}</div>` : ''}

        ${item.summary ? `<div class="approval-summary-box">${esc(item.summary)}</div>` : ''}

        ${item.deleteBlocked ? `
          <div class="error-box">
            <strong>⚠️ Penghapusan Case Diblokir</strong>
            <div>${esc(item.deleteBlockedReason || 'Case sudah berstatus Closed di DFIR-IRIS dan tidak boleh dihapus.')}</div>
          </div>
        ` : ''}

        ${(item.markdown || hasData) ? `
          <div class="approval-details">
            <div class="approval-details-actions">
              ${item.markdown ? `<button class="btn ghost btn-xs act-appr-toggle-md" type="button">${mdOpen ? 'Tutup Laporan Markdown' : 'Lihat Laporan Markdown'}</button>` : ''}
              ${item.markdown ? '<button class="btn ghost btn-xs act-appr-copy-md" type="button">Salin Markdown</button>' : ''}
              ${hasData ? `<button class="btn ghost btn-xs act-appr-toggle-data" type="button">${dataOpen ? 'Tutup Data Alert' : 'Lihat Data Alert'}</button>` : ''}
            </div>
            ${mdOpen && item.markdown ? buildMarkdownViewerHtml(item.markdown, { dataPreKind: 'md' }) : ''}
            ${dataOpen && hasData ? `<pre class="md-pre" data-pre-kind="data">${esc(formattedData)}</pre>` : ''}
          </div>
        ` : ''}

        ${(canApproveOrDeny || showDeleteCaseBtn) ? `
          <div class="approval-decision-bar">
            ${isOwn ? `
              <div class="appr-self-warn">
                Perhatian: Case ini dibuat oleh Anda sendiri — sebaiknya di-approve oleh analis lain.
              </div>
            ` : ''}
            ${item.lastError && !item.deleteBlocked ? `
              <div class="error-box">
                <strong>Gagal mengirim keputusan ke n8n: ${esc(item.lastError)}</strong>
                <div>Pastikan workflow n8n masih aktif menunggu webhook resume. Jika eksekusi n8n sudah kedaluwarsa, tandai item ini sebagai kedaluwarsa.</div>
                <div class="mt-8">
                  <button class="btn ghost btn-xs act-appr-expire" type="button">Tandai Kedaluwarsa</button>
                </div>
              </div>
            ` : ''}
            <div class="approval-decision-controls">
              ${canApproveOrDeny ? `
                <div class="approval-reason-wrap">
                  <label class="field-label" for="appr-reason-${esc(item.id)}">Catatan (wajib saat Deny)</label>
                  <textarea id="appr-reason-${esc(item.id)}" class="appr-reason-input" rows="2" placeholder="Catatan keputusan"></textarea>
                </div>
              ` : ''}
              <div class="approval-decision-btns">
                ${canApproveOrDeny ? `
                  <button class="btn accent act-appr-approve" type="button">Approve</button>
                  <button class="btn danger act-appr-deny" type="button">Deny</button>
                ` : ''}
                ${showDeleteCaseBtn ? `
                  <button class="btn danger act-appr-delete-case" type="button" ${item.deleteBlocked ? 'disabled' : ''}>${item.deleteBlocked ? 'Case Closed (Tidak Bisa Dihapus)' : 'Hapus Case IRIS'}</button>
                ` : ''}
                <button class="btn ghost btn-xs act-appr-delete" type="button" title="Hapus dari daftar Diptera &amp; batalkan eksekusi n8n">Hapus</button>
              </div>
            </div>
          </div>
        ` : `
          <div class="approval-audit-bar">
            <div class="approval-audit-info">
              <span><strong>${esc(auditMetaParts)}</strong></span>
              ${item.reason ? `<span>Alasan: ${esc(item.reason)}</span>` : ''}
              ${rejectionInlineHtml}
            </div>
            <div class="hist-actions">
              ${item.status === 'denied' ? '<button class="btn accent btn-xs act-appr-complete-rej" type="button" title="Perbaikan selesai — langsung minta approval ulang & hapus dari daftar Ditolak">Tandai Selesai</button>' : ''}
              ${item.status === 'denied' && itemWs !== 'soc' ? '<button class="btn ghost btn-xs act-appr-repeat" type="button">Ulangi (Repeat)</button>' : ''}
              <button class="btn ghost btn-xs act-appr-delete" type="button">Hapus</button>
            </div>
          </div>
        `}
      `;

      const creatorFilterBtn = $('.appr-creator-badge[data-creator-filter]', cardEl);
      if (creatorFilterBtn) {
        creatorFilterBtn.addEventListener('click', () => {
          const val = creatorFilterBtn.dataset.creatorFilter || '';
          state.approvalCreatorFilter = state.approvalCreatorFilter === val ? '' : val;
          syncApprovalFilterControls();
          fetchApprovals(false);
        });
      }

      const classSelect = $('.appr-class-select', cardEl);
      if (classSelect) {
        classSelect.addEventListener('change', async () => {
          const nextCls = classSelect.value;
          if (!nextCls) return;
          classSelect.disabled = true;
          try {
            const res = await apiFetch('/api/approvals/' + encodeURIComponent(item.id) + '/classification', {
              method: 'POST',
              body: JSON.stringify({ classification: nextCls }),
            });
            if (res?.approval) {
              item.classification = res.approval.classification;
              if (res.approval.markdown) item.markdown = res.approval.markdown;
            }
            if (res?.irisSynced) {
              toast({
                type: 'success',
                title: `Klasifikasi diubah ke ${nextCls}`,
                body: `Disinkronkan ke DFIR-IRIS (Case #${item.irisCaseId || '?'}).`,
              });
            } else {
              toast({
                type: 'warn',
                title: `Klasifikasi diubah ke ${nextCls} (Diptera)`,
                body: res?.irisSyncError
                  ? `IRIS belum tersinkron: ${res.irisSyncError}`
                  : 'Tersimpan di Diptera (Case IRIS belum ditautkan atau webhook IRIS belum aktif).',
              });
            }
            await fetchApprovals(true, { notifyNew: false });
          } catch (err) {
            classSelect.value = item.classification || '';
            toast({ type: 'error', title: 'Gagal mengubah klasifikasi', body: err.message });
          } finally {
            classSelect.disabled = false;
          }
        });
      }

      const reasonInput = $('.appr-reason-input', cardEl);
      if (reasonInput) {
        reasonInput.value = draftReason;
        reasonInput.addEventListener('input', () => {
          state.approvalDraftReasons.set(item.id, reasonInput.value);
        });
      }

      const toggleMdBtn = $('.act-appr-toggle-md', cardEl);
      if (toggleMdBtn) {
        toggleMdBtn.addEventListener('click', () => {
          if (state.expandedApprovalMdIds.has(item.id)) state.expandedApprovalMdIds.delete(item.id);
          else state.expandedApprovalMdIds.add(item.id);
          renderApprovalsList({ preserveScroll: true });
        });
      }

      const copyMdBtn = $('.act-appr-copy-md', cardEl);
      if (copyMdBtn) copyMdBtn.addEventListener('click', () => copyText(item.markdown, 'Markdown'));

      const toggleDataBtn = $('.act-appr-toggle-data', cardEl);
      if (toggleDataBtn) {
        toggleDataBtn.addEventListener('click', () => {
          if (state.expandedApprovalDataIds.has(item.id)) state.expandedApprovalDataIds.delete(item.id);
          else state.expandedApprovalDataIds.add(item.id);
          renderApprovalsList({ preserveScroll: true });
        });
      }

      wireMarkdownViewers(cardEl);
      const approveBtn = $('.act-appr-approve', cardEl);
      if (approveBtn) {
        wireConfirmClick(approveBtn, 'Konfirmasi Approve?', () =>
          submitApprovalDecision(item, 'approve', reasonInput ? reasonInput.value : '', cardEl)
        );
      }

      const denyBtn = $('.act-appr-deny', cardEl);
      if (denyBtn) {
        denyBtn.addEventListener('click', () => {
          const reason = (reasonInput ? reasonInput.value : '').trim();
          if (!reason) {
            toast({ type: 'error', title: 'Alasan penolakan wajib diisi', body: 'Isi alasan penolakan di kolom catatan sebelum Deny.' });
            if (reasonInput) reasonInput.focus();
            return;
          }
          submitApprovalDecision(item, 'deny', reason, cardEl);
        });
      }

      const expireBtn = $('.act-appr-expire', cardEl);
      if (expireBtn) {
        expireBtn.addEventListener('click', () => markApprovalExpired(item));
      }

      const deleteCaseBtn = $('.act-appr-delete-case', cardEl);
      if (deleteCaseBtn && !item.deleteBlocked) {
        wireConfirmClick(deleteCaseBtn, 'Konfirmasi Hapus Case?', () =>
          submitApprovalDecision(item, 'delete', reasonInput ? reasonInput.value : '', cardEl)
        );
      }

      const deleteBtn = $('.act-appr-delete', cardEl);
      if (deleteBtn) {
        wireConfirmClick(deleteBtn, 'Klik lagi untuk Hapus', () => deleteApprovalItem(item));
      }

      const completeRejBtn = $('.act-appr-complete-rej', cardEl);
      if (completeRejBtn) {
        completeRejBtn.addEventListener('click', () => {
          if (item.rejectionId) completeRejection(item.rejectionId, completeRejBtn);
          else markApprovalRevised(item.id, completeRejBtn);
        });
      }

      const repeatRejBtn = $('.act-appr-repeat', cardEl);
      if (repeatRejBtn) {
        repeatRejBtn.addEventListener('click', () => createRepeatFromMeta({
          workspace: itemWs,
          tenant: item.tenant,
          ticketNumber: item.ticketNumber,
          irisCaseId: item.irisCaseId,
        }));
      }

      frag.appendChild(cardEl);
    }

    listEl.replaceChildren(frag);

    if (preScrollMap.size) {
      listEl.querySelectorAll('.approval-card').forEach((card) => {
        const id = card.dataset.apprId;
        if (!id) return;
        card.querySelectorAll('[data-pre-kind]').forEach((pre) => {
          if (pre.hidden) return;
          const saved = preScrollMap.get(`${id}:${pre.dataset.preKind}`);
          if (saved) {
            pre.scrollTop = saved.scrollTop;
            pre.scrollLeft = saved.scrollLeft;
          }
        });
      });
    }
    if (preserveScroll && typeof window.scrollTo === 'function') {
      window.scrollTo(savedWinX, savedWinY);
    }
  }

  function notifyNewRejections(openItems) {
    if (state.knownOpenRejectionIds === null) {
      state.knownOpenRejectionIds = new Set(openItems.map((x) => x.id));
      return;
    }
    const fresh = openItems.filter((x) => !state.knownOpenRejectionIds.has(x.id));
    state.knownOpenRejectionIds = new Set(openItems.map((x) => x.id));
    if (!fresh.length) return;

    const first = fresh[0];
    const title = fresh.length === 1
      ? `Case ditolak: ${first.caseName || formatCaseIdBadge(first.irisCaseId)}`
      : `${fresh.length} case ditolak perlu tindak lanjut`;
    const body = first.reason ? `Alasan: ${first.reason}` : 'Klik untuk melihat detail penolakan.';
    toast({
      type: 'error',
      title,
      body,
      actionLabel: 'Lihat',
      onAction: () => {
        state.approvalStatusFilter = 'denied';
        switchView('approvals');
      },
    });

    const w = wsState(first.workspace || state.activeWorkspace);
    if (w.settings.desktopNotify && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification('Diptera · ' + title, { body }); } catch {}
    }
  }

  function renderRejectionBanner() {
    const banner = $('#rejection-banner');
    const listEl = $('#rejection-banner-list');
    const countEl = $('#rejection-banner-count');
    if (!banner || !listEl || !countEl) return;

    const items = state.openRejections || [];
    const nextSig = items
      .map((x) => `${x.id}:${x.status || 'open'}:${x.updatedAt || ''}:${x.lastError || ''}:${x.createdByName || ''}:${x.decidedBy || ''}`)
      .join('|');

    if (!items.length) {
      if (state.lastRejectionBannerSig === '' && banner.hidden) return;
      state.lastRejectionBannerSig = '';
      banner.hidden = true;
      listEl.replaceChildren();
      return;
    }

    countEl.textContent = String(state.rejectionCounts?.open || items.length);

    const prevSig = state.lastRejectionBannerSig;
    state.lastRejectionBannerSig = nextSig;
    if (state.view === 'approvals' || state.rejectionDismissedSig === nextSig) {
      banner.hidden = true;
      return;
    }

    banner.hidden = false;
    const visibleItems = items.slice(0, 1);

    if (prevSig === nextSig && listEl.children.length === visibleItems.length) {
      for (const item of visibleItems) {
        const row = listEl.querySelector(`.rejection-item[data-rej-id="${(typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(item.id) : item.id}"]`);
        const retryEl = row ? $('.rejection-retry-pill', row) : null;
        if (retryEl && item.nextRetryAt) {
          const retryText = fmtRetryCountdown(item.nextRetryAt);
          if (retryText) retryEl.textContent = retryText;
        }
      }
      return;
    }

    const frag = document.createDocumentFragment();

    for (const item of visibleItems) {
      const itemWs = normWs(item.workspace, 'asoc');
      const caseHref = safeExternalHref(item.caseUrl) || irisCaseLink(item.irisCaseId, itemWs);
      const retryText = fmtRetryCountdown(item.nextRetryAt);

      const row = document.createElement('div');
      row.className = 'rejection-item';
      row.dataset.rejId = item.id;
      row.innerHTML = `
        <div class="rejection-item-main">
          <div class="rejection-item-meta">
            <span class="shared-ws-pill">${esc(WORKSPACE_META[itemWs].code)}</span>
            ${item.severity ? `<span class="chip sev-${esc(item.severity)}">${esc(item.severity)}</span>` : ''}
            ${item.classification ? `<span class="chip">${esc(item.classification)}</span>` : ''}
            ${item.irisCaseId ? (caseHref
              ? `<a class="iris-link" href="${esc(caseHref)}" target="_blank" rel="noopener">${esc(formatCaseIdBadge(item.irisCaseId))} ↗</a>`
              : `<span class="mono">${esc(formatCaseIdBadge(item.irisCaseId))}</span>`) : ''}
            ${item.clientName || item.tenant ? `<span>${esc(item.clientName || item.tenant)}</span>` : ''}
            ${item.createdByName ? `<span>Pembuat: <strong>${esc(item.createdByName)}</strong></span>` : ''}
            ${item.decidedBy ? `<span>Reviewer: <strong>${esc(item.decidedBy)}</strong></span>` : ''}
            ${retryText ? `<span class="rejection-retry-pill" title="n8n otomatis meminta approval ulang, atau klik Tandai Selesai untuk langsung meminta approval sekarang">${esc(retryText)}</span>` : ''}
          </div>
          <div class="rejection-item-title">${esc(item.caseName || 'Case Ditolak')}</div>
          <div class="rejection-item-reason">Alasan: ${esc(item.reason || 'Tidak ada alasan yang diberikan.')}</div>
          ${item.lastError ? `
            <div class="rejection-item-error">
              <span>Gagal resume n8n: ${esc(item.lastError)}</span>
              <button class="btn ghost btn-xs act-rej-skip-resume" type="button">Selesai Tanpa Resume n8n</button>
            </div>
          ` : ''}
        </div>
        <div class="rejection-item-actions">
          ${caseHref ? `<a class="btn ghost btn-xs" href="${esc(caseHref)}" target="_blank" rel="noopener">Buka IRIS ↗</a>` : ''}
          ${itemWs !== 'soc' ? '<button class="btn ghost btn-xs act-rej-repeat" type="button">Ulangi (Repeat)</button>' : ''}
          <button class="btn accent btn-xs act-rej-complete" type="button" title="Perbaikan selesai — langsung minta approval ulang">Tandai Selesai</button>
        </div>
      `;

      const repBtn = $('.act-rej-repeat', row);
      if (repBtn) {
        repBtn.addEventListener('click', () => createRepeatFromMeta({
          workspace: itemWs,
          tenant: item.tenant,
          ticketNumber: item.ticketNumber,
          irisCaseId: item.irisCaseId,
        }));
      }

      const completeBtn = $('.act-rej-complete', row);
      if (completeBtn) {
        completeBtn.addEventListener('click', () => completeRejection(item.id, completeBtn));
      }

      const skipResumeBtn = $('.act-rej-skip-resume', row);
      if (skipResumeBtn) {
        skipResumeBtn.addEventListener('click', () => completeRejection(item.id, skipResumeBtn, { skipResume: true }));
      }

      frag.appendChild(row);
    }
    listEl.replaceChildren(frag);
  }

  async function completeRejection(rejectionId, triggerBtn, opts = {}) {
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Mengirim…';
    }
    try {
      const rejItem = (state.openRejections || []).find((r) => r.id === rejectionId);
      const resp = await apiFetch('/api/rejections/' + encodeURIComponent(rejectionId) + '/complete', {
        method: 'POST',
        body: JSON.stringify({
          completedBy: state.analystName.trim() || null,
          skipResume: Boolean(opts.skipResume),
          n8nBaseUrl: (wsState(rejItem?.workspace).settings.webhookBaseUrl || wsState(rejItem?.workspace).settings.baseUrl || '').trim() || undefined,
        }),
      });
      if (resp?.resumedN8n) {
        toast({
          type: 'success',
          title: 'Revisi selesai — meminta approval ulang',
          body: 'Workflow n8n langsung dilanjutkan untuk meminta approval baru.',
        });
      } else {
        toast({
          type: 'info',
          title: 'Case ditandai selesai',
          body: 'Item telah dipindahkan dari daftar Ditolak.',
        });
      }
      await fetchSharedState(true);
      if (state.view === 'approvals') {
        await fetchApprovals(true, { notifyNew: false });
      }
      if (resp?.resumedN8n) {
        setTimeout(() => {
          fetchSharedState(true);
          if (state.view === 'approvals') fetchApprovals(true, { notifyNew: false });
        }, 1500);
        setTimeout(() => {
          fetchSharedState(true);
          if (state.view === 'approvals') fetchApprovals(true, { notifyNew: false });
        }, 3500);
      }
    } catch (e) {
      toast({ type: 'error', title: 'Gagal menyelesaikan revisi', body: e.message });
      await fetchSharedState(true);
      if (state.view === 'approvals') {
        await fetchApprovals(true, { notifyNew: false });
      }
    }
  }

  async function markApprovalRevised(approvalId, triggerBtn) {
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Menyimpan…';
    }
    try {
      await apiFetch('/api/approvals/' + encodeURIComponent(approvalId), {
        method: 'PATCH',
        body: JSON.stringify({ status: 'revised' }),
      });
      toast({ type: 'info', title: 'Case ditandai selesai', body: 'Item telah dihapus dari daftar Ditolak.' });
      await fetchSharedState(true);
      if (state.view === 'approvals') {
        await fetchApprovals(true, { notifyNew: false });
      }
    } catch (e) {
      toast({ type: 'error', title: 'Gagal menandai selesai', body: e.message });
    }
  }

  async function submitApprovalDecision(item, decision, reason, cardEl) {
    const approveBtn = cardEl ? $('.act-appr-approve', cardEl) : null;
    const denyBtn = cardEl ? $('.act-appr-deny', cardEl) : null;
    const deleteCaseBtn = cardEl ? $('.act-appr-delete-case', cardEl) : null;
    if (approveBtn) {
      approveBtn.disabled = true;
      if (decision === 'approve') approveBtn.textContent = 'Mengirim…';
    }
    if (denyBtn) {
      denyBtn.disabled = true;
      if (decision === 'deny') denyBtn.textContent = 'Mengirim…';
    }
    if (deleteCaseBtn) {
      deleteCaseBtn.disabled = true;
      if (decision === 'delete') deleteCaseBtn.textContent = 'Memeriksa…';
    }

    try {
      const res = await apiFetch('/api/approvals/' + encodeURIComponent(item.id) + '/decide', {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reason: String(reason || '').trim(),
          decidedBy: state.analystName.trim(),
          n8nBaseUrl: (wsState(item.workspace).settings.webhookBaseUrl || wsState(item.workspace).settings.baseUrl || '').trim() || undefined,
        }),
      });
      state.approvalDraftReasons.delete(item.id);
      if (decision === 'delete') {
        toast({
          type: res?.pendingCheck ? 'info' : 'success',
          title: res?.pendingCheck ? 'Memeriksa status case di DFIR-IRIS…' : 'Case IRIS dihapus',
          body: res?.pendingCheck
            ? `${item.caseName || formatCaseIdBadge(item.irisCaseId)} — menunggu konfirmasi status Open/Closed dari DFIR-IRIS.`
            : `${item.caseName || formatCaseIdBadge(item.irisCaseId)} — case berhasil dihapus dari DFIR-IRIS.`,
        });
      } else {
        toast({
          type: 'success',
          title: decision === 'approve' ? 'Approval disetujui' : 'Approval ditolak',
          body: `${item.caseName || formatCaseIdBadge(item.irisCaseId)} — workflow n8n dilanjutkan.`,
        });
      }
      await fetchApprovals(true, { notifyNew: false });
      fetchSharedState(true);
    } catch (e) {
      const isBlocked = e?.status === 409 || /closed|diblokir|tidak boleh dihapus/i.test(String(e?.message || ''));
      toast({
        type: 'error',
        title: decision === 'delete' && isBlocked ? 'Penghapusan Case Diblokir' : 'Gagal mengirim keputusan ke n8n',
        body: e.message,
      });
      await fetchApprovals(true, { notifyNew: false });
      fetchSharedState(true);
    }
  }

  async function markApprovalExpired(item) {
    try {
      await apiFetch('/api/approvals/' + encodeURIComponent(item.id), {
        method: 'PATCH',
        body: JSON.stringify({ status: 'expired' }),
      });
      state.approvalDraftReasons.delete(item.id);
      toast({ type: 'info', title: 'Approval ditandai kedaluwarsa' });
      await fetchApprovals(true, { notifyNew: false });
      fetchSharedState(true);
    } catch (e) {
      toast({ type: 'error', title: 'Gagal memperbarui status', body: e.message });
    }
  }

  async function deleteApprovalItem(item) {
    try {
      const res = await apiFetch('/api/approvals/' + encodeURIComponent(item.id), {
        method: 'DELETE',
      });
      state.approvalDraftReasons.delete(item.id);
      state.expandedApprovalMdIds.delete(item.id);
      state.expandedApprovalDataIds.delete(item.id);
      toast({
        type: 'info',
        title: 'Item approval dihapus',
        body: res?.cancelledExecutions
          ? `Eksekusi n8n terkait (${res.cancelledExecutions}) ikut dibatalkan.`
          : undefined,
      });
      await fetchApprovals(true, { notifyNew: false });
      fetchSharedState(true);
    } catch (e) {
      toast({ type: 'error', title: 'Gagal menghapus item', body: e.message });
    }
  }

  /* ---------------- Settings (Per-Workspace) ---------------- */

  function setSettingsDirty(dirty) {
    state.settingsDirty = Boolean(dirty);
    const dot = $('#settings-dirty-dot');
    const label = $('#settings-dirty-status');
    if (dot) dot.hidden = !state.settingsDirty;
    if (label) {
      if (state.settingsDirty) {
        label.textContent = 'Perubahan belum disimpan ke server';
      } else if (state.globalSettings.updatedAt) {
        label.textContent = `Tersinkron (${fmtWib(state.globalSettings.updatedAt)}${state.globalSettings.updatedBy ? ' · ' + state.globalSettings.updatedBy : ''})`;
      } else {
        label.textContent = 'Siap disimpan ke server';
      }
    }
  }

  function switchSettingsTab(tab) {
    const valid = ['workspace', 'tenants', 'wazuh', 'integrations', 'system'];
    state.settingsTab = valid.includes(tab) ? tab : 'workspace';
    document.querySelectorAll('.settings-nav-item[data-settings-tab]').forEach((btn) => {
      const active = btn.dataset.settingsTab === state.settingsTab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.settings-panel[data-settings-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.settingsPanel !== state.settingsTab;
    });
  }

  function fillSettingsForm(ws = state.settingsWorkspace) {
    state.settingsWorkspace = normWs(ws, 'asoc');
    const w = wsState(state.settingsWorkspace);
    const meta = WORKSPACE_META[state.settingsWorkspace];

    for (const id of ALL_WORKSPACES) {
      const btn = $('#set-ws-' + id);
      if (!btn) continue;
      btn.classList.toggle('active', state.settingsWorkspace === id);
      btn.setAttribute('aria-pressed', String(state.settingsWorkspace === id));
    }
    document.querySelectorAll('[data-mirror-ws]').forEach((btn) => {
      const active = btn.dataset.mirrorWs === state.settingsWorkspace;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if ($('#settings-tenants-ws-badge')) $('#settings-tenants-ws-badge').textContent = meta.code;
    $('#settings-title').textContent = `Pengaturan Workspace ${meta.code} (${meta.subtitle})`;
    const clearBtn = $('#btn-clear-all');
    if (clearBtn) {
      delete clearBtn.dataset.confirm;
      clearTimeout(clearBtn._confirmTimer);
      clearBtn.textContent = `Hapus semua kartu ${meta.code}`;
    }
    $('#set-form-path-label').textContent = `Form path ${meta.subtitle}`;
    $('#set-iris-url-wrap').hidden = !meta.hasIrisAuto;
    $('#set-case-id-mode-wrap').hidden = !meta.hasIrisAuto;
    $('#set-last-case-label').textContent = state.settingsWorkspace !== 'soc'
      ? 'IRIS Case ID Terakhir (Acuan Server)'
      : 'Case ID Terakhir SOC (Acuan Server)';

    $('#set-base-url').value = w.settings.baseUrl || '';
    if ($('#set-webhook-base-url')) $('#set-webhook-base-url').value = w.settings.webhookBaseUrl || '';
    $('#set-form-path').value = w.settings.formPath || '';
    $('#set-iris-url').value = w.settings.irisBaseUrl || '';
    $('#set-case-id-mode').value = w.settings.caseIdMode;
    if ($('#set-callback-url')) $('#set-callback-url').value = w.settings.callbackUrl || '';
    if ($('#set-public-url')) $('#set-public-url').value = state.globalSettings.publicUrl || '';
    if ($('#set-approval-rewrite-mode')) $('#set-approval-rewrite-mode').value = state.globalSettings.approvalRewriteMode || 'auto';
    if ($('#set-gpu-a30-url')) $('#set-gpu-a30-url').value = state.globalSettings.gpuUrls?.a30 || 'http://10.20.100.10:11434';
    if ($('#set-gpu-gtx-url')) $('#set-gpu-gtx-url').value = state.globalSettings.gpuUrls?.gtx || 'http://192.168.30.178:11434';
    if ($('#set-iris-classification-webhook')) $('#set-iris-classification-webhook').value = state.globalSettings.irisClassificationWebhookUrl || '';
    const wzCfg = state.globalSettings.wazuh || {};
    if ($('#set-wazuh-url')) $('#set-wazuh-url').value = wzCfg.indexerUrl || '';
    if ($('#set-wazuh-index-pattern')) $('#set-wazuh-index-pattern').value = wzCfg.indexPattern || 'wazuh-alerts-*';
    if ($('#set-wazuh-username')) $('#set-wazuh-username').value = wzCfg.username || '';
    if ($('#set-wazuh-password')) {
      $('#set-wazuh-password').value = '';
      $('#set-wazuh-password').placeholder = wzCfg.passwordSet
        ? 'Tersimpan — kosongkan jika tidak diubah'
        : 'Masukkan password Wazuh Indexer';
    }
    if ($('#set-wazuh-verify-tls')) $('#set-wazuh-verify-tls').checked = Boolean(wzCfg.verifyTls);
    if ($('#wazuh-test-status')) $('#wazuh-test-status').textContent = '';
    $('#set-submit-mode').value = w.settings.submitMode;
    $('#set-timeout').value = w.settings.timeoutMin;
    $('#set-auto-number').checked = w.settings.autoNumber !== false;
    $('#set-auto-collapse').checked = w.settings.autoCollapse !== false;
    $('#set-auto-resume').checked = w.settings.autoResume !== false;
    $('#set-rewrite-host').checked = w.settings.rewriteHost !== false;
    $('#set-desktop-notify').checked = Boolean(w.settings.desktopNotify);
    $('#set-last-case-id').value = w.counters.lastIrisCaseId || '';
    $('#set-fields-json').value = JSON.stringify(w.settings.fields, null, 2);
    $('#base-url-page-hint').textContent = 'Tebakan halaman ini: ' + guessBaseUrl();
    const epEl = $('#appr-endpoint-url');
    if (epEl) epEl.textContent = 'POST ' + approvalEndpointUrl();
    const syncMetaEl = $('#settings-sync-meta');
    if (syncMetaEl) {
      if (state.globalSettings.updatedAt) {
        syncMetaEl.hidden = false;
        syncMetaEl.textContent = `Tersinkron di server (${fmtWib(state.globalSettings.updatedAt)}${state.globalSettings.updatedBy ? ' oleh ' + state.globalSettings.updatedBy : ''})`;
      } else {
        syncMetaEl.hidden = true;
        syncMetaEl.textContent = '';
      }
    }
    renderTenantsSettingsList(state.settingsWorkspace);
    renderWazuhTenantIndexersList();
    renderWazuhSettingsGroupsList();
    switchSettingsTab(state.settingsTab || 'workspace');
    setSettingsDirty(false);
  }

  const WAZUH_DEFAULT_INDEXERS_CLIENT = [
    { id: 'ikmicirebon', name: 'IKMI Cirebon', pattern: 'wazuh-alerts-*4.x-ikmicirebon-*' },
    { id: 'instikibali', name: 'INSTIKI Bali', pattern: 'wazuh-alerts-*4.x-instikibali-*' },
    { id: 'petra', name: 'Petra', pattern: 'wazuh-alerts-*4.x-petra-*' },
    { id: 'praditauniversity', name: 'Pradita University', pattern: 'wazuh-alerts-*4.x-praditauniversity-*' },
    { id: 'sgu', name: 'SGU', pattern: 'wazuh-alerts-*4.x-sgu-*' },
    { id: 'wicida', name: 'WICIDA', pattern: 'wazuh-alerts-*4.x-wicida-*' },
  ];

  function getWazuhTenantIndexers() {
    const list = state.globalSettings.wazuh?.tenantIndexers;
    return Array.isArray(list) ? list : WAZUH_DEFAULT_INDEXERS_CLIENT;
  }

  function getWazuhTenantGroups() {
    const list = state.globalSettings.wazuh?.tenantGroups;
    return Array.isArray(list) ? list : [];
  }

  function addWazuhIndexerRow(item = { id: '', name: '', pattern: '' }) {
    const list = $('#wazuh-tenant-indexers-list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'wazuh-indexer-row';
    row.dataset.indexerId = item.id || '';
    row.innerHTML = `
      <input type="text" class="wi-name" aria-label="Nama tenant Wazuh" placeholder="Mis. Kampus Baru" value="${esc(item.name || '')}" spellcheck="false" />
      <input type="text" class="wi-pattern mono" aria-label="Pola indeks Wazuh" placeholder="wazuh-alerts-*4.x-tenant-*" value="${esc(item.pattern || '')}" spellcheck="false" />
      <button class="tenant-del" type="button" title="Hapus indexer">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
        <span class="sr-only">Hapus</span>
      </button>
    `;
    $('.tenant-del', row).addEventListener('click', () => {
      row.remove();
      setSettingsDirty(true);
    });
    list.appendChild(row);
  }

  function renderWazuhTenantIndexersList(overrideList = null) {
    const list = $('#wazuh-tenant-indexers-list');
    if (!list) return;
    list.innerHTML = '';
    const items = Array.isArray(overrideList) ? overrideList : getWazuhTenantIndexers();
    for (const item of items) {
      addWazuhIndexerRow(item);
    }
  }

  function readWazuhTenantIndexersFromDom() {
    const rows = Array.from(document.querySelectorAll('#wazuh-tenant-indexers-list .wazuh-indexer-row'));
    const list = [];
    for (const row of rows) {
      const name = $('.wi-name', row)?.value.trim() || '';
      const pattern = $('.wi-pattern', row)?.value.trim() || '';
      if (!name && !pattern) continue;
      const id = row.dataset.indexerId || name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
      list.push({ id, name, pattern });
    }
    return list;
  }

  async function saveWazuhGroupChanges(nextGroups, { syncIndexersFromDom = false } = {}) {
    const actorName = (state.currentUser && (state.currentUser.displayName || state.currentUser.username))
      || state.analystName.trim()
      || 'settings';
    const wazuhPatch = { tenantGroups: nextGroups };
    if (syncIndexersFromDom && $('#wazuh-tenant-indexers-list')) {
      wazuhPatch.tenantIndexers = readWazuhTenantIndexersFromDom();
    }
    const resp = await apiFetch('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ wazuh: wazuhPatch, updatedBy: actorName }),
    });
    if (resp?.settings) {
      applyServerSettingsPayload(resp.settings);
    }
    renderWazuhSettingsGroupsList();
    syncWazuhControls();
    return resp;
  }

  function renderWazuhSettingsGroupEditor() {
    const ed = state.wazuh.settingsGroupEditor;
    const box = $('#wazuh-settings-group-editor');
    if (!box) return;
    box.hidden = !ed.open;
    if (!ed.open) return;

    if ($('#wazuh-settings-group-editor-title')) {
      $('#wazuh-settings-group-editor-title').textContent = ed.editingId ? 'Edit Grup Tenant' : 'Buat Grup Tenant Baru';
    }
    if ($('#wazuh-settings-group-name')) {
      $('#wazuh-settings-group-name').value = ed.name || '';
    }
    const chipsEl = $('#wazuh-settings-group-member-chips');
    if (chipsEl) {
      const indexers = readWazuhTenantIndexersFromDom();
      const activeIndexers = indexers.length ? indexers : getWazuhTenantIndexers();
      const memberSet = new Set(ed.memberIds || []);
      chipsEl.innerHTML = activeIndexers.map((t) => {
        const active = memberSet.has(t.id);
        return `<button type="button" class="wazuh-sev-chip ${active ? 'active' : ''}" data-sg-member="${esc(t.id)}" aria-pressed="${active}">${esc(t.name)}</button>`;
      }).join('');
      chipsEl.querySelectorAll('[data-sg-member]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.sgMember;
          const set = new Set(state.wazuh.settingsGroupEditor.memberIds || []);
          if (set.has(id)) set.delete(id);
          else set.add(id);
          state.wazuh.settingsGroupEditor.memberIds = Array.from(set);
          state.wazuh.settingsGroupEditor.name = $('#wazuh-settings-group-name')?.value || '';
          renderWazuhSettingsGroupEditor();
        });
      });
    }
  }

  function renderWazuhSettingsGroupsList() {
    const listEl = $('#wazuh-groups-settings-list');
    if (!listEl) return;
    renderWazuhSettingsGroupEditor();
    const groups = getWazuhTenantGroups();
    const indexersById = new Map(getWazuhTenantIndexers().map((t) => [t.id, t]));
    if (!groups.length) {
      listEl.innerHTML = '<p class="field-hint">Belum ada grup tenant. Klik <strong>+ Buat Grup</strong> untuk mengelompokkan beberapa tenant.</p>';
      return;
    }
    listEl.innerHTML = groups.map((g) => {
      const tags = (g.tenantIds || [])
        .map((id) => indexersById.get(id)?.name || id)
        .map((name) => `<span class="wazuh-mini-tag">${esc(name)}</span>`)
        .join('');
      return `<div class="wazuh-group-row" data-group-id="${esc(g.id)}">
        <div class="wazuh-group-row-main">
          <span class="wazuh-group-row-name">${esc(g.name)}</span>
          <div class="wazuh-group-row-tags">${tags || '<span class="field-hint">Belum ada anggota</span>'}</div>
        </div>
        <div class="settings-inline">
          <button type="button" class="btn ghost btn-xs" data-sg-edit="${esc(g.id)}">Edit</button>
          <button type="button" class="btn ghost danger btn-xs" data-sg-del="${esc(g.id)}">Hapus</button>
        </div>
      </div>`;
    }).join('');

    listEl.querySelectorAll('[data-sg-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const g = getWazuhTenantGroups().find((x) => x.id === btn.dataset.sgEdit);
        if (!g) return;
        state.wazuh.settingsGroupEditor = {
          open: true,
          editingId: g.id,
          name: g.name,
          memberIds: [...(g.tenantIds || [])],
        };
        renderWazuhSettingsGroupEditor();
        $('#wazuh-settings-group-name')?.focus();
      });
    });

    listEl.querySelectorAll('[data-sg-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.sgDel;
        const next = getWazuhTenantGroups().filter((x) => x.id !== id);
        try {
          await saveWazuhGroupChanges(next);
          if (state.wazuh.selectedGroupId === id) state.wazuh.selectedGroupId = '';
          toast({ type: 'info', title: 'Grup Wazuh dihapus' });
        } catch (e) {
          toast({ type: 'error', title: 'Gagal menghapus grup', body: e.message });
        }
      });
    });
  }

  function renderTenantsSettingsList(ws = state.settingsWorkspace) {
    const w = wsState(ws);
    const list = $('#tenants-list');
    list.innerHTML = '';
    const tenants = Array.from(new Set([
      ...(w.counters.tenants || []),
      ...(w.settings.fields.find((f) => f.role === 'tenant')?.options || []),
      ...Object.keys(w.counters.ticketsByTenant || {}),
    ]));
    for (const t of tenants) {
      addTenantSettingsRow(t, (w.counters.ticketsByTenant || {})[t] || '');
    }
  }

  function addTenantSettingsRow(name, ticketNum) {
    const row = document.createElement('div');
    row.className = 'tenant-row';
    row.innerHTML = `
      <input type="text" class="t-name" aria-label="Nama tenant" placeholder="Nama tenant" value="${esc(name)}" spellcheck="false" />
      <input type="text" class="t-num" aria-label="Nomor tiket terakhir" placeholder="Nomor tiket" value="${esc(ticketNum)}" spellcheck="false" />
      <button class="tenant-del" type="button" title="Hapus tenant">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 6L6 18M6 6l12 12" />
        </svg>
        <span class="sr-only">Hapus</span>
      </button>
    `;
    $('.tenant-del', row).addEventListener('click', () => row.remove());
    $('#tenants-list').appendChild(row);
  }

  async function saveSettings() {
    const ws = state.settingsWorkspace;
    const w = wsState(ws);
    const meta = WORKSPACE_META[ws];
    const parsedFields = safeJson($('#set-fields-json').value);
    if (!Array.isArray(parsedFields) || !parsedFields.length) {
      toast({ type: 'error', title: 'Definisi field JSON tidak valid', body: 'Harus berupa JSON array.' });
      return;
    }

    const tenants = [];
    const ticketsByTenant = {};
    document.querySelectorAll('#tenants-list .tenant-row').forEach((row) => {
      const name = $('.t-name', row).value.trim();
      const num = $('.t-num', row).value.trim();
      if (!name) return;
      if (!tenants.includes(name)) tenants.push(name);
      if (num) ticketsByTenant[name] = num;
    });

    const tenantField = parsedFields.find((f) => f.role === 'tenant');
    if (tenantField) tenantField.options = tenants;

    const baseUrlVal = $('#set-base-url').value.trim().replace(/\/+$/, '');
    const webhookBaseUrlVal = ($('#set-webhook-base-url')?.value || '').trim().replace(/\/+$/, '');
    const formPathVal = $('#set-form-path').value.trim();
    const irisBaseUrlVal = meta.hasIrisAuto
      ? $('#set-iris-url').value.trim().replace(/\/+$/, '')
      : '';
    const callbackUrlVal = ($('#set-callback-url')?.value || '').trim().replace(/\/+$/, '');
    const caseIdModeVal = meta.hasIrisAuto ? ($('#set-case-id-mode').value === 'manual' ? 'manual' : 'auto_iris') : 'manual';
    const publicUrlVal = ($('#set-public-url')?.value || '').trim().replace(/\/+$/, '');
    const approvalRewriteModeVal = $('#set-approval-rewrite-mode')?.value || 'auto';
    const gpuA30UrlVal = ($('#set-gpu-a30-url')?.value || '').trim().replace(/\/+$/, '') || 'http://10.20.100.10:11434';
    const gpuGtxUrlVal = ($('#set-gpu-gtx-url')?.value || '').trim().replace(/\/+$/, '') || 'http://192.168.30.178:11434';
    const irisClassWebhookVal = ($('#set-iris-classification-webhook')?.value || '').trim();
    const wazuhUrlVal = ($('#set-wazuh-url')?.value || '').trim().replace(/\/+$/, '');
    const wazuhPatternVal = ($('#set-wazuh-index-pattern')?.value || '').trim() || 'wazuh-alerts-*';
    const wazuhUserVal = ($('#set-wazuh-username')?.value || '').trim();
    const wazuhPassVal = $('#set-wazuh-password')?.value || '';
    const wazuhVerifyTlsVal = Boolean($('#set-wazuh-verify-tls')?.checked);
    const wazuhTenantIndexersVal = $('#wazuh-tenant-indexers-list')
      ? readWazuhTenantIndexersFromDom()
      : getWazuhTenantIndexers();

    if (!baseUrlVal) {
      toast({ type: 'error', title: 'n8n Base URL wajib diisi', body: 'Masukkan URL dasar n8n yang valid.' });
      return;
    }
    if (!formPathVal) {
      toast({ type: 'error', title: 'Form path wajib diisi', body: 'Masukkan path form n8n.' });
      return;
    }

    const actorName = (state.currentUser && (state.currentUser.displayName || state.currentUser.username))
      || state.analystName.trim()
      || 'settings';

    let settingsResp = null;
    try {
      settingsResp = await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          workspace: ws,
          baseUrl: baseUrlVal,
          webhookBaseUrl: webhookBaseUrlVal,
          formPath: formPathVal,
          irisBaseUrl: irisBaseUrlVal,
          callbackUrl: callbackUrlVal,
          caseIdMode: caseIdModeVal,
          publicUrl: publicUrlVal,
          approvalRewriteMode: approvalRewriteModeVal,
          gpuUrls: { a30: gpuA30UrlVal, gtx: gpuGtxUrlVal },
          irisClassificationWebhookUrl: irisClassWebhookVal,
          wazuh: {
            indexerUrl: wazuhUrlVal,
            indexPattern: wazuhPatternVal,
            username: wazuhUserVal,
            verifyTls: wazuhVerifyTlsVal,
            tenantIndexers: wazuhTenantIndexersVal,
            ...(wazuhPassVal ? { password: wazuhPassVal } : {}),
          },
          updatedBy: actorName,
        }),
      });
    } catch (e) {
      if (e?.status === 400) {
        toast({ type: 'error', title: 'Pengaturan URL tidak valid', body: e.message });
        return;
      }
      toast({ type: 'error', title: 'Tersimpan lokal, gagal simpan ke server', body: e.message });
    }

    w.settings = {
      baseUrl: baseUrlVal,
      webhookBaseUrl: webhookBaseUrlVal,
      formPath: formPathVal,
      irisBaseUrl: irisBaseUrlVal,
      callbackUrl: callbackUrlVal,
      caseIdMode: caseIdModeVal,
      submitMode: $('#set-submit-mode').value === 'parallel' ? 'parallel' : 'sequential',
      timeoutMin: Math.max(1, Number($('#set-timeout').value) || 30),
      autoNumber: $('#set-auto-number').checked,
      autoCollapse: $('#set-auto-collapse').checked,
      autoResume: $('#set-auto-resume').checked,
      rewriteHost: $('#set-rewrite-host').checked,
      desktopNotify: $('#set-desktop-notify').checked,
      fields: parsedFields,
    };
    state.globalSettings = {
      publicUrl: publicUrlVal,
      approvalRewriteMode: approvalRewriteModeVal,
      gpuUrls: { a30: gpuA30UrlVal, gtx: gpuGtxUrlVal },
      irisClassificationWebhookUrl: irisClassWebhookVal,
      wazuh: settingsResp?.settings?.wazuh || {
        indexerUrl: wazuhUrlVal,
        username: wazuhUserVal,
        indexPattern: wazuhPatternVal,
        verifyTls: wazuhVerifyTlsVal,
        passwordSet: Boolean(wazuhPassVal || state.globalSettings.wazuh?.passwordSet),
        configured: Boolean(wazuhUrlVal),
        tenantIndexers: wazuhTenantIndexersVal,
        tenantGroups: getWazuhTenantGroups(),
      },
      updatedAt: settingsResp?.settings?.updatedAt || state.globalSettings.updatedAt,
      updatedBy: settingsResp?.settings?.updatedBy || state.globalSettings.updatedBy,
    };
    if (settingsResp?.settings) {
      applyServerSettingsPayload(settingsResp.settings);
    }

    if (w.settings.desktopNotify && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }

    const lastIrisCaseId = $('#set-last-case-id').value.trim() || null;

    try {
      const resp = await apiFetch('/api/counters/sync', {
        method: 'POST',
        body: JSON.stringify({
          workspace: ws,
          force: true,
          replace: true,
          lastIrisCaseId,
          tenants,
          ticketsByTenant,
          updatedBy: actorName,
        }),
      });
      if (resp?.counters) w.counters = resp.counters;
      state.serverOnline = true;
      toast({ type: 'success', title: `Pengaturan ${meta.code} disimpan`, body: 'Pengaturan URL, webhook & acuan nomor disinkronkan di server untuk seluruh tim.' });
    } catch (e) {
      w.counters = { ...w.counters, lastIrisCaseId, tenants, ticketsByTenant };
      toast({ type: 'error', title: 'Tersimpan lokal, gagal sinkron counter server', body: e.message });
    }

    fillSettingsForm(ws);
    recomputeQueueTickets(ws, { noPersist: true });
    if (ws === state.activeWorkspace) {
      updateFormLink();
      renderSharedBar();
      populateHistoryTenantFilter();
      for (const card of w.cards) {
        rebuildCardFields(card);
        refreshCard(card);
      }
    }
    persist();
  }

  /* ---------------- UI Helpers ---------------- */

  const isMobileViewport = () => window.matchMedia('(max-width: 900px)').matches;

  function setSidebarOpen(open) {
    const shell = $('#app-shell');
    const btn = $('#btn-sidebar-toggle');
    const backdrop = $('#sidebar-backdrop');
    const isOpen = Boolean(open);
    if (shell) shell.classList.toggle('sidebar-open', isOpen);
    if (btn && isMobileViewport()) btn.setAttribute('aria-expanded', String(isOpen));
    if (backdrop) backdrop.hidden = !isOpen;
  }

  function toggleSidebar() {
    const shell = $('#app-shell');
    const btn = $('#btn-sidebar-toggle');
    if (!shell) return;
    if (isMobileViewport()) {
      setSidebarOpen(!shell.classList.contains('sidebar-open'));
      return;
    }
    const collapsed = shell.classList.toggle('sidebar-collapsed');
    shell.classList.remove('sidebar-open');
    if ($('#sidebar-backdrop')) $('#sidebar-backdrop').hidden = true;
    if (btn) btn.setAttribute('aria-expanded', String(!collapsed));
  }

  function updateViewHeading() {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    const heading = $('#view-heading');
    const wsBadge = $('#view-ws-badge');
    const statsSlot = $('#queue-header-stats-slot');
    if (wsBadge) {
      wsBadge.textContent = WORKSPACE_META[ws].code;
      wsBadge.className = 'view-ws-badge ws-badge-' + ws;
      wsBadge.hidden = state.view === 'history';
    }
    if (statsSlot) statsSlot.hidden = state.view !== 'queue';
    if (!heading) return;
    if (state.view === 'history') heading.textContent = 'Riwayat';
    else if (state.view === 'approvals') heading.textContent = 'Approval';
    else if (state.view === 'stats') heading.textContent = 'Statistik';
    else if (state.view === 'wazuh') heading.textContent = 'Wazuh Hit';
    else if (state.view === 'settings') heading.textContent = 'Pengaturan';
    else heading.textContent = (ws !== 'soc' && w.activeMode === 'repeating') ? 'Antrian (Repeating)' : 'Antrian';
  }

  function syncSidebarItemState(el, isActive) {
    if (!el) return;
    el.classList.toggle('active', isActive);
    if (isActive) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }

  /* ---------------- Statistics & Burning Shield Streak View ---------------- */

  const STATS_PERIOD_LABEL = {
    today: 'Hari Ini',
    week: 'Minggu Ini',
    month: 'Bulan Ini',
    year: 'Tahun Ini',
  };

  function buildBurningShieldSvg(streakStatus = 'broken') {
    const dimOpacity = streakStatus === 'broken' ? '0.28' : '0.92';
    return `
      <svg class="burning-shield-svg" viewBox="0 0 84 88" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <defs>
          <linearGradient id="dipteraFlameOuterGrad" x1="42" y1="4" x2="42" y2="76" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="var(--streak-flame-core)" />
            <stop offset="45%" stop-color="var(--streak-flame-mid)" />
            <stop offset="100%" stop-color="var(--streak-flame-outer)" />
          </linearGradient>
        </defs>
        <g class="shield-flame-outer">
          <path d="M42 4C34 15 22 20 22 36c0 7 2 12 6 16-5-3-11-11-9-21-8 8-10 19-7 30 3 13 15 23 30 25 15-2 27-12 30-25 3-11 1-22-7-30 2 10-4 18-9 21 4-4 6-9 6-16 0-16-12-21-20-32Z" fill="url(#dipteraFlameOuterGrad)" />
        </g>
        <g class="shield-flame-inner">
          <path d="M42 15c-5 8-12 13-12 24 0 8 5 14 12 17 7-3 12-9 12-17 0-11-7-16-12-24Z" fill="var(--streak-flame-core)" opacity="${dimOpacity}" />
        </g>
        <path d="M42 22 63 30v17c0 14.5-9.2 26.4-21 30.5C30.2 73.4 21 61.5 21 47V30l21-8Z" fill="var(--streak-shield-bg)" stroke="var(--streak-shield-stroke)" stroke-width="2.6" stroke-linejoin="round" />
        <path d="M42 26v46.5M25 34.5l17-6.5 17 6.5" stroke="var(--streak-shield-stroke)" stroke-opacity="0.35" stroke-width="1.2" />
        <path d="M42 35l3.2 9.2 9.3 3.3-9.3 3.3L42 60l-3.2-9.2-9.3-3.3 9.3-3.3L42 35Z" fill="${streakStatus === 'broken' ? 'var(--streak-off)' : 'var(--streak-shield-stroke)'}" />
      </svg>`;
  }

  function buildMiniShieldSvg(streakStatus = 'broken') {
    const active = streakStatus === 'lit' || streakStatus === 'pending_today';
    if (!active) {
      return `
        <svg class="lb-mini-shield" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <polyline points="12 7 12 12 15 14" />
        </svg>`;
    }
    return `
      <svg class="lb-mini-shield" viewBox="0 0 24 26" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M12 1c-2.5 3.6-5.5 5.4-5.5 10.2 0 4.5 2.5 7.7 5.5 9.1 3-1.4 5.5-4.6 5.5-9.1C17.5 6.4 14.5 4.6 12 1Z" fill="var(--streak-flame-outer)" />
        <path d="M12 6 19 8.8v5.5c0 4.6-3 8.4-7 9.7-4-1.3-7-5.1-7-9.7V8.8L12 6Z" fill="var(--streak-shield-bg)" stroke="var(--streak-flame-mid)" stroke-width="1.8" stroke-linejoin="round" />
        <path d="M12 9.5c-1.3 2-2.8 3.4-2.8 5.6 0 1.7 1.2 3.1 2.8 3.8 1.6-.7 2.8-2.1 2.8-3.8 0-2.2-1.5-3.6-2.8-5.6Z" fill="var(--streak-flame-core)" />
      </svg>`;
  }

  function buildRankMedalSvg(rank) {
    if (rank === 1) {
      return '<span class="lb-rank-badge" title="Peringkat #1"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--rank-gold)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="6" fill="var(--amber-bg)"/><text x="12" y="12.2" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--rank-gold)" stroke="none">1</text><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg></span>';
    }
    if (rank === 2) {
      return '<span class="lb-rank-badge" title="Peringkat #2"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--rank-silver)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="6" fill="var(--surface-2)"/><text x="12" y="12.2" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--rank-silver)" stroke="none">2</text><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg></span>';
    }
    if (rank === 3) {
      return '<span class="lb-rank-badge" title="Peringkat #3"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--rank-bronze)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="9" r="6" fill="var(--amber-bg)"/><text x="12" y="12.2" text-anchor="middle" font-size="8.5" font-weight="700" fill="var(--rank-bronze)" stroke="none">3</text><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/></svg></span>';
    }
    return `<span class="mono lb-rank-num">${rank}</span>`;
  }

  function fmtRelativeTimeId(iso) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return 'Baru saja';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} mnt lalu`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} jam lalu`;
    const diffDay = Math.floor(diffHr / 24);
    return `${diffDay} hari lalu`;
  }

  function buildActivityIconSvg(type) {
    if (type === 'approved') {
      return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>';
    }
    if (type === 'denied') {
      return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>';
    }
    if (type === 'classification' || type === 'revised') {
      return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    }
    return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
  }

  function syncStatsControls() {
    document.querySelectorAll('[data-stats-period]').forEach((btn) => {
      const act = btn.dataset.statsPeriod === state.statsPeriod;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
    document.querySelectorAll('[data-stats-ws]').forEach((btn) => {
      const act = btn.dataset.statsWs === state.statsWorkspace;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
    document.querySelectorAll('[data-lb-sort]').forEach((btn) => {
      const act = btn.dataset.lbSort === state.statsLeaderboardSort;
      btn.classList.toggle('active', act);
      btn.setAttribute('aria-pressed', String(act));
    });
  }

  function sortedLeaderboardRows(rows, mode) {
    const list = (Array.isArray(rows) ? rows : []).slice();
    if (mode === 'cases') {
      return list.sort((a, b) => (b.casesCreated - a.casesCreated) || (b.alertsSubmitted - a.alertsSubmitted) || (b.currentStreak - a.currentStreak));
    }
    if (mode === 'review') {
      return list.sort((a, b) => {
        const aHas = a.casesReviewed > 0 && a.avgReviewMs != null;
        const bHas = b.casesReviewed > 0 && b.avgReviewMs != null;
        if (aHas && !bHas) return -1;
        if (!aHas && bHas) return 1;
        if (aHas && bHas && a.avgReviewMs !== b.avgReviewMs) return a.avgReviewMs - b.avgReviewMs;
        return (b.casesReviewed - a.casesReviewed) || (b.casesCreated - a.casesCreated);
      });
    }
    if (mode === 'streak') {
      return list.sort((a, b) => (b.currentStreak - a.currentStreak) || (b.bestStreak - a.bestStreak) || (b.casesCreated - a.casesCreated));
    }
    return list.sort((a, b) => (b.alertsSubmitted - a.alertsSubmitted) || (b.casesCreated - a.casesCreated) || (b.currentStreak - a.currentStreak));
  }

  function renderStatsView() {
    const data = state.statsData;
    if (!data || !data.personal) return;
    const p = data.personal;
    const me = p.user || state.currentUser || {};
    const cur = p.current || { alertsSubmitted: 0, casesCreated: 0, casesReviewed: 0, avgReviewMs: null };
    const streak = p.streak || { currentStreak: 0, bestStreak: 0, streakStatus: 'broken', activeDatesCount: 0, weekStrip: [] };

    const avatarEl = $('#stats-personal-avatar');
    if (avatarEl) {
      if (me.avatarUrl) {
        avatarEl.innerHTML = `<img src="${esc(me.avatarUrl)}" alt="${esc(me.displayName || me.username || 'User')}" />`;
      } else {
        const label = String(me.displayName || me.username || 'AN').trim();
        avatarEl.textContent = label.slice(0, 2).toUpperCase();
      }
    }
    if ($('#stats-personal-name')) {
      $('#stats-personal-name').textContent = me.displayName || me.username || 'Statistik Pribadi';
    }
    const roleTextEl = document.querySelector('#stats-personal-role span');
    if (roleTextEl) {
      roleTextEl.textContent = String(me.role || '').toLowerCase() === 'admin' ? 'Admin' : 'Analis';
    }
    if ($('#stats-personal-range')) {
      const rngTxt = cur.startDate && cur.endDate
        ? (cur.startDate === cur.endDate ? `Tanggal ${cur.startDate} (WIB)` : `Rentang ${cur.startDate} s/d ${cur.endDate} (WIB)`)
        : 'Statistik pribadi (WIB)';
      $('#stats-personal-range').textContent = rngTxt;
    }
    if ($('#stats-active-period-badge')) {
      $('#stats-active-period-badge').textContent = STATS_PERIOD_LABEL[state.statsPeriod] || 'Hari Ini';
    }

    if ($('#stats-kpi-alerts')) $('#stats-kpi-alerts').textContent = Number(cur.alertsSubmitted || 0).toLocaleString('id-ID');
    if ($('#stats-kpi-cases')) $('#stats-kpi-cases').textContent = Number(cur.casesCreated || 0).toLocaleString('id-ID');
    if ($('#stats-kpi-review')) {
      $('#stats-kpi-review').textContent = cur.avgReviewMs != null ? (fmtDurationCompact(cur.avgReviewMs) || '—') : '—';
    }
    if ($('#stats-kpi-review-sub')) {
      $('#stats-kpi-review-sub').textContent = cur.casesReviewed > 0 ? `Dari ${cur.casesReviewed} review approval` : 'Belum ada review';
    }

    const miniPeriodsEl = $('#stats-mini-periods');
    if (miniPeriodsEl && p.periods) {
      const order = ['today', 'week', 'month', 'year'];
      miniPeriodsEl.innerHTML = order.map((k) => {
        const row = p.periods[k] || { alertsSubmitted: 0, casesCreated: 0 };
        const act = k === state.statsPeriod;
        return `
          <button type="button" class="stats-mini-period ${act ? 'is-active' : ''}" data-mini-period="${k}" aria-pressed="${String(act)}">
            <span class="stats-mini-period-label">${esc(STATS_PERIOD_LABEL[k])}</span>
            <span class="stats-mini-period-val">${Number(row.alertsSubmitted || 0).toLocaleString('id-ID')} alert · ${Number(row.casesCreated || 0).toLocaleString('id-ID')} case</span>
          </button>`;
      }).join('');
    }

    const panel = $('#stats-streak-panel');
    if (panel) panel.dataset.streakState = streak.streakStatus || 'broken';
    if ($('#stats-streak-shield')) $('#stats-streak-shield').innerHTML = buildBurningShieldSvg(streak.streakStatus);
    if ($('#stats-streak-current')) $('#stats-streak-current').textContent = String(streak.currentStreak || 0);
    if ($('#stats-streak-best')) $('#stats-streak-best').textContent = `${streak.bestStreak || 0} hr`;
    if ($('#stats-streak-total-days')) $('#stats-streak-total-days').textContent = `${streak.activeDatesCount || 0} hr`;

    const pillEl = $('#stats-streak-status-pill');
    const descEl = $('#stats-streak-desc');
    if (pillEl && descEl) {
      if (streak.streakStatus === 'lit') {
        pillEl.textContent = 'Perisai Menyala';
        descEl.textContent = streak.activeToday
          ? 'Mantap! Aktivitas hari ini sudah tercatat — streak Anda tetap menyala.'
          : 'Akhir pekan aman — perisai tetap menyala menjaga streak kerja Anda.';
      } else if (streak.streakStatus === 'pending_today') {
        pillEl.textContent = 'Menunggu Aksi Hari Ini';
        descEl.textContent = 'Streak aman dari hari kerja sebelumnya. Buat atau review 1 case hari ini untuk lanjut.';
      } else {
        pillEl.textContent = 'Siap Mulai Baru';
        descEl.textContent = 'Buat atau review minimal 1 case hari ini untuk menyalakan kembali perisai terbakar.';
      }
    }

    const stripEl = $('#stats-week-strip');
    if (stripEl) {
      const strip = Array.isArray(streak.weekStrip) ? streak.weekStrip : [];
      stripEl.innerHTML = strip.map((d) => {
        const cls = [
          'week-day-pill',
          d.active ? 'is-active' : '',
          d.isWeekend ? 'is-weekend' : '',
          d.isToday ? 'is-today' : '',
        ].filter(Boolean).join(' ');
        const mark = d.active
          ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>'
          : (d.isWeekend
            ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="6" y1="12" x2="18" y2="12"/></svg>'
            : '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/></svg>');
        const title = d.active
          ? `${d.label} (${d.dateKey}): Aktif`
          : (d.isWeekend ? `${d.label} (${d.dateKey}): Libur akhir pekan (aman)` : `${d.label} (${d.dateKey}): Belum ada aktivitas`);
        return `<div class="${cls}" title="${esc(title)}"><span>${esc(d.label)}</span><span class="week-day-mark">${mark}</span></div>`;
      }).join('');
    }

    const lbBody = $('#stats-lb-tbody');
    const lbEmpty = $('#stats-lb-empty');
    const sorted = sortedLeaderboardRows(data.leaderboard, state.statsLeaderboardSort);
    const myUid = me.userId || me.id || (state.currentUser && state.currentUser.id) || null;
    if (lbBody) {
      const ths = document.querySelectorAll('.stats-lb-table thead th');
      const sortColIdx = { alerts: 2, cases: 3, review: 4, streak: 5 }[state.statsLeaderboardSort] ?? 2;
      ths.forEach((th, idx) => th.classList.toggle('is-sort-col', idx === sortColIdx));

      if (!sorted.length) {
        lbBody.innerHTML = '';
        if (lbEmpty) lbEmpty.hidden = false;
      } else {
        if (lbEmpty) lbEmpty.hidden = true;
        lbBody.innerHTML = sorted.map((row, idx) => {
          const rank = idx + 1;
          const isMe = Boolean(myUid && String(row.userId) === String(myUid));
          const displayLabel = row.displayName || row.username || 'User';
          const av = row.avatarUrl
            ? `<span class="lb-avatar"><img src="${esc(row.avatarUrl)}" alt="${esc(displayLabel)}" /></span>`
            : `<span class="lb-avatar">${esc(String(displayLabel).slice(0, 2).toUpperCase())}</span>`;
          const revStr = row.casesReviewed > 0 && row.avgReviewMs != null
            ? `${fmtDurationCompact(row.avgReviewMs)} (${row.casesReviewed})`
            : '—';
          return `
            <tr class="${isMe ? 'is-me-row' : ''}">
              <td class="col-rank">${buildRankMedalSvg(rank)}</td>
              <td>
                <div class="lb-user-cell">
                  ${av}
                  <span class="lb-user-name">${esc(displayLabel)}</span>
                  ${isMe ? '<span class="lb-me-tag">Anda</span>' : ''}
                </div>
              </td>
              <td class="num-col ${state.statsLeaderboardSort === 'alerts' ? 'is-sort-col' : ''}">${Number(row.alertsSubmitted || 0).toLocaleString('id-ID')}</td>
              <td class="num-col ${state.statsLeaderboardSort === 'cases' ? 'is-sort-col' : ''}">${Number(row.casesCreated || 0).toLocaleString('id-ID')}</td>
              <td class="num-col ${state.statsLeaderboardSort === 'review' ? 'is-sort-col' : ''}">${esc(revStr)}</td>
              <td class="num-col ${state.statsLeaderboardSort === 'streak' ? 'is-sort-col' : ''}">
                <span class="lb-streak-cell">${buildMiniShieldSvg(row.streakStatus)}<span>${row.currentStreak || 0} hr</span></span>
              </td>
              <td class="num-col">${row.bestStreak || 0} hr</td>
            </tr>`;
        }).join('');
      }
    }

    const actList = $('#stats-activity-list');
    const actEmpty = $('#stats-activity-empty');
    if (actList) {
      const activities = Array.isArray(data.recentActivities) ? data.recentActivities : [];
      if (!activities.length) {
        actList.innerHTML = '';
        if (actEmpty) actEmpty.hidden = false;
      } else {
        if (actEmpty) actEmpty.hidden = true;
        actList.innerHTML = activities.map((act) => {
          const typeCls = ['approved', 'denied', 'revised', 'classification', 'case'].includes(act.type)
            ? `is-${act.type}`
            : 'is-case';
          const timeLabel = fmtRelativeTimeId(act.timestamp) || '—';
          return `
            <div class="stats-activity-item">
              <div class="stats-activity-left">
                <span class="stats-activity-ico ${typeCls}">${buildActivityIconSvg(act.type)}</span>
                <div class="stats-activity-text">
                  <div class="stats-activity-title" title="${esc(act.title || '')}">${esc(act.title || 'Aktivitas sistem')}</div>
                  <div class="stats-activity-sub" title="${esc(act.subtitle || '')}">${esc(act.subtitle || '—')}</div>
                </div>
              </div>
              <span class="stats-activity-time" title="${esc(act.timestamp || '')}">${esc(timeLabel)}</span>
            </div>`;
        }).join('');
      }
    }
  }

  async function fetchStats() {
    const params = new URLSearchParams({
      period: state.statsPeriod || 'today',
      workspace: state.statsWorkspace || 'all',
    });
    try {
      const data = await apiFetch('/api/stats?' + params.toString());
      state.statsData = data;
      renderStatsView();
    } catch (e) {
      toast({ type: 'error', title: 'Gagal memuat statistik', body: e.message });
    }
  }

  function toWibDatetimeLocal(utcMs) {
    return new Date(utcMs + 7 * 3600000).toISOString().slice(0, 16);
  }

  function applyWazuhTimePreset(preset) {
    const nowMs = Date.now();
    const wibNow = new Date(nowMs + 7 * 3600000);
    const y = wibNow.getUTCFullYear();
    const m = wibNow.getUTCMonth();
    const d = wibNow.getUTCDate();
    const today00Utc = Date.UTC(y, m, d, 0, 0, 0) - 7 * 3600000;
    const today17Utc = Date.UTC(y, m, d, 17, 0, 0) - 7 * 3600000;
    let fromMs = today17Utc - 24 * 3600000;
    let toMs = today17Utc;

    if (preset === '24h') {
      fromMs = nowMs - 24 * 3600000;
      toMs = nowMs;
    } else if (preset === 'today') {
      fromMs = today00Utc;
      toMs = nowMs;
    } else if (preset === 'yesterday') {
      fromMs = today00Utc - 24 * 3600000;
      toMs = today00Utc;
    } else if (preset === '7d') {
      fromMs = nowMs - 7 * 24 * 3600000;
      toMs = nowMs;
    }

    state.wazuh.preset = preset;
    state.wazuh.from = toWibDatetimeLocal(fromMs);
    state.wazuh.to = toWibDatetimeLocal(toMs);
    if ($('#wazuh-from')) $('#wazuh-from').value = state.wazuh.from;
    if ($('#wazuh-to')) $('#wazuh-to').value = state.wazuh.to;
    document.querySelectorAll('[data-wazuh-preset]').forEach((btn) => {
      const active = btn.dataset.wazuhPreset === preset;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function renderWazuhInlineGroupComposer() {
    const ed = state.wazuh.inlineGroupEditor;
    const box = $('#wazuh-inline-group-composer');
    if (!box) return;
    box.hidden = !ed.open;
    if (!ed.open) return;

    if ($('#wazuh-inline-group-title')) {
      $('#wazuh-inline-group-title').textContent = ed.editingId ? 'Edit Grup Tenant' : 'Buat Grup Tenant Baru';
    }
    if ($('#wazuh-inline-group-name')) {
      $('#wazuh-inline-group-name').value = ed.name || '';
    }
    const delBtn = $('#btn-wazuh-inline-group-delete');
    if (delBtn) delBtn.hidden = !ed.editingId;

    const chipsEl = $('#wazuh-inline-group-member-chips');
    if (chipsEl) {
      const indexers = getWazuhTenantIndexers();
      const memberSet = new Set(ed.memberIds || []);
      chipsEl.innerHTML = indexers.map((t) => {
        const active = memberSet.has(t.id);
        return `<button type="button" class="wazuh-sev-chip ${active ? 'active' : ''}" data-ig-member="${esc(t.id)}" aria-pressed="${active}">${esc(t.name)}</button>`;
      }).join('');
      chipsEl.querySelectorAll('[data-ig-member]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.igMember;
          const set = new Set(state.wazuh.inlineGroupEditor.memberIds || []);
          if (set.has(id)) set.delete(id);
          else set.add(id);
          state.wazuh.inlineGroupEditor.memberIds = Array.from(set);
          state.wazuh.inlineGroupEditor.name = $('#wazuh-inline-group-name')?.value || '';
          renderWazuhInlineGroupComposer();
        });
      });
    }
  }

  function syncWazuhControls() {
    const indexers = getWazuhTenantIndexers();
    const groups = getWazuhTenantGroups();
    const validIds = new Set(indexers.map((t) => t.id));
    state.wazuh.selectedTenantIds = (state.wazuh.selectedTenantIds || []).filter((id) => validIds.has(id));
    if (!state.wazuh.selectedTenantIds.length && indexers.length) {
      state.wazuh.selectedTenantIds = indexers.map((t) => t.id);
    }
    if (state.wazuh.selectedGroupId && !groups.some((g) => g.id === state.wazuh.selectedGroupId)) {
      state.wazuh.selectedGroupId = '';
    }
    if (!state.wazuh.selectedGroupId && groups.length) {
      state.wazuh.selectedGroupId = groups[0].id;
    }

    const selMode = state.wazuh.selectionMode || 'all';
    document.querySelectorAll('[data-wazuh-sel-mode]').forEach((btn) => {
      const active = btn.dataset.wazuhSelMode === selMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if ($('#wazuh-all-count')) $('#wazuh-all-count').textContent = String(indexers.length);
    if ($('#wazuh-source-all-note')) $('#wazuh-source-all-note').hidden = selMode !== 'all';
    if ($('#wazuh-source-tenants-wrap')) $('#wazuh-source-tenants-wrap').hidden = selMode !== 'tenants';
    if ($('#wazuh-source-group-wrap')) $('#wazuh-source-group-wrap').hidden = selMode !== 'group';

    // Tenant multi-select chips
    const tenantChipsEl = $('#wazuh-tenant-chips');
    if (tenantChipsEl) {
      const selSet = new Set(state.wazuh.selectedTenantIds || []);
      tenantChipsEl.innerHTML = indexers.length
        ? indexers.map((t) => {
            const active = selSet.has(t.id);
            return `<button type="button" class="wazuh-sev-chip ${active ? 'active' : ''}" data-wz-tenant="${esc(t.id)}" title="${esc(t.pattern)}" aria-pressed="${active}">${esc(t.name)}</button>`;
          }).join('')
        : '<span class="field-hint">Belum ada indexer tenant dikonfigurasi.</span>';

      tenantChipsEl.querySelectorAll('[data-wz-tenant]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.wzTenant;
          const cur = new Set(state.wazuh.selectedTenantIds || []);
          if (cur.has(id)) {
            if (cur.size > 1) cur.delete(id);
          } else {
            cur.add(id);
          }
          state.wazuh.selectedTenantIds = Array.from(cur);
          syncWazuhControls();
        });
      });
    }

    // Group chips & preview
    const groupChipsEl = $('#wazuh-group-chips');
    const editGroupBtn = $('#btn-wazuh-edit-group');
    const previewEl = $('#wazuh-group-members-preview');
    if (groupChipsEl) {
      if (!groups.length) {
        groupChipsEl.innerHTML = '<span class="field-hint">Belum ada grup — klik <strong>+ Buat Grup</strong> di kanan.</span>';
        if (editGroupBtn) editGroupBtn.hidden = true;
        if (previewEl) previewEl.innerHTML = '';
      } else {
        groupChipsEl.innerHTML = groups.map((g) => {
          const active = g.id === state.wazuh.selectedGroupId;
          const cnt = (g.tenantIds || []).length;
          return `<button type="button" class="wazuh-sev-chip ${active ? 'active' : ''}" data-wz-group="${esc(g.id)}" aria-pressed="${active}">${esc(g.name)} (${cnt})</button>`;
        }).join('');
        groupChipsEl.querySelectorAll('[data-wz-group]').forEach((btn) => {
          btn.addEventListener('click', () => {
            state.wazuh.selectedGroupId = btn.dataset.wzGroup;
            syncWazuhControls();
          });
        });

        const activeGroup = groups.find((g) => g.id === state.wazuh.selectedGroupId) || null;
        if (editGroupBtn) editGroupBtn.hidden = !activeGroup;
        if (previewEl) {
          if (!activeGroup) {
            previewEl.innerHTML = '';
          } else {
            const byId = new Map(indexers.map((t) => [t.id, t]));
            const tags = (activeGroup.tenantIds || [])
              .map((id) => byId.get(id)?.name || id)
              .map((name) => `<span class="wazuh-mini-tag">${esc(name)}</span>`)
              .join('');
            previewEl.innerHTML = `<span>Anggota grup:</span> ${tags || '<span>Kosong</span>'}`;
          }
        }
      }
    }
    renderWazuhInlineGroupComposer();

    if (!state.wazuh.from || !state.wazuh.to) {
      applyWazuhTimePreset(state.wazuh.preset || 'shift');
    } else {
      if ($('#wazuh-from')) $('#wazuh-from').value = state.wazuh.from;
      if ($('#wazuh-to')) $('#wazuh-to').value = state.wazuh.to;
      document.querySelectorAll('[data-wazuh-preset]').forEach((btn) => {
        const active = btn.dataset.wazuhPreset === state.wazuh.preset;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    const isCustom = state.wazuh.severityMode === 'custom';
    $('#btn-wazuh-mode-preset')?.classList.toggle('active', !isCustom);
    $('#btn-wazuh-mode-preset')?.setAttribute('aria-pressed', String(!isCustom));
    $('#btn-wazuh-mode-custom')?.classList.toggle('active', isCustom);
    $('#btn-wazuh-mode-custom')?.setAttribute('aria-pressed', String(isCustom));
    if ($('#wazuh-severity-presets')) $('#wazuh-severity-presets').hidden = isCustom;
    if ($('#wazuh-severity-custom')) $('#wazuh-severity-custom').hidden = !isCustom;

    const sevs = state.wazuh.severities || [];
    const allSelected = ['low', 'medium', 'high', 'critical'].every((k) => sevs.includes(k));
    document.querySelectorAll('.wazuh-sev-chip[data-sev]').forEach((btn) => {
      const active = sevs.includes(btn.dataset.sev);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    const allBtn = $('#btn-wazuh-sev-all');
    if (allBtn) {
      allBtn.classList.toggle('active', allSelected);
      allBtn.setAttribute('aria-pressed', String(allSelected));
    }

    if ($('#wazuh-min-level') && $('#wazuh-min-level').value !== String(state.wazuh.minLevel ?? '')) {
      $('#wazuh-min-level').value = state.wazuh.minLevel ?? '';
    }
    if ($('#wazuh-max-level') && $('#wazuh-max-level').value !== String(state.wazuh.maxLevel ?? '')) {
      $('#wazuh-max-level').value = state.wazuh.maxLevel ?? '';
    }
    if ($('#wazuh-agent')) $('#wazuh-agent').value = state.wazuh.agentFilter || '';
    if ($('#wazuh-rule-id')) $('#wazuh-rule-id').value = state.wazuh.ruleId || '';
  }

  function renderWazuhView() {
    const configured = Boolean(state.globalSettings.wazuh?.configured);
    const uncfgEl = $('#wazuh-unconfigured');
    const errEl = $('#wazuh-error');
    const emptyEl = $('#wazuh-empty-state');
    const resEl = $('#wazuh-results');
    const qBtn = $('#btn-wazuh-query');
    const cBtn = $('#btn-wazuh-copy');

    if (uncfgEl) uncfgEl.hidden = configured;
    if (qBtn) {
      qBtn.disabled = state.wazuh.loading;
      qBtn.textContent = state.wazuh.loading ? 'Menghitung…' : 'Hitung Alert';
    }
    if (errEl) {
      errEl.hidden = !state.wazuh.lastError;
      errEl.textContent = state.wazuh.lastError || '';
    }

    const r = state.wazuh.lastResult;
    if (cBtn) cBtn.disabled = !r;
    if (!r) {
      if (resEl) resEl.hidden = true;
      if (emptyEl) emptyEl.hidden = Boolean(state.wazuh.lastError);
      return;
    }

    if (emptyEl) emptyEl.hidden = true;
    if (resEl) resEl.hidden = false;
    if ($('#wazuh-res-severity')) $('#wazuh-res-severity').textContent = r.severitySummary || 'Alert Wazuh';
    if ($('#wazuh-res-total')) $('#wazuh-res-total').textContent = r.formattedFull || String(r.total || 0);
    if ($('#wazuh-res-short')) $('#wazuh-res-short').textContent = r.formattedShort || String(r.total || 0);

    const metaParts = [];
    if (r.range?.from || r.range?.to) {
      metaParts.push(`${r.range.from ? fmtWib(r.range.from) : 'Awal'} → ${r.range.to ? fmtWib(r.range.to) : 'Sekarang'}`);
    }
    if (r.agentFilter) metaParts.push(`Agent: ${r.agentFilter}`);
    if (r.ruleId) metaParts.push(`Rule: ${r.ruleId}`);
    if ($('#wazuh-res-meta')) $('#wazuh-res-meta').textContent = metaParts.join(' · ') || 'Semua waktu';
    if ($('#wazuh-res-scope')) $('#wazuh-res-scope').textContent = r.selectionSummary || r.indexPattern || 'Semua Tenant';
    if ($('#wazuh-res-queried-at')) $('#wazuh-res-queried-at').textContent = r.queriedAt ? `Diperbarui ${fmtWib(r.queriedAt)}` : '';

    const tenantEl = $('#wazuh-tenant-breakdown');
    if (tenantEl) {
      const list = Array.isArray(r.byTenant) ? r.byTenant : [];
      if (!list.length) {
        tenantEl.innerHTML = '<span class="field-hint">Tidak ada breakdown tenant.</span>';
      } else {
        const maxT = Math.max(1, ...list.map((x) => Number(x.count) || 0));
        tenantEl.innerHTML = list.map((item) => {
          const c = Number(item.count) || 0;
          const pct = c > 0 ? Math.max(3, Math.round((c / maxT) * 100)) : 0;
          return `<div class="wazuh-dist-row">
            <div class="wazuh-dist-head">
              <span class="wazuh-rank-key" title="${esc(item.pattern || '')}">${esc(item.name || item.id)}</span>
              <span class="wazuh-rank-val">${esc(item.formattedFull || String(c))} <small class="field-hint">(${esc(item.formattedShort || String(c))})</small></span>
            </div>
            <div class="wazuh-dist-bar"><div class="wazuh-dist-fill is-tenant" style="width:${pct}%"></div></div>
          </div>`;
        }).join('');
      }
    }

    const distEl = $('#wazuh-dist-list');
    if (distEl) {
      const bySev = r.bySeverity || {};
      const rows = [
        { key: 'critical', label: 'Critical (15+)', count: Number(bySev.critical) || 0 },
        { key: 'high', label: 'High (12–14)', count: Number(bySev.high) || 0 },
        { key: 'medium', label: 'Medium (7–11)', count: Number(bySev.medium) || 0 },
        { key: 'low', label: 'Low (0–6)', count: Number(bySev.low) || 0 },
      ];
      const maxVal = Math.max(1, ...rows.map((x) => x.count));
      const fmtNum = (n) => new Intl.NumberFormat('id-ID').format(n);
      distEl.innerHTML = rows.map((row) => {
        const pct = row.count > 0 ? Math.max(3, Math.round((row.count / maxVal) * 100)) : 0;
        return `<div class="wazuh-dist-row">
          <div class="wazuh-dist-head">
            <span class="wazuh-rank-key">${esc(row.label)}</span>
            <span class="wazuh-rank-val">${esc(fmtNum(row.count))}</span>
          </div>
          <div class="wazuh-dist-bar"><div class="wazuh-dist-fill is-${row.key}" style="width:${pct}%"></div></div>
        </div>`;
      }).join('');
    }

    const renderRankList = (el, items, emptyText) => {
      if (!el) return;
      if (!Array.isArray(items) || !items.length) {
        el.innerHTML = `<span class="field-hint">${esc(emptyText)}</span>`;
        return;
      }
      const fmtNum = (n) => new Intl.NumberFormat('id-ID').format(n);
      el.innerHTML = items.map((item) => `
        <div class="wazuh-rank-row">
          <span class="wazuh-rank-key" title="${esc(item.key || '-')}">${esc(item.key || '-')}</span>
          <span class="wazuh-rank-val">${esc(fmtNum(Number(item.count) || 0))}</span>
        </div>`).join('');
    };
    renderRankList($('#wazuh-top-agents'), r.topAgents, 'Tidak ada breakdown agent.');
    renderRankList($('#wazuh-top-rules'), r.topRules, 'Tidak ada breakdown rule.');
  }

  async function fetchWazuhHits() {
    state.wazuh.from = $('#wazuh-from')?.value || state.wazuh.from;
    state.wazuh.to = $('#wazuh-to')?.value || state.wazuh.to;
    state.wazuh.agentFilter = ($('#wazuh-agent')?.value || '').trim();
    state.wazuh.ruleId = ($('#wazuh-rule-id')?.value || '').trim();
    state.wazuh.minLevel = $('#wazuh-min-level')?.value ?? '';
    state.wazuh.maxLevel = $('#wazuh-max-level')?.value ?? '';

    const payload = {
      from: state.wazuh.from,
      to: state.wazuh.to,
      selectionMode: state.wazuh.selectionMode || 'all',
      agentFilter: state.wazuh.agentFilter,
      ruleId: state.wazuh.ruleId,
    };
    if (payload.selectionMode === 'tenants') {
      payload.tenantIds = state.wazuh.selectedTenantIds || [];
    } else if (payload.selectionMode === 'group') {
      payload.groupId = state.wazuh.selectedGroupId || '';
    }
    if (state.wazuh.severityMode === 'custom') {
      payload.minLevel = state.wazuh.minLevel;
      payload.maxLevel = state.wazuh.maxLevel;
    } else {
      payload.severities = state.wazuh.severities;
    }

    state.wazuh.loading = true;
    state.wazuh.lastError = '';
    renderWazuhView();

    try {
      const data = await apiFetch('/api/wazuh/hits', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      state.wazuh.lastResult = data;
      state.wazuh.lastError = '';
    } catch (e) {
      state.wazuh.lastError = e.message || 'Gagal mengambil data hit dari Wazuh Indexer';
    } finally {
      state.wazuh.loading = false;
      renderWazuhView();
    }
  }

  function switchView(view, opts = {}) {
    const allowed = ['queue', 'history', 'approvals', 'stats', 'wazuh', 'settings'];
    state.view = allowed.includes(view) ? view : 'queue';
    const isQueue = state.view === 'queue';
    const isHist = state.view === 'history';
    const isAppr = state.view === 'approvals';
    const isStats = state.view === 'stats';
    const isWazuh = state.view === 'wazuh';
    const isSettings = state.view === 'settings';

    $('#view-queue').hidden = !isQueue;
    $('#view-history').hidden = !isHist;
    $('#view-approvals').hidden = !isAppr;
    if ($('#view-stats')) $('#view-stats').hidden = !isStats;
    if ($('#view-wazuh')) $('#view-wazuh').hidden = !isWazuh;
    $('#view-settings').hidden = !isSettings;

    syncSidebarItemState($('#tab-queue'), isQueue);
    syncSidebarItemState($('#tab-history'), isHist);
    syncSidebarItemState($('#tab-approvals'), isAppr);
    syncSidebarItemState($('#tab-stats'), isStats);
    syncSidebarItemState($('#tab-wazuh'), isWazuh);
    syncSidebarItemState($('#tab-settings'), isSettings);

    if (isMobileViewport()) setSidebarOpen(false);
    closeAllOverflowMenus();
    updateViewHeading();
    renderRejectionBanner();

    if (isHist) {
      state.historyWorkspace = state.activeWorkspace;
      syncHistoryWorkspaceTabs();
      fetchHistory();
    } else if (isAppr) {
      const epEl = $('#appr-endpoint-url');
      if (epEl) epEl.textContent = 'POST ' + approvalEndpointUrl();
      const nameEl = $('#appr-analyst-name');
      if (nameEl && nameEl.value !== state.analystName) nameEl.value = state.analystName;
      syncApprovalFilterControls();
      fetchApprovals(false);
    } else if (isStats) {
      syncStatsControls();
      fetchStats();
    } else if (isWazuh) {
      syncWazuhControls();
      renderWazuhView();
    } else if (isSettings) {
      fillSettingsForm(state.activeWorkspace);
      const epEl = $('#appr-endpoint-url');
      if (epEl) epEl.textContent = 'POST ' + approvalEndpointUrl();
    }
    if (!opts?.skipPersist) persist();
  }

  function updateFormLink() {
    const w = wsState(state.activeWorkspace);
    $('#link-form').href = joinUrl(w.settings.baseUrl, '/form/' + encodeURIComponent(w.settings.formPath));
  }

  function updateStats() {
    const w = wsState(state.activeWorkspace);
    const sJobs = w.serverJobs || [];
    const counts = { done: 0, running: 0, pending: 0, error: 0 };
    for (const c of w.cards) {
      if (c.status === 'done') counts.done++;
      else if (c.status === 'running' || c.status === 'queued') counts.running++;
      else if (c.status === 'error') counts.error++;
      else counts.pending++;
    }
    for (const j of sJobs) {
      if (j.status === 'done') counts.done++;
      else if (j.status === 'running' || j.status === 'queued') counts.running++;
      else if (j.status === 'error' || j.status === 'cancelled') counts.error++;
    }
    for (const [k, v] of Object.entries(counts)) {
      const b = $(`#stats .stat[data-stat="${k}"] b`);
      if (b) b.textContent = String(v);
    }
    const runningStat = $('#stats .stat[data-stat="running"]');
    if (runningStat) runningStat.classList.toggle('is-active', counts.running > 0);
    const errCard = $('#stats .stat[data-stat="error"]');
    if (errCard) errCard.hidden = counts.error === 0;
    $('#tab-queue-count').textContent = String(w.cards.length + sJobs.length);
    $('#empty-state').hidden = (w.cards.length + sJobs.length) > 0;
    updateWorkspaceBadges();
  }

  function closeAllOverflowMenus() {
    document.querySelectorAll('.overflow-popover').forEach((pop) => {
      pop.hidden = true;
    });
    document.querySelectorAll('.overflow-trigger').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
    });
  }

  function updateToolbar() {
    const ws = state.activeWorkspace;
    const w = wsState(ws);
    const eligible = w.cards.filter((c) => c.status === 'idle' || c.status === 'error' || c.status === 'queued');
    const anyBusy = w.cards.some((c) => c.busy);
    const anyServerBusy = (w.serverJobs || []).some((j) => j.status === 'queued' || j.status === 'running');
    $('#btn-submit-all').disabled = w.submitAllRunning || anyBusy || !eligible.length;
    $('#btn-submit-all').className = 'btn ' + (ws !== 'soc' && w.activeMode === 'repeating' ? 'amber' : 'accent');
    $('#btn-submit-all-label').textContent = (ws !== 'soc' && w.activeMode === 'repeating')
      ? `Jalankan Repeat (${eligible.length})`
      : `Kirim Semua (${eligible.length})`;
    const hasRunning = w.submitAllRunning || anyBusy || anyServerBusy;
    $('#btn-cancel').hidden = !hasRunning;
    const anyExpanded = w.cards.some((c) => !c.collapsed);
    $('#btn-toggle-all').textContent = anyExpanded ? 'Tutup semua' : 'Buka semua';
    const doneCount = w.cards.filter((c) => c.status === 'done').length;
    const clearDoneBtn = $('#btn-clear-done');
    if (clearDoneBtn) {
      clearDoneBtn.hidden = doneCount === 0;
      clearDoneBtn.textContent = `Hapus selesai (${doneCount})`;
    }
    const queueDivider = $('#queue-more-divider');
    if (queueDivider) queueDivider.hidden = doneCount === 0;
    const queueDot = $('#queue-more-dot');
    if (queueDot) queueDot.hidden = !hasRunning;
  }

  function toast(opts) {
    const wrap = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast ' + (opts.type || 'info');
    if (opts.type === 'error') el.setAttribute('role', 'alert');
    const bodyHtml = opts.body ? `<div class="toast-body">${esc(opts.body)}</div>` : '';
    if (opts.actionLabel && typeof opts.onAction === 'function') {
      el.innerHTML = `<div class="toast-row"><div><div class="toast-title">${esc(opts.title || '')}</div>${bodyHtml}</div><button class="toast-action" type="button">${esc(opts.actionLabel)}</button></div>`;
      $('.toast-action', el).addEventListener('click', (e) => {
        e.stopPropagation();
        opts.onAction();
        el.remove();
      });
    } else {
      el.innerHTML = `<div class="toast-title">${esc(opts.title || '')}</div>` + bodyHtml;
    }
    el.addEventListener('click', () => el.remove());
    wrap.appendChild(el);
    setTimeout(() => el.remove(), opts.actionLabel ? 6500 : 5500);
  }

  /* ---------------- Event Binding & Init ---------------- */

  function bindEvents() {
    $('#ws-asoc').addEventListener('click', () => switchWorkspace('asoc'));
    $('#ws-soc').addEventListener('click', () => switchWorkspace('soc'));
    $('#ws-poc')?.addEventListener('click', () => switchWorkspace('poc'));

    $('#tab-queue').addEventListener('click', () => switchView('queue'));
    $('#tab-history').addEventListener('click', () => switchView('history'));
    $('#tab-approvals').addEventListener('click', () => switchView('approvals'));
    $('#tab-stats')?.addEventListener('click', () => switchView('stats'));
    $('#tab-wazuh')?.addEventListener('click', () => switchView('wazuh'));
    $('#tab-settings').addEventListener('click', () => switchView('settings'));

    document.querySelectorAll('[data-wazuh-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyWazuhTimePreset(btn.dataset.wazuhPreset || 'shift');
      });
    });
    $('#wazuh-from')?.addEventListener('change', (e) => {
      state.wazuh.from = e.target.value;
      state.wazuh.preset = 'custom';
      syncWazuhControls();
    });
    $('#wazuh-to')?.addEventListener('change', (e) => {
      state.wazuh.to = e.target.value;
      state.wazuh.preset = 'custom';
      syncWazuhControls();
    });
    $('#btn-wazuh-mode-preset')?.addEventListener('click', () => {
      state.wazuh.severityMode = 'preset';
      syncWazuhControls();
    });
    $('#btn-wazuh-mode-custom')?.addEventListener('click', () => {
      state.wazuh.severityMode = 'custom';
      syncWazuhControls();
    });
    document.querySelectorAll('.wazuh-sev-chip[data-sev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.sev;
        const cur = new Set(state.wazuh.severities || []);
        if (cur.has(key)) {
          if (cur.size > 1) cur.delete(key);
        } else {
          cur.add(key);
        }
        state.wazuh.severities = Array.from(cur);
        syncWazuhControls();
      });
    });
    $('#btn-wazuh-sev-all')?.addEventListener('click', () => {
      state.wazuh.severities = ['low', 'medium', 'high', 'critical'];
      syncWazuhControls();
    });
    $('#btn-wazuh-query')?.addEventListener('click', () => fetchWazuhHits());
    $('#btn-wazuh-open-settings')?.addEventListener('click', () => {
      state.settingsTab = 'wazuh';
      switchView('settings');
      setTimeout(() => $('#set-wazuh-url')?.focus(), 60);
    });
    $('#btn-wazuh-manage-indexers')?.addEventListener('click', () => {
      state.settingsTab = 'wazuh';
      switchView('settings');
    });
    $('#btn-settings-open-wazuh')?.addEventListener('click', () => switchView('wazuh'));

    document.querySelectorAll('.settings-nav-item[data-settings-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
    });
    document.querySelectorAll('[data-mirror-ws]').forEach((btn) => {
      btn.addEventListener('click', () => fillSettingsForm(btn.dataset.mirrorWs));
    });
    $('#view-settings')?.addEventListener('input', () => setSettingsDirty(true));
    $('#view-settings')?.addEventListener('change', () => setSettingsDirty(true));

    $('#btn-add-wazuh-indexer')?.addEventListener('click', () => {
      addWazuhIndexerRow({ id: '', name: '', pattern: '' });
      setSettingsDirty(true);
    });
    $('#btn-reset-wazuh-indexers')?.addEventListener('click', () => {
      renderWazuhTenantIndexersList(WAZUH_DEFAULT_INDEXERS_CLIENT);
      setSettingsDirty(true);
      toast({ type: 'info', title: 'Daftar indexer di-reset ke 6 default', body: 'Klik Simpan & Sinkronkan Server untuk menyimpan.' });
    });

    $('#btn-add-wazuh-group-settings')?.addEventListener('click', () => {
      state.wazuh.settingsGroupEditor = { open: true, editingId: null, name: '', memberIds: [] };
      renderWazuhSettingsGroupEditor();
      $('#wazuh-settings-group-name')?.focus();
    });
    $('#btn-wazuh-settings-group-cancel')?.addEventListener('click', () => {
      state.wazuh.settingsGroupEditor.open = false;
      renderWazuhSettingsGroupEditor();
    });
    $('#btn-wazuh-settings-group-save')?.addEventListener('click', async () => {
      const name = ($('#wazuh-settings-group-name')?.value || '').trim();
      const memberIds = state.wazuh.settingsGroupEditor.memberIds || [];
      if (!name) {
        toast({ type: 'error', title: 'Nama grup wajib diisi' });
        return;
      }
      if (!memberIds.length) {
        toast({ type: 'error', title: 'Pilih minimal 1 tenant anggota grup' });
        return;
      }
      const curGroups = getWazuhTenantGroups().map((g) => ({ ...g }));
      const edId = state.wazuh.settingsGroupEditor.editingId;
      const next = edId
        ? curGroups.map((g) => (g.id === edId ? { ...g, name, tenantIds: memberIds } : g))
        : [...curGroups, { name, tenantIds: memberIds }];
      try {
        await saveWazuhGroupChanges(next, { syncIndexersFromDom: true });
        state.wazuh.settingsGroupEditor.open = false;
        renderWazuhSettingsGroupEditor();
        toast({ type: 'success', title: edId ? 'Grup Wazuh diperbarui' : 'Grup Wazuh dibuat' });
      } catch (e) {
        toast({ type: 'error', title: 'Gagal menyimpan grup', body: e.message });
      }
    });

    document.querySelectorAll('[data-wazuh-sel-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.wazuh.selectionMode = btn.dataset.wazuhSelMode || 'all';
        syncWazuhControls();
      });
    });
    $('#btn-wazuh-tenants-all')?.addEventListener('click', () => {
      state.wazuh.selectedTenantIds = getWazuhTenantIndexers().map((t) => t.id);
      syncWazuhControls();
    });
    $('#btn-wazuh-tenants-clear')?.addEventListener('click', () => {
      const first = getWazuhTenantIndexers()[0];
      state.wazuh.selectedTenantIds = first ? [first.id] : [];
      syncWazuhControls();
    });

    $('#btn-wazuh-new-group')?.addEventListener('click', () => {
      state.wazuh.inlineGroupEditor = { open: true, editingId: null, name: '', memberIds: [] };
      renderWazuhInlineGroupComposer();
      $('#wazuh-inline-group-name')?.focus();
    });
    $('#btn-wazuh-edit-group')?.addEventListener('click', () => {
      const g = getWazuhTenantGroups().find((x) => x.id === state.wazuh.selectedGroupId);
      if (!g) return;
      state.wazuh.inlineGroupEditor = { open: true, editingId: g.id, name: g.name, memberIds: [...(g.tenantIds || [])] };
      renderWazuhInlineGroupComposer();
      $('#wazuh-inline-group-name')?.focus();
    });
    $('#btn-wazuh-inline-group-cancel')?.addEventListener('click', () => {
      state.wazuh.inlineGroupEditor.open = false;
      renderWazuhInlineGroupComposer();
    });
    $('#btn-wazuh-inline-group-save')?.addEventListener('click', async () => {
      const name = ($('#wazuh-inline-group-name')?.value || '').trim();
      const memberIds = state.wazuh.inlineGroupEditor.memberIds || [];
      if (!name) {
        toast({ type: 'error', title: 'Nama grup wajib diisi' });
        return;
      }
      if (!memberIds.length) {
        toast({ type: 'error', title: 'Pilih minimal 1 tenant anggota grup' });
        return;
      }
      const curGroups = getWazuhTenantGroups().map((g) => ({ ...g }));
      const edId = state.wazuh.inlineGroupEditor.editingId;
      const next = edId
        ? curGroups.map((g) => (g.id === edId ? { ...g, name, tenantIds: memberIds } : g))
        : [...curGroups, { name, tenantIds: memberIds }];
      try {
        const resp = await saveWazuhGroupChanges(next);
        const savedGroups = resp?.settings?.wazuh?.tenantGroups || getWazuhTenantGroups();
        const savedTarget = savedGroups.find((g) => (edId ? g.id === edId : g.name.toLowerCase() === name.toLowerCase()));
        if (savedTarget) state.wazuh.selectedGroupId = savedTarget.id;
        state.wazuh.inlineGroupEditor.open = false;
        syncWazuhControls();
        toast({ type: 'success', title: edId ? 'Grup diperbarui' : 'Grup dibuat' });
      } catch (e) {
        toast({ type: 'error', title: 'Gagal menyimpan grup', body: e.message });
      }
    });
    $('#btn-wazuh-inline-group-delete')?.addEventListener('click', async () => {
      const edId = state.wazuh.inlineGroupEditor.editingId;
      if (!edId) return;
      const next = getWazuhTenantGroups().filter((g) => g.id !== edId);
      try {
        await saveWazuhGroupChanges(next);
        if (state.wazuh.selectedGroupId === edId) state.wazuh.selectedGroupId = '';
        state.wazuh.inlineGroupEditor.open = false;
        syncWazuhControls();
        toast({ type: 'info', title: 'Grup dihapus' });
      } catch (e) {
        toast({ type: 'error', title: 'Gagal menghapus grup', body: e.message });
      }
    });

    $('#btn-wazuh-copy')?.addEventListener('click', async () => {
      const r = state.wazuh.lastResult;
      if (!r) return;
      const rangeStr = `${r.range?.from ? fmtWib(r.range.from) : '-'} s/d ${r.range?.to ? fmtWib(r.range.to) : '-'}`;
      const perTenant = Array.isArray(r.byTenant) && r.byTenant.length > 1
        ? ` | Rincian: ${r.byTenant.map((t) => `${t.name} ${t.formattedFull}`).join(', ')}`
        : '';
      const text = `Wazuh Alert Hit (${r.selectionSummary || 'Semua Tenant'}): ${r.formattedFull} (${r.formattedShort}) | Severity: ${r.severitySummary} | Periode: ${rangeStr}${perTenant}${r.agentFilter ? ' | Agent: ' + r.agentFilter : ''}${r.ruleId ? ' | Rule: ' + r.ruleId : ''}`;
      try {
        await navigator.clipboard.writeText(text);
        toast({ type: 'success', title: 'Ringkasan disalin', body: text });
      } catch {
        toast({ type: 'info', title: 'Ringkasan Wazuh Hit', body: text });
      }
    });
    $('#btn-test-wazuh')?.addEventListener('click', async () => {
      const statusEl = $('#wazuh-test-status');
      if (statusEl) statusEl.textContent = 'Menguji koneksi Wazuh Indexer…';
      try {
        const resp = await apiFetch('/api/wazuh/test', {
          method: 'POST',
          body: JSON.stringify({
            indexerUrl: ($('#set-wazuh-url')?.value || '').trim(),
            indexPattern: ($('#set-wazuh-index-pattern')?.value || '').trim() || 'wazuh-alerts-*',
            username: ($('#set-wazuh-username')?.value || '').trim(),
            password: $('#set-wazuh-password')?.value || '',
            verifyTls: Boolean($('#set-wazuh-verify-tls')?.checked),
          }),
        });
        if (statusEl) statusEl.textContent = `Terhubung (${resp.indexPattern}: ${resp.formattedFull} total alert)`;
        toast({ type: 'success', title: 'Koneksi Wazuh berhasil', body: `Indeks ${resp.indexPattern} merespons (${resp.formattedFull} total alert).` });
      } catch (e) {
        if (statusEl) statusEl.textContent = `Gagal: ${e.message}`;
        toast({ type: 'error', title: 'Koneksi Wazuh gagal', body: e.message });
      }
    });
    $('#nav-users')?.addEventListener('click', () => {
      if (isMobileViewport()) setSidebarOpen(false);
      openUserModal('users');
    });
    $('#btn-sidebar-toggle')?.addEventListener('click', toggleSidebar);
    $('#sidebar-backdrop')?.addEventListener('click', () => setSidebarOpen(false));
    window.addEventListener('resize', () => {
      const shell = $('#app-shell');
      const btn = $('#btn-sidebar-toggle');
      if (!isMobileViewport()) {
        shell?.classList.remove('sidebar-open');
        if ($('#sidebar-backdrop')) $('#sidebar-backdrop').hidden = true;
        if (btn) btn.setAttribute('aria-expanded', String(!shell?.classList.contains('sidebar-collapsed')));
      } else if (btn) {
        btn.setAttribute('aria-expanded', String(Boolean(shell?.classList.contains('sidebar-open'))));
      }
    });

    $('#btn-refresh-shared').addEventListener('click', () => fetchSharedState(false));
    $('#btn-toggle-shared-tickets')?.addEventListener('click', () => {
      const ticketsEl = $('#shared-tickets');
      const btn = $('#btn-toggle-shared-tickets');
      const lbl = $('#shared-tickets-count-label');
      if (!ticketsEl || !btn) return;
      const expanded = ticketsEl.classList.toggle('is-expanded');
      btn.setAttribute('aria-expanded', String(expanded));
      if (lbl) lbl.textContent = expanded ? 'Ringkas' : `${btn.dataset.count || 0} tenant`;
    });

    $('#btn-settings')?.addEventListener('click', () => switchView('settings'));
    $('#set-ws-asoc').addEventListener('click', () => fillSettingsForm('asoc'));
    $('#set-ws-soc').addEventListener('click', () => fillSettingsForm('soc'));
    $('#set-ws-poc')?.addEventListener('click', () => fillSettingsForm('poc'));

    $('#btn-base-from-page').addEventListener('click', () => { $('#set-base-url').value = guessBaseUrl(); });
    $('#set-public-url')?.addEventListener('input', (e) => {
      const epEl = $('#appr-endpoint-url');
      if (epEl) epEl.textContent = 'POST ' + approvalEndpointUrl(e.target.value);
    });
    $('#btn-add-tenant').addEventListener('click', () => addTenantSettingsRow('', ''));
    $('#btn-save-settings').addEventListener('click', saveSettings);
    $('#btn-close-settings').addEventListener('click', () => switchView('queue'));
    $('#btn-reset-settings').addEventListener('click', async () => {
      const ws = state.settingsWorkspace;
      try {
        const resp = await apiFetch('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ workspace: ws, resetWorkspace: true }),
        });
        wsState(ws).settings = buildDefaultSettings(ws);
        if (resp?.settings) applyServerSettingsPayload(resp.settings);
        fillSettingsForm(ws);
        toast({ type: 'info', title: `Pengaturan ${WORKSPACE_META[ws].code} dikembalikan ke default server` });
      } catch (e) {
        wsState(ws).settings = buildDefaultSettings(ws);
        fillSettingsForm(ws);
        toast({ type: 'info', title: `Pengaturan lokal ${WORKSPACE_META[ws].code} di-reset`, body: e.message });
      }
    });
    $('#btn-clear-all').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const ws = state.settingsWorkspace;
      const meta = WORKSPACE_META[ws];
      if (btn.dataset.confirm !== '1') {
        btn.dataset.confirm = '1';
        btn.textContent = `Klik lagi untuk hapus semua kartu ${meta.code}`;
        clearTimeout(btn._confirmTimer);
        btn._confirmTimer = setTimeout(() => {
          delete btn.dataset.confirm;
          btn.textContent = `Hapus semua kartu ${WORKSPACE_META[state.settingsWorkspace].code}`;
        }, 4000);
        return;
      }
      delete btn.dataset.confirm;
      clearTimeout(btn._confirmTimer);
      btn.textContent = `Hapus semua kartu ${meta.code}`;

      const w = wsState(ws);
      w.submitAllRunning = false;
      for (const c of w.cards) {
        if (c.busy && c.abort) c.abort.abort();
      }
      w.cards = [newCard({}, ws)];
      if (ws === state.activeWorkspace) {
        renderAllCards();
      } else {
        updateWorkspaceBadges();
      }
      persist();
      toast({ type: 'info', title: `Semua kartu ${meta.code} dibersihkan`, body: 'Satu form kosong baru telah disiapkan.' });
    });

    $('#mode-reporting').addEventListener('click', () => setActiveMode('reporting'));
    $('#mode-repeating').addEventListener('click', () => setActiveMode('repeating'));
    $('#gpu-a30')?.addEventListener('click', () => switchGpuRoute('a30'));
    $('#gpu-gtx')?.addEventListener('click', () => switchGpuRoute('gtx'));

    document.querySelectorAll('.preset-btn[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = REPEAT_PRESETS[btn.dataset.preset];
        if (!p) return;
        wsState('asoc').repeatOptions = clone(p);
        syncRepeatPanelInputs();
        applyRepeatOptionsToIdleCards();
      });
    });

    const bindRepeatCheck = (id, key) => {
      $(id).addEventListener('change', (e) => {
        wsState('asoc').repeatOptions[key] = e.target.checked;
        updateRepeatDependencyHint();
        applyRepeatOptionsToIdleCards();
      });
    };
    bindRepeatCheck('#rep-create-iris', 'createIrisCase');
    bindRepeatCheck('#rep-update-iris', 'updateIrisSummary');
    bindRepeatCheck('#rep-approval', 'requireApproval');
    bindRepeatCheck('#rep-email', 'sendEmailPdf');
    bindRepeatCheck('#rep-gdoc', 'uploadGdoc');
    bindRepeatCheck('#rep-sheet', 'appendSheet');
    bindRepeatCheck('#rep-md', 'returnMarkdown');

    const addFormAction = () => {
      const ws = state.activeWorkspace;
      const w = wsState(ws);
      const card = newCard({}, ws);
      w.cards.push(card);
      $('#cards').appendChild(buildCardElement(card));
      updateStats();
      updateToolbar();
      flushPersist();
    };
    $('#btn-add').addEventListener('click', addFormAction);
    $('#btn-add-empty').addEventListener('click', addFormAction);
    $('#btn-submit-all').addEventListener('click', submitAll);
    $('#btn-cancel').addEventListener('click', cancelAll);
    $('#btn-toggle-all').addEventListener('click', () => {
      const w = wsState(state.activeWorkspace);
      const collapse = w.cards.some((c) => !c.collapsed);
      for (const c of w.cards) {
        c.collapsed = collapse;
        syncCardTextareas(c);
        refreshCard(c);
      }
      updateToolbar();
      persist();
    });
    $('#btn-clear-done').addEventListener('click', () => {
      const ws = state.activeWorkspace;
      const w = wsState(ws);
      const before = w.cards.length;
      w.cards = w.cards.filter((c) => c.status !== 'done');
      if (!w.cards.length) w.cards.push(newCard({}, ws));
      renderAllCards();
      flushPersist();
      const removed = before - w.cards.length;
      if (removed > 0) {
        toast({ type: 'info', title: `${removed} kartu selesai dibersihkan` });
      }
    });

    $('#hist-ws-asoc').addEventListener('click', () => {
      state.historyWorkspace = 'asoc';
      syncHistoryWorkspaceTabs();
      fetchHistory();
    });
    $('#hist-ws-soc').addEventListener('click', () => {
      state.historyWorkspace = 'soc';
      syncHistoryWorkspaceTabs();
      fetchHistory();
    });
    $('#hist-ws-poc')?.addEventListener('click', () => {
      state.historyWorkspace = 'poc';
      syncHistoryWorkspaceTabs();
      fetchHistory();
    });

    let searchTimer = null;
    $('#hist-search').addEventListener('input', () => {
      syncHistoryFilterResetBtn();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(fetchHistory, 200);
    });
    $('#hist-filter-tenant').addEventListener('change', () => {
      syncHistoryFilterResetBtn();
      fetchHistory();
    });
    $('#hist-filter-mode').addEventListener('change', () => {
      syncHistoryFilterResetBtn();
      fetchHistory();
    });
    $('#hist-btn-today')?.addEventListener('click', () => {
      state.historyDatePreset = state.historyDatePreset === 'today' ? 'all' : 'today';
      syncHistoryDateControls();
      syncHistoryFilterResetBtn();
      fetchHistory();
    });
    $('#hist-filter-date')?.addEventListener('change', (e) => {
      state.historyDatePreset = e.target.value || 'all';
      syncHistoryDateControls();
      syncHistoryFilterResetBtn();
      fetchHistory();
    });
    $('#hist-filter-creator')?.addEventListener('change', (e) => {
      state.historyCreatorFilter = e.target.value || '';
      syncHistoryFilterResetBtn();
      fetchHistory();
    });
    $('#btn-hist-reset-filters')?.addEventListener('click', () => {
      if ($('#hist-search')) $('#hist-search').value = '';
      if ($('#hist-filter-tenant')) $('#hist-filter-tenant').value = '';
      if ($('#hist-filter-mode')) $('#hist-filter-mode').value = '';
      state.historyDatePreset = 'all';
      state.historyCreatorFilter = '';
      syncHistoryDateControls();
      syncHistoryFilterResetBtn();
      fetchHistory();
    });

    document.querySelectorAll('[data-stats-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.statsPeriod = btn.dataset.statsPeriod || 'today';
        syncStatsControls();
        fetchStats();
      });
    });
    document.querySelectorAll('[data-stats-ws]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.statsWorkspace = btn.dataset.statsWs || 'all';
        syncStatsControls();
        fetchStats();
      });
    });
    document.querySelectorAll('[data-lb-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.statsLeaderboardSort = btn.dataset.lbSort || 'alerts';
        syncStatsControls();
        renderStatsView();
      });
    });
    $('#btn-stats-refresh')?.addEventListener('click', fetchStats);
    $('#btn-stats-see-history')?.addEventListener('click', () => switchView('history'));
    $('#stats-mini-periods')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mini-period]');
      if (!btn) return;
      state.statsPeriod = btn.dataset.miniPeriod || 'today';
      syncStatsControls();
      fetchStats();
    });
    const wireDoubleConfirm = (btnEl, confirmLabel, onConfirm) => {
      if (!btnEl) return;
      const defaultLabel = btnEl.textContent;
      let timer = null;
      btnEl.addEventListener('click', async () => {
        if (btnEl.dataset.armed !== '1') {
          btnEl.dataset.armed = '1';
          btnEl.textContent = confirmLabel;
          clearTimeout(timer);
          timer = setTimeout(() => {
            btnEl.dataset.armed = '0';
            btnEl.textContent = defaultLabel;
          }, 5000);
          return;
        }
        clearTimeout(timer);
        btnEl.dataset.armed = '0';
        btnEl.textContent = defaultLabel;
        await onConfirm();
      });
    };

    $('#btn-hist-refresh').addEventListener('click', fetchHistory);
    wireDoubleConfirm($('#btn-hist-clear'), 'Klik lagi untuk Kosongkan Riwayat', async () => {
      try {
        const ws = state.historyWorkspace || 'all';
        const res = await apiFetch('/api/history?workspace=' + encodeURIComponent(ws), { method: 'DELETE' });
        await fetchHistory();
        fetchSharedState(true);
        toast({
          type: 'info',
          title: 'Riwayat dikosongkan',
          body: `${res.deletedCount || 0} entri riwayat (${String(ws).toUpperCase()}) dihapus.`,
        });
      } catch (e) {
        toast({ type: 'error', title: 'Gagal mengosongkan riwayat', body: e.message });
      }
    });

    const wireOverflowMenu = (triggerSel, popoverSel) => {
      const trigger = $(triggerSel);
      const popover = $(popoverSel);
      if (!trigger || !popover) return;
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = Boolean(popover.hidden);
        closeAllOverflowMenus();
        popover.hidden = !willOpen;
        trigger.setAttribute('aria-expanded', String(willOpen));
      });
      popover.addEventListener('click', (e) => {
        const item = e.target?.closest?.('.overflow-item');
        if (!item) return;
        if (item.dataset.armed === '1') return;
        closeAllOverflowMenus();
      });
    };
    wireOverflowMenu('#btn-queue-more', '#queue-more-popover');
    wireOverflowMenu('#btn-hist-more', '#hist-more-popover');
    document.addEventListener('click', (e) => {
      if (!e.target?.closest?.('.overflow-menu-wrap')) {
        closeAllOverflowMenus();
      }
    });

    document.querySelectorAll('.appr-status-btn[data-appr-status]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.approvalStatusFilter = btn.dataset.apprStatus || 'pending';
        syncApprovalFilterControls();
        fetchApprovals(false);
      });
    });

    let apprSearchTimer = null;
    $('#appr-search').addEventListener('input', () => {
      clearTimeout(apprSearchTimer);
      apprSearchTimer = setTimeout(() => fetchApprovals(false), 200);
    });

    const filterPopover = $('#appr-filter-popover');
    const filterMenuBtn = $('#btn-appr-filter-menu');
    const setFilterPopoverOpen = (open) => {
      if (!filterPopover || !filterMenuBtn) return;
      const isOpen = Boolean(open);
      filterPopover.hidden = !isOpen;
      filterMenuBtn.setAttribute('aria-expanded', String(isOpen));
    };
    filterMenuBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      setFilterPopoverOpen(Boolean(filterPopover?.hidden));
    });
    $('#btn-appr-filter-close')?.addEventListener('click', () => setFilterPopoverOpen(false));
    document.addEventListener('click', (e) => {
      if (!filterPopover || filterPopover.hidden) return;
      if (!e.target?.closest?.('.appr-filter-popover-wrap')) {
        setFilterPopoverOpen(false);
      }
    });

    const SORT_TOGGLE_BY_FIELD = {
      time: { default: 'newest', flip: { newest: 'oldest', oldest: 'newest' } },
      case: { default: 'case_desc', flip: { case_desc: 'case_asc', case_asc: 'case_desc' } },
      sev: { default: 'sev_desc', flip: { sev_desc: 'sev_asc', sev_asc: 'sev_desc' } },
    };

    document.querySelectorAll('#appr-sort-chips [data-sort-field]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.sortField || 'time';
        const spec = SORT_TOGGLE_BY_FIELD[f] || SORT_TOGGLE_BY_FIELD.time;
        state.approvalSort = spec.flip[state.approvalSort] || spec.default;
        syncApprovalFilterControls();
        flushPersist();
        fetchApprovals(false);
      });
    });

    document.querySelectorAll('#appr-ws-chips [data-ws-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.approvalWorkspaceFilter = btn.dataset.wsFilter || 'all';
        syncApprovalFilterControls();
        fetchApprovals(false);
      });
    });

    document.querySelectorAll('#appr-sev-chips [data-sev-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.approvalSeverityFilter = btn.dataset.sevFilter || '';
        syncApprovalFilterControls();
        fetchApprovals(false);
      });
    });

    document.querySelectorAll('#appr-class-chips [data-class-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.approvalClassificationFilter = btn.dataset.classFilter || '';
        syncApprovalFilterControls();
        flushPersist();
        fetchApprovals(false);
      });
    });

    $('#appr-filter-creator')?.addEventListener('change', (e) => {
      state.approvalCreatorFilter = e.target.value || '';
      syncApprovalFilterControls();
      fetchApprovals(false);
    });
    $('#btn-appr-others-only')?.addEventListener('click', () => {
      state.approvalCreatorFilter = state.approvalCreatorFilter === 'others' ? '' : 'others';
      syncApprovalFilterControls();
      fetchApprovals(false);
    });
    $('#btn-appr-filter-reset')?.addEventListener('click', () => {
      state.approvalWorkspaceFilter = 'all';
      state.approvalSeverityFilter = '';
      state.approvalClassificationFilter = '';
      state.approvalCreatorFilter = '';
      state.approvalSort = 'newest';
      syncApprovalFilterControls();
      flushPersist();
      fetchApprovals(false);
    });
    $('#btn-appr-quick-sort')?.addEventListener('click', () => {
      const toggleMap = {
        newest: 'oldest',
        oldest: 'newest',
        case_desc: 'case_asc',
        case_asc: 'case_desc',
        sev_desc: 'sev_asc',
        sev_asc: 'sev_desc',
      };
      state.approvalSort = toggleMap[state.approvalSort] || 'oldest';
      syncApprovalFilterControls();
      flushPersist();
      fetchApprovals(false);
    });
    $('#btn-appr-refresh').addEventListener('click', () => fetchApprovals(false));

    const openQueuePurgeModal = () => {
      const ws = state.activeWorkspace;
      const w = wsState(ws);
      const srvCount = (w.serverJobs || []).length;
      const localCount = w.cards.length;
      openPurgeModal({
        scope: 'queue',
        title: `Purge Antrian (${WORKSPACE_META[ws].code})`,
        summary1: `${srvCount} proses/antrean server & ${localCount} kartu draft di ${WORKSPACE_META[ws].code} akan dihentikan paksa dan dihapus.`,
        summary2: `Seluruh job antrean di workspace ${WORKSPACE_META[ws].code} (termasuk yang sedang diproses server) akan dihentikan paksa dan dihapus permanen.`,
        expectedPhrase: 'PURGE ANTRIAN',
        onExecute: async (confirmPhrase) => {
          const res = await apiFetch('/api/queue/purge', {
            method: 'POST',
            body: JSON.stringify({ workspace: ws, confirmPhrase }),
          });
          w.submitAllRunning = false;
          for (const c of w.cards) {
            if (c.busy && c.abort) c.abort.abort();
          }
          w.cards = [newCard({}, ws)];
          await fetchServerQueue(true);
          renderAllCards();
          flushPersist();
          toast({
            type: 'info',
            title: `Purge Antrian ${WORKSPACE_META[ws].code} selesai`,
            body: `${res.purgedCount || 0} job antrean dihentikan dan dihapus.`,
          });
        },
      });
    };

    const openApprovalPurgeModal = () => {
      const ws = state.approvalWorkspaceFilter || 'all';
      const st = state.approvalStatusFilter || 'all';
      const wsLabel = ws === 'all' ? 'SEMUA workspace' : ws.toUpperCase();
      openPurgeModal({
        scope: 'approvals',
        title: `Purge Approval (${wsLabel})`,
        summary1: `Data approval (filter status: ${st}, workspace: ${wsLabel}) akan dihapus secara permanen dari Diptera.`,
        summary2: `Tindakan ini menghapus data approval (${st} · ${wsLabel}) secara permanen dan membatalkan eksekusi tunggu terkait jika ada.`,
        expectedPhrase: 'PURGE APPROVAL',
        onExecute: async (confirmPhrase) => {
          const res = await apiFetch('/api/approvals/purge', {
            method: 'POST',
            body: JSON.stringify({ workspace: ws, status: st, confirmPhrase }),
          });
          await fetchApprovals(true, { notifyNew: false });
          fetchSharedState(true);
          toast({
            type: 'info',
            title: 'Purge Approval selesai',
            body: `${res.purgedCount || 0} item approval dihapus permanen.`,
          });
        },
      });
    };

    $('#btn-queue-purge')?.addEventListener('click', openQueuePurgeModal);
    $('#btn-appr-purge')?.addEventListener('click', openApprovalPurgeModal);
    $('#btn-close-purge-modal')?.addEventListener('click', closePurgeModal);
    $('#btn-purge-cancel-1')?.addEventListener('click', closePurgeModal);
    $('#purge-modal')?.addEventListener('click', (e) => {
      if (e.target === $('#purge-modal')) closePurgeModal();
    });
    $('#btn-purge-next-1')?.addEventListener('click', () => setPurgeStep(2));
    $('#btn-purge-back-2')?.addEventListener('click', () => setPurgeStep(1));
    $('#btn-purge-next-2')?.addEventListener('click', () => setPurgeStep(3));
    $('#btn-purge-back-3')?.addEventListener('click', () => setPurgeStep(2));
    $('#purge-phrase-input')?.addEventListener('input', (e) => {
      const expected = state.purgeModal?.expectedPhrase || 'PURGE';
      const match = String(e.target.value || '').trim() === expected;
      if ($('#btn-purge-exec')) $('#btn-purge-exec').disabled = !match;
      showInlineMsg($('#purge-err'), '', '');
    });
    $('#btn-purge-exec')?.addEventListener('click', executePurgeModal);
    $('#btn-copy-appr-url').addEventListener('click', () => copyText(approvalEndpointUrl(), 'Endpoint Approval'));
    let apprAnalystTimer = null;
    $('#appr-analyst-name').addEventListener('input', (e) => {
      state.analystName = e.target.value;
      persist();
      renderApprovalCreatorOptions();
      if (state.view === 'approvals' && (state.approvalCreatorFilter === 'others' || state.approvalCreatorFilter === 'me')) {
        clearTimeout(apprAnalystTimer);
        apprAnalystTimer = setTimeout(() => fetchApprovals(true, { notifyNew: false }), 250);
      }
    });
    $('#btn-rejection-open-tab').addEventListener('click', () => {
      state.approvalStatusFilter = 'denied';
      switchView('approvals');
    });
    $('#btn-rejection-dismiss').addEventListener('click', () => {
      state.rejectionDismissedSig = state.lastRejectionBannerSig;
      $('#rejection-banner').hidden = true;
    });

    $('#login-form')?.addEventListener('submit', handleLoginSubmit);
    authVisualMode = loadAuthVisualMode();
    initAuthFly3D();
    setAuthVisualMode(authVisualMode, false);
    $("#btn-auth-mode-3d")?.addEventListener("click", () => setAuthVisualMode("3d", true));
    $("#btn-auth-mode-2d")?.addEventListener("click", () => setAuthVisualMode("2d", true));
    $('#btn-toggle-login-pw')?.addEventListener('click', () => {
      const inp = $('#login-password');
      const btn = $('#btn-toggle-login-pw');
      if (!inp || !btn) return;
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Sembunyikan password' : 'Tampilkan password');
    });
    $('#btn-logout')?.addEventListener('click', handleLogout);
    $('#btn-user-modal')?.addEventListener('click', () => openUserModal('account'));
    $('#btn-open-user-modal-from-settings')?.addEventListener('click', () => {
      openUserModal(state.currentUser?.role === 'admin' ? 'users' : 'account');
    });
    $('#btn-close-user-modal')?.addEventListener('click', closeUserModal);
    $('#user-modal')?.addEventListener('click', (e) => {
      if (e.target === $('#user-modal')) closeUserModal();
    });
    $('#um-tab-account')?.addEventListener('click', () => switchUserModalTab('account'));
    $('#um-tab-users')?.addEventListener('click', () => switchUserModalTab('users'));
    $('#btn-avatar-upload')?.addEventListener('click', () => $('#avatar-file-input')?.click());
    $('#avatar-file-input')?.addEventListener('change', handleAvatarFileSelected);
    $('#btn-avatar-remove')?.addEventListener('click', handleAvatarRemove);
    $('#form-change-pw')?.addEventListener('submit', handleChangeOwnPassword);
    $('#form-create-user')?.addEventListener('submit', handleCreateUser);
    $('#btn-reset-pw-confirm')?.addEventListener('click', handleAdminResetPwSubmit);
    $('#btn-reset-pw-cancel')?.addEventListener('click', () => {
      if ($('#admin-reset-pw-box')) $('#admin-reset-pw-box').hidden = true;
      state.resetPwTargetUser = null;
    });

    document.addEventListener('keydown', (e) => {
      const authVisible = $('#auth-screen') && !$('#auth-screen').hidden;
      const userModalOpen = $('#user-modal') && !$('#user-modal').hidden;
      const purgeModalOpen = $('#purge-modal') && !$('#purge-modal').hidden;
      const anyModalOpen = userModalOpen || purgeModalOpen;

      if (e.key === 'Escape') {
        const openOverflow = document.querySelector('.overflow-popover:not([hidden])');
        if (openOverflow) {
          e.preventDefault();
          closeAllOverflowMenus();
        } else if ($('#appr-filter-popover') && !$('#appr-filter-popover').hidden) {
          e.preventDefault();
          $('#appr-filter-popover').hidden = true;
          $('#btn-appr-filter-menu')?.setAttribute('aria-expanded', 'false');
        } else if (purgeModalOpen) {
          e.preventDefault();
          closePurgeModal();
        } else if ($('#app-shell')?.classList.contains('sidebar-open')) {
          e.preventDefault();
          setSidebarOpen(false);
        } else if (userModalOpen) {
          e.preventDefault();
          closeUserModal();
        } else if (state.view === 'settings') {
          const tag = document.activeElement?.tagName || '';
          if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
            e.preventDefault();
            switchView('queue');
            $('#tab-settings')?.focus();
          }
        }
        return;
      }

      if (authVisible || anyModalOpen) return;

      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = document.activeElement?.tagName || '';
        if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
          const searchMap = {
            history: '#hist-search',
            approvals: '#appr-search',
          };
          const targetSearch = searchMap[state.view] ? $(searchMap[state.view]) : null;
          if (targetSearch && !targetSearch.hidden) {
            e.preventDefault();
            targetSearch.focus();
            return;
          }
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && state.view === 'queue') {
        e.preventDefault();
        const cardEl = document.activeElement?.closest?.('.card[data-id]');
        if (cardEl) {
          const w = wsState(state.activeWorkspace);
          const card = w.cards.find((c) => c.id === cardEl.dataset.id);
          if (card) {
            submitCard(card);
            return;
          }
        }
        submitAll();
      } else if (e.altKey && e.key === '1') {
        e.preventDefault();
        switchWorkspace('asoc');
      } else if (e.altKey && e.key === '2') {
        e.preventDefault();
        switchWorkspace('soc');
      } else if (e.altKey && e.key === '3') {
        e.preventDefault();
        switchWorkspace('poc');
      }
    });

    $('#btn-theme-toggle')?.addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      applyTheme(cur === 'dark' ? 'light' : 'dark');
    });
    window.addEventListener('focus', () => fetchSharedState(true));
    window.addEventListener('pagehide', flushPersist);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPersist();
    });
    window.addEventListener('beforeunload', flushPersist);
  }

  function setPurgeStep(step) {
    const cur = step === 2 ? 2 : (step === 3 ? 3 : 1);
    for (const s of [1, 2, 3]) {
      const panel = $('#purge-step-' + s);
      if (panel) panel.hidden = s !== cur;
      const dot = document.querySelector(`[data-purge-step-ind="${s}"]`);
      if (dot) {
        dot.classList.toggle('active', s === cur);
        dot.classList.toggle('done', s < cur);
      }
    }
    if (cur === 3) {
      const inp = $('#purge-phrase-input');
      if (inp) {
        inp.value = '';
        setTimeout(() => inp.focus(), 20);
      }
      if ($('#btn-purge-exec')) $('#btn-purge-exec').disabled = true;
    }
    showInlineMsg($('#purge-err'), '', '');
  }

  function openPurgeModal(opts = {}) {
    state.lastFocusBeforeModal = document.activeElement;
    state.purgeModal = {
      scope: opts.scope || 'queue',
      expectedPhrase: opts.expectedPhrase || 'PURGE',
      onExecute: opts.onExecute,
      busy: false,
    };
    if ($('#purge-modal-title')) $('#purge-modal-title').textContent = opts.title || 'Purge Data';
    if ($('#purge-summary-1')) $('#purge-summary-1').textContent = opts.summary1 || '';
    if ($('#purge-summary-2')) $('#purge-summary-2').textContent = opts.summary2 || '';
    if ($('#purge-expected-phrase')) $('#purge-expected-phrase').textContent = state.purgeModal.expectedPhrase;
    if ($('#btn-purge-exec')) $('#btn-purge-exec').textContent = 'Eksekusi Purge (3/3)';
    setPurgeStep(1);
    if ($('#purge-modal')) $('#purge-modal').hidden = false;
    $('#btn-purge-next-1')?.focus();
  }

  function closePurgeModal() {
    if ($('#purge-modal')) $('#purge-modal').hidden = true;
    state.purgeModal = null;
    if (state.lastFocusBeforeModal && typeof state.lastFocusBeforeModal.focus === 'function') {
      try { state.lastFocusBeforeModal.focus(); } catch {}
    }
    state.lastFocusBeforeModal = null;
  }

  async function executePurgeModal() {
    const pm = state.purgeModal;
    if (!pm || pm.busy) return;
    const typed = ($('#purge-phrase-input')?.value || '').trim();
    if (typed !== pm.expectedPhrase) {
      showInlineMsg($('#purge-err'), 'err', `Frasa konfirmasi harus persis "${pm.expectedPhrase}".`);
      return;
    }
    pm.busy = true;
    const execBtn = $('#btn-purge-exec');
    if (execBtn) {
      execBtn.disabled = true;
      execBtn.textContent = 'Menjalankan Purge…';
    }
    try {
      if (typeof pm.onExecute === 'function') {
        await pm.onExecute(typed);
      }
      closePurgeModal();
    } catch (err) {
      showInlineMsg($('#purge-err'), 'err', err.message || 'Gagal menjalankan purge.');
      if (execBtn) {
        execBtn.disabled = false;
        execBtn.textContent = 'Eksekusi Purge (3/3)';
      }
      pm.busy = false;
    }
  }

  function applyRepeatOptionsToIdleCards() {
    const w = wsState('asoc');
    for (const card of w.cards) {
      if (card.status === 'idle' && card.mode === 'repeating') {
        card.repeatOptions = clone(w.repeatOptions);
        rebuildCardFields(card);
        refreshCard(card);
      }
    }
    persist();
  }

  async function startAppSession() {
    if (!state.appStarted) {
      state.appStarted = true;
      applyTheme(getSavedTheme());
      updateWorkspaceChrome();
      setActiveMode(wsState(state.activeWorkspace).activeMode, { skipPersist: true });
      updateFormLink();
      renderAllCards();
      updateApprovalTabCounts();
      const epEl = $('#appr-endpoint-url');
      if (epEl) epEl.textContent = 'POST ' + approvalEndpointUrl();
      if (state.view && state.view !== 'queue') {
        switchView(state.view, { skipPersist: true });
      }
    }

    const nameEl = $('#appr-analyst-name');
    if (nameEl) nameEl.value = state.analystName;

    await fetchSharedState(false);
    await fetchServerQueue(true);
    await fetchApprovals(true, { notifyNew: false });

    stopPollingTimers();
    sharedPollTimer = setInterval(() => fetchSharedState(true), 15000);
    approvalPollTimer = setInterval(() => {
      if (state.view === 'approvals') fetchApprovals(true, { notifyNew: true });
    }, 5000);
    queuePollTimer = setInterval(() => {
      const hasActiveServerJobs = ['asoc', 'soc', 'poc'].some((w) =>
        (wsState(w).serverJobs || []).some((j) => j.status === 'queued' || j.status === 'running'),
      );
      if (hasActiveServerJobs || state.view === 'queue') {
        fetchServerQueue(true);
      }
    }, 3500);

    for (const ws of ['asoc', 'soc', 'poc']) {
      const runningPromises = [];
      for (const card of state.workspaces[ws].cards) {
        if (card.status === 'running' && (card.waitingUrl || card.historyId)) {
          runningPromises.push(recheckCard(card));
        }
      }
      if (state.workspaces[ws].cards.some((c) => c.status === 'queued' && !c.busy)) {
        resumeQueuedBatch(ws, runningPromises);
      }
    }
    await consumeProvidenceHandoffFromUrl();
  }

  function importHandoffAlertsToForm({ tenant, chunks, workspace } = {}) {
    const targetWs = ALL_WORKSPACES.includes(workspace) ? workspace : state.activeWorkspace;
    if (state.activeWorkspace !== targetWs) switchWorkspace(targetWs);
    switchView('queue');
    if (targetWs !== 'soc') setActiveMode('reporting');

    const w = wsState(targetWs);
    for (const c of w.cards) {
      if (!c.collapsed) {
        c.collapsed = true;
        refreshCard(c);
      }
    }

    const tnKey = roleKey('tenant', targetWs);
    const tkKey = roleKey('ticket', targetWs);
    const cidKey = roleKey('caseId', targetWs);
    const alertKey = roleKey('alert', targetWs);
    const listChunks = Array.isArray(chunks) && chunks.length ? chunks : [];

    // Match tenant case-insensitively against configured dropdown options when available
    let resolvedTenantVal = String(tenant || '').trim();
    const tenantField = w.settings.fields.find((f) => f.key === tnKey);
    if (tenantField && Array.isArray(tenantField.options) && resolvedTenantVal) {
      const low = resolvedTenantVal.toLowerCase();
      const matchedOpt = tenantField.options.find((opt) => String(opt).toLowerCase() === low || String(opt).toLowerCase().includes(low) || low.includes(String(opt).toLowerCase()));
      if (matchedOpt) resolvedTenantVal = matchedOpt;
      else if (!tenantField.options.includes(resolvedTenantVal)) {
        tenantField.options.push(resolvedTenantVal);
      }
    }

    const createdCards = [];
    for (let i = listChunks.length - 1; i >= 0; i--) {
      const chunk = listChunks[i];
      const values = {};
      if (tnKey && resolvedTenantVal) values[tnKey] = resolvedTenantVal;
      if (alertKey) {
        values[alertKey] = chunk.length === 1
          ? JSON.stringify(chunk[0], null, 2)
          : JSON.stringify(chunk, null, 2);
      }
      const card = newCard({ mode: 'reporting', values }, targetWs);
      w.cards.unshift(card);
      createdCards.unshift(card);
    }

    recomputeQueueTickets(targetWs, { noPersist: true });
    renderAllCards();

    const firstCard = createdCards[0] || null;
    if (firstCard && alertKey) {
      const alertInp = refs.get(firstCard.id)?.inputs[alertKey];
      if (alertInp) {
        alertInp.focus();
        alertInp.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    flushPersist();

    return {
      workspace: targetWs,
      tenant: resolvedTenantVal,
      ticketNumber: firstCard && tkKey ? (firstCard.values[tkKey] || null) : null,
      irisCaseId: firstCard && cidKey ? (firstCard.values[cidKey] || null) : null,
      cardCount: createdCards.length,
    };
  }

  async function consumeProvidenceHandoffFromUrl() {
    let rawParam = '';
    try {
      const sp = new URLSearchParams(window.location.search);
      rawParam = String(sp.get('providenceHandoff') || '').trim();
    } catch {
      return;
    }
    if (!rawParam) return;

    try {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('providenceHandoff');
      window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    } catch {}

    let handoffUrl;
    try {
      handoffUrl = new URL(rawParam);
    } catch {
      toast({ type: 'error', title: 'URL handoff Providence tidak valid' });
      return;
    }
    if ((handoffUrl.protocol !== 'http:' && handoffUrl.protocol !== 'https:') || !handoffUrl.pathname.includes('/api/triage/handoff/')) {
      toast({ type: 'error', title: 'Endpoint handoff Providence tidak valid' });
      return;
    }

    try {
      const res = await fetch(handoffUrl.toString());
      const json = safeJson(await res.text());
      if (!res.ok || !json?.handoff) {
        throw new Error(json?.error || ('HTTP ' + res.status));
      }
      const h = json.handoff;
      const info = importHandoffAlertsToForm({
        tenant: h.tenant,
        chunks: h.chunks,
        workspace: h.workspace,
      });
      toast({
        type: 'success',
        title: `Kartu form diimpor dari Providence (${info.tenant || '—'})`,
        body: `${info.cardCount} kartu siap dikirim pada workspace ${String(info.workspace || 'asoc').toUpperCase()}.`,
      });
    } catch (err) {
      toast({
        type: 'error',
        title: 'Gagal mengambil data handoff dari Providence',
        body: err.message + ' — gunakan tombol Salin Raw Alert JSON di Providence sebagai cadangan.',
      });
    }
  }

  /* ---------- 3D Diptera Fly Canvas Renderer (Login Page) ---------- */

  const AUTH_VISUAL_MODE_KEY = "diptera.loginVisualMode.v1";
  let authVisualMode = "3d";
  let authFlyCtrl = null;

  function loadAuthVisualMode() {
    try {
      return localStorage.getItem(AUTH_VISUAL_MODE_KEY) === "2d" ? "2d" : "3d";
    } catch {
      return "3d";
    }
  }

  function setAuthVisualMode(mode, persistChoice = true) {
    authVisualMode = mode === "2d" ? "2d" : "3d";
    if (persistChoice) {
      try { localStorage.setItem(AUTH_VISUAL_MODE_KEY, authVisualMode); } catch {}
    }
    const canvas = $("#auth-fly-canvas");
    const svg2d = $("#auth-fly-2d");
    const btn3d = $("#btn-auth-mode-3d");
    const btn2d = $("#btn-auth-mode-2d");
    if (canvas) canvas.hidden = authVisualMode !== "3d";
    if (svg2d) {
      if (authVisualMode === "2d") svg2d.removeAttribute("hidden");
      else svg2d.setAttribute("hidden", "");
    }
    if (btn3d) {
      btn3d.classList.toggle("active", authVisualMode === "3d");
      btn3d.setAttribute("aria-pressed", String(authVisualMode === "3d"));
    }
    if (btn2d) {
      btn2d.classList.toggle("active", authVisualMode === "2d");
      btn2d.setAttribute("aria-pressed", String(authVisualMode === "2d"));
    }
    const authVisible = $("#auth-screen") && !$("#auth-screen").hidden;
    if (authVisualMode === "3d" && authVisible) {
      authFlyCtrl?.start();
    } else {
      authFlyCtrl?.stop();
    }
  }

  function startAuthFly3D() {
    if (authVisualMode !== "3d") return;
    authFlyCtrl?.start();
  }

  function stopAuthFly3D() {
    authFlyCtrl?.stop();
  }

  function initAuthFly3D() {
    const canvas = $('#auth-fly-canvas');
    if (!canvas || !canvas.getContext) return;
    if (authFlyCtrl) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = Boolean(
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );

    // ---- 3D Math, Exponential Damping & Quaternions ----
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const lerp = (a, b, t) => a + (b - a) * t;
    const randRange = (a, b) => a + Math.random() * (b - a);
    const smoothstep = (a, b, x) => {
      const u = clamp((x - a) / Math.max(1e-5, b - a), 0, 1);
      return u * u * (3 - 2 * u);
    };
    const wrapAngle = (a) => {
      let r = a;
      while (r > Math.PI) r -= Math.PI * 2;
      while (r < -Math.PI) r += Math.PI * 2;
      return r;
    };
    const dampAlpha = (speed, dt) => 1 - Math.exp(-speed * Math.max(0, dt));
    const damp = (cur, target, speed, dt) => cur + (target - cur) * dampAlpha(speed, dt);
    const dampAngle = (cur, target, speed, dt) =>
      wrapAngle(cur + wrapAngle(target - cur) * dampAlpha(speed, dt));

    const v3Add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
    const v3Sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const v3Scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
    const v3Dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const v3Cross = (a, b) => [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
    const v3Len = (a) => Math.hypot(a[0], a[1], a[2]);
    const v3Norm = (a, fallback = [0, -1, 0]) => {
      const l = v3Len(a);
      return l > 1e-5 ? [a[0] / l, a[1] / l, a[2] / l] : fallback.slice();
    };
    const v3Lerp = (a, b, t) => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    ];

    const Q = {
      id: () => [0, 0, 0, 1],
      fromAxisAngle(ax, ay, az, rad) {
        const len = Math.hypot(ax, ay, az) || 1;
        const h = rad * 0.5;
        const s = Math.sin(h) / len;
        return [ax * s, ay * s, az * s, Math.cos(h)];
      },
      mul(a, b) {
        return [
          a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
          a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
          a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
          a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
        ];
      },
      norm(q) {
        const l = Math.hypot(q[0], q[1], q[2], q[3]);
        return l > 1e-6 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
      },
      slerp(a, b, t) {
        let bx = b[0], by = b[1], bz = b[2], bw = b[3];
        let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
        if (dot < 0) {
          dot = -dot;
          bx = -bx; by = -by; bz = -bz; bw = -bw;
        }
        if (dot > 0.9995) {
          return Q.norm([
            a[0] + (bx - a[0]) * t,
            a[1] + (by - a[1]) * t,
            a[2] + (bz - a[2]) * t,
            a[3] + (bw - a[3]) * t,
          ]);
        }
        const theta0 = Math.acos(clamp(dot, -1, 1));
        const sin0 = Math.sin(theta0);
        const theta = theta0 * t;
        const s0 = Math.cos(theta) - dot * (Math.sin(theta) / sin0);
        const s1 = Math.sin(theta) / sin0;
        return Q.norm([
          a[0] * s0 + bx * s1,
          a[1] * s0 + by * s1,
          a[2] * s0 + bz * s1,
          a[3] * s0 + bw * s1,
        ]);
      },
      rotateVec(q, v) {
        const qx = q[0], qy = q[1], qz = q[2], qw = q[3];
        const vx = v[0], vy = v[1], vz = v[2];
        const ix = qw * vx + qy * vz - qz * vy;
        const iy = qw * vy + qz * vx - qx * vz;
        const iz = qw * vz + qx * vy - qy * vx;
        const iw = -qx * vx - qy * vy - qz * vz;
        return [
          ix * qw + iw * -qx + iy * -qz - iz * -qy,
          iy * qw + iw * -qy + iz * -qx - ix * -qz,
          iz * qw + iw * -qz + ix * -qy - iy * -qx,
        ];
      },
      fromBasis(right, back, up) {
        const m00 = right[0], m01 = back[0], m02 = up[0];
        const m10 = right[1], m11 = back[1], m12 = up[1];
        const m20 = right[2], m21 = back[2], m22 = up[2];
        const trace = m00 + m11 + m22;
        let q;
        if (trace > 0) {
          const s = Math.sqrt(trace + 1.0) * 2;
          q = [(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, 0.25 * s];
        } else if (m00 > m11 && m00 > m22) {
          const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
          q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
        } else if (m11 > m22) {
          const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
          q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
        } else {
          const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
          q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
        }
        return Q.norm(q);
      },
      // Local nose is -Y, dorsal is +Z, right is +X
      fromForwardUp(fwdRaw, upHint = [0, 0, 1]) {
        const fwd = v3Norm(fwdRaw, [0, -1, 0]);
        const upUse = Math.abs(v3Dot(fwd, upHint)) > 0.96 ? [0, 1, 0] : upHint;
        const right = v3Norm(v3Cross(upUse, fwd), [1, 0, 0]);
        const back = v3Scale(fwd, -1);
        const orthoUp = v3Norm(v3Cross(right, back), [0, 0, 1]);
        return Q.fromBasis(right, back, orthoUp);
      },
      fromHeadingPitchBank(heading, pitch, bank) {
        const qH = Q.fromAxisAngle(0, 0, 1, heading);
        const qP = Q.fromAxisAngle(1, 0, 0, -pitch);
        const qB = Q.fromAxisAngle(0, 1, 0, bank);
        return Q.norm(Q.mul(Q.mul(qH, qP), qB));
      },
    };

    function catmullRom(p0, p1, p2, p3, u) {
      const u2 = u * u;
      const u3 = u2 * u;
      return 0.5 * (
        2 * p1 +
        (-p0 + p2) * u +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 +
        (-p0 + 3 * p1 - 3 * p2 + p3) * u3
      );
    }

    function sampleSpline(pts, uRaw) {
      const n = pts.length;
      if (n === 0) return [0, 0, 0];
      if (n === 1) return pts[0].slice();
      const segs = n - 1;
      const u = clamp(uRaw, 0, 1) * segs;
      const seg = Math.min(segs - 1, Math.floor(u));
      const f = u - seg;
      const p0 = pts[Math.max(0, seg - 1)];
      const p1 = pts[seg];
      const p2 = pts[seg + 1];
      const p3 = pts[Math.min(n - 1, seg + 2)];
      return [
        catmullRom(p0[0], p1[0], p2[0], p3[0], f),
        catmullRom(p0[1], p1[1], p2[1], p3[1], f),
        catmullRom(p0[2], p1[2], p2[2], p3[2], f),
      ];
    }

    function samplePolyline(pts, u) {
      const segs = pts.length - 1;
      const f = clamp(u, 0, 1) * segs;
      const i = Math.min(segs - 1, Math.floor(f));
      const tSeg = f - i;
      return v3Lerp(pts[i], pts[i + 1], tSeg);
    }

    // ---- Scale & Platform Geometry ----
    const FLY_SCALE = 0.72;
    const S = (p) => [p[0] * FLY_SCALE, p[1] * FLY_SCALE, p[2] * FLY_SCALE];

    const PAD_CX = 0;
    const PAD_CY = 10;
    const PAD_Z = -45;
    const FOOT_OFFSET_Z = 45; // local foot tips sit at z = -45
    const WALK_U_MIN = 0.25;
    const WALK_U_MAX = 0.78;
    const HIT_RADIUS_HOVER = 105;
    const HIT_RADIUS_CLICK = 115;

    // Enlarged bold main branch spine: [x, y, topZ, radius] running bottom-left -> upper-right cut end
    const BRANCH_SPINE = [
      [-380, 185, -60, 72],
      [-255, 130, -52, 66],
      [-125, 72, -46, 62],
      [0, 14, -43, 58],
      [118, -32, -45, 52],
      [210, -68, -48, 46],
      [244, -80, -50, 42],
    ];
    const BRANCH_POS_PTS = BRANCH_SPINE.map(([x, y, tz]) => [x, y, tz]);
    const BRANCH_RAD_PTS = BRANCH_SPINE.map(([, , , r]) => [r, 0, 0]);

    function sampleBranch(uRaw) {
      const u = clamp(uRaw, 0, 1);
      const p = sampleSpline(BRANCH_POS_PTS, u);
      const r = sampleSpline(BRANCH_RAD_PTS, u)[0];
      const u0 = clamp(u - 0.015, 0, 1);
      const u1 = clamp(u + 0.015, 0, 1);
      const p0 = sampleSpline(BRANCH_POS_PTS, u0);
      const p1 = sampleSpline(BRANCH_POS_PTS, u1);
      const tan = v3Norm(v3Sub(p1, p0), [1, -0.4, 0]);
      const heading = Math.atan2(tan[0], -tan[1]);
      return {
        u,
        pos: [p[0], p[1], p[2]],
        center: [p[0], p[1], p[2] - r * 0.62],
        radius: r,
        tangent: tan,
        heading,
      };
    }

    // Per-foot 3D bark surface height solver (flat upper deck + curved shoulder)
    function getBranchSurfaceAt(wx, wy) {
      let bestD = Infinity;
      let bestU = 0.5;
      for (let i = 0; i <= 24; i++) {
        const u = i / 24;
        const b = sampleBranch(u);
        const d = Math.hypot(wx - b.pos[0], wy - b.pos[1]);
        if (d < bestD) { bestD = d; bestU = u; }
      }
      // Fine local refinement
      for (let k = -4; k <= 4; k++) {
        const u = clamp(bestU + k * 0.01, 0, 1);
        const b = sampleBranch(u);
        const d = Math.hypot(wx - b.pos[0], wy - b.pos[1]);
        if (d < bestD) { bestD = d; bestU = u; }
      }
      const b = sampleBranch(bestU);
      const lat = Math.abs((wx - b.pos[0]) * (-b.tangent[1]) + (wy - b.pos[1]) * b.tangent[0]);
      const flatHalf = b.radius * 0.78;
      const edgeHalf = b.radius * 1.38;
      let surfZ = b.pos[2];
      if (lat > flatHalf) {
        const tEdge = clamp((lat - flatHalf) / Math.max(1, edgeHalf - flatHalf), 0, 1);
        surfZ = b.pos[2] - tEdge * tEdge * b.radius * 0.45;
      }
      return { z: surfZ, lat, halfWidth: b.radius * 1.15, branch: b };
    }

    function buildBranchMesh(stations, sides, capEnd) {
      const rings = [];
      for (let s = 0; s < stations.length; s++) {
        const [x, y, topZ, r] = stations[s];
        const prev = stations[Math.max(0, s - 1)];
        const next = stations[Math.min(stations.length - 1, s + 1)];
        const tx = next[0] - prev[0];
        const ty = next[1] - prev[1];
        const tLen = Math.hypot(tx, ty) || 1;
        const sx = -ty / tLen;
        const sy = tx / tLen;
        const cz = topZ - r * 0.62;
        const ring = [];
        for (let i = 0; i < sides; i++) {
          const a = (i / sides) * Math.PI * 2 + Math.PI / sides;
          const zSin = Math.sin(a);
          const rxMul = sides >= 6 ? 1.38 : 1.05;
          const barkBump = 1 + Math.sin(s * 2.1 + i * 1.9) * 0.05;
          const rad = r * barkBump;
          const vz = zSin > 0 ? Math.min(r * 0.62, zSin * r * 0.80) : zSin * rad * 0.96;
          const vs = Math.cos(a) * rad * rxMul;
          ring.push([x + sx * vs, y + sy * vs, cz + vz]);
        }
        rings.push(ring);
      }
      const tris = [];
      const edges = [];
      const verts = [];
      for (let s = 0; s < rings.length; s++) {
        for (let i = 0; i < sides; i++) {
          verts.push({ p: rings[s][i], tip: capEnd && s === rings.length - 1 });
        }
      }
      for (let s = 0; s < rings.length - 1; s++) {
        const a = rings[s];
        const b = rings[s + 1];
        for (let i = 0; i < sides; i++) {
          const j = (i + 1) % sides;
          tris.push({ pts: [a[i], a[j], b[j]], kind: "branch" });
          tris.push({ pts: [a[i], b[j], b[i]], kind: "branch" });
          edges.push({ a: a[i], b: b[j], kind: "diag" });
        }
      }
      if (capEnd) {
        const last = rings[rings.length - 1];
        const lastSt = stations[stations.length - 1];
        const capCenter = [lastSt[0], lastSt[1], lastSt[2] - lastSt[3] * 0.62];
        for (let i = 0; i < sides; i++) {
          const j = (i + 1) % sides;
          tris.push({ pts: [capCenter, last[i], last[j]], kind: "cap" });
          edges.push({ a: last[i], b: last[j], kind: "rim" });
        }
        verts.push({ p: capCenter, tip: true });
      }
      return { tris, edges, verts };
    }

    const branchMain = buildBranchMesh(BRANCH_SPINE, 6, true);
    const branchRight = buildBranchMesh([
      [96, -24, -56, 32],
      [188, 28, -68, 25],
      [262, 62, -78, 19],
      [326, 48, -76, 13],
      [388, 76, -84, 6],
    ], 5, false);
    const branchLeftOff = buildBranchMesh([
      [-255, 130, -60, 36],
      [-212, 208, -78, 25],
      [-186, 272, -92, 14],
    ], 5, false);
    const ALL_BRANCH_PARTS = [branchMain, branchRight, branchLeftOff];

    // Precompute receding 3D perspective floor grid on z = -128
    const FLOOR_Z = -128;
    const floorGridLines = [];
    for (let x = -420; x <= 420; x += 84) {
      floorGridLines.push([[x, -300, FLOOR_Z], [x, 300, FLOOR_Z]]);
    }
    for (let y = -300; y <= 300; y += 75) {
      floorGridLines.push([[-420, y, FLOOR_Z], [420, y, FLOOR_Z]]);
    }

    function makeFlatRing(radius, segs, z, cx = PAD_CX, cy = PAD_CY) {
      const pts = [];
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, z]);
      }
      return pts;
    }

    // ---- Hierarchical Geometry Builder ----
    function makePart() {
      return { facets: [], lines: [], nodes: [] };
    }
    function buildLoft(rings, opts) {
      const quads = [];
      const edges = [];
      const n = rings[0].length;
      for (let r = 0; r < rings.length - 1; r++) {
        const a = rings[r];
        const b = rings[r + 1];
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          quads.push({
            pts: [a[i], a[j], b[j], b[i]],
            kind: opts.kind,
            fillRgb: opts.fillRgb,
            fillAlpha: opts.fillAlpha,
            strokeRgb: opts.strokeRgb,
            strokeAlpha: opts.strokeAlpha,
          });
        }
      }
      if (opts.ribs) {
        for (let r = 1; r < rings.length - 1; r++) {
          const ring = rings[r];
          for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            edges.push({
              a: ring[i],
              b: ring[j],
              rgb: opts.ribRgb || opts.strokeRgb,
              alpha: opts.ribAlpha || 0.5,
              width: opts.ribWidth || 1.0,
            });
          }
        }
      }
      return { quads, edges };
    }
    function pushLoft(part, loft) {
      for (const q of loft.quads) part.facets.push(q);
      for (const e of loft.edges) part.lines.push(e);
    }
    function makeOvalRing(y, rx, zTop, zBot, n = 8) {
      const zMid = (zTop + zBot) * 0.5;
      const rz = Math.max(0.5, (zTop - zBot) * 0.5);
      const pts = [];
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        pts.push(S([Math.cos(a) * rx, y, zMid + Math.sin(a) * rz]));
      }
      return pts;
    }

    // Rig parts in their own local coordinate frames (relative to part pivot)
    const bodyPart = makePart();
    const headPivot = S([0, -89, 4]);
    const headPart = makePart();
    const abPivot = S([0, 12, 3]);
    const abPart = makePart();
    const wingPivots = { [-1]: S([-34, -38, 19]), [1]: S([34, -38, 19]) };
    const wingParts = { [-1]: makePart(), [1]: makePart() };
    const wingSparkPaths = [];
    const halterePivots = { [-1]: S([-28, -2, 8]), [1]: S([28, -2, 8]) };
    const haltereParts = { [-1]: makePart(), [1]: makePart() };
    const legData = [];

    // 1. Thorax (bodyGroup origin)
    const thoraxSpecs = [
      [-86, 17, 16, -12],
      [-68, 34, 30, -18],
      [-42, 40, 36, -20],
      [-14, 34, 30, -18],
      [6, 19, 19, -12],
    ];
    pushLoft(bodyPart, buildLoft(
      thoraxSpecs.map(([y, rx, zt, zb]) => makeOvalRing(y, rx, zt, zb, 8)),
      {
        kind: 'body', fillRgb: '14,38,70', fillAlpha: 0.56,
        strokeRgb: '147,205,255', strokeAlpha: 0.54,
        ribs: true, ribRgb: '125,196,255', ribAlpha: 0.42, ribWidth: 1,
      }
    ));
    bodyPart.facets.push({
      pts: [S([-17, -2, 23]), S([0, -8, 28]), S([17, -2, 23]), S([0, 14, 15])],
      kind: 'body', fillRgb: '20,56,102', fillAlpha: 0.72,
      strokeRgb: '186,230,253', strokeAlpha: 0.75,
    });
    bodyPart.lines.push(
      { a: S([0, -70, 31]), b: S([20, -42, 34]), rgb: '147,205,255', alpha: 0.7, width: 1.05 },
      { a: S([20, -42, 34]), b: S([0, -12, 30]), rgb: '147,205,255', alpha: 0.7, width: 1.05 },
      { a: S([0, -12, 30]), b: S([-20, -42, 34]), rgb: '147,205,255', alpha: 0.7, width: 1.05 },
      { a: S([-20, -42, 34]), b: S([0, -70, 31]), rgb: '147,205,255', alpha: 0.7, width: 1.05 }
    );
    bodyPart.nodes.push(
      { p: S([0, -42, 10]), r: 3.4, hot: true, phase: 0.2 },
      { p: S([0, -42, 35]), r: 2.5, hot: true, phase: 1.4 },
      { p: S([0, -70, 31]), r: 1.9, hot: false },
      { p: S([0, -12, 30]), r: 1.9, hot: false },
      { p: S([0, 14, 15]), r: 1.7, hot: false }
    );

    // 2. Segmented Abdomen (local to abPivot)
    const abLocal = (p) => v3Sub(S(p), abPivot);
    const abSpecs = [
      [12, 26, 18, -14],
      [30, 35, 24, -18],
      [52, 37, 25, -18],
      [76, 32, 21, -15],
      [100, 23, 15, -10],
      [120, 13, 8, -5],
      [138, 2, 1, -1],
    ];
    pushLoft(abPart, buildLoft(
      abSpecs.map(([y, rx, zt, zb]) => {
        const zMid = (zt + zb) * 0.5;
        const rz = Math.max(0.5, (zt - zb) * 0.5);
        const pts = [];
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          pts.push(abLocal([Math.cos(a) * rx, y, zMid + Math.sin(a) * rz]));
        }
        return pts;
      }),
      {
        kind: 'body', fillRgb: '11,29,56', fillAlpha: 0.54,
        strokeRgb: '125,196,255', strokeAlpha: 0.44,
        ribs: true, ribRgb: '147,205,255', ribAlpha: 0.6, ribWidth: 1.05,
      }
    ));
    abPart.nodes.push(
      { p: abLocal([0, 52, 26]), r: 1.8, hot: false },
      { p: abLocal([0, 100, 15]), r: 1.6, hot: false },
      { p: abLocal([0, 138, 0]), r: 2.2, hot: true, phase: 2.1 }
    );

    // 3. Head, Compound Eyes, Proboscis & Antennae (local to headPivot)
    const hLocal = (p) => v3Sub(S(p), headPivot);
    const headSpecs = [
      [-126, 11, 9, -8],
      [-108, 21, 16, -14],
      [-88, 15, 13, -11],
    ];
    pushLoft(headPart, buildLoft(
      headSpecs.map(([y, rx, zt, zb]) => {
        const zMid = (zt + zb) * 0.5;
        const rz = Math.max(0.5, (zt - zb) * 0.5);
        const pts = [];
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          pts.push(hLocal([Math.cos(a) * rx, y, zMid + Math.sin(a) * rz]));
        }
        return pts;
      }),
      {
        kind: 'body', fillRgb: '16,42,76', fillAlpha: 0.64,
        strokeRgb: '147,205,255', strokeAlpha: 0.66, ribs: true, ribAlpha: 0.42,
      }
    ));
    headPart.lines.push(
      { a: hLocal([0, -124, 2]), b: hLocal([0, -142, -3]), rgb: '147,205,255', alpha: 0.85, width: 1.9 },
      { a: hLocal([0, -142, -3]), b: hLocal([0, -158, -8]), rgb: '186,230,253', alpha: 0.92, width: 1.35 },
      { a: hLocal([-4, -124, 4]), b: hLocal([0, -144, -2]), rgb: '125,196,255', alpha: 0.55, width: 0.85 },
      { a: hLocal([4, -124, 4]), b: hLocal([0, -144, -2]), rgb: '125,196,255', alpha: 0.55, width: 0.85 }
    );
    headPart.nodes.push({ p: hLocal([0, -158, -8]), r: 2.2, hot: true, phase: 0.8 });

    for (const side of [-1, 1]) {
      // Compound eye
      const ex = side * 21, ey = -108, ez = 6;
      const eyeRings = [];
      for (const lat of [-0.95, -0.45, 0, 0.45, 0.95]) {
        const ring = [];
        const cy = Math.sin(lat);
        const cr = Math.cos(lat);
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          ring.push(hLocal([ex + Math.cos(a) * 11 * cr, ey + cy * 15, ez + Math.sin(a) * 13 * cr]));
        }
        eyeRings.push(ring);
      }
      pushLoft(headPart, buildLoft(eyeRings, {
        kind: 'eye', fillRgb: '29,78,216', fillAlpha: 0.44,
        strokeRgb: '147,205,255', strokeAlpha: 0.75, ribs: false,
      }));
      headPart.nodes.push({ p: hLocal([ex + side * 6, ey - 3, ez + 10]), r: 1.7, hot: false });

      // Aristate antenna
      const ant = [[side * 6, -124, 6], [side * 15, -138, 13], [side * 26, -142, 17], [side * 36, -138, 20]];
      for (let i = 0; i < ant.length - 1; i++) {
        headPart.lines.push({
          a: hLocal(ant[i]), b: hLocal(ant[i + 1]),
          rgb: i < 2 ? '147,205,255' : '125,196,255',
          alpha: i === 0 ? 0.8 : i === 1 ? 0.65 : 0.44,
          width: i === 0 ? 1.15 : i === 1 ? 0.95 : 0.75,
          antSide: side, antIdxA: i, antIdxB: i + 1,
        });
      }
      headPart.nodes.push(
        { p: hLocal(ant[2]), r: 1.4, hot: false, antSide: side, antIdx: 2 },
        { p: hLocal(ant[3]), r: 1.3, hot: false, antSide: side, antIdx: 3 }
      );

      // 4. Cambered Diptera Wing (local to wingPivots[side])
      const wp = wingPivots[side];
      const wLocal = (p) => v3Sub(S(p), wp);
      const wRootF = wLocal([side * 34, -56, 20]);
      const wRootB = wLocal([side * 34, -18, 18]);
      const wLead1 = wLocal([side * 102, -52, 34]);
      const wLead2 = wLocal([side * 176, -34, 42]);
      const wTip = wLocal([side * 238, -10, 32]);
      const wMid1 = wLocal([side * 106, -24, 40]);
      const wMid2 = wLocal([side * 174, -4, 38]);
      const wTrail1 = wLocal([side * 96, 16, 26]);
      const wTrail2 = wLocal([side * 168, 24, 28]);
      const wTrail3 = wLocal([side * 218, 16, 26]);

      const wPart = wingParts[side];
      for (const pts of [
        [wRootF, wLead1, wMid1, wRootB],
        [wLead1, wLead2, wMid2, wMid1],
        [wLead2, wTip, wMid2],
        [wRootB, wMid1, wTrail1],
        [wMid1, wMid2, wTrail2, wTrail1],
        [wMid2, wTip, wTrail3, wTrail2],
      ]) {
        wPart.facets.push({
          pts, kind: 'wing', fillRgb: '56,189,248', fillAlpha: 0.17,
          strokeRgb: '125,196,255', strokeAlpha: 0.66,
        });
      }
      for (const [a, b, width, alpha] of [
        [wRootF, wLead1, 1.35, 0.86], [wLead1, wLead2, 1.25, 0.82], [wLead2, wTip, 1.15, 0.82],
        [wRootF, wMid1, 0.95, 0.54], [wMid1, wMid2, 0.9, 0.52], [wMid2, wTip, 0.85, 0.5],
        [wRootB, wMid1, 0.85, 0.45], [wRootB, wTrail1, 0.85, 0.48],
        [wMid1, wTrail2, 0.75, 0.36], [wMid2, wTrail3, 0.75, 0.36],
        [wLead1, wMid1, 0.72, 0.32], [wLead2, wMid2, 0.72, 0.32],
        [wTrail1, wTrail2, 0.8, 0.44], [wTrail2, wTrail3, 0.8, 0.44], [wTrail3, wTip, 0.85, 0.5],
      ]) {
        wPart.lines.push({ a, b, rgb: '147,205,255', alpha, width });
      }
      wingSparkPaths.push(
        { side, pts: [wRootF, wLead1, wLead2, wTip], offset: side > 0 ? 0.0 : 0.5 },
        { side, pts: [wRootF, wMid1, wMid2, wTip], offset: side > 0 ? 0.25 : 0.75 }
      );
      wPart.nodes.push(
        { p: wTip, r: 2.7, hot: true, phase: side > 0 ? 0.4 : 2.0 },
        { p: wLead2, r: 2.0, hot: false }, { p: wLead1, r: 1.8, hot: false },
        { p: wMid1, r: 1.7, hot: false }, { p: wMid2, r: 1.7, hot: false },
        { p: wTrail3, r: 2.1, hot: true, phase: side > 0 ? 1.8 : 0.7 },
        { p: wTrail2, r: 1.6, hot: false }, { p: wTrail1, r: 1.5, hot: false }
      );

      // 5. Haltere (local to halterePivots[side])
      const hp = halterePivots[side];
      const halTip = v3Sub(S([side * 48, 12, 2]), hp);
      haltereParts[side].lines.push({ a: [0, 0, 0], b: halTip, rgb: '147,205,255', alpha: 0.8, width: 1.05 });
      haltereParts[side].nodes.push({ p: halTip, r: 3.1, hot: true, phase: side > 0 ? 2.6 : 1.1 });

      // 6. 6 Articulated Legs (Alternating Tripod Groups A & B; rest flat on z = -45)
      const legChains = [
        [S([side * 20, -68, -12]), S([side * 44, -84, -26]), S([side * 52, -104, -46]), S([side * 48, -96, -62.5])],
        [S([side * 26, -34, -14]), S([side * 62, -18, -28]), S([side * 74, 4, -48]), S([side * 68, 14, -62.5])],
        [S([side * 20, -2, -14]), S([side * 50, 30, -28]), S([side * 58, 68, -48]), S([side * 50, 92, -62.5])],
      ];
      for (let legIdx = 0; legIdx < 3; legIdx++) {
        // Group A: L-fore, R-mid, L-hind; Group B: R-fore, L-mid, R-hind
        const isGroupA = (side < 0 && legIdx !== 1) || (side > 0 && legIdx === 1);
        legData.push({ side, legIdx, isGroupA, chain: legChains[legIdx] });
      }
    }

    // ---- Animation State & Hierarchical Rig ----
    const STATES = {
      PERCHED_IDLE: 'PERCHED_IDLE',
      WALK_FORWARD: 'WALK_FORWARD',
      PIVOT_BACK: 'PIVOT_BACK',
      TAKEOFF: 'TAKEOFF',
      FLIGHT_ROAM: 'FLIGHT_ROAM',
      LANDING: 'LANDING',
      STARTLED_ESCAPE: 'STARTLED_ESCAPE',
    };

    const initBr = sampleBranch(0.50);
    const flyRoot = {
      pos: [initBr.pos[0], initBr.pos[1], initBr.pos[2] + FOOT_OFFSET_Z],
      quat: Q.fromHeadingPitchBank(initBr.heading, 0, 0),
    };
    const rig = {
      bodyZ: 0, bodyPitch: 0, bodyRoll: 0,
      headYaw: 0, headPitch: 0,
      abBreath: 0, abPitch: 0,
      wingFold: 1, wingFlap: 0, wingBlur: 0,
      legTuck: 0, legPush: 0, groomAmt: 0,
      gaitPhase: 0, gaitAmp: 0, gaitDir: 1,
    };

    const fsm = {
      state: STATES.PERCHED_IDLE,
      timer: 0,
      duration: randRange(1.2, 2.6),
      heading: initBr.heading,
      branchU: 0.50,
      branchLat: 0,
      walkSign: 1,
      pivotTarget: initBr.heading,
      pivotMode: "turn",
      grooming: false,
      peekTarget: 0,
      peekTimer: 0,
      flickTimer: 0,
      // Flight
      spline: [],
      vel: [0, 0, 0],
      prevVel: [0, 0, 0],
      landStart: [0, 0, 0],
      landTargetU: 0.50,
      landTarget: [initBr.pos[0], initBr.pos[1], initBr.pos[2] + FOOT_OFFSET_Z],
      landHeading: initBr.heading,
      escapeDir: [0, -1, 1],
      escapeJumpOrigin: [0, 0, 0],
      // Effects
      trail: [],
      trailAccum: 0,
      ripples: [],
      sparks: [],
      startleFlash: 0,
    };

    function getBranchPerchPos(u, lat = 0) {
      const b = sampleBranch(u);
      const sx = -b.tangent[1];
      const sy = b.tangent[0];
      return {
        pos: [b.pos[0] + sx * lat, b.pos[1] + sy * lat, b.pos[2] + FOOT_OFFSET_Z],
        topZ: b.pos[2],
        heading: b.heading,
        tangent: b.tangent,
      };
    }

    function nearestBranchTopZ(x, y) {
      let bestD = Infinity;
      let best = sampleBranch(0.5);
      for (let i = 0; i <= 20; i++) {
        const b = sampleBranch(i / 20);
        const d = Math.hypot(x - b.pos[0], y - b.pos[1]);
        if (d < bestD) { bestD = d; best = b; }
      }
      return best;
    }

    function spawnRipple(x, y, z, maxR, duration, rgb) {
      fsm.ripples.push({ x, y, z, age: 0, dur: duration, maxR, rgb });
    }
    function spawnStartleBurst(worldPt) {
      const br = nearestBranchTopZ(flyRoot.pos[0], flyRoot.pos[1]);
      // 3 tight concentric cyan-white click rings like the reference image
      spawnRipple(br.pos[0], br.pos[1], br.pos[2] + 1.0, 56, 0.38, "186,230,253");
      spawnRipple(br.pos[0], br.pos[1], br.pos[2] + 1.0, 102, 0.56, "56,189,248");
      spawnRipple(br.pos[0], br.pos[1], br.pos[2] + 1.0, 152, 0.78, "125,211,252");
      fsm.startleFlash = 1.0;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + randRange(-0.2, 0.2);
        const sp = randRange(130, 260);
        fsm.sparks.push({
          pos: worldPt.slice(),
          vel: [Math.cos(a) * sp, Math.sin(a) * sp, randRange(45, 165)],
          age: 0,
          dur: randRange(0.28, 0.55),
        });
      }
    }

    function buildRoamSpline(startPos, endPos) {
      const pts = [startPos.slice()];
      const count = 4 + Math.floor(Math.random() * 2);
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2 + randRange(-0.45, 0.45);
        const r = randRange(95, 190);
        pts.push([
          clamp(Math.cos(a) * r, -185, 195),
          clamp(Math.sin(a) * r * 0.65 - 24, -140, 85),
          randRange(68, 192),
        ]);
      }
      pts.push(endPos.slice());
      return pts;
    }

    function buildEscapeSpline(startPos, dirNorm) {
      const side = Math.random() > 0.5 ? 1 : -1;
      const lat = v3Norm([-dirNorm[1] * side, dirNorm[0] * side, 0], [side, 0, 0]);
      const p1 = [
        clamp(startPos[0] + dirNorm[0] * 65 + lat[0] * 85, -195, 195),
        clamp(startPos[1] + dirNorm[1] * 65 + lat[1] * 70, -145, 85),
        clamp(startPos[2] + 95, 95, 190),
      ];
      const p2 = [
        clamp(p1[0] - lat[0] * 170, -200, 200),
        clamp(p1[1] - lat[1] * 110, -145, 85),
        randRange(140, 198),
      ];
      const p3 = [
        clamp(p2[0] + lat[0] * 160, -195, 195),
        clamp(p2[1] - 25, -140, 85),
        randRange(112, 178),
      ];
      const p4 = [randRange(-125, 125), randRange(-95, 55), randRange(95, 152)];
      return [startPos.slice(), p1, p2, p3, p4];
    }

    function enterState(next) {
      fsm.state = next;
      fsm.timer = 0;
      if (next === STATES.PERCHED_IDLE) {
        fsm.duration = randRange(1.0, 3.0);
        fsm.grooming = Math.random() < 0.42;
        fsm.peekTimer = randRange(0.25, 0.9);
        fsm.peekTarget = 0;
        fsm.flickTimer = Math.random() < 0.4 ? randRange(0.5, 1.8) : -1;
      } else if (next === STATES.WALK_FORWARD) {
        fsm.duration = randRange(0.25, 0.50);
        const br = sampleBranch(fsm.branchU);
        const fwdDot = Math.sin(fsm.heading) * br.tangent[0] + -Math.cos(fsm.heading) * br.tangent[1];
        fsm.walkSign = fwdDot >= 0 ? 1 : -1;
        rig.gaitDir = 1;
      } else if (next === STATES.PIVOT_BACK) {
        fsm.duration = randRange(0.40, 0.72);
        const br = sampleBranch(fsm.branchU);
        if (fsm.branchU > WALK_U_MAX - 0.08) {
          fsm.pivotMode = "turn";
          fsm.pivotTarget = wrapAngle(br.heading + Math.PI + randRange(-0.18, 0.18));
        } else if (fsm.branchU < WALK_U_MIN + 0.08) {
          fsm.pivotMode = "turn";
          fsm.pivotTarget = wrapAngle(br.heading + randRange(-0.18, 0.18));
        } else if (Math.random() < 0.35) {
          fsm.pivotMode = "back";
          fsm.pivotTarget = wrapAngle(fsm.heading + randRange(-0.22, 0.22));
          const fwdDot = Math.sin(fsm.heading) * br.tangent[0] + -Math.cos(fsm.heading) * br.tangent[1];
          fsm.walkSign = fwdDot >= 0 ? -1 : 1;
          rig.gaitDir = -1;
        } else {
          fsm.pivotMode = "turn";
          const curFwdDot = Math.sin(fsm.heading) * br.tangent[0] + -Math.cos(fsm.heading) * br.tangent[1];
          fsm.pivotTarget = wrapAngle(curFwdDot >= 0 ? br.heading + Math.PI : br.heading);
        }
      } else if (next === STATES.TAKEOFF) {
        fsm.duration = 0.55;
      } else if (next === STATES.FLIGHT_ROAM) {
        fsm.duration = randRange(4.2, 6.8);
        const tgtU = randRange(0.28, 0.78);
        const br = sampleBranch(tgtU);
        const endPt = [br.pos[0], br.pos[1], br.pos[2] + FOOT_OFFSET_Z + randRange(65, 115)];
        fsm.spline = buildRoamSpline(flyRoot.pos, endPt);
      } else if (next === STATES.LANDING) {
        fsm.duration = randRange(1.35, 1.75);
        fsm.landStart = flyRoot.pos.slice();
        fsm.landTargetU = randRange(0.28, 0.78);
        const perch = getBranchPerchPos(fsm.landTargetU, 0);
        fsm.landTarget = perch.pos;
        fsm.landHeading = Math.random() < 0.68 ? perch.heading : wrapAngle(perch.heading + Math.PI);
      }
    }

    function triggerStartledEscape(clickWorldPt) {
      const away = clickWorldPt
        ? v3Sub(flyRoot.pos, clickWorldPt)
        : [randRange(-1, 1), randRange(-1, 1), 0];
      const awayH = v3Norm([away[0], away[1], 0], [Math.cos(fsm.heading + Math.PI / 2), Math.sin(fsm.heading + Math.PI / 2), 0]);
      fsm.escapeDir = v3Norm([awayH[0] * 0.85, awayH[1] * 0.85, 1.0]);
      fsm.escapeJumpOrigin = flyRoot.pos.slice();
      fsm.state = STATES.STARTLED_ESCAPE;
      fsm.timer = 0;
      fsm.duration = randRange(1.6, 2.9);
      fsm.spline = buildEscapeSpline(
        v3Add(flyRoot.pos, [fsm.escapeDir[0] * 38, fsm.escapeDir[1] * 38, 46]),
        fsm.escapeDir
      );
      rig.wingFold = 0;
      rig.wingBlur = 1;
      rig.legPush = 1.0;
      rig.groomAmt = 0;
      rig.gaitAmp = 0;
      rig.bodyZ = 0;
      fsm.vel = [fsm.escapeDir[0] * 260, fsm.escapeDir[1] * 260, 295];
      spawnStartleBurst(clickWorldPt || flyRoot.pos);
    }

    function updateSimulation(nowSec, dt) {
      if (reducedMotion) {
        const p = getBranchPerchPos(0.50, 0);
        flyRoot.pos = p.pos;
        flyRoot.quat = Q.fromHeadingPitchBank(p.heading, 0, 0);
        rig.wingFold = 1;
        rig.wingBlur = 0;
        rig.legTuck = 0;
        rig.gaitAmp = 0;
        return;
      }

      fsm.timer += dt;
      fsm.startleFlash = damp(fsm.startleFlash, 0, 5.2, dt);

      for (let i = fsm.ripples.length - 1; i >= 0; i--) {
        fsm.ripples[i].age += dt;
        if (fsm.ripples[i].age >= fsm.ripples[i].dur) fsm.ripples.splice(i, 1);
      }
      for (let i = fsm.sparks.length - 1; i >= 0; i--) {
        const sp = fsm.sparks[i];
        sp.age += dt;
        sp.pos = v3Add(sp.pos, v3Scale(sp.vel, dt));
        sp.vel = v3Scale(sp.vel, Math.exp(-3.5 * dt));
        sp.vel[2] -= 180 * dt;
        if (sp.age >= sp.dur) fsm.sparks.splice(i, 1);
      }

      let targetWingFold = 1;
      let targetWingBlur = 0;
      let targetWingFlap = 0;
      let targetLegTuck = 0;
      let targetLegPush = 0;
      let targetGroom = 0;
      let targetGaitAmp = 0;
      let targetBodyZ = 0;
      let targetBodyPitch = 0;
      let targetBodyRoll = 0;
      let targetHeadYaw = 0;
      let targetHeadPitch = 0;
      let targetQuat = Q.fromHeadingPitchBank(fsm.heading, 0, 0);
      let quatSpeed = 9;
      let recordTrail = false;

      if (fsm.state === STATES.PERCHED_IDLE) {
        const p = getBranchPerchPos(fsm.branchU, fsm.branchLat);
        flyRoot.pos[0] = damp(flyRoot.pos[0], p.pos[0], 14, dt);
        flyRoot.pos[1] = damp(flyRoot.pos[1], p.pos[1], 14, dt);
        flyRoot.pos[2] = damp(flyRoot.pos[2], p.pos[2], 14, dt);
        fsm.vel = [0, 0, 0];
        rig.abBreath = Math.sin(nowSec * 2.4) * 0.048;
        rig.abPitch = Math.sin(nowSec * 2.4 - 0.5) * 0.035;
        fsm.peekTimer -= dt;
        if (fsm.peekTimer <= 0) {
          fsm.peekTarget = Math.random() < 0.65 ? randRange(-0.36, 0.36) : 0;
          fsm.peekTimer = randRange(0.45, 0.95);
        }
        targetHeadYaw = fsm.peekTarget;
        targetHeadPitch = Math.sin(nowSec * 1.7) * 0.04;
        if (fsm.grooming && fsm.timer > 0.25 && fsm.timer < Math.min(fsm.duration - 0.2, 1.9)) {
          targetGroom = 1;
          targetHeadPitch = -0.10;
        }
        if (fsm.flickTimer > 0 && Math.abs(fsm.timer - fsm.flickTimer) < 0.14) {
          targetWingFlap = Math.sin((fsm.timer - fsm.flickTimer + 0.14) * 32) * 0.20;
          targetWingFold = 0.72;
        } else {
          targetWingFlap = Math.sin(nowSec * 2.4) * 0.018;
        }
        if (fsm.timer >= fsm.duration) {
          const nearEnd = fsm.branchU < WALK_U_MIN + 0.08 || fsm.branchU > WALK_U_MAX - 0.08;
          const r = Math.random();
          if (nearEnd) {
            enterState(r < 0.70 ? STATES.PIVOT_BACK : STATES.TAKEOFF);
          } else if (r < 0.45) {
            enterState(STATES.WALK_FORWARD);
          } else if (r < 0.68) {
            enterState(STATES.PIVOT_BACK);
          } else {
            enterState(STATES.TAKEOFF);
          }
        }
      } else if (fsm.state === STATES.WALK_FORWARD) {
        const speedU = 0.17;
        const nextU = fsm.branchU + fsm.walkSign * speedU * dt;
        if (nextU < WALK_U_MIN || nextU > WALK_U_MAX) {
          fsm.branchU = clamp(nextU, WALK_U_MIN, WALK_U_MAX);
          enterState(Math.random() < 0.75 ? STATES.PIVOT_BACK : STATES.TAKEOFF);
        } else {
          fsm.branchU = nextU;
          const p = getBranchPerchPos(fsm.branchU, fsm.branchLat);
          flyRoot.pos = p.pos;
          const targetH = fsm.walkSign >= 0 ? p.heading : wrapAngle(p.heading + Math.PI);
          fsm.heading = dampAngle(fsm.heading, targetH, 10, dt);
          rig.gaitPhase += dt * 30;
          targetGaitAmp = 1.0;
          targetBodyZ = Math.abs(Math.sin(rig.gaitPhase)) * 1.4;
          targetBodyRoll = Math.sin(rig.gaitPhase) * 0.03;
          targetQuat = Q.fromHeadingPitchBank(fsm.heading, 0, 0);
          if (fsm.timer >= fsm.duration) {
            enterState(Math.random() < 0.72 ? STATES.PERCHED_IDLE : STATES.PIVOT_BACK);
          }
        }
      } else if (fsm.state === STATES.PIVOT_BACK) {
        if (fsm.timer > 0.10) {
          fsm.heading = dampAngle(fsm.heading, fsm.pivotTarget, 11, dt);
          rig.gaitPhase += dt * 26;
          targetGaitAmp = 0.85;
          if (fsm.pivotMode === "back") {
            fsm.branchU = clamp(fsm.branchU + fsm.walkSign * 0.10 * dt, WALK_U_MIN, WALK_U_MAX);
          }
          const p = getBranchPerchPos(fsm.branchU, fsm.branchLat);
          flyRoot.pos = p.pos;
          targetQuat = Q.fromHeadingPitchBank(fsm.heading, 0, 0);
        }
        if (fsm.timer >= fsm.duration) {
          const atMid = fsm.branchU > WALK_U_MIN + 0.1 && fsm.branchU < WALK_U_MAX - 0.1;
          enterState(atMid && Math.random() < 0.38 ? STATES.WALK_FORWARD : STATES.PERCHED_IDLE);
        }
      } else if (fsm.state === STATES.TAKEOFF) {
        const p = clamp(fsm.timer / fsm.duration, 0, 1);
        targetWingFold = 0;
        targetWingBlur = smoothstep(0.10, 0.45, p);
        targetWingFlap = Math.sin(nowSec * 52) * 0.44 * clamp(p * 2.2, 0.25, 1);
        if (p < 0.36) {
          targetBodyZ = -5 * smoothstep(0, 0.35, p);
          targetBodyPitch = -0.05;
        } else {
          const liftU = smoothstep(0.36, 1.0, p);
          targetLegPush = Math.sin(liftU * Math.PI) * 0.8;
          targetLegTuck = smoothstep(0.55, 1.0, p);
          const climbSpeed = 245 * liftU;
          flyRoot.pos[0] += Math.sin(fsm.heading) * 65 * liftU * dt;
          flyRoot.pos[1] -= Math.cos(fsm.heading) * 65 * liftU * dt;
          flyRoot.pos[2] += climbSpeed * dt;
          fsm.vel = [Math.sin(fsm.heading) * 65 * liftU, -Math.cos(fsm.heading) * 65 * liftU, climbSpeed];
          targetQuat = Q.fromHeadingPitchBank(fsm.heading, 0.32 * liftU, 0);
          recordTrail = true;
        }
        if (p >= 1) enterState(STATES.FLIGHT_ROAM);
      } else if (fsm.state === STATES.FLIGHT_ROAM) {
        const u = clamp(fsm.timer / fsm.duration, 0, 1);
        const targetPos = sampleSpline(fsm.spline, u);
        targetPos[0] += Math.sin(nowSec * 3.1) * 7 + Math.cos(nowSec * 1.9) * 4;
        targetPos[1] += Math.cos(nowSec * 2.7) * 6;
        targetPos[2] = Math.max(52, targetPos[2] + Math.sin(nowSec * 3.9) * 6);

        const prevPos = flyRoot.pos.slice();
        flyRoot.pos = [
          damp(flyRoot.pos[0], targetPos[0], 8.5, dt),
          damp(flyRoot.pos[1], targetPos[1], 8.5, dt),
          damp(flyRoot.pos[2], targetPos[2], 8.5, dt),
        ];
        const rawVel = dt > 1e-4 ? v3Scale(v3Sub(flyRoot.pos, prevPos), 1 / dt) : fsm.vel;
        fsm.prevVel = fsm.vel.slice();
        fsm.vel = [
          damp(fsm.vel[0], rawVel[0], 10, dt),
          damp(fsm.vel[1], rawVel[1], 10, dt),
          damp(fsm.vel[2], rawVel[2], 10, dt),
        ];
        const speed = v3Len(fsm.vel);
        if (speed > 12) {
          const fwd = v3Norm(fsm.vel);
          const acc = dt > 1e-4 ? v3Scale(v3Sub(fsm.vel, fsm.prevVel), 1 / dt) : [0, 0, 0];
          const right = v3Norm(v3Cross([0, 0, 1], fwd), [1, 0, 0]);
          const bankAngle = clamp(-v3Dot(acc, right) * 0.0012, -0.52, 0.52);
          targetQuat = Q.norm(Q.mul(Q.fromForwardUp(fwd, [0, 0, 1]), Q.fromAxisAngle(0, 1, 0, bankAngle)));
          fsm.heading = Math.atan2(fwd[0], -fwd[1]);
        } else {
          targetQuat = flyRoot.quat;
        }
        quatSpeed = 9.5;
        targetWingFold = 0;
        targetWingBlur = 1;
        targetWingFlap = Math.sin(nowSec * 58) * 0.44;
        targetLegTuck = 1;
        recordTrail = true;

        if (u >= 1) enterState(STATES.LANDING);
      } else if (fsm.state === STATES.LANDING) {
        const u = clamp(fsm.timer / fsm.duration, 0, 1);
        const ease = 1 - Math.pow(1 - u, 2.3);
        const arcZ = Math.sin(u * Math.PI) * 18;
        const targetPos = [
          lerp(fsm.landStart[0], fsm.landTarget[0], ease),
          lerp(fsm.landStart[1], fsm.landTarget[1], ease),
          Math.max(fsm.landTarget[2], lerp(fsm.landStart[2], fsm.landTarget[2], ease) + arcZ * (1 - u)),
        ];
        const prevPos = flyRoot.pos.slice();
        flyRoot.pos = [
          damp(flyRoot.pos[0], targetPos[0], 9.0, dt),
          damp(flyRoot.pos[1], targetPos[1], 9.0, dt),
          damp(flyRoot.pos[2], targetPos[2], 9.0, dt),
        ];
        if (dt > 1e-4) fsm.vel = v3Scale(v3Sub(flyRoot.pos, prevPos), 1 / dt);
        fsm.heading = dampAngle(fsm.heading, fsm.landHeading, 6, dt);

        const flare = Math.sin(smoothstep(0.18, 0.92, u) * Math.PI) * 0.28;
        targetQuat = Q.fromHeadingPitchBank(fsm.heading, flare, 0);
        quatSpeed = 10;
        const altAbovePad = flyRoot.pos[2] - fsm.landTarget[2];
        targetLegTuck = u > 0.35 || altAbovePad < 48 ? 0 : 1;
        targetWingFold = u > 0.92 ? 1 : 0;
        targetWingBlur = u < 0.88 ? 1 - 0.35 * u : 0;
        targetWingFlap = Math.sin(nowSec * 52) * 0.40 * (1 - smoothstep(0.85, 1.0, u));
        recordTrail = u < 0.72;

        if (u >= 1 || (u > 0.65 && altAbovePad <= 1.0)) {
          fsm.branchU = fsm.landTargetU;
          const p = getBranchPerchPos(fsm.branchU, 0);
          flyRoot.pos = p.pos;
          rig.bodyZ = -5.5;
          rig.wingFold = 1;
          rig.wingBlur = 0;
          rig.legTuck = 0;
          spawnRipple(p.pos[0], p.pos[1], p.topZ + 1.0, 120, 0.88, "56,189,248");
          enterState(STATES.PERCHED_IDLE);
        }
      } else if (fsm.state === STATES.STARTLED_ESCAPE) {
        recordTrail = true;
        targetWingFold = 0;
        targetWingBlur = 1;
        targetWingFlap = Math.sin(nowSec * 74) * 0.50;
        quatSpeed = 14;

        if (fsm.timer < 0.15) {
          const p = fsm.timer / 0.15;
          targetLegPush = 1.0 - p * 0.7;
          targetLegTuck = p;
          flyRoot.pos = v3Add(flyRoot.pos, v3Scale(fsm.vel, dt));
          fsm.vel[2] = damp(fsm.vel[2], 325, 12, dt);
          targetQuat = Q.fromForwardUp(v3Norm(fsm.vel), [0, 0, 1]);
          fsm.heading = Math.atan2(fsm.vel[0], -fsm.vel[1]);
        } else {
          const u = clamp((fsm.timer - 0.15) / Math.max(0.2, fsm.duration - 0.15), 0, 1);
          const targetPos = sampleSpline(fsm.spline, u);
          targetPos[0] += Math.sin(fsm.timer * 15) * 14 * (1 - u);
          targetPos[2] = Math.max(60, targetPos[2]);

          const prevPos = flyRoot.pos.slice();
          const trackSpeed = lerp(15, 9, smoothstep(0.65, 1.0, u));
          flyRoot.pos = [
            damp(flyRoot.pos[0], targetPos[0], trackSpeed, dt),
            damp(flyRoot.pos[1], targetPos[1], trackSpeed, dt),
            damp(flyRoot.pos[2], targetPos[2], trackSpeed, dt),
          ];
          const rawVel = dt > 1e-4 ? v3Scale(v3Sub(flyRoot.pos, prevPos), 1 / dt) : fsm.vel;
          fsm.prevVel = fsm.vel.slice();
          fsm.vel = [
            damp(fsm.vel[0], rawVel[0], 14, dt),
            damp(fsm.vel[1], rawVel[1], 14, dt),
            damp(fsm.vel[2], rawVel[2], 14, dt),
          ];
          const speed = v3Len(fsm.vel);
          if (speed > 10) {
            const fwd = v3Norm(fsm.vel);
            const acc = dt > 1e-4 ? v3Scale(v3Sub(fsm.vel, fsm.prevVel), 1 / dt) : [0, 0, 0];
            const right = v3Norm(v3Cross([0, 0, 1], fwd), [1, 0, 0]);
            const bankAngle = clamp(-v3Dot(acc, right) * 0.0014, -0.62, 0.62);
            targetQuat = Q.norm(Q.mul(Q.fromForwardUp(fwd, [0, 0, 1]), Q.fromAxisAngle(0, 1, 0, bankAngle)));
            fsm.heading = Math.atan2(fwd[0], -fwd[1]);
          }
          targetLegTuck = 1;
          if (u >= 1) enterState(STATES.FLIGHT_ROAM);
        }
      }

      flyRoot.quat = Q.slerp(flyRoot.quat, targetQuat, dampAlpha(quatSpeed, dt));
      rig.bodyZ = damp(rig.bodyZ, targetBodyZ, 12, dt);
      rig.bodyPitch = damp(rig.bodyPitch, targetBodyPitch, 10, dt);
      rig.bodyRoll = damp(rig.bodyRoll, targetBodyRoll, 10, dt);
      rig.headYaw = damp(rig.headYaw, targetHeadYaw, 12, dt);
      rig.headPitch = damp(rig.headPitch, targetHeadPitch, 10, dt);
      rig.wingFold = damp(rig.wingFold, targetWingFold, fsm.state === STATES.STARTLED_ESCAPE ? 30 : 12, dt);
      rig.wingBlur = damp(rig.wingBlur, targetWingBlur, 14, dt);
      rig.wingFlap = targetWingFlap;
      rig.legTuck = damp(rig.legTuck, targetLegTuck, 12, dt);
      rig.legPush = damp(rig.legPush, targetLegPush, 16, dt);
      rig.groomAmt = damp(rig.groomAmt, targetGroom, 11, dt);
      rig.gaitAmp = damp(rig.gaitAmp, targetGaitAmp, 14, dt);

      if (recordTrail) {
        fsm.trailAccum += dt;
        if (fsm.trailAccum >= 0.028) {
          fsm.trailAccum = 0;
          fsm.trail.unshift(flyRoot.pos.slice());
          if (fsm.trail.length > 22) fsm.trail.pop();
        }
      } else if (fsm.trail.length) {
        fsm.trailAccum += dt;
        if (fsm.trailAccum >= 0.035) {
          fsm.trailAccum = 0;
          fsm.trail.pop();
        }
      }
    }

    // ---- Camera, Projection & Analytic 3D Ray-Sphere Raycaster ----
    let rafId = 0;
    let running = false;
    let lastTs = 0;
    let t = 0;
    let width = 660;
    let height = 660;
    let dpr = 1;
    let hoverYawTarget = 0;
    let hoverYaw = 0;
    let hoverPitchTarget = 0;
    let hoverPitch = 0;
    let lastFeetErrorMax = 0;
    let lastFeetOutside = 0;

    const CAM_FOV = 800;
    const CAM_Z = 760;

    function getCamera() {
      const camYaw = reducedMotion ? -0.14 : -0.14 + hoverYaw;
      const camPitch = reducedMotion ? 1.06 : 1.06 + hoverPitch;
      return {
        centerX: width * 0.49,
        centerY: height * 0.66,
        scale: Math.min(width, height) / 700,
        cy: Math.cos(camYaw),
        sy: Math.sin(camYaw),
        cp: Math.cos(camPitch),
        sp: Math.sin(camPitch),
      };
    }

    function projectWorld(p, cam) {
      const x1 = p[0] * cam.cy + p[2] * cam.sy;
      const z1 = -p[0] * cam.sy + p[2] * cam.cy;
      const y2 = p[1] * cam.cp - z1 * cam.sp;
      const z2 = p[1] * cam.sp + z1 * cam.cp;
      const k = CAM_FOV / Math.max(140, CAM_Z - z2);
      return { x: cam.centerX + x1 * k * cam.scale, y: cam.centerY + y2 * k * cam.scale, z: z2, k };
    }

    function screenToWorldRay(mx, my, cam) {
      // Camera space origin & normalized ray direction (camera looks along -Z)
      const oc = [0, 0, CAM_Z];
      const dc = v3Norm([
        (mx - cam.centerX) / (CAM_FOV * cam.scale),
        (my - cam.centerY) / (CAM_FOV * cam.scale),
        -1,
      ]);
      const invRot = (v) => {
        // Undo camPitch (transpose of X-rotation)
        const y1 = v[1] * cam.cp + v[2] * cam.sp;
        const z1 = -v[1] * cam.sp + v[2] * cam.cp;
        const x1 = v[0];
        // Undo camYaw (transpose of Y-rotation)
        const x0 = x1 * cam.cy - z1 * cam.sy;
        const z0 = x1 * cam.sy + z1 * cam.cy;
        return [x0, y1, z0];
      };
      return { origin: invRot(oc), dir: v3Norm(invRot(dc)) };
    }

    function raySphereHit(ray, center, radius) {
      const oc = v3Sub(ray.origin, center);
      const b = v3Dot(oc, ray.dir);
      const c = v3Dot(oc, oc) - radius * radius;
      const disc = b * b - c;
      if (disc < 0) return null;
      const tHit = -b - Math.sqrt(disc);
      if (tHit <= 0) return null;
      return { hit: true, point: v3Add(ray.origin, v3Scale(ray.dir, tHit)), dist: tHit };
    }

    function depthAlpha(z) {
      return clamp((z + 250) / 500, 0.28, 1.0);
    }

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width || canvas.clientWidth || 660));
      const h = Math.max(120, Math.round(rect.height || canvas.clientHeight || w));
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      if (w === width && h === height && nextDpr === dpr && canvas.width === Math.round(w * nextDpr)) return;
      width = w;
      height = h;
      dpr = nextDpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    // ---- Rendering (Hierarchical Rig + Painter's Algorithm) ----
    function drawFrame(nowSec, dt) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cam = getCamera();
      const projW = (pt) => projectWorld(pt, cam);

      // Ambient blue glow (brief bright pulse on startle click)
      const glowAlpha = 0.16 + fsm.startleFlash * 0.14;
      const glow = ctx.createRadialGradient(
        cam.centerX, cam.centerY - 24 * cam.scale, 8,
        cam.centerX, cam.centerY, 330 * cam.scale
      );
      glow.addColorStop(0, `rgba(56, 189, 248, ${glowAlpha.toFixed(3)})`);
      glow.addColorStop(0.5, 'rgba(29, 78, 216, 0.07)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      const drawList = [];

      // --- 0. Telemetry Radar Circles & Hairline Crosshair (Backdrop) ---
      const radCx = width * 0.50;
      const radCy = height * 0.44;
      ctx.save();
      ctx.strokeStyle = "rgba(96, 165, 250, 0.09)";
      ctx.lineWidth = 1;
      for (const rr of [160, 265, 360]) {
        ctx.beginPath();
        ctx.arc(radCx, radCy, rr * cam.scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(96, 165, 250, 0.07)";
      ctx.beginPath();
      ctx.moveTo(radCx, 0);
      ctx.lineTo(radCx, height);
      ctx.moveTo(0, radCy);
      ctx.lineTo(width, radCy);
      ctx.stroke();
      ctx.restore();

      const airborneAmt = clamp((flyRoot.pos[2] - FOOT_OFFSET_Z + 44) / 60, 0, 1);

      // Receding 3D perspective floor grid below branch
      for (const [gA, gB] of floorGridLines) {
        const pA = projW(gA);
        const pB = projW(gB);
        const mz = (pA.z + pB.z) * 0.5;
        drawList.push({
          type: "line",
          z: mz - 120,
          a: pA,
          b: pB,
          rgb: "56,189,248",
          alpha: clamp(0.08 * depthAlpha(mz), 0.02, 0.11),
          width: 0.7,
        });
      }

      // --- A. 3D Low-Poly Wireframe Tree Branch / Twig ---
      for (const part of ALL_BRANCH_PARTS) {
        for (const tri of part.tris) {
          const pts = tri.pts.map(projW);
          const mz = (pts[0].z + pts[1].z + pts[2].z) / 3;
          const isCap = tri.kind === "cap";
          drawList.push({
            type: "facet",
            z: mz - 24,
            pts,
            fillRgb: isCap ? "16,48,88" : "9,28,54",
            fillAlpha: clamp((isCap ? 0.60 : 0.42) * depthAlpha(mz) + fsm.startleFlash * 0.14, 0.18, 0.76),
            strokeRgb: isCap ? "147,205,255" : "96,165,250",
            strokeAlpha: clamp((isCap ? 0.75 : 0.34) * depthAlpha(mz) + fsm.startleFlash * 0.35, 0.16, 0.92),
            width: isCap ? 1.0 : 0.75,
          });
        }
        for (const e of part.edges) {
          const a = projW(e.a);
          const b = projW(e.b);
          const mz = (a.z + b.z) * 0.5;
          drawList.push({
            type: "line",
            z: mz - 22,
            a,
            b,
            rgb: e.kind === "rim" ? "147,205,255" : "125,196,255",
            alpha: clamp((e.kind === "rim" ? 0.78 : 0.28) * depthAlpha(mz) + fsm.startleFlash * 0.32, 0.12, 0.96),
            width: (e.kind === "rim" ? 1.25 : 0.7) * cam.scale,
          });
        }
        for (const v of part.verts) {
          const p = projW(v.p);
          const flash = fsm.startleFlash * 0.55;
          drawList.push({
            type: "node",
            z: p.z - 20,
            p,
            r: (v.tip ? 2.1 : 1.5 + fsm.startleFlash * 0.9) * p.k * cam.scale,
            hot: v.tip || fsm.startleFlash > 0.25,
            alpha: clamp((v.tip ? 0.72 : 0.52) * depthAlpha(p.z) + flash, 0.22, 1.0),
          });
        }
      }

      function addFlatRing(ringPts, rgb, alpha, dashed, zBias) {
        const proj = ringPts.map(projW);
        for (let i = 0; i < proj.length; i++) {
          if (dashed && i % 2 === 1) continue;
          const a = proj[i];
          const b = proj[(i + 1) % proj.length];
          const mz = (a.z + b.z) * 0.5;
          drawList.push({
            type: "line", z: mz + zBias, a, b, rgb,
            alpha: alpha * (0.65 + 0.35 * depthAlpha(mz)), width: 1.15 * cam.scale,
          });
        }
      }

      // Dynamic contact shadow on branch top surface directly beneath fly
      const shBr = nearestBranchTopZ(flyRoot.pos[0], flyRoot.pos[1]);
      const altAboveBranch = Math.max(0, flyRoot.pos[2] - FOOT_OFFSET_Z - shBr.pos[2]);
      const shadowAlpha = clamp(0.42 * (1 - altAboveBranch / 160), 0.04, 0.42);
      const shSpread = 1 + altAboveBranch / 170;
      const shPts = [];
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        shPts.push(projW([
          shBr.pos[0] + Math.cos(a) * 34 * shSpread,
          shBr.pos[1] + Math.sin(a) * 20 * shSpread,
          shBr.pos[2] + 0.8,
        ]));
      }
      drawList.push({
        type: "facet", z: projW(shBr.pos).z - 16, pts: shPts,
        fillRgb: "2,8,20", fillAlpha: shadowAlpha,
        strokeRgb: "56,189,248", strokeAlpha: shadowAlpha * 0.25, width: 0.5,
      });

      // Concentric glowing cyan click & touchdown ripples on branch surface
      for (const rip of fsm.ripples) {
        const u = clamp(rip.age / rip.dur, 0, 1);
        const rad = lerp(12, rip.maxR, 1 - Math.pow(1 - u, 2));
        addFlatRing(makeFlatRing(rad, 32, rip.z, rip.x, rip.y), rip.rgb, 0.90 * (1 - u), false, -14);
      }

      // Startle burst sparks
      for (const sp of fsm.sparks) {
        const u = clamp(sp.age / sp.dur, 0, 1);
        const p = projW(sp.pos);
        drawList.push({
          type: "node", z: p.z + 6, p, r: (2.6 - u * 1.4) * p.k * cam.scale,
          hot: true, alpha: 1 - u,
        });
      }

      // --- B. Glowing Flight Slipstream Trail + Sparkling Dots ---
      for (let i = 0; i < fsm.trail.length - 1; i++) {
        const pA = projW(fsm.trail[i]);
        const pB = projW(fsm.trail[i + 1]);
        const fade = 1 - i / Math.max(1, fsm.trail.length - 1);
        drawList.push({
          type: "line", z: (pA.z + pB.z) * 0.5 - 3, a: pA, b: pB,
          rgb: fsm.state === STATES.STARTLED_ESCAPE ? "186,230,253" : "56,189,248",
          alpha: (fsm.state === STATES.STARTLED_ESCAPE ? 0.55 : 0.36) * fade * fade,
          width: Math.max(0.7, 2.4 * fade * cam.scale),
        });
        if (i % 2 === 1) {
          const jx = Math.sin(i * 4.7 + nowSec * 1.8) * 9 * fade;
          const jy = Math.cos(i * 3.1 - nowSec * 1.4) * 7 * fade;
          drawList.push({
            type: "node",
            z: pA.z - 1,
            p: { x: pA.x + jx, y: pA.y + jy, z: pA.z, k: pA.k },
            r: (1.5 + 0.9 * fade) * cam.scale,
            hot: true,
            alpha: clamp(0.65 * fade, 0.08, 0.85),
          });
        }
      }

      // --- C. Hierarchical Rig Transforms (part -> bodyGroup -> flyRoot -> screen) ---
      const bodyQ = Q.fromHeadingPitchBank(0, rig.bodyPitch, rig.bodyRoll);
      const bodyOffset = [0, 0, rig.bodyZ];
      const bodyToWorld = (p) => v3Add(flyRoot.pos, Q.rotateVec(flyRoot.quat, v3Add(bodyOffset, Q.rotateVec(bodyQ, p))));

      function pushPart(part, toBodyFn, alphaMul = 1, rgbOverride = null) {
        for (const f of part.facets) {
          const proj = f.pts.map((pt) => projW(bodyToWorld(toBodyFn(pt))));
          let mz = 0;
          for (const q of proj) mz += q.z;
          mz /= proj.length;
          const da = depthAlpha(mz);
          const ax = proj[1].x - proj[0].x, ay = proj[1].y - proj[0].y;
          const bx = proj[2].x - proj[0].x, by = proj[2].y - proj[0].y;
          const facing = f.kind === 'wing' ? clamp(Math.abs(ax * by - ay * bx) / (3000 * cam.scale * cam.scale), 0.35, 1.35) : 1;
          drawList.push({
            type: 'facet', z: mz, pts: proj,
            fillRgb: rgbOverride || f.fillRgb,
            fillAlpha: clamp(f.fillAlpha * da * facing * alphaMul + fsm.startleFlash * 0.14 * alphaMul, 0.02, 0.85),
            strokeRgb: fsm.startleFlash > 0.25 ? '186,230,253' : f.strokeRgb,
            strokeAlpha: clamp(f.strokeAlpha * da * alphaMul + fsm.startleFlash * 0.24 * alphaMul, 0.05, 0.96),
            width: f.kind === 'wing' ? 0.85 : 0.8,
          });
        }
        for (const ln of part.lines) {
          const a = projW(bodyToWorld(toBodyFn(ln.a, ln.antSide, ln.antIdxA)));
          const b = projW(bodyToWorld(toBodyFn(ln.b, ln.antSide, ln.antIdxB)));
          const mz = (a.z + b.z) * 0.5;
          drawList.push({
            type: 'line', z: mz + 1, a, b,
            rgb: fsm.startleFlash > 0.25 ? '186,230,253' : (rgbOverride || ln.rgb),
            alpha: clamp(ln.alpha * depthAlpha(mz) * alphaMul + fsm.startleFlash * 0.2 * alphaMul, 0.05, 1.0),
            width: ln.width * ((a.k + b.k) * 0.45) * cam.scale,
          });
        }
        for (const nd of part.nodes) {
          const p = projW(bodyToWorld(toBodyFn(nd.p, nd.antSide, nd.antIdx)));
          const pulse = nd.hot && !reducedMotion ? 0.72 + 0.28 * Math.sin(nowSec * 2.5 + (nd.phase || 0)) : 1;
          drawList.push({
            type: 'node', z: p.z + 2, p, r: nd.r * p.k * cam.scale,
            hot: nd.hot || fsm.startleFlash > 0.3,
            alpha: clamp(depthAlpha(p.z) * pulse * alphaMul + fsm.startleFlash * 0.25 * alphaMul, 0.06, 1.0),
          });
        }
      }

      // Thorax
      pushPart(bodyPart, (p) => p);

      // Abdomen (breathing scale + pitch)
      const abQ = Q.fromAxisAngle(1, 0, 0, rig.abPitch);
      pushPart(abPart, (p) => {
        const s = 1 + rig.abBreath;
        return v3Add(abPivot, Q.rotateVec(abQ, [p[0] * s, p[1], p[2] * s]));
      });

      // Head + twitching antennae
      const headQ = Q.fromHeadingPitchBank(rig.headYaw, rig.headPitch, 0);
      pushPart(headPart, (p, antSide, antIdx) => {
        let lp = p;
        if (antSide && antIdx > 0 && !reducedMotion) {
          const w = antIdx / 3;
          lp = [
            p[0] + antSide * Math.sin(nowSec * 4.2 + antSide) * 1.8 * w,
            p[1],
            p[2] + Math.cos(nowSec * 5.0) * 2.2 * w,
          ];
        }
        return v3Add(headPivot, Q.rotateVec(headQ, lp));
      });

      // Wings (V-folded when perched; fast buzzing + 2 ghost motion-blur layers in flight)
      function makeWingToBody(side, flapOverride) {
        const wp = wingPivots[side];
        const sweepAng = side * rig.wingFold * 1.06;
        const tentAng = -side * rig.wingFold * 0.22;
        const flapAng = side * flapOverride;
        const qSweep = Q.fromAxisAngle(0, 0, 1, sweepAng);
        const qFlap = Q.fromAxisAngle(0, 1, 0, tentAng + flapAng);
        const qWing = Q.mul(qSweep, qFlap);
        return (p) => v3Add(wp, Q.rotateVec(qWing, p));
      }
      for (const side of [-1, 1]) {
        const mainAlpha = 1 - rig.wingBlur * 0.32;
        const wFn = makeWingToBody(side, rig.wingFlap);
        pushPart(wingParts[side], wFn, mainAlpha);
        if (rig.wingBlur > 0.2) {
          pushPart(wingParts[side], makeWingToBody(side, -rig.wingFlap * 0.65), 0.28 * rig.wingBlur, '56,189,248');
          pushPart(wingParts[side], makeWingToBody(side, rig.wingFlap * 0.45), 0.20 * rig.wingBlur, '125,211,252');
        }
        // Haltere counter-oscillation
        const hp = halterePivots[side];
        const qHal = Q.fromAxisAngle(0, 1, 0, -side * rig.wingFlap * 1.15);
        pushPart(haltereParts[side], (p) => v3Add(hp, Q.rotateVec(qHal, p)));
      }

      // Wing vein sparks
      if (!reducedMotion) {
        for (const vp of wingSparkPaths) {
          const u = ((nowSec / 2.2) + vp.offset) % 1;
          const tailU = Math.max(0, u - 0.14);
          const wFn = makeWingToBody(vp.side, rig.wingFlap);
          const hp = projW(bodyToWorld(wFn(samplePolyline(vp.pts, u))));
          const tp = projW(bodyToWorld(wFn(samplePolyline(vp.pts, tailU))));
          const fade = Math.sin(u * Math.PI);
          drawList.push({
            type: 'line', z: (hp.z + tp.z) * 0.5 + 3, a: tp, b: hp,
            rgb: '186,230,253', alpha: clamp(0.75 * fade * depthAlpha(hp.z), 0, 0.9),
            width: 1.7 * hp.k * cam.scale,
          });
          drawList.push({
            type: 'node', z: hp.z + 4, p: hp, r: 2.0 * hp.k * cam.scale,
            hot: true, alpha: clamp(0.85 * fade * depthAlpha(hp.z), 0, 1),
          });
        }
      }

      // 6 Articulated Legs (Alternating Tripod Gait + Per-Foot 3D Bark Surface Contact IK)
      lastFeetErrorMax = 0;
      lastFeetOutside = 0;
      const altForLegs = Math.max(0, flyRoot.pos[2] - FOOT_OFFSET_Z - shBr.pos[2]);
      const altGroundFactor = 1 - smoothstep(0, 26, altForLegs);
      for (const leg of legData) {
        const { side, legIdx, isGroupA, chain } = leg;
        const ph = rig.gaitPhase + (isGroupA ? 0 : Math.PI);
        const sLift = Math.max(0, Math.sin(ph));
        const stride = -Math.cos(ph) * 10 * rig.gaitDir * rig.gaitAmp;

        const localPts = chain.map((base, j) => {
          const w = j / 3;
          if (!w) return base;
          let dx = -side * 22 * w * rig.legTuck;
          let dy = ((legIdx === 0 ? 22 : legIdx === 2 ? -24 : 2) * w * rig.legTuck) + stride * w;
          let dz = 22 * w * rig.legTuck + sLift * 8.5 * rig.gaitAmp * w - 8 * rig.legPush * w;
          if (legIdx === 0 && rig.groomAmt > 0.01) {
            const rub = Math.sin(nowSec * 20 + (side > 0 ? 0 : Math.PI));
            dx += (-side * 28 + side * rub * 4) * w * rig.groomAmt;
            dy += (-6 + rub * 5) * w * rig.groomAmt;
            dz += 22 * w * rig.groomAmt;
          }
          return [base[0] + dx, base[1] + dy, base[2] + dz];
        });

        const worldPts = localPts.map((pt) => bodyToWorld(pt));
        const groomFree = legIdx === 0 ? 1 - rig.groomAmt : 1;
        const groundLock = clamp((1 - rig.legTuck) * (1 - rig.legPush * 0.8), 0, 1) * groomFree * altGroundFactor;
        const surf = getBranchSurfaceAt(worldPts[3][0], worldPts[3][1]);
        if (groundLock > 0.01) {
          const swingLiftZ = sLift * 9.5 * rig.gaitAmp;
          const targetFootZ = surf.z + swingLiftZ;
          const deltaZ = (targetFootZ - worldPts[3][2]) * groundLock;
          worldPts[3][2] += deltaZ;
          worldPts[2][2] += deltaZ * 0.55;
          worldPts[1][2] += deltaZ * 0.20;
          if (sLift < 0.02 && groundLock > 0.95) {
            const err = Math.abs(worldPts[3][2] - surf.z);
            if (err > lastFeetErrorMax) lastFeetErrorMax = err;
            if (surf.lat > surf.halfWidth) lastFeetOutside++;
          }
        }

        const wPts = worldPts.map(projW);
        for (let i = 0; i < 3; i++) {
          const mz = (wPts[i].z + wPts[i + 1].z) * 0.5;
          drawList.push({
            type: "line", z: mz + 1, a: wPts[i], b: wPts[i + 1],
            rgb: fsm.startleFlash > 0.25 ? "186,230,253" : "147,205,255",
            alpha: clamp((i === 0 ? 0.74 : i === 1 ? 0.64 : 0.56) * depthAlpha(mz), 0.18, 1.0),
            width: (i === 0 ? 1.4 : i === 1 ? 1.2 : 0.95) * ((wPts[i].k + wPts[i + 1].k) * 0.45) * cam.scale,
          });
          if (i > 0) {
            drawList.push({
              type: "node", z: wPts[i].z + 2, p: wPts[i], r: 1.7 * wPts[i].k * cam.scale,
              hot: false, alpha: depthAlpha(wPts[i].z),
            });
          }
        }
        // Tarsal claw fork resting flat on branch bark when planted
        const footW = worldPts[3];
        const prevW = worldPts[2];
        const dVec = v3Norm([footW[0] - prevW[0], footW[1] - prevW[1], 0], [side, 0, 0]);
        const perp = [-dVec[1], dVec[0], 0];
        const c1W = v3Add(footW, v3Add(v3Scale(dVec, 4.5), v3Scale(perp, 3.6)));
        const c2W = v3Add(footW, v3Add(v3Scale(dVec, 4.5), v3Scale(perp, -3.6)));
        const c1 = projW(c1W);
        const c2 = projW(c2W);
        drawList.push(
          { type: "line", z: wPts[3].z + 1, a: wPts[3], b: c1, rgb: "147,205,255", alpha: 0.54, width: 0.8 * cam.scale },
          { type: "line", z: wPts[3].z + 1, a: wPts[3], b: c2, rgb: "147,205,255", alpha: 0.54, width: 0.8 * cam.scale },
          { type: "node", z: wPts[3].z + 2, p: wPts[3], r: 1.55 * wPts[3].k * cam.scale, hot: false, alpha: depthAlpha(wPts[3].z) }
        );
      }

      // Painter's algorithm: sort back-to-front
      drawList.sort((u, v) => u.z - v.z);

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const item of drawList) {
        if (item.type === 'facet') {
          ctx.beginPath();
          ctx.moveTo(item.pts[0].x, item.pts[0].y);
          for (let i = 1; i < item.pts.length; i++) ctx.lineTo(item.pts[i].x, item.pts[i].y);
          ctx.closePath();
          ctx.fillStyle = `rgba(${item.fillRgb},${item.fillAlpha.toFixed(3)})`;
          ctx.fill();
          if (item.strokeAlpha > 0.01) {
            ctx.strokeStyle = `rgba(${item.strokeRgb},${item.strokeAlpha.toFixed(3)})`;
            ctx.lineWidth = item.width;
            ctx.stroke();
          }
        } else if (item.type === 'line') {
          ctx.beginPath();
          ctx.moveTo(item.a.x, item.a.y);
          ctx.lineTo(item.b.x, item.b.y);
          ctx.strokeStyle = `rgba(${item.rgb},${item.alpha.toFixed(3)})`;
          ctx.lineWidth = Math.max(0.55, item.width);
          ctx.stroke();
        } else if (item.type === 'node') {
          const r = Math.max(1.0, item.r);
          if (item.hot || r > 1.7) {
            const bloomR = r * (item.hot ? 4.2 : 2.6);
            const ng = ctx.createRadialGradient(item.p.x, item.p.y, 0, item.p.x, item.p.y, bloomR);
            const rgb = item.hot ? '56,189,248' : '186,230,253';
            ng.addColorStop(0, `rgba(${rgb},${(item.alpha * (item.hot ? 0.65 : 0.32)).toFixed(3)})`);
            ng.addColorStop(1, `rgba(${rgb},0)`);
            ctx.fillStyle = ng;
            ctx.beginPath();
            ctx.arc(item.p.x, item.p.y, bloomR, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.beginPath();
          ctx.arc(item.p.x, item.p.y, r, 0, Math.PI * 2);
          ctx.fillStyle = item.hot
            ? `rgba(56,189,248,${clamp(item.alpha + 0.15, 0.35, 1).toFixed(3)})`
            : `rgba(186,230,253,${clamp(item.alpha, 0.25, 0.95).toFixed(3)})`;
          ctx.fill();
        }
      }
    }

    function tick(ts) {
      if (!running) return;
      if (!lastTs) lastTs = ts;
      const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
      lastTs = ts;
      t += dt;

      hoverYaw = damp(hoverYaw, hoverYawTarget, 4.5, dt);
      hoverPitch = damp(hoverPitch, hoverPitchTarget, 4.5, dt);

      updateSimulation(t, dt);
      resize();
      drawFrame(t, dt);
      rafId = window.requestAnimationFrame(tick);
    }

    function renderStatic() {
      resize();
      updateSimulation(0, 0);
      drawFrame(0, 0);
    }

    // Hover parallax + raycaster cursor indicator
    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const nx = mx / rect.width - 0.5;
      const ny = my / rect.height - 0.5;
      hoverYawTarget = clamp(nx * 0.32, -0.16, 0.16);
      hoverPitchTarget = clamp(ny * 0.24, -0.12, 0.12);
      const hit = raySphereHit(screenToWorldRay(mx, my, getCamera()), flyRoot.pos, HIT_RADIUS_HOVER);
      canvas.style.cursor = hit ? 'pointer' : '';
    });
    canvas.addEventListener('pointerleave', () => {
      hoverYawTarget = 0;
      hoverPitchTarget = 0;
      canvas.style.cursor = '';
    });
    // Click raycaster -> immediate STARTLED_ESCAPE interrupt!
    canvas.addEventListener('pointerdown', (e) => {
      if (reducedMotion) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const hit = raySphereHit(screenToWorldRay(mx, my, getCamera()), flyRoot.pos, HIT_RADIUS_CLICK);
      if (hit) {
        triggerStartledEscape(hit.point);
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (!canvas.closest('#auth-screen')?.hidden) {
          resize();
          if (reducedMotion) renderStatic();
        }
      });
      ro.observe(canvas);
    }

    authFlyCtrl = {
      start() {
        if (authVisualMode !== "3d") return;
        resize();
        if (reducedMotion) {
          renderStatic();
          return;
        }
        if (running) return;
        running = true;
        lastTs = 0;
        rafId = window.requestAnimationFrame(tick);
      },
      stop() {
        running = false;
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      },
      getDebugState() {
        const cam = getCamera();
        const scr = projectWorld(flyRoot.pos, cam);
        return {
          state: fsm.state,
          pos: flyRoot.pos.slice(),
          screenPos: [scr.x, scr.y],
          branchU: fsm.branchU,
          walkUMin: WALK_U_MIN,
          walkUMax: WALK_U_MAX,
          mode: authVisualMode,
          running,
          maxFootError: lastFeetErrorMax,
          feetOutside: lastFeetOutside,
        };
      },
    };

    if (!canvas.closest('#auth-screen')?.hidden) {
      authFlyCtrl.start();
    }
  }

  async function init() {
    applyTheme(getSavedTheme());
    await loadLocalState();
    bindEvents();
    syncRepeatPanelInputs();

    for (const ws of ['asoc', 'soc', 'poc']) {
      if (!state.workspaces[ws].cards.length) {
        state.workspaces[ws].cards.push(newCard({}, ws));
      }
    }

    try {
      const me = await apiFetch('/api/auth/me');
      const authEnabled = Boolean(me?.authEnabled);
      if (authEnabled && !me?.authenticated) {
        setAuthUiState(null, true);
        return;
      }
      setAuthUiState(me?.user || null, authEnabled);
      await startAppSession();
    } catch {
      // Fallback bila gagal cek /api/auth/me: ikuti flag CONFIG.authEnabled
      if (state.authEnabled) {
        setAuthUiState(null, true);
      } else {
        setAuthUiState(null, false);
        await startAppSession();
      }
    }
  }

  init();
})();
