import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Download,
  ExternalLink,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ActorDetailPanel } from '../components/actor/ActorDetailPanel';
import { EmptyState, SectionCard, SeverityBadge, StatusPill } from '../components/ui/Primitives';
import { backfillActors, searchActor, searchActorsBatch, type ActorBatchSearchItem } from '../lib/api';

const MAX_BATCH = 50;

type BatchFilter = 'all' | 'malicious' | 'seen' | 'clean';
type SortKey = 'score' | 'cases' | 'normalized' | 'lastSeen';

function isValidIPv4WithOptionalCIDR(tok: string): boolean {
  const [ipPart, maskPart] = tok.split('/');
  if (tok.includes('/')) {
    const mask = Number(maskPart);
    if (!Number.isInteger(mask) || mask < 0 || mask > 32) return false;
  }
  const octets = ipPart.split('.');
  if (octets.length !== 4) return false;
  return octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) >= 0 && Number(o) <= 255);
}

function isLikelyIPv6WithOptionalCIDR(tok: string): boolean {
  if (!tok.includes(':')) return false;
  const [ipPart, maskPart] = tok.split('/');
  if (tok.includes('/')) {
    const mask = Number(maskPart);
    if (!Number.isInteger(mask) || mask < 0 || mask > 128) return false;
  }
  return /^[0-9a-fA-F:]+$/.test(ipPart) && ipPart.includes(':');
}

function extractActorTargets(raw: string): string[] {
  let clean = raw;
  for (let i = 0; i < 4; i++) {
    const next = clean
      .replace(/(\d{1,3})\s*\[\.\]\s*(\d{1,3})/g, '$1.$2')
      .replace(/([0-9a-fA-F]{1,4})\s*\[:\]\s*([0-9a-fA-F:]{0,4})/g, '$1:$2');
    if (next === clean) break;
    clean = next;
  }
  const tokens = clean.split(/[\s,;'"()<>|={}`]+/).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const orig of tokens) {
    let tok = orig.trim();
    if (tok.startsWith('[')) {
      const end = tok.indexOf(']');
      if (end > 1) {
        tok = tok.slice(1, end);
      }
    }
    tok = tok.replace(/^[\[\].,;"'()<>|]+|[\[\].,;"'()<>|]+$/g, '');
    if (tok.includes('.') && tok.includes(':')) {
      const idx = tok.lastIndexOf(':');
      const port = tok.slice(idx + 1);
      if (/^\d{1,5}$/.test(port)) {
        tok = tok.slice(0, idx);
      }
    }
    if (!isValidIPv4WithOptionalCIDR(tok) && !isLikelyIPv6WithOptionalCIDR(tok)) {
      continue;
    }
    const key = tok.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(tok);
    }
  }
  return out;
}

function scoreBadgeTone(score?: number, repSource?: string): string {
  if (repSource === 'private') return 'border-[var(--line)] bg-[var(--control)] text-[var(--text-2)]';
  if (repSource === 'cdn_edge') return 'border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]';
  if ((score ?? 0) >= 75) return 'border-[var(--rose-line)] bg-[var(--rose-bg)] text-[var(--rose)]';
  if ((score ?? 0) >= 25) return 'border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)]';
  return 'border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]';
}

export function ActorSearchView({
  initialQuery,
  isAdmin,
  onInspectRun,
  onToast,
}: {
  initialQuery?: string;
  isAdmin: boolean;
  onInspectRun: (runId: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [input, setInput] = useState(initialQuery || '');
  const [wsFilter, setWsFilter] = useState('all');

  const initialTargets = extractActorTargets(initialQuery || '');
  const [searchMode, setSearchMode] = useState<'single' | 'batch'>(initialTargets.length > 1 ? 'batch' : 'single');
  const [submittedSingle, setSubmittedSingle] = useState(initialTargets.length <= 1 ? (initialQuery || '') : '');
  const [submittedBatchRaw, setSubmittedBatchRaw] = useState(initialTargets.length > 1 ? (initialQuery || '') : '');

  const [selectedActor, setSelectedActor] = useState<string | null>(null);
  const [batchFilter, setBatchFilter] = useState<BatchFilter>('all');
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [sortDesc, setSortDesc] = useState(true);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const detailSectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialQuery) {
      setInput(initialQuery);
      const targets = extractActorTargets(initialQuery);
      if (targets.length > 1) {
        setSearchMode('batch');
        setSubmittedBatchRaw(initialQuery);
        setSubmittedSingle('');
        setSelectedActor(null);
      } else {
        setSearchMode('single');
        setSubmittedSingle(targets[0] || initialQuery);
        setSubmittedBatchRaw('');
        setSelectedActor(null);
      }
    }
  }, [initialQuery]);

  // Auto-grow flexible input up to 6 lines cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(168, Math.max(38, el.scrollHeight))}px`;
  }, [input]);

  const detectedTargets = useMemo(() => extractActorTargets(input), [input]);

  // Single-actor query (for 1 target directly, OR when clicking a row in multi-actor mode)
  const activeDetailQuery = searchMode === 'batch' ? selectedActor || '' : submittedSingle;
  const singleQ = useQuery({
    queryKey: ['actor-search', activeDetailQuery, wsFilter],
    queryFn: () => searchActor({ q: activeDetailQuery, workspace: wsFilter }),
    enabled: Boolean(activeDetailQuery.trim()),
  });

  // Multi-actor batch query
  const batchQ = useQuery({
    queryKey: ['actor-search-batch', submittedBatchRaw, wsFilter],
    queryFn: () => searchActorsBatch({ raw: submittedBatchRaw, workspace: wsFilter }),
    enabled: searchMode === 'batch' && Boolean(submittedBatchRaw.trim()),
  });

  const backfillMut = useMutation({
    mutationFn: backfillActors,
    onSuccess: (r) => {
      if (searchMode === 'batch') void batchQ.refetch();
      if (activeDetailQuery) void singleQ.refetch();
      onToast(
        'success',
        `Backfill selesai: ${r.result.scannedHistory} riwayat dipindai, ${r.result.insertedIndicators} indikator ditambahkan`,
      );
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Backfill gagal'),
  });

  const triggerSubmit = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    const targets = extractActorTargets(trimmed);
    if (targets.length >= 2) {
      setSearchMode('batch');
      setSubmittedBatchRaw(trimmed);
      setSubmittedSingle('');
      setSelectedActor(null);
      setBatchFilter('all');
    } else {
      setSearchMode('single');
      setSubmittedSingle(targets[0] || trimmed);
      setSubmittedBatchRaw('');
      setSelectedActor(null);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    triggerSubmit();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      triggerSubmit();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !input.includes('\n')) {
      e.preventDefault();
      triggerSubmit();
    }
  };

  const batchData = batchQ.data;

  const filteredBatchItems = useMemo(() => {
    const items = batchData?.items ?? [];
    const filtered = items.filter((it) => {
      const score = it.intel?.score ?? 0;
      const isMal = score > 0 && it.intel?.reputationSource !== 'cdn_edge';
      if (batchFilter === 'malicious') return isMal;
      if (batchFilter === 'seen') return it.totalMatches > 0;
      if (batchFilter === 'clean') return !isMal && it.totalMatches === 0;
      return true;
    });
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'score') {
        cmp = (a.intel?.score ?? 0) - (b.intel?.score ?? 0);
      } else if (sortKey === 'cases') {
        cmp = a.uniqueCases - b.uniqueCases || a.totalMatches - b.totalMatches;
      } else if (sortKey === 'lastSeen') {
        const ta = a.lastSeenAt ? new Date(a.lastSeenAt).getTime() : 0;
        const tb = b.lastSeenAt ? new Date(b.lastSeenAt).getTime() : 0;
        cmp = ta - tb;
      } else {
        cmp = a.normalized.localeCompare(b.normalized);
      }
      return sortDesc ? -cmp : cmp;
    });
  }, [batchData, batchFilter, sortKey, sortDesc]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDesc((v) => !v);
    } else {
      setSortKey(key);
      setSortDesc(key !== 'normalized');
    }
  };

  const selectActorRow = (item: ActorBatchSearchItem) => {
    setSelectedActor(item.normalized);
    window.setTimeout(() => {
      detailSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  };

  const selectedIndex = selectedActor
    ? filteredBatchItems.findIndex((it) => it.normalized === selectedActor)
    : -1;

  const selectedSummaryItem = selectedIndex >= 0 ? filteredBatchItems[selectedIndex] : undefined;

  const copySummaryMarkdown = async () => {
    if (filteredBatchItems.length === 0) return;
    const lines = [
      '| IP / CIDR | Abuse Score | Negara / ISP | Case Diptera | Hit | Tenant | Verdict | Last Seen |',
      '| :--- | :---: | :--- | :---: | :---: | :--- | :--- | :--- |',
      ...filteredBatchItems.map((it) => {
        const sc = it.intel ? `${it.intel.score}%` : '-';
        const geo = it.intel ? `${it.intel.country || '-'} (${it.intel.isp || it.intel.asn || '-'})` : '-';
        const tens = it.tenantsSeen.length > 0 ? it.tenantsSeen.join(', ') : '-';
        const verdict = [it.dominantSeverity, it.dominantClassification].filter(Boolean).join(' · ') || '-';
        const seen = it.lastSeenAt ? new Date(it.lastSeenAt).toLocaleString('id-ID') : '-';
        return `| ${it.normalized} | ${sc} | ${geo.replace(/\|/g, '/')} | ${it.uniqueCases} | ${it.totalMatches} | ${tens} | ${verdict} | ${seen} |`;
      }),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onToast('success', `${filteredBatchItems.length} ringkasan aktor disalin dalam format Markdown`);
    } catch {
      onToast('error', 'Gagal menyalin ringkasan ke clipboard');
    }
  };

  const exportSummaryCSV = () => {
    if (filteredBatchItems.length === 0) return;
    const csvEsc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [
      ['IP / CIDR', 'Tipe', 'Abuse Score', 'Sumber Intel', 'Negara', 'ASN', 'ISP', 'Case Unik', 'Total Hit', 'Tenant', 'Severity', 'Klasifikasi', 'Terakhir Terlihat'],
      ...filteredBatchItems.map((it) => [
        it.normalized,
        it.queryType,
        it.intel?.score ?? '',
        it.intel?.reputationSource ?? '',
        it.intel?.country ?? '',
        it.intel?.asn ?? '',
        it.intel?.isp ?? '',
        it.uniqueCases,
        it.totalMatches,
        it.tenantsSeen.join('; '),
        it.dominantSeverity ?? '',
        it.dominantClassification ?? '',
        it.lastSeenAt ? new Date(it.lastSeenAt).toISOString() : '',
      ]),
    ];
    const csvContent = rows.map((r) => r.map(csvEsc).join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diptera-actors-summary-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('success', 'Ringkasan aktor diekspor ke CSV');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Cari Actor</h1>
        {isAdmin && (
          <button
            type="button"
            disabled={backfillMut.isPending}
            onClick={() => backfillMut.mutate()}
            className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
          >
            <Database className="w-3.5 h-3.5" />
            {backfillMut.isPending ? 'Memindai...' : 'Backfill Riwayat'}
          </button>
        )}
      </div>

      {/* Flexible Single / Multi-IP Search Bar */}
      <SectionCard>
        <form onSubmit={onSubmit} className="space-y-2.5">
          <div className="flex flex-wrap items-start gap-2.5">
            <div className="relative flex-1 min-w-[260px]">
              <Search className="w-4 h-4 text-[var(--muted)] absolute left-3 top-2.5" />
              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Masukkan 1 IP, daftar beberapa IP/CIDR (pisah baris baru/koma/spasi), atau tempel potongan log... (maks 50)"
                className="w-full min-h-[38px] max-h-[168px] pl-9 pr-3 py-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-sm text-[var(--text)] resize-y leading-snug"
              />
            </div>
            <select
              value={wsFilter}
              onChange={(e) => setWsFilter(e.target.value)}
              className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-semibold"
            >
              <option value="all">Semua Workspace</option>
              <option value="asoc">ASOC</option>
              <option value="soc">SOC</option>
            </select>
            <button
              type="submit"
              disabled={!input.trim()}
              className="h-[38px] px-4 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-50"
            >
              {detectedTargets.length > 1
                ? `Cari ${Math.min(MAX_BATCH, detectedTargets.length)} Actor`
                : 'Cari Actor'}
            </button>
            {input.trim() && (
              <button
                type="button"
                onClick={() => {
                  setInput('');
                  setSubmittedSingle('');
                  setSubmittedBatchRaw('');
                  setSelectedActor(null);
                }}
                title="Bersihkan input"
                className="h-[38px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-[var(--muted)] hover:text-[var(--text)]"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
            <div>
              {detectedTargets.length > 1 ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] font-medium">
                  {Math.min(MAX_BATCH, detectedTargets.length)} target IP/CIDR unik terdeteksi · Mode Ringkasan Singkat
                  {detectedTargets.length > MAX_BATCH && (
                    <span className="text-[var(--amber)] font-semibold">
                      ({detectedTargets.length - MAX_BATCH} ekstra dilewati, maks {MAX_BATCH})
                    </span>
                  )}
                </span>
              ) : (
                <span>
                  Mendukung pencarian tunggal maupun banyak IP sekaligus (baris baru, koma, spasi, atau paste log mentah · Ctrl+Enter untuk cari).
                </span>
              )}
            </div>
          </div>
        </form>
      </SectionCard>

      {/* MULTI-ACTOR BATCH SUMMARY MODE */}
      {searchMode === 'batch' ? (
        <div className="space-y-4">
          {batchQ.isError && (
            <div className="rounded-xl border border-[var(--rose-line)] bg-[var(--rose-bg)] p-4 text-xs text-[var(--rose)]">
              {batchQ.error instanceof Error ? batchQ.error.message : 'Pencarian batch actor gagal'}
            </div>
          )}

          {batchData && batchData.truncatedCount > 0 && (
            <div className="rounded-xl border border-[var(--amber-line)] bg-[var(--amber-bg)] px-4 py-2.5 text-xs text-[var(--amber)] font-medium">
              Hanya {MAX_BATCH} target IP/CIDR pertama yang diproses ({batchData.truncatedCount} target tambahan dilewati).
            </div>
          )}

          {/* Mini KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-3.5 shadow-[var(--shadow)]">
              <div className="text-xs text-[var(--muted)]">Target Diperiksa</div>
              <div className="text-2xl font-bold font-mono-tabular text-[var(--text)] mt-0.5">
                {batchQ.isLoading ? '...' : batchData?.totals.totalTargets ?? 0}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-3.5 shadow-[var(--shadow)]">
              <div className="text-xs text-[var(--muted)]">Malicious (Score &gt; 0)</div>
              <div className="text-2xl font-bold font-mono-tabular text-[var(--rose)] mt-0.5">
                {batchQ.isLoading ? '...' : batchData?.totals.maliciousCount ?? 0}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-3.5 shadow-[var(--shadow)]">
              <div className="text-xs text-[var(--muted)]">Pernah Tercatat di Diptera</div>
              <div className="text-2xl font-bold font-mono-tabular text-[var(--ws-accent-text)] mt-0.5">
                {batchQ.isLoading ? '...' : batchData?.totals.seenInDipteraCount ?? 0}
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface)] border border-[var(--line)] p-3.5 shadow-[var(--shadow)]">
              <div className="text-xs text-[var(--muted)]">Total Case Terkait</div>
              <div className="text-2xl font-bold font-mono-tabular text-[var(--text)] mt-0.5">
                {batchQ.isLoading ? '...' : batchData?.totals.totalUniqueCases ?? 0}
              </div>
            </div>
          </div>

          {/* Compact Summary Table Card */}
          <SectionCard
            noPadding
            title={`Ringkasan Multi-Actor (${filteredBatchItems.length}${batchData ? ` / ${batchData.items.length}` : ''})`}
            subtitle="Klik salah satu baris untuk membuka analitik lengkap, distribusi tenant, dan riwayat case aktor tersebut"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)] text-xs">
                  {(
                    [
                      { k: 'all', label: 'Semua' },
                      { k: 'malicious', label: 'Malicious' },
                      { k: 'seen', label: 'Ada di Diptera' },
                      { k: 'clean', label: 'Clean' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setBatchFilter(f.k)}
                      className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                        batchFilter === f.k
                          ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={filteredBatchItems.length === 0}
                  onClick={() => void copySummaryMarkdown()}
                  className="h-[30px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)] disabled:opacity-45"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Salin Ringkasan
                </button>
                <button
                  type="button"
                  disabled={filteredBatchItems.length === 0}
                  onClick={exportSummaryCSV}
                  className="h-[30px] inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-medium text-[var(--text-2)] disabled:opacity-45"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
              </div>
            }
          >
            {batchQ.isLoading ? (
              <div className="p-8 text-center text-xs font-mono-tabular text-[var(--muted)]">
                Memeriksa reputasi IP &amp; mencocokkan riwayat Diptera...
              </div>
            ) : filteredBatchItems.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Search className="w-5 h-5" />}
                  title="Tidak ada aktor yang sesuai filter"
                  description="Ubah filter di kanan atas atau masukkan daftar IP baru."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-left text-[var(--muted)]">
                      <th className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => toggleSort('normalized')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-[var(--text)]"
                        >
                          IP / CIDR
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('score')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-[var(--text)]"
                        >
                          Abuse Score
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">Negara &amp; ASN / ISP</th>
                      <th className="py-3 px-3">
                        <button
                          type="button"
                          onClick={() => toggleSort('cases')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-[var(--text)]"
                        >
                          Diptera (Case / Hit)
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-3 px-3">Tenant Terdampak</th>
                      <th className="py-3 px-3">Severity / Verdict</th>
                      <th className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => toggleSort('lastSeen')}
                          className="inline-flex items-center gap-1 font-semibold hover:text-[var(--text)]"
                        >
                          Terakhir Terlihat
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--line)]">
                    {filteredBatchItems.map((it) => {
                      const active = selectedActor === it.normalized;
                      return (
                        <tr
                          key={it.normalized}
                          onClick={() => selectActorRow(it)}
                          className={`cursor-pointer transition-colors ${
                            active
                              ? 'bg-[var(--ws-accent-soft)]'
                              : 'hover:bg-[var(--surface-hover)]'
                          }`}
                        >
                          <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-[var(--text)]">{it.normalized}</span>
                              {active && (
                                <span className="px-1.5 py-0.5 rounded bg-[var(--ws-accent)] text-white text-[10px] font-sans font-semibold">
                                  Detail Aktif
                                </span>
                              )}
                              {it.neuropetraUrl && (
                                <a
                                  href={it.neuropetraUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Buka di Neuropetra"
                                  className="text-[var(--muted)] hover:text-[var(--ws-accent-text)]"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                            <div className="text-[11px] uppercase text-[var(--muted)]">{it.queryType}</div>
                          </td>

                          <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                            {it.intel ? (
                              <span
                                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border font-bold ${scoreBadgeTone(
                                  it.intel.score,
                                  it.intel.reputationSource,
                                )}`}
                              >
                                {it.intel.score}%
                                <span className="font-normal opacity-80 text-[10px]">
                                  {it.intel.reputationSource}
                                </span>
                              </span>
                            ) : (
                              <span className="text-[var(--muted)]">-</span>
                            )}
                          </td>

                          <td className="py-2.5 px-3 max-w-[220px]">
                            <div className="font-semibold text-[var(--text)] truncate">
                              {it.intel?.country || '-'}
                            </div>
                            <div className="text-[11px] font-mono-tabular text-[var(--muted)] truncate">
                              {it.intel?.isp || it.intel?.asn || '-'}
                            </div>
                          </td>

                          <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                            {it.totalMatches > 0 ? (
                              <span>
                                <strong className="text-[var(--ws-accent-text)]">{it.uniqueCases} Case</strong>{' '}
                                <span className="text-[var(--muted)]">({it.totalMatches} hit)</span>
                              </span>
                            ) : (
                              <span className="text-[var(--muted)]">0 Case</span>
                            )}
                          </td>

                          <td className="py-2.5 px-3">
                            {it.tenantsSeen.length === 0 ? (
                              <span className="text-[var(--muted)]">-</span>
                            ) : (
                              <div className="flex flex-wrap gap-1 max-w-[200px]">
                                {it.tenantsSeen.slice(0, 3).map((t) => (
                                  <span
                                    key={t}
                                    className="px-1.5 py-0.5 rounded bg-[var(--control)] border border-[var(--line)] font-mono-tabular text-[11px] uppercase text-[var(--text-2)]"
                                  >
                                    {t}
                                  </span>
                                ))}
                                {it.tenantsSeen.length > 3 && (
                                  <span className="text-[11px] font-mono-tabular text-[var(--muted)]">
                                    +{it.tenantsSeen.length - 3}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {it.dominantSeverity ? (
                                <SeverityBadge severity={it.dominantSeverity} />
                              ) : (
                                <span className="text-[var(--muted)]">-</span>
                              )}
                              {it.dominantClassification && (
                                <StatusPill status={it.dominantClassification} label={it.dominantClassification} />
                              )}
                            </div>
                          </td>

                          <td className="py-2.5 px-4 font-mono-tabular text-xs text-[var(--muted)] whitespace-nowrap">
                            {it.lastSeenAt ? new Date(it.lastSeenAt).toLocaleString('id-ID') : '-'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>

          {/* Split Detail Panel Below Table when an Actor Row is Clicked */}
          {selectedActor && (
            <div ref={detailSectionRef} className="space-y-4 pt-2">
              <div className="rounded-xl border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-bold uppercase tracking-wider text-[var(--ws-accent-text)]">
                    Detail Aktor Terpilih
                  </span>
                  <span className="px-2.5 py-0.5 rounded-lg bg-[var(--surface)] border border-[var(--ws-accent-line)] font-mono-tabular text-sm font-bold text-[var(--text)]">
                    {selectedActor}
                  </span>
                  {selectedIndex >= 0 && (
                    <span className="text-xs font-mono-tabular text-[var(--muted)]">
                      ({selectedIndex + 1} / {filteredBatchItems.length})
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedIndex > 0 && (
                    <button
                      type="button"
                      onClick={() => selectActorRow(filteredBatchItems[selectedIndex - 1])}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text)]"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      Sebelumnya
                    </button>
                  )}
                  {selectedIndex >= 0 && selectedIndex < filteredBatchItems.length - 1 && (
                    <button
                      type="button"
                      onClick={() => selectActorRow(filteredBatchItems[selectedIndex + 1])}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text)]"
                    >
                      Berikutnya
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {selectedSummaryItem?.neuropetraUrl && (
                    <a
                      href={selectedSummaryItem.neuropetraUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
                    >
                      Neuropetra
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedActor(null)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-semibold text-[var(--text-2)]"
                  >
                    <X className="w-3.5 h-3.5" />
                    Tutup Detail
                  </button>
                </div>
              </div>

              <ActorDetailPanel
                data={singleQ.data}
                isLoading={singleQ.isLoading}
                isError={singleQ.isError}
                error={singleQ.error}
                onInspectRun={onInspectRun}
                onToast={onToast}
              />
            </div>
          )}
        </div>
      ) : (
        /* SINGLE ACTOR MODE (exact full view parity) */
        <ActorDetailPanel
          data={singleQ.data}
          isLoading={Boolean(submittedSingle.trim()) && singleQ.isLoading}
          isError={singleQ.isError}
          error={singleQ.error}
          onInspectRun={onInspectRun}
          onToast={onToast}
        />
      )}
    </div>
  );
}
