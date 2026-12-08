/**
 * App updates, owned by the page.
 *
 * The service worker still takes over as soon as a new version is installed (so the next launch
 * always gets the new version), but the page decides WHEN to reload onto it: only when the app is
 * safe to reload (see registerReloadGuard). A recording must never be interrupted by an update.
 *
 * This is the only code that registers the service worker or reloads for an update.
 */

type Guard = () => boolean;
const guards = new Set<Guard>();

/** The app registers a function that says whether reloading right now would lose or stop anything. */
export function registerReloadGuard(guard: Guard): () => void {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

/** True only if the app has said it is safe. With no guard registered (not started yet), it is not. */
export function isSafeToReload(): boolean {
  if (guards.size === 0) return false;
  try {
    for (const g of guards) if (!g()) return false;
    return true;
  } catch {
    return false;
  }
}

export const RELOAD_CHECK_MS = 3_000;
export const UPDATE_CHECK_MS = 60 * 60_000;
/** Never reload twice within this time, whatever happens: a safety net against reload loops. */
export const MIN_RELOAD_SPACING_MS = 60_000;
const LAST_RELOAD_KEY = 'app-update-last-reload';

interface WorkerContainer {
  readonly controller: unknown;
  addEventListener(type: 'controllerchange', listener: () => void): void;
  removeEventListener(type: 'controllerchange', listener: () => void): void;
  register(url: string, options?: { scope?: string }): Promise<{ update(): Promise<unknown> }>;
}

export interface UpdateEnv {
  /** navigator.serviceWorker, or undefined where service workers are unavailable. */
  container: WorkerContainer | undefined;
  reload: () => void;
  now: () => number;
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined;
  workerUrl: string;
  scope: string;
  /** How often a pending update re-checks whether it is safe now. */
  pollMs: number;
}

function browserEnv(): UpdateEnv {
  let storage: Storage | undefined;
  try { storage = window.sessionStorage; } catch { storage = undefined; }
  const base = import.meta.env.BASE_URL;
  return {
    container: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined,
    reload: () => window.location.reload(),
    now: () => Date.now(),
    storage,
    workerUrl: `${base}sw.js`,
    scope: base,
    pollMs: RELOAD_CHECK_MS,
  };
}

/**
 * Register the worker, look for updates, and reload onto an update that has taken over once
 * (and only once) the app says it is safe. Returns a function that stops everything.
 */
export function startUpdateWatcher(env: UpdateEnv = browserEnv()): () => void {
  const { container } = env;
  if (!container) return () => {}; // no service workers here: nothing to update

  // The very first install also takes control; that is not an update and never reloads.
  let wasControlled = !!container.controller;
  let pending = false;
  let reloading = false;
  let poll: ReturnType<typeof setInterval> | null = null;
  let hourly: ReturnType<typeof setInterval> | null = null;
  let registration: { update(): Promise<unknown> } | null = null;

  const stopPolling = () => { if (poll) { clearInterval(poll); poll = null; } };

  const recentlyReloaded = () => {
    try {
      const last = Number(env.storage?.getItem(LAST_RELOAD_KEY));
      return Number.isFinite(last) && last > 0 && env.now() - last < MIN_RELOAD_SPACING_MS;
    } catch { return false; }
  };

  const tryReload = () => {
    if (!pending || reloading) return;
    // Checked here, synchronously, immediately before reloading: nothing can change in between.
    if (!isSafeToReload() || recentlyReloaded()) {
      if (!poll) poll = setInterval(tryReload, env.pollMs); // stays pending; try again shortly
      return;
    }
    reloading = true;
    stopPolling();
    try { env.storage?.setItem(LAST_RELOAD_KEY, String(env.now())); } catch { /* no storage: still reload once */ }
    env.reload();
  };

  const onControllerChange = () => {
    if (!container.controller) return;
    if (!wasControlled) { wasControlled = true; return; } // first install
    pending = true;
    tryReload();
  };

  const checkForUpdate = () => { registration?.update().catch(() => {}); };
  const onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    checkForUpdate();
    tryReload();
  };

  container.addEventListener('controllerchange', onControllerChange);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  container.register(env.workerUrl, { scope: env.scope })
    .then((reg) => {
      registration = reg;
      checkForUpdate();
      hourly = setInterval(checkForUpdate, UPDATE_CHECK_MS);
    })
    .catch(() => {}); // e.g. offline or blocked: the app works without it

  return () => {
    container.removeEventListener('controllerchange', onControllerChange);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    stopPolling();
    if (hourly) clearInterval(hourly);
  };
}
