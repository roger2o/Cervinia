import { useEffect, useRef, useState } from 'react';
import { DIFFICULTY_COLORS } from '../data/difficultyMap';
import type { DeleteDayResult } from '../hooks/useDailyActivity';
import type { DaySummary } from '../utils/daySummary';
import { formatDate, formatDuration, type HistoryItem } from '../utils/historyItems';

interface HistoryPanelProps {
  items: HistoryItem[];
  /** Date of the day being recorded right now: that day cannot be deleted until Stop. */
  lockedDate: string | null;
  onDeleteRoute: (id: string) => void;
  onDeleteDay: (date: string) => Promise<DeleteDayResult>;
  /** An older open copy of the app is blocking the database. */
  storageBlocked?: boolean;
  onClose: () => void;
}

function DayStats({ day }: { day: DaySummary }) {
  return (
    <div className="text-xs text-gray-400">
      {(day.skiingDistance / 1000).toFixed(1)} km skiing &middot;{' '}
      {(day.totalDistance / 1000).toFixed(1)} km total &middot;{' '}
      {day.vertical === null ? '–' : day.vertical.toLocaleString()} m drop &middot;{' '}
      {formatDuration(day.recordedMs)} &middot;{' '}
      top {Math.round(day.maxSpeed)} km/h &middot;{' '}
      {day.runs} {day.runs === 1 ? 'run' : 'runs'}
    </div>
  );
}

const DELETE_NOTICES: Partial<Record<DeleteDayResult, string>> = {
  recording: "Today's day is still recording. Stop recording first.",
  failed: 'The recording could not be deleted. It is still saved on this phone. Please try again.',
  kept: 'This recording is damaged, so it was kept safe and not deleted.',
};

export function HistoryPanel({ items, lockedDate, onDeleteRoute, onDeleteDay, storageBlocked = false, onClose }: HistoryPanelProps) {
  const [confirmDate, setConfirmDate] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);

  // The confirmation sits outside the scrolling list so it is always fully visible.
  // Focus starts on the safe choice, and returns to the row's delete button afterwards.
  useEffect(() => {
    if (confirmDate) keepRef.current?.focus();
  }, [confirmDate]);

  const closeConfirm = (date: string) => {
    setConfirmDate(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-delete-day="${date}"]`)?.focus());
  };

  const confirmDelete = async (date: string) => {
    setBusy(true);
    let result: DeleteDayResult;
    try { result = await onDeleteDay(date); } catch { result = 'failed'; }
    setBusy(false);
    setNotice(DELETE_NOTICES[result] ?? null);
    closeConfirm(date);
  };

  const confirmItem = items.find((i) => i.kind === 'day' && i.date === confirmDate);

  return (
    <div className="bg-snowflake rounded-xl shadow-lg overflow-hidden">
      <div className="px-4 py-3 bg-blue-800 text-white flex items-center justify-between">
        <div className="text-sm font-bold">History</div>
        <button
          onClick={onClose}
          className="text-xs px-2 py-1 rounded bg-white/20 hover:bg-white/30"
        >
          Close
        </button>
      </div>

      {storageBlocked && (
        <div role="alert" className="px-4 py-2 text-xs text-red-700 bg-red-50 border-b border-red-100">
          Close other open copies of this app. Saved days cannot be opened until they are closed.
        </div>
      )}

      {notice && (
        <div role="status" className="px-4 py-2 text-xs text-red-700 bg-red-50 border-b border-red-100">
          {notice}
        </div>
      )}

      {confirmItem && confirmItem.kind === 'day' && confirmDate && lockedDate !== confirmDate && (
        <div role="alertdialog" aria-label="Confirm delete" className="m-3 p-3 rounded-lg bg-red-50 border border-red-200">
          <div className="text-xs text-red-800 mb-2">
            This deletes the GPS recording of {formatDate(confirmDate)} from this phone for good:
            the track, the distances, the runs and the top speed. It cannot be undone.
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => void confirmDelete(confirmDate)}
              disabled={busy}
              className="text-xs px-3 py-1.5 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
            >
              Delete recording
            </button>
            <button
              ref={keepRef}
              onClick={() => closeConfirm(confirmDate)}
              disabled={busy}
              className="text-xs px-3 py-1.5 rounded bg-gray-200 hover:bg-gray-300 disabled:opacity-50"
            >
              Keep it
            </button>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <div className="p-4 text-sm text-gray-500">
          Nothing here yet. Record a ski day on the Activity screen, or plan a route and tap "Finished" to log it.
        </div>
      ) : (
        <div className="max-h-64 overflow-y-auto">
          {items.map((item) => {
            if (item.kind === 'day') {
              const { day } = item;
              const locked = lockedDate === day.date;
              return (
                <div
                  key={item.id}
                  className="px-4 py-3 border-b border-gray-100 border-l-4 border-l-blue-800"
                >
                  <div className="flex items-start gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium">
                        <span className="mr-2 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-100 text-blue-900">
                          Tracked day
                        </span>
                        {day.areaName ?? 'Ski day'}
                      </div>
                      <div className="text-xs text-gray-500">{formatDate(day.date)}</div>
                      <DayStats day={day} />
                    </div>
                    {locked ? (
                      <span className="flex-shrink-0 text-[10px] text-gray-400">Recording</span>
                    ) : (
                      <button
                        onClick={() => { setNotice(null); setConfirmDate(day.date); }}
                        className="flex-shrink-0 text-xs text-red-400 hover:text-red-600 px-1"
                        data-delete-day={day.date}
                        title="Delete this recording"
                        aria-label={`Delete the recording of ${formatDate(day.date)}`}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              );
            }

            const { entry } = item;
            return (
              <div
                key={item.id}
                className="px-4 py-3 border-b border-gray-100 border-l-4 border-l-transparent flex items-start gap-3"
              >
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium">
                    <span className="mr-2 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-gray-100 text-gray-700">
                      Planned route
                    </span>
                    {entry.fromName} → {entry.toName}
                    {entry.maxDifficulty && (
                      <span
                        className="ml-2 inline-block w-2 h-2 rounded-full"
                        style={{ backgroundColor: DIFFICULTY_COLORS[entry.maxDifficulty] }}
                      />
                    )}
                  </div>
                  <div className="text-xs text-gray-400">
                    {new Date(entry.timestamp).toLocaleDateString()} &middot;{' '}
                    {(entry.totalDistance / 1000).toFixed(1)} km &middot;{' '}
                    {(entry.skiingDistance / 1000).toFixed(1)} km skiing &middot;{' '}
                    {entry.verticalDrop ?? 0}m drop &middot;{' '}
                    {Math.round(entry.totalDuration)} min &middot;{' '}
                    {entry.stepCount} steps
                  </div>
                </div>
                <button
                  onClick={() => onDeleteRoute(entry.id)}
                  className="flex-shrink-0 text-xs text-red-400 hover:text-red-600 px-1"
                  title="Delete"
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
