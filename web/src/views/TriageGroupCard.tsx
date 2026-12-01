import { useState } from 'react';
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
import { fmtWib } from '../lib/api';
import { normalizeSubAlertRow } from '../lib/flattenAlert';
import type { TriageGroup, ViewId, WorkspaceId } from '../types/diptera';
import { CopyButton } from '../components/CopyButton';

interface TriageGroupCardProps {
  group: TriageGroup;
  isBatch24h?: boolean;
  backView: ViewId;
  selected: boolean;
  onToggleSelected: (checked: boolean) => void;
  selectedSubIds: Set<string>;
  onToggleSubAlert: (alertId: string, checked: boolean) => void;
  onAfterMutation: (snapshot: any) => void;
}

const VERDICT_BADGE: Record<string, { label: string; variant: 'error' | 'warning' | 'neutral' | 'success' | 'info' }> = {
  TRUE_POSITIVE: { label: 'True Positive', variant: 'error' },
  NEEDS_REVIEW: { label: 'Perlu Ditinjau', variant: 'warning' },
  FALSE_POSITIVE: { label: 'False Positive', variant: 'neutral' },
};

export function TriageGroupCard({
  group,
  isBatch24h = false,
  backView,
  selected,
  onToggleSelected,
  selectedSubIds,
  onToggleSubAlert,
  onAfterMutation,
}: TriageGroupCardProps) {
  const {
    activeWorkspace,
    apiFetch,
    toast,
    previewNextCardMeta,
    promoteTriageAlertsToForm,
    openExcludeModal,
    openRawJsonModal,
    openInspector,
  } = useApp();

  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);

  const apiPrefix = isBatch24h ? '/api/triage/batch24h' : '/api/triage';
  const vMeta = VERDICT_BADGE[group.verdict] || { label: group.verdict, variant: 'info' as const };
  const subAlerts = Array.isArray(group.alerts) ? group.alerts : [];
  const nextMeta = previewNextCardMeta(group.tenant_mapped || '', activeWorkspace);

  async function handlePromote(targetWs: WorkspaceId) {
    setBusy(true);
    try {
      const preview = previewNextCardMeta(group.tenant_mapped || '', targetWs);
      const res = await apiFetch<any>(`${apiPrefix}/promote`, {
        method: 'POST',
        body: JSON.stringify({
          groupId: group.group_id,
          workspace: targetWs,
          irisTicketNumber: preview.ticketNumber || null,
          irisCaseId: preview.irisCaseId || null,
        }),
      });
      const promoInfo = promoteTriageAlertsToForm({
        tenant: res.tenant,
        chunks: res.chunks,
        workspace: targetWs,
      });
      if (res.snapshot) onAfterMutation(res.snapshot);
      toast({
        type: 'info',
        title: `${promoInfo.cardCount} kartu form dibuat (${res.tenant})`,
        body: isBatch24h
          ? 'Wazuh Alert ID dicatat ke Audit Triage.'
          : 'Grup dipindahkan ke Antrian & dicatat ke Audit Triage.',
      });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal membuat case: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleDismiss(verdict: string | null) {
    setBusy(true);
    try {
      const body: Record<string, any> = { groupId: group.group_id };
      if (verdict) body.verdict = verdict;
      const res = await apiFetch<any>(`${apiPrefix}/dismiss`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (res.snapshot) onAfterMutation(res.snapshot);
      toast({ type: 'info', title: 'Status grup diperbarui' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal memperbarui grup: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleSplitSelected() {
    if (!selectedSubIds.size) return;
    setBusy(true);
    try {
      const res = await apiFetch<any>(`${apiPrefix}/split`, {
        method: 'POST',
        body: JSON.stringify({ groupId: group.group_id, alertIds: [...selectedSubIds] }),
      });
      if (res.snapshot) onAfterMutation(res.snapshot);
      toast({ type: 'info', title: `${selectedSubIds.size} alert dipisah menjadi grup baru` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal split alert: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveSelected() {
    if (!selectedSubIds.size) return;
    setBusy(true);
    try {
      const res = await apiFetch<any>(`${apiPrefix}/remove-alerts`, {
        method: 'POST',
        body: JSON.stringify({ groupId: group.group_id, alertIds: [...selectedSubIds] }),
      });
      if (res.snapshot) onAfterMutation(res.snapshot);
      toast({ type: 'info', title: `${selectedSubIds.size} alert dihapus dari grup` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus alert: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card padding={4} className="diptera-card-item">
      <VStack gap={3}>
        {/* Header Metadata */}
        <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <CheckboxInput
              label={`Pilih grup ${group.incident_title || group.group_id}`}
              isLabelHidden
              value={selected}
              onChange={onToggleSelected}
            />
            <Badge variant={vMeta.variant} label={vMeta.label} />
            {group.ai_severity ? <Badge variant="warning" label={group.ai_severity} /> : null}
            {typeof group.ai_score === 'number' && !group.unanalyzed ? (
              <Badge variant="info" label={`Skor ${group.ai_score}/100`} />
            ) : null}
            {group.unanalyzed ? <Badge variant="purple" label="Belum Dianalisis AI" /> : null}
            {group.tenant_mapped ? <Badge variant="teal" label={group.tenant_mapped} /> : null}
            <Badge variant="neutral" label={`${group.alert_count || subAlerts.length} alert`} />
          </HStack>

          <Text type="supporting" color="secondary" className="mono tabular">
            {fmtWib(group.last_seen || group.first_seen)}
          </Text>
        </HStack>

        <Heading level={3}>{group.incident_title || 'Kelompok Alert Wazuh'}</Heading>

        {group.ai_reasoning ? (
          <Text type="body" color="secondary">{group.ai_reasoning}</Text>
        ) : null}

        {group.unanalyzed && group.unanalyzed_reason ? (
          <Banner status="warning" title={group.unanalyzed_reason} />
        ) : null}

        {/* Network & Rule Chips with quick copy */}
        <HStack gap={2} wrap="wrap" vAlign="center">
          {(group.source_ips || []).slice(0, 4).map((ip) => (
            <HStack key={ip} gap={1} vAlign="center" className="dip-ticket-chip">
              <Text type="supporting" className="mono">{ip}</Text>
              <CopyButton text={ip} label="Salin" size="sm" ariaLabel={`Salin IP ${ip}`} />
            </HStack>
          ))}
          {(group.rule_ids || []).slice(0, 4).map((rid) => (
            <HStack key={rid} gap={1} vAlign="center" className="dip-ticket-chip">
              <Text type="supporting" className="mono">Rule {rid}</Text>
              <CopyButton text={rid} label="Salin" size="sm" ariaLabel={`Salin Rule ${rid}`} />
            </HStack>
          ))}
          {nextMeta.ticketNumber ? (
            <Text type="supporting" color="secondary" className="mono">
              Next Tiket: {nextMeta.ticketNumber}
            </Text>
          ) : null}
        </HStack>

        {/* Actions */}
        <HStack gap={2} wrap="wrap">
          <Button
            size="sm"
            variant="primary"
            label="Buat Case ASOC"
            isLoading={busy}
            onClick={() => handlePromote('asoc')}
          />
          <Button
            size="sm"
            variant="secondary"
            label="Buat Case SOC"
            isLoading={busy}
            onClick={() => handlePromote('soc')}
          />
          <Button
            size="sm"
            variant="ghost"
            label="Abaikan & Buat Exclude"
            onClick={() =>
              openExcludeModal({
                source: isBatch24h ? 'batch24h' : 'queue',
                isBatch24h,
                tenant: group.tenant_mapped || '',
                groupId: group.group_id,
                title: group.incident_title,
                toastTitle: 'Grup diabaikan & rule exclude disimpan',
              })
            }
          />
          {group.verdict !== 'FALSE_POSITIVE' ? (
            <Button size="sm" variant="ghost" label="Tandai FP" onClick={() => handleDismiss('FALSE_POSITIVE')} />
          ) : null}
          <Button size="sm" variant="ghost" label="Abaikan" onClick={() => handleDismiss(null)} />
          <Button
            size="sm"
            variant="secondary"
            label={`Lihat ${subAlerts.length} Alert (Discover)`}
            onClick={() => openInspector({
              source: isBatch24h ? 'batch24h' : 'queue',
              backView,
              groupId: group.group_id,
              title: group.incident_title,
              tenant: group.tenant_mapped || 'unassigned',
            })}
          />
          <Button
            size="sm"
            variant="ghost"
            label={expanded ? 'Tutup Pratinjau' : 'Pratinjau Cepat'}
            onClick={() => setExpanded((e) => !e)}
          />
        </HStack>

        {/* Expandable Sub-Alerts */}
        {expanded ? (
          <VStack gap={2}>
            {selectedSubIds.size > 0 ? (
              <HStack gap={2} wrap="wrap" vAlign="center">
                <Badge variant="info" label={`${selectedSubIds.size} sub-alert dipilih`} />
                <Button size="sm" variant="secondary" label="Split ke Grup Baru" onClick={handleSplitSelected} />
                <Button size="sm" variant="ghost" label="Exclude Terpilih" onClick={() =>
                  openExcludeModal({
                    source: isBatch24h ? 'batch24h' : 'queue',
                    isBatch24h,
                    tenant: group.tenant_mapped || '',
                    groupId: group.group_id,
                    alertIds: [...selectedSubIds],
                    toastTitle: 'Sub-alert diabaikan & rule exclude disimpan',
                  })
                } />
                <Button size="sm" variant="destructive" label="Hapus Terpilih" onClick={handleRemoveSelected} />
              </HStack>
            ) : null}

            <div className="dip-table-wrap">
              <table className="dip-table">
                <thead>
                  <tr>
                    <th scope="col">Pilih</th>
                    <th scope="col">Waktu</th>
                    <th scope="col">Agent</th>
                    <th scope="col">Rule</th>
                    <th scope="col">Source IP</th>
                    <th scope="col">Alert ID</th>
                    <th scope="col">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {subAlerts.map((al) => {
                    const norm = normalizeSubAlertRow(al, group.tenant_mapped || '—');
                    return (
                      <tr key={al.alert_id}>
                        <td>
                          <CheckboxInput
                            label={`Pilih alert ${al.alert_id}`}
                            isLabelHidden
                            value={selectedSubIds.has(al.alert_id)}
                            onChange={(chk) => onToggleSubAlert(al.alert_id, chk)}
                          />
                        </td>
                        <td className="mono tabular">{fmtWib(norm.timestamp)}</td>
                        <td>{norm.agent_name}</td>
                        <td>
                          <VStack gap={0.5}>
                            <Text weight="medium" className="mono">#{norm.rule_id} (Lv {norm.rule_level})</Text>
                            <Text type="supporting" color="secondary">{norm.rule_description}</Text>
                          </VStack>
                        </td>
                        <td className="mono">{norm.src_ip}</td>
                        <td>
                          <HStack gap={1} vAlign="center">
                            <span className="mono">{al.alert_id}</span>
                            <CopyButton text={al.alert_id} label="Salin" size="sm" />
                          </HStack>
                        </td>
                        <td>
                          <HStack gap={1}>
                            <Button
                              size="sm"
                              variant="secondary"
                              label="Inspeksi"
                              onClick={() => openInspector({
                                source: isBatch24h ? 'batch24h' : 'queue',
                                backView,
                                groupId: group.group_id,
                                title: group.incident_title,
                                tenant: group.tenant_mapped || 'unassigned',
                                initialExpandedAlertId: al.alert_id,
                              })}
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              label="Raw JSON"
                              onClick={() => openRawJsonModal(`Alert ${al.alert_id}`, norm.raw_wazuh_alert)}
                            />
                          </HStack>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </VStack>
        ) : null}
      </VStack>
    </Card>
  );
}
