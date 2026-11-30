import { useEffect, useMemo, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { toLocalDatetimeValue } from '../lib/api';
import { DoubleConfirmButton } from '../components/DoubleConfirmButton';
import { TriageGroupCard } from './TriageGroupCard';

export function Batch24hView() {
  const {
    batch24hSnapshot,
    setBatch24hSnapshot,
    triageConfig,
    fetchBatch24h,
    openExcludeModal,
    apiFetch,
    toast,
  } = useApp();

  const [verdictFilter, setVerdictFilter] = useState<'TRUE_POSITIVE' | 'NEEDS_REVIEW' | 'FALSE_POSITIVE' | 'ALL'>('TRUE_POSITIVE');
  const [tenantFilter, setTenantFilter] = useState('');
  const [search, setSearch] = useState('');
  const [preset, setPreset] = useState('24h');
  const [fromLocal, setFromLocal] = useState(() => toLocalDatetimeValue(new Date(Date.now() - 86400_000)));
  const [toLocal, setToLocal] = useState(() => toLocalDatetimeValue(new Date()));
  const [maxAlerts, setMaxAlerts] = useState('500');
  const [reanalyzeBusy, setReanalyzeBusy] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(() => new Set());
  const [selectedSubByGroup, setSelectedSubByGroup] = useState<Map<string, Set<string>>>(() => new Map());

  useEffect(() => {
    fetchBatch24h(true);
  }, [fetchBatch24h]);

  const snap = batch24hSnapshot;
  const running = Boolean(snap?.running);
  const aiEnabled = typeof snap?.aiEnabled === 'boolean' ? snap.aiEnabled : triageConfig?.aiEnabled !== false;
  const counts = snap?.counts || {};
  const allGroups = Array.isArray(snap?.groups) ? snap!.groups : [];
  const unanalyzedCount = Number(snap?.unanalyzedCount ?? allGroups.filter((g) => g.unanalyzed).length);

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
          ...(g.alerts || []).map((a) => a.alert_id),
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allGroups, search, tenantFilter, verdictFilter]);

  async function runBatch() {
    try {
      const payload: Record<string, any> = {
        preset,
        size: Number(maxAlerts) || 500,
      };
      if (preset === 'custom') {
        payload.fromIso = new Date(fromLocal).toISOString();
        payload.toIso = new Date(toLocal).toISOString();
      }
      const res = await apiFetch<any>('/api/triage/batch24h/run', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (res.snapshot) setBatch24hSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Tarik 24 Jam dimulai' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal memulai Tarik 24 Jam: ${err.message}` });
    }
  }

  async function cancelBatch() {
    try {
      await apiFetch('/api/triage/batch24h/cancel', { method: 'POST', body: '{}' });
      toast({ type: 'info', title: 'Permintaan pembatalan dikirim' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal membatalkan: ${err.message}` });
    }
  }

  async function reanalyzeAi() {
    if (running || reanalyzeBusy) return;
    setReanalyzeBusy(true);
    try {
      const res = await apiFetch<any>('/api/triage/worker', {
        method: 'POST',
        body: JSON.stringify({ action: 'reanalyze_ai', source: 'batch24h', enableAi: true }),
      });
      if (res.snapshot) setBatch24hSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Analisis ulang AI Batch 24 Jam selesai' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal analisis ulang AI: ${err.message}` });
    } finally {
      setReanalyzeBusy(false);
    }
  }

  async function clearBatch() {
    try {
      const res = await apiFetch<any>('/api/triage/batch24h/clear', { method: 'POST', body: '{}' });
      if (res.snapshot) setBatch24hSnapshot(res.snapshot);
      setSelectedGroups(new Set());
      toast({ type: 'info', title: 'Hasil Tarik 24 Jam dibersihkan' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal membersihkan: ${err.message}` });
    }
  }

  async function mergeSelected() {
    if (selectedGroups.size < 2) return;
    try {
      const res = await apiFetch<any>('/api/triage/batch24h/merge', {
        method: 'POST',
        body: JSON.stringify({ groupIds: [...selectedGroups] }),
      });
      if (res.snapshot) setBatch24hSnapshot(res.snapshot);
      setSelectedGroups(new Set());
      toast({ type: 'info', title: `${selectedGroups.size} grup digabungkan` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menggabungkan grup: ${err.message}` });
    }
  }

  const totalChunks = Number(snap?.totalChunks || 0);
  const doneChunks = Number(snap?.processedChunks || 0);
  const pct = totalChunks > 0 ? Math.max(5, Math.min(100, Math.round((doneChunks / totalChunks) * 100))) : 0;

  return (
    <section id="view-triage-24h" role="tabpanel" aria-labelledby="tab-triage-24h">
      <VStack gap={4}>
        <div className="dip-triage-toolbar">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Heading level={2}>Tarik 24 Jam (Batch Analisis)</Heading>
            <Badge variant={running ? 'info' : 'neutral'} label={running ? 'Sedang Memproses' : 'Siap'} />
          </HStack>

          <HStack gap={2} wrap="wrap">
            <select className="dip-native-select" aria-label="Preset rentang waktu 24 jam" value={preset} onChange={(e) => setPreset(e.target.value)}>
              <option value="24h">24 Jam Terakhir</option>
              <option value="48h">48 Jam Terakhir</option>
              <option value="7d">7 Hari Terakhir</option>
              <option value="custom">Rentang Kustom…</option>
            </select>
            <Button size="sm" variant="primary" label={running ? 'Memproses…' : 'Tarik & Analisis'} isLoading={running} onClick={runBatch} />
            {running ? <Button size="sm" variant="destructive" label="Batalkan" onClick={cancelBatch} /> : null}
            <DoubleConfirmButton label="Bersihkan Hasil" armedLabel="Klik lagi untuk Hapus" onConfirm={clearBatch} />
          </HStack>
        </div>

        {preset === 'custom' ? (
          <Card padding={3} variant="muted">
            <HStack gap={3} wrap="wrap" vAlign="end">
              <label>
                <Text type="supporting" color="secondary">Dari</Text>
                <input type="datetime-local" className="dip-native-input" value={fromLocal} onChange={(e) => setFromLocal(e.target.value)} />
              </label>
              <label>
                <Text type="supporting" color="secondary">Sampai</Text>
                <input type="datetime-local" className="dip-native-input" value={toLocal} onChange={(e) => setToLocal(e.target.value)} />
              </label>
              <label style={{ inlineSize: 120 }}>
                <Text type="supporting" color="secondary">Maks Alert</Text>
                <input type="number" className="dip-native-input" min={10} max={2000} value={maxAlerts} onChange={(e) => setMaxAlerts(e.target.value)} />
              </label>
            </HStack>
          </Card>
        ) : null}

        {running ? (
          <Card padding={3} variant="muted">
            <ProgressBar
              label={snap?.phaseMessage || 'Memproses batch alert…'}
              value={totalChunks > 0 ? pct : undefined}
              hasValueLabel={totalChunks > 0}
              isIndeterminate={totalChunks <= 0}
            />
          </Card>
        ) : null}

        {(!aiEnabled || unanalyzedCount > 0) ? (
          <Banner
            status={aiEnabled ? 'warning' : 'info'}
            title={!aiEnabled ? 'AI Ollama OFF saat Batch' : `${unanalyzedCount} Grup 24 Jam Menunggu Analisis AI`}
            endContent={
              unanalyzedCount > 0 ? (
                <Button
                  id="btn-b24-reanalyze-ai"
                  size="sm"
                  variant="primary"
                  label={running || reanalyzeBusy ? 'Sedang Menganalisis…' : `Analisis Ulang AI (${unanalyzedCount})`}
                  isDisabled={running || reanalyzeBusy}
                  isLoading={reanalyzeBusy}
                  onClick={reanalyzeAi}
                />
              ) : null
            }
          />
        ) : null}

        <TabList value={verdictFilter} onChange={(v) => setVerdictFilter(v as any)} hasDivider role="tablist" aria-label="Filter verdict batch 24 jam">
          <Tab value="TRUE_POSITIVE" label={`True Positive (${counts.TRUE_POSITIVE || 0})`} />
          <Tab value="NEEDS_REVIEW" label={`Perlu Ditinjau (${counts.NEEDS_REVIEW || 0})`} />
          <Tab value="FALSE_POSITIVE" label={`False Positive (${counts.FALSE_POSITIVE || 0})`} />
          <Tab value="ALL" label={`Semua (${counts.total || 0})`} />
        </TabList>

        <HStack gap={2} wrap="wrap" vAlign="center" hAlign="between">
          <HStack gap={2} wrap="wrap">
            <input
              id="b24-search"
              type="search"
              className="dip-native-input"
              style={{ maxInlineSize: 280 }}
              value={search}
              placeholder="Cari di Tarik 24 Jam… (/)"
              aria-label="Cari batch 24 jam"
              onChange={(e) => setSearch(e.target.value)}
            />
            <select className="dip-native-select" aria-label="Filter tenant 24 jam" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
              <option value="">Semua Tenant</option>
              {(snap?.tenants || []).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </HStack>

          {selectedGroups.size > 0 ? (
            <HStack gap={2}>
              <Badge variant="info" label={`${selectedGroups.size} dipilih`} />
              {selectedGroups.size >= 2 ? <Button size="sm" variant="primary" label="Gabung Grup" onClick={mergeSelected} /> : null}
              <Button size="sm" variant="secondary" label="Exclude Terpilih" onClick={() => openExcludeModal({ source: 'batch24h', isBatch24h: true, groupIds: [...selectedGroups] })} />
            </HStack>
          ) : null}
        </HStack>

        {!filteredGroups.length ? (
          <Card padding={6} variant="muted">
            <VStack gap={1} hAlign="center">
              <Heading level={3}>Belum ada hasil Tarik 24 Jam</Heading>
              <Text type="supporting" color="secondary">Klik Tarik &amp; Analisis untuk memindai window waktu yang dipilih.</Text>
            </VStack>
          </Card>
        ) : (
          <VStack gap={3}>
            {filteredGroups.map((group) => (
              <TriageGroupCard
                key={group.group_id}
                group={group}
                isBatch24h
                backView="triage-24h"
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
                onAfterMutation={(nextSnap) => setBatch24hSnapshot(nextSnap)}
              />
            ))}
          </VStack>
        )}
      </VStack>
    </section>
  );
}
