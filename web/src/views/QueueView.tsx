import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Eye,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelRun,
  dismissQueueRun,
  enqueueBatch,
  getCounters,
  getStudioOverview,
  listGPUs,
  listPresets,
  listQueue,
  pauseQueue,
  purgeQueue,
  reserveCounter,
  resumeQueue,
  retryRun,
  setQueueFailsafe,
  type CancelledRunDraft,
  type CounterSnapshot,
  type PipelineRunSummary,
} from '../lib/api';
import {
  createEmptyDraft,
  loadDrafts,
  saveDrafts,
  type IntakeDraftCard,
  type StageOverrideConfig,
} from '../lib/draftsDb';
import { extractIPsFromText } from '../lib/markdown';
import { formatIrisID, lookupTenantLastTicket, recomputeDraftAutoNumbers } from '../lib/numbering';
import { PurgeConfirmModal } from '../components/ui/PurgeConfirmModal';
import { EmptyState, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';

interface QueueViewProps {
  workspace: 'asoc' | 'soc';
  isAdmin: boolean;
  sandboxMode: boolean;
  onInspectRun: (runId: string) => void;
  onInspectIP: (ip: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const STEP_ORDER = [
  'intake_queued',
  'parse_alert',
  'enrich_intel',
  'classify_context',
  'iris_create',
  'ai_stage_1',
  'ai_stage_2',
  'ai_stage_3',
  'guardrail_markdown',
];

function stepProgressPct(run: PipelineRunSummary): number {
  if (['completed', 'waiting_approval', 'approved', 'rejected', 'expired', 'delivery_partial_failed'].includes(run.status)) {
    return 100;
  }
  const idx = STEP_ORDER.indexOf(run.currentStep);
  if (idx < 0) return run.status === 'running' ? 35 : 8;
  return Math.min(95, Math.round(((idx + 1) / STEP_ORDER.length) * 100));
}

function summarizeRawAlert(raw: string): { alertCount: number; ips: string[] } {
  const trimmed = raw.trim();
  if (!trimmed) return { alertCount: 0, ips: [] };
  const ips = extractIPsFromText(trimmed).slice(0, 4);
  try {
    const parsed = JSON.parse(trimmed) as { hits?: { hits?: unknown[] } } | unknown[];
    if (Array.isArray(parsed)) return { alertCount: parsed.length, ips };
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.hits?.hits)) {
      return { alertCount: parsed.hits.hits.length, ips };
    }
    return { alertCount: 1, ips };
  } catch {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().startsWith('{')).length;
    return { alertCount: Math.max(1, lines), ips };
  }
}

export function QueueView({ workspace, isAdmin, sandboxMode, onInspectRun, onInspectIP, onToast }: QueueViewProps) {
  const qc = useQueryClient();

  const [selectedGPU, setSelectedGPU] = useState('a30');
  const [batchMode, setBatchMode] = useState<'reporting' | 'repeating'>('reporting');
  const [dryRunOverride, setDryRunOverride] = useState(false);
  const [forceLiveAi, setForceLiveAi] = useState(false);
  const effectiveDryRun = sandboxMode || dryRunOverride;

  const [drafts, setDrafts] = useState<IntakeDraftCard[]>([]);
  const [draftsLoaded, setDraftsLoaded] = useState(false);
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [hideFinishedRuns, setHideFinishedRuns] = useState(true);
  const menuRef = useRef<HTMLDivElement>(null);

  const gpusQ = useQuery({ queryKey: ['gpus'], queryFn: listGPUs, refetchInterval: 10000 });
  const presetsQ = useQuery({ queryKey: ['presets'], queryFn: listPresets });
  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview });
  const countersQ = useQuery({
    queryKey: ['counters', workspace],
    queryFn: () => getCounters(workspace) as Promise<CounterSnapshot>,
    refetchInterval: 15000,
  });
  const queueQ = useQuery({ queryKey: ['queue', workspace], queryFn: () => listQueue(workspace), refetchInterval: 6000 });

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const tenants = useMemo(() => {
    const wp = studioQ.data?.workspaceProfiles.find((w) => w.workspace === workspace);
    if (wp) return wp.tenants ?? [];
    if (workspace === 'soc') return [];
    return [
      { key: 'petra', label: 'Petra', irisCustomerId: 4, gdocFolderId: '', rawFolderId: '' },
      { key: 'sgu', label: 'SGU', irisCustomerId: 5, gdocFolderId: '', rawFolderId: '' },
      { key: 'praditauniversity', label: 'Pradita', irisCustomerId: 2, gdocFolderId: '', rawFolderId: '' },
      { key: 'ikmicirebon', label: 'IKMI', irisCustomerId: 3, gdocFolderId: '', rawFolderId: '' },
      { key: 'wicida', label: 'Wicida', irisCustomerId: 6, gdocFolderId: '', rawFolderId: '' },
      { key: 'instikibali', label: 'InstikiBali', irisCustomerId: 7, gdocFolderId: '', rawFolderId: '' },
    ];
  }, [studioQ.data, workspace]);

  // Ensure selectedGPU matches an active GPU host cleanly
  const activeGPUs = useMemo(() => (gpusQ.data?.items ?? []).filter((g) => g.isActive !== false), [gpusQ.data]);
  useEffect(() => {
    if (activeGPUs.length > 0 && !activeGPUs.some((g) => g.id === selectedGPU)) {
      const def = activeGPUs.find((g) => g.isDefault) ?? activeGPUs[0];
      setSelectedGPU(def.id);
    }
  }, [activeGPUs, selectedGPU]);

  // Resolve the active GPU's configured default preset (QA #3 fix — no A30 leakage to GTX!)
  const activeGPUPreset = useMemo(() => {
    const all = presetsQ.data?.items ?? [];
    const matches = all.filter((p) => p.gpuHostId.toLowerCase() === selectedGPU.toLowerCase());
    return matches.find((p) => p.isDefault) ?? matches[0];
  }, [presetsQ.data, selectedGPU]);

  const resolvedStageModels = useMemo((): Record<'stage1' | 'stage2' | 'stage3', StageOverrideConfig> => {
    const fallback: Record<'stage1' | 'stage2' | 'stage3', StageOverrideConfig> = {
      stage1: { enabled: true, model: 'hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M', temperature: 0.15, numCtx: 8192, numPredict: 2048, jsonMode: false, stripThinkTags: true, think: false },
      stage2: { enabled: true, model: 'hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest', temperature: 0.2, numCtx: 16384, numPredict: 4096, jsonMode: true, stripThinkTags: true, think: true },
      stage3: { enabled: true, model: 'qwen3.5:9b', temperature: 0.1, numCtx: 16384, numPredict: 6144, jsonMode: true, stripThinkTags: true, think: false },
    };
    if (!activeGPUPreset?.stages) return fallback;
    const s = activeGPUPreset.stages;
    const pick = (k: 'stage1' | 'stage2' | 'stage3'): StageOverrideConfig => ({
      enabled: s[k]?.enabled ?? fallback[k].enabled,
      model: s[k]?.model ?? fallback[k].model,
      temperature: s[k]?.temperature ?? fallback[k].temperature,
      numCtx: s[k]?.numCtx ?? fallback[k].numCtx,
      numPredict: s[k]?.numPredict ?? fallback[k].numPredict,
      jsonMode: s[k]?.jsonMode ?? fallback[k].jsonMode,
      stripThinkTags: s[k]?.stripThinkTags ?? fallback[k].stripThinkTags,
      think: s[k]?.think ?? fallback[k].think,
    });
    return {
      stage1: pick('stage1'),
      stage2: pick('stage2'),
      stage3: pick('stage3'),
    };
  }, [activeGPUPreset]);

  useEffect(() => {
    void loadDrafts().then(({ drafts: stored, expiredCount }) => {
      if (stored.length > 0) {
        setDrafts(stored);
      } else {
        setDrafts([createEmptyDraft(workspace, '')]);
      }
      if (expiredCount > 0) {
        onToast('info', `${expiredCount} draft raw log kedaluwarsa (>24 jam) dibersihkan otomatis`);
      }
      setDraftsLoaded(true);
    });
  }, []);

  useEffect(() => {
    const onExternalDrafts = (ev: Event) => {
      const detail = (ev as CustomEvent<{ draftId?: string; mode?: 'reporting' | 'repeating' }>).detail;
      void loadDrafts().then(({ drafts: stored }) => {
        if (stored.length === 0) return;
        setDrafts(stored);
        if (detail?.mode && workspace === 'asoc') {
          setBatchMode(detail.mode);
        }
        if (detail?.draftId) {
          const nextCollapsed: Record<string, boolean> = {};
          for (const d of stored) {
            nextCollapsed[d.id] = d.id !== detail.draftId;
          }
          setCollapsedMap(nextCollapsed);
        }
        setDraftsLoaded(true);
      });
    };
    window.addEventListener('diptera:drafts-updated', onExternalDrafts);
    return () => window.removeEventListener('diptera:drafts-updated', onExternalDrafts);
  }, [workspace]);

  useEffect(() => {
    if (!draftsLoaded) return;
    setDrafts((prev) => recomputeDraftAutoNumbers(prev, countersQ.data, workspace, tenants));
  }, [draftsLoaded, countersQ.data, workspace, tenants]);

  useEffect(() => {
    if (draftsLoaded) {
      void saveDrafts(drafts);
    }
  }, [drafts, draftsLoaded]);

  useEffect(() => {
    if (workspace === 'soc') setBatchMode('reporting');
  }, [workspace]);

  const updateDraft = (id: string, patch: Partial<IntakeDraftCard>, recompute = false, skipCardId?: string) => {
    setDrafts((prev) => {
      const updated = prev.map((d) => (d.id === id ? { ...d, ...patch, savedAt: Date.now() } : d));
      return recompute ? recomputeDraftAutoNumbers(updated, countersQ.data, workspace, tenants, skipCardId) : updated;
    });
  };

  const duplicateDraft = (card: IntakeDraftCard) => {
    const clone: IntakeDraftCard = {
      ...card,
      id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      ticketNumber: '',
      ticketAuto: true,
      autoNumber: true,
      irisCaseId: '',
      caseIdAuto: false,
      forceManualCaseId: false,
      statusNote: undefined,
      statusType: 'idle',
      savedAt: Date.now(),
    };
    setDrafts((prev) => recomputeDraftAutoNumbers([...prev, clone], countersQ.data, workspace, tenants));
  };

  const switchGlobalMode = (nextMode: 'reporting' | 'repeating') => {
    setBatchMode(nextMode);
    setDrafts((prev) =>
      recomputeDraftAutoNumbers(
        prev.map((d) => ({
          ...d,
          mode: nextMode,
          ticketAuto: nextMode === 'reporting',
          savedAt: Date.now(),
        })),
        countersQ.data,
        workspace,
        tenants,
      ),
    );
  };

  const applyRepeatPreset = (id: string, preset: 'markdown_only' | 'reupload_gdoc_sheets' | 'update_iris_existing') => {
    const map: Record<string, IntakeDraftCard['repeatOptions']> = {
      markdown_only: {
        preset: 'markdown_only',
        createIrisCase: false,
        updateIrisSummary: false,
        requireApproval: false,
        sendEmailPdf: false,
        uploadGdoc: false,
        appendSheet: false,
      },
      reupload_gdoc_sheets: {
        preset: 'reupload_gdoc_sheets',
        createIrisCase: false,
        updateIrisSummary: false,
        requireApproval: false,
        sendEmailPdf: false,
        uploadGdoc: true,
        appendSheet: true,
      },
      update_iris_existing: {
        preset: 'update_iris_existing',
        createIrisCase: false,
        updateIrisSummary: true,
        requireApproval: true,
        sendEmailPdf: true,
        uploadGdoc: true,
        appendSheet: true,
      },
    };
    updateDraft(id, { repeatOptions: map[preset] });
  };

  const readyDraftsCount = drafts.filter((d) => d.rawAlert.trim().length > 0 && d.tenant.trim().length > 0).length;

  const enqueueMut = useMutation({
    mutationFn: async (cards: IntakeDraftCard[]) =>
      enqueueBatch({
        workspace,
        gpuProfile: selectedGPU,
        autoNumber: true,
        isDryRun: effectiveDryRun,
        jobs: cards.map((c) => ({
          id: c.id,
          workspace: c.workspace || workspace,
          mode: workspace === 'soc' ? 'reporting' : c.mode,
          gpuProfile: selectedGPU,
          tenant: c.tenant,
          ticketNumber: c.ticketNumber,
          irisCaseId: c.irisCaseId,
          rawAlert: c.rawAlert,
          autoNumber: c.autoNumber,
          isDryRun: effectiveDryRun,
          forceDuplicate: Boolean(c.forceDuplicate),
          repeatOptions: c.repeatOptions,
          stageModels: {
            ...resolvedStageModels,
            forceLiveAi: effectiveDryRun && forceLiveAi,
          },
        })),
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['counters'] });

      const outcomeById = new Map(res.items.map((it) => [it.clientId, it]));
      setDrafts((prev) => {
        const remaining: IntakeDraftCard[] = [];
        for (const card of prev) {
          const out = outcomeById.get(card.id);
          if (!out) {
            remaining.push(card);
            continue;
          }
          if (out.status === 'queued') continue;
          if (out.status === 'duplicate_warning') {
            remaining.push({
              ...card,
              statusType: 'duplicate_warning',
              statusNote: `Alert duplikat dari ${out.duplicateCreatedBy || 'analis lain'} (${out.duplicateRunId}). Centang "Paksa Kirim" bila perlu.`,
            });
          } else if (out.status === 'skipped') {
            remaining.push({ ...card, statusType: 'skipped', statusNote: out.reason || 'Draft kosong dilewati' });
          } else if (out.status === 'error') {
            remaining.push({ ...card, statusType: 'error', statusNote: out.error || 'Gagal enqueue' });
          } else {
            remaining.push(card);
          }
        }
        if (remaining.length === 0) {
          remaining.push(createEmptyDraft(workspace, ''));
        }
        return recomputeDraftAutoNumbers(remaining, countersQ.data, workspace, tenants);
      });

      onToast(
        res.failedCount > 0 || res.duplicateCount > 0 ? 'info' : 'success',
        `Terkirim ${res.enqueuedCount} · Dilewati ${res.skippedCount} · Duplikat ${res.duplicateCount} · Error ${res.failedCount}`,
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Batch enqueue gagal'),
  });

  const restoreCancelledDraftToForm = (d: CancelledRunDraft) => {
    const rawTenant = (d.tenant || '').trim();
    const matchedTenant = tenants.find(
      (t) =>
        t.key.toLowerCase() === rawTenant.toLowerCase() ||
        t.label.toLowerCase() === rawTenant.toLowerCase(),
    );
    const resolvedTenant = matchedTenant?.key ?? rawTenant;
    const normalizedMode: 'reporting' | 'repeating' =
      workspace === 'soc' ? 'reporting' : d.mode === 'repeating' ? 'repeating' : 'reporting';

    const baseDraft = createEmptyDraft(workspace, resolvedTenant);
    const rawRep = d.repeatOptions ?? {};
    const repOpt: IntakeDraftCard['repeatOptions'] = {
      ...baseDraft.repeatOptions,
      ...(typeof rawRep.preset === 'string' && rawRep.preset ? { preset: rawRep.preset } : {}),
      createIrisCase:
        typeof rawRep.createIrisCase === 'boolean' ? rawRep.createIrisCase : baseDraft.repeatOptions.createIrisCase,
      updateIrisSummary:
        typeof rawRep.updateIrisSummary === 'boolean'
          ? rawRep.updateIrisSummary
          : baseDraft.repeatOptions.updateIrisSummary,
      requireApproval:
        typeof rawRep.requireApproval === 'boolean'
          ? rawRep.requireApproval
          : baseDraft.repeatOptions.requireApproval,
      sendEmailPdf:
        typeof rawRep.sendEmailPdf === 'boolean' ? rawRep.sendEmailPdf : baseDraft.repeatOptions.sendEmailPdf,
      uploadGdoc: typeof rawRep.uploadGdoc === 'boolean' ? rawRep.uploadGdoc : baseDraft.repeatOptions.uploadGdoc,
      appendSheet: typeof rawRep.appendSheet === 'boolean' ? rawRep.appendSheet : baseDraft.repeatOptions.appendSheet,
    };

    const ticket = (d.ticketNumber || '').trim();
    const irisId = (d.irisCaseId || '').trim();
    const restoredCard: IntakeDraftCard = {
      ...baseDraft,
      workspace,
      mode: normalizedMode,
      tenant: resolvedTenant,
      ticketNumber: ticket,
      ticketAuto: !ticket,
      autoNumber: !ticket,
      irisCaseId: irisId,
      caseIdAuto: false,
      forceManualCaseId: Boolean(irisId),
      rawAlert: d.rawAlert || '',
      repeatOptions: repOpt,
      statusType: 'idle',
      statusNote: 'Dikembalikan dari antrean yang dibatalkan — perbaiki lalu kirim ulang.',
      savedAt: Date.now(),
    };

    setDrafts((prev) => {
      const isSingleBlank =
        prev.length === 1 &&
        !prev[0].tenant.trim() &&
        !prev[0].rawAlert.trim() &&
        !prev[0].ticketNumber.trim() &&
        !prev[0].irisCaseId.trim();
      const next = isSingleBlank ? [restoredCard] : [...prev, restoredCard];
      return recomputeDraftAutoNumbers(next, countersQ.data, workspace, tenants);
    });
    setCollapsedMap((prev) => ({ ...prev, [restoredCard.id]: false }));
    if (workspace === 'asoc' && normalizedMode !== batchMode) {
      setBatchMode(normalizedMode);
    }
    if (d.gpuHostId && activeGPUs.some((g) => g.id.toLowerCase() === d.gpuHostId.toLowerCase())) {
      const matchGpu = activeGPUs.find((g) => g.id.toLowerCase() === d.gpuHostId.toLowerCase());
      if (matchGpu) setSelectedGPU(matchGpu.id);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const cancelMut = useMutation({
    mutationFn: cancelRun,
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      if (res?.draft) {
        restoreCancelledDraftToForm(res.draft);
        onToast('info', 'Job dibatalkan — alert, tiket, tenant & IRIS dikembalikan ke form untuk diperbaiki.');
      } else {
        onToast('info', 'Eksekusi job dihentikan');
      }
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal membatalkan job'),
  });

  const dismissMut = useMutation({
    mutationFn: dismissQueueRun,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('success', 'Job dihilangkan dari Antrean Server (data riwayat & DFIR-IRIS tetap tersimpan)');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menghilangkan job dari antrean'),
  });

  const retryMut = useMutation({
    mutationFn: retryRun,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['run-detail'] });
      onToast('success', 'Job dimasukkan ulang ke antrean');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal retry job'),
  });

  const resumeMut = useMutation({
    mutationFn: resumeQueue,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['run-detail'] });
      onToast('success', 'Antrean dilanjutkan kembali');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal melanjutkan antrean'),
  });

  const retryAndResumeMut = useMutation({
    mutationFn: async (id: string) => {
      await retryRun(id);
      return resumeQueue();
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      void qc.invalidateQueries({ queryKey: ['run-detail'] });
      onToast('success', 'Job diulang & antrean dilanjutkan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal mengulang & melanjutkan antrean'),
  });

  const pauseMut = useMutation({
    mutationFn: () => pauseQueue('Dijeda manual dari antrean'),
    onSuccess: () => {
      setMenuOpen(false);
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('info', 'Antrean dijeda manual — job queued berikutnya ditahan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menjeda antrean'),
  });

  const failsafeMut = useMutation({
    mutationFn: (enabled: boolean) => setQueueFailsafe(enabled),
    onSuccess: (r) => {
      setMenuOpen(false);
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('info', r.failsafe.haltOnFailure ? 'Failsafe auto-halt diaktifkan' : 'Failsafe auto-halt dinonaktifkan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal mengubah pengaturan failsafe'),
  });

  const purgeMut = useMutation({
    mutationFn: (phrase: string) => purgeQueue('all', phrase),
    onSuccess: (r) => {
      setPurgeOpen(false);
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('success', `Purge berhasil (${r.deleted} antrean dihapus)`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Purge gagal'),
  });

  const handleReserveTicket = async (draft: IntakeDraftCard) => {
    if (!draft.tenant.trim()) {
      onToast('info', 'Pilih tenant terlebih dahulu sebelum Auto-Reserve nomor tiket');
      return;
    }
    try {
      const r = await reserveCounter(workspace, draft.tenant, false);
      const nextTicket = r.reservedTicket || draft.ticketNumber;
      const nextCaseId = r.reservedCaseId || draft.irisCaseId;
      updateDraft(
        draft.id,
        {
          ticketNumber: nextTicket,
          ticketAuto: false,
          irisCaseId: nextCaseId,
          caseIdAuto: false,
          autoNumber: false,
        },
        true,
        draft.id,
      );
      void qc.invalidateQueries({ queryKey: ['counters'] });
      onToast('success', `Nomor tiket dipesan: ${nextTicket}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Gagal reserve nomor tiket');
    }
  };

  const runs = queueQ.data?.items ?? [];
  const failsafe = queueQ.data?.failsafe;
  const wsRuns = runs.filter((r) => r.workspace === workspace);
  const doneCount = wsRuns.filter((r) => ['completed', 'waiting_approval', 'approved'].includes(r.status)).length;
  const procCount = wsRuns.filter((r) => ['running', 'delivering'].includes(r.status)).length;
  const queuedCount = wsRuns.filter((r) => r.status === 'queued').length;
  const totalQueuedAll = runs.filter((r) => r.status === 'queued').length;

  const finishedRunCount = runs.filter((r) =>
    ['completed', 'waiting_approval', 'approved', 'rejected', 'cancelled', 'deleted'].includes(r.status),
  ).length;
  const visibleRuns = hideFinishedRuns
    ? runs.filter((r) => !['completed', 'waiting_approval', 'approved', 'rejected', 'cancelled', 'deleted'].includes(r.status))
    : runs;

  const allCollapsed = drafts.length > 0 && drafts.every((d) => collapsedMap[d.id]);
  const toggleCollapseAll = () => {
    const nextState = !allCollapsed;
    const next: Record<string, boolean> = {};
    for (const d of drafts) next[d.id] = nextState;
    setCollapsedMap(next);
    setMenuOpen(false);
  };

  const counters = countersQ.data;

  return (
    <div className="space-y-4">
      {/* Clean Header + Compact KPI Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Antrian</h1>

        <div className="inline-flex items-center rounded-xl border border-[var(--line)] bg-[var(--surface)] divide-x divide-[var(--line)] shadow-xs">
          <div className="px-3.5 py-1.5 text-xs">
            <span className="font-mono-tabular font-bold text-[var(--text)] mr-1.5">{doneCount}</span>
            <span className="text-[var(--muted)]">Selesai</span>
          </div>
          <div className="px-3.5 py-1.5 text-xs bg-[var(--ws-accent-soft)]">
            <span className="font-mono-tabular font-bold text-[var(--ws-accent-text)] mr-1.5">{procCount}</span>
            <span className="text-[var(--ws-accent-text)] font-medium">Proses</span>
          </div>
          <div className="px-3.5 py-1.5 text-xs">
            <span className="font-mono-tabular font-bold text-[var(--text)] mr-1.5">{queuedCount}</span>
            <span className="text-[var(--muted)]">Antre</span>
          </div>
        </div>
      </div>

      {/* Symmetric Single-Row Toolbar (No model clutter in front) */}
      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2.5 shadow-[var(--shadow)] flex flex-wrap items-center justify-between gap-2.5">
        {/* Left group */}
        <div className="flex flex-wrap items-center gap-2">
          {workspace === 'asoc' && (
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]">
              {(['reporting', 'repeating'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => switchGlobalMode(m)}
                  className={`h-[34px] px-3 rounded-md text-xs font-semibold transition-colors ${
                    batchMode === m
                      ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  {m === 'reporting' ? 'Reporting' : 'Repeating'}
                </button>
              ))}
            </div>
          )}

          <div
            className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]"
            title={activeGPUPreset ? `Preset aktif: ${activeGPUPreset.name}` : 'Pilih node GPU'}
          >
            {activeGPUs.map((g) => {
              const active = selectedGPU === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGPU(g.id)}
                  className={`h-[34px] px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs'
                      : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <Cpu className="w-3.5 h-3.5" />
                  <span>{g.id.toUpperCase()}</span>
                </button>
              );
            })}
          </div>

          <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]">
            <button
              type="button"
              disabled={sandboxMode}
              onClick={() => {
                setDryRunOverride(false);
                setForceLiveAi(false);
              }}
              className={`h-[34px] px-3 rounded-md text-xs font-semibold transition-colors disabled:opacity-45 ${
                !effectiveDryRun
                  ? 'bg-[var(--green-bg)] text-[var(--green)] border border-[var(--green-line)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              Live
            </button>
            <button
              type="button"
              onClick={() => setDryRunOverride(true)}
              className={`h-[34px] px-3 rounded-md text-xs font-semibold transition-colors ${
                effectiveDryRun
                  ? 'bg-[var(--amber-bg)] text-[var(--amber)] border border-[var(--amber-line)]'
                  : 'text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              Dry Run
            </button>
          </div>

          {effectiveDryRun && (
            <label className="h-[36px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] text-xs text-[var(--text-2)] cursor-pointer">
              <input type="checkbox" checked={forceLiveAi} onChange={(e) => setForceLiveAi(e.target.checked)} />
              <span>Uji AI</span>
            </label>
          )}
        </div>

        {/* Right group */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const card = createEmptyDraft(workspace, '');
              card.mode = workspace === 'soc' ? 'reporting' : batchMode;
              setDrafts((prev) => recomputeDraftAutoNumbers([...prev, card], countersQ.data, workspace, tenants));
            }}
            className="h-[38px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
          >
            <Plus className="w-3.5 h-3.5" />
            Tambah Form
          </button>

          <button
            type="button"
            disabled={readyDraftsCount === 0 || enqueueMut.isPending}
            onClick={() => enqueueMut.mutate(drafts)}
            className={`h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg text-xs font-semibold disabled:opacity-50 ${
              effectiveDryRun
                ? 'bg-[var(--amber)] text-white hover:opacity-90'
                : 'bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)]'
            }`}
          >
            <Send className="w-3.5 h-3.5" />
            {enqueueMut.isPending ? 'Mengirim...' : `Kirim Semua (${readyDraftsCount})`}
          </button>

          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Menu opsi antrian"
              className="h-[38px] w-[38px] inline-flex items-center justify-center rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {menuOpen && (
              <div className="absolute right-0 mt-1.5 z-40 w-52 rounded-xl border border-[var(--line-strong)] bg-[var(--surface)] shadow-xl p-1.5 space-y-1">
                <button
                  type="button"
                  onClick={toggleCollapseAll}
                  className="w-full text-left px-3 py-2 rounded-lg text-xs text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                >
                  {allCollapsed ? 'Buka Semua Form' : 'Tutup Semua Form'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHideFinishedRuns((v) => !v);
                    setMenuOpen(false);
                  }}
                  className="w-full text-left px-3 py-2 rounded-lg text-xs text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                >
                  {hideFinishedRuns ? 'Tampilkan Antrean Selesai' : 'Sembunyikan Antrean Selesai'}
                </button>
                <button
                  type="button"
                  onClick={() => (failsafe?.halted ? resumeMut.mutate() : pauseMut.mutate())}
                  className="w-full text-left px-3 py-2 rounded-lg text-xs text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                >
                  {failsafe?.halted ? 'Lanjutkan Antrian (Resume)' : 'Pause Antrian Manual'}
                </button>
                <button
                  type="button"
                  onClick={() => failsafeMut.mutate(!(failsafe?.haltOnFailure ?? true))}
                  className="w-full text-left px-3 py-2 rounded-lg text-xs text-[var(--text-2)] hover:bg-[var(--surface-hover)]"
                >
                  {(failsafe?.haltOnFailure ?? true) ? 'Failsafe Auto-Halt: Aktif' : 'Failsafe Auto-Halt: Nonaktif'}
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setPurgeOpen(true);
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg text-xs font-semibold text-[var(--rose)] hover:bg-[var(--rose-bg)]"
                  >
                    Purge Antrian (3FA)
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Shared Reference Bar */}
      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-mono-tabular font-semibold px-2.5 py-1 rounded-lg bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]">
            IRIS {workspace.toUpperCase()} {formatIrisID(counters?.lastIrisCaseId)}
          </span>
          <span className="text-[var(--line-strong)]">|</span>
          {tenants.length === 0 ? (
            <span className="text-[var(--muted)]">
              Belum ada tenant {workspace.toUpperCase()} — tambahkan di Pengaturan → Tenant &amp; Counter
            </span>
          ) : (
            tenants.map((t) => {
              const latestTkt = lookupTenantLastTicket(counters?.ticketsByTenant, t.key, t.label);
              return (
                <span
                  key={t.key}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] font-mono-tabular"
                >
                  <span className="text-[var(--muted)]">{t.label}</span>
                  <strong className="text-[var(--text)]">{latestTkt || '-'}</strong>
                </span>
              );
            })
          )}
        </div>
        <button
          type="button"
          onClick={() => void countersQ.refetch()}
          aria-label="Sinkronisasi counter"
          title="Refresh counter bersama"
          className="p-1.5 rounded-lg border border-[var(--line)] hover:bg-[var(--surface-hover)] text-[var(--muted)] hover:text-[var(--text)]"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${countersQ.isFetching ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Collapsible Draft Form Cards */}
      <div className="space-y-3">
        {drafts.map((card, idx) => {
          const isCollapsed = Boolean(collapsedMap[card.id]);
          const tenantLabel = tenants.find((t) => t.key === card.tenant)?.label || card.tenant || 'Belum pilih tenant';
          const summary = summarizeRawAlert(card.rawAlert);
          const effectiveMode = workspace === 'soc' ? 'reporting' : card.mode;
          const isRepeating = effectiveMode === 'repeating';
          const repeatOpts = card.repeatOptions;
          const needsExistingIris =
            isRepeating &&
            !repeatOpts.createIrisCase &&
            (repeatOpts.updateIrisSummary || repeatOpts.uploadGdoc || repeatOpts.appendSheet || repeatOpts.requireApproval);
          const markdownOnlyRepeat = isRepeating && !repeatOpts.createIrisCase && !needsExistingIris;
          const showAutoCaseBox =
            !card.forceManualCaseId && (!isRepeating || repeatOpts.createIrisCase || markdownOnlyRepeat);
          const canSendCard = card.rawAlert.trim().length > 0 && card.tenant.trim().length > 0;

          return (
            <div key={card.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow)] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setCollapsedMap((p) => ({ ...p, [card.id]: !p[card.id] }))}
                  className="flex flex-wrap items-center gap-2 text-left min-w-0"
                >
                  {isCollapsed ? (
                    <ChevronDown className="w-4 h-4 text-[var(--muted)] shrink-0" />
                  ) : (
                    <ChevronUp className="w-4 h-4 text-[var(--muted)] shrink-0" />
                  )}
                  <span className="font-mono-tabular text-xs font-bold px-2 py-0.5 rounded bg-[var(--control)] text-[var(--text-2)]">
                    Form #{idx + 1}
                  </span>
                  <span className="text-xs font-semibold text-[var(--text)]">{tenantLabel}</span>
                  {card.ticketNumber && (
                    <span className="font-mono-tabular text-xs text-[var(--ws-accent-text)]">{card.ticketNumber}</span>
                  )}
                  {summary.alertCount > 0 && (
                    <span className="text-xs font-mono-tabular px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]">
                      {summary.alertCount} alert
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-2">
                  {workspace === 'asoc' && (
                    <div className="inline-flex rounded-lg border border-[var(--line)] bg-[var(--surface)] p-0.5 text-xs">
                      {(['reporting', 'repeating'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() =>
                            updateDraft(
                              card.id,
                              {
                                mode: m,
                                ticketAuto: m === 'reporting',
                                forceManualCaseId: false,
                              },
                              true,
                            )
                          }
                          className={`px-2.5 py-0.5 rounded-md font-semibold ${
                            card.mode === m ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]' : 'text-[var(--muted)]'
                          }`}
                        >
                          {m === 'reporting' ? 'Reporting' : 'Repeating'}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDrafts((prev) =>
                        recomputeDraftAutoNumbers(
                          prev.length > 1 ? prev.filter((x) => x.id !== card.id) : [createEmptyDraft(workspace, '')],
                          countersQ.data,
                          workspace,
                          tenants,
                        ),
                      )
                    }
                    aria-label="Hapus form"
                    className="p-1.5 rounded-lg text-[var(--muted)] hover:text-[var(--rose)] hover:bg-[var(--rose-bg)]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {!isCollapsed && (
                <div className="p-4 space-y-3">
                  {card.statusNote && (
                    <div className="rounded-lg border border-[var(--amber-line)] bg-[var(--amber-bg)] px-3 py-2 text-xs text-[var(--amber)] flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        {card.statusNote}
                      </span>
                      {card.statusType === 'duplicate_warning' && (
                        <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(card.forceDuplicate)}
                            onChange={(e) => updateDraft(card.id, { forceDuplicate: e.target.checked })}
                          />
                          Paksa Kirim
                        </label>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
                    <div className="space-y-1">
                      <div className="h-5 flex items-center justify-between">
                        <label htmlFor={`tenant-${card.id}`} className="text-xs font-semibold text-[var(--text-2)]">
                          Tenant <span className="text-[var(--rose)]">*</span>
                        </label>
                      </div>
                      <select
                        id={`tenant-${card.id}`}
                        value={card.tenant}
                        onChange={(e) =>
                          updateDraft(
                            card.id,
                            {
                              tenant: e.target.value,
                              ticketAuto: effectiveMode === 'reporting',
                              autoNumber: effectiveMode === 'reporting',
                            },
                            true,
                          )
                        }
                        className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
                      >
                        <option value="">— Pilih tenant —</option>
                        {tenants.map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      <div className="text-xs text-[var(--muted)] min-h-[16px]">
                        {tenants.length === 0 && workspace === 'soc'
                          ? 'Belum ada tenant SOC — tambahkan di Pengaturan → Tenant & Counter (tab SOC)'
                          : card.tenant
                            ? `Riwayat terakhir: ${lookupTenantLastTicket(counters?.ticketsByTenant, card.tenant, tenantLabel) || 'belum ada'}`
                            : 'Pilih tenant untuk mengisi tiket otomatis'}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="h-5 flex items-center justify-between">
                        <label htmlFor={`ticket-${card.id}`} className="text-xs font-semibold text-[var(--text-2)]">
                          Nomor Tiket <span className="text-[var(--rose)]">*</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => void handleReserveTicket(card)}
                          className="text-xs font-medium text-[var(--ws-accent-text)] hover:underline"
                        >
                          Auto-Reserve
                        </button>
                      </div>
                      <input
                        id={`ticket-${card.id}`}
                        type="text"
                        value={card.ticketNumber}
                        onChange={(e) =>
                          updateDraft(
                            card.id,
                            { ticketNumber: e.target.value, ticketAuto: false, autoNumber: false },
                            true,
                            card.id,
                          )
                        }
                        placeholder={isRepeating ? 'Tiket existing (opsional)...' : 'Pilih tenant dahulu...'}
                        className={`w-full h-[38px] px-3 rounded-lg border font-mono-tabular text-xs text-[var(--text)] ${
                          card.ticketAuto && card.ticketNumber && effectiveMode === 'reporting'
                            ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] font-semibold'
                            : 'border-[var(--line-strong)] bg-[var(--surface-2)]'
                        }`}
                      />
                      <div className="text-xs text-[var(--muted)] min-h-[16px]">
                        {effectiveMode === 'reporting' && card.ticketAuto && card.ticketNumber
                          ? `Otomatis lanjutan antrean (${tenantLabel}) — bisa diubah`
                          : isRepeating
                            ? 'Mode Repeating tidak auto-increment tiket baru'
                            : ''}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="h-5 flex items-center justify-between">
                        <label htmlFor={`case-${card.id}`} className="text-xs font-semibold text-[var(--text-2)]">
                          {`IRIS ${workspace.toUpperCase()} Case ID`}
                          {!showAutoCaseBox && <span className="text-[var(--rose)]"> *</span>}
                        </label>
                        {card.forceManualCaseId && (
                          <button
                            type="button"
                            onClick={() => updateDraft(card.id, { forceManualCaseId: false, irisCaseId: '' })}
                            className="text-xs font-medium text-[var(--ws-accent-text)] hover:underline"
                          >
                            Kembali otomatis
                          </button>
                        )}
                      </div>

                      {showAutoCaseBox ? (
                        <div className="w-full h-[38px] px-3 rounded-lg border border-dashed border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] flex items-center justify-between gap-2 text-xs text-[var(--ws-accent-text)]">
                          <span className="inline-flex items-center gap-1.5 font-medium truncate">
                            <Sparkles className="w-3.5 h-3.5 shrink-0" />
                            {markdownOnlyRepeat ? 'Tidak diperlukan (Markdown saja)' : `Otomatis dari IRIS ${workspace.toUpperCase()}`}
                          </span>
                          <button
                            type="button"
                            onClick={() => updateDraft(card.id, { forceManualCaseId: true })}
                            className="text-xs font-semibold underline shrink-0"
                          >
                            Isi manual
                          </button>
                        </div>
                      ) : (
                        <input
                          id={`case-${card.id}`}
                          type="text"
                          value={card.irisCaseId}
                          onChange={(e) =>
                            updateDraft(card.id, { irisCaseId: e.target.value, caseIdAuto: false }, false, card.id)
                          }
                          placeholder={workspace === 'soc' ? 'Contoh: 1042' : 'Contoh: 2912'}
                          className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs text-[var(--text)]"
                        />
                      )}

                      <div className="text-xs text-[var(--muted)] min-h-[16px]">
                        {needsExistingIris
                          ? 'Wajib isi Case ID IRIS existing untuk target repeating'
                          : markdownOnlyRepeat
                            ? 'Tidak membuat/mengubah case di IRIS'
                            : ''}
                      </div>
                    </div>
                  </div>

                  {workspace === 'asoc' && card.mode === 'repeating' && (
                    <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-[var(--text-2)]">Preset Repeating:</span>
                        <button
                          type="button"
                          onClick={() => applyRepeatPreset(card.id, 'markdown_only')}
                          className="px-2.5 py-1 rounded border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]"
                        >
                          Markdown Saja
                        </button>
                        <button
                          type="button"
                          onClick={() => applyRepeatPreset(card.id, 'reupload_gdoc_sheets')}
                          className="px-2.5 py-1 rounded border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]"
                        >
                          Re-upload GDoc &amp; Sheets
                        </button>
                        <button
                          type="button"
                          onClick={() => applyRepeatPreset(card.id, 'update_iris_existing')}
                          className="px-2.5 py-1 rounded border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]"
                        >
                          Update IRIS Existing
                        </button>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 text-xs">
                        {(
                          [
                            ['createIrisCase', 'Buat IRIS'],
                            ['updateIrisSummary', 'Update Summary'],
                            ['requireApproval', 'Butuh Approval'],
                            ['sendEmailPdf', 'Email PDF'],
                            ['uploadGdoc', 'Upload GDoc'],
                            ['appendSheet', 'Append Sheet'],
                          ] as const
                        ).map(([k, lbl]) => (
                          <label key={k} className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={card.repeatOptions[k]}
                              onChange={(e) =>
                                updateDraft(card.id, {
                                  repeatOptions: { ...card.repeatOptions, preset: undefined, [k]: e.target.checked },
                                })
                              }
                            />
                            <span>{lbl}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-2)]">Raw Alert JSON (Wazuh / OpenSearch)</span>
                      {summary.ips.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          {summary.ips.map((ip) => (
                            <button
                              key={ip}
                              type="button"
                              onClick={() => onInspectIP(ip)}
                              className="font-mono-tabular text-xs px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]"
                            >
                              {ip}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <textarea
                      rows={4}
                      value={card.rawAlert}
                      onChange={(e) => updateDraft(card.id, { rawAlert: e.target.value, statusNote: undefined, statusType: 'idle' })}
                      placeholder="Tempel JSON alert Wazuh (single object, hits.hits array, atau NDJSON)..."
                      className="w-full px-3 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs text-[var(--text)]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--line)]">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!canSendCard || enqueueMut.isPending}
                        onClick={() => enqueueMut.mutate([card])}
                        className={`h-[34px] inline-flex items-center gap-1.5 px-3.5 rounded-lg text-xs font-semibold disabled:opacity-45 ${
                          effectiveDryRun
                            ? 'bg-[var(--amber)] text-white hover:opacity-90'
                            : 'bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)]'
                        }`}
                      >
                        <Send className="w-3.5 h-3.5" />
                        {isRepeating ? 'Jalankan Repeat' : 'Kirim'}
                      </button>
                      <button
                        type="button"
                        onClick={() => duplicateDraft(card)}
                        className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Duplikat
                      </button>
                    </div>
                    <span className="text-xs font-mono-tabular text-[var(--muted)]">
                      GPU {selectedGPU.toUpperCase()} · {effectiveDryRun ? 'Dry Run' : 'Live'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Failsafe Halt Banner */}
      {failsafe?.halted && (
        <div className="rounded-xl border border-[var(--rose-line)] bg-[var(--rose-bg)] p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-5 h-5 text-[var(--rose)] shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="text-xs font-bold text-[var(--rose)]">
                Antrian Dihentikan (Failsafe)
                {failsafe.haltedTicket && ` · ${failsafe.haltedTicket}`}
                {failsafe.haltedTenant && ` (${failsafe.haltedTenant})`}
              </div>
              <div className="text-xs text-[var(--text-2)]">
                {failsafe.haltedReason || 'Job gagal atau dijeda manual — antrean berikutnya ditahan sementara.'}
                {totalQueuedAll > 0 && (
                  <span className="font-mono-tabular font-semibold"> · {totalQueuedAll} job queued menunggu resume</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {failsafe.haltedByRunId && (
              <>
                <button
                  type="button"
                  onClick={() => onInspectRun(failsafe.haltedByRunId!)}
                  className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Inspeksi Error
                </button>
                <button
                  type="button"
                  disabled={retryAndResumeMut.isPending}
                  onClick={() => retryAndResumeMut.mutate(failsafe.haltedByRunId!)}
                  className="h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)] text-xs font-semibold"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry &amp; Lanjutkan
                </button>
              </>
            )}
            <button
              type="button"
              disabled={resumeMut.isPending}
              onClick={() => resumeMut.mutate()}
              className="h-[34px] inline-flex items-center gap-1.5 px-3.5 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
            >
              <Play className="w-3.5 h-3.5" />
              {resumeMut.isPending ? 'Melanjutkan...' : 'Lanjutkan Antrian'}
            </button>
          </div>
        </div>
      )}

      {/* Unified Server Queue Strip */}
      <SectionCard
        title="Antrean Server"
        action={
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono-tabular">
            {finishedRunCount > 0 && (
              <button
                type="button"
                onClick={() => setHideFinishedRuns((v) => !v)}
                className="px-2.5 py-0.5 rounded-full border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--text-2)] font-sans font-medium"
              >
                {hideFinishedRuns ? `Tampilkan Selesai/Batal (${finishedRunCount})` : 'Sembunyikan Selesai/Batal'}
              </button>
            )}
            {failsafe?.halted ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--rose-bg)] text-[var(--rose)] border border-[var(--rose-line)] font-semibold">
                <Pause className="w-3 h-3" />
                Dihentikan
              </span>
            ) : (
              <span className="text-[var(--muted)]">{visibleRuns.length} job aktif</span>
            )}
          </div>
        }
      >
        {visibleRuns.length === 0 ? (
          <EmptyState
            icon={<Send className="w-5 h-5" />}
            title="Antrean server kosong"
            description="Isi form di atas lalu tekan Kirim Semua untuk menjalankan pipeline."
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {visibleRuns.map((r) => {
              const pct = stepProgressPct(r);
              const ips = extractIPsFromText(`${r.caseName || ''} ${r.classification || ''}`);
              return (
                <div key={r.id} className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="font-mono-tabular text-xs font-bold text-[var(--ws-accent-text)]">
                        {r.ticketNumber || r.id.slice(0, 14)}
                      </span>
                      <span className="text-xs font-mono-tabular uppercase px-2 py-0.5 rounded bg-[var(--control)] text-[var(--text-2)]">
                        {r.gpuHostId.toUpperCase()} · {r.tenant || '-'}
                      </span>
                      {r.isDryRun && <StatusPill status="sandbox" label="DRY-RUN" />}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {r.severity && <SeverityBadge severity={r.severity} />}
                      <StatusPill status={r.status} />
                    </div>
                  </div>

                  {r.caseName && <div className="text-xs font-medium text-[var(--text)] truncate">{r.caseName}</div>}

                  {ips.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {ips.map((ip) => (
                        <button
                          key={ip}
                          type="button"
                          onClick={() => onInspectIP(ip)}
                          className="font-mono-tabular text-xs px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]"
                        >
                          {ip}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs font-mono-tabular text-[var(--muted)]">
                      <span>{r.currentStep || r.status}</span>
                      <span>{pct}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[var(--control)] overflow-hidden">
                      <div className="h-full bg-[var(--ws-accent)] transition-all duration-300" style={{ width: `${pct}%` }} />
                    </div>
                  </div>

                  {r.errorSummary && (
                    <div className="text-xs text-[var(--rose)] bg-[var(--rose-bg)] border border-[var(--rose-line)] rounded px-2.5 py-1.5">
                      {r.errorSummary}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[var(--muted)]">
                    <span className="font-mono-tabular">
                      {r.createdByName || 'Analis'} · IRIS {formatIrisID(r.irisCaseId)}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onInspectRun(r.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Inspeksi
                      </button>
                      {(r.status === 'queued' || r.status === 'running') && (
                        <button
                          type="button"
                          onClick={() => cancelMut.mutate(r.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)]"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Batal
                        </button>
                      )}
                      {(r.status === 'failed' || r.status === 'cancelled') && (
                        <button
                          type="button"
                          onClick={() => retryMut.mutate(r.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Retry
                        </button>
                      )}
                      {!['queued', 'running', 'delivering'].includes(r.status) && (
                        <button
                          type="button"
                          disabled={dismissMut.isPending}
                          onClick={() => dismissMut.mutate(r.id)}
                          title="Hilangkan dari daftar Antrean Server saja (tidak menghapus data Riwayat atau DFIR-IRIS)"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)] disabled:opacity-50"
                        >
                          <X className="w-3.5 h-3.5" />
                          Hilangkan
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      <PurgeConfirmModal
        open={purgeOpen}
        onClose={() => setPurgeOpen(false)}
        title="Purge Semua Antrean (3FA)"
        targetSummary="Menghapus seluruh job antrean di database (ASOC & SOC)"
        confirmPhrase="PURGE ANTRIAN"
        busy={purgeMut.isPending}
        consequences={[
          'Menghentikan seluruh eksekusi Ollama / Pipeline Worker yang sedang berjalan.',
          'Menghapus case DFIR-IRIS terkait yang masih berstatus Open (Pre-Delete Guard melindungi case Closed).',
          'Mengosongkan antrean pipeline_runs di server.',
        ]}
        onConfirm={(phrase) => purgeMut.mutate(phrase)}
      />
    </div>
  );
}
