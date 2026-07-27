// Indian equity market hours: Mon-Fri 09:15-15:30 IST.
// Used by every polling component on the dashboard so we don't hammer Angel
// while the exchanges are shut.
//
// IST = UTC+5:30 fixed (no DST), so we can do all the math in UTC without
// pulling in a tz library. Holidays aren't covered — for those the user just
// sees the panel showing the prior session's last-known data.

import { readable } from 'svelte/store';
import { browser } from '$app/environment';

export interface MarketStatus {
  open: boolean;
  /** Minutes until next open (when closed). 0 if open. */
  minutesToOpen: number;
  /** Minutes until close (when open). 0 if closed. */
  minutesToClose: number;
  /** Human label: "open" / "closed (pre-open)" / "closed (post-close)" / "closed (weekend)". */
  label: string;
}

const OPEN_HM = 9 * 60 + 15;   // 09:15
const CLOSE_HM = 15 * 60 + 30; // 15:30

function compute(nowMs = Date.now()): MarketStatus {
  // Shift to IST and read calendar fields off the shifted UTC clock.
  const ist = new Date(nowMs + 5.5 * 3600 * 1000);
  const day = ist.getUTCDay();
  const hm = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const weekend = day === 0 || day === 6;

  if (!weekend && hm >= OPEN_HM && hm <= CLOSE_HM) {
    return { open: true, minutesToOpen: 0, minutesToClose: CLOSE_HM - hm, label: 'open' };
  }

  let label = 'closed';
  if (weekend) label = 'closed (weekend)';
  else if (hm < OPEN_HM) label = 'closed (pre-open)';
  else label = 'closed (post-close)';

  // Minutes until next open. We don't need precision below a minute.
  let minutesToOpen = 0;
  if (weekend) {
    // Friday=5 → +2 days, Saturday=6 → +2 days, Sunday=0 → +1 day, etc.
    let daysToMon = day === 6 ? 2 : day === 0 ? 1 : 0;
    minutesToOpen = daysToMon * 24 * 60 + OPEN_HM - hm;
  } else if (hm < OPEN_HM) {
    minutesToOpen = OPEN_HM - hm;
  } else {
    // Past close on a weekday → next weekday morning (Fri → Mon, others → tomorrow)
    const daysAhead = day === 5 ? 3 : 1;
    minutesToOpen = daysAhead * 24 * 60 - hm + OPEN_HM;
  }
  return { open: false, minutesToOpen, minutesToClose: 0, label };
}

export const marketStatus = readable<MarketStatus>(compute(), (set) => {
  if (!browser) return;
  // First tick is immediate; then every 30s — finer than per-minute so the
  // RefreshTimer can react quickly when the bell rings.
  set(compute());
  const t = setInterval(() => set(compute()), 30_000);
  return () => clearInterval(t);
});
