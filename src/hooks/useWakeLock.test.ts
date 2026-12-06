import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useWakeLock, WAKE_LOCK_UNSUPPORTED, WAKE_LOCK_REFUSED } from './useWakeLock';

function setVisibility(v: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
}

function installWakeLock(request: () => Promise<unknown>) {
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
}

function sentinel() {
  const s = {
    released: false,
    listener: null as null | (() => void),
    release: vi.fn(async function (this: { released: boolean }) { this.released = true; }),
    addEventListener: vi.fn((_t: string, l: () => void) => { s.listener = l; }),
  };
  return s;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'wakeLock');
  setVisibility('visible');
});

describe('useWakeLock', () => {
  it('warns when unsupported, only while active', async () => {
    const { result, rerender } = renderHook(({ a }) => useWakeLock(a), { initialProps: { a: true } });
    expect(result.current.warning).toBe(WAKE_LOCK_UNSUPPORTED);
    rerender({ a: false });
    expect(result.current.warning).toBeNull();
  });
  it('requests on start, releases on stop, re-requests when visible again', async () => {
    const sentinels: ReturnType<typeof sentinel>[] = [];
    const request = vi.fn(async () => { const s = sentinel(); sentinels.push(s); return s; });
    installWakeLock(request);
    const { result, rerender } = renderHook(({ a }) => useWakeLock(a), { initialProps: { a: true } });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(result.current.warning).toBeNull();

    // Browser drops the lock when hidden.
    sentinels[0].released = true;
    await act(async () => { setVisibility('hidden'); });
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => { setVisibility('visible'); });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    rerender({ a: false });
    expect(sentinels[1].release).toHaveBeenCalled();
  });
  it('warns when the browser refuses', async () => {
    installWakeLock(async () => { throw new DOMException('no', 'NotAllowedError'); });
    const { result } = renderHook(() => useWakeLock(true));
    await waitFor(() => expect(result.current.warning).toBe(WAKE_LOCK_REFUSED));
  });

  it('never has two requests in flight, and releases a lock obtained after stopping', async () => {
    let resolveFirst!: (s: ReturnType<typeof sentinel>) => void;
    const first = new Promise<ReturnType<typeof sentinel>>((res) => { resolveFirst = res; });
    const request = vi.fn(() => first);
    installWakeLock(request);
    const { rerender } = renderHook(({ a }) => useWakeLock(a), { initialProps: { a: true } });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    // page flips hidden/visible while the first request is still pending
    await act(async () => { setVisibility('hidden'); setVisibility('visible'); });
    expect(request).toHaveBeenCalledTimes(1);
    // Stop pressed before the browser answers: the late lock must be released, not leaked.
    rerender({ a: false });
    const late = sentinel();
    await act(async () => { resolveFirst(late); await first; });
    expect(late.release).toHaveBeenCalled();
  });
  it('re-requests when the lock is dropped while still visible, then warns after repeated drops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const made: ReturnType<typeof sentinel>[] = [];
    const request = vi.fn(async () => { const s = sentinel(); made.push(s); return s; });
    installWakeLock(request);
    const { result } = renderHook(() => useWakeLock(true));
    await act(async () => { await Promise.resolve(); });
    expect(request).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 3; i++) {
      const s = made[made.length - 1];
      s.released = true;
      await act(async () => { s.listener?.(); vi.advanceTimersByTime(1100); await Promise.resolve(); });
    }
    expect(request).toHaveBeenCalledTimes(4);
    const last = made[made.length - 1];
    last.released = true;
    await act(async () => { last.listener?.(); });
    expect(result.current.warning).toMatch(/screen may turn off/i);
    vi.useRealTimers();
  });
});
