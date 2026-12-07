/* Uji Wazuh Alert Hit Counter (multi-tenant indexers, grup tenant, fallback _count, redaksi password). */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const wazuh = require('../src/services/wazuh.js');
const { createServer } = require('../src/server.js');

function req(port, method, pathname, body = null) {
  return new Promise((resolve, reject) => {
    const buf = body !== null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers = { Accept: 'application/json' };
    if (buf) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = buf.length;
    }
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method, headers, timeout: 5000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, body: text, json });
      });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', reject);
    if (buf) r.write(buf);
    r.end();
  });
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    failed++;
    console.log('  ✕ ' + name);
    console.log(String(err && err.stack ? err.stack : err).replace(/^/gm, '    '));
  }
}

async function main() {
  console.log('wazuh.test.js');

  await test('normalizeWazuhTimestamp mengasumsikan WIB (+07:00) dan menolak tanggal invalid', async () => {
    assert.equal(wazuh.normalizeWazuhTimestamp('2026-12-06T17:00'), '2026-12-06T17:00:00+07:00');
    assert.equal(wazuh.normalizeWazuhTimestamp('2026-12-07 17:00:00'), '2026-12-07T17:00:00+07:00');
    assert.equal(wazuh.normalizeWazuhTimestamp('2026-12-07T10:00:00Z'), '2026-12-07T10:00:00Z');
    assert.throws(() => wazuh.normalizeWazuhTimestamp('2026-02-30T10:00'), /tidak valid/);
    assert.throws(() => wazuh.normalizeWazuhTimestamp('bukan-tanggal'), /tidak valid/);
  });

  await test('buildWazuhHitQuery mendukung preset medium, multi-select, custom level, agent, dan ruleId', async () => {
    const qMed = wazuh.buildWazuhHitQuery({
      from: '2026-12-06T17:00',
      to: '2026-12-07T17:00',
      severities: ['medium'],
    });
    assert.equal(qMed.severitySummary, 'Medium (7–11)');
    assert.deepEqual(qMed.query.bool.must[0], {
      range: { timestamp: { gte: '2026-12-06T17:00:00+07:00', lte: '2026-12-07T17:00:00+07:00' } },
    });
    assert.deepEqual(qMed.query.bool.must[1], {
      range: { 'rule.level': { gte: 7, lte: 11 } },
    });

    const qMulti = wazuh.buildWazuhHitQuery({
      from: '2026-12-06T17:00',
      to: '2026-12-07T17:00',
      severities: ['medium', 'high'],
      agentFilter: 'sgu-web',
      ruleId: '5710',
    });
    assert.equal(qMulti.severitySummary, 'Medium (7–11) + High (12–14)');
    assert.equal(qMulti.query.bool.must.length, 4);

    assert.throws(() => wazuh.buildWazuhHitQuery({
      from: '2026-12-07T17:00',
      to: '2026-12-06T17:00',
      severities: ['medium'],
    }), /lebih awal/);
  });

  await test('DEFAULT_TENANT_INDEXERS & resolveTargetIndexers mendukung all, tenants, dan group', async () => {
    const cfg = wazuh.validateWazuhConfig({
      indexerUrl: 'http://127.0.0.1:9200',
      tenantGroups: [{ id: 'grp-kampus', name: 'Kampus', tenantIds: ['sgu', 'petra'] }],
    });
    assert.equal(cfg.tenantIndexers.length, 6);
    assert.equal(wazuh.resolveTargetIndexers(cfg, { selectionMode: 'all' }).targets.length, 6);

    const selTwo = wazuh.resolveTargetIndexers(cfg, { selectionMode: 'tenants', tenantIds: ['sgu', 'wicida'] });
    assert.equal(selTwo.targets.length, 2);
    assert.deepEqual(selTwo.targets.map((t) => t.pattern), ['wazuh-alerts-*4.x-sgu-*', 'wazuh-alerts-*4.x-wicida-*']);

    const selGrp = wazuh.resolveTargetIndexers(cfg, { selectionMode: 'group', groupId: 'grp-kampus' });
    assert.equal(selGrp.targets.length, 2);
    assert.equal(selGrp.summary, 'Grup: Kampus (2 tenant)');
  });

  await test('formatCompactCount memformat ribuan dan jutaan dengan benar', async () => {
    assert.deepEqual(wazuh.formatCompactCount(13428), { full: '13.428', short: '13,4K' });
    assert.deepEqual(wazuh.formatCompactCount(13000), { full: '13.000', short: '13K' });
    assert.deepEqual(wazuh.formatCompactCount(842), { full: '842', short: '842' });
  });

  // Mock OpenSearch Server
  let lastSearchUrl = '';
  let lastSearchPayload = null;
  let lastAuthHeader = '';
  let forceSearch400 = false;

  const tenantMockCounts = {
    sgu: 8000,
    petra: 5428,
    ikmicirebon: 1200,
    instikibali: 0,
    praditauniversity: 900,
    wicida: 400,
    kampusbaru: 300,
  };

  const mockOs = http.createServer((sreq, sres) => {
    const chunks = [];
    sreq.on('data', (c) => chunks.push(c));
    sreq.on('end', () => {
      lastAuthHeader = sreq.headers.authorization || '';
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = raw ? JSON.parse(raw) : {};
      const pathPart = decodeURIComponent(sreq.url.split('?')[0]);

      if (sreq.url.includes('/_search')) {
        lastSearchUrl = sreq.url;
        lastSearchPayload = parsed;
        if (forceSearch400) {
          sres.writeHead(400, { 'Content-Type': 'application/json' });
          return sres.end(JSON.stringify({ error: { reason: 'Fielddata is disabled on [rule.description]' } }));
        }
        const filters = parsed?.aggs?.by_tenant?.filters?.filters || {};
        const tenantBuckets = {};
        let total = 0;
        for (const key of Object.keys(filters)) {
          const val = tenantMockCounts[key] ?? 100;
          tenantBuckets[key] = { doc_count: val };
          total += val;
        }
        if (!Object.keys(filters).length) total = 13428;

        sres.writeHead(200, { 'Content-Type': 'application/json' });
        return sres.end(JSON.stringify({
          hits: { total: { value: total, relation: 'eq' }, hits: [] },
          aggregations: {
            by_severity: {
              buckets: [
                { key: 'low', doc_count: 0 },
                { key: 'medium', doc_count: total },
                { key: 'high', doc_count: 0 },
                { key: 'critical', doc_count: 0 },
              ],
            },
            by_tenant: { buckets: tenantBuckets },
            top_agents: { buckets: [{ key: 'sgu-web-01', doc_count: 8000 }] },
            top_rules: { buckets: [{ key: 'Multiple web server 400 error codes', doc_count: 8100 }] },
          },
        }));
      }

      if (sreq.url.includes('/_count')) {
        let sum = 0;
        for (const [k, v] of Object.entries(tenantMockCounts)) {
          if (pathPart.includes(k)) sum += v;
        }
        if (pathPart.includes('wazuh-alerts-*') && sum === 0) sum = 13428;
        sres.writeHead(200, { 'Content-Type': 'application/json' });
        return sres.end(JSON.stringify({ count: sum }));
      }
      sres.writeHead(404);
      sres.end('{}');
    });
  });

  await new Promise((r) => mockOs.listen(0, '127.0.0.1', r));
  const osPort = mockOs.address().port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diptera-wazuh-test-'));
  const server = createServer({
    dataDir: tmpDir,
    env: {
      AUTH_ENABLED: 'false',
      PGHOST: '',
      DEFAULT_WORKSPACE: 'asoc',
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const appPort = server.address().port;

  try {
    await test('GET /api/settings & /config.js memuat 6 default tenantIndexers dan merahasiakan password', async () => {
      const initSet = await req(appPort, 'GET', '/api/settings');
      assert.equal(initSet.status, 200);
      assert.equal(initSet.json.settings.wazuh.tenantIndexers.length, 6);

      const save = await req(appPort, 'POST', '/api/settings', {
        wazuh: {
          indexerUrl: `http://127.0.0.1:${osPort}`,
          username: 'elastic_tester',
          password: 'SuperSecretWazuhPassword!',
          indexPattern: 'wazuh-alerts-*',
          verifyTls: false,
        },
      });
      assert.equal(save.status, 200);
      assert.equal(save.json.settings.wazuh.configured, true);
      assert.equal(save.json.settings.wazuh.passwordSet, true);
      assert.equal(save.json.settings.wazuh.password, undefined);
      assert.equal(save.body.includes('SuperSecretWazuhPassword!'), false);

      const cfgJs = await req(appPort, 'GET', '/config.js');
      assert.equal(cfgJs.status, 200);
      assert.equal(cfgJs.body.includes('SuperSecretWazuhPassword!'), false);
      assert.equal(cfgJs.body.includes('wazuh-alerts-*4.x-sgu-*'), true);
    });

    await test('Tambah tenant indexer ke-7 + buat grup + auto-prune saat tenant dihapus', async () => {
      const base = (await req(appPort, 'GET', '/api/settings')).json.settings.wazuh.tenantIndexers;
      const with7th = [...base, { id: 'kampusbaru', name: 'Kampus Baru', pattern: 'wazuh-alerts-*4.x-kampusbaru-*' }];

      const saveRes = await req(appPort, 'POST', '/api/settings', {
        wazuh: {
          tenantIndexers: with7th,
          tenantGroups: [{ id: 'grp-tim-a', name: 'Tim A', tenantIds: ['sgu', 'petra', 'kampusbaru'] }],
        },
      });
      assert.equal(saveRes.status, 200);
      assert.equal(saveRes.json.settings.wazuh.tenantIndexers.length, 7);
      assert.deepEqual(saveRes.json.settings.wazuh.tenantGroups[0].tenantIds, ['sgu', 'petra', 'kampusbaru']);

      // Hapus kampusbaru -> harus otomatis terhapus dari tenantGroups
      const prunedRes = await req(appPort, 'POST', '/api/settings', {
        wazuh: { tenantIndexers: base },
      });
      assert.equal(prunedRes.status, 200);
      assert.equal(prunedRes.json.settings.wazuh.tenantIndexers.length, 6);
      assert.deepEqual(prunedRes.json.settings.wazuh.tenantGroups[0].tenantIds, ['sgu', 'petra']);
    });

    await test('POST /api/wazuh/hits mode group & tenants menyertakan ignore_unavailable & byTenant', async () => {
      const resGrp = await req(appPort, 'POST', '/api/wazuh/hits', {
        from: '2026-12-06T17:00',
        to: '2026-12-07T17:00',
        severities: ['medium'],
        selectionMode: 'group',
        groupId: 'grp-tim-a',
      });
      assert.equal(resGrp.status, 200);
      assert.equal(resGrp.json.total, 13428);
      assert.equal(resGrp.json.formattedFull, '13.428');
      assert.equal(resGrp.json.formattedShort, '13,4K');
      assert.equal(resGrp.json.groupName, 'Tim A');
      assert.equal(resGrp.json.byTenant.length, 2);
      assert.equal(resGrp.json.byTenant[0].id, 'sgu');
      assert.equal(resGrp.json.byTenant[0].count, 8000);
      assert.equal(lastSearchUrl.includes('ignore_unavailable=true'), true);
      assert.equal(lastSearchUrl.includes('allow_no_indices=true'), true);
      assert.equal(lastSearchPayload.track_total_hits, true);
      assert.match(lastAuthHeader, /^Basic /);

      const resAll = await req(appPort, 'POST', '/api/wazuh/hits', {
        from: '2026-12-06T17:00',
        to: '2026-12-07T17:00',
        severities: ['medium'],
        selectionMode: 'all',
      });
      assert.equal(resAll.status, 200);
      assert.equal(resAll.json.byTenant.length, 6);
      const instiki = resAll.json.byTenant.find((t) => t.id === 'instikibali');
      assert.equal(instiki.count, 0);
    });

    await test('queryWazuhHits fallback ke parallel /_count per tenant saat _search mengembalikan 400', async () => {
      forceSearch400 = true;
      const res = await req(appPort, 'POST', '/api/wazuh/hits', {
        from: '2026-12-06T17:00',
        to: '2026-12-07T17:00',
        severities: ['medium'],
        selectionMode: 'tenants',
        tenantIds: ['sgu', 'petra'],
      });
      forceSearch400 = false;
      assert.equal(res.status, 200);
      assert.equal(res.json.total, 13428);
      assert.equal(res.json.byTenant.length, 2);
      assert.equal(res.json.byTenant[0].count, 8000);
      assert.equal(res.json.byTenant[1].count, 5428);
    });

    await test('POST /api/wazuh/test memverifikasi koneksi tanpa mengirim password di payload saat sudah tersimpan', async () => {
      const res = await req(appPort, 'POST', '/api/wazuh/test', {
        indexerUrl: `http://127.0.0.1:${osPort}`,
        username: 'elastic_tester',
        indexPattern: 'wazuh-alerts-*',
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.totalAlerts, 13428);
    });
  } finally {
    await new Promise((r) => server.close(r));
    await new Promise((r) => mockOs.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\n${passed} lulus, ${failed} gagal`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
