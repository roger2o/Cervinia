// GPS track processing as one model, with no React and no storage so every
// rule is unit-testable.
//
//   raw fix
//     -> validation        (finite numbers, accuracy, time order)
//     -> ACCEPTANCE        (is this fix a believable continuation of the track?)
//     -> confirmed point
//     -> DERIVATION        (stationary / lift / run, distances, speed, segments)
//
// ACCEPTANCE never trusts a single fix:
//   * A fix is only confirmed after the fixes around it agree with it (a
//     Hampel-style check against the straight line between its neighbours, with
//     two fixes of look-ahead). The tolerance grows with reported accuracy and
//     with speed, so wide fast turns are not mistaken for outliers.
//   * The start of the day, or the first fix after a break, is not trusted
//     either: a new "chain" needs ANCHOR_CONFIRM_COUNT mutually consistent fixes
//     (consistent = a believable SPEED apart, however far). If the fixes that
//     disagree with the track agree with each other, the old anchor is
//     discarded (re-anchor) rather than rejecting good fixes for ever.
//   * A big jump is only a break when a long time also passed; a fast skier
//     with slow fixes (80 km/h, one fix every 10 s) is just a long step.
//
// DERIVATION works on confirmed points only, over short time windows and with
// the noise of the GPS in mind (accuracy-scaled thresholds):
//   * moving vs not from the displacement between the mean positions of the two
//     halves of the last ~16 s, which must beat both walking pace and the
//     reported accuracy (queues, standing and walking are not skiing),
//   * lift vs run from net climb over ~20 s of median altitude (any sustained
//     climb is a lift, however fast the cable car), falling back to speed,
//   * distance is summed between points at least ~2x the GPS accuracy apart, so
//     noise does not pile up while moving slowly,
//   * top speed = median of five consecutive window speeds, ignoring windows
//     with poor accuracy or an inconsistent halves (a position step), reduced
//     by the expected noise, and preferring the phone's Doppler speed when it is
//     present and agrees with the positions.
//
// Everything is incremental: confirming a point costs a few dozen operations
// however long the day is. TrackProcessor is deliberately mutable (the track
// array grows in place); snapshot() gives React a fresh object per change.

import type { GeoPosition } from '../hooks/useGeolocation';

export interface TrackPoint {
  lat: number;
  lon: number;
  altitude: number | null;
  accuracy: number;
  timestamp: number;
  speed: number; // km/h, chord over the last ~5 s of the same chain (0 when unknown)
  /**
   * Set on the first point of a continuous stretch: 1 = an interruption (signal
   * lost / long dropout, counted), 2 = a deliberate break that is not counted
   * (day start, Stop then Start, or a GPS re-anchor).
   */
  brk?: 1 | 2;
  // In-memory working values (not saved; rebuilt on load):
  /** Phone-reported (Doppler) speed in km/h, when it gave one. */
  dop?: number;
  /** Speed (km/h) used for top speed: a longer window when slow. */
  vtop?: number;
  /** The window behind `vtop` is trustworthy (good accuracy, no position step). */
  vq?: boolean;
  /** Same, with the looser accuracy limit (used only when no window meets the strict one). */
  vq2?: boolean;
}

export interface TrackSegment {
  points: [number, number][]; // [lat, lon] pairs
  type: 'lift' | 'run';
}

/** A stretch of the track classified as one kind of motion: point indices `from`..`to` inclusive. */
export interface TrackSpan {
  type: 'lift' | 'run';
  from: number;
  to: number;
}

export interface SavedDay {
  track: TrackPoint[];
  maxSpeed: number;
  totalDistance: number;
  maxSpeedPoint: TrackPoint | null;
  /** The app was still recording when this was saved (it was killed, not stopped). */
  recording?: boolean;
  /** Points that could not be read when the day was loaded. */
  skipped?: number;
  /** True when `track` has no break markers (older formats): infer them. */
  inferBreaks?: boolean;
}

// ---- Constants --------------------------------------------------------------

/** Fixes less accurate than this (metres) are dropped entirely. */
export const MAX_ACCURACY_M = 50;
/** A step implying more than this (km/h, after allowing for accuracy) is a GPS jump. */
export const MAX_PLAUSIBLE_SPEED_KMH = 130;
/** More than this between two fixes of a chain is an interruption. */
export const MAX_GAP_MS = 30_000;
/**
 * A step of more than MAX_BRIDGE_DISTANCE_M is only a break (no line drawn, no
 * distance) when at least this much time also passed. Faster than that it is
 * fast skiing with slow fixes, and is kept.
 */
export const MAX_BRIDGE_DISTANCE_M = 200;
export const BRIDGE_MIN_GAP_MS = 12_000;
/** ...and it must also be long compared with the recent fix cadence (this many times it). */
const BRIDGE_CADENCE_FACTOR = 3;
/** Within a new chain, fixes up to this far apart in time can still agree with each other. */
const CHAIN_GAP_MS = 60_000;
/** Fixes closer together than this are burst duplicates and are ignored. */
export const MIN_FIX_INTERVAL_MS = 400;
/** Reported accuracy of both fixes is allowed as slack in speed checks, up to this. */
const ACCURACY_SLACK_CAP_M = 30;

/** Mutually consistent fixes needed before a new chain (start / after a break) is trusted. */
export const ANCHOR_CONFIRM_COUNT = 4;
const MAX_CANDIDATE_CHAINS = 3;
/** Older reference fixes only count when they are this close in time to the new fix. */
const REFERENCE_LOOKBACK_MS = 3_000;
/** Hardest realistic change of velocity (m/s^2); bounds how far a fix can stray from where the track was heading. */
const MAX_ACCEL_MS2 = 5;
const PREDICT_MAX_BASE_S = 3;
const PREDICT_MIN_DT_S = 2;

/**
 * Outlier tolerance: a fix this far off the line between its neighbours is
 * dropped. It grows with the fix's reported accuracy and with speed (a wide
 * fast turn swings further off the straight line).
 */
export const OUTLIER_BASE_M = 10;
const OUTLIER_ACCURACY_FACTOR = 1.5;
const OUTLIER_SPEED_FACTOR = 0.5; // metres per (m/s)
/** Neighbours further apart in time than this cannot judge a fix (a curve is not a line). */
const OUTLIER_MAX_SPAN_MS = 8_000;

/** Speed is the chord over roughly this much recent track. */
export const SPEED_WINDOW_MS = 5_000;
/** Top speed is measured over this much track. */
const TOP_WINDOW_MS = 8_500;
/** Kept for callers: top speed needs at least this much track behind it. */
export const MIN_TOP_SPEED_WINDOW_MS = 3_000;
/** Windows whose end points are less accurate than this (m) cannot set top speed. */
const TOP_SPEED_MAX_ACCURACY_M = 10;
/** If fewer than TOP_SPEED_MIN_VALID windows pass that, windows up to this accuracy are used instead. */
const TOP_SPEED_FALLBACK_ACCURACY_M = 20;
/** The two halves of a window must agree to within this ratio (else it spans a position step). */
const HALVES_MIN_RATIO = 0.55;
const TOP_SPEED_MEDIAN_COUNT = 5;
const TOP_SPEED_MIN_VALID = 3;
/** Doppler counts as agreeing with the positions when at least this share of them. */
const DOPPLER_MIN_RATIO = 0.5;
const DOPPLER_MAX_OVER_RATIO = 1.3;
const DOPPLER_MAX_OVER_KMH = 3;

/** No classification until a chain has this much history. */
export const MIN_EVIDENCE_MS = 6_000;
const MOVE_WINDOW_MS = 16_000;
const MIN_WINDOW_POINTS = 6;
const MAX_WINDOW_POINTS = 60;
/** Mean-to-mean speed (m/s) to start / keep counting as moving. 1.8 m/s = 6.5 km/h: walking is not skiing. */
export const MOVE_START_MS = 1.8;
export const MOVE_STOP_MS = 1.3;
/** The displacement must also beat this many times the reported accuracy. */
const MOVE_ACCURACY_FACTOR = 2.0;

/** Distance is only added between points at least this far (and 2x accuracy) apart. */
const DIST_MIN_STEP_M = 6;
const DIST_ACCURACY_FACTOR = 2.0;

const CLIMB_WINDOW_MS = 20_000;
const CLIMB_SAMPLE_MS = 4_000;
const CLIMB_MIN_SPAN_MS = 8_000;
/** Net climb / descent rate (m/s) that decides lift vs run. */
export const CLIMB_THRESHOLD_MS = 0.4;
/** Once a lift, a lesser climb keeps it a lift. */
const CLIMB_KEEP_MS = 0.2;
/** On the flat or without altitude: at least this fast is skiing, not riding. */
export const FLAT_RUN_MIN_KMH = 25;
const NO_ALT_LIFT_MAX_KMH = 18;

/** Segments longer than this are split so drawing a live segment stays cheap. */
const MAX_SEGMENT_POINTS = 600;

// ---- Geometry ---------------------------------------------------------------

const M_PER_DEG = 111194.93;

export function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

interface Fix {
  lat: number;
  lon: number;
  altitude: number | null;
  accuracy: number;
  timestamp: number;
  dop?: number;
}

type Link = 'continuous' | 'break' | 'jump';

/**
 * How `b` (later) relates to `a`: believable continuation, a break, or a jump.
 * Only the time gap and the speed ceiling decide: however far apart two fixes
 * are, a believable speed means a continuation (fast skiing with slow fixes).
 */
function link(a: Fix, b: Fix, gapMs: number = MAX_GAP_MS): Link {
  const dt = b.timestamp - a.timestamp;
  if (dt > gapMs) return 'break';
  const d = haversineDistance(a.lat, a.lon, b.lat, b.lon);
  const slack = Math.min(a.accuracy + b.accuracy, ACCURACY_SLACK_CAP_M);
  const kmh = (Math.max(0, d - slack) / (dt / 1000)) * 3.6;
  if (kmh > MAX_PLAUSIBLE_SPEED_KMH) return 'jump';
  return 'continuous';
}

/**
 * Could `f` be reached from `ref`, given the velocity it had since `prev`?
 * Speed alone excuses a long jump after a few seconds (60 m in 3 s is only
 * 72 km/h); the prediction bound does not: a skier cannot swerve that far.
 */
function reachable(prev: Fix | null, ref: Fix, f: Fix): boolean {
  if (!prev) return true;
  const dtPrev = (ref.timestamp - prev.timestamp) / 1000;
  const dt = (f.timestamp - ref.timestamp) / 1000;
  // Over a second or so the speed ceiling already catches jumps; this is for the
  // 2-3 s stretch where it no longer does.
  if (dtPrev <= 0 || dtPrev > PREDICT_MAX_BASE_S || dt < PREDICT_MIN_DT_S) return true;
  const cos = Math.cos((ref.lat * Math.PI) / 180);
  const vx = ((ref.lon - prev.lon) * cos * M_PER_DEG) / dtPrev;
  const vy = ((ref.lat - prev.lat) * M_PER_DEG) / dtPrev;
  const ex = (f.lon - ref.lon) * cos * M_PER_DEG - vx * dt;
  const ey = (f.lat - ref.lat) * M_PER_DEG - vy * dt;
  const gate = OUTLIER_BASE_M + OUTLIER_ACCURACY_FACTOR * Math.max(ref.accuracy, f.accuracy) + 0.5 * MAX_ACCEL_MS2 * dt * dt;
  return Math.hypot(ex, ey) <= gate;
}

/**
 * How far `s` is from the straight line through r1 and r2, evaluated at s's
 * time (interpolation, or extrapolation when s is outside r1..r2). Returns 0
 * ("cannot judge") when the three fixes span too much time.
 */
function deviationFromLine(r1: Fix, r2: Fix, s: Fix): number {
  const t1 = r1.timestamp, t2 = r2.timestamp, ts = s.timestamp;
  if (t2 === t1) return 0;
  const span = Math.max(t1, t2, ts) - Math.min(t1, t2, ts);
  if (span > OUTLIER_MAX_SPAN_MS) return 0;
  const cos = Math.cos((r1.lat * Math.PI) / 180);
  const x2 = (r2.lon - r1.lon) * cos * M_PER_DEG;
  const y2 = (r2.lat - r1.lat) * M_PER_DEG;
  const xs = (s.lon - r1.lon) * cos * M_PER_DEG;
  const ys = (s.lat - r1.lat) * M_PER_DEG;
  const u = (ts - t1) / (t2 - t1);
  return Math.hypot(xs - u * x2, ys - u * y2);
}

/** Tolerance for fix `f` given the speed (m/s) of the track around it. */
const outlierThreshold = (f: Fix, speedMs: number) =>
  OUTLIER_BASE_M + OUTLIER_ACCURACY_FACTOR * f.accuracy + OUTLIER_SPEED_FACTOR * speedMs;

function speedBetween(a: Fix, b: Fix): number {
  const dt = (b.timestamp - a.timestamp) / 1000;
  return dt > 0 ? haversineDistance(a.lat, a.lon, b.lat, b.lon) / dt : 0;
}

function median(values: number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ---- Processor --------------------------------------------------------------

export type FixStatus = 'ok' | 'invalid' | 'poor-accuracy' | 'out-of-order' | 'too-soon';

type MotionState = 'unknown' | 'stationary' | 'lift' | 'run';

export interface TrackSnapshot {
  track: TrackPoint[];
  segments: TrackSegment[];
  maxSpeed: number;
  maxSpeedPoint: TrackPoint | null;
  totalDistance: number;
  skiingDistance: number;
  interruptions: number;
  version: number;
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export class TrackProcessor {
  /** Confirmed points; grows in place. */
  readonly track: TrackPoint[] = [];
  maxSpeed = 0;
  maxSpeedPoint: TrackPoint | null = null;
  totalDistance = 0;
  skiingDistance = 0;
  interruptions = 0;
  /** Bumped whenever a point is confirmed. */
  version = 0;
  /** Version last written to storage (owned by the caller). */
  savedVersion = 0;
  readonly stats = { outliers: 0, reanchors: 0 };

  // acceptance
  private queue: Fix[] = [];
  private candidates: Fix[][] = [];
  private lastTs = -Infinity;
  private sessionBreakPending = false;
  /** Cadence of the chain that was last trusted, until the track itself has enough history. */
  private cadenceHint = 0;

  // derivation
  private segments: TrackSegment[] = [];
  private spans: TrackSpan[] = [];
  private openSeg: TrackSegment | null = null;
  private chainStart = 0;
  private distAnchor = 0;
  private state: MotionState = 'unknown';
  private cached: TrackSnapshot | null = null;

  /** Rebuild a processor from a stored day (one pass, no copying). */
  static fromSaved(saved: SavedDay): TrackProcessor {
    const proc = new TrackProcessor();
    const pts = saved.track;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      let brk: 1 | 2 | null;
      if (i === 0) brk = 2;
      else if (saved.inferBreaks) {
        const l = link(pts[i - 1], p);
        const far = p.timestamp - pts[i - 1].timestamp >= BRIDGE_MIN_GAP_MS &&
          haversineDistance(pts[i - 1].lat, pts[i - 1].lon, p.lat, p.lon) > MAX_BRIDGE_DISTANCE_M;
        brk = l === 'break' || (l === 'continuous' && far) ? 1 : l === 'jump' ? 2 : null;
      } else brk = p.brk ?? null;
      proc.append(p, brk);
    }
    proc.totalDistance = saved.totalDistance;
    proc.maxSpeed = saved.maxSpeed;
    proc.maxSpeedPoint = saved.maxSpeedPoint;
    if (pts.length) proc.lastTs = pts[pts.length - 1].timestamp;
    proc.version = 0;
    proc.savedVersion = 0;
    proc.cached = null;
    return proc;
  }

  toSaved(): SavedDay {
    return {
      track: this.track,
      maxSpeed: this.maxSpeed,
      totalDistance: this.totalDistance,
      maxSpeedPoint: this.maxSpeedPoint,
    };
  }

  /** Offer one GPS fix. 'ok' means it entered the pipeline (it may still be dropped as an outlier). */
  addFix(pos: GeoPosition): FixStatus {
    if (
      !isNum(pos.lat) || !isNum(pos.lon) || !isNum(pos.timestamp) || !isNum(pos.accuracy) ||
      (pos.altitude != null && !isNum(pos.altitude)) ||
      Math.abs(pos.lat) > 90 || Math.abs(pos.lon) > 180 || pos.accuracy < 0
    ) return 'invalid';
    if (pos.accuracy > MAX_ACCURACY_M) return 'poor-accuracy';
    if (pos.timestamp <= this.lastTs) return 'out-of-order';
    if (pos.timestamp - this.lastTs < MIN_FIX_INTERVAL_MS) return 'too-soon';
    this.lastTs = pos.timestamp;

    const f: Fix = {
      lat: pos.lat, lon: pos.lon, altitude: pos.altitude ?? null,
      accuracy: pos.accuracy, timestamp: pos.timestamp,
    };
    // Doppler speed (m/s -> km/h) when the phone gave a believable one.
    if (isNum(pos.speed) && pos.speed >= 0 && pos.speed * 3.6 <= MAX_PLAUSIBLE_SPEED_KMH) f.dop = pos.speed * 3.6;
    this.ingest(f);
    return 'ok';
  }

  /** Call when the user presses Start: the next break is not an interruption. */
  markSessionStart(): void {
    this.endSession();
    this.sessionBreakPending = true;
  }

  /** Call on Stop / before saving a finished day: confirm what is waiting, forget doubtful fixes. */
  endSession(): void {
    this.flushQueue();
    this.candidates = [];
  }

  snapshot(): TrackSnapshot {
    if (this.cached && this.cached.version === this.version) return this.cached;
    const segments = this.segments.slice();
    if (this.openSeg) {
      segments[segments.length - 1] = { type: this.openSeg.type, points: this.openSeg.points.slice() };
    }
    this.cached = {
      track: this.track,
      segments,
      maxSpeed: this.maxSpeed,
      maxSpeedPoint: this.maxSpeedPoint,
      totalDistance: this.totalDistance,
      skiingDistance: this.skiingDistance,
      interruptions: this.interruptions,
      version: this.version,
    };
    return this.cached;
  }

  // ---- acceptance -----------------------------------------------------------

  private lastConfirmed(): Fix | null {
    return this.track.length ? this.track[this.track.length - 1] : null;
  }

  private ingest(f: Fix): void {
    const p = this.lastConfirmed();
    // Two or more fixes that agree with each other but not with the track, and
    // this one agrees with them: that is a better explanation than a loose
    // match with the (older) track.
    for (const chain of this.candidates) {
      const tail = chain[chain.length - 1];
      if (chain.length >= 2 && f.timestamp - tail.timestamp <= REFERENCE_LOOKBACK_MS && link(tail, f, CHAIN_GAP_MS) === 'continuous') {
        this.addCandidate(f);
        return;
      }
    }
    let continuous = false;
    if (p) {
      // Judged against the newest fix before it; older ones are only consulted
      // when they are close in time (a spike among the newest must not make a
      // good fix look like a jump, but a long baseline would excuse a real one).
      const before = this.track.length >= 2 ? this.track[this.track.length - 2] : null;
      const refs: Fix[] = [p, ...this.queue];
      const gapLimit = this.gapLimit();
      for (let i = refs.length - 1; i >= 0 && !continuous; i--) {
        if (i < refs.length - 1 && f.timestamp - refs[i].timestamp > REFERENCE_LOOKBACK_MS) break;
        const prev = i > 0 ? refs[i - 1] : before;
        continuous = link(refs[i], f, gapLimit) === 'continuous' && reachable(prev, refs[i], f);
      }
    }
    if (continuous) {
      this.candidates = [];
      this.queue.push(f);
      this.decide();
    } else {
      this.addCandidate(f);
    }
  }

  /** With P, C1, C2, N known: confirm or drop C1. Lag is two fixes. */
  private decide(): void {
    while (this.queue.length >= 3) {
      const p = this.lastConfirmed();
      const [c1, c2, n] = this.queue;
      this.queue.shift();
      if (p) {
        const thr = outlierThreshold(c1, speedBetween(p, c2));
        // Judged by its direct neighbour AND by skipping that neighbour, so one
        // bad neighbour cannot get a good fix dropped.
        const viaNext = deviationFromLine(p, c2, c1);
        const viaSkip = deviationFromLine(p, n, c1);
        if (viaNext > thr && viaSkip > thr) {
          this.stats.outliers++;
          continue;
        }
      }
      this.confirm(c1, null);
    }
  }

  private addCandidate(f: Fix): void {
    for (const chain of this.candidates) {
      if (link(chain[chain.length - 1], f, CHAIN_GAP_MS) === 'continuous') {
        chain.push(f);
        if (chain.length >= ANCHOR_CONFIRM_COUNT) this.commitChain(chain);
        return;
      }
    }
    this.candidates.push([f]);
    if (this.candidates.length > MAX_CANDIDATE_CHAINS) this.candidates.shift();
  }

  /** A chain of mutually consistent fixes won: it becomes the new anchor. */
  private commitChain(chain: Fix[]): void {
    this.flushQueue();
    this.candidates = [];
    const pts = chain.slice();
    const intervals = pts.slice(1).map((f, i) => f.timestamp - pts[i].timestamp);
    this.cadenceHint = median(intervals);

    // The first fix of a chain has no earlier neighbour. It is judged against
    // the line through the fixes after it, in two ways (skipping the next one
    // too), and dropped only if both say it is off.
    if (pts.length >= 4) {
      const thr = outlierThreshold(pts[0], speedBetween(pts[1], pts[2]));
      if (
        deviationFromLine(pts[1], pts[2], pts[0]) > thr &&
        deviationFromLine(pts[2], pts[3], pts[0]) > thr
      ) {
        pts.shift();
        this.stats.outliers++;
      }
    }

    const first = pts[0];
    const p = this.lastConfirmed();
    let brk: 1 | 2 | null;
    if (!p) brk = 2;
    else {
      const l = link(p, first, this.gapLimit());
      if (l === 'continuous') brk = null;
      else if (this.sessionBreakPending) brk = 2;
      else brk = l === 'break' ? 1 : 2;
      if (l === 'jump') this.stats.reanchors++;
    }
    this.sessionBreakPending = false;

    this.confirm(first, brk);
    this.queue = pts.slice(1);
  }

  private flushQueue(): void {
    const q = this.queue;
    this.queue = [];
    for (const f of q) this.confirm(f, null);
  }

  /** Typical interval (ms) between the last few confirmed fixes of this chain; 0 if not known yet. */
  private recentCadenceMs(): number {
    const track = this.track;
    const gaps: number[] = [];
    for (let i = track.length - 1; i > 0 && gaps.length < 6; i--) {
      const g = track[i].timestamp - track[i - 1].timestamp;
      if (g <= CHAIN_GAP_MS) gaps.push(g); // a long silence says nothing about the cadence
    }
    return gaps.length >= 3 ? median(gaps) : this.cadenceHint;
  }

  /** How long a silence may last before it is a break: 30 s, or longer when fixes are slow anyway (up to 60 s). */
  private gapLimit(): number {
    return Math.min(CHAIN_GAP_MS, Math.max(MAX_GAP_MS, BRIDGE_CADENCE_FACTOR * this.recentCadenceMs()));
  }

  private confirm(f: Fix, brk: 1 | 2 | null): void {
    const prev = this.lastConfirmed();
    if (brk === null && prev) {
      // A long jump is a dropout (no line drawn, no distance) only if the silence
      // was also long compared with how often fixes normally arrive.
      const dt = f.timestamp - prev.timestamp;
      if (
        dt >= Math.max(BRIDGE_MIN_GAP_MS, BRIDGE_CADENCE_FACTOR * this.recentCadenceMs()) &&
        haversineDistance(prev.lat, prev.lon, f.lat, f.lon) > MAX_BRIDGE_DISTANCE_M
      ) brk = this.sessionBreakPending ? 2 : 1;
    }
    this.sessionBreakPending = false;
    const p: TrackPoint = {
      lat: f.lat, lon: f.lon, altitude: f.altitude, accuracy: f.accuracy, timestamp: f.timestamp, speed: 0,
    };
    if (f.dop !== undefined) p.dop = f.dop;
    this.append(p, brk);
  }

  // ---- derivation -----------------------------------------------------------

  private append(p: TrackPoint, brk: 1 | 2 | null): void {
    const track = this.track;
    const k = track.length;
    if (brk) p.brk = brk; else delete p.brk;
    track.push(p);
    this.version++;

    if (k === 0 || brk) {
      this.chainStart = k;
      this.distAnchor = k;
      this.openSeg = null;
      this.state = 'unknown';
      p.speed = 0;
      if (brk === 1) this.interruptions++;
      return;
    }

    this.measureSpeed(k);
    const wasUnknown = this.state === 'unknown';
    const state = this.classify(k);
    if (state === 'lift' || state === 'run') {
      // The first seconds of a chain have no verdict yet; once there is one,
      // they get it too (so a break does not lose its first few seconds).
      const from = wasUnknown ? this.chainStart + 1 : k;
      if (wasUnknown) this.distAnchor = this.chainStart;
      for (let i = from; i <= k; i++) {
        this.addDistance(i, state);
        this.extendSegment(track[i - 1], track[i], state);
        this.extendSpan(i, state);
      }
      if (state === 'run') this.updateTopSpeed(k);
    } else {
      this.openSeg = null;
      this.distAnchor = k; // nothing accumulates while standing, queueing or walking
    }
  }

  /**
   * Distance is summed between anchor points at least ~2x the GPS accuracy
   * apart, so noise does not pile up while moving slowly. Fast skiing steps are
   * always longer than that, so every step counts there.
   */
  private addDistance(i: number, state: 'lift' | 'run'): void {
    const a = this.track[this.distAnchor];
    const b = this.track[i];
    const d = haversineDistance(a.lat, a.lon, b.lat, b.lon);
    const need = Math.max(DIST_MIN_STEP_M, (DIST_ACCURACY_FACTOR * (a.accuracy + b.accuracy)) / 2);
    if (d < need) return;
    this.totalDistance += d;
    if (state === 'run') this.skiingDistance += d;
    this.distAnchor = i;
  }

  /** Index-based twin of the drawn segments: lets a finished day be summarised (runs, vertical drop). */
  private extendSpan(i: number, type: 'lift' | 'run'): void {
    const last = this.spans[this.spans.length - 1];
    if (last && last.type === type && last.to === i - 1) last.to = i;
    else this.spans.push({ type, from: i - 1, to: i });
  }

  /** The classified stretches (lifts and skiing), in order. Live objects: read them straight away. */
  motionSpans(): readonly TrackSpan[] {
    return this.spans;
  }

  private extendSegment(prev: TrackPoint, p: TrackPoint, type: 'lift' | 'run'): void {
    const open = this.openSeg;
    if (open && open.type === type && open.points.length < MAX_SEGMENT_POINTS) {
      open.points.push([p.lat, p.lon]);
    } else {
      const seg: TrackSegment = { type, points: [[prev.lat, prev.lon], [p.lat, p.lon]] };
      this.segments.push(seg);
      this.openSeg = seg;
    }
  }

  /** Index of the window start: the latest point at least `windowMs` back (or the chain start). */
  private windowStart(k: number, windowMs: number): number {
    const track = this.track;
    const tMin = track[k].timestamp - windowMs;
    let j = k - 1;
    while (j > this.chainStart && track[j].timestamp > tMin) j--;
    return j;
  }

  /** Chord speed (km/h) from j to k, reduced by the expected GPS noise (it adds in quadrature). */
  private chordKmh(j: number, k: number): number {
    const a = this.track[j];
    const b = this.track[k];
    const dt = (b.timestamp - a.timestamp) / 1000;
    if (dt <= 0) return 0;
    const d = haversineDistance(a.lat, a.lon, b.lat, b.lon);
    const noise2 = 0.5 * (a.accuracy * a.accuracy + b.accuracy * b.accuracy);
    return (Math.sqrt(Math.max(0, d * d - noise2)) / dt) * 3.6;
  }

  /** Window speeds for point k: `speed` (5 s chord) and `vtop` / `vq` for top speed. */
  private measureSpeed(k: number): void {
    const track = this.track;
    const p = track[k];
    const j5 = this.windowStart(k, SPEED_WINDOW_MS);
    p.speed = this.chordKmh(j5, k);

    // Top speed uses a longer window: position noise changes slowly, so a short
    // window picks up its peaks and the maximum over a day is biased upwards.
    const j = this.windowStart(k, TOP_WINDOW_MS);
    p.vtop = this.chordKmh(j, k);
    const a = track[j];
    let ok = p.accuracy <= TOP_SPEED_FALLBACK_ACCURACY_M && a.accuracy <= TOP_SPEED_FALLBACK_ACCURACY_M && k - j >= 1;
    if (ok && k - j >= 2) {
      // The two halves of the window must agree, otherwise it spans a position step.
      const tMid = (a.timestamp + p.timestamp) / 2;
      let m = j + 1;
      while (m < k - 1 && track[m].timestamp < tMid) m++;
      const c1 = haversineDistance(a.lat, a.lon, track[m].lat, track[m].lon);
      const c2 = haversineDistance(track[m].lat, track[m].lon, p.lat, p.lon);
      const hi = Math.max(c1, c2);
      if (hi > 15 && Math.min(c1, c2) < HALVES_MIN_RATIO * hi) ok = false;
    }
    p.vq2 = ok; // usable if nothing better exists
    p.vq = ok && p.accuracy <= TOP_SPEED_MAX_ACCURACY_M && a.accuracy <= TOP_SPEED_MAX_ACCURACY_M;
  }

  /** Top speed from the median of recent trustworthy windows; Doppler preferred when it agrees. */
  private updateTopSpeed(k: number): void {
    const track = this.track;
    const first = k - (TOP_SPEED_MEDIAN_COUNT - 1);
    if (first <= this.chainStart) return;
    if (track[first].timestamp - track[this.chainStart].timestamp < SPEED_WINDOW_MS) return;
    let vals: number[] = [];
    const lenient: number[] = [];
    const dops: number[] = [];
    for (let i = first; i <= k; i++) {
      const q = track[i];
      if (q.vq && q.vtop !== undefined) vals.push(q.vtop);
      if (q.vq2 && q.vtop !== undefined) lenient.push(q.vtop);
      if (q.dop !== undefined) dops.push(q.dop);
    }
    if (vals.length < TOP_SPEED_MIN_VALID) vals = lenient; // poor accuracy all day: best available rather than nothing
    if (vals.length < TOP_SPEED_MIN_VALID) return;
    const m = median(vals);
    let cand = m;
    if (dops.length >= TOP_SPEED_MIN_VALID) {
      const d = median(dops);
      // Doppler is far less sensitive to multipath, but is only trusted when it
      // is in the same league as the positions (some devices report junk).
      if (d >= DOPPLER_MIN_RATIO * m) cand = Math.min(d, DOPPLER_MAX_OVER_RATIO * m + DOPPLER_MAX_OVER_KMH);
    }
    if (cand > this.maxSpeed && cand <= MAX_PLAUSIBLE_SPEED_KMH) {
      this.maxSpeed = cand;
      this.maxSpeedPoint = track[k - 2];
    }
  }

  private classify(k: number): MotionState {
    const track = this.track;
    const p = track[k];
    const t = p.timestamp;
    const c = this.chainStart;
    const span = t - track[c].timestamp;
    if (span < MIN_EVIDENCE_MS) return (this.state = 'unknown');

    // Moving? Displacement between the mean positions of the two halves of the
    // last ~16 s (at least a few points, so slow fixes still work).
    const tMin = t - MOVE_WINDOW_MS;
    let n = 0;
    for (let i = k; i >= c && n < MAX_WINDOW_POINTS; i--, n++) {
      if (track[i].timestamp < tMin && n >= MIN_WINDOW_POINTS) break;
    }
    if (n < 4) return this.state;
    const nB = Math.ceil(n / 2);
    let aN = 0, aLat = 0, aLon = 0, aT = 0, aAcc = 0, bN = 0, bLat = 0, bLon = 0, bT = 0, bAcc = 0;
    for (let i = 0; i < n; i++) {
      const q = track[k - i];
      if (i < nB) { bN++; bLat += q.lat; bLon += q.lon; bT += q.timestamp; bAcc += q.accuracy; }
      else { aN++; aLat += q.lat; aLon += q.lon; aT += q.timestamp; aAcc += q.accuracy; }
    }
    const dtS = (bT / bN - aT / aN) / 1000;
    const dist = haversineDistance(aLat / aN, aLon / aN, bLat / bN, bLon / bN);
    const wasMoving = this.state === 'lift' || this.state === 'run';
    const need = Math.max(
      (wasMoving ? MOVE_STOP_MS : MOVE_START_MS) * dtS,
      (MOVE_ACCURACY_FACTOR * (aAcc / aN + bAcc / bN)) / 2,
    );
    if (!(dtS > 0) || dist <= need) return (this.state = 'stationary');

    // Lift or run? Any sustained climb is a lift, however fast the cable car.
    const climb = this.climbRate(k);
    const kmh = p.speed;
    let next: MotionState;
    if (climb !== null) {
      if (climb >= (this.state === 'lift' ? CLIMB_KEEP_MS : CLIMB_THRESHOLD_MS)) next = 'lift';
      else if (climb <= -CLIMB_THRESHOLD_MS) next = 'run';
      else if (kmh >= FLAT_RUN_MIN_KMH) next = 'run';
      else next = wasMoving ? this.state : 'lift';
    } else if (kmh >= FLAT_RUN_MIN_KMH) next = 'run';
    else if (kmh <= NO_ALT_LIFT_MAX_KMH) next = 'lift';
    else next = wasMoving ? this.state : 'lift';
    return (this.state = next);
  }

  /** Net climb (m/s) between median altitude now and ~20 s ago; null when unknown. */
  private climbRate(k: number): number | null {
    const track = this.track;
    const c = this.chainStart;
    const t = track[k].timestamp;
    const now: number[] = [];
    const then: number[] = [];
    let nowT = 0, thenT = 0;
    for (let i = k; i >= c; i--) {
      const q = track[i];
      const age = t - q.timestamp;
      if (age >= CLIMB_WINDOW_MS + CLIMB_SAMPLE_MS) break;
      if (q.altitude === null) continue;
      if (age < CLIMB_SAMPLE_MS) { now.push(q.altitude); nowT += q.timestamp; }
      else if (age >= CLIMB_WINDOW_MS) { then.push(q.altitude); thenT += q.timestamp; }
    }
    if (then.length === 0) {
      // Chain younger than the window: compare with its first few seconds.
      const t0 = track[c].timestamp;
      for (let i = c; i <= k; i++) {
        const q = track[i];
        if (q.timestamp - t0 >= CLIMB_SAMPLE_MS) break;
        if (q.altitude !== null && t - q.timestamp >= CLIMB_SAMPLE_MS) { then.push(q.altitude); thenT += q.timestamp; }
      }
    }
    if (now.length === 0 || then.length === 0) return null;
    const dtMs = nowT / now.length - thenT / then.length;
    if (dtMs < CLIMB_MIN_SPAN_MS) return null;
    return (median(now) - median(then)) / (dtMs / 1000);
  }
}
