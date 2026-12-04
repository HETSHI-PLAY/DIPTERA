'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { createServer, createStore, resolveResumeUrl } = require('../src/server.js');

function req(port, method, urlPath, body, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = payload
      ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...extraHeaders }
      : { ...extraHeaders };
    const r = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text: data, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diptera-approvals-test-'));
  const mockWebhookCalls = [];
  let mockBehavior = { status: 200, body: { resumed: true } };

  // Mock n8n webhook-waiting server
  const mockN8n = http.createServer((mReq, mRes) => {
    const chunks = [];
    mReq.on('data', (c) => chunks.push(c));
    mReq.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let parsedBody = null;
      try { parsedBody = rawBody ? JSON.parse(rawBody) : null; } catch {}
      const u = new URL(mReq.url, 'http://127.0.0.1');
      mockWebhookCalls.push({
        method: mReq.method,
        pathname: u.pathname,
        query: Object.fromEntries(u.searchParams.entries()),
        body: parsedBody,
        rawBody: rawBody.slice(0, 600),
      });
      if (u.pathname.startsWith('/form/')) {
        const html = '<html><body><h2>Laporan Markdown</h2><pre><code>#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT\n**INFOGUARD ACAD CSIRT | RESTRICTED**\n---\n| **Nama Agent** | srv-test | **Klasifikasi** | True Positive |\n\n— end of document —</code></pre></body></html>';
        mRes.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': Buffer.byteLength(html),
        });
        mRes.end(html);
        return;
      }
      const respStr = JSON.stringify(mockBehavior.body);
      mRes.writeHead(mockBehavior.status, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(respStr),
      });
      mRes.end(respStr);
    });
  });

  await new Promise((r) => mockN8n.listen(0, '127.0.0.1', r));
  const mockPort = mockN8n.address().port;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const server = createServer({
    dataDir: tmpDir,
    env: {
      DEFAULT_WORKSPACE: 'asoc',
      ASOC_N8N_BASE_URL: mockBase,
      ASOC_FORM_PATH: 'alpha-form',
      ASOC_IRIS_BASE_URL: 'https://10.20.100.66',
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  // Separate server with security flags enabled (secret + allowed hosts)
  const secTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diptera-approvals-sec-'));
  const secServer = createServer({
    dataDir: secTmpDir,
    env: {
      APPROVAL_API_SECRET: 'super-secret-token',
      APPROVAL_ALLOWED_HOSTS: `127.0.0.1:${mockPort}`,
    },
  });
  await new Promise((r) => secServer.listen(0, '127.0.0.1', r));
  const secPort = secServer.address().port;

  try {
    // 1. Intake validation, persistence, history linkage, and retry deduplication
    const badMissing = await req(port, 'POST', '/api/approvals', { caseName: 'No Resume URL' });
    assert.equal(badMissing.status, 400);

    const badScheme = await req(port, 'POST', '/api/approvals', { resumeUrl: 'ftp://example.com/hook' });
    assert.equal(badScheme.status, 400);

    const jobRes = await req(port, 'POST', '/api/history', {
      id: 'job_appr_test_1',
      workspace: 'asoc',
      mode: 'reporting',
      tenant: 'petra',
      ticketNumber: '30140',
      irisCaseId: '#412',
      status: 'running',
    });
    assert.equal(jobRes.status, 201);

    const resumeUrl1 = `${mockBase}/webhook-waiting/exec-101`;
    const created1 = await req(port, 'POST', '/api/approvals', {
      resumeUrl: resumeUrl1,
      workspace: 'asoc',
      workflowName: 'Alpha Reporter v2',
      execId: '101',
      jobId: 'job_appr_test_1',
      caseId: 412,
      caseName: '[HIGH] SQL Injection on Portal',
      tenant: 'petra',
      clientName: 'Petra University',
      ticketNumber: '30140',
      severity: 'HIGH',
      classification: 'True Positive',
      summary: 'Terdeteksi SQL Injection ke endpoint login.',
      markdown: '## 1. RINGKASAN INSIDEN\nTerdeteksi SQL Injection.',
      deadlineAt: new Date(Date.now() + 3600 * 1000).toISOString(),
    });
    assert.equal(created1.status, 201);
    assert.equal(created1.json.ok, true);
    assert.equal(created1.json.deduplicated, false);
    const apr1Id = created1.json.approval.id;
    assert.equal(created1.json.approval.irisCaseId, '#412');
    assert.equal(created1.json.approval.status, 'pending');
    assert.equal(created1.json.approval.attempt, 1);

    // Verify approvals.json persisted & /api/state reflects pending count & history linked
    const approvalsFile = JSON.parse(fs.readFileSync(path.join(tmpDir, 'approvals.json'), 'utf8'));
    assert.equal(approvalsFile.length, 1);
    assert.equal(approvalsFile[0].id, apr1Id);

    const st1 = await req(port, 'GET', '/api/state');
    assert.equal(st1.status, 200);
    assert.equal(st1.json.approvals.pending, 1);

    const hist1 = await req(port, 'GET', '/api/history/job_appr_test_1');
    assert.equal(hist1.json.record.approvalId, apr1Id);
    assert.equal(hist1.json.record.approvalStatus, 'pending');

    // Deduplicate retry on identical pending resumeUrl
    const dedup = await req(port, 'POST', '/api/approvals', {
      resumeUrl: resumeUrl1,
      summary: 'Ringkasan diperbarui',
    });
    assert.equal(dedup.status, 200);
    assert.equal(dedup.json.deduplicated, true);
    assert.equal(dedup.json.approval.id, apr1Id);
    assert.equal(dedup.json.approval.summary, 'Ringkasan diperbarui');

    // 2. Approve decision proxies POST to n8n resumeUrl, updates status/history, blocks double decide
    const approveRes = await req(port, 'POST', `/api/approvals/${apr1Id}/decide`, {
      decision: 'approve',
      reason: 'Sudah diverifikasi oleh tim',
      decidedBy: 'Budi',
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.json.ok, true);
    assert.equal(approveRes.json.approval.status, 'approved');
    assert.equal(approveRes.json.approval.decidedBy, 'Budi');
    assert.equal(approveRes.json.n8nStatus, 200);

    assert.equal(mockWebhookCalls.length, 1);
    assert.equal(mockWebhookCalls[0].method, 'POST');
    assert.equal(mockWebhookCalls[0].pathname, '/webhook-waiting/exec-101');
    assert.equal(mockWebhookCalls[0].body.approvalId, apr1Id);
    assert.equal(mockWebhookCalls[0].body.decision, 'approve');
    assert.equal(mockWebhookCalls[0].body.approved, true);
    assert.equal(mockWebhookCalls[0].body['Approval Status'], '✅ Approve');
    assert.equal(mockWebhookCalls[0].body.reason, 'Sudah diverifikasi oleh tim');
    assert.equal(mockWebhookCalls[0].body.decidedBy, 'Budi');

    const histAfterApprove = await req(port, 'GET', '/api/history/job_appr_test_1');
    assert.equal(histAfterApprove.json.record.approvalStatus, 'approved');

    // Double decide returns 409 Conflict and does NOT call n8n again
    const doubleRes = await req(port, 'POST', `/api/approvals/${apr1Id}/decide`, { decision: 'deny' });
    assert.equal(doubleRes.status, 409);
    assert.equal(mockWebhookCalls.length, 1);

    // 3. Deny + Rejection notification + Re-approval loop creates attempt #2 and auto-resolves open rejections
    const rejJobRes = await req(port, 'POST', '/api/history', {
      id: 'job_rej_test_1',
      workspace: 'asoc',
      mode: 'reporting',
      tenant: 'sgu',
      ticketNumber: '40030',
      irisCaseId: '#413',
      status: 'running',
    });
    assert.equal(rejJobRes.status, 201);

    const resumeUrl2 = `${mockBase}/webhook-waiting/exec-202`;
    const created2 = await req(port, 'POST', '/api/approvals', {
      resumeUrl: resumeUrl2,
      execId: '202',
      jobId: 'job_rej_test_1',
      caseId: 413,
      caseName: '[MEDIUM] Suspicious PowerShell',
      tenant: 'sgu',
      severity: 'MEDIUM',
    });
    assert.equal(created2.status, 201);
    const apr2Id = created2.json.approval.id;

    const denyRes = await req(port, 'POST', `/api/approvals/${apr2Id}/decide`, {
      decision: 'deny',
      reason: 'Perlu lengkapi bagian rekomendasi',
      decidedBy: 'Ani',
    });
    assert.equal(denyRes.status, 200);
    assert.equal(denyRes.json.approval.status, 'denied');
    assert.equal(mockWebhookCalls[1].body.decision, 'deny');
    assert.equal(mockWebhookCalls[1].body.approved, false);
    assert.equal(mockWebhookCalls[1].body['Approval Status'], '❌ Decline');

    // Diptera - Inform Rejection webhook call -> POST /api/rejections (with resumeUrl)
    const rejResumeUrl1 = `${mockBase}/webhook-waiting/rej-rev-202`;
    const rejCreate1 = await req(port, 'POST', '/api/rejections', {
      workspace: 'asoc',
      approvalId: apr2Id,
      jobId: 'job_rej_test_1',
      execId: '202',
      caseId: 413,
      caseName: '[MEDIUM] Suspicious PowerShell',
      caseUrl: 'https://10.20.100.66/case?cid=413',
      tenant: 'sgu',
      clientName: 'SGU',
      ticketNumber: '40030',
      severity: 'MEDIUM',
      classification: 'True Positive',
      reason: 'Perlu lengkapi bagian rekomendasi',
      decidedBy: 'Ani',
      retryInMinutes: 10,
      resumeUrl: rejResumeUrl1,
      resumeMethod: 'POST',
    });
    assert.equal(rejCreate1.status, 201);
    assert.equal(rejCreate1.json.ok, true);
    assert.equal(rejCreate1.json.case_id, '413');
    const rej1Id = rejCreate1.json.rejection.id;
    assert.equal(rejCreate1.json.rejection.status, 'open');

    const deniedListBefore = await req(port, 'GET', '/api/approvals?status=denied');
    assert.equal(deniedListBefore.json.counts.denied, 1);
    assert.ok(deniedListBefore.json.items.some((x) => x.id === apr2Id));

    const rejectionsFile = JSON.parse(fs.readFileSync(path.join(tmpDir, 'rejections.json'), 'utf8'));
    assert.equal(rejectionsFile.length, 1);
    assert.equal(rejectionsFile[0].id, rej1Id);

    const stRej1 = await req(port, 'GET', '/api/state');
    assert.equal(stRej1.json.rejections.open, 1);
    assert.equal(stRej1.json.rejections.openItems[0].id, rej1Id);
    assert.equal(stRej1.json.rejections.openItems[0].hasResumeUrl, true);

    const apr2Linked = await req(port, 'GET', `/api/approvals/${apr2Id}`);
    assert.equal(apr2Linked.json.approval.rejectionId, rej1Id);
    assert.equal(apr2Linked.json.approval.rejectionStatus, 'open');

    const histRejLinked = await req(port, 'GET', '/api/history/job_rej_test_1');
    assert.equal(histRejLinked.json.record.rejectionId, rej1Id);
    assert.equal(histRejLinked.json.record.rejectionReason, 'Perlu lengkapi bagian rekomendasi');

    // "Tandai Selesai" -> POST /api/rejections/:id/complete triggers immediate n8n resume & removes from Ditolak
    const completeRes = await req(port, 'POST', `/api/rejections/${rej1Id}/complete`, {
      completedBy: 'Analis-1',
    });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.json.ok, true);
    assert.equal(completeRes.json.resumedN8n, true);
    assert.equal(completeRes.json.rejection.status, 'resolved');
    assert.equal(completeRes.json.rejection.completedBy, 'Analis-1');

    const revCall = mockWebhookCalls[mockWebhookCalls.length - 1];
    assert.equal(revCall.method, 'POST');
    assert.equal(revCall.pathname, '/webhook-waiting/rej-rev-202');
    assert.equal(revCall.body.action, 'revision_completed');
    assert.equal(revCall.body.completedBy, 'Analis-1');

    const stRejAfterComplete = await req(port, 'GET', '/api/state');
    assert.equal(stRejAfterComplete.json.rejections.open, 0);
    assert.equal(stRejAfterComplete.json.approvals.denied, 0);
    assert.equal(stRejAfterComplete.json.approvals.revised, 1);

    const deniedListAfter = await req(port, 'GET', '/api/approvals?status=denied');
    assert.equal(deniedListAfter.json.items.length, 0);

    const apr2AfterComplete = await req(port, 'GET', `/api/approvals/${apr2Id}`);
    assert.equal(apr2AfterComplete.json.approval.status, 'revised');
    assert.equal(apr2AfterComplete.json.approval.rejectionStatus, 'resolved');

    // Double complete returns 409 Conflict
    const doubleComplete = await req(port, 'POST', `/api/rejections/${rej1Id}/complete`, { completedBy: 'Analis-2' });
    assert.equal(doubleComplete.status, 409);

    // Fallback when n8n returns 404 on complete -> 502 expiredHint -> skipResume: true succeeds
    const aprFallbackCreate = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-fb-205`,
      execId: '205',
      caseId: 414,
      caseName: '[LOW] Fallback Revision Test',
    });
    const aprFbId = aprFallbackCreate.json.approval.id;
    await req(port, 'POST', `/api/approvals/${aprFbId}/decide`, { decision: 'deny', reason: 'Cek ulang' });
    const rejFbCreate = await req(port, 'POST', '/api/rejections', {
      workspace: 'asoc',
      approvalId: aprFbId,
      execId: '205',
      caseId: 414,
      reason: 'Cek ulang',
      resumeUrl: `${mockBase}/webhook-waiting/rej-fb-gone`,
    });
    const rejFbId = rejFbCreate.json.rejection.id;

    mockBehavior = { status: 404, body: { message: 'Execution gone' } };
    const fbFail = await req(port, 'POST', `/api/rejections/${rejFbId}/complete`, { completedBy: 'Analis-1' });
    assert.equal(fbFail.status, 502);
    assert.equal(fbFail.json.expiredHint, true);

    const fbSkip = await req(port, 'POST', `/api/rejections/${rejFbId}/complete`, {
      completedBy: 'Analis-1',
      skipResume: true,
    });
    assert.equal(fbSkip.status, 200);
    assert.equal(fbSkip.json.resumedN8n, false);
    assert.equal(fbSkip.json.rejection.status, 'resolved');
    assert.equal((await req(port, 'GET', '/api/approvals?status=denied')).json.counts.denied, 0);
    mockBehavior = { status: 200, body: { resumed: true } };

    // Second open rejection should auto-resolve when re-approval request arrives
    const rejCreate2 = await req(port, 'POST', '/api/rejections', {
      workspace: 'asoc',
      approvalId: apr2Id,
      jobId: 'job_rej_test_1',
      execId: '202',
      caseId: 413,
      reason: 'Masih ada bagian yang perlu dicek ulang',
    });
    assert.equal(rejCreate2.status, 201);
    const rej2Id = rejCreate2.json.rejection.id;
    assert.equal((await req(port, 'GET', '/api/state')).json.rejections.open, 1);

    // Re-approval request after Wait Revision or 10 Minutes with same execId & resumeUrl
    const reapproval = await req(port, 'POST', '/api/approvals', {
      resumeUrl: resumeUrl2,
      execId: '202',
      jobId: 'job_rej_test_1',
      caseId: 413,
      caseName: '[MEDIUM] Suspicious PowerShell (Revisi)',
      tenant: 'sgu',
      severity: 'MEDIUM',
    });
    assert.equal(reapproval.status, 201);
    assert.equal(reapproval.json.deduplicated, false);
    assert.notEqual(reapproval.json.approval.id, apr2Id);
    assert.equal(reapproval.json.approval.attempt, 2);
    assert.equal(reapproval.json.approval.status, 'pending');

    const rej2Resolved = await req(port, 'GET', `/api/rejections/${rej2Id}`);
    assert.equal(rej2Resolved.json.rejection.status, 'resolved');
    assert.equal(rej2Resolved.json.rejection.resolvedReason, 'reapproval_requested');
    assert.equal((await req(port, 'GET', '/api/state')).json.rejections.open, 0);

    // 4. GET resume method appends query parameters
    const createdGet = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-get-303`,
      resumeMethod: 'GET',
      workspace: 'soc',
      caseName: '[LOW] GET Method Check',
      severity: 'LOW',
    });
    assert.equal(createdGet.status, 201);
    const aprGetId = createdGet.json.approval.id;
    const decideGet = await req(port, 'POST', `/api/approvals/${aprGetId}/decide`, {
      decision: 'approve',
      reason: 'LGTM',
      decidedBy: 'Citra',
    });
    assert.equal(decideGet.status, 200);
    const getCall = mockWebhookCalls[mockWebhookCalls.length - 1];
    assert.equal(getCall.method, 'GET');
    assert.equal(getCall.pathname, '/webhook-waiting/exec-get-303');
    assert.equal(getCall.query.decision, 'approve');
    assert.equal(getCall.query.approved, 'true');
    assert.equal(getCall.query.reason, 'LGTM');
    assert.equal(getCall.query.decidedBy, 'Citra');

    // 5. Dual-tab expiry (appears in BOTH pending & expired, still approvable) + n8n 404 expiredHint + /api/approvals/expired
    const pastDeadline = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-past-404`,
      caseId: 501,
      caseName: 'Already Expired Case',
      deadlineAt: new Date(Date.now() - 5000).toISOString(),
    });
    assert.equal(pastDeadline.status, 201);
    const pastId = pastDeadline.json.approval.id;
    assert.equal(pastDeadline.json.approval.status, 'pending');
    assert.equal(pastDeadline.json.approval.isExpired, true);

    const pastList = await req(port, 'GET', `/api/approvals?status=expired`);
    assert.ok(pastList.json.items.some((x) => x.id === pastId), 'Expired item must appear in Kedaluwarsa tab');
    const pastPendList = await req(port, 'GET', `/api/approvals?status=pending`);
    assert.ok(pastPendList.json.items.some((x) => x.id === pastId), 'Expired item must ALSO stay in Menunggu tab so it can still be approved');
    assert.ok(pastPendList.json.counts.pending >= 1 && pastPendList.json.counts.expired >= 1);

    const decideExpired = await req(port, 'POST', `/api/approvals/${pastId}/decide`, { decision: 'approve', decidedBy: 'LateApprover' });
    assert.equal(decideExpired.status, 200);
    assert.equal(decideExpired.json.approval.status, 'approved');
    const afterExpApprove = await req(port, 'GET', `/api/approvals?status=expired`);
    assert.equal(afterExpApprove.json.items.some((x) => x.id === pastId), false);

    // n8n /api/approvals/expired marks active item expired while preserving pending status
    const liveExpireTarget = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-live-exp-502`,
      execId: '502',
      caseId: 502,
      caseName: 'Live Expiry Notification',
      deadlineAt: new Date(Date.now() + 3600000).toISOString(),
    });
    assert.equal(liveExpireTarget.status, 201);
    const liveExpId = liveExpireTarget.json.approval.id;
    const markExpWebhook = await req(port, 'POST', '/api/approvals/expired', {
      execId: '502',
      caseId: 502,
      resumeUrl: `${mockBase}/webhook-waiting/exec-live-exp-502-wait2`,
    });
    assert.equal(markExpWebhook.status, 200);
    assert.equal(markExpWebhook.json.approval.id, liveExpId);
    assert.equal(markExpWebhook.json.approval.status, 'pending');
    assert.equal(markExpWebhook.json.approval.isExpired, true);
    assert.equal(markExpWebhook.json.approval.expiredNotifiedByN8n, true);
    assert.equal(markExpWebhook.json.approval.resumeUrl, `${mockBase}/webhook-waiting/exec-live-exp-502-wait2`);

    // 5b. Auto-cancel Batch 1 when Batch 2 enters for same irisCaseId
    const batch1 = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-batch1-601`,
      execId: '601',
      caseId: 601,
      caseName: 'Batch 1 Case 601',
    });
    assert.equal(batch1.status, 201);
    const batch1Id = batch1.json.approval.id;
    const callsBeforeSupersede = mockWebhookCalls.length;

    const batch2 = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-batch2-602`,
      execId: '602',
      caseId: 601,
      caseName: 'Batch 2 Case 601',
    });
    assert.equal(batch2.status, 201);
    assert.equal(batch2.json.cancelledSuperseded, 1);
    const cancelCall = mockWebhookCalls[callsBeforeSupersede];
    assert.equal(cancelCall.pathname, '/webhook-waiting/exec-batch1-601');
    assert.equal(cancelCall.body.decision, 'cancel');
    assert.equal(cancelCall.body.cancelled, true);
    const batch1After = await req(port, 'GET', `/api/approvals/${batch1Id}`);
    assert.equal(batch1After.json.approval.status, 'cancelled');

    // 5c. Auto-cancel on DELETE /api/approvals/:id
    const delTarget = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-del-603`,
      execId: '603',
      caseId: 603,
      caseName: 'Delete Tab Cancel Test',
    });
    assert.equal(delTarget.status, 201);
    const callsBeforeDel = mockWebhookCalls.length;
    const delRes = await req(port, 'DELETE', `/api/approvals/${delTarget.json.approval.id}`);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.cancelledExecutions, 1);
    assert.equal(mockWebhookCalls[callsBeforeDel].pathname, '/webhook-waiting/exec-del-603');
    assert.equal(mockWebhookCalls[callsBeforeDel].body.decision, 'cancel');

    // 5d. Explicit delete decision + Pre-delete Closed-case guard callback (/api/approvals/delete-result)
    const expOpenForDel = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-del-open-604`,
      execId: '604',
      caseId: 604,
      caseName: 'Open Case Delete OK',
      deadlineAt: new Date(Date.now() - 1000).toISOString(),
    });
    const expOpenId = expOpenForDel.json.approval.id;
    setTimeout(() => {
      req(port, 'POST', '/api/approvals/delete-result', {
        approvalId: expOpenId,
        caseId: 604,
        deleted: true,
        status: 'deleted',
        irisCaseState: 'Deleted',
      }).catch(() => {});
    }, 30);
    const delOpenDecide = await req(port, 'POST', `/api/approvals/${expOpenId}/decide`, {
      decision: 'delete',
      decidedBy: 'Wira',
    });
    assert.equal(delOpenDecide.status, 200);
    assert.equal(delOpenDecide.json.deleted, true);
    assert.equal(delOpenDecide.json.approval.status, 'deleted');

    const expClosedForDel = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-del-closed-605`,
      execId: '605',
      caseId: 605,
      caseName: 'Closed Case Delete Blocked',
      deadlineAt: new Date(Date.now() - 1000).toISOString(),
    });
    const expClosedId = expClosedForDel.json.approval.id;
    setTimeout(() => {
      req(port, 'POST', '/api/approvals/delete-result', {
        approvalId: expClosedId,
        caseId: 605,
        deleted: false,
        blocked: true,
        status: 'delete_blocked',
        irisCaseState: 'Closed',
        warning: 'Penghapusan dibatalkan: Case #605 sudah berstatus Closed di DFIR-IRIS.',
      }).catch(() => {});
    }, 30);
    const delClosedDecide = await req(port, 'POST', `/api/approvals/${expClosedId}/decide`, {
      decision: 'delete',
      decidedBy: 'Wira',
    });
    assert.equal(delClosedDecide.status, 409);
    assert.equal(delClosedDecide.json.blocked, true);
    assert.match(delClosedDecide.json.warning, /Closed/i);
    assert.equal(delClosedDecide.json.approval.deleteBlocked, true);
    const callsBeforeRetryDel = mockWebhookCalls.length;
    const delClosedRetry = await req(port, 'POST', `/api/approvals/${expClosedId}/decide`, { decision: 'delete' });
    assert.equal(delClosedRetry.status, 409);
    assert.equal(mockWebhookCalls.length, callsBeforeRetryDel);

    // n8n returns 404 on resume -> Diptera returns 502 with expiredHint: true
    mockBehavior = { status: 404, body: { message: 'Execution not found' } };
    const staleCreate = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-gone-505`,
      caseName: 'Stale Execution Case',
    });
    const staleId = staleCreate.json.approval.id;
    const staleDecide = await req(port, 'POST', `/api/approvals/${staleId}/decide`, { decision: 'approve' });
    assert.equal(staleDecide.status, 502);
    assert.equal(staleDecide.json.expiredHint, true);
    assert.equal(staleDecide.json.n8nStatus, 404);
    assert.ok(staleDecide.json.error.includes('HTTP 404'));
    assert.ok(staleDecide.json.error.includes('/webhook-waiting/exec-gone-505'));
    assert.ok(staleDecide.json.error.includes('Execution not found'));

    const markExp = await req(port, 'PATCH', `/api/approvals/${staleId}`, { status: 'expired' });
    assert.equal(markExp.status, 200);
    assert.equal(markExp.json.approval.status, 'expired');
    mockBehavior = { status: 200, body: { resumed: true } };

    // 6. Security controls: APPROVAL_API_SECRET & APPROVAL_ALLOWED_HOSTS
    const unauth = await req(secPort, 'POST', '/api/approvals', { resumeUrl: `${mockBase}/webhook-waiting/sec-1` });
    assert.equal(unauth.status, 401);

    const wrongSec = await req(secPort, 'POST', '/api/approvals', { resumeUrl: `${mockBase}/webhook-waiting/sec-1` }, { 'X-Diptera-Secret': 'wrong' });
    assert.equal(wrongSec.status, 401);

    const badHost = await req(secPort, 'POST', '/api/approvals', { resumeUrl: 'http://evil.example.com/hook' }, { 'X-Diptera-Secret': 'super-secret-token' });
    assert.equal(badHost.status, 403);

    const secOk = await req(secPort, 'POST', '/api/approvals', { resumeUrl: `${mockBase}/webhook-waiting/sec-1` }, { 'X-Diptera-Secret': 'super-secret-token' });
    assert.equal(secOk.status, 201);

    const expUnauth = await req(secPort, 'POST', '/api/approvals/expired', { resumeUrl: `${mockBase}/webhook-waiting/sec-1` });
    assert.equal(expUnauth.status, 401);
    const delResUnauth = await req(secPort, 'POST', '/api/approvals/delete-result', { approvalId: 'x', deleted: true });
    assert.equal(delResUnauth.status, 401);

    const rejUnauth = await req(secPort, 'POST', '/api/rejections', { caseName: 'Unauth Rejection' });
    assert.equal(rejUnauth.status, 401);
    const rejSecOk = await req(secPort, 'POST', '/api/rejections', { caseName: 'Auth Rejection' }, { 'X-Diptera-Secret': 'super-secret-token' });
    assert.equal(rejSecOk.status, 201);

    // 7. UI assets contain Approval menu, Global Rejection Banner, and handlers
    const htmlRes = await req(port, 'GET', '/');
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.text.includes('id="tab-approvals"'));
    assert.ok(htmlRes.text.includes('id="view-approvals"'));
    assert.ok(htmlRes.text.includes('id="approvals-list"'));
    assert.ok(htmlRes.text.includes('id="rejection-banner"'));
    assert.ok(htmlRes.text.includes('id="appr-filter-creator"'));
    assert.ok(htmlRes.text.includes('id="btn-appr-others-only"'));

    const jsRes = await req(port, 'GET', '/js/app.js');
    assert.equal(jsRes.status, 200);
    assert.ok(jsRes.text.includes('submitApprovalDecision'));
    assert.ok(jsRes.text.includes('renderApprovalsList'));
    assert.ok(jsRes.text.includes('renderApprovalCreatorOptions'));
    assert.ok(jsRes.text.includes('renderRejectionBanner'));
    assert.ok(jsRes.text.includes('completeRejection'));
    assert.ok(jsRes.text.includes('markApprovalRevised'));
    assert.ok(jsRes.text.includes('Hapus Case IRIS'));

    const cssRes = await req(port, 'GET', '/css/styles.css');
    assert.equal(cssRes.status, 200);
    assert.ok(cssRes.text.includes('.approval-card'));
    assert.ok(cssRes.text.includes('.rejection-banner'));

    // 8. Validate Alpha Reporter v2 (1).json structure and IF expressions (if present locally)
    const wfPath = path.join(__dirname, '..', 'workflows', 'Alpha Reporter v2 (1).json');
    if (fs.existsSync(wfPath)) {
      const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
      const byName = new Map(wf.nodes.map((n) => [n.name, n]));
      assert.equal(byName.has('Telegram - Ask Approval'), false, 'Telegram - Ask Approval must be removed');
      assert.equal(byName.has('Telegram - Inform Rejection'), false, 'Telegram - Inform Rejection must be removed');
      assert.equal(byName.has('Diptera - Send Approval Request'), true);
      assert.equal(byName.has('Diptera - Wait Approval'), true);
      assert.equal(byName.has('Diptera - Inform Rejection'), true);

      const sendNode = byName.get('Diptera - Send Approval Request');
      const waitNode = byName.get('Diptera - Wait Approval');
      const rejNode = byName.get('Diptera - Inform Rejection');
      const getDetailsNode = byName.get('Get Case Details');
      assert.equal(sendNode.type, 'n8n-nodes-base.httpRequest');
      assert.equal(sendNode.parameters.method, 'POST');
      assert.ok(String(sendNode.parameters.jsonBody).includes('$execution.resumeUrl'));

      assert.equal(waitNode.type, 'n8n-nodes-base.wait');
      assert.equal(waitNode.parameters.resume, 'webhook');
      assert.equal(waitNode.parameters.httpMethod, 'POST');

      assert.equal(rejNode.type, 'n8n-nodes-base.httpRequest');
      assert.equal(rejNode.parameters.method, 'POST');
      assert.ok(String(rejNode.parameters.url).includes('/api/rejections'));
      assert.ok(String(rejNode.parameters.jsonBody).includes('$execution.resumeUrl'));

      assert.equal(byName.has('Wait 10 Minutes'), false, 'Wait 10 Minutes must be renamed to Wait Revision or 10 Minutes');
      const waitRevNode = byName.get('Wait Revision or 10 Minutes');
      assert.ok(waitRevNode, 'Wait Revision or 10 Minutes must exist');
      assert.equal(waitRevNode.type, 'n8n-nodes-base.wait');
      assert.equal(waitRevNode.parameters.resume, 'webhook');
      assert.equal(waitRevNode.parameters.httpMethod, 'POST');
      assert.equal(waitRevNode.parameters.limitWaitTime, true);
      assert.equal(waitRevNode.parameters.limitType, 'atSpecifiedTime');

      assert.ok(String(getDetailsNode.parameters.url).includes("$('Set Approval Deadline').first().json.case_id"));

      assert.equal(wf.connections['If Summary Exists'].main[0][0].node, 'Diptera - Send Approval Request');
      assert.equal(wf.connections['Diptera - Send Approval Request'].main[0][0].node, 'Diptera - Wait Approval');
      assert.equal(wf.connections['Diptera - Wait Approval'].main[0][0].node, 'If Approval Timed Out');
      assert.equal(wf.connections['If Case Approved'].main[1][0].node, 'Diptera - Inform Rejection');
      assert.equal(wf.connections['Diptera - Inform Rejection'].main[0][0].node, 'Wait Revision or 10 Minutes');
      assert.equal(wf.connections['Wait Revision or 10 Minutes'].main[0][0].node, 'If Approval Deadline Reached');
      assert.equal(wf.connections['Telegram - Ask Approval'], undefined);
      assert.equal(wf.connections['Telegram - Inform Rejection'], undefined);
      assert.equal(wf.connections['Wait 10 Minutes'], undefined);

      for (const [src, val] of Object.entries(wf.connections)) {
        assert.ok(byName.has(src), `Missing source node: ${src}`);
        for (const branch of (val.main || [])) {
          for (const edge of branch) {
            assert.ok(byName.has(edge.node), `Missing target node: ${edge.node}`);
          }
        }
      }

      // Evaluate If Approval Timed Out & If Case Approved expressions against Wait node output shapes
      const timedOutExpr = byName.get('If Approval Timed Out').parameters.conditions.conditions[0].leftValue
        .replace(/^=\{\{\s*/, '').replace(/\s*\}\}$/, '');
      const approvedExpr = byName.get('If Case Approved').parameters.conditions.conditions[0].leftValue
        .replace(/^=\{\{\s*/, '').replace(/\s*\}\}$/, '');

      const evalExpr = (expr, $json) => Function('$json', `return (${expr});`)($json);

      const waitApprove = { body: { decision: 'approve', approved: true, 'Approval Status': '✅ Approve', reason: 'OK' } };
      const waitDeny = { body: { decision: 'deny', approved: false, 'Approval Status': '❌ Decline', reason: 'Fix summary' } };
      const waitTimeout = { ok: true, approval: { id: 'apr_1', status: 'pending' }, counts: { pending: 1 } };

      assert.equal(evalExpr(timedOutExpr, waitApprove) === '', false);
      assert.equal(evalExpr(timedOutExpr, waitDeny) === '', false);
      assert.equal(evalExpr(timedOutExpr, waitTimeout) === '', true);

      assert.equal(evalExpr(approvedExpr, waitApprove), true);
      assert.equal(evalExpr(approvedExpr, waitDeny), false);

      // Verify Auto-Archive Raw Alert JSON to Google Drive branch (upsert/overwrite) & execute Code nodes
      assert.equal(byName.has('Resolve Raw Alert Folder'), true);
      assert.equal(byName.has('Find Existing Raw Alert in Drive'), true);
      assert.equal(byName.has('Prepare Raw Alert Upsert'), true);
      assert.equal(byName.has('If Raw Alert Exists in Drive'), true);
      assert.equal(byName.has('Overwrite Raw Alert JSON in Drive'), true);
      assert.equal(byName.has('Upload Raw Alert JSON to Drive'), true);
      const rawResolveNode = byName.get('Resolve Raw Alert Folder');
      const rawOverwriteNode = byName.get('Overwrite Raw Alert JSON in Drive');
      const rawUploadNode = byName.get('Upload Raw Alert JSON to Drive');
      assert.equal(rawResolveNode.type, 'n8n-nodes-base.code');
      assert.ok(rawResolveNode.parameters.jsCode.includes('1pTE3ltkZescxA2CxY5YyzLzxAqB14b00'), 'Existing tenant Folder ID must remain intact');
      assert.equal(rawOverwriteNode.type, 'n8n-nodes-base.httpRequest');
      assert.equal(rawOverwriteNode.parameters.method, 'PATCH');
      assert.equal(rawUploadNode.type, 'n8n-nodes-base.httpRequest');
      assert.equal(rawUploadNode.parameters.method, 'POST');
      assert.equal(rawUploadNode.credentials?.googleDriveOAuth2Api?.id, '7f0cCrwdCRPYfXFT');
      assert.equal(rawUploadNode.onError, 'continueRegularOutput');

      const fcnTargets = wf.connections['Format Case Name'].main[0].map((e) => e.node);
      assert.ok(fcnTargets.includes('If Create IRIS Case'));
      assert.ok(fcnTargets.includes('Resolve Raw Alert Folder'));
      assert.equal(wf.connections['Resolve Raw Alert Folder'].main[0][0].node, 'Find Existing Raw Alert in Drive');
      assert.equal(wf.connections['Find Existing Raw Alert in Drive'].main[0][0].node, 'Prepare Raw Alert Upsert');
      assert.equal(wf.connections['Prepare Raw Alert Upsert'].main[0][0].node, 'If Raw Alert Exists in Drive');
      assert.equal(wf.connections['If Raw Alert Exists in Drive'].main[0][0].node, 'Overwrite Raw Alert JSON in Drive');
      assert.equal(wf.connections['If Raw Alert Exists in Drive'].main[1][0].node, 'Upload Raw Alert JSON to Drive');

      const rawWazuhSample = {
        _index: 'wazuh-alerts-4.x-2026.11.24',
        _id: 'raw_evt_9988',
        timestamp: '2026-11-24T01:00:00.000+0000',
        manager: { name: 'wazuh-mgr-01' },
        decoder: { name: 'json', parent: 'web-accesslog' },
        agent: { id: '015', name: 'pradita-web-01', ip: '10.20.30.40' },
        rule: { id: '31106', level: 10, description: 'SQL injection attempt', groups: ['web', 'attack'] },
        data: { srcip: '203.0.113.55', custom_raw_field: 'keep-me-intact' },
        full_log: 'GET /login?id=1%27%20OR%201=1--',
      };

      const triggerItem = {
        'field-0': 'ASOC-2026-10001',
        'field-1': 'praditauniversity',
        'field-2': '',
        'field-3': JSON.stringify(rawWazuhSample),
      };

      const runN8nCode = (code, inputItem, nodeOutputs = {}) => {
        const $ = (name) => ({
          first: () => ({ json: nodeOutputs[name] || {} }),
          item: { json: nodeOutputs[name] || {} },
        });
        const $input = {
          first: () => ({ json: inputItem, binary: {} }),
          item: { json: inputItem, binary: {} },
        };
        return Function('$input', '$', code)($input, $);
      };

      const pvCode = byName.get('Parse & Validate Alert JSON').parameters.jsCode;
      const pvOut = runN8nCode(pvCode, triggerItem);
      assert.ok(Array.isArray(pvOut) && pvOut.length === 1);
      assert.equal(typeof pvOut[0].json.rawParsedAlertJson, 'string');
      const parsedSnapshot = JSON.parse(pvOut[0].json.rawParsedAlertJson);
      assert.equal(parsedSnapshot._index, 'wazuh-alerts-4.x-2026.11.24');
      assert.equal(parsedSnapshot._id, 'raw_evt_9988');
      assert.equal(parsedSnapshot.manager.name, 'wazuh-mgr-01');
      assert.equal(parsedSnapshot.decoder.name, 'json');
      assert.equal(parsedSnapshot.data.custom_raw_field, 'keep-me-intact');

      const fcnCode = byName.get('Format Case Name').parameters.jsCode;
      const fcnOut = runN8nCode(fcnCode, pvOut[0].json, {
        'Alert Form Trigger': triggerItem,
        'Parse & Validate Alert JSON': pvOut[0].json,
      });
      assert.equal(fcnOut[0].json.rawParsedAlertJson, undefined, 'Format Case Name must strip rawParsedAlertJson from downstream nodes');
      assert.equal(fcnOut[0].json.reportNumber, 'ASOC-2026-10001');

      const rrafOut = runN8nCode(rawResolveNode.parameters.jsCode, fcnOut[0].json, {
        'Alert Form Trigger': triggerItem,
        'Parse & Validate Alert JSON': pvOut[0].json,
        'Format Case Name': fcnOut[0].json,
      });
      assert.equal(rrafOut[0].json.rawAlertFileName, 'Pradita_ASOC-2026-10001.json');
      assert.equal(rrafOut[0].json.resolvedTenant, 'Pradita');
      const praditaMatch = rawResolveNode.parameters.jsCode.match(/praditauniversity:\s*'([^']+)'/);
      const expectedPraditaFolder = praditaMatch && !praditaMatch[1].startsWith('FOLDER_ID_') ? praditaMatch[1] : null;
      assert.equal(rrafOut[0].json.resolvedFolderId, expectedPraditaFolder);
      const multipartDecoded = Buffer.from(rrafOut[0].binary.data.data, 'base64').toString('utf8');
      assert.ok(multipartDecoded.includes('"name":"Pradita_ASOC-2026-10001.json"'));
      assert.ok(multipartDecoded.includes('"mimeType":"application/json"'));
      assert.ok(multipartDecoded.includes('"custom_raw_field": "keep-me-intact"'));
      assert.ok(multipartDecoded.includes('"wazuh-alerts-4.x-2026.11.24"'));
    }

    // 9. Resume host/port rewrite (default port fix, auto cross-host preservation, & APPROVAL_REWRITE_RESUME_HOST=always)
    assert.equal(
      resolveResumeUrl(
        'http://10.20.100.65:9999/webhook-waiting/6295?signature=abc',
        'http://10.20.100.134:5678',
        'auto',
        ['http://10.20.100.65:5678', 'http://10.20.100.134:5678'],
      ),
      'http://10.20.100.65:5678/webhook-waiting/6295?signature=abc',
    );
    assert.equal(
      resolveResumeUrl(
        'http://10.20.100.65:5678/webhook-waiting/6295',
        'http://10.20.100.134:5678',
        'auto',
        ['http://10.20.100.65:5678'],
      ),
      'http://10.20.100.65:5678/webhook-waiting/6295',
    );

    const rewriteTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diptera-approvals-rw-'));
    const rwServerAuto = createServer({
      dataDir: rewriteTmpDir,
      env: {
        DEFAULT_WORKSPACE: 'asoc',
        ASOC_N8N_BASE_URL: mockBase,
      },
    });
    await new Promise((r) => rwServerAuto.listen(0, '127.0.0.1', r));
    const rwAutoPort = rwServerAuto.address().port;
    try {
      const mismatchedPortAppr = await req(rwAutoPort, 'POST', '/api/approvals', {
        resumeUrl: 'http://127.0.0.1:5678/webhook-waiting/exec-port-fix',
        caseName: 'Wrong Port Case',
      });
      assert.equal(mismatchedPortAppr.status, 201);
      const beforeCalls = mockWebhookCalls.length;
      const rwDecide = await req(rwAutoPort, 'POST', `/api/approvals/${mismatchedPortAppr.json.approval.id}/decide`, {
        decision: 'approve',
      });
      assert.equal(rwDecide.status, 200);
      assert.equal(mockWebhookCalls.length, beforeCalls + 1);
      assert.equal(mockWebhookCalls[mockWebhookCalls.length - 1].pathname, '/webhook-waiting/exec-port-fix');
    } finally {
      rwServerAuto.close();
      fs.rmSync(rewriteTmpDir, { recursive: true, force: true });
    }

    const rewriteAlwaysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diptera-approvals-rwa-'));
    const rwServerAlways = createServer({
      dataDir: rewriteAlwaysDir,
      env: {
        DEFAULT_WORKSPACE: 'asoc',
        ASOC_N8N_BASE_URL: mockBase,
        APPROVAL_REWRITE_RESUME_HOST: 'always',
      },
    });
    await new Promise((r) => rwServerAlways.listen(0, '127.0.0.1', r));
    const rwAlwaysPort = rwServerAlways.address().port;
    try {
      const remoteWrongPortAppr = await req(rwAlwaysPort, 'POST', '/api/approvals', {
        resumeUrl: 'http://10.20.100.65:5678/webhook-waiting/exec-always-fix',
        caseName: 'Always Rewrite Port Case',
      });
      assert.equal(remoteWrongPortAppr.status, 201);
      const beforeCalls = mockWebhookCalls.length;
      const rwAlwaysDecide = await req(rwAlwaysPort, 'POST', `/api/approvals/${remoteWrongPortAppr.json.approval.id}/decide`, {
        decision: 'approve',
      });
      assert.equal(rwAlwaysDecide.status, 200);
      assert.equal(mockWebhookCalls.length, beforeCalls + 1);
      assert.equal(mockWebhookCalls[mockWebhookCalls.length - 1].pathname, '/webhook-waiting/exec-always-fix');
    } finally {
      rwServerAlways.close();
      fs.rmSync(rewriteAlwaysDir, { recursive: true, force: true });
    }

    // 10. Creator filter (createdBy, others, me, unknown, creators list)
    await req(port, 'DELETE', '/api/approvals?workspace=all&status=all');
    const c1 = await req(port, 'POST', '/api/approvals', {
      workspace: 'asoc',
      resumeUrl: `${mockBase}/webhook/creator-1`,
      caseName: 'Case Analis Satu',
      createdByUserId: 'usr_1',
      createdByUsername: 'user1',
      createdByName: 'Analis Satu',
    });
    assert.equal(c1.status, 201);
    const c2 = await req(port, 'POST', '/api/approvals', {
      workspace: 'asoc',
      resumeUrl: `${mockBase}/webhook/creator-2`,
      caseName: 'Case Analis Dua',
      createdByUserId: 'usr_2',
      createdByUsername: 'user2',
      createdByName: 'Analis Dua',
    });
    assert.equal(c2.status, 201);
    const c3 = await req(port, 'POST', '/api/approvals', {
      workspace: 'asoc',
      resumeUrl: `${mockBase}/webhook/creator-unknown`,
      caseName: 'Case Tanpa Pembuat',
    });
    assert.equal(c3.status, 201);

    const allCreatorsRes = await req(port, 'GET', '/api/approvals?status=pending');
    assert.equal(allCreatorsRes.status, 200);
    assert.equal(allCreatorsRes.json.items.length, 3);
    assert.equal(allCreatorsRes.json.hasUnknownCreator, true);
    assert.ok(Array.isArray(allCreatorsRes.json.creators));
    assert.equal(allCreatorsRes.json.creators.length, 2);
    assert.deepEqual(
      allCreatorsRes.json.creators.map((x) => ({ name: x.name, pendingCount: x.pendingCount, totalCount: x.totalCount })),
      [
        { name: 'Analis Dua', pendingCount: 1, totalCount: 1 },
        { name: 'Analis Satu', pendingCount: 1, totalCount: 1 },
      ],
    );

    const byUser2 = await req(port, 'GET', '/api/approvals?status=pending&createdBy=user2');
    assert.equal(byUser2.status, 200);
    assert.deepEqual(byUser2.json.items.map((x) => x.caseName), ['Case Analis Dua']);

    const othersForUser1 = await req(port, 'GET', '/api/approvals?status=pending&createdBy=others&currentAnalyst=Analis+Satu');
    assert.equal(othersForUser1.status, 200);
    assert.ok(!othersForUser1.json.items.some((x) => x.caseName === 'Case Analis Satu'));
    assert.equal(othersForUser1.json.items.length, 2);

    const meForUser1 = await req(port, 'GET', '/api/approvals?status=pending&createdBy=me&currentAnalyst=Analis+Satu');
    assert.equal(meForUser1.status, 200);
    assert.deepEqual(meForUser1.json.items.map((x) => x.caseName), ['Case Analis Satu']);

    const unknownOnly = await req(port, 'GET', '/api/approvals?status=pending&createdBy=unknown');
    assert.equal(unknownOnly.status, 200);
    assert.deepEqual(unknownOnly.json.items.map((x) => x.caseName), ['Case Tanpa Pembuat']);

    // 11. Bulk clear History & Approvals endpoints
    const clrHist = await req(port, 'DELETE', '/api/history?workspace=asoc');
    assert.equal(clrHist.status, 200);
    assert.equal(clrHist.json.ok, true);

    const clrAppr = await req(port, 'DELETE', '/api/approvals?workspace=all&status=all');
    assert.equal(clrAppr.status, 200);
    assert.equal(clrAppr.json.ok, true);
    assert.equal(clrAppr.json.counts.total, 0);

    // 12. Server-persisted Workspace & Webhook Settings (GET/POST /api/settings, /config.js, /api/state, decideApproval)
    const setTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diptera-settings-'));
    const setEnv = {
      DEFAULT_WORKSPACE: 'asoc',
      ASOC_N8N_BASE_URL: 'http://10.20.100.65:5678',
      SOC_N8N_BASE_URL: 'http://10.20.100.134:5678',
      APPROVAL_REWRITE_RESUME_HOST: 'port',
    };
    const setServer1 = createServer({ dataDir: setTmpDir, env: setEnv });
    await new Promise((r) => setServer1.listen(0, '127.0.0.1', r));
    const setPort1 = setServer1.address().port;
    try {
      const initGet = await req(setPort1, 'GET', '/api/settings');
      assert.equal(initGet.status, 200);
      assert.equal(initGet.json.settings.workspaces.asoc.baseUrl, 'http://10.20.100.65:5678');
      assert.equal(initGet.json.settings.approvalRewriteMode, 'port');

      const badSave = await req(setPort1, 'POST', '/api/settings', {
        workspace: 'asoc',
        baseUrl: 'not-a-valid-url',
      });
      assert.equal(badSave.status, 400);

      const goodSave = await req(setPort1, 'POST', '/api/settings', {
        workspace: 'asoc',
        baseUrl: 'http://10.20.99.10:5678/',
        webhookBaseUrl: `${mockBase}/`,
        formPath: 'custom-alpha',
        irisBaseUrl: 'https://10.20.99.20/',
        callbackUrl: 'http://10.20.99.50:8787/api/n8n-callback/',
        caseIdMode: 'manual',
        publicUrl: 'http://10.20.99.50:8787/',
        approvalRewriteMode: 'auto',
        updatedBy: 'Analis Pengaturan',
      });
      assert.equal(goodSave.status, 200);
      assert.equal(goodSave.json.ok, true);
      assert.equal(goodSave.json.settings.publicUrl, 'http://10.20.99.50:8787');
      assert.equal(goodSave.json.settings.approvalRewriteMode, 'auto');
      assert.equal(goodSave.json.settings.updatedBy, 'Analis Pengaturan');
      assert.ok(goodSave.json.settings.updatedAt);
      assert.equal(goodSave.json.settings.workspaces.asoc.baseUrl, 'http://10.20.99.10:5678');
      assert.equal(goodSave.json.settings.workspaces.asoc.webhookBaseUrl, mockBase);
      assert.equal(goodSave.json.settings.workspaces.asoc.callbackUrl, 'http://10.20.99.50:8787/api/n8n-callback');
      assert.equal(goodSave.json.settings.workspaces.asoc.caseIdMode, 'manual');

      const stateAfterSave = await req(setPort1, 'GET', '/api/state');
      assert.equal(stateAfterSave.status, 200);
      assert.equal(stateAfterSave.json.globalSettings.publicUrl, 'http://10.20.99.50:8787');
      assert.equal(stateAfterSave.json.workspaces.asoc.settings.webhookBaseUrl, mockBase);

      const cfgAfterSave = await req(setPort1, 'GET', '/config.js');
      assert.equal(cfgAfterSave.status, 200);
      assert.ok(cfgAfterSave.text.includes('http://10.20.99.10:5678'));
      assert.ok(cfgAfterSave.text.includes(mockBase));
      assert.ok(cfgAfterSave.text.includes('http://10.20.99.50:8787'));

      // Create approval pointing at mismatched n8n host; verify decideApproval follows saved webhookBaseUrl
      const apprBySettings = await req(setPort1, 'POST', '/api/approvals', {
        workspace: 'asoc',
        resumeUrl: 'http://10.20.100.134:5678/webhook-waiting/from-settings-test',
        caseName: 'Webhook From Settings',
      });
      assert.equal(apprBySettings.status, 201);
      const beforeSetCalls = mockWebhookCalls.length;
      const decideBySettings = await req(setPort1, 'POST', `/api/approvals/${apprBySettings.json.approval.id}/decide`, {
        decision: 'approve',
      });
      assert.equal(decideBySettings.status, 200);
      assert.equal(decideBySettings.json.approval.status, 'approved');
      assert.equal(mockWebhookCalls.length, beforeSetCalls + 1);
      assert.equal(mockWebhookCalls[mockWebhookCalls.length - 1].pathname, '/webhook-waiting/from-settings-test');

      // Reload a fresh store instance from disk and verify persistence
      assert.equal(fs.existsSync(path.join(setTmpDir, 'workspace-settings.json')), true);
      const reloadedStore = createStore(setTmpDir, setEnv);
      await reloadedStore.ready;
      const reloadedSettings = reloadedStore.getWorkspaceSettings();
      assert.equal(reloadedSettings.workspaces.asoc.baseUrl, 'http://10.20.99.10:5678');
      assert.equal(reloadedSettings.workspaces.asoc.webhookBaseUrl, mockBase);
      assert.equal(reloadedSettings.publicUrl, 'http://10.20.99.50:8787');
      await reloadedStore.close();

      // Reset workspace reverts overrides back to env defaults
      const resetRes = await req(setPort1, 'POST', '/api/settings', {
        workspace: 'asoc',
        resetWorkspace: true,
      });
      assert.equal(resetRes.status, 200);
      assert.equal(resetRes.json.settings.workspaces.asoc.baseUrl, 'http://10.20.100.65:5678');
      assert.equal(resetRes.json.settings.workspaces.asoc.webhookBaseUrl, '');
      assert.equal(resetRes.json.settings.workspaces.asoc.formPath, 'alpha-form');

      // Verify Pengaturan HTML exposes all configurable URL & webhook controls
      const htmlContent = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
      for (const id of ['set-base-url', 'set-webhook-base-url', 'set-callback-url', 'set-public-url', 'set-approval-rewrite-mode']) {
        assert.ok(htmlContent.includes(`id="${id}"`), `Missing #${id} in public/index.html`);
      }
    } finally {
      setServer1.close();
      fs.rmSync(setTmpDir, { recursive: true, force: true });
    }

    // 13. Creator enrichment from history, creator filter, and sorting (newest/oldest/case_desc/case_asc)
    await req(port, 'POST', '/api/history', {
      id: 'sort_job_1',
      workspace: 'asoc',
      tenant: 'petra',
      irisCaseId: '#2701',
      status: 'done',
      createdByName: 'Afif',
      createdByUsername: 'afif',
    });
    await req(port, 'POST', '/api/history', {
      id: 'sort_job_2',
      workspace: 'asoc',
      tenant: 'sgu',
      irisCaseId: '#2710',
      status: 'done',
      createdByName: 'Wira',
      createdByUsername: 'wira',
    });

    const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
    await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-sort-1`,
      execId: '701',
      jobId: 'sort_job_1',
      caseId: 2701,
      caseName: 'Sort Case #2701',
    });
    await sleepMs(15);
    await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-sort-2`,
      execId: '702',
      jobId: 'sort_job_2',
      caseId: 2710,
      caseName: 'Sort Case #2710',
    });
    await sleepMs(15);
    await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-sort-3`,
      execId: '703',
      caseId: 2705,
      caseName: 'Sort Case #2705',
      createdByName: 'Afif',
    });

    const listNewest = await req(port, 'GET', '/api/approvals?status=pending&sort=newest');
    assert.equal(listNewest.status, 200);
    assert.deepEqual(listNewest.json.items.map((x) => x.irisCaseId), ['#2705', '#2710', '#2701']);
    assert.deepEqual(listNewest.json.items.map((x) => x.createdByName), ['Afif', 'Wira', 'Afif']);
    assert.deepEqual(listNewest.json.creators.map((x) => x.name), ['Afif', 'Wira']);

    const listOldest = await req(port, 'GET', '/api/approvals?status=pending&sort=oldest');
    assert.equal(listOldest.status, 200);
    assert.deepEqual(listOldest.json.items.map((x) => x.irisCaseId), ['#2701', '#2710', '#2705']);

    const listCaseDesc = await req(port, 'GET', '/api/approvals?status=pending&sort=case_desc');
    assert.equal(listCaseDesc.status, 200);
    assert.deepEqual(listCaseDesc.json.items.map((x) => x.irisCaseId), ['#2710', '#2705', '#2701']);

    const listCaseAsc = await req(port, 'GET', '/api/approvals?status=pending&sort=case_asc');
    assert.equal(listCaseAsc.status, 200);
    assert.deepEqual(listCaseAsc.json.items.map((x) => x.irisCaseId), ['#2701', '#2705', '#2710']);

    const filterCreator = await req(port, 'GET', '/api/approvals?status=pending&creator=Afif&sort=case_asc');
    assert.equal(filterCreator.status, 200);
    assert.deepEqual(filterCreator.json.items.map((x) => x.irisCaseId), ['#2701', '#2705']);

    const uiHtml = await req(port, 'GET', '/');
    assert.match(uiHtml.text, /appr-sort/);
    assert.match(uiHtml.text, /appr-filter-creator/);
    const uiCss = await req(port, 'GET', '/css/styles.css');
    assert.match(uiCss.text, /appr-creator-badge/);
    const uiJs = await req(port, 'GET', '/js/app.js');
    assert.match(uiJs.text, /appr-creator-badge/);
    assert.match(uiJs.text, /approvalSort/);

    // 14. Classification TP <-> FP update rewrites ENTIRE Markdown & normalizes with/without impact to True Positive
    const clsApr = await req(port, 'POST', '/api/approvals', {
      resumeUrl: `${mockBase}/webhook-waiting/exec-cls-1`,
      execId: '790',
      jobId: 'sort_job_1',
      caseId: 2701,
      caseName: '[MEDIUM] Web Probe',
      severity: 'MEDIUM',
      classification: 'True Positive',
      markdown: '| **Nama Agent** | srv | **Klasifikasi** | True Positive with impact |\n\n## 1. RINGKASAN\nTemuan **True Positive** (TP) pada web.\n"mail": false, "success": true\n\n| IP | 203.0.113.9 | ID | 80 | Sumber aktivitas terdeteksi pada alert (diverifikasi True Positive oleh analisis SOC) |\n\n## 5. ANALISIS\nHasil True Positive without impact.\n\n| Klasifikasi Final | True Positive |',
    });
    assert.equal(clsApr.status, 201);
    const clsCallsBefore = mockWebhookCalls.length;
    const clsUpdate = await req(port, 'POST', `/api/approvals/${clsApr.json.approval.id}/classification`, {
      classification: 'FP',
    });
    assert.equal(clsUpdate.status, 200);
    assert.equal(clsUpdate.json.ok, true);
    assert.equal(clsUpdate.json.approval.classification, 'False Positive');
    const rewrittenFpMd = clsUpdate.json.approval.markdown;
    assert.match(rewrittenFpMd, /\|\s*\*\*Klasifikasi\*\*\s*\|\s*False Positive\s*\|/);
    assert.ok(rewrittenFpMd.includes('Temuan **False Positive** (FP) pada web.'));
    assert.ok(rewrittenFpMd.includes('Sumber request teramati (bukan IoC aktif pada klasifikasi False Positive)'));
    assert.ok(rewrittenFpMd.includes('Hasil False Positive.'));
    assert.ok(rewrittenFpMd.includes('"mail": false, "success": true'), 'Bare JSON booleans must never be altered');
    assert.equal(/True\s+Positive/i.test(rewrittenFpMd), false, 'All True Positive phrases must be rewritten');
    assert.equal(clsUpdate.json.irisSynced, true);
    const irisSyncCall = mockWebhookCalls.slice(clsCallsBefore).find((c) => c.pathname === '/webhook/diptera-iris-classification');
    assert.ok(irisSyncCall, 'Expected /webhook/diptera-iris-classification call');
    assert.equal(irisSyncCall.body.classification, 'False Positive');
    assert.equal(irisSyncCall.body.statusId, 1);
    assert.equal(irisSyncCall.body.caseId, 2701);

    // Also test classification=fp filter before toggling back to TP
    const filterFp = await req(port, 'GET', '/api/approvals?classification=fp');
    assert.equal(filterFp.status, 200);
    assert.ok(filterFp.json.items.some((x) => x.id === clsApr.json.approval.id));

    // Verify legacy impact string normalizes to binary True Positive (statusId 3)
    const clsBackTp = await req(port, 'POST', `/api/approvals/${clsApr.json.approval.id}/classification`, {
      classification: 'True Positive with impact',
    });
    assert.equal(clsBackTp.status, 200);
    assert.equal(clsBackTp.json.approval.classification, 'True Positive');
    assert.ok(clsBackTp.json.approval.markdown.includes('Temuan **True Positive** (TP) pada web.'));
    assert.equal(/False\s+Positive/i.test(clsBackTp.json.approval.markdown), false);
    const sortSev = await req(port, 'GET', '/api/approvals?status=pending&sort=sev_desc');
    assert.equal(sortSev.status, 200);

    // 15. Server-side Queue Enqueue: entersApproval:true auto-dismisses, entersApproval:false retains, & 3FA Purge endpoints
    const qEnqueue = await req(port, 'POST', '/api/queue/enqueue', {
      workspace: 'asoc',
      gpuProfile: 'gtx',
      templateProfile: 'asoc',
      jobs: [
        {
          id: 'job_q_appr',
          workspace: 'asoc',
          mode: 'reporting',
          gpuProfile: 'gtx',
          templateProfile: 'asoc',
          values: { 'field-0': 'ASOC-2026-99001', 'field-1': 'petra', 'field-2': '', 'field-3': '{"rule":{"id":"31151"}}' },
        },
        {
          id: 'job_q_noappr',
          workspace: 'asoc',
          mode: 'repeating',
          gpuProfile: 'gtx',
          templateProfile: 'asoc',
          repeatOptions: { createIrisCase: false, requireApproval: false, returnMarkdown: true },
          values: { 'field-0': '', 'field-1': 'petra', 'field-2': '2701', 'field-3': '{"rule":{"id":"31151"}}' },
        },
      ],
    });
    assert.equal(qEnqueue.status, 201);
    assert.equal(qEnqueue.json.ok, true);
    assert.equal(qEnqueue.json.jobs.length, 2);

    // Wait up to 3s for background worker to finish both jobs
    let retainedJob = null;
    let listAfter = null;
    for (let i = 0; i < 40; i++) {
      await sleepMs(60);
      const qVisible = await req(port, 'GET', '/api/queue?workspace=asoc');
      const qAll = await req(port, 'GET', '/api/queue?workspace=asoc&includeDismissed=1');
      const jNoAppr = qVisible.json.items.find((j) => j.id === 'job_q_noappr');
      const jApprAll = qAll.json.items.find((j) => j.id === 'job_q_appr');
      if (jNoAppr?.status === 'done' && jApprAll?.status === 'done') {
        retainedJob = jNoAppr;
        listAfter = qVisible.json.items;
        break;
      }
    }
    assert.ok(retainedJob, 'Repeating without approval job should complete and remain visible in /api/queue');
    assert.equal(retainedJob.entersApproval, false);
    assert.equal(retainedJob.dismissedFromQueue, false);
    assert.equal(listAfter.some((j) => j.id === 'job_q_appr'), false, 'Job entering approval must auto-dismiss from active queue');

    // Queue purge requires exact phrase "PURGE ANTRIAN"
    const badQueuePurge = await req(port, 'POST', '/api/queue/purge', { workspace: 'asoc', confirmPhrase: 'WRONG' });
    assert.equal(badQueuePurge.status, 400);
    const okQueuePurge = await req(port, 'POST', '/api/queue/purge', { workspace: 'asoc', confirmPhrase: 'PURGE ANTRIAN' });
    assert.equal(okQueuePurge.status, 200);
    assert.equal(okQueuePurge.json.ok, true);
    const afterQueuePurge = await req(port, 'GET', '/api/queue?workspace=asoc');
    assert.equal(afterQueuePurge.json.items.length, 0);

    // Approval purge requires exact phrase "PURGE APPROVAL"
    const badApprPurge = await req(port, 'POST', '/api/approvals/purge', { workspace: 'all', status: 'all', confirmPhrase: 'nope' });
    assert.equal(badApprPurge.status, 400);
    const okApprPurge = await req(port, 'POST', '/api/approvals/purge', { workspace: 'all', status: 'all', confirmPhrase: 'PURGE APPROVAL' });
    assert.equal(okApprPurge.status, 200);
    assert.equal(okApprPurge.json.ok, true);
    const afterApprPurge = await req(port, 'GET', '/api/approvals?status=all');
    assert.equal(afterApprPurge.json.items.length, 0);

    // 16. History durationMs, datePreset=today, creator filter, and Statistics + Weekday Streak
    const multiAlertRaw = JSON.stringify([
      { _id: 'a1', rule: { id: '31151' } },
      { _id: 'a2', rule: { id: '31151' } },
      { _id: 'a3', rule: { id: '31151' } },
    ]);
    const hCreate = await req(port, 'POST', '/api/history', {
      id: 'job_dur_today',
      workspace: 'asoc',
      mode: 'reporting',
      tenant: 'sgu',
      status: 'done',
      durationMs: 92000,
      rawLog: multiAlertRaw,
      createdByUserId: 'usr_alice',
      createdByUsername: 'alice',
      createdByName: 'Alice Analis',
      caseName: '[MEDIUM] Probe SGU',
      severity: 'MEDIUM',
    });
    assert.equal(hCreate.status, 201);
    assert.equal(hCreate.json.record.durationMs, 92000);
    assert.equal(hCreate.json.record.alertCount, 3);

    const hToday = await req(port, 'GET', '/api/history?workspace=asoc&datePreset=today&creator=alice');
    assert.equal(hToday.status, 200);
    assert.ok(hToday.json.items.some((x) => x.id === 'job_dur_today'));
    assert.ok(hToday.json.filteredSummary.totalAlerts >= 3);

    const statsRes = await req(port, 'GET', '/api/stats?period=today&workspace=all');
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.json.ok, true);
    assert.ok(statsRes.json.personal?.periods?.today);
    assert.ok(statsRes.json.personal?.periods?.week);
    assert.ok(statsRes.json.personal?.periods?.month);
    assert.ok(statsRes.json.personal?.periods?.year);
    assert.ok(Array.isArray(statsRes.json.leaderboard));
    assert.ok(Array.isArray(statsRes.json.recentActivities));
    const aliceLb = statsRes.json.leaderboard.find((u) => u.displayName === 'Alice Analis' || u.username === 'alice');
    assert.ok(aliceLb, 'Expected Alice in leaderboard');
    assert.ok(aliceLb.alertsSubmitted >= 3);
    assert.ok(aliceLb.casesCreated >= 1);
    assert.ok(aliceLb.currentStreak >= 1);
    assert.ok(aliceLb.bestStreak >= 1);

    // Purge history and confirm bestStreak persists in streakStats
    await req(port, 'DELETE', '/api/history?workspace=all');
    const statsAfterPurge = await req(port, 'GET', '/api/stats?period=today&workspace=all');
    const aliceAfterPurge = statsAfterPurge.json.leaderboard.find((u) => u.displayName === 'Alice Analis' || u.username === 'alice');
    assert.ok(aliceAfterPurge && aliceAfterPurge.bestStreak >= 1, 'bestStreak must survive history purge');

    console.log('ALL_APPROVAL_TESTS_PASSED (16/16)');
  } finally {
    server.close();
    secServer.close();
    mockN8n.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(secTmpDir, { recursive: true, force: true });
  }
})();

