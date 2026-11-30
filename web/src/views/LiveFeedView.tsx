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
import { fmtWib, useVisibilityPolling } from '../lib/api';
import { flattenWazuhDoc } from '../lib/flattenAlert';
import { CopyButton } from '../components/CopyButton';

export function LiveFeedView() {
  const {
    activeWorkspace,
    triageSnapshot,
    setTriageSnapshot,
    triageConfig,
    setTriageConfig,
    promoteTriageAlertsToForm,
    openExcludeModal,
    openRawJsonModal,
    openInspector,
    apiFetch,
    toast,
  } = useApp();

  const [windowMin, setWindowMin] = useState('15');
  const [tenantFilter, setTenantFilter] = useState('');
  const [sevFilter, setSevFilter] = useState('');
  const [search, setSearch] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [items, setItems] = useState<any[]>([]);
  const [tenants, setTenants] = useState<string[]>([]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const fetchLive = useCallback(async (silent = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    if (!silent) setLoading(true);
    try {
      const params = new URLSearchParams({ windowMin, size: '120' });
      if (tenantFilter) params.set('tenant', tenantFilter);
      if (sevFilter) params.set('minLevel', sevFilter);
      if (search.trim()) params.set('q', search.trim());
      const data = await apiFetch<any>('/api/triage/live?' + params.toString(), { signal: ctrl.signal });
      setItems(Array.isArray(data?.items) ? data.items : []);
      if (Array.isArray(data?.tenants)) setTenants(data.tenants);
    } catch (err: any) {
      if (err?.name !== 'AbortError' && !silent) {
        toast({ type: 'error', title: `Gagal menarik Live Feed: ${err.message}` });
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [apiFetch, search, sevFilter, tenantFilter, toast, windowMin]);

  useEffect(() => {
    fetchLive(false);
    return () => abortRef.current?.abort();
  }, [fetchLive]);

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
        body: JSON.stringify({ action: 'resume_and_catchup' }),
      });
      if (res.config) setTriageConfig(res.config);
      if (res.snapshot) setTriageSnapshot(res.snapshot);
      toast({ type: 'info', title: 'Polling diaktifkan & gap dikejar' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal catch-up: ${err.message}` });
    }
  }

  const visibleItems = useMemo(() => items, [items]);

  return (
    <section id="view-live-feed" role="tabpanel" aria-labelledby="tab-live-feed">
      <VStack gap={4}>
        <div className="dip-triage-toolbar">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Heading level={2}>Live Feed Wazuh</Heading>
            <Badge variant="info" label={`${visibleItems.length} alert`} />
          </HStack>

          <HStack gap={3} vAlign="center" wrap="wrap">
            <CheckboxInput label={`Auto-refresh (${refreshSec}s)`} value={autoRefresh} onChange={setAutoRefresh} />
            <Button size="sm" variant="primary" label="Segarkan Sekarang" isLoading={loading} onClick={() => fetchLive(false)} />
          </HStack>
        </div>

        {wazuhConfigured && !workerEnabled ? (
          <Banner
            status="warning"
            title="Polling Otomatis AI Triage Sedang OFF"
            description="Live Feed tetap membaca Wazuh Indexer secara langsung, namun alert belum diproses AI Triage."
            endContent={<Button size="sm" variant="primary" label="Aktifkan & Tarik Gap" onClick={resumeCatchUp} />}
          />
        ) : null}

        <HStack gap={2} wrap="wrap">
          <input
            id="live-search"
            type="search"
            className="dip-native-input"
            style={{ maxInlineSize: 280 }}
            value={search}
            placeholder="Cari rule, agent, IP, path… (/)"
            aria-label="Cari di Live Feed"
            onChange={(e) => setSearch(e.target.value)}
          />
          <select className="dip-native-select" aria-label="Window Live Feed" value={windowMin} onChange={(e) => setWindowMin(e.target.value)}>
            <option value="5">5 Menit Terakhir</option>
            <option value="15">15 Menit Terakhir</option>
            <option value="60">1 Jam Terakhir</option>
            <option value="360">6 Jam Terakhir</option>
          </select>
          <select className="dip-native-select" aria-label="Filter tenant" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
            <option value="">Semua Tenant</option>
            {tenants.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          <select className="dip-native-select" aria-label="Filter severity minimal" value={sevFilter} onChange={(e) => setSevFilter(e.target.value)}>
            <option value="">Semua Level</option>
            <option value="7">Medium+ (Lv ≥ 7)</option>
            <option value="12">High+ (Lv ≥ 12)</option>
            <option value="15">Critical (Lv ≥ 15)</option>
          </select>
        </HStack>

        {!visibleItems.length && !loading ? (
          <Card padding={6} variant="muted">
            <VStack gap={1} hAlign="center">
              <Heading level={3}>Belum ada alert di Live Feed</Heading>
              <Text type="supporting" color="secondary">Periksa konfigurasi Wazuh Indexer di Pengaturan atau perluas rentang waktu.</Text>
            </VStack>
          </Card>
        ) : (
          <VStack gap={3}>
            {visibleItems.map((al) => {
              const id = al.alert_id || al._id;
              const isOpen = expandedIds.has(id);
              const fields = isOpen ? flattenWazuhDoc(al.raw_wazuh_alert || al, id) : [];
              return (
                <Card key={id} padding={3} className="diptera-card-item">
                  <VStack gap={2}>
                    <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                      <HStack gap={2} vAlign="center" wrap="wrap">
                        <Badge variant={Number(al.rule_level) >= 12 ? 'error' : Number(al.rule_level) >= 7 ? 'warning' : 'neutral'} label={`Lv ${al.rule_level || 0}`} />
                        <Badge variant="teal" label={al.tenant || 'unassigned'} />
                        <Text weight="semibold">{al.rule_description || 'Wazuh Alert'}</Text>
                      </HStack>
                      <Text type="supporting" color="secondary" className="mono tabular">{fmtWib(al.timestamp)}</Text>
                    </HStack>

                    <HStack gap={3} wrap="wrap">
                      <Text type="supporting" className="mono">Agent: {al.agent_name || '—'}</Text>
                      <Text type="supporting" className="mono">Rule: {al.rule_id || '—'}</Text>
                      <Text type="supporting" className="mono">IP: {al.src_ip || '—'}</Text>
                      {al.path ? <Text type="supporting" className="mono">Path: {al.path}</Text> : null}
                    </HStack>

                    <HStack gap={1.5} wrap="wrap">
                      <Button
                        size="sm"
                        variant="primary"
                        label="Buat Case"
                        onClick={() => {
                          promoteTriageAlertsToForm({
                            tenant: al.tenant,
                            chunks: [[al.raw_wazuh_alert || al]],
                            workspace: activeWorkspace,
                          });
                          toast({ type: 'info', title: 'Alert dikirim ke Antrian Form' });
                        }}
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        label={isOpen ? 'Tutup Field' : 'Expand Field'}
                        onClick={() =>
                          setExpandedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(id)) next.delete(id);
                            else next.add(id);
                            return next;
                          })
                        }
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        label="Inspeksi"
                        onClick={() => openInspector({ alert: al, backView: 'live-feed', source: 'live' })}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        label="Exclude"
                        onClick={() =>
                          openExcludeModal({
                            source: 'live',
                            tenant: al.tenant,
                            rawAlerts: [al.raw_wazuh_alert || al],
                            title: al.rule_description,
                          })
                        }
                      />
                      <Button size="sm" variant="ghost" label="Raw JSON" onClick={() => openRawJsonModal(`Alert ${id}`, al.raw_wazuh_alert || al)} />
                      {id ? <CopyButton text={String(id)} label="Salin ID" /> : null}
                    </HStack>

                    {isOpen ? (
                      <div className="dip-table-wrap">
                        <table className="dip-table">
                          <thead>
                            <tr>
                              <th scope="col">Field</th>
                              <th scope="col">Value</th>
                              <th scope="col">Salin</th>
                            </tr>
                          </thead>
                          <tbody>
                            {fields.map((f) => (
                              <tr key={f.key}>
                                <td className="mono">{f.key}</td>
                                <td className="mono" style={{ wordBreak: 'break-all' }}>{f.value}</td>
                                <td><CopyButton text={f.value} label="Salin" size="sm" /></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </VStack>
                </Card>
              );
            })}
          </VStack>
        )}
      </VStack>
    </section>
  );
}
