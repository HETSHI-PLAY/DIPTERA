import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Download,
  FileJson,
  GripVertical,
  History,
  Plus,
  RotateCcw,
  Save,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  deleteStudioPreset,
  discoverGPUModels,
  exportStudioBundle,
  getStudioOverview,
  importStudioBundle,
  listPromptVersions,
  resetStudioPrompt,
  rollbackStudioPrompt,
  updateStudioPipelineConfig,
  updateStudioPrompt,
  upsertStudioPreset,
  type AiPresetItem,
} from '../lib/api';
import { SectionCard } from '../components/ui/Primitives';

interface StageSpec {
  enabled: boolean;
  model: string;
  temperature: number;
  numCtx: number;
}

const DEFAULT_STAGES: Record<'stage1' | 'stage2' | 'stage3', StageSpec> = {
  stage1: { enabled: true, model: 'hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M', temperature: 0.15, numCtx: 8192 },
  stage2: { enabled: true, model: 'hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest', temperature: 0.2, numCtx: 16384 },
  stage3: { enabled: true, model: 'qwen3.5:9b', temperature: 0.1, numCtx: 16384 },
};

export function StudioView({
  onToast,
}: {
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'flow' | 'prompts' | 'presets'>('flow');
  const [bundleModalOpen, setBundleModalOpen] = useState(false);

  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview });
  const data = studioQ.data;

  // Stages & Channels state
  const [stages, setStages] = useState<Array<{ key: string; label: string; enabled: boolean; order?: number }>>([]);
  const [channels, setChannels] = useState<Array<{ key: string; label: string; enabled: boolean; order: number }>>([]);
  const [stageDragIdx, setStageDragIdx] = useState<number | null>(null);
  const [chanDragIdx, setChanDragIdx] = useState<number | null>(null);

  // Prompt Editor state
  const [selectedPromptKey, setSelectedPromptKey] = useState('stage2_report_synthesis');
  const [promptContent, setPromptContent] = useState('');
  const [changeNote, setChangeNote] = useState('');

  // Preset Create/Edit state
  const [editingPresetId, setEditingPresetId] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetGPU, setPresetGPU] = useState('a30');
  const [presetDesc, setPresetDesc] = useState('');
  const [presetDefault, setPresetDefault] = useState(false);
  const [presetStages, setPresetStages] = useState<Record<'stage1' | 'stage2' | 'stage3', StageSpec>>(DEFAULT_STAGES);

  // Bundle JSON import/export
  const [importJson, setImportJson] = useState('');

  useEffect(() => {
    if (data?.pipelineConfigs?.stages) {
      setStages(data.pipelineConfigs.stages);
    }
    if (data?.pipelineConfigs?.delivery_channels) {
      setChannels([...data.pipelineConfigs.delivery_channels].sort((a, b) => a.order - b.order));
    }
  }, [data?.pipelineConfigs]);

  const gpuModelsQ = useQuery({
    queryKey: ['gpu-models', presetGPU],
    queryFn: () => discoverGPUModels(presetGPU),
    enabled: Boolean(presetGPU) && tab === 'presets',
  });
  const discoveredModels = gpuModelsQ.data?.models ?? [];

  const activePrompt = (data?.promptTemplates ?? []).find((p) => p.key === selectedPromptKey) ?? data?.promptTemplates[0];

  useEffect(() => {
    if (activePrompt) {
      setPromptContent(activePrompt.content);
      setChangeNote('');
    }
  }, [activePrompt?.key, activePrompt?.currentVersion]);

  const versionsQ = useQuery({
    queryKey: ['prompt-versions', activePrompt?.key],
    queryFn: () => listPromptVersions(activePrompt!.key),
    enabled: Boolean(activePrompt?.key) && tab === 'prompts',
  });

  const saveCfgMut = useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) => updateStudioPipelineConfig(key, value),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      onToast('success', 'Konfigurasi alur tersimpan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menyimpan config'),
  });

  const savePromptMut = useMutation({
    mutationFn: () => updateStudioPrompt(activePrompt!.key, promptContent, changeNote || 'Update dari Pipeline Studio'),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['prompt-versions', activePrompt?.key] });
      onToast('success', `Prompt tersimpan sebagai v${res.prompt.currentVersion}`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menyimpan prompt'),
  });

  const rollbackMut = useMutation({
    mutationFn: (ver: number) => rollbackStudioPrompt(activePrompt!.key, ver, 'Rollback dari Studio'),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['prompt-versions', activePrompt?.key] });
      onToast('success', `Rollback berhasil (disimpan sebagai v${res.prompt.currentVersion})`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Rollback gagal'),
  });

  const resetPromptMut = useMutation({
    mutationFn: () => resetStudioPrompt(activePrompt!.key),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['prompt-versions', activePrompt?.key] });
      onToast('success', `Prompt direset ke default awal (v${res.prompt.currentVersion})`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Reset prompt gagal'),
  });

  const savePresetMut = useMutation({
    mutationFn: (override?: AiPresetItem) =>
      upsertStudioPreset(
        override ?? {
          id: editingPresetId.trim() || `preset-${presetGPU}-${Date.now().toString(36)}`,
          name: presetName.trim(),
          gpuHostId: presetGPU,
          description: presetDesc.trim(),
          isDefault: presetDefault,
          stages: presetStages,
        },
      ),
    onSuccess: () => {
      setEditingPresetId('');
      setPresetName('');
      setPresetDesc('');
      setPresetDefault(false);
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['presets'] });
      onToast('success', 'Preset Model AI disimpan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menyimpan preset'),
  });

  const delPresetMut = useMutation({
    mutationFn: deleteStudioPreset,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['presets'] });
      onToast('success', 'Preset AI dihapus');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal hapus preset'),
  });

  const moveStage = (from: number, to: number) => {
    if (to < 0 || to >= stages.length || from === to) return;
    const copy = [...stages];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    setStages(copy.map((s, idx) => ({ ...s, order: idx + 1 })));
  };

  const moveChannel = (from: number, to: number) => {
    if (to < 0 || to >= channels.length || from === to) return;
    const copy = [...channels];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    setChannels(copy.map((c, idx) => ({ ...c, order: idx + 1 })));
  };

  const loadPresetForEdit = (p: AiPresetItem) => {
    setEditingPresetId(p.id);
    setPresetName(p.name);
    setPresetGPU(p.gpuHostId);
    setPresetDesc(p.description || '');
    setPresetDefault(p.isDefault);
    setPresetStages({
      stage1: {
        enabled: p.stages.stage1?.enabled ?? true,
        model: p.stages.stage1?.model ?? DEFAULT_STAGES.stage1.model,
        temperature: p.stages.stage1?.temperature ?? 0.15,
        numCtx: p.stages.stage1?.numCtx ?? 8192,
      },
      stage2: {
        enabled: p.stages.stage2?.enabled ?? true,
        model: p.stages.stage2?.model ?? DEFAULT_STAGES.stage2.model,
        temperature: p.stages.stage2?.temperature ?? 0.2,
        numCtx: p.stages.stage2?.numCtx ?? 16384,
      },
      stage3: {
        enabled: p.stages.stage3?.enabled ?? true,
        model: p.stages.stage3?.model ?? DEFAULT_STAGES.stage3.model,
        temperature: p.stages.stage3?.temperature ?? 0.1,
        numCtx: p.stages.stage3?.numCtx ?? 16384,
      },
    });
  };

  const handleExport = async () => {
    try {
      const bundle = await exportStudioBundle();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `diptera-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('success', 'Backup konfigurasi JSON diunduh');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Export gagal');
    }
  };

  const importMut = useMutation({
    mutationFn: () => importStudioBundle(JSON.parse(importJson)),
    onSuccess: () => {
      setImportJson('');
      setBundleModalOpen(false);
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      onToast('success', 'Konfigurasi berhasil dipulihkan dari JSON');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'JSON backup tidak valid'),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Pipeline Studio</h1>
        <button
          type="button"
          onClick={() => setBundleModalOpen(true)}
          title="Ekspor atau impor seluruh prompt, preset, stage & channel dalam JSON (bebas secret)"
          className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)]"
        >
          <FileJson className="w-3.5 h-3.5" />
          Backup / Restore JSON
        </button>
      </div>

      {/* Left-Rail Workbench */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <aside className="lg:col-span-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2 space-y-1 shadow-[var(--shadow)]">
          {(
            [
              ['flow', 'Alur & Channel', 'Urutan & toggle stage dan delivery'],
              ['prompts', 'Prompt & Versi', `${data?.promptTemplates.length ?? 9} prompt modular + rollback`],
              ['presets', 'Preset Model AI', 'Buat, edit, hapus & default per GPU'],
            ] as const
          ).map(([k, title, sub]) => {
            const active = tab === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`w-full text-left px-3 py-2.5 rounded-lg transition-colors border ${
                  active
                    ? 'bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)] text-[var(--ws-accent-text)]'
                    : 'bg-transparent border-transparent hover:bg-[var(--surface-hover)] text-[var(--text)]'
                }`}
              >
                <div className="text-xs font-bold">{title}</div>
                <div className="text-xs text-[var(--muted)] mt-0.5">{sub}</div>
              </button>
            );
          })}
        </aside>

        <div className="lg:col-span-9 space-y-4">
          {/* TAB 1: ALUR STAGE & CHANNEL */}
          {tab === 'flow' && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <SectionCard
                title="Tahap Pipeline"
                action={
                  <button
                    type="button"
                    disabled={saveCfgMut.isPending}
                    onClick={() => saveCfgMut.mutate({ key: 'stages', value: stages })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Simpan Stage
                  </button>
                }
              >
                <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
                  {stages.map((st, idx) => (
                    <div
                      key={st.key}
                      draggable
                      onDragStart={() => setStageDragIdx(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (stageDragIdx !== null) moveStage(stageDragIdx, idx);
                        setStageDragIdx(null);
                      }}
                      className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs bg-[var(--surface)] first:rounded-t-xl last:rounded-b-xl"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <GripVertical className="w-4 h-4 text-[var(--muted)] cursor-grab shrink-0" />
                        <span className="font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--control)]">#{idx + 1}</span>
                        <span className="font-semibold truncate">{st.label}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveStage(idx, idx - 1)}
                          className="p-1 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                          aria-label="Naikkan"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveStage(idx, idx + 1)}
                          className="p-1 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                          aria-label="Turunkan"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="checkbox"
                          checked={st.enabled}
                          onChange={(e) =>
                            setStages((prev) => prev.map((x) => (x.key === st.key ? { ...x, enabled: e.target.checked } : x)))
                          }
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </SectionCard>

              <SectionCard
                title="Channel Delivery"
                action={
                  <button
                    type="button"
                    disabled={saveCfgMut.isPending}
                    onClick={() => saveCfgMut.mutate({ key: 'delivery_channels', value: channels })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Simpan Channel
                  </button>
                }
              >
                <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
                  {channels.map((ch, idx) => (
                    <div
                      key={ch.key}
                      draggable
                      onDragStart={() => setChanDragIdx(idx)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (chanDragIdx !== null) moveChannel(chanDragIdx, idx);
                        setChanDragIdx(null);
                      }}
                      className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs bg-[var(--surface)] first:rounded-t-xl last:rounded-b-xl"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <GripVertical className="w-4 h-4 text-[var(--muted)] cursor-grab shrink-0" />
                        <span className="font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--control)]">#{ch.order}</span>
                        <span className="font-semibold truncate">{ch.label}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveChannel(idx, idx - 1)}
                          className="p-1 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                          aria-label="Naikkan"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveChannel(idx, idx + 1)}
                          className="p-1 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                          aria-label="Turunkan"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <input
                          type="checkbox"
                          checked={ch.enabled}
                          onChange={(e) =>
                            setChannels((prev) => prev.map((x) => (x.key === ch.key ? { ...x, enabled: e.target.checked } : x)))
                          }
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </SectionCard>
            </div>
          )}

          {/* TAB 2: 9 MODULAR PROMPTS + VERSI */}
          {tab === 'prompts' && (
            <SectionCard title="Prompt Modular & Template Laporan">
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
                <div className="xl:col-span-4 space-y-1.5">
                  {(data?.promptTemplates ?? []).map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      onClick={() => setSelectedPromptKey(p.key)}
                      className={`w-full text-left px-3 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 transition-colors ${
                        activePrompt?.key === p.key
                          ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)] font-semibold'
                          : 'bg-[var(--surface-2)] text-[var(--text)] border-[var(--line)] hover:bg-[var(--surface-hover)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{p.title}</div>
                        <div className="text-xs font-mono-tabular text-[var(--muted)] truncate">{p.key}</div>
                      </div>
                      <span className="font-mono-tabular px-2 py-0.5 rounded bg-[var(--surface)] border border-[var(--line)] shrink-0">
                        v{p.currentVersion}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="xl:col-span-8 space-y-3">
                  {activePrompt && (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-[var(--text)]">{activePrompt.title}</div>
                          <div className="text-xs font-mono-tabular text-[var(--muted)]">
                            {activePrompt.key} · v{activePrompt.currentVersion}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={resetPromptMut.isPending}
                          onClick={() => resetPromptMut.mutate()}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reset Default
                        </button>
                      </div>

                      {activePrompt.variables?.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="text-[var(--muted)]">Sisipkan variabel:</span>
                          {activePrompt.variables.map((v) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => setPromptContent((prev) => `${prev} ${v}`)}
                              className="font-mono-tabular px-2 py-0.5 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)]"
                            >
                              {v}
                            </button>
                          ))}
                        </div>
                      )}

                      <textarea
                        rows={11}
                        value={promptContent}
                        onChange={(e) => setPromptContent(e.target.value)}
                        className="w-full p-3 rounded-xl border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs text-[var(--text)]"
                      />

                      <div className="flex flex-wrap gap-2">
                        <input
                          type="text"
                          value={changeNote}
                          onChange={(e) => setChangeNote(e.target.value)}
                          placeholder="Catatan perubahan versi..."
                          className="flex-1 min-w-[200px] h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs"
                        />
                        <button
                          type="button"
                          disabled={savePromptMut.isPending}
                          onClick={() => savePromptMut.mutate()}
                          className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                        >
                          <Save className="w-3.5 h-3.5" />
                          Simpan Versi Baru
                        </button>
                      </div>

                      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-2)]">
                          <History className="w-3.5 h-3.5" />
                          Riwayat Versi
                        </div>
                        <div className="divide-y divide-[var(--line)] max-h-52 overflow-y-auto">
                          {(versionsQ.data?.items ?? []).map((ver) => (
                            <div key={ver.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                              <div className="min-w-0">
                                <div className="font-mono-tabular font-semibold">
                                  v{ver.versionNum}{' '}
                                  <span className="font-sans font-normal text-[var(--muted)]">
                                    — {ver.changeNote || 'Snapshot'} ({ver.updatedBy || 'system'})
                                  </span>
                                </div>
                                <div className="text-xs font-mono-tabular text-[var(--muted)]">
                                  {new Date(ver.createdAt).toLocaleString('id-ID')}
                                </div>
                              </div>
                              {ver.versionNum !== activePrompt.currentVersion && (
                                <button
                                  type="button"
                                  disabled={rollbackMut.isPending}
                                  onClick={() => rollbackMut.mutate(ver.versionNum)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] font-semibold shrink-0"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  Rollback
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </SectionCard>
          )}

          {/* TAB 3: PRESET MODEL AI (CREATE / EDIT / DELETE / DEFAULT PER GPU) */}
          {tab === 'presets' && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <SectionCard className="xl:col-span-5" title="Daftar Preset Model AI">
                <div className="space-y-2.5">
                  {(data?.aiPresets ?? []).map((p) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-[var(--text)] flex flex-wrap items-center gap-1.5">
                            <span>{p.name}</span>
                            <span className="font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--control)] text-[var(--ws-accent-text)]">
                              {p.gpuHostId.toUpperCase()}
                            </span>
                            {p.isDefault && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--green-bg)] text-[var(--green)] border border-[var(--green-line)]">
                                <Star className="w-3 h-3" />
                                Default {p.gpuHostId.toUpperCase()}
                              </span>
                            )}
                          </div>
                          {p.description && <div className="text-[var(--muted)] mt-0.5">{p.description}</div>}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <button
                          type="button"
                          onClick={() => loadPresetForEdit(p)}
                          className="px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] font-medium"
                        >
                          Edit
                        </button>
                        {!p.isDefault && (
                          <button
                            type="button"
                            onClick={() => savePresetMut.mutate({ ...p, isDefault: true })}
                            className="px-2.5 py-1 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-medium"
                          >
                            Jadikan Default {p.gpuHostId.toUpperCase()}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(`Hapus preset ${p.name}?`)) delPresetMut.mutate(p.id);
                          }}
                          className="px-2.5 py-1 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)] ml-auto"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </SectionCard>

              <SectionCard
                className="xl:col-span-7"
                title={editingPresetId ? `Edit Preset: ${editingPresetId}` : 'Buat Preset Model AI Baru'}
                action={
                  editingPresetId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPresetId('');
                        setPresetName('');
                        setPresetDesc('');
                        setPresetDefault(false);
                      }}
                      className="text-xs text-[var(--muted)] hover:text-[var(--text)]"
                    >
                      Batal Edit
                    </button>
                  )
                }
              >
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="font-semibold text-[var(--text-2)]">Nama Preset</span>
                      <input
                        type="text"
                        value={presetName}
                        onChange={(e) => setPresetName(e.target.value)}
                        placeholder="Misal: GTX Fast Qwen"
                        className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-semibold text-[var(--text-2)]">Target GPU Host</span>
                      <select
                        value={presetGPU}
                        onChange={(e) => setPresetGPU(e.target.value)}
                        className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                      >
                        {(data?.gpuHosts ?? []).map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name} ({g.id.toUpperCase()})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <input
                    type="text"
                    value={presetDesc}
                    onChange={(e) => setPresetDesc(e.target.value)}
                    placeholder="Deskripsi singkat preset..."
                    className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                  />

                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={presetDefault}
                      onChange={(e) => setPresetDefault(e.target.checked)}
                    />
                    <span>Jadikan preset default untuk GPU {presetGPU.toUpperCase()}</span>
                  </label>

                  <div className="space-y-2.5 pt-2 border-t border-[var(--line)]">
                    {(['stage1', 'stage2', 'stage3'] as const).map((sk, idx) => {
                      const st = presetStages[sk];
                      const opts = Array.from(new Set([st.model, ...discoveredModels]));
                      const labels = ['Tahap 1 — Threat Intent', 'Tahap 2 — Report Synthesis', 'Tahap 3 — Editor & Revisi'];
                      return (
                        <div key={sk} className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-[var(--text)]">{labels[idx]}</span>
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={st.enabled}
                                onChange={(e) =>
                                  setPresetStages((prev) => ({
                                    ...prev,
                                    [sk]: { ...prev[sk], enabled: e.target.checked },
                                  }))
                                }
                              />
                              <span>Aktif</span>
                            </label>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <select
                              disabled={!st.enabled}
                              value={st.model}
                              onChange={(e) =>
                                setPresetStages((prev) => ({
                                  ...prev,
                                  [sk]: { ...prev[sk], model: e.target.value },
                                }))
                              }
                              className="sm:col-span-6 h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
                            >
                              {opts.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={st.model}
                              onChange={(e) =>
                                setPresetStages((prev) => ({
                                  ...prev,
                                  [sk]: { ...prev[sk], model: e.target.value },
                                }))
                              }
                              placeholder="Nama model Ollama"
                              className="sm:col-span-4 h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
                            />
                            <input
                              type="number"
                              step="0.05"
                              min="0"
                              max="1.5"
                              value={st.temperature}
                              onChange={(e) =>
                                setPresetStages((prev) => ({
                                  ...prev,
                                  [sk]: { ...prev[sk], temperature: Number(e.target.value) || 0.1 },
                                }))
                              }
                              className="sm:col-span-2 h-[36px] px-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    disabled={!presetName.trim() || savePresetMut.isPending}
                    onClick={() => savePresetMut.mutate(undefined)}
                    className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {editingPresetId ? 'Simpan Perubahan Preset' : 'Simpan Preset Baru'}
                  </button>
                </div>
              </SectionCard>
            </div>
          )}
        </div>
      </div>

      {/* Portable Backup / Restore JSON Modal */}
      {bundleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Backup / Restore Konfigurasi">
          <div className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]" onClick={() => setBundleModalOpen(false)} />
          <div className="relative z-10 w-full max-w-2xl rounded-2xl border border-[var(--line-strong)] bg-[var(--surface)] shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between">
              <div className="text-base font-bold font-display">Backup / Restore Konfigurasi Studio</div>
              <button type="button" onClick={() => setBundleModalOpen(false)} className="p-1.5 rounded-lg border border-[var(--line)]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3">
                <div className="font-bold text-[var(--text)]">Ekspor JSON (Bebas Secret)</div>
                <p className="text-[var(--muted)]">
                  Mengunduh GPU Hosts, Presets AI, Workspace Profiles, Stage/Channel Order, dan 9 Prompt Templates tanpa token atau password.
                </p>
                <button
                  type="button"
                  onClick={() => void handleExport()}
                  className="w-full h-[38px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                >
                  <Download className="w-3.5 h-3.5" />
                  Unduh Backup JSON
                </button>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3">
                <div className="font-bold text-[var(--text)]">Restore dari JSON</div>
                <textarea
                  rows={5}
                  value={importJson}
                  onChange={(e) => setImportJson(e.target.value)}
                  placeholder='{"schemaVersion": "diptera.v3.config/1", ...}'
                  className="w-full p-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
                />
                <button
                  type="button"
                  disabled={!importJson.trim() || importMut.isPending}
                  onClick={() => importMut.mutate()}
                  className="w-full h-[38px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] font-semibold disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Pulihkan Konfigurasi
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
