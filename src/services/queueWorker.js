/* Diptera Server-Side Queue Worker
 *
 * Persists submitted case jobs in PostgreSQL (or JSON fallback) and executes them
 * sequentially/in-parallel against n8n in the background, so closing the browser
 * or laptop never interrupts queued or in-flight cases.
 */
'use strict';

const crypto = require('node:crypto');

function normQueueWs(w) {
  const s = String(w || '').trim().toLowerCase();
  if (s === 'soc' || s === 'poc' || s === 'asoc') return s;
  return 'asoc';
}

function isMecopteraJob(j) {
  return Boolean(j && (j.readonly || j.sourceEngine === 'mecoptera' || String(j.id || '').startsWith('run_')));
}

function joinUrl(base, path) {
  const b = String(base || '').replace(/\/+$/, '');
  const p = String(path || '').replace(/^\/+/, '');
  return b ? `${b}/${p}` : '/' + p;
}

function safeJson(text) {
  try {
    return JSON.parse(String(text || ''));
  } catch {
    return null;
  }
}

function isUsableHttpUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || /<[^>]+>/.test(s)) return false;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Dibatalkan');
      err.name = 'AbortError';
      return reject(err);
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      const err = new Error('Dibatalkan');
      err.name = 'AbortError';
      reject(err);
    };
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 30000, signal = null) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuterAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onOuterAbort);
  }
}

function createQueueWorker({ store, extract, onUpdate } = {}) {
  const activeRunners = new Map(); // jobId -> { abort: AbortController, workspace }
  const jobWaiters = new Map(); // jobId -> Set<() => void>
  let pumpScheduled = false;
  let closed = false;

  function notifyJobWaiters(jobId) {
    if (!jobId) return;
    const set = jobWaiters.get(String(jobId));
    if (!set) return;
    for (const fn of set) {
      try { fn(); } catch {}
    }
  }

  function waitForSignal(jobId, timeoutMs, signal) {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const key = String(jobId);
      let set = jobWaiters.get(key);
      if (!set) {
        set = new Set();
        jobWaiters.set(key, set);
      }
      const done = () => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', done);
        const cur = jobWaiters.get(key);
        if (cur) {
          cur.delete(done);
          if (!cur.size) jobWaiters.delete(key);
        }
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      set.add(done);
      if (signal) signal.addEventListener('abort', done, { once: true });
    });
  }

  function emitUpdate() {
    if (typeof onUpdate === 'function') {
      try { onUpdate(); } catch {}
    }
  }

  function schedulePump() {
    if (closed || pumpScheduled) return;
    pumpScheduled = true;
    setImmediate(() => {
      pumpScheduled = false;
      pump().catch(() => {});
    });
  }

  function resolveRoutingConfig(job, effSettings) {
    const ws = normQueueWs(job.workspace);
    const gpuProfile = job.gpuProfile === 'gtx' ? 'gtx' : 'a30';
    const templateProfile = job.templateProfile === 'soc' || ws === 'soc' ? 'soc' : 'asoc';
    const wsSet = effSettings.workspaces[ws] || effSettings.workspaces.asoc || {};
    const asocSet = effSettings.workspaces.asoc || {};
    const gpuUrls = effSettings.gpuUrls || {};
    const defaultGpuUrl = gpuProfile === 'gtx'
      ? (gpuUrls.gtx || 'http://192.168.30.178:11434')
      : (gpuUrls.a30 || 'http://10.20.100.10:11434');
    const ollamaBaseUrl = isUsableHttpUrl(job.payload?.ollamaBaseUrl)
      ? String(job.payload.ollamaBaseUrl).trim().replace(/\/+$/, '')
      : defaultGpuUrl;

    // Gunakan endpoint Alpha Reporter terpadu bila tersedia agar mix & match (ASOC/SOC x A30/GTX) berfungsi penuh,
    // kecuali SOC secara eksplisit diarahkan ke form non-Job-Creator kustom.
    const isLegacyCharlieForm = ws === 'soc' && String(wsSet.formPath || '').trim() === 'Job-Creator';
    const useAlphaUnified = !job.payload?.forceLegacyCharlie && (ws === 'asoc' || ws === 'poc' || isLegacyCharlieForm || !wsSet.formPath || String(wsSet.formPath).trim() === String(asocSet.formPath || 'alpha-form').trim());

    const baseUrl = useAlphaUnified
      ? (asocSet.baseUrl || wsSet.baseUrl || 'http://10.20.100.134:5678')
      : (wsSet.baseUrl || asocSet.baseUrl || 'http://10.20.100.134:5678');
    const formPath = useAlphaUnified
      ? (asocSet.formPath || 'alpha-form')
      : (wsSet.formPath || 'Job-Creator');

    let callbackUrl = 'http://10.20.100.117:8787/api/n8n-callback';
    if (isUsableHttpUrl(wsSet.callbackUrl)) {
      callbackUrl = String(wsSet.callbackUrl).trim();
    } else if (isUsableHttpUrl(asocSet.callbackUrl)) {
      callbackUrl = String(asocSet.callbackUrl).trim();
    } else if (isUsableHttpUrl(effSettings.publicUrl)) {
      callbackUrl = joinUrl(effSettings.publicUrl, '/api/n8n-callback');
    } else if (isUsableHttpUrl(job.payload?.callbackUrl)) {
      callbackUrl = String(job.payload.callbackUrl).trim();
    }

    const rep = job.payload?.repeatOptions && typeof job.payload.repeatOptions === 'object'
      ? job.payload.repeatOptions
      : {};
    let runOptions;
    if (ws === 'soc') {
      runOptions = {
        createIrisCase: false,
        updateIrisSummary: false,
        requireApproval: false,
        sendEmailPdf: false,
        uploadGdoc: rep.uploadGdoc !== false,
        appendSheet: rep.appendSheet !== false,
        returnMarkdown: rep.returnMarkdown !== false,
        caseIdMode: 'manual',
        templateProfile: 'soc',
        gpuProfile,
        ollamaBaseUrl,
      };
    } else if (job.mode === 'repeating') {
      const requireApproval = Boolean(rep.requireApproval);
      runOptions = {
        createIrisCase: Boolean(rep.createIrisCase),
        updateIrisSummary: Boolean(rep.updateIrisSummary),
        requireApproval,
        sendEmailPdf: Boolean(rep.sendEmailPdf),
        uploadGdoc: Boolean(rep.uploadGdoc),
        appendSheet: Boolean(rep.appendSheet),
        returnMarkdown: requireApproval ? false : rep.returnMarkdown !== false,
        caseIdMode: rep.createIrisCase ? 'auto_iris' : 'manual',
        templateProfile,
        gpuProfile,
        ollamaBaseUrl,
      };
    } else {
      const manualCid = String(job.payload?.values?.['field-2'] || '').trim();
      const autoIris = wsSet.caseIdMode !== 'manual' && !job.payload?.forceManualCaseId && !manualCid;
      runOptions = {
        createIrisCase: autoIris,
        updateIrisSummary: true,
        requireApproval: true,
        sendEmailPdf: true,
        uploadGdoc: true,
        appendSheet: true,
        returnMarkdown: false,
        caseIdMode: autoIris ? 'auto_iris' : 'manual',
        templateProfile,
        gpuProfile,
        ollamaBaseUrl,
      };
    }

    return {
      baseUrl,
      formPath,
      useAlphaUnified,
      callbackUrl,
      rewriteHost: job.payload?.rewriteHost !== false,
      timeoutMin: Math.max(1, Math.min(Number(job.payload?.timeoutMin) || 30, 180)),
      autoResume: job.payload?.autoResume !== false,
      autoNumber: job.payload?.autoNumber !== false,
      runOptions,
      gpuProfile,
      templateProfile,
      ollamaBaseUrl,
    };
  }

  function buildResultFromHistory(rec, job) {
    if (!rec) return null;
    if (rec.status === 'done' && (rec.markdown || rec.caseName || rec.irisCaseId)) {
      return {
        found: true,
        caseId: rec.irisCaseId || job.irisCaseId || null,
        caseName: rec.caseName || null,
        severity: rec.severity || null,
        classification: rec.classification || null,
        markdown: rec.markdown || null,
        awaitingApproval: Boolean(job.entersApproval),
        fromCallback: true,
      };
    }
    return null;
  }

  async function finalizeJobSuccess(job, parsed) {
    const nowIso = new Date().toISOString();
    const ws = normQueueWs(job.workspace);
    const curJob = store.getQueueJobById(job.id);
    if (!curJob || curJob.status === 'cancelled') return;

    const existingHist = store.getHistoryById(job.id);
    const caseId = parsed?.caseId || existingHist?.irisCaseId || job.irisCaseId || null;
    const caseName = parsed?.caseName || existingHist?.caseName || null;
    const severity = parsed?.severity || existingHist?.severity || null;
    const classification = parsed?.classification || existingHist?.classification || null;
    const markdown = parsed?.markdown || existingHist?.markdown || null;

    const startRef = curJob.startedAt || existingHist?.startedAt || curJob.createdAt || nowIso;
    const computedDurationMs = Number.isFinite(Date.parse(startRef))
      ? Math.max(0, Date.parse(nowIso) - Date.parse(startRef))
      : null;
    const finalAlertCount = existingHist?.alertCount || curJob.payload?.alertCount || 1;

    if (!parsed?.fromCallback || (markdown && !existingHist?.markdown) || existingHist?.durationMs == null) {
      await store.updateHistory(job.id, {
        workspace: ws,
        status: 'done',
        irisCaseId: caseId || undefined,
        caseName: caseName || undefined,
        severity: severity || undefined,
        classification: classification || undefined,
        markdown: markdown || undefined,
        execId: curJob.execId || undefined,
        startedAt: curJob.startedAt || startRef,
        finishedAt: nowIso,
        durationMs: existingHist?.durationMs != null ? existingHist.durationMs : computedDurationMs,
        alertCount: finalAlertCount,
      });
    }

    // Setelah selesai diproses, hapus raw alert dari payload queue karena sudah tersimpan di history_raw_logs (TTL 24 jam)
    const strippedPayload = { ...(curJob.payload || {}) };
    if (strippedPayload.values && typeof strippedPayload.values === 'object') {
      strippedPayload.values = { ...strippedPayload.values, 'field-3': '' };
    }

    const shouldAutoDismiss = Boolean(curJob.entersApproval);
    await store.updateQueueJob(job.id, {
      status: 'done',
      irisCaseId: caseId,
      dismissedFromQueue: shouldAutoDismiss,
      finishedAt: nowIso,
      payload: strippedPayload,
      errorInfo: null,
      result: {
        found: Boolean(parsed?.found ?? true),
        caseId,
        caseName,
        severity,
        classification,
        markdown,
        statusLine: parsed?.statusLine || null,
        awaitingApproval: shouldAutoDismiss,
        fromCallback: Boolean(parsed?.fromCallback),
      },
    });
    emitUpdate();
  }

  async function finalizeJobFailure(job, err) {
    const curJob = store.getQueueJobById(job.id);
    if (!curJob) return;
    const isAbort = err && err.name === 'AbortError';
    const nextStatus = curJob.status === 'cancelled' || isAbort ? 'cancelled' : 'error';
    const message = isAbort ? 'Dibatalkan' : (err?.message || 'Gagal menjalankan workflow');
    const errorInfo = {
      message,
      hint: err?.hint || '',
      detail: err?.detail || '',
    };

    const failNowIso = new Date().toISOString();
    const failStart = curJob.startedAt || curJob.createdAt || failNowIso;
    const failDurMs = Number.isFinite(Date.parse(failStart))
      ? Math.max(0, Date.parse(failNowIso) - Date.parse(failStart))
      : null;
    if (curJob.historyId) {
      await store.updateHistory(curJob.historyId, {
        workspace: curJob.workspace,
        status: nextStatus === 'cancelled' ? 'cancelled' : 'error',
        errorMsg: message,
        startedAt: failStart,
        finishedAt: failNowIso,
        durationMs: failDurMs,
      }).catch(() => {});
    }

    await store.updateQueueJob(job.id, {
      status: nextStatus,
      finishedAt: new Date().toISOString(),
      errorInfo,
    });
    emitUpdate();
  }

  async function waitForCompletion(job, cfg, signal) {
    const startedMs = job.startedAt ? Date.parse(job.startedAt) : Date.now();
    const budgetMs = cfg.timeoutMin * 60000;
    let intervalMs = 1400;
    let autoResumed = false;

    const statusUrl = (() => {
      if (!job.waitingUrl) return null;
      try {
        const u = new URL(job.waitingUrl);
        u.pathname = u.pathname.replace(/\/+$/, '') + '/n8n-execution-status';
        return u.toString();
      } catch {
        return null;
      }
    })();

    for (;;) {
      if (signal?.aborted) {
        const err = new Error('Dibatalkan');
        err.name = 'AbortError';
        throw err;
      }

      const freshJob = store.getQueueJobById(job.id);
      if (!freshJob || freshJob.status === 'cancelled') {
        const err = new Error('Dibatalkan');
        err.name = 'AbortError';
        throw err;
      }

      const histRec = store.getHistoryById(job.id);
      if (histRec?.irisCaseId && histRec.irisCaseId !== freshJob.irisCaseId) {
        await store.updateQueueJob(job.id, { irisCaseId: histRec.irisCaseId });
      }
      const cbResult = buildResultFromHistory(histRec, freshJob);
      if (cbResult) {
        if (freshJob.entersApproval) {
          const hasApproval = store.hasApprovalForJob?.(job.id, histRec?.irisCaseId, freshJob.workspace);
          const readyElapsed = Date.now() - Date.parse(histRec.updatedAt || Date.now());
          if (hasApproval || readyElapsed > 4000) return cbResult;
        } else {
          return cbResult;
        }
      }

      if (Date.now() - startedMs > budgetMs) {
        if (!statusUrl) {
          return { found: false, noOutput: true, caseId: freshJob.irisCaseId, fromCallback: true };
        }
        throw {
          message: `Melebihi batas tunggu ${cfg.timeoutMin} menit`,
          hint: 'Workflow mungkin masih memproses LLM di GPU. Gunakan Periksa Lagi / Retry.',
        };
      }

      if (statusUrl) {
        try {
          const stRes = await fetchWithTimeout(statusUrl, { method: 'GET' }, 15000, signal);
          if (stRes.ok) {
            const stText = (await stRes.text()).trim().replace(/^"|"$/g, '').toLowerCase();
            if (stText === 'form-waiting' || stText === 'success') {
              const htmlRes = await fetchWithTimeout(freshJob.waitingUrl, { method: 'GET' }, 20000, signal);
              const html = await htmlRes.text();
              const parsed = extract?.parse ? extract.parse(html) : { found: false };
              if (parsed.found) {
                if (cfg.autoResume && !autoResumed) {
                  autoResumed = true;
                  fetchWithTimeout(freshJob.waitingUrl, { method: 'POST' }, 15000, null).catch(() => {});
                }
                return parsed;
              }
              if (stText === 'success') {
                const finalCb = buildResultFromHistory(store.getHistoryById(job.id), freshJob);
                if (finalCb) return finalCb;
                return { found: false, noOutput: true, caseId: freshJob.irisCaseId };
              }
            } else if (['error', 'crashed', 'canceled', 'null'].includes(stText)) {
              throw {
                message: `Workflow ${stText} di n8n`,
                hint: `Periksa eksekusi #${freshJob.execId || '?'} di dashboard n8n.`,
              };
            }
          }
        } catch (err) {
          if (err?.name === 'AbortError' || String(err?.message || '').startsWith('Workflow ')) throw err;
        }
      }

      await waitForSignal(job.id, intervalMs, signal);
      intervalMs = Math.min(Math.round(intervalMs * 1.15), 4000);
    }
  }

  async function executeJob(job, { resumeExisting = false } = {}) {
    const ws = normQueueWs(job.workspace);
    const ctrl = new AbortController();
    activeRunners.set(job.id, { abort: ctrl, workspace: ws });

    try {
      const eff = store.getWorkspaceSettings();
      const cfg = resolveRoutingConfig(job, eff);
      const values = { ...(job.payload?.values || {}) };

      if (!resumeExisting) {
        let ticket = String(values['field-0'] || '').trim();
        const tenant = String(values['field-1'] || '').trim();
        if (!ticket && cfg.autoNumber && job.mode !== 'repeating' && tenant) {
          const reserved = await store.reserveNext({
            workspace: ws,
            tenant,
            reserveTicket: true,
            reserveCaseId: false,
          });
          if (reserved?.ticketNumber) {
            ticket = reserved.ticketNumber;
            values['field-0'] = ticket;
          }
        }

        const manualCid = String(values['field-2'] || '').trim() || null;
        const rawAlertText = String(values['field-3'] || '');
        const startedAt = new Date().toISOString();
        const alertCount = Number(job.payload?.alertCount) > 0 ? Number(job.payload.alertCount) : 1;

        await store.createHistory({
          id: job.id,
          workspace: ws,
          mode: job.mode,
          repeatOptions: cfg.runOptions,
          tenant: tenant || null,
          ticketNumber: ticket || null,
          irisCaseId: manualCid,
          status: 'running',
          startedAt,
          alertCount,
          rawLog: rawAlertText || null,
          createdByUserId: job.createdByUserId || null,
          createdByName: job.createdByName || null,
        });

        await store.updateQueueJob(job.id, {
          status: 'running',
          historyId: job.id,
          tenant: tenant || null,
          ticketNumber: ticket || null,
          irisCaseId: manualCid,
          startedAt,
          errorInfo: null,
          payload: { ...(job.payload || {}), values },
        });
        emitUpdate();

        const formUrl = joinUrl(cfg.baseUrl, '/form/' + encodeURIComponent(cfg.formPath));
        const fd = new FormData();
        fd.append('field-0', values['field-0'] ?? '');
        fd.append('field-1', values['field-1'] ?? '');
        fd.append('field-2', cfg.runOptions.caseIdMode === 'auto_iris' && !values['field-2'] ? '' : (values['field-2'] ?? ''));
        fd.append('field-3', rawAlertText);

        if (cfg.useAlphaUnified) {
          fd.append('field-4', job.mode === 'repeating' ? 'repeating' : 'reporting');
          fd.append('field-5', JSON.stringify(cfg.runOptions));
          fd.append('field-6', JSON.stringify({
            jobId: job.id,
            workspace: ws,
            templateProfile: cfg.templateProfile,
            gpuProfile: cfg.gpuProfile,
            callbackUrl: cfg.callbackUrl,
            createdBy: job.createdByName || null,
            createdByUserId: job.createdByUserId || null,
          }));
        }

        const res = await fetchWithTimeout(formUrl, { method: 'POST', body: fd }, 180000, ctrl.signal);
        const text = await res.text();
        if (!res.ok) {
          throw {
            message: `n8n membalas HTTP ${res.status}`,
            hint: `Cek Base URL (${cfg.baseUrl}) dan form path (${cfg.formPath}) di Pengaturan.`,
            detail: (extract?.stripTags ? extract.stripTags(text) : text).slice(0, 800),
          };
        }

        const json = safeJson(text);
        const updatedJob = store.getQueueJobById(job.id);
        if (!updatedJob || updatedJob.status === 'cancelled') return;

        if (json && json.formWaitingUrl) {
          const waitingUrl = extract?.resolveResultUrl
            ? extract.resolveResultUrl(json.formWaitingUrl, cfg.baseUrl, cfg.rewriteHost)
            : String(json.formWaitingUrl);
          const execId = extract?.execIdFromWaitingUrl ? extract.execIdFromWaitingUrl(waitingUrl) : null;
          await store.updateQueueJob(job.id, { waitingUrl, execId });
          await store.updateHistory(job.id, { workspace: ws, status: 'running', waitingUrl, execId }).catch(() => {});
          emitUpdate();
          const parsed = await waitForCompletion(store.getQueueJobById(job.id), cfg, ctrl.signal);
          await finalizeJobSuccess(store.getQueueJobById(job.id), parsed);
          return;
        }

        const parsed = extract?.parse ? extract.parse(text) : { found: false };
        if (parsed.found) {
          await finalizeJobSuccess(updatedJob, parsed);
          return;
        }
        if (cfg.useAlphaUnified && json && (json.status === 200 || json.status === '200')) {
          const cbParsed = await waitForCompletion(updatedJob, cfg, ctrl.signal);
          await finalizeJobSuccess(updatedJob, cbParsed);
          return;
        }
        if (extract?.looksLikeError && extract.looksLikeError(text)) {
          throw {
            message: 'Workflow gagal di n8n',
            hint: 'Periksa log eksekusi pada workflow n8n.',
            detail: (parsed.pageText || text).slice(0, 800),
          };
        }
        throw {
          message: 'Respons n8n tidak dikenali',
          hint: `Pastikan workflow ${cfg.formPath} aktif di n8n (${cfg.baseUrl}).`,
          detail: (parsed.pageText || text).slice(0, 800),
        };
      } else {
        const freshJob = store.getQueueJobById(job.id);
        if (!freshJob) return;
        const parsed = await waitForCompletion(freshJob, cfg, ctrl.signal);
        await finalizeJobSuccess(store.getQueueJobById(job.id) || freshJob, parsed);
      }
    } catch (err) {
      await finalizeJobFailure(job, err);
    } finally {
      activeRunners.delete(job.id);
      schedulePump();
    }
  }

  async function pump() {
    if (closed) return;
    if (store.ready) await store.ready;
    const allJobs = store.getRawQueueJobs ? store.getRawQueueJobs() : [];

    // Recovery untuk job yang statusnya sudah 'running' saat container restart (skip job Mecoptera)
    for (const j of allJobs) {
      if (isMecopteraJob(j)) continue;
      if (j.status === 'running' && !activeRunners.has(j.id)) {
        if (j.waitingUrl || j.historyId) {
          executeJob(j, { resumeExisting: true });
        } else {
          // Belum sempat mendapat waitingUrl sebelum crash -> kembalikan ke antrean
          await store.updateQueueJob(j.id, { status: 'queued' });
        }
      }
    }

    for (const ws of ['asoc', 'soc', 'poc']) {
      const runningInWs = [];
      for (const r of activeRunners.values()) {
        if (r.workspace === ws) runningInWs.push(r);
      }
      const queuedInWs = allJobs
        .filter((j) => !isMecopteraJob(j) && j.workspace === ws && j.status === 'queued' && !activeRunners.has(j.id))
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

      for (const nextJob of queuedInWs) {
        const anyRunningSequential = allJobs.some((j) => !isMecopteraJob(j) && j.workspace === ws && j.status === 'running' && j.submitMode !== 'parallel');
        const maxConcurrency = (nextJob.submitMode === 'parallel' && !anyRunningSequential) ? 3 : 1;
        if (runningInWs.length >= maxConcurrency) break;
        runningInWs.push({ workspace: ws });
        executeJob(nextJob, { resumeExisting: false });
      }
    }
  }

  function cancelJob(id) {
    const runner = activeRunners.get(String(id));
    if (runner) {
      try { runner.abort.abort(); } catch {}
    }
    notifyJobWaiters(id);
  }

  function cancelWorkspace(ws = 'all') {
    const target = String(ws || 'all').toLowerCase();
    let count = 0;
    for (const [id, runner] of activeRunners.entries()) {
      if (target === 'all' || runner.workspace === target) {
        try { runner.abort.abort(); } catch {}
        notifyJobWaiters(id);
        count++;
      }
    }
    return count;
  }

  function close() {
    closed = true;
    for (const [id, runner] of activeRunners.entries()) {
      try { runner.abort.abort(); } catch {}
      notifyJobWaiters(id);
    }
    activeRunners.clear();
  }

  return {
    kick: schedulePump,
    pump,
    onJobCallback: notifyJobWaiters,
    cancelJob,
    cancelWorkspace,
    activeCount: (ws) => {
      if (!ws || ws === 'all') return activeRunners.size;
      let n = 0;
      for (const r of activeRunners.values()) if (r.workspace === ws) n++;
      return n;
    },
    close,
  };
}

module.exports = { createQueueWorker, isUsableHttpUrl };
