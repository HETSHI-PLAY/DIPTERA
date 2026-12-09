import { useQuery } from '@tanstack/react-query';
import { BarChart3, Flame } from 'lucide-react';
import { useState } from 'react';
import { getStats } from '../lib/api';
import { SectionCard } from '../components/ui/Primitives';

export function StatsView({ workspace }: { workspace: 'asoc' | 'soc' }) {
  const [period, setPeriod] = useState<'1d' | '7d' | '30d' | '90d'>('7d');
  const [wsScope, setWsScope] = useState<'all' | 'asoc' | 'soc'>('all');

  const statsQ = useQuery({
    queryKey: ['stats', wsScope, period],
    queryFn: () => getStats(wsScope, period),
  });

  const data = statsQ.data;

  return (
    <div className="space-y-4">
      <SectionCard
        title="Statistik & Weekday Streak Analis"
        subtitle={`Zona waktu WIB · Workspace aktif: ${workspace.toUpperCase()}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={wsScope}
              onChange={(e) => setWsScope(e.target.value as 'all' | 'asoc' | 'soc')}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs"
            >
              <option value="all">Semua Workspace</option>
              <option value="asoc">ASOC</option>
              <option value="soc">SOC</option>
            </select>
            {(['1d', '7d', '30d', '90d'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className={`px-2.5 py-1 rounded-lg text-xs font-mono-tabular font-semibold border ${
                  period === p
                    ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                    : 'bg-[var(--surface-2)] text-[var(--text-2)] border-[var(--line)]'
                }`}
              >
                {p}
              </button>
            ))}
          </div>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-5">
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
            <div className="text-xs text-[var(--muted)]">Alert Dikirim</div>
            <div className="text-2xl font-bold font-mono-tabular text-[var(--text)] mt-1">
              {data?.totals.alertsSubmitted ?? 0}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
            <div className="text-xs text-[var(--muted)]">Case Dibuat</div>
            <div className="text-2xl font-bold font-mono-tabular text-[var(--text)] mt-1">
              {data?.totals.casesCreated ?? 0}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4">
            <div className="text-xs text-[var(--muted)]">Review Approval Selesai</div>
            <div className="text-2xl font-bold font-mono-tabular text-[var(--text)] mt-1">
              {data?.totals.reviewsCompleted ?? 0}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-[var(--line)] text-left text-[var(--muted)]">
                <th className="py-2 pr-3">Analis</th>
                <th className="py-2 pr-3">Submit</th>
                <th className="py-2 pr-3">Cases</th>
                <th className="py-2 pr-3">Reviews</th>
                <th className="py-2 pr-3">Avg Review</th>
                <th className="py-2 pr-3">Streak WIB</th>
                <th className="py-2">Strip Senin–Minggu</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {(data?.users ?? []).map((u) => (
                <tr key={u.userId} className="hover:bg-[var(--surface-hover)]">
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold text-[var(--text)]">{u.displayName}</div>
                    <div className="text-[11px] font-mono-tabular text-[var(--muted)]">@{u.username} · {u.role}</div>
                  </td>
                  <td className="py-2.5 pr-3 font-mono-tabular font-semibold">{u.alertsSubmitted}</td>
                  <td className="py-2.5 pr-3 font-mono-tabular">{u.casesCreated}</td>
                  <td className="py-2.5 pr-3 font-mono-tabular">{u.reviewsCompleted}</td>
                  <td className="py-2.5 pr-3 font-mono-tabular text-[var(--muted)]">
                    {u.avgReviewDurationMs > 0 ? `${Math.round(u.avgReviewDurationMs / 1000)}s` : '-'}
                  </td>
                  <td className="py-2.5 pr-3 font-mono-tabular">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--amber-bg)] text-[var(--amber)] border border-[var(--amber-line)]">
                      <Flame className="w-3 h-3" />
                      {u.streak.currentStreak}d (Best {u.streak.bestStreak}d)
                    </span>
                  </td>
                  <td className="py-2.5">
                    <div className="flex items-center gap-1">
                      {u.streak.weekStrip.map((day) => (
                        <span
                          key={day.dateKey}
                          title={`${day.label} (${day.dateKey})`}
                          className={`w-6 h-6 rounded text-[10px] font-mono-tabular flex items-center justify-center border ${
                            day.active
                              ? 'bg-[var(--green-bg)] text-[var(--green)] border-[var(--green-line)] font-bold'
                              : day.isToday
                                ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border-[var(--ws-accent-line)]'
                                : 'bg-[var(--surface-2)] text-[var(--muted)] border-[var(--line)]'
                          }`}
                        >
                          {day.label.slice(0, 1)}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {(data?.users ?? []).length === 0 && !statsQ.isLoading && (
            <div className="text-center py-8 text-xs text-[var(--muted)] flex flex-col items-center gap-2">
              <BarChart3 className="w-5 h-5" />
              Belum ada aktivitas tercatat
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
