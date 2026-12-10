import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Building2,
  Cloud,
  Cpu,
  KeyRound,
  Plus,
  PlugZap,
  Save,
  Shield,
  Sliders,
  Trash2,
  Unlink,
  UserPlus,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  avatarUrlForUser,
  createUser,
  deleteStudioGPU,
  deleteStudioSecret,
  deleteUser,
  disconnectGoogleOAuth,
  discoverGPUModels,
  getCounters,
  getGoogleOAuthAuthURL,
  getGoogleOAuthStatus,
  getStudioOverview,
  getWazuhConfig,
  listStudioSecrets,
  listUsers,
  putStudioSecret,
  saveGoogleOAuthConfig,
  saveWazuhConfig,
  syncCounters,
  testWazuh,
  updateStudioPipelineConfig,
  updateStudioWorkspace,
  updateUser,
  upsertStudioGPU,
  upsertStudioPreset,
  type AiPresetItem,
  type CounterSnapshot,
  type WazuhConfig,
} from '../lib/api';
import { SectionCard, StatusPill, UserAvatar } from '../components/ui/Primitives';

type SettingsTab = 'runtime' | 'tenants' | 'wazuh' | 'vault' | 'gpu' | 'users';

const VALID_SETTINGS_TABS: SettingsTab[] = ['runtime', 'tenants', 'wazuh', 'vault', 'gpu', 'users'];

export function SettingsView({
  currentUserId,
  sandboxMode,
  activeTab,
  onChangeTab,
  onToast,
}: {
  currentUserId: string;
  sandboxMode: boolean;
  activeTab?: string;
  onChangeTab?: (tab: string) => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const initialTab: SettingsTab =
    activeTab && VALID_SETTINGS_TABS.includes(activeTab as SettingsTab) ? (activeTab as SettingsTab) : 'runtime';
  const [tab, setTabState] = useState<SettingsTab>(initialTab);

  useEffect(() => {
    if (activeTab && VALID_SETTINGS_TABS.includes(activeTab as SettingsTab)) {
      setTabState(activeTab as SettingsTab);
    }
  }, [activeTab]);

  const setTab = (next: SettingsTab) => {
    setTabState(next);
    onChangeTab?.(next);
  };

  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview });
  const oauthQ = useQuery({ queryKey: ['google-oauth-status'], queryFn: getGoogleOAuthStatus });
  const secretsQ = useQuery({ queryKey: ['studio-secrets'], queryFn: listStudioSecrets });
  const wazuhQ = useQuery({ queryKey: ['wazuh-config'], queryFn: getWazuhConfig });
  const usersQ = useQuery({ queryKey: ['users'], queryFn: listUsers });
  const [tenantWs, setTenantWs] = useState<'asoc' | 'soc'>('asoc');
  const wsCountersQ = useQuery({
    queryKey: ['counters', tenantWs],
    queryFn: () => getCounters(tenantWs) as Promise<CounterSnapshot>,
  });

  // 1. Runtime & Workspace Profile
  const [rtForm, setRtForm] = useState({
    approvalDeadlineWib: '18:00',
    stepPayloadRetentionDays: 30,
    ipIntelUrl: '',
    neuropetraBaseUrl: '',
    gotenbergUrl: '',
    irisBaseUrl: '',
    socIrisBaseUrl: '',
  });
  const [sheetId, setSheetId] = useState('');
  const [sheetName, setSheetName] = useState('MTTD');

  // 2. Tenant & Counter
  const [newTenKey, setNewTenKey] = useState('');
  const [newTenLabel, setNewTenLabel] = useState('');
  const [newTenIris, setNewTenIris] = useState(8);
  const [newTenGdoc, setNewTenGdoc] = useState('');
  const [newTenRaw, setNewTenRaw] = useState('');
  const [newTenEmails, setNewTenEmails] = useState('');
  const [counterCaseID, setCounterCaseID] = useState('');
  const [counterTickets, setCounterTickets] = useState<Record<string, string>>({});

  // 3. Wazuh & Indexer
  const [wzForm, setWzForm] = useState<WazuhConfig>({
    indexerUrl: '',
    username: '',
    password: '',
    indexPattern: 'wazuh-alerts-*',
    verifyTls: false,
    tenantIndexers: [],
    tenantGroups: [],
  });
  const [clearWzPassword, setClearWzPassword] = useState(false);
  const [wzTestResult, setWzTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [newWzId, setNewWzId] = useState('');
  const [newWzName, setNewWzName] = useState('');
  const [newWzPattern, setNewWzPattern] = useState('wazuh-alerts-*4.x-');

  // 4. Google OAuth2 + Vault
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState(`${window.location.origin}/api/integrations/google/callback`);
  const [secKey, setSecKey] = useState('iris_api_key');
  const [secVal, setSecVal] = useState('');
  const [secDesc, setSecDesc] = useState('');

  // 5. GPU Nodes & Per-GPU Default AI Models
  const [gpuId, setGpuId] = useState('');
  const [gpuName, setGpuName] = useState('');
  const [gpuUrl, setGpuUrl] = useState('http://10.20.100.10:11434');
  const [gpuSlots, setGpuSlots] = useState(1);
  const [gpuFallback, setGpuFallback] = useState('');
  const [gpuAutoFailover, setGpuAutoFailover] = useState(false);
  const [selectedModelGPU, setSelectedModelGPU] = useState('a30');

  // 6. Users
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'analyst' | 'admin'>('analyst');

  useEffect(() => {
    const rt = studioQ.data?.pipelineConfigs?.runtime;
    if (rt) {
      setRtForm({
        approvalDeadlineWib: rt.approvalDeadlineWib || '18:00',
        stepPayloadRetentionDays: rt.stepPayloadRetentionDays ?? 30,
        ipIntelUrl: rt.ipIntelUrl || '',
        neuropetraBaseUrl: rt.neuropetraBaseUrl || '',
        gotenbergUrl: rt.gotenbergUrl || '',
        irisBaseUrl: rt.irisBaseUrl || '',
        socIrisBaseUrl: rt.socIrisBaseUrl || '',
      });
    }
    const asocWs = studioQ.data?.workspaceProfiles.find((w) => w.workspace === 'asoc');
    if (asocWs?.sheetConfig) {
      setSheetId(asocWs.sheetConfig.spreadsheetId || '');
      setSheetName(asocWs.sheetConfig.sheetName || 'MTTD');
    }
  }, [studioQ.data]);

  useEffect(() => {
    if (wsCountersQ.data) {
      setCounterCaseID(wsCountersQ.data.lastIrisCaseId || '');
      setCounterTickets(wsCountersQ.data.ticketsByTenant || {});
    }
  }, [wsCountersQ.data, tenantWs]);

  useEffect(() => {
    if (wazuhQ.data?.config) {
      setWzForm({
        ...wazuhQ.data.config,
        password: '',
      });
      setClearWzPassword(false);
    }
  }, [wazuhQ.data]);

  const discoverGPUQ = useQuery({
    queryKey: ['gpu-models', selectedModelGPU],
    queryFn: () => discoverGPUModels(selectedModelGPU),
    enabled: tab === 'gpu' && Boolean(selectedModelGPU),
  });

  const runtimeMut = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      updateStudioPipelineConfig('runtime', {
        ...(studioQ.data?.pipelineConfigs.runtime ?? {}),
        ...patch,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['healthz'] });
      void qc.invalidateQueries({ queryKey: ['v3-meta'] });
      onToast('success', 'Konfigurasi runtime diperbarui');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const saveSheetMut = useMutation({
    mutationFn: async () => {
      for (const wp of studioQ.data?.workspaceProfiles ?? []) {
        await updateStudioWorkspace(wp.workspace, {
          ...wp,
          sheetConfig: { ...(wp.sheetConfig ?? {}), spreadsheetId: sheetId.trim(), sheetName: sheetName.trim() },
        });
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      onToast('success', 'Konfigurasi Google Sheets MTTD tersimpan');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const addTenantMut = useMutation({
    mutationFn: async () => {
      const key = newTenKey.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
      if (!key || !newTenLabel.trim()) throw new Error('Key dan Label tenant wajib diisi');
      const emails = newTenEmails
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const wp = studioQ.data?.workspaceProfiles.find((w) => w.workspace === tenantWs);
      if (!wp) throw new Error(`Profil workspace ${tenantWs.toUpperCase()} tidak ditemukan`);
      const exists = (wp.tenants ?? []).some((t) => t.key === key);
      const nextTenants = exists
        ? (wp.tenants ?? []).map((t) =>
            t.key === key
              ? {
                  ...t,
                  label: newTenLabel.trim(),
                  irisCustomerId: Number(newTenIris) || 1,
                  gdocFolderId: tenantWs === 'asoc' ? newTenGdoc.trim() : t.gdocFolderId,
                  rawFolderId: tenantWs === 'asoc' ? newTenRaw.trim() : t.rawFolderId,
                  emails,
                }
              : t,
          )
        : [
            ...(wp.tenants ?? []),
            {
              key,
              label: newTenLabel.trim(),
              irisCustomerId: Number(newTenIris) || 1,
              gdocFolderId: tenantWs === 'asoc' ? newTenGdoc.trim() : '',
              rawFolderId: tenantWs === 'asoc' ? newTenRaw.trim() : '',
              emails,
            },
          ];
      await updateStudioWorkspace(tenantWs, { ...wp, tenants: nextTenants });
      const curKeys = nextTenants.map((t) => t.key);
      await syncCounters({
        workspace: tenantWs,
        tenants: curKeys,
        ticketsByTenant: exists ? undefined : { [key]: `${key.toUpperCase()}-0000` },
      });
    },
    onSuccess: () => {
      setNewTenKey('');
      setNewTenLabel('');
      setNewTenGdoc('');
      setNewTenRaw('');
      setNewTenEmails('');
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['counters'] });
      onToast('success', `Tenant ditambahkan ke workspace ${tenantWs.toUpperCase()}`);
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const removeTenantMut = useMutation({
    mutationFn: async (key: string) => {
      const wp = studioQ.data?.workspaceProfiles.find((w) => w.workspace === tenantWs);
      if (!wp) return;
      const nextTenants = (wp.tenants ?? []).filter((t) => t.key !== key);
      await updateStudioWorkspace(tenantWs, { ...wp, tenants: nextTenants });
      await syncCounters({ workspace: tenantWs, tenants: nextTenants.map((t) => t.key) });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['counters'] });
      onToast('success', `Tenant dihapus dari workspace ${tenantWs.toUpperCase()}`);
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const syncCounterMut = useMutation({
    mutationFn: () =>
      syncCounters({
        workspace: tenantWs,
        lastIrisCaseId: counterCaseID.trim(),
        ticketsByTenant: counterTickets,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['counters'] });
      onToast('success', `Shared counter ${tenantWs.toUpperCase()} berhasil disinkronkan`);
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const saveWazuhMut = useMutation({
    mutationFn: () =>
      saveWazuhConfig({
        ...wzForm,
        verifyTls: Boolean(wzForm.verifyTls),
        clearPassword: clearWzPassword,
      }),
    onSuccess: () => {
      setWzForm((prev) => ({ ...prev, password: '' }));
      setClearWzPassword(false);
      void qc.invalidateQueries({ queryKey: ['wazuh-config'] });
      onToast('success', 'Konfigurasi Wazuh & Indexer tersimpan');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const testWazuhMut = useMutation({
    mutationFn: () =>
      testWazuh({
        ...wzForm,
        verifyTls: Boolean(wzForm.verifyTls),
        clearPassword: clearWzPassword,
      }),
    onSuccess: (r) => {
      const msg = `Terhubung · ${(r.totalHits ?? 0).toLocaleString('id-ID')} alert (${r.indexPattern || wzForm.indexPattern})`;
      setWzTestResult({ ok: true, text: msg });
      onToast('success', msg);
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : 'Koneksi Wazuh gagal';
      setWzTestResult({ ok: false, text: msg });
      onToast('error', msg);
    },
  });

  const oauthCfgMut = useMutation({
    mutationFn: () => saveGoogleOAuthConfig({ clientId, clientSecret, redirectUri }),
    onSuccess: () => {
      setClientSecret('');
      void oauthQ.refetch();
      onToast('success', 'Konfigurasi Google OAuth2 tersimpan terenkripsi');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const secretMut = useMutation({
    mutationFn: () => putStudioSecret(secKey.trim(), secVal, secDesc.trim()),
    onSuccess: () => {
      setSecVal('');
      void secretsQ.refetch();
      void qc.invalidateQueries({ queryKey: ['health-matrix'] });
      onToast('success', `Secret "${secKey}" dienkripsi AES-256-GCM`);
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const gpuMut = useMutation({
    mutationFn: () =>
      upsertStudioGPU({
        id: gpuId.trim(),
        name: gpuName.trim(),
        baseUrl: gpuUrl.trim(),
        concurrencyLimit: gpuSlots,
        isActive: true,
        isDefault: gpuId.trim().toLowerCase() === 'a30',
        autoFailover: gpuAutoFailover,
        fallbackGpuId: gpuFallback.trim() || undefined,
      }),
    onSuccess: () => {
      setGpuId('');
      setGpuName('');
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['gpus'] });
      onToast('success', 'GPU host disimpan');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const delGpuMut = useMutation({
    mutationFn: deleteStudioGPU,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['gpus'] });
      onToast('success', 'GPU host dihapus');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const setGpuDefaultPresetMut = useMutation({
    mutationFn: (preset: AiPresetItem) => upsertStudioPreset({ ...preset, isDefault: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['presets'] });
      onToast('success', `Default model GPU ${selectedModelGPU.toUpperCase()} diperbarui`);
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const saveQuickGpuModelMut = useMutation({
    mutationFn: ({ preset, stageKey, model }: { preset: AiPresetItem; stageKey: 'stage1' | 'stage2' | 'stage3'; model: string }) =>
      upsertStudioPreset({
        ...preset,
        isDefault: true,
        stages: {
          ...preset.stages,
          [stageKey]: {
            ...preset.stages[stageKey],
            model,
          },
        },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['presets'] });
      onToast('success', `Model default GPU ${selectedModelGPU.toUpperCase()} disimpan`);
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const createUserMut = useMutation({
    mutationFn: () => createUser({ username: username.trim(), displayName: displayName.trim(), password, role }),
    onSuccess: () => {
      setUsername('');
      setDisplayName('');
      setPassword('');
      void qc.invalidateQueries({ queryKey: ['users'] });
      onToast('success', 'User baru berhasil dibuat');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const updateUserMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { isActive?: boolean; role?: string } }) => updateUser(id, patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      onToast('success', 'Akun user diperbarui');
    },
  });

  const delUserMut = useMutation({
    mutationFn: deleteUser,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      onToast('info', 'User dihapus');
    },
    onError: (err) => onToast('error', (err as Error).message),
  });

  const configuredKeys = new Set((secretsQ.data?.items ?? []).map((s) => s.key));
  const fillSecretTemplate = (
    key:
      | 'iris_api_key'
      | 'soc_iris_api_key'
      | 'smtp_config'
      | 'soc_smtp_config'
      | 'telegram_config'
      | 'abuseipdb_api_key'
      | 'virustotal_api_key',
  ) => {
    setSecKey(key);
    switch (key) {
      case 'iris_api_key':
        setSecVal('');
        setSecDesc('DFIR-IRIS ASOC API Key (Bearer Token)');
        break;
      case 'soc_iris_api_key':
        setSecVal('');
        setSecDesc('DFIR-IRIS SOC API Key (Bearer Token)');
        break;
      case 'smtp_config':
        setSecVal(
          JSON.stringify(
            {
              host: 'smtp.gmail.com',
              port: 587,
              username: 'asoc@example.com',
              password: '',
              fromAddress: 'asoc@example.com',
              fromName: 'ASOC Diptera',
              useTls: false,
              recipientsByTenant: { petra: ['client-petra@example.com'], sgu: ['client-sgu@example.com'] },
            },
            null,
            2,
          ),
        );
        setSecDesc('Konfigurasi SMTP Email Klien ASOC');
        break;
      case 'soc_smtp_config':
        setSecVal(
          JSON.stringify(
            {
              host: 'smtp.gmail.com',
              port: 587,
              username: 'soc@example.com',
              password: '',
              fromAddress: 'soc@example.com',
              fromName: 'SOC Diptera',
              useTls: false,
              recipientsByTenant: {},
            },
            null,
            2,
          ),
        );
        setSecDesc('Konfigurasi SMTP Email Klien SOC');
        break;
      case 'telegram_config':
        setSecVal(JSON.stringify({ botToken: '', chatId: '' }, null, 2));
        setSecDesc('Telegram Bot Token & Chat ID Notifikasi');
        break;
      case 'abuseipdb_api_key':
        setSecVal('');
        setSecDesc('AbuseIPDB API Key (opsional untuk live lookup sidecar)');
        break;
      case 'virustotal_api_key':
        setSecVal('');
        setSecDesc('VirusTotal API v3 Key (fallback reputasi IP & lookup file hash bersama AbuseIPDB)');
        break;
    }
  };

  const activeTenants = studioQ.data?.workspaceProfiles.find((w) => w.workspace === tenantWs)?.tenants ?? [];
  const gpuPresetsForSelected = (studioQ.data?.aiPresets ?? []).filter((p) => p.gpuHostId === selectedModelGPU);
  const activeDefaultForSelected = gpuPresetsForSelected.find((p) => p.isDefault) ?? gpuPresetsForSelected[0];

  const NAV_TABS: Array<{ key: SettingsTab; label: string; sub: string; icon: typeof Sliders }> = [
    { key: 'runtime', label: 'Workspace & Runtime', sub: 'Sandbox, URL service & Sheets', icon: Sliders },
    { key: 'tenants', label: 'Tenant & Counter', sub: 'Tambah/hapus tenant & tiket', icon: Building2 },
    { key: 'wazuh', label: 'Wazuh & Indexer', sub: 'OpenSearch auth & pola indeks', icon: Activity },
    { key: 'vault', label: 'Integrasi & Vault', sub: 'Google OAuth2 & AES-256-GCM', icon: Shield },
    { key: 'gpu', label: 'GPU & Model AI', sub: 'Node Ollama & default per GPU', icon: Cpu },
    { key: 'users', label: 'Manajemen User', sub: 'Akun analis, PP & hak akses', icon: Users },
  ];

  return (
    <div className="space-y-4">
      <h1 className="text-[25px] font-bold tracking-tight text-[var(--text)] font-display">Pengaturan</h1>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <aside className="lg:col-span-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2 space-y-1 shadow-[var(--shadow)]">
          {NAV_TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`w-full text-left px-3 py-2.5 rounded-lg border flex items-start gap-2.5 transition-colors ${
                  active
                    ? 'bg-[var(--ws-accent-soft)] border-[var(--ws-accent-line)] text-[var(--ws-accent-text)]'
                    : 'bg-transparent border-transparent hover:bg-[var(--surface-hover)] text-[var(--text)]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-xs font-bold">{t.label}</div>
                  <div className="text-xs text-[var(--muted)] mt-0.5">{t.sub}</div>
                </div>
              </button>
            );
          })}
        </aside>

        <div className="lg:col-span-9 space-y-4">
          {/* TAB 1: WORKSPACE & RUNTIME */}
          {tab === 'runtime' && (
            <>
              <SectionCard
                title="Runtime Global"
                action={
                  <button
                    type="button"
                    disabled={runtimeMut.isPending}
                    onClick={() => runtimeMut.mutate({ sandboxMode: !sandboxMode })}
                    className={`h-[36px] px-3.5 rounded-lg border text-xs font-semibold ${
                      sandboxMode
                        ? 'border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]'
                        : 'border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)]'
                    }`}
                  >
                    {sandboxMode ? 'Beralih ke LIVE Production' : 'Aktifkan Sandbox Global'}
                  </button>
                }
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Deadline Approval (WIB)</span>
                    <input
                      type="text"
                      value={rtForm.approvalDeadlineWib}
                      onChange={(e) => setRtForm((p) => ({ ...p, approvalDeadlineWib: e.target.value }))}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Retensi Step Payload (Hari)</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={rtForm.stepPayloadRetentionDays}
                      onChange={(e) => setRtForm((p) => ({ ...p, stepPayloadRetentionDays: Number(e.target.value) || 30 }))}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">DFIR-IRIS ASOC Base URL</span>
                    <input
                      type="text"
                      value={rtForm.irisBaseUrl}
                      onChange={(e) => setRtForm((p) => ({ ...p, irisBaseUrl: e.target.value }))}
                      placeholder="https://10.20.100.66"
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">DFIR-IRIS SOC Base URL</span>
                    <input
                      type="text"
                      value={rtForm.socIrisBaseUrl}
                      onChange={(e) => setRtForm((p) => ({ ...p, socIrisBaseUrl: e.target.value }))}
                      placeholder="https://10.20.100.133"
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">IP-Intel Sidecar URL</span>
                    <input
                      type="text"
                      value={rtForm.ipIntelUrl}
                      onChange={(e) => setRtForm((p) => ({ ...p, ipIntelUrl: e.target.value }))}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Neuropetra Web URL</span>
                    <input
                      type="text"
                      value={rtForm.neuropetraBaseUrl}
                      onChange={(e) => setRtForm((p) => ({ ...p, neuropetraBaseUrl: e.target.value }))}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Gotenberg PDF URL</span>
                    <input
                      type="text"
                      value={rtForm.gotenbergUrl}
                      onChange={(e) => setRtForm((p) => ({ ...p, gotenbergUrl: e.target.value }))}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <div className="sm:col-span-2 pt-1">
                    <button
                      type="button"
                      disabled={runtimeMut.isPending}
                      onClick={() => runtimeMut.mutate(rtForm)}
                      className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Simpan Runtime
                    </button>
                  </div>
                </div>
              </SectionCard>

              <SectionCard title="Google Sheets MTTD">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs items-end">
                  <label className="sm:col-span-2 space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Spreadsheet ID</span>
                    <input
                      type="text"
                      value={sheetId}
                      onChange={(e) => setSheetId(e.target.value)}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Nama Sheet</span>
                    <input
                      type="text"
                      value={sheetName}
                      onChange={(e) => setSheetName(e.target.value)}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <div>
                    <button
                      type="button"
                      disabled={saveSheetMut.isPending}
                      onClick={() => saveSheetMut.mutate()}
                      className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Simpan Konfigurasi Sheet
                    </button>
                  </div>
                </div>
              </SectionCard>
            </>
          )}

          {/* TAB 2: TENANT & COUNTER */}
          {tab === 'tenants' && (
            <>
              <SectionCard
                title={`Daftar Tenant & Routing ${tenantWs.toUpperCase()}`}
                action={
                  <div className="inline-flex rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-0.5 text-xs">
                    {(['asoc', 'soc'] as const).map((ws) => (
                      <button
                        key={ws}
                        type="button"
                        onClick={() => setTenantWs(ws)}
                        className={`px-3 py-1 rounded-md font-semibold uppercase ${
                          tenantWs === ws
                            ? 'bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)]'
                            : 'text-[var(--muted)] hover:text-[var(--text)]'
                        }`}
                      >
                        {ws}
                      </button>
                    ))}
                  </div>
                }
              >
                <div className="space-y-4">
                  {tenantWs === 'soc' && (
                    <div className="px-3 py-2 rounded-lg border border-[var(--ws-accent-line)] bg-[var(--ws-accent-soft)] text-xs text-[var(--ws-accent-text)]">
                      Workspace SOC terhubung ke DFIR-IRIS SOC &amp; Email SMTP SOC (tidak mengirim ke Google Docs / Drive / Google Sheets).
                    </div>
                  )}

                  <div className="overflow-x-auto border border-[var(--line)] rounded-xl">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-left text-[var(--muted)]">
                          <th className="py-2.5 px-3">Key</th>
                          <th className="py-2.5 px-3">Label</th>
                          <th className="py-2.5 px-3">IRIS Customer</th>
                          <th className="py-2.5 px-3">Email Penerima</th>
                          {tenantWs === 'asoc' && <th className="py-2.5 px-3">Folder GDoc / Raw</th>}
                          <th className="py-2.5 px-3 text-right">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--line)]">
                        {activeTenants.length === 0 ? (
                          <tr>
                            <td
                              colSpan={tenantWs === 'asoc' ? 6 : 5}
                              className="py-5 px-3 text-center text-[var(--muted)]"
                            >
                              Belum ada tenant di workspace {tenantWs.toUpperCase()}. Tambahkan lewat form di bawah.
                            </td>
                          </tr>
                        ) : (
                          activeTenants.map((t) => (
                            <tr key={t.key} className="hover:bg-[var(--surface-hover)]">
                              <td className="py-2.5 px-3 font-mono-tabular font-bold">{t.key}</td>
                              <td className="py-2.5 px-3 font-semibold">{t.label}</td>
                              <td className="py-2.5 px-3 font-mono-tabular">#{t.irisCustomerId}</td>
                              <td className="py-2.5 px-3 font-mono-tabular text-[var(--muted)] max-w-xs truncate">
                                {(t.emails ?? []).length > 0 ? (t.emails ?? []).join(', ') : '(dari IRIS Customer / SMTP Vault)'}
                              </td>
                              {tenantWs === 'asoc' && (
                                <td className="py-2.5 px-3 font-mono-tabular text-[var(--muted)] max-w-xs truncate">
                                  {t.gdocFolderId || '-'} / {t.rawFolderId || '-'}
                                </td>
                              )}
                              <td className="py-2.5 px-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (window.confirm(`Hapus tenant ${t.label} dari ${tenantWs.toUpperCase()}?`)) {
                                      removeTenantMut.mutate(t.key);
                                    }
                                  }}
                                  className="p-1.5 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)]"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 space-y-3 text-xs">
                    <div className="font-bold text-[var(--text)]">
                      Tambah / Perbarui Tenant {tenantWs.toUpperCase()}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      <input
                        type="text"
                        value={newTenKey}
                        onChange={(e) => setNewTenKey(e.target.value)}
                        placeholder="Key (mis. unhan)"
                        className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                      <input
                        type="text"
                        value={newTenLabel}
                        onChange={(e) => setNewTenLabel(e.target.value)}
                        placeholder="Label (mis. UNHAN)"
                        className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)]"
                      />
                      <input
                        type="number"
                        value={newTenIris}
                        onChange={(e) => setNewTenIris(Number(e.target.value) || 1)}
                        placeholder={`IRIS ${tenantWs.toUpperCase()} Customer ID`}
                        className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                      <input
                        type="text"
                        value={newTenEmails}
                        onChange={(e) => setNewTenEmails(e.target.value)}
                        placeholder="Email penerima (pisah koma, opsional)"
                        className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                      {tenantWs === 'asoc' && (
                        <>
                          <input
                            type="text"
                            value={newTenGdoc}
                            onChange={(e) => setNewTenGdoc(e.target.value)}
                            placeholder="Google Drive Folder GDoc ID"
                            className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                          />
                          <input
                            type="text"
                            value={newTenRaw}
                            onChange={(e) => setNewTenRaw(e.target.value)}
                            placeholder="Google Drive Folder Raw Log ID"
                            className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                          />
                        </>
                      )}
                      <button
                        type="button"
                        disabled={addTenantMut.isPending}
                        onClick={() => addTenantMut.mutate()}
                        className="h-[38px] inline-flex items-center justify-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Simpan Tenant {tenantWs.toUpperCase()}
                      </button>
                    </div>
                  </div>
                </div>
              </SectionCard>

              <SectionCard title={`Shared Counter ${tenantWs.toUpperCase()} (Baseline Nomor Tiket & IRIS)`}>
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <label className="space-y-1">
                      <span className="font-semibold text-[var(--text-2)]">Last IRIS {tenantWs.toUpperCase()} Case ID</span>
                      <input
                        type="text"
                        value={counterCaseID}
                        onChange={(e) => setCounterCaseID(e.target.value)}
                        className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                      />
                    </label>
                    {activeTenants.map((t) => (
                      <label key={t.key} className="space-y-1">
                        <span className="font-semibold text-[var(--text-2)]">{t.label}</span>
                        <input
                          type="text"
                          value={counterTickets[t.key] || ''}
                          onChange={(e) => setCounterTickets((prev) => ({ ...prev, [t.key]: e.target.value }))}
                          className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                        />
                      </label>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={syncCounterMut.isPending}
                    onClick={() => syncCounterMut.mutate()}
                    className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Simpan Counter {tenantWs.toUpperCase()}
                  </button>
                </div>
              </SectionCard>
            </>
          )}

          {/* TAB 3: WAZUH & INDEXER */}
          {tab === 'wazuh' && (
            <SectionCard
              title="Koneksi & Indexer Wazuh (OpenSearch)"
              action={
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={testWazuhMut.isPending}
                    onClick={() => testWazuhMut.mutate()}
                    className="h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-semibold"
                  >
                    <PlugZap className="w-3.5 h-3.5" />
                    Test Koneksi
                  </button>
                  <button
                    type="button"
                    disabled={saveWazuhMut.isPending}
                    onClick={() => saveWazuhMut.mutate()}
                    className="h-[36px] inline-flex items-center gap-1.5 px-3.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Simpan Wazuh
                  </button>
                </div>
              }
            >
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Wazuh Indexer URL</span>
                    <input
                      type="text"
                      value={wzForm.indexerUrl}
                      onChange={(e) => {
                        setWzForm((p) => ({ ...p, indexerUrl: e.target.value }));
                        setWzTestResult(null);
                      }}
                      placeholder="https://10.20.100.xx:9200"
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Index Pattern Global</span>
                    <input
                      type="text"
                      value={wzForm.indexPattern}
                      onChange={(e) => {
                        setWzForm((p) => ({ ...p, indexPattern: e.target.value }));
                        setWzTestResult(null);
                      }}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-[var(--text-2)]">Username OpenSearch</span>
                    <input
                      type="text"
                      value={wzForm.username}
                      onChange={(e) => {
                        setWzForm((p) => ({ ...p, username: e.target.value }));
                        setWzTestResult(null);
                      }}
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                  </label>
                  <div className="space-y-1.5">
                    <label className="block space-y-1">
                      <span className="font-semibold text-[var(--text-2)]">
                        Password OpenSearch {wzForm.hasPassword ? '(Tersimpan Terenkripsi)' : ''}
                      </span>
                      <input
                        type="password"
                        value={wzForm.password || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setWzForm((p) => ({ ...p, password: val }));
                          if (val) setClearWzPassword(false);
                          setWzTestResult(null);
                        }}
                        placeholder={wzForm.hasPassword ? 'Kosongkan bila tidak diganti' : 'Password OpenSearch'}
                        className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                      />
                    </label>
                    {wzForm.hasPassword && !wzForm.password && (
                      <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--muted)]">
                        <input
                          type="checkbox"
                          checked={clearWzPassword}
                          onChange={(e) => {
                            setClearWzPassword(e.target.checked);
                            setWzTestResult(null);
                          }}
                        />
                        <span>Hapus password tersimpan</span>
                      </label>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={wzForm.verifyTls}
                        onChange={(e) => {
                          setWzForm((p) => ({ ...p, verifyTls: e.target.checked }));
                          setWzTestResult(null);
                        }}
                      />
                      <span>Verifikasi Sertifikat TLS (HTTPS Strict)</span>
                    </label>
                    <p className="text-xs text-[var(--muted)] mt-0.5 pl-5">
                      Biarkan nonaktif jika mengakses OpenSearch via load balancer / IP internal yang memakai sertifikat node.
                    </p>
                  </div>

                  {wzTestResult && (
                    <span
                      className={`px-3 py-1.5 rounded-lg border font-mono-tabular text-xs font-semibold ${
                        wzTestResult.ok
                          ? 'bg-[var(--green-bg)] text-[var(--green)] border-[var(--green-line)]'
                          : 'bg-[var(--rose-bg)] text-[var(--rose)] border-[var(--rose-line)]'
                      }`}
                    >
                      {wzTestResult.text}
                    </span>
                  )}
                </div>

                <div className="pt-2 border-t border-[var(--line)] space-y-2.5">
                  <div className="font-bold text-[var(--text-2)]">Pola Indeks per Tenant</div>
                  <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)]">
                    {wzForm.tenantIndexers.map((ti) => (
                      <div key={ti.id} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-[var(--text)] mr-2">{ti.name}</span>
                          <span className="font-mono-tabular text-[var(--muted)]">{ti.pattern}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setWzForm((p) => ({
                              ...p,
                              tenantIndexers: p.tenantIndexers.filter((x) => x.id !== ti.id),
                            }))
                          }
                          className="p-1.5 rounded border border-[var(--rose-line)] text-[var(--rose)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <input
                      type="text"
                      value={newWzId}
                      onChange={(e) => setNewWzId(e.target.value)}
                      placeholder="Tenant ID"
                      className="h-[36px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                    <input
                      type="text"
                      value={newWzName}
                      onChange={(e) => setNewWzName(e.target.value)}
                      placeholder="Nama Tenant"
                      className="h-[36px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                    />
                    <input
                      type="text"
                      value={newWzPattern}
                      onChange={(e) => setNewWzPattern(e.target.value)}
                      placeholder="wazuh-alerts-*4.x-tenant-*"
                      className="h-[36px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newWzId.trim() || !newWzName.trim() || !newWzPattern.trim()) return;
                        setWzForm((p) => ({
                          ...p,
                          tenantIndexers: [
                            ...p.tenantIndexers,
                            { id: newWzId.trim().toLowerCase(), name: newWzName.trim(), pattern: newWzPattern.trim() },
                          ],
                        }));
                        setNewWzId('');
                        setNewWzName('');
                      }}
                      className="h-[36px] inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-semibold"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Tambah Indeks
                    </button>
                  </div>
                </div>
              </div>
            </SectionCard>
          )}

          {/* TAB 4: INTEGRASI & VAULT (SCREENSHOT 3 PARITY) */}
          {tab === 'vault' && (
            <div className="space-y-4">
              <SectionCard
                title="Integrasi Google Workspace (OAuth2)"
                subtitle="Otorisasi Google Drive (GDoc + Raw Alert) dan Google Sheets (MTTD)"
                action={
                  <StatusPill
                    status={oauthQ.data?.connected ? 'ok' : oauthQ.data?.configured ? 'degraded' : 'unconfigured'}
                    label={oauthQ.data?.connected ? `Terhubung: ${oauthQ.data.accountEmail || 'OK'}` : 'Belum Terhubung'}
                  />
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <input
                    type="text"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder="Google OAuth Client ID"
                    className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                  />
                  <input
                    type="password"
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                    placeholder="Client Secret (disimpan terenkripsi)"
                    className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                  />
                  <input
                    type="text"
                    value={redirectUri}
                    onChange={(e) => setRedirectUri(e.target.value)}
                    placeholder="Redirect URI"
                    className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                  />
                  <div className="md:col-span-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!clientId || !clientSecret || oauthCfgMut.isPending}
                      onClick={() => oauthCfgMut.mutate()}
                      className="h-[38px] inline-flex items-center gap-1.5 px-3.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Simpan Client OAuth2
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const r = await getGoogleOAuthAuthURL();
                          window.open(r.url, '_blank', 'noopener,noreferrer');
                        } catch (err) {
                          onToast('error', err instanceof Error ? err.message : 'Gagal membuat auth URL');
                        }
                      }}
                      className="h-[38px] inline-flex items-center gap-1.5 px-3.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] font-semibold"
                    >
                      <Cloud className="w-3.5 h-3.5" />
                      Hubungkan Akun Google
                    </button>
                    {oauthQ.data?.connected && (
                      <button
                        type="button"
                        onClick={async () => {
                          await disconnectGoogleOAuth();
                          void oauthQ.refetch();
                          onToast('info', 'Koneksi Google diputus');
                        }}
                        className="h-[38px] inline-flex items-center gap-1.5 px-3.5 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] font-semibold"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                        Putus Koneksi
                      </button>
                    )}
                  </div>
                </div>
              </SectionCard>

              <SectionCard
                title="Encrypted Secrets (AES-256-GCM)"
                subtitle="Nilai secret tidak pernah dikirim kembali ke browser"
              >
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2">
                    <div className="font-semibold text-[var(--text-2)]">Checklist Kesiapan Run Aktual (klik untuk isi template):</div>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          ['iris_api_key', 'IRIS ASOC Key'],
                          ['soc_iris_api_key', 'IRIS SOC Key'],
                          ['smtp_config', 'SMTP Email ASOC'],
                          ['soc_smtp_config', 'SMTP Email SOC'],
                          ['telegram_config', 'Telegram JSON'],
                          ['abuseipdb_api_key', 'AbuseIPDB (Opsional)'],
                          ['virustotal_api_key', 'VirusTotal API Key'],
                        ] as const
                      ).map(([k, lbl]) => {
                        const ok = configuredKeys.has(k);
                        return (
                          <button
                            key={k}
                            type="button"
                            onClick={() => fillSecretTemplate(k)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium ${
                              ok
                                ? 'border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]'
                                : 'border-[var(--line-strong)] bg-[var(--surface)] text-[var(--text-2)] hover:bg-[var(--surface-hover)]'
                            }`}
                          >
                            <span className={`w-2 h-2 rounded-full ${ok ? 'bg-[var(--green)]' : 'bg-[var(--amber)]'}`} />
                            {lbl}: {ok ? 'Siap' : 'Belum Diisi'}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {(secretsQ.data?.items ?? []).length > 0 && (
                    <div className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] max-h-44 overflow-y-auto">
                      {secretsQ.data!.items.map((s) => (
                        <div key={s.key} className="p-2.5 flex items-center justify-between gap-2">
                          <div>
                            <div className="font-mono-tabular font-semibold flex items-center gap-1.5">
                              <KeyRound className="w-3.5 h-3.5 text-[var(--ws-accent-text)]" />
                              {s.key}
                            </div>
                            <div className="text-xs text-[var(--muted)]">{s.description || 'Terenkripsi'}</div>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteStudioSecret(s.key);
                              void secretsQ.refetch();
                              void qc.invalidateQueries({ queryKey: ['health-matrix'] });
                              onToast('info', `Secret "${s.key}" dihapus`);
                            }}
                            className="p-1.5 rounded border border-[var(--rose-line)] text-[var(--rose)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-2">
                    <input
                      type="text"
                      value={secKey}
                      onChange={(e) => setSecKey(e.target.value)}
                      placeholder="Key (iris_api_key, soc_iris_api_key, smtp_config, soc_smtp_config, telegram_config)"
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                    />
                    {secKey.trim() === 'smtp_config' ||
                    secKey.trim() === 'soc_smtp_config' ||
                    secKey.trim() === 'telegram_config' ||
                    secVal.trim().startsWith('{') ? (
                      <textarea
                        rows={5}
                        value={secVal}
                        onChange={(e) => setSecVal(e.target.value)}
                        placeholder='{"host":"smtp.gmail.com",...}'
                        className="w-full p-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular text-xs"
                      />
                    ) : (
                      <input
                        type="password"
                        value={secVal}
                        onChange={(e) => setSecVal(e.target.value)}
                        placeholder="Plaintext / secret token..."
                        className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                      />
                    )}
                    <input
                      type="text"
                      value={secDesc}
                      onChange={(e) => setSecDesc(e.target.value)}
                      placeholder="Deskripsi"
                      className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!secKey.trim() || !secVal || secretMut.isPending}
                    onClick={() => secretMut.mutate()}
                    className="h-[38px] inline-flex items-center gap-1.5 px-4 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Enkripsi &amp; Simpan Secret
                  </button>
                </div>
              </SectionCard>
            </div>
          )}

          {/* TAB 5: GPU & MODEL AI (QA #3: PER-GPU DEFAULT MODEL + ADD/DELETE GPU) */}
          {tab === 'gpu' && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <SectionCard title="Registri Node GPU Ollama">
                <div className="space-y-3 text-xs">
                  <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)]">
                    {(studioQ.data?.gpuHosts ?? []).map((g) => (
                      <div key={g.id} className="p-3 flex items-center justify-between gap-2">
                        <div>
                          <div className="font-bold flex items-center gap-1.5">
                            <Cpu className="w-3.5 h-3.5 text-[var(--ws-accent-text)]" />
                            {g.name} ({g.id.toUpperCase()})
                          </div>
                          <div className="font-mono-tabular text-[var(--muted)] mt-0.5">
                            {g.baseUrl} · Slot: {g.concurrencyLimit}
                            {g.fallbackGpuId ? ` · Fallback: ${g.fallbackGpuId.toUpperCase()}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(`Hapus GPU ${g.name}?`)) delGpuMut.mutate(g.id);
                          }}
                          className="p-1.5 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] hover:bg-[var(--rose-bg)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-3 space-y-2.5">
                    <div className="font-bold text-[var(--text)]">Tambah / Perbarui Node GPU</div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={gpuId}
                        onChange={(e) => setGpuId(e.target.value)}
                        placeholder="ID (misal: h100)"
                        className="h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                      <input
                        type="text"
                        value={gpuName}
                        onChange={(e) => setGpuName(e.target.value)}
                        placeholder="Nama Node"
                        className="h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)]"
                      />
                      <input
                        type="text"
                        value={gpuUrl}
                        onChange={(e) => setGpuUrl(e.target.value)}
                        placeholder="http://host:11434"
                        className="h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular col-span-2"
                      />
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={gpuSlots}
                        onChange={(e) => setGpuSlots(Number(e.target.value) || 1)}
                        className="h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                      <input
                        type="text"
                        value={gpuFallback}
                        onChange={(e) => setGpuFallback(e.target.value)}
                        placeholder="Fallback GPU (opsional)"
                        className="h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] font-mono-tabular"
                      />
                    </div>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={gpuAutoFailover}
                        onChange={(e) => setGpuAutoFailover(e.target.checked)}
                      />
                      <span>Auto-Failover ke GPU cadangan bila Ollama tidak merespons</span>
                    </label>
                    <div>
                      <button
                        type="button"
                        disabled={!gpuId || !gpuName || gpuMut.isPending}
                        onClick={() => gpuMut.mutate()}
                        className="h-[36px] inline-flex items-center gap-1.5 px-3.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold disabled:opacity-50"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Tambah / Perbarui GPU
                      </button>
                    </div>
                  </div>
                </div>
              </SectionCard>

              <SectionCard
                title="Default Model & Discovery per GPU"
                subtitle="Atur preset & model default terpisah untuk A30, GTX, atau GPU baru"
              >
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex p-0.5 rounded-lg bg-[var(--control)] border border-[var(--line)]">
                      {(studioQ.data?.gpuHosts ?? []).map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => setSelectedModelGPU(g.id)}
                          className={`px-3 py-1.5 rounded-md font-semibold ${
                            selectedModelGPU === g.id
                              ? 'bg-[var(--surface)] text-[var(--ws-accent-text)] shadow-xs'
                              : 'text-[var(--muted)]'
                          }`}
                        >
                          {g.id.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => void discoverGPUModels(selectedModelGPU).then(() => discoverGPUQ.refetch())}
                      className="text-xs font-semibold text-[var(--ws-accent-text)] hover:underline"
                    >
                      Scan Model Ollama
                    </button>
                  </div>

                  <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 font-mono-tabular flex items-center justify-between">
                    <span>
                      {discoverGPUQ.data?.reachable
                        ? `${discoverGPUQ.data.models.length} model tersedia di Ollama`
                        : 'Mengambil daftar model Ollama...'}
                    </span>
                    <span className="text-[var(--muted)]">VRAM aktif: {discoverGPUQ.data?.loadedVram.length ?? 0}</span>
                  </div>

                  <div className="space-y-2">
                    <div className="font-semibold text-[var(--text-2)]">Pilih Preset Default untuk {selectedModelGPU.toUpperCase()}:</div>
                    {gpuPresetsForSelected.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setGpuDefaultPresetMut.mutate(p)}
                        className={`w-full text-left p-2.5 rounded-xl border transition-colors ${
                          p.isDefault
                            ? 'bg-[var(--green-bg)] border-[var(--green-line)] text-[var(--green)]'
                            : 'bg-[var(--surface-2)] border-[var(--line)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        <div className="font-bold flex items-center justify-between">
                          <span>{p.name}</span>
                          <span className="font-mono-tabular">{p.isDefault ? 'DEFAULT AKTIF' : 'Klik jadikan default'}</span>
                        </div>
                        <div className="text-[var(--muted)] mt-0.5">{p.description}</div>
                      </button>
                    ))}
                  </div>

                  {activeDefaultForSelected && (
                    <div className="pt-2 border-t border-[var(--line)] space-y-2">
                      <div className="font-bold text-[var(--text)]">
                        Model Cepat pada Default ({activeDefaultForSelected.name})
                      </div>
                      {(['stage1', 'stage2', 'stage3'] as const).map((sk, idx) => {
                        const st = activeDefaultForSelected.stages[sk];
                        if (!st) return null;
                        const opts = Array.from(new Set([st.model, ...(discoverGPUQ.data?.models ?? [])]));
                        return (
                          <div key={sk} className="grid grid-cols-12 gap-2 items-center">
                            <span className="col-span-3 font-semibold text-[var(--text-2)]">Stage {idx + 1}</span>
                            <select
                              value={st.model}
                              onChange={(e) =>
                                saveQuickGpuModelMut.mutate({
                                  preset: activeDefaultForSelected,
                                  stageKey: sk,
                                  model: e.target.value,
                                })
                              }
                              className="col-span-9 h-[36px] px-2.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                            >
                              {opts.map((m) => (
                                <option key={m} value={m}>
                                  {m}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </SectionCard>
            </div>
          )}

          {/* TAB 6: MANAJEMEN USER */}
          {tab === 'users' && (
            <SectionCard title="Manajemen User" subtitle="Tambah analis atau admin baru, ubah role, atau nonaktifkan akun">
              <div className="space-y-4 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Username"
                    className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-mono-tabular"
                  />
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Nama Tampilan"
                    className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                  />
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password awal"
                    className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)]"
                  />
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as 'analyst' | 'admin')}
                    className="h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] font-semibold"
                  >
                    <option value="analyst">Analyst</option>
                    <option value="admin">Admin</option>
                  </select>
                  <button
                    type="button"
                    disabled={!username.trim() || password.length < 6 || createUserMut.isPending}
                    onClick={() => createUserMut.mutate()}
                    className="h-[38px] inline-flex items-center justify-center gap-1.5 px-3 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold disabled:opacity-50"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Tambah User
                  </button>
                </div>

                <div className="overflow-x-auto border border-[var(--line)] rounded-xl">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-left text-[var(--muted)]">
                        <th className="py-3 px-4">Pengguna</th>
                        <th className="py-3 px-3">Username</th>
                        <th className="py-3 px-3">Role</th>
                        <th className="py-3 px-3">Status</th>
                        <th className="py-3 px-4 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--line)]">
                      {(usersQ.data?.items ?? []).map((u) => (
                        <tr key={u.id} className="hover:bg-[var(--surface-hover)]">
                          <td className="py-2.5 px-4">
                            <div className="flex items-center gap-2.5">
                              <UserAvatar displayName={u.displayName} avatarUrl={avatarUrlForUser(u)} size="sm" />
                              <span className="font-semibold text-[var(--text)]">{u.displayName}</span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-mono-tabular text-[var(--text-2)]">{u.username}</td>
                          <td className="py-2.5 px-3">
                            {u.id === currentUserId ? (
                              <span className="font-mono-tabular uppercase font-semibold">{u.role}</span>
                            ) : (
                              <select
                                value={u.role}
                                onChange={(e) => updateUserMut.mutate({ id: u.id, patch: { role: e.target.value } })}
                                className="px-2 py-1 rounded border border-[var(--line)] bg-[var(--surface-2)] font-mono-tabular uppercase"
                              >
                                <option value="analyst">ANALYST</option>
                                <option value="admin">ADMIN</option>
                              </select>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            <StatusPill status={u.isActive ? 'ok' : 'rejected'} label={u.isActive ? 'Aktif' : 'Nonaktif'} />
                          </td>
                          <td className="py-2.5 px-4 text-right space-x-1.5">
                            {u.id !== currentUserId && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => updateUserMut.mutate({ id: u.id, patch: { isActive: !u.isActive } })}
                                  className="px-2.5 py-1 rounded-lg border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] font-semibold"
                                >
                                  {u.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (window.confirm(`Hapus akun ${u.username}?`)) delUserMut.mutate(u.id);
                                  }}
                                  className="p-1.5 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] inline-flex items-center"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </SectionCard>
          )}
        </div>
      </div>
    </div>
  );
}
