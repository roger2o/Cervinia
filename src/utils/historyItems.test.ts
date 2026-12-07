import { describe, it, expect } from 'vitest';
import { buildHistoryItems, computeSeason, localDate, formatDuration } from './historyItems';
import type { HistoryEntry } from '../types/history';
import type { DaySummary } from './daySummary';

const route = (id: string, at: Date, over: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id, timestamp: at.toISOString(), areaId: 'a', fromName: 'A', toName: 'B', totalDistance: 3000, skiingDistance: 2000,
  verticalDrop: 400, totalDuration: 20, maxDifficulty: 'red', stepCount: 2, stepsSummary: 'x', ...over,
});
const day = (date: string, over: Partial<DaySummary> = {}): DaySummary => ({
  v: 1, key: `daily-activity-${date}`, date, totalDistance: 30000, skiingDistance: 18000, vertical: 5000, recordedMs: 6 * 3_600_000,
  maxSpeed: 71.4, runs: 12, meaningful: true, ...over,
});

describe('buildHistoryItems', () => {
  it('lists newest first; on one date the tracked day precedes planned routes', () => {
    const items = buildHistoryItems(
      [route('r1', new Date(2026, 11, 6, 9, 0)), route('r2', new Date(2026, 11, 6, 15, 0)), route('r3', new Date(2026, 11, 8, 10, 0))],
      [day('2026-12-06'), day('2026-12-05')],
    );
    expect(items.map((i) => `${i.kind}:${i.id}`)).toEqual([
      'route:r3', 'day:daily-activity-2026-12-06', 'route:r2', 'route:r1', 'day:daily-activity-2026-12-05',
    ]);
  });
  it('is one item per date however many sessions made it (one summary per date)', () => {
    expect(buildHistoryItems([], [day('2026-12-06')])).toHaveLength(1);
  });
});

describe('computeSeason', () => {
  it('counts planned routes alone as before (minutes, metres)', () => {
    const s = computeSeason([route('a', new Date(2026, 11, 1, 10)), route('b', new Date(2026, 11, 2, 10))], []);
    expect(s).toMatchObject({ skiDays: 0, runs: 2, skiingKm: 4, vertical: 800, minutes: 40, topSpeed: null, hasData: true });
  });
  it('counts a tracked day from the tracking: recorded ms become minutes, top speed shown', () => {
    const s = computeSeason([], [day('2026-12-06')]);
    expect(s).toMatchObject({ skiDays: 1, runs: 12, skiingKm: 18, vertical: 5000, minutes: 360, topSpeed: 71.4 });
  });
  it('does not double count: routes on a tracked date add nothing; other dates still do', () => {
    const entries = [route('same1', new Date(2026, 11, 6, 9)), route('same2', new Date(2026, 11, 6, 16)), route('other', new Date(2026, 11, 7, 11))];
    const s = computeSeason(entries, [day('2026-12-06')]);
    expect(s.runs).toBe(12 + 1);
    expect(s.skiingKm).toBeCloseTo(18 + 2);
    expect(s.vertical).toBe(5000 + 400);
    expect(s.minutes).toBeCloseTo(360 + 20);
  });
  it('a tracked day with no run in it replaces nothing: its routes count, and it is no ski day and adds no time or km', () => {
    const idle = day('2026-12-06', { runs: 0, skiingDistance: 400, recordedMs: 3_600_000, vertical: 0, maxSpeed: 9 });
    const s = computeSeason([route('r', new Date(2026, 11, 6, 9))], [idle]);
    expect(s).toMatchObject({ skiDays: 0, runs: 1, minutes: 20, topSpeed: null });
    expect(s.skiingKm).toBeCloseTo(2);
    expect(s.vertical).toBe(400);
  });
  it('uses LOCAL dates: 23:59 and 00:01 fall on different days', () => {
    const late = route('late', new Date(2026, 11, 6, 23, 59));
    const early = route('early', new Date(2026, 11, 7, 0, 1));
    expect(localDate(late.timestamp)).toBe('2026-12-06');
    expect(localDate(early.timestamp)).toBe('2026-12-07');
    const s = computeSeason([late, early], [day('2026-12-06')]);
    expect(s.runs).toBe(12 + 1); // only the one after midnight still counts
  });
  it('shows no vertical when no source knew it, and keeps what is known otherwise', () => {
    expect(computeSeason([], [day('2026-12-06', { vertical: null })]).vertical).toBeNull();
    expect(computeSeason([], [day('2026-12-06', { vertical: null }), day('2026-12-05', { vertical: 3000 })]).vertical).toBe(3000);
  });
  it('season top speed is the best day; an empty season has no data', () => {
    expect(computeSeason([], [day('2026-12-06', { maxSpeed: 60 }), day('2026-12-05', { maxSpeed: 82 })]).topSpeed).toBe(82);
    expect(computeSeason([], []).hasData).toBe(false);
  });
});

describe('formatDuration', () => {
  it('reads naturally', () => {
    expect(formatDuration(35 * 60_000)).toBe('35 min');
    expect(formatDuration((7 * 60 + 5) * 60_000)).toBe('7 h 05 min');
  });
});
