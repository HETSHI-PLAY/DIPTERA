import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { createUser, deleteUser, listUsers, updateUser } from '../lib/api';
import { SectionCard, StatusPill } from '../components/ui/Primitives';

export function UsersView({
  currentUserId,
  onToast,
}: {
  currentUserId: string;
  onToast: (tone: 'success' | 'error' | 'info', text: string) => void;
}) {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'analyst' | 'admin'>('analyst');

  const usersQ = useQuery({ queryKey: ['users'], queryFn: listUsers });

  const createMut = useMutation({
    mutationFn: () => createUser({ username: username.trim(), displayName: displayName.trim(), password, role }),
    onSuccess: () => {
      setUsername('');
      setDisplayName('');
      setPassword('');
      void qc.invalidateQueries({ queryKey: ['users'] });
      onToast('success', 'User baru berhasil dibuat');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal membuat user'),
  });

  const toggleActiveMut = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => updateUser(id, { isActive }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      onToast('success', 'Status akun diperbarui');
    },
  });

  const delMut = useMutation({
    mutationFn: deleteUser,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      onToast('info', 'User dihapus');
    },
    onError: (err) => onToast('error', err instanceof Error ? err.message : 'Gagal hapus user'),
  });

  return (
    <div className="space-y-4">
      <SectionCard title="Manajemen User (Admin)" subtitle="Tambah analis baru atau kelola akses akun">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 mb-5">
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Username"
            className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] font-mono-tabular text-xs"
          />
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Nama Tampilan"
            className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password awal"
            className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as 'analyst' | 'admin')}
            className="px-3 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg)] text-xs font-semibold"
          >
            <option value="analyst">Analyst</option>
            <option value="admin">Admin</option>
          </select>
          <button
            type="button"
            disabled={!username.trim() || password.length < 6 || createMut.isPending}
            onClick={() => createMut.mutate()}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--primary-bg)] text-[var(--primary-ink)] text-xs font-semibold disabled:opacity-50"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Tambah User
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-[var(--line)] text-left text-[var(--muted)]">
                <th className="py-2 pr-3">Username</th>
                <th className="py-2 pr-3">Nama Tampilan</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {(usersQ.data?.items ?? []).map((u) => (
                <tr key={u.id} className="hover:bg-[var(--surface-hover)]">
                  <td className="py-2.5 pr-3 font-mono-tabular font-semibold">{u.username}</td>
                  <td className="py-2.5 pr-3">{u.displayName}</td>
                  <td className="py-2.5 pr-3 font-mono-tabular uppercase">{u.role}</td>
                  <td className="py-2.5 pr-3">
                    <StatusPill status={u.isActive ? 'ok' : 'rejected'} label={u.isActive ? 'Aktif' : 'Nonaktif'} />
                  </td>
                  <td className="py-2.5 text-right space-x-1.5">
                    {u.id !== currentUserId && (
                      <>
                        <button
                          type="button"
                          onClick={() => toggleActiveMut.mutate({ id: u.id, isActive: !u.isActive })}
                          className="px-2.5 py-1 rounded border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)] font-semibold"
                        >
                          {u.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm(`Hapus akun ${u.username}?`)) delMut.mutate(u.id);
                          }}
                          className="p-1.5 rounded border border-[var(--rose-line)] text-[var(--rose)] inline-flex items-center"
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
      </SectionCard>
    </div>
  );
}
