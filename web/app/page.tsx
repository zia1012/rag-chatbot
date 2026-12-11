'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

// Next.js only inlines NEXT_PUBLIC_ variables that are read as literal property accesses like this one.
const API_URL = process.env.NEXT_PUBLIC_API_URL;

export default function Home() {
  const [health, setHealth] = useState<string | null>(null);

  useEffect(() => {
    if (!API_URL) return;
    fetch(`${API_URL}/health`)
      .then((res) => res.json())
      .then((body: { api: string; db: string }) => setHealth(`API: ${body.api}, DB: ${body.db}`))
      .catch(() => setHealth('API unreachable'));
  }, []);

  const message = !API_URL ? 'NEXT_PUBLIC_API_URL is not set' : (health ?? 'Checking API...');

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4">
      <p className="font-mono text-lg">{message}</p>
      <Link href="/app" className="text-sm underline">
        Open the app
      </Link>
    </main>
  );
}
