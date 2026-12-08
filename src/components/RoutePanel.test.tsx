import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RoutePanel } from './RoutePanel';
import type { RouteResult } from '../types/route';

const route = {
  steps: [{
    instruction: 'Ski down Ventina',
    edge: { type: 'piste', difficulty: 'red', distance: 2000, duration: 10, name: 'Ventina' },
    fromNode: { name: 'Plateau', elevation: 3480 }, toNode: { name: 'Cervinia', elevation: 2050 },
  }],
  warnings: [], totalDistance: 2000, skiingDistance: 2000, verticalDrop: 1430, totalDuration: 10, maxDifficulty: 'red',
} as unknown as RouteResult;

function panel(recording: boolean) {
  const props = { route, recording, onStart: vi.fn(), onShare: vi.fn(), onClear: vi.fn(), selectedStepIndex: null, onStepClick: vi.fn() };
  render(<RoutePanel {...props} />);
  return props;
}

describe('RoutePanel', () => {
  it('has Start as the first button, then Share and Clear, and no Finished', () => {
    const p = panel(false);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Start', 'Share', 'Clear']);
    fireEvent.click(screen.getByText('Start'));
    expect(p.onStart).toHaveBeenCalledTimes(1);
    expect(p.onClear).not.toHaveBeenCalled();
  });
  it('says Recording instead of Start while a recording is running', () => {
    panel(true);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Recording', 'Share', 'Clear']);
  });
});
