import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus, RefreshCw, Save, Sparkles, Star, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  deleteStudioPreset,
  discoverGPUModels,
  upsertStudioPreset,
  type AiPresetItem,
  type GpuHostSummary,
} from '../../lib/api';
import { SectionCard } from '../ui/Primitives';

export interface PresetStageSpec {
  enabled: boolean;
  model: string;
  temperature: number;
  numCtx: number;
  numPredict: number;
  jsonMode: boolean;
  stripThinkTags: boolean;
  think: boolean;
}

const DEFAULT_STAGES: Record<'stage1' | 'stage2' | 'stage3', PresetStageSpec> = {
  stage1: {
    enabled: true,
    model: 'hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M',
    temperature: 0.15,
    numCtx: 8192,
    numPredict: 2048,
    jsonMode: false,
    stripThinkTags: true,
    think: false,
  },
  stage2: {
    enabled: true,
    model: 'hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest',
    temperature: 0.2,
    numCtx: 16384,
    numPredict: 4096,
    jsonMode: true,
    stripThinkTags: true,
    think: true,
  },
  stage3: {
    enabled: true,
    model: 'qwen3.5:9b',
    temperature: 0.1,
    numCtx: 16384,
    numPredict: 6144,
    jsonMode: true,
    stripThinkTags: true,
    think: false,
  },
};

function shortModelLabel(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return '-';
  const tail = s.includes('/') ? s.split('/').pop() || s : s;
  return tail.length > 34 ? `${tail.slice(0, 31)}...` : tail;
}

export function buildAutoPresetDescription(
  stages: Record<'stage1' | 'stage2' | 'stage3', PresetStageSpec>,
): string {
  const parts: string[] = [];
  (['stage1', 'stage2', 'stage3'] as const).forEach((k, idx) => {
    const st = stages[k];
    parts.push(st.enabled ? `S${idx + 1}: ${shortModelLabel(st.model)}` : `S${idx + 1}: Nonaktif`);
  });
  return parts.join(' · ');
}

function normalizeStagesFromPreset(
  raw?: AiPresetItem['stages'],
): Record<'stage1' | 'stage2' | 'stage3', PresetStageSpec> {
  const norm = (k: 'stage1' | 'stage2' | 'stage3'): PresetStageSpec => {
    const src = raw?.[k];
    const fb = DEFAULT_STAGES[k];
    return {
      enabled: src?.enabled ?? fb.enabled,
      model: src?.model || fb.model,
      temperature: typeof src?.temperature === 'number' ? src.temperature : fb.temperature,
      numCtx: typeof src?.numCtx === 'number' && src.numCtx > 0 ? src.numCtx : fb.numCtx,
      numPredict: typeof src?.numPredict === 'number' && src.numPredict > 0 ? src.numPredict : fb.numPredict,
      jsonMode: typeof src?.jsonMode === 'boolean' ? src.jsonMode : fb.jsonMode,
      stripThinkTags: typeof src?.stripThinkTags === 'boolean' ? src.stripThinkTags : fb.stripThinkTags,
      think: typeof src?.think === 'boolean' ? src.think : fb.think,
    };
  };
  return {
    stage1: norm('stage1'),
    stage2: norm('stage2'),
    stage3: norm('stage3'),
  };
}

export function AIPresetManager({
  gpuHosts,
  presets,
  initialGpuId,
  onToast,
}: {
  gpuHosts: GpuHostSummary[];
  presets: AiPresetItem[];
  initialGpuId?: string;
  onToast: (kind: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const defaultGpuId = initialGpuId || gpuHosts[0]?.id || 'a30';

  const [gpuFilter, setGpuFilter] = useState<string>(initialGpuId || 'all');
  const [editingId, setEditingId] = useState('');
  const [name, setName] = useState('');
  const [gpuHostId, setGpuHostId] = useState(defaultGpuId);
  const [desc, setDesc] = useState(() => buildAutoPresetDescription(DEFAULT_STAGES));
  const [descManuallyEdited, setDescManuallyEdited] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [stages, setStages] = useState<Record<'stage1' | 'stage2' | 'stage3', PresetStageSpec>>(DEFAULT_STAGES);

  useEffect(() => {
    if (initialGpuId && !editingId) {
      setGpuHostId(initialGpuId);
      setGpuFilter(initialGpuId);
    }
  }, [initialGpuId, editingId]);

  const discoverQ = useQuery({
    queryKey: ['gpu-models', gpuHostId],
    queryFn: () => discoverGPUModels(gpuHostId),
    enabled: Boolean(gpuHostId),
    staleTime: 30_000,
  });

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['studio-overview'] });
    void qc.invalidateQueries({ queryKey: ['meta'] });
  };

  const resetForm = (targetGpu = gpuFilter !== 'all' ? gpuFilter : defaultGpuId) => {
    setEditingId('');
    setName('');
    setGpuHostId(targetGpu);
    setStages(DEFAULT_STAGES);
    setDesc(buildAutoPresetDescription(DEFAULT_STAGES));
    setDescManuallyEdited(false);
    setIsDefault(false);
  };

  const updateStageField = (
    sk: 'stage1' | 'stage2' | 'stage3',
    patch: Partial<PresetStageSpec>,
  ) => {
    setStages((prev) => {
      const next = {
        ...prev,
        [sk]: { ...prev[sk], ...patch },
      };
      const prevAuto = buildAutoPresetDescription(prev);
      if (!descManuallyEdited || !desc.trim() || desc.trim() === prevAuto) {
        setDesc(buildAutoPresetDescription(next));
      }
      return next;
    });
  };

  const loadForEdit = (p: AiPresetItem) => {
    const normStages = normalizeStagesFromPreset(p.stages);
    const trimmedDesc = (p.description || '').trim();
    const autoDesc = buildAutoPresetDescription(normStages);
    setEditingId(p.id);
    setName(p.name);
    setGpuHostId(p.gpuHostId);
    setStages(normStages);
    setDesc(trimmedDesc || autoDesc);
    setDescManuallyEdited(Boolean(trimmedDesc && trimmedDesc !== autoDesc));
    setIsDefault(p.isDefault);
  };

  const duplicatePreset = (p: AiPresetItem) => {
    const normStages = normalizeStagesFromPreset(p.stages);
    setEditingId('');
    setName(`${p.name} (Salinan)`);
    setGpuHostId(p.gpuHostId);
    setStages(normStages);
    setDesc((p.description || '').trim() || buildAutoPresetDescription(normStages));
    setDescManuallyEdited(Boolean((p.description || '').trim()));
    setIsDefault(false);
  };

  const saveMut = useMutation({
    mutationFn: (payload: AiPresetItem) => upsertStudioPreset(payload),
    onSuccess: (res) => {
      onToast('success', `Preset "${res.preset.name}" tersimpan`);
      invalidateAll();
      resetForm(res.preset.gpuHostId);
    },
    onError: (e) => onToast('error', `Gagal menyimpan preset: ${String(e)}`),
  });

  const delMut = useMutation({
    mutationFn: (id: string) => deleteStudioPreset(id),
    onSuccess: (_, deletedId) => {
      onToast('info', 'Preset AI dihapus');
      invalidateAll();
      if (editingId === deletedId) {
        resetForm();
      }
    },
    onError: (e) => onToast('error', `Gagal menghapus preset: ${String(e)}`),
  });

  const visiblePresets = useMemo(() => {
    if (gpuFilter === 'all') return presets;
    return presets.filter((p) => p.gpuHostId.toLowerCase() === gpuFilter.toLowerCase());
  }, [presets, gpuFilter]);

  const discoveredModels = discoverQ.data?.models ?? [];

  const handleSave = () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      onToast('error', 'Nama preset wajib diisi');
      return;
    }
    const finalDesc = desc.trim() || buildAutoPresetDescription(stages);
    saveMut.mutate({
      id: editingId,
      name: trimmedName,
      gpuHostId,
      description: finalDesc,
      stages,
      isDefault,
    });
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <SectionCard
        className="xl:col-span-5"
        title="Daftar Preset Model AI"
        subtitle="Tambah, edit deskripsi & model, duplikat, atau tentukan default per GPU"
        action={
          <button
            type="button"
            onClick={() => resetForm()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            Preset Baru
          </button>
        }
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setGpuFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                gpuFilter === 'all'
                  ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                  : 'bg-[var(--surface-2)] text-[var(--muted)] border-[var(--line)]'
              }`}
            >
              Semua ({presets.length})
            </button>
            {gpuHosts.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => {
                  setGpuFilter(g.id);
                  if (!editingId) setGpuHostId(g.id);
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                  gpuFilter.toLowerCase() === g.id.toLowerCase()
                    ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                    : 'bg-[var(--surface-2)] text-[var(--muted)] border-[var(--line)]'
                }`}
              >
                {g.id.toUpperCase()}
              </button>
            ))}
          </div>

          {visiblePresets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--line-strong)] p-4 text-xs text-[var(--muted)] text-center">
              Belum ada preset AI untuk filter ini. Klik <strong>Preset Baru</strong> untuk membuat.
            </div>
          ) : (
            <div className="space-y-2.5">
              {visiblePresets.map((p) => {
                const isEditing = editingId === p.id;
                const norm = normalizeStagesFromPreset(p.stages);
                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border p-3 space-y-2 text-xs transition-colors ${
                      isEditing
                        ? 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)]'
                        : 'border-[var(--line)] bg-[var(--surface-2)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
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
                        <div className="text-[var(--text-2)] leading-relaxed">
                          {p.description?.trim() ? p.description : buildAutoPresetDescription(norm)}
                        </div>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {(['stage1', 'stage2', 'stage3'] as const).map((sk, idx) => (
                            <span
                              key={sk}
                              className={`font-mono-tabular text-[11px] px-1.5 py-0.5 rounded border ${
                                norm[sk].enabled
                                  ? 'bg-[var(--surface)] border-[var(--line)] text-[var(--text-2)]'
                                  : 'bg-[var(--control)] border-[var(--line)] text-[var(--muted)] line-through'
                              }`}
                            >
                              S{idx + 1}: {shortModelLabel(norm[sk].model)}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => loadForEdit(p)}
                        className="px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] font-medium"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => duplicatePreset(p)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] font-medium"
                      >
                        <Copy className="w-3 h-3" />
                        Duplikat
                      </button>
                      {!p.isDefault && (
                        <button
                          type="button"
                          disabled={saveMut.isPending}
                          onClick={() => saveMut.mutate({ ...p, isDefault: true })}
                          className="px-2.5 py-1 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-medium"
                        >
                          Jadikan Default {p.gpuHostId.toUpperCase()}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={delMut.isPending}
                        onClick={() => {
                          if (window.confirm(`Hapus preset "${p.name}"?`)) delMut.mutate(p.id);
                        }}
                        aria-label={`Hapus preset ${p.name}`}
                        className="px-2.5 py-1 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)] ml-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SectionCard>

      <SectionCard
        className="xl:col-span-7"
        title={editingId ? `Edit Preset: ${name || editingId}` : 'Buat Preset Model AI Baru'}
        action={
          editingId && (
            <button
              type="button"
              onClick={() => resetForm(gpuHostId)}
              className="text-xs text-[var(--muted)] hover:text-[var(--text)]"
            >
              Batal Edit
            </button>
          )
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[var(--text-2)] mb-1">Nama Preset</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="mis. A30 Deep Reasoning v2"
                className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--text)]"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--text-2)] mb-1">Target GPU Host</label>
              <select
                value={gpuHostId}
                onChange={(e) => setGpuHostId(e.target.value)}
                className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--text)]"
              >
                {(gpuHosts.length > 0 ? gpuHosts : [{ id: 'a30', name: 'A30' }]).map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.id.toUpperCase()})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="font-medium text-[var(--text-2)]">Deskripsi Preset (Editable &amp; Dinamis)</label>
              <button
                type="button"
                onClick={() => {
                  setDesc(buildAutoPresetDescription(stages));
                  setDescManuallyEdited(false);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ws-accent-text)] hover:underline"
              >
                <Sparkles className="w-3 h-3" />
                Sinkronkan dari Model Terpilih
              </button>
            </div>
            <input
              type="text"
              value={desc}
              onChange={(e) => {
                setDesc(e.target.value);
                setDescManuallyEdited(true);
              }}
              placeholder="Deskripsi fungsi & susunan model preset..."
              className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-[var(--text)]"
            />
          </div>

          <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="font-mono-tabular text-[var(--text-2)]">
              {discoverQ.isFetching
                ? `Memindai model di Ollama (${gpuHostId.toUpperCase()})...`
                : discoverQ.data?.reachable
                  ? `${discoveredModels.length} model tersedia di Ollama (${gpuHostId.toUpperCase()}) · VRAM aktif: ${discoverQ.data.loadedVram.length}`
                  : `Ollama (${gpuHostId.toUpperCase()}) tidak terjangkau atau belum di-scan — input manual tetap bisa digunakan`}
            </div>
            <button
              type="button"
              onClick={() => void discoverQ.refetch()}
              className="inline-flex items-center gap-1 font-semibold text-[var(--ws-accent-text)] hover:underline"
            >
              <RefreshCw className={`w-3 h-3 ${discoverQ.isFetching ? 'animate-spin' : ''}`} />
              Scan Ollama
            </button>
          </div>

          <div className="space-y-2.5">
            {(['stage1', 'stage2', 'stage3'] as const).map((sk, idx) => {
              const st = stages[sk];
              const stageTitle =
                idx === 0
                  ? 'Tahap 1 — Triase IoC & Log'
                  : idx === 1
                    ? 'Tahap 2 — Investigasi & Struktur JSON'
                    : 'Tahap 3 — Auditor & Editorial CSIRT';
              const modelOpts = Array.from(new Set([st.model, ...discoveredModels].filter(Boolean)));
              return (
                <div
                  key={sk}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[var(--text)]">{stageTitle}</span>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={st.enabled}
                          onChange={(e) => updateStageField(sk, { enabled: e.target.checked })}
                        />
                        <span>Aktif</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer" title="Aktifkan Structured JSON Schema">
                        <input
                          type="checkbox"
                          checked={st.jsonMode}
                          onChange={(e) => updateStageField(sk, { jsonMode: e.target.checked })}
                        />
                        <span>JSON Mode</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer" title="Hapus blok <think> pada output">
                        <input
                          type="checkbox"
                          checked={st.stripThinkTags}
                          onChange={(e) => updateStageField(sk, { stripThinkTags: e.target.checked })}
                        />
                        <span>Strip Think</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer" title="Aktifkan parameter reasoning/thinking Ollama">
                        <input
                          type="checkbox"
                          checked={st.think}
                          onChange={(e) => updateStageField(sk, { think: e.target.checked })}
                        />
                        <span>Thinking</span>
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                    <div className="md:col-span-6 space-y-1">
                      <label className="block text-[11px] text-[var(--muted)]">Model Ollama (Pilih atau ketik manual)</label>
                      {discoveredModels.length > 0 && (
                        <select
                          value={modelOpts.includes(st.model) ? st.model : ''}
                          onChange={(e) => {
                            if (e.target.value) updateStageField(sk, { model: e.target.value });
                          }}
                          className="w-full h-[34px] px-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular mb-1"
                        >
                          {modelOpts.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      )}
                      <input
                        type="text"
                        value={st.model}
                        onChange={(e) => updateStageField(sk, { model: e.target.value })}
                        placeholder="Nama tag model Ollama"
                        className="w-full h-[34px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[11px] text-[var(--muted)] mb-1">Temp</label>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        max="2"
                        value={st.temperature}
                        onChange={(e) =>
                          updateStageField(sk, { temperature: Number.parseFloat(e.target.value) || 0 })
                        }
                        className="w-full h-[34px] px-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[11px] text-[var(--muted)] mb-1">num_ctx</label>
                      <input
                        type="number"
                        step="1024"
                        min="1024"
                        value={st.numCtx}
                        onChange={(e) =>
                          updateStageField(sk, { numCtx: Number.parseInt(e.target.value, 10) || 4096 })
                        }
                        className="w-full h-[34px] px-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[11px] text-[var(--muted)] mb-1">num_predict</label>
                      <input
                        type="number"
                        step="512"
                        min="256"
                        value={st.numPredict}
                        onChange={(e) =>
                          updateStageField(sk, { numPredict: Number.parseInt(e.target.value, 10) || 2048 })
                        }
                        className="w-full h-[34px] px-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
              />
              <span>Jadikan preset default untuk GPU {gpuHostId.toUpperCase()}</span>
            </label>
            <button
              type="button"
              disabled={!name.trim() || saveMut.isPending}
              onClick={handleSave}
              className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] font-semibold disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {saveMut.isPending ? 'Menyimpan...' : editingId ? 'Simpan Perubahan Preset' : 'Buat Preset Baru'}
            </button>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
