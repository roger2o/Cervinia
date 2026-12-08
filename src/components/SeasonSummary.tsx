import type { HistoryEntry } from '../types/history';
import { DIFFICULTY_COLORS } from '../data/difficultyMap';
import type { DaySummary } from '../utils/daySummary';
import { computeSeason, formatDuration } from '../utils/historyItems';

interface SeasonSummaryProps {
  /** Planned routes marked Finished in versions before 8 Dec 2026. */
  entries: HistoryEntry[];
  /** Tracked (GPS) days. */
  days: DaySummary[];
  onClose: () => void;
}

export function SeasonSummary({ entries, days, onClose }: SeasonSummaryProps) {
  // Days with a GPS recording are counted from the recording; planned routes on those dates add nothing.
  const season = computeSeason(entries, days);

  // Favourite routes (most repeated from→to pairs)
  const routeCounts = new Map<string, { fromName: string; toName: string; count: number }>();
  for (const e of entries) {
    const key = `${e.fromName}→${e.toName}`;
    const existing = routeCounts.get(key);
    if (existing) {
      existing.count++;
    } else {
      routeCounts.set(key, { fromName: e.fromName, toName: e.toName, count: 1 });
    }
  }
  const favourites = [...routeCounts.values()].sort((a, b) => b.count - a.count).slice(0, 3);

  // Difficulty breakdown
  const diffCounts = { blue: 0, red: 0, black: 0 };
  for (const e of entries) {
    if (e.maxDifficulty && e.maxDifficulty in diffCounts) {
      diffCounts[e.maxDifficulty as keyof typeof diffCounts]++;
    }
  }

  return (
    <div>
      <div className="px-4 py-3 bg-blue-800 text-white flex items-center justify-between">
        <div className="text-sm font-bold">Season Summary</div>
        <button
          onClick={onClose}
          className="text-xs px-2 py-1 rounded bg-white/20 hover:bg-white/30"
        >
          Close
        </button>
      </div>

      {!season.hasData ? (
        <div className="p-4 text-sm text-gray-500">
          Nothing recorded yet. Tap Start Recording on the Activity tab, or plan a route and tap Start, to see your season stats.
        </div>
      ) : (
        <div className="max-h-80 overflow-y-auto">
          {/* Key stats grid */}
          <div className="grid grid-cols-2 gap-px bg-gray-100">
            <div className="bg-white px-4 py-3 text-center">
              <div className="text-2xl font-bold text-blue-900">{season.skiDays}</div>
              <div className="text-xs text-gray-500">Ski Days</div>
            </div>
            <div className="bg-white px-4 py-3 text-center">
              <div className="text-2xl font-bold text-blue-900">{season.runs}</div>
              <div className="text-xs text-gray-500">Runs</div>
            </div>
            <div className="bg-white px-4 py-3 text-center">
              <div className="text-2xl font-bold text-blue-900">{season.skiingKm.toFixed(1)}</div>
              <div className="text-xs text-gray-500">km Skied</div>
            </div>
            <div className="bg-white px-4 py-3 text-center">
              <div className="text-2xl font-bold text-blue-900">{season.vertical === null ? '–' : season.vertical.toLocaleString()}</div>
              <div className="text-xs text-gray-500">m Vertical Drop</div>
            </div>
            <div className="bg-white px-4 py-3 text-center">
              <div className="text-2xl font-bold text-blue-900">{formatDuration(season.minutes * 60_000)}</div>
              <div className="text-xs text-gray-500">Time Total</div>
            </div>
            <div className="bg-white px-4 py-3 text-center">
              <div className="text-2xl font-bold text-blue-900">{season.topSpeed === null ? '–' : Math.round(season.topSpeed)}</div>
              <div className="text-xs text-gray-500">km/h Top Speed</div>
            </div>
          </div>

          {/* Difficulty breakdown: known only for older planned routes, so hidden when there are none */}
          {diffCounts.blue + diffCounts.red + diffCounts.black > 0 && (
            <div className="px-4 py-2 border-t border-gray-100">
              <div className="text-xs font-bold text-gray-400 mb-1.5">DIFFICULTY BREAKDOWN</div>
              <div className="flex gap-3">
                {(['blue', 'red', 'black'] as const).map((d) => (
                  <div key={d} className="flex items-center gap-1.5">
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: DIFFICULTY_COLORS[d] }}
                    />
                    <span className="text-sm">{diffCounts[d]}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Favourite routes */}
          {favourites.length > 0 && (
            <div className="px-4 py-2 border-t border-gray-100">
              <div className="text-xs font-bold text-gray-400 mb-1.5">FAVOURITE ROUTES</div>
              {favourites.map((f, i) => (
                <div key={i} className="text-sm py-0.5 flex items-center justify-between">
                  <span className="truncate">{f.fromName} → {f.toName}</span>
                  <span className="text-xs text-gray-400 ml-2 flex-shrink-0">{f.count}x</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
