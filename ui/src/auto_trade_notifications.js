// Auto-trade Telegram alerts + startup reconciliation (Phase 2E).
//
// Two concerns in one file because they share the same TG send path:
//   1. `notifyAutoTrade(event, payload)` — formats + sends alerts for
//      entry / partial / exit / breaker / kill events.
//   2. `reconcileAutoTradePositions()` — runs on server boot, compares
//      Angel's live positions to our DB, alerts on drift.
//
// The send path reuses the same TELEGRAM_BOT_TOKEN / TELEGRAM_DEFAULT_CHAT_ID
// env config that the idea alerts already use, so no new setup is required.

import axios from 'axios';
import { pool } from '../../archive/src/pool.js';
import { getPosition } from '../../angel-one/src/client.js';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const DEFAULT_CHAT = process.env.TELEGRAM_DEFAULT_CHAT_ID;
const API = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

function _isConfigured() { return !!(BOT_TOKEN && DEFAULT_CHAT); }

async function _send(text) {
  if (!_isConfigured()) return { ok: false, reason: 'TG not configured' };
  try {
    const r = await axios.post(`${API}/sendMessage`, {
      chat_id: DEFAULT_CHAT,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }, { timeout: 10000 });
    return { ok: true, message_id: r.data?.result?.message_id };
  } catch (e) {
    return { ok: false, reason: e.response?.data?.description || e.message };
  }
}

// Fee / capital labels formatter — Indian locale grouping.
function _r(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = Math.round(Number(n));
  return v.toLocaleString('en-IN');
}
function _rSigned(n) {
  const v = Math.round(Number(n) || 0);
  return (v >= 0 ? '+' : '') + v.toLocaleString('en-IN');
}
function _price(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Number(n).toFixed(2);
}

// In-memory dedupe for breaker alerts: fire once per breaker type per IST-day.
// Resets on server restart which is fine — user just gets one extra alert
// if the server hiccups mid-day.
const _breakerSent = new Map();
function _istToday() {
  const d = new Date();
  const ist = new Date(d.getTime() + (5.5 * 3600 * 1000));
  return ist.toISOString().slice(0, 10);
}

/**
 * Fire an alert. Never throws — logs internally on failure. Events:
 *   'entry'   { order }                — new order placed
 *   'partial' { order, halfQty, t1Fill }
 *   'exit'    { order, reason }        — reason: t1|t2|sl|trail|eod|kill_switch|manual
 *   'breaker' { type: 'daily_loss'|'max_positions', reason: string }
 *   'kill'    { disarmed, closedCount, failedCount }
 *   'reconcile'{ summary: string, driftCount: number }
 */
export async function notifyAutoTrade(event, payload) {
  if (!_isConfigured()) return;
  try {
    const text = _format(event, payload);
    if (!text) return;
    await _send(text);
  } catch (e) {
    process.stderr.write(`[auto-trade-tg] ${event} format/send failed: ${e.message}\n`);
  }
}

function _format(event, payload) {
  const mode = payload?.order?.paper_mode ? 'PAPER' : 'LIVE';
  const tag = payload?.order?.paper_mode ? '📝' : '🔴';

  switch (event) {
    case 'entry': {
      const o = payload.order;
      const side = o.trade_type === 'CE_buy' ? 'CE' : 'PE';
      return [
        `${tag} <b>AUTO-TRADE ENTRY</b> · <i>${mode}</i>`,
        `<b>${o.underlying} ${side}</b> · ${o.lots}L (${o.qty} qty) @ ₹${_price(o.entry_price)}`,
        `Invested ₹${_r(o.capital_used)}`,
        `T1 ₹${_price(o.target_1)} · T2 ₹${_price(o.target_2)} · SL ₹${_price(o.stop_price)}`,
        `<i>order #${o.id} · idea #${o.idea_id}</i>`,
      ].join('\n');
    }
    case 'partial': {
      const o = payload.order;
      const side = o.trade_type === 'CE_buy' ? 'CE' : 'PE';
      const t1Pnl = payload.t1Pnl;
      const remaining = o.qty - payload.halfQty;
      return [
        `✓ <b>T1 BOOKED</b> <b>${o.underlying} ${side}</b> · <i>${mode}</i>`,
        `Half exited: ${payload.halfQty} qty @ ₹${_price(payload.t1Fill)} · P&L ${_rSigned(t1Pnl)}`,
        `Trailing remaining ${remaining} qty — SL at ₹${_price(o.trailed_stop_price ?? o.stop_price)}`,
        `<i>order #${o.id}</i>`,
      ].join('\n');
    }
    case 'exit': {
      const o = payload.order;
      const side = o.trade_type === 'CE_buy' ? 'CE' : 'PE';
      const reason = payload.reason;
      const iconMap = { t1: '🎯', t2: '🏆', sl: '🛑', trail: '📉', eod: '🌇', kill_switch: '⛔', manual: '👤' };
      const labelMap = { t1: 'T1 HIT (FULL)', t2: 'T2 HIT', sl: 'SL HIT', trail: 'TRAIL EXIT', eod: 'EOD SQUARE-OFF', kill_switch: 'KILL SWITCH', manual: 'MANUAL CLOSE' };
      const pnl = Number(o.realized_pnl) || 0;
      const pnlPct = o.entry_price ? (pnl / (Number(o.entry_price) * Number(o.qty))) * 100 : 0;
      return [
        `${iconMap[reason] || '✕'} <b>${labelMap[reason] || reason.toUpperCase()}</b> · <i>${mode}</i>`,
        `<b>${o.underlying} ${side}</b> · ${o.qty} qty · Exit ₹${_price(o.exit_price)}`,
        `P&L ${_rSigned(pnl)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%)`,
        `<i>order #${o.id} · entry ₹${_price(o.entry_price)}</i>`,
      ].join('\n');
    }
    case 'breaker': {
      const key = `${_istToday()}:${payload.type}`;
      if (_breakerSent.has(key)) return null;
      _breakerSent.set(key, Date.now());
      const label = payload.type === 'daily_loss' ? 'DAILY LOSS CAP TRIPPED' : 'MAX POSITIONS REACHED';
      return [
        `🚨 <b>${label}</b>`,
        payload.reason,
        `<i>New auto-trade entries blocked. Existing positions keep running.</i>`,
      ].join('\n');
    }
    case 'kill': {
      return [
        `⛔ <b>KILL SWITCH FIRED</b>`,
        `Master auto-trade: ${payload.disarmed ? 'DISARMED' : 'FAILED to disarm'}`,
        `Positions force-closed: ${payload.closedCount}${payload.failedCount ? ` · failed: ${payload.failedCount}` : ''}`,
      ].join('\n');
    }
    case 'reconcile': {
      if (payload.driftCount === 0) return null;   // no drift → no alert
      return [
        `🔍 <b>AUTO-TRADE RECONCILE — DRIFT DETECTED</b>`,
        payload.summary,
        `<i>Review /auto-trade + your Angel dashboard.</i>`,
      ].join('\n');
    }
    default:
      return null;
  }
}

// ── Startup reconciliation ─────────────────────────────────────────
//
// Pulls Angel positions and cross-references our open + partial rows in
// auto_trade_orders. Three drift scenarios:
//
//   A. Our order is filled/partial but Angel has NO net position (or 0
//      netqty) — position was closed externally. We mark our row as
//      closed_manual with a `reconcile:external-close` note.
//   B. Angel has a net long position for a symbol we DON'T have an open
//      row for — likely user placed a manual trade in the same account.
//      We log it but never touch it (external positions are user's).
//   C. Quantity mismatch — Angel netqty != our expected remaining qty.
//      Logged as warning; we don't auto-correct (needs human eyes).
//
// This runs once on server boot. It's read-mostly; only case (A) writes
// to our DB (marks row as closed). Case (B) and (C) are alert-only.
export async function reconcileAutoTradePositions() {
  process.stdout.write('[auto-trade-reconcile] starting…\n');
  let ourOpen;
  try {
    const r = await pool.query(`
      SELECT * FROM auto_trade_orders
       WHERE status IN ('filled', 'partial')
    `);
    ourOpen = r.rows;
  } catch (e) {
    process.stderr.write(`[auto-trade-reconcile] db fetch failed: ${e.message}\n`);
    return;
  }

  // Live orders only — paper orders have no Angel presence to reconcile.
  const liveOpen = ourOpen.filter(o => !o.paper_mode);
  if (liveOpen.length === 0) {
    process.stdout.write('[auto-trade-reconcile] no live orders open, nothing to check\n');
    return;
  }

  let brokerPositions;
  try {
    brokerPositions = await getPosition();
  } catch (e) {
    process.stderr.write(`[auto-trade-reconcile] Angel getPosition failed: ${e.message}\n`);
    return;
  }
  if (!Array.isArray(brokerPositions)) brokerPositions = [];

  const driftLines = [];
  const brokerByLeg = new Map();
  for (const p of brokerPositions) {
    // Angel position rows: { tradingsymbol, symboltoken, netqty, buyqty, sellqty, ... }
    const key = String(p.tradingsymbol || p.symbolname || '');
    if (key) brokerByLeg.set(key, p);
  }

  // A. Our-open, broker-missing
  for (const our of liveOpen) {
    const b = brokerByLeg.get(our.leg_symbol);
    const brokerQty = b ? (Number(b.netqty) || 0) : 0;
    const expectedRemaining = Number(our.qty) - Number(our.t1_exit_qty || 0);
    if (brokerQty === 0 && expectedRemaining > 0) {
      driftLines.push(`⚠ Order #${our.id} ${our.underlying} — expected ${expectedRemaining} qty at broker, found 0 (closed externally)`);
      try {
        await pool.query(`
          UPDATE auto_trade_orders
             SET status = 'closed_manual', exit_reason = 'reconcile_external_close',
                 notes = CONCAT(COALESCE(notes,''), ' | RECONCILE: no broker position found on boot'),
                 closed_at = NOW(), updated_at = NOW()
           WHERE id = $1
        `, [our.id]);
      } catch (e) { process.stderr.write(`[auto-trade-reconcile] mark-closed failed for #${our.id}: ${e.message}\n`); }
    } else if (brokerQty !== expectedRemaining && expectedRemaining > 0) {
      driftLines.push(`⚠ Order #${our.id} ${our.underlying} — expected ${expectedRemaining} qty, broker has ${brokerQty}`);
    }
  }

  // B. Broker-has, we-don't-know
  const ourLegs = new Set(liveOpen.map(o => o.leg_symbol));
  for (const [leg, b] of brokerByLeg) {
    const qty = Number(b.netqty) || 0;
    if (qty !== 0 && !ourLegs.has(leg)) {
      driftLines.push(`ℹ Untracked position at broker: ${leg} netqty=${qty} — likely a manual trade; leaving alone`);
    }
  }

  if (driftLines.length === 0) {
    process.stdout.write(`[auto-trade-reconcile] clean — ${liveOpen.length} live orders match broker\n`);
    return;
  }

  const summary = driftLines.join('\n');
  process.stdout.write(`[auto-trade-reconcile] ${driftLines.length} drift item(s):\n${summary}\n`);
  await notifyAutoTrade('reconcile', { summary, driftCount: driftLines.length });
}
