import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { useDailyActivity, dateKey, RESET_FAILED_MESSAGE, HELD_MESSAGE, CLEAR_SLOW_MESSAGE, LOAD_TIMEOUT_MS, SAVE_INTERVAL_MS } from './useDailyActivity';
import { closeDayDb, getDayDb, loadDay, saveDay } from '../utils/trackStorage';
import { isSafeToReload, startUpdateWatcher } from '../utils/appUpdate';
import { fakeWorker } from '../test/fakeWorker';
import type { GeoPosition } from './useGeolocation';

type Listener = (p: GeoPosition) => void;
function bus() {
  const listeners = new Set<Listener>();
  return {
    subscribe: (l: Listener) => { listeners.add(l); return () => { listeners.delete(l); }; },
    emit: (p: GeoPosition) => listeners.forEach((l) => l(p)),
  };
}
const M = 111_195;
function fixes(n: number, startMs: number, startM = 0): GeoPosition[] {
  return Array.from({ length: n }, (_, i) => ({
    lat: 46 + (startM + i * 10) / M, lon: 7, altitude: 2000 - i * 3, accuracy: 5, timestamp: startMs + i * 1000,
  }));
}

beforeEach(async () => {
  await closeDayDb();
  await deleteDB('daily-activity');
  localStorage.clear();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function setup() {
  const b = bus();
  const hook = renderHook(() => useDailyActivity({ gpsActive: true, startGps: () => {}, subscribe: b.subscribe }));
  return { b, ...hook };
}
async function ready(r: ReturnType<typeof setup>) {
  await waitFor(() => expect(r.result.current.loaded).toBe(true));
}
const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
const hidden = (v: 'hidden' | 'visible') => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
const storedLength = async (key = dateKey()) => {
  const l = await loadDay(key);
  return l.status === 'ok' ? l.day.track.length : l.status;
};

/** Records and stops one session of 60 points, then waits until it is really saved. */
async function recordedDay(r: ReturnType<typeof setup>, startMs: number) {
  act(() => r.result.current.start());
  act(() => { fixes(60, startMs).forEach(r.b.emit); });
  act(() => r.result.current.stop());
  await waitFor(async () => expect(await storedLength()).toBe(60));
}
/** Storage refuses every delete. */
const refuseDeletes = () =>
  vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => { throw new DOMException('no', 'UnknownError'); });

// Points for the "new" recording, clearly later than the old day and far from it.
const later = () => Date.now() + 600_000;

describe('delete today, then Start before storage answers', () => {
  async function pending() {
    const r = setup();
    await ready(r);
    await recordedDay(r, Date.now());
    return r;
  }

  it('refused delete: the old day and the new points are both kept', async () => {
    const r = await pending();
    refuseDeletes();
    let res = '';
    await act(async () => {
      const p = r.result.current.deleteTrackedDay(dateKey().replace('daily-activity-', ''));
      r.result.current.start(); // storage has not answered yet
      fixes(20, later(), 5000).forEach(r.b.emit);
      res = await p;
    });
    expect(res).toBe('failed');
    expect(r.result.current.track.length).toBeGreaterThan(60); // the old day is back on screen
    act(() => r.result.current.stop());
    expect(r.result.current.track.length).toBe(80);
    await waitFor(async () => expect(await storedLength()).toBe(80));
  });

  it('successful delete: only the new points remain', async () => {
    const r = await pending();
    let res = '';
    await act(async () => {
      const p = r.result.current.deleteTrackedDay(dateKey().replace('daily-activity-', ''));
      r.result.current.start();
      fixes(20, later(), 5000).forEach(r.b.emit);
      res = await p;
    });
    expect(res).toBe('deleted');
    act(() => r.result.current.stop());
    expect(r.result.current.track.length).toBe(20);
    await waitFor(async () => expect(await storedLength()).toBe(20));
  });

  it('Stop and page hide while the delete is pending lose nothing', async () => {
    const r = await pending();
    refuseDeletes();
    await act(async () => {
      const p = r.result.current.deleteTrackedDay(dateKey().replace('daily-activity-', ''));
      r.result.current.start();
      fixes(20, later(), 5000).forEach(r.b.emit);
      r.result.current.stop();
      hidden('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pagehide'));
      await p;
    });
    hidden('visible');
    await waitFor(async () => expect(await storedLength()).toBe(80));
  });

  it('Reset pressed while the delete is pending applies afterwards; later points are kept', async () => {
    const r = await pending();
    refuseDeletes();
    await act(async () => {
      const p = r.result.current.deleteTrackedDay(dateKey().replace('daily-activity-', ''));
      r.result.current.start();
      fixes(20, later(), 5000).forEach(r.b.emit);
      r.result.current.reset(); // the 20 points before the Reset are dropped on purpose
      r.result.current.start();
      fixes(10, later() + 100_000, 9000).forEach(r.b.emit);
      await p;
    });
    act(() => r.result.current.stop());
    // storage refused both deletes: the old day is kept, plus only the points after the Reset
    await waitFor(async () => expect(await storedLength()).toBe(70));
    expect(r.result.current.extraNotices).toContain(RESET_FAILED_MESSAGE);
  });

  it('midnight while the delete is pending: each point lands on its own date', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 50, 0) });
    const r = await pending();
    refuseDeletes();
    await act(async () => {
      const p = r.result.current.deleteTrackedDay('2026-12-06');
      r.result.current.start();
      fixes(5, Date.now() + 120_000, 5000).forEach(r.b.emit); // 23:52
      vi.setSystemTime(new Date(2026, 11, 7, 0, 2, 0));
      fixes(5, Date.now(), 6000).forEach(r.b.emit); // 00:02
      await p;
    });
    act(() => r.result.current.stop());
    await waitFor(async () => expect(await storedLength('daily-activity-2026-12-06')).toBe(65));
    await waitFor(async () => expect(await storedLength('daily-activity-2026-12-07')).toBe(5));
  });
});

describe('Reset that storage refuses', () => {
  it('tells the user, keeps the day, and keeps points recorded after the Reset', async () => {
    const r = setup();
    await ready(r);
    await recordedDay(r, Date.now());
    refuseDeletes();
    act(() => {
      r.result.current.reset();
      r.result.current.start();
      fixes(20, later(), 5000).forEach(r.b.emit);
    });
    await waitFor(() => expect(r.result.current.extraNotices).toContain(RESET_FAILED_MESSAGE));
    expect(r.result.current.track.length).toBeGreaterThan(60); // the old day is back on screen
    act(() => r.result.current.stop());
    await waitFor(async () => expect(await storedLength()).toBe(80));
  });

  it('a Reset that works shows no warning', async () => {
    const r = setup();
    await ready(r);
    await recordedDay(r, Date.now());
    act(() => r.result.current.reset());
    await waitFor(async () => expect(await loadDay(dateKey())).toEqual({ status: 'none' }));
    expect(r.result.current.extraNotices).not.toContain(RESET_FAILED_MESSAGE);
  });
});

describe('an older held copy never replaces a newer save', () => {
  it('skips the retry of an older copy when a newer save of the same day has been written', async () => {
    const UNREADABLE = '{"v":3,"ch":[[[1,2]]]}';
    const db = await getDayDb();
    await db.put('days', UNREADABLE, dateKey());
    const realPut = db.put.bind(db);
    let failAside = true;
    vi.spyOn(db, 'put').mockImplementation(((...a: Parameters<typeof realPut>) => {
      if (failAside && String(a[2]).includes('-unreadable-')) return Promise.reject(new Error('no space'));
      return realPut(...a);
    }) as typeof db.put);
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop()); // held (older copy: 30 points), because the record is blocked
    await wait(30);

    // The safe copy now works, but the day itself cannot be written yet: the older copy stays held.
    let failDays = true;
    const realStorePut = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
      if (failDays && !String(a[1]).includes('-unreadable-')) throw new DOMException('full', 'QuotaExceededError');
      return realStorePut.apply(this, a);
    });
    failAside = false;
    hidden('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(r.result.current.storageNotice).toBeNull());
    await wait(30);
    expect(r.result.current.extraNotices).toContain(HELD_MESSAGE);

    // A newer save is queued; then storage recovers, and a retry of the older copy is queued behind it.
    act(() => r.result.current.start());
    await wait(30);
    act(() => { fixes(10, Date.now() + 100_000, 9000).forEach(r.b.emit); });
    failDays = false;
    await act(async () => {
      hidden('hidden');
      document.dispatchEvent(new Event('visibilitychange')); // newer save (40 points) queued
      hidden('visible');
      document.dispatchEvent(new Event('visibilitychange')); // retry of the older copy queued behind it
    });
    await wait(150);
    expect(await storedLength()).toBeGreaterThan(30); // the newer save (not the older 30-point copy)
  });
});

describe('app update and recording', () => {
  function withUpdates(controlled = true) {
    const r = setup();
    const w = fakeWorker(controlled);
    const reload = vi.fn();
    const stop = startUpdateWatcher({
      container: w.container, reload, now: () => 1_000_000, storage: undefined, workerUrl: '/sw.js', scope: '/', pollMs: 10,
    });
    return { r, w, reload, stop };
  }

  it('an update while recording does not reload, and recording carries on', async () => {
    const { r, w, reload, stop } = withUpdates();
    await ready(r);
    act(() => r.result.current.start()); // recording, with nothing waiting to be saved yet
    w.takeOver();
    await wait(80);
    expect(reload).not.toHaveBeenCalled();
    expect(r.result.current.recording).toBe(true);
    act(() => { fixes(10, Date.now(), 400).forEach(r.b.emit); });
    expect(r.result.current.track.length).toBeGreaterThan(5); // recording carried on
    stop();
  });

  it('an update while idle reloads', async () => {
    const { r, w, reload, stop } = withUpdates();
    await ready(r);
    w.takeOver();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    stop();
  });

  it('the first install never reloads', async () => {
    const { r, w, reload, stop } = withUpdates(false);
    await ready(r);
    w.takeOver();
    await wait(80);
    expect(reload).not.toHaveBeenCalled();
    stop();
  });

  it('update, then Stop: reloads only after the day has been saved', async () => {
    const { r, w, reload, stop } = withUpdates();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    w.takeOver();
    // hold the save open
    const db = await getDayDb();
    let open!: () => void;
    const gate = new Promise<void>((res) => { open = res; });
    const realGet = db.get.bind(db);
    vi.spyOn(db, 'get').mockImplementation((async (...a: Parameters<typeof realGet>) => { await gate; return realGet(...a); }) as typeof db.get);
    act(() => r.result.current.stop());
    await wait(80);
    expect(reload).not.toHaveBeenCalled(); // stopped, but the save is still running
    open();
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(await storedLength()).toBe(30);
    stop();
  });

  it('a failed save after Stop keeps the update waiting until the save succeeds', async () => {
    const { r, w, reload, stop } = withUpdates();
    await ready(r);
    let failing = true;
    const real = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
      if (failing) throw new DOMException('full', 'QuotaExceededError');
      return real.apply(this, a);
    });
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    w.takeOver();
    await wait(120);
    expect(reload).not.toHaveBeenCalled(); // the day exists only in memory
    failing = false;
    hidden('hidden'); // the app retries the save when it is hidden
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    hidden('visible');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(await storedLength()).toBe(30);
    stop();
  });

  it('while an earlier saved day is still loading, an update waits', async () => {
    await saveDay(dateKey(), { track: fixes(30, Date.now() - 3_600_000).map((g) => ({ ...g, speed: 10 })), maxSpeed: 20, totalDistance: 290, maxSpeedPoint: null });
    const db = await getDayDb();
    let open!: () => void;
    const gate = new Promise<void>((res) => { open = res; });
    const realGet = db.get.bind(db);
    vi.spyOn(db, 'get').mockImplementation((async (...a: Parameters<typeof realGet>) => { await gate; return realGet(...a); }) as typeof db.get);
    const { r, w, reload, stop } = withUpdates();
    w.takeOver();
    await wait(80);
    expect(reload).not.toHaveBeenCalled();
    open();
    await ready(r);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    stop();
  });
});

describe('storage that fails or stops answering', () => {
  /** Runs the hook's interval callbacks of the given length by hand (no 30 s wait). */
  function captureIntervals() {
    const real = globalThis.setInterval;
    const live = new Map<unknown, () => void>();
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      const id = real(fn, ms, ...rest as []);
      if (ms === SAVE_INTERVAL_MS) live.set(id, fn);
      return id;
    }) as typeof setInterval);
    const realClear = globalThis.clearInterval;
    vi.spyOn(globalThis, 'clearInterval').mockImplementation(((id: never) => { live.delete(id); realClear(id); }) as typeof clearInterval);
    return () => live.forEach((fn) => fn());
  }

  it('a save that failed at Stop is retried on the timer, without hiding the app', async () => {
    const tick = captureIntervals();
    const r = setup();
    await ready(r);
    let failing = true;
    const real = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
      if (failing) throw new DOMException('full', 'QuotaExceededError');
      return real.apply(this, a);
    });
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    await waitFor(() => expect(r.result.current.saveError).not.toBeNull());
    expect(await storedLength()).toBe('none');
    failing = false;
    act(() => tick());
    await waitFor(async () => expect(await storedLength()).toBe(30));
    await waitFor(() => expect(r.result.current.saveError).toBeNull());
  });

  it('warns when storage does not answer a Reset, blocks updates, then keeps the new points', async () => {
    const r = setup();
    await ready(r);
    await recordedDay(r, Date.now());
    await waitFor(() => expect(isSafeToReload()).toBe(true));
    const db = await getDayDb();
    let open!: () => void;
    const gate = new Promise<void>((res) => { open = res; });
    // A save hangs, so the delete queued behind it gets no answer either.
    const realGet = db.get.bind(db);
    const get = vi.spyOn(db, 'get').mockImplementation((async (...a: Parameters<typeof realGet>) => { await gate; return realGet(...a); }) as typeof db.get);
    act(() => { r.result.current.start(); r.result.current.stop(); });
    await waitFor(() => expect(get).toHaveBeenCalled());
    act(() => {
      r.result.current.reset();
      r.result.current.start();
      fixes(20, later(), 5000).forEach(r.b.emit);
      r.result.current.stop();
    });
    expect(isSafeToReload()).toBe(false);
    await waitFor(() => expect(r.result.current.extraNotices).toContain(CLEAR_SLOW_MESSAGE), { timeout: LOAD_TIMEOUT_MS + 3000 });
    open();
    await waitFor(async () => expect(await storedLength()).toBe(20));
    expect(r.result.current.extraNotices).not.toContain(CLEAR_SLOW_MESSAGE);
  }, 20_000);

  it('a day held only in memory blocks updates', async () => {
    const db = await getDayDb();
    await db.put('days', '{"v":3,"ch":[[[1,2]]]}', dateKey()); // unreadable, and no safe copy can be made
    const realPut = db.put.bind(db);
    vi.spyOn(db, 'put').mockImplementation(((...a: Parameters<typeof realPut>) =>
      String(a[2]).includes('-unreadable-') ? Promise.reject(new Error('no space')) : realPut(...a)) as typeof db.put);
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    await waitFor(() => expect(r.result.current.extraNotices).toContain(HELD_MESSAGE));
    await wait(50); // nothing is queued or running any more: only the held copy is at risk
    expect(isSafeToReload()).toBe(false);
  });

  it('a refused Reset while recording keeps every point', async () => {
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(60, Date.now()).forEach(r.b.emit); });
    refuseDeletes();
    act(() => r.result.current.reset());
    await waitFor(() => expect(r.result.current.extraNotices).toContain(RESET_FAILED_MESSAGE));
    expect(r.result.current.track.length).toBe(60);
    await waitFor(async () => expect(await storedLength()).toBe(60));
  });
});
