/* Uji Wazuh Alert Hit Counter (src/services/wazuh.js + /api/wazuh/* + redaksi password). */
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
    assert.equal(qMulti.query.bool.must[1].bool.should.length, 2);

    const qCustom = wazuh.buildWazuhHitQuery({
      from: '2026-12-06T17:00',
      to: '2026-12-07T17:00',
      minLevel: 10,
      maxLevel: 13,
    });
    assert.deepEqual(qCustom.query.bool.must[1], {
      range: { 'rule.level': { gte: 10, lte: 13 } },
    });

    assert.throws(() => wazuh.buildWazuhHitQuery({
      from: '2026-12-07T17:00',
      to: '2026-12-06T17:00',
      severities: ['medium'],
    }), /lebih awal/);
  });

  await test('formatCompactCount memformat ribuan dan jutaan dengan benar', async () => {
    assert.deepEqual(wazuh.formatCompactCount(13428), { full: '13.428', short: '13,4K' });
    assert.deepEqual(wazuh.formatCompactCount(13000), { full: '13.000', short: '13K' });
    assert.deepEqual(wazuh.formatCompactCount(842), { full: '842', short: '842' });
    assert.deepEqual(wazuh.formatCompactCount(1520000), { full: '1.520.000', short: '1,5M' });
  });

  // Mock OpenSearch Server
  let lastSearchPayload = null;
  let lastAuthHeader = '';
  let forceSearch400 = false;

  const mockOs = http.createServer((sreq, sres) => {
    const chunks = [];
    sreq.on('data', (c) => chunks.push(c));
    sreq.on('end', () => {
      lastAuthHeader = sreq.headers.authorization || '';
      const raw = Buffer.concat(chunks).toString('utf8');
      const parsed = raw ? JSON.parse(raw) : {};
      if (sreq.url.endsWith('/_search')) {
        lastSearchPayload = parsed;
        if (forceSearch400) {
          sres.writeHead(400, { 'Content-Type': 'application/json' });
          return sres.end(JSON.stringify({ error: { reason: 'Fielddata is disabled on [rule.description]' } }));
        }
        sres.writeHead(200, { 'Content-Type': 'application/json' });
        return sres.end(JSON.stringify({
          hits: { total: { value: 13428, relation: 'eq' }, hits: [] },
          aggregations: {
            by_severity: {
              buckets: [
                { key: 'low', doc_count: 0 },
                { key: 'medium', doc_count: 13428 },
                { key: 'high', doc_count: 0 },
                { key: 'critical', doc_count: 0 },
              ],
            },
            top_agents: { buckets: [{ key: 'sgu-web-01', doc_count: 9000 }, { key: 'petra-db', doc_count: 4428 }] },
            top_rules: { buckets: [{ key: 'Multiple web server 400 error codes', doc_count: 8100 }] },
          },
        }));
      }
      if (sreq.url.endsWith('/_count')) {
        sres.writeHead(200, { 'Content-Type': 'application/json' });
        return sres.end(JSON.stringify({ count: 13428 }));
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
    await test('POST /api/settings menyimpan konfigurasi Wazuh dan merahasiakan password dari GET /api/settings & /config.js', async () => {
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

      const getSet = await req(appPort, 'GET', '/api/settings');
      assert.equal(getSet.status, 200);
      assert.equal(getSet.json.settings.wazuh.username, 'elastic_tester');
      assert.equal(getSet.json.settings.wazuh.passwordSet, true);
      assert.equal(getSet.body.includes('SuperSecretWazuhPassword!'), false);

      const cfgJs = await req(appPort, 'GET', '/config.js');
      assert.equal(cfgJs.status, 200);
      assert.equal(cfgJs.body.includes('SuperSecretWazuhPassword!'), false);
    });

    await test('POST /api/wazuh/hits mengirim track_total_hits:true dan mengembalikan 13.428 (13,4K)', async () => {
      const res = await req(appPort, 'POST', '/api/wazuh/hits', {
        from: '2026-12-06T17:00',
        to: '2026-12-07T17:00',
        severities: ['medium'],
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.ok, true);
      assert.equal(res.json.total, 13428);
      assert.equal(res.json.formattedFull, '13.428');
      assert.equal(res.json.formattedShort, '13,4K');
      assert.equal(res.json.bySeverity.medium, 13428);
      assert.equal(res.json.topAgents[0].key, 'sgu-web-01');
      assert.equal(lastSearchPayload.track_total_hits, true);
      assert.equal(lastSearchPayload.size, 0);
      assert.match(lastAuthHeader, /^Basic /);
    });

    await test('queryWazuhHits fallback ke /_count saat _search agg mengembalikan 400', async () => {
      forceSearch400 = true;
      const res = await req(appPort, 'POST', '/api/wazuh/hits', {
        from: '2026-12-06T17:00',
        to: '2026-12-07T17:00',
        severities: ['medium'],
      });
      forceSearch400 = false;
      assert.equal(res.status, 200);
      assert.equal(res.json.total, 13428);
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
