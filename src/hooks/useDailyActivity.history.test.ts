import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { deleteDB } from 'idb';
import { useDailyActivity, dateKey, HELD_MESSAGE } from './useDailyActivity';
import { useHistory } from './useHistory';
import { closeDayDb, getDayDb, loadDay, loadDaySummaries, saveEncodedDay, encodeDay } from '../utils/trackStorage';
import { summariseDay } from '../utils/daySummary';
import { TrackProcessor } from '../utils/trackProcessing';
import { localDate } from '../utils/historyItems';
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
  const hook = renderHook(() => ({
    activity: useDailyActivity({ gpsActive: true, startGps: () => {}, subscribe: b.subscribe }),
    history: useHistory('area'),
  }));
  return { b, ...hook };
}
const today = () => localDate(new Date());

async function recordSession(r: ReturnType<typeof setup>, startMs: number, n = 60, startM = 0) {
  act(() => r.result.current.activity.start());
  act(() => { fixes(n, startMs, startM).forEach(r.b.emit); });
  act(() => r.result.current.activity.stop());
}

describe('tracked days in the history list', () => {
  it('appears after Stop, with real figures', async () => {
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    expect(r.result.current.history.items).toHaveLength(0);
    await recordSession(r, Date.now());
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    const d = r.result.current.history.days[0];
    expect(d.date).toBe(today());
    expect(d.totalDistance).toBeGreaterThan(300);
    expect(d.runs).toBe(1);
    expect(d.vertical).toBeGreaterThan(100);
    expect(r.result.current.history.items[0].kind).toBe('day');
  });

  it('several Start/Stop sessions in one day give one item that is updated, never duplicated', async () => {
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    const t0 = Date.now();
    await recordSession(r, t0, 60);
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    const first = r.result.current.history.days[0].totalDistance;
    await recordSession(r, t0 + 20 * 60_000, 60, 5000);
    await waitFor(() => expect(r.result.current.history.days[0].totalDistance).toBeGreaterThan(first * 1.5));
    expect(r.result.current.history.days).toHaveLength(1);
    expect(r.result.current.history.items.filter((i) => i.kind === 'day')).toHaveLength(1);
    expect(await loadDaySummaries()).toHaveLength(1);
  });

  it('is refreshed by a save made while still recording (app hidden)', async () => {
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    act(() => r.result.current.activity.start());
    act(() => { fixes(60, Date.now()).forEach(r.b.emit); });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('a saved past day that has no summary still appears', async () => {
    const db = await getDayDb();
    const proc = new TrackProcessor();
    const t = Date.UTC(2026, 10, 20, 9);
    for (const f of fixes(80, t)) proc.addFix(f);
    proc.endSession();
    await db.put('days', encodeDay(proc.toSaved()), 'daily-activity-2026-11-20');
    const r = setup();
    await waitFor(() => expect(r.result.current.history.days.map((d) => d.date)).toEqual(['2026-11-20']));
  });
});

describe('deleting a tracked day', () => {
  it("today's day cannot be deleted while recording", async () => {
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    act(() => r.result.current.activity.start());
    act(() => { fixes(60, Date.now()).forEach(r.b.emit); });
    let res = '';
    await act(async () => { res = await r.result.current.activity.deleteTrackedDay(today()); });
    expect(res).toBe('recording');
    expect(r.result.current.activity.recording).toBe(true);
    expect(r.result.current.activity.track.length).toBeGreaterThan(30);
  });

  it("deleting today's day when stopped deletes the recording and clears memory, so a later save cannot bring it back", async () => {
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    await recordSession(r, Date.now());
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    let res = '';
    await act(async () => { res = await r.result.current.activity.deleteTrackedDay(today()); });
    expect(res).toBe('deleted');
    expect(r.result.current.activity.track).toHaveLength(0);
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(0));
    expect((await loadDay(dateKey())).status).toBe('none');
    // page hide / unmount saves must not write the old day again
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('pagehide')); });
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await new Promise((res2) => setTimeout(res2, 100));
    expect((await loadDay(dateKey())).status).toBe('none');
    expect(await loadDaySummaries()).toEqual([]);
  });

  it('a past day is deleted with its summary', async () => {
    const proc = new TrackProcessor();
    for (const f of fixes(80, Date.UTC(2026, 10, 20, 9))) proc.addFix(f);
    proc.endSession();
    await saveEncodedDay('daily-activity-2026-11-20', encodeDay(proc.toSaved()), summariseDay('daily-activity-2026-11-20', proc));
    const r = setup();
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    await act(async () => { expect(await r.result.current.activity.deleteTrackedDay('2026-11-20')).toBe('deleted'); });
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(0));
    const db = await getDayDb();
    expect(await db.get('days', 'daily-activity-2026-11-20')).toBeUndefined();
    expect(await db.get('summaries', 'daily-activity-2026-11-20')).toBeUndefined();
  });

  it('Reset also removes the day from the list', async () => {
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    await recordSession(r, Date.now());
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    act(() => r.result.current.activity.reset());
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(0));
  });
});

describe('midnight', () => {
  it('the day that ended is listed under its own date after the date changes', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 58, 0) });
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    act(() => r.result.current.activity.start());
    act(() => { fixes(60, Date.now()).forEach(r.b.emit); });
    vi.setSystemTime(new Date(2026, 11, 7, 0, 2, 0));
    act(() => { fixes(60, Date.now(), 5000).forEach(r.b.emit); });
    act(() => r.result.current.activity.stop());
    await waitFor(() => expect(r.result.current.history.days.map((d) => d.date).sort()).toEqual(['2026-12-06', '2026-12-07']));
  });
});


describe('deleting around midnight and when storage refuses', () => {
  const YESTERDAY = 'daily-activity-2026-12-06';
  const hidden = (v: 'hidden' | 'visible') => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });

  /** Records past midnight with every write failing, so yesterday's save is in flight and fails. */
  async function pastMidnightWithFailingSaves() {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 58, 0) });
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    act(() => r.result.current.activity.start());
    act(() => { fixes(60, Date.now()).forEach(r.b.emit); });
    let failing = true;
    const real = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
      if (failing) throw new DOMException('full', 'QuotaExceededError');
      return real.apply(this, a);
    });
    vi.setSystemTime(new Date(2026, 11, 7, 0, 2, 0));
    act(() => { fixes(10, Date.now(), 5000).forEach(r.b.emit); }); // rollover: yesterday's save is queued and will fail
    return { r, allowWrites: () => { failing = false; } };
  }

  it('a deleted day does not come back when its failed save is retried', async () => {
    const { r, allowWrites } = await pastMidnightWithFailingSaves();
    let res = '';
    await act(async () => { res = await r.result.current.activity.deleteTrackedDay('2026-12-06'); });
    expect(res).toBe('deleted');
    await new Promise((x) => setTimeout(x, 50));
    expect(r.result.current.activity.extraNotices).not.toContain(HELD_MESSAGE);
    allowWrites();
    hidden('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await new Promise((x) => setTimeout(x, 100));
    expect((await loadDay(YESTERDAY)).status).toBe('none');
    expect((await loadDaySummaries()).map((d) => d.date)).not.toContain('2026-12-06');
  });

  it("resetting today does not drop yesterday's failed save: it stays held, warned about, and is retried", async () => {
    const { r, allowWrites } = await pastMidnightWithFailingSaves();
    act(() => r.result.current.activity.stop());
    act(() => r.result.current.activity.reset()); // today only
    await waitFor(() => expect(r.result.current.activity.extraNotices).toContain(HELD_MESSAGE));
    allowWrites();
    hidden('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(async () => { expect((await loadDay(YESTERDAY)).status).toBe('ok'); });
    await waitFor(() => expect(r.result.current.activity.extraNotices).not.toContain(HELD_MESSAGE));
  });

  it('when storage refuses to delete an unsaved earlier day, its points stay held, warned about, and are saved later', async () => {
    const { r, allowWrites } = await pastMidnightWithFailingSaves();
    const del = vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => { throw new DOMException('no', 'UnknownError'); });
    await act(async () => { expect(await r.result.current.activity.deleteTrackedDay('2026-12-06')).toBe('failed'); });
    expect(r.result.current.activity.extraNotices).toContain(HELD_MESSAGE);
    del.mockRestore();
    allowWrites();
    hidden('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(async () => {
      const l = await loadDay(YESTERDAY);
      expect(l.status === 'ok' && l.day.track.length).toBe(60);
    });
  });

  it('a refused delete that straddles midnight keeps the day under its own date, not the new one', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 58, 0) });
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    await recordSession(r, Date.now());
    await waitFor(async () => { expect((await loadDay(YESTERDAY)).status).toBe('ok'); });
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => { throw new DOMException('no', 'UnknownError'); });
    hidden('visible');
    await act(async () => {
      const pending = r.result.current.activity.deleteTrackedDay('2026-12-06');
      vi.setSystemTime(new Date(2026, 11, 7, 0, 1, 0));
      document.dispatchEvent(new Event('visibilitychange')); // the date changes while the delete is running
      expect(await pending).toBe('failed');
    });
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    expect(r.result.current.activity.track).toHaveLength(0);
    await waitFor(async () => {
      const l = await loadDay(YESTERDAY);
      expect(l.status === 'ok' && l.day.track.length).toBe(60);
    });
    expect((await loadDay('daily-activity-2026-12-07')).status).toBe('none');
  });

  it('a held day is written with its ski area name', async () => {
    const b = bus();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 6, 23, 58, 0) });
    const area = { id: 'cervinia', name: 'Cervinia', bbox: { south: 45, north: 47, west: 6, east: 8 } };
    const r = renderHook(() => useDailyActivity({ gpsActive: true, startGps: () => {}, subscribe: b.subscribe, area }));
    await waitFor(() => expect(r.result.current.loaded).toBe(true));
    act(() => r.result.current.start());
    act(() => { fixes(60, Date.now()).forEach(b.emit); });
    let failing = true;
    const real = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
      if (failing) throw new DOMException('full', 'QuotaExceededError');
      return real.apply(this, a);
    });
    vi.setSystemTime(new Date(2026, 11, 7, 0, 2, 0));
    act(() => { fixes(10, Date.now(), 5000).forEach(b.emit); });
    await waitFor(() => expect(r.result.current.extraNotices).toContain(HELD_MESSAGE));
    failing = false;
    hidden('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(async () => { expect(await (await getDayDb()).get('summaries', YESTERDAY)).toMatchObject({ areaName: 'Cervinia' }); });
  });

  it('when storage refuses the delete, the row and the in-memory day stay and the result says so', async () => {
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    await recordSession(r, Date.now());
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    const points = r.result.current.activity.track.length;
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => { throw new DOMException('no', 'UnknownError'); });
    let res = '';
    await act(async () => { res = await r.result.current.activity.deleteTrackedDay(today()); });
    expect(res).toBe('failed');
    expect(r.result.current.activity.track).toHaveLength(points);
    vi.restoreAllMocks();
    expect((await loadDay(dateKey())).status).toBe('ok');
    expect(await loadDaySummaries()).toHaveLength(1);
    // and it is saved again later rather than lost
    await act(async () => { expect(await r.result.current.activity.deleteTrackedDay(today())).toBe('deleted'); });
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(0));
  });

  it('a past day that storage refuses to delete is reported as failed and stays listed', async () => {
    const proc = new TrackProcessor();
    for (const f of fixes(80, Date.UTC(2026, 10, 20, 9))) proc.addFix(f);
    proc.endSession();
    await saveEncodedDay('daily-activity-2026-11-20', encodeDay(proc.toSaved()), summariseDay('daily-activity-2026-11-20', proc));
    const r = setup();
    await waitFor(() => expect(r.result.current.history.days).toHaveLength(1));
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(() => { throw new DOMException('no', 'UnknownError'); });
    await act(async () => { expect(await r.result.current.activity.deleteTrackedDay('2026-11-20')).toBe('failed'); });
    vi.restoreAllMocks();
    await new Promise((x) => setTimeout(x, 400));
    expect(r.result.current.history.days).toHaveLength(1);
  });

  it('a damaged day that is deliberately kept is never reported as deleted', async () => {
    const BAD = '{"v":3,"ch":[[[1,2]]]}';
    const db = await getDayDb();
    await db.put('days', BAD, dateKey());
    const realPut = db.put.bind(db);
    vi.spyOn(db, 'put').mockImplementation(((...a: Parameters<typeof realPut>) => {
      if (String(a[2]).includes('-unreadable-')) return Promise.reject(new Error('no space'));
      return realPut(...a);
    }) as typeof db.put);
    const r = setup();
    await waitFor(() => expect(r.result.current.activity.loaded).toBe(true));
    let res = '';
    await act(async () => { res = await r.result.current.activity.deleteTrackedDay(today()); });
    expect(res).toBe('kept');
    expect(await db.get('days', dateKey())).toBe(BAD);
  });
});
