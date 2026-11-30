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
import { fmtWib, formatCaseIdBadge, useVisibilityPolling } from '../lib/api';
import type { ApprovalItem } from '../types/diptera';
import { CopyButton } from '../components/CopyButton';
import { DoubleConfirmButton } from '../components/DoubleConfirmButton';
import { MarkdownView } from '../components/MarkdownView';

function remainingText(expiresAt?: string | null, nowMs = Date.now()): string {
  if (!expiresAt) return 'Tanpa batas';
  const diff = new Date(expiresAt).getTime() - nowMs;
  if (diff <= 0) return 'Kedaluwarsa';
  const sec = Math.floor(diff / 1000);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${String(s).padStart(2, '0')}d`;
}

export function ApprovalsView() {
  const { currentUser, analystName, setAnalystName, approvalCounts, setApprovalCounts, apiFetch, fetchSharedState, toast } = useApp();

  const [statusFilter, setStatusFilter] = useState<'pending' | 'approved' | 'denied' | 'expired' | 'all'>('pending');
  const [search, setSearch] = useState('');
  const [wsFilter, setWsFilter] = useState('all');
  const [sevFilter, setSevFilter] = useState('');
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [draftReasons, setDraftReasons] = useState<Record<string, string>>({});
  const [expandedMd, setExpandedMd] = useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const abortRef = useRef<AbortController | null>(null);

  const fetchApprovals = useCallback(async (silent = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const params = new URLSearchParams({ status: statusFilter, limit: '200' });
      if (search.trim()) params.set('q', search.trim());
      if (wsFilter !== 'all') params.set('workspace', wsFilter);
      if (sevFilter) params.set('severity', sevFilter);

      const data = await apiFetch<any>('/api/approvals?' + params.toString(), { signal: ctrl.signal });
      setItems(Array.isArray(data?.items) ? data.items : []);
      if (data?.counts) setApprovalCounts(data.counts);
    } catch (err: any) {
      if (err?.name !== 'AbortError' && !silent) {
        toast({ type: 'error', title: `Gagal memuat approval: ${err.message}` });
      }
    }
  }, [apiFetch, search, setApprovalCounts, sevFilter, statusFilter, toast, wsFilter]);

  useEffect(() => {
    fetchApprovals(false);
    return () => abortRef.current?.abort();
  }, [fetchApprovals]);

  useVisibilityPolling(() => fetchApprovals(true), 5000, true);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  async function decide(item: ApprovalItem, decision: 'approve' | 'deny') {
    setBusyId(item.id);
    try {
      await apiFetch(`/api/approvals/${encodeURIComponent(item.id)}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reason: (draftReasons[item.id] || '').trim(),
          decidedBy: analystName.trim(),
        }),
      });
      toast({
        type: 'info',
        title: decision === 'approve' ? 'Approval disetujui' : 'Approval ditolak',
        body: `${item.caseName || formatCaseIdBadge(item.irisCaseId)} — workflow n8n dilanjutkan.`,
      });
      await fetchApprovals(true);
      fetchSharedState(true);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal mengirim keputusan: ${err.message}` });
    } finally {
      setBusyId(null);
    }
  }

  async function deleteItem(id: string) {
    try {
      await apiFetch(`/api/approvals/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await fetchApprovals(true);
      fetchSharedState(true);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus item: ${err.message}` });
    }
  }

  async function clearApprovals() {
    try {
      const qs = statusFilter !== 'all' ? `?status=${encodeURIComponent(statusFilter)}` : '';
      await apiFetch(`/api/approvals${qs}`, { method: 'DELETE' });
      toast({ type: 'info', title: 'Daftar approval dibersihkan' });
      await fetchApprovals(true);
      fetchSharedState(true);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal membersihkan approval: ${err.message}` });
    }
  }

  return (
    <section id="view-approvals" role="tabpanel" aria-labelledby="tab-approvals">
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
          <Heading level={2}>Approval Center</Heading>
          <HStack gap={2} vAlign="center" wrap="wrap">
            {currentUser ? (
              <Badge variant="info" label={`Reviewer: ${currentUser.displayName || currentUser.username}`} />
            ) : (
              <input
                type="text"
                className="dip-native-input"
                style={{ inlineSize: 200 }}
                value={analystName}
                placeholder="Nama reviewer (opsional)"
                aria-label="Nama reviewer"
                onChange={(e) => setAnalystName(e.target.value)}
              />
            )}
            <Button size="sm" variant="ghost" label="Segarkan" onClick={() => fetchApprovals(false)} />
            <DoubleConfirmButton label="Kosongkan Approval" armedLabel="Klik lagi untuk Hapus" onConfirm={clearApprovals} />
          </HStack>
        </HStack>

        <TabList
          value={statusFilter}
          onChange={(v) => setStatusFilter(v as any)}
          hasDivider
          role="tablist"
          aria-label="Filter status approval"
        >
          <Tab value="pending" label={`Menunggu (${approvalCounts.pending})`} />
          <Tab value="approved" label={`Disetujui (${approvalCounts.approved})`} />
          <Tab value="denied" label={`Ditolak (${approvalCounts.denied})`} />
          <Tab value="expired" label={`Kedaluwarsa (${approvalCounts.expired})`} />
          <Tab value="all" label={`Semua (${approvalCounts.total})`} />
        </TabList>

        <HStack gap={2} wrap="wrap">
          <input
            id="appr-search"
            type="search"
            className="dip-native-input"
            style={{ maxInlineSize: 280 }}
            value={search}
            placeholder="Cari Case / Tenant… (/)"
            aria-label="Cari di Approval Center"
            onChange={(e) => setSearch(e.target.value)}
          />
          <select className="dip-native-select" aria-label="Filter workspace" value={wsFilter} onChange={(e) => setWsFilter(e.target.value)}>
            <option value="all">Semua Workspace</option>
            <option value="asoc">ASOC</option>
            <option value="soc">SOC</option>
          </select>
          <select className="dip-native-select" aria-label="Filter severity" value={sevFilter} onChange={(e) => setSevFilter(e.target.value)}>
            <option value="">Semua Severity</option>
            <option value="CRITICAL">CRITICAL</option>
            <option value="HIGH">HIGH</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="LOW">LOW</option>
          </select>
        </HStack>

        <div id="approvals-list" aria-live="polite">
          {!items.length ? (
            <Card padding={6} variant="muted">
              <VStack gap={1} hAlign="center">
                <Heading level={3}>Tidak ada permintaan approval</Heading>
                <Text type="supporting" color="secondary">Permintaan approval dari workflow n8n akan muncul di sini.</Text>
              </VStack>
            </Card>
          ) : (
            <VStack gap={3}>
              {items.map((item) => {
                const isMdOpen = expandedMd.has(item.id);
                return (
                  <Card key={item.id} padding={4} className="diptera-card-item">
                    <VStack gap={3}>
                      <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                        <HStack gap={2} vAlign="center" wrap="wrap">
                          <Badge variant={item.workspace === 'soc' ? 'blue' : 'cyan'} label={(item.workspace || 'asoc').toUpperCase()} />
                          {item.tenant ? <Badge variant="teal" label={item.tenant} /> : null}
                          {item.severity ? <Badge variant="warning" label={item.severity} /> : null}
                          {item.irisCaseId ? <Badge variant="info" label={formatCaseIdBadge(item.irisCaseId)} /> : null}
                          <Badge
                            variant={
                              item.status === 'approved'
                                ? 'success'
                                : item.status === 'denied'
                                  ? 'error'
                                  : item.status === 'pending'
                                    ? 'warning'
                                    : 'neutral'
                            }
                            label={item.status.toUpperCase()}
                          />
                        </HStack>
                        <Text type="supporting" color="secondary" className="mono tabular">
                          {item.status === 'pending' ? `Sisa: ${remainingText(item.expiresAt, nowMs)}` : fmtWib(item.decidedAt || item.createdAt)}
                        </Text>
                      </HStack>

                      <Heading level={3}>{item.caseName || item.id}</Heading>

                      {item.reason ? (
                        <Text type="supporting" color="secondary">Catatan: {item.reason} {item.decidedBy ? `(${item.decidedBy})` : ''}</Text>
                      ) : null}

                      {item.status === 'pending' ? (
                        <HStack gap={2} wrap="wrap" vAlign="center">
                          <input
                            type="text"
                            className="dip-native-input"
                            style={{ maxInlineSize: 340 }}
                            placeholder="Alasan penolakan / catatan reviewer…"
                            value={draftReasons[item.id] || ''}
                            onChange={(e) => setDraftReasons((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          />
                          <Button
                            size="sm"
                            variant="primary"
                            label="Setujui & Lanjut"
                            isLoading={busyId === item.id}
                            onClick={() => decide(item, 'approve')}
                          />
                          <Button
                            size="sm"
                            variant="destructive"
                            label="Tolak (Minta Revisi)"
                            isLoading={busyId === item.id}
                            onClick={() => decide(item, 'deny')}
                          />
                        </HStack>
                      ) : null}

                      <HStack gap={2} wrap="wrap">
                        {item.markdown ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            label={isMdOpen ? 'Tutup Laporan' : 'Baca Laporan'}
                            onClick={() =>
                              setExpandedMd((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.id)) next.delete(item.id);
                                else next.add(item.id);
                                return next;
                              })
                            }
                          />
                        ) : null}
                        {item.markdown ? <CopyButton text={item.markdown} label="Salin Markdown" /> : null}
                        <Button size="sm" variant="ghost" label="Hapus" onClick={() => deleteItem(item.id)} />
                      </HStack>

                      {isMdOpen && item.markdown ? (
                        <Card padding={3} variant="muted">
                          <MarkdownView markdown={item.markdown} />
                        </Card>
                      ) : null}
                    </VStack>
                  </Card>
                );
              })}
            </VStack>
          )}
        </div>
      </VStack>
    </section>
  );
}
