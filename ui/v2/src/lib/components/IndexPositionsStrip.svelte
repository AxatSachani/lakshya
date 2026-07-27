<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import { fmtNum } from '$lib/format';
  import { optionTicks } from '$lib/stores/feed';
  import { positionsApi, type PositionRow, type PortfolioSummary } from '$lib/api/positions';
  import type { Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  const SYM_MAP: Record<string, string> = {
    NIFTY: 'NSE:NIFTY',
    BANKNIFTY: 'NSE:BANKNIFTY',
    SENSEX: 'BSE:SENSEX',
  };
  let mySym = $derived(SYM_MAP[underlying] || '');

  let positions = $state<PositionRow[]>([]);
  let baseSummary = $state<PortfolioSummary | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let loading = $state(true);

  async function load(silent = false) {
    try {
      const r = await positionsApi.get();
      positions = r.positions.filter((p) => p.symbol === mySym);
      baseSummary = r.summary; // global summary for context
      loading = false;
    } catch { loading = false; }
  }
  onMount(() => { load(); pollTimer = setInterval(() => load(true), 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void mySym; load(); });

  // Live tick overlay for this index's positions
  function tokenOf(p: PositionRow): string | null {
    // Match the SSE option_tick key: server broadcasts without a token field
    // so feed.ts falls back to the symbol as the store key.
    const s = (p.enrichment as any)?.leg?.symbol ?? p.leg_symbol;
    return s ? String(s) : null;
  }
  let livePositions = $derived.by<PositionRow[]>(() => {
    const ticks = $optionTicks;
    return positions.map((p) => {
      const tok = tokenOf(p);
      const tick = tok ? ticks[tok] : null;
      if (!tick || tick.ltp == null) return p;
      const ltp = tick.ltp;
      const invested = p.invested;
      const marketValue = ltp * (p.total_qty || 1);
      const pnlRs = invested != null ? marketValue - invested : null;
      const pnlPct = (pnlRs != null && invested && invested > 0) ? (pnlRs / invested) * 100 : null;
      return { ...p, current_ltp: ltp, market_value: marketValue, pnl_rs: pnlRs, pnl_pct: pnlPct };
    });
  });

  let indexTotals = $derived.by(() => {
    if (!livePositions.length) return null;
    const invested = livePositions.reduce((s, p) => s + (p.invested ?? 0), 0);
    const pnlRs    = livePositions.reduce((s, p) => s + (p.pnl_rs ?? 0), 0);
    const pnlPct   = invested > 0 ? (pnlRs / invested) * 100 : null;
    const winners  = livePositions.filter((p) => (p.pnl_rs ?? 0) > 0).length;
    const losers   = livePositions.filter((p) => (p.pnl_rs ?? 0) < 0).length;
    const risk     = livePositions.reduce((s, p) => s + (p.risk_rs ?? 0), 0);
    return { count: livePositions.length, invested, pnlRs, pnlPct, winners, losers, risk };
  });

  function fmtRs(n: number | null | undefined): string {
    if (n == null || !Number.isFinite(n)) return '—';
    return '₹' + fmtNum(n, 0);
  }
  function isCe(p: { trade_type?: string }): boolean { return p.trade_type === 'CE_buy'; }
</script>

{#if loading}
  <div class="card card-pad text-[11px] text-ink-dim">checking positions…</div>
{:else if livePositions.length === 0}
  <!-- Silent no-op: no positions for this index — don't clutter the tab -->
{:else}
  <div class="card overflow-hidden border {(indexTotals?.pnlRs ?? 0) >= 0 ? 'border-accent-bull/40' : 'border-accent-bear/40'}">
    <div class="px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap
                {(indexTotals?.pnlRs ?? 0) >= 0 ? 'bg-accent-bull/[0.05]' : 'bg-accent-bear/[0.05]'}">
      <span class="text-xs uppercase tracking-wider text-ink font-semibold">Your {underlying} positions</span>
      <span class="text-[10px] text-ink-dim">{livePositions.length} open</span>
      {#if indexTotals}
        <span class="text-[10px] text-ink-dim">·</span>
        <span class="text-[11px] num font-bold {indexTotals.pnlRs >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
          {indexTotals.pnlRs >= 0 ? '+' : ''}{fmtRs(indexTotals.pnlRs)}
        </span>
        <span class="text-[10px] num {indexTotals.pnlRs >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
          ({indexTotals.pnlPct != null ? (indexTotals.pnlPct >= 0 ? '+' : '') + indexTotals.pnlPct.toFixed(1) + '%' : '—'})
        </span>
        <span class="text-[10px] text-ink-dim">on {fmtRs(indexTotals.invested)} · {indexTotals.winners}W/{indexTotals.losers}L</span>
      {/if}
      <a href="{base}/positions" class="ml-auto text-[10px] text-accent-info hover:underline">Full positions →</a>
    </div>

    <table class="w-full text-[11px]">
      <thead class="text-[9px] uppercase tracking-wider text-ink-dim">
        <tr>
          <th class="text-left font-normal py-1.5 pl-3">Trade</th>
          <th class="text-right font-normal py-1.5">Entry</th>
          <th class="text-right font-normal py-1.5">LTP</th>
          <th class="text-right font-normal py-1.5">Qty</th>
          <th class="text-right font-normal py-1.5">Invested</th>
          <th class="text-right font-normal py-1.5 pr-3">P&L</th>
        </tr>
      </thead>
      <tbody class="num">
        {#each livePositions as p (p.id)}
          {@const entry = p.premium_at_emit ?? p.enrichment?.premium?.entry}
          <tr class="border-t border-line/40 {(p.pnl_rs ?? 0) >= 0 ? '' : ''}">
            <td class="py-1.5 pl-3">
              <span class="{isCe(p) ? 'text-accent-bull' : 'text-accent-bear'} font-medium">
                {isCe(p) ? 'CE' : 'PE'}
              </span>
              <span class="text-ink"> {p.strike ?? ''}</span>
              {#if p.confidence}
                <span class="text-[9px] uppercase ml-1
                             {p.confidence === 'High' ? 'text-accent-info'
                              : p.confidence === 'Medium' ? 'text-accent-warn'
                              : 'text-ink-dim'}">{p.confidence}</span>
              {/if}
            </td>
            <td class="py-1.5 text-right text-ink-muted">{entry != null ? fmtNum(entry, 1) : '—'}</td>
            <td class="py-1.5 text-right {(p.pnl_rs ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-semibold">
              {p.current_ltp != null ? fmtNum(p.current_ltp, 2) : '—'}
            </td>
            <td class="py-1.5 text-right text-ink-muted text-[10px]">{p.qty_lots}×{p.lot_size}</td>
            <td class="py-1.5 text-right text-ink-muted">{fmtRs(p.invested)}</td>
            <td class="py-1.5 pr-3 text-right {(p.pnl_rs ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-bold">
              {p.pnl_rs != null ? ((p.pnl_rs >= 0 ? '+' : '') + fmtRs(p.pnl_rs)) : '—'}
              <div class="text-[9px] font-normal">
                {p.pnl_pct != null ? ((p.pnl_pct >= 0 ? '+' : '') + p.pnl_pct.toFixed(1) + '%') : ''}
              </div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}
