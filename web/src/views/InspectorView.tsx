import { useEffect, useMemo, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { normalizeSubAlertRow } from '../lib/flattenAlert';
import {
  collectDiscoveredFieldKeys,
  DEFAULT_INSP_FIELDS,
  INSP_FIELDS_KEY,
  isBlockedColumnKey,
  loadStoredFields,
  normalizeColumnKey,
  saveStoredFields,
} from '../lib/wazuhFields';
import { WazuhDiscoverTable, WazuhFieldPicker } from '../components/WazuhDiscoverTable';

const VERDICT_BADGE: Record<string, { label: string; variant: 'error' | 'warning' | 'neutral' }> = {
  TRUE_POSITIVE: { label: 'True Positive', variant: 'error' },
  NEEDS_REVIEW: { label: 'Perlu Ditinjau', variant: 'warning' },
  FALSE_POSITIVE: { label: 'False Positive', variant: 'neutral' },
};

export function InspectorView() {
  const {
    activeWorkspace,
    inspectorTarget,
    switchView,
    triageSnapshot,
    setTriageSnapshot,
    batch24hSnapshot,
    setBatch24hSnapshot,
    previewNextCardMeta,
    promoteTriageAlertsToForm,
    openExcludeModal,
    apiFetch,
    toast,
  } = useApp();

  const [fields, setFields] = useState<string[]>(() => loadStoredFields(INSP_FIELDS_KEY, DEFAULT_INSP_FIELDS));
  const [fieldsOpen, setFieldsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  const source = inspectorTarget?.source || 'queue';
  const isBatch24h = source === 'batch24h';
  const isHistory = source === 'history' || source === 'live';
  const apiPrefix = isBatch24h ? '/api/triage/batch24h' : '/api/triage';

  const liveGroup = useMemo(() => {
    if (!inspectorTarget?.groupId || isHistory) return null;
    const groups = isBatch24h ? batch24hSnapshot?.groups : triageSnapshot?.groups;
    return (groups || []).find((g) => g.group_id === inspectorTarget.groupId) || null;
  }, [batch24hSnapshot?.groups, inspectorTarget?.groupId, isBatch24h, isHistory, triageSnapshot?.groups]);

  const tenantName = liveGroup?.tenant_mapped || inspectorTarget?.tenant || 'unassigned';
  const title = liveGroup?.incident_title || inspectorTarget?.title || 'Detail Alert';

  const alerts = useMemo(() => {
    if (!inspectorTarget) return [];
    if (liveGroup) {
      return (liveGroup.alerts || []).map((a) => normalizeSubAlertRow(a, liveGroup.tenant_mapped || '—'));
    }
    const rawList = Array.isArray(inspectorTarget.alerts) && inspectorTarget.alerts.length
      ? inspectorTarget.alerts
      : inspectorTarget.alert
        ? [inspectorTarget.alert]
        : [];
    return rawList.map((a) => normalizeSubAlertRow(a, inspectorTarget.tenant || '—'));
  }, [inspectorTarget, liveGroup]);

  // Reset search, selection, and initial expanded row whenever inspector target changes
  useEffect(() => {
    setSearch('');
    setSelectedIds(new Set());
    if (inspectorTarget?.initialExpandedAlertId) {
      setExpandedIds(new Set([inspectorTarget.initialExpandedAlertId]));
    } else if (alerts.length === 1 && alerts[0]?.alert_id) {
      setExpandedIds(new Set([String(alerts[0].alert_id)]));
    } else {
      setExpandedIds(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspectorTarget]);

  // Prune selections if alerts disappear after mutation
  useEffect(() => {
    const valid = new Set(alerts.map((a) => String(a.alert_id)));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [alerts]);

  const discoveredKeys = useMemo(() => collectDiscoveredFieldKeys(alerts), [alerts]);

  const visibleAlerts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return alerts;
    return alerts.filter((row) =>
      [
        row.alert_id,
        row.rule_id,
        row.rule_description,
        row.agent_name,
        row.src_ip,
        row.path,
        row.full_log,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [alerts, search]);

  const selectedVisible = useMemo(
    () => visibleAlerts.filter((r) => selectedIds.has(String(r.alert_id))).map((r) => String(r.alert_id)),
    [selectedIds, visibleAlerts],
  );

  const allChecked = !isHistory && visibleAlerts.length > 0 && selectedVisible.length === visibleAlerts.length;

  const badges = useMemo(() => {
    if (liveGroup) {
      const vMeta = VERDICT_BADGE[liveGroup.verdict] || { label: liveGroup.verdict, variant: 'neutral' as const };
      const maxLv = alerts.reduce((mx, a) => Math.max(mx, Number(a.rule_level || 0)), 0);
      return [
        { label: vMeta.label, variant: vMeta.variant },
        {
          label: `${liveGroup.ai_severity || 'Medium'}${maxLv > 0 ? ` (Lv ${maxLv})` : ''}`,
          variant: 'warning' as const,
        },
        { label: liveGroup.tenant_mapped || 'unassigned', variant: 'teal' as const },
      ];
    }
    return inspectorTarget?.badges || (tenantName ? [{ label: tenantName, variant: 'teal' as const }] : []);
  }, [alerts, inspectorTarget?.badges, liveGroup, tenantName]);

  function applySnapshot(snapshot: any) {
    if (!snapshot) return;
    if (isBatch24h) setBatch24hSnapshot(snapshot);
    else setTriageSnapshot(snapshot);
  }

  function updateFields(next: string[]) {
    setFields(next);
    saveStoredFields(INSP_FIELDS_KEY, next);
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

  async function promoteAlerts(alertIds?: string[]) {
    if (!liveGroup) return;
    setBusy(true);
    try {
      const preview = previewNextCardMeta(liveGroup.tenant_mapped || '', activeWorkspace);
      const body: Record<string, any> = {
        groupId: liveGroup.group_id,
        workspace: activeWorkspace,
        irisTicketNumber: preview.ticketNumber || null,
        irisCaseId: preview.irisCaseId || null,
      };
      if (alertIds && alertIds.length) body.alertIds = alertIds;
      const res = await apiFetch<any>(`${apiPrefix}/promote`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      const promoInfo = promoteTriageAlertsToForm({
        tenant: res.tenant,
        chunks: res.chunks,
        workspace: activeWorkspace,
      });
      toast({
        type: 'info',
        title: `${promoInfo.cardCount} kartu form dibuat (${res.tenant})`,
        body: 'Alert dikirim ke Antrian & dicatat ke Audit Triage.',
      });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal membuat case: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  async function splitAlerts(alertIds: string[]) {
    if (!liveGroup || !alertIds.length) return;
    setBusy(true);
    try {
      const res = await apiFetch<any>(`${apiPrefix}/split`, {
        method: 'POST',
        body: JSON.stringify({ groupId: liveGroup.group_id, alertIds }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      toast({ type: 'info', title: `${alertIds.length} alert dipisah ke grup baru` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal pisah alert: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  async function removeAlerts(alertIds: string[]) {
    if (!liveGroup || !alertIds.length) return;
    setBusy(true);
    try {
      const res = await apiFetch<any>(`${apiPrefix}/remove-alerts`, {
        method: 'POST',
        body: JSON.stringify({ groupId: liveGroup.group_id, alertIds }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      toast({ type: 'info', title: `${alertIds.length} alert dihapus dari grup` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus alert: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  async function dismissGroup() {
    if (!liveGroup) return;
    setBusy(true);
    try {
      const res = await apiFetch<any>(`${apiPrefix}/dismiss`, {
        method: 'POST',
        body: JSON.stringify({ groupId: liveGroup.group_id }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      toast({ type: 'info', title: 'Grup diabaikan' });
      switchView(inspectorTarget?.backView || 'triage');
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus grup: ${err.message}` });
    } finally {
      setBusy(false);
    }
  }

  if (!inspectorTarget || (!isHistory && inspectorTarget.groupId && !liveGroup && !alerts.length)) {
    return (
      <section id="view-triage-inspector" aria-label="Inspector Alert Detail">
        <Card padding={6} variant="muted">
          <VStack gap={2} hAlign="center">
            <Heading level={3}>
              {inspectorTarget ? 'Grup sudah diproses atau dihapus' : 'Belum ada grup / alert dipilih'}
            </Heading>
            <Button
              size="sm"
              variant="primary"
              label="← Kembali"
              onClick={() => switchView(inspectorTarget?.backView || 'triage')}
            />
          </VStack>
        </Card>
      </section>
    );
  }

  return (
    <section id="view-triage-inspector" aria-label="Inspector Alert Detail">
      <VStack gap={4}>
        {/* Top Inspector Toolbar */}
        <div className="dip-triage-toolbar">
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Button
              id="btn-insp-back"
              size="sm"
              variant="ghost"
              label="← Kembali"
              onClick={() => switchView(inspectorTarget.backView || 'triage')}
            />
            <Heading level={2}>{title} ({alerts.length} alert)</Heading>
            {badges.map((b, i) => (
              <Badge key={i} variant={b.variant || 'neutral'} label={b.label} />
            ))}
          </HStack>

          <HStack gap={2} wrap="wrap">
            <Button
              id="btn-insp-fields"
              size="sm"
              variant={fieldsOpen ? 'secondary' : 'ghost'}
              label={`Kolom Field (${fields.length})`}
              onClick={() => setFieldsOpen((o) => !o)}
            />
            {!isHistory && liveGroup ? (
              <>
                <Button
                  size="sm"
                  variant="primary"
                  label="Buat Case Grup"
                  isLoading={busy}
                  onClick={() => promoteAlerts()}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  label="Abaikan + Exclude Grup"
                  isDisabled={busy}
                  onClick={() =>
                    openExcludeModal({
                      source: isBatch24h ? 'batch24h' : 'queue',
                      isBatch24h,
                      tenant: liveGroup.tenant_mapped || '',
                      groupId: liveGroup.group_id,
                      title: liveGroup.incident_title,
                      toastTitle: 'Grup diabaikan & rule exclude disimpan',
                    })
                  }
                />
                <Button
                  size="sm"
                  variant="destructive"
                  label="Hapus Grup"
                  isDisabled={busy}
                  onClick={dismissGroup}
                />
              </>
            ) : null}
          </HStack>
        </div>

        {/* Field Picker Panel */}
        {fieldsOpen ? (
          <WazuhFieldPicker
            selectedFields={fields}
            defaults={DEFAULT_INSP_FIELDS}
            allowStatus={false}
            discoveredKeys={discoveredKeys}
            onChange={updateFields}
            onClose={() => setFieldsOpen(false)}
            onMinOneWarning={() => toast({ type: 'info', title: 'Minimal 1 kolom harus aktif' })}
          />
        ) : null}

        {/* Sub-Toolbar: Select All, Filter & Bulk Actions */}
        <div className="dip-triage-toolbar">
          <HStack gap={2} vAlign="center" wrap="wrap">
            {!isHistory ? (
              <CheckboxInput
                label="Pilih semua alert"
                isLabelHidden
                value={allChecked}
                onChange={(chk) => {
                  if (chk) setSelectedIds(new Set(visibleAlerts.map((r) => String(r.alert_id))));
                  else setSelectedIds(new Set());
                }}
              />
            ) : null}
            <Text type="supporting" color="secondary">
              {isHistory
                ? `${visibleAlerts.length} dokumen Wazuh (klik baris untuk detail Table / JSON)`
                : selectedVisible.length > 0
                  ? `${selectedVisible.length} dari ${visibleAlerts.length} alert dipilih`
                  : `${visibleAlerts.length} alert (klik baris untuk detail Table / JSON)`}
            </Text>
            <input
              id="insp-search"
              type="search"
              className="dip-native-input"
              style={{ inlineSize: 280 }}
              value={search}
              placeholder="Filter alert di grup ini… (/)"
              aria-label="Filter alert di grup ini"
              onChange={(e) => setSearch(e.target.value)}
            />
          </HStack>

          {!isHistory && liveGroup ? (
            <HStack gap={1.5} wrap="wrap">
              <Button
                size="sm"
                variant="ghost"
                label="Pisah Grup Baru"
                isDisabled={busy || !(selectedVisible.length > 0 && selectedVisible.length < alerts.length)}
                onClick={() => splitAlerts(selectedVisible)}
              />
              <Button
                size="sm"
                variant="ghost"
                label="Abaikan + Exclude"
                isDisabled={busy || selectedVisible.length === 0}
                onClick={() =>
                  openExcludeModal({
                    source: isBatch24h ? 'batch24h' : 'queue',
                    isBatch24h,
                    tenant: liveGroup.tenant_mapped || '',
                    groupId: liveGroup.group_id,
                    alertIds: selectedVisible,
                    toastTitle: 'Alert terpilih diabaikan & rule exclude disimpan',
                  })
                }
              />
              <Button
                size="sm"
                variant="destructive"
                label="Hapus Terpilih"
                isDisabled={busy || selectedVisible.length === 0}
                onClick={() => removeAlerts(selectedVisible)}
              />
              <Button
                size="sm"
                variant="primary"
                label="Buat Case Terpilih"
                isDisabled={busy || selectedVisible.length === 0}
                onClick={() => promoteAlerts(selectedVisible)}
              />
            </HStack>
          ) : null}
        </div>

        {/* Multi-Alert Discover Table */}
        {!visibleAlerts.length ? (
          <Card padding={6} variant="muted">
            <VStack gap={1} hAlign="center">
              <Heading level={3}>Tidak ada alert untuk ditampilkan</Heading>
              <Text type="supporting" color="secondary">
                Semua alert telah diproses atau tidak cocok dengan kata kunci filter.
              </Text>
            </VStack>
          </Card>
        ) : (
          <WazuhDiscoverTable
            rows={visibleAlerts}
            columns={fields}
            expandedIds={expandedIds}
            showCheckbox={!isHistory}
            selectedIds={selectedIds}
            onToggleSelect={(id, chk) =>
              setSelectedIds((prev) => {
                const next = new Set(prev);
                if (chk) next.add(id);
                else next.delete(id);
                return next;
              })
            }
            onToggleExpand={(id) =>
              setExpandedIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
            onToggleColumn={handleToggleColumn}
            renderRowActions={
              !isHistory && liveGroup
                ? (row) => (
                    <Button
                      size="sm"
                      variant="primary"
                      label="Case"
                      isDisabled={busy}
                      onClick={() => promoteAlerts([String(row.alert_id)])}
                    />
                  )
                : undefined
            }
            renderExpandedActions={
              !isHistory && liveGroup
                ? (row) => (
                    <>
                      {alerts.length > 1 ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          label="Pisah"
                          isDisabled={busy}
                          onClick={() => splitAlerts([String(row.alert_id)])}
                        />
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        label="Abaikan + Exclude"
                        isDisabled={busy}
                        onClick={() =>
                          openExcludeModal({
                            source: isBatch24h ? 'batch24h' : 'queue',
                            isBatch24h,
                            tenant: liveGroup.tenant_mapped || '',
                            groupId: liveGroup.group_id,
                            alertIds: [String(row.alert_id)],
                            toastTitle: 'Alert diabaikan & rule exclude disimpan',
                          })
                        }
                      />
                      <Button
                        size="sm"
                        variant="destructive"
                        label="Hapus"
                        isDisabled={busy}
                        onClick={() => removeAlerts([String(row.alert_id)])}
                      />
                      <Button
                        size="sm"
                        variant="primary"
                        label="Buat Case Ini"
                        isDisabled={busy}
                        onClick={() => promoteAlerts([String(row.alert_id)])}
                      />
                    </>
                  )
                : undefined
            }
          />
        )}
      </VStack>
    </section>
  );
}
