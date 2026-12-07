import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { deleteDB, openDB } from 'idb';
import {
  encodeDay, saveDay, saveEncodedDay, deleteDay, loadDaySummaries, getDayDb, closeDayDb, keepAside, onDaysChanged, migrateLegacyDays, isDbBlocked, onDbBlockedChange,
} from './trackStorage';
import { summariseDay, SUMMARY_VERSION } from './daySummary';
import { TrackProcessor } from './trackProcessing';
import { drive, simulate, L, STANDARD_HARSH } from '../test/harshSim';

const K1 = 'daily-activity-2026-12-05';
const K2 = 'daily-activity-2026-12-06';

function skiDay(seed = 1, cycles = 2) {
  const legs = [];
  for (let i = 0; i < cycles; i++) legs.push(L.queue(2), L.chair(8), L.stand(20), L.run(150, 25, 55), L.stand(30));
  return drive(simulate(legs, { ...STANDARD_HARSH, seed }));
}

beforeEach(async () => {
  await closeDayDb();
  await deleteDB('daily-activity');
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('database upgrade', () => {
  it('keeps every existing day (and unreadable copies) when upgrading from version 1', async () => {
    const old = await openDB('daily-activity', 1, { upgrade(db) { db.createObjectStore('days'); } });
    const day = encodeDay(skiDay().toSaved());
    await old.put('days', day, K1);
    await old.put('days', 'garbage', `${K2}-unreadable-1`);
    old.close();

    const db = await getDayDb();
    expect(db.version).toBe(2);
    expect(Array.from(db.objectStoreNames).sort()).toEqual(['days', 'summaries']);
    expect(await db.get('days', K1)).toBe(day);
    expect(await db.get('days', `${K2}-unreadable-1`)).toBe('garbage');
  });
});

describe('an older open copy blocks the upgrade', () => {
  it('is reported while it lasts, and recovers with every day intact once that copy closes', async () => {
    const old = await openDB('daily-activity', 1, { upgrade(db) { db.createObjectStore('days'); } });
    const day = encodeDay(skiDay().toSaved());
    await old.put('days', day, K1);
    const changes = vi.fn();
    const off = onDbBlockedChange(changes);
    const opening = getDayDb(); // the old connection ignores the request to close
    await vi.waitFor(() => expect(isDbBlocked()).toBe(true));
    old.close();
    const db = await opening;
    expect(isDbBlocked()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
    off();
    expect(await db.get('days', K1)).toBe(day);
    expect(await loadDaySummaries()).toHaveLength(1);
  });
});

describe('summaries are written with the day', () => {
  it('saves day and summary together and tells listeners', async () => {
    const proc = skiDay();
    const summary = summariseDay(K1, proc);
    const changed = vi.fn();
    const off = onDaysChanged(changed);
    expect(await saveEncodedDay(K1, encodeDay(proc.toSaved()), summary)).toEqual({ ok: true });
    off();
    expect(changed).toHaveBeenCalledTimes(1);
    const db = await getDayDb();
    expect(await db.get('summaries', K1)).toEqual(summary);
    expect(summary.runs).toBe(2);
  });

  it('a failed write leaves neither a new day nor a new summary', async () => {
    const proc = skiDay();
    await saveEncodedDay(K1, encodeDay(proc.toSaved()), summariseDay(K1, proc));
    const db = await getDayDb();
    const before = { d: await db.get('days', K1), s: await db.get('summaries', K1) };
    const real = IDBObjectStore.prototype.put;
    let n = 0;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
      if (++n === 2) throw new DOMException('full', 'QuotaExceededError'); // the summary, after the day was queued
      return real.apply(this, a);
    });
    const r = await saveEncodedDay(K1, 'x', { ...summariseDay(K1, proc), runs: 99 });
    expect(r.ok).toBe(false);
    vi.restoreAllMocks();
    const db2 = await getDayDb();
    expect(await db2.get('days', K1)).toBe(before.d);
    expect(await db2.get('summaries', K1)).toEqual(before.s);
  });

  it('saving without a summary drops the old one so it cannot be stale', async () => {
    const proc = skiDay();
    await saveEncodedDay(K1, encodeDay(proc.toSaved()), summariseDay(K1, proc));
    await saveEncodedDay(K1, encodeDay(proc.toSaved()));
    expect(await (await getDayDb()).get('summaries', K1)).toBeUndefined();
    expect(await loadDaySummaries()).toHaveLength(1); // and it is rebuilt on demand
  });

  it("a failing area read cannot turn 'storage full' into the generic message", async () => {
    const proc = skiDay();
    const db = await getDayDb();
    vi.spyOn(db, 'get').mockRejectedValue(new Error('read trouble'));
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
    const r = await saveEncodedDay(K1, encodeDay(proc.toSaved()), summariseDay(K1, proc));
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/storage .* is full/) });
  });

  it('keeps the ski area an earlier save found', async () => {
    const proc = skiDay();
    const withArea = { ...summariseDay(K1, proc), areaId: 'cervinia', areaName: 'Cervinia' };
    await saveEncodedDay(K1, encodeDay(proc.toSaved()), withArea);
    await saveEncodedDay(K1, encodeDay(proc.toSaved()), summariseDay(K1, proc)); // no area this time
    expect(await (await getDayDb()).get('summaries', K1)).toMatchObject({ areaId: 'cervinia', areaName: 'Cervinia' });
  });
});

describe('days without a summary (older or migrated)', () => {
  it('are summarised on demand, the day record is never touched, and the summary is stored', async () => {
    const day = encodeDay(skiDay(2).toSaved());
    const db = await getDayDb();
    await db.put('days', day, K1);
    const list = await loadDaySummaries();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: K1, date: '2026-12-05', runs: 2, meaningful: true, v: SUMMARY_VERSION });
    expect(await db.get('days', K1)).toBe(day);
    expect(await db.get('summaries', K1)).toEqual(list[0]);
    // second time it is read, not rebuilt
    const spy = vi.spyOn(TrackProcessor, 'fromSaved');
    await loadDaySummaries();
    expect(spy).not.toHaveBeenCalled();
  });

  it('a summary from an older algorithm version is rebuilt', async () => {
    const proc = skiDay();
    await saveEncodedDay(K1, encodeDay(proc.toSaved()), { ...summariseDay(K1, proc), v: SUMMARY_VERSION - 1, runs: 77 });
    expect((await loadDaySummaries())[0].runs).toBe(2);
  });

  it('migrated localStorage days appear too', async () => {
    const proc = skiDay();
    const s = proc.toSaved();
    localStorage.setItem(K1, JSON.stringify({ track: s.track, maxSpeed: s.maxSpeed, totalDistance: s.totalDistance, maxSpeedPoint: null }));
    expect(await migrateLegacyDays()).toBe(1);
    expect((await loadDaySummaries()).map((d) => d.key)).toEqual([K1]);
  });

  it('unreadable records and aside copies are ignored and left exactly as they were', async () => {
    const db = await getDayDb();
    await db.put('days', '{"v":3,"ch":[[[1,2]]]}', K1);
    await keepAside(K2, 'aside');
    expect(await loadDaySummaries()).toEqual([]);
    expect(await db.get('days', K1)).toBe('{"v":3,"ch":[[[1,2]]]}');
    expect(((await db.getAllKeys('days')) as string[]).some((k) => k.includes('-unreadable-'))).toBe(true);
  });

  it('days with no meaningful movement are not listed', async () => {
    const quiet = drive(simulate([L.stand(300)], { ...STANDARD_HARSH, seed: 1 }));
    await saveEncodedDay(K1, encodeDay(quiet.toSaved()), summariseDay(K1, quiet));
    expect(await loadDaySummaries()).toEqual([]);
  });

  it('returns days oldest first', async () => {
    await saveDay(K2, skiDay(1).toSaved());
    await saveDay(K1, skiDay(2).toSaved());
    expect((await loadDaySummaries()).map((d) => d.date)).toEqual(['2026-12-05', '2026-12-06']);
  });
});

describe('deleting', () => {
  it('removes the day and its summary together', async () => {
    const proc = skiDay();
    await saveEncodedDay(K1, encodeDay(proc.toSaved()), summariseDay(K1, proc));
    const changed = vi.fn();
    const off = onDaysChanged(changed);
    expect(await deleteDay(K1)).toBe(true);
    off();
    const db = await getDayDb();
    expect(await db.get('days', K1)).toBeUndefined();
    expect(await db.get('summaries', K1)).toBeUndefined();
    expect(changed).toHaveBeenCalled();
  });
});
