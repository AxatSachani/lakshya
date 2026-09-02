// Parse an Angel-style leg symbol (e.g. "NIFTY16JUN2623250CE") into the
// hyphen-delimited URL form used by /v2/strike/:sym (e.g. "NIFTY-16JUN2026-23250-CE").
//
// Angel symbols use a 2-digit year; the URL form uses 4-digit so it's
// unambiguous across decades.
const SYM_RE = /^([A-Z]+)(\d{1,2})([A-Z]{3})(\d{2})(\d+)(CE|PE)$/i;

export function legSymbolToUrlSym(legSym: string): string | null {
  const m = String(legSym || '').match(SYM_RE);
  if (!m) return null;
  const [, underlying, dd, mon, yy, strike, side] = m;
  const year = 2000 + Number(yy);
  return `${underlying.toUpperCase()}-${dd.padStart(2, '0')}${mon.toUpperCase()}${year}-${strike}-${side.toUpperCase()}`;
}

// Pull the leg symbol out of an idea's enrichment payload.
// Schema: enrichment.leg.symbol (set by enrichIdea() in scanner).
export function ideaLegSymbol(idea: { enrichment?: unknown }): string | null {
  const e = idea.enrichment as { leg?: { symbol?: string } } | undefined;
  return e?.leg?.symbol || null;
}

// A hit_t1 outcome is sealed the moment T1 is touched — the auto-labeler
// doesn't upgrade to hit_t2 even if the trade later stretches past T2. But
// the peak-after-T1 IS captured in `trace.post_t1.t2_close_distance_pct`
// (defined as (target_2 − peak_after_t1) / target_2 × 100 → negative when
// the peak actually exceeded T2). This helper returns true when that peak
// reached or exceeded T2, so the History UI can flag "T2 also reached"
// on ideas that terminally labeled as hit_t1.
export function t2ReachedAfterT1(idea: {
  auto_label_status?: string | null;
  auto_label_trace?: { post_t1?: { t2_close_distance_pct?: number | null } | null } | null;
}): { reached: boolean; overshoot_pct: number | null } {
  if (idea.auto_label_status !== 'hit_t1') return { reached: false, overshoot_pct: null };
  const d = idea.auto_label_trace?.post_t1?.t2_close_distance_pct;
  if (d == null || !Number.isFinite(d)) return { reached: false, overshoot_pct: null };
  return { reached: d <= 0, overshoot_pct: d <= 0 ? -d : null };
}
