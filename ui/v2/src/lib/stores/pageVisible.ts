// Shared page-visibility store. Reflects `document.visibilityState === 'visible'`.
// Components use `visibleInterval(fn, ms)` (below) to auto-pause their poll timers
// when the user switches to another browser tab / minimizes the window / puts the
// machine to sleep. On visibility resume, the fn runs immediately then the
// interval resumes.
//
// Rationale: heavy Angel-backed endpoints (chain, oi-flow, breadth, movers) fire
// every 25-60s per open component. When the tab is hidden they're pure waste and
// contribute to rate-limit pressure. This gate cuts hidden-tab traffic to zero
// with no impact on visible experience.

import { readable, get, type Readable } from 'svelte/store';
import { browser } from '$app/environment';

function isVisible(): boolean {
  if (!browser) return true;
  return document.visibilityState === 'visible';
}

export const pageVisible: Readable<boolean> = readable<boolean>(isVisible(), (set) => {
  if (!browser) return;
  const onChange = () => set(isVisible());
  document.addEventListener('visibilitychange', onChange);
  // Also react to window focus/blur — Safari sometimes flags "visible" while
  // the window is behind another and blur/focus is a safer supplemental signal.
  window.addEventListener('focus', onChange);
  window.addEventListener('blur', onChange);
  return () => {
    document.removeEventListener('visibilitychange', onChange);
    window.removeEventListener('focus', onChange);
    window.removeEventListener('blur', onChange);
  };
});

/**
 * setInterval-alike that:
 *   • fires `fn` immediately on visible transition (fresh data after resume)
 *   • pauses the timer when tab is hidden
 *   • fires the interval at `ms` cadence while visible
 *
 * Returns a stop() function; call it in onDestroy.
 *
 * Note: `fn` should be idempotent — the immediate-on-resume fire may
 * overlap with the caller's onMount `load()`. That's fine for GET data
 * loaders but keep it in mind for anything with side effects.
 */
export function visibleInterval(fn: () => void, ms: number): () => void {
  if (!browser) return () => {};
  let timer: ReturnType<typeof setInterval> | null = null;
  const start = () => { if (!timer) timer = setInterval(fn, ms); };
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const gateOnce = get(pageVisible);
  if (gateOnce) start();
  const unsub = pageVisible.subscribe((v) => {
    if (v) {
      // Resumed visibility — fresh load, then resume interval.
      try { fn(); } catch { /* caller-owned */ }
      start();
    } else {
      stop();
    }
  });
  return () => { stop(); unsub(); };
}
