import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Download,
  GripVertical,
  History,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  deleteStudioPreset,
  exportStudioBundle,
  getStudioOverview,
  importStudioBundle,
  listPromptVersions,
  rollbackStudioPrompt,
  updateStudioPipelineConfig,
  updateStudioPrompt,
  upsertStudioPreset,
} from '../lib/api';
import { SectionCard } from '../components/ui/Primitives';

export function StudioView({
  onToast,
}: {
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'flow' | 'prompts' | 'presets' | 'bundle'>('flow');

  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview });
  const data = studioQ.data;

  // Stages & Channels state
  const [stages, setStages] = useState<Array<{ key: string; label: string; enabled: boolean }>>([]);
  const [channels, setChannels] = useState<Array<{ key: string; label: string; enabled: boolean; order: number }>>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  // Prompt Editor state
  const [selectedPromptKey, setSelectedPromptKey] = useState('header_asoc');
  const [promptContent, setPromptContent] = useState('');
  const [changeNote, setChangeNote] = useState('');

  // Preset creation
  const [newPresetId, setNewPresetId] = useState('');
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetGPU, setNewPresetGPU] = useState('a30');
  const [newPresetDesc, setNewPresetDesc] = useState('');
  const [importJson, setImportJson] = useState('');

  useEffect(() => {
    if (data?.pipelineConfigs?.stages) setStages(data.pipelineConfigs.stages);
    if (data?.pipelineConfigs?.delivery_channels) {
      setChannels([...data.pipelineConfigs.delivery_channels].sort((a, b) => a.order - b.order));
    }
  }, [data?.pipelineConfigs]);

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
      onToast('success', 'Konfigurasi pipeline tersimpan');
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
    mutationFn: (ver: number) => rollbackStudioPrompt(activePrompt!.key, ver, 'Rollback 1-klik dari Studio'),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['prompt-versions', activePrompt?.key] });
      onToast('success', `Rollback berhasil (disimpan sebagai v${res.prompt.currentVersion})`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Rollback gagal'),
  });

  const savePresetMut = useMutation({
    mutationFn: () =>
      upsertStudioPreset({
        id: newPresetId.trim() || `preset-${Date.now()}`,
        name: newPresetName.trim(),
        gpuHostId: newPresetGPU,
        description: newPresetDesc.trim(),
        isDefault: false,
        stages: {
          stage1: { enabled: true, model: 'hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M', temperature: 0.15, numCtx: 8192 },
          stage2: { enabled: true, model: 'hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest', temperature: 0.2, numCtx: 16384 },
          stage3: { enabled: true, model: 'qwen3.5:9b', temperature: 0.1, numCtx: 16384 },
        },
      }),
    onSuccess: () => {
      setNewPresetId('');
      setNewPresetName('');
      setNewPresetDesc('');
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['presets'] });
      onToast('success', 'AI Preset baru disimpan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menyimpan preset'),
  });

  const delPresetMut = useMutation({
    mutationFn: deleteStudioPreset,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['presets'] });
      onToast('success', 'Preset dihapus');
    },
  });

  const moveChannel = (from: number, to: number) => {
    if (to < 0 || to >= channels.length || from === to) return;
    const copy = [...channels];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    setChannels(copy.map((c, idx) => ({ ...c, order: idx + 1 })));
  };

  const handleExport = async () => {
    try {
      const bundle = await exportStudioBundle();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `diptera-v3-config-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('success', 'ConfigBundle JSON berhasil diekspor');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : 'Export gagal');
    }
  };

  const importMut = useMutation({
    mutationFn: () => importStudioBundle(JSON.parse(importJson)),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      onToast('success', `Import sukses (${JSON.stringify(r.imported)})`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'JSON bundle tidak valid'),
  });

  return (
    <div className="space-y-4">
      <SectionCard
        title="Pipeline & Prompt Studio (Admin)"
        subtitle="Atur alur stage, urutan drag-and-drop channel delivery, prompt versioning dengan 1-klik rollback, dan backup konfigurasi"
        action={
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['flow', 'Alur & Channel'],
                ['prompts', 'Prompt & Versi'],
                ['presets', 'AI Presets'],
                ['bundle', 'Export / Import'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                  tab === k
                    ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                    : 'bg-[var(--surface-2)] text-[var(--text-2)] border-[var(--line)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        }
      >
        {tab === 'flow' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--text-2)]">Tahap Pipeline</h3>
                <button
                  type="button"
                  onClick={() => saveCfgMut.mutate({ key: 'stages', value: stages })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                >
                  <Save className="w-3.5 h-3.5" />
                  Simpan Stage
                </button>
              </div>
              <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
                {stages.map((st, idx) => (
                  <label key={st.key} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs cursor-pointer">
                    <span>
                      <strong className="font-mono-tabular text-[var(--ws-accent-text)]">{idx + 1}.</strong>{' '}
                      <span className="font-semibold">{st.label}</span>{' '}
                      <span className="font-mono-tabular text-[11px] text-[var(--muted)]">({st.key})</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={st.enabled}
                      onChange={(e) =>
                        setStages((prev) =>
                          prev.map((x) => (x.key === st.key ? { ...x, enabled: e.target.checked } : x)),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wide text-[var(--text-2)]">
                  Urutan Channel Delivery (Drag &amp; Drop)
                </h3>
                <button
                  type="button"
                  onClick={() => saveCfgMut.mutate({ key: 'delivery_channels', value: channels })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                >
                  <Save className="w-3.5 h-3.5" />
                  Simpan Urutan
                </button>
              </div>
              <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
                {channels.map((ch, idx) => (
                  <div
                    key={ch.key}
                    draggable
                    onDragStart={() => setDragIdx(idx)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (dragIdx !== null) moveChannel(dragIdx, idx);
                      setDragIdx(null);
                    }}
                    className="px-3 py-2.5 flex items-center justify-between gap-2 text-xs bg-[var(--surface)] first:rounded-t-xl last:rounded-b-xl"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <GripVertical className="w-4 h-4 text-[var(--muted)] cursor-grab shrink-0" />
                      <span className="font-mono-tabular text-[11px] px-1.5 py-0.5 rounded bg-[var(--control)]">
                        #{ch.order}
                      </span>
                      <span className="font-semibold truncate">{ch.label}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => moveChannel(idx, idx - 1)}
                        className="p-1 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                        aria-label="Naikkan urutan"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveChannel(idx, idx + 1)}
                        className="p-1 rounded border border-[var(--line)] hover:bg-[var(--surface-hover)]"
                        aria-label="Turunkan urutan"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <input
                        type="checkbox"
                        checked={ch.enabled}
                        onChange={(e) =>
                          setChannels((prev) =>
                            prev.map((x) => (x.key === ch.key ? { ...x, enabled: e.target.checked } : x)),
                          )
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'prompts' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-4 space-y-2">
              <div className="text-xs font-bold text-[var(--text-2)]">Pilih Prompt / Template</div>
              <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] overflow-hidden">
                {(data?.promptTemplates ?? []).map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setSelectedPromptKey(p.key)}
                    className={`w-full text-left px-3 py-2.5 text-xs flex items-center justify-between gap-2 ${
                      activePrompt?.key === p.key
                        ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-semibold'
                        : 'bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <span className="truncate">{p.title}</span>
                    <span className="font-mono-tabular text-[11px] px-1.5 py-0.5 rounded bg-[var(--control)] shrink-0">
                      v{p.currentVersion}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="lg:col-span-8 space-y-3">
              {activePrompt && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-[var(--text)]">{activePrompt.title}</div>
                      <div className="text-[11px] font-mono-tabular text-[var(--muted)]">
                        Key: {activePrompt.key} · Versi aktif: v{activePrompt.currentVersion}
                      </div>
                    </div>
                  </div>

                  {activePrompt.variables?.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-[var(--muted)]">Variabel:</span>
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
                    rows={10}
                    value={promptContent}
                    onChange={(e) => setPromptContent(e.target.value)}
                    className="w-full p-3 rounded-xl border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
                  />

                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={changeNote}
                      onChange={(e) => setChangeNote(e.target.value)}
                      placeholder="Catatan perubahan versi..."
                      className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs"
                    />
                    <button
                      type="button"
                      disabled={savePromptMut.isPending}
                      onClick={() => savePromptMut.mutate()}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Simpan Versi Baru
                    </button>
                  </div>

                  <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-2)]">
                      <History className="w-3.5 h-3.5" />
                      Riwayat Versi &amp; Rollback 1-Klik
                    </div>
                    <div className="divide-y divide-[var(--line)] max-h-56 overflow-y-auto">
                      {(versionsQ.data?.items ?? []).map((ver) => (
                        <div key={ver.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <div className="font-mono-tabular font-semibold">
                              v{ver.versionNum}{' '}
                              <span className="font-sans font-normal text-[var(--muted)]">
                                — {ver.changeNote || 'Snapshot'} ({ver.updatedBy || 'system'})
                              </span>
                            </div>
                            <div className="text-[11px] font-mono-tabular text-[var(--muted)]">
                              {new Date(ver.createdAt).toLocaleString('id-ID')}
                            </div>
                          </div>
                          {ver.versionNum !== activePrompt.currentVersion && (
                            <button
                              type="button"
                              disabled={rollbackMut.isPending}
                              onClick={() => rollbackMut.mutate(ver.versionNum)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] font-semibold shrink-0"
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
        )}

        {tab === 'presets' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-bold text-[var(--text-2)]">AI Preset Terdaftar</div>
              <div className="space-y-2">
                {(data?.aiPresets ?? []).map((p) => (
                  <div key={p.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 flex items-start justify-between gap-2 text-xs">
                    <div>
                      <div className="font-bold text-[var(--text)]">
                        {p.name} <span className="font-mono-tabular text-[var(--ws-accent-text)]">({p.gpuHostId.toUpperCase()})</span>
                      </div>
                      <div className="text-[var(--muted)] mt-0.5">{p.description}</div>
                    </div>
                    {!p.isDefault && (
                      <button
                        type="button"
                        onClick={() => delPresetMut.mutate(p.id)}
                        className="p-1.5 rounded border border-[var(--rose-line)] text-[var(--rose)]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3">
              <div className="text-xs font-bold text-[var(--text)]">Tambah AI Preset Baru</div>
              <input
                type="text"
                placeholder="ID preset (misal: gtx-qwen-fast)"
                value={newPresetId}
                onChange={(e) => setNewPresetId(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
              />
              <input
                type="text"
                placeholder="Nama preset"
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs"
              />
              <select
                value={newPresetGPU}
                onChange={(e) => setNewPresetGPU(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs"
              >
                {(data?.gpuHosts ?? []).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.baseUrl})
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Deskripsi singkat"
                value={newPresetDesc}
                onChange={(e) => setNewPresetDesc(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs"
              />
              <button
                type="button"
                disabled={!newPresetName.trim() || savePresetMut.isPending}
                onClick={() => savePresetMut.mutate()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Simpan Preset
              </button>
            </div>
          </div>
        )}

        {tab === 'bundle' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3">
              <div className="text-xs font-bold text-[var(--text)]">Export ConfigBundle JSON (Bebas Secret)</div>
              <p className="text-xs text-[var(--muted)]">
                Ekspor GPUs, Presets, Workspace Profiles, Pipeline Configs, dan Prompt Templates tanpa kredensial rahasia.
              </p>
              <button
                type="button"
                onClick={() => void handleExport()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
              >
                <Download className="w-3.5 h-3.5" />
                Unduh ConfigBundle JSON
              </button>
            </div>

            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3">
              <div className="text-xs font-bold text-[var(--text)]">Import ConfigBundle JSON</div>
              <textarea
                rows={6}
                value={importJson}
                onChange={(e) => setImportJson(e.target.value)}
                placeholder='{"schemaVersion": "diptera.v3.config/1", ...}'
                className="w-full p-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular text-xs"
              />
              <button
                type="button"
                disabled={!importJson.trim() || importMut.isPending}
                onClick={() => importMut.mutate()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                Import Bundle
              </button>
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
