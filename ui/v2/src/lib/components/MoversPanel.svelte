<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import type { Stock, Underlying } from '$lib/api/types';
  import Skeleton from './Skeleton.svelte';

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

  // Day-range position 0..1 (0 = at low, 1 = at high)
  function rangePos(s: Stock): number | null {
    if (s.ltp == null || s.high == null || s.low == null || s.high === s.low) return null;
    return (s.ltp - s.low) / (s.high - s.low);
  }

  // Build the 4 categories
  let topGainers = $derived.by(() => {
    return [...stocks]
      .filter((s) => s.changePct != null)
      .sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0))
      .slice(0, 5);
  });
  let topLosers = $derived.by(() => {
    return [...stocks]
      .filter((s) => s.changePct != null)
      .sort((a, b) => (a.changePct ?? 0) - (b.changePct ?? 0))
      .slice(0, 5);
  });
  let atDayHigh = $derived.by(() => {
    return [...stocks]
      .map((s) => ({ s, pos: rangePos(s) }))
      .filter((x) => x.pos != null && x.pos >= 0.85)
      .sort((a, b) => (b.pos ?? 0) - (a.pos ?? 0))
      .slice(0, 5)
      .map((x) => ({ ...x.s, _pos: x.pos! }));
  });
  let atDayLow = $derived.by(() => {
    return [...stocks]
      .map((s) => ({ s, pos: rangePos(s) }))
      .filter((x) => x.pos != null && x.pos <= 0.15)
      .sort((a, b) => (a.pos ?? 1) - (b.pos ?? 1))
      .slice(0, 5)
      .map((x) => ({ ...x.s, _pos: x.pos! }));
  });
</script>

<div class="card overflow-hidden"
     data-tip="Constituent outliers — biggest gainers/losers (raw momentum), stocks closing in on their day-high (continuation buyers in control) or day-low (sellers winning). 'Position' bar shows where price sits in today's range (0% = day low, 100% = day high).">
  <div class="px-3 py-2 border-b border-line">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Movers</span>
    <span class="text-[10px] text-ink-dim ml-2">today's outliers</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !stocks.length}
    <div class="p-3"><Skeleton lines={8} h="16px" /></div>
  {:else}
    {#snippet col(title: string, hint: string, tone: 'bull' | 'bear' | 'neutral', rows: Stock[], showPos: boolean)}
      {@const titleCls = tone === 'bull' ? 'text-accent-bull' : tone === 'bear' ? 'text-accent-bear' : 'text-ink-muted'}
      <div class="px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider {titleCls} font-semibold mb-0.5">{title}</div>
        <div class="text-[9px] text-ink-dim mb-1.5">{hint}</div>
        {#if !rows.length}
          <div class="text-[10px] text-ink-dim">—</div>
        {:else}
          <div class="space-y-1.5">
            {#each rows as s (s.symbol)}
              {@const pos = rangePos(s)}
              <div>
                <div class="flex items-baseline gap-1 text-[11px]">
                  <span class="font-semibold text-ink truncate flex-1">{s.symbol}</span>
                  <span class="num font-medium shrink-0 {(s.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                    {fmtPct(s.changePct, 2)}
                  </span>
                </div>
                <div class="flex items-center gap-2 text-[9px] text-ink-dim num">
                  <span>wt {(s.weight_pct ?? 0).toFixed(2)}%</span>
                  <span>LTP {fmtNum(s.ltp, 1)}</span>
                  {#if showPos && pos != null}
                    <div class="ml-auto flex items-center gap-1">
                      <div class="h-1 w-10 bg-bg-700/40 rounded-sm relative">
                        <div class="absolute top-0 bottom-0 {tone === 'bull' ? 'bg-accent-bull' : 'bg-accent-bear'}"
                             style="left: 0; width: {(pos * 100).toFixed(0)}%"></div>
                      </div>
                      <span class="shrink-0">{(pos * 100).toFixed(0)}%</span>
                    </div>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    {/snippet}

    <div class="grid grid-cols-2 lg:grid-cols-4 divide-x divide-line/40">
      {@render col('Top Gainers', 'strongest momentum up', 'bull', topGainers, false)}
      {@render col('Top Losers', 'strongest momentum down', 'bear', topLosers, false)}
      {@render col('At Day-High', 'pinned in top 15% of day range', 'bull', atDayHigh, true)}
      {@render col('At Day-Low', 'pinned in bottom 15% of day range', 'bear', atDayLow, true)}
    </div>
  {/if}
</div>
