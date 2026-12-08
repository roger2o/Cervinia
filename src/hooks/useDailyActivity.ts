import { useState, useCallback, useEffect, useRef } from 'react';
import type { GeoPosition } from './useGeolocation';
import { useWakeLock } from './useWakeLock';
import {
  TrackProcessor,
  type TrackPoint,
  type TrackSegment,
  type TrackSnapshot,
} from '../utils/trackProcessing';
import {
  deleteDay,
  encodeDay,
  getDayDb,
  keepAside,
  isDbBlocked,
  loadDay,
  onDbBlockedChange,
  migrateLegacyDays,
  READ_ERROR_MESSAGE,
  saveEncodedDay,
  type LoadResult,
} from '../utils/trackStorage';
import { summariseDay, type AreaHint, type DaySummary } from '../utils/daySummary';
import { registerReloadGuard } from '../utils/appUpdate';

export type { TrackPoint, TrackSegment };

/** How often the day is written to storage while recording. */
export const SAVE_INTERVAL_MS = 30_000;
/** If today's saved track has not loaded after this long, tell the user. */
export const LOAD_TIMEOUT_MS = 5_000;
/** A cached fix older than this (before Start was pressed) is not recorded. */
const STALE_FIX_MS = 5_000;

export const LOAD_SLOW_MESSAGE =
  "Today's saved track is taking a long time to load. Recording continues and new points are kept, but nothing is saved until it has loaded.";

export const HELD_MESSAGE =
  "A day's track could not be written to storage yet and is only held in memory. The app keeps trying; keep it open until this message goes away.";

export const RESET_FAILED_MESSAGE =
  "Storage refused to clear today's day, so the day was kept (nothing was lost) and anything recorded since is saved with it. Try Reset again later.";

export const CLEAR_SLOW_MESSAGE =
  "This phone's storage is not answering. New points are only held in memory and nothing can be saved yet. Keep the app open until this message goes away.";

export function dateKey(d: Date = new Date()): string {
  return `daily-activity-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface Options {
  gpsActive: boolean;
  startGps: () => void;
  /** Turns the GPS off; called on Stop to save battery. */
  stopGps?: () => void;
  /** Receives every GPS fix as it arrives (see useGeolocation). */
  subscribe: (listener: (pos: GeoPosition) => void) => () => void;
  /** The ski area currently selected; a day is credited to it only if the track lies inside it. */
  area?: AreaHint | null;
}

/** deleted; recording = today's day is being recorded; kept = a damaged record is deliberately kept; failed = storage refused. */
export type DeleteDayResult = 'deleted' | 'recording' | 'kept' | 'failed';

export const DB_BLOCKED_MESSAGE =
  'Close other open copies of this app (other tabs or windows). Saved days cannot be opened until they are closed.';

interface Held { encoded: string; summary?: DaySummary }

export function useDailyActivity({ gpsActive, startGps, stopGps, subscribe, area = null }: Options) {
  const [recording, setRecording] = useState(false);
  const [snap, setSnap] = useState<TrackSnapshot>(() => new TrackProcessor().snapshot());
  const [loaded, setLoaded] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadSlow, setLoadSlow] = useState(false);
  const [loadNotice, setLoadNotice] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [killedNotice, setKilledNotice] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [resetNotice, setResetNotice] = useState<string | null>(null);
  const [clearSlow, setClearSlow] = useState(false);
  const [dbBlocked, setDbBlocked] = useState(isDbBlocked);
  const [showOnMap, setShowOnMap] = useState(false);
  const [replayIndex, setReplayIndex] = useState(0);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);

  const areaRef = useRef<AreaHint | null>(area);
  useEffect(() => { areaRef.current = area; }, [area]);
  const processorRef = useRef(new TrackProcessor());
  const dayKeyRef = useRef(dateKey());
  const loadedRef = useRef(false);
  const loadTokenRef = useRef(0);
  const bufferRef = useRef<GeoPosition[]>([]);
  const recordingRef = useRef(false);
  const sessionStartPendingRef = useRef(false);
  /** Days whose saved record is unreadable and has no safe copy yet: key -> raw record. Saves for them wait. */
  const blockedRef = useRef(new Map<string, string>());
  /** The latest encoded save waiting for a blocked day to be unblocked. */
  const deferredRef = useRef(new Map<string, Held>());
  /** The previous session ended without Stop (the saved day says it was recording). Applied at the next Start. */
  const killedFlagRef = useRef(false);
  const lastAcceptedAtRef = useRef<number | null>(null);
  const writingRef = useRef(new Set<string>());
  const pendingResetRef = useRef(false);
  const loadAttemptRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFixAtRef = useRef<number | null>(null);
  const uiPausedRef = useRef(false);
  const publishedVersionRef = useRef(-1);
  /**
   * Per-date cancel counter: bumped only for the date being deleted or reset, so a failed
   * save of that date is not held (and retried) afterwards, while other dates' saves are untouched.
   */
  const cancelRef = useRef(new Map<string, number>());
  const cancelCount = (key: string) => cancelRef.current.get(key) ?? 0;
  const bumpCancel = (key: string) => { cancelRef.current.set(key, cancelCount(key) + 1); };
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Saves, retries and deletes queued or running; an app update waits until this is 0. */
  const inFlightRef = useRef(0);
  /** Always the latest rolloverIfNeeded (it is defined after the code that needs it). */
  const rolloverRef = useRef<() => boolean>(() => false);
  const startedAtRef = useRef<number | null>(null);
  const rafRef = useRef<number>(0);
  const replayStartRef = useRef<number>(0);
  const replayBaseIndexRef = useRef<number>(0);

  useEffect(() => onDbBlockedChange(() => setDbBlocked(isDbBlocked())), []);

  const { warning: wakeLockWarning } = useWakeLock(recording);
  const track = snap.track;

  /** Hand the current state to React (skipped while the UI is paused for pocket mode). */
  const publish = useCallback((force = false) => {
    if (uiPausedRef.current && !force) return;
    const p = processorRef.current;
    if (!force && p.version === publishedVersionRef.current) return;
    publishedVersionRef.current = p.version;
    setSnap(p.snapshot());
  }, []);

  /** Run a storage job after everything queued before it; never rejects the chain. */
  const enqueue = useCallback(<T,>(job: () => Promise<T>): Promise<T> => {
    inFlightRef.current++;
    const run = saveChainRef.current.then(job).finally(() => { inFlightRef.current--; });
    saveChainRef.current = run.then(() => undefined, () => undefined);
    return run;
  }, []);

  /**
   * Encode the day NOW (so the snapshot is consistent and, on page hide, work
   * starts immediately) and queue the write. Writes run strictly in order, so
   * an older save can never land after a newer one. The date key is captured
   * here, when the save is queued.
   */
  const syncHeld = useCallback(() => {
    setHeld(deferredRef.current.size > 0);
  }, []);

  const queueSave = useCallback((key: string, proc: TrackProcessor, force: boolean) => {
    if (!force && proc.version === proc.savedVersion) return;
    // `recording` is saved with the day: if the app is killed mid-recording, the
    // next Start knows the gap was not a Stop.
    const encoded = encodeDay({ ...proc.toSaved(), recording: recordingRef.current });
    proc.savedVersion = proc.version;
    // The summary is computed now, from the same state as the encoded day, and written with it.
    // If it cannot be computed the day is still saved (its summary is rebuilt later).
    let summary: DaySummary | undefined;
    try { summary = summariseDay(key, proc, areaRef.current); } catch { summary = undefined; }
    if (blockedRef.current.has(key)) {
      deferredRef.current.set(key, { encoded, summary }); // kept in memory until the unreadable record is safe
      syncHeld();
      return;
    }
    const cancelled = cancelCount(key);
    void enqueue(async () => {
      if (cancelled !== cancelCount(key)) return; // deleted or reset while this save was waiting
      const result = await saveEncodedDay(key, encoded, summary);
      if (cancelled !== cancelCount(key)) return; // this date was deleted or reset meanwhile
      if (result.ok) {
        deferredRef.current.delete(key);
        syncHeld();
        setSaveError(null);
      } else {
        setSaveError(result.message);
        if (key === dayKeyRef.current) {
          proc.savedVersion = -1; // dirty again: retried on the next interval
        } else {
          // An earlier day (after midnight): nothing else will retry it, so hold it in memory.
          deferredRef.current.set(key, { encoded, summary });
          syncHeld();
        }
      }
    });
  }, [syncHeld, enqueue]);

  /**
   * Housekeeping retries: make a safe copy of unreadable records (saves resume
   * when it works), and write any held-back day that is no longer blocked.
   * Held-back days stay in memory, and their warning stays, until written.
   */
  const retryAside = useCallback(() => {
    for (const [key, raw] of Array.from(blockedRef.current)) {
      void keepAside(key, raw).then((ok) => {
        if (!ok || !blockedRef.current.has(key)) return;
        blockedRef.current.delete(key);
        if (key === dayKeyRef.current) setLoadNotice(null);
        retryAside();
      });
    }
    for (const [key, held] of Array.from(deferredRef.current)) {
      if (blockedRef.current.has(key) || writingRef.current.has(key)) continue;
      writingRef.current.add(key);
      const cancelled = cancelCount(key);
      void enqueue(async () => {
        // Deleted while this retry was waiting, or replaced by a newer copy (a newer save of this
        // date succeeded or was held meanwhile): the older copy must never be written over it.
        if (cancelled !== cancelCount(key) || deferredRef.current.get(key) !== held) {
          writingRef.current.delete(key);
          return;
        }
        const result = await saveEncodedDay(key, held.encoded, held.summary);
        writingRef.current.delete(key);
        if (cancelled !== cancelCount(key)) return; // deleted meanwhile: nothing to track any more
        if (result.ok) {
          if (deferredRef.current.get(key) === held) deferredRef.current.delete(key);
          syncHeld();
          if (key === dayKeyRef.current) setSaveError(null);
        }
      });
    }
  }, [syncHeld, enqueue]);

  /** Clear the in-memory day (nothing is deleted from storage here). Returns the processor that was cleared. */
  const performReset = useCallback((key: string): TrackProcessor => {
    bumpCancel(key);
    deferredRef.current.delete(key);
    syncHeld();
    const old = processorRef.current;
    processorRef.current = new TrackProcessor();
    publish(true);
    setSaveError(null);
    setLoadNotice(null);
    setKilledNotice(null);
    killedFlagRef.current = false;
    setReplayIndex(0);
    setReplayPlaying(false);
    return old;
  }, [publish, syncHeld]);

  /**
   * A day is in memory and ready: apply a Start pressed meanwhile, merge the points received
   * meanwhile (never dropped), and save them. Used after a load and after a delete or reset.
   */
  const adoptDay = useCallback((key: string, wasRecording: boolean) => {
    const proc = processorRef.current;
    setLoaded(true);
    // If the saved day says it was still recording, the app was killed rather
    // than stopped: the gap since then is a real interruption, and the next
    // Start must not hide it.
    killedFlagRef.current = wasRecording;
    if (wasRecording && proc.track.length > 0) {
      const last = new Date(proc.track[proc.track.length - 1].timestamp);
      const hhmm = last.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setKilledNotice(`Recording stopped when the app closed at ${hhmm}.`);
    } else {
      setKilledNotice(null);
    }

    if (sessionStartPendingRef.current) {
      if (!killedFlagRef.current) proc.markSessionStart();
      killedFlagRef.current = false;
      setKilledNotice(null);
      sessionStartPendingRef.current = false;
    }
    // Fixes that arrived while waiting are merged, never dropped. If midnight passed meanwhile,
    // the ones after it belong to the new day and stay buffered for it.
    let buffered = bufferRef.current;
    bufferRef.current = [];
    if (key !== dateKey()) {
      bufferRef.current = buffered.filter((f) => dateKey(new Date(f.timestamp)) > key);
      buffered = buffered.filter((f) => dateKey(new Date(f.timestamp)) <= key);
    }
    for (const f of buffered) proc.addFix(f);
    if (buffered.length > 0 && !recordingRef.current) proc.endSession();
    if (buffered.length > 0) proc.savedVersion = -1; // has unsaved points
    publish(true);
    if (!recordingRef.current && proc.version !== proc.savedVersion) {
      queueSave(key, proc, true); // nothing else will save these before the app is closed
    }
    rolloverRef.current(); // no-op unless the date has changed meanwhile
  }, [publish, queueSave]);

  /**
   * Clear today's day AND delete its stored copy, safely. New points and a Start pressed while
   * storage is still answering wait in the same buffer as during loading, so nothing is saved
   * over a day that may still exist. When storage answers:
   *  - deleted: the buffered points start the new day;
   *  - refused: the old day is put back and the buffered points are added to it (nothing lost).
   * Returns whether the day is really gone. A record that could not be read is never deleted.
   */
  const clearToday = useCallback(async function clearToday(key: string): Promise<boolean> {
    const cleared = performReset(key);
    if (blockedRef.current.has(key)) {
      adoptDay(key, false);
      return true;
    }
    loadedRef.current = false; // the gate: fixes and Start are buffered until storage answers
    const slowTimer = setTimeout(() => setClearSlow(true), LOAD_TIMEOUT_MS);
    const gone = await enqueue(() => deleteDay(key));
    clearTimeout(slowTimer);
    setClearSlow(false);
    loadedRef.current = true;
    if (!gone) {
      cleared.endSession(); // a Reset while recording: keep its last, still unconfirmed points too
      cleared.savedVersion = -1; // written again with whatever is added to it
      processorRef.current = cleared;
    }
    if (pendingResetRef.current) {
      // Reset was pressed again while waiting: it applies to the day as it now stands.
      pendingResetRef.current = false;
      const again = await clearToday(key);
      setResetNotice(again ? null : RESET_FAILED_MESSAGE);
      return again;
    }
    adoptDay(key, false);
    return gone;
  }, [performReset, adoptDay, enqueue]);

  /** Reset: clear today's day and tell the user honestly if storage refused. */
  const resetToday = useCallback((key: string) => {
    void clearToday(key).then((gone) => setResetNotice(gone ? null : RESET_FAILED_MESSAGE));
  }, [clearToday]);

  const finishLoad = useCallback((result: Exclude<LoadResult, { status: 'error' }>, key: string) => {
    let proc: TrackProcessor;
    let notice: string | null = null;
    let wasRecording = false;
    if (result.status === 'ok') {
      proc = TrackProcessor.fromSaved(result.day);
      notice = result.notice;
      wasRecording = result.day.recording === true;
      if (result.keepAside) blockedRef.current.set(key, result.keepAside);
    } else if (result.status === 'unreadable') {
      proc = new TrackProcessor();
      notice = result.notice;
      if (!result.preserved && result.raw) blockedRef.current.set(key, result.raw);
    } else {
      proc = new TrackProcessor();
    }
    processorRef.current = proc;
    loadedRef.current = true;
    setLoaded(true);
    setLoadSlow(false);
    setLoadError(null);
    setLoadNotice(notice);

    // A Reset pressed while loading is applied FIRST, to the day that has just
    // been read; fixes recorded after it (e.g. after a Start) are merged once storage has answered.
    if (pendingResetRef.current) {
      pendingResetRef.current = false;
      setLoaded(false); // "loaded" again once the reset has been answered and the points merged
      resetToday(key);
      if (blockedRef.current.has(key)) setLoadNotice(notice);
      return;
    }
    adoptDay(key, wasRecording);
  }, [adoptDay, resetToday]);

  const beginLoad = useCallback((key: string) => {
    loadedRef.current = false;
    setLoaded(false);
    const token = ++loadTokenRef.current;
    const timer = setTimeout(() => {
      if (token === loadTokenRef.current && !loadedRef.current) setLoadSlow(true);
    }, LOAD_TIMEOUT_MS);
    void loadDay(key)
      .catch((): LoadResult => ({ status: 'error', notice: READ_ERROR_MESSAGE }))
      .then((result) => {
        clearTimeout(timer);
        if (token !== loadTokenRef.current) return;
        if (result.status === 'error') {
          // The read failed: keep retrying, and save nothing until it succeeds.
          setLoadError(result.notice);
          const delay = Math.min(30_000, 1000 * 2 ** loadAttemptRef.current++);
          retryTimerRef.current = setTimeout(() => beginLoad(key), delay);
          return;
        }
        loadAttemptRef.current = 0;
        finishLoad(result, key);
        void migrateLegacyDays().catch(() => {});
      });
  }, [finishLoad]);

  /**
   * If the local date has changed since the loaded day, save the old day under
   * its own date and start loading the new one. Returns true if that happened.
   */
  const rolloverIfNeeded = useCallback((): boolean => {
    if (!loadedRef.current) return false;
    const key = dateKey();
    if (key === dayKeyRef.current) return false;
    const old = processorRef.current;
    old.endSession();
    queueSave(dayKeyRef.current, old, false);
    dayKeyRef.current = key;
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    loadAttemptRef.current = 0;
    processorRef.current = new TrackProcessor();
    setReplayPlaying(false);
    setReplayIndex(0);
    publish(true);
    beginLoad(key);
    return true;
  }, [beginLoad, publish, queueSave]);

  useEffect(() => { rolloverRef.current = rolloverIfNeeded; }, [rolloverIfNeeded]);

  const saveNow = useCallback((force = false) => {
    if (!loadedRef.current) return;
    if (rolloverIfNeeded()) return;
    queueSave(dayKeyRef.current, processorRef.current, force);
  }, [queueSave, rolloverIfNeeded]);

  // Load today's day on mount (IndexedDB, or migrate an old localStorage copy).
  useEffect(() => {
    void getDayDb().catch(() => {}); // open early so page-hide saves can start instantly
    beginLoad(dayKeyRef.current);
    return () => {
      loadTokenRef.current++;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, [beginLoad]);

  // Receive GPS fixes.
  useEffect(() => {
    return subscribe((fix) => {
      if (!recordingRef.current) return;
      lastFixAtRef.current = Date.now();
      if (startedAtRef.current !== null && fix.timestamp < startedAtRef.current - STALE_FIX_MS) return;
      if (!loadedRef.current) {
        bufferRef.current.push(fix);
        lastAcceptedAtRef.current = Date.now();
        return;
      }
      if (rolloverIfNeeded()) {
        bufferRef.current.push(fix);
        lastAcceptedAtRef.current = Date.now();
        return;
      }
      const proc = processorRef.current;
      const before = proc.version;
      if (proc.addFix(fix) === 'ok') {
        if (proc.version !== before) lastAcceptedAtRef.current = Date.now();
        publish();
      }
    });
  }, [subscribe, publish, rolloverIfNeeded]);

  // Keep trying to make a safe copy of any unreadable record
  useEffect(() => {
    const id = setInterval(retryAside, SAVE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [retryAside]);

  // Save every 30 s while recording, and after Stop for as long as a failed save still needs retrying
  useEffect(() => {
    const id = setInterval(() => {
      const p = processorRef.current;
      if (recordingRef.current || p.version !== p.savedVersion) saveNow();
    }, SAVE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [recording, saveNow]); // `recording`: the 30 s are counted from Start

  // Save when the page is hidden or closed (and on unmount); check the date when it returns.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') saveNow();
      else {
        rolloverIfNeeded();
        retryAside();
      }
    };
    const onPageHide = () => saveNow();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      saveNow();
    };
  }, [saveNow, rolloverIfNeeded, retryAside]);

  /**
   * Whether the page may be reloaded for an app update right now: nothing is recording, nothing
   * is queued, running, buffered or held only in memory, and the saved day has loaded.
   * Read live (never cached), so it is exactly right when the update module asks.
   */
  const isSafeToReload = useCallback((): boolean => {
    const p = processorRef.current;
    return !recordingRef.current && loadedRef.current && !pendingResetRef.current &&
      !sessionStartPendingRef.current && bufferRef.current.length === 0 &&
      inFlightRef.current === 0 && deferredRef.current.size === 0 && p.version === p.savedVersion;
  }, []);
  useEffect(() => registerReloadGuard(isSafeToReload), [isSafeToReload]);

  // Replay animation
  useEffect(() => {
    if (!replayPlaying || track.length < 2) return;

    replayStartRef.current = performance.now();
    replayBaseIndexRef.current = replayIndex;

    const animate = (now: number) => {
      const elapsed = now - replayStartRef.current;
      const baseIdx = replayBaseIndexRef.current;
      const baseTime = track[baseIdx].timestamp;

      // Find the point whose timestamp matches the elapsed scaled time
      const targetTime = baseTime + elapsed * replaySpeed;
      let idx = baseIdx;
      while (idx < track.length - 1 && track[idx + 1].timestamp <= targetTime) {
        idx++;
      }

      setReplayIndex(idx);

      if (idx >= track.length - 1) {
        setReplayPlaying(false);
        return;
      }
      rafRef.current = requestAnimationFrame(animate);
    };

    rafRef.current = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafRef.current);
  }, [replayPlaying, replaySpeed]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useCallback(() => {
    rolloverIfNeeded();
    retryAside();
    if (!gpsActive) startGps();
    startedAtRef.current = Date.now();
    lastFixAtRef.current = Date.now();
    lastAcceptedAtRef.current = Date.now();
    recordingRef.current = true;
    setRecording(true);
    if (loadedRef.current) {
      // A previous session that ended without Stop keeps its gap as an interruption.
      if (!killedFlagRef.current) processorRef.current.markSessionStart();
      killedFlagRef.current = false;
      setKilledNotice(null);
    } else sessionStartPendingRef.current = true; // applied once the saved day has loaded
  }, [gpsActive, startGps, rolloverIfNeeded, retryAside]);

  const stop = useCallback(() => {
    retryAside();
    recordingRef.current = false;
    setRecording(false);
    if (loadedRef.current) {
      processorRef.current.endSession();
      publish();
      saveNow(true);
    }
    // Turn the GPS off to save battery; the held-back fixes were flushed above
    stopGps?.();
  }, [publish, saveNow, retryAside, stopGps]);

  /** Read-only snapshot for screens that must not re-render on every fix. */
  const getSummary = useCallback(() => ({
    startedAt: startedAtRef.current,
    lastFixAt: lastFixAtRef.current,
    lastAcceptedAt: lastAcceptedAtRef.current,
    totalDistance: processorRef.current.totalDistance,
    skiingDistance: processorRef.current.skiingDistance,
  }), []);

  /** Pocket mode: keep processing fixes but stop re-rendering the app for each one. */
  const setUiPaused = useCallback((paused: boolean) => {
    uiPausedRef.current = paused;
    if (!paused) publish(true);
  }, [publish]);

  const reset = useCallback(() => {
    recordingRef.current = false;
    setRecording(false);
    bufferRef.current = [];
    sessionStartPendingRef.current = false;
    if (!loadedRef.current) {
      // Today's saved day has not been read yet: do not delete what we cannot see.
      // The reset is carried out as soon as it has loaded.
      pendingResetRef.current = true;
      return;
    }
    resetToday(dayKeyRef.current);
  }, [resetToday]);

  /**
   * Delete a saved day (its recording and its summary) and say honestly what happened.
   * Today's day cannot be deleted while recording; when stopped, the in-memory day is cleared
   * first (so no save can bring it back) and put back, with anything recorded meanwhile, if storage refuses the delete.
   * A damaged record that is deliberately kept is never reported as deleted.
   */
  const deleteTrackedDay = useCallback(async (date: string): Promise<DeleteDayResult> => {
    rolloverIfNeeded(); // "today" may have moved on since the last fix
    const key = `daily-activity-${date}`;
    const isToday = key === dayKeyRef.current;
    if (isToday && recordingRef.current) return 'recording';
    if (blockedRef.current.has(key)) return 'kept';
    if (isToday && !loadedRef.current) return 'failed'; // not read yet: do not delete what cannot be seen
    if (isToday) return (await clearToday(key)) ? 'deleted' : 'failed';
    // Saves queued earlier finish first. An earlier day's unsaved copy is only let go, and
    // saves still waiting are only cancelled, once storage confirms the day is deleted.
    const gone = await enqueue(async () => {
      const ok = await deleteDay(key);
      if (ok) {
        bumpCancel(key);
        deferredRef.current.delete(key);
        syncHeld();
      }
      return ok;
    });
    return gone ? 'deleted' : 'failed';
  }, [rolloverIfNeeded, clearToday, enqueue, syncHeld]);

  const startReplay = useCallback(() => {
    if (track.length < 2) return;
    setReplayIndex(0);
    setReplayPlaying(true);
    setShowOnMap(true);
  }, [track.length]);

  const stopReplay = useCallback(() => {
    setReplayPlaying(false);
    cancelAnimationFrame(rafRef.current);
  }, []);

  const setReplaySpeedValue = useCallback((speed: number) => {
    setReplaySpeed(speed);
  }, []);

  const toggleShowOnMap = useCallback(() => {
    setShowOnMap((v) => !v);
  }, []);

  return {
    recording,
    track,
    maxSpeed: snap.maxSpeed,
    maxSpeedPoint: snap.maxSpeedPoint,
    totalDistance: snap.totalDistance,
    skiingDistance: snap.skiingDistance,
    interruptions: snap.interruptions,
    loaded,
    wakeLockWarning,
    saveError,
    storageNotice: dbBlocked ? DB_BLOCKED_MESSAGE : loadError ?? (loadSlow ? LOAD_SLOW_MESSAGE : loadNotice),
    /** Other warnings about storage: an earlier day still only in memory, and the killed-app notice. */
    extraNotices: [held ? HELD_MESSAGE : null, clearSlow ? CLEAR_SLOW_MESSAGE : null, resetNotice, killedNotice].filter((n): n is string => !!n),
    getSummary,
    setUiPaused,
    showOnMap,
    segments: snap.segments,
    replayIndex,
    replayPlaying,
    replaySpeed,
    start,
    stop,
    reset,
    deleteTrackedDay,
    startReplay,
    stopReplay,
    setReplaySpeed: setReplaySpeedValue,
    toggleShowOnMap,
  };
}
