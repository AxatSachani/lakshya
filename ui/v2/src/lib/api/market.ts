import { api } from './client';
import type {
  SectorsResp, MoversResp, ExpiriesResp, BiasSnapshot,
  IdeasResp, TodayCounts, CandleResp, Health,
  StocksResp, BreadthResp, ChainResp, DeepBias, IvTermResp,
  StrikeSnapshot, StrikeCandles
} from './types';

export const market = {
  health: () => api.get<Health>('/api/health'),
  sectors: () => api.get<SectorsResp>('/api/sectors'),
  movers: (type: 'gainers' | 'losers' | 'oi-gainers' | 'oi-losers' = 'gainers') =>
    api.get<MoversResp>(`/api/movers?type=${type}`),
  expiries: () => api.get<ExpiriesResp>('/api/expiries'),
  bias: () => api.get<BiasSnapshot>('/api/bias'),
  ideas: (status?: string) => api.get<IdeasResp>(`/api/ideas${status ? `?status=${status}` : ''}`),
  today: () => api.get<TodayCounts>('/api/today'),
  candles: (u: string, tf: string = '5', cash = false, opts: { before?: number; days?: number } = {}) => {
    const qs = new URLSearchParams({ tf });
    if (cash) qs.set('cash', '1');
    if (opts.before != null) qs.set('before', String(opts.before));
    if (opts.days != null) qs.set('days', String(opts.days));
    return api.get<CandleResp>(`/api/candles/${encodeURIComponent(u)}?${qs}`);
  },
  stocks: (u: string) => api.get<StocksResp>(`/api/index/${encodeURIComponent(u)}/stocks`),
  breadth: () => api.get<BreadthResp>('/api/breadth'),
  chain: (u: string) => api.get<ChainResp>(`/api/chain/${encodeURIComponent(u)}`),
  deepBias: (u: string) => api.get<DeepBias>(`/api/index/${encodeURIComponent(u)}/deep-bias`),
  ivTerm: (u: string) => api.get<IvTermResp>(`/api/chain/${encodeURIComponent(u)}/iv-term`),
  strikeSnapshot: (sym: string) => api.get<StrikeSnapshot>(`/api/strike/${encodeURIComponent(sym)}/snapshot`),
  strikeCandles: (sym: string, tf: string = '5') => api.get<StrikeCandles>(`/api/strike/${encodeURIComponent(sym)}/candles?tf=${tf}`),
  archiveHealth: () => api.get<{ ok: boolean; latencyMs: number; lastSync: { id: string; run_at: string; trigger: string; ideas_inserted: number; ideas_updated: number; status: string; error: string | null } | null }>('/api/archive/health'),
  archiveSync: () => api.post<{ trigger: string; duration_ms: number; ideas_inserted: number; ideas_updated: number; ideas_unchanged: number; status: string; error: string | null }>('/api/archive/sync', { trigger: 'manual', scope: 'today' }),

  // ── Anticipation engine v2 ────────────────────────────────
  levels: (u: string, date?: string) =>
    api.get<{ ok: boolean; data: DailyLevels | null; fallback?: boolean }>(`/api/levels/${encodeURIComponent(u)}${date ? `?date=${date}` : ''}`),
  fvg: (u: string, tf?: string) =>
    api.get<{ ok: boolean; data: FvgZone[] }>(`/api/fvg/${encodeURIComponent(u)}${tf ? `?tf=${tf}` : ''}`),
  orderBlocks: (u: string, tf?: string) =>
    api.get<{ ok: boolean; data: OrderBlock[] }>(`/api/order-blocks/${encodeURIComponent(u)}${tf ? `?tf=${tf}` : ''}`),
  watchlist: (u?: string) =>
    api.get<{ ok: boolean; data: WatchlistSignal[] }>(`/api/watchlist${u ? `?symbol=${encodeURIComponent(u)}` : ''}`),
  maxPainHistory: (u: string, sinceHours = 8) =>
    api.get<{ ok: boolean; data: MaxPainPoint[] }>(`/api/max-pain/${encodeURIComponent(u)}?sinceHours=${sinceHours}`),
  basis: (u: string) =>
    api.get<{ ok: boolean; data: BasisSnapshot | null }>(`/api/basis/${encodeURIComponent(u)}`),
  tape: (u: string) =>
    api.get<{ ok: boolean; data: TapeSnapshot | null }>(`/api/tape/${encodeURIComponent(u)}`),
  oiFlow: (u: string) =>
    api.get<{ ok: boolean; data: OiFlowSnapshot | null }>(`/api/oi-flow/${encodeURIComponent(u)}`),
  v2Signals: (u: string) =>
    api.get<{ ok: boolean; data: V2SignalsSummary }>(`/api/v2-signals/${encodeURIComponent(u)}`),

  // P3.Future.2: SL cause-of-death distribution for the losses tile.
  slCauses: (hours = 168) =>
    api.get<{ ok: boolean; hours: number; data: SlCauseRow[] }>(`/api/sl-causes?hours=${hours}`),

  // P4B: Backtesting replay projection — what would post-P3 WR have been?
  replay: (days = 30) =>
    api.get<ReplayResult & { ok: boolean; cached: boolean }>(`/api/replay?days=${days}`),

  // P3.Future.3: history-tab archive endpoints. Powered by Postgres via
  // buildArchiveRouter — same shape the legacy /history.html called.
  archiveIdeas: (q: ArchiveQuery) =>
    api.get<{ ideas: import('./types').Idea[]; count: number }>(`/api/archive/ideas?${archiveQueryString(q)}`),
  archiveSummary: (q: ArchiveQuery) =>
    api.get<ArchiveSummary>(`/api/archive/summary?${archiveQueryString(q)}`),
};

export interface ArchiveQuery {
  from?: string;                    // YYYY-MM-DD
  to?: string;                      // YYYY-MM-DD
  status?: string[];                // ['open','followed',...]
  symbol?: string;                  // 'NIFTY' | 'BANKNIFTY' | 'SENSEX' partial match
  trade?: 'CE_buy' | 'PE_buy';
  confidence?: string[];            // ['High','Medium','Low']
  excludeToday?: boolean;
  limit?: number;
}

function archiveQueryString(q: ArchiveQuery): string {
  const parts: string[] = [];
  if (q.from) parts.push(`from=${encodeURIComponent(q.from)}`);
  if (q.to)   parts.push(`to=${encodeURIComponent(q.to)}`);
  if (q.status?.length) parts.push(`status=${encodeURIComponent(q.status.join(','))}`);
  if (q.symbol) parts.push(`symbol=${encodeURIComponent(q.symbol)}`);
  if (q.trade)  parts.push(`trade=${encodeURIComponent(q.trade)}`);
  if (q.confidence?.length) parts.push(`confidence=${encodeURIComponent(q.confidence.join(','))}`);
  if (q.excludeToday) parts.push(`excludeToday=1`);
  if (q.limit) parts.push(`limit=${q.limit}`);
  return parts.join('&');
}

export interface TradeHighlight {
  id: number;
  symbol: string;                              // e.g. "NIFTY" (prefix stripped)
  trade_type: 'CE_buy' | 'PE_buy';
  confidence: string | null;                   // High / Medium / Low
  status: 'hit_t1' | 'hit_t2' | 'hit_sl' | string;
  created_at: string;                          // ISO UTC
  bars: number | null;                         // minutes entry → outcome
  bars_to_mfe: number | null;                  // minutes entry → peak
  bars_to_mae: number | null;                  // minutes entry → trough
  entry_price: number | null;                  // auto-labeler entry (option ₹)
  exit_price: number | null;                   // auto-labeler exit (option ₹)
  mfe: number | null;                          // peak return %
  mae: number | null;                          // deepest drawdown %
  mfe_price: number | null;                    // peak option price
  mae_price: number | null;                    // trough option price
  sl_cause: string | null;                     // noise_stop / thesis_invalidated_pre_sl / …
  // "T2 also reached" — hit_t1 trades whose peak-after-T1 crossed T2.
  // Sourced from auto_label_trace.post_t1.t2_close_distance_pct <= 0.
  t2_reached?: boolean;
  t2_overshoot_pct?: number | null;            // how far past T2 (e.g. 13.4 means +13.4% beyond T2)
  peak_after_t1?: number | null;               // ₹ peak reached after T1 sealed
  premium: {
    entry: number | null;
    stop: number | null;
    target_1: number | null;
    target_2: number | null;
    pct_t1: number | null;                     // +% return at T1
    pct_t2: number | null;                     // +% return at T2
  };
}

export interface ArchiveSummary {
  total: number;
  followed: number; dismissed: number; open: number;
  hit_t1: number; hit_t2: number; hit_stop: number;
  wins: number; losses: number; win_rate_pct: number | null;
  // Auto-label section
  auto_labelled: number;
  auto_hit_t1: number; auto_hit_t2: number; auto_hit_sl: number;
  auto_expired: number; auto_never_triggered: number;
  auto_wins: number; auto_losses: number; auto_win_rate_pct: number | null;
  avg_mfe_pct: number | null; avg_mae_pct: number | null;
  near_misses: number;
  avg_win_minutes: number | null; avg_loss_minutes: number | null;
  t2_capture_pct: number | null;
  trail_would_have_won: number; trail_would_have_lost: number;
  by_symbol: Array<{ symbol: string; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null; avg_mae: number | null }>;
  // ── V3 deep insights (all optional so an older archive server can still serve summary) ──
  by_confidence?: Array<{ confidence: string; total: number; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null }>;
  by_direction_confidence?: Array<{ trade_type: 'CE_buy' | 'PE_buy'; confidence: string; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null }>;
  by_hour?: Array<{ hour: number; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null }>;
  mfe_distribution?: Array<{ range: string; label: string; count: number; pct: number }>;
  mae_distribution?: Array<{ range: string; label: string; count: number; pct: number }>;
  trail_impact?: {
    sl_saved_count: number;
    sl_avg_recovery_pct: number | null;
    win_cut_short_count: number;
    trail_rode_count: number;
    trail_hit_count: number;
  };
  near_miss_spotlight?: Array<{
    id: number; symbol: string; trade_type: 'CE_buy' | 'PE_buy'; confidence: string | null;
    entry_price: number | null; mfe_price: number | null; mfe_pct: number | null;
    exit_price: number | null; mae_pct: number | null;
    bars_to_mfe: number | null; bars_to_outcome: number | null;
    trail_status: string | null; trail_price: number | null;
  }>;
  calibration_health?: { state: 'monotonic' | 'flat' | 'inverted' | 'unknown'; message: string | null };
  // ── Extended insights (2026-08-01) ──
  sl_cause_distribution?: Array<{ cause: string; n: number; avg_mfe: number | null; avg_mae: number | null; avg_bars: number | null }>;
  by_engine?: Array<{ engine_version: 'v1' | 'v2' | string; total: number; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null; avg_mae: number | null }>;
  by_weekday?: Array<{ iso_dow: number; weekday: string; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null }>;
  by_iv_regime?: Array<{ iv_regime: string; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null }>;
  by_max_pain_bias?: Array<{ max_pain_bias: string; labelled: number; wins: number; losses: number; win_rate_pct: number | null; avg_mfe: number | null }>;
  best_trades?: Array<TradeHighlight>;
  worst_trades?: Array<TradeHighlight>;
  equity_curve?: Array<{ day: string; wins: number; losses: number; labelled: number; net: number; cumulative_net: number }>;
}

export interface SlCauseRow {
  cause: 'noise_stop' | 'thesis_invalidated_pre_sl' | 'session_edge' | 'mp_snap' | 'follow_through_failed' | string;
  n: number;
  avg_mfe: number | null;
  avg_mae: number | null;
  avg_bars: number | null;
}

export interface ReplayResult {
  window_days: number;
  generated_at: string;
  total_labeled: number;
  actual: { wins: number; hit_t1: number; hit_t2: number; losses: number; win_rate_pct: number | null };
  projected: {
    passed_emit_gates: number; suppressed_total: number;
    wins_optimistic: number; wins_adjusted: number; losses: number;
    win_rate_pct_optimistic: number | null; win_rate_pct_adjusted: number | null;
    wr_delta_pct: number | null;
  };
  suppressions_by_gate: Record<string, number>;
  early_exits: { total: number; would_have_won: number };
}

// ── Anticipation-engine response types ─────────────────
export interface DailyLevels {
  symbol: string; trade_date: string;
  prev_close: number | null; pdh: number | null; pdl: number | null;
  poc: number | null; vah: number | null; val: number | null;
  naked_poc?: Array<{ trade_date: string; poc: number }>;
}
export interface FvgZone {
  id: number; symbol: string; timeframe: string; direction: 'bullish' | 'bearish';
  top: number; bottom: number; formed_at: string; status: string;
}
export interface OrderBlock {
  id: number; symbol: string; timeframe: string; direction: 'bullish' | 'bearish';
  top: number; bottom: number; formed_at: string; status: string; displacement_atr: number | null;
}
export interface WatchlistSignal {
  id: number; symbol: string; direction: 'bullish' | 'bearish';
  score: number; factors: Record<string, unknown>; spot_at_emit: number | null;
  created_at: string; expires_at: string;
}
export interface MaxPainPoint {
  symbol: string; ts: string; max_pain: number; spot: number | null; delta_from_open: number | null;
}
export interface BasisSnapshot {
  underlying: string;
  spot: number; fut: number; fut_symbol: string;
  basis_pts: number; basis_bps: number; delta_bps_5m: number | null;
  state: 'flat' | 'widening' | 'compressing' | 'inverted';
  direction: 'flat' | 'bullish' | 'bearish';
  samples: number;
}
export interface TapeSnapshot {
  underlying: string; fut_symbol: string;
  ratio: number;
  direction: 'flat' | 'bullish' | 'bearish';
  delta_5m: number | null;
  buy: number; sell: number; ltp: number | null;
  samples: number;
}
export interface OiFlowSnapshot {
  score: number;
  direction: 'flat' | 'bullish' | 'bearish' | 'neutral';
  factors: { bull: number; bear: number; net: number; considered_strikes: number };
  reasons: string[];
  atm: number; spot: number;
  sampled_at: string; idea_id: number;
}
export interface V2SignalsSummary {
  symbol: string;
  fvg: Record<string, { bull: number; bear: number; total: number }>;
  ob: Record<string, { bull: number; bear: number; total: number }>;
}
