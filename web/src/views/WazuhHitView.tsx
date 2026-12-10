import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Copy, Layers, PlugZap, Plus, Search, Settings2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  getWazuhConfig,
  getWazuhHits,
  saveWazuhConfig,
  testWazuh,
  type WazuhConfig,
  type WazuhHitsResponse,
  type WazuhTenantGroup,
} from '../lib/api';
import { DateTimeRangePicker } from '../components/ui/DateTimeRangePicker';
import { SectionCard } from '../components/ui/Primitives';

const SEVERITY_CHIPS = [
  { key: 'low', label: 'Low (0–6)', activeCls: 'bg-[#0369a1] text-white border-[#0369a1]' },
  { key: 'medium', label: 'Medium (7–11)', activeCls: 'bg-[#b45309] text-white border-[#b45309]' },
  { key: 'high', label: 'High (12–14)', activeCls: 'bg-[#c2410c] text-white border-[#c2410c]' },
  { key: 'critical', label: 'Critical (15+)', activeCls: 'bg-[#be123c] text-white border-[#be123c]' },
] as const;

export function WazuhHitView({
  onNavigateSettings,
  onToast,
}: {
  onNavigateSettings?: () => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const cfgQ = useQuery({ queryKey: ['wazuh-config'], queryFn: getWazuhConfig });

  const today = new Date().toISOString().slice(0, 10);
  const [range, setRange] = useState({ from: `${today}T00:00`, to: `${today}T23:59` });
  const [selectionMode, setSelectionMode] = useState<'all' | 'tenants' | 'group'>('all');
  const [selectedTenants, setSelectedTenants] = useState<string[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState('');

  const [useCustomLevel, setUseCustomLevel] = useState(false);
  const [severities, setSeverities] = useState<string[]>(['medium', 'high', 'critical']);
  const [minLevel, setMinLevel] = useState('7');
  const [maxLevel, setMaxLevel] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [result, setResult] = useState<WazuhHitsResponse | null>(null);

  const [showGroupForm, setShowGroupForm] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupTenants, setNewGroupTenants] = useState<string[]>([]);

  const wazuhConfig: WazuhConfig | undefined = cfgQ.data?.config;
  const tenantIndexers = wazuhConfig?.tenantIndexers ?? [];
  const tenantGroups = wazuhConfig?.tenantGroups ?? [];

  useEffect(() => {
    if (tenantGroups.length > 0 && !selectedGroupId) {
      setSelectedGroupId(tenantGroups[0].id);
    }
  }, [tenantGroups, selectedGroupId]);

  const testMut = useMutation({
    mutationFn: () => testWazuh(),
    onSuccess: (r) =>
      onToast('success', `Koneksi Wazuh OK (${(r.totalHits ?? 0).toLocaleString('id-ID')} total hits)`),
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Koneksi Wazuh gagal'),
  });

  const hitsMut = useMutation({
    mutationFn: () =>
      getWazuhHits({
        from: range.from,
        to: range.to,
        selectionMode,
        groupId: selectionMode === 'group' ? selectedGroupId : undefined,
        tenantIds: selectionMode === 'tenants' ? selectedTenants : undefined,
        severities: useCustomLevel ? undefined : severities,
        minLevel: useCustomLevel && minLevel.trim() !== '' ? Number(minLevel) : null,
        maxLevel: useCustomLevel && maxLevel.trim() !== '' ? Number(maxLevel) : null,
        agentFilter: agentFilter.trim(),
        ruleId: ruleId.trim(),
      }),
    onSuccess: (r) => {
      setResult(r);
      onToast('success', `Total agregasi: ${r.total.toLocaleString('id-ID')} hits`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Query Wazuh Hit gagal'),
  });

  const saveGroupsMut = useMutation({
    mutationFn: (nextGroups: WazuhTenantGroup[]) =>
      saveWazuhConfig({
        ...(wazuhConfig ?? {
          indexerUrl: '',
          username: '',
          indexPattern: 'wazuh-alerts-*',
          verifyTls: false,
          tenantIndexers: [],
        }),
        tenantGroups: nextGroups,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['wazuh-config'] });
      setShowGroupForm(false);
      setNewGroupName('');
      setNewGroupTenants([]);
      onToast('success', 'Grup tenant Wazuh disimpan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal menyimpan grup tenant'),
  });

  const toggleSev = (sev: string) => {
    setSeverities((prev) => (prev.includes(sev) ? prev.filter((x) => x !== sev) : [...prev, sev]));
  };

  const toggleTenant = (id: string, list: string[], setter: (next: string[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleSaveGroup = () => {
    if (!newGroupName.trim() || newGroupTenants.length === 0) {
      onToast('error', 'Nama grup dan minimal 1 tenant wajib dipilih');
      return;
    }
    const id = 'grp_' + Date.now().toString(36);
    const next = [...tenantGroups, { id, name: newGroupName.trim(), tenantIds: newGroupTenants }];
    setSelectedGroupId(id);
    saveGroupsMut.mutate(next);
  };

  const maxTenantCount = Math.max(1, ...(result?.tenants ?? []).map((t) => t.count));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Wazuh Hit</h1>

        <div className="flex flex-wrap items-center gap-2">
          {onNavigateSettings && (
            <button
              type="button"
              onClick={onNavigateSettings}
              className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium"
            >
              <Settings2 className="w-3.5 h-3.5" />
              Kelola Indexer
            </button>
          )}
          <button
            type="button"
            disabled={testMut.isPending}
            onClick={() => testMut.mutate()}
            className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium"
          >
            <PlugZap className="w-3.5 h-3.5" />
            Test Koneksi
          </button>
          {result?.formattedFull && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(result.formattedFull || '');
                onToast('success', 'Ringkasan Wazuh Hit disalin');
              }}
              className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-xs font-medium"
            >
              <Copy className="w-3.5 h-3.5" />
              Salin Ringkasan
            </button>
          )}
          <button
            type="button"
            disabled={hitsMut.isPending}
            onClick={() => hitsMut.mutate()}
            className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
          >
            <Search className="w-3.5 h-3.5" />
            {hitsMut.isPending ? 'Menghitung...' : 'Hitung Alert'}
          </button>
        </div>
      </div>

      {/* Filter Card */}
      <SectionCard>
        <div className="space-y-4">
          {/* Row 1: 3-Mode Tenant Selector + DateTimeRangePicker */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]">
                {(
                  [
                    ['all', 'Semua Tenant'],
                    ['tenants', 'Pilih Tenant'],
                    ['group', 'Grup Tenant'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setSelectionMode(k)}
                    className={`h-[34px] px-3 rounded-md text-xs font-semibold transition-colors ${
                      selectionMode === k
                        ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs'
                        : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {onNavigateSettings && (
                <button
                  type="button"
                  onClick={() => setShowGroupForm((v) => !v)}
                  className="h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] text-xs text-[var(--text-2)]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Grup Baru
                </button>
              )}
            </div>

            <DateTimeRangePicker from={range.from} to={range.to} onChange={setRange} />
          </div>

          {selectionMode === 'tenants' && (
            <div className="flex flex-wrap gap-2 p-3 rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
              {tenantIndexers.map((t) => {
                const active = selectedTenants.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggleTenant(t.id, selectedTenants, setSelectedTenants)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-[var(--primary-bg)] text-[var(--primary-ink)] border-[var(--primary-bg)]'
                        : 'bg-[var(--surface)] text-[var(--text-2)] border-[var(--line)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    {t.name}
                  </button>
                );
              })}
            </div>
          )}

          {selectionMode === 'group' && (
            <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
              {tenantGroups.length === 0 ? (
                <span className="text-xs text-[var(--muted)]">Belum ada grup tersimpan. Klik + Grup Baru untuk membuat.</span>
              ) : (
                tenantGroups.map((g) => (
                  <div key={g.id} className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(g.id)}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold ${
                        selectedGroupId === g.id
                          ? 'bg-[var(--primary-bg)] text-[var(--primary-ink)] border-[var(--primary-bg)]'
                          : 'bg-[var(--surface)] text-[var(--text-2)] border-[var(--line)]'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5 inline mr-1.5" />
                      {g.name} ({g.tenantIds.length})
                    </button>
                    {onNavigateSettings && (
                      <button
                        type="button"
                        onClick={() => saveGroupsMut.mutate(tenantGroups.filter((x) => x.id !== g.id))}
                        aria-label={`Hapus grup ${g.name}`}
                        className="p-1.5 rounded-lg text-[var(--rose)] hover:bg-[var(--rose-bg)]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {showGroupForm && (
            <div className="p-3.5 rounded-xl border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] space-y-2.5">
              <div className="text-xs font-bold text-[var(--ws-accent-text)]">Buat Grup Tenant Baru</div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  placeholder="Nama grup (mis. Kampus Jabodetabek)"
                  className="h-[36px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] text-xs flex-1 min-w-[200px]"
                />
                <button
                  type="button"
                  disabled={saveGroupsMut.isPending}
                  onClick={handleSaveGroup}
                  className="h-[36px] px-3.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                >
                  Simpan Grup
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {tenantIndexers.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => toggleTenant(t.id, newGroupTenants, setNewGroupTenants)}
                    className={`px-2.5 py-1 rounded-md border text-xs ${
                      newGroupTenants.includes(t.id)
                        ? 'bg-[var(--primary-bg)] text-[var(--primary-ink)] border-[var(--primary-bg)] font-semibold'
                        : 'bg-[var(--surface)] text-[var(--text-2)] border-[var(--line)]'
                    }`}
                  >
                    {t.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Row 2: Severity + Agent + Rule ID */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-center pt-1 border-t border-[var(--line)]">
            <div className="lg:col-span-7 flex flex-wrap items-center gap-2">
              {!useCustomLevel ? (
                SEVERITY_CHIPS.map((s) => {
                  const active = severities.includes(s.key);
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => toggleSev(s.key)}
                      className={`px-3 py-1.5 rounded-full border text-xs font-mono-tabular font-semibold transition-colors ${
                        active ? s.activeCls : 'bg-[var(--surface-2)] text-[var(--muted)] border-[var(--line)]'
                      }`}
                    >
                      {s.label}
                    </button>
                  );
                })
              ) : (
                <div className="flex items-center gap-2 text-xs">
                  <input
                    type="number"
                    min="0"
                    max="16"
                    value={minLevel}
                    onChange={(e) => setMinLevel(e.target.value)}
                    placeholder="Min"
                    className="h-[36px] w-20 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs"
                  />
                  <span className="text-[var(--muted)]">s/d</span>
                  <input
                    type="number"
                    min="0"
                    max="16"
                    value={maxLevel}
                    onChange={(e) => setMaxLevel(e.target.value)}
                    placeholder="Max"
                    className="h-[36px] w-20 px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={() => setUseCustomLevel((v) => !v)}
                className="text-xs font-medium text-[var(--ws-accent-text)] hover:underline ml-1"
              >
                {useCustomLevel ? 'Pakai Preset' : 'Custom Level'}
              </button>
            </div>

            <div className="lg:col-span-5 grid grid-cols-2 gap-2">
              <input
                type="text"
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value)}
                placeholder="Filter Agent (opsional)"
                className="h-[36px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs"
              />
              <input
                type="text"
                value={ruleId}
                onChange={(e) => setRuleId(e.target.value)}
                placeholder="Rule ID (opsional)"
                className="h-[36px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs"
              />
            </div>
          </div>
        </div>
      </SectionCard>

      {/* Results: 44px Hero Counter + 2x2 Breakdown Grid (Always Rendered) */}
      <div className="space-y-4">
        <div className="rounded-xl border border-[var(--ws-accent-line)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)]">
              Total Agregasi Alert {result?.groupName ? `(${result.groupName})` : ''}
            </div>
            <div className="text-[44px] leading-none font-bold font-mono-tabular text-[var(--text)] mt-1">
              {(result?.total ?? 0).toLocaleString('id-ID')}
            </div>
            <div className="text-xs font-mono-tabular text-[var(--ws-accent-text)] mt-2">
              {result?.severitySummary ?? 'Belum ada data ditarik — pilih rentang waktu lalu klik Hitung Alert'}
            </div>
          </div>
          {result?.formattedShort && (
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3.5 py-2.5 font-mono-tabular text-xs text-[var(--text-2)] max-w-md">
              {result.formattedShort}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* 1. Hit per Tenant */}
          <SectionCard title="Hit per Tenant">
            {result ? (
              <div className="space-y-2.5">
                {result.tenants.map((t) => {
                  const pct = Math.round((t.count / maxTenantCount) * 100);
                  return (
                    <div key={t.id} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[var(--text)]">{t.name}</span>
                        <span className="font-mono-tabular font-bold text-[var(--text)]">
                          {t.count.toLocaleString('id-ID')}
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-[var(--control)] overflow-hidden">
                        <div className="h-full bg-[var(--ws-accent)] rounded-full" style={{ width: `${pct}%` }} />
                      </div>
                      {t.error && <div className="text-xs text-[var(--rose)]">{t.error}</div>}
                    </div>
                  );
                })}
              </div>
            ) : tenantIndexers.length > 0 ? (
              <div className="space-y-2.5">
                {tenantIndexers.map((t) => (
                  <div key={t.id} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[var(--text)]">{t.name}</span>
                      <span className="font-mono-tabular font-bold text-[var(--muted)]">0</span>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--control)] overflow-hidden">
                      <div className="h-full bg-[var(--ws-accent)] rounded-full" style={{ width: '0%' }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-[var(--muted)] py-4 text-center">Belum ada data tenant ditarik</div>
            )}
          </SectionCard>

          {/* 2. Distribusi Severity */}
          <SectionCard title="Distribusi Severity (rule.level)">
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  ['Low (0–6)', result?.bySeverity?.low ?? 0, 'text-[#0369a1] bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)]'],
                  ['Medium (7–11)', result?.bySeverity?.medium ?? 0, 'text-[var(--amber)] bg-[var(--amber-bg)] border-[var(--amber-line)]'],
                  ['High (12–14)', result?.bySeverity?.high ?? 0, 'text-[var(--orange)] bg-[var(--orange-bg)] border-[var(--orange-line)]'],
                  ['Critical (15+)', result?.bySeverity?.critical ?? 0, 'text-[var(--rose)] bg-[var(--rose-bg)] border-[var(--rose-line)]'],
                ] as const
              ).map(([lbl, cnt, cls]) => (
                <div key={lbl} className={`rounded-xl border p-3.5 ${cls}`}>
                  <div className="text-xs font-semibold">{lbl}</div>
                  <div className="text-2xl font-bold font-mono-tabular mt-1">{cnt.toLocaleString('id-ID')}</div>
                </div>
              ))}
            </div>
          </SectionCard>

          {/* 3. Top 5 Agent */}
          <SectionCard title="Top 5 Agent">
            {(result?.topAgents ?? []).length === 0 ? (
              <div className="text-xs text-[var(--muted)] py-4 text-center">Tidak ada data agent</div>
            ) : (
              <div className="divide-y divide-[var(--line)]">
                {result!.topAgents!.map((ag) => (
                  <div key={ag.key} className="py-2 flex items-center justify-between text-xs">
                    <span className="font-mono-tabular text-[var(--text)] truncate pr-2 flex items-center gap-2">
                      <Activity className="w-3.5 h-3.5 text-[var(--ws-accent-text)] shrink-0" />
                      {ag.key}
                    </span>
                    <span className="font-mono-tabular font-bold text-[var(--text)]">
                      {ag.count.toLocaleString('id-ID')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>

          {/* 4. Top 5 Rule */}
          <SectionCard title="Top 5 Rule">
            {(result?.topRules ?? []).length === 0 ? (
              <div className="text-xs text-[var(--muted)] py-4 text-center">Tidak ada data rule</div>
            ) : (
              <div className="divide-y divide-[var(--line)]">
                {result!.topRules!.map((rl) => (
                  <div key={rl.key} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono-tabular font-bold text-[var(--ws-accent-text)]">Rule {rl.key}</div>
                      {rl.label && <div className="text-[var(--muted)] truncate">{rl.label}</div>}
                    </div>
                    <span className="font-mono-tabular font-bold text-[var(--text)] shrink-0">
                      {rl.count.toLocaleString('id-ID')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
        </div>
      </div>
    </div>
  );
}
