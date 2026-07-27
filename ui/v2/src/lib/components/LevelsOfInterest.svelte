<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum } from '$lib/format';
  import { floorPivots, openingRange, anchoredVwap, dayRange } from '$lib/indexCalc';
  import type { CandleResp, ChainResp, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let daily = $state<CandleResp | null>(null);
  let intraday = $state<CandleResp | null>(null);
  let chain = $state<ChainResp | null>(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  let tick = $derived($spots[underlying]);
  let spot = $derived(tick?.ltp ?? null);

  async function load() {
    try {
      const [d, i, c] = await Promise.all([
        market.candles(underlying, 'D', true),
        market.candles(underlying, '5', true),
        market.chain(underlying),
      ]);
      daily = d;
      intraday = i;
      chain = c;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 60_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  type Source = 'pivot' | 'prevD' | 'or' | 'vwap' | 'day' | 'mp' | 'atm' | 'ceWall' | 'peWall';
  type Level = { name: string; price: number; source: Source; note?: string };

  let pivots = $derived(daily ? floorPivots(daily.bars) : null);
  let or30 = $derived(intraday ? openingRange(intraday.bars, 30) : null);
  let avwap = $derived(intraday ? anchoredVwap(intraday.bars) : null);
  let dr = $derived(intraday ? dayRange(intraday.bars) : null);

  // Highest CE and PE OI strikes from the chain ("walls")
  let walls = $derived.by(() => {
    if (!chain) return { ce: null as { strike: number; oi: number } | null, pe: null as { strike: number; oi: number } | null };
    let ce: { strike: number; oi: number } | null = null;
    let pe: { strike: number; oi: number } | null = null;
    for (const r of chain.rows) {
      const ceOi = r.CE?.oi ?? 0;
      const peOi = r.PE?.oi ?? 0;
      if (!ce || ceOi > ce.oi) ce = { strike: r.strike, oi: ceOi };
      if (!pe || peOi > pe.oi) pe = { strike: r.strike, oi: peOi };
    }
    return { ce, pe };
  });

  let levels = $derived.by<Level[]>(() => {
    const arr: Level[] = [];

    if (pivots) {
      arr.push({ name: 'R3', price: pivots.r3, source: 'pivot' });
      arr.push({ name: 'R2', price: pivots.r2, source: 'pivot' });
      arr.push({ name: 'R1', price: pivots.r1, source: 'pivot' });
      arr.push({ name: 'PP', price: pivots.pp, source: 'pivot' });
      arr.push({ name: 'S1', price: pivots.s1, source: 'pivot' });
      arr.push({ name: 'S2', price: pivots.s2, source: 'pivot' });
      arr.push({ name: 'S3', price: pivots.s3, source: 'pivot' });
      arr.push({ name: 'PDH', price: pivots.basis.high, source: 'prevD' });
      arr.push({ name: 'PDL', price: pivots.basis.low, source: 'prevD' });
      arr.push({ name: 'PDC', price: pivots.basis.close, source: 'prevD' });
    }
    if (or30) {
      arr.push({ name: 'OR-H', price: or30.high, source: 'or' });
      arr.push({ name: 'OR-L', price: or30.low, source: 'or' });
    }
    if (avwap != null) arr.push({ name: 'AVWAP', price: avwap, source: 'vwap' });
    if (dr) {
      arr.push({ name: 'Day-H', price: dr.high, source: 'day' });
      arr.push({ name: 'Day-L', price: dr.low, source: 'day' });
      arr.push({ name: 'Day-O', price: dr.open, source: 'day' });
    }
    if (chain) {
      arr.push({ name: 'Max Pain', price: chain.analytics.maxPain.strike, source: 'mp' });
      arr.push({ name: 'ATM', price: chain.atm, source: 'atm' });
      if (walls.ce) arr.push({ name: `CE Wall ${walls.ce.strike}`, price: walls.ce.strike, source: 'ceWall', note: 'largest CE OI' });
      if (walls.pe) arr.push({ name: `PE Wall ${walls.pe.strike}`, price: walls.pe.strike, source: 'peWall', note: 'largest PE OI' });
    }

    arr.sort((a, b) => b.price - a.price);
    return arr;
  });

  let nextAbove = $derived.by(() => {
    if (spot == null) return [] as Level[];
    return levels.filter((l) => l.price > spot).slice(-4); // 4 closest above
  });
  let nextBelow = $derived.by(() => {
    if (spot == null) return [] as Level[];
    return levels.filter((l) => l.price < spot).slice(0, 4); // 4 closest below
  });

  function srcColor(s: Source): string {
    switch (s) {
      case 'pivot': return 'text-accent-info';
      case 'prevD': return 'text-ink';
      case 'or':    return 'text-violet-300';
      case 'vwap':  return 'text-accent-warn';
      case 'day':   return 'text-ink-muted';
      case 'mp':    return 'text-accent-bull';
      case 'atm':   return 'text-accent-info';
      case 'ceWall':return 'text-accent-bear';
      case 'peWall':return 'text-accent-bull';
    }
  }
  function srcTag(s: Source): string {
    switch (s) {
      case 'pivot': return 'pivot';
      case 'prevD': return 'prev D';
      case 'or':    return 'OR';
      case 'vwap':  return 'VWAP';
      case 'day':   return 'today';
      case 'mp':    return 'options · MP';
      case 'atm':   return 'options · ATM';
      case 'ceWall':return 'options · CE wall';
      case 'peWall':return 'options · PE wall';
    }
  }
</script>

<div class="card overflow-hidden"
     data-tip="Unified level ladder: every actionable price (technical + options-derived) in one place. Pivots & previous-day H/L/C = classic intraday levels. OR = opening range. AVWAP = anchored VWAP from session start. ATM = nearest option strike. Max Pain = strike with smallest writer payout (price magnet). CE/PE Walls = strikes with the biggest OI (act as caps/floors).">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Levels of Interest</span>
    <span class="text-[10px] text-ink-dim">technical + options · sorted by price</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !levels.length || spot == null}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="grid grid-cols-1 lg:grid-cols-3">
      <!-- Nearest above -->
      <div class="px-3 py-2 border-r border-line/40">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim mb-1.5">Nearest Resistance (above spot)</div>
        <table class="w-full text-[11px]">
          <tbody class="num">
            {#each nextAbove as l}
              <tr class="border-t border-line/30 first:border-0">
                <td class="py-1 pr-2 font-semibold {srcColor(l.source)}">{l.name}</td>
                <td class="py-1 text-right text-ink">{fmtNum(l.price, 2)}</td>
                <td class="py-1 pl-2 text-right text-ink-dim text-[10px]">
                  +{(l.price - spot).toFixed(1)} pts
                </td>
              </tr>
            {/each}
            {#if !nextAbove.length}
              <tr><td colspan="3" class="py-1 text-ink-dim">—</td></tr>
            {/if}
          </tbody>
        </table>
      </div>

      <!-- Spot + summary -->
      <div class="px-3 py-2 border-r border-line/40 flex flex-col justify-center items-center text-center">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Spot</div>
        <div class="num text-2xl font-bold text-accent-info">{fmtNum(spot, 2)}</div>
        {#if pivots}
          <div class="mt-1 text-[10px] {spot >= pivots.pp ? 'text-accent-bull' : 'text-accent-bear'}">
            {spot >= pivots.pp ? '▲ above PP' : '▼ below PP'}
          </div>
        {/if}
        {#if avwap != null}
          <div class="text-[10px] {spot >= avwap ? 'text-accent-bull' : 'text-accent-bear'}">
            {spot >= avwap ? '▲ above AVWAP' : '▼ below AVWAP'}
          </div>
        {/if}
        {#if or30 && spot != null}
          <div class="text-[10px]">
            {#if spot > or30.high}<span class="text-accent-bull">▲ above OR-H · breakout</span>
            {:else if spot < or30.low}<span class="text-accent-bear">▼ below OR-L · breakdown</span>
            {:else}<span class="text-ink-muted">↔ inside OR · chop</span>{/if}
          </div>
        {/if}
        {#if chain}
          {@const mp = chain.analytics.maxPain.strike}
          <div class="text-[10px] mt-1 text-ink-dim">
            MP {mp}
            <span class="num {spot > mp ? 'text-accent-bear' : spot < mp ? 'text-accent-bull' : 'text-ink-muted'}">
              ({spot > mp ? '+' : ''}{(spot - mp).toFixed(0)} pts)
            </span>
          </div>
        {/if}
      </div>

      <!-- Nearest below -->
      <div class="px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim mb-1.5">Nearest Support (below spot)</div>
        <table class="w-full text-[11px]">
          <tbody class="num">
            {#each nextBelow as l}
              <tr class="border-t border-line/30 first:border-0">
                <td class="py-1 pr-2 font-semibold {srcColor(l.source)}">{l.name}</td>
                <td class="py-1 text-right text-ink">{fmtNum(l.price, 2)}</td>
                <td class="py-1 pl-2 text-right text-ink-dim text-[10px]">
                  −{(spot - l.price).toFixed(1)} pts
                </td>
              </tr>
            {/each}
            {#if !nextBelow.length}
              <tr><td colspan="3" class="py-1 text-ink-dim">—</td></tr>
            {/if}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Full ladder, scrollable -->
    <details class="border-t border-line/50">
      <summary class="px-3 py-2 text-[10px] uppercase tracking-wider text-ink-muted cursor-pointer hover:text-ink">
        Full ladder ({levels.length} levels)
      </summary>
      <div class="max-h-72 overflow-y-auto">
        <table class="w-full text-[11px] num">
          <tbody>
            {#each levels as l}
              {@const isHere = Math.abs(l.price - spot) / l.price < 0.0005}
              {@const side = l.price >= spot ? 'above' : 'below'}
              <tr class="border-t border-line/30 first:border-0 {isHere ? 'bg-accent-info/10' : ''}">
                <td class="py-1 pl-3 font-medium {srcColor(l.source)} text-[10px] uppercase">{srcTag(l.source)}</td>
                <td class="py-1 px-2 {srcColor(l.source)} font-semibold">{l.name}</td>
                <td class="py-1 text-right text-ink">{fmtNum(l.price, 2)}</td>
                <td class="py-1 pl-2 pr-3 text-right text-[10px] {side === 'above' ? 'text-accent-bear/80' : 'text-accent-bull/80'}">
                  {side === 'above' ? '+' : '−'}{Math.abs(l.price - spot).toFixed(1)}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </details>

    <div class="px-3 py-1.5 border-t border-line/40 flex items-center gap-3 text-[10px] text-ink-dim flex-wrap">
      <span class="text-accent-info">● pivot/ATM</span>
      <span class="text-ink">● prev D</span>
      <span class="text-violet-300">● OR</span>
      <span class="text-accent-warn">● VWAP</span>
      <span class="text-accent-bull">● MP / PE wall</span>
      <span class="text-accent-bear">● CE wall</span>
    </div>
  {/if}
</div>
