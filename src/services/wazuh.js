/* Wazuh Indexer (OpenSearch) Hit Counter Service.
 *
 * Hanya melakukan query agregasi (_search size=0 track_total_hits=true / _count)
 * tanpa mengambil atau menampilkan isi baris log mentah.
 */
'use strict';

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');

const SEVERITY_PRESETS = Object.freeze({
  low: { key: 'low', label: 'Low (0–6)', min: 0, max: 6 },
  medium: { key: 'medium', label: 'Medium (7–11)', min: 7, max: 11 },
  high: { key: 'high', label: 'High (12–14)', min: 12, max: 14 },
  critical: { key: 'critical', label: 'Critical (15+)', min: 15, max: null },
});

const DEFAULT_TENANT_INDEXERS = Object.freeze([
  Object.freeze({ id: 'ikmicirebon', name: 'IKMI Cirebon', pattern: 'wazuh-alerts-*4.x-ikmicirebon-*' }),
  Object.freeze({ id: 'instikibali', name: 'INSTIKI Bali', pattern: 'wazuh-alerts-*4.x-instikibali-*' }),
  Object.freeze({ id: 'petra', name: 'Petra', pattern: 'wazuh-alerts-*4.x-petra-*' }),
  Object.freeze({ id: 'praditauniversity', name: 'Pradita University', pattern: 'wazuh-alerts-*4.x-praditauniversity-*' }),
  Object.freeze({ id: 'sgu', name: 'SGU', pattern: 'wazuh-alerts-*4.x-sgu-*' }),
  Object.freeze({ id: 'wicida', name: 'WICIDA', pattern: 'wazuh-alerts-*4.x-wicida-*' }),
]);

const SEVERITY_ORDER = ['low', 'medium', 'high', 'critical'];
const INDEX_PATTERN_RE = /^[A-Za-z0-9][A-Za-z0-9._*,-]*$/;
const DEFAULT_TIMEOUT_MS = 25000;

function makeError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function cloneDefaultTenantIndexers() {
  return DEFAULT_TENANT_INDEXERS.map((t) => ({ ...t }));
}

function slugifyId(raw, fallbackPrefix = 'item') {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || fallbackPrefix;
}

function normalizeTenantIndexers(rawList, { fallbackToDefault = true } = {}) {
  if (rawList === undefined || rawList === null) {
    return fallbackToDefault ? cloneDefaultTenantIndexers() : [];
  }
  if (!Array.isArray(rawList)) {
    throw makeError('Daftar indexer tenant harus berupa array.', 400);
  }
  const seenIds = new Set();
  const result = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name ?? '').trim().slice(0, 80);
    const pattern = String(item.pattern ?? '').trim();
    if (!name) {
      throw makeError(`Nama tenant pada baris #${i + 1} tidak boleh kosong.`, 400);
    }
    if (!pattern || !INDEX_PATTERN_RE.test(pattern)) {
      throw makeError(`Pola indeks untuk tenant "${name}" tidak valid.`, 400);
    }
    let id = slugifyId(item.id || name, `tenant-${i + 1}`);
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }
    seenIds.add(id);
    result.push({ id, name, pattern });
  }
  return result;
}

function normalizeTenantGroups(rawList, validIndexers = []) {
  if (rawList === undefined || rawList === null) return [];
  if (!Array.isArray(rawList)) {
    throw makeError('Daftar grup tenant harus berupa array.', 400);
  }
  const validIdSet = new Set((Array.isArray(validIndexers) ? validIndexers : []).map((t) => String(t.id)));
  const seenIds = new Set();
  const seenNames = new Set();
  const result = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name ?? '').trim().slice(0, 80);
    if (!name) {
      throw makeError(`Nama grup pada baris #${i + 1} tidak boleh kosong.`, 400);
    }
    const lowerName = name.toLowerCase();
    if (seenNames.has(lowerName)) {
      throw makeError(`Nama grup "${name}" duplikat.`, 400);
    }
    seenNames.add(lowerName);

    const rawIds = Array.isArray(item.tenantIds) ? item.tenantIds : [];
    const tenantIds = [];
    for (const tid of rawIds) {
      const cleanId = String(tid ?? '').trim();
      if (cleanId && validIdSet.has(cleanId) && !tenantIds.includes(cleanId)) {
        tenantIds.push(cleanId);
      }
    }

    let id = slugifyId(item.id || `grp-${name}`, `grp-${i + 1}`);
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }
    seenIds.add(id);
    result.push({ id, name, tenantIds });
  }
  return result;
}

function normalizeWazuhTimestamp(value, fieldLabel = 'Waktu') {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (raw.toLowerCase() === 'now') {
    return new Date().toISOString();
  }

  const naiveMatch = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/,
  );
  if (naiveMatch) {
    const [, yStr, mStr, dStr, hhStr, mmStr, ssStr = '00', msStr = ''] = naiveMatch;
    const y = Number(yStr);
    const mo = Number(mStr);
    const d = Number(dStr);
    const hh = Number(hhStr);
    const mm = Number(mmStr);
    const ss = Number(ssStr);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) {
      throw makeError(`${fieldLabel} tidak valid: ${raw}`, 400);
    }
    const utcCheck = new Date(Date.UTC(y, mo - 1, d, hh, mm, ss));
    if (
      utcCheck.getUTCFullYear() !== y
      || utcCheck.getUTCMonth() + 1 !== mo
      || utcCheck.getUTCDate() !== d
    ) {
      throw makeError(`${fieldLabel} tidak valid: ${raw}`, 400);
    }
    const frac = msStr ? `.${msStr.padEnd(3, '0')}` : '';
    return `${yStr}-${mStr}-${dStr}T${hhStr}:${mmStr}:${ssStr}${frac}+07:00`;
  }

  const normalizedOffset = raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(normalizedOffset);
  if (!Number.isFinite(ms)) {
    throw makeError(`${fieldLabel} tidak valid: ${raw}`, 400);
  }
  return normalizedOffset;
}

function validateWazuhConfig(raw = {}, { requireUrl = true } = {}) {
  const indexerUrlRaw = String(raw.indexerUrl ?? '').trim().replace(/\/+$/, '');
  if (!indexerUrlRaw) {
    if (requireUrl) {
      throw makeError('URL Wazuh Indexer belum dikonfigurasi di Pengaturan.', 400);
    }
  } else {
    let parsed;
    try {
      parsed = new URL(indexerUrlRaw);
    } catch {
      throw makeError('URL Wazuh Indexer tidak valid.', 400);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw makeError('URL Wazuh Indexer harus diawali http:// atau https://', 400);
    }
  }

  const indexPattern = String(raw.indexPattern ?? 'wazuh-alerts-*').trim() || 'wazuh-alerts-*';
  if (!INDEX_PATTERN_RE.test(indexPattern)) {
    throw makeError('Pola indeks Wazuh tidak valid.', 400);
  }

  const tenantIndexers = normalizeTenantIndexers(raw.tenantIndexers, { fallbackToDefault: true });
  const tenantGroups = normalizeTenantGroups(raw.tenantGroups, tenantIndexers);

  return {
    indexerUrl: indexerUrlRaw,
    username: String(raw.username ?? '').trim(),
    password: String(raw.password ?? ''),
    indexPattern,
    verifyTls: raw.verifyTls === true || String(raw.verifyTls).toLowerCase() === 'true',
    tenantIndexers,
    tenantGroups,
  };
}

function resolveTargetIndexers(config, params = {}) {
  const indexers = Array.isArray(config.tenantIndexers) ? config.tenantIndexers : [];
  const groups = Array.isArray(config.tenantGroups) ? config.tenantGroups : [];
  const rawMode = String(params.selectionMode ?? '').trim().toLowerCase();

  let mode = rawMode;
  if (!mode) {
    if (params.groupId) mode = 'group';
    else if (Array.isArray(params.tenantIds) && params.tenantIds.length > 0) mode = 'tenants';
    else mode = 'all';
  }

  if (mode === 'default') {
    const pat = config.indexPattern || 'wazuh-alerts-*';
    return {
      mode: 'default',
      group: null,
      targets: [{ id: 'default', name: 'Default Index', pattern: pat }],
      summary: `Pola Default (${pat})`,
    };
  }

  if (mode === 'group') {
    const groupId = String(params.groupId ?? '').trim();
    if (!groupId) {
      throw makeError('Pilih grup tenant terlebih dahulu.', 400);
    }
    const group = groups.find((g) => g.id === groupId);
    if (!group) {
      throw makeError('Grup tenant tidak ditemukan.', 400);
    }
    const byId = new Map(indexers.map((t) => [t.id, t]));
    const targets = group.tenantIds.map((id) => byId.get(id)).filter(Boolean);
    if (!targets.length) {
      throw makeError(`Grup "${group.name}" belum memiliki anggota tenant indexer.`, 400);
    }
    return {
      mode: 'group',
      group,
      targets,
      summary: `Grup: ${group.name} (${targets.length} tenant)`,
    };
  }

  if (mode === 'tenants') {
    const reqIds = Array.isArray(params.tenantIds)
      ? params.tenantIds.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    if (!reqIds.length) {
      throw makeError('Pilih minimal satu tenant untuk ditarik.', 400);
    }
    const byId = new Map(indexers.map((t) => [t.id, t]));
    const targets = [];
    const seen = new Set();
    for (const id of reqIds) {
      const found = byId.get(id);
      if (found && !seen.has(found.id)) {
        seen.add(found.id);
        targets.push(found);
      }
    }
    if (!targets.length) {
      throw makeError('Tenant yang dipilih tidak ditemukan dalam konfigurasi indexer.', 400);
    }
    const namesPreview = targets.length <= 2
      ? targets.map((t) => t.name).join(' + ')
      : `${targets.slice(0, 2).map((t) => t.name).join(', ')} +${targets.length - 2} lainnya`;
    return {
      mode: 'tenants',
      group: null,
      targets,
      summary: targets.length === 1 ? targets[0].name : `${targets.length} Tenant (${namesPreview})`,
    };
  }

  // 'all'
  if (!indexers.length) {
    const pat = config.indexPattern || 'wazuh-alerts-*';
    return {
      mode: 'all',
      group: null,
      targets: [{ id: 'default', name: 'Default Index', pattern: pat }],
      summary: `Default (${pat})`,
    };
  }
  return {
    mode: 'all',
    group: null,
    targets: indexers.map((t) => ({ ...t })),
    summary: `Semua Tenant (${indexers.length})`,
  };
}

function parseOptionalInt(val, label) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const num = Number(val);
  if (!Number.isInteger(num) || num < 0 || num > 16) {
    throw makeError(`${label} harus berupa bilangan bulat antara 0 dan 16.`, 400);
  }
  return num;
}

function buildWazuhHitQuery(params = {}) {
  const fromIso = normalizeWazuhTimestamp(params.from, 'Waktu mulai');
  const toIso = normalizeWazuhTimestamp(params.to, 'Waktu selesai');

  if (fromIso && toIso) {
    const fromMs = Date.parse(fromIso);
    const toMs = Date.parse(toIso);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs) {
      throw makeError('Waktu mulai harus lebih awal daripada waktu selesai.', 400);
    }
  }

  const must = [];
  if (fromIso || toIso) {
    const tsRange = {};
    if (fromIso) tsRange.gte = fromIso;
    if (toIso) tsRange.lte = toIso;
    must.push({ range: { timestamp: tsRange } });
  }

  const customMin = parseOptionalInt(params.minLevel, 'Min Level');
  const customMax = parseOptionalInt(params.maxLevel, 'Max Level');
  let severitySummary = 'Semua Severity (level ≥ 0)';

  if (customMin !== null || customMax !== null) {
    const effMin = customMin !== null ? customMin : 0;
    const effMax = customMax;
    if (effMax !== null && effMin > effMax) {
      throw makeError('Min Level tidak boleh lebih besar dari Max Level.', 400);
    }
    const levelRange = { gte: effMin };
    if (effMax !== null) levelRange.lte = effMax;
    must.push({ range: { 'rule.level': levelRange } });
    severitySummary = effMax !== null
      ? `Custom Level ${effMin}–${effMax}`
      : `Custom Level ≥ ${effMin}`;
  } else if (Array.isArray(params.severities) && params.severities.length > 0) {
    const clean = [];
    for (const item of params.severities) {
      const k = String(item || '').trim().toLowerCase();
      if (!SEVERITY_PRESETS[k]) {
        throw makeError(`Severity tidak dikenal: ${item}`, 400);
      }
      if (!clean.includes(k)) clean.push(k);
    }
    clean.sort((a, b) => SEVERITY_ORDER.indexOf(a) - SEVERITY_ORDER.indexOf(b));

    if (clean.length === SEVERITY_ORDER.length) {
      severitySummary = 'Semua Severity (level 0+)';
    } else if (clean.length === 1) {
      const p = SEVERITY_PRESETS[clean[0]];
      const levelRange = { gte: p.min };
      if (p.max !== null) levelRange.lte = p.max;
      must.push({ range: { 'rule.level': levelRange } });
      severitySummary = p.label;
    } else {
      const should = clean.map((k) => {
        const p = SEVERITY_PRESETS[k];
        const r = { gte: p.min };
        if (p.max !== null) r.lte = p.max;
        return { range: { 'rule.level': r } };
      });
      must.push({ bool: { should, minimum_should_match: 1 } });
      severitySummary = clean.map((k) => SEVERITY_PRESETS[k].label).join(' + ');
    }
  }

  const agentFilter = String(params.agentFilter ?? '').trim();
  if (agentFilter) {
    must.push({
      bool: {
        should: [
          { wildcard: { 'agent.name': { value: `*${agentFilter}*`, case_insensitive: true } } },
          { match_phrase: { 'agent.name': agentFilter } },
        ],
        minimum_should_match: 1,
      },
    });
  }

  const ruleId = String(params.ruleId ?? '').trim();
  if (ruleId) {
    must.push({ term: { 'rule.id': ruleId } });
  }

  const query = must.length === 0
    ? { match_all: {} }
    : (must.length === 1 ? must[0] : { bool: { must } });

  return {
    query,
    from: fromIso || null,
    to: toIso || null,
    severitySummary,
    agentFilter: agentFilter || null,
    ruleId: ruleId || null,
  };
}

function formatCompactCount(n) {
  const num = Math.max(0, Math.round(Number(n) || 0));
  const full = new Intl.NumberFormat('id-ID').format(num);
  let short;
  if (num < 1000) {
    short = String(num);
  } else if (num < 1_000_000) {
    const val = num / 1000;
    const dec = val >= 100 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '');
    short = dec.replace('.', ',') + 'K';
  } else if (num < 1_000_000_000) {
    const val = num / 1_000_000;
    const dec = val >= 100 ? val.toFixed(0) : val.toFixed(1).replace(/\.0$/, '');
    short = dec.replace('.', ',') + 'M';
  } else {
    const val = num / 1_000_000_000;
    short = val.toFixed(1).replace(/\.0$/, '').replace('.', ',') + 'B';
  }
  return { full, short };
}

function encodeIndexPattern(pattern) {
  return encodeURIComponent(pattern).replace(/%2A/g, '*').replace(/%2C/g, ',');
}

function extractOpenSearchErrorReason(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return '';
  try {
    const parsed = JSON.parse(txt);
    const reason = parsed?.error?.reason || parsed?.error?.root_cause?.[0]?.reason || parsed?.error;
    if (typeof reason === 'string' && reason.trim()) {
      return ` (${reason.trim().slice(0, 220)})`;
    }
  } catch {}
  return '';
}

function requestOpenSearch(config, endpointPath, bodyObj, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const targetUrl = new URL(`${config.indexerUrl}${endpointPath}`);
    const bodyBuf = Buffer.from(JSON.stringify(bodyObj || {}), 'utf8');
    const isHttps = targetUrl.protocol === 'https:';
    const lib = isHttps ? https : http;

    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Content-Length': bodyBuf.length,
      'Accept-Encoding': 'gzip, deflate',
      'User-Agent': 'diptera-wazuh-hits/1.0',
    };
    if (config.username) {
      const token = Buffer.from(`${config.username}:${config.password}`).toString('base64');
      headers.Authorization = `Basic ${token}`;
    }

    const reqOpts = {
      method: 'POST',
      headers,
      timeout: timeoutMs,
    };
    if (isHttps) {
      reqOpts.rejectUnauthorized = Boolean(config.verifyTls);
    }

    const req = lib.request(targetUrl, reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        try {
          if (enc.includes('gzip')) buf = zlib.gunzipSync(buf);
          else if (enc.includes('deflate')) buf = zlib.inflateSync(buf);
        } catch (zErr) {
          return reject(makeError(`Gagal mendekompresi respons Wazuh Indexer: ${zErr.message}`, 502));
        }

        const rawText = buf.toString('utf8');
        const status = res.statusCode || 0;
        if (status === 401 || status === 403) {
          return reject(makeError('Autentikasi Wazuh Indexer ditolak. Periksa username dan password.', 502));
        }
        if (status === 404) {
          return reject(makeError('Indeks tidak ditemukan. Periksa pola indeks Wazuh.', 404));
        }
        if (status < 200 || status >= 300) {
          const reason = extractOpenSearchErrorReason(rawText);
          const err = makeError(`Wazuh Indexer menolak permintaan (HTTP ${status}).${reason}`, status === 400 ? 400 : 502);
          err.httpStatus = status;
          return reject(err);
        }

        try {
          resolve(JSON.parse(rawText || '{}'));
        } catch {
          reject(makeError('Respons Wazuh Indexer bukan JSON yang valid.', 502));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(makeError('Koneksi ke Wazuh Indexer melebihi batas waktu.', 504));
    });
    req.on('error', (err) => {
      if (err && typeof err.status === 'number') return reject(err);
      const code = String(err?.code || '');
      const msg = String(err?.message || '');
      if (/CERT|TLS|SSL|SELF_SIGNED|VERIFY_LEAF/i.test(code + ' ' + msg)) {
        return reject(makeError('TLS gagal diverifikasi. Matikan opsi Verify TLS jika memakai sertifikat self-signed lab.', 502));
      }
      reject(makeError(`Tidak dapat terhubung ke Wazuh Indexer: ${msg || code || 'network error'}`, 502));
    });

    req.write(bodyBuf);
    req.end();
  });
}

function parseTotalHits(searchJson) {
  const totalField = searchJson?.hits?.total;
  if (typeof totalField === 'number') return Math.max(0, Math.round(totalField));
  if (totalField && typeof totalField === 'object' && typeof totalField.value === 'number') {
    return Math.max(0, Math.round(totalField.value));
  }
  return null;
}

function parseAggregations(searchJson, targets = []) {
  const bySeverity = { low: 0, medium: 0, high: 0, critical: 0 };
  const sevBuckets = searchJson?.aggregations?.by_severity?.buckets;
  if (Array.isArray(sevBuckets)) {
    for (const b of sevBuckets) {
      if (b && b.key && Object.prototype.hasOwnProperty.call(bySeverity, b.key)) {
        bySeverity[b.key] = Number(b.doc_count) || 0;
      }
    }
  } else if (sevBuckets && typeof sevBuckets === 'object') {
    for (const k of SEVERITY_ORDER) {
      if (sevBuckets[k]) bySeverity[k] = Number(sevBuckets[k].doc_count) || 0;
    }
  }

  let byTenant = null;
  const tenantBuckets = searchJson?.aggregations?.by_tenant?.buckets;
  if (tenantBuckets && typeof tenantBuckets === 'object' && !Array.isArray(tenantBuckets) && targets.length > 0) {
    byTenant = targets.map((t) => {
      const count = Number(tenantBuckets[t.id]?.doc_count) || 0;
      const fmt = formatCompactCount(count);
      return {
        id: t.id,
        name: t.name,
        pattern: t.pattern,
        count,
        formattedFull: fmt.full,
        formattedShort: fmt.short,
      };
    });
  }

  const mapBuckets = (agg) => {
    const list = Array.isArray(agg?.buckets) ? agg.buckets : [];
    return list.map((b) => ({
      key: String(b.key ?? ''),
      count: Number(b.doc_count) || 0,
    }));
  };

  return {
    bySeverity,
    byTenant,
    topAgents: mapBuckets(searchJson?.aggregations?.top_agents),
    topRules: mapBuckets(searchJson?.aggregations?.top_rules),
  };
}

async function countPerTenantFallback(config, targets, queryObj) {
  const results = [];
  const batchSize = 6;
  for (let i = 0; i < targets.length; i += batchSize) {
    const slice = targets.slice(i, i + batchSize);
    const settled = await Promise.all(
      slice.map(async (t) => {
        const enc = encodeIndexPattern(t.pattern);
        const resp = await requestOpenSearch(
          config,
          `/${enc}/_count?ignore_unavailable=true&allow_no_indices=true`,
          { query: queryObj },
        ).catch(() => ({ count: 0 }));
        const count = Math.max(0, Math.round(Number(resp?.count) || 0));
        const fmt = formatCompactCount(count);
        return {
          id: t.id,
          name: t.name,
          pattern: t.pattern,
          count,
          formattedFull: fmt.full,
          formattedShort: fmt.short,
        };
      }),
    );
    results.push(...settled);
  }
  return results;
}

async function queryWazuhHits(rawConfig, params = {}) {
  const config = validateWazuhConfig(rawConfig, { requireUrl: true });
  const built = buildWazuhHitQuery(params);
  const resolved = resolveTargetIndexers(config, params);
  const combinedPatterns = Array.from(new Set(resolved.targets.map((t) => t.pattern))).join(',');
  const encodedIdx = encodeIndexPattern(combinedPatterns);
  const queryParams = 'ignore_unavailable=true&allow_no_indices=true';
  const searchPath = `/${encodedIdx}/_search?${queryParams}`;
  const countPath = `/${encodedIdx}/_count?${queryParams}`;

  const tenantFilters = {};
  for (const t of resolved.targets) {
    tenantFilters[t.id] = { wildcard: { _index: t.pattern } };
  }

  const fullSearchBody = {
    size: 0,
    track_total_hits: true,
    query: built.query,
    aggs: {
      by_severity: {
        range: {
          field: 'rule.level',
          ranges: [
            { key: 'low', to: 7 },
            { key: 'medium', from: 7, to: 12 },
            { key: 'high', from: 12, to: 15 },
            { key: 'critical', from: 15 },
          ],
        },
      },
      by_tenant: { filters: { filters: tenantFilters } },
      top_agents: { terms: { field: 'agent.name', size: 5 } },
      top_rules: { terms: { field: 'rule.description', size: 5 } },
    },
  };

  let total = null;
  let aggs = {
    bySeverity: { low: 0, medium: 0, high: 0, critical: 0 },
    byTenant: null,
    topAgents: [],
    topRules: [],
  };

  try {
    const resp = await requestOpenSearch(config, searchPath, fullSearchBody);
    total = parseTotalHits(resp);
    aggs = parseAggregations(resp, resolved.targets);
  } catch (err) {
    if (err?.httpStatus !== 400) throw err;
    try {
      const sevOnlyResp = await requestOpenSearch(config, searchPath, {
        size: 0,
        track_total_hits: true,
        query: built.query,
        aggs: { by_severity: fullSearchBody.aggs.by_severity },
      });
      total = parseTotalHits(sevOnlyResp);
      aggs = parseAggregations(sevOnlyResp, resolved.targets);
    } catch (err2) {
      if (err2?.httpStatus !== 400) throw err2;
      const countResp = await requestOpenSearch(config, countPath, { query: built.query });
      if (typeof countResp?.count !== 'number') {
        throw makeError('Wazuh Indexer tidak mengembalikan jumlah alert yang valid.', 502);
      }
      total = Math.max(0, Math.round(countResp.count));
    }
  }

  if (total === null) {
    const countResp = await requestOpenSearch(config, countPath, { query: built.query });
    total = Math.max(0, Math.round(Number(countResp?.count) || 0));
  }

  let byTenant = aggs.byTenant;
  if (!byTenant) {
    if (resolved.targets.length === 1) {
      const t = resolved.targets[0];
      const fmtT = formatCompactCount(total);
      byTenant = [{
        id: t.id,
        name: t.name,
        pattern: t.pattern,
        count: total,
        formattedFull: fmtT.full,
        formattedShort: fmtT.short,
      }];
    } else {
      byTenant = await countPerTenantFallback(config, resolved.targets, built.query);
    }
  }
  byTenant.sort((a, b) => b.count - a.count);

  const fmt = formatCompactCount(total);
  return {
    ok: true,
    total,
    formattedFull: fmt.full,
    formattedShort: fmt.short,
    range: { from: built.from, to: built.to },
    severitySummary: built.severitySummary,
    selectionMode: resolved.mode,
    selectionSummary: resolved.summary,
    groupName: resolved.group ? resolved.group.name : null,
    byTenant,
    agentFilter: built.agentFilter,
    ruleId: built.ruleId,
    bySeverity: aggs.bySeverity,
    topAgents: aggs.topAgents,
    topRules: aggs.topRules,
    indexPattern: combinedPatterns,
    resolvedPatterns: resolved.targets.map((t) => t.pattern),
    queriedAt: new Date().toISOString(),
  };
}

async function testWazuhConnection(rawConfig) {
  const config = validateWazuhConfig(rawConfig, { requireUrl: true });
  const encodedIdx = encodeIndexPattern(config.indexPattern);
  const resp = await requestOpenSearch(config, `/${encodedIdx}/_count?ignore_unavailable=true&allow_no_indices=true`, {
    query: { match_all: {} },
  }, 12000);
  if (typeof resp?.count !== 'number') {
    throw makeError('Wazuh Indexer tidak mengembalikan respons hitungan yang valid.', 502);
  }
  const total = Math.max(0, Math.round(resp.count));
  const fmt = formatCompactCount(total);
  return {
    ok: true,
    indexPattern: config.indexPattern,
    totalAlerts: total,
    formattedFull: fmt.full,
    formattedShort: fmt.short,
  };
}

module.exports = {
  SEVERITY_PRESETS,
  SEVERITY_ORDER,
  DEFAULT_TENANT_INDEXERS,
  normalizeTenantIndexers,
  normalizeTenantGroups,
  resolveTargetIndexers,
  normalizeWazuhTimestamp,
  validateWazuhConfig,
  buildWazuhHitQuery,
  formatCompactCount,
  queryWazuhHits,
  testWazuhConnection,
};
