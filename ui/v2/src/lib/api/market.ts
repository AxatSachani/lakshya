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
  candles: (u: string, tf: string = '5', cash = false) =>
    api.get<CandleResp>(`/api/candles/${encodeURIComponent(u)}?tf=${tf}${cash ? '&cash=1' : ''}`),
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
};

export interface SlCauseRow {
  cause: 'noise_stop' | 'thesis_invalidated_pre_sl' | 'session_edge' | 'mp_snap' | 'follow_through_failed' | string;
  n: number;
  avg_mfe: number | null;
  avg_mae: number | null;
  avg_bars: number | null;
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
