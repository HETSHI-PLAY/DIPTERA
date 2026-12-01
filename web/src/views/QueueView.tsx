import { useCallback, useEffect, useRef, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Spinner } from '@astryxdesign/core/Spinner';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import {
  effectiveCallbackUrl,
  formatCaseIdBadge,
  irisCaseLink,
  joinUrl,
  REPEAT_PRESETS,
  safeJson,
  WORKSPACE_META,
} from '../lib/api';
import { getExtract, getNumbering } from '../lib/services';
import type { AsocMode, CardResult, QueueCard, RepeatOptions, WorkspaceId } from '../types/diptera';
import { CopyButton } from '../components/CopyButton';
import { MarkdownView } from '../components/MarkdownView';

function sleepSignal(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    const id = window.setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(id);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithTimeout(url: string, opts: RequestInit, timeoutMs: number, outerSignal?: AbortSignal) {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  const onOuter = () => ctrl.abort();
  if (outerSignal) {
    if (outerSignal.aborted) {
      window.clearTimeout(timer);
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    outerSignal.addEventListener('abort', onOuter, { once: true });
  }
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    window.clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onOuter);
  }
}

function summarizeCardAlert(card: QueueCard, alertKey: string): string {
  const raw = String(card.values[alertKey] || '').trim();
  if (!raw) return 'Belum ada alert';
  const parsed = safeJson<any>(raw);
  if (parsed && typeof parsed === 'object') {
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const desc = first?.rule?.description || first?.description || '';
    const agent = first?.agent?.name || '';
    if (desc) return agent ? `${agent} — ${desc}` : desc;
  }
  return raw.slice(0, 72) + (raw.length > 72 ? '…' : '');
}

function fmtDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}d`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return s ? `${m}m ${s}d` : `${m}m`;
}

export function QueueView() {
  const {
    activeWorkspace,
    workspaces,
    updateWorkspace,
    createCard,
    updateCard,
    removeCard,
    clearWorkspaceCards,
    recomputeTicketsFor,
    serverOnline,
    currentUser,
    apiFetch,
    fetchSharedState,
    toast,
  } = useApp();

  const w = workspaces[activeWorkspace];
  const meta = WORKSPACE_META[activeWorkspace];
  const abortMapRef = useRef<Map<string, AbortController>>(new Map());
  const recheckedOnBootRef = useRef(false);
  const [submitAllRunning, setSubmitAllRunning] = useState(false);
  const [expandedFormsWhenDone, setExpandedFormsWhenDone] = useState<Set<string>>(() => new Set());

  const tkKey = w.settings.fields.find((f) => f.role === 'ticket')?.key || 'field-0';
  const tnKey = w.settings.fields.find((f) => f.role === 'tenant')?.key || 'field-1';
  const cidKey = w.settings.fields.find((f) => f.role === 'caseId')?.key || 'field-2';
  const alertKey = w.settings.fields.find((f) => f.role === 'alert')?.key || 'field-3';

  function getEffectiveOpts(card: QueueCard, ws: WorkspaceId) {
    const wsStore = workspaces[ws];
    if (ws === 'asoc' && card.mode === 'repeating') {
      const r = card.repeatOptions || wsStore.repeatOptions;
      return {
        caseIdMode: r.createIrisCase ? (card.forceManualCaseId ? 'manual' : wsStore.settings.caseIdMode) : 'manual',
        createIrisCase: Boolean(r.createIrisCase),
        updateIrisSummary: Boolean(r.updateIrisSummary),
        requireApproval: Boolean(r.requireApproval),
        sendEmailPdf: Boolean(r.sendEmailPdf),
        uploadGdoc: Boolean(r.uploadGdoc),
        appendSheet: Boolean(r.appendSheet),
        returnMarkdown: Boolean(r.returnMarkdown),
      };
    }
    return {
      caseIdMode: card.forceManualCaseId ? 'manual' : wsStore.settings.caseIdMode,
      createIrisCase: ws === 'asoc',
      updateIrisSummary: true,
      requireApproval: true,
      sendEmailPdf: true,
      uploadGdoc: true,
      appendSheet: true,
      returnMarkdown: true,
    };
  }

  function caseIdControlSpec(card: QueueCard, ws: WorkspaceId) {
    const wsStore = workspaces[ws];
    if (ws === 'soc') {
      return {
        showInput: true,
        required: true,
        canOverride: false,
        canReturnAuto: false,
        autoLabel: '',
        hint: 'Otomatis berurutan — bisa diubah manual.',
      };
    }
    const opts = getEffectiveOpts(card, ws);
    if (card.mode === 'repeating' && !opts.createIrisCase) {
      const needsExisting = opts.updateIrisSummary || opts.uploadGdoc || opts.appendSheet || opts.requireApproval;
      if (needsExisting) {
        return {
          showInput: true,
          required: true,
          canOverride: false,
          canReturnAuto: false,
          autoLabel: '',
          hint: 'Wajib isi Case ID IRIS existing untuk target repeating yang dipilih.',
        };
      }
      if (!card.forceManualCaseId) {
        return {
          showInput: false,
          required: false,
          canOverride: true,
          canReturnAuto: false,
          autoLabel: 'Tidak diperlukan (Markdown saja)',
          hint: 'Tidak membuat/mengubah case di IRIS.',
        };
      }
    }
    if (wsStore.settings.caseIdMode === 'auto_iris' && !card.forceManualCaseId) {
      const N = getNumbering();
      const lastCid = wsStore.counters?.lastIrisCaseId;
      const nextEst = lastCid && N?.nextValue ? N.nextValue(lastCid) : null;
      return {
        showInput: false,
        required: false,
        canOverride: true,
        canReturnAuto: false,
        autoLabel: nextEst ? `Otomatis dari IRIS (estimasi ${formatCaseIdBadge(nextEst)})` : 'Otomatis dari IRIS (Mode Auto-IRIS)',
        hint: '',
      };
    }
    return {
      showInput: true,
      required: true,
      canOverride: false,
      canReturnAuto: wsStore.settings.caseIdMode === 'auto_iris',
      autoLabel: '',
      hint: 'Mode manual — nilai dikirim sebagai IRIS Case ID.',
    };
  }

  async function checkHistoryCallback(historyId: string, curIrisId: string | null, opts: any): Promise<CardResult | null> {
    if (!serverOnline || !historyId) return null;
    try {
      const data = await apiFetch<any>('/api/history/' + encodeURIComponent(historyId));
      const rec = data?.record;
      if (!rec) return null;
      if (rec.status === 'done' && (rec.markdown || rec.caseName)) {
        return {
          found: true,
          caseId: rec.irisCaseId || curIrisId,
          caseName: rec.caseName,
          severity: rec.severity,
          classification: rec.classification,
          markdown: rec.markdown,
          awaitingApproval: Boolean(opts.requireApproval),
          fromCallback: true,
        };
      }
    } catch {}
    return null;
  }

  async function pollForResult(card: QueueCard, signal: AbortSignal, opts: any, ws: WorkspaceId): Promise<CardResult> {
    const wsStore = workspaces[ws];
    const started = card.startedAt || Date.now();
    const budget = Math.max(1, Number(wsStore.settings.timeoutMin) || 30) * 60000;
    const X = getExtract();

    if (!card.waitingUrl) {
      let interval = 1500;
      for (;;) {
        if (signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        if (card.historyId) {
          const cb = await checkHistoryCallback(card.historyId, card.irisCaseId, opts);
          if (cb) return cb;
        }
        if (Date.now() - started > budget) {
          return { found: false, noOutput: true, caseId: card.irisCaseId };
        }
        await sleepSignal(interval, signal);
        interval = Math.min(Math.round(interval * 1.2), 5000);
      }
    }

    let statusUrl: string | null = null;
    try {
      const u = new URL(card.waitingUrl);
      u.pathname = u.pathname.replace(/\/+$/, '') + '/n8n-execution-status';
      statusUrl = u.toString();
    } catch {}

    let interval = 1200;
    for (;;) {
      if (signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (Date.now() - started > budget) {
        throw {
          message: `Melebihi batas tunggu ${wsStore.settings.timeoutMin} menit`,
          hint: 'Workflow mungkin masih memproses LLM atau menunggu approval. Klik "Periksa Hasil Lagi".',
        };
      }

      if (ws === 'asoc' && card.historyId) {
        const cb = await checkHistoryCallback(card.historyId, card.irisCaseId, opts);
        if (cb) return cb;
      }

      if (statusUrl) {
        try {
          const stRes = await fetchWithTimeout(statusUrl, { method: 'GET' }, 15000, signal);
          if (stRes.ok) {
            const stText = (await stRes.text()).trim().replace(/^"|"$/g, '').toLowerCase();
            if (stText) {
              updateCard(ws, card.id, (c) => ({ ...c, nsStatus: stText }));
            }
            if (stText === 'form-waiting' || stText === 'success') {
              const htmlRes = await fetchWithTimeout(card.waitingUrl, { method: 'GET' }, 20000, signal);
              const html = await htmlRes.text();
              const parsed = X?.parse ? X.parse(html) : { found: false };
              if (parsed.found) {
                if (wsStore.settings.autoResume && !card.resumed) {
                  updateCard(ws, card.id, (c) => ({ ...c, resumed: true }));
                  fetchWithTimeout(card.waitingUrl, { method: 'POST' }, 15000).catch(() => {});
                }
                return parsed;
              }
              if (stText === 'success') {
                if (ws === 'asoc' && card.historyId) {
                  const finalCb = await checkHistoryCallback(card.historyId, card.irisCaseId, opts);
                  if (finalCb) return finalCb;
                }
                return { found: false, noOutput: true, caseId: card.irisCaseId };
              }
            } else if (['error', 'crashed', 'canceled', 'null'].includes(stText)) {
              throw {
                message: `Workflow ${stText} di n8n`,
                hint: `Periksa node yang error pada eksekusi #${card.execId || '?'} di n8n.`,
              };
            }
          }
        } catch (e: any) {
          if (e?.name === 'AbortError' || String(e?.message || '').startsWith('Workflow ')) throw e;
        }
      }

      await sleepSignal(interval, signal);
      interval = Math.min(Math.round(interval * 1.2), 5000);
    }
  }

  const submitCard = useCallback(async (card: QueueCard, explicitWs?: WorkspaceId) => {
    const ws = explicitWs || card.workspace || activeWorkspace;
    const wsStore = workspaces[ws];
    if (card.busy) return;

    const cidSpec = caseIdControlSpec(card, ws);
    for (const f of wsStore.settings.fields) {
      const req = f.role === 'caseId' ? cidSpec.required : Boolean(f.required);
      if (req && !String(card.values[f.key] ?? '').trim()) {
        updateCard(ws, card.id, (c) => ({ ...c, collapsed: false }));
        toast({ type: 'error', title: `[${WORKSPACE_META[ws].code}] ${f.label} wajib diisi` });
        return;
      }
    }
    if (!wsStore.settings.baseUrl || !wsStore.settings.formPath) {
      toast({ type: 'error', title: `Base URL / Form path ${WORKSPACE_META[ws].code} belum diatur di Pengaturan.` });
      return;
    }

    const opts = getEffectiveOpts(card, ws);
    const localTnKey = wsStore.settings.fields.find((f) => f.role === 'tenant')?.key || 'field-1';
    const localTkKey = wsStore.settings.fields.find((f) => f.role === 'ticket')?.key || 'field-0';
    const localCidKey = wsStore.settings.fields.find((f) => f.role === 'caseId')?.key || 'field-2';
    const tenant = String(card.values[localTnKey] || '').trim();
    const updatedValues = { ...card.values };

    const shouldReserveCaseId = Boolean((ws === 'soc' || wsStore.settings.caseIdMode === 'manual') && card.caseIdAuto);

    // Atomic server counter reservation
    if (card.mode === 'reporting' && serverOnline && ((tenant && (card.ticketAuto || !String(updatedValues[localTkKey] || '').trim())) || shouldReserveCaseId)) {
      try {
        const resv = await apiFetch<any>('/api/counters/reserve', {
          method: 'POST',
          body: JSON.stringify({
            workspace: ws,
            tenant,
            reserveTicket: Boolean(tenant && (card.ticketAuto || !String(updatedValues[localTkKey] || '').trim())),
            reserveCaseId: shouldReserveCaseId,
          }),
        });
        if (resv?.ticketNumber) updatedValues[localTkKey] = resv.ticketNumber;
        if (shouldReserveCaseId && resv?.irisCaseId) updatedValues[localCidKey] = resv.irisCaseId;
      } catch {}
    }

    const ticketNumber = String(updatedValues[localTkKey] || '').trim();
    const manualCid = cidSpec.showInput ? String(updatedValues[localCidKey] || '').trim() : '';
    const historyId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    if (serverOnline) {
      try {
        await apiFetch('/api/history', {
          method: 'POST',
          body: JSON.stringify({
            id: historyId,
            workspace: ws,
            mode: card.mode,
            repeatOptions: ws === 'asoc' && card.mode === 'repeating' ? opts : null,
            tenant: tenant || null,
            ticketNumber: ticketNumber || null,
            irisCaseId: manualCid || null,
            status: 'running',
          }),
        });
      } catch {}
    }

    const startedAt = Date.now();
    const ctrl = new AbortController();
    abortMapRef.current.set(card.id, ctrl);

    const runningCard: QueueCard = {
      ...card,
      values: updatedValues,
      ticketAuto: false,
      caseIdAuto: false,
      historyId,
      irisCaseId: manualCid || null,
      busy: true,
      status: 'running',
      nsStatus: 'mengirim ke n8n',
      errorMsg: null,
      errorHint: null,
      errorDetail: null,
      result: null,
      waitingUrl: null,
      execId: null,
      resumed: false,
      startedAt,
      collapsed: wsStore.settings.autoCollapse ? true : card.collapsed,
    };

    updateCard(ws, card.id, () => runningCard);

    try {
      const X = getExtract();
      const formUrl = joinUrl(wsStore.settings.baseUrl, '/form/' + encodeURIComponent(wsStore.settings.formPath));
      const fd = new FormData();
      for (const field of wsStore.settings.fields) {
        if (ws === 'asoc' && field.role === 'caseId' && !cidSpec.showInput) {
          fd.append(field.key, '');
        } else {
          fd.append(field.key, updatedValues[field.key] ?? '');
        }
      }
      if (ws === 'asoc') {
        fd.append('field-4', card.mode);
        fd.append('field-5', JSON.stringify(opts));
        fd.append('field-6', JSON.stringify({
          jobId: historyId,
          workspace: 'asoc',
          callbackUrl: effectiveCallbackUrl('asoc'),
          createdBy: currentUser ? (currentUser.displayName || currentUser.username) : null,
          createdByUsername: currentUser?.username || null,
          createdByUserId: currentUser?.id || null,
        }));
      }

      const res = await fetchWithTimeout(formUrl, { method: 'POST', body: fd }, 180000, ctrl.signal);
      const text = await res.text();
      if (!res.ok) {
        throw {
          message: `n8n membalas HTTP ${res.status}`,
          hint: `Cek Base URL & Form path (${wsStore.settings.formPath}) di Pengaturan ${WORKSPACE_META[ws].code}.`,
          detail: (X?.stripTags ? X.stripTags(text) : text).slice(0, 800),
        };
      }

      const json = safeJson<any>(text);
      let parsed: CardResult;
      if (json?.formWaitingUrl && X) {
        const waitingUrl = X.resolveResultUrl(json.formWaitingUrl, wsStore.settings.baseUrl, wsStore.settings.rewriteHost);
        const execId = X.execIdFromWaitingUrl(waitingUrl);
        const withWaiting: QueueCard = { ...runningCard, waitingUrl, execId, nsStatus: 'workflow berjalan' };
        updateCard(ws, card.id, (c) => ({ ...c, waitingUrl, execId, nsStatus: 'workflow berjalan' }));
        parsed = await pollForResult(withWaiting, ctrl.signal, opts, ws);
      } else {
        const p = X?.parse ? X.parse(text) : { found: false };
        if (p.found) {
          parsed = p;
        } else if (ws === 'asoc' && json && (json.status === 200 || json.status === '200')) {
          parsed = await pollForResult(runningCard, ctrl.signal, opts, ws);
        } else if (X?.looksLikeError && X.looksLikeError(text)) {
          throw { message: 'Workflow gagal di n8n', hint: 'Periksa log eksekusi n8n.', detail: String(p.pageText || text).slice(0, 800) };
        } else {
          throw { message: 'Respons n8n tidak dikenali', hint: `Pastikan workflow ${WORKSPACE_META[ws].subtitle} aktif di n8n.`, detail: String(p.pageText || text).slice(0, 800) };
        }
      }

      const finalCid = parsed.caseId || manualCid || null;
      if (serverOnline && historyId && !parsed.fromCallback) {
        apiFetch('/api/history/' + encodeURIComponent(historyId), {
          method: 'PATCH',
          body: JSON.stringify({
            workspace: ws,
            status: 'done',
            irisCaseId: finalCid,
            caseName: parsed.caseName || null,
            severity: parsed.severity || null,
            classification: parsed.classification || null,
            markdown: parsed.markdown || null,
            execId: runningCard.execId || null,
          }),
        }).catch(() => {});
      }

      updateCard(ws, card.id, (c) => ({
        ...c,
        busy: false,
        status: 'done',
        result: parsed,
        irisCaseId: finalCid || c.irisCaseId,
        elapsedMs: Date.now() - startedAt,
      }));
      toast({ type: 'info', title: `[${WORKSPACE_META[ws].code}] Laporan selesai`, body: parsed.caseName || 'Siap ditinjau' });
      fetchSharedState(true);
    } catch (e: any) {
      const isAbort = e?.name === 'AbortError';
      const errorMsg = isAbort ? 'Dibatalkan' : (e?.message || 'Tidak bisa menghubungi n8n');
      const errorHint = isAbort ? 'Klik "Periksa Hasil Lagi" jika workflow di n8n masih berjalan.' : (e?.hint || 'Pastikan n8n berjalan.');
      if (serverOnline && historyId && !isAbort) {
        apiFetch('/api/history/' + encodeURIComponent(historyId), {
          method: 'PATCH',
          body: JSON.stringify({ workspace: ws, status: 'error', errorMsg }),
        }).catch(() => {});
      }
      updateCard(ws, card.id, (c) => ({
        ...c,
        busy: false,
        status: 'error',
        errorMsg,
        errorHint,
        errorDetail: e?.detail || null,
        elapsedMs: Date.now() - startedAt,
      }));
      toast({ type: 'error', title: `[${WORKSPACE_META[ws].code}] Gagal: ${errorMsg}` });
    } finally {
      abortMapRef.current.delete(card.id);
    }
  }, [activeWorkspace, apiFetch, currentUser, fetchSharedState, serverOnline, toast, updateCard, workspaces]);

  const recheckCard = useCallback(async (card: QueueCard, ws: WorkspaceId) => {
    if (card.busy || (!card.waitingUrl && !card.historyId)) return;
    const ctrl = new AbortController();
    abortMapRef.current.set(card.id, ctrl);
    updateCard(ws, card.id, (c) => ({ ...c, busy: true, status: 'running', errorMsg: null, errorHint: null }));
    try {
      const opts = getEffectiveOpts(card, ws);
      const parsed = await pollForResult(card, ctrl.signal, opts, ws);
      updateCard(ws, card.id, (c) => ({
        ...c,
        busy: false,
        status: 'done',
        result: parsed,
        irisCaseId: parsed.caseId || c.irisCaseId,
      }));
      fetchSharedState(true);
    } catch (e: any) {
      updateCard(ws, card.id, (c) => ({
        ...c,
        busy: false,
        status: 'error',
        errorMsg: e?.message || 'Gagal memeriksa hasil',
      }));
    } finally {
      abortMapRef.current.delete(card.id);
    }
  }, [fetchSharedState, updateCard]);

  // Resume polling for any running cards loaded from localStorage once
  useEffect(() => {
    if (recheckedOnBootRef.current) return;
    recheckedOnBootRef.current = true;
    for (const ws of ['asoc', 'soc'] as const) {
      for (const c of workspaces[ws].cards) {
        if (c.status === 'running' && (c.waitingUrl || c.historyId)) {
          recheckCard(c, ws);
        }
      }
    }
  }, [recheckCard, workspaces]);

  async function submitAll() {
    if (submitAllRunning) return;
    const targets = w.cards.filter((c) => c.status === 'idle' || c.status === 'error');
    if (!targets.length) return;
    setSubmitAllRunning(true);
    try {
      if (w.settings.submitMode === 'parallel') {
        await Promise.all(targets.map((c) => submitCard(c, activeWorkspace)));
      } else {
        for (const c of targets) {
          await submitCard(c, activeWorkspace);
        }
      }
    } finally {
      setSubmitAllRunning(false);
    }
  }

  function cancelAll() {
    for (const ctrl of abortMapRef.current.values()) ctrl.abort();
    setSubmitAllRunning(false);
  }

  function setMode(mode: AsocMode) {
    if (activeWorkspace !== 'asoc') return;
    updateWorkspace('asoc', (prev) => {
      const nextCards = prev.cards.map((c) => (c.status === 'idle' ? { ...c, mode } : c));
      return { ...prev, activeMode: mode, cards: recomputeTicketsFor('asoc', nextCards, prev.counters) };
    });
  }

  function updateGlobalRepeat(patch: Partial<RepeatOptions>) {
    updateWorkspace('asoc', (prev) => {
      const nextOpts = { ...prev.repeatOptions, ...patch };
      const nextCards = prev.cards.map((c) => (c.status === 'idle' && c.mode === 'repeating' ? { ...c, repeatOptions: { ...nextOpts } } : c));
      return { ...prev, repeatOptions: nextOpts, cards: nextCards };
    });
  }

  function updateFieldVal(card: QueueCard, fieldKey: string, role: string, val: string) {
    updateWorkspace(activeWorkspace, (prev) => {
      const nextCards = prev.cards.map((c) => {
        if (c.id !== card.id) return c;
        const next: QueueCard = {
          ...c,
          values: { ...c.values, [fieldKey]: val },
        };
        if (role === 'ticket') next.ticketAuto = !val.trim();
        if (role === 'tenant') next.ticketAuto = true;
        if (role === 'caseId') next.caseIdAuto = !val.trim();
        return next;
      });
      return {
        ...prev,
        cards: role === 'tenant' || role === 'ticket' || role === 'caseId'
          ? recomputeTicketsFor(activeWorkspace, nextCards, prev.counters)
          : nextCards,
      };
    });
  }

  function toggleCardCollapse(cardId: string) {
    updateCard(activeWorkspace, cardId, (c) => ({ ...c, collapsed: !c.collapsed }));
  }

  function toggleFormWhenDone(cardId: string) {
    setExpandedFormsWhenDone((prev) => {
      const next = new Set(prev);
      if (next.has(cardId)) next.delete(cardId);
      else next.add(cardId);
      return next;
    });
  }

  function toggleAllCards() {
    const shouldCollapse = w.cards.some((c) => !c.collapsed);
    updateWorkspace(activeWorkspace, (prev) => ({
      ...prev,
      cards: prev.cards.map((c) => ({ ...c, collapsed: shouldCollapse })),
    }));
  }

  function clearDoneCards() {
    const done = w.cards.filter((c) => c.status === 'done').length;
    if (!done) return;
    const remaining = w.cards.filter((c) => c.status !== 'done');
    if (remaining.length === 0) {
      clearWorkspaceCards(activeWorkspace);
    } else {
      updateWorkspace(activeWorkspace, (prev) => ({
        ...prev,
        cards: recomputeTicketsFor(
          activeWorkspace,
          prev.cards.filter((c) => c.status !== 'done'),
          prev.counters,
        ),
      }));
    }
    toast({ type: 'info', title: `${done} kartu selesai dibersihkan` });
  }

  function duplicateCard(card: QueueCard) {
    createCard({
      mode: card.mode,
      values: {
        ...card.values,
        [tkKey]: '',
        ...(activeWorkspace === 'soc' ? { [cidKey]: '' } : {}),
      },
      ws: activeWorkspace,
    });
    toast({ type: 'info', title: 'Kartu diduplikasi ke antrean' });
  }

  const runningCount = w.cards.filter((c) => c.status === 'running').length;
  const doneCount = w.cards.filter((c) => c.status === 'done').length;
  const pendingCount = w.cards.filter((c) => c.status === 'idle').length;
  const errorCount = w.cards.filter((c) => c.status === 'error').length;
  const eligibleCount = pendingCount + errorCount;
  const anyExpanded = w.cards.some((c) => !c.collapsed);

  return (
    <section id="view-queue" role="tabpanel" aria-labelledby="tab-queue">
      <VStack gap={4}>
        {/* Queue Status KPI Strip */}
        <div className="dip-grid-kpi" id="stats" aria-label="Ringkasan status antrian">
          <Card padding={3}>
            <VStack gap={0.5}>
              <Text type="supporting" color="secondary">Selesai</Text>
              <Text className="dip-kpi-val">{String(doneCount)}</Text>
            </VStack>
          </Card>
          <Card padding={3}>
            <VStack gap={0.5}>
              <Text type="supporting" color="secondary">Proses</Text>
              <Text className="dip-kpi-val" color="accent">{String(runningCount)}</Text>
            </VStack>
          </Card>
          <Card padding={3}>
            <VStack gap={0.5}>
              <Text type="supporting" color="secondary">Antre</Text>
              <Text className="dip-kpi-val">{String(pendingCount)}</Text>
            </VStack>
          </Card>
          <Card padding={3}>
            <VStack gap={0.5}>
              <Text type="supporting" color="secondary">Gagal</Text>
              <Text className="dip-kpi-val" color={errorCount > 0 ? 'primary' : 'secondary'}>{String(errorCount)}</Text>
            </VStack>
          </Card>
        </div>

        {/* Header & Primary Queue Toolbar */}
        <div className="dip-triage-toolbar">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Heading level={2}>{activeWorkspace === 'asoc' ? (w.activeMode === 'repeating' ? 'Repeating' : 'Reporting') : 'Charlie Reporter'}</Heading>
            {activeWorkspace === 'asoc' ? (
              <SegmentedControl
                label="Mode ASOC"
                size="sm"
                value={w.activeMode}
                onChange={(v) => setMode(v === 'repeating' ? 'repeating' : 'reporting')}
              >
                <SegmentedControlItem value="reporting" label="Reporting" />
                <SegmentedControlItem value="repeating" label="Repeating" />
              </SegmentedControl>
            ) : null}
            <Badge variant="neutral" label={`${w.cards.length} kartu`} />
            <Badge variant="neutral" label={`${pendingCount} antre`} />
            {runningCount > 0 ? <Badge variant="info" label={`${runningCount} proses`} /> : null}
            {doneCount > 0 ? <Badge variant="success" label={`${doneCount} selesai`} /> : null}
            {errorCount > 0 ? <Badge variant="error" label={`${errorCount} gagal`} /> : null}
          </HStack>

          <HStack gap={2} wrap="wrap">
            <Button size="sm" variant="secondary" label="+ Tambah Alert" onClick={() => createCard()} />
            <Button
              size="sm"
              variant="primary"
              label={
                submitAllRunning
                  ? 'Mengirim Semua…'
                  : (activeWorkspace === 'asoc' && w.activeMode === 'repeating'
                    ? `Jalankan Repeat (${eligibleCount})`
                    : `Kirim Semua (${eligibleCount})`)
              }
              isLoading={submitAllRunning}
              isDisabled={submitAllRunning || runningCount > 0 || eligibleCount === 0}
              onClick={submitAll}
            />
            <Button
              id="btn-toggle-all"
              size="sm"
              variant="ghost"
              label={anyExpanded ? 'Tutup semua' : 'Buka semua'}
              onClick={toggleAllCards}
            />
            {doneCount > 0 ? (
              <Button
                id="btn-clear-done"
                size="sm"
                variant="ghost"
                label={`Hapus selesai (${doneCount})`}
                onClick={clearDoneCards}
              />
            ) : null}
            {runningCount > 0 ? (
              <Button size="sm" variant="destructive" label="Batalkan Berjalan" onClick={cancelAll} />
            ) : null}
          </HStack>
        </div>

        {/* ASOC Repeating Options */}
        {activeWorkspace === 'asoc' && w.activeMode === 'repeating' ? (
          <Card padding={4}>
            <VStack gap={3}>
              <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                <Text weight="semibold">Opsi Mode Repeating (ASOC)</Text>
                <HStack gap={1.5} wrap="wrap">
                  <Button size="sm" variant="ghost" label="Preset: Markdown Saja" onClick={() => updateGlobalRepeat(REPEAT_PRESETS.md_only)} />
                  <Button size="sm" variant="ghost" label="Preset: GDoc + Sheet" onClick={() => updateGlobalRepeat(REPEAT_PRESETS.gdoc_sheet)} />
                  <Button size="sm" variant="ghost" label="Preset: Update IRIS Lengkap" onClick={() => updateGlobalRepeat(REPEAT_PRESETS.update_iris)} />
                </HStack>
              </HStack>
              <HStack gap={4} wrap="wrap">
                <CheckboxInput label="Buat Case IRIS Baru" value={w.repeatOptions.createIrisCase} onChange={(v) => updateGlobalRepeat({ createIrisCase: v })} />
                <CheckboxInput label="Update Summary IRIS" value={w.repeatOptions.updateIrisSummary} onChange={(v) => updateGlobalRepeat({ updateIrisSummary: v })} />
                <CheckboxInput label="Minta Approval" value={w.repeatOptions.requireApproval} onChange={(v) => updateGlobalRepeat({ requireApproval: v })} />
                <CheckboxInput label="Kirim Email PDF" value={w.repeatOptions.sendEmailPdf} onChange={(v) => updateGlobalRepeat({ sendEmailPdf: v })} />
                <CheckboxInput label="Upload Google Doc" value={w.repeatOptions.uploadGdoc} onChange={(v) => updateGlobalRepeat({ uploadGdoc: v })} />
                <CheckboxInput label="Append Sheet" value={w.repeatOptions.appendSheet} onChange={(v) => updateGlobalRepeat({ appendSheet: v })} />
                <CheckboxInput label="Kembalikan Markdown" value={w.repeatOptions.returnMarkdown} onChange={(v) => updateGlobalRepeat({ returnMarkdown: v })} />
              </HStack>
            </VStack>
          </Card>
        ) : null}

        {/* Cards List */}
        <VStack gap={3}>
          {w.cards.map((card, idx) => {
            const tenantName = card.values[tnKey] || '';
            const ticketVal = card.values[tkKey] || '';
            const cidVal = card.irisCaseId || card.values[cidKey] || '';
            const cidSpec = caseIdControlSpec(card, activeWorkspace);
            const caseHref = cidVal ? irisCaseLink(cidVal, w.settings.irisBaseUrl) : null;
            const isDoneWithResult = card.status === 'done' && Boolean(card.result);
            const showForm = !isDoneWithResult || expandedFormsWhenDone.has(card.id);
            const dur = fmtDuration(card.elapsedMs);
            const summaryText = card.result?.caseName || summarizeCardAlert(card, alertKey);

            return (
              <Card key={card.id} padding={4} className="diptera-card-item">
                <VStack gap={card.collapsed ? 0 : 3}>
                  {/* Collapsible Card Head */}
                  <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                    <button
                      type="button"
                      className="dip-card-head-toggle"
                      aria-expanded={!card.collapsed}
                      onClick={() => toggleCardCollapse(card.id)}
                    >
                      <svg
                        className={`dip-chev${card.collapsed ? ' is-collapsed' : ''}`}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                      <Badge variant="neutral" label={`#${idx + 1}`} />
                      {activeWorkspace === 'asoc' ? (
                        <Badge variant={card.mode === 'repeating' ? 'purple' : 'cyan'} label={card.mode} />
                      ) : null}
                      {tenantName ? <Badge variant="teal" label={tenantName} /> : null}
                      {ticketVal ? <Badge variant="blue" label={`Tiket ${ticketVal}`} /> : null}
                      <span className="dip-card-summary" title={summaryText}>{summaryText}</span>
                    </button>

                    <HStack gap={1.5} vAlign="center" wrap="wrap">
                      {cidVal ? (
                        caseHref ? (
                          <a href={caseHref} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontWeight: 600, color: 'var(--dip-accent-text)' }}>
                            {formatCaseIdBadge(cidVal)}
                          </a>
                        ) : (
                          <Badge variant="info" label={formatCaseIdBadge(cidVal)} />
                        )
                      ) : null}
                      {card.result?.severity ? <Badge variant="warning" label={card.result.severity} /> : null}
                      <Badge
                        variant={
                          card.status === 'done'
                            ? 'success'
                            : card.status === 'error'
                              ? 'error'
                              : card.status === 'running'
                                ? 'warning'
                                : 'neutral'
                        }
                        label={
                          card.status === 'running'
                            ? (card.nsStatus || 'Memproses…')
                            : (card.status === 'done' && dur ? `SELESAI · ${dur}` : card.status.toUpperCase())
                        }
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        label={card.collapsed ? 'Buka' : 'Tutup'}
                        aria-expanded={!card.collapsed}
                        onClick={() => toggleCardCollapse(card.id)}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        label="Hapus"
                        isDisabled={card.busy}
                        onClick={() => removeCard(activeWorkspace, card.id)}
                      />
                    </HStack>
                  </HStack>

                  {/* Collapsible Card Body (Form + Actions + Error + Result Markdown) */}
                  {!card.collapsed ? (
                    <VStack gap={3}>
                      {showForm ? (
                        <>
                          <div
                            className="dip-grid-2"
                            onKeyDown={(e) => {
                              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                e.preventDefault();
                                submitCard(card, activeWorkspace);
                              }
                            }}
                          >
                            {w.settings.fields.map((field) => {
                              if (field.role === 'caseId' && !cidSpec.showInput) {
                                return (
                                  <div key={field.key}>
                                    <Text type="supporting" color="secondary">{field.label}</Text>
                                    <div className="dip-auto-case-box">
                                      <Text type="supporting" className="mono">{cidSpec.autoLabel}</Text>
                                      {cidSpec.canOverride ? (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          label="Isi manual"
                                          onClick={() => {
                                            updateWorkspace(activeWorkspace, (prev) => {
                                              const N = getNumbering();
                                              const lastCid = prev.counters?.lastIrisCaseId || null;
                                              const nextCards = prev.cards.map((c) => {
                                                if (c.id !== card.id) return c;
                                                const curVal = String(c.values[field.key] || '').trim();
                                                const nextVal = !curVal && lastCid && N?.nextValue ? (N.nextValue(lastCid) || '') : curVal;
                                                return {
                                                  ...c,
                                                  forceManualCaseId: true,
                                                  caseIdAuto: !curVal,
                                                  values: { ...c.values, [field.key]: nextVal },
                                                };
                                              });
                                              return {
                                                ...prev,
                                                cards: recomputeTicketsFor(activeWorkspace, nextCards, prev.counters),
                                              };
                                            });
                                          }}
                                        />
                                      ) : null}
                                    </div>
                                    {cidSpec.hint ? <Text type="supporting" color="secondary">{cidSpec.hint}</Text> : null}
                                  </div>
                                );
                              }
                              if (field.role === 'caseId') {
                                return (
                                  <label key={field.key}>
                                    <HStack hAlign="between" vAlign="center" style={{ marginBottom: 4 }}>
                                      <Text type="supporting" color="secondary">{field.label}</Text>
                                      {cidSpec.canReturnAuto ? (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          label="Kembali otomatis"
                                          onClick={() => {
                                            updateWorkspace(activeWorkspace, (prev) => {
                                              const nextCards = prev.cards.map((c) => {
                                                if (c.id !== card.id) return c;
                                                return {
                                                  ...c,
                                                  forceManualCaseId: false,
                                                  caseIdAuto: false,
                                                  values: { ...c.values, [field.key]: '' },
                                                };
                                              });
                                              return {
                                                ...prev,
                                                cards: recomputeTicketsFor(activeWorkspace, nextCards, prev.counters),
                                              };
                                            });
                                          }}
                                        />
                                      ) : null}
                                    </HStack>
                                    <input
                                      type="text"
                                      className="dip-native-input mono"
                                      value={card.values[field.key] || ''}
                                      placeholder={field.placeholder}
                                      required={cidSpec.required}
                                      onChange={(e) => updateFieldVal(card, field.key, field.role, e.target.value)}
                                    />
                                    {cidSpec.hint ? <Text type="supporting" color="secondary">{cidSpec.hint}</Text> : null}
                                  </label>
                                );
                              }
                              if (field.type === 'select') {
                                return (
                                  <label key={field.key}>
                                    <Text type="supporting" color="secondary">{field.label}</Text>
                                    <select
                                      className="dip-native-select"
                                      style={{ width: '100%' }}
                                      value={card.values[field.key] || ''}
                                      onChange={(e) => updateFieldVal(card, field.key, field.role, e.target.value)}
                                    >
                                      <option value="">— Pilih tenant —</option>
                                      {(field.options || []).map((opt) => (
                                        <option key={opt} value={opt}>{opt}</option>
                                      ))}
                                    </select>
                                  </label>
                                );
                              }
                              if (field.type === 'textarea') {
                                return (
                                  <label key={field.key} style={{ gridColumn: '1 / -1' }}>
                                    <Text type="supporting" color="secondary">{field.label}</Text>
                                    <textarea
                                      className="dip-native-textarea mono"
                                      rows={6}
                                      value={card.values[field.key] || ''}
                                      placeholder={field.placeholder}
                                      required={Boolean(field.required)}
                                      onChange={(e) => updateFieldVal(card, field.key, field.role, e.target.value)}
                                    />
                                  </label>
                                );
                              }
                              return (
                                <label key={field.key}>
                                  <Text type="supporting" color="secondary">{field.label}</Text>
                                  <input
                                    type="text"
                                    className="dip-native-input mono"
                                    value={card.values[field.key] || ''}
                                    placeholder={field.placeholder}
                                    required={Boolean(field.required)}
                                    onChange={(e) => updateFieldVal(card, field.key, field.role, e.target.value)}
                                  />
                                </label>
                              );
                            })}
                          </div>

                          {/* Form Actions */}
                          <HStack gap={2} vAlign="center" wrap="wrap">
                            <Button
                              size="sm"
                              variant="primary"
                              label={card.busy
                                ? 'Mengirim ke n8n…'
                                : (card.status === 'error' ? 'Coba Lagi' : (card.mode === 'repeating' ? 'Jalankan Repeat' : 'Kirim ke n8n'))}
                              isLoading={card.busy}
                              onClick={() => submitCard(card, activeWorkspace)}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              label="Duplikat"
                              isDisabled={card.busy}
                              onClick={() => duplicateCard(card)}
                            />
                            {card.busy ? (
                              <Button
                                size="sm"
                                variant="destructive"
                                label="Batalkan"
                                onClick={() => abortMapRef.current.get(card.id)?.abort()}
                              />
                            ) : null}
                            {!card.busy && (card.waitingUrl || card.historyId) ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                label="Periksa Hasil Lagi"
                                onClick={() => recheckCard(card, activeWorkspace)}
                              />
                            ) : null}
                            {card.busy ? (
                              <HStack gap={1.5} vAlign="center">
                                <Spinner size="sm" />
                                <Text type="supporting" color="secondary">{card.nsStatus || 'Menunggu n8n…'}</Text>
                              </HStack>
                            ) : null}
                          </HStack>
                        </>
                      ) : null}

                      {/* Error Banner */}
                      {card.status === 'error' && card.errorMsg ? (
                        <Banner status="error" title={card.errorMsg} description={card.errorHint || undefined}>
                          {card.errorDetail ? <pre className="dip-pre">{card.errorDetail}</pre> : null}
                        </Banner>
                      ) : null}

                      {/* Result Markdown */}
                      {isDoneWithResult && card.result ? (
                        <Card padding={3} variant="muted">
                          <VStack gap={2}>
                            <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                              <VStack gap={0.5}>
                                <Text weight="semibold">{card.result.caseName || 'Laporan Siap'}</Text>
                                <HStack gap={1.5} wrap="wrap">
                                  {card.result.severity ? <Badge variant="warning" label={card.result.severity} /> : null}
                                  {card.result.classification ? <Badge variant="neutral" label={card.result.classification} /> : null}
                                  {card.result.awaitingApproval ? <Badge variant="info" label="Menunggu Approval" /> : null}
                                </HStack>
                              </VStack>
                              <HStack gap={1.5} wrap="wrap">
                                {card.result.markdown ? <CopyButton text={card.result.markdown} label="Salin Markdown" /> : null}
                                {card.result.caseName ? <CopyButton text={card.result.caseName} label="Salin Case Name" /> : null}
                                {activeWorkspace === 'asoc' ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    label="Ulangi (Repeat)"
                                    onClick={() => createCard({
                                      mode: 'repeating',
                                      values: {
                                        [tnKey]: tenantName,
                                        [tkKey]: ticketVal,
                                        [cidKey]: cidVal,
                                      },
                                      ws: activeWorkspace,
                                    })}
                                  />
                                ) : null}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  label={showForm ? 'Sembunyikan Form' : 'Lihat Form'}
                                  onClick={() => toggleFormWhenDone(card.id)}
                                />
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  label="Tutup Kartu"
                                  onClick={() => toggleCardCollapse(card.id)}
                                />
                              </HStack>
                            </HStack>
                            {card.result.markdown ? (
                              <MarkdownView markdown={card.result.markdown} />
                            ) : (
                              <Text type="supporting" color="secondary">Eksekusi selesai tanpa output Markdown.</Text>
                            )}
                          </VStack>
                        </Card>
                      ) : null}
                    </VStack>
                  ) : null}
                </VStack>
              </Card>
            );
          })}
        </VStack>
      </VStack>
    </section>
  );
}
