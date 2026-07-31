<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import RefreshTimer from './RefreshTimer.svelte';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import { marketStatus } from '$lib/stores/marketHours';
  import type { Mover } from '$lib/api/types';

  // All 4 lists visible at once — no tabs. Each panel has its own header,
  // row shape tailored to what the tab actually communicates:
  //   Gainers / Losers        → LTP, day high, day low, % change
  //   OI Buildup / Unwinding  → OI, OI change (abs + %)
  type MoverKind = 'gainers' | 'losers' | 'oi-gainers' | 'oi-losers';

  let cache = $state<Partial<Record<MoverKind, Mover[]>>>({});
  let err = $state<string | null>(null);
  let lastAt = $state<number | null>(null);
  let stopPoll: (() => void) | null = null;
  let hoverSymbol = $state<string | null>(null);
  const POLL_MS = 30_000;
  const LIMIT = 10;

  // Cross-panel intelligence: a symbol that shows up in multiple panels is
  // where the story is. Compute an occurrence map + interpret the pair so we
  // can surface the meaning inline instead of forcing the user to correlate
  // manually.
  //
  // Meaningful pair interpretations:
  //   Gainers + OI Buildup   → LONG BUILDUP    (fresh money buying)
  //   Gainers + OI Unwinding → SHORT COVERING  (squeeze, weak hands closing)
  //   Losers  + OI Buildup   → SHORT BUILDUP   (bear pressure, fresh shorts)
  //   Losers  + OI Unwinding → LONG UNWINDING  (holders puking, weak hands out)
  type Occurrence = { symbol: string; panels: MoverKind[] };
  let occurrences = $derived.by<Map<string, Occurrence>>(() => {
    const m = new Map<string, Occurrence>();
    for (const p of PANELS) {
      for (const r of (cache[p.id] || [])) {
        const cur = m.get(r.symbol);
        if (cur) cur.panels.push(p.id);
        else m.set(r.symbol, { symbol: r.symbol, panels: [p.id] });
      }
    }
    return m;
  });
  function interpretPair(panels: MoverKind[]): { tag: string; tone: 'bull' | 'bear' | 'warn' } | null {
    const s = new Set(panels);
    if (s.has('gainers')    && s.has('oi-gainers')) return { tag: 'LONG BUILDUP',   tone: 'bull' };
    if (s.has('gainers')    && s.has('oi-losers'))  return { tag: 'SHORT COVER',    tone: 'warn' };
    if (s.has('losers')     && s.has('oi-gainers')) return { tag: 'SHORT BUILDUP',  tone: 'bear' };
    if (s.has('losers')     && s.has('oi-losers'))  return { tag: 'LONG UNWIND',    tone: 'warn' };
    return null;
  }
  function pairFor(sym: string): { tag: string; tone: 'bull' | 'bear' | 'warn' } | null {
    const occ = occurrences.get(sym);
    if (!occ || occ.panels.length < 2) return null;
    return interpretPair(occ.panels);
  }
  function crossPanelCount(sym: string): number {
    return occurrences.get(sym)?.panels.length ?? 1;
  }

  const PANELS: { id: MoverKind; label: string; sub: string; tone: 'bull' | 'bear' }[] = [
    // Angel's F&O movers endpoint returns FUTURES contracts, so LTP/H/L
    // here are the FUT prices, not NSE cash. Futures trade at a small
    // basis premium/discount to spot — expect ~0.3-1% deviation from
    // Angel's NSE cash chart. Same applies to OI panels (F&O OI only).
    { id: 'gainers',    label: 'Top Gainers',   sub: 'Near-month FUT · biggest % up',   tone: 'bull' },
    { id: 'losers',     label: 'Top Losers',    sub: 'Near-month FUT · biggest % down', tone: 'bear' },
    { id: 'oi-gainers', label: 'OI Buildup',    sub: 'Fresh futures positions opening',  tone: 'bull' },
    { id: 'oi-losers',  label: 'OI Unwinding',  sub: 'Existing futures positions closing', tone: 'bear' },
  ];

  async function loadOne(t: MoverKind) {
    try {
      const r = await market.movers(t);
      cache = { ...cache, [t]: (r.items || []).slice(0, LIMIT) };
      lastAt = Date.now();
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  async function loadAll() {
    // Fire in parallel — server caches each per (type, expiry) so the second
    // batch of concurrent calls is served from memory.
    await Promise.all(PANELS.map((p) => loadOne(p.id)));
  }

  onMount(() => {
    loadAll();
    stopPoll = visibleInterval(() => { if ($marketStatus.open) loadAll(); }, POLL_MS);
  });
  onDestroy(() => { stopPoll?.(); });

  // Compact number formatting for OI values.
  function fmtCompact(n: number | null | undefined): string {
    if (n == null || !Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1e7) return (n / 1e7).toFixed(2) + 'Cr';
    if (a >= 1e5) return (n / 1e5).toFixed(2) + 'L';
    if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }
  function fmtOiChange(oi: number | null, change: number | null): string {
    if (change == null) return '—';
    const opening = (oi != null) ? oi - change : null;
    const pct = (opening != null && opening > 0) ? (change / opening) * 100 : null;
    const sign = change >= 0 ? '+' : '−';
    const pctStr = pct != null && isFinite(pct) ? ` (${change >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%)` : '';
    return `${sign}${fmtCompact(Math.abs(change))}${pctStr}`;
  }
</script>

<div class="card card-pad">
  <div class="flex items-center gap-3 mb-3 flex-wrap">
    <div class="text-xs uppercase tracking-wider text-ink-muted">F&amp;O Movers</div>
    <RefreshTimer {lastAt} intervalMs={POLL_MS} />
    {#if err}<span class="text-[11px] text-accent-bear">{err}</span>{/if}
  </div>

  <!-- 4 side-by-side panels; wraps to 2×2 on md, single column on mobile. -->
  <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
    {#each PANELS as p}
      {@const rows = cache[p.id] || []}
      {@const isOi = p.id === 'oi-gainers' || p.id === 'oi-losers'}
      {@const tone = p.tone === 'bear' ? 'text-accent-bear' : 'text-accent-bull'}
      <div class="rounded-md border border-line bg-bg-800/40 overflow-hidden flex flex-col">
        <div class="px-2.5 py-2 border-b border-line/40 flex items-baseline gap-2">
          <span class="text-[11px] uppercase tracking-wider font-semibold {tone}">{p.label}</span>
          <span class="text-[9px] text-ink-dim">{p.sub}</span>
        </div>
        {#if !rows.length}
          <div class="p-3 space-y-1">
            {#each Array(6) as _}<div class="h-8 rounded bg-bg-700/40 animate-pulse"></div>{/each}
          </div>
        {:else if isOi}
          <table class="w-full text-[11px]">
            <thead>
              <tr class="text-[9px] uppercase text-ink-dim border-b border-line/30">
                <th class="text-left pl-2.5 py-1 font-medium">#</th>
                <th class="text-left py-1 font-medium">Symbol</th>
                <th class="text-right py-1 font-medium">OI</th>
                <th class="text-right pr-2.5 py-1 font-medium">Δ OI</th>
              </tr>
            </thead>
            <tbody>
              {#each rows as m, i (m.token)}
                {@const pair = pairFor(m.symbol)}
                {@const isHover = hoverSymbol === m.symbol}
                {@const isMulti = crossPanelCount(m.symbol) >= 2}
                <tr
                  class="border-t border-line/20 transition-colors cursor-pointer
                    {isHover ? 'bg-accent-info/15 outline outline-1 outline-accent-info/40' : (isMulti ? 'bg-accent-warn/5' : 'hover:bg-bg-700/30')}"
                  onmouseenter={() => (hoverSymbol = m.symbol)}
                  onmouseleave={() => (hoverSymbol = null)}
                >
                  <td class="pl-2.5 py-1 text-ink-dim num">{i + 1}</td>
                  <td class="py-1 font-medium text-ink truncate max-w-[110px]" title={m.symbol}>
                    {m.symbol}
                    {#if pair}
                      <span class="ml-1 inline-block align-middle px-1 py-[1px] rounded text-[8px] font-semibold tracking-wide
                        {pair.tone === 'bull' ? 'bg-accent-bull/20 text-accent-bull'
                          : pair.tone === 'bear' ? 'bg-accent-bear/20 text-accent-bear'
                          : 'bg-accent-warn/20 text-accent-warn'}"
                        title="{pair.tag} — appears in {crossPanelCount(m.symbol)} panels">{pair.tag}</span>
                    {/if}
                  </td>
                  <td class="py-1 num text-right text-ink">{fmtCompact(m.oi)}</td>
                  <td class="pr-2.5 py-1 num text-right {(m.oiChange ?? 0) >= 0 ? tone : (p.tone === 'bear' ? 'text-accent-bull/70' : 'text-accent-bear/70')}">
                    {fmtOiChange(m.oi, m.oiChange)}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <table class="w-full text-[11px]">
            <thead>
              <tr class="text-[9px] uppercase text-ink-dim border-b border-line/30">
                <th class="text-left pl-2.5 py-1 font-medium">#</th>
                <th class="text-left py-1 font-medium">Symbol</th>
                <th class="text-right py-1 font-medium">LTP</th>
                <th class="text-right py-1 font-medium">H / L</th>
                <th class="text-right pr-2.5 py-1 font-medium">%</th>
              </tr>
            </thead>
            <tbody>
              {#each rows as m, i (m.token)}
                {@const pair = pairFor(m.symbol)}
                {@const isHover = hoverSymbol === m.symbol}
                {@const isMulti = crossPanelCount(m.symbol) >= 2}
                <tr
                  class="border-t border-line/20 transition-colors cursor-pointer
                    {isHover ? 'bg-accent-info/15 outline outline-1 outline-accent-info/40' : (isMulti ? 'bg-accent-warn/5' : 'hover:bg-bg-700/30')}"
                  onmouseenter={() => (hoverSymbol = m.symbol)}
                  onmouseleave={() => (hoverSymbol = null)}
                >
                  <td class="pl-2.5 py-1 text-ink-dim num">{i + 1}</td>
                  <td class="py-1 font-medium text-ink truncate max-w-[110px]" title={m.symbol}>
                    {m.symbol}
                    {#if pair}
                      <span class="ml-1 inline-block align-middle px-1 py-[1px] rounded text-[8px] font-semibold tracking-wide
                        {pair.tone === 'bull' ? 'bg-accent-bull/20 text-accent-bull'
                          : pair.tone === 'bear' ? 'bg-accent-bear/20 text-accent-bear'
                          : 'bg-accent-warn/20 text-accent-warn'}"
                        title="{pair.tag} — appears in {crossPanelCount(m.symbol)} panels">{pair.tag}</span>
                    {/if}
                  </td>
                  <td class="py-1 num text-right text-ink">{m.ltp != null ? fmtNum(m.ltp, 1) : '—'}</td>
                  <td class="py-1 num text-right text-ink-muted text-[10px] leading-tight">
                    <div>{m.high != null ? fmtNum(m.high, 1) : '—'}</div>
                    <div class="text-ink-dim">{m.low != null ? fmtNum(m.low, 1) : '—'}</div>
                  </td>
                  <td class="pr-2.5 py-1 num text-right {tone} font-medium">{fmtPct(m.changePct)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </div>
    {/each}
  </div>
</div>
