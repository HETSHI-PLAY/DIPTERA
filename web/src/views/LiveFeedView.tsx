import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { toLocalDatetimeValue, useVisibilityPolling } from '../lib/api';
import {
  collectDiscoveredFieldKeys,
  DEFAULT_LIVE_FIELDS,
  isBlockedColumnKey,
  LIVE_FIELDS_KEY,
  loadStoredFields,
  normalizeColumnKey,
  saveStoredFields,
} from '../lib/wazuhFields';
import { WazuhDiscoverTable, WazuhFieldPicker } from '../components/WazuhDiscoverTable';

type LiveScope = 'watermark' | 'range';
type LiveRange = '15m' | '1h' | '6h' | '24h' | '7d' | 'custom';

export function LiveFeedView() {
  const {
    activeWorkspace,
    triageSnapshot,
    setTriageSnapshot,
    triageConfig,
    setTriageConfig,
    promoteTriageAlertsToForm,
    openExcludeModal,
    apiFetch,
    toast,
  } = useApp();

  const [scope, setScope] = useState<LiveScope>('watermark');
  const [range, setRange] = useState<LiveRange>('1h');
  const [customFrom, setCustomFrom] = useState(() => toLocalDatetimeValue(new Date(Date.now() - 3600000)));
  const [customTo, setCustomTo] = useState(() => toLocalDatetimeValue(new Date()));
  const [customSize, setCustomSize] = useState('500');

  const [tenantFilter, setTenantFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [rawItems, setRawItems] = useState<any[]>([]);
  const [liveMeta, setLiveMeta] = useState<{ totalHits: number; rawCount: number; parityMatch: boolean; hasLoaded: boolean }>({
    totalHits: 0,
    rawCount: 0,
    parityMatch: true,
    hasLoaded: false,
  });

  const [fields, setFields] = useState<string[]>(() => loadStoredFields(LIVE_FIELDS_KEY, DEFAULT_LIVE_FIELDS));
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const fetchLive = useCallback(async (silent = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    if (!silent) setLoading(true);
    try {
      const effectiveRange = scope === 'watermark' ? 'watermark' : range;
      const params = new URLSearchParams({
        scope,
        range: effectiveRange,
        size: String(Math.min(1000, Math.max(10, Number(customSize) || 500))),
      });
      if (effectiveRange === 'custom') {
        const fromMs = Date.parse(customFrom);
        const toMs = Date.parse(customTo);
        if (!Number.isNaN(fromMs)) params.set('from', new Date(fromMs).toISOString());
        if (!Number.isNaN(toMs)) params.set('to', new Date(toMs).toISOString());
      }
      const data = await apiFetch<any>('/api/triage/live?' + params.toString(), { signal: ctrl.signal });
      const items = Array.isArray(data?.items) ? data.items : [];
      setRawItems(items);
      setLiveMeta({
        totalHits: Number(data?.totalHits ?? items.length),
        rawCount: Number(data?.rawCount ?? items.length),
        parityMatch: Boolean(data?.parityMatch ?? true),
        hasLoaded: true,
      });
    } catch (err: any) {
      if (err?.name !== 'AbortError' && !silent) {
        toast({ type: 'error', title: `Gagal menarik Live Feed: ${err.message}` });
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [apiFetch, customFrom, customSize, customTo, range, scope, toast]);

  useEffect(() => {
    if (scope === 'range' && range === 'custom') return;
    fetchLive(false);
    return () => abortRef.current?.abort();
  }, [fetchLive, range, scope]);

  const refreshSec = Math.max(3, Number(triageConfig?.wazuh?.liveRefreshSec || 10));
  useVisibilityPolling(() => fetchLive(true), refreshSec * 1000, autoRefresh);

  const workerEnabled = typeof triageSnapshot?.workerEnabled === 'boolean'
    ? triageSnapshot.workerEnabled
    : Boolean(triageConfig?.workerEnabled);
  const wazuhConfigured = Boolean(String(triageConfig?.wazuh?.url || '').trim());

  async function resumeCatchUp() {
    try {
      const res = await apiFetch<any>('/api/triage/worker', {
        method: 'POST',
        body: JSON.stringify({ action: 'resume_catch_up' }),
      });
      if (res.config) setTriageConfig(res.config);
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Polling diaktifkan & gap dikejar' });
      fetchLive(true);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal catch-up: ${err.message}` });
    }
  }

  function updateFields(next: string[]) {
    setFields(next);
    saveStoredFields(LIVE_FIELDS_KEY, next);
  }

  function handleToggleColumn(rawKey: string) {
    if (isBlockedColumnKey(rawKey)) return;
    const normalizedKey = normalizeColumnKey(rawKey);
    if (fields.includes(normalizedKey)) {
      if (fields.length <= 1) {
        toast({ type: 'info', title: 'Minimal 1 kolom harus aktif' });
        return;
      }
      updateFields(fields.filter((k) => k !== normalizedKey));
    } else {
      updateFields([...fields, normalizedKey]);
    }
  }

  async function promoteAlertRow(row: any) {
    const id = String(row.alert_id || row._id || '');
    setPromotingId(id);
    try {
      const res = await apiFetch<any>('/api/triage/promote', {
        method: 'POST',
        body: JSON.stringify({
          rawAlerts: [{ alert_id: id, raw_wazuh_alert: row.raw_wazuh_alert || row }],
          tenant: row.tenant,
          incidentTitle: row.rule_description,
          aiVerdict: 'MANUAL_PROMOTE',
          workspace: activeWorkspace,
          resetWatermark: false,
        }),
      });
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      promoteTriageAlertsToForm({
        tenant: res.tenant || row.tenant,
        chunks: res.chunks || [[row.raw_wazuh_alert || row]],
        workspace: activeWorkspace,
      });
      toast({ type: 'info', title: 'Alert dikirim ke Antrian Form & dicatat ke Audit Triage' });
    } catch {
      promoteTriageAlertsToForm({
        tenant: row.tenant,
        chunks: [[row.raw_wazuh_alert || row]],
        workspace: activeWorkspace,
      });
      toast({ type: 'info', title: 'Alert dikirim ke Antrian Form' });
    } finally {
      setPromotingId(null);
    }
  }

  const tenants = useMemo(() => {
    const set = new Set<string>();
    for (const it of rawItems) {
      if (it?.tenant) set.add(String(it.tenant));
    }
    return Array.from(set).sort();
  }, [rawItems]);

  const visibleItems = useMemo(() => {
    const tf = tenantFilter.trim().toLowerCase();
    const sf = statusFilter.trim();
    const q = search.trim().toLowerCase();
    return rawItems.filter((it) => {
      if (tf && String(it.tenant || '').toLowerCase() !== tf) return false;
      if (sf && it.status_code !== sf) return false;
      if (q) {
        const hay = [
          it.alert_id,
          it.tenant,
          it.agent_name,
          it.rule_id,
          it.rule_description,
          it.src_ip,
          it.path,
          it.status_label,
          it.raw_wazuh_alert?.full_log,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rawItems, search, statusFilter, tenantFilter]);

  const discoveredKeys = useMemo(() => collectDiscoveredFieldKeys(rawItems), [rawItems]);

  return (
    <section id="view-live-feed" role="tabpanel" aria-labelledby="tab-live-feed">
      <VStack gap={4}>
        {/* Header Toolbar */}
        <div className="dip-triage-toolbar">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Heading level={2}>Live Feed Wazuh</Heading>
            <Badge
              variant={liveMeta.hasLoaded && liveMeta.parityMatch ? 'info' : 'neutral'}
              label={
                liveMeta.hasLoaded
                  ? `Wazuh Hits: ${liveMeta.totalHits} · Ditampilkan: ${visibleItems.length} (${liveMeta.parityMatch ? '1:1 Match' : 'Terfilter'})`
                  : 'Memuat…'
              }
            />
          </HStack>

          <HStack gap={2} vAlign="center" wrap="wrap">
            <select
              className="dip-native-select"
              aria-label="Cakupan Live Feed"
              value={scope === 'watermark' ? 'watermark' : range}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'watermark') {
                  setScope('watermark');
                } else {
                  setScope('range');
                  setRange(v as LiveRange);
                }
              }}
            >
              <option value="watermark">Sejak Watermark</option>
              <option value="15m">15 Menit Terakhir</option>
              <option value="1h">1 Jam Terakhir</option>
              <option value="6h">6 Jam Terakhir</option>
              <option value="24h">1 Hari Terakhir</option>
              <option value="7d">1 Minggu Terakhir</option>
              <option value="custom">Rentang Kustom…</option>
            </select>
            <CheckboxInput label={`Auto-refresh (${refreshSec}s)`} value={autoRefresh} onChange={setAutoRefresh} />
            <Button
              id="btn-live-fields"
              size="sm"
              variant={fieldsOpen ? 'secondary' : 'ghost'}
              label={`Kolom Field (${fields.length})`}
              onClick={() => setFieldsOpen((o) => !o)}
            />
            <Button size="sm" variant="primary" label="Segarkan Live" isLoading={loading} onClick={() => fetchLive(false)} />
            {rawItems.length > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                label="Kosongkan"
                onClick={() => {
                  setRawItems([]);
                  setExpandedIds(new Set());
                  setLiveMeta({ totalHits: 0, rawCount: 0, parityMatch: true, hasLoaded: false });
                }}
              />
            ) : null}
          </HStack>
        </div>

        {/* Custom Range Bar */}
        {scope === 'range' && range === 'custom' ? (
          <Card padding={3}>
            <HStack gap={3} wrap="wrap" vAlign="end">
              <label>
                <Text type="supporting" color="secondary">Dari (WIB / Lokal)</Text>
                <input
                  type="datetime-local"
                  className="dip-native-input"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                />
              </label>
              <label>
                <Text type="supporting" color="secondary">Sampai (WIB / Lokal)</Text>
                <input
                  type="datetime-local"
                  className="dip-native-input"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                />
              </label>
              <label>
                <Text type="supporting" color="secondary">Maks Alert</Text>
                <input
                  type="number"
                  className="dip-native-input mono"
                  style={{ inlineSize: 100 }}
                  min={10}
                  max={1000}
                  value={customSize}
                  onChange={(e) => setCustomSize(e.target.value)}
                />
              </label>
              <Button size="sm" variant="primary" label="Tarik Rentang Ini" isLoading={loading} onClick={() => fetchLive(false)} />
            </HStack>
          </Card>
        ) : null}

        {wazuhConfigured && !workerEnabled ? (
          <Banner
            status="warning"
            title="Polling Otomatis AI Triage Sedang OFF"
            description="Live Feed tetap membaca Wazuh Indexer secara langsung, namun alert belum diproses AI Triage."
            endContent={<Button size="sm" variant="primary" label="Aktifkan & Tarik Gap" onClick={resumeCatchUp} />}
          />
        ) : null}

        {/* Field Picker Panel */}
        {fieldsOpen ? (
          <WazuhFieldPicker
            selectedFields={fields}
            defaults={DEFAULT_LIVE_FIELDS}
            allowStatus={true}
            discoveredKeys={discoveredKeys}
            onChange={updateFields}
            onClose={() => setFieldsOpen(false)}
            onMinOneWarning={() => toast({ type: 'info', title: 'Minimal 1 kolom harus aktif' })}
          />
        ) : null}

        {/* Filters */}
        <HStack gap={2} wrap="wrap">
          <input
            id="live-search"
            type="search"
            className="dip-native-input"
            style={{ maxInlineSize: 300 }}
            value={search}
            placeholder="Cari Rule ID, path, IP, log… (/)"
            aria-label="Cari di Live Feed"
            onChange={(e) => setSearch(e.target.value)}
          />
          <select className="dip-native-select" aria-label="Filter tenant" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
            <option value="">Semua Tenant</option>
            {tenants.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <select className="dip-native-select" aria-label="Filter status Diptera" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">Semua Status</option>
            <option value="queued_tp">Queued (True Positive)</option>
            <option value="queued_review">Queued (Needs Review)</option>
            <option value="queued_fp">Queued (False Positive)</option>
            <option value="excluded">Excluded (Whitelist)</option>
            <option value="case_created">Case Created</option>
            <option value="dismissed">Dismissed</option>
            <option value="pending">Belum Di-triage</option>
          </select>
        </HStack>

        {/* Discover Table */}
        {!visibleItems.length && !loading ? (
          <Card padding={6} variant="muted">
            <VStack gap={1} hAlign="center">
              <Heading level={3}>Belum ada alert di Live Feed</Heading>
              <Text type="supporting" color="secondary">Periksa konfigurasi Wazuh Indexer di Pengaturan atau perluas rentang waktu.</Text>
            </VStack>
          </Card>
        ) : (
          <WazuhDiscoverTable
            rows={visibleItems}
            columns={fields}
            expandedIds={expandedIds}
            showCheckbox={false}
            onToggleExpand={(id) =>
              setExpandedIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            onToggleColumn={handleToggleColumn}
            renderRowActions={(row) => {
              const id = String(row.alert_id || row._id || '');
              return (
                <Button
                  size="sm"
                  variant="primary"
                  label="Ke Form"
                  isLoading={promotingId === id}
                  onClick={() => promoteAlertRow(row)}
                />
              );
            }}
            renderExpandedActions={(row) => {
              const id = String(row.alert_id || row._id || '');
              return (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    label="Exclude Pola Ini"
                    onClick={() =>
                      openExcludeModal({
                        source: 'live',
                        tenant: row.tenant,
                        rawAlerts: [row.raw_wazuh_alert || row],
                        title: row.rule_description,
                        toastTitle: 'Rule exclude disimpan',
                      })
                    }
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    label="Kirim ke Form"
                    isLoading={promotingId === id}
                    onClick={() => promoteAlertRow(row)}
                  />
                </>
              );
            }}
          />
        )}
      </VStack>
    </section>
  );
}
