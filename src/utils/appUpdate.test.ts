import { describe, it, expect, afterEach, vi } from 'vitest';
import { fakeWorker } from '../test/fakeWorker';
import { startUpdateWatcher, registerReloadGuard, isSafeToReload, type UpdateEnv } from './appUpdate';

function env(container: UpdateEnv['container'], over: Partial<UpdateEnv> = {}) {
  const reload = vi.fn();
  const e: UpdateEnv = { container, reload, now: () => 1_000_000, storage: undefined, workerUrl: '/sw.js', scope: '/', pollMs: 10, ...over };
  return { e, reload };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let stops: Array<() => void> = [];
afterEach(() => { stops.forEach((s) => s()); stops = []; });
function watch(e: UpdateEnv) { const s = startUpdateWatcher(e); stops.push(s); return s; }
function guard(g: () => boolean) { const off = registerReloadGuard(g); stops.push(off); return off; }

describe('app update watcher', () => {
  it('does nothing where service workers are unavailable', () => {
    const { e, reload } = env(undefined);
    expect(() => watch(e)).not.toThrow();
    expect(reload).not.toHaveBeenCalled();
  });

  it('registers the worker itself', async () => {
    const w = fakeWorker(true);
    watch(env(w.container).e);
    expect(w.container.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('first install never reloads, even when it is safe', async () => {
    guard(() => true);
    const w = fakeWorker(false);
    const { e, reload } = env(w.container);
    watch(e);
    w.takeOver();
    await wait(50);
    expect(reload).not.toHaveBeenCalled();
  });

  it('an update on an idle app reloads once', async () => {
    guard(() => true);
    const w = fakeWorker(true);
    const { e, reload } = env(w.container);
    watch(e);
    w.takeOver();
    await wait(50);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('after a first install, the next takeover counts as an update', async () => {
    guard(() => true);
    const w = fakeWorker(false);
    const { e, reload } = env(w.container);
    watch(e);
    w.takeOver();
    w.takeOver();
    await wait(50);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits while unsafe and reloads once it becomes safe', async () => {
    let safe = false;
    guard(() => safe);
    const w = fakeWorker(true);
    const { e, reload } = env(w.container);
    watch(e);
    w.takeOver();
    await wait(60);
    expect(reload).not.toHaveBeenCalled();
    safe = true;
    await wait(60);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('is never safe with no guard, or when a guard fails', () => {
    expect(isSafeToReload()).toBe(false);
    guard(() => { throw new Error('boom'); });
    expect(isSafeToReload()).toBe(false);
  });

  it('cannot loop: no second reload within a minute, even if updates keep arriving', async () => {
    guard(() => true);
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    let t = 1_000_000;
    const w = fakeWorker(true);
    const { e, reload } = env(w.container, { storage, now: () => t });
    watch(e);
    w.takeOver();
    await wait(30);
    expect(reload).toHaveBeenCalledTimes(1);
    // the new page (same tab) is told of another update straight away
    const w2 = fakeWorker(true);
    const second = env(w2.container, { storage, now: () => t });
    watch(second.e);
    w2.takeOver();
    await wait(50);
    expect(second.reload).not.toHaveBeenCalled();
    t += 61_000;
    await wait(50);
    expect(second.reload).toHaveBeenCalledTimes(1);
  });

  it('a failed registration is harmless', async () => {
    const w = fakeWorker(true);
    w.container.register.mockRejectedValue(new Error('offline'));
    expect(() => watch(env(w.container).e)).not.toThrow();
    await wait(10);
  });
});
