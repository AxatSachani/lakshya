// Server-side shapes (mirror server.js responses).
export type Underlying = 'NIFTY' | 'BANKNIFTY' | 'SENSEX' | 'INDIAVIX';

export interface SpotTick {
  name: Underlying;
  ltp: number;
  ts: number;
  changePct: number | null;
  changePoints: number | null;
  prevClose: number | null;
}

export type SpotMap = Partial<Record<Underlying, SpotTick>>;

export interface Health {
  ok: boolean;
  marketOpen: boolean;
  wsReady: boolean;
  ist: string;
}

export interface BiasTF {
  close?: number;
  bias?: 'Bullish' | 'Bearish' | 'Neutral';
  signals?: string[];
  bullScore?: number;
  bearScore?: number;
  rsi?: number;
  macdHist?: number;
  vwap?: { value: number; kind: string };
  error?: string;
}

export interface BiasSnapshot {
  startedAt?: string;
  istTime?: string;
  results: Record<string, Record<string, BiasTF>>;
}

// Real shape from SQLite (mirrors the columns in ui/src/db.js + enrichment from scanner).
export interface Idea {
  id: number;
  created_at?: string;
  ist_time?: string;
  symbol: string;              // "NSE:NIFTY" / "BSE:SENSEX"
  trade_type: 'CE_buy' | 'PE_buy';
  direction?: string;          // "BULLISH" / "BEARISH" (informational)
  status: string;              // open / followed / hit_t1 / hit_t2 / hit_stop / dismissed
  confidence?: string;
  // Spot-level levels:
  spot?: number | null;
  stop?: number | null;
  target_1?: number | null;
  target_2?: number | null;
  risk_points?: number | null;
  strike?: number | null;
  leg_symbol?: string | null;
  premium_at_emit?: number | null;
  // Greeks at emit:
  delta?: number | null;
  theta?: number | null;
  iv?: number | null;
  oi?: number | null;
  iv_regime?: string | null;
  atm_iv?: number | null;
  max_pain?: number | null;
  max_pain_bias?: string | null;
  pcr?: number | null;
  // Lists already parsed by db.js getters
  reasoning?: string[];
  warnings?: string[];
  invalidation?: string;
  // Nested enrichment with premium block etc.
  enrichment?: {
    underlying?: string;
    expiry?: string;
    spot?: number;
    atm?: number;
    pickedStrike?: number;
    leg?: { symbol?: string; ltp?: number; delta?: number; theta?: number; iv?: number; oi?: number; vega?: number };
    premium?: { entry: number; target_1: number; target_2: number; stop: number; risk_per_lot: number; pct_t1: number; pct_t2: number };
    thetaPctPerDay?: number;
    ivRegime?: { atmIV: number | null; label: string };
    maxPain?: { strike: number; bias: string };
    pcr?: { value: number | null; bias?: string };
    confidenceAdjustments?: string[];
  };
  // Telegram tracking
  telegram_sent_at?: string | null;
  telegram_send_count?: number;
  telegram_message_id?: number | null;
  // Terminal-status timestamps (set when user marks a status via /api/archive/ideas PATCH)
  followed_at?: string | null;
  hit_t1_at?: string | null;
  hit_t2_at?: string | null;
  hit_stop_at?: string | null;
  dismissed_at?: string | null;
  notes?: string | null;
  // V2: auto-outcome labeler (separate from manual status)
  auto_label_status?: 'hit_t1' | 'hit_t2' | 'hit_sl' | 'expired' | 'never_triggered' | null;
  auto_label_entered_at?: string | null;
  auto_label_outcome_at?: string | null;
  auto_label_run_at?: string | null;
  auto_label_entry_price?: number | null;
  auto_label_exit_price?: number | null;
  auto_label_error?: string | null;
  // V2 rich detail — MFE/MAE/near-miss/trace + trail-stop sim
  auto_label_mfe_price?: number | null;
  auto_label_mfe_at?: string | null;
  auto_label_mae_price?: number | null;
  auto_label_mae_at?: string | null;
  auto_label_max_favor_pct?: number | null;
  auto_label_max_adverse_pct?: number | null;
  auto_label_bars_to_outcome?: number | null;
  auto_label_bars_to_mfe?: number | null;
  auto_label_bars_to_mae?: number | null;
  auto_label_near_miss?: boolean | number | null;  // SQLite returns 0/1, Postgres true/false
  auto_label_trace?: {
    levels?: { entry: number; stop: number; target_1: number; target_2: number };
    mfe?: { price: number; at: string; return_pct: number; bars_from_entry: number };
    mae?: { price: number; at: string; return_pct: number; bars_from_entry: number };
    outcome?: { status: string; at: string; price: number; bars_from_entry: number };
    near_misses?: {
      t1?: { closest_price: number; closest_at: string; missed_by: number; missed_by_pct: number } | null;
      t2?: { closest_price: number; closest_at: string; missed_by: number; missed_by_pct: number } | null;
      sl?: { closest_price: number; closest_at: string; avoided_by: number; avoided_by_pct: number } | null;
    };
    post_t1?: { peak_after_t1: number; trough_after_t1: number; t2_close_distance_pct: number | null; final_close: number; reverted_below_entry: boolean } | null;
    summary?: string;
  } | null;
  auto_label_trail_status?: 'hit_trail' | 'rode_to_outcome' | 'never_triggered' | 'no_data' | null;
  auto_label_trail_at?: string | null;
  auto_label_trail_price?: number | null;
  // V2: watcher notification stamps
  timestop_notified_at?: string | null;
  trail_notified_at?: string | null;
  // V4 anticipation engine
  engine_version?: 'v1' | 'v2' | null;
  watchlist_signal_id?: number | null;
  entry_context?: {
    trigger_type?: string;
    trigger_detail?: string;
    anchor_price?: number;
    fvg_id?: number | null;
    ob_id?: number | null;
    watchlist_signal_id?: number | null;
    watchlist_score?: number;
    watchlist_factors?: Record<string, unknown>;
  } | null;
}

export interface OptionLeg {
  symbol: string;
  token: string | number;
  ltp?: number;
  oi?: number;
  oiChange?: number;
  volume?: number;
  delta?: number | null;
  theta?: number | null;
  vega?: number | null;
  gamma?: number | null;
  iv?: number | null;
}

export interface ChainRow {
  strike: number;
  CE: OptionLeg | null;
  PE: OptionLeg | null;
}

export interface ChainResp {
  underlying: string;
  expiry: string;
  spot: number;
  atm: number;
  rows: ChainRow[];
  analytics: {
    maxPain: { strike: number; lossUnits: number };
    pcr: { ceOI: number; peOI: number; pcr: number | null };
    ivRegime: { atmIV: number | null; label: string };
    fetchedAt: string;
  };
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CandleResp {
  underlying: string;
  instrument: string;
  source: 'FUT' | 'CASH';
  tf: string;
  bars: Candle[];
}

export interface Sector {
  key: string;
  label: string;
  symbol: string;
  token: string;
  ltp: number | null;
  changePct: number | null;
  changePoints: number | null;
  prevClose: number | null;
  high: number | null;
  low: number | null;
}

export interface SectorsResp {
  sectors: Sector[];
  fetchedAt: string;
}

export interface Mover {
  symbol: string;
  tradingSymbol: string;
  token: string;
  ltp: number | null;
  changePct: number | null;
  changePoints: number | null;
  // Price-tab enrichment: day OHLC from getQuote FULL.
  high: number | null;
  low: number | null;
  open: number | null;
  close: number | null;
  // OI-tab fields: absolute OI + net change (buildup / unwinding amount).
  oi: number | null;
  oiChange: number | null;
}

export interface MoversResp {
  type: string;
  expiry: string;
  items: Mover[];
  fetchedAt: string;
}

export interface ExpiriesResp {
  expiries: Partial<Record<'NIFTY' | 'BANKNIFTY' | 'SENSEX', string | null>>;
  fetchedAt: string;
}

export interface Stock {
  symbol: string;
  company_name: string | null;
  industry: string | null;
  sector: string | null;
  isin: string | null;
  weight_pct: number | null;
  weight_rank: number | null;
  weight_as_of: string | null;
  angel_token: string | null;
  angel_exch: string | null;
  ltp: number | null;
  changePct: number | null;
  changePoints: number | null;
  prevClose: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
}

export interface StocksResp {
  underlying: string;
  count: number;
  stocks: Stock[];
  fetchedAt: string;
}

export interface BreadthEntry {
  up: number;
  down: number;
  flat: number;
  unknown: number;
  total: number;
  ratio: number | null;
}

export interface BreadthResp {
  breadth: Partial<Record<'NIFTY' | 'BANKNIFTY' | 'SENSEX', BreadthEntry | null>>;
  fetchedAt: string;
}

export interface IndicatorSnap {
  tf: string;
  close: number;
  high: number;
  low: number;
  time: number;
  ema20: number | null;
  ema50: number | null;
  rsi: number | null;
  macd: { line: number; signal: number; hist: number; histPrev: number } | null;
  vwap: { value: number; kind: string } | null;
  adx: { adx: number; plusDI: number; minusDI: number } | null;
  bias: {
    bias: 'Bullish' | 'Bearish' | 'Neutral' | 'Insufficient';
    signals: string[];
    bullScore: number;
    bearScore: number;
  };
  error?: string;
}

export interface DeepBias {
  underlying: string;
  fetchedAt: string;
  perTF: Record<string, IndicatorSnap>;
  composite: {
    score: number;
    label: string;
    breakdown: Array<{
      tf: string;
      weight: number;
      bias: string;
      bull: number;
      bear: number;
      contribution: number;
    }>;
  };
  structure: { label: string; detail: string } | null;
  divergence: { bullish: boolean; bearish: boolean; detail: string | null } | null;
  sr: {
    support: Array<{ price: number; count: number }>;
    resistance: Array<{ price: number; count: number }>;
  } | null;
  errors: Record<string, string>;
}

export interface IvTermPoint {
  expiry: string;
  atmIV: number | null;
  label: string;
  atm?: number;
  spot?: number;
  error?: string;
}

export interface IvTermResp {
  underlying: string;
  series: IvTermPoint[];
  fetchedAt: string;
}

export interface StrikeParsed {
  underlying: string;
  expiry: string;
  strike: number;
  optionType: 'CE' | 'PE';
}

export interface StrikeSnapshot {
  symbol: string;
  parsed: StrikeParsed;
  spot: number;
  expiry: string;
  atm: number;
  maxPain: number | null;
  ivRegime: { atmIV: number | null; label: string };
  pcr: { ceOI: number; peOI: number; pcr: number | null };
  leg: {
    symbol: string;
    token: string | number;
    ltp: number | null;
    oi: number | null;
    oiChange: number | null;
    volume: number | null;
    delta: number | null;
    theta: number | null;
    vega: number | null;
    gamma: number | null;
    iv: number | null;
  };
  fetchedAt: string;
}

export interface StrikeCandles {
  symbol: string;
  parsed: StrikeParsed;
  leg: { symbol: string; token: string; exch: string };
  tf: string;
  optionBars: Candle[];
  spotBars: Candle[];
}

export interface IdeasResp {
  ideas: Idea[];
}

export interface TodayCounts {
  total?: number;
  bull?: number;
  bear?: number;
  open?: number;
  followed?: number;
  wins?: number;
  losses?: number;
  [k: string]: number | undefined;
}
