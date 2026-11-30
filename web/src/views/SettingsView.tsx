import { useEffect, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Switch } from '@astryxdesign/core/Switch';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { HStack } from '@astryxdesign/core/HStack';
import { VStack } from '@astryxdesign/core/VStack';
import { useApp } from '../context/AppContext';
import { buildDefaultFields, DEFAULT_OLLAMA_PARAMS, safeJson, WORKSPACE_META } from '../lib/api';
import type { ColorSchemeMode, WorkspaceId } from '../types/diptera';
import { DoubleConfirmButton } from '../components/DoubleConfirmButton';

export function SettingsView() {
  const {
    activeWorkspace,
    workspaces,
    updateWorkspace,
    recomputeTicketsFor,
    clearWorkspaceCards,
    triageConfig,
    setTriageConfig,
    fetchTriageConfig,
    fetchTriageQueue,
    themeMode,
    setThemeMode,
    authEnabled,
    currentUser,
    openUserModal,
    apiFetch,
    toast,
  } = useApp();

  const [subTab, setSubTab] = useState<'workspace' | 'wazuh' | 'ollama' | 'tampilan'>('workspace');
  const [settingsWs, setSettingsWs] = useState<WorkspaceId>(activeWorkspace);

  // Workspace draft state
  const w = workspaces[settingsWs];
  const meta = WORKSPACE_META[settingsWs];
  const [baseUrl, setBaseUrl] = useState(w.settings.baseUrl);
  const [formPath, setFormPath] = useState(w.settings.formPath);
  const [irisBaseUrl, setIrisBaseUrl] = useState(w.settings.irisBaseUrl);
  const [caseIdMode, setCaseIdMode] = useState<'auto_iris' | 'manual'>(w.settings.caseIdMode);
  const [submitMode, setSubmitMode] = useState<'sequential' | 'parallel'>(w.settings.submitMode);
  const [timeoutMin, setTimeoutMin] = useState(String(w.settings.timeoutMin));
  const [autoNumber, setAutoNumber] = useState(w.settings.autoNumber);
  const [autoCollapse, setAutoCollapse] = useState(w.settings.autoCollapse);
  const [autoResume, setAutoResume] = useState(w.settings.autoResume);
  const [rewriteHost, setRewriteHost] = useState(w.settings.rewriteHost);
  const [desktopNotify, setDesktopNotify] = useState(w.settings.desktopNotify);
  const [lastCaseId, setLastCaseId] = useState(w.counters.lastIrisCaseId || '');
  const [tenantsDraft, setTenantsDraft] = useState<Array<{ name: string; num: string }>>([]);
  const [fieldsJson, setFieldsJson] = useState('');

  // Wazuh draft state
  const [wazuhUrl, setWazuhUrl] = useState('');
  const [wazuhIndex, setWazuhIndex] = useState('wazuh-alerts-*');
  const [wazuhUser, setWazuhUser] = useState('');
  const [wazuhPass, setWazuhPass] = useState('');
  const [wazuhInsecure, setWazuhInsecure] = useState(false);
  const [sevPreset, setSevPreset] = useState('medium_critical');
  const [minLevel, setMinLevel] = useState('7');
  const [maxLevel, setMaxLevel] = useState('15');
  const [pollMin, setPollMin] = useState('3');
  const [liveSec, setLiveSec] = useState('10');
  const [tenantMapJson, setTenantMapJson] = useState('{}');
  const [workerEnabled, setWorkerEnabled] = useState(false);
  const [wazuhMsg, setWazuhMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Ollama draft state
  const [aiEnabled, setAiEnabled] = useState(true);
  const [ollamaUrl, setOllamaUrl] = useState('http://localhost:11434');
  const [ollamaModel, setOllamaModel] = useState('');
  const [ollamaNumCtx, setOllamaNumCtx] = useState(String(DEFAULT_OLLAMA_PARAMS.numCtx));
  const [ollamaNumPredict, setOllamaNumPredict] = useState(String(DEFAULT_OLLAMA_PARAMS.numPredict));
  const [ollamaTemp, setOllamaTemp] = useState(String(DEFAULT_OLLAMA_PARAMS.temperature));
  const [ollamaTopP, setOllamaTopP] = useState(String(DEFAULT_OLLAMA_PARAMS.topP));
  const [ollamaTopK, setOllamaTopK] = useState(String(DEFAULT_OLLAMA_PARAMS.topK));
  const [ollamaRepeatPen, setOllamaRepeatPen] = useState(String(DEFAULT_OLLAMA_PARAMS.repeatPenalty));
  const [ollamaBatchSize, setOllamaBatchSize] = useState(String(DEFAULT_OLLAMA_PARAMS.microBatchSize));
  const [ollamaTimeout, setOllamaTimeout] = useState(String(DEFAULT_OLLAMA_PARAMS.timeoutSec));
  const [ollamaKeepAlive, setOllamaKeepAlive] = useState(DEFAULT_OLLAMA_PARAMS.keepAlive);
  const [ollamaThink, setOllamaThink] = useState(DEFAULT_OLLAMA_PARAMS.think);
  const [ollamaJsonSchema, setOllamaJsonSchema] = useState(DEFAULT_OLLAMA_PARAMS.useJsonSchema);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [ollamaMsg, setOllamaMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const cur = workspaces[settingsWs];
    setBaseUrl(cur.settings.baseUrl);
    setFormPath(cur.settings.formPath);
    setIrisBaseUrl(cur.settings.irisBaseUrl);
    setCaseIdMode(cur.settings.caseIdMode);
    setSubmitMode(cur.settings.submitMode);
    setTimeoutMin(String(cur.settings.timeoutMin));
    setAutoNumber(cur.settings.autoNumber);
    setAutoCollapse(cur.settings.autoCollapse);
    setAutoResume(cur.settings.autoResume);
    setRewriteHost(cur.settings.rewriteHost);
    setDesktopNotify(cur.settings.desktopNotify);
    setLastCaseId(cur.counters.lastIrisCaseId || '');
    const map = cur.counters.ticketsByTenant || {};
    const names = Array.from(new Set([...(cur.counters.tenants || []), ...Object.keys(map)]));
    setTenantsDraft(names.map((name) => ({ name, num: map[name] || '' })));
    setFieldsJson(JSON.stringify(cur.settings.fields, null, 2));
  }, [settingsWs, workspaces]);

  useEffect(() => {
    if (subTab === 'wazuh' || subTab === 'ollama') fetchTriageConfig();
  }, [fetchTriageConfig, subTab]);

  useEffect(() => {
    if (!triageConfig) return;
    const wz = triageConfig.wazuh || {};
    const ol = triageConfig.ollama || {};
    setWazuhUrl(wz.url || '');
    setWazuhIndex(wz.indexPattern || 'wazuh-alerts-*');
    setWazuhUser(wz.username || '');
    setWazuhPass('');
    setWazuhInsecure(Boolean(wz.allowSelfSigned));
    setSevPreset(wz.severityPreset || 'medium_critical');
    setMinLevel(String(wz.minRuleLevel ?? 7));
    setMaxLevel(String(wz.maxRuleLevel ?? 15));
    setPollMin(String(wz.pollIntervalMin ?? 3));
    setLiveSec(String(wz.liveRefreshSec ?? 10));
    setTenantMapJson(JSON.stringify(wz.tenantMapping || {}, null, 2));
    setWorkerEnabled(Boolean(triageConfig.workerEnabled));

    setAiEnabled(triageConfig.aiEnabled !== false);
    setOllamaUrl(ol.baseUrl || 'http://localhost:11434');
    setOllamaModel(ol.model || '');
    setOllamaNumCtx(String(ol.numCtx ?? DEFAULT_OLLAMA_PARAMS.numCtx));
    setOllamaNumPredict(String(ol.numPredict ?? DEFAULT_OLLAMA_PARAMS.numPredict));
    setOllamaTemp(String(ol.temperature ?? DEFAULT_OLLAMA_PARAMS.temperature));
    setOllamaTopP(String(ol.topP ?? DEFAULT_OLLAMA_PARAMS.topP));
    setOllamaTopK(String(ol.topK ?? DEFAULT_OLLAMA_PARAMS.topK));
    setOllamaRepeatPen(String(ol.repeatPenalty ?? DEFAULT_OLLAMA_PARAMS.repeatPenalty));
    setOllamaBatchSize(String(ol.microBatchSize ?? DEFAULT_OLLAMA_PARAMS.microBatchSize));
    setOllamaTimeout(String(ol.timeoutSec ?? DEFAULT_OLLAMA_PARAMS.timeoutSec));
    setOllamaKeepAlive(ol.keepAlive || DEFAULT_OLLAMA_PARAMS.keepAlive);
    setOllamaThink(Boolean(ol.think));
    setOllamaJsonSchema(ol.useJsonSchema !== false);
    setSystemPrompt(ol.systemPrompt || '');
  }, [triageConfig]);

  async function saveWorkspaceSettings() {
    const parsedFields = safeJson<any[]>(fieldsJson);
    if (!Array.isArray(parsedFields) || !parsedFields.length) {
      toast({ type: 'error', title: 'Definisi field JSON tidak valid' });
      return;
    }
    const tenants: string[] = [];
    const ticketsByTenant: Record<string, string> = {};
    for (const r of tenantsDraft) {
      const n = r.name.trim();
      const v = r.num.trim();
      if (!n) continue;
      if (!tenants.includes(n)) tenants.push(n);
      if (v) ticketsByTenant[n] = v;
    }
    const tf = parsedFields.find((f) => f.role === 'tenant');
    if (tf) tf.options = tenants;

    const nextSettings = {
      baseUrl: baseUrl.trim().replace(/\/+$/, '') || meta.defaultBaseUrl,
      formPath: formPath.trim() || meta.defaultFormPath,
      irisBaseUrl: meta.hasIrisAuto ? (irisBaseUrl.trim().replace(/\/+$/, '') || meta.defaultIrisBaseUrl) : '',
      caseIdMode: meta.hasIrisAuto ? caseIdMode : ('manual' as const),
      submitMode,
      timeoutMin: Math.max(1, Number(timeoutMin) || 30),
      autoNumber,
      autoCollapse,
      autoResume,
      rewriteHost,
      desktopNotify,
      fields: parsedFields,
    };

    const nextLastCase = lastCaseId.trim() || null;
    try {
      const resp = await apiFetch<any>('/api/counters/sync', {
        method: 'POST',
        body: JSON.stringify({
          workspace: settingsWs,
          force: true,
          replace: true,
          lastIrisCaseId: nextLastCase,
          tenants,
          ticketsByTenant,
          updatedBy: 'settings',
        }),
      });
      const counters = resp?.counters || { lastIrisCaseId: nextLastCase, tenants, ticketsByTenant };
      updateWorkspace(settingsWs, (prev) => ({
        ...prev,
        settings: nextSettings,
        counters,
        cards: recomputeTicketsFor(settingsWs, prev.cards, counters),
      }));
      toast({ type: 'info', title: `Pengaturan ${meta.code} disimpan & disinkronkan` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal sinkronisasi server: ${err.message}` });
    }
  }

  function buildWazuhPayload() {
    const parsedMap = safeJson<Record<string, string>>(tenantMapJson);
    if (!parsedMap || typeof parsedMap !== 'object' || Array.isArray(parsedMap)) {
      toast({ type: 'error', title: 'JSON Tenant Mapping tidak valid' });
      return null;
    }
    const wazuh: Record<string, any> = {
      url: wazuhUrl.trim(),
      indexPattern: wazuhIndex.trim() || 'wazuh-alerts-*',
      username: wazuhUser.trim(),
      allowSelfSigned: wazuhInsecure,
      severityPreset: sevPreset,
      minRuleLevel: Number(minLevel || 7),
      maxRuleLevel: Number(maxLevel || 15),
      pollIntervalMin: Number(pollMin || 3),
      liveRefreshSec: Number(liveSec || 10),
      tenantMapping: parsedMap,
    };
    if (wazuhPass) wazuh.password = wazuhPass;
    return { workerEnabled, wazuh };
  }

  async function saveWazuh() {
    const payload = buildWazuhPayload();
    if (!payload) return;
    try {
      const res = await apiFetch<any>('/api/triage/config', { method: 'POST', body: JSON.stringify(payload) });
      if (res?.config) setTriageConfig(res.config);
      toast({ type: 'info', title: 'Konfigurasi Wazuh Indexer disimpan' });
      fetchTriageQueue(true);
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal simpan Wazuh: ${err.message}` });
    }
  }

  async function testWazuh() {
    const payload = buildWazuhPayload();
    if (!payload) return;
    setWazuhMsg({ ok: true, text: 'Menguji koneksi ke Wazuh Indexer…' });
    try {
      const res = await apiFetch<any>('/api/triage/test-wazuh', {
        method: 'POST',
        body: JSON.stringify({ wazuh: payload.wazuh }),
      });
      setWazuhMsg({ ok: true, text: `Terhubung ke ${res.clusterName} (${res.status}) · ${res.latencyMs} ms` });
    } catch (err: any) {
      setWazuhMsg({ ok: false, text: err.message });
    }
  }

  function buildOllamaPayload() {
    return {
      aiEnabled,
      ollama: {
        baseUrl: ollamaUrl.trim(),
        model: ollamaModel.trim(),
        numCtx: Number(ollamaNumCtx || DEFAULT_OLLAMA_PARAMS.numCtx),
        numPredict: Number(ollamaNumPredict || DEFAULT_OLLAMA_PARAMS.numPredict),
        temperature: Number(ollamaTemp ?? DEFAULT_OLLAMA_PARAMS.temperature),
        topP: Number(ollamaTopP ?? DEFAULT_OLLAMA_PARAMS.topP),
        topK: Number(ollamaTopK || DEFAULT_OLLAMA_PARAMS.topK),
        repeatPenalty: Number(ollamaRepeatPen ?? DEFAULT_OLLAMA_PARAMS.repeatPenalty),
        microBatchSize: Number(ollamaBatchSize || DEFAULT_OLLAMA_PARAMS.microBatchSize),
        timeoutSec: Number(ollamaTimeout || DEFAULT_OLLAMA_PARAMS.timeoutSec),
        keepAlive: ollamaKeepAlive.trim() || DEFAULT_OLLAMA_PARAMS.keepAlive,
        think: ollamaThink,
        useJsonSchema: ollamaJsonSchema,
        systemPrompt,
      },
    };
  }

  async function saveOllama() {
    try {
      const res = await apiFetch<any>('/api/triage/config', {
        method: 'POST',
        body: JSON.stringify(buildOllamaPayload()),
      });
      if (res?.config) setTriageConfig(res.config);
      toast({ type: 'info', title: 'Konfigurasi Ollama AI disimpan' });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal simpan Ollama: ${err.message}` });
    }
  }

  async function testOllama() {
    setOllamaMsg({ ok: true, text: 'Menguji koneksi ke Ollama…' });
    try {
      const res = await apiFetch<any>('/api/triage/test-ollama', {
        method: 'POST',
        body: JSON.stringify({ ollama: buildOllamaPayload().ollama }),
      });
      setOllamaMsg({
        ok: true,
        text: `Ollama aktif (${res.latencyMs} ms) · ${res.modelAvailable ? 'model ditemukan' : `${res.models?.length || 0} model tersedia`}`,
      });
    } catch (err: any) {
      setOllamaMsg({ ok: false, text: err.message });
    }
  }

  return (
    <section id="view-settings" role="tabpanel" aria-labelledby="tab-settings">
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
          <Heading level={2}>Pengaturan Diptera</Heading>
          {authEnabled && currentUser ? (
            <Button size="sm" variant="secondary" label="Kelola Akun & User" onClick={() => openUserModal(currentUser.role === 'admin' ? 'users' : 'account')} />
          ) : null}
        </HStack>

        <TabList value={subTab} onChange={(v) => setSubTab(v as any)} hasDivider role="tablist" aria-label="Kategori Pengaturan">
          <Tab value="workspace" label="Workspace n8n & Counter" />
          <Tab value="wazuh" label="Wazuh Indexer" />
          <Tab value="ollama" label="Ollama AI" />
          <Tab value="tampilan" label="Tampilan" />
        </TabList>

        {subTab === 'workspace' ? (
          <Card padding={4}>
            <VStack gap={4}>
              <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                <Heading level={3}>Workspace {meta.code} ({meta.subtitle})</Heading>
                <SegmentedControl label="Workspace pengaturan" size="sm" value={settingsWs} onChange={(v) => setSettingsWs(v === 'soc' ? 'soc' : 'asoc')}>
                  <SegmentedControlItem value="asoc" label="ASOC" />
                  <SegmentedControlItem value="soc" label="SOC" />
                </SegmentedControl>
              </HStack>

              <div className="dip-grid-2">
                <label>
                  <Text type="supporting" color="secondary">Base URL n8n</Text>
                  <input type="url" className="dip-native-input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Form path {meta.subtitle}</Text>
                  <input type="text" className="dip-native-input mono" value={formPath} onChange={(e) => setFormPath(e.target.value)} />
                </label>
                {meta.hasIrisAuto ? (
                  <>
                    <label>
                      <Text type="supporting" color="secondary">Base URL DFIR-IRIS</Text>
                      <input type="url" className="dip-native-input mono" value={irisBaseUrl} onChange={(e) => setIrisBaseUrl(e.target.value)} />
                    </label>
                    <label>
                      <Text type="supporting" color="secondary">Mode Case ID</Text>
                      <select className="dip-native-select" style={{ width: '100%' }} value={caseIdMode} onChange={(e) => setCaseIdMode(e.target.value === 'manual' ? 'manual' : 'auto_iris')}>
                        <option value="auto_iris">Auto dari IRIS</option>
                        <option value="manual">Manual / Input Form</option>
                      </select>
                    </label>
                  </>
                ) : null}
                <label>
                  <Text type="supporting" color="secondary">Mode Submit Batch</Text>
                  <select className="dip-native-select" style={{ width: '100%' }} value={submitMode} onChange={(e) => setSubmitMode(e.target.value === 'parallel' ? 'parallel' : 'sequential')}>
                    <option value="sequential">Berurutan (Sequential)</option>
                    <option value="parallel">Paralel</option>
                  </select>
                </label>
                <label>
                  <Text type="supporting" color="secondary">Timeout Polling (menit)</Text>
                  <input type="number" className="dip-native-input" min={1} max={180} value={timeoutMin} onChange={(e) => setTimeoutMin(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">{settingsWs === 'asoc' ? 'IRIS Case ID Terakhir (Server)' : 'Case ID Terakhir SOC (Server)'}</Text>
                  <input type="text" className="dip-native-input mono" value={lastCaseId} onChange={(e) => setLastCaseId(e.target.value)} />
                </label>
              </div>

              <HStack gap={4} wrap="wrap">
                <CheckboxInput label="Auto-numbering antrean" value={autoNumber} onChange={setAutoNumber} />
                <CheckboxInput label="Auto-lipat saat kirim" value={autoCollapse} onChange={setAutoCollapse} />
                <CheckboxInput label="Auto-resume Form Ending" value={autoResume} onChange={setAutoResume} />
                <CheckboxInput label="Tulis ulang host waitingUrl" value={rewriteHost} onChange={setRewriteHost} />
                <CheckboxInput label="Notifikasi Desktop" value={desktopNotify} onChange={setDesktopNotify} />
              </HStack>

              <VStack gap={2}>
                <HStack hAlign="between" vAlign="center">
                  <Text weight="semibold">Daftar Tenant &amp; Nomor Tiket Terakhir</Text>
                  <Button size="sm" variant="ghost" label="+ Tambah Tenant" onClick={() => setTenantsDraft((prev) => [...prev, { name: '', num: '' }])} />
                </HStack>
                {tenantsDraft.map((row, i) => (
                  <HStack key={i} gap={2} vAlign="center">
                    <input
                      type="text"
                      className="dip-native-input mono"
                      placeholder="Nama tenant"
                      value={row.name}
                      onChange={(e) => setTenantsDraft((prev) => prev.map((it, idx) => (idx === i ? { ...it, name: e.target.value } : it)))}
                    />
                    <input
                      type="text"
                      className="dip-native-input mono"
                      placeholder="Tiket terakhir"
                      value={row.num}
                      onChange={(e) => setTenantsDraft((prev) => prev.map((it, idx) => (idx === i ? { ...it, num: e.target.value } : it)))}
                    />
                    <Button size="sm" variant="destructive" label="Hapus" onClick={() => setTenantsDraft((prev) => prev.filter((_, idx) => idx !== i))} />
                  </HStack>
                ))}
              </VStack>

              <label>
                <HStack hAlign="between" vAlign="center" style={{ marginBottom: 4 }}>
                  <Text type="supporting" color="secondary">Definisi Field Form (JSON)</Text>
                  <Button size="sm" variant="ghost" label="Reset Default Fields" onClick={() => setFieldsJson(JSON.stringify(buildDefaultFields(settingsWs), null, 2))} />
                </HStack>
                <textarea className="dip-native-textarea mono" rows={6} value={fieldsJson} onChange={(e) => setFieldsJson(e.target.value)} />
              </label>

              <HStack hAlign="between" wrap="wrap" gap={2}>
                <DoubleConfirmButton
                  label={`Hapus semua kartu ${meta.code}`}
                  armedLabel="Klik lagi untuk Hapus"
                  onConfirm={() => {
                    clearWorkspaceCards(settingsWs);
                    toast({ type: 'info', title: `Kartu antrean ${meta.code} direset` });
                  }}
                />
                <Button size="sm" variant="primary" label={`Simpan Pengaturan ${meta.code}`} onClick={saveWorkspaceSettings} />
              </HStack>
            </VStack>
          </Card>
        ) : null}

        {subTab === 'wazuh' ? (
          <Card padding={4}>
            <VStack gap={4}>
              <Switch label="Aktifkan Polling Otomatis Wazuh" value={workerEnabled} onChange={setWorkerEnabled} />
              <div className="dip-grid-2">
                <label>
                  <Text type="supporting" color="secondary">Wazuh Indexer URL</Text>
                  <input type="url" className="dip-native-input mono" value={wazuhUrl} onChange={(e) => setWazuhUrl(e.target.value)} placeholder="https://10.20.100.x:9200" />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Index Pattern</Text>
                  <input type="text" className="dip-native-input mono" value={wazuhIndex} onChange={(e) => setWazuhIndex(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Username Read-Only</Text>
                  <input type="text" className="dip-native-input mono" value={wazuhUser} onChange={(e) => setWazuhUser(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Password (isi untuk ganti)</Text>
                  <input type="password" className="dip-native-input" value={wazuhPass} placeholder={triageConfig?.wazuh?.hasPassword ? 'Tersimpan di server' : 'Password'} onChange={(e) => setWazuhPass(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Preset Severity</Text>
                  <select className="dip-native-select" style={{ width: '100%' }} value={sevPreset} onChange={(e) => {
                    const v = e.target.value;
                    setSevPreset(v);
                    if (v === 'medium_critical') { setMinLevel('7'); setMaxLevel('15'); }
                    else if (v === 'high_critical') { setMinLevel('12'); setMaxLevel('15'); }
                  }}>
                    <option value="medium_critical">Medium - Critical (7..15)</option>
                    <option value="high_critical">High - Critical (12..15)</option>
                    <option value="custom">Kustom</option>
                  </select>
                </label>
                <HStack gap={2}>
                  <label style={{ flex: 1 }}>
                    <Text type="supporting" color="secondary">Min Level</Text>
                    <input type="number" className="dip-native-input" value={minLevel} onChange={(e) => setMinLevel(e.target.value)} />
                  </label>
                  <label style={{ flex: 1 }}>
                    <Text type="supporting" color="secondary">Max Level</Text>
                    <input type="number" className="dip-native-input" value={maxLevel} onChange={(e) => setMaxLevel(e.target.value)} />
                  </label>
                </HStack>
                <label>
                  <Text type="supporting" color="secondary">Interval Polling (menit)</Text>
                  <input type="number" className="dip-native-input" value={pollMin} onChange={(e) => setPollMin(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Live Refresh (detik)</Text>
                  <input type="number" className="dip-native-input" value={liveSec} onChange={(e) => setLiveSec(e.target.value)} />
                </label>
              </div>
              <CheckboxInput label="Izinkan Sertifikat TLS Self-Signed" value={wazuhInsecure} onChange={setWazuhInsecure} />
              <label>
                <Text type="supporting" color="secondary">Tenant Mapping (JSON)</Text>
                <textarea className="dip-native-textarea mono" rows={4} value={tenantMapJson} onChange={(e) => setTenantMapJson(e.target.value)} />
              </label>
              {wazuhMsg ? <Banner status={wazuhMsg.ok ? 'success' : 'error'} title={wazuhMsg.text} /> : null}
              <HStack gap={2} hAlign="end">
                <Button size="sm" variant="secondary" label="Tes Koneksi Wazuh" onClick={testWazuh} />
                <Button size="sm" variant="primary" label="Simpan Konfigurasi Wazuh" onClick={saveWazuh} />
              </HStack>
            </VStack>
          </Card>
        ) : null}

        {subTab === 'ollama' ? (
          <Card padding={4}>
            <VStack gap={4}>
              <Switch label="Aktifkan Analisis AI Ollama" value={aiEnabled} onChange={setAiEnabled} />
              <div className="dip-grid-2">
                <label>
                  <Text type="supporting" color="secondary">Ollama Base URL</Text>
                  <input type="url" className="dip-native-input mono" value={ollamaUrl} onChange={(e) => setOllamaUrl(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Model Ollama</Text>
                  <input type="text" className="dip-native-input mono" value={ollamaModel} onChange={(e) => setOllamaModel(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">num_ctx</Text>
                  <input type="number" className="dip-native-input" value={ollamaNumCtx} onChange={(e) => setOllamaNumCtx(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">num_predict</Text>
                  <input type="number" className="dip-native-input" value={ollamaNumPredict} onChange={(e) => setOllamaNumPredict(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Micro-batch size</Text>
                  <input type="number" className="dip-native-input" value={ollamaBatchSize} onChange={(e) => setOllamaBatchSize(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Timeout per batch (detik)</Text>
                  <input type="number" className="dip-native-input" value={ollamaTimeout} onChange={(e) => setOllamaTimeout(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">Temperature</Text>
                  <input type="number" step="0.05" className="dip-native-input" value={ollamaTemp} onChange={(e) => setOllamaTemp(e.target.value)} />
                </label>
                <label>
                  <Text type="supporting" color="secondary">keep_alive</Text>
                  <input type="text" className="dip-native-input mono" value={ollamaKeepAlive} onChange={(e) => setOllamaKeepAlive(e.target.value)} />
                </label>
              </div>
              <HStack gap={4} wrap="wrap">
                <CheckboxInput label="Aktifkan Think/Reasoning" value={ollamaThink} onChange={setOllamaThink} />
                <CheckboxInput label="Gunakan JSON Schema" value={ollamaJsonSchema} onChange={setOllamaJsonSchema} />
              </HStack>
              <label>
                <Text type="supporting" color="secondary">System Prompt Kustom (opsional)</Text>
                <textarea className="dip-native-textarea mono" rows={5} value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} />
              </label>
              {ollamaMsg ? <Banner status={ollamaMsg.ok ? 'success' : 'error'} title={ollamaMsg.text} /> : null}
              <HStack gap={2} hAlign="end">
                <Button size="sm" variant="secondary" label="Tes Koneksi Ollama" onClick={testOllama} />
                <Button size="sm" variant="primary" label="Simpan Konfigurasi Ollama" onClick={saveOllama} />
              </HStack>
            </VStack>
          </Card>
        ) : null}

        {subTab === 'tampilan' ? (
          <Card padding={4}>
            <VStack gap={3}>
              <Heading level={3}>Tema Warna Antarmuka</Heading>
              <Text type="supporting" color="secondary">
                Pilih mode warna console Diptera. Mode Sistem akan mengikuti preferensi OS secara otomatis dan tersinkron antar-tab.
              </Text>
              <SegmentedControl label="Pilih mode tema" value={themeMode} onChange={(v) => setThemeMode(v as ColorSchemeMode)}>
                <SegmentedControlItem value="dark" label="Gelap (Default)" />
                <SegmentedControlItem value="light" label="Terang" />
                <SegmentedControlItem value="system" label="Ikuti Sistem OS" />
              </SegmentedControl>
            </VStack>
          </Card>
        ) : null}
      </VStack>
    </section>
  );
}
