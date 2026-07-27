<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import type { Stock, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let stocks: Stock[] = $state([]);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    try {
      const r = await market.stocks(underlying);
      stocks = r.stocks;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  type LeaderRow = { symbol: string; ltp: number | null; changePct: number | null; weight: number; volume: number; turnover: number };

  let leaders = $derived.by<LeaderRow[]>(() => {
    const rows = stocks
      .filter((s) => s.ltp != null && s.volume != null && s.volume > 0)
      .map((s) => ({
        symbol: s.symbol,
        ltp: s.ltp,
        changePct: s.changePct,
        weight: s.weight_pct ?? 0,
        volume: s.volume ?? 0,
        turnover: (s.ltp ?? 0) * (s.volume ?? 0)
      }));
    rows.sort((a, b) => b.turnover - a.turnover);
    return rows.slice(0, 10);
  });

  let totalTurnover = $derived.by(() => {
    return stocks.reduce((a, s) => a + (s.ltp ?? 0) * (s.volume ?? 0), 0);
  });

  function compactTurnover(n: number): string {
    if (!Number.isFinite(n)) return '—';
    if (n >= 1e11) return (n / 1e11).toFixed(2) + 'K Cr';
    if (n >= 1e9)  return (n / 1e9).toFixed(2)  + ' K Cr';
    if (n >= 1e7)  return (n / 1e7).toFixed(2)  + ' Cr';
    if (n >= 1e5)  return (n / 1e5).toFixed(2)  + ' L';
    return String(Math.round(n));
  }
</script>

<div class="card overflow-hidden"
     data-tip="Ranks constituents by TURNOVER = last-traded price × today's volume. Turnover measures where actual rupees are flowing today — the true 'action'. High turnover + strong %chg = institutional conviction. High turnover + flat %chg = distribution / accumulation quietly.">
  <div class="px-3 py-2 border-b border-line">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Turnover Leaders</span>
    <span class="text-[10px] text-ink-dim ml-2">where the flow is</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !leaders.length}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <table class="w-full text-[11px]">
      <thead class="text-[9px] uppercase tracking-wider text-ink-dim">
        <tr>
          <th class="text-left font-normal py-1.5 pl-3">#</th>
          <th class="text-left font-normal py-1.5">Symbol</th>
          <th class="text-right font-normal py-1.5">LTP</th>
          <th class="text-right font-normal py-1.5">%chg</th>
          <th class="text-right font-normal py-1.5 pr-3">Turnover</th>
        </tr>
      </thead>
      <tbody class="num">
        {#each leaders as l, i (l.symbol)}
          {@const share = totalTurnover > 0 ? (l.turnover / totalTurnover) * 100 : 0}
          <tr class="border-t border-line/30">
            <td class="py-1 pl-3 text-[9px] text-ink-dim">{i + 1}</td>
            <td class="py-1 text-ink truncate max-w-[140px] font-medium">{l.symbol}</td>
            <td class="py-1 text-right text-ink-muted">{fmtNum(l.ltp, 1)}</td>
            <td class="py-1 text-right {(l.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-medium">
              {fmtPct(l.changePct, 2)}
            </td>
            <td class="py-1 text-right pr-3">
              <div class="text-ink">{compactTurnover(l.turnover)}</div>
              <div class="text-[9px] text-ink-dim">{share.toFixed(1)}% of index</div>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
    <div class="px-3 py-1.5 border-t border-line/40 text-[10px] text-ink-dim">
      Total index turnover today: <span class="num text-ink-muted">{compactTurnover(totalTurnover)}</span>
    </div>
  {/if}
</div>
