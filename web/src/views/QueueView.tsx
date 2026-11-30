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

export function QueueView() {
  const {
    activeWorkspace,
    workspaces,
    updateWorkspace,
    createCard,
    updateCard,
    removeCard,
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
  const [expandedResults, setExpandedResults] = useState<Set<string>>(() => new Set());

  const tkKey = w.settings.fields.find((f) => f.role === 'ticket')?.key || 'field-0';
  const tnKey = w.settings.fields.find((f) => f.role === 'tenant')?.key || 'field-1';
  const cidKey = w.settings.fields.find((f) => f.role === 'caseId')?.key || 'field-2';
  const alertKey = w.settings.fields.find((f) => f.role === 'alert')?.key || 'field-3';

  function getEffectiveOpts(card: QueueCard, ws: WorkspaceId) {
    const wsStore = workspaces[ws];
    if (ws === 'asoc' && card.mode === 'repeating') {
      const r = card.repeatOptions || wsStore.repeatOptions;
      return {
        caseIdMode: r.createIrisCase ? wsStore.settings.caseIdMode : 'manual',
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
      caseIdMode: wsStore.settings.caseIdMode,
      createIrisCase: ws === 'asoc' && wsStore.settings.caseIdMode === 'auto_iris',
      updateIrisSummary: true,
      requireApproval: true,
      sendEmailPdf: true,
      uploadGdoc: true,
      appendSheet: true,
      returnMarkdown: true,
    };
  }

  function needsManualCaseId(card: QueueCard, ws: WorkspaceId) {
    if (ws === 'soc') return { showInput: true, required: true };
    const opts = getEffectiveOpts(card, ws);
    if (opts.caseIdMode === 'auto_iris') return { showInput: false, required: false };
    return { showInput: true, required: card.mode === 'reporting' || opts.updateIrisSummary };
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

    const cidSpec = needsManualCaseId(card, ws);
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

    // Atomic server counter reservation
    if (card.mode === 'reporting' && serverOnline && ((tenant && (card.ticketAuto || !String(updatedValues[localTkKey] || '').trim())) || (ws === 'soc' && card.caseIdAuto))) {
      try {
        const resv = await apiFetch<any>('/api/counters/reserve', {
          method: 'POST',
          body: JSON.stringify({
            workspace: ws,
            tenant,
            reserveTicket: Boolean(tenant && (card.ticketAuto || !String(updatedValues[localTkKey] || '').trim())),
            reserveCaseId: Boolean(ws === 'soc' && card.caseIdAuto),
          }),
        });
        if (resv?.ticketNumber) updatedValues[localTkKey] = resv.ticketNumber;
        if (ws === 'soc' && resv?.irisCaseId) updatedValues[localCidKey] = resv.irisCaseId;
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

  const runningCount = w.cards.filter((c) => c.status === 'running').length;
  const doneCount = w.cards.filter((c) => c.status === 'done').length;

  return (
    <section id="view-queue" role="tabpanel" aria-labelledby="tab-queue">
      <VStack gap={4}>
        {/* Header & Primary Queue Toolbar */}
        <div className="dip-triage-toolbar">
          <HStack gap={3} vAlign="center" wrap="wrap">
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
            {runningCount > 0 ? <Badge variant="info" label={`${runningCount} berjalan`} /> : null}
            {doneCount > 0 ? <Badge variant="success" label={`${doneCount} selesai`} /> : null}
          </HStack>

          <HStack gap={2} wrap="wrap">
            <Button size="sm" variant="secondary" label="+ Tambah Alert" onClick={() => createCard()} />
            <Button
              size="sm"
              variant="primary"
              label={submitAllRunning ? 'Mengirim Semua…' : 'Kirim Semua'}
              isLoading={submitAllRunning}
              onClick={submitAll}
            />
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
            const cidSpec = needsManualCaseId(card, activeWorkspace);
            const caseHref = cidVal ? irisCaseLink(cidVal, w.settings.irisBaseUrl) : null;
            const isResultOpen = expandedResults.has(card.id) || card.status === 'done';

            return (
              <Card key={card.id} padding={4} className="diptera-card-item">
                <VStack gap={3}>
                  {/* Card Head */}
                  <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <Badge variant="neutral" label={`#${idx + 1}`} />
                      {activeWorkspace === 'asoc' ? (
                        <Badge variant={card.mode === 'repeating' ? 'purple' : 'cyan'} label={card.mode} />
                      ) : null}
                      {tenantName ? <Badge variant="teal" label={tenantName} /> : null}
                      {ticketVal ? <Badge variant="blue" label={`Tiket ${ticketVal}`} /> : null}
                      {cidVal ? (
                        caseHref ? (
                          <a href={caseHref} target="_blank" rel="noopener noreferrer" className="mono" style={{ fontWeight: 600, color: 'var(--dip-accent-text)' }}>
                            {formatCaseIdBadge(cidVal)}
                          </a>
                        ) : (
                          <Badge variant="info" label={formatCaseIdBadge(cidVal)} />
                        )
                      ) : null}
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
                        label={card.status === 'running' ? (card.nsStatus || 'Memproses…') : card.status.toUpperCase()}
                      />
                    </HStack>

                    <HStack gap={1.5}>
                      <Button
                        size="sm"
                        variant="ghost"
                        label={card.collapsed ? 'Buka Form' : 'Lipat'}
                        onClick={() => updateCard(activeWorkspace, card.id, (c) => ({ ...c, collapsed: !c.collapsed }))}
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

                  {card.collapsed ? (
                    <Text type="supporting" color="secondary">
                      {summarizeCardAlert(card, alertKey)}
                    </Text>
                  ) : (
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
                              <Text type="supporting">Otomatis dari IRIS (Mode Auto-IRIS)</Text>
                            </div>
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
                              <HStack hAlign="between" vAlign="center" style={{ marginBottom: 4 }}>
                                <Text type="supporting" color="secondary">{field.label}</Text>
                                <input
                                  type="file"
                                  accept=".json,.ndjson,.txt,.log"
                                  aria-label="Muat file JSON alert"
                                  onChange={async (e) => {
                                    const file = e.target.files?.[0];
                                    if (!file) return;
                                    const text = await file.text();
                                    updateFieldVal(card, field.key, field.role, text);
                                  }}
                                />
                              </HStack>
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
                              required={field.role === 'caseId' ? cidSpec.required : Boolean(field.required)}
                              onChange={(e) => updateFieldVal(card, field.key, field.role, e.target.value)}
                            />
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {/* Actions */}
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Button
                      size="sm"
                      variant="primary"
                      label={card.busy ? 'Mengirim ke n8n…' : 'Kirim ke n8n'}
                      isLoading={card.busy}
                      onClick={() => submitCard(card, activeWorkspace)}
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

                  {/* Error Banner */}
                  {card.status === 'error' && card.errorMsg ? (
                    <Banner status="error" title={card.errorMsg} description={card.errorHint || undefined}>
                      {card.errorDetail ? <pre className="dip-pre">{card.errorDetail}</pre> : null}
                    </Banner>
                  ) : null}

                  {/* Result Markdown */}
                  {card.status === 'done' && card.result && isResultOpen ? (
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
                          <HStack gap={1.5}>
                            {card.result.markdown ? <CopyButton text={card.result.markdown} label="Salin Markdown" /> : null}
                            <Button
                              size="sm"
                              variant="ghost"
                              label="Tutup Preview"
                              onClick={() => {
                                setExpandedResults((prev) => {
                                  const next = new Set(prev);
                                  next.delete(card.id);
                                  return next;
                                });
                              }}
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
              </Card>
            );
          })}
        </VStack>
      </VStack>
    </section>
  );
}
