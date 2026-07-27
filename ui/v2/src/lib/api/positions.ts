// Positions API — notional P&L rollup for all "followed" ideas.
import { api } from './client';
import type { Idea } from './types';

export interface PositionRow extends Idea {
  lot_size: number;
  qty_lots: number;
  total_qty: number;
  current_ltp: number | null;
  invested: number | null;
  market_value: number | null;
  pnl_rs: number | null;
  pnl_pct: number | null;
  risk_rs: number | null;
  target_t1_rs: number | null;
  target_t2_rs: number | null;
}

export interface PortfolioSummary {
  count: number;
  invested: number;
  market_value: number;
  pnl_rs: number;
  pnl_pct: number | null;
  risk_rs: number;
  winners: number;
  losers: number;
  by_symbol: Record<string, number>;
  by_side: { CE: number; PE: number };
  realized_today_rs: number;
}

export interface ClosedTodayRow {
  id: number;
  symbol: string;
  trade_type: string;
  strike: number | null;
  status: string;
  entry: number | null;
  exit: number | null;
  qty_lots: number;
  lot_size: number;
  pnl_rs: number | null;
}

export interface PositionsResp {
  summary: PortfolioSummary;
  positions: PositionRow[];
  closed_today: ClosedTodayRow[];
}

export const positionsApi = {
  get: () => api.get<PositionsResp>('/api/positions'),
  broker: () => api.get<BrokerPositionsResp>('/api/broker/positions'),
  setQty: (id: number, qty: number) =>
    api.post<{ idea: Idea }>(`/api/ideas/${id}/qty`, { qty_lots: qty }),
};

// ── Broker positions (Angel getPosition, enriched with idea context) ──
export interface BrokerPosition {
  tradingsymbol: string;
  symboltoken: string;
  exchange: string;
  producttype: string;
  netqty: number;
  buyqty: number;
  sellqty: number;
  buyavgprice: number;
  sellavgprice: number;
  ltp: number;
  pnl: number;
  realized: number;
  unrealized: number;
  is_open: boolean;
  idea_id: number | null;
  confidence: string | null;
  strike: number | null;
  trade_type: string | null;
  symbol: string | null;
  stop: number | null;
  t1: number | null;
  t2: number | null;
  entry: number | null;
  thesis: string[];
  warnings: string[];
}
export interface BrokerSummary {
  count: number;
  closed_count: number;
  total_pnl: number;
  total_unrealized: number;
  total_realized: number;
  matched_to_ideas: number;
}
export interface BrokerPositionsResp {
  summary: BrokerSummary;
  positions: BrokerPosition[];
  closed_today: BrokerPosition[];
}
