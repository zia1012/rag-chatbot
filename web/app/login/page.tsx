'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { ServerWarmup } from '@/components/server-warmup';
import { apiFetch, setToken } from '@/lib/api';

type Mode = 'login' | 'signup';

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isSignup = mode === 'signup';

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const res = await apiFetch(`/auth/${mode}`, { method: 'POST', body: { email, password } });
      const body = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !body.token) {
        setError(body.error ?? 'Something went wrong. Try again.');
        return;
      }
      setToken(body.token);
      setPassword('');
      router.replace('/app');
    } catch {
      setError('Could not reach the server. Try again in a moment.');
    } finally {
      setPending(false);
    }
  }

  function switchMode() {
    setMode(isSignup ? 'login' : 'signup');
    setError(null);
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-6">
      <ServerWarmup />
      <h1 className="text-2xl font-semibold">{isSignup ? 'Create an account' : 'Log in'}</h1>

      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-sm">
          Email
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="rounded border px-3 py-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Password
          <input
            type="password"
            required
            minLength={isSignup ? 8 : undefined}
            autoComplete={isSignup ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="rounded border px-3 py-2"
          />
        </label>

        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={pending}
          className="rounded bg-black px-3 py-2 text-white disabled:opacity-50"
        >
          {pending ? 'Please wait...' : isSignup ? 'Create account' : 'Log in'}
        </button>
      </form>

      <button type="button" onClick={switchMode} className="text-sm underline">
        {isSignup ? 'Already have an account? Log in' : 'New here? Create an account'}
      </button>
    </main>
  );
}
