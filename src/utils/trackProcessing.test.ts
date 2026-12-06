import { describe, it, expect } from 'vitest';
import {
  TrackProcessor, haversineDistance,
  MAX_ACCURACY_M, MAX_GAP_MS, MAX_BRIDGE_DISTANCE_M, MIN_FIX_INTERVAL_MS, ANCHOR_CONFIRM_COUNT,
} from './trackProcessing';
import type { GeoPosition } from '../hooks/useGeolocation';

const T0 = 1_700_000_000_000;
const M_PER_DEG_LAT = 111_195;

function fix(northM: number, sec: number, over: Partial<GeoPosition> = {}): GeoPosition {
  return { lat: 46 + northM / M_PER_DEG_LAT, lon: 7, altitude: null, accuracy: 5, timestamp: T0 + sec * 1000, ...over };
}
/** Steady skiing at `ms` m/s, descending, one fix a second. */
function steady(n: number, ms = 10, startSec = 0, startM = 0): GeoPosition[] {
  return Array.from({ length: n }, (_, i) => fix(startM + i * ms, startSec + i, { altitude: 2000 - (startSec + i) * 3 }));
}
function feed(fixes: GeoPosition[], p = new TrackProcessor()) {
  for (const f of fixes) p.addFix(f);
  p.endSession();
  return p;
}

describe('validation', () => {
  it('rejects non-finite or out-of-range numbers', () => {
    const p = new TrackProcessor();
    expect(p.addFix(fix(0, 0, { lat: NaN }))).toBe('invalid');
    expect(p.addFix(fix(0, 0, { lat: 91 }))).toBe('invalid');
    expect(p.addFix(fix(0, 0, { timestamp: NaN }))).toBe('invalid');
    expect(p.addFix(fix(0, 0, { timestamp: Infinity }))).toBe('invalid');
    expect(p.addFix(fix(0, 0, { altitude: NaN }))).toBe('invalid');
    expect(p.addFix(fix(0, 0, { accuracy: NaN }))).toBe('invalid');
    expect(p.track).toHaveLength(0);
  });
  it('accepts a missing altitude', () => {
    expect(new TrackProcessor().addFix(fix(0, 0, { altitude: null }))).toBe('ok');
  });
  it('drops fixes worse than the accuracy threshold, keeps one exactly at it', () => {
    const p = new TrackProcessor();
    expect(p.addFix(fix(0, 0, { accuracy: MAX_ACCURACY_M + 1 }))).toBe('poor-accuracy');
    expect(p.addFix(fix(0, 1, { accuracy: MAX_ACCURACY_M }))).toBe('ok');
  });
  it('rejects out-of-order and burst-duplicate timestamps', () => {
    const p = new TrackProcessor();
    p.addFix(fix(0, 10));
    expect(p.addFix(fix(5, 9))).toBe('out-of-order');
    expect(p.addFix(fix(5, 10))).toBe('out-of-order');
    expect(p.addFix(fix(5, 10 + (MIN_FIX_INTERVAL_MS - 50) / 1000))).toBe('too-soon');
    expect(p.addFix(fix(10, 11))).toBe('ok');
  });
});

describe('acceptance', () => {
  it('needs several consistent fixes before trusting a start, and keeps them all', () => {
    const p = new TrackProcessor();
    for (let i = 0; i < ANCHOR_CONFIRM_COUNT - 1; i++) p.addFix(steady(10)[i]);
    expect(p.track).toHaveLength(0);
    const all = feed(steady(30));
    expect(all.track).toHaveLength(30);
  });
  it('drops a single sideways jump and its distance', () => {
    const f = steady(60);
    f[30] = { ...f[30], lon: f[30].lon + 30 / (M_PER_DEG_LAT * Math.cos((46 * Math.PI) / 180)) };
    const p = feed(f);
    expect(p.track).toHaveLength(59);
    expect(p.stats.outliers).toBe(1);
    expect(p.totalDistance).toBeLessThan(59 * 10 + 5);
  });
  it('drops an impossible jump (500 m in a second) without touching the track', () => {
    const f = steady(60);
    f[30] = fix(30 * 10 + 500, 30, { altitude: 1900 });
    const p = feed(f);
    expect(p.track).toHaveLength(59);
    expect(p.maxSpeed).toBeLessThan(40);
  });
  it('a good fix next to a bad one is not dropped', () => {
    const f = steady(60);
    f[31] = { ...f[31], lat: f[31].lat + 30 / M_PER_DEG_LAT };
    const p = feed(f);
    expect(p.track.some((t) => t.timestamp === f[30].timestamp)).toBe(true);
    expect(p.track.some((t) => t.timestamp === f[32].timestamp)).toBe(true);
  });
});

describe('breaks', () => {
  const gapSec = MAX_GAP_MS / 1000 + 10;
  it('a long time gap adds no distance, is counted, and draws no line across it', () => {
    const p = feed([...steady(40), ...steady(40, 10, 40 + gapSec, 4000)]);
    expect(p.interruptions).toBe(1);
    const before = feed(steady(40));
    expect(p.totalDistance).toBeLessThan(before.totalDistance * 2 + 1);
    const segs = p.snapshot().segments;
    for (const s of segs) for (let i = 1; i < s.points.length; i++) {
      expect(haversineDistance(s.points[i - 1][0], s.points[i - 1][1], s.points[i][0], s.points[i][1])).toBeLessThan(30);
    }
  });
  it('a dropout shorter than the time limit but longer than the distance limit also breaks', () => {
    // 25 s at 20 m/s = 500 m > MAX_BRIDGE_DISTANCE_M
    const p = feed([...steady(40, 20), ...steady(40, 20, 40 + 25, 40 * 20 + 25 * 20)]);
    expect(MAX_BRIDGE_DISTANCE_M).toBeLessThan(500);
    expect(p.interruptions).toBe(1);
    for (const s of p.snapshot().segments) for (let i = 1; i < s.points.length; i++) {
      expect(haversineDistance(s.points[i - 1][0], s.points[i - 1][1], s.points[i][0], s.points[i][1])).toBeLessThan(40);
    }
  });
  it('Stop then Start is not an interruption', () => {
    const p = new TrackProcessor();
    for (const f of steady(40)) p.addFix(f);
    p.endSession();
    p.markSessionStart();
    for (const f of steady(40, 10, 600, 5000)) p.addFix(f);
    p.endSession();
    expect(p.interruptions).toBe(0);
    expect(p.track.filter((t) => t.brk).length).toBe(2); // day start + restart
  });
  it('a real signal loss without Stop is an interruption', () => {
    const p = feed([...steady(40), ...steady(40, 10, 600, 5000)]);
    expect(p.interruptions).toBe(1);
  });
  it('recovering from a bad anchor is not an interruption', () => {
    const f = steady(100);
    for (let i = 50; i < 100; i++) f[i] = { ...f[i], lat: f[i].lat + 400 / M_PER_DEG_LAT }; // sustained shift
    const p = feed(f);
    expect(p.interruptions).toBe(0);
    expect(p.stats.reanchors).toBe(1);
  });
});

describe('classification', () => {
  it('stationary jitter adds no distance, speed or segment', () => {
    const f = Array.from({ length: 300 }, (_, i) => fix((i % 3) * 2.2 - 2, i, { altitude: 1800 + (i % 2), accuracy: 15 }));
    const p = feed(f);
    expect(p.totalDistance).toBeLessThan(5);
    expect(p.maxSpeed).toBe(0);
    expect(p.snapshot().segments).toHaveLength(0);
  });
  it('climbing slowly is a lift, descending fast is a run', () => {
    const lift = Array.from({ length: 120 }, (_, i) => fix(i * 5, i, { altitude: 1500 + i * 1.5 }));
    const run = Array.from({ length: 120 }, (_, i) => fix(600 + i * 15, 120 + i, { altitude: 1680 - i * 3 }));
    const p = feed([...lift, ...run]);
    const types = p.snapshot().segments.map((s) => s.type);
    expect(types).toContain('lift');
    expect(types).toContain('run');
    expect(p.skiingDistance).toBeGreaterThan(1500);
    expect(p.skiingDistance).toBeLessThan(120 * 15 + 150);
  });
  it('without altitude, slow movement is not counted as skiing', () => {
    const slow = Array.from({ length: 200 }, (_, i) => fix(i * 5, i)); // 18 km/h
    expect(feed(slow).skiingDistance).toBe(0);
    const fast = Array.from({ length: 200 }, (_, i) => fix(i * 12, i)); // 43 km/h
    expect(feed(fast).skiingDistance).toBeGreaterThan(200 * 12 * 0.9);
  });
  it('an altitude spike does not turn a run into a lift', () => {
    const f = Array.from({ length: 120 }, (_, i) => fix(i * 15, i, { altitude: 2000 - i * 3 }));
    f[60] = { ...f[60], altitude: 2400 };
    expect(feed(f).skiingDistance).toBeGreaterThan(119 * 15 * 0.9);
  });
});

describe('top speed', () => {
  it('reports about 36 km/h for steady 10 m/s', () => {
    const p = feed(steady(60));
    expect(p.maxSpeed).toBeGreaterThan(35);
    expect(p.maxSpeed).toBeLessThan(37);
  });
  it('a small forward error on one fix cannot set it', () => {
    const f = steady(60);
    f[30] = { ...f[30], lat: f[30].lat + 9 / M_PER_DEG_LAT }; // below the outlier threshold
    expect(feed(f).maxSpeed).toBeLessThan(38);
  });
  it('is not set by the first seconds after a break', () => {
    const p = feed(steady(4, 25)); // too little history to classify
    expect(p.maxSpeed).toBe(0);
  });
});

describe('persistence round trip', () => {
  it('fromSaved rebuilds the same derived numbers', () => {
    const p = feed([...steady(120), ...steady(120, 10, 700, 8000)]);
    const saved = p.toSaved();
    const back = TrackProcessor.fromSaved({ ...saved, track: saved.track.map((t) => ({ ...t })) });
    expect(back.interruptions).toBe(p.interruptions);
    expect(back.skiingDistance).toBeCloseTo(p.skiingDistance, 3);
    expect(back.snapshot().segments).toEqual(p.snapshot().segments);
    expect(back.totalDistance).toBe(p.totalDistance);
  });
  it('infers breaks for a day saved without markers', () => {
    const p = feed([...steady(120), ...steady(120, 10, 700, 8000)]);
    const track = p.toSaved().track.map((t) => { const c = { ...t }; delete c.brk; return c; });
    const back = TrackProcessor.fromSaved({ ...p.toSaved(), track, inferBreaks: true });
    expect(back.interruptions).toBe(1);
  });
  it('keeps recording on top of a loaded day', () => {
    const p = feed(steady(60));
    const back = TrackProcessor.fromSaved({ ...p.toSaved(), track: p.toSaved().track.map((t) => ({ ...t })) });
    back.markSessionStart();
    for (const f of steady(60, 10, 3600, 9000)) back.addFix(f);
    back.endSession();
    expect(back.track.length).toBe(120);
    expect(back.interruptions).toBe(0);
    expect(back.totalDistance).toBeGreaterThan(p.totalDistance);
  });
});
