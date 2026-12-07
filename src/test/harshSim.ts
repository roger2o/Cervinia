// A harsher synthetic GPS generator for regression tests (test helper, not shipped).
//
// Unlike gpsSim.ts (1 m white noise, 1 fix/s) this one models a phone on a real
// day: position error that is correlated in time (slowly drifting, sigma 5 m by
// default, occasionally changing), altitude error, jittery sampling intervals,
// duplicate timestamps, short multipath bursts with worse reported accuracy,
// and optionally the phone's Doppler speed (true speed plus noise, sometimes
// missing). Legs describe what the skier does (lifts, queues, runs, cat tracks,
// walking, standing, no-signal gaps) and carry the ground truth.

import { TrackProcessor } from '../utils/trackProcessing';
import type { GeoPosition } from '../hooks/useGeolocation';

export const LAT0 = 45.93;
export const LON0 = 7.63;
export const M_LAT = 111320;
export const M_LON = 111320 * Math.cos((LAT0 * Math.PI) / 180);

export function rng(seed: number) {
  let s = seed >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  return { rnd, gauss };
}

export type Kind = 'walk' | 'lift' | 'queue' | 'run' | 'cat' | 'rest' | 'lock';
export interface Leg {
  kind: Kind;
  dur: number; // seconds
  v0: number; // m/s
  v1?: number;
  climb?: number; // m/s for lifts / walks, or m of descent per m travelled for runs (negative)
  turn?: number;
  ski?: boolean;
  nofix?: boolean;
  counts: boolean; // counts towards the true distance
}
const kmh = (v: number) => v / 3.6;
export const L = {
  walk: (min: number): Leg => ({ kind: 'walk', dur: min * 60, v0: kmh(4), climb: 0, turn: 0.15, counts: false }),
  gondola: (min: number): Leg => ({ kind: 'lift', dur: min * 60, v0: kmh(22), climb: 1.1, turn: 0.002, counts: true }),
  chair: (min: number): Leg => ({ kind: 'lift', dur: min * 60, v0: kmh(18), climb: 0.9, turn: 0.003, counts: true }),
  tbar: (min: number): Leg => ({ kind: 'lift', dur: min * 60, v0: kmh(10), climb: 0.5, turn: 0.003, counts: true }),
  cableCar: (min: number): Leg => ({ kind: 'lift', dur: min * 60, v0: kmh(36), climb: 3, turn: 0.001, counts: true }),
  queue: (min: number): Leg => ({ kind: 'queue', dur: min * 60, v0: 0.35, climb: 0, turn: 1.0, counts: false }),
  run: (sec: number, a: number, b: number, slope = 0.25): Leg => ({ kind: 'run', dur: sec, v0: kmh(a), v1: kmh(b), climb: -slope, turn: 0.08, ski: true, counts: true }),
  cat: (sec: number, a = 15, b = 25): Leg => ({ kind: 'cat', dur: sec, v0: kmh(a), v1: kmh(b), climb: -0.03, turn: 0.03, ski: true, counts: true }),
  stand: (sec: number): Leg => ({ kind: 'rest', dur: sec, v0: 0, climb: 0, counts: false }),
  /** No fixes at all (signal lost / screen locked) while still moving. */
  gap: (sec: number, v: number, climb: number): Leg => ({ kind: 'lock', dur: sec, v0: kmh(v), climb, nofix: true, counts: false }),
};

export interface Opts {
  seed?: number;
  /** Horizontal error sigma per axis (m). */
  hSig?: number;
  /** Error correlation time (s); small = nearly white noise. */
  tau?: number;
  altSig?: number;
  /** Chance per fix of a 1-3 fix multipath burst of 15-30 m. */
  multipath?: number;
  /** Chance per fix of a duplicate timestamp. */
  dupRate?: number;
  /** The error sigma wanders between 3 and 8 m now and then. */
  sigDrift?: boolean;
  /** Fixes exactly 1 s apart instead of 0.85-2 s jitter. */
  oneHz?: boolean;
  /** Phone Doppler speed: true speed + 0.3 m/s noise, null 20% of the time; 'junk' always reports 0. */
  doppler?: 'good' | 'junk';
}

/** `vertical` = metres descended while skiing; `runs` = descents (skiing legs not directly continuing an earlier skiing leg, standing aside). */
export interface Truth { total: number; ski: number; topKmh: number; walk: number; vertical: number; runs: number }
export interface SimFix extends GeoPosition { _t: number }
export interface Sim { fixes: SimFix[]; truth: Truth; total: number }

export function simulate(legs: Leg[], o: Opts = {}): Sim {
  const { rnd, gauss } = rng(o.seed ?? 7);
  const DT = 0.1;
  let N = Math.round(legs.reduce((s, l) => s + l.dur, 0) / DT) + 2;
  const X = new Float64Array(N), Y = new Float64Array(N), Z = new Float64Array(N), LG = new Int32Array(N);
  let x = 0, y = 0, z = 1800, h = 0, i = 0, t = 0;
  legs.forEach((l, li) => {
    h = rnd() * 6.28;
    const n = Math.round(l.dur / DT);
    for (let k = 0; k < n; k++, i++) {
      const f = k / n;
      const v = l.v1 !== undefined ? l.v0 + (l.v1 - l.v0) * (0.5 - 0.5 * Math.cos(f * Math.PI * 6)) : l.v0;
      const vv = l.kind === 'queue' ? Math.max(0, l.v0 * (0.5 + gauss())) : v;
      h += gauss() * (l.turn ?? 0) * Math.sqrt(DT);
      const dxy = vv * DT;
      x += Math.cos(h) * dxy; y += Math.sin(h) * dxy;
      z += l.kind === 'run' || l.kind === 'cat' ? (l.climb ?? 0) * dxy : (l.climb ?? 0) * DT;
      X[i] = x; Y[i] = y; Z[i] = z; LG[i] = li;
    }
    t += l.dur;
  });
  N = i;
  const total = t;
  const at = (arr: Float64Array, tt: number) => {
    const p = Math.min(N - 1, Math.max(0, tt / DT));
    const a = Math.floor(p), b = Math.min(N - 1, a + 1);
    return arr[a] + (arr[b] - arr[a]) * (p - a);
  };

  // ground truth
  const truth: Truth = { total: 0, ski: 0, topKmh: 0, walk: 0, vertical: 0, runs: 0 };
  let prevKind: Kind | null = null;
  for (const l of legs) {
    if (l.kind === 'rest') continue;
    if (l.ski && !(prevKind && (prevKind === 'run' || prevKind === 'cat'))) truth.runs++;
    prevKind = l.kind;
  }
  for (let k = 1; k < N; k++) {
    const l = legs[LG[k]];
    if (l.nofix) continue;
    const d = Math.hypot(X[k] - X[k - 1], Y[k] - Y[k - 1]);
    if (l.kind === 'walk') truth.walk += d;
    if (l.counts) { truth.total += d; if (l.ski) truth.ski += d; }
    if (l.ski) truth.vertical += Math.max(0, -(Z[k] - Z[k - 1]));
  }
  for (let k = 50; k < N; k++) { // top speed truth: best 5 s chord inside a run leg
    const l = legs[LG[k]];
    if (l.kind !== 'run' || LG[k - 50] !== LG[k]) continue;
    truth.topKmh = Math.max(truth.topKmh, (Math.hypot(X[k] - X[k - 50], Y[k] - Y[k - 50]) / 5) * 3.6);
  }

  // fixes
  const fixes: SimFix[] = [];
  const t0 = Date.UTC(2026, 11, 6, 7, 0, 0);
  const hs = o.hSig ?? 5, as = o.altSig ?? 4, mp = o.multipath ?? 0.01, dup = o.dupRate ?? 0.01;
  let ex = 0, ey = 0, ez = 0, ft = 1, burst = 0, bx = 0, by = 0, sig = hs, lastTs = -1;
  while (ft < total) {
    const leg = legs[LG[Math.min(N - 1, Math.round(ft / DT))]];
    const dt = o.oneHz ? 1 : rnd() < 0.8 ? 0.85 + rnd() * 0.3 : 1.3 + rnd() * 0.7;
    ft += dt;
    if (leg.nofix) continue;
    const a = Math.exp(-dt / (o.tau ?? 8));
    if (o.sigDrift && rnd() < 0.002) sig = 3 + rnd() * 5;
    ex = a * ex + Math.sqrt(1 - a * a) * sig * gauss();
    ey = a * ey + Math.sqrt(1 - a * a) * sig * gauss();
    ez = Math.exp(-dt / 30) * ez + Math.sqrt(1 - Math.exp((-2 * dt) / 30)) * as * 0.7 * gauss();
    let ox = ex, oy = ey, acc = 4 + Math.abs(gauss()) * 4;
    if (burst > 0) { burst--; ox += bx; oy += by; acc = 15 + rnd() * 25; }
    else if (rnd() < mp) {
      burst = Math.floor(rnd() * 3);
      const m = 15 + rnd() * 15, ang = rnd() * 6.28;
      bx = Math.cos(ang) * m; by = Math.sin(ang) * m; ox += bx; oy += by;
      acc = rnd() < 0.5 ? 12 + rnd() * 10 : 30 + rnd() * 15;
    }
    let ts = Math.round(t0 + ft * 1000);
    if (rnd() < dup && lastTs > 0) ts = lastTs;
    lastTs = ts;
    const fix: SimFix = {
      lat: LAT0 + (at(Y, ft) + oy) / M_LAT,
      lon: LON0 + (at(X, ft) + ox) / M_LON,
      altitude: at(Z, ft) + ez + gauss() * as * 0.7,
      accuracy: acc,
      timestamp: ts,
      _t: ft,
    };
    if (o.doppler === 'junk') fix.speed = 0;
    else if (o.doppler === 'good') {
      const trueMs = Math.hypot(at(X, ft + 0.5) - at(X, ft - 0.5), at(Y, ft + 0.5) - at(Y, ft - 0.5));
      fix.speed = rnd() < 0.2 ? null : Math.max(0, trueMs + gauss() * 0.3);
    }
    fixes.push(fix);
  }
  return { fixes, truth, total };
}

/** Feed a simulation to a processor the way the app does (Start at the beginning, Stop at the end). */
export function drive(sim: Sim, proc = new TrackProcessor()): TrackProcessor {
  proc.markSessionStart();
  for (const f of sim.fixes) proc.addFix(f);
  proc.endSession();
  return proc;
}

/** A realistic 8 h day: lifts of every kind, queues, runs, cat tracks, a fall, beginner runs, a village walk. */
export function realisticDay(seed: number, o: Opts = {}): Sim {
  const legs: Leg[] = [L.walk(5)];
  for (let c = 0; c < 26; c++) {
    const lift = [L.gondola(10), L.chair(7), L.tbar(5)][c % 3];
    const fall: Leg[] = c % 5 === 2 ? [L.run(40, 35, 50), L.stand(60), L.run(50, 10, 30)] : [L.run(150, 25, 55)];
    legs.push(L.queue(2 + (c % 4)), lift, L.stand(20), ...fall, L.cat(90 + (c % 3) * 60), L.run(60, 40, 75, 0.45), L.stand(30));
    if (c % 3 === 1) legs.push(L.run(240, 10, 20, 0.12));
    if (c === 12) legs.push(L.walk(10));
  }
  return simulate(legs, { ...o, seed });
}

export const STANDARD_HARSH: Opts = { hSig: 5, altSig: 4, multipath: 0.01, dupRate: 0.01, sigDrift: true };
