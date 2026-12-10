import { describe, it, expect } from 'vitest';
import {
  descentWithHysteresis, smoothAltitudes, summariseDay, groupRuns, recordedTimeMs, areaForTrack,
  DESCENT_HYSTERESIS_M, MIN_RUN_DURATION_MS, SUMMARY_VERSION, dateOfKey,
} from './daySummary';
import { TrackProcessor, type TrackPoint, type TrackSpan } from './trackProcessing';
import { drive, realisticDay, simulate, L, STANDARD_HARSH, rng } from '../test/harshSim';
import { genDay, runProcessor } from '../test/gpsSim';

const KEY = 'daily-activity-2026-12-06';
const pct = (got: number, truth: number) => (got / truth - 1) * 100;

describe('descentWithHysteresis', () => {
  it('adds nothing for a slow altitude wander of up to about 3.7 m either side around a level position', () => {
    const wander = Array.from({ length: 900 }, (_, i) => 2000 + 2.2 * Math.sin(i / 20) + 1.5 * Math.sin(i / 7.3));
    expect(descentWithHysteresis(wander)).toBe(0);
  });
  it('adds nothing for jittery 3-5 m noise once smoothed', () => {
    const { gauss } = rng(5);
    const pts = Array.from({ length: 900 }, (_, i) => ({ altitude: 2000 + Math.max(-5, Math.min(5, gauss() * 2.5)), timestamp: i * 1000 }));
    expect(descentWithHysteresis(smoothAltitudes(pts))).toBe(0);
  });
  it('counts a clean descent fully, even with noise on top', () => {
    const { gauss } = rng(6);
    const down = Array.from({ length: 300 }, (_, i) => 2500 - i * 1.5 + gauss() * 1.5);
    const got = descentWithHysteresis(down);
    expect(got).toBeGreaterThan(440 - DESCENT_HYSTERESIS_M);
    expect(got).toBeLessThan(470);
  });
  it('counts descent, a real climb back, and a second descent', () => {
    const s = [...Array.from({ length: 50 }, (_, i) => 1000 - i * 2), ...Array.from({ length: 50 }, (_, i) => 902 + i * 2), ...Array.from({ length: 50 }, (_, i) => 1000 - i * 2)];
    expect(descentWithHysteresis(s)).toBeCloseTo(98 + 98, -1);
  });
  it('ignores a climb', () => {
    expect(descentWithHysteresis(Array.from({ length: 100 }, (_, i) => 1000 + i * 3))).toBe(0);
  });
});

describe('smoothAltitudes', () => {
  it('skips missing readings and flattens spikes', () => {
    const pts = Array.from({ length: 31 }, (_, i) => ({ altitude: i === 15 ? 2100 : i === 3 ? null : 2000, timestamp: i * 1000 }));
    const out = smoothAltitudes(pts);
    expect(out).toHaveLength(30);
    expect(Math.max(...out)).toBe(2000);
  });
});

describe('summariseDay on simulated days', () => {
  const key = KEY;
  it('harsh realistic days: runs match the truth, vertical within 8 %', () => {
    const lines: string[] = [];
    for (const [name, o] of [
      ['standard', STANDARD_HARSH],
      ['8 m noise, 2 % multipath, 1 Hz', { ...STANDARD_HARSH, hSig: 8, multipath: 0.02, oneHz: true }],
      ['near-white noise', { hSig: 5, tau: 1, altSig: 4, multipath: 0, dupRate: 0 }],
    ] as const) {
      for (const seed of [1, 2, 3]) {
        const sim = realisticDay(seed, o);
        const s = summariseDay(key, drive(sim));
        lines.push(`${name} s${seed}: runs ${s.runs}/${sim.truth.runs}, vertical ${pct(s.vertical!, sim.truth.vertical).toFixed(1)}%`);
        expect(s.runs, lines[lines.length - 1]).toBe(sim.truth.runs);
        expect(Math.abs(pct(s.vertical!, sim.truth.vertical)), lines[lines.length - 1]).toBeLessThan(8);
        expect(s.meaningful).toBe(true);
      }
    }
    console.log(`SUMMARY accuracy (harshSim):\n${lines.join('\n')}`);
  }, 20_000); // an accuracy check on long simulated days, not a speed check: slow when the whole suite runs at once

  it('gpsSim days (1 m and 3 m noise): runs exact, vertical within 8 %', () => {
    for (const o of [{ seed: 42 }, { seed: 7, noise: 3 }]) {
      const d = genDay(o);
      const s = summariseDay(key, runProcessor(d.fixes));
      console.log(`SUMMARY gpsSim ${JSON.stringify(o)}: runs ${s.runs}/${d.truth.runs}, vertical ${pct(s.vertical!, d.truth.vertical).toFixed(1)}%`);
      expect(s.runs).toBe(d.truth.runs);
      expect(Math.abs(pct(s.vertical!, d.truth.vertical))).toBeLessThan(8);
    }
  });

  it('a phone that gave no altitude shows no vertical (null, not 0) but still has runs', () => {
    const d = genDay({ seed: 5, noAlt: true });
    const s = summariseDay(key, runProcessor(d.fixes));
    expect(s.vertical).toBeNull();
    expect(s.runs).toBe(d.truth.runs);
  });

  it('a fixed altitude (some phones report a constant) is treated as no altitude', () => {
    const d = genDay({ seed: 5 });
    const fixes = d.fixes.map((f) => ({ ...f, altitude: 0 }));
    expect(summariseDay(key, runProcessor(fixes)).vertical).toBeNull();
  });

  it('time excludes gaps: a 3 h lock-screen gap is not recorded time', () => {
    const sim = simulate([L.queue(2), L.chair(7), L.run(150, 25, 55), L.gap(3 * 3600, 0, 0), L.queue(2), L.chair(7), L.run(150, 25, 55)], { ...STANDARD_HARSH, seed: 3 });
    const s = summariseDay(key, drive(sim));
    expect(s.recordedMs / 3_600_000).toBeLessThan(1);
    expect(s.recordedMs / 60_000).toBeGreaterThan(20);
  });

  it('a fall in the middle of a descent is one run; a lift ride separates runs', () => {
    const sim = simulate([L.queue(2), L.chair(8), L.stand(20), L.run(60, 30, 50), L.stand(60), L.run(60, 30, 50), L.stand(30), L.queue(2), L.chair(8), L.stand(20), L.run(120, 30, 50)], { ...STANDARD_HARSH, seed: 4 });
    expect(summariseDay(key, drive(sim)).runs).toBe(2);
  });

  it('a day with no real movement is not meaningful', () => {
    const sim = simulate([L.stand(600)], { ...STANDARD_HARSH, seed: 2 });
    const s = summariseDay(key, drive(sim));
    expect(s.meaningful).toBe(false);
    expect(s.runs).toBe(0);
  });

  it('carries the date from the key and the summary version', () => {
    const s = summariseDay(KEY, new TrackProcessor());
    expect(s).toMatchObject({ date: '2026-12-06', v: SUMMARY_VERSION, runs: 0, vertical: null, meaningful: false });
    expect(dateOfKey('daily-activity-2026-12-06-unreadable-123')).toBeNull();
  });
});

describe('groupRuns / recordedTimeMs / areaForTrack', () => {
  const mk = (n: number, dtMs = 1000): TrackPoint[] =>
    Array.from({ length: n }, (_, i) => ({ lat: 46 + i * 0.0001, lon: 7, altitude: 2000 - i, accuracy: 5, timestamp: i * dtMs, speed: 0 }));

  it('ignores trivially short runs', () => {
    const track = mk(100);
    const spans: TrackSpan[] = [{ type: 'run', from: 0, to: Math.floor(MIN_RUN_DURATION_MS / 1000) - 5 }];
    expect(groupRuns(track, spans)).toHaveLength(0);
    expect(groupRuns(track, [{ type: 'run', from: 0, to: 60 }])).toHaveLength(1);
  });
  it('a flicker of lift state between two runs does not split them, a real ride does', () => {
    const track = mk(400);
    const flicker: TrackSpan[] = [{ type: 'run', from: 0, to: 60 }, { type: 'lift', from: 61, to: 70 }, { type: 'run', from: 71, to: 140 }];
    expect(groupRuns(track, flicker)).toHaveLength(1);
    const ride: TrackSpan[] = [{ type: 'run', from: 0, to: 60 }, { type: 'lift', from: 61, to: 130 }, { type: 'run', from: 131, to: 200 }];
    expect(groupRuns(track, ride)).toHaveLength(2);
  });
  it('recorded time skips breaks and long silences', () => {
    const t = mk(10);
    t[5].brk = 2;
    t[7].timestamp += 100_000;
    for (let i = 8; i < 10; i++) t[i].timestamp += 100_000;
    expect(recordedTimeMs(t)).toBe(7000); // 9 steps, minus the break step and the long-silence step
  });
  it('credits the area only when the track lies inside it', () => {
    const t = mk(50);
    const area = { id: 'a', name: 'Alpha', bbox: { south: 45.9, north: 46.1, west: 6.9, east: 7.1 } };
    expect(areaForTrack(t, area)).toEqual({ id: 'a', name: 'Alpha' });
    expect(areaForTrack(t, { ...area, bbox: { south: 10, north: 11, west: 10, east: 11 } })).toBeNull();
    expect(areaForTrack(t, null)).toBeNull();
  });
});
