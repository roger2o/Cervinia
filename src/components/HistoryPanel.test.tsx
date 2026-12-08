import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { HistoryPanel } from './HistoryPanel';
import { SeasonSummary } from './SeasonSummary';
import { buildHistoryItems } from '../utils/historyItems';
import type { DaySummary } from '../utils/daySummary';
import type { HistoryEntry } from '../types/history';

const day = (date: string, over: Partial<DaySummary> = {}): DaySummary => ({
  v: 1, key: `daily-activity-${date}`, date, totalDistance: 30500, skiingDistance: 18200, vertical: 5230, recordedMs: (6 * 60 + 5) * 60_000,
  maxSpeed: 71.4, runs: 12, areaId: 'c', areaName: 'Cervinia', meaningful: true, ...over,
});
const route: HistoryEntry = {
  id: 'r1', timestamp: new Date(2026, 11, 7, 10).toISOString(), areaId: 'c', fromName: 'Plateau', toName: 'Valtournenche',
  totalDistance: 3000, skiingDistance: 2000, verticalDrop: 400, totalDuration: 20, maxDifficulty: 'red', stepCount: 2, stepsSummary: '',
};

function panel(over: Partial<React.ComponentProps<typeof HistoryPanel>> = {}) {
  const props = {
    items: buildHistoryItems([route], [day('2026-12-06')]), lockedDate: null as string | null,
    onDeleteRoute: vi.fn(), onDeleteDay: vi.fn(async () => 'deleted' as const), onClose: vi.fn(), ...over,
  };
  render(<HistoryPanel {...props} />);
  return props;
}

describe('HistoryPanel', () => {
  it('shows tracked days and planned routes, clearly labelled, with the tracked figures', () => {
    panel();
    expect(screen.getByText('Tracked day')).toBeInTheDocument();
    expect(screen.getByText('Planned route')).toBeInTheDocument();
    expect(screen.getByText('Cervinia')).toBeInTheDocument();
    expect(screen.getByText(/18\.2 km skiing/)).toBeInTheDocument();
    expect(screen.getByText(/30\.5 km total/)).toBeInTheDocument();
    expect(screen.getByText(/5,?230 m drop/)).toBeInTheDocument();
    expect(screen.getByText(/6 h 05 min/)).toBeInTheDocument();
    expect(screen.getByText(/top 71 km\/h/)).toBeInTheDocument();
    expect(screen.getByText(/12 runs/)).toBeInTheDocument();
  });
  it('shows a dash, not 0, when there was no altitude', () => {
    panel({ items: buildHistoryItems([], [day('2026-12-06', { vertical: null })]) });
    expect(screen.getByText(/– m drop/)).toBeInTheDocument();
  });
  it('deleting a tracked day needs a clear confirmation that says the recording is deleted', async () => {
    const p = panel();
    fireEvent.click(screen.getByLabelText(/Delete the recording of/));
    expect(p.onDeleteDay).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/deletes the GPS recording/);
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/cannot be undone/);
    fireEvent.click(screen.getByText('Keep it'));
    expect(p.onDeleteDay).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Delete the recording of/));
    fireEvent.click(screen.getByText('Delete recording'));
    await waitFor(() => expect(p.onDeleteDay).toHaveBeenCalledWith('2026-12-06'));
  });
  it('the confirmation is outside the scrolling list (always fully visible) and takes focus on the safe choice', () => {
    panel({ items: buildHistoryItems([], [day('2026-12-06'), day('2026-12-05')]) });
    fireEvent.click(screen.getAllByLabelText(/Delete the recording of/)[1]);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.closest('.overflow-y-auto')).toBeNull();
    expect(dialog).toHaveTextContent(new Date(2026, 11, 5).toLocaleDateString());
    expect(screen.getByText('Keep it')).toHaveFocus();
  });
  it.each([
    ['failed', /could not be deleted/],
    ['kept', /kept safe and not deleted/],
    ['recording', /Stop recording first/],
  ] as const)('reports a "%s" result instead of pretending it worked', async (result, text) => {
    panel({ onDeleteDay: vi.fn(async () => result) });
    fireEvent.click(screen.getByLabelText(/Delete the recording of/));
    fireEvent.click(screen.getByText('Delete recording'));
    expect(await screen.findByRole('status')).toHaveTextContent(text);
  });
  it('tells the user to close other open copies when the database is blocked', () => {
    panel({ storageBlocked: true });
    expect(screen.getByRole('alert')).toHaveTextContent(/Close other open copies of this app/);
  });
  it('a planned route is still removed with one tap', () => {
    const p = panel();
    fireEvent.click(screen.getByTitle('Delete'));
    expect(p.onDeleteRoute).toHaveBeenCalledWith('r1');
  });
  it("today's day has no delete button while recording", () => {
    panel({ lockedDate: '2026-12-06' });
    expect(screen.queryByLabelText(/Delete the recording of/)).toBeNull();
    expect(screen.getByText('Recording')).toBeInTheDocument();
  });
  it('explains itself when empty', () => {
    panel({ items: [] });
    expect(screen.getByText(/plan a route and tap Start/)).toBeInTheDocument();
  });
});

describe('SeasonSummary', () => {
  it('includes tracked days without double counting, plus ski days and top speed', () => {
    const same: HistoryEntry = { ...route, id: 'same', timestamp: new Date(2026, 11, 6, 11).toISOString() };
    render(<SeasonSummary entries={[route, same]} days={[day('2026-12-06')]} onClose={() => {}} />);
    const tile = (label: string) => screen.getByText(label).previousElementSibling!.textContent;
    expect(tile('Ski Days')).toBe('1');
    expect(tile('Runs')).toBe('13'); // 12 tracked + the route on another date; the one on the tracked date adds nothing
    expect(tile('km Skied')).toBe('20.2');
    expect(tile('km/h Top Speed')).toBe('71');
    expect(tile('Time Total')).toBe('6 h 25 min'); // 365 recorded + 20 planned, as in History
    // still counted for favourites and difficulty
    expect(screen.getByText('2x')).toBeInTheDocument();
    expect(screen.getByText('DIFFICULTY BREAKDOWN')).toBeInTheDocument();
  });
  it('shows the empty message only when there is nothing at all', () => {
    const { rerender } = render(<SeasonSummary entries={[]} days={[]} onClose={() => {}} />);
    expect(screen.getByText(/Nothing recorded yet/)).toBeInTheDocument();
    rerender(<SeasonSummary entries={[]} days={[day('2026-12-06')]} onClose={() => {}} />);
    expect(screen.queryByText(/Nothing recorded yet/)).toBeNull();
    expect(screen.queryByText('DIFFICULTY BREAKDOWN')).toBeNull(); // recordings have no difficulty: no row of zeros
  });
});
