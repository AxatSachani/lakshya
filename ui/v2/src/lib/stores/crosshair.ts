// Cross-pane crosshair sync. ScalperChart instances both publish their own
// crosshair time on hover and subscribe to others so the three panes line up.
import { writable } from 'svelte/store';

export interface CrosshairSync {
  time: number | null;   // seconds (Lightweight Charts time type for intraday)
  source: string | null; // pane id of the chart that emitted, so receivers can skip self-echo
}

export const crosshair = writable<CrosshairSync>({ time: null, source: null });
