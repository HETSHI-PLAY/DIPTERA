import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Switch } from '@astryxdesign/core/Switch';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { EXCLUSION_MODE_OPTIONS, EXCLUSION_TARGET_OPTIONS } from '../lib/api';

function splitCsv(s: string) {
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

export function ExclusionsView() {
  const { triageExclusions, setTriageExclusions, fetchExclusions, apiFetch, toast } = useApp();

  const [search, setSearch] = useState('');
  const [tenantFilter, setTenantFilter] = useState('');
  const [tenant, setTenant] = useState('');
  const [target, setTarget] = useState('path');
  const [mode, setMode] = useState('wildcard');
  const [pattern, setPattern] = useState('');
  const [ruleIds, setRuleIds] = useState('');
  const [httpStatuses, setHttpStatuses] = useState('');
  const [srcIps, setSrcIps] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchExclusions(true);
  }, [fetchExclusions]);

  const tenants = useMemo(
    () => Array.from(new Set(triageExclusions.map((r) => String(r.tenant || '').trim()).filter(Boolean))).sort(),
    [triageExclusions],
  );

  const visibleRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return triageExclusions.filter((r) => {
      if (tenantFilter && String(r.tenant || '').toLowerCase() !== tenantFilter.toLowerCase()) return false;
      if (q) {
        const hay = [r.tenant, r.target, r.mode, r.pattern, r.note, ...(r.ruleIds || []), ...(r.srcIps || [])].join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [search, tenantFilter, triageExclusions]);

  async function addRule(e: FormEvent) {
    e.preventDefault();
    if (!pattern.trim()) {
      toast({ type: 'error', title: 'Pola utama wajib diisi' });
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch<any>('/api/triage/exclusions', {
        method: 'POST',
        body: JSON.stringify({
          enabled: true,
          tenant: tenant.trim(),
          target,
          mode,
          pattern: pattern.trim(),
          ruleIds: splitCsv(ruleIds),
          httpStatuses: splitCsv(httpStatuses),
          srcIps: splitCsv(srcIps),
          note: note.trim(),
          source: 'manual',
        }),
      });
      if (Array.isArray(res?.rules)) setTriageExclusions(res.rules);
      setPattern('');
      setRuleIds('');
      setHttpStatuses('');
      setSrcIps('');
      setNote('');
      toast({ type: 'info', title: 'Rule Exclude ditambahkan' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menambah rule: ${err.message}` });
    } finally {
      setSaving(false);
    }
  }

  async function toggleRule(id: string, enabled: boolean) {
    try {
      const res = await apiFetch<any>(`/api/triage/exclusions/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
      if (Array.isArray(res?.rules)) setTriageExclusions(res.rules);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal update rule: ${err.message}` });
    }
  }

  async function deleteRule(id: string) {
    try {
      const res = await apiFetch<any>(`/api/triage/exclusions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (Array.isArray(res?.rules)) setTriageExclusions(res.rules);
      toast({ type: 'info', title: 'Rule dihapus' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus rule: ${err.message}` });
    }
  }

  return (
    <section id="view-triage-exclusions" role="tabpanel" aria-labelledby="tab-triage-exclusions">
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
          <Heading level={2}>Noise Exclusion Rules (AND-Lock)</Heading>
          <Badge variant="neutral" label={`${triageExclusions.length} rule`} />
        </HStack>

        <Card padding={4}>
          <form onSubmit={addRule} noValidate>
            <VStack gap={3}>
              <Heading level={3}>Tambah Rule Exclude Baru</Heading>
              <div className="dip-grid-2">
                <label>
                  <Text type="supporting" color="secondary">Tenant (kosong = Global)</Text>
                  <input type="text" className="dip-native-input mono" value={tenant} placeholder="Global" onChange={(e) => setTenant(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Pola Utama</Text>
                  <input type="text" className="dip-native-input mono" value={pattern} placeholder="/healthz atau *.png" required onChange={(e) => setPattern(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Target</Text>
                  <select className="dip-native-select" style={{ width: '100%' }} value={target} onChange={(e) => setTarget(e.target.value)}>
                    {EXCLUSION_TARGET_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label>
                  <Text type="supporting" color="secondary">Mode</Text>
                  <select className="dip-native-select" style={{ width: '100%' }} value={mode} onChange={(e) => setMode(e.target.value)}>
                    {EXCLUSION_MODE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                <label>
                  <Text type="supporting" color="secondary">Kunci Rule ID (AND, koma)</Text>
                  <input type="text" className="dip-native-input mono" value={ruleIds} placeholder="31153, 31154" onChange={(e) => setRuleIds(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Kunci HTTP Status (AND, koma)</Text>
                  <input type="text" className="dip-native-input mono" value={httpStatuses} placeholder="200, 304" onChange={(e) => setHttpStatuses(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Kunci Source IP (AND, koma)</Text>
                  <input type="text" className="dip-native-input mono" value={srcIps} placeholder="192.0.2.10" onChange={(e) => setSrcIps(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Keterangan</Text>
                  <input type="text" className="dip-native-input" value={note} placeholder="Konteks SOC" onChange={(e) => setNote(e.target.value)} />
                </label>
              </div>
              <HStack hAlign="end">
                <Button type="submit" variant="primary" size="sm" label="+ Tambah Rule" isLoading={saving} />
              </HStack>
            </VStack>
          </form>
        </Card>

        <HStack gap={2} wrap="wrap">
          <input
            id="ex-search"
            type="search"
            className="dip-native-input"
            style={{ maxInlineSize: 280 }}
            value={search}
            placeholder="Cari pola, IP, rule ID… (/)"
            aria-label="Cari exclude rules"
            onChange={(e) => setSearch(e.target.value)}
          />
          <select className="dip-native-select" aria-label="Filter tenant rules" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}>
            <option value="">Semua Tenant</option>
            {tenants.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </HStack>

        <VStack gap={2}>
          {visibleRules.map((r) => (
            <Card key={r.id || r.pattern} padding={3} className="diptera-card-item">
              <HStack hAlign="between" vAlign="center" gap={3} wrap="wrap">
                <VStack gap={1}>
                  <HStack gap={1.5} vAlign="center" wrap="wrap">
                    <Badge variant={r.tenant ? 'teal' : 'neutral'} label={r.tenant || 'Global'} />
                    <Badge variant="info" label={`${r.target} (${r.mode})`} />
                    <Text className="mono" weight="semibold">{r.pattern}</Text>
                  </HStack>
                  <HStack gap={2} wrap="wrap">
                    {r.ruleIds?.length ? <Text type="supporting" color="secondary" className="mono">Rule: {r.ruleIds.join(',')}</Text> : null}
                    {r.httpStatuses?.length ? <Text type="supporting" color="secondary" className="mono">HTTP: {r.httpStatuses.join(',')}</Text> : null}
                    {r.srcIps?.length ? <Text type="supporting" color="secondary" className="mono">IP: {r.srcIps.join(',')}</Text> : null}
                    {r.note ? <Text type="supporting" color="secondary">{r.note}</Text> : null}
                  </HStack>
                </VStack>

                <HStack gap={2} vAlign="center">
                  {r.id ? (
                    <Switch
                      label="Aktif"
                      isLabelHidden
                      value={r.enabled !== false}
                      onChange={(chk) => toggleRule(r.id!, chk)}
                    />
                  ) : null}
                  {r.id ? (
                    <Button size="sm" variant="destructive" label="Hapus" onClick={() => deleteRule(r.id!)} />
                  ) : null}
                </HStack>
              </HStack>
            </Card>
          ))}
        </VStack>
      </VStack>
    </section>
  );
}
