import { memo, useEffect, useRef, useState } from 'react';

/** How long the exit button must be held (ms). A single tap must never exit. */
export const POCKET_EXIT_HOLD_MS = 1500;
/** Dim but readable on pure black: contrast about 5.6:1 (AA needs 4.5:1). */
const DIM = '#808690';
/** The message under the headline: a little brighter than DIM, contrast about 12:1. */
const LIGHT = '#c0c5cc';
/** Warnings: amber on black, contrast about 12:1. */
const WARN = '#fbbf24';
/** The numbers on screen refresh this rarely, to save battery. */
const REFRESH_MS = 30_000;

interface Summary {
  startedAt: number | null;
  /** Wall-clock time the last GPS fix arrived. */
  lastFixAt: number | null;
  /** Wall-clock time a fix was last ACCEPTED into the track (not just received). */
  lastAcceptedAt?: number | null;
  totalDistance: number;
}

/** After this long without a GPS fix the screen stops claiming that tracking is on. */
export const STALE_FIX_MS = 60_000;

interface PocketModeProps {
  /** Reads current numbers on demand; must be a stable reference. */
  getSummary: () => Summary;
  /** Plain warnings to show on this screen (save failed, screen may turn off, ...). */
  notices?: string[];
  onExit: () => void;
}

export function formatElapsed(ms: number): string {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

function formatDistance(meters: number): string {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
}

/**
 * Full-screen, pure-black screen for carrying the phone in a pocket while
 * recording. Static (no animation), refreshes every 30 s, and only a
 * press-and-hold on the button leaves it.
 */
export const PocketMode = memo(function PocketMode({ getSummary, notices = [], onExit }: PocketModeProps) {
  const read = () => {
    const s = getSummary();
    const sinceFix = s.lastFixAt ? Date.now() - s.lastFixAt : 0;
    return {
      elapsed: s.startedAt ? formatElapsed(Date.now() - s.startedAt) : '',
      distance: formatDistance(s.totalDistance),
      staleMin: sinceFix > STALE_FIX_MS ? Math.max(1, Math.floor(sinceFix / 60000)) : 0,
      weak: s.lastAcceptedAt != null && Date.now() - s.lastAcceptedAt > STALE_FIX_MS,
    };
  };
  const [view, setView] = useState(read);
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdButtonRef = useRef<HTMLButtonElement>(null);

  // Move focus into the dialog (to the exit control) and give it back on exit.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    holdButtonRef.current?.focus();
    return () => { opener?.focus?.(); };
  }, []);

  useEffect(() => {
    const id = setInterval(() => setView(read()), REFRESH_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getSummary]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const beginHold = () => {
    if (timerRef.current) return;
    setHolding(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      onExit();
    }, POCKET_EXIT_HOLD_MS);
  };
  const cancelHold = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pocket mode"
      aria-describedby="pocket-mode-screen-on pocket-mode-hint"
      className="fixed inset-0 z-[20000] flex flex-col items-center justify-center gap-8 [@media(max-height:620px)]:gap-3 px-4 select-none"
      style={{ backgroundColor: '#000000', touchAction: 'none', overscrollBehavior: 'none' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* The power button cannot be blocked, and a locked phone gives a web app no location. */}
      <div id="pocket-mode-screen-on" className="text-center space-y-3 [@media(max-height:620px)]:space-y-1 max-w-sm landscape:max-w-2xl">
        <div className="text-4xl [@media(max-height:620px)]:text-3xl font-extrabold uppercase leading-tight" style={{ color: WARN }}>
          Don't turn the screen off!
        </div>
        <div className="text-lg [@media(max-height:620px)]:text-base" style={{ color: LIGHT }}>
          It stops the recording. Just slip your phone in your pocket and go catch some powder! <span aria-hidden="true">❄️⛷️</span>
        </div>
      </div>

      <div className="text-center space-y-2">
        {view.staleMin > 0 ? (
          <div className="text-base" style={{ color: WARN }}>
            No GPS signal. Last fix {view.staleMin} min ago.
          </div>
        ) : view.weak ? (
          <div className="text-base" style={{ color: WARN }}>
            Weak GPS signal, not recording distance.
          </div>
        ) : (
          <div className="text-base" style={{ color: DIM }}>Tracking on</div>
        )}
        <div className="text-3xl font-semibold" style={{ color: DIM }}>{view.distance}</div>
        {view.elapsed && <div className="text-lg" style={{ color: DIM }}>{view.elapsed}</div>}
      </div>

      {notices.length > 0 && (
        <div role="alert" className="max-w-xs text-center text-sm space-y-1 px-4" style={{ color: WARN }}>
          {notices.map((n) => <div key={n}>{n}</div>)}
        </div>
      )}

      <div className="text-center space-y-3">
        <button
          ref={holdButtonRef}
          type="button"
          aria-label="Hold to exit pocket mode. Press and hold for one and a half seconds."
          onPointerDown={beginHold}
          onPointerUp={cancelHold}
          onPointerCancel={cancelHold}
          onPointerLeave={cancelHold}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
              e.preventDefault();
              beginHold();
            }
          }}
          onKeyUp={(e) => {
            if (e.key === 'Enter' || e.key === ' ') cancelHold();
          }}
          onBlur={cancelHold}
          className={`px-8 py-4 rounded-xl border text-base ${
            holding ? 'border-gray-400 bg-gray-800 text-gray-200' : 'border-gray-600 text-gray-400'
          }`}
          style={{ touchAction: 'none', WebkitTouchCallout: 'none' }}
        >
          {holding ? 'Keep holding…' : 'Hold to exit'}
        </button>
        <div id="pocket-mode-hint" className="text-sm text-gray-400">
          Press and hold the button to leave pocket mode.
        </div>
        {/* For keyboard and screen-reader users, who cannot press and hold. It is
            visually clipped to nothing, so a touch in a pocket cannot hit it. */}
        <button type="button" className="sr-only" onClick={onExit}>
          Exit pocket mode now
        </button>
      </div>
    </div>
  );
});
