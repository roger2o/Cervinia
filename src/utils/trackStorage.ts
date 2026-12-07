// Saving / loading one day's track.
//
// Days live in IndexedDB (own small database, one record per date key, value =
// the compact string below). localStorage is only read to migrate days saved
// by earlier versions; a localStorage copy is removed only after the copy in
// IndexedDB has been written successfully, in one transaction.
//
// Compact format (v: 3): each point is a short array of integers, delta-encoded
// against the previous point inside a chunk of CHUNK_SIZE points. A chunk starts
// from absolute values, so damage to one number can cost at most the rest of
// that chunk, never the whole day. Older formats (v2: one delta-encoded list;
// no `v`: plain objects) are still read.

import { openDB, type IDBPDatabase } from 'idb';
import { TrackProcessor, type SavedDay, type TrackPoint } from './trackProcessing';
import { DAY_KEY_RE, SUMMARY_VERSION, summariseDay, type DaySummary } from './daySummary';

export type { SavedDay };

export type SaveResult = { ok: true } | { ok: false; message: string };

export type LoadResult =
  | { status: 'none' }
  /** `keepAside` is set when a damaged original still needs a safe copy: saving must wait for it. */
  | { status: 'ok'; day: SavedDay; notice: string | null; keepAside?: string }
  /** The record cannot be read. `raw` is set when the safe copy could not be made yet. */
  | { status: 'unreadable'; notice: string; preserved: boolean; raw?: string }
  /** The read itself failed (not "no record"): retry, and do not save in the meantime. */
  | { status: 'error'; notice: string };

const COORD_SCALE = 1e6; // ~0.11 m
const ALT_SCALE = 10; // 0.1 m
const SPEED_SCALE = 10; // 0.1 km/h
const CHUNK_SIZE = 256;

type Row = [number, number, number, number | null, number, number] | [number, number, number, number | null, number, number, 1 | 2];
// [dLat, dLon, dTimestampMs, altitude*10 | null, accuracyM, speed*10, (break flag)]

interface Abs { lat: number; lon: number; ts: number }
const ZERO: Abs = { lat: 0, lon: 0, ts: 0 };

function toRow(p: TrackPoint, prev: Abs): Row {
  const row: Row = [
    Math.round(p.lat * COORD_SCALE) - prev.lat,
    Math.round(p.lon * COORD_SCALE) - prev.lon,
    Math.round(p.timestamp) - prev.ts,
    p.altitude == null ? null : Math.round(p.altitude * ALT_SCALE),
    Math.round(p.accuracy),
    Math.round(p.speed * SPEED_SCALE),
  ];
  return p.brk ? [...row, p.brk] as Row : row;
}

function fromRow(r: Row, prev: Abs): { p: TrackPoint; abs: Abs } {
  const abs = { lat: prev.lat + r[0], lon: prev.lon + r[1], ts: prev.ts + r[2] };
  const p: TrackPoint = {
    lat: abs.lat / COORD_SCALE,
    lon: abs.lon / COORD_SCALE,
    timestamp: abs.ts,
    altitude: r[3] == null ? null : r[3] / ALT_SCALE,
    accuracy: r[4],
    speed: r[5] / SPEED_SCALE,
  };
  if (r.length === 7 && (r[6] === 1 || r[6] === 2)) p.brk = r[6];
  return { p, abs };
}

export function encodeDay(day: SavedDay): string {
  const ch: Row[][] = [];
  let prev = ZERO;
  let chunk: Row[] = [];
  for (const p of day.track) {
    if (chunk.length === CHUNK_SIZE) { ch.push(chunk); chunk = []; prev = ZERO; }
    chunk.push(toRow(p, prev));
    prev = { lat: Math.round(p.lat * COORD_SCALE), lon: Math.round(p.lon * COORD_SCALE), ts: Math.round(p.timestamp) };
  }
  if (chunk.length) ch.push(chunk);
  return JSON.stringify({
    v: 3,
    ch,
    maxSpeed: Math.round(day.maxSpeed * SPEED_SCALE) / SPEED_SCALE,
    totalDistance: Math.round(day.totalDistance),
    maxSpeedPoint: day.maxSpeedPoint ? toRow(day.maxSpeedPoint, ZERO) : null,
    ...(day.recording ? { rec: true } : {}),
  });
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function isRow(r: unknown): r is Row {
  return (
    Array.isArray(r) && (r.length === 6 || r.length === 7) &&
    isNum(r[0]) && isNum(r[1]) && isNum(r[2]) &&
    (r[3] === null || isNum(r[3])) && isNum(r[4]) && isNum(r[5]) &&
    (r.length === 6 || r[6] === 1 || r[6] === 2)
  );
}

function sane(p: TrackPoint): boolean {
  return Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
}

function isLegacyPoint(p: unknown): p is TrackPoint {
  if (typeof p !== 'object' || p === null) return false;
  const o = p as Record<string, unknown>;
  return isNum(o.lat) && isNum(o.lon) && isNum(o.timestamp) &&
    (o.altitude === null || isNum(o.altitude)) && isNum(o.accuracy) && isNum(o.speed) && sane(o as unknown as TrackPoint);
}

/** Decode delta rows; stops at the first bad row (later deltas would be wrong). Returns points and rows lost. */
function decodeChunk(rows: unknown[], out: TrackPoint[]): number {
  let prev = ZERO;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!isRow(r)) return rows.length - i;
    const { p, abs } = fromRow(r, prev);
    if (!sane(p)) return rows.length - i;
    out.push(p);
    prev = abs;
  }
  return 0;
}

/**
 * Parse a stored day (any format). Skips damaged points instead of failing
 * the whole day; `skipped` says how many were lost. Returns null only when
 * nothing at all could be read from a record that had content.
 */
export function decodeDay(raw: string): SavedDay | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const o = data as Record<string, unknown>;
  const maxSpeed = isNum(o.maxSpeed) ? o.maxSpeed : 0;
  const totalDistance = isNum(o.totalDistance) ? o.totalDistance : 0;

  if (o.v === 3 || o.v === 2) {
    const chunks: unknown[][] = o.v === 3
      ? (Array.isArray(o.ch) && o.ch.every(Array.isArray) ? (o.ch as unknown[][]) : [])
      : (Array.isArray(o.pts) ? [o.pts as unknown[]] : []);
    if (o.v === 3 ? !Array.isArray(o.ch) : !Array.isArray(o.pts)) return null;
    const track: TrackPoint[] = [];
    let skipped = 0;
    let total = 0;
    for (const c of chunks) { total += c.length; skipped += decodeChunk(c, track); }
    if (total > 0 && track.length === 0) return null;
    const maxSpeedPoint = isRow(o.maxSpeedPoint) ? fromRow(o.maxSpeedPoint, ZERO).p : null;
    return { track, maxSpeed, totalDistance, maxSpeedPoint, skipped, inferBreaks: o.v === 2, recording: o.rec === true };
  }

  // Oldest format: { track: TrackPoint[], maxSpeed, totalDistance, maxSpeedPoint? }
  if (!Array.isArray(o.track)) return null;
  const track = o.track.filter(isLegacyPoint);
  if (o.track.length > 0 && track.length === 0) return null;
  return {
    track,
    maxSpeed,
    totalDistance,
    maxSpeedPoint: isLegacyPoint(o.maxSpeedPoint) ? o.maxSpeedPoint : null,
    skipped: o.track.length - track.length,
    inferBreaks: true,
  };
}

// ---- IndexedDB --------------------------------------------------------------

const DB_NAME = 'daily-activity';
const DB_VERSION = 2;
const STORE = 'days';
/** One small summary per day (same key as the day); see daySummary.ts. Version 2 of the database added it. */
const SUMMARY_STORE = 'summaries';
export const LEGACY_PREFIX = 'daily-activity-';

let dbPromise: Promise<IDBPDatabase> | null = null;

// ---- change notifications ---------------------------------------------------

const changeListeners = new Set<() => void>();

/** Called after a day or its summary was written or removed. Returns the unsubscribe function. */
export function onDaysChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

function emitDaysChanged(): void {
  for (const l of Array.from(changeListeners)) {
    try { l(); } catch { /* a listener must never break storage */ }
  }
}

// ---- blocked upgrade --------------------------------------------------------

let dbBlocked = false;
const blockedListeners = new Set<() => void>();
function setDbBlocked(v: boolean): void {
  if (dbBlocked === v) return;
  dbBlocked = v;
  for (const l of Array.from(blockedListeners)) { try { l(); } catch { /* ignore */ } }
}
/** True while an older open copy of the app is stopping the database from being upgraded. */
export function isDbBlocked(): boolean { return dbBlocked; }
export function onDbBlockedChange(listener: () => void): () => void {
  blockedListeners.add(listener);
  return () => { blockedListeners.delete(listener); };
}

/** Open (once) and return the days database. Rejects if IndexedDB is unavailable. */
export function getDayDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    const p: Promise<IDBPDatabase> = openDB(DB_NAME, DB_VERSION, {
      // Only ever ADDS a store: the days store and every record in it are left exactly as they are.
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        if (!db.objectStoreNames.contains(SUMMARY_STORE)) db.createObjectStore(SUMMARY_STORE);
      },
      // An older copy of the app still has the database open: the upgrade waits until it closes.
      blocked() { setDbBlocked(true); },
      // A later upgrade must never be stuck behind this connection.
      blocking() {
        if (dbPromise === p) dbPromise = null;
        void p.then((db) => db.close()).catch(() => {});
      },
      terminated() {
        if (dbPromise === p) dbPromise = null;
      },
    });
    dbPromise = p;
    p.then(() => setDbBlocked(false), () => { setDbBlocked(false); if (dbPromise === p) dbPromise = null; }); // allow a retry later
  }
  return dbPromise;
}

/** Close the cached connection (used by tests to delete the database). */
export async function closeDayDb(): Promise<void> {
  if (dbPromise) {
    const p = dbPromise;
    dbPromise = null;
    try { (await p).close(); } catch { /* ignore */ }
  }
}

function isQuotaError(e: unknown): boolean {
  return (
    e instanceof DOMException &&
    (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014)
  );
}

export const SAVE_FULL_MESSAGE =
  "Today's track could not be saved because the phone's storage for this app is full. Recording continues, but today's track will be lost if the app closes.";
export const SAVE_FAILED_MESSAGE =
  "Today's track could not be saved. Recording continues, but today's track will be lost if the app closes.";
export const UNREADABLE_MESSAGE =
  "Today's saved track could not be read. A copy of it has been kept aside, and recording starts a fresh day.";
export const UNREADABLE_NOT_KEPT_MESSAGE =
  "Today's saved track could not be read and a safe copy could not be made yet, so nothing new is being saved for today. Recording continues and the app keeps trying.";
export const READ_ERROR_MESSAGE =
  "Today's saved track can't be read right now. The app keeps trying. Recording continues, but nothing is saved until it can be read.";
export const PARTIAL_MESSAGE = (n: number, kept: boolean) =>
  `${n} damaged point${n === 1 ? '' : 's'} in today's saved track could not be read and ${n === 1 ? 'was' : 'were'} skipped. ` +
  (kept
    ? 'The original has been kept aside.'
    : 'A safe copy of the original could not be made yet, so nothing new is being saved for today. The app keeps trying.');

/**
 * Write an already-encoded day. Never throws; on failure the earlier copy is untouched.
 * The day and its summary are written in ONE transaction, so they cannot disagree.
 * Without a summary the old one is removed (it would describe an older version of the day)
 * and is rebuilt the next time the list is loaded.
 */
export async function saveEncodedDay(key: string, encoded: string, summary?: DaySummary): Promise<SaveResult> {
  let abortable: { abort(): void } | null = null;
  try {
    const db = await getDayDb();
    // The area is only known while the app has it selected: keep what an earlier save found.
    // Best effort and read BEFORE the transaction, so a failing read can never be mistaken
    // for a failed write (it would hide "storage is full" behind the generic message).
    let next = summary;
    if (next && !next.areaId) {
      try {
        const before = (await db.get(SUMMARY_STORE, key)) as DaySummary | undefined;
        if (before?.areaId) next = { ...next, areaId: before.areaId, areaName: before.areaName };
      } catch { /* no carry-over */ }
    }
    const tx = db.transaction([STORE, SUMMARY_STORE], 'readwrite');
    abortable = tx;
    const done = tx.done;
    done.catch(() => {}); // observed through Promise.all below; avoids a stray rejection if put throws first
    const days = tx.objectStore(STORE);
    const sums = tx.objectStore(SUMMARY_STORE);
    // Observed up front: if the transaction is rolled back, the requests still in flight reject.
    const guard = (p: Promise<unknown>) => { p.catch(() => {}); return p; };
    const ops: Promise<unknown>[] = [guard(days.put(encoded, key))];
    if (next) ops.push(guard(sums.put(next, key)));
    else ops.push(guard(sums.delete(key)));
    await Promise.all([...ops, done]);
    emitDaysChanged();
    return { ok: true };
  } catch (e) {
    // Roll back: if a later request failed, an earlier one must not commit on its own.
    try { abortable?.abort(); } catch { /* already finished */ }
    // The connection may be dead (the browser can close it): drop it so the
    // next attempt opens a fresh one.
    await closeDayDb();
    return { ok: false, message: isQuotaError(e) ? SAVE_FULL_MESSAGE : SAVE_FAILED_MESSAGE };
  }
}

export function saveDay(key: string, day: SavedDay): Promise<SaveResult> {
  return saveEncodedDay(key, encodeDay(day));
}

/**
 * Remove a day (and its summary) from IndexedDB and any readable old localStorage copy.
 * Never throws. Returns true only if the day is really gone: false means storage refused,
 * and the day is still there. An old copy that cannot be read is deliberately kept and is not a "day".
 */
export async function deleteDay(key: string, storage: Storage = localStorage): Promise<boolean> {
  let ok = true;
  try {
    // An old copy that cannot be read may be the only copy of the data: keep it.
    const raw = storage.getItem(key);
    if (raw && decodeDay(raw)) storage.removeItem(key);
  } catch { ok = false; }
  try {
    const tx = (await getDayDb()).transaction([STORE, SUMMARY_STORE], 'readwrite');
    await Promise.all([tx.objectStore(STORE).delete(key), tx.objectStore(SUMMARY_STORE).delete(key), tx.done]);
  } catch { ok = false; }
  emitDaysChanged();
  return ok;
}

function readLegacyRaw(key: string, storage: Storage): string | null {
  try { return storage.getItem(key); } catch { return null; }
}

function lastTs(d: SavedDay): number {
  return d.track.length ? d.track[d.track.length - 1].timestamp : 0;
}

/**
 * Move one localStorage day into IndexedDB. The check and the write happen in
 * ONE transaction, and the localStorage key is removed only after it commits.
 * Unreadable or unmovable entries are left in place.
 */
async function migrateOne(key: string, storage: Storage): Promise<boolean> {
  const raw = readLegacyRaw(key, storage);
  if (!raw) return false;
  const legacy = decodeDay(raw);
  if (!legacy || (legacy.skipped ?? 0) > 0) return false; // never convert a damaged copy; keep the original
  try {
    const db = await getDayDb();
    const tx = db.transaction([STORE, SUMMARY_STORE], 'readwrite');
    const store = tx.objectStore(STORE);
    const existingRaw = (await store.get(key)) as string | undefined;
    const existing = existingRaw ? decodeDay(existingRaw) : null;
    if (existingRaw && !existing) {
      await tx.done;
      return false; // an unreadable record is never overwritten
    }
    const covered =
      existing !== null &&
      existing.track.length >= legacy.track.length &&
      lastTs(existing) >= lastTs(legacy);
    if (!covered && existing && existing.track.length > legacy.track.length) {
      await tx.done;
      return false; // IndexedDB has more points; keep both rather than guess
    }
    if (!covered) {
      await store.put(encodeDay(legacy), key);
      await tx.objectStore(SUMMARY_STORE).delete(key); // rebuilt lazily for the new content
    }
    await tx.done;
    storage.removeItem(key);
    emitDaysChanged();
    return true;
  } catch {
    return false;
  }
}

/** Keep a copy of an unreadable record under a different key. Returns whether it was stored. */
export async function keepAside(key: string, raw: string): Promise<boolean> {
  try {
    const db = await getDayDb();
    await db.put(STORE, raw, `${key}-unreadable-${Date.now()}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Load a day. Primary source is IndexedDB; falls back to (and migrates) an old
 * localStorage copy. A record that cannot be read is never silently replaced:
 * it is copied aside and reported.
 */
export async function loadDay(key: string, storage: Storage = localStorage): Promise<LoadResult> {
  let idbRaw: string | undefined;
  try {
    const db = await getDayDb();
    idbRaw = (await db.get(STORE, key)) as string | undefined;
  } catch {
    // A failed read is NOT "no record": saving now could overwrite the real day.
    await closeDayDb();
    return { status: 'error', notice: READ_ERROR_MESSAGE };
  }

  if (idbRaw) {
    const day = decodeDay(idbRaw);
    if (day) {
      const skipped = day.skipped ?? 0;
      if (skipped > 0) {
        const kept = await keepAside(key, idbRaw);
        return { status: 'ok', day, notice: PARTIAL_MESSAGE(skipped, kept), ...(kept ? {} : { keepAside: idbRaw }) };
      }
      return { status: 'ok', day, notice: null };
    }
    const preserved = await keepAside(key, idbRaw);
    return preserved
      ? { status: 'unreadable', preserved, notice: UNREADABLE_MESSAGE }
      : { status: 'unreadable', preserved, notice: UNREADABLE_NOT_KEPT_MESSAGE, raw: idbRaw };
  }

  const legacyRaw = readLegacyRaw(key, storage);
  if (!legacyRaw) return { status: 'none' };
  const legacy = decodeDay(legacyRaw);
  if (!legacy) {
    // Left untouched in localStorage; a fresh day is recorded in IndexedDB.
    return { status: 'unreadable', preserved: true, notice: UNREADABLE_MESSAGE };
  }
  const moved = await migrateOne(key, storage);
  const skipped = legacy.skipped ?? 0;
  const notice = skipped > 0 && !moved ? PARTIAL_MESSAGE(skipped, true) : null; // the original stays in localStorage
  return { status: 'ok', day: legacy, notice };
}

/** Move every old `daily-activity-*` localStorage day into IndexedDB. Returns how many moved. */
export async function migrateLegacyDays(storage: Storage = localStorage): Promise<number> {
  const keys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(LEGACY_PREFIX)) keys.push(k);
    }
  } catch {
    return 0;
  }
  let moved = 0;
  for (const k of keys) if (await migrateOne(k, storage)) moved++;
  return moved;
}


// ---- summaries --------------------------------------------------------------

/**
 * Make sure a day has a current summary. Runs in one transaction that reads the
 * day, computes (synchronously, so the transaction stays open) and writes ONLY
 * the summary: the day's own record is never modified. Unreadable days are skipped.
 */
async function ensureSummary(db: IDBPDatabase, key: string): Promise<DaySummary | null> {
  const tx = db.transaction([STORE, SUMMARY_STORE], 'readwrite');
  const done = tx.done;
  done.catch(() => {});
  const sums = tx.objectStore(SUMMARY_STORE);
  const existing = (await sums.get(key)) as DaySummary | undefined;
  if (existing && existing.v === SUMMARY_VERSION) { await done; return existing; }
  const raw = (await tx.objectStore(STORE).get(key)) as string | undefined;
  const day = raw ? decodeDay(raw) : null;
  let built: DaySummary | null = null;
  if (day) {
    try { built = summariseDay(key, TrackProcessor.fromSaved(day)); } catch { built = null; }
  }
  if (built) {
    // Carry an area found by an earlier version, if any.
    if (existing?.areaId) built = { ...built, areaId: existing.areaId, areaName: existing.areaName };
    await sums.put(built, key);
  }
  await done;
  return built;
}

/**
 * The summaries of all saved days that had real movement, oldest first. Days
 * without a current summary (saved by an earlier version, or migrated) get one
 * built now, one day at a time. Never throws on an unreadable day: it is skipped.
 */
export async function loadDaySummaries(): Promise<DaySummary[]> {
  const db = await getDayDb();
  const keys = ((await db.getAllKeys(STORE)) as string[]).filter((k) => DAY_KEY_RE.test(k));
  const have = new Map<string, DaySummary>();
  for (const s of (await db.getAll(SUMMARY_STORE)) as DaySummary[]) have.set(s.key, s);
  const out: DaySummary[] = [];
  for (const key of keys) {
    let s: DaySummary | null | undefined = have.get(key);
    if (!s || s.v !== SUMMARY_VERSION) {
      try { s = await ensureSummary(db, key); } catch { s = null; }
    }
    if (s && s.meaningful) out.push(s);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
