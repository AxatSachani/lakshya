// Angel One SmartAPI WebSocket V2 client.
// Auto-login, subscribe, decode binary frames, emit events.
// Spec: https://smartapi.angelbroking.com/docs/WebSocket2

import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { login, clearSession } from './auth.js';

const WS_URL = 'wss://smartapisocket.angelone.in/smart-stream';

// Watchdog thresholds. If the socket reports OPEN but no tick has arrived in
// STALE_TICK_MS during market hours, we assume the feed is dead (NAT idle
// timeout, broker-side drop, or proxy interference) and force-reconnect.
const PING_INTERVAL_MS = 25_000;
const STALE_TICK_MS = 75_000;     // ~3 ping cycles with no data
const PONG_TIMEOUT_MS = 60_000;   // no pong for >2 pings → kill
const WATCHDOG_INTERVAL_MS = 15_000;

// Exchange type codes (Angel One)
export const EXCH = {
  nse_cm: 1, nse_fo: 2, bse_cm: 3, bse_fo: 4, mcx_fo: 5, ncx_fo: 7, cde_fo: 13,
};

// Map an instrument row { exch_seg } to the WS exchangeType code
export function exchTypeFor(row) {
  switch (row.exch_seg) {
    case 'NSE': return row.instrumenttype === 'OPTIDX' || row.instrumenttype === 'FUTIDX' ? EXCH.nse_fo : EXCH.nse_cm;
    case 'NFO': return EXCH.nse_fo;
    case 'BSE': return EXCH.bse_cm;
    case 'BFO': return EXCH.bse_fo;
    case 'MCX': return EXCH.mcx_fo;
    default: return EXCH.nse_cm;
  }
}

// ---------------- Binary frame parser ----------------
// All multi-byte ints are little-endian. Prices come scaled by 100.
function parseLTPFrame(buf) {
  // Mode 1: 51 bytes minimum
  const mode = buf.readUInt8(0);
  const exch = buf.readUInt8(1);
  let token = '';
  for (let i = 2; i < 27; i++) { const c = buf.readUInt8(i); if (c === 0) break; token += String.fromCharCode(c); }
  const seq = Number(buf.readBigInt64LE(27));
  const ts = Number(buf.readBigInt64LE(35));
  const ltp = Number(buf.readBigInt64LE(43)) / 100;
  return { mode, exch, token, seq, ts, ltp };
}

function parseQuoteFrame(buf) {
  // Mode 2: 123 bytes
  const base = parseLTPFrame(buf);
  const lastTradedQty = Number(buf.readBigInt64LE(51));
  const avgTradedPrice = Number(buf.readBigInt64LE(59)) / 100;
  const volTraded = Number(buf.readBigInt64LE(67));
  const totalBuyQty = Number(buf.readDoubleLE(75));
  const totalSellQty = Number(buf.readDoubleLE(83));
  const open = Number(buf.readBigInt64LE(91)) / 100;
  const high = Number(buf.readBigInt64LE(99)) / 100;
  const low = Number(buf.readBigInt64LE(107)) / 100;
  const close = Number(buf.readBigInt64LE(115)) / 100;
  return { ...base, lastTradedQty, avgTradedPrice, volTraded, totalBuyQty, totalSellQty, open, high, low, close };
}

function parseSnapQuoteFrame(buf) {
  // Mode 3: ~379 bytes — quote + OI + depth.
  const base = parseQuoteFrame(buf);
  const lastTradedTs = Number(buf.readBigInt64LE(123));
  const oi = Number(buf.readBigInt64LE(131));
  // skip depth for now (offset 147 onward)
  return { ...base, lastTradedTs, oi };
}

function parseFrame(buf) {
  if (!buf || buf.length < 51) return null;
  const mode = buf.readUInt8(0);
  try {
    if (mode === 1) return parseLTPFrame(buf);
    if (mode === 2) return parseQuoteFrame(buf);
    if (mode === 3) return parseSnapQuoteFrame(buf);
  } catch { return null; }
  return null;
}

// ---------------- Client ----------------
export class AngelWS extends EventEmitter {
  constructor() {
    super();
    this.ws = null;
    this.subscriptions = []; // [{ mode, tokenList: [{ exchangeType, tokens: [..] }] }]
    this.pingTimer = null;
    this.watchdogTimer = null;
    this.alive = false;
    this.reconnectDelay = 1000;
    this.maxReconnectDelay = 30000;
    this.stopped = false;
    this.lastTickAt = 0;
    this.lastPongAt = 0;
    this.connectAttempts = 0;
  }

  async connect() {
    this.stopped = false;
    this.connectAttempts++;
    // After 3 failed reconnect cycles the cached JWT is suspect; nuke and re-login.
    const force = this.connectAttempts > 3;
    if (force) {
      clearSession();
      this.connectAttempts = 0;
    }
    const session = await login({ force });
    const headers = {
      Authorization: session.jwtToken,
      'x-api-key': session.apiKey,
      'x-client-code': session.clientCode,
      'x-feed-token': session.feedToken,
    };
    this.ws = new WebSocket(WS_URL, { headers });

    this.ws.on('open', () => {
      this.alive = true;
      this.reconnectDelay = 1000;
      this.connectAttempts = 0;
      this.lastTickAt = Date.now();
      this.lastPongAt = Date.now();
      this.emit('open');
      // Re-send subscriptions on reconnect
      for (const sub of this.subscriptions) this._sendSubscribe(sub);
      this._startPing();
      this._startWatchdog();
    });
    this.ws.on('message', (data) => {
      // Server sometimes sends text pong "pong"
      if (typeof data === 'string') {
        this.lastPongAt = Date.now();
        return;
      }
      if (Buffer.isBuffer(data)) {
        // Text-like "pong" comes as buffer too
        if (data.length < 20 && /^[\x20-\x7e]+$/.test(data.toString())) {
          this.lastPongAt = Date.now();
          this.emit('pong', data.toString());
          return;
        }
        const f = parseFrame(data);
        if (f) {
          this.lastTickAt = Date.now();
          this.emit('tick', f);
        }
      }
    });
    this.ws.on('error', (e) => this.emit('error', e));
    this.ws.on('close', (code, reason) => {
      this.alive = false;
      this._stopPing();
      this._stopWatchdog();
      this.emit('close', { code, reason: reason?.toString() });
      if (!this.stopped) this._scheduleReconnect();
    });
  }

  _startPing() {
    this._stopPing();
    this.pingTimer = setInterval(() => {
      if (this.alive && this.ws?.readyState === WebSocket.OPEN) {
        try { this.ws.send('ping'); } catch {}
      }
    }, PING_INTERVAL_MS);
  }
  _stopPing() {
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
  }

  // Watchdog: detect zombie sockets (OPEN per OS but no data flowing).
  // Only enforces during market hours so we don't bounce overnight when Angel's
  // feed is legitimately quiet.
  _startWatchdog() {
    this._stopWatchdog();
    this.watchdogTimer = setInterval(() => {
      if (!this.alive || this.ws?.readyState !== WebSocket.OPEN) return;
      if (!_inMarketHoursIST()) return;
      const now = Date.now();
      const tickAge = now - this.lastTickAt;
      const pongAge = now - this.lastPongAt;
      if (tickAge > STALE_TICK_MS || pongAge > PONG_TIMEOUT_MS) {
        const reason = tickAge > STALE_TICK_MS
          ? `no tick for ${Math.round(tickAge / 1000)}s`
          : `no pong for ${Math.round(pongAge / 1000)}s`;
        process.stderr.write(`[ws] watchdog: stale connection (${reason}) — forcing reconnect\n`);
        this.emit('stale', reason);
        try { this.ws.terminate(); } catch {} // hard kill, triggers 'close' → reconnect
      }
    }, WATCHDOG_INTERVAL_MS);
  }
  _stopWatchdog() {
    if (this.watchdogTimer) { clearInterval(this.watchdogTimer); this.watchdogTimer = null; }
  }

  _scheduleReconnect() {
    setTimeout(() => {
      this.reconnectDelay = Math.min(this.maxReconnectDelay, this.reconnectDelay * 2);
      this.connect().catch((e) => this.emit('error', e));
    }, this.reconnectDelay);
  }

  // Add subscription. mode: 1=LTP, 2=Quote, 3=SnapQuote.
  // tokenList: [{ exchangeType: 1, tokens: ["26000"] }, ...]
  subscribe({ mode, tokenList }) {
    const sub = { mode, tokenList };
    this.subscriptions.push(sub);
    if (this.ws?.readyState === WebSocket.OPEN) this._sendSubscribe(sub);
  }
  _sendSubscribe({ mode, tokenList }) {
    const msg = { correlationID: 'tf-' + Date.now(), action: 1, params: { mode, tokenList } };
    this.ws.send(JSON.stringify(msg));
  }

  stop() {
    this.stopped = true;
    this._stopPing();
    this._stopWatchdog();
    if (this.ws) try { this.ws.close(); } catch {}
  }
}

// NSE/BSE intraday hours: Mon-Fri 09:15–15:30 IST. Used by watchdog so we don't
// hammer reconnects overnight or on holidays (separate from the scanner's
// rules.json-driven check).
function _inMarketHoursIST() {
  const now = new Date();
  // Asia/Kolkata is fixed at UTC+5:30 (no DST).
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return false; // Sun/Sat
  const hm = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return hm >= 9 * 60 + 15 && hm <= 15 * 60 + 30;
}

// Convenience: create a connected client and start streaming
export async function startStream({ subscriptions, onTick, onError, onOpen, onStale, onClose }) {
  const c = new AngelWS();
  c.on('open', () => { onOpen?.(); });
  c.on('error', (e) => { onError?.(e); });
  c.on('tick', (t) => onTick?.(t));
  c.on('stale', (reason) => { onStale?.(reason); });
  c.on('close', (info) => { onClose?.(info); });
  await c.connect();
  for (const sub of subscriptions) c.subscribe(sub);
  return c;
}
