import { vi } from 'vitest';

/** A stand-in for navigator.serviceWorker, for the update tests. */
export function fakeWorker(controlled: boolean) {
  const listeners = new Set<() => void>();
  const container = {
    controller: controlled ? {} : null,
    addEventListener: (_t: string, f: () => void) => { listeners.add(f); },
    removeEventListener: (_t: string, f: () => void) => { listeners.delete(f); },
    register: vi.fn(async () => ({ update: vi.fn(async () => undefined) })),
  };
  return {
    container,
    /** The new worker takes over this page. */
    takeOver: () => { container.controller = {}; listeners.forEach((f) => f()); },
  };
}
