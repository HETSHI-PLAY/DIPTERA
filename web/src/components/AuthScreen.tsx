import { useState, type FormEvent } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Button } from '@astryxdesign/core/Button';
import { Banner } from '@astryxdesign/core/Banner';
import { VStack } from '@astryxdesign/core/VStack';
import { HStack } from '@astryxdesign/core/HStack';
import { useApp } from '../context/AppContext';

export function AuthScreen() {
  const { apiFetch, setCurrentUser, setAnalystName, toast } = useApp();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [touched, setTouched] = useState({ username: false, password: false });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const usernameInvalid = touched.username && !username.trim();
  const passwordInvalid = touched.password && !password;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched({ username: true, password: true });
    if (!username.trim() || !password) {
      setError('Username dan password wajib diisi.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ user: any }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password }),
      });
      setPassword('');
      setCurrentUser(res.user);
      setAnalystName(res.user?.displayName || res.user?.username || '');
      toast({ type: 'info', title: `Selamat datang, ${res.user?.displayName || res.user?.username}` });
    } catch (err: any) {
      setError(err.message || 'Gagal login');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section
      id="auth-screen"
      aria-label="Halaman Login"
      style={{
        minBlockSize: '100dvh',
        display: 'grid',
        placeItems: 'center',
        padding: 20,
      }}
    >
      <Card width="100%" maxWidth={420} padding={6} elevation="med">
        <form id="login-form" onSubmit={handleSubmit} noValidate>
          <VStack gap={4}>
            <VStack gap={1}>
              <Heading level={1}>Masuk ke Diptera</Heading>
              <Text type="supporting" color="secondary">
                ASOC &amp; SOC Unified Operational Platform
              </Text>
            </VStack>

            <TextInput
              label="Username"
              value={username}
              onChange={(val) => setUsername(val)}
              onBlur={() => setTouched((t) => ({ ...t, username: true }))}
              placeholder="Username"
              htmlName="username"
              autoComplete="username"
              hasSpellCheck={false}
              isRequired
              aria-invalid={usernameInvalid}
              status={usernameInvalid ? { type: 'error', message: 'Username wajib diisi' } : undefined}
              width="100%"
            />

            <VStack gap={1.5}>
              <TextInput
                type={showPw ? 'text' : 'password'}
                label="Password"
                value={password}
                onChange={(val) => setPassword(val)}
                onBlur={() => setTouched((t) => ({ ...t, password: true }))}
                placeholder="Password"
                htmlName="password"
                autoComplete="current-password"
                isRequired
                aria-invalid={passwordInvalid}
                status={passwordInvalid ? { type: 'error', message: 'Password wajib diisi' } : undefined}
                width="100%"
              />
              <HStack hAlign="end">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  label={showPw ? 'Sembunyikan Password' : 'Lihat Password'}
                  onClick={() => setShowPw((s) => !s)}
                />
              </HStack>
            </VStack>

            {error ? (
              <Banner status="error" title={error} container="card" />
            ) : null}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              label={loading ? 'Memproses…' : 'Masuk'}
              isLoading={loading}
              width="100%"
            />
          </VStack>
        </form>
      </Card>
    </section>
  );
}
