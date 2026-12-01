import { useCallback, useEffect, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { fmtWib, formatCaseIdBadge } from '../lib/api';
import { CopyButton } from '../components/CopyButton';

export function TriageHistoryView() {
  const { openInspector, openRawJsonModal, apiFetch, toast } = useApp();

  const [items, setItems] = useState<any[]>([]);
  const [tenants, setTenants] = useState<string[]>([]);
  const [tenantFilter, setTenantFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [fetchingId, setFetchingId] = useState<string | null>(null);

  const fetchHistory = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '150' });
      if (tenantFilter) params.set('tenant', tenantFilter);
      if (search.trim()) params.set('q', search.trim());
      const data = await apiFetch<any>('/api/triage/history?' + params.toString());
      setItems(Array.isArray(data?.items) ? data.items : []);
      if (Array.isArray(data?.tenants)) setTenants(data.tenants);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal memuat Audit Triage: ${err.message}` });
    } finally {
      setLoading(false);
    }
  }, [apiFetch, search, tenantFilter, toast]);

  useEffect(() => {
    fetchHistory();
  }, [fetchHistory]);

  async function fetchFromWazuh(historyId: string) {
    setFetchingId(historyId);
    try {
      const res = await apiFetch<any>(`/api/triage/history/${encodeURIComponent(historyId)}/fetch-wazuh`, {
        method: 'POST',
        body: '{}',
      });
      const fetchedAlerts: any[] = Array.isArray(res?.alerts) ? res.alerts : [];
      toast({ type: 'info', title: `${fetchedAlerts.length} alert berhasil ditarik ulang dari Wazuh` });
      if (fetchedAlerts.length > 0) {
        const entry = items.find((it) => it.history_id === historyId);
        openInspector({
          source: 'history',
          backView: 'triage-history',
          title: entry?.incident_title || `Audit Triage (${entry?.tenant_mapped || entry?.tenant || ''})`,
          tenant: entry?.tenant_mapped || entry?.tenant || '—',
          alerts: fetchedAlerts,
        });
      }
      await fetchHistory();
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menarik ulang dari Wazuh: ${err.message}` });
    } finally {
      setFetchingId(null);
    }
  }

  return (
    <section id="view-triage-history" role="tabpanel" aria-labelledby="tab-triage-history">
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
          <Heading level={2}>Audit Triage (Case Promoted)</Heading>
          <Button size="sm" variant="ghost" label="Segarkan" isLoading={loading} onClick={fetchHistory} />
        </HStack>

        <HStack gap={2} wrap="wrap">
          <input
            id="trghist-search"
            type="search"
            className="dip-native-input"
            style={{ maxInlineSize: 280 }}
            value={search}
            placeholder="Cari Case, Alert ID, Tenant… (/)"
            aria-label="Cari Audit Triage"
            onChange={(e) => setSearch(e.target.value)}
          />
          <select className="dip-native-select" aria-label="Filter tenant audit" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
            <option value="">Semua Tenant</option>
            {tenants.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </HStack>

        {!items.length && !loading ? (
          <Card padding={6} variant="muted">
            <VStack gap={1} hAlign="center">
              <Heading level={3}>Belum ada catatan Audit Triage</Heading>
              <Text type="supporting" color="secondary">Alert ID yang dibuatkan case dari AI Triage akan dicatat permanen di sini.</Text>
            </VStack>
          </Card>
        ) : (
          <VStack gap={3}>
            {items.map((entry) => {
              const ids: string[] = entry.wazuh_alert_ids || [];
              const dql = `_id:(${ids.map((id) => `"${id}"`).join(' OR ')})`;
              const firstAlert = Array.isArray(entry.alerts) && entry.alerts.length ? entry.alerts[0] : null;
              return (
                <Card key={entry.history_id} padding={4} className="diptera-card-item">
                  <VStack gap={2}>
                    <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                      <HStack gap={2} vAlign="center" wrap="wrap">
                        <Badge variant="teal" label={entry.tenant_mapped || 'unassigned'} />
                        {entry.iris_case_id ? <Badge variant="info" label={formatCaseIdBadge(entry.iris_case_id)} /> : null}
                        {entry.ai_verdict ? <Badge variant="warning" label={entry.ai_verdict} /> : null}
                        <Badge variant="neutral" label={`${ids.length} alert ID`} />
                      </HStack>
                      <Text type="supporting" color="secondary" className="mono tabular">{fmtWib(entry.promoted_at)}</Text>
                    </HStack>

                    <Heading level={3}>{entry.incident_title || entry.history_id}</Heading>

                    <HStack gap={2} wrap="wrap" vAlign="center">
                      <Text type="supporting" color="secondary" className="mono" style={{ maxInlineSize: 560, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {dql}
                      </Text>
                      <CopyButton text={dql} label="Salin DQL" />
                    </HStack>

                    <HStack gap={2} wrap="wrap">
                      <Button
                        size="sm"
                        variant="secondary"
                        label="Tarik Ulang dari Wazuh"
                        isLoading={fetchingId === entry.history_id}
                        onClick={() => fetchFromWazuh(entry.history_id)}
                      />
                      {Array.isArray(entry.alerts) && entry.alerts.length > 0 ? (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            label={`Inspeksi ${entry.alerts.length} Alert`}
                            onClick={() => openInspector({
                              source: 'history',
                              backView: 'triage-history',
                              title: entry.incident_title || entry.history_id,
                              tenant: entry.tenant_mapped || entry.tenant || '—',
                              alerts: entry.alerts,
                            })}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            label="Raw JSON"
                            onClick={() => openRawJsonModal(`Audit ${entry.history_id}`, firstAlert.raw_wazuh_alert || firstAlert)}
                          />
                        </>
                      ) : null}
                    </HStack>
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
