import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../../context/AppContext';
import { EXCLUSION_MODE_OPTIONS, EXCLUSION_TARGET_OPTIONS } from '../../lib/api';
import type { ExclusionRule } from '../../types/diptera';
import { NativeDialog } from '../NativeDialog';

interface EditableRule extends ExclusionRule {
  ruleIdsText: string;
  httpStatusesText: string;
  srcIpsText: string;
}

function toEditable(r: Partial<ExclusionRule>, fallbackTenant = ''): EditableRule {
  return {
    enabled: r.enabled !== false,
    tenant: r.tenant ?? fallbackTenant,
    target: r.target || 'path',
    mode: r.mode || 'wildcard',
    pattern: r.pattern || '',
    ruleIds: r.ruleIds || [],
    httpStatuses: r.httpStatuses || [],
    srcIps: r.srcIps || [],
    ruleIdsText: Array.isArray(r.ruleIds) ? r.ruleIds.join(', ') : '',
    httpStatusesText: Array.isArray(r.httpStatuses) ? r.httpStatuses.join(', ') : '',
    srcIpsText: Array.isArray(r.srcIps) ? r.srcIps.join(', ') : '',
    userAgent: r.userAgent || '',
    referer: r.referer || '',
    source: r.source || 'auto_ignore',
    note: r.note || '',
  };
}

function splitCsv(v: string): string[] {
  return String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ExcludePreviewModal() {
  const {
    excludeModalCtx,
    closeExcludeModal,
    apiFetch,
    toast,
    setTriageSnapshot,
    setBatch24hSnapshot,
    setTriageExclusions,
  } = useApp();

  const [rules, setRules] = useState<EditableRule[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [loadingAi, setLoadingAi] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!excludeModalCtx) return;
    let active = true;
    setRules([]);
    setMsg(null);
    (async () => {
      try {
        const res = await apiFetch<any>('/api/triage/exclusions/suggest', {
          method: 'POST',
          body: JSON.stringify({
            source: excludeModalCtx.source,
            tenant: excludeModalCtx.tenant || '',
            groupId: excludeModalCtx.groupId,
            groupIds: excludeModalCtx.groupIds,
            alertIds: excludeModalCtx.alertIds,
            rawAlerts: excludeModalCtx.rawAlerts,
            title: excludeModalCtx.title,
          }),
        });
        if (!active) return;
        const tenantFallback = excludeModalCtx.tenant || res.tenant || '';
        const list = Array.isArray(res?.rules) ? res.rules : [];
        setRules(list.length ? list.map((r: any) => toEditable(r, tenantFallback)) : [toEditable({ pattern: '' }, tenantFallback)]);
      } catch (err: any) {
        if (!active) return;
        setRules([toEditable({ pattern: '' }, excludeModalCtx.tenant || '')]);
        setMsg({ ok: false, text: err.message });
      }
    })();
    return () => { active = false; };
  }, [excludeModalCtx, apiFetch]);

  async function handleAiSuggest() {
    if (!excludeModalCtx) return;
    setLoadingAi(true);
    setMsg({ ok: true, text: 'Mengirim sampel alert ke AI Ollama untuk merumuskan rule exclude presisi…' });
    try {
      const res = await apiFetch<any>('/api/triage/exclusions/ai-suggest', {
        method: 'POST',
        body: JSON.stringify({
          source: excludeModalCtx.source,
          tenant: excludeModalCtx.tenant || '',
          groupId: excludeModalCtx.groupId,
          groupIds: excludeModalCtx.groupIds,
          alertIds: excludeModalCtx.alertIds,
          rawAlerts: excludeModalCtx.rawAlerts,
          title: excludeModalCtx.title,
        }),
      });
      const tenantFallback = excludeModalCtx.tenant || '';
      const list = Array.isArray(res?.rules) ? res.rules : [];
      setRules(list.map((r: any) => toEditable({ ...r, source: 'ai_suggest', enabled: true }, tenantFallback)));
      setMsg({ ok: true, text: res.reasoning || 'Saran AI berhasil dimuat. Anda dapat mengedit pola sebelum menyimpan.' });
    } catch (err: any) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setLoadingAi(false);
    }
  }

  async function handleConfirm() {
    if (!excludeModalCtx) return;
    const payloadRules: ExclusionRule[] = rules
      .filter((r) => r.enabled !== false && r.pattern.trim())
      .map((r) => ({
        enabled: true,
        tenant: (r.tenant || '').trim(),
        target: r.target || 'path',
        mode: r.mode || 'wildcard',
        pattern: r.pattern.trim(),
        ruleIds: splitCsv(r.ruleIdsText),
        httpStatuses: splitCsv(r.httpStatusesText),
        srcIps: splitCsv(r.srcIpsText),
        userAgent: (r.userAgent || '').trim(),
        referer: (r.referer || '').trim(),
        source: r.source || 'auto_ignore',
        note: (r.note || '').trim(),
      }));

    if (!payloadRules.length) {
      toast({ type: 'error', title: 'Pilih atau isi minimal 1 pola rule exclude' });
      return;
    }

    setSaving(true);
    try {
      if (excludeModalCtx.source === 'live') {
        let lastRes: any = null;
        for (const r of payloadRules) {
          lastRes = await apiFetch('/api/triage/exclusions', {
            method: 'POST',
            body: JSON.stringify(r),
          });
        }
        if (Array.isArray(lastRes?.rules)) setTriageExclusions(lastRes.rules);
        closeExcludeModal();
        toast({ type: 'info', title: `${payloadRules.length} Rule Exclude disimpan` });
      } else {
        const apiPrefix = excludeModalCtx.isBatch24h ? '/api/triage/batch24h' : '/api/triage';
        const res = await apiFetch<any>(`${apiPrefix}/ignore-exclude`, {
          method: 'POST',
          body: JSON.stringify({
            groupId: excludeModalCtx.groupId,
            groupIds: excludeModalCtx.groupIds,
            alertIds: excludeModalCtx.alertIds,
            rules: payloadRules,
          }),
        });
        if (res?.snapshot) {
          if (excludeModalCtx.isBatch24h) setBatch24hSnapshot(res.snapshot);
          else setTriageSnapshot(res.snapshot);
        }
        if (Array.isArray(res?.exclusionRules)) setTriageExclusions(res.exclusionRules);
        closeExcludeModal();
        toast({
          type: 'info',
          title: excludeModalCtx.toastTitle || 'Diabaikan & Rule Exclude Disimpan',
          body: `${payloadRules.length} rule aktif diterapkan.`,
        });
      }
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menyimpan rule exclude: ${err.message}` });
    } finally {
      setSaving(false);
    }
  }

  return (
    <NativeDialog
      id="exclude-preview-modal"
      isOpen={Boolean(excludeModalCtx)}
      onClose={closeExcludeModal}
      title="Pratinjau & Konfirmasi Rule Exclude (AND-Lock)"
      subtitle={excludeModalCtx?.subtitle || 'Tinjau tenant, pola utama, dan syarat pengunci AND sebelum menyimpan.'}
      wide
      closeButtonId="btn-close-ex-modal"
      footer={
        <>
          <Button variant="ghost" size="sm" label="Batal" onClick={closeExcludeModal} />
          <Button
            variant="primary"
            size="sm"
            label={excludeModalCtx?.source === 'live' ? 'Simpan Rule Exclude' : 'Simpan Rule & Abaikan'}
            isLoading={saving}
            onClick={handleConfirm}
          />
        </>
      }
    >
      <HStack gap={2} vAlign="center" wrap="wrap">
        <Button
          size="sm"
          variant="secondary"
          label={loadingAi ? 'Menganalisis AI…' : 'AI Analisis Exclude'}
          isLoading={loadingAi}
          onClick={handleAiSuggest}
        />
        <Button
          size="sm"
          variant="ghost"
          label="+ Tambah Pola Manual"
          onClick={() => setRules((prev) => [...prev, toEditable({ pattern: '', source: 'manual' }, excludeModalCtx?.tenant || '')])}
        />
        <Text type="supporting" color="secondary">
          Isi Rule ID + HTTP Status / Source IP agar serangan (SQLi/401) tidak ikut lolos.
        </Text>
      </HStack>

      {msg ? <Banner status={msg.ok ? 'info' : 'error'} title={msg.text} /> : null}

      <VStack gap={3}>
        {rules.map((r, idx) => (
          <Card key={idx} padding={3} variant="muted">
            <VStack gap={2}>
              <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
                <CheckboxInput
                  label="Pakai rule ini"
                  value={r.enabled !== false}
                  onChange={(checked) =>
                    setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, enabled: checked } : it)))
                  }
                />
                <Button
                  size="sm"
                  variant="destructive"
                  label="Hapus"
                  onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                />
              </HStack>

              <div className="dip-grid-2">
                <label>
                  <Text type="supporting" color="secondary">Tenant (kosong = Global)</Text>
                  <input
                    type="text"
                    className="dip-native-input mono"
                    value={r.tenant || ''}
                    placeholder="Global"
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, tenant: e.target.value } : it)))}
                  />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Pola Utama</Text>
                  <input
                    type="text"
                    className="dip-native-input mono"
                    value={r.pattern}
                    placeholder="/app/item/*/status atau *.log"
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, pattern: e.target.value } : it)))}
                  />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Target</Text>
                  <select
                    className="dip-native-select"
                    style={{ width: '100%' }}
                    value={r.target}
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, target: e.target.value } : it)))}
                  >
                    {EXCLUSION_TARGET_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <Text type="supporting" color="secondary">Mode</Text>
                  <select
                    className="dip-native-select"
                    style={{ width: '100%' }}
                    value={r.mode}
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, mode: e.target.value } : it)))}
                  >
                    {EXCLUSION_MODE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <Text type="supporting" color="secondary">Kunci Rule ID (AND)</Text>
                  <input
                    type="text"
                    className="dip-native-input mono"
                    value={r.ruleIdsText}
                    placeholder="mis. 31153, 31154"
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, ruleIdsText: e.target.value } : it)))}
                  />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Kunci HTTP Status (AND)</Text>
                  <input
                    type="text"
                    className="dip-native-input mono"
                    value={r.httpStatusesText}
                    placeholder="mis. 200, 303, 419"
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, httpStatusesText: e.target.value } : it)))}
                  />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Kunci Source IP (AND)</Text>
                  <input
                    type="text"
                    className="dip-native-input mono"
                    value={r.srcIpsText}
                    placeholder="mis. 192.0.2.10"
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, srcIpsText: e.target.value } : it)))}
                  />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Keterangan</Text>
                  <input
                    type="text"
                    className="dip-native-input"
                    value={r.note || ''}
                    placeholder="Alasan / konteks SOC"
                    onChange={(e) => setRules((prev) => prev.map((it, i) => (i === idx ? { ...it, note: e.target.value } : it)))}
                  />
                </label>
              </div>
            </VStack>
          </Card>
        ))}
      </VStack>
    </NativeDialog>
  );
}
