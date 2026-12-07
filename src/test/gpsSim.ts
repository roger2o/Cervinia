// Synthetic GPS data for regression tests (test helper, not shipped).
// Generates an 8 h ski day with known ground truth: lift rides, queues, runs
// with a varying speed profile, GPS noise and altitude noise.

import { TrackProcessor, type TrackPoint } from '../utils/trackProcessing';
import type { GeoPosition } from '../hooks/useGeolocation';

export const LAT0 = 45.93;
export const LON0 = 7.63;
export const M_LAT = 111320;
export const M_LON = 111320 * Math.cos((LAT0 * Math.PI) / 180);

export function makeRandom(seed: number) {
  let s = seed;
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  return { rnd, gauss };
}

export interface Truth { dist: number; skiDist: number; topKmh: number; /** metres descended while skiing */ vertical: number; /** one per lift ride followed by a descent */ runs: number }
export interface SimDay { fixes: GeoPosition[]; truth: Truth; t0: number }

export function genDay(opts: { noise?: number; noAlt?: boolean; seed?: number; hours?: number } = {}): SimDay {
  const { rnd, gauss } = makeRandom(opts.seed ?? 42);
  const t0 = Date.UTC(2026, 11, 6, 7, 0, 0);
  const fixes: GeoPosition[] = [];
  const truth: Truth = { dist: 0, skiDist: 0, topKmh: 0, vertical: 0, runs: 0 };
  let x = 0, y = 0, alt = 1800, heading = 0, t = 0, lastX = 0, lastY = 0;
  const push = (accuracy = 5, sig = opts.noise ?? 1) => {
    fixes.push({
      lat: LAT0 + (y + gauss() * sig) / M_LAT,
      lon: LON0 + (x + gauss() * sig) / M_LON,
      altitude: opts.noAlt ? null : alt + gauss() * 1.5,
      accuracy,
      timestamp: t0 + t * 1000,
    });
  };
  const cycle = () => {
    heading = rnd() * Math.PI * 2;
    for (let i = 0; i < 480; i++) { // lift: 8 min, 5 m/s, climbing 1.5 m/s
      x += Math.cos(heading) * 5; y += Math.sin(heading) * 5; alt += 1.5; t++; push(5);
      truth.dist += Math.hypot(x - lastX, y - lastY); lastX = x; lastY = y;
    }
    for (let i = 0; i < 40; i++) { t++; push(8, 2.5); } // unload / queue, stationary
    truth.runs++;
    const runLen = 240 + Math.floor(rnd() * 120);
    let sp = 8;
    for (let i = 0; i < runLen; i++) { // run: 30-90 km/h profile
      const target = (30 + 60 * (0.5 + 0.5 * Math.sin(i / 25 + rnd()))) / 3.6;
      sp += (target - sp) * 0.2;
      heading += gauss() * 0.08;
      x += Math.cos(heading) * sp; y += Math.sin(heading) * sp; alt -= sp * 0.25; truth.vertical += sp * 0.25; t++; push(5);
      const d = Math.hypot(x - lastX, y - lastY);
      truth.dist += d; truth.skiDist += d; truth.topKmh = Math.max(truth.topKmh, sp * 3.6);
      lastX = x; lastY = y;
    }
    for (let i = 0; i < 20; i++) { t++; push(8, 2.5); } // rest, stationary
  };
  while (t < (opts.hours ?? 8) * 3600) cycle();
  return { fixes, truth, t0 };
}

export function runProcessor(fixes: GeoPosition[], proc = new TrackProcessor()): TrackProcessor {
  for (const f of fixes) proc.addFix(f);
  proc.endSession();
  return proc;
}

/** A straight run due north at `kmh`, one fix per second, descending. */
export function straight(kmh: number, n = 300, t0 = Date.UTC(2026, 11, 6, 9, 0, 0)): GeoPosition[] {
  return Array.from({ length: n }, (_, i) => ({
    lat: LAT0 + ((i * kmh) / 3.6) / M_LAT,
    lon: LON0,
    altitude: 2500 - i * 3,
    accuracy: 5,
    timestamp: t0 + i * 1000,
  }));
}

export function maxSegmentStep(track: { segments: { points: [number, number][] }[] }, haversine: (a: number, b: number, c: number, d: number) => number): number {
  let m = 0;
  for (const s of track.segments) {
    for (let i = 1; i < s.points.length; i++) {
      m = Math.max(m, haversine(s.points[i - 1][0], s.points[i - 1][1], s.points[i][0], s.points[i][1]));
    }
  }
  return m;
}

export type { TrackPoint };
