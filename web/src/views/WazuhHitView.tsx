import { useMutation } from '@tanstack/react-query';
import { Activity, PlugZap, Search } from 'lucide-react';
import { useState } from 'react';
import { getWazuhHits, testWazuh, type WazuhHitsResponse } from '../lib/api';
import { SectionCard } from '../components/ui/Primitives';

export function WazuhHitView({
  onToast,
}: {
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(`${today} 00:00:00`);
  const [to, setTo] = useState(`${today} 23:59:59`);
  const [severities, setSeverities] = useState<string[]>(['medium', 'high', 'critical']);
  const [agentFilter, setAgentFilter] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [result, setResult] = useState<WazuhHitsResponse | null>(null);

  const testMut = useMutation({
    mutationFn: () => testWazuh(),
    onSuccess: (r) => onToast('success', `Koneksi Wazuh OK (${r.totalHits ?? 0} total hits pada ${r.indexPattern ?? 'index'})`),
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Koneksi Wazuh gagal'),
  });

  const hitsMut = useMutation({
    mutationFn: () =>
      getWazuhHits({
        from,
        to,
        severities,
        agentFilter: agentFilter.trim(),
        ruleId: ruleId.trim(),
      }),
    onSuccess: (r) => {
      setResult(r);
      onToast('success', `Total agregasi: ${r.total.toLocaleString('id-ID')} hits`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Query Wazuh Hit gagal'),
  });

  const toggleSev = (sev: string) => {
    setSeverities((prev) => (prev.includes(sev) ? prev.filter((x) => x !== sev) : [...prev, sev]));
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title="Wazuh Hit Counter (Aggregation-Only)"
        subtitle="Hitung jumlah alert lintas 6 tenant Indexer secara aman (size=0 tanpa menarik raw log)"
        action={
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testMut.isPending}
              onClick={() => testMut.mutate()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs font-semibold"
            >
              <PlugZap className="w-3.5 h-3.5" />
              Test Koneksi
            </button>
            <button
              type="button"
              disabled={hitsMut.isPending}
              onClick={() => hitsMut.mutate()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
            >
              <Search className="w-3.5 h-3.5" />
              {hitsMut.isPending ? 'Menghitung...' : 'Hitung Hit'}
            </button>
          </div>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <label className="space-y-1">
            <span className="text-xs font-semibold text-[var(--text-2)]">Dari (WIB)</span>
            <input
              type="text"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-[var(--text-2)]">Sampai (WIB)</span>
            <input
              type="text"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-[var(--text-2)]">Filter Agent (Opsional)</span>
            <input
              type="text"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              placeholder="web-prod"
              className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
          </label>
          <label className="space-y-1">
            <span className="text-xs font-semibold text-[var(--text-2)]">Filter Rule ID (Opsional)</span>
            <input
              type="text"
              value={ruleId}
              onChange={(e) => setRuleId(e.target.value)}
              placeholder="31103"
              className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-[var(--text-2)]">Severity:</span>
          {(['low', 'medium', 'high', 'critical'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => toggleSev(s)}
              className={`px-2.5 py-1 rounded-full border font-mono-tabular uppercase ${
                severities.includes(s)
                  ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)] font-semibold'
                  : 'bg-[var(--surface-2)] text-[var(--muted)] border-[var(--line)]'
              }`}
            >
              {s}
            </button>
          ))}
        </div>
      </SectionCard>

      {result && (
        <SectionCard
          title={`Total Agregasi: ${result.total.toLocaleString('id-ID')} Hits`}
          subtitle={result.severitySummary}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {result.tenants.map((t) => (
              <div key={t.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--text)]">{t.name}</span>
                  <Activity className="w-4 h-4 text-[var(--ws-accent-text)]" />
                </div>
                <div className="text-2xl font-bold font-mono-tabular text-[var(--text)]">
                  {t.count.toLocaleString('id-ID')}
                </div>
                <div className="text-[11px] font-mono-tabular text-[var(--muted)] truncate">{t.pattern}</div>
                {t.error && <div className="text-[11px] text-[var(--rose)]">{t.error}</div>}
              </div>
            ))}
          </div>
        </SectionCard>
      )}
    </div>
  );
}
