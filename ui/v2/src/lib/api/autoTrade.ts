// Client SDK for /api/archive/auto-trade — the auto-trading config store.
//
// Phase 1: config storage only. Phase 2 wires the click-to-place button on
// each idea + the SL/T1/T2/trailing-SL exit management loops against this
// config.

export type Confidence = 'High' | 'Medium' | 'Low';
export type EntryOrderType = 'LIMIT' | 'MARKET';
export type SlOrderType = 'SL_LIMIT';   // locked — SL-Market gets hunted, per user rule
export type ExitStyle = 'HALF_T1_HALF_TRAIL_T2' | 'FULL_AT_T1' | 'FULL_TRAIL';
export type TrailTf = '1m' | '3m' | '5m' | '15m';
export type AllocMode = 'FIXED' | 'PERCENT' | 'MAX';

export interface SymbolCfg {
  enabled: boolean;
  lots: number;
  allocation_mode: AllocMode;
  allocated_capital: number;    // used when allocation_mode = 'FIXED'
  allocated_percent: number;    // 0..100, used when allocation_mode = 'PERCENT'
}

export interface AngelBalance {
  available_cash: number;
  net: number;
  m2m_realized: number;
  m2m_unrealized: number;
  available_margin: number;
  utilised: number;
  fetched_at: string;
  cached: boolean;
}

export interface FiltersCfg {
  allow_confidences: Confidence[];
  max_concurrent_positions: number;
  daily_loss_limit_rupees: number;
}

export interface ExecutionCfg {
  entry_order_type: EntryOrderType;
  entry_limit_slippage_pct: number;
  sl_order_type: SlOrderType;
  sl_limit_slippage_pct: number;
  exit_style: ExitStyle;
  trail_ema_period: number;
  trail_ema_timeframe: TrailTf;
  eod_square_off_ist: string;                  // 'HH:MM' 24h IST
  premium_headroom_pct: number;                // headroom below allocated capital, e.g. 10%
}

export interface AutoTradeConfig {
  id: 1;
  enabled: boolean;
  paper_mode: boolean;
  symbols_config: Record<'NIFTY' | 'BANKNIFTY' | 'SENSEX', SymbolCfg>;
  filters_config: FiltersCfg;
  execution_config: ExecutionCfg;
  updated_at: string;
}

// Save payload — partial input; server merges into existing row.
export type AutoTradeConfigInput = Partial<Omit<AutoTradeConfig, 'id' | 'updated_at'>>;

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

export interface AutoTradeOrder {
  id: number;
  idea_id: number;
  symbol: string;
  underlying: string;
  trade_type: string;
  leg_symbol: string | null;
  token: string | null;
  exchange: string | null;
  paper_mode: boolean;
  lots: number;
  lot_size: number;
  qty: number;
  entry_price: number;
  stop_price: number | null;
  target_1: number | null;
  target_2: number | null;
  allocation_mode: string;
  capital_used: number;
  allocated_cap_snapshot: number | null;
  status: string;
  broker_order_id: string | null;
  exit_price: number | null;
  realized_pnl: number | null;
  exit_reason: string | null;
  notes: string | null;
  // Phase 2C — partial-exit tracking
  t1_exit_at: string | null;
  t1_exit_price: number | null;
  t1_exit_qty: number | null;
  t1_realized_pnl: number | null;
  trailed_stop_price: number | null;
  peak_ltp: number | null;
  last_monitor_at: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export const autoTradeApi = {
  get: () => _http<AutoTradeConfig>('/api/archive/auto-trade/config'),
  save: (body: AutoTradeConfigInput) => _http<AutoTradeConfig>('/api/archive/auto-trade/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }),
  balance: () => _http<AngelBalance>('/api/archive/auto-trade/balance'),
  listOrders: (status: 'open' | 'closed' | 'all' = 'open') =>
    _http<{ rows: AutoTradeOrder[] }>(`/api/archive/auto-trade/orders?status=${status}`),
  placeOrder: (ideaId: number) =>
    _http<AutoTradeOrder>('/api/archive/auto-trade/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idea_id: ideaId }),
    }),
  closeOrder: (id: number, exitPrice?: number) =>
    _http<AutoTradeOrder>(`/api/archive/auto-trade/orders/${id}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(exitPrice != null ? { exit_price: exitPrice } : {}),
    }),
  refreshOrderStatus: (id: number) =>
    _http<AutoTradeOrder>(`/api/archive/auto-trade/orders/${id}/refresh-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  killSwitch: () =>
    _http<{
      disarmed: boolean;
      closed: Array<{ id: number; exit_price: number; realized_pnl: number; broker_error: string | null }>;
      failed: Array<{ step?: string; order_id?: number; reason: string }>;
    }>('/api/archive/auto-trade/orders/kill-switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
};
