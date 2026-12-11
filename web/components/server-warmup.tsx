'use client';

import { useEffect, useState } from 'react';
import { API_URL } from '@/lib/api';

// The free API host sleeps when idle, so its first reply can take a minute. Only the health check drives this
// message. A slow chat answer is not a wake-up, so answers never show it.
const SLOW_AFTER_MS = 3000;

const BANNER = 'rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900';

type Status = 'checking' | 'ready' | 'waking' | 'unreachable';

export function ServerWarmup() {
  const [status, setStatus] = useState<Status>('checking');

  useEffect(() => {
    if (!API_URL) return;

    let finished = false;
    const slow = setTimeout(() => {
      if (!finished) setStatus('waking');
    }, SLOW_AFTER_MS);

    fetch(`${API_URL}/health`, { cache: 'no-store' })
      .then((res) => setStatus(res.ok ? 'ready' : 'unreachable'))
      .catch(() => setStatus('unreachable'))
      .finally(() => {
        finished = true;
        clearTimeout(slow);
      });

    return () => {
      finished = true;
      clearTimeout(slow);
    };
  }, []);

  if (status === 'waking') {
    return (
      <p role="status" className={BANNER}>
        Waking up the server. The free hosting plan sleeps when idle, so the first load can take up to a minute.
      </p>
    );
  }
  if (status === 'unreachable') {
    return (
      <p role="alert" className={BANNER}>
        The server did not respond. It may still be starting. Refresh the page in a minute.
      </p>
    );
  }
  return null;
}
