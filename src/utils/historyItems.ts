// One combined view of "what the skier did": tracked days (from GPS) and planned
// routes marked Finished (no longer possible since 8 Dec 2026; older entries are kept). Pure functions, shared by History and Season Summary.

import type { HistoryEntry } from '../types/history';
import type { DaySummary } from './daySummary';

export type HistoryItem =
  | { kind: 'day'; id: string; date: string; day: DaySummary }
  | { kind: 'route'; id: string; date: string; entry: HistoryEntry };

/** Local calendar date as YYYY-MM-DD (the same notion of "day" the tracker uses for its keys). */
export function localDate(d: Date | string | number): string {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

/** A YYYY-MM-DD string shown as a date in the phone's language, without any time-zone shift. */
export function formatDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString();
}

/** Newest first. On the same date the tracked day comes before planned routes, which are newest first. */
export function buildHistoryItems(entries: HistoryEntry[], days: DaySummary[]): HistoryItem[] {
  const items: HistoryItem[] = [
    ...days.map((day): HistoryItem => ({ kind: 'day', id: day.key, date: day.date, day })),
    ...entries.map((entry): HistoryItem => ({ kind: 'route', id: entry.id, date: localDate(entry.timestamp), entry })),
  ];
  return items.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    if (a.kind !== b.kind) return a.kind === 'day' ? -1 : 1;
    if (a.kind === 'route' && b.kind === 'route') return b.entry.timestamp.localeCompare(a.entry.timestamp);
    return 0;
  });
}

export interface SeasonStats {
  /** Tracked days. */
  skiDays: number;
  runs: number;
  skiingKm: number;
  /** null when no source had altitude. */
  vertical: number | null;
  minutes: number;
  /** km/h; null when no tracked day. */
  topSpeed: number | null;
  /** Anything at all to show. */
  hasData: boolean;
}

/**
 * Season totals. A date with a tracked day (one with at least one run) is counted from the tracking alone:
 * planned routes finished on that date add nothing to runs / km / vertical / time
 * (the GPS already recorded them). Route durations are minutes; recorded time is ms.
 */
export function computeSeason(entries: HistoryEntry[], allDays: DaySummary[]): SeasonStats {
  // A tracked day with no run in it recorded no skiing: it is no ski day, adds nothing,
  // and does not replace the planned routes of its date.
  const days = allDays.filter((d) => d.runs > 0);
  const tracked = new Set(days.map((d) => d.date));
  let runs = 0, meters = 0, vertical = 0, minutes = 0, top = 0;
  let verticalKnown = false;
  for (const d of days) {
    runs += d.runs;
    meters += d.skiingDistance;
    minutes += d.recordedMs / 60_000;
    if (d.vertical !== null) { vertical += d.vertical; verticalKnown = true; }
    top = Math.max(top, d.maxSpeed);
  }
  for (const e of entries) {
    if (tracked.has(localDate(e.timestamp))) continue;
    runs += 1;
    meters += e.skiingDistance;
    vertical += e.verticalDrop ?? 0;
    verticalKnown = true;
    minutes += e.totalDuration;
  }
  return {
    skiDays: days.length,
    runs,
    skiingKm: meters / 1000,
    vertical: verticalKnown ? Math.round(vertical) : null,
    minutes,
    topSpeed: days.length ? top : null,
    hasData: entries.length + allDays.length > 0,
  };
}

/** "7 h 42 min", "35 min". */
export function formatDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}
