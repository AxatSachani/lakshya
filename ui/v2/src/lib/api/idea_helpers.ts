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
