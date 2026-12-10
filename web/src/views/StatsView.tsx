import { useQuery } from '@tanstack/react-query';
import { Activity, BarChart3, CheckCircle2, FileText, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { avatarUrlForUser, getStats, type StatsUserRow } from '../lib/api';
import { SectionCard, StatusPill, UserAvatar } from '../components/ui/Primitives';

type StatsPeriodKey = 'today' | 'week' | 'month' | 'year';
type SortMetric = 'alerts' | 'cases' | 'reviews' | 'streak';

function BurningShieldSVG({ lit }: { lit: boolean }) {
  return (
    <svg
      viewBox="0 0 64 64"
      className={`w-14 h-14 shrink-0 ${lit ? 'animate-burning-shield' : 'opacity-70'}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="shieldFlameGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={lit ? '#fbbf24' : '#94a3b8'} />
          <stop offset="55%" stopColor={lit ? '#ea580c' : '#64748b'} />
          <stop offset="100%" stopColor={lit ? '#be123c' : '#475569'} />
        </linearGradient>
        <linearGradient id="innerFlameGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={lit ? '#fef08a' : '#cbd5e1'} />
          <stop offset="100%" stopColor={lit ? '#f97316' : '#94a3b8'} />
        </linearGradient>
      </defs>
      <path
        d="M32 4 L54 13 V31 C54 45.5 44.3 56.2 32 60 C19.7 56.2 10 45.5 10 31 V13 L32 4 Z"
        fill="url(#shieldFlameGrad)"
        stroke={lit ? '#fed7aa' : '#cbd5e1'}
        strokeWidth="2"
      />
      <path
        d="M32 17 C36 22 41 26 40 34 C40 40 36.5 44 32 44 C27.5 44 24 40 24 34 C24 29 27 25 29 23 C29 26 30.5 28 32 28 C30.5 24 31 20 32 17 Z"
        fill="url(#innerFlameGrad)"
      />
    </svg>
  );
}

function MiniShieldSVG({ lit }: { lit: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
      <path
        d="M12 2L20 5.5V12C20 17 16.5 20.8 12 22C7.5 20.8 4 17 4 12V5.5L12 2Z"
        fill={lit ? '#ea580c' : 'var(--muted)'}
      />
      <path
        d="M12 7C13.8 9.2 15.2 11 15 14C15 16.2 13.7 17.5 12 17.5C10.3 17.5 9 16.2 9 14C9 12.2 10.2 10.5 11.2 9.5C11.2 10.8 11.8 11.5 12.3 11.5C11.8 10 11.8 8.3 12 7Z"
        fill={lit ? '#fef08a' : '#e2e8f0'}
      />
    </svg>
  );
}

function RankMedalSVG({ rank }: { rank: number }) {
  const palette =
    rank === 1
      ? { bg: '#f59e0b', ring: '#fde68a', text: '#ffffff' }
      : rank === 2
        ? { bg: '#64748b', ring: '#cbd5e1', text: '#ffffff' }
        : { bg: '#b45309', ring: '#fed7aa', text: '#ffffff' };

  if (rank > 3) {
    return (
      <span className="w-6 h-6 rounded-full bg-[var(--control)] text-[var(--text-2)] font-mono-tabular text-xs font-bold inline-flex items-center justify-center shrink-0">
        {rank}
      </span>
    );
  }
  return (
    <svg viewBox="0 0 28 28" className="w-7 h-7 shrink-0" aria-label={`Rank ${rank}`}>
      <circle cx="14" cy="14" r="12" fill={palette.bg} stroke={palette.ring} strokeWidth="2" />
      <text x="14" y="18" textAnchor="middle" fill={palette.text} fontSize="12" fontWeight="700" fontFamily="JetBrains Mono, monospace">
        {rank}
      </text>
    </svg>
  );
}

const PERIOD_LABELS: Array<{ key: StatsPeriodKey; label: string }> = [
  { key: 'today', label: 'Hari Ini' },
  { key: 'week', label: 'Minggu Ini' },
  { key: 'month', label: 'Bulan Ini' },
  { key: 'year', label: 'Tahun Ini' },
];

export function StatsView({ workspace }: { workspace: 'asoc' | 'soc' }) {
  const [period, setPeriod] = useState<StatsPeriodKey>('week');
  const [wsScope, setWsScope] = useState<'all' | 'asoc' | 'soc'>(workspace);
  const [sortBy, setSortBy] = useState<SortMetric>('alerts');

  const statsQ = useQuery({
    queryKey: ['stats', wsScope, period],
    queryFn: () => getStats(wsScope, period),
  });

  const data = statsQ.data;
  const personal = data?.personal;

  const sortedLeaderboard = useMemo(() => {
    const list = [...(data?.users ?? [])];
    list.sort((a: StatsUserRow, b: StatsUserRow) => {
      if (sortBy === 'cases') return b.casesCreated - a.casesCreated || b.alertsSubmitted - a.alertsSubmitted;
      if (sortBy === 'reviews') return b.reviewsCompleted - a.reviewsCompleted || b.alertsSubmitted - a.alertsSubmitted;
      if (sortBy === 'streak') return b.streak.currentStreak - a.streak.currentStreak || b.streak.bestStreak - a.streak.bestStreak;
      return b.alertsSubmitted - a.alertsSubmitted || b.casesCreated - a.casesCreated;
    });
    return list;
  }, [data?.users, sortBy]);

  const personalStreak = personal?.streak ?? data?.users?.[0]?.streak;
  const isStreakLit = personalStreak?.streakStatus === 'lit';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Statistik</h1>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={wsScope}
            onChange={(e) => setWsScope(e.target.value as 'all' | 'asoc' | 'soc')}
            className="h-[36px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs font-medium"
          >
            <option value="all">Semua Workspace</option>
            <option value="asoc">ASOC</option>
            <option value="soc">SOC</option>
          </select>

          <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]">
            {PERIOD_LABELS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => setPeriod(p.key)}
                className={`h-[32px] px-3 rounded-md text-xs font-semibold transition-colors ${
                  period === p.key
                    ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Diptera v2 7:5 Top Grid: Personal KPI + Burning Shield Streak */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <SectionCard className="lg:col-span-7" title="Performa Personal & Tim">
          <div className="space-y-4">
            {personal?.user && (
              <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--line)]">
                <div className="flex items-center gap-3 min-w-0">
                  <UserAvatar
                    displayName={personal.user.displayName}
                    avatarUrl={avatarUrlForUser(personal.user)}
                    size="md"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[var(--text)] truncate">{personal.user.displayName}</div>
                    <div className="text-xs font-mono-tabular text-[var(--muted)]">
                      @{personal.user.username} · {personal.user.role.toUpperCase()}
                    </div>
                  </div>
                </div>
                <span className="text-xs font-mono-tabular text-[var(--muted)]">
                  Avg review: {personal.user.avgReviewDurationMs > 0 ? `${Math.round(personal.user.avgReviewDurationMs / 1000)}d` : '-'}
                </span>
              </div>
            )}

            {/* 3 Primary SVG KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs text-[var(--muted)]">Alert Dikirim</div>
                  <div className="text-xl font-bold font-mono-tabular text-[var(--text)]">
                    {personal?.user.alertsSubmitted ?? data?.totals.alertsSubmitted ?? 0}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] flex items-center justify-center shrink-0">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs text-[var(--muted)]">Case Dibuat</div>
                  <div className="text-xl font-bold font-mono-tabular text-[var(--text)]">
                    {personal?.user.casesCreated ?? data?.totals.casesCreated ?? 0}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3.5 flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-[var(--green-bg)] text-[var(--green)] flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs text-[var(--muted)]">Review Selesai</div>
                  <div className="text-xl font-bold font-mono-tabular text-[var(--text)]">
                    {personal?.user.reviewsCompleted ?? data?.totals.reviewsCompleted ?? 0}
                  </div>
                </div>
              </div>
            </div>

            {/* 4 Clickable Period Cards synced with active period */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {PERIOD_LABELS.map((p) => {
                const counts = personal?.periods?.[p.key];
                const active = period === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setPeriod(p.key)}
                    className={`text-left rounded-xl border p-3 transition-colors ${
                      active
                        ? 'bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)]'
                        : 'bg-[var(--surface-2)] border-[var(--line)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[var(--text-2)]">{p.label}</div>
                    <div className="mt-1 font-mono-tabular text-sm font-bold text-[var(--text)]">
                      {counts ? `${counts.alertsSubmitted} alert` : `${data?.totals.alertsSubmitted ?? 0} total`}
                    </div>
                    <div className="text-xs font-mono-tabular text-[var(--muted)]">
                      {counts ? `${counts.casesCreated} case` : `${data?.totals.casesCreated ?? 0} case`}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </SectionCard>

        {/* Burning Shield Streak Card */}
        <SectionCard className="lg:col-span-5" title="Weekday Streak (WIB)">
          {personalStreak ? (
            <div className="space-y-4">
              <div className="flex items-center gap-4 p-3.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
                <BurningShieldSVG lit={isStreakLit} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-2xl font-bold font-mono-tabular text-[var(--text)]">
                      {personalStreak.currentStreak} Hari
                    </span>
                    <StatusPill
                      status={personalStreak.streakStatus === 'lit' ? 'completed' : personalStreak.streakStatus === 'pending_today' ? 'pending' : 'failed'}
                      label={
                        personalStreak.streakStatus === 'lit'
                          ? 'Menyala'
                          : personalStreak.streakStatus === 'pending_today'
                            ? 'Belum Submit'
                            : 'Terputus'
                      }
                    />
                  </div>
                  <div className="text-xs font-mono-tabular text-[var(--muted)] mt-1">
                    Rekor terbaik: <strong className="text-[var(--text)]">{personalStreak.bestStreak} hari</strong> (Sabtu–Minggu aman)
                  </div>
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-[var(--text-2)] mb-2">Aktivitas Senin – Minggu (WIB)</div>
                <div className="grid grid-cols-7 gap-1.5">
                  {personalStreak.weekStrip.map((day) => (
                    <div
                      key={day.dateKey}
                      title={`${day.label} (${day.dateKey})`}
                      className={`rounded-lg border py-2 px-1 text-center space-y-1 ${
                        day.active
                          ? 'bg-[var(--green-bg)] border-[var(--green-line)] text-[var(--green)]'
                          : day.isToday
                            ? 'bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)] text-[var(--ws-accent-text)]'
                            : day.isWeekend
                              ? 'bg-[var(--control)] border-[var(--line)] text-[var(--muted)] opacity-75'
                              : 'bg-[var(--surface-2)] border-[var(--line)] text-[var(--muted)]'
                      }`}
                    >
                      <div className="text-xs font-mono-tabular font-semibold">{day.label}</div>
                      <div className="flex justify-center">
                        <MiniShieldSVG lit={day.active} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-xs text-[var(--muted)]">Memuat data streak...</div>
          )}
        </SectionCard>
      </div>

      {/* Diptera v2 7:5 Bottom Grid: Team Leaderboard (with PP!) + Recent Activity */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <SectionCard
          className="lg:col-span-7"
          title="Leaderboard Tim"
          action={
            <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)] text-xs">
              {(
                [
                  ['alerts', 'Alert'],
                  ['cases', 'Case'],
                  ['reviews', 'Review'],
                  ['streak', 'Streak'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSortBy(k)}
                  className={`px-2.5 py-1 rounded-md font-semibold ${
                    sortBy === k ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs' : 'text-[var(--muted)]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          }
        >
          {sortedLeaderboard.length === 0 ? (
            <div className="text-center py-8 text-xs text-[var(--muted)] flex flex-col items-center gap-2">
              <BarChart3 className="w-5 h-5" />
              Belum ada aktivitas tercatat
            </div>
          ) : (
            <div className="space-y-2.5">
              {sortedLeaderboard.map((u, idx) => (
                <div
                  key={u.userId}
                  className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <RankMedalSVG rank={idx + 1} />
                    <UserAvatar displayName={u.displayName} avatarUrl={avatarUrlForUser(u)} size="md" />
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[var(--text)] truncate">{u.displayName}</div>
                      <div className="text-xs font-mono-tabular text-[var(--muted)]">
                        @{u.username} · {u.role}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-[116px_86px_80px_76px] gap-2 shrink-0 text-xs font-mono-tabular">
                    <span className="w-full inline-flex items-center justify-between gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--line)] tabular-nums">
                      <strong>{u.alertsSubmitted}</strong>
                      <span className="text-[var(--muted)]">Alert</span>
                    </span>
                    <span className="w-full inline-flex items-center justify-between gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--line)] tabular-nums">
                      <strong>{u.casesCreated}</strong>
                      <span className="text-[var(--muted)]">Case</span>
                    </span>
                    <span className="w-full inline-flex items-center justify-between gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--line)] tabular-nums">
                      <strong>{u.reviewsCompleted}</strong>
                      <span className="text-[var(--muted)]">Rev</span>
                    </span>
                    <span className="w-full inline-flex items-center justify-between gap-1.5 px-2.5 py-1 rounded-full bg-[var(--amber-bg)] text-[var(--amber)] border border-[var(--amber-line)] font-semibold tabular-nums">
                      <MiniShieldSVG lit={u.streak.streakStatus === 'lit'} />
                      <span>{u.streak.currentStreak}d</span>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>

        <SectionCard className="lg:col-span-5" title="Detail Aktivitas Terbaru">
          {(data?.recentActivities ?? []).length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--muted)] flex flex-col items-center gap-2">
              <Activity className="w-5 h-5" />
              Belum ada aktivitas kasus terbaru
            </div>
          ) : (
            <div className="divide-y divide-[var(--line)] max-h-[420px] overflow-y-auto">
              {(data?.recentActivities ?? []).map((act) => (
                <div key={act.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-[var(--text)]">{act.actorName || 'Analis'}</span>
                    <span className="font-mono-tabular text-[var(--muted)]">
                      {new Date(act.createdAt).toLocaleString('id-ID', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className="text-xs text-[var(--text-2)] line-clamp-1">{act.summary}</div>
                  <div className="flex items-center gap-2 text-xs font-mono-tabular text-[var(--muted)]">
                    <span className="uppercase">{act.workspace}</span>
                    {act.tenant && <span>· {act.tenant}</span>}
                    {act.ticketNumber && <span>· {act.ticketNumber}</span>}
                    {act.irisCaseId && <span>· IRIS #{act.irisCaseId}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
