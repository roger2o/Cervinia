import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PocketMode, POCKET_EXIT_HOLD_MS, formatElapsed } from './PocketMode';

afterEach(() => vi.useRealTimers());

const summary = () => ({ startedAt: Date.now() - 90 * 60000, lastFixAt: Date.now(), totalDistance: 12_340 });

describe('PocketMode', () => {
  it('shows only minimal text on a pure black screen', () => {
    render(<PocketMode getSummary={summary} onExit={() => {}} />);
    expect(screen.getByText('Tracking on')).toBeInTheDocument();
    expect(screen.getByText('12.3 km')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveStyle({ backgroundColor: 'rgb(0, 0, 0)' });
  });
  it('says clearly not to turn the screen off, and why', () => {
    render(<PocketMode getSummary={summary} onExit={() => {}} />);
    expect(screen.getByText("Don't turn the screen off!")).toBeInTheDocument();
    expect(screen.getByText(/it stops the recording/i)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/don't turn the screen off/i);
  });
  it('a quick tap does not exit', () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    render(<PocketMode getSummary={summary} onExit={onExit} />);
    const btn = screen.getByRole('button', { name: /hold to exit pocket mode/i });
    fireEvent.pointerDown(btn);
    act(() => { vi.advanceTimersByTime(300); });
    fireEvent.pointerUp(btn);
    act(() => { vi.advanceTimersByTime(POCKET_EXIT_HOLD_MS * 2); });
    expect(onExit).not.toHaveBeenCalled();
  });
  it('holding the button exits', () => {
    vi.useFakeTimers();
    const onExit = vi.fn();
    render(<PocketMode getSummary={summary} onExit={onExit} />);
    fireEvent.pointerDown(screen.getByRole('button', { name: /hold to exit pocket mode/i }));
    act(() => { vi.advanceTimersByTime(POCKET_EXIT_HOLD_MS + 50); });
    expect(onExit).toHaveBeenCalledTimes(1);
  });
  it('moves focus to the exit control when it opens', () => {
    render(<PocketMode getSummary={summary} onExit={() => {}} />);
    expect(screen.getByRole('button', { name: /hold to exit pocket mode/i })).toHaveFocus();
  });
  it('offers keyboard and screen-reader users a direct exit that is invisible to touch', () => {
    const onExit = vi.fn();
    render(<PocketMode getSummary={summary} onExit={onExit} />);
    const btn = screen.getByRole('button', { name: /exit pocket mode now/i });
    expect(btn).toHaveClass('sr-only');
    fireEvent.click(btn);
    expect(onExit).toHaveBeenCalledTimes(1);
  });
  it('has the right hint text once', () => {
    render(<PocketMode getSummary={summary} onExit={() => {}} />);
    expect(screen.getByText('Press and hold the button to leave pocket mode.')).toBeInTheDocument();
  });
  it('shows warnings on the pocket screen', () => {
    render(<PocketMode getSummary={summary} notices={["Today's track could not be saved.", 'The screen may turn off.']} onExit={() => {}} />);
    expect(screen.getByText("Today's track could not be saved.")).toBeInTheDocument();
    expect(screen.getByText('The screen may turn off.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
  it('shows no warning area when there is nothing to warn about', () => {
    render(<PocketMode getSummary={summary} onExit={() => {}} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('stops saying "Tracking on" when no GPS fix has arrived for over a minute', () => {
    const stale = () => ({ startedAt: Date.now() - 90 * 60000, lastFixAt: Date.now() - 4 * 60000, totalDistance: 100 });
    render(<PocketMode getSummary={stale} onExit={() => {}} />);
    expect(screen.queryByText('Tracking on')).toBeNull();
    expect(screen.getByText(/No GPS signal\. Last fix 4 min ago\./)).toBeInTheDocument();
  });
  it('says the signal is weak when fixes arrive but none has been accepted for a minute', () => {
    const weak = () => ({ startedAt: Date.now() - 600000, lastFixAt: Date.now() - 2_000, lastAcceptedAt: Date.now() - 3 * 60000, totalDistance: 100 });
    render(<PocketMode getSummary={weak} onExit={() => {}} />);
    expect(screen.queryByText('Tracking on')).toBeNull();
    expect(screen.getByText('Weak GPS signal, not recording distance.')).toBeInTheDocument();
  });
  it('says "Tracking on" while fixes are arriving', () => {
    const fresh = () => ({ startedAt: Date.now() - 60000, lastFixAt: Date.now() - 20_000, totalDistance: 100 });
    render(<PocketMode getSummary={fresh} onExit={() => {}} />);
    expect(screen.getByText('Tracking on')).toBeInTheDocument();
  });
  it('formats elapsed time', () => {
    expect(formatElapsed(45 * 60000)).toBe('45 min');
    expect(formatElapsed(134 * 60000)).toBe('2 h 14 min');
  });
});
