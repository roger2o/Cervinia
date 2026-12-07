// A small summary of one tracked day, so History and Season Summary never have
// to decode a whole track. Everything here is pure: the numbers come from a
// TrackProcessor (which already knows which stretches were skiing) and the
// constants below are the only tuning knobs.

import { MAX_GAP_MS, haversineDistance, type TrackPoint, type TrackProcessor, type TrackSpan } from './trackProcessing';

/** Bump when the way a summary is computed changes: older summaries are then rebuilt lazily. */
export const SUMMARY_VERSION = 1;

/** Altitude is smoothed with a running median over this much time before drops are added up. */
export const ALT_SMOOTH_WINDOW_MS = 15_000;
/**
 * A reversal must exceed this (metres) to count as the skier going up again.
 * Phone altitude wanders by 3-5 m either side even when the skier is level (up to ~10 m
 * peak to peak); 8 m clears the usual wander (after smoothing) and costs at most ~8 m per
 * genuine uphill bump on a descent of hundreds of metres.
 */
export const DESCENT_HYSTERESIS_M = 8;
/** Two skiing stretches with no lift between them, separated by less than this, are one run (a fall, a rest, a wait). */
export const RUN_MERGE_GAP_MS = 120_000;
/**
 * Only a lift stretch at least this long separates two runs. Shorter "lift" stretches
 * are the classifier flickering while queueing, walking or pausing, not a ride.
 */
export const MIN_LIFT_RIDE_MS = 60_000;
/** A run needs at least this much skiing time ... */
export const MIN_RUN_DURATION_MS = 20_000;
/** ... and at least this much skied distance (metres), or it is GPS wobble and not counted. */
export const MIN_RUN_LENGTH_M = 100;
/** A day with less movement than this (metres) is not listed (phone left running, a walk to the car). */
export const MIN_MEANINGFUL_DISTANCE_M = 100;
/** Share of the track that must lie inside a ski area for the day to be attributed to it. */
export const AREA_MIN_SHARE = 0.5;
const AREA_SAMPLE_POINTS = 200;

export interface DaySummary {
  v: number;
  /** Storage key of the day (`daily-activity-YYYY-MM-DD`). */
  key: string;
  /** Local date, YYYY-MM-DD. */
  date: string;
  totalDistance: number; // m
  skiingDistance: number; // m
  /** Metres skied downhill, or null when the phone gave no usable altitude. */
  vertical: number | null;
  /** Recording time in ms, gaps (lock, lost signal, Stop to Start) excluded. */
  recordedMs: number;
  maxSpeed: number; // km/h
  runs: number;
  areaId?: string;
  areaName?: string;
  /** False for a day with no real movement: kept (so it is not recomputed) but never listed. */
  meaningful: boolean;
}

export interface AreaHint {
  id: string;
  name: string;
  bbox: { south: number; west: number; north: number; east: number };
}

export const DAY_KEY_RE = /^daily-activity-(\d{4}-\d{2}-\d{2})$/;

/** The date part of a day key, or null for anything else (e.g. `-unreadable-` copies). */
export function dateOfKey(key: string): string | null {
  const m = DAY_KEY_RE.exec(key);
  return m ? m[1] : null;
}

function median(values: number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/** Running median of the altitude samples (null samples skipped) over a centred time window. */
export function smoothAltitudes(points: { altitude: number | null; timestamp: number }[], windowMs = ALT_SMOOTH_WINDOW_MS): number[] {
  const samples = points.filter((p) => p.altitude !== null) as { altitude: number; timestamp: number }[];
  const out: number[] = [];
  const half = windowMs / 2;
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = samples[i].timestamp;
    while (samples[lo].timestamp < t - half) lo++;
    while (hi < samples.length && samples[hi].timestamp <= t + half) hi++;
    const win: number[] = [];
    for (let j = lo; j < hi; j++) win.push(samples[j].altitude);
    out.push(median(win));
  }
  return out;
}

/**
 * Total downhill in a series, ignoring wiggles smaller than `hysteresis`.
 * A descent only ends (and is banked) once the series has climbed back by more
 * than `hysteresis` from its lowest point, so noise around a level stretch adds nothing.
 */
export function descentWithHysteresis(alts: number[], hysteresis = DESCENT_HYSTERESIS_M): number {
  if (alts.length < 2) return 0;
  type Mode = 'unknown' | 'down' | 'up';
  let mode: Mode = 'unknown';
  let hi = alts[0];
  let lo = alts[0];
  let peak = alts[0];
  let trough = alts[0];
  let total = 0;
  for (let i = 1; i < alts.length; i++) {
    const v = alts[i];
    if (mode === 'unknown') {
      hi = Math.max(hi, v);
      lo = Math.min(lo, v);
      if (hi - v >= hysteresis) { mode = 'down'; peak = hi; trough = v; }
      else if (v - lo >= hysteresis) { mode = 'up'; peak = v; }
    } else if (mode === 'down') {
      if (v < trough) trough = v;
      else if (v - trough >= hysteresis) { total += peak - trough; mode = 'up'; peak = v; }
    } else if (v > peak) peak = v;
    else if (peak - v >= hysteresis) { mode = 'down'; trough = v; }
  }
  if (mode === 'down') total += peak - trough;
  return total;
}

/** Downhill in one stretch of the track; null when it has fewer than two altitude readings. */
export function spanVertical(track: TrackPoint[], span: { from: number; to: number }): number | null {
  const pts = track.slice(span.from, span.to + 1);
  const smooth = smoothAltitudes(pts);
  return smooth.length < 2 ? null : descentWithHysteresis(smooth);
}

interface Run { spans: TrackSpan[]; durationMs: number; lengthM: number }

/**
 * Group skiing stretches into runs. Stretches separated by less than
 * RUN_MERGE_GAP_MS with no lift in between are one run (a fall, a rest, a wait);
 * runs that are trivially short are dropped. `spans` are all classified stretches, lifts included.
 */
export function groupRuns(track: TrackPoint[], spans: readonly TrackSpan[]): { spans: TrackSpan[] }[] {
  const runs: Run[] = [];
  let cur: Run | null = null;
  let lastRunEnd = -1;
  let liftSince = false;
  for (const s of spans) {
    if (s.type === 'lift') {
      if (track[s.to].timestamp - track[s.from].timestamp >= MIN_LIFT_RIDE_MS) liftSince = true;
      continue;
    }
    let len = 0;
    for (let i = s.from + 1; i <= s.to; i++) len += haversineDistance(track[i - 1].lat, track[i - 1].lon, track[i].lat, track[i].lon);
    const dur = track[s.to].timestamp - track[s.from].timestamp;
    const gap = lastRunEnd >= 0 ? track[s.from].timestamp - track[lastRunEnd].timestamp : Infinity;
    if (cur && !liftSince && gap <= RUN_MERGE_GAP_MS) {
      cur.spans.push(s);
      cur.durationMs += dur;
      cur.lengthM += len;
    } else {
      if (cur) runs.push(cur);
      cur = { spans: [s], durationMs: dur, lengthM: len };
    }
    lastRunEnd = s.to;
    liftSince = false;
  }
  if (cur) runs.push(cur);
  return runs.filter((r) => r.durationMs >= MIN_RUN_DURATION_MS && r.lengthM >= MIN_RUN_LENGTH_M);
}

/** Recording time: the gaps between consecutive fixes, except across breaks and long silences. */
export function recordedTimeMs(track: TrackPoint[]): number {
  let ms = 0;
  for (let i = 1; i < track.length; i++) {
    const dt = track[i].timestamp - track[i - 1].timestamp;
    if (!track[i].brk && dt > 0 && dt <= MAX_GAP_MS) ms += dt;
  }
  return ms;
}

/** True when the phone gave altitude that actually varies (some phones report a fixed 0). */
function hasUsableAltitude(track: TrackPoint[]): boolean {
  let first: number | null = null;
  for (const p of track) {
    if (p.altitude === null) continue;
    if (first === null) first = p.altitude;
    else if (p.altitude !== first) return true;
  }
  return false;
}

/** The ski area a track belongs to: the hint, when most of the track lies inside it. */
export function areaForTrack(track: TrackPoint[], area: AreaHint | null | undefined): { id: string; name: string } | null {
  if (!area || track.length === 0) return null;
  const step = Math.max(1, Math.floor(track.length / AREA_SAMPLE_POINTS));
  let inside = 0;
  let n = 0;
  const b = area.bbox;
  for (let i = 0; i < track.length; i += step, n++) {
    const p = track[i];
    if (p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east) inside++;
  }
  return inside / n >= AREA_MIN_SHARE ? { id: area.id, name: area.name } : null;
}

/** Summarise a day. `key` is the storage key; the date is taken from it. */
export function summariseDay(key: string, proc: TrackProcessor, area?: AreaHint | null): DaySummary {
  const track = proc.track;
  const runs = groupRuns(track, proc.motionSpans());
  let vertical: number | null = null;
  if (hasUsableAltitude(track)) {
    vertical = 0;
    for (const r of runs) for (const s of r.spans) vertical += spanVertical(track, s) ?? 0;
    vertical = Math.round(vertical);
  }
  const a = areaForTrack(track, area);
  return {
    v: SUMMARY_VERSION,
    key,
    date: dateOfKey(key) ?? '',
    totalDistance: Math.round(proc.totalDistance),
    skiingDistance: Math.round(proc.skiingDistance),
    vertical,
    recordedMs: recordedTimeMs(track),
    maxSpeed: Math.round(proc.maxSpeed * 10) / 10,
    runs: runs.length,
    ...(a ? { areaId: a.id, areaName: a.name } : {}),
    meaningful: proc.totalDistance >= MIN_MEANINGFUL_DISTANCE_M,
  };
}
