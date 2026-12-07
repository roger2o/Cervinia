import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { deleteDB } from 'idb';
import {
  encodeDay, decodeDay, saveDay, loadDay, deleteDay, migrateLegacyDays, getDayDb, closeDayDb,
  SAVE_FULL_MESSAGE, SAVE_FAILED_MESSAGE, UNREADABLE_MESSAGE, UNREADABLE_NOT_KEPT_MESSAGE, READ_ERROR_MESSAGE, keepAside,
  type SavedDay, type LoadResult,
} from './trackStorage';
import type { TrackPoint } from './trackProcessing';

function pt(i: number, over: Partial<TrackPoint> = {}): TrackPoint {
  return {
    lat: 45.936123 + i * 0.000091,
    lon: 7.630456 + i * 0.000043,
    altitude: 2800 - i * 1.5,
    accuracy: 4,
    timestamp: 1_700_000_000_000 + i * 1000,
    speed: 31.4,
    ...over,
  };
}

function day(n: number): SavedDay {
  const track = Array.from({ length: n }, (_, i) => pt(i));
  return { track, maxSpeed: 61.3, totalDistance: 12345.6, maxSpeedPoint: track[Math.min(3, n - 1)] ?? null };
}

const oldFormat = (d: SavedDay, maxSpeed = 40) =>
  JSON.stringify({ track: d.track, maxSpeed, totalDistance: 900, maxSpeedPoint: d.track[2] ?? null });

const okDay = (r: LoadResult) => {
  if (r.status !== 'ok') throw new Error(`expected ok, got ${r.status}`);
  return r.day;
};

beforeEach(async () => {
  await closeDayDb();
  await deleteDB('daily-activity');
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('compact storage', () => {
  it('round-trips within the rounding precision, across chunk boundaries', () => {
    const d = day(600); // 3 chunks
    const back = decodeDay(encodeDay(d))!;
    expect(back.track).toHaveLength(600);
    back.track.forEach((p, i) => {
      expect(p.lat).toBeCloseTo(d.track[i].lat, 6);
      expect(p.lon).toBeCloseTo(d.track[i].lon, 6);
      expect(p.altitude!).toBeCloseTo(d.track[i].altitude!, 1);
      expect(p.timestamp).toBe(d.track[i].timestamp);
      expect(p.speed).toBeCloseTo(d.track[i].speed, 1);
    });
    expect(back.maxSpeed).toBeCloseTo(61.3, 1);
    expect(back.maxSpeedPoint!.timestamp).toBe(d.track[3].timestamp);
    expect(back.skipped).toBe(0);
    expect(back.inferBreaks).toBe(false);
  });
  it('keeps null altitude, break markers, and an empty day', () => {
    const d = day(5);
    d.track[1] = pt(1, { altitude: null });
    d.track[3] = pt(3, { brk: 1 });
    d.track[4] = pt(4, { brk: 2 });
    const back = decodeDay(encodeDay(d))!;
    expect(back.track[1].altitude).toBeNull();
    expect(back.track.map((p) => p.brk)).toEqual([undefined, undefined, undefined, 1, 2]);
    expect(decodeDay(encodeDay({ track: [], maxSpeed: 0, totalDistance: 0, maxSpeedPoint: null }))!.track).toEqual([]);
  });
  it('is much smaller than the old format', () => {
    const d = day(2000);
    const compact = encodeDay(d);
    expect(compact.length).toBeLessThan(oldFormat(d).length * 0.4);
    expect(compact.length / 2000 * 28_800).toBeLessThan(1_500_000);
  });
});

describe('damaged records', () => {
  it('skips the rest of a damaged chunk, keeping every other chunk', () => {
    const data = JSON.parse(encodeDay(day(600)));
    data.ch[1][10] = [1, 'x', 3]; // damage one row in chunk 2
    const back = decodeDay(JSON.stringify(data))!;
    expect(back.track).toHaveLength(600 - (256 - 10));
    expect(back.skipped).toBe(256 - 10);
  });
  it('skips individual bad points in the old object format', () => {
    const d = day(10);
    const raw = JSON.parse(oldFormat(d));
    raw.track[4].lat = null; // what JSON.stringify(NaN) writes
    const back = decodeDay(JSON.stringify(raw))!;
    expect(back.track).toHaveLength(9);
    expect(back.skipped).toBe(1);
  });
  it('returns null when nothing can be read', () => {
    expect(decodeDay('not json')).toBeNull();
    expect(decodeDay('{"v":3,"ch":[[[1,2]]]}')).toBeNull();
    expect(decodeDay('{"v":2,"pts":[[1,2]]}')).toBeNull();
    expect(decodeDay('{"track":"x"}')).toBeNull();
    expect(decodeDay('{"track":[{"lat":null}]}')).toBeNull();
    expect(decodeDay('null')).toBeNull();
  });
  it('a corrupt stored record is copied aside, reported, and never silently replaced', async () => {
    const db = await getDayDb();
    const bad = '{"v":3,"ch":[[[1,2]]]}';
    await db.put('days', bad, 'daily-activity-2026-12-06');
    const r = await loadDay('daily-activity-2026-12-06');
    expect(r).toEqual({ status: 'unreadable', preserved: true, notice: UNREADABLE_MESSAGE });
    const keys = (await db.getAllKeys('days')) as string[];
    const aside = keys.find((k) => k.startsWith('daily-activity-2026-12-06-unreadable-'));
    expect(aside).toBeDefined();
    expect(await db.get('days', aside!)).toBe(bad);
  });
  it('a partly damaged record loads what it can, keeps the original aside, and says so', async () => {
    const data = JSON.parse(encodeDay(day(300)));
    data.ch[0][5] = 'junk';
    const db = await getDayDb();
    await db.put('days', JSON.stringify(data), 'k');
    const r = await loadDay('k');
    expect(r.status).toBe('ok');
    if (r.status === 'ok') {
      expect(r.day.track).toHaveLength(5 + 44); // rest of chunk 1 lost, chunk 2 intact
      expect(r.notice).toMatch(/damaged/);
    }
    const keys = (await db.getAllKeys('days')) as string[];
    expect(keys.some((k) => String(k).startsWith('k-unreadable-'))).toBe(true);
  });
  it('reports "not preserved" when the copy cannot be kept', async () => {
    const db = await getDayDb();
    await db.put('days', '{"v":3,"ch":[[[1]]]}', 'k');
    vi.spyOn(db, 'put').mockRejectedValue(new Error('no'));
    const r = await loadDay('k');
    expect(r.status).toBe('unreadable');
    if (r.status === 'unreadable') expect(r.preserved).toBe(false);
  });
  it('an unreadable old localStorage record is left exactly where it is', async () => {
    localStorage.setItem('daily-activity-x', '{broken');
    const r = await loadDay('daily-activity-x');
    expect(r.status).toBe('unreadable');
    expect(localStorage.getItem('daily-activity-x')).toBe('{broken');
  });
});

describe('IndexedDB storage', () => {
  it('round-trips a day', async () => {
    expect(await saveDay('daily-activity-2026-12-06', day(20))).toEqual({ ok: true });
    const back = okDay(await loadDay('daily-activity-2026-12-06'));
    expect(back.track).toHaveLength(20);
    expect(back.totalDistance).toBe(12346);
  });
  it('returns none when nothing is saved', async () => {
    expect(await loadDay('daily-activity-2026-01-01')).toEqual({ status: 'none' });
  });
  it('later save replaces earlier one for the same date', async () => {
    await saveDay('k', day(3));
    await saveDay('k', day(9));
    expect(okDay(await loadDay('k')).track).toHaveLength(9);
  });
  it('deleteDay removes it from both stores', async () => {
    localStorage.setItem('daily-activity-x', oldFormat(day(3)));
    await saveDay('daily-activity-x', day(3));
    await deleteDay('daily-activity-x');
    expect(localStorage.getItem('daily-activity-x')).toBeNull();
    expect(await loadDay('daily-activity-x')).toEqual({ status: 'none' });
  });
});

describe('migrating old localStorage days', () => {
  it('loads an old-format day, copies it to IndexedDB, then removes the old key', async () => {
    const key = 'daily-activity-2026-12-06';
    localStorage.setItem(key, oldFormat(day(5)));
    const loaded = okDay(await loadDay(key));
    expect(loaded.track).toEqual(day(5).track);
    expect(loaded.inferBreaks).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
    const db = await getDayDb();
    expect(decodeDay((await db.get('days', key)) as string)!.track).toHaveLength(5);
  });
  it('also migrates a day saved in an older compact localStorage format (v2)', async () => {
    const key = 'daily-activity-2026-12-05';
    const d = day(7);
    let prev = { lat: 0, lon: 0, ts: 0 };
    const pts = d.track.map((p) => {
      const lat = Math.round(p.lat * 1e6), lon = Math.round(p.lon * 1e6), ts = p.timestamp;
      const row = [lat - prev.lat, lon - prev.lon, ts - prev.ts, Math.round(p.altitude! * 10), p.accuracy, Math.round(p.speed * 10)];
      prev = { lat, lon, ts };
      return row;
    });
    localStorage.setItem(key, JSON.stringify({ v: 2, pts, maxSpeed: 5, totalDistance: 9, maxSpeedPoint: null }));
    expect(okDay(await loadDay(key)).track).toHaveLength(7);
    expect(localStorage.getItem(key)).toBeNull();
    expect(okDay(await loadDay(key)).track).toHaveLength(7);
  });
  it('migrates every other daily-activity key and leaves unrelated keys alone', async () => {
    localStorage.setItem('daily-activity-2026-12-01', oldFormat(day(4)));
    localStorage.setItem('daily-activity-2026-12-02', encodeDay(day(6)));
    localStorage.setItem('something-else', 'keep');
    expect(await migrateLegacyDays()).toBe(2);
    expect(localStorage.getItem('daily-activity-2026-12-01')).toBeNull();
    expect(localStorage.getItem('daily-activity-2026-12-02')).toBeNull();
    expect(localStorage.getItem('something-else')).toBe('keep');
    expect(okDay(await loadDay('daily-activity-2026-12-01')).track).toHaveLength(4);
    expect(okDay(await loadDay('daily-activity-2026-12-02')).track).toHaveLength(6);
  });
  it('never removes the old copy when the IndexedDB write fails', async () => {
    const key = 'daily-activity-2026-12-03';
    localStorage.setItem(key, oldFormat(day(4)));
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(await migrateLegacyDays()).toBe(0);
    expect(localStorage.getItem(key)).not.toBeNull();
    expect(okDay(await loadDay(key)).track).toHaveLength(4); // still readable from the old copy
    expect(localStorage.getItem(key)).not.toBeNull();
  });
  it('checks and writes in a single transaction', async () => {
    const key = 'daily-activity-2026-12-03';
    localStorage.setItem(key, oldFormat(day(4)));
    const db = await getDayDb();
    const spy = vi.spyOn(db, 'transaction');
    await migrateLegacyDays();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toBe('readwrite');
  });
  it('leaves an unreadable entry in place', async () => {
    localStorage.setItem('daily-activity-2026-12-04', '{broken');
    expect(await migrateLegacyDays()).toBe(0);
    expect(localStorage.getItem('daily-activity-2026-12-04')).toBe('{broken');
  });
  it('leaves a partly damaged old day in place rather than converting it', async () => {
    const raw = JSON.parse(oldFormat(day(6)));
    raw.track[2].lat = null;
    localStorage.setItem('daily-activity-2026-12-04', JSON.stringify(raw));
    expect(await migrateLegacyDays()).toBe(0);
    expect(localStorage.getItem('daily-activity-2026-12-04')).not.toBeNull();
  });
  it('never overwrites an unreadable IndexedDB record with an old copy', async () => {
    const key = 'daily-activity-2026-12-06';
    const db = await getDayDb();
    await db.put('days', '{"v":3,"ch":[[[1]]]}', key);
    localStorage.setItem(key, oldFormat(day(5)));
    expect(await migrateLegacyDays()).toBe(0);
    expect(await db.get('days', key)).toBe('{"v":3,"ch":[[[1]]]}');
    expect(localStorage.getItem(key)).not.toBeNull();
  });
  it('does not overwrite a longer IndexedDB day with a shorter old copy', async () => {
    const key = 'daily-activity-2026-12-06';
    await saveDay(key, day(20));
    localStorage.setItem(key, oldFormat(day(5)));
    await migrateLegacyDays();
    expect(okDay(await loadDay(key)).track).toHaveLength(20);
    expect(localStorage.getItem(key)).toBeNull(); // IndexedDB already covers it
  });
  it('keeps the longer old copy when it has more data than IndexedDB', async () => {
    const key = 'daily-activity-2026-12-06';
    await saveDay(key, day(3));
    localStorage.setItem(key, oldFormat(day(12)));
    await migrateLegacyDays();
    expect(okDay(await loadDay(key)).track).toHaveLength(12);
    expect(localStorage.getItem(key)).toBeNull();
  });
});

describe('save failure reporting', () => {
  it('reports a full-storage error with a plain message', async () => {
    // Days are written inside a transaction, so the failure is injected at the store.
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect(await saveDay('k', day(3))).toEqual({ ok: false, message: SAVE_FULL_MESSAGE });
  });
  it('reports any other failure too', async () => {
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new Error('denied'); });
    expect(await saveDay('k', day(3))).toEqual({ ok: false, message: SAVE_FAILED_MESSAGE });
  });
  it('reports failure when IndexedDB cannot be opened', async () => {
    await closeDayDb();
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    expect(await saveDay('k', day(3))).toEqual({ ok: false, message: SAVE_FAILED_MESSAGE });
  });
  it('a failed save leaves the earlier saved copy untouched', async () => {
    await saveDay('k', day(3));
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    expect((await saveDay('k', day(10))).ok).toBe(false);
    vi.restoreAllMocks();
    expect(okDay(await loadDay('k')).track).toHaveLength(3);
  });
});

describe('read errors are not "no record"', () => {
  it('a failing read returns an error, not "none", so nothing can overwrite the real day', async () => {
    await saveDay('k', day(8));
    const db = await getDayDb();
    vi.spyOn(db, 'get').mockRejectedValue(new Error('transient'));
    expect(await loadDay('k')).toEqual({ status: 'error', notice: READ_ERROR_MESSAGE });
    vi.restoreAllMocks();
    // and the real record is still there and loads once reads work again
    expect(okDay(await loadDay('k')).track).toHaveLength(8);
  });
  it('an IndexedDB that cannot be opened is also an error (old copy stays put)', async () => {
    localStorage.setItem('daily-activity-x', oldFormat(day(4)));
    await closeDayDb();
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    expect((await loadDay('daily-activity-x')).status).toBe('error');
    expect(localStorage.getItem('daily-activity-x')).not.toBeNull();
  });
});

describe('keeping a copy aside', () => {
  it('a partly damaged record whose copy cannot be made says so and asks for it to be kept', async () => {
    const data = JSON.parse(encodeDay(day(300)));
    data.ch[0][5] = 'junk';
    const raw = JSON.stringify(data);
    const db = await getDayDb();
    await db.put('days', raw, 'k');
    const realPut = db.put.bind(db);
    vi.spyOn(db, 'put').mockImplementation(((...a: Parameters<typeof realPut>) => {
      if (String(a[2]).includes('-unreadable-')) return Promise.reject(new Error('no space'));
      return realPut(...a);
    }) as typeof db.put);
    const r = await loadDay('k');
    expect(r.status).toBe('ok');
    if (r.status === 'ok') {
      expect(r.keepAside).toBe(raw);
      expect(r.notice).not.toMatch(/has been kept aside/);
      expect(r.notice).toMatch(/could not be made yet/);
    }
  });
  it('an unreadable record whose copy fails reports not-kept, with the raw record to retry', async () => {
    const db = await getDayDb();
    await db.put('days', '{"v":3,"ch":[[[1]]]}', 'k');
    vi.spyOn(db, 'put').mockRejectedValue(new Error('no'));
    const r = await loadDay('k');
    expect(r).toMatchObject({ status: 'unreadable', preserved: false, notice: UNREADABLE_NOT_KEPT_MESSAGE, raw: '{"v":3,"ch":[[[1]]]}' });
  });
  it('keepAside works once the problem is gone', async () => {
    expect(await keepAside('k', 'raw')).toBe(true);
    const db = await getDayDb();
    const keys = (await db.getAllKeys('days')) as string[];
    expect(keys.some((x) => x.startsWith('k-unreadable-'))).toBe(true);
  });
});

describe('deleting never destroys an unreadable copy', () => {
  it('leaves an unreadable old localStorage record, and any aside copy', async () => {
    localStorage.setItem('daily-activity-x', '{broken');
    await keepAside('daily-activity-x', 'aside');
    await deleteDay('daily-activity-x');
    expect(localStorage.getItem('daily-activity-x')).toBe('{broken');
    const db = await getDayDb();
    expect(((await db.getAllKeys('days')) as string[]).some((k) => k.includes('-unreadable-'))).toBe(true);
  });
});

describe('connection and recording flag', () => {
  it('reopens the connection after a failed save', async () => {
    const before = await getDayDb();
    vi.spyOn(before, 'transaction').mockImplementation(() => { throw new Error('connection is closing'); });
    expect((await saveDay('k', day(3))).ok).toBe(false);
    vi.restoreAllMocks();
    const after = await getDayDb();
    expect(after).not.toBe(before);
    expect(await saveDay('k', day(3))).toEqual({ ok: true });
  });
  it('remembers that the app was still recording when the day was saved', async () => {
    expect(decodeDay(encodeDay({ ...day(3), recording: true }))!.recording).toBe(true);
    expect(decodeDay(encodeDay(day(3)))!.recording).toBe(false);
    expect(decodeDay(oldFormat(day(3)))!.recording).toBeFalsy();
  });
});
