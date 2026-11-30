import { useCallback, useEffect, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { fmtWib } from '../lib/api';

export function TriageStatsView() {
  const { apiFetch, toast } = useApp();
  const [stats, setStats] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<any>('/api/triage/stats');
      if (res?.ok) setStats(res);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal memuat statistik: ${err.message}` });
    } finally {
      setLoading(false);
    }
  }, [apiFetch, toast]);

  useEffect(() => {
    load();
  }, [load]);

  const kpis = [
    { label: 'Total Alert Ditarik', val: stats?.totalFetchedAlerts ?? 0 },
    { label: 'Alert Dianalisis AI', val: stats?.totalAnalyzedAlerts ?? 0 },
    { label: 'Total Excluded', val: stats?.totalExcludedAlerts ?? 0 },
    { label: 'Promoted ke Case', val: stats?.promotedGroups ?? 0 },
  ];

  const excludedRows: any[] = Array.isArray(stats?.topExcludedRules) ? stats.topExcludedRules : [];

  return (
    <section id="view-triage-stats" role="tabpanel" aria-labelledby="tab-triage-stats">
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center">
          <Heading level={2}>Statistik &amp; Efektivitas AI Triage</Heading>
          <Button size="sm" variant="ghost" label="Segarkan" isLoading={loading} onClick={load} />
        </HStack>

        <div className="dip-grid-kpi">
          {kpis.map((k) => (
            <Card key={k.label} padding={4}>
              <VStack gap={1}>
                <Text type="supporting" color="secondary">{k.label}</Text>
                <Heading level={2} className="mono tabular">{String(k.val)}</Heading>
              </VStack>
            </Card>
          ))}
        </div>

        <Heading level={3}>Top Excluded Rules</Heading>
        {!excludedRows.length ? (
          <Card padding={4} variant="muted">
            <Text type="supporting" color="secondary">Belum ada hit rule exclude tercatat.</Text>
          </Card>
        ) : (
          <div className="dip-table-wrap">
            <table className="dip-table">
              <thead>
                <tr>
                  <th scope="col">Rule / Pola</th>
                  <th scope="col">Tenant</th>
                  <th scope="col">Total Hit</th>
                  <th scope="col">Terakhir Terpicu</th>
                </tr>
              </thead>
              <tbody>
                {excludedRows.map((r, i) => (
                  <tr key={i}>
                    <td className="mono">{r.ruleLabel}</td>
                    <td><Badge variant={r.tenant ? 'teal' : 'neutral'} label={r.tenant || 'Global'} /></td>
                    <td className="mono tabular">{r.count}</td>
                    <td className="mono tabular">{r.lastAt ? fmtWib(r.lastAt) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </VStack>
    </section>
  );
}
