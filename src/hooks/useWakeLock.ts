import { useEffect, useState } from 'react';

interface SentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

export const WAKE_LOCK_UNSUPPORTED =
  "This browser can't keep the screen on by itself. Keep the screen on and the app open, or tracking will stop.";
export const WAKE_LOCK_REFUSED =
  "Couldn't keep the screen on automatically. Keep the screen on and the app open, or tracking will stop.";
export const WAKE_LOCK_LOST =
  'The screen may turn off, which stops tracking. Keep the screen on and the app open.';

/**
 * Keeps the screen awake while `active`. The browser drops the lock whenever
 * the page is hidden, so it is requested again when the page becomes visible.
 * `warning` is a short plain-language message when that is not possible.
 */
/** Re-requests after the browser drops a lock while the page is visible, before giving up and warning. */
const MAX_REACQUIRE_ATTEMPTS = 3;
const REACQUIRE_DELAY_MS = 1000;
/** A lock that lasted this long counts as working: its drop does not use up the retries. */
const STABLE_LOCK_MS = 60_000;

/**
 * Keeps the screen awake while `active`. The browser drops the lock whenever
 * the page is hidden, so it is requested again when the page becomes visible
 * (and when it is dropped while still visible). Only one request is ever in
 * flight and any extra lock obtained is released, so nothing is left holding
 * the screen on after `active` turns off. `warning` is a short plain-language
 * message when keeping the screen on is not possible.
 */
export function useWakeLock(active: boolean): { warning: string | null } {
  const [warning, setWarning] = useState<string | null>(null);

  useEffect(() => {
    if (!active) return;

    const wakeLock = (navigator as unknown as {
      wakeLock?: { request(type: 'screen'): Promise<SentinelLike> };
    }).wakeLock;
    if (!wakeLock || typeof wakeLock.request !== 'function') {
      setWarning(WAKE_LOCK_UNSUPPORTED);
      return;
    }

    let cancelled = false;
    let held: SentinelLike | null = null;
    let inFlight = false;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const acquire = async () => {
      if (cancelled || inFlight || document.visibilityState !== 'visible') return;
      if (held && !held.released) return;
      inFlight = true;
      try {
        const sentinel = await wakeLock.request('screen');
        if (cancelled || (held && !held.released)) {
          // Stopped, or a lock is already held: this one would leak.
          void sentinel.release().catch(() => {});
          return;
        }
        held = sentinel;
        const heldSince = Date.now();
        sentinel.addEventListener('release', () => {
          if (cancelled || document.visibilityState !== 'visible') return; // hidden: re-requested on return
          if (Date.now() - heldSince > STABLE_LOCK_MS) attempts = 0; // it was working for a while
          if (attempts < MAX_REACQUIRE_ATTEMPTS) {
            attempts++;
            retryTimer = setTimeout(() => { void acquire(); }, REACQUIRE_DELAY_MS);
          } else {
            setWarning(WAKE_LOCK_LOST);
          }
        });
        setWarning(null);
      } catch {
        if (!cancelled) setWarning(WAKE_LOCK_REFUSED);
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        attempts = 0;
        void acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    void acquire();

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (retryTimer) clearTimeout(retryTimer);
      const sentinel = held;
      held = null;
      if (sentinel) void sentinel.release().catch(() => {});
    };
  }, [active]);

  return { warning: active ? warning : null };
}
