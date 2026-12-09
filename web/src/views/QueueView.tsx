import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Cpu,
  Eye,
  Plus,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  cancelRun,
  discoverGPUModels,
  enqueueBatch,
  getStudioOverview,
  listGPUs,
  listPresets,
  listQueue,
  purgeQueue,
  reserveCounter,
  retryRun,
  type AiPresetItem,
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
import { EmptyState, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';

interface QueueViewProps {
  workspace: 'asoc' | 'soc';
  isAdmin: boolean;
  sandboxMode: boolean;
  onInspectRun: (runId: string) => void;
  onInspectIP: (ip: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}

const DEFAULT_STAGE_MODELS: Record<'stage1' | 'stage2' | 'stage3', StageOverrideConfig> = {
  stage1: { enabled: true, model: 'hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M', temperature: 0.15, numCtx: 8192 },
  stage2: { enabled: true, model: 'hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest', temperature: 0.2, numCtx: 16384 },
  stage3: { enabled: true, model: 'qwen3.5:9b', temperature: 0.1, numCtx: 16384 },
};

const STEP_ORDER = ['intake_queued', 'parse_alert', 'enrich_intel', 'classify_context', 'iris_create', 'ai_stage_1', 'ai_stage_2', 'ai_stage_3', 'guardrail_markdown'];

function stepProgressPct(run: PipelineRunSummary): number {
  if (['completed', 'waiting_approval', 'approved', 'rejected', 'expired'].includes(run.status)) return 100;
  const idx = STEP_ORDER.indexOf(run.currentStep);
  if (idx < 0) return run.status === 'running' ? 35 : 8;
  return Math.min(95, Math.round(((idx + 1) / STEP_ORDER.length) * 100));
}

export function QueueView({ workspace, isAdmin, sandboxMode, onInspectRun, onInspectIP, onToast }: QueueViewProps) {
  const qc = useQueryClient();

  const [selectedGPU, setSelectedGPU] = useState('a30');
  const [selectedPresetId, setSelectedPresetId] = useState('a30-prod-3ai');
  const [showAIConfig, setShowAIConfig] = useState(false);
  const [stageModels, setStageModels] = useState<Record<'stage1' | 'stage2' | 'stage3', StageOverrideConfig>>(DEFAULT_STAGE_MODELS);
  const [dryRunOverride, setDryRunOverride] = useState(false);
  const [forceLiveAi, setForceLiveAi] = useState(false);
  const effectiveDryRun = sandboxMode || dryRunOverride;

  const [drafts, setDrafts] = useState<IntakeDraftCard[]>([]);
  const [draftsLoaded, setDraftsLoaded] = useState(false);
  const [purgePhrase, setPurgePhrase] = useState('');
  const [showPurgeBox, setShowPurgeBox] = useState(false);

  const gpusQ = useQuery({ queryKey: ['gpus'], queryFn: listGPUs, refetchInterval: 10000 });
  const presetsQ = useQuery({ queryKey: ['presets'], queryFn: listPresets });
  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview });
  const modelsQ = useQuery({
    queryKey: ['gpu-models', selectedGPU],
    queryFn: () => discoverGPUModels(selectedGPU),
    enabled: Boolean(selectedGPU),
  });
  const queueQ = useQuery({ queryKey: ['queue', 'all'], queryFn: () => listQueue('all'), refetchInterval: 6000 });

  const tenants = useMemo(() => {
    const wp = studioQ.data?.workspaceProfiles.find((w) => w.workspace === workspace);
    return wp?.tenants ?? [
      { key: 'petra', label: 'Petra', irisCustomerId: 4, gdocFolderId: '', rawFolderId: '' },
      { key: 'sgu', label: 'SGU', irisCustomerId: 5, gdocFolderId: '', rawFolderId: '' },
      { key: 'praditauniversity', label: 'Pradita', irisCustomerId: 2, gdocFolderId: '', rawFolderId: '' },
      { key: 'ikmicirebon', label: 'IKMI', irisCustomerId: 3, gdocFolderId: '', rawFolderId: '' },
      { key: 'wicida', label: 'Wicida', irisCustomerId: 6, gdocFolderId: '', rawFolderId: '' },
      { key: 'instikibali', label: 'InstikiBali', irisCustomerId: 7, gdocFolderId: '', rawFolderId: '' },
    ];
  }, [studioQ.data, workspace]);

  // Load persisted IndexedDB drafts with 24h rawAlert TTL cleanup
  useEffect(() => {
    void loadDrafts().then(({ drafts: stored, expiredCount }) => {
      if (stored.length > 0) {
        setDrafts(stored);
      } else {
        setDrafts([createEmptyDraft(workspace, 'petra')]);
      }
      if (expiredCount > 0) {
        onToast('info', `${expiredCount} draft raw log kedaluwarsa (>24 jam) dibersihkan otomatis`);
      }
      setDraftsLoaded(true);
    });
  }, []); // mount only

  useEffect(() => {
    if (draftsLoaded) {
      void saveDrafts(drafts);
    }
  }, [drafts, draftsLoaded]);

  const applyPreset = (preset: AiPresetItem) => {
    setSelectedPresetId(preset.id);
    if (preset.gpuHostId) setSelectedGPU(preset.gpuHostId);
    setStageModels((prev) => ({
      stage1: {
        enabled: preset.stages.stage1?.enabled ?? prev.stage1.enabled,
        model: preset.stages.stage1?.model ?? prev.stage1.model,
        temperature: preset.stages.stage1?.temperature ?? prev.stage1.temperature,
        numCtx: preset.stages.stage1?.numCtx ?? prev.stage1.numCtx,
      },
      stage2: {
        enabled: preset.stages.stage2?.enabled ?? prev.stage2.enabled,
        model: preset.stages.stage2?.model ?? prev.stage2.model,
        temperature: preset.stages.stage2?.temperature ?? prev.stage2.temperature,
        numCtx: preset.stages.stage2?.numCtx ?? prev.stage2.numCtx,
      },
      stage3: {
        enabled: preset.stages.stage3?.enabled ?? prev.stage3.enabled,
        model: preset.stages.stage3?.model ?? prev.stage3.model,
        temperature: preset.stages.stage3?.temperature ?? prev.stage3.temperature,
        numCtx: preset.stages.stage3?.numCtx ?? prev.stage3.numCtx,
      },
    }));
  };

  const updateDraft = (id: string, patch: Partial<IntakeDraftCard>) => {
    setDrafts((prev) =>
      prev.map((d) => (d.id === id ? { ...d, ...patch, savedAt: Date.now() } : d)),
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
            ...stageModels,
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
          if (out.status === 'queued') {
            continue; // remove succeeded card cleanly
          }
          if (out.status === 'duplicate_warning') {
            remaining.push({
              ...card,
              statusType: 'duplicate_warning',
              statusNote: `Alert duplikat dari ${out.duplicateCreatedBy || 'analis lain'} (run ${out.duplicateRunId}). Centang "Paksa Kirim" bila perlu.`,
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
          remaining.push(createEmptyDraft(workspace, tenants[0]?.key || 'petra'));
        }
        return remaining;
      });

      onToast(
        res.failedCount > 0 || res.duplicateCount > 0 ? 'info' : 'success',
        `Terkirim ${res.enqueuedCount} · Dilewati ${res.skippedCount} · Duplikat ${res.duplicateCount} · Error ${res.failedCount}`,
      );
    },
    onError: (err) => {
      onToast('error', err instanceof Error ? err.message : 'Batch enqueue gagal');
    },
  });

  const cancelMut = useMutation({
    mutationFn: cancelRun,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('info', 'Job dibatalkan');
    },
  });

  const retryMut = useMutation({
    mutationFn: retryRun,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('success', 'Job dimasukkan ulang ke antrean');
    },
  });

  const purgeMut = useMutation({
    mutationFn: () => purgeQueue('all', purgePhrase),
    onSuccess: (r) => {
      setPurgePhrase('');
      setShowPurgeBox(false);
      void qc.invalidateQueries({ queryKey: ['queue'] });
      onToast('success', `Purge berhasil (${r.deleted} antrean dihapus)`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Purge gagal'),
  });

  const handleReserveTicket = async (draft: IntakeDraftCard) => {
    try {
      const r = await reserveCounter(workspace, draft.tenant, workspace === 'asoc');
      updateDraft(draft.id, {
        ticketNumber: r.ticketNumber,
        irisCaseId: r.irisCaseId || draft.irisCaseId,
        autoNumber: false,
      });
      onToast('success', `Nomor tiket dipesan: ${r.ticketNumber}`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Gagal reserve nomor tiket');
    }
  };

  const gpus = gpusQ.data?.items ?? [];
  const presets = (presetsQ.data?.items ?? []).filter((p) => p.gpuHostId === selectedGPU || presetsQ.data?.items.length);
  const discoveredModels = modelsQ.data?.models ?? [];
  const runs = queueQ.data?.items ?? [];
  const a30Runs = runs.filter((r) => (r.gpuHostId || 'a30') === 'a30');
  const gtxRuns = runs.filter((r) => r.gpuHostId === 'gtx');

  const renderRunList = (title: string, gpuKey: string, items: PipelineRunSummary[]) => {
    const gpuInfo = gpus.find((g) => g.id === gpuKey);
    return (
      <SectionCard
        title={title}
        subtitle={
          gpuInfo
            ? `${gpuInfo.baseUrl} · Aktif: ${gpuInfo.queueStat?.active ?? 0}/${gpuInfo.concurrencyLimit} · Antre: ${gpuInfo.queueStat?.waiting ?? 0}`
            : undefined
        }
      >
        {items.length === 0 ? (
          <div className="text-xs text-[var(--muted)] py-4 text-center">Belum ada antrean di node {gpuKey.toUpperCase()}</div>
        ) : (
          <div className="space-y-2.5">
            {items.map((r) => {
              const pct = stepProgressPct(r);
              return (
                <div key={r.id} className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono-tabular text-xs font-bold text-[var(--ws-accent-text)]">
                        {r.ticketNumber || r.id.slice(0, 14)}
                      </span>
                      <span className="text-[11px] font-mono-tabular uppercase px-1.5 py-0.5 rounded bg-[var(--control)] text-[var(--text-2)]">
                        {r.workspace} · {r.tenant || '-'}
                      </span>
                      {r.isDryRun && <StatusPill status="sandbox" label="DRY-RUN" />}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {r.severity && <SeverityBadge severity={r.severity} />}
                      <StatusPill status={r.status} />
                    </div>
                  </div>

                  {r.caseName && <div className="text-xs font-medium text-[var(--text)] truncate">{r.caseName}</div>}

                  {extractIPsFromText(`${r.caseName || ''} ${r.classification || ''}`).length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {extractIPsFromText(`${r.caseName || ''} ${r.classification || ''}`).map((ip) => (
                        <button
                          key={ip}
                          type="button"
                          onClick={() => onInspectIP(ip)}
                          className="font-mono-tabular text-[11px] px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]"
                        >
                          {ip}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--muted)]">
                      <span>Step: {r.currentStep || r.status}</span>
                      <span>{pct}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[var(--control)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--ws-accent)] transition-all duration-300"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>

                  {r.errorSummary && (
                    <div className="text-[11px] text-[var(--rose)] bg-[var(--rose-bg)] border border-[var(--rose-line)] rounded px-2 py-1">
                      {r.errorSummary}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[var(--muted)]">
                    <span>
                      Oleh {r.createdByName || 'Analis'} · IRIS #{r.irisCaseId || '-'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onInspectRun(r.id)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--line)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-[var(--text-2)]"
                      >
                        <Eye className="w-3 h-3" />
                        Inspeksi
                      </button>
                      {(r.status === 'queued' || r.status === 'running') && (
                        <button
                          type="button"
                          onClick={() => cancelMut.mutate(r.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)]"
                        >
                          <XCircle className="w-3 h-3" />
                          Batal
                        </button>
                      )}
                      {(r.status === 'failed' || r.status === 'cancelled') && (
                        <button
                          type="button"
                          onClick={() => retryMut.mutate(r.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Retry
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
    );
  };

  return (
    <div className="space-y-5">
      {/* Header Control Bar with Progressive Disclosure */}
      <SectionCard
        title={`Antrian & Intake (${workspace.toUpperCase()})`}
        subtitle="Pilih node GPU, preset eksperimen 3-Stage AI, lalu kirim kartu draft secara independen"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAIConfig((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showAIConfig ? 'Tutup Tahap AI' : 'Atur Tahap AI'}
            </button>
            <button
              type="button"
              disabled={readyDraftsCount === 0 || enqueueMut.isPending}
              onClick={() => enqueueMut.mutate(drafts)}
              className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-50 ${
                effectiveDryRun
                  ? 'bg-[var(--amber)] text-white hover:opacity-90'
                  : 'bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)]'
              }`}
            >
              <Send className="w-3.5 h-3.5" />
              {enqueueMut.isPending
                ? 'Mengirim...'
                : effectiveDryRun
                  ? `Jalankan Dry Run (${readyDraftsCount} Siap)`
                  : `Kirim Aktual (${readyDraftsCount} Siap)`}
            </button>
          </div>
        }
      >
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-3 items-start">
          <div className="xl:col-span-5 min-w-0 space-y-1">
            <label className="block text-xs font-semibold text-[var(--text-2)]">Target Node GPU</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {gpus.map((g) => {
                const active = selectedGPU === g.id;
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setSelectedGPU(g.id)}
                    className={`min-w-0 w-full overflow-hidden px-3 py-2 rounded-lg border text-left transition-colors ${
                      active
                        ? 'bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)] text-[var(--ws-accent-text)]'
                        : 'bg-[var(--surface-2)] border-[var(--line)] text-[var(--text-2)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-bold">
                      <span className="flex items-center gap-1.5 shrink-0">
                        <Cpu className="w-3.5 h-3.5" />
                        {g.id.toUpperCase()}
                      </span>
                      <span className="font-mono-tabular text-[11px]">
                        {g.queueStat?.active ?? 0}/{g.concurrencyLimit}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono-tabular text-[var(--muted)] truncate">{g.baseUrl}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="xl:col-span-4 min-w-0 space-y-1">
            <label className="block text-xs font-semibold text-[var(--text-2)]">AI Preset</label>
            <select
              value={selectedPresetId}
              onChange={(e) => {
                const found = (presetsQ.data?.items ?? []).find((p) => p.id === e.target.value);
                if (found) applyPreset(found);
                else setSelectedPresetId(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs text-[var(--text)]"
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.gpuHostId.toUpperCase()})
                </option>
              ))}
            </select>
            <div className="text-[11px] font-mono-tabular text-[var(--muted)] truncate">
              Stage1: {stageModels.stage1.enabled ? stageModels.stage1.model.split('/').pop() : 'Bypass'}
            </div>
          </div>

          <div className="xl:col-span-3 min-w-0 space-y-1">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold text-[var(--text-2)]">Discovery Ollama</label>
              <button
                type="button"
                onClick={() => void modelsQ.refetch()}
                className="text-[11px] text-[var(--ws-accent-text)] hover:underline"
              >
                Refresh Model
              </button>
            </div>
            <div className="px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] text-xs font-mono-tabular flex items-center justify-between">
              <span>{modelsQ.data?.reachable ? `${discoveredModels.length} model siap` : 'Offline / Checking'}</span>
              <span className="text-[11px] text-[var(--muted)]">
                VRAM: {modelsQ.data?.loadedVram.length ?? 0}
              </span>
            </div>
          </div>
        </div>

        {/* Execution Mode Bar: Live Actual vs Per-Run Dry Run */}
        <div className="mt-3 pt-3 border-t border-[var(--line)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[var(--text-2)]">Mode Eksekusi:</span>
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)] text-xs">
              <button
                type="button"
                disabled={sandboxMode}
                onClick={() => {
                  setDryRunOverride(false);
                  setForceLiveAi(false);
                }}
                className={`px-3 py-1 rounded-md font-semibold transition-colors disabled:opacity-45 ${
                  !effectiveDryRun
                    ? 'bg-[var(--green-bg)] text-[var(--green)] border border-[var(--green-line)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                Run Aktual (Live)
              </button>
              <button
                type="button"
                onClick={() => setDryRunOverride(true)}
                className={`px-3 py-1 rounded-md font-semibold transition-colors ${
                  effectiveDryRun
                    ? 'bg-[var(--amber-bg)] text-[var(--amber)] border border-[var(--amber-line)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                Dry Run (Testing)
              </button>
            </div>
            {sandboxMode && (
              <span className="text-[11px] text-[var(--amber)] font-medium">
                Sandbox Global aktif di Pengaturan — semua job disimulasikan.
              </span>
            )}
          </div>

          {effectiveDryRun ? (
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-2)] cursor-pointer">
              <input
                type="checkbox"
                checked={forceLiveAi}
                onChange={(e) => setForceLiveAi(e.target.checked)}
              />
              <span>Test Live AI (Ollama) saat Dry Run</span>
            </label>
          ) : (
            <span className="text-[11px] text-[var(--green)] font-medium">
              Menembak langsung DFIR-IRIS, Ollama, Google Drive/Sheets &amp; SMTP (per-channel sesuai workspace/repeating).
            </span>
          )}
        </div>

        {/* Collapsible 3-Stage AI Experiment Drawer */}
        {showAIConfig && (
          <div className="mt-4 pt-4 border-t border-[var(--line)] grid grid-cols-1 md:grid-cols-3 gap-3">
            {(['stage1', 'stage2', 'stage3'] as const).map((stKey, idx) => {
              const st = stageModels[stKey];
              const modelOptions = Array.from(new Set([st.model, ...discoveredModels]));
              const stageLabels = ['Tahap 1 — Threat Intent', 'Tahap 2 — Report Synthesis', 'Tahap 3 — Editor & Revisi'];
              return (
                <div key={stKey} className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[var(--text)]">{stageLabels[idx]}</span>
                    {stKey !== 'stage2' && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-2)]">
                        <input
                          type="checkbox"
                          checked={st.enabled}
                          onChange={(e) =>
                            setStageModels((prev) => ({
                              ...prev,
                              [stKey]: { ...prev[stKey], enabled: e.target.checked },
                            }))
                          }
                        />
                        Aktif
                      </label>
                    )}
                  </div>
                  <select
                    disabled={!st.enabled}
                    value={st.model}
                    onChange={(e) =>
                      setStageModels((prev) => ({
                        ...prev,
                        [stKey]: { ...prev[stKey], model: e.target.value },
                      }))
                    }
                    className="w-full px-2 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-[11px] text-[var(--text)] disabled:opacity-50"
                  >
                    {modelOptions.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <label className="space-y-0.5">
                      <span className="text-[var(--muted)]">Temp</span>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        max="1.5"
                        value={st.temperature}
                        onChange={(e) =>
                          setStageModels((prev) => ({
                            ...prev,
                            [stKey]: { ...prev[stKey], temperature: Number(e.target.value) || 0.1 },
                          }))
                        }
                        className="w-full px-2 py-1 rounded border border-[var(--line)] bg-[var(--bg)] font-mono-tabular"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span className="text-[var(--muted)]">NumCtx</span>
                      <input
                        type="number"
                        step="1024"
                        min="2048"
                        max="65536"
                        value={st.numCtx}
                        onChange={(e) =>
                          setStageModels((prev) => ({
                            ...prev,
                            [stKey]: { ...prev[stKey], numCtx: Number(e.target.value) || 8192 },
                          }))
                        }
                        className="w-full px-2 py-1 rounded border border-[var(--line)] bg-[var(--bg)] font-mono-tabular"
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      {/* Intake Draft Cards (IndexedDB persisted) */}
      <SectionCard
        title={`Draft Intake Lokal (${drafts.length} Kartu)`}
        subtitle="Tersimpan otomatis di IndexedDB browser dengan retensi raw log 24 jam"
        action={
          <button
            type="button"
            onClick={() => setDrafts((prev) => [...prev, createEmptyDraft(workspace, tenants[0]?.key || 'petra')])}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--ws-accent-text)]"
          >
            <Plus className="w-3.5 h-3.5" />
            Tambah Kartu
          </button>
        }
      >
        <div className="space-y-3">
          {drafts.map((card, idx) => (
            <div key={card.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono-tabular text-xs font-bold px-2 py-0.5 rounded bg-[var(--control)] text-[var(--text-2)]">
                    Kartu #{idx + 1}
                  </span>
                  {workspace === 'asoc' && (
                    <div className="inline-flex rounded-lg border border-[var(--line)] bg-[var(--surface)] p-0.5 text-xs">
                      {(['reporting', 'repeating'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => updateDraft(card.id, { mode: m })}
                          className={`px-2.5 py-0.5 rounded-md font-semibold ${
                            card.mode === m
                              ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]'
                              : 'text-[var(--muted)]'
                          }`}
                        >
                          {m === 'reporting' ? 'Reporting' : 'Repeating'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDrafts((prev) =>
                      prev.length > 1 ? prev.filter((x) => x.id !== card.id) : [createEmptyDraft(workspace, tenants[0]?.key || 'petra')],
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs text-[var(--muted)] hover:text-[var(--rose)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Hapus
                </button>
              </div>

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

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="text-xs font-semibold text-[var(--text-2)]">Tenant</span>
                  <select
                    value={card.tenant}
                    onChange={(e) => updateDraft(card.id, { tenant: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs"
                  >
                    {tenants.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--text-2)]">Nomor Tiket</span>
                    <button
                      type="button"
                      onClick={() => void handleReserveTicket(card)}
                      className="text-[11px] text-[var(--ws-accent-text)] hover:underline"
                    >
                      Auto-Reserve
                    </button>
                  </div>
                  <input
                    type="text"
                    value={card.ticketNumber}
                    onChange={(e) => updateDraft(card.id, { ticketNumber: e.target.value })}
                    placeholder="Kosongkan untuk auto-increment"
                    className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
                  />
                </div>

                <label className="space-y-1">
                  <span className="text-xs font-semibold text-[var(--text-2)]">
                    {workspace === 'asoc' ? 'IRIS Case ID (Opsional)' : 'Case ID Manual (#...)'}
                  </span>
                  <input
                    type="text"
                    value={card.irisCaseId}
                    onChange={(e) => updateDraft(card.id, { irisCaseId: e.target.value })}
                    placeholder={workspace === 'asoc' ? 'Otomatis jika baru' : 'Contoh: #1042'}
                    className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
                  />
                </label>
              </div>

              {workspace === 'asoc' && card.mode === 'repeating' && (
                <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-[var(--text-2)]">Preset Repeating:</span>
                    <button
                      type="button"
                      onClick={() => applyRepeatPreset(card.id, 'markdown_only')}
                      className="px-2 py-0.5 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                    >
                      Markdown Saja
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRepeatPreset(card.id, 'reupload_gdoc_sheets')}
                      className="px-2 py-0.5 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                    >
                      Re-upload GDoc &amp; Sheets
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRepeatPreset(card.id, 'update_iris_existing')}
                      className="px-2 py-0.5 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                    >
                      Update IRIS Existing
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 text-[11px]">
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
                      <label key={k} className="inline-flex items-center gap-1.5">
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

              <div className="space-y-1">
                <span className="text-xs font-semibold text-[var(--text-2)]">Raw Alert JSON (Wazuh / OpenSearch)</span>
                <textarea
                  rows={4}
                  value={card.rawAlert}
                  onChange={(e) => updateDraft(card.id, { rawAlert: e.target.value, statusNote: undefined, statusType: 'idle' })}
                  placeholder='Tempel JSON alert Wazuh (single object, hits.hits array, atau NDJSON)...'
                  className="w-full px-3 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
                />
              </div>
            </div>
          ))}
        </div>
      </SectionCard>

      {/* Live Split Queues by GPU */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {renderRunList('Antrean GPU A30 (Primary)', 'a30', a30Runs)}
        {renderRunList('Antrean GPU GTX (Secondary)', 'gtx', gtxRuns)}
      </div>

      {/* Admin Queue Purge */}
      {isAdmin && (
        <div className="flex items-center justify-end">
          {!showPurgeBox ? (
            <button
              type="button"
              onClick={() => setShowPurgeBox(true)}
              className="text-xs text-[var(--rose)] hover:underline"
            >
              Purge Antrean (Admin)
            </button>
          ) : (
            <div className="rounded-xl border border-[var(--rose-line)] bg-[var(--rose-bg)] p-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-[var(--rose)]">Ketik PURGE ANTRIAN:</span>
              <input
                type="text"
                value={purgePhrase}
                onChange={(e) => setPurgePhrase(e.target.value)}
                placeholder="PURGE ANTRIAN"
                className="px-2.5 py-1 rounded border border-[var(--rose-line)] bg-[var(--surface)] font-mono-tabular text-xs"
              />
              <button
                type="button"
                disabled={purgePhrase.trim() !== 'PURGE ANTRIAN' || purgeMut.isPending}
                onClick={() => purgeMut.mutate()}
                className="px-3 py-1 rounded bg-[var(--rose)] text-white font-semibold disabled:opacity-50"
              >
                Eksekusi Purge
              </button>
              <button type="button" onClick={() => setShowPurgeBox(false)} className="px-2 py-1 text-[var(--text-2)]">
                Batal
              </button>
            </div>
          )}
        </div>
      )}

      {runs.length === 0 && !queueQ.isLoading && (
        <EmptyState
          icon={<Send className="w-5 h-5" />}
          title="Belum ada riwayat antrean server"
          description="Isi kartu draft di atas lalu tekan Kirim Semua untuk memproses alert melalui Go Pipeline Engine."
        />
      )}

      {/* Subtle quick lookup trigger hint */}
      {runs.some((r) => Boolean(r.caseName)) && (
        <div className="text-[11px] text-[var(--muted)] text-right">
          Klik <span className="font-semibold">Inspeksi</span> pada antrean atau gunakan <kbd className="font-mono-tabular">Ctrl+K</kbd> untuk lookup IP.
        </div>
      )}
    </div>
  );
}
