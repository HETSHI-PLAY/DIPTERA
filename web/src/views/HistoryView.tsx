import { useCallback, useEffect, useRef, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { fmtWib, formatCaseIdBadge, irisCaseLink } from '../lib/api';
import type { HistoryRecord, WorkspaceId } from '../types/diptera';
import { CopyButton } from '../components/CopyButton';
import { DoubleConfirmButton } from '../components/DoubleConfirmButton';
import { MarkdownView } from '../components/MarkdownView';
import { NativeDialog } from '../components/NativeDialog';

export function HistoryView() {
  const { activeWorkspace, workspaces, historyCounts, setHistoryCounts, apiFetch, fetchSharedState, toast } = useApp();

  const [ws, setWs] = useState<WorkspaceId>(activeWorkspace);
  const [search, setSearch] = useState('');
  const [tenantFilter, setTenantFilter] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  const [items, setItems] = useState<HistoryRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [previewRec, setPreviewRec] = useState<HistoryRecord | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const fetchHistory = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setLoading(true);
    try {
      const params = new URLSearchParams({ workspace: ws, limit: '200' });
      if (search.trim()) params.set('q', search.trim());
      if (tenantFilter) params.set('tenant', tenantFilter);
      if (modeFilter && ws === 'asoc') params.set('mode', modeFilter);

      const data = await apiFetch<any>('/api/history?' + params.toString(), { signal: ctrl.signal });
      setItems(Array.isArray(data?.items) ? data.items : []);
      if (data?.counts) setHistoryCounts(data.counts);
    } catch (err: any) {
      if (err?.name !== 'AbortError') toast({ type: 'error', title: `Gagal memuat riwayat: ${err.message}` });
    } finally {
      setLoading(false);
    }
  }, [apiFetch, modeFilter, search, setHistoryCounts, tenantFilter, toast, ws]);

  useEffect(() => {
    fetchHistory();
    return () => abortRef.current?.abort();
  }, [fetchHistory]);

  const tenants = workspaces[ws].counters.tenants || [];

  function exportJson() {
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diptera-history-${ws}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function clearHistory() {
    try {
      await apiFetch(`/api/history?workspace=${encodeURIComponent(ws)}`, { method: 'DELETE' });
      toast({ type: 'info', title: `Riwayat ${ws.toUpperCase()} dikosongkan` });
      await fetchHistory();
      fetchSharedState(true);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal mengosongkan riwayat: ${err.message}` });
    }
  }

  return (
    <section id="view-history" role="tabpanel" aria-labelledby="tab-history">
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
          <Heading level={2}>Riwayat Bersama ({ws.toUpperCase()})</Heading>
          <HStack gap={2} wrap="wrap">
            <Button size="sm" variant="ghost" label="Segarkan" onClick={fetchHistory} isLoading={loading} />
            <Button size="sm" variant="ghost" label="Ekspor JSON" onClick={exportJson} />
            <DoubleConfirmButton label="Kosongkan Riwayat" armedLabel="Klik lagi untuk Hapus" onConfirm={clearHistory} />
          </HStack>
        </HStack>

        <TabList value={ws} onChange={(v) => setWs(v === 'soc' ? 'soc' : 'asoc')} hasDivider role="tablist" aria-label="Workspace Riwayat">
          <Tab value="asoc" label={`ASOC (${historyCounts.asoc ?? 0})`} />
          <Tab value="soc" label={`SOC (${historyCounts.soc ?? 0})`} />
        </TabList>

        <HStack gap={2} wrap="wrap">
          <input
            id="hist-search"
            type="search"
            className="dip-native-input"
            style={{ maxInlineSize: 280 }}
            value={search}
            placeholder="Cari case / tiket / tenant / analis… (/)"
            aria-label="Cari riwayat"
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            className="dip-native-select"
            aria-label="Filter tenant riwayat"
            value={tenantFilter}
            onChange={(e) => setTenantFilter(e.target.value)}
          >
            <option value="">Semua Tenant</option>
            {tenants.map((t) => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
          {ws === 'asoc' ? (
            <select
              className="dip-native-select"
              aria-label="Filter mode ASOC"
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
            >
              <option value="">Semua Mode</option>
              <option value="reporting">Reporting</option>
              <option value="repeating">Repeating</option>
            </select>
          ) : null}
        </HStack>

        {!items.length && !loading ? (
          <Card padding={6} variant="muted">
            <VStack gap={1} hAlign="center">
              <Heading level={3}>Belum ada riwayat tersimpan</Heading>
              <Text type="supporting" color="secondary">
                Laporan yang dikirim pada workspace {ws.toUpperCase()} akan tercatat otomatis di sini.
              </Text>
            </VStack>
          </Card>
        ) : (
          <div className="dip-table-wrap">
            <table className="dip-table">
              <thead>
                <tr>
                  <th scope="col">Waktu</th>
                  <th scope="col">Tenant</th>
                  <th scope="col">Tiket</th>
                  <th scope="col">Case ID</th>
                  <th scope="col">Case &amp; Severity</th>
                  <th scope="col">Status</th>
                  <th scope="col">Analis / Reviewer</th>
                  <th scope="col">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {items.map((rec) => {
                  const cidHref = rec.irisCaseId ? irisCaseLink(rec.irisCaseId, workspaces[ws].settings.irisBaseUrl) : null;
                  return (
                    <tr key={rec.id} className="diptera-card-item">
                      <td className="mono tabular">{fmtWib(rec.createdAt || rec.updatedAt)}</td>
                      <td>{rec.tenant ? <Badge variant="teal" label={rec.tenant} /> : '—'}</td>
                      <td className="mono tabular">{rec.ticketNumber || '—'}</td>
                      <td className="mono tabular">
                        {rec.irisCaseId ? (
                          cidHref ? (
                            <a href={cidHref} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--dip-accent-text)' }}>
                              {formatCaseIdBadge(rec.irisCaseId)}
                            </a>
                          ) : formatCaseIdBadge(rec.irisCaseId)
                        ) : '—'}
                      </td>
                      <td>
                        <VStack gap={0.5}>
                          <Text weight="medium">{rec.caseName || '—'}</Text>
                          {rec.severity ? <Badge variant="warning" label={rec.severity} /> : null}
                        </VStack>
                      </td>
                      <td>
                        <Badge variant={rec.status === 'done' ? 'success' : rec.status === 'error' ? 'error' : 'info'} label={rec.status} />
                      </td>
                      <td>{rec.createdByName || '—'}</td>
                      <td>
                        <HStack gap={1.5}>
                          {rec.markdown ? (
                            <Button size="sm" variant="secondary" label="Laporan" onClick={() => setPreviewRec(rec)} />
                          ) : null}
                          {rec.markdown ? <CopyButton text={rec.markdown} label="Salin" /> : null}
                        </HStack>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </VStack>

      <NativeDialog
        isOpen={Boolean(previewRec)}
        onClose={() => setPreviewRec(null)}
        title={previewRec?.caseName || 'Laporan Insiden'}
        subtitle={previewRec ? `${previewRec.tenant || ''} · Tiket ${previewRec.ticketNumber || '—'}` : undefined}
        wide
        headerActions={previewRec?.markdown ? <CopyButton text={previewRec.markdown} label="Salin Markdown" /> : null}
      >
        {previewRec?.markdown ? <MarkdownView markdown={previewRec.markdown} /> : null}
      </NativeDialog>
    </section>
  );
}
