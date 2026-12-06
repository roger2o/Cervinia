// Permanent regression tests for GPS quality, driven by a synthetic 8 hour ski
// day with known ground truth (see src/test/gpsSim.ts). Targets:
//   top speed +-5 %, total distance +-5 %, skiing distance +-10 %,
//   single 20-40 m outliers move top speed < 5 %,
//   a bad anchor after a gap: no phantom top speed, < 50 m extra distance,
//   a 10 minute queue: < 100 m and no top speed.

import { describe, it, expect } from 'vitest';
import { TrackProcessor, haversineDistance } from './trackProcessing';
import { genDay, runProcessor, straight, makeRandom, maxSegmentStep, LAT0, LON0, M_LAT, M_LON } from '../test/gpsSim';
import { encodeDay, decodeDay } from './trackStorage';

const within = (got: number, truth: number, pct: number) => Math.abs(got - truth) / truth <= pct / 100;

describe('synthetic 8 h day', () => {
  const base = genDay();
  const clean = runProcessor(base.fixes);

  it('top speed, total and skiing distance are close to the truth', () => {
    const t = base.truth;
    const rel = (g: number, x: number) => (((g - x) / x) * 100).toFixed(1) + '%';
    console.log(`REGRESSION day: top ${clean.maxSpeed.toFixed(1)} vs ${t.topKmh.toFixed(1)} (${rel(clean.maxSpeed, t.topKmh)}), ` +
      `total ${(clean.totalDistance / 1000).toFixed(1)} vs ${(t.dist / 1000).toFixed(1)} km (${rel(clean.totalDistance, t.dist)}), ` +
      `ski ${(clean.skiingDistance / 1000).toFixed(1)} vs ${(t.skiDist / 1000).toFixed(1)} km (${rel(clean.skiingDistance, t.skiDist)}), ` +
      `interruptions ${clean.interruptions}, segments ${clean.snapshot().segments.length}`);
    expect(within(clean.maxSpeed, t.topKmh, 5)).toBe(true);
    expect(within(clean.totalDistance, t.dist, 5)).toBe(true);
    expect(within(clean.skiingDistance, t.skiDist, 10)).toBe(true);
    expect(clean.interruptions).toBe(0);
  });

  it('is accurate without GPS noise too', () => {
    const d = genDay({ noise: 0 });
    const p = runProcessor(d.fixes);
    expect(within(p.maxSpeed, d.truth.topKmh, 5)).toBe(true);
    expect(within(p.totalDistance, d.truth.dist, 5)).toBe(true);
    expect(within(p.skiingDistance, d.truth.skiDist, 10)).toBe(true);
  });

  it('still counts skiing sensibly with no altitude at all', () => {
    const d = genDay({ noAlt: true });
    const p = runProcessor(d.fixes);
    expect(within(p.maxSpeed, d.truth.topKmh, 5)).toBe(true);
    expect(within(p.totalDistance, d.truth.dist, 5)).toBe(true);
    expect(within(p.skiingDistance, d.truth.skiDist, 10)).toBe(true);
  });

  it('single 20-40 m outliers every 5 minutes do not move top speed or distance', () => {
    const f = base.fixes.map((x) => ({ ...x }));
    let n = 0;
    for (let i = 300; i < f.length - 200; i += 300, n++) {
      const off = 20 + (n % 3) * 10;
      if (n % 2) f[i].lon += off / M_LON; else f[i].lat += off / M_LAT;
    }
    const p = runProcessor(f);
    expect(Math.abs(p.maxSpeed - clean.maxSpeed) / clean.maxSpeed).toBeLessThan(0.05);
    expect(Math.abs(p.totalDistance - clean.totalDistance) / clean.totalDistance).toBeLessThan(0.02);
    expect(p.stats.outliers).toBeGreaterThan(n * 0.5); // 30-40 m ones are dropped; 20 m is within the speed-scaled tolerance
  });

  it('500 m spikes are ignored', () => {
    const f = base.fixes.map((x) => ({ ...x }));
    for (let i = 300; i < f.length; i += 300) f[i].lat += 500 / M_LAT;
    const p = runProcessor(f);
    expect(Math.abs(p.maxSpeed - clean.maxSpeed) / clean.maxSpeed).toBeLessThan(0.05);
    expect(Math.abs(p.totalDistance - clean.totalDistance) / clean.totalDistance).toBeLessThan(0.02);
  });

  it('a bad first fix after a 10 minute gap makes no phantom top speed or extra distance', () => {
    const f = base.fixes.filter((_, i) => i < 2000 || i >= 2600).map((x) => ({ ...x }));
    f[2000].lat += 800 / M_LAT;
    const p = runProcessor(f);
    const ref = runProcessor(base.fixes.filter((_, i) => i < 2000 || i >= 2600));
    expect(p.maxSpeed).toBeLessThan(ref.maxSpeed * 1.05);
    expect(p.totalDistance - ref.totalDistance).toBeLessThan(50);
  });

  it('a 10 minute lunch gap draws no line across it', () => {
    const p = runProcessor(base.fixes.filter((_, i) => i < 14000 || i >= 14600));
    expect(p.interruptions).toBe(1);
    expect(maxSegmentStep(p.snapshot(), haversineDistance)).toBeLessThan(60);
  });

  it('a 2 minute stretch of poor accuracy is one interruption and draws no chord', () => {
    const f = base.fixes.map((x) => ({ ...x }));
    for (let i = 3000; i < 3120; i++) f[i].accuracy = 70;
    const p = runProcessor(f);
    expect(p.interruptions).toBe(1);
    expect(maxSegmentStep(p.snapshot(), haversineDistance)).toBeLessThan(60);
  });

  it('a 10 minute queue adds under 100 m and no top speed', () => {
    const { rnd, gauss } = makeRandom(7);
    const t0 = Date.UTC(2026, 11, 6, 9);
    for (const [sig, acc] of [[3, () => 8 + rnd() * 17], [1, () => 5], [3, () => 8 + rnd() * 10]] as const) {
      const q = Array.from({ length: 600 }, (_, i) => ({
        lat: LAT0 + (gauss() * sig) / M_LAT, lon: LON0 + (gauss() * sig) / M_LON,
        altitude: 1800 + gauss() * 2, accuracy: acc(), timestamp: t0 + i * 1000,
      }));
      const p = runProcessor(q);
      expect(p.totalDistance).toBeLessThan(100);
      expect(p.skiingDistance).toBe(0);
      expect(p.maxSpeed).toBe(0);
    }
  });
});

describe('single bad fixes on a 60 km/h straight run', () => {
  it('sideways and forward errors of 10-100 m leave top speed within 5 %', () => {
    for (const off of [10, 20, 30, 40, 60, 100]) {
      for (const axis of ['lon', 'lat'] as const) {
        const s = straight(60);
        if (axis === 'lon') s[150].lon += off / M_LON; else s[150].lat += off / M_LAT;
        const p = runProcessor(s);
        expect(p.maxSpeed, `${axis} ${off} m`).toBeLessThan(60 * 1.05);
        expect(p.maxSpeed, `${axis} ${off} m`).toBeGreaterThan(60 * 0.95);
      }
    }
  });
  it('a 40 m error on a slow 25 km/h skier is also ignored', () => {
    const s = straight(25);
    s[150].lon += 40 / M_LON;
    expect(runProcessor(s).maxSpeed).toBeLessThan(25 * 1.05);
  });
  it('a lagging fix (position repeats) does not set top speed', () => {
    const s = straight(60);
    s[150].lat = s[149].lat;
    expect(runProcessor(s).maxSpeed).toBeLessThan(60 * 1.05);
  });
  it('a real 120 km/h run is not dropped', () => {
    const p = runProcessor(straight(120));
    expect(p.maxSpeed).toBeGreaterThan(115);
    expect(p.track.length).toBe(300);
  });
  it('Android-style bursts (a second fix 50 ms later) do not disturb speed', () => {
    const out = [];
    for (const x of straight(60, 200)) {
      out.push(x, { ...x, lat: x.lat + 2 / M_LAT, timestamp: x.timestamp + 50 });
    }
    const p = runProcessor(out);
    expect(p.maxSpeed).toBeLessThan(63);
    expect(p.maxSpeed).toBeGreaterThan(57);
  });
});

describe('bad anchors', () => {
  const TRUE_TOTAL = (99 + 239) * (60 / 3.6); // pairs actually covered by good fixes
  it('a bad first fix after a 60 s gap (50-1200 m off) causes no phantom speed or extra distance', () => {
    for (const off of [50, 200, 500, 800, 1000, 1200]) {
      const s = straight(60, 400).filter((_, i) => i < 100 || i >= 160);
      s[100].lon += off / M_LON;
      const p = runProcessor(s);
      expect(p.maxSpeed, `${off} m`).toBeLessThan(60 * 1.05);
      expect(p.totalDistance - TRUE_TOTAL, `${off} m`).toBeLessThan(50);
      expect(p.interruptions, `${off} m`).toBe(1); // the gap only; the recovery is not counted
    }
  });
  it('a bad very first fix of the day (20-1200 m off) is discarded', () => {
    for (const off of [20, 300, 800, 1200]) {
      const s = straight(40, 300);
      s[0].lon += off / M_LON;
      const p = runProcessor(s);
      expect(p.maxSpeed, `${off} m`).toBeLessThan(40 * 1.05);
      expect(p.totalDistance - 299 * (40 / 3.6), `${off} m`).toBeLessThan(50);
      expect(p.interruptions).toBe(0);
    }
  });
  it('a sustained 200 m GPS shift re-anchors without an interruption or phantom speed', () => {
    const s = straight(60);
    for (let i = 150; i < s.length; i++) s[i].lon += 200 / M_LON;
    const p = runProcessor(s);
    expect(p.interruptions).toBe(0);
    expect(p.maxSpeed).toBeLessThan(60 * 1.05);
    expect(p.totalDistance).toBeLessThan(299 * (60 / 3.6) + 50);
  });
});

describe('dropouts', () => {
  it('25-40 s dropouts at 80 km/h never draw a chord', () => {
    for (const gap of [25, 29, 31, 40]) {
      const s = straight(80).filter((_, i) => i < 100 || i >= 100 + gap)
        .map((x, i) => ({ ...x, lon: x.lon + (30 * Math.sin(i / 6)) / M_LON }));
      const p = runProcessor(s);
      expect(p.interruptions, `${gap} s`).toBe(1);
      expect(maxSegmentStep(p.snapshot(), haversineDistance), `${gap} s`).toBeLessThan(60);
      expect(p.maxSpeed, `${gap} s`).toBeLessThan(80 * 1.1);
    }
  });
});

describe('Stop and Start', () => {
  it('a lunch break with Stop/Start is not an interruption; without it, it is', () => {
    const part1 = base().fixes.filter((_, i) => i < 3000);
    const part2 = base().fixes.filter((_, i) => i >= 5000 && i < 8000);
    const stopped = new TrackProcessor();
    for (const f of part1) stopped.addFix(f);
    stopped.endSession();
    stopped.markSessionStart();
    for (const f of part2) stopped.addFix(f);
    stopped.endSession();
    expect(stopped.interruptions).toBe(0);
    expect(runProcessor([...part1, ...part2]).interruptions).toBe(1);
  });
  function base() { return genDay(); }
});

describe('performance', () => {
  it('processes a whole day quickly and cost does not grow with the day', () => {
    const d = genDay();
    const t = performance.now();
    const p = new TrackProcessor();
    let early = 0, late = 0;
    d.fixes.forEach((f, i) => {
      const s = performance.now();
      p.addFix(f);
      p.snapshot();
      const e = performance.now() - s;
      if (i < 3000) early += e; else if (i >= d.fixes.length - 3000) late += e;
    });
    const total = performance.now() - t;
    console.log(`REGRESSION perf: ${d.fixes.length} fixes in ${total.toFixed(0)} ms (${(total / d.fixes.length * 1000).toFixed(1)} us/fix); first 3000 ${early.toFixed(0)} ms, last 3000 ${late.toFixed(0)} ms`);
    expect(total).toBeLessThan(5000);
    expect(late).toBeLessThan(early * 5 + 100);
  });
  it('one very long continuous stretch is not quadratic', () => {
    const t0 = Date.UTC(2026, 11, 6, 9);
    const p = new TrackProcessor();
    const t = performance.now();
    for (let i = 0; i < 28800; i++) {
      p.addFix({ lat: LAT0 + i * 0.00001, lon: LON0, altitude: 1800 + i * 0.01, accuracy: 5, timestamp: t0 + i * 1000 });
      p.snapshot();
    }
    const ms = performance.now() - t;
    console.log(`REGRESSION long segment: 28800 fixes in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(5000);
  });
  it('rebuilding a stored day on load is fast', () => {
    const d = genDay();
    const p = runProcessor(d.fixes);
    const stored = decodeDay(encodeDay(p.toSaved()))!;
    const t = performance.now();
    const back = TrackProcessor.fromSaved(stored);
    const ms = performance.now() - t;
    console.log(`REGRESSION load rebuild: ${stored.track.length} points in ${ms.toFixed(0)} ms (was 663 ms)`);
    expect(ms).toBeLessThan(1500);
    expect(back.interruptions).toBe(p.interruptions);
    expect(Math.abs(back.skiingDistance - p.skiingDistance) / p.skiingDistance).toBeLessThan(0.01);
  });
});
