import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cloud, Cpu, KeyRound, Lock, Plus, Save, Trash2, Unlink, UserCheck } from 'lucide-react';
import { useState, type ChangeEvent } from 'react';
import {
  changePassword,
  deleteAvatar,
  deleteStudioGPU,
  deleteStudioSecret,
  disconnectGoogleOAuth,
  getGoogleOAuthAuthURL,
  getGoogleOAuthStatus,
  getStudioOverview,
  listStudioSecrets,
  putStudioSecret,
  saveGoogleOAuthConfig,
  updateStudioPipelineConfig,
  uploadAvatar,
  upsertStudioGPU,
  type AuthUser,
} from '../lib/api';
import { SectionCard, StatusPill } from '../components/ui/Primitives';

export function SettingsView({
  user,
  sandboxMode,
  onUserRefreshed,
  onToast,
}: {
  user: AuthUser;
  sandboxMode: boolean;
  onUserRefreshed: () => void;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const isAdmin = user.role === 'admin';

  // Password
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');

  // GPU form
  const [gpuId, setGpuId] = useState('');
  const [gpuName, setGpuName] = useState('');
  const [gpuUrl, setGpuUrl] = useState('http://10.20.100.10:11434');
  const [gpuSlots, setGpuSlots] = useState(1);

  // Google OAuth2
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState(`${window.location.origin}/api/integrations/google/callback`);

  // Secrets
  const [secKey, setSecKey] = useState('iris_api_key');
  const [secVal, setSecVal] = useState('');
  const [secDesc, setSecDesc] = useState('');

  const oauthQ = useQuery({ queryKey: ['google-oauth-status'], queryFn: getGoogleOAuthStatus });
  const studioQ = useQuery({ queryKey: ['studio-overview'], queryFn: getStudioOverview, enabled: isAdmin });
  const secretsQ = useQuery({ queryKey: ['studio-secrets'], queryFn: listStudioSecrets, enabled: isAdmin });

  const passMut = useMutation({
    mutationFn: () => changePassword(curPass, newPass),
    onSuccess: () => {
      setCurPass('');
      setNewPass('');
      onToast('success', 'Password berhasil diubah');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal mengubah password'),
  });

  const handleAvatarFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await uploadAvatar(String(reader.result));
        onUserRefreshed();
        onToast('success', 'Avatar diperbarui');
      } catch (err) {
        onToast('error', err instanceof Error ? err.message : 'Upload avatar gagal');
      }
    };
    reader.readAsDataURL(file);
  };

  const gpuMut = useMutation({
    mutationFn: () =>
      upsertStudioGPU({
        id: gpuId.trim(),
        name: gpuName.trim(),
        baseUrl: gpuUrl.trim(),
        concurrencyLimit: gpuSlots,
        isActive: true,
        isDefault: false,
        autoFailover: false,
      }),
    onSuccess: () => {
      setGpuId('');
      setGpuName('');
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['gpus'] });
      onToast('success', 'GPU host disimpan');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal simpan GPU'),
  });

  const delGpuMut = useMutation({
    mutationFn: deleteStudioGPU,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['gpus'] });
      onToast('success', 'GPU host dihapus');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal hapus GPU'),
  });

  const oauthCfgMut = useMutation({
    mutationFn: () => saveGoogleOAuthConfig({ clientId, clientSecret, redirectUri }),
    onSuccess: () => {
      setClientSecret('');
      void oauthQ.refetch();
      onToast('success', 'Konfigurasi Google OAuth2 tersimpan terenkripsi');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal simpan OAuth2'),
  });

  const secretMut = useMutation({
    mutationFn: () => putStudioSecret(secKey.trim(), secVal, secDesc.trim()),
    onSuccess: () => {
      setSecVal('');
      void secretsQ.refetch();
      void qc.invalidateQueries({ queryKey: ['health-matrix'] });
      onToast('success', `Secret "${secKey}" dienkripsi AES-256-GCM`);
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal simpan secret'),
  });

  const runtimeToggleMut = useMutation({
    mutationFn: (nextSandbox: boolean) =>
      updateStudioPipelineConfig('runtime', {
        ...(studioQ.data?.pipelineConfigs.runtime ?? {}),
        sandboxMode: nextSandbox,
      }),
    onSuccess: (_data, nextSandbox) => {
      void qc.invalidateQueries({ queryKey: ['studio-overview'] });
      void qc.invalidateQueries({ queryKey: ['healthz'] });
      void qc.invalidateQueries({ queryKey: ['v3-meta'] });
      void qc.invalidateQueries({ queryKey: ['health-matrix'] });
      onToast('success', nextSandbox ? 'Sandbox Global diaktifkan (mode testing aman)' : 'Mode LIVE Production diaktifkan di runtime');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal ubah mode runtime'),
  });

  const configuredKeys = new Set((secretsQ.data?.items ?? []).map((s) => s.key));
  const fillSecretTemplate = (key: 'iris_api_key' | 'smtp_config' | 'telegram_config' | 'abuseipdb_api_key') => {
    setSecKey(key);
    switch (key) {
      case 'iris_api_key':
        setSecVal('');
        setSecDesc('DFIR-IRIS API Key (Bearer Token)');
        break;
      case 'smtp_config':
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
              recipientsByTenant: {
                petra: ['client-petra@example.com'],
                sgu: ['client-sgu@example.com'],
              },
            },
            null,
            2,
          ),
        );
        setSecDesc('Konfigurasi SMTP Pengiriman Email PDF');
        break;
      case 'telegram_config':
        setSecVal(JSON.stringify({ botToken: '', chatId: '' }, null, 2));
        setSecDesc('Telegram Bot Token & Chat ID Notifikasi');
        break;
      case 'abuseipdb_api_key':
        setSecVal('');
        setSecDesc('AbuseIPDB API Key (opsional untuk live lookup sidecar)');
        break;
    }
  };

  return (
    <div className="space-y-4">
      {/* Personal Profile */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <SectionCard title="Profil & Avatar Akun" subtitle={`${user.displayName} (@${user.username})`}>
          <div className="flex flex-wrap items-center gap-4">
            {user.hasAvatar ? (
              <img
                src={`/api/auth/avatar?v=${encodeURIComponent(user.avatarUpdatedAt ?? '1')}`}
                alt={user.displayName}
                className="w-16 h-16 rounded-full object-cover border border-[var(--line-strong)]"
              />
            ) : (
              <div className="w-16 h-16 rounded-full bg-[var(--ws-accent-soft)] text-[var(--ws-accent-text)] border border-[var(--ws-accent-line)] flex items-center justify-center text-xl font-bold">
                {user.displayName.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <label className="px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] font-semibold cursor-pointer">
                  Unggah Foto (Max 256KB)
                  <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleAvatarFile} className="hidden" />
                </label>
                {user.hasAvatar && (
                  <button
                    type="button"
                    onClick={async () => {
                      await deleteAvatar();
                      onUserRefreshed();
                      onToast('info', 'Avatar dihapus');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] font-semibold"
                  >
                    Hapus
                  </button>
                )}
              </div>
              <div className="text-[var(--muted)] flex items-center gap-1">
                <UserCheck className="w-3.5 h-3.5" />
                Role aktif: <strong className="uppercase font-mono-tabular">{user.role}</strong>
              </div>
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Ganti Password">
          <div className="space-y-2.5">
            <input
              type="password"
              value={curPass}
              onChange={(e) => setCurPass(e.target.value)}
              placeholder="Password saat ini"
              className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs"
            />
            <input
              type="password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="Password baru (min 6 karakter)"
              className="w-full px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs"
            />
            <button
              type="button"
              disabled={!curPass || newPass.length < 6 || passMut.isPending}
              onClick={() => passMut.mutate()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-50"
            >
              <Lock className="w-3.5 h-3.5" />
              Perbarui Password
            </button>
          </div>
        </SectionCard>
      </div>

      {/* Google Workspace OAuth2 */}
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
        {isAdmin ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Google OAuth Client ID"
              className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder="Client Secret (disimpan terenkripsi)"
              className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
            <input
              type="text"
              value={redirectUri}
              onChange={(e) => setRedirectUri(e.target.value)}
              placeholder="Redirect URI"
              className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
            />
            <div className="md:col-span-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!clientId || !clientSecret || oauthCfgMut.isPending}
                onClick={() => oauthCfgMut.mutate()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-50"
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs font-semibold"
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
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--rose-line)] text-[var(--rose)] text-xs font-semibold"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  Putus Koneksi
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="text-xs text-[var(--muted)]">Hanya Admin yang dapat mengubah kredensial OAuth2 Google Workspace.</div>
        )}
      </SectionCard>

      {/* Admin Infrastructure: GPU Hosts & Encrypted Secrets */}
      {isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <SectionCard
            title="Registri Node GPU Ollama"
            subtitle={`Mode Global aktif: ${sandboxMode ? 'SANDBOX DRY-RUN' : 'LIVE PRODUCTION'}`}
            action={
              <button
                type="button"
                disabled={runtimeToggleMut.isPending}
                onClick={() => runtimeToggleMut.mutate(!sandboxMode)}
                className={`px-3 py-1 rounded-lg border text-xs font-semibold disabled:opacity-50 ${
                  sandboxMode
                    ? 'border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]'
                    : 'border-[var(--amber-line)] bg-[var(--amber-bg)] text-[var(--amber)]'
                }`}
              >
                {sandboxMode ? 'Aktifkan Mode LIVE' : 'Aktifkan Sandbox Global'}
              </button>
            }
          >
            <div className="space-y-3">
              <div className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)]">
                {(studioQ.data?.gpuHosts ?? []).map((g) => (
                  <div key={g.id} className="p-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-bold flex items-center gap-1.5">
                        <Cpu className="w-3.5 h-3.5 text-[var(--ws-accent-text)]" />
                        {g.name} ({g.id})
                      </div>
                      <div className="font-mono-tabular text-[11px] text-[var(--muted)]">
                        {g.baseUrl} · Slot: {g.concurrencyLimit}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => delGpuMut.mutate(g.id)}
                      className="p-1.5 rounded border border-[var(--rose-line)] text-[var(--rose)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <input
                  type="text"
                  value={gpuId}
                  onChange={(e) => setGpuId(e.target.value)}
                  placeholder="ID (misal: h100)"
                  className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular"
                />
                <input
                  type="text"
                  value={gpuName}
                  onChange={(e) => setGpuName(e.target.value)}
                  placeholder="Nama Node"
                  className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)]"
                />
                <input
                  type="text"
                  value={gpuUrl}
                  onChange={(e) => setGpuUrl(e.target.value)}
                  placeholder="http://host:11434"
                  className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular"
                />
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={gpuSlots}
                  onChange={(e) => setGpuSlots(Number(e.target.value) || 1)}
                  className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular"
                />
              </div>
              <button
                type="button"
                disabled={!gpuId || !gpuName || gpuMut.isPending}
                onClick={() => gpuMut.mutate()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Tambah / Perbarui GPU
              </button>
            </div>
          </SectionCard>

          <SectionCard title="Encrypted Secrets (AES-256-GCM)" subtitle="Nilai secret tidak pernah dikirim kembali ke browser">
            <div className="space-y-3">
              {/* Checklist Kesiapan Run Aktual */}
              <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-2.5 space-y-2">
                <div className="text-[11px] font-semibold text-[var(--text-2)]">Checklist Kesiapan Run Aktual (klik untuk isi template):</div>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['iris_api_key', 'IRIS Key'],
                      ['smtp_config', 'SMTP JSON'],
                      ['telegram_config', 'Telegram JSON'],
                      ['abuseipdb_api_key', 'AbuseIPDB (Opsional)'],
                    ] as const
                  ).map(([k, lbl]) => {
                    const ok = configuredKeys.has(k);
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => fillSecretTemplate(k)}
                        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] font-medium ${
                          ok
                            ? 'border-[var(--green-line)] bg-[var(--green-bg)] text-[var(--green)]'
                            : 'border-[var(--line-strong)] bg-[var(--surface)] text-[var(--text-2)] hover:bg-[var(--surface-hover)]'
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${ok ? 'bg-[var(--green)]' : 'bg-[var(--amber)]'}`} />
                        {lbl}: {ok ? 'Siap' : 'Belum Diisi'}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="divide-y divide-[var(--line)] rounded-lg border border-[var(--line)] max-h-40 overflow-y-auto">
                {(secretsQ.data?.items ?? []).map((s) => (
                  <div key={s.key} className="p-2.5 flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-mono-tabular font-semibold flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-[var(--ws-accent-text)]" />
                        {s.key}
                      </div>
                      <div className="text-[11px] text-[var(--muted)]">{s.description || 'Terenkripsi'}</div>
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

              <div className="grid grid-cols-1 gap-2 text-xs">
                <input
                  type="text"
                  value={secKey}
                  onChange={(e) => setSecKey(e.target.value)}
                  placeholder="Key (iris_api_key, smtp_config, telegram_config)"
                  className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular"
                />
                {secKey.trim() === 'smtp_config' || secKey.trim() === 'telegram_config' || secVal.trim().startsWith('{') ? (
                  <textarea
                    rows={5}
                    value={secVal}
                    onChange={(e) => setSecVal(e.target.value)}
                    placeholder='{"host":"smtp.gmail.com",...}'
                    className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-[11px]"
                  />
                ) : (
                  <input
                    type="password"
                    value={secVal}
                    onChange={(e) => setSecVal(e.target.value)}
                    placeholder="Plaintext / secret token..."
                    className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular"
                  />
                )}
                <input
                  type="text"
                  value={secDesc}
                  onChange={(e) => setSecDesc(e.target.value)}
                  placeholder="Deskripsi"
                  className="px-2.5 py-1.5 rounded border border-[var(--line-strong)] bg-[var(--bg)]"
                />
              </div>
              <button
                type="button"
                disabled={!secKey.trim() || !secVal || secretMut.isPending}
                onClick={() => secretMut.mutate()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                Enkripsi &amp; Simpan Secret
              </button>
            </div>
          </SectionCard>
        </div>
      )}
    </div>
  );
}
