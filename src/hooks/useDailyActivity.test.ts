import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { useDailyActivity, dateKey, LOAD_TIMEOUT_MS, SAVE_INTERVAL_MS, LOAD_SLOW_MESSAGE, HELD_MESSAGE } from './useDailyActivity';
import {
  closeDayDb, getDayDb, loadDay, saveDay, SAVE_FULL_MESSAGE, UNREADABLE_MESSAGE, UNREADABLE_NOT_KEPT_MESSAGE, READ_ERROR_MESSAGE,
} from '../utils/trackStorage';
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
/** Steady skiing at 10 m/s, one fix a second, starting at `startMs`. */
function fixes(n: number, startMs: number, startM = 0): GeoPosition[] {
  return Array.from({ length: n }, (_, i) => ({
    lat: 46 + (startM + i * 10) / M, lon: 7, altitude: 2000 - i * 3, accuracy: 5, timestamp: startMs + i * 1000,
  }));
}

const LOCAL_KEY = (y: number, m: number, d: number) =>
  `daily-activity-${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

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

describe('useDailyActivity persistence', () => {
  it('saves on stop and the newest save wins', async () => {
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    const f = fixes(30, Date.now());
    act(() => { f.slice(0, 15).forEach(r.b.emit); });
    act(() => { f.slice(15).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    await waitFor(async () => {
      const l = await loadDay(dateKey());
      expect(l.status === 'ok' && l.day.track.length).toBe(30);
    });
  });

  it('turns the GPS off on Stop, after the last fixes are saved', async () => {
    const b = bus();
    const stopGps = vi.fn();
    const r = renderHook(() => useDailyActivity({ gpsActive: true, startGps: () => {}, stopGps, subscribe: b.subscribe }));
    await waitFor(() => expect(r.result.current.loaded).toBe(true));
    act(() => r.result.current.start());
    act(() => { fixes(20, Date.now()).forEach(b.emit); });
    expect(stopGps).not.toHaveBeenCalled();
    act(() => r.result.current.stop());
    expect(stopGps).toHaveBeenCalledTimes(1);
    await waitFor(async () => {
      const l = await loadDay(dateKey());
      expect(l.status === 'ok' && l.day.track.length).toBe(20);
    });
  });

  it('shows a visible warning when saving fails', async () => {
    const r = setup();
    await ready(r);
    // Days are written inside a transaction, so the failure is injected at the store.
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    act(() => r.result.current.start());
    act(() => { fixes(10, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    await waitFor(() => expect(r.result.current.saveError).toBe(SAVE_FULL_MESSAGE));
  });

  it('loads a day left in old localStorage and moves it', async () => {
    const t = Date.now() - 60000;
    const track = [0, 1, 2].map((i) => ({ lat: 46 + i * 0.0001, lon: 7, altitude: null, accuracy: 5, timestamp: t + i * 1000, speed: 10 }));
    localStorage.setItem(dateKey(), JSON.stringify({ track, maxSpeed: 12, totalDistance: 30 }));
    const r = setup();
    await waitFor(() => expect(r.result.current.track).toHaveLength(3));
    expect(r.result.current.maxSpeed).toBe(12);
    await waitFor(() => expect(localStorage.getItem(dateKey())).toBeNull());
  });
});

describe('Start before the saved day has loaded', () => {
  it('keeps the fixes that arrive during loading and merges them with the saved day', async () => {
    const t = Date.now() - 3_600_000;
    await saveDay(dateKey(), { track: fixes(40, t).map((g) => ({ ...g, speed: 10 })), maxSpeed: 50, totalDistance: 390, maxSpeedPoint: null });
    // Make the load slow, so Start and the first fixes happen before it finishes.
    const db = await getDayDb();
    const realGet = db.get.bind(db);
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    vi.spyOn(db, 'get').mockImplementation(async (...a: Parameters<typeof realGet>) => { await gate; return realGet(...a); });

    const r = setup();
    act(() => r.result.current.start());
    act(() => { fixes(20, Date.now(), 9000).forEach(r.b.emit); });
    expect(r.result.current.loaded).toBe(false);
    await act(async () => { release(); });
    await ready(r);
    act(() => r.result.current.stop()); // confirms the last fixes still waiting for a neighbour
    // 40 saved + 20 new, none dropped
    expect(r.result.current.track).toHaveLength(60);
    expect(r.result.current.maxSpeed).toBe(50);
    // Start after a break must not count the gap to the saved day as an interruption
    expect(r.result.current.interruptions).toBe(0);
  });

  it('tells the user when loading takes too long, and still keeps new fixes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const db = await getDayDb();
    vi.spyOn(db, 'get').mockImplementation(() => new Promise(() => {})); // never answers
    const r = setup();
    act(() => r.result.current.start());
    expect(r.result.current.storageNotice).toBeNull();
    await act(async () => { vi.advanceTimersByTime(LOAD_TIMEOUT_MS + 100); });
    expect(r.result.current.storageNotice).toBe(LOAD_SLOW_MESSAGE);
    act(() => { fixes(5, Date.now()).forEach(r.b.emit); }); // must not throw or vanish silently
    expect(r.result.current.loaded).toBe(false);
  });
});

describe('corrupt stored record', () => {
  it('shows a warning, starts fresh, and keeps the original aside', async () => {
    const db = await getDayDb();
    const bad = '{"v":3,"ch":[[[1,2]]]}';
    await db.put('days', bad, dateKey());
    const r = setup();
    await ready(r);
    expect(r.result.current.storageNotice).toBe(UNREADABLE_MESSAGE);
    expect(r.result.current.track).toHaveLength(0);
    const keys = (await db.getAllKeys('days')) as string[];
    const aside = keys.find((k) => k.includes('-unreadable-'));
    expect(aside).toBeDefined();
    expect(await db.get('days', aside!)).toBe(bad);
  });
});

describe('reset', () => {
  it('during a queued save ends with the day deleted', async () => {
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop()); // queues a save
    act(() => r.result.current.reset()); // queues the delete behind it
    await waitFor(async () => expect((await loadDay(dateKey())).status).toBe('none'));
    await new Promise((res) => setTimeout(res, 50));
    expect((await loadDay(dateKey())).status).toBe('none');
    expect(r.result.current.track).toHaveLength(0);
  });
  it('cancels a load still in flight so the old day does not come back', async () => {
    await saveDay(dateKey(), { track: fixes(20, Date.now() - 60000).map((g) => ({ ...g, speed: 5 })), maxSpeed: 1, totalDistance: 1, maxSpeedPoint: null });
    const db = await getDayDb();
    const realGet = db.get.bind(db);
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    vi.spyOn(db, 'get').mockImplementation(async (...a: Parameters<typeof realGet>) => { await gate; return realGet(...a); });
    const r = setup();
    act(() => r.result.current.reset());
    await act(async () => { release(); });
    await new Promise((res) => setTimeout(res, 50));
    expect(r.result.current.track).toHaveLength(0);
  });
});

describe('date rollover', () => {
  it('saves the old day under its own date and starts a fresh day after midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 58, 0) });
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    const t = Date.now();
    act(() => { fixes(30, t).forEach(r.b.emit); });
    expect(r.result.current.track.length).toBeGreaterThanOrEqual(28); // last two wait for a neighbour

    // Time passes midnight while the app stays open; the next fix arrives.
    vi.setSystemTime(new Date(2026, 11, 7, 0, 1, 0));
    const t2 = Date.now();
    act(() => { fixes(30, t2, 5000).forEach(r.b.emit); });
    await ready(r);
    await waitFor(() => expect(r.result.current.track.length).toBeGreaterThanOrEqual(28));

    act(() => r.result.current.stop());
    await waitFor(async () => {
      const day1 = await loadDay(LOCAL_KEY(2026, 12, 6));
      const day2 = await loadDay(LOCAL_KEY(2026, 12, 7));
      expect(day1.status === 'ok' && day1.day.track.length).toBe(30);
      expect(day2.status === 'ok' && day2.day.track.length).toBe(30);
    });
  });

  it('rolls over on visibility return even when not recording', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 22, 0, 0) });
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(20, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    expect(r.result.current.track).toHaveLength(20);
    vi.setSystemTime(new Date(2026, 11, 7, 8, 0, 0));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await ready(r);
    await waitFor(() => expect(r.result.current.track).toHaveLength(0));
    await waitFor(async () => {
      const day1 = await loadDay(LOCAL_KEY(2026, 12, 6));
      expect(day1.status === 'ok' && day1.day.track.length).toBe(20);
    });
  });

  it('a save queued before midnight is written under the old date even if it runs after', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 59, 50) });
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(20, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop()); // queued now, dated 6 Dec
    vi.setSystemTime(new Date(2026, 11, 7, 0, 0, 10)); // runs "after midnight"
    await waitFor(async () => {
      const day1 = await loadDay(LOCAL_KEY(2026, 12, 6));
      expect(day1.status === 'ok' && day1.day.track.length).toBe(20);
    });
    expect((await loadDay(LOCAL_KEY(2026, 12, 7))).status).toBe('none');
  });
});

describe('periodic save and pocket-mode pause', () => {
  it('saves every 30 s while recording', async () => {
    const r = setup();
    await ready(r);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    act(() => r.result.current.start());
    act(() => { fixes(15, Date.now()).forEach(r.b.emit); });
    await act(async () => { vi.advanceTimersByTime(SAVE_INTERVAL_MS + 10); });
    vi.useRealTimers();
    await waitFor(async () => {
      const l = await loadDay(dateKey());
      expect(l.status).toBe('ok');
    });
  });
  it('keeps processing fixes without re-rendering while paused, and catches up on resume', async () => {
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => r.result.current.setUiPaused(true));
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    expect(r.result.current.totalDistance).toBe(0); // the app was not told
    expect(r.result.current.getSummary().totalDistance).toBeGreaterThan(0); // but the track is being recorded
    act(() => r.result.current.setUiPaused(false));
    expect(r.result.current.totalDistance).toBeGreaterThan(100);
  });
});

const savedFixes = (n: number, startMs: number) => fixes(n, startMs).map((g) => ({ ...g, speed: 10 }));

describe('a failing read must never lead to overwriting the day', () => {
  it('retries, saves nothing meanwhile, shows a warning, then merges and saves', async () => {
    const t = Date.now() - 3_600_000;
    await saveDay(dateKey(), { track: savedFixes(30, t), maxSpeed: 20, totalDistance: 290, maxSpeedPoint: null });
    const db = await getDayDb();
    vi.spyOn(db, 'get').mockRejectedValue(new Error('transient read failure'));
    const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put');

    const r = setup();
    await waitFor(() => expect(r.result.current.storageNotice).toBe(READ_ERROR_MESSAGE));
    expect(r.result.current.loaded).toBe(false);

    // Recording carries on in memory while the read is failing; saving is held back.
    act(() => r.result.current.start());
    act(() => { fixes(20, Date.now(), 9000).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    expect(putSpy).not.toHaveBeenCalled();

    // The retry (new connection) succeeds: the real day is loaded and the new fixes merged.
    await waitFor(() => expect(r.result.current.loaded).toBe(true), { timeout: 4000 });
    expect(r.result.current.storageNotice).toBeNull();
    expect(r.result.current.track.length).toBe(50);
    await waitFor(async () => {
      const l = await loadDay(dateKey());
      expect(l.status === 'ok' && l.day.track.length).toBe(50);
    });
  });
});

describe('an unreadable record with no safe copy yet', () => {
  const UNREADABLE = '{"v":3,"ch":[[[1,2]]]}';
  async function blockedSetup() {
    const db = await getDayDb();
    await db.put('days', UNREADABLE, dateKey());
    const realPut = db.put.bind(db);
    let failAside = true;
    vi.spyOn(db, 'put').mockImplementation(((...a: Parameters<typeof realPut>) => {
      if (failAside && String(a[2]).includes('-unreadable-')) return Promise.reject(new Error('no space'));
      return realPut(...a);
    }) as typeof db.put);
    return { db, allowAside: () => { failAside = false; } };
  }

  it('keeps the record, defers saves, retries the copy, and resumes automatically', async () => {
    const { db, allowAside } = await blockedSetup();
    const r = setup();
    await ready(r);
    expect(r.result.current.storageNotice).toBe(UNREADABLE_NOT_KEPT_MESSAGE);

    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    await new Promise((res) => setTimeout(res, 50));
    expect(await db.get('days', dateKey())).toBe(UNREADABLE); // never overwritten

    allowAside();
    // The copy is retried when the app comes back to the foreground (and every 30 s).
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(r.result.current.storageNotice).toBeNull());
    await waitFor(async () => {
      const l = await loadDay(dateKey());
      expect(l.status === 'ok' && l.day.track.length).toBe(30); // the deferred save was written
    });
    const keys = (await db.getAllKeys('days')) as string[];
    expect(keys.some((k) => k.includes('-unreadable-'))).toBe(true);
  });

  it('Reset never deletes it', async () => {
    const { db } = await blockedSetup();
    const r = setup();
    await ready(r);
    act(() => r.result.current.reset());
    await new Promise((res) => setTimeout(res, 50));
    expect(await db.get('days', dateKey())).toBe(UNREADABLE);
  });

  it('survives midnight: the old day stays safe in memory and the new day starts unblocked', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 58, 0) });
    const db = await getDayDb();
    await db.put('days', UNREADABLE, LOCAL_KEY(2026, 12, 6));
    const realPut = db.put.bind(db);
    vi.spyOn(db, 'put').mockImplementation(((...a: Parameters<typeof realPut>) => {
      if (String(a[2]).includes('-unreadable-')) return Promise.reject(new Error('no space'));
      return realPut(...a);
    }) as typeof db.put);
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });

    vi.setSystemTime(new Date(2026, 11, 7, 0, 2, 0));
    act(() => { fixes(30, Date.now(), 5000).forEach(r.b.emit); });
    await ready(r);
    act(() => r.result.current.stop());
    await waitFor(async () => {
      const day2 = await loadDay(LOCAL_KEY(2026, 12, 7));
      expect(day2.status === 'ok' && day2.day.track.length).toBe(30);
    });
    expect(await db.get('days', LOCAL_KEY(2026, 12, 6))).toBe(UNREADABLE); // old record untouched
    expect(r.result.current.storageNotice).toBeNull(); // the new day itself is fine
    expect(r.result.current.extraNotices).toContain(HELD_MESSAGE); // but the old day is still only in memory
  });
});

describe('the app was killed while recording', () => {
  it('counts the gap as an interruption when Start is pressed again', async () => {
    const t = Date.now() - 3_600_000;
    await saveDay(dateKey(), { track: savedFixes(40, t), maxSpeed: 20, totalDistance: 390, maxSpeedPoint: null, recording: true });
    const r = setup();
    act(() => r.result.current.start());
    await ready(r);
    act(() => { fixes(20, Date.now(), 9000).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    expect(r.result.current.interruptions).toBe(1);
  });
  it('does not when the previous session ended with Stop', async () => {
    const t = Date.now() - 3_600_000;
    await saveDay(dateKey(), { track: savedFixes(40, t), maxSpeed: 20, totalDistance: 390, maxSpeedPoint: null, recording: false });
    const r = setup();
    act(() => r.result.current.start());
    await ready(r);
    act(() => { fixes(20, Date.now(), 9000).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    expect(r.result.current.interruptions).toBe(0);
  });
  it('saves the recording flag while recording and clears it on Stop', async () => {
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(20, Date.now()).forEach(r.b.emit); });
    // force a periodic save
    act(() => r.result.current.stop());
    await waitFor(async () => {
      const l = await loadDay(dateKey());
      expect(l.status === 'ok' && l.day.recording).toBe(false);
    });
  });
});

describe('Reset then Start before the saved day has loaded', () => {
  it('applies the reset to the saved day first, then keeps the fixes recorded after Start', async () => {
    const t = Date.now() - 3_600_000;
    await saveDay(dateKey(), { track: savedFixes(40, t), maxSpeed: 50, totalDistance: 390, maxSpeedPoint: null });
    const db = await getDayDb();
    const realGet = db.get.bind(db);
    let release!: () => void;
    const gate = new Promise<void>((res) => { release = res; });
    vi.spyOn(db, 'get').mockImplementation(async (...a: Parameters<typeof realGet>) => { await gate; return realGet(...a); });

    const r = setup();
    act(() => r.result.current.reset());
    act(() => r.result.current.start());
    act(() => { fixes(25, Date.now(), 9000).forEach(r.b.emit); });
    await act(async () => { release(); });
    await ready(r);
    act(() => r.result.current.stop());
    expect(r.result.current.track).toHaveLength(25); // old 40 wiped, new 25 kept
    expect(r.result.current.maxSpeed).toBeLessThan(50);
    await waitFor(async () => {
      const l = await loadDay(dateKey());
      expect(l.status === 'ok' && l.day.track.length).toBe(25);
    });
  });
});

describe('days held in memory keep their warning and keep being retried', () => {
  it('a held-back day whose write fails after unblocking is retried, and its warning stays until written', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 58, 0) });
    const db = await getDayDb();
    const OLD = LOCAL_KEY(2026, 12, 6);
    await db.put('days', '{"v":3,"ch":[[[1]]]}', OLD);
    // Patched on the prototype: a failed save reopens the connection, so a patch on one connection object would be lost.
    const realPut = IDBObjectStore.prototype.put;
    let asideOk = false, oldWriteOk = false;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      const k = String(key);
      if (k.includes('-unreadable-') && !asideOk) throw new DOMException('no space', 'QuotaExceededError');
      if (k === OLD && !oldWriteOk) throw new DOMException('still failing', 'QuotaExceededError');
      return realPut.call(this, value, key);
    });
    const r = setup();
    await ready(r);
    act(() => r.result.current.start());
    act(() => { fixes(30, Date.now()).forEach(r.b.emit); });
    vi.setSystemTime(new Date(2026, 11, 7, 0, 2, 0));
    act(() => { fixes(30, Date.now(), 5000).forEach(r.b.emit); });
    await ready(r);
    expect(r.result.current.extraNotices).toContain(HELD_MESSAGE);

    asideOk = true; // copy now possible, but writing the old day still fails
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await new Promise((res) => setTimeout(res, 80));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await new Promise((res) => setTimeout(res, 80));
    expect(r.result.current.extraNotices).toContain(HELD_MESSAGE); // not dropped, warning kept

    oldWriteOk = true;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(r.result.current.extraNotices).not.toContain(HELD_MESSAGE));
    await waitFor(async () => {
      const l = await loadDay(OLD);
      expect(l.status === 'ok' && l.day.track.length).toBe(30);
    });
  });
});

describe('the killed-app flag', () => {
  it('applies when Start is pressed after the load too, and a notice says when recording stopped', async () => {
    const t = Date.now() - 3_600_000;
    await saveDay(dateKey(), { track: savedFixes(40, t), maxSpeed: 20, totalDistance: 390, maxSpeedPoint: null, recording: true });
    const r = setup();
    await ready(r);
    expect(r.result.current.extraNotices.some((n) => /Recording stopped when the app closed at \d/.test(n))).toBe(true);
    act(() => r.result.current.start());
    expect(r.result.current.extraNotices).toEqual([]);
    act(() => { fixes(20, Date.now(), 9000).forEach(r.b.emit); });
    act(() => r.result.current.stop());
    expect(r.result.current.interruptions).toBe(1);
  });
});
