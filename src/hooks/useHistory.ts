import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { HistoryEntry } from '../types/history';
import { getHistory, deleteHistoryEntry } from '../services/cacheManager';
import { isDbBlocked, loadDaySummaries, onDaysChanged, onDbBlockedChange } from '../utils/trackStorage';
import type { DaySummary } from '../utils/daySummary';
import { buildHistoryItems } from '../utils/historyItems';

/** Saves can come in bursts (migration, Stop + periodic save); the list is re-read once they settle. */
export const DAYS_REFRESH_DEBOUNCE_MS = 250;

export function useHistory() {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [days, setDays] = useState<DaySummary[]>([]);
  const [storageBlocked, setStorageBlocked] = useState(isDbBlocked);
  const daysRequestRef = useRef(0);
  useEffect(() => onDbBlockedChange(() => setStorageBlocked(isDbBlocked())), []);

  const refresh = useCallback(async () => {
    const all = await getHistory();
    setEntries(all);
  }, []);

  /** Re-read the tracked-day summaries (small records; never the tracks). Keeps the old list when nothing changed. */
  const refreshDays = useCallback(async () => {
    const request = ++daysRequestRef.current;
    try {
      const next = await loadDaySummaries();
      if (request !== daysRequestRef.current) return; // a newer read is on its way
      setDays((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {
      /* storage unavailable: keep what is shown */
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    void refreshDays();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onDaysChanged(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void refreshDays(); }, DAYS_REFRESH_DEBOUNCE_MS);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
      daysRequestRef.current++;
    };
  }, [refreshDays]);

  const items = useMemo(() => buildHistoryItems(entries, days), [entries, days]);

  const remove = useCallback(
    async (id: string) => {
      await deleteHistoryEntry(id);
      await refresh();
    },
    [refresh],
  );

  return { entries, days, items, storageBlocked, remove, refreshDays };
}
