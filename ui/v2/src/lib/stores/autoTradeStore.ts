// Lightweight singleton store for auto-trade config + Angel balance +
// live orders. Any component that needs to render a gate-check button
// (IdeaTile / IdeasTable) can call `ensureLoaded()` and then read the
// reactive stores. Config auto-refreshes every 30s in the background so
// changes on the /auto-trade page propagate to open Idea views.

import { readable, writable, derived, get } from 'svelte/store';
import { autoTradeApi, type AutoTradeConfig, type AngelBalance, type AutoTradeOrder } from '$lib/api/autoTrade';

export const autoTradeConfig  = writable<AutoTradeConfig | null>(null);
export const angelBalance     = writable<AngelBalance | null>(null);
export const openOrders       = writable<AutoTradeOrder[]>([]);
export const autoTradeLoading = writable(false);
export const autoTradeError   = writable<string | null>(null);

let _boot: Promise<void> | null = null;
let _refreshInterval: ReturnType<typeof setInterval> | null = null;

async function _loadAll() {
  autoTradeLoading.set(true);
  autoTradeError.set(null);
  try {
    const [cfg, bal, orders] = await Promise.allSettled([
      autoTradeApi.get(),
      autoTradeApi.balance(),
      autoTradeApi.listOrders('open'),
    ]);
    if (cfg.status === 'fulfilled') autoTradeConfig.set(cfg.value);
    if (bal.status === 'fulfilled') angelBalance.set(bal.value);
    else if (bal.status === 'rejected') angelBalance.set(null);
    if (orders.status === 'fulfilled') {
      openOrders.set(orders.value.rows);
      // Any LIVE order still in pending/placed? Refresh its broker status.
      // Fire-and-forget; failures are non-fatal (network hiccup, Angel down).
      const stillPending = orders.value.rows.filter(
        o => !o.paper_mode && (o.status === 'pending' || o.status === 'placed'),
      );
      Promise.allSettled(stillPending.map(o => autoTradeApi.refreshOrderStatus(o.id)))
        .then(results => {
          const updated: typeof orders.value.rows = [];
          for (const r of results) if (r.status === 'fulfilled') updated.push(r.value);
          if (updated.length) {
            openOrders.update(list => list.map(o => updated.find(u => u.id === o.id) || o));
          }
        });
    }
  } catch (e) {
    autoTradeError.set(e instanceof Error ? e.message : String(e));
  } finally {
    autoTradeLoading.set(false);
  }
}

/** Idempotent — first call kicks off fetch + 30s refresh; subsequent calls no-op. */
export function ensureAutoTradeLoaded(): Promise<void> {
  if (!_boot) {
    _boot = _loadAll();
    if (typeof window !== 'undefined' && !_refreshInterval) {
      _refreshInterval = setInterval(_loadAll, 30_000);
    }
  }
  return _boot;
}

/** Force-reload — call after saving config or placing an order. */
export async function refreshAutoTrade(): Promise<void> {
  await _loadAll();
}

/** True if the auto-trade tab has never been visited AND no data loaded yet. */
export const autoTradeReady = derived(
  [autoTradeConfig, angelBalance],
  ([$cfg, $bal]) => $cfg != null,
);
