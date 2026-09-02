<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import { squarify, type Tile } from '$lib/treemap';
  import type { Stock } from '$lib/api/types';
  import Skeleton from './Skeleton.svelte';

  let { underlying }: { underlying: string } = $props();

  let stocks: Stock[] = $state([]);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let host: HTMLDivElement | undefined = $state(undefined);
  let width = $state(960);
  let height = $state(560);
  let hover: Stock | null = $state(null);

  // size-by: 'weight' (default index-style) | 'contribution' (impact-weighted) | 'equal'
  let sizeBy: 'weight' | 'contribution' | 'equal' = $state('weight');
  // group-by: 'none' | 'sector' (one heatmap per sector group)
  let groupBy: 'none' | 'sector' = $state('sector');

  async function load() {
    try {
      const r = await market.stocks(underlying);
      stocks = r.stocks;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => {
    load();
    pollTimer = setInterval(load, 30_000);
    const ro = new ResizeObserver(() => {
      if (!host) return;
      width = Math.max(320, host.clientWidth);
    });
    if (host) ro.observe(host);
    return () => ro.disconnect();
  });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  function weightOf(s: Stock): number {
    if (sizeBy === 'equal') return 1;
    if (sizeBy === 'contribution') {
      const c = Math.abs((s.weight_pct ?? 0) * (s.changePct ?? 0));
      return c > 0 ? c : 0.001; // keep tiny presence for zero movers
    }
    return s.weight_pct ?? 0;
  }

  // Color scale based on change%
  function bgFor(pct: number | null): string {
    if (pct == null) return 'rgba(94,104,119,0.18)';
    const cap = Math.min(3, Math.abs(pct)) / 3;
    const alpha = 0.18 + cap * 0.62;
    return pct >= 0
      ? `rgba(38,215,130,${alpha.toFixed(2)})`
      : `rgba(255,85,119,${alpha.toFixed(2)})`;
  }
  function borderFor(pct: number | null): string {
    if (pct == null) return 'rgba(255,255,255,0.06)';
    return pct >= 0 ? 'rgba(38,215,130,0.6)' : 'rgba(255,85,119,0.6)';
  }
  function textColor(pct: number | null): string {
    if (pct == null) return '#8b96a8';
    return Math.abs(pct) >= 1.5 ? '#ffffff' : (pct >= 0 ? '#9fffcc' : '#ffc4cf');
  }

  // Group stocks by sector → returns array of { sector, list, totalWeight, weightedChange }
  let grouped = $derived.by(() => {
    const map = new Map<string, Stock[]>();
    for (const s of stocks) {
      const k = (s.sector || s.industry || 'Other').trim() || 'Other';
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(s);
    }
    const arr = Array.from(map.entries()).map(([sector, list]) => {
      const totalW = list.reduce((a, b) => a + (b.weight_pct ?? 0), 0);
      const weightedChg = totalW > 0
        ? list.reduce((a, b) => a + (b.weight_pct ?? 0) * (b.changePct ?? 0), 0) / totalW
        : 0;
      return { sector, list, totalWeight: totalW, weightedChange: weightedChg };
    });
    arr.sort((a, b) => b.totalWeight - a.totalWeight);
    return arr;
  });

  // Lay out tiles whenever inputs change
  let tiles: Tile<Stock & { sectorLabel?: string }>[] = $derived.by(() => {
    if (!stocks.length || width <= 0 || height <= 0) return [];
    const bounds = { x: 0, y: 0, w: width, h: height };

    if (groupBy === 'none') {
      return squarify(stocks, weightOf, bounds, 0);
    }

    // Sector mode: outer squarify by sector weight, inner squarify within each box
    const sectorAreas = squarify(
      grouped,
      (g) => sizeBy === 'equal' ? 1 : g.totalWeight,
      bounds,
      0
    );
    const result: Tile<Stock & { sectorLabel?: string }>[] = [];
    const HEADER_H = 18;
    for (const sa of sectorAreas) {
      const inner: typeof bounds = {
        x: sa.x + 2,
        y: sa.y + HEADER_H,
        w: Math.max(0, sa.w - 4),
        h: Math.max(0, sa.h - HEADER_H - 2)
      };
      const stockTiles = squarify(sa.list, weightOf, inner, 0);
      for (const t of stockTiles) result.push({ ...t, sectorLabel: sa.sector });
    }
    return result;
  });

  let sectorTiles = $derived.by(() => {
    if (groupBy !== 'sector') return [];
    if (!stocks.length || width <= 0 || height <= 0) return [];
    return squarify(grouped, (g) => sizeBy === 'equal' ? 1 : g.totalWeight, { x: 0, y: 0, w: width, h: height }, 0);
  });

  // Tile font sizing — bigger tiles get bigger text.
  function tilePx(t: Tile<Stock>, full: number, half: number, min = 9): number {
    const m = Math.min(t.w, t.h);
    if (m >= 100) return full;
    if (m >= 50) return half;
    return min;
  }

  // Aggregate mood
  let mood = $derived.by(() => {
    if (!stocks.length) return null;
    const up = stocks.filter((s) => (s.changePct ?? 0) > 0.1).length;
    const down = stocks.filter((s) => (s.changePct ?? 0) < -0.1).length;
    const flat = stocks.length - up - down;
    const weighted = stocks.reduce((a, s) => a + (s.weight_pct ?? 0) * (s.changePct ?? 0), 0) / 100;
    return { up, down, flat, weighted, total: stocks.length };
  });
</script>

<div class="card overflow-hidden">
  <div class="px-3 py-2 border-b border-line flex items-center gap-3 flex-wrap">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Constituents Heatmap</span>
    {#if mood}
      <span class="text-[10px] num text-accent-bull">{mood.up}↑</span>
      <span class="text-[10px] num text-accent-bear">{mood.down}↓</span>
      <span class="text-[10px] num text-ink-dim">{mood.flat}=</span>
      <span class="text-ink-dim">·</span>
      <span class="text-[10px] num {mood.weighted >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
        impact {mood.weighted >= 0 ? '+' : ''}{mood.weighted.toFixed(2)}%
      </span>
    {/if}
    <div class="ml-auto flex items-center gap-2 text-[10px]">
      <span class="text-ink-dim">size:</span>
      <button class="px-1.5 py-0.5 rounded {sizeBy === 'weight' ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink'}"
              onclick={() => sizeBy = 'weight'}>weight</button>
      <button class="px-1.5 py-0.5 rounded {sizeBy === 'contribution' ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink'}"
              onclick={() => sizeBy = 'contribution'}>impact</button>
      <button class="px-1.5 py-0.5 rounded {sizeBy === 'equal' ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink'}"
              onclick={() => sizeBy = 'equal'}>equal</button>
      <span class="text-ink-dim ml-1">·</span>
      <span class="text-ink-dim">group:</span>
      <button class="px-1.5 py-0.5 rounded {groupBy === 'sector' ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink'}"
              onclick={() => groupBy = 'sector'}>sector</button>
      <button class="px-1.5 py-0.5 rounded {groupBy === 'none' ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink'}"
              onclick={() => groupBy = 'none'}>flat</button>
    </div>
  </div>

  {#if err}
    <div class="p-4 text-[11px] text-accent-bear">{err}</div>
  {:else if !stocks.length}
    <div class="p-4"><Skeleton variant="card" h="400px" /></div>
  {:else}
    <div bind:this={host} class="relative" style="height:{height}px;">
      <!-- Sector headers (drawn behind tiles) -->
      {#if groupBy === 'sector'}
        {#each sectorTiles as st}
          <div
            class="absolute pointer-events-none border border-line/30"
            style="left:{st.x}px;top:{st.y}px;width:{st.w}px;height:{st.h}px;"
          >
            <div class="text-[10px] uppercase font-semibold tracking-wider text-ink-muted px-1.5 py-0.5 truncate"
                 style="line-height:16px;">
              {st.sector}
              <span class="text-[9px] num text-ink-dim ml-1">{st.totalWeight.toFixed(1)}%</span>
              <span class="text-[9px] num ml-1 {st.weightedChange >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                {st.weightedChange >= 0 ? '+' : ''}{st.weightedChange.toFixed(2)}%
              </span>
            </div>
          </div>
        {/each}
      {/if}

      <!-- Tiles -->
      {#each tiles as t (t.symbol)}
        {@const fSym = tilePx(t, 13, 11, 9)}
        {@const fPct = tilePx(t, 11, 10, 8)}
        <button
          class="absolute text-left transition-colors hover:brightness-125 hover:z-10"
          style="left:{t.x}px;top:{t.y}px;width:{t.w}px;height:{t.h}px;
                 background:{bgFor(t.changePct)};
                 border:1px solid {borderFor(t.changePct)};
                 color:{textColor(t.changePct)};
                 padding:2px 4px; overflow:hidden;"
          onmouseenter={() => hover = t}
          onmouseleave={() => { if (hover && hover.symbol === t.symbol) hover = null; }}
          aria-label={`${t.symbol} ${fmtPct(t.changePct)}`}
        >
          {#if t.w >= 32 && t.h >= 20}
            <div class="font-semibold leading-tight truncate" style="font-size:{fSym}px;">{t.symbol}</div>
          {/if}
          {#if t.w >= 40 && t.h >= 32}
            <div class="num leading-tight" style="font-size:{fPct}px;">{fmtPct(t.changePct, 2)}</div>
          {/if}
          {#if t.w >= 70 && t.h >= 50}
            <div class="num text-[9px] opacity-70 leading-tight mt-0.5">₹{fmtNum(t.ltp, 1)}</div>
          {/if}
          {#if t.w >= 90 && t.h >= 70}
            <div class="text-[9px] opacity-60 leading-tight">wt {t.weight_pct?.toFixed(2)}%</div>
          {/if}
        </button>
      {/each}

      <!-- Hover detail card -->
      {#if hover}
        <div class="absolute z-20 pointer-events-none rounded-md border border-line bg-bg-900/95 px-3 py-2 text-[11px] shadow-lg"
             style="right:8px; top:8px; min-width:180px;">
          <div class="flex items-center justify-between mb-1">
            <span class="font-semibold text-ink">{hover.symbol}</span>
            <span class="num {(hover.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
              {fmtPct(hover.changePct, 2)}
            </span>
          </div>
          <div class="text-ink-muted text-[10px] truncate">{hover.company_name || ''}</div>
          {#if hover.sector || hover.industry}
            <div class="text-ink-dim text-[10px]">{hover.sector || hover.industry}</div>
          {/if}
          <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 mt-1.5">
            <span class="text-ink-dim">LTP</span><span class="num text-right">{fmtNum(hover.ltp, 2)}</span>
            <span class="text-ink-dim">Day H</span><span class="num text-right">{fmtNum(hover.high, 2)}</span>
            <span class="text-ink-dim">Day L</span><span class="num text-right">{fmtNum(hover.low, 2)}</span>
            <span class="text-ink-dim">Weight</span><span class="num text-right">{hover.weight_pct?.toFixed(2)}%</span>
            <span class="text-ink-dim">Impact</span>
            <span class="num text-right {((hover.weight_pct ?? 0) * (hover.changePct ?? 0)) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
              {(((hover.weight_pct ?? 0) * (hover.changePct ?? 0)) / 100).toFixed(3)}%
            </span>
          </div>
        </div>
      {/if}
    </div>

    <!-- Legend -->
    <div class="px-3 py-1.5 border-t border-line flex items-center gap-3 text-[10px] text-ink-dim">
      <span>Color: change% (deeper = bigger move)</span>
      <span class="ml-auto flex items-center gap-1">
        <span class="inline-block w-3 h-3 rounded-sm" style="background:rgba(255,85,119,0.78)"></span>
        <span>-3%</span>
        <span class="inline-block w-3 h-3 rounded-sm" style="background:rgba(255,85,119,0.30)"></span>
        <span>0</span>
        <span class="inline-block w-3 h-3 rounded-sm" style="background:rgba(38,215,130,0.30)"></span>
        <span>0</span>
        <span class="inline-block w-3 h-3 rounded-sm" style="background:rgba(38,215,130,0.78)"></span>
        <span>+3%</span>
      </span>
    </div>
  {/if}
</div>
