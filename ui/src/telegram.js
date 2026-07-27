// Telegram notifier for idea events.
// Reads TELEGRAM_BOT_TOKEN + TELEGRAM_DEFAULT_CHAT_ID from angel-one/.env.
// Used by both the scanner (on new idea) and the UI server (on status change, optional).
// Fail-soft: never throws — returns { ok, reason }.

import axios from 'axios';
import dotenv from 'dotenv';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '..', '..', 'angel-one', '.env'), override: false });

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const DEFAULT_CHAT = process.env.TELEGRAM_DEFAULT_CHAT_ID;
const API = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

export function isConfigured() {
  return !!(BOT_TOKEN && DEFAULT_CHAT);
}

// --- Telegram HTML escape (& < > only — quotes don't need escape outside attrs) ---
function esc(s) {
  if (s == null) return '';
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtNum(n, d = 2) {
  if (n == null || Number.isNaN(+n)) return '—';
  return (+n).toFixed(d);
}

// Mirror dashboard fmtOptSym — uses enrichment.expiry for real DD+MMM
function fmtExpiry(s) {
  if (!s) return null;
  const m = String(s).replace(/-/g, '').match(/^(\d{1,2})([A-Z]{3})(?:\d{2,4})?$/i);
  return m ? (m[1].padStart(2, '0') + m[2].toUpperCase()) : null;
}
function fmtStrikeSym(idea) {
  const e = idea.enrichment || {};
  const u = e.underlying;
  const k = e.pickedStrike;
  const exp = fmtExpiry(e.expiry);
  const tt = idea.trade_type === 'CE_buy' ? 'CE' : idea.trade_type === 'PE_buy' ? 'PE' : '';
  if (u && k && exp && tt) return `${u}${exp} ${k}${tt}`;
  return idea.leg_symbol || `${idea.strike || '?'}${tt}`;
}

function fmtIST(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit', month: 'short', year: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
  } catch { return iso; }
}

// Build the message body, mirroring the idea-card structure from index.html
export function formatIdeaMessage(idea) {
  const isCE = idea.trade_type === 'CE_buy';
  const dot = isCE ? '🟢' : '🔴';
  const side = isCE ? 'CE BUY' : 'PE BUY';
  const symShort = (idea.symbol || '').replace(/^(NSE|BSE):/, '');
  const conf = idea.confidence || 'Medium';
  const confEmoji = conf === 'High' ? '⭐⭐⭐' : conf === 'Medium' ? '⭐⭐' : '⭐';

  const e = idea.enrichment || {};
  const prem = e.premium || {};
  const entry = prem.entry != null ? +prem.entry : (idea.premium_at_emit != null ? +idea.premium_at_emit : null);

  const lines = [];

  // Header
  lines.push(`${dot} <b>${esc(symShort)} — ${side}</b>  ${confEmoji} <i>${esc(conf)}</i>`);
  lines.push(`<i>${esc(fmtIST(idea.created_at))} IST</i>`);
  lines.push('');

  // Strike + spot
  lines.push(`<b>Strike:</b> <code>${esc(fmtStrikeSym(idea))}</code>`);
  lines.push(`<b>Spot:</b> ${fmtNum(idea.spot)}  ·  stop ${fmtNum(idea.stop)} (${fmtNum(idea.risk_points)} pts)`);
  lines.push('');

  // Premium block
  lines.push(`💰 <b>Entry:</b>  ₹${fmtNum(entry)}`);
  if (prem.stop != null) {
    const lossR = entry != null ? (entry - prem.stop).toFixed(2) : null;
    lines.push(`🛑 <b>Stop:</b>   ₹${fmtNum(prem.stop)}${lossR ? `  <i>(-₹${lossR})</i>` : ''}`);
  } else {
    lines.push(`🛑 <b>Stop:</b>   —`);
  }
  if (prem.target_1 != null) {
    const pct = prem.pct_t1 != null ? `  <i>(+${prem.pct_t1}%)</i>` : '';
    lines.push(`🎯 <b>T1:</b>     ₹${fmtNum(prem.target_1)}${pct}`);
  } else {
    lines.push(`🎯 <b>T1:</b>     —`);
  }
  if (prem.target_2 != null) {
    const pct = prem.pct_t2 != null ? `  <i>(+${prem.pct_t2}%)</i>` : '';
    lines.push(`🎯 <b>T2:</b>     ₹${fmtNum(prem.target_2)}${pct}`);
  } else {
    lines.push(`🎯 <b>T2:</b>     —`);
  }
  lines.push('');

  // Greeks + context
  const deltaTxt = idea.delta != null ? fmtNum(idea.delta, 2) : '—';
  const thetaTxt = idea.theta != null ? fmtNum(idea.theta, 1) : '—';
  const ivTxt = idea.iv != null ? fmtNum(idea.iv, 1) : '—';
  lines.push(`📊 Δ ${deltaTxt} · θ ${thetaTxt} · IV ${ivTxt}`);

  const ivRegime = idea.iv_regime || '—';
  const mp = idea.max_pain != null ? idea.max_pain : '—';
  const pcr = idea.pcr != null ? fmtNum(idea.pcr, 2) : '—';
  lines.push(`📍 IV: ${esc(ivRegime)} · Max Pain: ${esc(String(mp))} · PCR: ${esc(pcr)}`);

  if (idea.target_1 != null || idea.target_2 != null) {
    lines.push(`🎯 Spot T1: ${fmtNum(idea.target_1)} · T2: ${fmtNum(idea.target_2)}`);
  }
  lines.push('');

  // Reasoning
  if (Array.isArray(idea.reasoning) && idea.reasoning.length) {
    lines.push('<b>Why:</b>');
    for (const r of idea.reasoning) lines.push(`• ${esc(r)}`);
    lines.push('');
  }

  // Confidence adjustments (from enrichment)
  if (Array.isArray(e.confidenceAdjustments) && e.confidenceAdjustments.length) {
    lines.push('<b>⚠️ Adjustments:</b>');
    for (const a of e.confidenceAdjustments) lines.push(`• ${esc(a)}`);
    lines.push('');
  }

  // Warnings (from emit-time)
  if (Array.isArray(idea.warnings) && idea.warnings.length) {
    lines.push('<b>⚠️ Warnings:</b>');
    for (const w of idea.warnings) lines.push(`• ${esc(w)}`);
    lines.push('');
  }

  if (idea.invalidation) {
    lines.push(`<b>Invalidation:</b> ${esc(idea.invalidation)}`);
    lines.push('');
  }

  lines.push(`<i>trading-flow</i>`);

  return lines.join('\n');
}

// Send an idea notification to Telegram. Never throws.
export async function sendIdeaNotification(idea, opts = {}) {
  if (!isConfigured()) {
    return { ok: false, reason: 'TELEGRAM_BOT_TOKEN or TELEGRAM_DEFAULT_CHAT_ID missing' };
  }
  const chatId = opts.chatId || DEFAULT_CHAT;
  const text = formatIdeaMessage(idea);
  try {
    const r = await axios.post(`${API}/sendMessage`, {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }, { timeout: 10000 });
    return { ok: true, message_id: r.data?.result?.message_id, chat_id: chatId };
  } catch (e) {
    const reason = e.response?.data?.description || e.message;
    return { ok: false, reason };
  }
}

// Convenience: test connectivity (called from a CLI script)
export async function ping() {
  if (!BOT_TOKEN) return { ok: false, reason: 'no bot token' };
  try {
    const r = await axios.get(`${API}/getMe`, { timeout: 5000 });
    return { ok: true, bot: r.data?.result };
  } catch (e) {
    return { ok: false, reason: e.response?.data?.description || e.message };
  }
}

// ---- V3: alert follow-up messages with inline action buttons ----
// Sent when a trail-break / time-stop / partial-book event fires for an idea
// that was previously dispatched to Telegram. Reply markup gives the user a
// one-tap "Exit" or "Hold" choice.
//
// callback_data format:  `${idea_id}:${status}:${reason}` (under 64 bytes per Telegram limits)
export function buildAlertText({ idea, kind, data }) {
  const sym = (idea.symbol || '').replace(/^(NSE|BSE):/, '');
  const side = idea.trade_type === 'CE_buy' ? 'CE' : 'PE';
  const strike = idea.strike ?? '';
  const header = kind === 'trail_break'      ? '⚠️ <b>TRAIL BREAK</b>'
              : kind === 'time_stop'         ? '⏱ <b>TIME STOP</b>'
              : kind === 'partial_book'      ? '🎯 <b>PARTIAL BOOK</b>'
              : kind === 'outcome_t1'        ? '✅ <b>HIT T1</b>'
              : kind === 'outcome_t2'        ? '🏆 <b>HIT T2</b>'
              : kind === 'outcome_sl'        ? '🛑 <b>HIT SL</b>'
              : kind === 'outcome_followed'  ? '📌 <b>TAKEN</b>'
              : kind === 'outcome_dismissed' ? '🗑 <b>DISMISSED</b>'
              : '<b>ALERT</b>';
  let body = '';
  if (kind === 'trail_break') {
    body = `Spot <code>${data.current_spot}</code> crossed ${data.direction} 5m EMA21 <code>${data.ema21}</code>\nTrend lost — consider exit.`;
  } else if (kind === 'time_stop') {
    body = `${data.elapsed_min}m elapsed · spot moved ${data.move_pts} pts (of ${data.risk_pts} risk)\nNo progress — consider exit.`;
  } else if (kind === 'partial_book') {
    body = `Entry ₹${data.entry_price} → ₹${data.current_price} (<b>+${data.return_pct.toFixed(1)}%</b>)\nConsider booking 50%, trail the rest.`;
  } else if (kind === 'outcome_t1') {
    body = `Marked as <b>hit T1</b> on the dashboard.`;
  } else if (kind === 'outcome_t2') {
    body = `Marked as <b>hit T2</b> on the dashboard. 🎉`;
  } else if (kind === 'outcome_sl') {
    body = `Marked as <b>hit SL</b> on the dashboard.`;
  } else if (kind === 'outcome_followed') {
    body = `Marked as <b>taken</b> on the dashboard.`;
  } else if (kind === 'outcome_dismissed') {
    body = `Marked as <b>dismissed</b> on the dashboard.`;
  }
  return `${header}\n<b>${sym} ${side} ${strike}</b>\n${body}`;
}

function buildAlertKeyboard(idea, kind) {
  // Each alert kind has two action buttons. The status + reason are encoded
  // in callback_data so the bot poll can resolve them without state.
  // Outcome kinds are informational only — no buttons.
  if (kind && kind.startsWith('outcome_')) return { inline_keyboard: [] };
  const id = idea.id;
  const rows = [];
  if (kind === 'trail_break') {
    rows.push([
      { text: '🚪 Mark exited', callback_data: `${id}:followed:trail_break` },
      { text: '✋ Hold',         callback_data: `${id}:followed:manual` },
    ]);
  } else if (kind === 'time_stop') {
    rows.push([
      { text: '🚪 Exit',     callback_data: `${id}:followed:time_stop` },
      { text: '🗑 Dismiss',  callback_data: `${id}:dismissed:time_stop` },
    ]);
  } else if (kind === 'partial_book') {
    rows.push([
      { text: '✅ Booked',  callback_data: `${id}:hit_t1:partial_book` },
      { text: '✋ Hold',    callback_data: `${id}:followed:manual` },
    ]);
  }
  return { inline_keyboard: rows };
}

export async function sendIdeaAlert({ idea, kind, data, replyTo = null, chatId = null }) {
  if (!isConfigured()) return { ok: false, reason: 'telegram not configured' };
  const text = buildAlertText({ idea, kind, data });
  const reply_markup = buildAlertKeyboard(idea, kind);
  const chat_id = chatId || DEFAULT_CHAT;
  try {
    const r = await axios.post(`${API}/sendMessage`, {
      chat_id,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_to_message_id: replyTo || undefined,
      // When we're replying-to a stale/deleted message, Telegram would 400 the
      // whole request. allow_sending_without_reply lets it fall through cleanly.
      allow_sending_without_reply: true,
      reply_markup,
    }, { timeout: 10000 });
    return { ok: true, message_id: r.data?.result?.message_id, chat_id };
  } catch (e) {
    return { ok: false, reason: e.response?.data?.description || e.message };
  }
}

// Long-poll wrapper for Telegram getUpdates. Returns array of new updates.
// Caller passes the last update_id processed; we return any newer ones.
export async function fetchUpdates(offset, timeoutSec = 25) {
  if (!isConfigured()) return [];
  try {
    const r = await axios.get(`${API}/getUpdates`, {
      params: { offset, timeout: timeoutSec, allowed_updates: JSON.stringify(['callback_query']) },
      timeout: (timeoutSec + 5) * 1000,
    });
    return r.data?.result || [];
  } catch (e) {
    if (e.code !== 'ECONNABORTED') {
      process.stderr.write(`[telegram-poll] ${e.message}\n`);
    }
    return [];
  }
}

// Acknowledge a callback_query (closes the spinning circle in the user's UI).
export async function answerCallback(callbackId, text = '') {
  try {
    await axios.post(`${API}/answerCallbackQuery`, {
      callback_query_id: callbackId,
      text,
    }, { timeout: 5000 });
  } catch (e) { /* best-effort */ }
}

// Edit a previously-sent alert message to show the outcome (e.g. "✅ Exited at 14:32").
// Removes the inline keyboard so the user can't double-tap.
export async function editAlertOutcome({ chatId, messageId, finalText }) {
  try {
    await axios.post(`${API}/editMessageText`, {
      chat_id: chatId,
      message_id: messageId,
      text: finalText,
      parse_mode: 'HTML',
    }, { timeout: 5000 });
  } catch (e) { /* best-effort */ }
}
