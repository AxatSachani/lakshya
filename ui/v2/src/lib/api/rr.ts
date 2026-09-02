// Client SDK for /api/archive/rr — the standalone R:R calculator store.
// The math itself lives in $lib/rr/calc.ts (pure functions, easy to unit-test);
// this file is only responsible for CRUD over HTTP.

export interface RrTarget {
  price: number;
  allocation_pct: number | null;   // 0..100; null means "not using allocation split"
  label: string | null;            // optional short label ("T1", "resistance")
}

export type TradeType = 'CE_buy' | 'PE_buy' | 'CE_sell' | 'PE_sell';

export interface RrCalculation {
  id: number;
  name: string | null;
  symbol: string;
  trade_type: TradeType;
  lot_size: number;
  lots: number;
  entry_price: number;
  stop_price: number;
  targets: RrTarget[];
  account_size: number | null;
  brokerage_per_lot: number | null;
  include_costs: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

// Payload for POST/PATCH — same shape minus server-managed fields.
export type RrCalculationInput = Omit<RrCalculation, 'id' | 'created_at' | 'updated_at'>;

export interface RrPresets {
  lot_sizes: Record<string, number>;
  symbols_with_presets: string[];
}

async function _http<T>(url: string, opts: RequestInit = {}): Promise<T> {
  const r = await fetch(url, {
    ...opts,
    headers: { Accept: 'application/json', ...(opts.headers || {}) },
  });
  if (!r.ok) {
    let body = '';
    try { body = await r.text(); } catch { /* ignore */ }
    throw new Error(`${r.status} ${r.statusText} — ${body.slice(0, 300)}`);
  }
  return r.json() as Promise<T>;
}

export const rrApi = {
  list: () => _http<{ rows: RrCalculation[] }>('/api/archive/rr'),
  presets: () => _http<RrPresets>('/api/archive/rr/presets'),
  create: (body: RrCalculationInput) => _http<RrCalculation>('/api/archive/rr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }),
  update: (id: number, body: RrCalculationInput) => _http<RrCalculation>(`/api/archive/rr/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }),
  remove: (id: number) => _http<{ deleted: number }>(`/api/archive/rr/${id}`, { method: 'DELETE' }),
};
