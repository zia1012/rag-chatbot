'use client';

import { useEffect, useState } from 'react';
import { apiFetch, clearToken, getToken, goToLogin } from '@/lib/api';

export default function AppPage() {
  const [email, setEmail] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!getToken()) {
      goToLogin();
      return;
    }
    apiFetch('/auth/me')
      .then(async (res) => {
        if (res.ok) {
          setEmail(((await res.json()) as { email: string }).email);
        } else {
          setFailed(true);
        }
      })
      .catch(() => setFailed(true));
  }, []);

  function logOut() {
    clearToken();
    goToLogin();
  }

  let status = 'Loading...';
  if (email) status = `Signed in as ${email}`;
  else if (failed) status = 'Could not load your account';

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 p-6">
      <header className="flex items-center justify-between gap-4">
        <p className="text-sm text-neutral-600">{status}</p>
        <button type="button" onClick={logOut} className="rounded border px-3 py-1 text-sm">
          Log out
        </button>
      </header>
      <h1 className="text-2xl font-semibold">Your documents</h1>
      <p className="text-neutral-600">No documents yet.</p>
    </main>
  );
}
