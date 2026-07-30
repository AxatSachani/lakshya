// Glue layer: takes a new idea from the SSE feed and fans it out to every
// configured channel (toast + tab title badge always; sound + desktop
// depending on user prefs). Mounted once by the root layout.
import { get } from 'svelte/store';
import {
  onIdeaCreated, onIdeaTimestop, onIdeaTrailBreak, onIdeaPartialBook,
  onIdeaThesisInvalidated, onIdeaOiFlip,
  type IdeaTimestopEvent, type IdeaTrailBreakEvent, type IdeaPartialBookEvent,
  type IdeaThesisInvalidatedEvent, type IdeaOiFlipEvent,
} from '$lib/stores/feed';
import { notificationPrefs, shouldSilence, type Priority } from './prefs';
import { playAlert } from './sound';
import { showDesktop } from './desktop';
import { bumpTitleBadge, initTitleBadge } from './titleBadge';
import { pushToast } from './toastQueue';
import { addNotification, type NotificationKind } from './history';
import { legSymbolToUrlSym } from '$lib/api/idea_helpers';
import { base } from '$app/paths';
import type { Idea } from '$lib/api/types';

function priorityForConfidence(c?: string | null): Priority {
  if (c === 'High') return 'high';
  if (c === 'Medium') return 'medium';
  return 'low';
}

let started = false;
let stops: Array<() => void> = [];

function shortSym(s: string | undefined): string {
  return s ? s.replace(/^(NSE|BSE):/, '') : '';
}
function fmtPremium(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
function ideaHref(i: Idea): string | undefined {
  if (!i.leg_symbol) return undefined;
  const sym = legSymbolToUrlSym(i.leg_symbol);
  return sym ? `${base}/strike/${encodeURIComponent(sym)}` : undefined;
}

function onIdea(idea: Idea) {
  const ce = idea.trade_type === 'CE_buy';
  const sym = shortSym(idea.symbol);
  const sideLabel = ce ? 'CE' : 'PE';
  const conf = idea.confidence || '';
  const entry = idea.enrichment?.premium?.entry ?? idea.premium_at_emit;
  const t1 = idea.enrichment?.premium?.target_1;
  const stopP = idea.enrichment?.premium?.stop;

  const title = `${sym} ${sideLabel} ${idea.strike ?? ''}  ${conf ? '· ' + conf : ''}`.trim();
  const body = [
    entry != null ? `Entry ₹${fmtPremium(entry)}` : null,
    t1 != null   ? `T1 ₹${fmtPremium(t1)}`        : null,
    stopP != null ? `SL ₹${fmtPremium(stopP)}`    : null,
  ].filter(Boolean).join(' · ');

  const priority = priorityForConfidence(idea.confidence);
  const prefs = get(notificationPrefs);
  const silenced = shouldSilence(prefs, 'idea');

  // ALWAYS record in server (Postgres) — DND/mute doesn't skip persistence.
  const willToast = !silenced;
  const willSound = !silenced && prefs.sound;
  const willDesktop = !silenced && prefs.desktop;
  void addNotification({
    kind: 'idea', priority, title, body,
    href: ideaHref(idea),
    idea_id: idea.id,
    symbol: sym, strike: idea.strike ?? undefined,
    trade_type: idea.trade_type, leg_symbol: idea.leg_symbol ?? undefined,
    context: {
      entry, t1, sl: stopP,
      t2: idea.enrichment?.premium?.target_2,
      spot: idea.enrichment?.spot ?? idea.spot,
      delta: idea.enrichment?.leg?.delta ?? idea.delta,
      theta: idea.enrichment?.leg?.theta ?? idea.theta,
      iv: idea.enrichment?.leg?.iv ?? idea.iv,
      max_pain: idea.enrichment?.maxPain?.strike ?? idea.max_pain,
      pcr: idea.enrichment?.pcr?.value ?? idea.pcr,
      iv_regime: idea.enrichment?.ivRegime?.label ?? idea.iv_regime,
      confidence: idea.confidence,
    },
    toast_shown: willToast,
    sound_played: willSound,
    desktop_shown: willDesktop,
  });

  if (silenced) return;

  // Toast + badge
  pushToast({ kind: 'idea', title, body, href: ideaHref(idea), ce, ttlMs: 9000 });
  bumpTitleBadge();

  // Sound
  if (prefs.sound) {
    try { playAlert(ce ? 'bull' : 'bear', priority); } catch { /* ignore */ }
  }

  // Desktop
  if (prefs.desktop) {
    showDesktop({
      title: `New idea — ${title}`,
      body,
      tag: `idea-${idea.id}`,
      onClick: () => { if (ideaHref(idea)) window.location.href = ideaHref(idea)!; },
    });
  }
}

function ideaHrefById(ev: { leg_symbol?: string }): string | undefined {
  if (!ev.leg_symbol) return undefined;
  const sym = legSymbolToUrlSym(ev.leg_symbol);
  return sym ? `${base}/strike/${encodeURIComponent(sym)}` : undefined;
}

function onTimestop(ev: IdeaTimestopEvent) {
  const ce = ev.trade_type === 'CE_buy';
  const sym = shortSym(ev.symbol);
  const sideLabel = ce ? 'CE' : 'PE';
  const title = `${sym} ${sideLabel} ${ev.strike ?? ''} · time stop`;
  const body = `${ev.elapsed_min}m elapsed · spot moved ${ev.move_pts} pts (of ${ev.risk_pts} risk) → no progress`;
  const actions = [
    { label: 'Exit', status: 'followed', reason: 'time_stop' },
    { label: 'Dismiss', status: 'dismissed', reason: 'time_stop' },
  ];

  const prefs = get(notificationPrefs);
  const silenced = shouldSilence(prefs, 'idea_timestop');

  void addNotification({
    kind: 'idea_timestop', priority: 'high', title, body,
    href: ideaHrefById(ev), idea_id: ev.id, symbol: sym, strike: ev.strike ?? undefined,
    trade_type: ev.trade_type, leg_symbol: ev.leg_symbol,
    actions,
    context: { elapsed_min: ev.elapsed_min, move_pts: ev.move_pts, risk_pts: ev.risk_pts },
    toast_shown: !silenced, sound_played: !silenced && prefs.sound,
    desktop_shown: !silenced && prefs.desktop,
  });

  if (silenced) return;

  pushToast({
    kind: 'idea_timestop', title, body, href: ideaHrefById(ev), ce, ttlMs: 18000,
    ideaId: ev.id, actions,
  });
  bumpTitleBadge();
  if (prefs.sound) { try { playAlert('neutral', 'high'); } catch { /* */ } }
  if (prefs.desktop) {
    showDesktop({
      title: `Time stop — ${title}`, body, tag: `timestop-${ev.id}`,
      onClick: () => { const h = ideaHrefById(ev); if (h) window.location.href = h; },
    });
  }
}

function onTrailBreak(ev: IdeaTrailBreakEvent) {
  const ce = ev.trade_type === 'CE_buy';
  const sym = shortSym(ev.symbol);
  const sideLabel = ce ? 'CE' : 'PE';
  const title = `${sym} ${sideLabel} ${ev.strike ?? ''} · trail break`;
  const body = `Spot ${ev.current_spot} crossed ${ev.direction} 5m EMA21 ${ev.ema21} → trend lost`;
  const actions = [
    { label: 'Mark exited', status: 'followed', reason: 'trail_break' },
    { label: 'Hold', status: 'followed', reason: 'manual' },
  ];

  const prefs = get(notificationPrefs);
  const silenced = shouldSilence(prefs, 'idea_trail_break');

  void addNotification({
    kind: 'idea_trail_break', priority: 'critical', title, body,
    href: ideaHrefById(ev), idea_id: ev.id, symbol: sym, strike: ev.strike ?? undefined,
    trade_type: ev.trade_type, leg_symbol: ev.leg_symbol,
    actions,
    context: { current_spot: ev.current_spot, ema21: ev.ema21, direction: ev.direction },
    toast_shown: !silenced, sound_played: !silenced && prefs.sound,
    desktop_shown: !silenced && prefs.desktop,
  });

  if (silenced) return;

  pushToast({
    kind: 'idea_trail_break', title, body, href: ideaHrefById(ev), ce, ttlMs: 20000,
    ideaId: ev.id, actions,
  });
  bumpTitleBadge();
  if (prefs.sound) { try { playAlert(ce ? 'bear' : 'bull', 'critical'); } catch { /* */ } }
  if (prefs.desktop) {
    showDesktop({
      title: `Trail break — ${title}`, body, tag: `trailbreak-${ev.id}`,
      requireInteraction: true,
      onClick: () => { const h = ideaHrefById(ev); if (h) window.location.href = h; },
    });
  }
}

// V3: partial-book alert — fires when premium hits +20% return ("book partial").
// Calibration showed 70% of trades peak in first 15 min then slowly die to SL.
function onPartialBook(ev: IdeaPartialBookEvent) {
  const ce = ev.trade_type === 'CE_buy';
  const sym = shortSym(ev.symbol);
  const sideLabel = ce ? 'CE' : 'PE';
  const title = `${sym} ${sideLabel} ${ev.strike ?? ''} · +${ev.return_pct.toFixed(0)}% peak`;
  const body = `Entry ₹${ev.entry_price} → ₹${ev.current_price}. Consider booking 50%, trail the rest.`;

  const actions = [
    { label: 'Booked', status: 'hit_t1', reason: 'partial_book' },
    { label: 'Hold', status: 'followed', reason: 'manual' },
  ];
  const prefs = get(notificationPrefs);
  const silenced = shouldSilence(prefs, 'idea_partial_book');

  void addNotification({
    kind: 'idea_partial_book', priority: 'high', title, body,
    href: ideaHrefById(ev), idea_id: ev.id, symbol: sym, strike: ev.strike ?? undefined,
    trade_type: ev.trade_type, leg_symbol: ev.leg_symbol,
    actions,
    context: { return_pct: ev.return_pct, entry_price: ev.entry_price, current_price: ev.current_price },
    toast_shown: !silenced, sound_played: !silenced && prefs.sound,
    desktop_shown: !silenced && prefs.desktop,
  });

  if (silenced) return;

  pushToast({
    kind: 'idea_partial_book', title, body, href: ideaHrefById(ev), ce, ttlMs: 20000,
    ideaId: ev.id, actions,
  });
  bumpTitleBadge();
  if (prefs.sound) { try { playAlert(ce ? 'bull' : 'bear', 'high'); } catch { /* */ } }
  if (prefs.desktop) {
    showDesktop({
      title: `Partial book — ${title}`, body, tag: `partial-${ev.id}`,
      onClick: () => { const h = ideaHrefById(ev); if (h) window.location.href = h; },
    });
  }
}

// P3.V2.3: fires when the FVG/OB that produced a V2 idea has died. The
// server has already auto-dismissed the idea; this alert tells the user
// their held position (if they took it) no longer has a live thesis.
function onThesisInvalidated(ev: IdeaThesisInvalidatedEvent) {
  const ce = ev.trade_type === 'CE_buy';
  const sym = shortSym(ev.symbol);
  const sideLabel = ce ? 'CE' : 'PE';
  const reasonLabel = ev.reason.replace(/_/g, ' ');
  const title = `${sym} ${sideLabel} ${ev.strike ?? ''} · thesis dead`;
  const body = `${reasonLabel} on ${ev.zone.timeframe} (${ev.zone.bottom}–${ev.zone.top}) · trigger ${ev.trigger_type ?? '—'}. Consider exiting.`;
  const actions = [
    { label: 'Mark exited', status: 'followed', reason: `thesis_invalidated:${ev.reason}` },
    { label: 'Hold', status: 'followed', reason: 'manual' },
  ];

  const prefs = get(notificationPrefs);
  const silenced = shouldSilence(prefs, 'idea_thesis_invalidated');

  void addNotification({
    kind: 'idea_thesis_invalidated', priority: 'critical', title, body,
    href: ideaHrefById(ev), idea_id: ev.id, symbol: sym, strike: ev.strike ?? undefined,
    trade_type: ev.trade_type, leg_symbol: ev.leg_symbol,
    actions,
    context: { reason: ev.reason, trigger_type: ev.trigger_type, zone: ev.zone },
    toast_shown: !silenced, sound_played: !silenced && prefs.sound,
    desktop_shown: !silenced && prefs.desktop,
  });

  if (silenced) return;

  pushToast({
    kind: 'idea_thesis_invalidated', title, body, href: ideaHrefById(ev), ce, ttlMs: 22000,
    ideaId: ev.id, actions,
  });
  bumpTitleBadge();
  if (prefs.sound) { try { playAlert(ce ? 'bear' : 'bull', 'critical'); } catch { /* */ } }
  if (prefs.desktop) {
    showDesktop({
      title: `Thesis dead — ${title}`, body, tag: `thesis-${ev.id}`,
      requireInteraction: true,
      onClick: () => { const h = ideaHrefById(ev); if (h) window.location.href = h; },
    });
  }
}

// P4A: OI-flip — informational alert that the option-writer positioning has
// reloaded against the trade for two consecutive scans. Alert-only; user
// decides whether to exit. Priority 'high' (not 'critical'): OI reversals
// can be transient, so we don't want to jolt the user like a trail-break.
function onOiFlip(ev: IdeaOiFlipEvent) {
  const ce = ev.trade_type === 'CE_buy';
  const sym = shortSym(ev.symbol);
  const sideLabel = ce ? 'CE' : 'PE';
  const scoreStr = ev.oi_score != null ? ev.oi_score.toFixed(2) : 'n/a';
  const title = `${sym} ${sideLabel} ${ev.strike ?? ''} · OI flipped`;
  const topReason = ev.reasons?.[0] ?? `OI now ${ev.oi_direction} (score ${scoreStr})`;
  const body = `Wanted ${ev.trade_side_wanted} · OI is ${ev.oi_direction} for ${ev.samples} scans. ${topReason}`;
  const actions = [
    { label: 'Mark exited', status: 'followed', reason: 'oi_flip' },
    { label: 'Hold', status: 'followed', reason: 'manual' },
  ];

  const prefs = get(notificationPrefs);
  const silenced = shouldSilence(prefs, 'idea_oi_flip');

  void addNotification({
    kind: 'idea_oi_flip', priority: 'high', title, body,
    href: ideaHrefById(ev), idea_id: ev.id, symbol: sym, strike: ev.strike ?? undefined,
    trade_type: ev.trade_type, leg_symbol: ev.leg_symbol,
    actions,
    context: { oi_direction: ev.oi_direction, oi_score: ev.oi_score, reasons: ev.reasons, samples: ev.samples },
    toast_shown: !silenced, sound_played: !silenced && prefs.sound,
    desktop_shown: !silenced && prefs.desktop,
  });

  if (silenced) return;

  pushToast({
    kind: 'idea_oi_flip', title, body, href: ideaHrefById(ev), ce, ttlMs: 20000,
    ideaId: ev.id, actions,
  });
  bumpTitleBadge();
  if (prefs.sound) { try { playAlert(ce ? 'bear' : 'bull', 'high'); } catch { /* */ } }
  if (prefs.desktop) {
    showDesktop({
      title: `OI flipped — ${title}`, body, tag: `oiflip-${ev.id}`,
      onClick: () => { const h = ideaHrefById(ev); if (h) window.location.href = h; },
    });
  }
}

export function startIdeaAlerts() {
  if (started) return;
  started = true;
  initTitleBadge();
  stops.push(onIdeaCreated(onIdea));
  stops.push(onIdeaTimestop(onTimestop));
  stops.push(onIdeaTrailBreak(onTrailBreak));
  stops.push(onIdeaPartialBook(onPartialBook));
  stops.push(onIdeaThesisInvalidated(onThesisInvalidated));
  stops.push(onIdeaOiFlip(onOiFlip));
}

export function stopIdeaAlerts() {
  for (const s of stops) { try { s(); } catch { /* */ } }
  stops = [];
  started = false;
}
