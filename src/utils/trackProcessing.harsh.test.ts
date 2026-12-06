// Regression tests against the harsh generator (src/test/harshSim.ts): 5 m
// position error that drifts, altitude error, jittery sampling, duplicate
// timestamps, multipath bursts, optional Doppler speed.
//
// Targets: top speed, total and skiing distance within 8 % on a full day;
// lifts of every kind never counted as skiing; a 10 min queue under 100 m;
// walking is not skiing; fast skiing with slow fixes is recorded.

import { describe, it, expect } from 'vitest';
import { TrackProcessor, haversineDistance } from './trackProcessing';
import {
  L, simulate, drive, realisticDay, STANDARD_HARSH, rng, LAT0, LON0, M_LAT, M_LON,
} from '../test/harshSim';

const pct = (got: number, truth: number) => (got / truth - 1) * 100;
const SEEDS = [1, 2, 3];

describe('full day, 5 m drifting noise + 1 % multipath + duplicate timestamps', () => {
  for (const mode of [undefined, 'good', 'junk'] as const) {
    const label = mode === undefined ? 'no Doppler' : mode === 'good' ? 'Doppler (20 % missing)' : 'junk Doppler (always 0)';
    it(`top speed, total and skiing distance within 8 % (${label})`, () => {
      const figures: string[] = [];
      for (const seed of SEEDS) {
        const sim = realisticDay(seed, { ...STANDARD_HARSH, doppler: mode });
        const p = drive(sim);
        figures.push(`s${seed}: top ${pct(p.maxSpeed, sim.truth.topKmh).toFixed(1)}% total ${pct(p.totalDistance, sim.truth.total).toFixed(1)}% ski ${pct(p.skiingDistance, sim.truth.ski).toFixed(1)}%`);
        expect(Math.abs(pct(p.maxSpeed, sim.truth.topKmh)), `top seed ${seed}`).toBeLessThan(8);
        expect(Math.abs(pct(p.totalDistance, sim.truth.total)), `total seed ${seed}`).toBeLessThan(8);
        expect(Math.abs(pct(p.skiingDistance, sim.truth.ski)), `ski seed ${seed}`).toBeLessThan(8);
        expect(p.interruptions).toBe(0);
      }
      console.log(`HARSH day (${label}): ${figures.join(' | ')}`);
    });
  }

  it('also holds with worse noise (8 m, 2 % multipath, 1 fix/s): within 12 %', () => {
    const sim = realisticDay(9, { ...STANDARD_HARSH, hSig: 8, multipath: 0.02, oneHz: true, sigDrift: false });
    const p = drive(sim);
    expect(Math.abs(pct(p.maxSpeed, sim.truth.topKmh))).toBeLessThan(12);
    expect(Math.abs(pct(p.totalDistance, sim.truth.total))).toBeLessThan(12);
    expect(Math.abs(pct(p.skiingDistance, sim.truth.ski))).toBeLessThan(12);
  });

  it('almost white noise (correlation 1 s, 5 m) stays within 12 %', () => {
    const sim = realisticDay(4, { hSig: 5, tau: 1, altSig: 4, multipath: 0, dupRate: 0 });
    const p = drive(sim);
    expect(Math.abs(pct(p.totalDistance, sim.truth.total))).toBeLessThan(12);
    expect(Math.abs(pct(p.skiingDistance, sim.truth.ski))).toBeLessThan(12);
    expect(Math.abs(pct(p.maxSpeed, sim.truth.topKmh))).toBeLessThan(12);
  });

  it('with Doppler, even a noisy day (8 m, 2 % multipath) keeps top speed within 6 %', () => {
    for (const seed of SEEDS) {
      const sim = realisticDay(seed, { ...STANDARD_HARSH, hSig: 8, multipath: 0.02, doppler: 'good' });
      const p = drive(sim);
      expect(Math.abs(pct(p.maxSpeed, sim.truth.topKmh)), `seed ${seed}`).toBeLessThan(6);
    }
  });
});

describe('lifts are never skiing', () => {
  const alone = (leg: ReturnType<typeof L.chair>, seed = 1) =>
    simulate([L.stand(15), leg, L.stand(15)], { ...STANDARD_HARSH, seed });
  const cases: [string, ReturnType<typeof L.chair>][] = [
    ['T-bar 10 km/h', L.tbar(6)],
    ['chair 18 km/h', L.chair(6)],
    ['gondola 22 km/h', L.gondola(10)],
    ['cable car 36 km/h climbing 3 m/s', L.cableCar(4)],
  ];
  for (const [name, leg] of cases) {
    it(`${name}: under 5 % of the ride counts as skiing, and it is recorded`, () => {
      for (const seed of SEEDS) {
        const sim = alone(leg, seed);
        const p = drive(sim);
        expect(p.skiingDistance, `${name} seed ${seed}`).toBeLessThan(0.05 * sim.truth.total);
        expect(Math.abs(pct(p.totalDistance, sim.truth.total)), `${name} seed ${seed}`).toBeLessThan(10);
      }
    });
  }
});

describe('standing, queueing and walking are not skiing', () => {
  it('a 10 minute queue adds under 100 m and no top speed (5 m noise)', () => {
    for (const seed of SEEDS) {
      const sim = simulate([L.queue(10)], { ...STANDARD_HARSH, seed });
      const p = drive(sim);
      expect(p.totalDistance, `seed ${seed}`).toBeLessThan(100);
      expect(p.skiingDistance).toBe(0);
      expect(p.maxSpeed).toBe(0);
    }
  });
  it('standing still for 10 minutes adds nothing', () => {
    const p = drive(simulate([L.stand(600)], { ...STANDARD_HARSH, seed: 2 }));
    expect(p.totalDistance).toBeLessThan(50);
    expect(p.maxSpeed).toBe(0);
  });
  it('white noise at 3, 5 and 8 m over 10 minutes stays under 100 m', () => {
    const { gauss } = rng(9);
    const T0 = Date.UTC(2026, 11, 6, 9);
    for (const sig of [3, 5, 8]) {
      let x = 0, y = 0;
      const fixes = Array.from({ length: 600 }, (_, i) => {
        x += gauss() * 0.3; y += gauss() * 0.3;
        return { lat: LAT0 + (y + gauss() * sig) / M_LAT, lon: LON0 + (x + gauss() * sig) / M_LON, altitude: 1800 + gauss() * 4, accuracy: 6, timestamp: T0 + i * 1000 };
      });
      const p = new TrackProcessor();
      for (const f of fixes) p.addFix(f);
      p.endSession();
      expect(p.totalDistance, `sigma ${sig}`).toBeLessThan(100);
      expect(p.maxSpeed).toBe(0);
    }
  });
  it('walking in the village for 10 minutes is not skiing', () => {
    for (const seed of SEEDS) {
      const sim = simulate([L.stand(30), L.walk(10), L.stand(15)], { ...STANDARD_HARSH, seed });
      const p = drive(sim);
      expect(p.skiingDistance, `seed ${seed}`).toBeLessThan(20);
      expect(p.totalDistance, `seed ${seed}`).toBeLessThan(150);
    }
  });
});

describe('fast skiing with slow fixes is recorded, not dropped', () => {
  const T0 = Date.UTC(2026, 11, 6, 9);
  const sparse = (kmh: number, every: number, n = 60) => Array.from({ length: n }, (_, i) => ({
    lat: LAT0 + (i * every * kmh / 3.6) / M_LAT, lon: LON0, altitude: 2500 - i * every * 3, accuracy: 5, timestamp: T0 + i * every * 1000,
  }));
  for (const [kmh, every] of [[80, 10], [100, 8], [60, 5], [120, 6]] as const) {
    it(`${kmh} km/h with a fix every ${every} s: all fixes kept, distance within 10 %, no interruption`, () => {
      const p = new TrackProcessor();
      for (const f of sparse(kmh, every)) p.addFix(f);
      p.endSession();
      const truth = 59 * every * kmh / 3.6;
      expect(p.track.length).toBe(60);
      expect(Math.abs(pct(p.totalDistance, truth))).toBeLessThan(10);
      expect(p.interruptions).toBe(0);
    });
  }
  it('steady slow cadences with more than 200 m between fixes are recorded too (80/12 s, 50/15 s, 40/20 s, 30/25 s)', () => {
    for (const [kmh, every] of [[80, 12], [50, 15], [40, 20], [30, 25], [60, 30]] as const) {
      const p = new TrackProcessor();
      for (const f of sparse(kmh, every)) p.addFix(f);
      p.endSession();
      const truth = 59 * every * kmh / 3.6;
      expect(p.track.length, `${kmh} km/h / ${every} s`).toBe(60);
      expect(Math.abs(pct(p.totalDistance, truth)), `${kmh} km/h / ${every} s`).toBeLessThan(10);
      expect(p.interruptions).toBe(0);
    }
  });
  it('irregular slow cadences (10-35 s between fixes) are recorded', () => {
    const { rnd } = rng(5);
    let t = 0;
    const f = Array.from({ length: 80 }, () => {
      t += 10 + rnd() * 25;
      return { lat: LAT0 + (t * 60 / 3.6) / M_LAT, lon: LON0, altitude: 2800 - t * 3, accuracy: 6, timestamp: T0 + Math.round(t * 1000) };
    });
    const p = new TrackProcessor();
    for (const x of f) p.addFix(x);
    p.endSession();
    expect(p.track.length).toBeGreaterThanOrEqual(75);
    expect(p.totalDistance).toBeGreaterThan(0.85 * (f[79].lat - f[0].lat) * M_LAT);
    expect(p.interruptions).toBeLessThanOrEqual(2);
  });
  it('a real dropout (40 s at 80 km/h) is still a break', () => {
    const f = Array.from({ length: 300 }, (_, i) => ({ lat: LAT0 + (i * 80 / 3.6) / M_LAT, lon: LON0, altitude: 2500 - i * 3, accuracy: 5, timestamp: T0 + i * 1000 }));
    const p = new TrackProcessor();
    for (const x of f.filter((_, i) => i < 100 || i >= 140)) p.addFix(x);
    p.endSession();
    expect(p.interruptions).toBe(1);
  });
});

describe('wide fast turns are not mistaken for outliers', () => {
  const T0 = Date.UTC(2026, 11, 6, 9);
  for (const [v, A, P] of [[50, 10, 3], [50, 15, 4], [40, 8, 2.5], [60, 20, 5]] as const) {
    it(`${v} km/h, +-${A} m every ${P} s: nearly every fix is kept and the distance is not cut`, () => {
      const f = Array.from({ length: 300 }, (_, i) => ({
        lat: LAT0 + (i * v / 3.6) / M_LAT,
        lon: LON0 + (A * Math.sin((2 * Math.PI * i) / P)) / M_LON,
        altitude: 2500 - i * 3, accuracy: 5, timestamp: T0 + i * 1000,
      }));
      const p = new TrackProcessor();
      for (const x of f) p.addFix(x);
      p.endSession();
      expect(p.track.length).toBeGreaterThanOrEqual(290);
      let path = 0;
      for (let i = 1; i < f.length; i++) path += haversineDistance(f[i - 1].lat, f[i - 1].lon, f[i].lat, f[i].lon);
      expect(p.skiingDistance).toBeGreaterThan(0.93 * path);
    });
  }
});

describe('classification edge cases', () => {
  it('a long cat track after a run keeps counting as skiing', () => {
    const sim = simulate([L.stand(30), L.run(60, 30, 50), L.cat(180, 15, 15), L.stand(15)], { ...STANDARD_HARSH, seed: 3 });
    const p = drive(sim);
    expect(Math.abs(pct(p.skiingDistance, sim.truth.ski))).toBeLessThan(10);
  });
  it('a short steep run and a fall mid-run are recorded', () => {
    const sim = simulate([L.stand(15), L.run(40, 40, 60), L.stand(60), L.run(40, 10, 40), L.stand(15)], { ...STANDARD_HARSH, seed: 1 });
    const p = drive(sim);
    expect(Math.abs(pct(p.skiingDistance, sim.truth.ski))).toBeLessThan(15);
  });
});

describe('a 60 m sustained shift on a slow skier does not set a phantom top speed', () => {
  it('stays within 12 % of the skier\'s true speed', () => {
    const T0 = Date.UTC(2026, 11, 6, 9);
    const { gauss } = rng(7);
    const f = Array.from({ length: 700 }, (_, i) => ({
      lat: LAT0 + (i * 40 / 3.6 + gauss() * 3) / M_LAT,
      lon: LON0 + (gauss() * 3 + (i >= 200 && i < 500 ? 60 : 0)) / M_LON,
      altitude: 2500 - i * 3, accuracy: 5, timestamp: T0 + i * 1000,
    }));
    const p = new TrackProcessor();
    for (const x of f) p.addFix(x);
    p.endSession();
    expect(p.maxSpeed).toBeLessThan(40 * 1.12);
  });
});

describe('poor accuracy all day still gives a top speed', () => {
  it('accuracy 12-18 m throughout: top speed is reported, close to the truth', () => {
    const sim = realisticDay(2, { hSig: 3, altSig: 3, multipath: 0, dupRate: 0, tau: 8 });
    const f = sim.fixes.map((x, i) => ({ ...x, accuracy: 12 + (i % 7) }));
    const p = new TrackProcessor();
    p.markSessionStart();
    for (const x of f) p.addFix(x);
    p.endSession();
    expect(p.maxSpeed).toBeGreaterThan(0.85 * sim.truth.topKmh);
    expect(p.maxSpeed).toBeLessThan(1.12 * sim.truth.topKmh);
  });
});
