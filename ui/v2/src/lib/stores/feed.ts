// Shared SSE feed store. One EventSource per session, fan-out via Svelte stores.
// Survives navigation between SvelteKit pages (created once on the client).
import { writable, type Readable } from 'svelte/store';
import { browser } from '$app/environment';
import type { SpotMap, SpotTick, Idea } from '$lib/api/types';

type Status = 'idle' | 'connecting' | 'open' | 'closed' | 'error';

// Phase 5 — real-time chain: option_tick payload now includes oiChange so
// the OptionChainTable can render the OI Change column live without polling.
export interface OptionTick {
  underlying: string;
  expiry: string;
  strike: number;
  optionType: 'CE' | 'PE';
  symbol: string;
  ltp?: number;
  oi?: number;
  oiChange?: number;
  ts: number;
  token?: string | number;
}

const _spots = writable<SpotMap>({});
const _options = writable<Record<string, OptionTick>>({}); // keyed by token
const _status = writable<Status>('idle');
const _lastEventAt = writable<number>(0);

// Lightweight pub/sub for `idea_created`. We don't keep ideas in a store
// because the IdeasSummary component already maintains its own list — this
// is just a fire-and-forget notifier for the notifications module.
type IdeaListener = (idea: Idea) => void;
const _ideaListeners = new Set<IdeaListener>();
export function onIdeaCreated(fn: IdeaListener): () => void {
  _ideaListeners.add(fn);
  return () => _ideaListeners.delete(fn);
}

// V2: time-stop and trailing-stop pub/sub. Same fan-out pattern.
export interface IdeaTimestopEvent {
  id: number; symbol: string; trade_type: string;
  strike: number; leg_symbol: string;
  emit_spot: number; current_spot: number;
  move_pts: number; risk_pts: number; elapsed_min: number;
}
export interface IdeaTrailBreakEvent {
  id: number; symbol: string; trade_type: string;
  strike: number; leg_symbol: string;
  current_spot: number; ema21: number;
  direction: 'above' | 'below';
}
export interface IdeaPartialBookEvent {
  id: number; symbol: string; trade_type: string;
  strike: number; leg_symbol: string;
  entry_price: number; current_price: number; return_pct: number;
}
// P3.V2.3: emitted when the FVG/OB that triggered a V2 idea flips to
// filled/invalidated/broken. Server auto-dismisses the idea when this fires.
export interface IdeaThesisInvalidatedEvent {
  id: number; symbol: string; trade_type: string;
  strike: number; leg_symbol: string;
  trigger_type: string | null;
  reason: string;                         // 'fvg_filled' | 'fvg_invalidated' | 'ob_broken'
  zone: {
    id: number; timeframe: string;
    top: number; bottom: number;
    direction: string; status: string;
  };
}
// P4A: emitted when OI direction has flipped against a held trade for two
// consecutive scans. Alert-only (server does NOT auto-dismiss — OI is a
// softer signal than a structural zone flip).
export interface IdeaOiFlipEvent {
  id: number; symbol: string; trade_type: string;
  strike: number; leg_symbol: string;
  trade_side_wanted: 'bullish' | 'bearish';
  oi_direction: 'bullish' | 'bearish';   // opposite of trade_side_wanted by construction
  oi_score: number | null;
  reasons: string[];
  samples: number;
}
type TimestopListener  = (e: IdeaTimestopEvent) => void;
type TrailBreakListener = (e: IdeaTrailBreakEvent) => void;
type PartialBookListener = (e: IdeaPartialBookEvent) => void;
type ThesisInvalidatedListener = (e: IdeaThesisInvalidatedEvent) => void;
type OiFlipListener = (e: IdeaOiFlipEvent) => void;
const _timestopListeners  = new Set<TimestopListener>();
const _trailBreakListeners = new Set<TrailBreakListener>();
const _partialBookListeners = new Set<PartialBookListener>();
const _thesisInvalidatedListeners = new Set<ThesisInvalidatedListener>();
const _oiFlipListeners = new Set<OiFlipListener>();
export function onIdeaTimestop(fn: TimestopListener): () => void {
  _timestopListeners.add(fn);
  return () => _timestopListeners.delete(fn);
}
export function onIdeaTrailBreak(fn: TrailBreakListener): () => void {
  _trailBreakListeners.add(fn);
  return () => _trailBreakListeners.delete(fn);
}
export function onIdeaPartialBook(fn: PartialBookListener): () => void {
  _partialBookListeners.add(fn);
  return () => _partialBookListeners.delete(fn);
}
export function onIdeaThesisInvalidated(fn: ThesisInvalidatedListener): () => void {
  _thesisInvalidatedListeners.add(fn);
  return () => _thesisInvalidatedListeners.delete(fn);
}
export function onIdeaOiFlip(fn: OiFlipListener): () => void {
  _oiFlipListeners.add(fn);
  return () => _oiFlipListeners.delete(fn);
}

let es: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let backoff = 1000;
const MAX_BACKOFF = 30_000;

function _connect() {
  if (!browser) return;
  if (es) return;
  _status.set('connecting');
  es = new EventSource('/api/stream');

  es.addEventListener('snapshot', (e: MessageEvent) => {
    try {
      const snap = JSON.parse(e.data) as SpotMap;
      _spots.set(snap);
      _lastEventAt.set(Date.now());
    } catch { /* ignore */ }
  });

  es.addEventListener('option_snapshot', (e: MessageEvent) => {
    try {
      const snap = JSON.parse(e.data) as Record<string, OptionTick>;
      _options.set(snap);
      _lastEventAt.set(Date.now());
    } catch { /* ignore */ }
  });

  es.addEventListener('tick', (e: MessageEvent) => {
    try {
      const t = JSON.parse(e.data) as SpotTick;
      _spots.update((s) => ({ ...s, [t.name]: t }));
      _lastEventAt.set(Date.now());
    } catch { /* ignore */ }
  });

  es.addEventListener('option_tick', (e: MessageEvent) => {
    try {
      const t = JSON.parse(e.data) as OptionTick;
      const key = String(t.token ?? t.symbol);
      _options.update((m) => ({ ...m, [key]: { ...m[key], ...t } }));
      _lastEventAt.set(Date.now());
    } catch { /* ignore */ }
  });

  es.addEventListener('idea_created', (e: MessageEvent) => {
    try {
      const idea = JSON.parse(e.data) as Idea;
      _lastEventAt.set(Date.now());
      for (const fn of _ideaListeners) {
        try { fn(idea); } catch { /* listener errors must not poison others */ }
      }
    } catch { /* ignore */ }
  });

  es.addEventListener('idea_timestop', (e: MessageEvent) => {
    try {
      const ev = JSON.parse(e.data) as IdeaTimestopEvent;
      _lastEventAt.set(Date.now());
      for (const fn of _timestopListeners) {
        try { fn(ev); } catch { /* listener errors must not poison others */ }
      }
    } catch { /* ignore */ }
  });

  es.addEventListener('idea_trail_break', (e: MessageEvent) => {
    try {
      const ev = JSON.parse(e.data) as IdeaTrailBreakEvent;
      _lastEventAt.set(Date.now());
      for (const fn of _trailBreakListeners) {
        try { fn(ev); } catch { /* listener errors must not poison others */ }
      }
    } catch { /* ignore */ }
  });

  es.addEventListener('idea_partial_book', (e: MessageEvent) => {
    try {
      const ev = JSON.parse(e.data) as IdeaPartialBookEvent;
      _lastEventAt.set(Date.now());
      for (const fn of _partialBookListeners) {
        try { fn(ev); } catch { /* listener errors must not poison others */ }
      }
    } catch { /* ignore */ }
  });

  es.addEventListener('idea_thesis_invalidated', (e: MessageEvent) => {
    try {
      const ev = JSON.parse(e.data) as IdeaThesisInvalidatedEvent;
      _lastEventAt.set(Date.now());
      for (const fn of _thesisInvalidatedListeners) {
        try { fn(ev); } catch { /* listener errors must not poison others */ }
      }
    } catch { /* ignore */ }
  });

  es.addEventListener('idea_oi_flip', (e: MessageEvent) => {
    try {
      const ev = JSON.parse(e.data) as IdeaOiFlipEvent;
      _lastEventAt.set(Date.now());
      for (const fn of _oiFlipListeners) {
        try { fn(ev); } catch { /* listener errors must not poison others */ }
      }
    } catch { /* ignore */ }
  });

  es.onopen = () => {
    _status.set('open');
    backoff = 1000;
  };

  es.onerror = () => {
    _status.set('error');
    _teardown();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      backoff = Math.min(MAX_BACKOFF, backoff * 2);
      _connect();
    }, backoff);
  };
}

function _teardown() {
  if (es) {
    try { es.close(); } catch { /* ignore */ }
    es = null;
  }
}

// Public API
export function startFeed() {
  if (!browser) return;
  _connect();
}

export function stopFeed() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  _teardown();
  _status.set('closed');
}

// Exported as Readable, but they're the underlying writables — readonly()
// was wrapping them in a way that confused Svelte 5's derived/auto-subscribe
// machinery. Components must not call .set/.update on these.
export const spots: Readable<SpotMap> = _spots;
export const optionTicks: Readable<Record<string, OptionTick>> = _options;
export const feedStatus: Readable<Status> = _status;
export const lastEventAt: Readable<number> = _lastEventAt;
