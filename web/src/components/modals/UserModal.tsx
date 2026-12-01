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

function isUserActive(u: AuthUser): boolean {
  return u.isActive !== undefined ? Boolean(u.isActive) : u.active !== false;
}

export function UserModal() {
  const { userModalOpen, userModalTab, openUserModal, closeUserModal, currentUser, apiFetch, toast } = useApp();

  // Change own password
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNew, setPwNew] = useState('');
  const [pwConfirm, setPwConfirm] = useState('');
  const [showOwnPw, setShowOwnPw] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pwBusy, setPwBusy] = useState(false);

  // Admin: users list + create user + reset password
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<'analyst' | 'admin'>('analyst');
  const [newPassword, setNewPassword] = useState('');
  const [showNewUserPw, setShowNewUserPw] = useState(false);
  const [createMsg, setCreateMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [resetTarget, setResetTarget] = useState<AuthUser | null>(null);
  const [resetPwVal, setResetPwVal] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [usersMsg, setUsersMsg] = useState<{ ok: boolean; text: string } | null>(null);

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
    if (!userModalOpen) {
      setPwMsg(null);
      setCreateMsg(null);
      setUsersMsg(null);
      setResetTarget(null);
      setResetPwVal('');
      setShowOwnPw(false);
      setShowNewUserPw(false);
      setShowResetPw(false);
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
    const cleanUser = newUsername.trim().replace(/^@+/, '');
    if (!cleanUser || !newDisplayName.trim() || newPassword.length < 6) {
      setCreateMsg({ ok: false, text: 'Isi username (min. 3 karakter), nama tampilan, dan password minimal 6 karakter.' });
      return;
    }
    setCreateBusy(true);
    setCreateMsg(null);
    try {
      const created = await apiFetch<{ user?: AuthUser }>('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          username: cleanUser,
          displayName: newDisplayName.trim(),
          role: newRole,
          password: newPassword,
        }),
      });
      const createdName = created?.user?.username || cleanUser;
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      setCreateMsg({ ok: true, text: `User @${createdName} berhasil dibuat dan siap dipakai login.` });
      await loadUsers();
    } catch (err: any) {
      setCreateMsg({ ok: false, text: err.message });
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleToggleActive(u: AuthUser) {
    const nextActive = !isUserActive(u);
    setUsersMsg(null);
    try {
      await apiFetch(`/api/users/${encodeURIComponent(u.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: nextActive }),
      });
      await loadUsers();
      const statusText = `User @${u.username} sekarang ${nextActive ? 'Aktif' : 'Nonaktif'}.`;
      setUsersMsg({ ok: true, text: statusText });
      toast({ type: 'info', title: statusText });
    } catch (err: any) {
      setUsersMsg({ ok: false, text: `Gagal memperbarui status user: ${err.message}` });
      toast({ type: 'error', title: `Gagal memperbarui user: ${err.message}` });
    }
  }

  async function handleResetPwConfirm(e?: FormEvent) {
    if (e) e.preventDefault();
    if (!resetTarget) return;
    if (resetPwVal.length < 6) {
      setUsersMsg({ ok: false, text: 'Password baru minimal 6 karakter.' });
      toast({ type: 'error', title: 'Password baru minimal 6 karakter' });
      return;
    }
    setResetBusy(true);
    setUsersMsg(null);
    try {
      await apiFetch(`/api/users/${encodeURIComponent(resetTarget.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ password: resetPwVal }),
      });
      const okText = `Password @${resetTarget.username} berhasil direset — silakan login dengan password baru.`;
      setUsersMsg({ ok: true, text: okText });
      toast({ type: 'info', title: okText });
      setResetTarget(null);
      setResetPwVal('');
    } catch (err: any) {
      setUsersMsg({ ok: false, text: `Gagal reset password: ${err.message}` });
      toast({ type: 'error', title: `Gagal reset password: ${err.message}` });
    } finally {
      setResetBusy(false);
    }
  }

  async function handleDeleteUser(u: AuthUser) {
    setUsersMsg(null);
    try {
      await apiFetch(`/api/users/${encodeURIComponent(u.id)}`, { method: 'DELETE' });
      const okText = `User @${u.username} berhasil dihapus.`;
      setUsersMsg({ ok: true, text: okText });
      toast({ type: 'info', title: okText });
      await loadUsers();
    } catch (err: any) {
      setUsersMsg({ ok: false, text: `Gagal menghapus user: ${err.message}` });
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
                <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                  <Heading level={3}>Ganti Password Saya</Heading>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    label={showOwnPw ? 'Sembunyikan Password' : 'Lihat Password'}
                    onClick={() => setShowOwnPw((s) => !s)}
                  />
                </HStack>
                <div className="dip-grid-2">
                  <TextInput
                    type={showOwnPw ? 'text' : 'password'}
                    label="Password Saat Ini"
                    value={pwCurrent}
                    onChange={(val) => setPwCurrent(val)}
                    autoComplete="current-password"
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    type={showOwnPw ? 'text' : 'password'}
                    label="Password Baru (min. 6 karakter)"
                    value={pwNew}
                    onChange={(val) => setPwNew(val)}
                    autoComplete="new-password"
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    type={showOwnPw ? 'text' : 'password'}
                    label="Konfirmasi Password Baru"
                    value={pwConfirm}
                    onChange={(val) => setPwConfirm(val)}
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
            <form id="form-create-user" onSubmit={handleCreateUser} autoComplete="off" noValidate>
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                  <Heading level={3}>Tambah User Baru</Heading>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    label={showNewUserPw ? 'Sembunyikan Password' : 'Lihat Password'}
                    onClick={() => setShowNewUserPw((s) => !s)}
                  />
                </HStack>
                <div className="dip-grid-2">
                  <TextInput
                    label="Username"
                    htmlName="new-user-username"
                    value={newUsername}
                    onChange={(val) => setNewUsername(val)}
                    placeholder="mis. budi.soc"
                    autoComplete="off"
                    hasSpellCheck={false}
                    isRequired
                    width="100%"
                  />
                  <TextInput
                    label="Nama Tampilan"
                    htmlName="new-user-displayname"
                    value={newDisplayName}
                    onChange={(val) => setNewDisplayName(val)}
                    placeholder="mis. Budi Santoso"
                    autoComplete="off"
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
                    type={showNewUserPw ? 'text' : 'password'}
                    label="Password Awal (min. 6 karakter)"
                    htmlName="new-user-password"
                    value={newPassword}
                    onChange={(val) => setNewPassword(val)}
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

            {usersMsg ? <Banner status={usersMsg.ok ? 'success' : 'error'} title={usersMsg.text} /> : null}

            {resetTarget ? (
              <Card padding={3} variant="muted">
                <form onSubmit={handleResetPwConfirm} autoComplete="off" noValidate>
                  <VStack gap={2}>
                    <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                      <Text weight="semibold">Reset Password: @{resetTarget.username}</Text>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        label={showResetPw ? 'Sembunyikan' : 'Lihat Password'}
                        onClick={() => setShowResetPw((s) => !s)}
                      />
                    </HStack>
                    <HStack gap={2} vAlign="end" wrap="wrap">
                      <TextInput
                        type={showResetPw ? 'text' : 'password'}
                        label="Password Baru"
                        isLabelHidden
                        htmlName="reset-user-password"
                        value={resetPwVal}
                        onChange={(val) => setResetPwVal(val)}
                        placeholder="Password baru (min. 6 karakter)"
                        autoComplete="new-password"
                        size="sm"
                      />
                      <Button type="submit" size="sm" variant="primary" label="Simpan Password" isLoading={resetBusy} />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        label="Batal"
                        onClick={() => {
                          setResetTarget(null);
                          setResetPwVal('');
                          setShowResetPw(false);
                        }}
                      />
                    </HStack>
                  </VStack>
                </form>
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
                  {users.map((u) => {
                    const active = isUserActive(u);
                    return (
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
                        <Badge variant={active ? 'success' : 'neutral'} label={active ? 'Aktif' : 'Nonaktif'} />
                      </td>
                      <td className="mono">{fmtWib(u.createdAt)}</td>
                      <td>
                        <HStack gap={1.5} wrap="wrap">
                          <Button
                            size="sm"
                            variant="ghost"
                            label={active ? 'Nonaktifkan' : 'Aktifkan'}
                            onClick={() => handleToggleActive(u)}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            label="Reset PW"
                            onClick={() => {
                              setResetTarget(u);
                              setResetPwVal('');
                              setUsersMsg(null);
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
                    );
                  })}
                </tbody>
              </table>
            </div>
          </VStack>
        </section>
      )}
    </NativeDialog>
  );
}
