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
  archiveSync: () => api.post<{ trigger: string; duration_ms: number; ideas_inserted: number; ideas_updated: number; ideas_unchanged: number; status: string; error: string | null }>('/api/archive/sync', { trigger: 'manual', scope: 'today' })
};
