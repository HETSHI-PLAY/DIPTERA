import { Camera, KeyRound, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { avatarUrlForUser, changePassword, deleteAvatar, uploadAvatar, type AuthUser } from '../../lib/api';
import { UserAvatar, type ToastItem } from '../ui/Primitives';

interface AccountModalProps {
  open: boolean;
  onClose: () => void;
  user: AuthUser;
  onUserRefreshed: () => void;
  onToast: (tone: ToastItem['tone'], text: string) => void;
}

async function resizeImageToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const maxDim = 256;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas tidak tersedia');
  ctx.drawImage(bitmap, 0, 0, w, h);
  return canvas.toDataURL('image/webp', 0.88);
}

export function AccountModal({ open, onClose, user, onUserRefreshed, onToast }: AccountModalProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busyAvatar, setBusyAvatar] = useState(false);
  const [busyPassword, setBusyPassword] = useState(false);
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confPass, setConfPass] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleUpload = async (file?: File) => {
    if (!file) return;
    setBusyAvatar(true);
    try {
      const dataUrl = await resizeImageToDataUrl(file);
      await uploadAvatar(dataUrl);
      onToast('success', 'Foto profil berhasil diperbarui');
      onUserRefreshed();
    } catch (e) {
      onToast('error', (e as Error).message);
    } finally {
      setBusyAvatar(false);
    }
  };

  const handleDeleteAvatar = async () => {
    setBusyAvatar(true);
    try {
      await deleteAvatar();
      onToast('success', 'Foto profil dihapus');
      onUserRefreshed();
    } catch (e) {
      onToast('error', (e as Error).message);
    } finally {
      setBusyAvatar(false);
    }
  };

  const handlePassword = async () => {
    if (!curPass || !newPass) {
      onToast('error', 'Password lama dan password baru wajib diisi');
      return;
    }
    if (newPass.length < 8) {
      onToast('error', 'Password baru minimal 8 karakter');
      return;
    }
    if (newPass !== confPass) {
      onToast('error', 'Konfirmasi password baru tidak cocok');
      return;
    }
    setBusyPassword(true);
    try {
      await changePassword(curPass, newPass);
      setCurPass('');
      setNewPass('');
      setConfPass('');
      onToast('success', 'Password berhasil diubah');
    } catch (e) {
      onToast('error', (e as Error).message);
    } finally {
      setBusyPassword(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Akun Saya">
      <div className="fixed inset-0 bg-slate-950/50 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md rounded-2xl border border-[var(--line-strong)] bg-[var(--surface)] shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--line)] bg-[var(--surface-2)] flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-[var(--text)] font-display">Akun Saya</h3>
            <p className="text-xs text-[var(--muted)]">Foto profil & keamanan akun pribadi</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup dialog akun"
            className="p-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text-2)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Avatar Section */}
          <div className="flex items-center gap-4 p-3.5 rounded-xl border border-[var(--line)] bg-[var(--surface-2)]">
            <UserAvatar displayName={user.displayName} avatarUrl={avatarUrlForUser(user)} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-[var(--text)] truncate">{user.displayName}</div>
              <div className="text-xs font-mono-tabular text-[var(--muted)]">
                @{user.username} · {user.role.toUpperCase()}
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-2.5">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handleUpload(e.target.files?.[0])}
                />
                <button
                  type="button"
                  disabled={busyAvatar}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
                >
                  <Camera className="w-3.5 h-3.5" />
                  {busyAvatar ? 'Mengunggah...' : 'Ganti Foto'}
                </button>
                {user.hasAvatar && (
                  <button
                    type="button"
                    disabled={busyAvatar}
                    onClick={() => void handleDeleteAvatar()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--rose-line)] bg-[var(--rose-bg)] text-[var(--rose)] text-xs"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Hapus PP
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Password Section */}
          <div className="space-y-3 pt-1">
            <div className="flex items-center gap-1.5 text-sm font-bold text-[var(--text)]">
              <KeyRound className="w-4 h-4 text-[var(--ws-accent-text)]" />
              Ganti Password
            </div>
            <input
              type="password"
              value={curPass}
              onChange={(e) => setCurPass(e.target.value)}
              placeholder="Password saat ini"
              className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
            />
            <input
              type="password"
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="Password baru (min. 8 karakter)"
              className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
            />
            <input
              type="password"
              value={confPass}
              onChange={(e) => setConfPass(e.target.value)}
              placeholder="Ulangi password baru"
              className="w-full h-[38px] px-3 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-2)] text-xs text-[var(--text)]"
            />
            <button
              type="button"
              disabled={busyPassword}
              onClick={() => void handlePassword()}
              className="w-full h-[38px] rounded-lg bg-[var(--primary-bg)] hover:bg-[var(--primary-hover)] text-[var(--primary-ink)] text-xs font-semibold"
            >
              {busyPassword ? 'Menyimpan...' : 'Simpan Password Baru'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
