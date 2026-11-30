import { useEffect, useMemo, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Switch } from '@astryxdesign/core/Switch';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { fmtWib, formatPhaseLabel, toLocalDatetimeValue } from '../lib/api';
import { DoubleConfirmButton } from '../components/DoubleConfirmButton';
import { TriageGroupCard } from './TriageGroupCard';

export function TriageView() {
  const {
    triageSnapshot,
    setTriageSnapshot,
    triageConfig,
    setTriageConfig,
    fetchTriageQueue,
    openExcludeModal,
    apiFetch,
    toast,
  } = useApp();

  const [verdictFilter, setVerdictFilter] = useState<'TRUE_POSITIVE' | 'NEEDS_REVIEW' | 'FALSE_POSITIVE' | 'ALL'>('TRUE_POSITIVE');
  const [tenantFilter, setTenantFilter] = useState('');
  const [search, setSearch] = useState('');
  const [rangePreset, setRangePreset] = useState('1h');
  const [fromLocal, setFromLocal] = useState(() => toLocalDatetimeValue(new Date(Date.now() - 3600_000)));
  const [toLocal, setToLocal] = useState(() => toLocalDatetimeValue(new Date()));
  const [maxAlerts, setMaxAlerts] = useState('200');
  const [pollingNow, setPollingNow] = useState(false);
  const [reanalyzeBusy, setReanalyzeBusy] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(() => new Set());
  const [selectedSubByGroup, setSelectedSubByGroup] = useState<Map<string, Set<string>>>(() => new Map());

  useEffect(() => {
    fetchTriageQueue(true);
  }, [fetchTriageQueue]);

  const ws = triageSnapshot?.workerStatus || {};
  const enabled = typeof triageSnapshot?.workerEnabled === 'boolean'
    ? triageSnapshot.workerEnabled
    : typeof ws.enabled === 'boolean'
      ? ws.enabled
      : Boolean(triageConfig?.workerEnabled);
  const aiEnabled = typeof triageSnapshot?.aiEnabled === 'boolean'
    ? triageSnapshot.aiEnabled
    : typeof ws.aiEnabled === 'boolean'
      ? ws.aiEnabled
      : triageConfig?.aiEnabled !== false;
  const running = Boolean(ws.running) || pollingNow || reanalyzeBusy;
  const wazuhConfigured = ws.wazuhConfigured ?? Boolean(String(triageConfig?.wazuh?.url || '').trim());

  const counts = triageSnapshot?.counts || {};
  const allGroups = Array.isArray(triageSnapshot?.groups) ? triageSnapshot!.groups : [];
  const unanalyzedCount = Number(triageSnapshot?.unanalyzedCount ?? allGroups.filter((g) => g.unanalyzed).length);
  const reasons = Array.isArray(triageSnapshot?.unanalyzedReasons) ? triageSnapshot!.unanalyzedReasons! : [];

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const tf = tenantFilter.toLowerCase();
    return allGroups.filter((g) => {
      if (verdictFilter !== 'ALL' && g.verdict !== verdictFilter) return false;
      if (tf && String(g.tenant_mapped || '').toLowerCase() !== tf) return false;
      if (q) {
        const hay = [
          g.incident_title,
          g.ai_reasoning,
          g.tenant_mapped,
          ...(g.source_ips || []),
          ...(g.rule_ids || []),
          ...(g.agents || []).map((a) => a.name),
          ...(g.alerts || []).map((a) => a.alert_id),
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allGroups, search, tenantFilter, verdictFilter]);

  async function toggleWorker(next: boolean) {
    try {
      const res = await apiFetch<any>('/api/triage/worker', {
        method: 'POST',
        body: JSON.stringify({ action: next ? 'start' : 'stop' }),
      });
      if (res.config) setTriageConfig(res.config);
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: next ? 'Polling Wazuh diaktifkan' : 'Polling Wazuh dimatikan' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal ubah polling: ${err.message}` });
    }
  }

  async function toggleAi(next: boolean) {
    try {
      const res = await apiFetch<any>('/api/triage/worker', {
        method: 'POST',
        body: JSON.stringify({ action: next ? 'ai_on' : 'ai_off' }),
      });
      if (res.config) setTriageConfig(res.config);
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: next ? 'AI Ollama diaktifkan' : 'AI Ollama dimatikan' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal ubah AI Ollama: ${err.message}` });
    }
  }

  async function pollNow() {
    setPollingNow(true);
    try {
      const payload: Record<string, any> = {
        action: 'poll_now',
        rangePreset,
        size: Number(maxAlerts) || 200,
      };
      if (rangePreset === 'custom') {
        if (!fromLocal || !toLocal) {
          toast({ type: 'error', title: 'Pilih tanggal Dari dan Sampai untuk rentang kustom' });
          return;
        }
        payload.fromIso = new Date(fromLocal).toISOString();
        payload.toIso = new Date(toLocal).toISOString();
      }
      const res = await apiFetch<any>('/api/triage/worker', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Penarikan & triage Wazuh selesai' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menarik alert: ${err.message}` });
    } finally {
      setPollingNow(false);
    }
  }

  async function resumeCatchUp() {
    setPollingNow(true);
    try {
      const res = await apiFetch<any>('/api/triage/worker', {
        method: 'POST',
        body: JSON.stringify({ action: 'resume_and_catchup' }),
      });
      if (res.config) setTriageConfig(res.config);
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Polling diaktifkan & gap dikejar' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal catch-up: ${err.message}` });
    } finally {
      setPollingNow(false);
    }
  }

  async function reanalyzeAi() {
    if (running) return;
    setReanalyzeBusy(true);
    try {
      const res = await apiFetch<any>('/api/triage/worker', {
        method: 'POST',
        body: JSON.stringify({ action: 'reanalyze_ai', source: 'queue', enableAi: true }),
      });
      if (res.config) setTriageConfig(res.config);
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({
        type: 'info',
        title: 'Analisis ulang AI selesai',
        body: `${res.reanalyzedGroups || 0} grup (${res.analyzedAlerts || 0} alert) dianalisis ulang.`,
      });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal analisis ulang AI: ${err.message}` });
    } finally {
      setReanalyzeBusy(false);
    }
  }

  async function dismissAllFp() {
    try {
      const res = await apiFetch<any>('/api/triage/dismiss', {
        method: 'POST',
        body: JSON.stringify({ verdict: 'FALSE_POSITIVE' }),
      });
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Semua False Positive dihapus dari antrean' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus FP: ${err.message}` });
    }
  }

  async function resetWatermark() {
    try {
      const res = await apiFetch<any>('/api/triage/reset', { method: 'POST', body: '{}' });
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Watermark antrean direset' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal reset watermark: ${err.message}` });
    }
  }

  async function purgeDb() {
    try {
      const res = await apiFetch<any>('/api/triage/purge', {
        method: 'POST',
        body: JSON.stringify({ target: 'queue' }),
      });
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      setSelectedGroups(new Set());
      toast({ type: 'info', title: 'Database antrean AI Triage dibersihkan' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus database triage: ${err.message}` });
    }
  }

  async function mergeSelected() {
    if (selectedGroups.size < 2) return;
    try {
      const res = await apiFetch<any>('/api/triage/merge', {
        method: 'POST',
        body: JSON.stringify({ groupIds: [...selectedGroups] }),
      });
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      setSelectedGroups(new Set());
      toast({ type: 'info', title: `${selectedGroups.size} grup digabungkan` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menggabungkan grup: ${err.message}` });
    }
  }

  const totalChunks = Number(ws.totalChunks || 0);
  const doneChunks = Number(ws.processedChunks || 0);
  const progressPct = totalChunks > 0 ? Math.max(5, Math.min(100, Math.round((doneChunks / totalChunks) * 100))) : 0;

  return (
    <section id="view-triage" role="tabpanel" aria-labelledby="tab-triage">
      <VStack gap={4}>
        {/* Toolbar grouped cleanly: Status | Fetch | Destructive */}
        <div className="dip-triage-toolbar">
          <div className="dip-toolbar-cluster">
            <Switch id="btn-triage-worker-toggle" label="Polling Wazuh" value={enabled} onChange={toggleWorker} />
            <Switch id="btn-triage-ai-toggle" label="AI Ollama" value={aiEnabled} onChange={toggleAi} />
            <Badge variant={enabled ? 'success' : 'neutral'} label={enabled ? 'Polling ON' : 'Polling OFF'} />
            <Badge
              variant={!aiEnabled ? 'neutral' : ws.aiActive ? 'info' : ws.lastError && !running ? 'error' : 'teal'}
              label={!aiEnabled ? 'AI Nonaktif' : ws.aiActive ? `AI Aktif${ws.activeTenant ? ` (${ws.activeTenant})` : ''}` : 'AI Siap'}
            />
            <Text type="supporting" color="secondary" className="tabular">
              Watermark: {triageSnapshot?.watermarkTimestamp ? fmtWib(triageSnapshot.watermarkTimestamp) : 'Awal'}
            </Text>
          </div>

          <div className="dip-toolbar-cluster">
            <select
              id="trg-poll-range"
              className="dip-native-select"
              aria-label="Rentang waktu tarik manual"
              value={rangePreset}
              onChange={(e) => setRangePreset(e.target.value)}
            >
              <option value="15m">15 Menit Terakhir</option>
              <option value="1h">1 Jam Terakhir</option>
              <option value="6h">6 Jam Terakhir</option>
              <option value="watermark">Sejak Watermark</option>
              <option value="custom">Rentang Kustom…</option>
            </select>
            <Button
              id="btn-triage-poll-now"
              size="sm"
              variant="primary"
              label={running ? 'Menarik…' : 'Tarik Sekarang'}
              isLoading={running}
              onClick={pollNow}
            />
            <span className="dip-toolbar-divider" aria-hidden="true" />
            <DoubleConfirmButton
              id="btn-triage-dismiss-fp"
              variant="ghost"
              label="Hapus FP"
              armedLabel="Klik lagi untuk Hapus FP"
              onConfirm={dismissAllFp}
            />
            <DoubleConfirmButton
              id="btn-triage-reset"
              variant="ghost"
              label="Reset Watermark"
              armedLabel="Klik lagi untuk Reset"
              onConfirm={resetWatermark}
            />
            <DoubleConfirmButton
              id="btn-triage-purge"
              variant="destructive"
              label="Hapus DB"
              armedLabel="Klik lagi untuk Hapus DB"
              onConfirm={purgeDb}
            />
          </div>
        </div>

        {/* Custom Range Bar */}
        {rangePreset === 'custom' ? (
          <Card padding={3} variant="muted">
            <HStack gap={3} wrap="wrap" vAlign="end">
              <label>
                <Text type="supporting" color="secondary">Dari (Lokal)</Text>
                <input type="datetime-local" className="dip-native-input" value={fromLocal} onChange={(e) => setFromLocal(e.target.value)} />
              </label>
              <label>
                <Text type="supporting" color="secondary">Sampai (Lokal)</Text>
                <input type="datetime-local" className="dip-native-input" value={toLocal} onChange={(e) => setToLocal(e.target.value)} />
              </label>
              <label style={{ inlineSize: 120 }}>
                <Text type="supporting" color="secondary">Maks Alert</Text>
                <input type="number" className="dip-native-input" min={10} max={1000} value={maxAlerts} onChange={(e) => setMaxAlerts(e.target.value)} />
              </label>
            </HStack>
          </Card>
        ) : null}

        {/* Telemetry Strip (Bug fixed: never duplicates batch X/Y) */}
        <div id="trg-telemetry-strip" className="dip-telemetry-strip" aria-live="polite">
          <span>
            <strong>Tahap:</strong>{' '}
            {running
              ? formatPhaseLabel(ws)
              : ws.lastError
                ? `Error: ${ws.lastError}`
                : ws.phaseMessage || (ws.lastSuccessAt ? `Terakhir ${fmtWib(ws.lastSuccessAt)}` : 'Siap')}
          </span>
          <span>
            <strong>Wazuh ditarik:</strong> <span className="mono tabular">{running ? (ws.fetchedCount || 0) : (ws.lastBatchCount ?? 0)}</span>
          </span>
          <span>
            <strong>Excluded:</strong> <span className="mono tabular">{running ? (ws.excludedCount || 0) : (ws.lastExcludedCount ?? 0)}</span>
          </span>
          <span>
            <strong>Dianalisis AI:</strong> <span className="mono tabular">{running ? (ws.analyzedCount || 0) : (ws.lastAnalyzedCount ?? 0)}</span>
          </span>
          <span title={String(ws.aiModel || triageConfig?.ollama?.model || '')}>
            <strong>Model AI:</strong>{' '}
            <span className="mono">{ws.aiModel || triageConfig?.ollama?.model || '—'}</span>
          </span>
        </div>

        {/* Blind Spot Banner */}
        {wazuhConfigured && !enabled ? (
          <Banner
            status="warning"
            title="Polling Wazuh Otomatis Sedang OFF (Potensi Blind Spot)"
            description="Alert tetap tersimpan di Wazuh Indexer, namun belum masuk ke antrean otomatis."
            endContent={<Button size="sm" variant="primary" label="Aktifkan & Tarik Gap" isDisabled={running} onClick={resumeCatchUp} />}
          />
        ) : null}

        {/* AI Notice & Reanalyze Banner (Bug fixed: disabled while running) */}
        {(!aiEnabled || unanalyzedCount > 0) ? (
          <Banner
            status={aiEnabled ? 'warning' : 'info'}
            title={!aiEnabled ? 'Analisis AI Ollama Sedang OFF' : `${unanalyzedCount} Grup Menunggu Analisis AI`}
            description={
              !aiEnabled
                ? `Alert baru masuk ke tab Perlu Ditinjau tanpa skor AI.${unanalyzedCount > 0 ? ` (${unanalyzedCount} grup belum dianalisis).` : ''}`
                : `Ada ${unanalyzedCount} grup di tab Perlu Ditinjau yang belum selesai dianalisis.${reasons.length ? ` Penyebab: ${reasons.map((r) => `${r.reason} (${r.count}x)`).join(' · ')}` : ''}`
            }
            endContent={
              <HStack gap={2}>
                <Button size="sm" variant="ghost" label="Lihat Perlu Ditinjau" onClick={() => setVerdictFilter('NEEDS_REVIEW')} />
                {unanalyzedCount > 0 ? (
                  <Button
                    id="btn-trg-reanalyze-ai"
                    size="sm"
                    variant="primary"
                    label={running ? 'Sedang Menganalisis…' : (aiEnabled ? `Analisis Ulang AI (${unanalyzedCount})` : `Aktifkan AI & Analisis Ulang (${unanalyzedCount})`)}
                    isDisabled={running}
                    isLoading={reanalyzeBusy}
                    onClick={reanalyzeAi}
                  />
                ) : null}
              </HStack>
            }
          />
        ) : null}

        {/* Progress Bar */}
        {running ? (
          <Card padding={3} variant="muted">
            <ProgressBar
              label={formatPhaseLabel(ws)}
              value={ws.phase === 'analyzing_ai' && totalChunks > 0 ? progressPct : undefined}
              hasValueLabel={ws.phase === 'analyzing_ai' && totalChunks > 0}
              isIndeterminate={!(ws.phase === 'analyzing_ai' && totalChunks > 0)}
            />
          </Card>
        ) : null}

        {/* Verdict Tabs + Search */}
        <TabList
          value={verdictFilter}
          onChange={(v) => setVerdictFilter(v as any)}
          hasDivider
          role="tablist"
          aria-label="Filter verdict AI triage"
        >
          <Tab value="TRUE_POSITIVE" label={`True Positive (${counts.TRUE_POSITIVE || 0})`} />
          <Tab value="NEEDS_REVIEW" label={`Perlu Ditinjau (${counts.NEEDS_REVIEW || 0})`} />
          <Tab value="FALSE_POSITIVE" label={`False Positive (${counts.FALSE_POSITIVE || 0})`} />
          <Tab value="ALL" label={`Semua (${counts.total || 0})`} />
        </TabList>

        <HStack gap={2} wrap="wrap" vAlign="center" hAlign="between">
          <HStack gap={2} wrap="wrap">
            <input
              id="trg-search"
              type="search"
              className="dip-native-input"
              style={{ maxInlineSize: 280 }}
              value={search}
              placeholder="Cari insiden, IP, rule, alert ID… (/)"
              aria-label="Cari di AI Triage"
              onChange={(e) => setSearch(e.target.value)}
            />
            <select className="dip-native-select" aria-label="Filter tenant triage" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
              <option value="">Semua Tenant</option>
              {(triageSnapshot?.tenants || []).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </HStack>

          {selectedGroups.size > 0 ? (
            <HStack gap={2} wrap="wrap">
              <Badge variant="info" label={`${selectedGroups.size} grup dipilih`} />
              {selectedGroups.size >= 2 ? (
                <Button size="sm" variant="primary" label="Gabung Grup (Merge)" onClick={mergeSelected} />
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                label="Exclude Terpilih"
                onClick={() => openExcludeModal({ source: 'queue', groupIds: [...selectedGroups], toastTitle: 'Grup terpilih diabaikan' })}
              />
              <Button size="sm" variant="ghost" label="Batal Pilih" onClick={() => setSelectedGroups(new Set())} />
            </HStack>
          ) : null}
        </HStack>

        {/* Groups List */}
        {!filteredGroups.length ? (
          <Card padding={6} variant="muted">
            <VStack gap={1} hAlign="center">
              <Heading level={3}>Belum ada grup pada filter ini</Heading>
              <Text type="supporting" color="secondary">
                Klik Tarik Sekarang atau aktifkan Polling Wazuh untuk menarik alert terbaru.
              </Text>
            </VStack>
          </Card>
        ) : (
          <VStack gap={3}>
            {filteredGroups.map((group) => (
              <TriageGroupCard
                key={group.group_id}
                group={group}
                backView="triage"
                selected={selectedGroups.has(group.group_id)}
                onToggleSelected={(chk) =>
                  setSelectedGroups((prev) => {
                    const next = new Set(prev);
                    if (chk) next.add(group.group_id);
                    else next.delete(group.group_id);
                    return next;
                  })
                }
                selectedSubIds={selectedSubByGroup.get(group.group_id) || new Set()}
                onToggleSubAlert={(alertId, chk) =>
                  setSelectedSubByGroup((prev) => {
                    const next = new Map(prev);
                    const s = new Set(next.get(group.group_id) || []);
                    if (chk) s.add(alertId);
                    else s.delete(alertId);
                    next.set(group.group_id, s);
                    return next;
                  })
                }
                onAfterMutation={(snap) => setTriageSnapshot(snap)}
              />
            ))}
          </VStack>
        )}
      </VStack>
    </section>
  );
}
