// trading-flow local dashboard server.
// - WebSocket V2 to Angel One for live ticks (LTP for indices + VIX + ATM strikes)
// - SSE pipeline to the browser (no polling for prices)
// - REST endpoints for chain, ideas, sessions

import express from 'express';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { EventEmitter } from 'node:events';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..', '..');
dotenv.config({ path: join(PROJECT_ROOT, 'angel-one', '.env') });

// Lazy import angel-one modules
const angel = {};
async function angelLoaded() {
  if (angel.client) return angel;
  angel.client = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'client.js'));
  angel.instruments = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'instruments.js'));
  angel.chain = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'optionChain.js'));
  angel.ws = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'ws.js'));
  return angel;
}

import {
  listIdeas, getIdea, updateIdeaStatus, todayCounts, db,
  getTelegramSendInfo, recordTelegramSend,
  listOpenIdeasForWatcher, setAutoLabel,
  markTimestopNotified, markTrailNotified, markPartialBookNotified,
  closeIdeaWithReason,
  getSetting, setSetting, getAllSettings,
  setIdeaQty,
  getDailyLevels, listFvgZones, listOrderBlocks,
  getMaxPainHistory, getBreadthHistory, listActiveWatchlist,
  getFvgZoneById, getOrderBlockById, markThesisInvalidated,
  slCauseSummary,
  recentOiFlow, markOiFlipNotified,
  getOpeningOiMap,
} from './db.js';
import { runAutoLabel } from './auto_label.js';
import { buildArchiveRouter } from './archive_api.js';
import { localOnly } from './local_only.js';
import { FALLBACK_LOT_SIZES } from './lot_sizes.js';
import { buildRrRouter } from './rr_api.js';
import { buildAutoTradeRouter } from './auto_trade_api.js';
import { buildAutoTradeOrdersRouter } from './auto_trade_orders_api.js';
import { startAutoTradeMonitor, forceTick as autoTradeForceTick } from './auto_trade_monitor.js';
import { reconcileAutoTradePositions } from './auto_trade_notifications.js';
import {
  sendIdeaNotification, isConfigured as isTelegramConfigured,
  sendIdeaAlert, fetchUpdates, answerCallback, editAlertOutcome,
} from './telegram.js';

const SESSIONS_DIR = join(PROJECT_ROOT, 'data', 'sessions');
const IDEAS_DIR = join(PROJECT_ROOT, 'data', 'ideas');

function nowIST() { return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })); }
function inMarketHours() {
  const d = nowIST(); const day = d.getDay();
  if (day === 0 || day === 6) return false;
  const hm = d.getHours() * 60 + d.getMinutes();
  return hm >= 9 * 60 + 15 && hm <= 15 * 60 + 30;
}
function latestFile(dir) {
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  if (!files.length) return null;
  files.sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
  return join(dir, files[0]);
}

// -------------------- Live tick bus --------------------
const tickBus = new EventEmitter();
tickBus.setMaxListeners(50);
const lastTickByName = {}; // { NIFTY: { ltp, ts, ... }, ... }
const tokenToName = {};    // { "99926000": "NIFTY", ... }
const closePriceByName = {}; // for change % computation
let wsClient = null;
let wsReady = false;
let lastTickTs = 0;

// Token meta for option strikes: { token -> { underlying, strike, optionType } }
const optionTokenMeta = {};
const lastOptionTickByToken = {};

// Phase 5 — real-time chain infrastructure.
// _openingOiCache: keyed by `${underlying}-${expiry}`, holds the day's opening
//   OI map (loaded lazily from oi_snapshot table, refreshed daily). Used to
//   compute oiChange for each WS tick without a DB round-trip.
// _optionTickLastEmit: per-token last SSE emit timestamp for throttling.
const _openingOiCache = new Map();          // key → Map(`${strike}-${side}` → opening_oi)
const _openingOiCacheDay = new Map();        // key → trade_date; invalidates cache on day roll
const _optionTickLastEmit = new Map();      // token → ms since epoch
function _istDate() { return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10); }
function _openingOiFor(underlying, expiry, strike, optionType) {
  if (!underlying || !expiry || !strike || !optionType) return null;
  const today = _istDate();
  const cacheKey = `${underlying}-${expiry}`;
  if (_openingOiCacheDay.get(cacheKey) !== today) {
    // First lookup of the day for this leg group — load from snapshot.
    try { _openingOiCache.set(cacheKey, getOpeningOiMap(underlying, today, expiry)); }
    catch { _openingOiCache.set(cacheKey, new Map()); }
    _openingOiCacheDay.set(cacheKey, today);
  }
  const legKey = `${strike}-${optionType}`;
  const opening = _openingOiCache.get(cacheKey)?.get(legKey);
  return opening == null ? null : opening;
}

async function bootWS() {
  const { ws, instruments, client, chain } = await angelLoaded();
  const symbols = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'INDIAVIX'];
  const tokensByExch = new Map();
  const exchTokensForClose = { NSE: [], BSE: [] };
  for (const s of symbols) {
    const r = await instruments.findIndex(s);
    if (!r) continue;
    const ec = r.exch_seg === 'BSE' ? ws.EXCH.bse_cm : ws.EXCH.nse_cm;
    if (!tokensByExch.has(ec)) tokensByExch.set(ec, []);
    tokensByExch.get(ec).push(String(r.token));
    tokenToName[String(r.token)] = s;
    exchTokensForClose[r.exch_seg].push(String(r.token));
  }
  // Initial prev-close fetch. We then refresh this periodically — Angel's
  // `close` field is the previous trading day's close, and a long-running
  // process can drift if it bridges days. Periodic refresh also picks up
  // Angel's officially-computed netChange/percentChange so the dashboard
  // matches their site exactly.
  async function refreshPrevClose() {
    try {
      const q = await client.getQuote({ mode: 'OHLC', exchangeTokens: exchTokensForClose });
      const updated = [];
      for (const item of q?.fetched || []) {
        const name = tokenToName[String(item.symbolToken)];
        if (!name || item.close == null) continue;
        const wasClose = closePriceByName[name];
        if (wasClose !== item.close) {
          updated.push(`${name} ${wasClose || '∅'}→${item.close}`);
          closePriceByName[name] = item.close;
        }
        // Reseed change values from Angel's pre-computed netChange/percentChange.
        // Between refreshes WS ticks update LTP and we recompute locally.
        if (lastTickByName[name] && item.ltp != null) {
          lastTickByName[name] = {
            ...lastTickByName[name],
            ltp: item.ltp,
            changePct: item.percentChange ?? lastTickByName[name].changePct,
            changePoints: item.netChange ?? lastTickByName[name].changePoints,
            prevClose: item.close,
          };
        }
      }
      if (updated.length) console.log(`[ws] prev-close refreshed: ${updated.join(', ')}`);
    } catch (e) { console.warn('[ws] prev-close refresh failed:', e.message); }
  }
  await refreshPrevClose();
  setInterval(refreshPrevClose, 5 * 60 * 1000); // every 5 min

  const indexTokenList = [...tokensByExch.entries()].map(([exchangeType, tokens]) => ({ exchangeType, tokens }));
  wsClient = await ws.startStream({
    subscriptions: [{ mode: 1, tokenList: indexTokenList }],
    onOpen: () => {
      wsReady = true;
      console.log('[ws] connected, indices subscribed');
      // On every (re)connect, re-push the option-strike subscriptions and
      // re-prime closePrice via REST so we don't keep yesterday's close.
      subscribedOptionTokens.clear();
      subscribeChainStrikes(false).catch((e) => console.warn('[ws] resub after reconnect failed:', e.message));
    },
    onError: (e) => console.error('[ws] error:', e.message),
    onStale: (reason) => console.warn(`[ws] stale: ${reason} — reconnecting`),
    onClose: ({ code, reason }) => { wsReady = false; console.warn(`[ws] closed (${code}) ${reason || ''}`); },
    onTick: (t) => {
      lastTickTs = Date.now();
      const name = tokenToName[String(t.token)];
      const optMeta = optionTokenMeta[String(t.token)];
      if (name) {
        const close = closePriceByName[name];
        const changePct = close ? +(((t.ltp - close) / close) * 100).toFixed(2) : null;
        const changePoints = close ? +(t.ltp - close).toFixed(2) : null;
        const data = { name, ltp: t.ltp, ts: t.ts, changePct, changePoints, prevClose: close };
        lastTickByName[name] = data;
        tickBus.emit('tick', data);
      } else if (optMeta) {
        const data = { ...optMeta, ltp: t.ltp, ts: t.ts };
        if (t.oi != null) data.oi = t.oi;
        const prev = lastOptionTickByToken[String(t.token)];
        if (prev && data.oi == null) data.oi = prev.oi;
        // Phase 5 — real-time chain: enrich the tick with oiChange = current
        // OI − opening OI (from the day's snapshot). This is what the browser
        // needs to update the OI Change column live without polling /api/chain.
        if (data.oi != null) {
          const opening = _openingOiFor(optMeta.underlying, optMeta.expiry, optMeta.strike, optMeta.optionType);
          if (opening != null) data.oiChange = data.oi - opening;
        }
        lastOptionTickByToken[String(t.token)] = data;
        // Throttle per token to 1 emit/sec — WS ticks can burst 5-10×/sec on
        // active strikes; browser doesn't need that granularity for a table.
        const now = Date.now();
        const lastEmit = _optionTickLastEmit.get(t.token) || 0;
        if (now - lastEmit >= 1000) {
          _optionTickLastEmit.set(t.token, now);
          tickBus.emit('option_tick', data);
        }
      } else {
        // unknown token — log occasionally for debugging
        if (Math.random() < 0.01) console.warn('[ws] unknown token', t.token);
      }
    },
  });

  // Subscribe ATM±5 strikes per underlying
  await subscribeChainStrikes(true);
  setInterval(() => subscribeChainStrikes(false).catch((e) => console.warn('[ws] re-sub failed:', e.message)), 5 * 60 * 1000);
}

const subscribedOptionTokens = new Set();

async function subscribeChainStrikes(initial) {
  const { ws, chain } = await angelLoaded();
  const underlyings = ['NIFTY', 'BANKNIFTY', 'SENSEX'];
  // Group new tokens by exchange code
  const nfoTokens = [];
  const bfoTokens = [];
  for (const u of underlyings) {
    try {
      // strikeWindow MUST match the chain endpoint's window so every visible row has live ticks.
      const c = await chain.buildChain({ underlying: u, strikeWindow: 12 });
      for (const row of c.rows) {
        for (const leg of [row.CE, row.PE]) {
          if (!leg?.token) continue;
          const tok = String(leg.token);
          optionTokenMeta[tok] = { underlying: u, expiry: c.expiry, strike: row.strike, optionType: leg.symbol?.endsWith('PE') ? 'PE' : 'CE', symbol: leg.symbol };
          if (subscribedOptionTokens.has(tok)) continue;
          subscribedOptionTokens.add(tok);
          (u === 'SENSEX' ? bfoTokens : nfoTokens).push(tok);
        }
      }
    } catch (e) {
      console.warn(`[ws] subscribeChain ${u} failed:`, e.message);
    }
  }
  const tokenList = [];
  if (nfoTokens.length) tokenList.push({ exchangeType: ws.EXCH.nse_fo, tokens: nfoTokens });
  if (bfoTokens.length) tokenList.push({ exchangeType: ws.EXCH.bse_fo, tokens: bfoTokens });
  if (tokenList.length && wsClient) {
    wsClient.subscribe({ mode: 3, tokenList });
    console.log(`[ws] subscribed ${nfoTokens.length + bfoTokens.length} ${initial ? 'initial' : 'new'} option strikes`);
  }
}

// -------------------- Express --------------------
const app = express();
app.use(localOnly());
app.use(express.json());
app.use((req, _res, next) => { req.t0 = Date.now(); next(); });

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    marketOpen: inMarketHours(),
    wsReady,
    lastTickTs: lastTickTs || null,
    lastTickAgeMs: lastTickTs ? Date.now() - lastTickTs : null,
    ist: nowIST().toISOString(),
  });
});

// Cross-process new-idea watcher. The scanner runs in a separate Node process
// (LaunchAgent) and writes ideas directly to SQLite. We tail the table by
// polling `max(id)` every 1s — cheap on a local file (microseconds) — and emit
// an `idea_created` event the moment a new row appears. Only active when at
// least one SSE client is subscribed, so idle browser = idle CPU.
let _ideaSubscribers = 0;
let _lastIdeaId = 0;
let _ideaWatcher = null;

try {
  const seedRow = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM ideas').get();
  _lastIdeaId = Number(seedRow?.id || 0);
} catch (e) { console.warn('[ideas] seed max(id) failed:', e.message); }

async function _maybeAutoSendTelegram(idea) {
  const enabled = getSetting('telegram.autoSendNewIdeas', false);
  if (!enabled) return;
  if (!isTelegramConfigured()) return;
  try {
    const r = await sendIdeaNotification(idea);
    if (r && r.ok && r.message_id != null) {
      // Record first message id + chat id so trail/time/partial updates
      // can reply-to this message and thread on Telegram.
      recordTelegramSend(idea.id, r.message_id, null, r.chat_id);
    } else if (r && !r.ok) {
      console.warn(`[telegram-auto] send failed for idea ${idea.id}: ${r.reason || r.error || 'unknown'}`);
    }
  } catch (e) {
    console.warn(`[telegram-auto] exception for idea ${idea.id}:`, e.message);
  }
}

function _startIdeaWatcher() {
  if (_ideaWatcher) return;
  _ideaWatcher = setInterval(() => {
    try {
      const rows = db.prepare('SELECT id FROM ideas WHERE id > ? ORDER BY id').all(_lastIdeaId);
      if (!rows.length) return;
      for (const r of rows) {
        const idea = getIdea(r.id);
        if (!idea) continue;
        _lastIdeaId = Math.max(_lastIdeaId, r.id);
        tickBus.emit('idea_created', idea);
        // Auto-Telegram happens regardless of whether any SSE client is listening,
        // so ideas fire out even if no browser is open.
        _maybeAutoSendTelegram(idea);
        // Live ticks: subscribe the new idea's option leg so the LiveIdeaTracker
        // in the browser starts receiving realtime price updates immediately.
        _subscribeLegForLive(idea).catch(() => { /* non-fatal */ });
      }
    } catch (e) {
      console.warn('[ideas] poll failed:', e.message);
    }
  }, 1000);
}

function _stopIdeaWatcher() {
  if (_ideaWatcher) { clearInterval(_ideaWatcher); _ideaWatcher = null; }
}

// ---- V2: open-idea quality watcher (time-stop + trailing-stop) ----
// Runs every 30s while SSE clients are connected. For each currently-open idea:
//   • Time stop: if 20 min elapsed since created_at AND spot has moved less
//     than 20% of the idea's risk distance, fire `idea_timestop` once.
//   • Trail break: fetch 5m bars of the underlying, compute EMA21. If spot
//     crossed against direction (CE_buy → spot < EMA21; PE_buy → spot > EMA21),
//     fire `idea_trail_break` once.
let _openWatcher = null;
const TIMESTOP_MIN_ELAPSED_MIN = 20;
const TIMESTOP_PROGRESS_FRAC   = 0.2; // < 20% of risk = "no progress"
const PARTIAL_BOOK_PCT         = 20;  // V3: notify at +20% premium return ("MFE alert")
const TRAIL_BAR_CACHE = new Map(); // `${u}:5m` → { at, bars, ema21 }
const TRAIL_BAR_TTL_MS = 60_000;

function _emaLast(values, period = 21) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

async function _fetchEMA21For(underlying) {
  const key = `${underlying}:5m`;
  const cached = TRAIL_BAR_CACHE.get(key);
  if (cached && Date.now() - cached.at < TRAIL_BAR_TTL_MS) return cached;
  try {
    const { client, instruments } = await angelLoaded();
    const inst = await instruments.findIndex(underlying);
    if (!inst) return null;
    const todate = new Date();
    const fromdate = new Date(todate.getTime() - 2 * 86400 * 1000);
    const candles = await client.getCandles({
      exchange: inst.exch_seg,
      symboltoken: String(inst.token),
      interval: 'FIVE_MINUTE',
      fromdate: fmtDate(fromdate),
      todate: fmtDate(todate),
    });
    const closes = (candles || []).map((r) => +r[4]);
    const ema21 = _emaLast(closes, 21);
    const entry = { at: Date.now(), ema21, closes };
    TRAIL_BAR_CACHE.set(key, entry);
    return entry;
  } catch (e) {
    console.warn(`[trail] EMA21 fetch failed for ${underlying}:`, e.message);
    return null;
  }
}

async function _runOpenIdeaChecks() {
  let rows;
  try { rows = listOpenIdeasForWatcher(); }
  catch (e) { console.warn('[v2] watcher list failed:', e.message); return; }
  if (!rows.length) return;

  for (const r of rows) {
    const idea = getIdea(r.id);
    if (!idea) continue;
    const ageMs = Date.now() - new Date(idea.created_at).getTime();

    // ---- Time stop ----
    if (!idea.timestop_notified_at && ageMs >= TIMESTOP_MIN_ELAPSED_MIN * 60 * 1000) {
      const underlying = idea.symbol.replace(/^(NSE|BSE):/, '');
      const tick = lastTickByName[underlying];
      const currentSpot = tick?.ltp;
      const riskPts = idea.risk_points;
      if (currentSpot != null && riskPts > 0) {
        const moveAbs = Math.abs(currentSpot - idea.spot);
        const moveFrac = moveAbs / riskPts;
        if (moveFrac < TIMESTOP_PROGRESS_FRAC) {
          markTimestopNotified(idea.id);
          const payload = {
            id: idea.id, symbol: idea.symbol, trade_type: idea.trade_type,
            strike: idea.strike, leg_symbol: idea.leg_symbol,
            emit_spot: idea.spot, current_spot: currentSpot,
            move_pts: +moveAbs.toFixed(2),
            risk_pts: riskPts,
            elapsed_min: Math.round(ageMs / 60000),
          };
          tickBus.emit('idea_timestop', payload);
          _maybeSendTgAlert(idea, 'time_stop', payload);
        }
      }
    }

    // ---- Trail break ----
    if (!idea.trail_notified_at) {
      const underlying = idea.symbol.replace(/^(NSE|BSE):/, '');
      const tick = lastTickByName[underlying];
      const currentSpot = tick?.ltp;
      if (currentSpot != null) {
        const ec = await _fetchEMA21For(underlying);
        if (ec?.ema21 != null) {
          const isCE = idea.trade_type === 'CE_buy';
          const broken = isCE ? currentSpot < ec.ema21 : currentSpot > ec.ema21;
          if (broken) {
            markTrailNotified(idea.id);
            const payload = {
              id: idea.id, symbol: idea.symbol, trade_type: idea.trade_type,
              strike: idea.strike, leg_symbol: idea.leg_symbol,
              current_spot: currentSpot,
              ema21: +ec.ema21.toFixed(2),
              direction: isCE ? 'below' : 'above',
            };
            tickBus.emit('idea_trail_break', payload);
            _maybeSendTgAlert(idea, 'trail_break', payload);
          }
        }
      }
    }

    // ---- P3.V2.3: THESIS INVALIDATION ----
    // The FVG/OB/reclaim setup that caused the emit can die while the trade
    // is still open. When the underlying zone flips to filled/invalidated/
    // broken, the reason to hold the trade is gone — riding it to SL is
    // hope, not thesis. Auto-dismiss. Fired once per idea.
    if (!idea.thesis_invalidated_at && (idea.engine_version === 'v2' || r.engine_version === 'v2')) {
      let inv = null;
      let ec = null;
      try { ec = idea.entry_context || (r.entry_context_json ? JSON.parse(r.entry_context_json) : null); }
      catch { ec = null; }
      if (ec?.fvg_id) {
        const z = getFvgZoneById(ec.fvg_id);
        if (z && ['filled', 'invalidated'].includes(z.status)) {
          inv = {
            reason: `fvg_${z.status}`,
            zone: { id: z.id, timeframe: z.timeframe, top: z.top, bottom: z.bottom, direction: z.direction, status: z.status },
          };
        }
      } else if (ec?.ob_id) {
        const z = getOrderBlockById(ec.ob_id);
        if (z && z.status === 'broken') {
          inv = {
            reason: 'ob_broken',
            zone: { id: z.id, timeframe: z.timeframe, top: z.top, bottom: z.bottom, direction: z.direction, status: z.status },
          };
        }
      }
      if (inv) {
        try {
          markThesisInvalidated(idea.id, inv.reason);
          closeIdeaWithReason(idea.id, 'dismissed', `thesis_invalidated:${inv.reason}`);
          const payload = {
            id: idea.id, symbol: idea.symbol, trade_type: idea.trade_type,
            strike: idea.strike, leg_symbol: idea.leg_symbol,
            trigger_type: ec.trigger_type ?? null,
            reason: inv.reason,
            zone: inv.zone,
          };
          tickBus.emit('idea_thesis_invalidated', payload);
          if (typeof _maybeSendTgAlert === 'function') _maybeSendTgAlert(idea, 'thesis_invalidated', payload);
        } catch (e) { console.warn('[v2] thesis-invalidate close failed:', e.message); }
        continue;  // skip remaining checks — idea is closed now
      }
    }

    // ---- P4A: OI-FLIP EXIT (V2 ideas only) ----
    // While a trade is held, OI reloading against the trade's direction is a
    // structural warning: writers are positioning against continuation.
    // Requires TWO consecutive scans on the wrong side to fire (dampens
    // noise from a single reversal-then-recovery scan).
    // Alert-only (not auto-dismiss) — OI is softer than an FVG-fill so the
    // user retains judgment. Matches trail_break UX.
    if (!idea.oi_flip_notified_at && (idea.engine_version === 'v2' || r.engine_version === 'v2')) {
      try {
        const wantDir = idea.trade_type === 'CE_buy' ? 'bullish' : 'bearish';
        const oppDir  = idea.trade_type === 'CE_buy' ? 'bearish' : 'bullish';
        const rows = recentOiFlow(idea.symbol, 2);
        // Only fire once we have 2 samples both post-emit; those are needed
        // for the "two consecutive" gate.
        const postEmit = rows.filter((x) => x.ts > idea.created_at);
        if (postEmit.length >= 2
            && postEmit[0].direction === oppDir
            && postEmit[1].direction === oppDir) {
          markOiFlipNotified(idea.id);
          const payload = {
            id: idea.id, symbol: idea.symbol, trade_type: idea.trade_type,
            strike: idea.strike, leg_symbol: idea.leg_symbol,
            trade_side_wanted: wantDir,
            oi_direction: oppDir,
            oi_score: postEmit[0].score,
            reasons: (postEmit[0].reasons || []).slice(0, 3),
            samples: postEmit.length,
          };
          tickBus.emit('idea_oi_flip', payload);
          if (typeof _maybeSendTgAlert === 'function') _maybeSendTgAlert(idea, 'oi_flip', payload);
        }
      } catch (e) { console.warn('[v2] oi-flip check failed:', e.message); }
    }

    // ---- Partial book at +20% MFE (V3 — calibration learnings) ----
    // 70% of trades peak in first 15 min; avg 90 min from peak to SL. This
    // alert catches the peak before it decays back into stop-out territory.
    if (!idea.partial_book_notified_at) {
      const entry = idea.premium_at_emit || idea.enrichment?.premium?.entry;
      if (entry > 0) {
        const currentPrem = await _fetchCurrentPremium(idea);
        if (currentPrem != null) {
          const returnPct = ((currentPrem - entry) / entry) * 100;
          if (returnPct >= PARTIAL_BOOK_PCT) {
            markPartialBookNotified(idea.id);
            const payload = {
              id: idea.id, symbol: idea.symbol, trade_type: idea.trade_type,
              strike: idea.strike, leg_symbol: idea.leg_symbol,
              entry_price: +entry.toFixed(2),
              current_price: +currentPrem.toFixed(2),
              return_pct: +returnPct.toFixed(2),
            };
            tickBus.emit('idea_partial_book', payload);
            _maybeSendTgAlert(idea, 'partial_book', payload);
          }
        }
      }
    }
  }
}

// V3: fetch latest premium for an open idea's leg. Prefer the WS option-tick
// cache (already streaming for ATM strikes); fall back to REST LTP for legs
// not currently subscribed.
async function _fetchCurrentPremium(idea) {
  const leg = idea.enrichment?.leg;
  if (!leg?.symbol) return null;
  // Check WS cache by token first (microsecond fast)
  if (leg.token) {
    const cached = lastOptionTickByToken[String(leg.token)];
    if (cached?.ltp != null && Date.now() - (cached.ts || 0) < 60_000) return +cached.ltp;
  }
  // Fall back to Angel REST LTP
  try {
    const { client, instruments } = await angelLoaded();
    let token = leg.token;
    let exchSeg = idea.symbol === 'BSE:SENSEX' ? 'BFO' : 'NFO';
    if (!token) {
      const underlying = idea.symbol.replace(/^(NSE|BSE):/, '');
      const opts = await instruments.findOptionsFor(underlying, null);
      const inst = opts.find((o) => o.symbol === leg.symbol);
      if (!inst) return null;
      token = inst.token;
      exchSeg = inst.exch_seg;
    }
    const ltpData = await client.getLtp({ exchange: exchSeg, tradingsymbol: leg.symbol, symboltoken: String(token) });
    return ltpData?.ltp ? +ltpData.ltp : null;
  } catch (e) {
    return null;
  }
}

function _startOpenWatcher() {
  if (_openWatcher) return;
  // Initial small delay so we don't fire immediately after server boot
  _openWatcher = setInterval(() => { _runOpenIdeaChecks().catch((e) => console.warn('[v2] watcher tick:', e.message)); }, 30000);
}
function _stopOpenWatcher() {
  if (_openWatcher) { clearInterval(_openWatcher); _openWatcher = null; }
  TRAIL_BAR_CACHE.clear();
}

// ---- V3: Telegram alert dispatch + callback polling ----
// When a watcher event fires for an idea that was previously sent to Telegram,
// post a follow-up message with inline "Mark exited" / "Hold" buttons. The
// callback poll loop processes the button taps and closes the idea with the
// appropriate exit_reason tag.
const _tgAlertMessages = new Map(); // ideaId -> { kind, chat_id, message_id } so we can edit on outcome
async function _maybeSendTgAlert(idea, kind, data) {
  if (!isTelegramConfigured()) return;
  // Only send follow-up to ideas the user has subscribed to (telegram_sent_at set)
  if (!idea.telegram_sent_at) return;
  // Fresh read of the send-info so we always have the FIRST message id — the
  // idea param may be a snapshot from earlier in the request.
  const send = getTelegramSendInfo(idea.id) || {};
  const r = await sendIdeaAlert({
    idea, kind, data,
    replyTo: send.firstMessageId || null,
    chatId: send.firstChatId || null,
  });
  if (r.ok && r.message_id) {
    _tgAlertMessages.set(idea.id, {
      kind,
      message_id: r.message_id,
      chat_id: r.chat_id || send.firstChatId || process.env.TELEGRAM_DEFAULT_CHAT_ID,
    });
  } else {
    process.stderr.write(`[tg-alert] ${idea.symbol} ${kind} failed: ${r.reason}\n`);
  }
}

// Persisted Telegram offset so we don't reprocess updates after a server restart.
const TG_OFFSET_FILE = join(PROJECT_ROOT, 'data', 'telegram_offset.txt');
function _readTgOffset() {
  try { return Number(readFileSync(TG_OFFSET_FILE, 'utf8').trim()) || 0; } catch { return 0; }
}
function _writeTgOffset(o) {
  try { import('node:fs').then(({ writeFileSync }) => writeFileSync(TG_OFFSET_FILE, String(o))); } catch {}
}

let _tgPolling = false;
async function _runTgPoll() {
  if (!isTelegramConfigured()) return;
  if (_tgPolling) return;
  _tgPolling = true;
  let offset = _readTgOffset();
  console.log(`[tg-poll] starting from offset ${offset}`);
  while (_tgPolling) {
    try {
      const updates = await fetchUpdates(offset + 1, 25);
      for (const u of updates) {
        offset = Math.max(offset, u.update_id);
        if (u.callback_query) await _handleCallback(u.callback_query);
      }
      if (updates.length) _writeTgOffset(offset);
    } catch (e) {
      process.stderr.write(`[tg-poll] tick error: ${e.message}\n`);
      // Brief backoff on error
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
function _stopTgPoll() { _tgPolling = false; }

async function _handleCallback(cb) {
  const data = cb.data || '';
  const parts = data.split(':');
  if (parts.length < 3) {
    await answerCallback(cb.id, 'malformed callback');
    return;
  }
  const ideaId = Number(parts[0]);
  const status = parts[1];
  const reason = parts[2];
  if (!Number.isInteger(ideaId) || !status) {
    await answerCallback(cb.id, 'bad payload');
    return;
  }
  try {
    const idea = closeIdeaWithReason(ideaId, status, reason);
    const verb = status === 'followed' ? 'Marked'
              : status === 'dismissed' ? 'Dismissed'
              : status === 'hit_t1' ? 'Booked T1'
              : status === 'hit_t2' ? 'Booked T2'
              : status === 'hit_stop' ? 'Stop hit'
              : status;
    await answerCallback(cb.id, `${verb} via Telegram`);
    if (cb.message?.chat?.id && cb.message?.message_id) {
      const ts = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
      const outcomeLine = `\n\n✅ <b>${verb}</b> at ${ts} IST · reason: <code>${reason}</code>`;
      await editAlertOutcome({
        chatId: cb.message.chat.id,
        messageId: cb.message.message_id,
        finalText: (cb.message.text || cb.message.caption || '') + outcomeLine,
      });
    }
  } catch (e) {
    await answerCallback(cb.id, `error: ${e.message.slice(0, 60)}`);
  }
}

// SSE stream of live ticks (spot + options + new ideas). Browser opens EventSource('/api/stream').
app.get('/api/stream', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  // Initial snapshots so UI has something even before first new tick
  res.write(`event: snapshot\ndata: ${JSON.stringify(lastTickByName)}\n\n`);
  res.write(`event: option_snapshot\ndata: ${JSON.stringify(lastOptionTickByToken)}\n\n`);

  const onTick = (data) => res.write(`event: tick\ndata: ${JSON.stringify(data)}\n\n`);
  const onOptionTick = (data) => res.write(`event: option_tick\ndata: ${JSON.stringify(data)}\n\n`);
  const onIdea = (data) => res.write(`event: idea_created\ndata: ${JSON.stringify(data)}\n\n`);
  const onTimestop = (data) => res.write(`event: idea_timestop\ndata: ${JSON.stringify(data)}\n\n`);
  const onTrailBreak = (data) => res.write(`event: idea_trail_break\ndata: ${JSON.stringify(data)}\n\n`);
  const onPartialBook = (data) => res.write(`event: idea_partial_book\ndata: ${JSON.stringify(data)}\n\n`);
  const onThesisInvalidated = (data) => res.write(`event: idea_thesis_invalidated\ndata: ${JSON.stringify(data)}\n\n`);
  const onOiFlip = (data) => res.write(`event: idea_oi_flip\ndata: ${JSON.stringify(data)}\n\n`);
  tickBus.on('tick', onTick);
  tickBus.on('option_tick', onOptionTick);
  tickBus.on('idea_created', onIdea);
  tickBus.on('idea_timestop', onTimestop);
  tickBus.on('idea_trail_break', onTrailBreak);
  tickBus.on('idea_partial_book', onPartialBook);
  tickBus.on('idea_thesis_invalidated', onThesisInvalidated);
  tickBus.on('idea_oi_flip', onOiFlip);
  const keepalive = setInterval(() => { try { res.write(`: ka\n\n`); } catch {} }, 20000);

  _ideaSubscribers++;
  _startIdeaWatcher();
  _startOpenWatcher();

  req.on('close', () => {
    tickBus.off('tick', onTick);
    tickBus.off('option_tick', onOptionTick);
    tickBus.off('idea_created', onIdea);
    tickBus.off('idea_timestop', onTimestop);
    tickBus.off('idea_trail_break', onTrailBreak);
    tickBus.off('idea_partial_book', onPartialBook);
    tickBus.off('idea_thesis_invalidated', onThesisInvalidated);
    tickBus.off('idea_oi_flip', onOiFlip);
    clearInterval(keepalive);
    _ideaSubscribers = Math.max(0, _ideaSubscribers - 1);
    // Only stop the OPEN watcher (time/trail/partial) when all SSE clients
    // are gone — that's a per-client concern. The IDEA watcher stays alive
    // if auto-Telegram is enabled, so ideas fire out even with no browser open.
    if (_ideaSubscribers === 0) {
      _stopOpenWatcher();
      if (!getSetting('telegram.autoSendNewIdeas', false)) _stopIdeaWatcher();
    }
  });
});

// Latest snapshot of spot (REST fallback if SSE not used)
app.get('/api/spot', (_req, res) => res.json(lastTickByName));

// Bias from latest session
app.get('/api/bias', (_req, res) => {
  const path = latestFile(SESSIONS_DIR);
  if (!path) return res.json({ session: null });
  const s = JSON.parse(readFileSync(path, 'utf8'));
  const trim = {};
  for (const sym of Object.keys(s.results || {})) {
    trim[sym] = {};
    for (const tf of Object.keys(s.results[sym])) {
      if (tf === '_setup') continue;
      const r = s.results[sym][tf];
      if (r?.error) { trim[sym][tf] = { error: r.error }; continue; }
      trim[sym][tf] = {
        close: r?.close, bias: r?.biasResult?.bias, signals: r?.biasResult?.signals,
        bullScore: r?.biasResult?.bullScore, bearScore: r?.biasResult?.bearScore,
        rsi: r?.rsiVal, macdHist: r?.macdData?.hist, vwap: r?.vwapVal,
      };
    }
  }
  res.json({ startedAt: s.startedAt, istTime: s.istTime, results: trim });
});

// ── Anticipation engine v2 — leading-signal & structural-context APIs ──
// These endpoints back the dashboard widgets that show OI flow, MP drift,
// tape, futures basis, prior-day levels, FVG zones, and order blocks.
// All return `{ ok: true, data }` on success — thin wrappers over db.js helpers.

// Normalize a symbol param: accept "NIFTY", "nifty", "NSE:NIFTY", "nse:nifty"
function _normSymbol(param) {
  const u = String(param || '').toUpperCase();
  if (u.includes(':')) return u;
  if (u === 'SENSEX') return 'BSE:SENSEX';
  return `NSE:${u}`;
}
function _todayIST() {
  const d = nowIST();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

// E1: prior-day levels for chart / widget
app.get('/api/levels/:symbol', (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const date = req.query.date || _todayIST();
    const row = getDailyLevels(symbol, date);
    // Fallback: fetch most recent computed row if today's not yet in
    if (!row) {
      const fallback = db.prepare(
        `SELECT * FROM daily_levels WHERE symbol = ? ORDER BY trade_date DESC LIMIT 1`
      ).get(symbol);
      if (fallback) {
        const r = { ...fallback, naked_poc: fallback.naked_poc_json ? JSON.parse(fallback.naked_poc_json) : [] };
        return res.json({ ok: true, data: r, fallback: true });
      }
      return res.json({ ok: true, data: null });
    }
    res.json({ ok: true, data: row });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E2: active FVG zones
// Perf fix 2: FVG returns near-spot filtered payload by default so chart
// consumers get ~15 rows instead of ~75. Pass ?all=1 to bypass the filter.
// spot pulled from the WS tick cache (no extra Angel call).
app.get('/api/fvg/:symbol', (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const timeframe = req.query.tf || null;
    const status = req.query.status ? String(req.query.status).split(',') : ['formed', 'partial'];
    const all = req.query.all === '1';
    const underlying = symbol.split(':')[1];
    const spot = !all ? lastTickByName[underlying]?.ltp ?? null : null;
    const nearPct = !all ? Number(req.query.near || 0.02) : null;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || (all ? 200 : 20))));
    const preferTimeframes = !all ? ['1H', '15m', '5m'] : null;
    res.json({ ok: true, data: listFvgZones(symbol, { timeframe, status, spot, nearPct, limit, preferTimeframes }) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E3: active order blocks (same near-spot filter as FVG)
app.get('/api/order-blocks/:symbol', (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const timeframe = req.query.tf || null;
    const status = req.query.status ? String(req.query.status).split(',') : ['active'];
    const all = req.query.all === '1';
    const underlying = symbol.split(':')[1];
    const spot = !all ? lastTickByName[underlying]?.ltp ?? null : null;
    const nearPct = !all ? Number(req.query.near || 0.02) : null;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || (all ? 200 : 10))));
    const preferTimeframes = !all ? ['1H', '15m', '5m'] : null;
    res.json({ ok: true, data: listOrderBlocks(symbol, { timeframe, status, spot, nearPct, limit, preferTimeframes }) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// P4B: Backtesting replay endpoint. Counterfactual audit that runs the
// current P3 gate chain over historical labeled ideas and projects the
// post-fix WR. Cached in-memory for 5 minutes because the walk is not
// free (touches DB + parses factor JSON).
let _replayCache = { key: null, at: 0, data: null };
app.get('/api/replay', async (req, res) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.query.days || 30)));
    const key = `d=${days}`;
    if (_replayCache.key === key && Date.now() - _replayCache.at < 5 * 60 * 1000) {
      return res.json({ ok: true, cached: true, ...(_replayCache.data) });
    }
    const { runReplay } = await import(join(PROJECT_ROOT, 'engine', 'replay.js'));
    const data = await runReplay({ days });
    _replayCache = { key, at: Date.now(), data };
    res.json({ ok: true, cached: false, ...data });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// P3.Future.2: SL cause-of-death distribution. Powers the dashboard tile
// that shows which failure modes are hurting most, so tuning decisions
// come from data instead of intuition. Default window: 7 days.
app.get('/api/sl-causes', (req, res) => {
  try {
    const hours = Number(req.query.hours || 168);
    res.json({ ok: true, hours, data: slCauseSummary({ hours, limit: 10 }) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E4: watchlist (pending pressure signals — Phase 2 populates)
app.get('/api/watchlist', (req, res) => {
  try {
    const symbol = req.query.symbol ? _normSymbol(req.query.symbol) : null;
    res.json({ ok: true, data: listActiveWatchlist(symbol) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E5: intraday Max Pain drift series
app.get('/api/max-pain/:symbol', (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const sinceHours = Number(req.query.sinceHours || 8);
    res.json({ ok: true, data: getMaxPainHistory(symbol, { sinceHours }) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E5c: live futures basis snapshot (invoked by F6 widget)
let _basisModPromise = null;
async function _loadBasisMod() {
  if (!_basisModPromise) {
    _basisModPromise = import(join(PROJECT_ROOT, 'angel-one', 'src', 'basis.js')).catch(() => null);
  }
  return _basisModPromise;
}
app.get('/api/basis/:symbol', async (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const underlying = symbol.split(':')[1];
    const mod = await _loadBasisMod();
    if (!mod) return res.status(500).json({ ok: false, error: 'basis module unavailable' });
    const snap = await mod.scoreBasis(underlying);
    res.json({ ok: true, data: snap });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E5d: live futures tape snapshot (buy/sell qty ratio + 5m delta)
let _tapeModPromise = null;
async function _loadTapeMod() {
  if (!_tapeModPromise) {
    _tapeModPromise = import(join(PROJECT_ROOT, 'angel-one', 'src', 'tape.js')).catch(() => null);
  }
  return _tapeModPromise;
}
app.get('/api/tape/:symbol', async (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const underlying = symbol.split(':')[1];
    const mod = await _loadTapeMod();
    if (!mod) return res.status(500).json({ ok: false, error: 'tape module unavailable' });
    const snap = await mod.scoreTape(underlying);
    res.json({ ok: true, data: snap });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E5e: latest OI-flow score for a symbol (pulled from the most recent enriched idea)
app.get('/api/oi-flow/:symbol', (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    // Look through recent ideas; the OI flow snapshot lives in enrichment_json.oiFlow
    const rows = db.prepare(
      `SELECT id, created_at, enrichment_json FROM ideas
       WHERE symbol = ? AND enrichment_json IS NOT NULL
       ORDER BY id DESC LIMIT 20`
    ).all(symbol);
    for (const r of rows) {
      try {
        const e = JSON.parse(r.enrichment_json);
        if (e?.oiFlow) {
          return res.json({ ok: true, data: { ...e.oiFlow, sampled_at: r.created_at, idea_id: r.id } });
        }
      } catch {}
    }
    res.json({ ok: true, data: null });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E5f: compact "V2 signals summary" — everything the dashboard strip needs in one call.
// Returns aggregated FVG/OB counts by tf so the widget only needs one poll per index.
app.get('/api/v2-signals/:symbol', (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const tfs = ['5m', '15m', '1H'];
    const fvgCounts = {}, obCounts = {};
    for (const tf of tfs) {
      const fvgRows = listFvgZones(symbol, { timeframe: tf, status: ['formed', 'partial'] });
      const obRows = listOrderBlocks(symbol, { timeframe: tf, status: 'active' });
      const fvgBull = fvgRows.filter((z) => z.direction === 'bullish').length;
      const fvgBear = fvgRows.filter((z) => z.direction === 'bearish').length;
      const obBull = obRows.filter((z) => z.direction === 'bullish').length;
      const obBear = obRows.filter((z) => z.direction === 'bearish').length;
      fvgCounts[tf] = { bull: fvgBull, bear: fvgBear, total: fvgRows.length };
      obCounts[tf] = { bull: obBull, bear: obBear, total: obRows.length };
    }
    res.json({ ok: true, data: { symbol, fvg: fvgCounts, ob: obCounts } });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// E5b: breadth series (bonus — F6 widget will consume)
app.get('/api/breadth-history/:symbol', (req, res) => {
  try {
    const symbol = _normSymbol(req.params.symbol);
    const sinceHours = Number(req.query.sinceHours || 8);
    res.json({ ok: true, data: getBreadthHistory(symbol, { sinceHours }) });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// Persistent ideas — open / today / all
app.get('/api/ideas', (req, res) => {
  const status = req.query.status || null;
  const sinceHours = Number(req.query.sinceHours || 24);
  res.json({ ideas: listIdeas({ status, sinceHours, limit: 100 }) });
});
app.post('/api/ideas/:id/status', async (req, res) => {
  const id = Number(req.params.id);
  const status = req.body?.status;
  const notes = req.body?.notes;
  try {
    const idea = updateIdeaStatus(id, status, { notes });
    // If the idea was previously sent to Telegram, thread the outcome as a
    // reply to the original message so the trade lifecycle stays together.
    _maybeSendTgOutcome(idea, status).catch(() => { /* non-fatal */ });
    res.json({ idea });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Post a "manual outcome" reply to the original Telegram idea message when
// the user marks Hit T1/T2/SL/Followed/Dismissed. Silent no-op if the idea
// was never sent to Telegram (nothing to reply to).
async function _maybeSendTgOutcome(idea, status) {
  if (!idea || !status) return;
  if (!isTelegramConfigured()) return;
  const send = getTelegramSendInfo(idea.id);
  if (!send || !send.firstMessageId) return; // idea was never on Telegram
  const kind = _outcomeKindForStatus(status);
  if (!kind) return; // status doesn't warrant a Telegram thread ping
  await sendIdeaAlert({
    idea,
    kind,
    data: { manual_status: status },
    replyTo: send.firstMessageId,
    chatId: send.firstChatId,
  });
}

function _outcomeKindForStatus(status) {
  switch (status) {
    case 'hit_t1':    return 'outcome_t1';
    case 'hit_t2':    return 'outcome_t2';
    case 'hit_stop':  return 'outcome_sl';
    case 'followed':  return 'outcome_followed';
    case 'dismissed': return 'outcome_dismissed';
    default: return null;
  }
}

// V3: close an idea with an exit_reason tag. Called from inline toast buttons
// on trail-break / time-stop / partial-book alerts so the analytics can
// later distinguish "would have lost without trail" from "stop hit cleanly".
app.post('/api/ideas/:id/close', (req, res) => {
  const id = Number(req.params.id);
  const { status, reason } = req.body || {};
  if (!status) return res.status(400).json({ error: 'status required' });
  try {
    const idea = closeIdeaWithReason(id, status, reason || 'manual');
    res.json({ idea });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// V2 — Auto-outcome labeler.
// POST /api/ideas/:id/auto-label  →  reconstructs counterfactual outcome from
// option-leg 1m candles after idea.created_at. SL wins on ambiguous bars.
app.post('/api/ideas/:id/auto-label', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad id' });
  const idea = getIdea(id);
  if (!idea) return res.status(404).json({ error: 'idea not found' });

  try {
    const result = await runAutoLabel(idea);
    const updated = setAutoLabel(id, result);
    res.json({ ok: true, idea: updated, result });
  } catch (e) {
    setAutoLabel(id, { error: e.message });
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Send an idea to Telegram. Writes telegram_sent_at/count to SQLite.
// Confirmation flow: returns 409 + {alreadySent} unless body.confirm === true.
app.post('/api/ideas/:id/send-telegram', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad id' });
  if (!isTelegramConfigured()) return res.status(503).json({ error: 'telegram not configured (TELEGRAM_BOT_TOKEN / TELEGRAM_DEFAULT_CHAT_ID)' });

  const idea = getIdea(id);
  if (!idea) return res.status(404).json({ error: 'idea not found' });

  const info = getTelegramSendInfo(id);
  if (info && info.count > 0 && !req.body?.confirm) {
    return res.status(409).json({
      alreadySent: true,
      sentAt: info.sentAt,
      count: info.count,
      messageId: info.messageId,
    });
  }

  const r = await sendIdeaNotification(idea);
  if (!r.ok) return res.status(502).json({ error: `telegram: ${r.reason}` });

  const ts = new Date().toISOString();
  recordTelegramSend(id, r.message_id, ts, r.chat_id);
  const after = getTelegramSendInfo(id);
  res.json({ sent: true, message_id: r.message_id, sent_at: ts, count: after?.count || 1 });
});

// Option chain (cached 25s)
const chainCache = new Map();
// 2026-07-30: chain cache 25s → 8s so client polls at 5s feel real-time.
// In-flight coalescing (single-flight): if a build is already running when
// another request arrives, the newcomer awaits the same promise instead of
// triggering a second Angel round-trip.
const CHAIN_TTL_MS = 8_000;
const _chainInFlight = new Map(); // underlying → Promise<data>
app.get('/api/chain/:u', async (req, res) => {
  const u = req.params.u.toUpperCase();
  if (!['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(u)) return res.status(400).json({ error: 'unsupported' });
  try {
    const ent = chainCache.get(u);
    if (ent && Date.now() - ent.at < CHAIN_TTL_MS) return res.json(ent.data);
    let p = _chainInFlight.get(u);
    if (!p) {
      p = (async () => {
        const { chain } = await angelLoaded();
        const data = await chain.buildChain({ underlying: u, strikeWindow: 12 });
        if (!data?.spot || data.spot <= 0) throw new Error(`chain build returned no spot for ${u}`);
        chainCache.set(u, { at: Date.now(), data });
        return data;
      })().finally(() => _chainInFlight.delete(u));
      _chainInFlight.set(u, p);
    }
    const data = await p;
    res.json(data);
  } catch (e) {
    chainCache.delete(u);
    res.status(502).json({ error: e.message });
  }
});

// Today summary
app.get('/api/today', (_req, res) => res.json(todayCounts()));

// Candle data for the chart (Angel One historical)
const TF_TO_INTERVAL = { '1': 'ONE_MINUTE', '5': 'FIVE_MINUTE', '15': 'FIFTEEN_MINUTE', '30': 'THIRTY_MINUTE', '60': 'ONE_HOUR', 'D': 'ONE_DAY' };
function pad(n) { return String(n).padStart(2, '0'); }
function fmtDate(d) { return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }

// Candle cache — single biggest source of 403s when every dashboard tile polls
// at the same time. 30s TTL is fine since intraday bars only change every
// `tf` minutes anyway.
const _candleCache = new Map(); // key = `${u}|${tf}|${cash}`, val = { at, data }
const CANDLE_TTL_MS = 30_000;

// Chart 5: /api/candles now accepts ?before=<unix_ts>&days=<n> for
// paginated back-loading. Without params, returns the recent window
// (previous behavior). With ?before, returns bars strictly older than
// that timestamp for the next `days` days.
app.get('/api/candles/:u', async (req, res) => {
  const u = req.params.u.toUpperCase();
  const tf = req.query.tf || '5';
  const useFut = req.query.cash !== '1' && ['NIFTY','BANKNIFTY','SENSEX'].includes(u);
  const interval = TF_TO_INTERVAL[tf];
  if (!interval) return res.status(400).json({ error: 'bad tf' });
  const beforeParam = req.query.before ? Number(req.query.before) : null;
  const daysParam = req.query.days ? Math.max(1, Math.min(60, Number(req.query.days))) : null;
  const paginated = beforeParam != null;
  const cacheKey = paginated
    ? `${u}|${tf}|${useFut ? 'fut' : 'cash'}|<${beforeParam}|${daysParam ?? 'auto'}`
    : `${u}|${tf}|${useFut ? 'fut' : 'cash'}`;
  const cached = _candleCache.get(cacheKey);
  // Paginated windows are historical (immutable) so cache aggressively.
  const ttl = paginated ? 6 * 3600_000 : CANDLE_TTL_MS;
  if (cached && Date.now() - cached.at < ttl) return res.json(cached.data);
  try {
    const { client, instruments } = await angelLoaded();
    let inst, instLabel = u;
    if (useFut) {
      inst = await instruments.findNearestFuture(u);
      if (inst) instLabel = inst.symbol;
      else inst = await instruments.findIndex(u);
    } else {
      inst = await instruments.findIndex(u);
    }
    if (!inst) return res.status(404).json({ error: `instrument ${u} not found` });
    // Default lookback window: 5 days for intraday, 180 for daily.
    // With ?before + ?days, fetch [before − days, before).
    const defaultDays = tf === 'D' ? 180 : 5;
    const spanDays = daysParam ?? defaultDays;
    const todate = paginated ? new Date(beforeParam * 1000) : new Date();
    const fromdate = new Date(todate.getTime() - spanDays * 24 * 3600 * 1000);
    const candles = await client.getCandles({
      exchange: inst.exch_seg,
      symboltoken: String(inst.token),
      interval,
      fromdate: fmtDate(fromdate),
      todate: fmtDate(todate),
    });
    const bars = (candles || []).map((r) => ({
      time: Math.floor(new Date(r[0]).getTime() / 1000),
      open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5],
    }));
    const payload = { underlying: u, instrument: instLabel, source: useFut ? 'FUT' : 'CASH', tf, bars };
    _candleCache.set(cacheKey, { at: Date.now(), data: payload });
    res.json(payload);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- Market Overview (L0) endpoints ----------

// Static sector index mapping (tokens come from NSE scrip master).
// Verified live against findIndex() — see probe_indices.mjs in commit history.
const SECTOR_INDICES = [
  { key: 'BANK',    label: 'BANK',    token: '99926009', symbol: 'Nifty Bank' },
  { key: 'IT',      label: 'IT',      token: '99926008', symbol: 'Nifty IT' },
  { key: 'AUTO',    label: 'AUTO',    token: '99926029', symbol: 'Nifty Auto' },
  { key: 'PHARMA',  label: 'PHARMA',  token: '99926023', symbol: 'Nifty Pharma' },
  { key: 'FMCG',    label: 'FMCG',    token: '99926021', symbol: 'Nifty FMCG' },
  { key: 'METAL',   label: 'METAL',   token: '99926030', symbol: 'Nifty Metal' },
  { key: 'ENERGY',  label: 'ENERGY',  token: '99926020', symbol: 'Nifty Energy' },
  { key: 'REALTY',  label: 'REALTY',  token: '99926018', symbol: 'Nifty Realty' },
  { key: 'FINSRV',  label: 'FIN SRV', token: '99926037', symbol: 'Nifty Fin Service' },
  { key: 'MEDIA',   label: 'MEDIA',   token: '99926031', symbol: 'Nifty Media' },
  { key: 'PSUBANK', label: 'PSU BNK', token: '99926025', symbol: 'Nifty PSU Bank' },
];

const _sectorCache = { at: 0, data: null };
app.get('/api/sectors', async (_req, res) => {
  try {
    // 10s cache — sector heatmap doesn't need tick-by-tick.
    if (_sectorCache.data && Date.now() - _sectorCache.at < 10_000) return res.json(_sectorCache.data);
    const { client } = await angelLoaded();
    const tokens = SECTOR_INDICES.map((s) => s.token);
    const q = await client.getQuote({ mode: 'FULL', exchangeTokens: { NSE: tokens } });
    const byToken = {};
    for (const item of q?.fetched || []) byToken[String(item.symbolToken)] = item;
    const sectors = SECTOR_INDICES.map((s) => {
      const it = byToken[s.token];
      if (!it) return { ...s, ltp: null, changePct: null, changePoints: null, prevClose: null };
      return {
        key: s.key, label: s.label, symbol: s.symbol, token: s.token,
        ltp: it.ltp ?? null,
        changePct: it.percentChange ?? null,
        changePoints: it.netChange ?? null,
        prevClose: it.close ?? null,
        high: it.high ?? null,
        low: it.low ?? null,
      };
    });
    const payload = { sectors, fetchedAt: new Date().toISOString() };
    _sectorCache.data = payload;
    _sectorCache.at = Date.now();
    res.json(payload);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

const _moversCache = { at: 0, data: null };
// Cache map keyed by type-expiry (was single-slot before — added OI + high/
// low enrichment means each type now carries different fields, so we can't
// share one slot without losing detail on switch).
const _moversCacheByKey = new Map();
app.get('/api/movers', async (req, res) => {
  // type: gainers|losers (price) or oi-gainers|oi-losers (OI buildup/unwinding)
  const type = String(req.query.type || 'gainers').toLowerCase();
  const expiry = String(req.query.expiry || 'NEAR').toUpperCase();
  const datatype = {
    gainers: 'PercPriceGainers',
    losers: 'PercPriceLosers',
    'oi-gainers': 'PercOIGainers',
    'oi-losers': 'PercOILosers',
  }[type] || 'PercPriceGainers';
  const cacheKey = `${type}-${expiry}`;
  try {
    const cached = _moversCacheByKey.get(cacheKey);
    if (cached && Date.now() - cached.at < 30_000) return res.json(cached.data);
    const { client } = await angelLoaded();
    const items = (await client.getTopGainersLosers({ datatype, expirytype: expiry })) || [];

    // For PRICE tabs (gainers/losers), Angel's movers endpoint returns
    // ltp + netChange + percentChange but NOT day high/low. Fire one batch
    // getQuote FULL for the top 10 tokens to enrich the row with high/low
    // (~1s round-trip, cached 30s so poll load is trivial).
    const isPriceTab = type === 'gainers' || type === 'losers';
    let quoteMap = new Map();
    if (isPriceTab && items.length) {
      try {
        const tokens = items.map((it) => String(it.symbolToken)).filter(Boolean);
        const q = await client.getQuote({ mode: 'FULL', exchangeTokens: { NFO: tokens } });
        for (const f of q?.fetched || []) quoteMap.set(String(f.symbolToken), f);
      } catch { /* enrichment optional — degrade gracefully */ }
    }

    const cleaned = items.map((it) => {
      const tok = String(it.symbolToken || '');
      const q = quoteMap.get(tok);
      return {
        symbol: String(it.tradingSymbol || '').replace(/\d{2}[A-Z]{3}\d{2}FUT$/, '').replace(/FUT$/, ''),
        tradingSymbol: it.tradingSymbol,
        token: tok,
        ltp: it.ltp ?? q?.ltp ?? null,
        changePct: it.percentChange ?? null,
        changePoints: it.netChange ?? null,
        high: q?.high ?? null,
        low: q?.low ?? null,
        open: q?.open ?? null,
        close: q?.close ?? null,
        oi: it.opnInterest ?? null,
        oiChange: it.netChangeOpnInterest ?? null,
      };
    });
    // Angel returns loser/oi-loser lists ASCENDING by percentChange
    // (smallest loss first). For a "Top Losers" panel the biggest loss
    // should be at the top, so we sort by |percentChange| DESC — same
    // orientation the API already uses for gainer lists.
    if (type === 'losers' || type === 'oi-losers') {
      cleaned.sort((a, b) => Math.abs(b.changePct ?? 0) - Math.abs(a.changePct ?? 0));
    }
    const payload = { type, expiry, items: cleaned, fetchedAt: new Date().toISOString() };
    _moversCacheByKey.set(cacheKey, { at: Date.now(), data: payload });
    res.json(payload);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// ---------- Deep bias for L1 ----------
// Computes per-TF bias + composite score + market structure + RSI divergence +
// S/R clusters + ADX trend strength. On-demand (cached 60s per underlying).
import * as ind from './indicators.js';

const TF_TO_INTERVAL_BIAS = { '5m': 'FIVE_MINUTE', '15m': 'FIFTEEN_MINUTE', '1H': 'ONE_HOUR', '1D': 'ONE_DAY' };
const DAYS_FOR_TF_BIAS = { '5m': 5, '15m': 10, '1H': 60, '1D': 365 };

async function _fetchBarsForBias(underlying, tf) {
  const { client, instruments } = await angelLoaded();
  const inst = await instruments.findIndex(underlying);
  if (!inst) throw new Error(`instrument ${underlying} not found`);
  const days = DAYS_FOR_TF_BIAS[tf] || 5;
  const todate = new Date();
  const fromdate = new Date(todate.getTime() - days * 86400 * 1000);
  const interval = TF_TO_INTERVAL_BIAS[tf];
  const rows = await client.getCandles({
    exchange: inst.exch_seg,
    symboltoken: String(inst.token),
    interval,
    fromdate: fmtDate(fromdate),
    todate: fmtDate(todate),
  });
  return (rows || []).map((r) => ({
    time: Math.floor(new Date(r[0]).getTime() / 1000),
    open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5],
  }));
}

const _deepBiasCache = new Map();
app.get('/api/index/:u/deep-bias', async (req, res) => {
  const u = req.params.u.toUpperCase();
  if (!['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(u)) return res.status(400).json({ error: 'unsupported underlying' });
  try {
    const cached = _deepBiasCache.get(u);
    if (cached && Date.now() - cached.at < 60_000) return res.json(cached.data);

    const tfs = ['5m', '15m', '1H', '1D'];
    const perTF = {};
    const errors = {};
    // Fetch sequentially — client.js already throttles via the global gate.
    for (const tf of tfs) {
      try {
        const bars = await _fetchBarsForBias(u, tf);
        perTF[tf] = ind.snapshotIndicators(bars, tf);
        if (tf === '15m') perTF[tf]._bars = bars; // keep 15m bars for structure analysis
      } catch (e) {
        errors[tf] = e.message;
      }
    }

    const composite = ind.compositeBiasScore(perTF);

    // Structure / divergence / S/R from the 15m bars (most useful intraday TF)
    const bars15 = perTF['15m']?._bars;
    if (perTF['15m']) delete perTF['15m']._bars;

    let structure = null, sr = null, divergence = null;
    if (bars15?.length) {
      const swings = ind.findSwings(bars15, 3);
      structure = ind.classifyStructure(swings);
      const close = bars15.at(-1).close;
      sr = ind.nearestSR(swings, close, 0.4);
      const rsiArr = ind.rsiSeries(bars15.map((b) => b.close));
      divergence = ind.detectDivergence(bars15, swings, rsiArr);
    }

    const payload = {
      underlying: u,
      fetchedAt: new Date().toISOString(),
      perTF,
      composite,
      structure,
      divergence,
      sr,
      errors,
    };
    _deepBiasCache.set(u, { at: Date.now(), data: payload });
    res.json(payload);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// ---------- Strike (L2) endpoints ----------

// Parse "NIFTY-16JUN2026-23250-CE" → { underlying, expiry, strike, optionType }
function _parseStrikeSym(s) {
  const m = String(s || '').match(/^([A-Z]+)-(\d{1,2}[A-Z]{3}\d{4})-(\d+)-(CE|PE)$/i);
  if (!m) return null;
  return { underlying: m[1].toUpperCase(), expiry: m[2].toUpperCase(), strike: Number(m[3]), optionType: m[4].toUpperCase() };
}

// Resolve a parsed strike to the Angel option scrip row (token + exchange).
async function _findOptionLeg({ underlying, expiry, strike, optionType }) {
  const { instruments } = await angelLoaded();
  const opts = await instruments.findOptionsFor(underlying, expiry);
  return opts.find((r) => Number(r.strikePrice) === strike && r.optionType === optionType) || null;
}

// LTP candle history for one option strike + (optionally) underlying spot candles
// over the same window, so the frontend can overlay them on one chart.
app.get('/api/strike/:sym/candles', async (req, res) => {
  const tf = req.query.tf || '5';
  const interval = TF_TO_INTERVAL[tf];
  if (!interval) return res.status(400).json({ error: 'bad tf' });
  const parsed = _parseStrikeSym(req.params.sym);
  if (!parsed) return res.status(400).json({ error: 'unparseable strike symbol' });
  try {
    const leg = await _findOptionLeg(parsed);
    if (!leg) return res.status(404).json({ error: `option not found in scrip master` });

    const { client, instruments } = await angelLoaded();
    const todate = new Date();
    const daysBack = tf === '1' ? 2 : tf === '5' ? 5 : 10;
    const fromdate = new Date(todate.getTime() - daysBack * 86400000);
    const fromS = fmtDate(fromdate), toS = fmtDate(todate);

    // Option LTP candles
    const opt = await client.getCandles({
      exchange: leg.exch_seg,
      symboltoken: String(leg.token),
      interval,
      fromdate: fromS,
      todate: toS,
    });
    const optBars = (opt || []).map((r) => ({
      time: Math.floor(new Date(r[0]).getTime() / 1000),
      open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5],
    }));

    // Underlying spot candles for overlay (prefer futures, fall back to cash)
    let spotBars = [];
    try {
      let inst = await instruments.findNearestFuture(parsed.underlying);
      if (!inst) inst = await instruments.findIndex(parsed.underlying);
      if (inst) {
        const sr = await client.getCandles({
          exchange: inst.exch_seg, symboltoken: String(inst.token), interval, fromdate: fromS, todate: toS,
        });
        spotBars = (sr || []).map((r) => ({
          time: Math.floor(new Date(r[0]).getTime() / 1000),
          open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5],
        }));
      }
    } catch (e) { process.stderr.write(`[strike] spot overlay fetch failed: ${e.message}\n`); }

    res.json({
      symbol: req.params.sym,
      parsed,
      leg: { symbol: leg.symbol, token: String(leg.token), exch: leg.exch_seg },
      tf,
      optionBars: optBars,
      spotBars,
    });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Live snapshot: fetch the option's current LTP + greeks via the existing
// optionChain build (one chain fetch returns all strikes for that expiry).
// Plus underlying spot for context.
app.get('/api/strike/:sym/snapshot', async (req, res) => {
  const parsed = _parseStrikeSym(req.params.sym);
  if (!parsed) return res.status(400).json({ error: 'unparseable strike symbol' });
  try {
    const { chain } = await angelLoaded();
    const c = await chain.buildChain({ underlying: parsed.underlying, expiry: parsed.expiry, strikeWindow: 25 });
    const row = c.rows.find((r) => r.strike === parsed.strike);
    if (!row) return res.status(404).json({ error: 'strike not in chain' });
    const leg = parsed.optionType === 'CE' ? row.CE : row.PE;
    if (!leg) return res.status(404).json({ error: `${parsed.optionType} leg not available for strike` });
    res.json({
      symbol: req.params.sym,
      parsed,
      spot: c.spot,
      expiry: c.expiry,
      atm: c.atm,
      maxPain: c.analytics.maxPain.strike,
      ivRegime: c.analytics.ivRegime,
      pcr: c.analytics.pcr,
      leg: {
        symbol: leg.symbol,
        token: leg.token,
        ltp: leg.ltp ?? null,
        oi: leg.oi ?? null,
        oiChange: leg.oiChange ?? null,
        volume: leg.volume ?? null,
        delta: leg.delta ?? null,
        theta: leg.theta ?? null,
        vega: leg.vega ?? null,
        gamma: leg.gamma ?? null,
        iv: leg.iv ?? null,
      },
      fetchedAt: new Date().toISOString(),
    });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// IV term structure — ATM IV across the next few expiries for one underlying.
// Caches per (underlying, expiry-set) for 60s to keep Angel's optionGreek
// throttle happy.
const _ivTermCache = new Map();
app.get('/api/chain/:u/iv-term', async (req, res) => {
  const u = req.params.u.toUpperCase();
  if (!['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(u)) return res.status(400).json({ error: 'unsupported underlying' });
  try {
    const cached = _ivTermCache.get(u);
    if (cached && Date.now() - cached.at < 60_000) return res.json(cached.data);
    const { instruments, chain } = await angelLoaded();
    // Pick next 3 expiries by date.
    const optList = await instruments.findOptionsFor(u);
    const expiries = [...new Set(optList.map((r) => r.expiry).filter(Boolean))];
    const now = new Date();
    const parsed = expiries.map((e) => {
      const m = e.replace(/-/g, '').match(/^(\d{1,2})([A-Z]{3})(\d{4})$/i);
      if (!m) return null;
      const months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
      return { raw: e, d: new Date(+m[3], months[m[2].toUpperCase()], +m[1]) };
    }).filter((x) => x && x.d >= now).sort((a, b) => a.d - b.d).slice(0, 3);

    const series = [];
    for (const { raw } of parsed) {
      try {
        const c = await chain.buildChain({ underlying: u, expiry: raw, strikeWindow: 4 });
        series.push({
          expiry: raw,
          atmIV: c.analytics.ivRegime.atmIV,
          label: c.analytics.ivRegime.label,
          atm: c.atm,
          spot: c.spot,
        });
      } catch (e) {
        series.push({ expiry: raw, atmIV: null, label: 'unknown', error: e.message });
      }
    }
    const payload = { underlying: u, series, fetchedAt: new Date().toISOString() };
    _ivTermCache.set(u, { at: Date.now(), data: payload });
    res.json(payload);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Constituent stocks for an index. Reads list from Postgres (populated by
// archive/scripts/sync_constituents.js), batch-fetches live LTP from Angel.
// 30s cache so the table can refresh without thrashing the broker.
const _stocksCache = new Map(); // underlying → { at, data }
async function _angelPool() {
  if (!process.env.DATABASE_URL) {
    // Allow archive .env override (same pattern as buildArchiveRouter).
    const archiveEnv = join(__dirname, '..', '..', 'archive', '.env');
    if (existsSync(archiveEnv)) dotenv.config({ path: archiveEnv, override: false });
  }
  if (!process.env.DATABASE_URL) return null;
  const { default: pg } = await import('pg');
  if (!_angelPool._pool) {
    _angelPool._pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  }
  return _angelPool._pool;
}

app.get('/api/index/:u/stocks', async (req, res) => {
  const u = req.params.u.toUpperCase();
  if (!['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(u)) return res.status(400).json({ error: 'unsupported underlying' });
  try {
    const cached = _stocksCache.get(u);
    if (cached && Date.now() - cached.at < 30_000) return res.json(cached.data);

    const pool = await _angelPool();
    if (!pool) return res.status(503).json({ error: 'archive Postgres not configured' });
    const r = await pool.query(
      `SELECT symbol, company_name, industry, sector, isin, angel_token, angel_exch,
              weight_pct, weight_rank, weight_as_of
         FROM index_constituents
        WHERE underlying = $1 AND active = TRUE
        ORDER BY weight_rank NULLS LAST, symbol`,
      [u]
    );
    const rows = r.rows;

    // Batch quote — group tokens by exchange, 50 per call.
    const { client } = await angelLoaded();
    const byExch = { NSE: [], BSE: [] };
    for (const c of rows) {
      if (c.angel_token && (c.angel_exch === 'NSE' || c.angel_exch === 'BSE')) {
        byExch[c.angel_exch].push(String(c.angel_token));
      }
    }
    const quoteByTok = {};
    for (const exch of ['NSE', 'BSE']) {
      const tokens = byExch[exch];
      for (let i = 0; i < tokens.length; i += 50) {
        const slice = tokens.slice(i, i + 50);
        if (!slice.length) continue;
        try {
          const q = await client.getQuote({ mode: 'FULL', exchangeTokens: { [exch]: slice } });
          for (const item of q?.fetched || []) quoteByTok[String(item.symbolToken)] = item;
        } catch (e) {
          process.stderr.write(`[stocks] quote batch failed (${exch} x${slice.length}): ${e.message}\n`);
        }
      }
    }

    const stocks = rows.map((c) => {
      const q = quoteByTok[c.angel_token] || {};
      return {
        symbol: c.symbol,
        company_name: c.company_name,
        industry: c.industry,
        sector: c.sector,
        isin: c.isin,
        weight_pct: c.weight_pct == null ? null : Number(c.weight_pct),
        weight_rank: c.weight_rank,
        weight_as_of: c.weight_as_of,
        angel_token: c.angel_token,
        angel_exch: c.angel_exch,
        ltp: q.ltp ?? null,
        changePct: q.percentChange ?? null,
        changePoints: q.netChange ?? null,
        prevClose: q.close ?? null,
        high: q.high ?? null,
        low: q.low ?? null,
        volume: q.tradeVolume ?? null,
      };
    });

    const payload = { underlying: u, count: stocks.length, stocks, fetchedAt: new Date().toISOString() };
    _stocksCache.set(u, { at: Date.now(), data: payload });
    res.json(payload);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Compute breadth from a stocks payload.
function _computeBreadth(stocks) {
  let up = 0, down = 0, flat = 0, unknown = 0;
  for (const s of stocks) {
    if (s.changePct == null) { unknown++; continue; }
    if (s.changePct > 0.05) up++;
    else if (s.changePct < -0.05) down++;
    else flat++;
  }
  return { up, down, flat, unknown, total: stocks.length, ratio: up + down ? +(up / (up + down)).toFixed(2) : null };
}

// Helper that returns cached stocks if fresh, else triggers /api/index/:u/stocks
// logic internally. Used by /api/breadth so it works without the frontend
// pre-warming the cache.
async function _getStocksFresh(u) {
  const cached = _stocksCache.get(u);
  if (cached && Date.now() - cached.at < 30_000) return cached.data.stocks;
  // Inline a sub-request to ourselves — cleaner than refactoring the handler.
  await new Promise((resolve) => {
    const fakeReq = { params: { u }, query: {} };
    const fakeRes = {
      status: () => fakeRes,
      json: (_data) => resolve(),
    };
    const handler = app._router.stack
      .map((l) => l.route)
      .find((r) => r && r.path === '/api/index/:u/stocks');
    if (!handler) return resolve();
    handler.stack[0].handle(fakeReq, fakeRes, (e) => { if (e) process.stderr.write(`[breadth] inline call err: ${e.message}\n`); resolve(); });
  });
  return _stocksCache.get(u)?.data?.stocks || [];
}

app.get('/api/breadth', async (_req, res) => {
  try {
    const out = {};
    // Fan out in parallel.
    const results = await Promise.all(
      ['NIFTY', 'BANKNIFTY', 'SENSEX'].map(async (u) => [u, await _getStocksFresh(u)])
    );
    for (const [u, stocks] of results) {
      out[u] = stocks.length ? _computeBreadth(stocks) : null;
    }
    res.json({ breadth: out, fetchedAt: new Date().toISOString() });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

const _expiryCache = { at: 0, data: null };
app.get('/api/expiries', async (_req, res) => {
  try {
    if (_expiryCache.data && Date.now() - _expiryCache.at < 3600_000) return res.json(_expiryCache.data);
    const { instruments } = await angelLoaded();
    const out = {};
    for (const u of ['NIFTY', 'BANKNIFTY', 'SENSEX']) {
      try { out[u] = await instruments.nearestExpiry(u); } catch { out[u] = null; }
    }
    const payload = { expiries: out, fetchedAt: new Date().toISOString() };
    _expiryCache.data = payload;
    _expiryCache.at = Date.now();
    res.json(payload);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Archive (Postgres-backed history & sync) — lazy-mount so dashboard works even if .env missing
// Mount /api/archive/rr BEFORE /api/archive so the more-specific route wins.
try {
  app.use('/api/archive/rr', buildRrRouter());
  console.log('[rr] mounted at /api/archive/rr');
} catch (e) {
  console.warn(`[rr] not mounted: ${e.message}`);
}

// Orders sub-router BEFORE the config router so /orders/* wins the match.
try {
  app.use('/api/archive/auto-trade/orders', buildAutoTradeOrdersRouter());
  console.log('[auto-trade-orders] mounted at /api/archive/auto-trade/orders');
} catch (e) {
  console.warn(`[auto-trade-orders] not mounted: ${e.message}`);
}

try {
  app.use('/api/archive/auto-trade', buildAutoTradeRouter());
  console.log('[auto-trade] mounted at /api/archive/auto-trade');
} catch (e) {
  console.warn(`[auto-trade] not mounted: ${e.message}`);
}

try {
  app.use('/api/archive', buildArchiveRouter());
  console.log('[archive] mounted at /api/archive');
} catch (e) {
  console.warn(`[archive] not mounted: ${e.message}`);
}

// ── /api/settings ─────────────────────────────────────────────────────
// Server-side key/value settings persisted in SQLite. Read/write from any
// device — SETTINGS ARE GLOBAL, not per-browser.
app.get('/api/settings', (req, res) => {
  try {
    res.json({
      settings: getAllSettings(),
      telegram_configured: isTelegramConfigured(),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/settings', (req, res) => {
  try {
    const body = req.body || {};
    const updated = {};
    for (const [k, v] of Object.entries(body)) {
      setSetting(k, v);
      updated[k] = v;
    }
    // Side-effects: if the auto-Telegram toggle changed, start/stop the
    // idea watcher so it takes effect immediately (no restart needed).
    if (Object.prototype.hasOwnProperty.call(updated, 'telegram.autoSendNewIdeas')) {
      if (updated['telegram.autoSendNewIdeas']) _startIdeaWatcher();
      else if (_ideaSubscribers === 0) _stopIdeaWatcher();
    }
    res.json({ ok: true, updated });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Positions ──────────────────────────────────────────────────────────
// Notional positions from all "followed" ideas — the trades you marked
// "I took this" on. Each is enriched with the current option premium, the
// underlying spot, live P&L (₹ + %), invested amount, and risk at play.
// Lot size resolves via Angel's instrument master (falls back to a hardcoded
// table if the master isn't loaded yet).


async function _lookupLotSize(idea) {
  // Try Angel instrument master first (accurate + up-to-date)
  const raw = idea.leg_symbol || idea.enrichment?.leg?.symbol;
  const underlying = (idea.symbol || '').split(':')[1] || 'NIFTY';
  try {
    const { instruments } = await angelLoaded();
    // Match tradingsymbol case-insensitively
    if (raw && instruments.loadInstruments) {
      const list = await instruments.loadInstruments();
      const found = list.find((r) => (r.symbol || '').toUpperCase() === raw.toUpperCase());
      if (found && Number(found.lotsize) > 0) return Number(found.lotsize);
    }
  } catch { /* fall through */ }
  return FALLBACK_LOT_SIZES[underlying.toUpperCase()] || 1;
}

// Reuses _fetchCurrentPremium which checks the WS cache first (near-realtime
// when subscribed) and falls back to REST getLtp. Also subscribes the leg to
// the WS stream so subsequent lookups hit the cache instead of REST.
async function _fetchLegLtp(idea) {
  const ltp = await _fetchCurrentPremium(idea);
  // Warm the cache: ensure the leg is subscribed on WS so future polls are hot.
  _subscribeLegForLive(idea).catch(() => { /* non-fatal */ });
  return ltp;
}

// Track legs we've asked the WS to subscribe to so we don't spam re-subscribe.
const _subscribedLegs = new Set();
async function _subscribeLegForLive(idea) {
  const leg = idea.enrichment?.leg;
  if (!leg?.symbol || !leg?.token) return;
  const key = String(leg.token);
  if (_subscribedLegs.has(key)) return;
  try {
    if (!wsClient || typeof wsClient.subscribe !== 'function') return;
    const { ws } = await angelLoaded();
    const exchangeType = idea.symbol === 'BSE:SENSEX' ? ws.EXCH.bse_fo : ws.EXCH.nse_fo;
    // Mode 3 = SnapQuote so we get LTP + OI + volume in one stream.
    wsClient.subscribe({
      mode: 3,
      tokenList: [{ exchangeType, tokens: [key] }],
    });
    _subscribedLegs.add(key);
  } catch (e) {
    process.stderr.write(`[positions-ws-sub] ${idea.id} ${leg.symbol}: ${e.message}\n`);
  }
}

app.get('/api/positions', async (req, res) => {
  try {
    // All followed ideas from the last N days (default 7 — realistic active window)
    const sinceHours = Math.max(1, Number(req.query.sinceHours || 24 * 7));
    const followed = listIdeas({ status: 'followed', sinceHours, limit: 200 });

    // Enrich in parallel
    const enriched = await Promise.all(followed.map(async (i) => {
      const [lotSize, ltp] = await Promise.all([
        _lookupLotSize(i),
        _fetchLegLtp(i),
      ]);
      const entry = i.premium_at_emit ?? i.enrichment?.premium?.entry ?? null;
      const stop  = i.enrichment?.premium?.stop ?? null;
      const t1    = i.enrichment?.premium?.target_1 ?? null;
      const t2    = i.enrichment?.premium?.target_2 ?? null;
      const qty   = Math.max(1, Number(i.qty_lots) || 1);
      const totalQty = qty * lotSize;

      const invested = entry != null ? entry * totalQty : null;
      const marketValue = ltp != null ? ltp * totalQty : null;
      const pnlRs = (marketValue != null && invested != null) ? marketValue - invested : null;
      const pnlPct = (pnlRs != null && invested != null && invested > 0) ? (pnlRs / invested) * 100 : null;
      const riskRs = (entry != null && stop != null) ? (entry - stop) * totalQty : null;
      const targetT1Rs = (entry != null && t1 != null) ? (t1 - entry) * totalQty : null;
      const targetT2Rs = (entry != null && t2 != null) ? (t2 - entry) * totalQty : null;

      return {
        ...i,
        lot_size: lotSize,
        qty_lots: qty,
        total_qty: totalQty,
        current_ltp: ltp,
        invested,
        market_value: marketValue,
        pnl_rs: pnlRs,
        pnl_pct: pnlPct,
        risk_rs: riskRs,
        target_t1_rs: targetT1Rs,
        target_t2_rs: targetT2Rs,
      };
    }));

    // Portfolio-level rollup
    const summary = {
      count: enriched.length,
      invested: enriched.reduce((s, p) => s + (p.invested ?? 0), 0),
      market_value: enriched.reduce((s, p) => s + (p.market_value ?? 0), 0),
      pnl_rs: enriched.reduce((s, p) => s + (p.pnl_rs ?? 0), 0),
      risk_rs: enriched.reduce((s, p) => s + (p.risk_rs ?? 0), 0),
      winners: enriched.filter((p) => (p.pnl_rs ?? 0) > 0).length,
      losers:  enriched.filter((p) => (p.pnl_rs ?? 0) < 0).length,
      by_symbol: {},
      by_side: { CE: 0, PE: 0 },
    };
    for (const p of enriched) {
      const s = (p.symbol || '').replace(/^(NSE|BSE):/, '');
      summary.by_symbol[s] = (summary.by_symbol[s] || 0) + (p.invested ?? 0);
      const side = p.trade_type === 'CE_buy' ? 'CE' : 'PE';
      summary.by_side[side] += p.invested ?? 0;
    }
    summary.pnl_pct = summary.invested > 0 ? (summary.pnl_rs / summary.invested) * 100 : null;

    // Realized today — closed ideas (hit_t1/hit_t2/hit_stop) since IST midnight,
    // using auto_label_exit_price where available, else NULL.
    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const closedToday = db.prepare(`
      SELECT * FROM ideas
      WHERE status IN ('hit_t1','hit_t2','hit_stop')
        AND (
          substr(hit_t1_at, 1, 10) = ? OR
          substr(hit_t2_at, 1, 10) = ? OR
          substr(hit_stop_at, 1, 10) = ?
        )
      ORDER BY id DESC
      LIMIT 50
    `).all(todayIst, todayIst, todayIst);

    let realizedRs = 0;
    const realized = [];
    for (const r of closedToday) {
      const lotSize = await _lookupLotSize(r);
      const qty = Math.max(1, Number(r.qty_lots) || 1);
      const totalQty = qty * lotSize;
      const entry = r.premium_at_emit ?? null;
      const exit  = r.auto_label_exit_price ?? null;
      const rs = (entry != null && exit != null) ? (exit - entry) * totalQty : null;
      if (rs != null) realizedRs += rs;
      realized.push({
        id: r.id, symbol: r.symbol, trade_type: r.trade_type, strike: r.strike,
        status: r.status, entry, exit, qty_lots: qty, lot_size: lotSize,
        pnl_rs: rs,
      });
    }
    summary.realized_today_rs = realizedRs;

    res.json({ summary, positions: enriched, closed_today: realized });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── /api/broker/positions ─────────────────────────────────────────────
// Real intraday positions from Angel One's getPosition endpoint. Each row
// is enriched with matching idea context (thesis, targets, warnings) when
// the tradingsymbol lines up with a followed/open idea we emitted.
app.get('/api/broker/positions', async (req, res) => {
  try {
    const { client } = await angelLoaded();
    const raw = await client.getPosition();
    // Angel returns null when there are no positions (docs are inconsistent);
    // normalize to array.
    const rows = Array.isArray(raw) ? raw : [];

    // Filter to positions currently held (netqty != 0). Closed intraday
    // positions still show up here with netqty=0 and realised P&L; they'll
    // appear in a "closed today" section instead.
    const open = rows.filter((p) => Number(p.netqty) !== 0);
    const closed = rows.filter((p) => Number(p.netqty) === 0);

    // Pull recent ideas to match against by leg symbol
    const active = listIdeas({ status: ['open', 'followed'], sinceHours: 24 * 30, limit: 500 });
    function findIdea(tsym) {
      if (!tsym) return null;
      const target = String(tsym).toUpperCase();
      return active.find((i) => {
        const leg = (i.enrichment?.leg?.symbol || i.leg_symbol || '').toUpperCase();
        return leg === target;
      }) || null;
    }

    // Also subscribe each broker position's leg to WS so LTP updates live
    // (many broker positions may be legs we haven't scanned/traded via ideas).
    for (const bp of open) {
      const token = bp.symboltoken;
      const key = String(token);
      if (token && !_subscribedLegs.has(key)) {
        try {
          const { ws } = await angelLoaded();
          if (wsClient) {
            const exchangeType = bp.exchange === 'BFO' ? ws.EXCH.bse_fo
                              : bp.exchange === 'NFO' ? ws.EXCH.nse_fo
                              : bp.exchange === 'BSE' ? ws.EXCH.bse_cm
                              : ws.EXCH.nse_cm;
            wsClient.subscribe({ mode: 3, tokenList: [{ exchangeType, tokens: [key] }] });
            _subscribedLegs.add(key);
          }
        } catch { /* ignore */ }
      }
    }

    function shape(bp, isOpen) {
      const idea = findIdea(bp.tradingsymbol);
      const netqty = Number(bp.netqty) || 0;
      const buyAvg = Number(bp.buyavgprice) || 0;
      const sellAvg = Number(bp.sellavgprice) || 0;
      const ltp = Number(bp.ltp) || Number(bp.close) || 0;
      // Angel returns different signs based on long/short; use their pnl if given.
      const pnl = Number(bp.pnl ?? bp.mtm ?? 0);
      const realized = Number(bp.realised ?? 0);
      const unrealized = Number(bp.unrealised ?? 0);
      return {
        tradingsymbol: bp.tradingsymbol,
        symboltoken: bp.symboltoken,
        exchange: bp.exchange,
        producttype: bp.producttype,
        netqty,
        buyqty: Number(bp.buyqty) || 0,
        sellqty: Number(bp.sellqty) || 0,
        buyavgprice: buyAvg,
        sellavgprice: sellAvg,
        ltp,
        pnl,
        realized,
        unrealized,
        is_open: isOpen,
        // Optional idea context
        idea_id: idea?.id ?? null,
        confidence: idea?.confidence ?? null,
        strike: idea?.strike ?? null,
        trade_type: idea?.trade_type ?? null,
        symbol: idea?.symbol ?? null,
        stop: idea?.enrichment?.premium?.stop ?? null,
        t1: idea?.enrichment?.premium?.target_1 ?? null,
        t2: idea?.enrichment?.premium?.target_2 ?? null,
        entry: idea?.premium_at_emit ?? idea?.enrichment?.premium?.entry ?? null,
        thesis: idea?.reasoning || [],
        warnings: idea?.warnings || [],
      };
    }

    const openShaped = open.map((bp) => shape(bp, true));
    const closedShaped = closed.map((bp) => shape(bp, false));

    const summary = {
      count: openShaped.length,
      closed_count: closedShaped.length,
      total_pnl: openShaped.reduce((s, p) => s + p.pnl, 0)
                + closedShaped.reduce((s, p) => s + p.pnl, 0),
      total_unrealized: openShaped.reduce((s, p) => s + p.unrealized, 0),
      total_realized: closedShaped.reduce((s, p) => s + p.realized, 0)
                    + openShaped.reduce((s, p) => s + p.realized, 0),
      matched_to_ideas: openShaped.filter((p) => p.idea_id != null).length,
    };

    res.json({ summary, positions: openShaped, closed_today: closedShaped });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/ideas/:id/qty', (req, res) => {
  const id = Number(req.params.id);
  const qty = Number(req.body?.qty_lots);
  if (!Number.isFinite(qty) || qty < 0) return res.status(400).json({ error: 'qty_lots must be ≥ 0' });
  try {
    const idea = setIdeaQty(id, qty);
    if (!idea) return res.status(404).json({ error: 'idea not found' });
    res.json({ idea });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// P3.V1.4: V2 SPA is the ONLY dashboard. P3.Future.3: /history.html retired —
// ported to the SPA route /history. Old bookmarks redirect for one release,
// then the redirect can be removed.
const V2_DIR = join(__dirname, '..', 'v2', 'build');

if (existsSync(V2_DIR)) {
  // Hashed assets under /_app/immutable/ — cache forever; everything else 1h.
  // The SPA shell (index.html) gets no-cache from the wildcard handler below
  // so a fresh build is picked up immediately.
  app.use('/', express.static(V2_DIR, {
    index: false,
    setHeaders: (res, filePath) => {
      if (filePath.includes('/_app/immutable/')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=3600');
      }
    },
  }));

  // Legacy bookmark redirects: /v2/... → /..., /history.html → /history
  app.get('/history.html', (_req, res) => res.redirect(301, '/history'));
  app.get(/^\/v2(\/.*)?$/, (req, res) => {
    const tail = req.params[0] || '/';
    res.redirect(301, tail);
  });

  // SPA fallback (must be LAST — after every /api/* handler above).
  // Match anything that isn't an /api path so client-side routes resolve.
  app.get(/^\/(?!api\/).*$/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(join(V2_DIR, 'index.html'));
  });
  console.log('[ui] SPA served at /');
} else {
  console.warn('[ui] v2 build dir missing — run `npm run build` inside ui/v2/');
}

const PORT = process.env.PORT || 3737;
// Localhost only by default: this API can place real orders. See local_only.js.
const HOST = process.env.HOST || '127.0.0.1';
app.listen(PORT, HOST, async () => {
  console.log(`lakshya dashboard → http://localhost:${PORT}`);
  try { await bootWS(); }
  catch (e) { console.error('[ws] failed to boot:', e.message); }
  // V3: long-poll Telegram for callback queries from alert buttons.
  // Fire-and-forget — the poll is self-recovering.
  if (isTelegramConfigured()) _runTgPoll().catch((e) => console.error('[tg-poll] crashed:', e.message));

  // Auto-trade exit-management monitor (Phase 2C). Polls LTP for every open
  // auto_trade_orders row every 15s during market hours. Fires exits when
  // SL/T1/T2/trail conditions hit. Idempotent.
  try { startAutoTradeMonitor(); }
  catch (e) { console.error('[auto-trade-monitor] failed to start:', e.message); }

  // Auto-trade startup reconciliation (Phase 2E). Compares our open live
  // orders to Angel positions; marks externally-closed rows, TG-alerts on
  // any drift. Deferred a bit so Angel client is warm.
  setTimeout(() => {
    reconcileAutoTradePositions().catch((e) => console.error('[auto-trade-reconcile] boot failed:', e.message));
  }, 5000);

  // Auto-Telegram: if the setting is on at boot, start the idea watcher
  // immediately so ideas fire out even with no browser open.
  if (getSetting('telegram.autoSendNewIdeas', false)) {
    _startIdeaWatcher();
    console.log('[telegram-auto] enabled — sending new ideas to Telegram automatically');
  }

  // Live-ticks pipeline: subscribe every open + followed idea's option leg to
  // the WS stream at boot so the LIVE IDEAS panel + Positions view update on
  // every tick. Deferred so the WS has fully connected + auth'd first.
  setTimeout(async () => {
    try {
      const active = listIdeas({ status: ['open', 'followed'], sinceHours: 24 * 7, limit: 200 });
      for (const idea of active) {
        await _subscribeLegForLive(idea);
      }
      if (active.length) {
        console.log(`[live-ticks] subscribed ${active.length} active idea leg(s) for live ticks`);
      }
    } catch (e) {
      console.warn('[live-ticks] boot-time subscribe failed:', e.message);
    }
  }, 5_000);
});

process.on('SIGTERM', () => { wsClient?.stop?.(); _stopTgPoll(); process.exit(0); });
process.on('SIGINT',  () => { wsClient?.stop?.(); _stopTgPoll(); process.exit(0); });
