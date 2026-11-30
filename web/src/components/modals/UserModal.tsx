import { useEffect, useState, type FormEvent } from 'react';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Card } from '@astryxdesign/core/Card';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { HStack } from '@astryxdesign/core/HStack';
import { useApp } from '../../context/AppContext';
import { fmtWib } from '../../lib/api';
import type { AuthUser } from '../../types/diptera';
import { NativeDialog } from '../NativeDialog';
import { DoubleConfirmButton } from '../DoubleConfirmButton';

export function UserModal() {
  const { userModalOpen, userModalTab, openUserModal, closeUserModal, currentUser, apiFetch, toast } = useApp();

  // Change own password
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  // Admin: users list + create user + reset password
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<'analyst' | 'admin'>('analyst');
  const [newPassword, setNewPassword] = useState('');
  const [createMsg, setCreateMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [resetTarget, setResetTarget] = useState<AuthUser | null>(null);
  const [resetPwVal, setResetPwVal] = useState('');

  const isAdmin = currentUser?.role === 'admin';
  const activeTab = userModalTab === 'users' && isAdmin ? 'users' : 'account';

  async function loadUsers() {
    if (!isAdmin) return;
    try {
      const res = await apiFetch<{ users?: AuthUser[] }>('/api/users');
      setUsers(Array.isArray(res?.users) ? res.users : []);
    } catch {}
  }

  useEffect(() => {
    if (userModalOpen && activeTab === 'users' && isAdmin) {
      loadUsers();
    }
  }, [userModalOpen, activeTab, isAdmin]);

  async function handleChangeOwnPassword(e: FormEvent) {
    e.preventDefault();
    if (!pwCurrent || !pwNew) {
      setPwMsg({ ok: false, text: 'Semua field password wajib diisi.' });
      return;
    }
    if (pwNew.length < 6) {
      setPwMsg({ ok: false, text: 'Password baru minimal 6 karakter.' });
      return;
    }
    if (pwNew !== pwConfirm) {
      setPwMsg({ ok: false, text: 'Konfirmasi password tidak cocok.' });
      return;
    }
    setPwBusy(true);
    setPwMsg(null);
    try {
      await apiFetch('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: pwCurrent, newPassword: pwNew }),
      });
      setPwCurrent('');
      setPwNew('');
      setPwConfirm('');
      setPwMsg({ ok: true, text: 'Password berhasil diperbarui.' });
      toast({ type: 'info', title: 'Password berhasil diperbarui' });
    } catch (err: any) {
      setPwMsg({ ok: false, text: err.message });
    } finally {
      setPwBusy(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    if (!newUsername.trim() || !newDisplayName.trim() || newPassword.length < 6) {
      setCreateMsg({ ok: false, text: 'Isi username, nama tampilan, dan password minimal 6 karakter.' });
      return;
    }
    setCreateBusy(true);
    setCreateMsg(null);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername.trim(),
          displayName: newDisplayName.trim(),
          role: newRole,
          password: newPassword,
        }),
      });
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setCreateMsg({ ok: true, text: 'User baru berhasil dibuat.' });
      await loadUsers();
    } catch (err: any) {
      setCreateMsg({ ok: false, text: err.message });
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleToggleActive(u: AuthUser) {
    try {
      await apiFetch(`/api/users/${encodeURIComponent(u.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: u.active === false }),
      });
      await loadUsers();
      toast({ type: 'info', title: `User ${u.username} ${u.active === false ? 'diaktifkan' : 'dinonaktifkan'}` });
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal memperbarui user: ${err.message}` });
    }
  }

  async function handleResetPwConfirm() {
    if (!resetTarget || resetPwVal.length < 6) {
      toast({ type: 'error', title: 'Password baru minimal 6 karakter' });
      return;
    }
    try {
      await apiFetch(`/api/users/${encodeURIComponent(resetTarget.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ password: resetPwVal }),
      });
      toast({ type: 'info', title: `Password ${resetTarget.username} direset` });
      setResetTarget(null);
      setResetPwVal('');
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal reset password: ${err.message}` });
    }
  }

  async function handleDeleteUser(u: AuthUser) {
    try {
      await apiFetch(`/api/users/${encodeURIComponent(u.id)}`, { method: 'DELETE' });
      toast({ type: 'info', title: `User ${u.username} dihapus` });
      await loadUsers();
    } catch (err: any) {
      toast({ type: 'error', title: `Gagal menghapus user: ${err.message}` });
    }
  }

  return (
    <NativeDialog
      id="user-modal"
      isOpen={userModalOpen}
      onClose={closeUserModal}
      title="Pengaturan Akun"
      subtitle="Ganti password Anda atau kelola pengguna Diptera."
      wide={activeTab === 'users'}
      closeButtonId="btn-close-user-modal"
    >
      <TabList
        value={activeTab}
        onChange={(v) => openUserModal(v === 'users' ? 'users' : 'account')}
        hasDivider
        role="tablist"
        aria-label="Menu akun dan user"
      >
        <Tab value="account" label="Akun & Password" panelId="um-panel-account" />
        {isAdmin ? <Tab value="users" label="Manajemen User" panelId="um-panel-users" /> : null}
      </TabList>

      {activeTab === 'account' ? (
        <section id="um-panel-account" role="tabpanel">
          <VStack gap={4}>
            <Card padding={3} variant="muted">
              <HStack vAlign="center" hAlign="between" gap={3}>
                <VStack gap={0.5}>
                  <Text weight="semibold">{currentUser?.displayName || currentUser?.username || '—'}</Text>
                  <Text type="supporting" color="secondary" className="mono">
                    @{currentUser?.username || '—'}
                  </Text>
                </VStack>
                <Badge variant={isAdmin ? 'blue' : 'teal'} label={isAdmin ? 'Admin' : 'Analyst'} />
              </HStack>
            </Card>

            <form id="form-change-pw" onSubmit={handleChangeOwnPassword} noValidate>
              <VStack gap={3}>
                <Heading level={3}>Ganti Password Saya</Heading>
                <div className="dip-grid-2">
                  <TextInput
                    type="password"
                    label="Password Saat Ini"
                    value={pwCurrent}
                    onChange={setPwCurrent}
                    autoComplete="current-password"
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    type="password"
                    label="Password Baru (min. 6 karakter)"
                    value={pwNew}
                    onChange={setPwNew}
                    autoComplete="new-password"
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    type="password"
                    label="Konfirmasi Password Baru"
                    value={pwConfirm}
                    onChange={setPwConfirm}
                    autoComplete="new-password"
                    isRequired
                    width="100%"
                  />
                </div>
                {pwMsg ? <Banner status={pwMsg.ok ? 'success' : 'error'} title={pwMsg.text} /> : null}
                <HStack hAlign="end">
                  <Button type="submit" variant="primary" size="sm" label="Simpan Password Baru" isLoading={pwBusy} />
                </HStack>
              </VStack>
            </form>
          </VStack>
        </section>
      ) : (
        <section id="um-panel-users" role="tabpanel">
          <VStack gap={4}>
            <form id="form-create-user" onSubmit={handleCreateUser} noValidate>
              <VStack gap={3}>
                <Heading level={3}>Tambah User Baru</Heading>
                <div className="dip-grid-2">
                  <TextInput
                    label="Username"
                    value={newUsername}
                    onChange={setNewUsername}
                    placeholder="mis. budi.soc"
                    hasSpellCheck={false}
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    label="Nama Tampilan"
                    value={newDisplayName}
                    onChange={setNewDisplayName}
                    placeholder="mis. Budi Santoso"
                    isRequired
                    width="100%"
                  />
                  <Selector
                    label="Role"
                    value={newRole}
                    onChange={(v) => setNewRole(v === 'admin' ? 'admin' : 'analyst')}
                    options={[
                      { value: 'analyst', label: 'Analyst' },
                      { value: 'admin', label: 'Admin' },
                    ]}
                    width="100%"
                  />
                  <TextInput
                    type="password"
                    label="Password Awal (min. 6 karakter)"
                    value={newPassword}
                    onChange={setNewPassword}
                    autoComplete="new-password"
                    isRequired
                    width="100%"
                  />
                </div>
                {createMsg ? <Banner status={createMsg.ok ? 'success' : 'error'} title={createMsg.text} /> : null}
                <HStack hAlign="end">
                  <Button type="submit" variant="primary" size="sm" label="+ Buat User" isLoading={createBusy} />
                </HStack>
              </VStack>
            </form>

            {resetTarget ? (
              <Card padding={3} variant="muted">
                <VStack gap={2}>
                  <Text weight="semibold">Reset Password: {resetTarget.username}</Text>
                  <HStack gap={2} vAlign="end" wrap="wrap">
                    <TextInput
                      type="password"
                      label="Password Baru"
                      isLabelHidden
                      value={resetPwVal}
                      onChange={setResetPwVal}
                      placeholder="Password baru (min. 6 karakter)"
                      autoComplete="new-password"
                      size="sm"
                    />
                    <Button size="sm" variant="primary" label="Simpan Password" onClick={handleResetPwConfirm} />
                    <Button
                      size="sm"
                      variant="ghost"
                      label="Batal"
                      onClick={() => {
                        setResetTarget(null);
                        setResetPwVal('');
                      }}
                    />
                  </HStack>
                </VStack>
              </Card>
            ) : null}

            <div className="dip-table-wrap">
              <table className="dip-table">
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Role</th>
                    <th scope="col">Status</th>
                    <th scope="col">Dibuat</th>
                    <th scope="col">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <VStack gap={0.5}>
                          <Text weight="medium">{u.displayName || u.username}</Text>
                          <Text type="supporting" color="secondary" className="mono">
                            @{u.username}
                          </Text>
                        </VStack>
                      </td>
                      <td>
                        <Badge variant={u.role === 'admin' ? 'blue' : 'teal'} label={u.role === 'admin' ? 'Admin' : 'Analyst'} />
                      </td>
                      <td>
                        <Badge variant={u.active !== false ? 'success' : 'neutral'} label={u.active !== false ? 'Aktif' : 'Nonaktif'} />
                      </td>
                      <td className="mono">{fmtWib(u.createdAt)}</td>
                      <td>
                        <HStack gap={1.5} wrap="wrap">
                          <Button
                            size="sm"
                            variant="ghost"
                            label={u.active !== false ? 'Nonaktifkan' : 'Aktifkan'}
                            onClick={() => handleToggleActive(u)}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            label="Reset PW"
                            onClick={() => {
                              setResetTarget(u);
                              setResetPwVal('');
                            }}
                          />
                          {u.id !== currentUser?.id ? (
                            <DoubleConfirmButton
                              label="Hapus"
                              armedLabel="Yakin Hapus?"
                              onConfirm={() => handleDeleteUser(u)}
                            />
                          ) : null}
                        </HStack>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </VStack>
        </section>
      )}
    </NativeDialog>
  );
}
