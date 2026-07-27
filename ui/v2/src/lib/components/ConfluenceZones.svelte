<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum } from '$lib/format';
  import {
    floorPivots, openingRange, anchoredVwap, dayRange,
    camarillaPivots, weeklyPivots, monthlyPivots, vwapBands
  } from '$lib/indexCalc';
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
      daily = d; intraday = i; chain = c;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 60_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  type Src =
    | 'pivot' | 'prevD' | 'or' | 'vwap' | 'vwapBand'
    | 'cam' | 'week' | 'month' | 'mp' | 'atm' | 'ceWall' | 'peWall' | 'day';
  type Level = { name: string; price: number; src: Src };

  let all = $derived.by<Level[]>(() => {
    const arr: Level[] = [];
    if (daily) {
      const p = floorPivots(daily.bars);
      if (p) {
        arr.push({ name: 'R3', price: p.r3, src: 'pivot' });
        arr.push({ name: 'R2', price: p.r2, src: 'pivot' });
        arr.push({ name: 'R1', price: p.r1, src: 'pivot' });
        arr.push({ name: 'PP', price: p.pp, src: 'pivot' });
        arr.push({ name: 'S1', price: p.s1, src: 'pivot' });
        arr.push({ name: 'S2', price: p.s2, src: 'pivot' });
        arr.push({ name: 'S3', price: p.s3, src: 'pivot' });
        arr.push({ name: 'PDH', price: p.basis.high, src: 'prevD' });
        arr.push({ name: 'PDL', price: p.basis.low, src: 'prevD' });
        arr.push({ name: 'PDC', price: p.basis.close, src: 'prevD' });
      }
      const cam = camarillaPivots(daily.bars);
      if (cam) {
        arr.push({ name: 'C-H4', price: cam.h4, src: 'cam' });
        arr.push({ name: 'C-H3', price: cam.h3, src: 'cam' });
        arr.push({ name: 'C-L3', price: cam.l3, src: 'cam' });
        arr.push({ name: 'C-L4', price: cam.l4, src: 'cam' });
      }
      const wk = weeklyPivots(daily.bars);
      if (wk) {
        arr.push({ name: 'W-R1', price: wk.r1, src: 'week' });
        arr.push({ name: 'W-PP', price: wk.pp, src: 'week' });
        arr.push({ name: 'W-S1', price: wk.s1, src: 'week' });
      }
      const mo = monthlyPivots(daily.bars);
      if (mo) {
        arr.push({ name: 'M-R1', price: mo.r1, src: 'month' });
        arr.push({ name: 'M-PP', price: mo.pp, src: 'month' });
        arr.push({ name: 'M-S1', price: mo.s1, src: 'month' });
      }
    }
    if (intraday) {
      const or = openingRange(intraday.bars, 30);
      if (or) {
        arr.push({ name: 'OR-H', price: or.high, src: 'or' });
        arr.push({ name: 'OR-L', price: or.low,  src: 'or' });
      }
      const av = anchoredVwap(intraday.bars);
      if (av != null) arr.push({ name: 'AVWAP', price: av, src: 'vwap' });
      const vb = vwapBands(intraday.bars);
      if (vb) {
        arr.push({ name: 'V+2σ', price: vb.upper2, src: 'vwapBand' });
        arr.push({ name: 'V+1σ', price: vb.upper1, src: 'vwapBand' });
        arr.push({ name: 'V−1σ', price: vb.lower1, src: 'vwapBand' });
        arr.push({ name: 'V−2σ', price: vb.lower2, src: 'vwapBand' });
      }
      const dr = dayRange(intraday.bars);
      if (dr) {
        arr.push({ name: 'Day-H', price: dr.high, src: 'day' });
        arr.push({ name: 'Day-L', price: dr.low,  src: 'day' });
      }
    }
    if (chain) {
      arr.push({ name: 'MP',   price: chain.analytics.maxPain.strike, src: 'mp' });
      arr.push({ name: 'ATM',  price: chain.atm,                       src: 'atm' });
      // CE/PE walls
      let ceWall: { strike: number; oi: number } | null = null;
      let peWall: { strike: number; oi: number } | null = null;
      for (const r of chain.rows) {
        const co = r.CE?.oi ?? 0;
        const po = r.PE?.oi ?? 0;
        if (!ceWall || co > ceWall.oi) ceWall = { strike: r.strike, oi: co };
        if (!peWall || po > peWall.oi) peWall = { strike: r.strike, oi: po };
      }
      if (ceWall) arr.push({ name: `CE${ceWall.strike}`, price: ceWall.strike, src: 'ceWall' });
      if (peWall) arr.push({ name: `PE${peWall.strike}`, price: peWall.strike, src: 'peWall' });
    }
    return arr;
  });

  // Cluster levels within ±0.05% of each other into confluence zones.
  type Zone = { center: number; sources: Level[]; min: number; max: number };
  let zones = $derived.by<Zone[]>(() => {
    if (!all.length || spot == null) return [];
    const sorted = [...all].sort((a, b) => a.price - b.price);
    const tolPct = 0.0005; // 5 basis points
    const zs: Zone[] = [];
    for (const l of sorted) {
      const last = zs[zs.length - 1];
      if (last && Math.abs(l.price - last.center) / last.center <= tolPct) {
        last.sources.push(l);
        // Update center as running mean
        const total = last.sources.reduce((s, x) => s + x.price, 0);
        last.center = total / last.sources.length;
        last.min = Math.min(last.min, l.price);
        last.max = Math.max(last.max, l.price);
      } else {
        zs.push({ center: l.price, sources: [l], min: l.price, max: l.price });
      }
    }
    // Sort strongest first (most sources), then closest to spot
    zs.sort((a, b) => {
      if (b.sources.length !== a.sources.length) return b.sources.length - a.sources.length;
      return Math.abs(a.center - spot!) - Math.abs(b.center - spot!);
    });
    return zs;
  });

  // Top confluence zones (2+ sources) split by side vs spot
  let hotZones = $derived(zones.filter((z) => z.sources.length >= 2).slice(0, 12));
  let strongZones = $derived(zones.filter((z) => z.sources.length >= 3));

  function srcTag(s: Src): string {
    switch (s) {
      case 'pivot':    return 'F-Piv';
      case 'prevD':    return 'PrevD';
      case 'or':       return 'OR';
      case 'vwap':     return 'AVWAP';
      case 'vwapBand': return 'VBand';
      case 'cam':      return 'Cam';
      case 'week':     return 'Wkly';
      case 'month':    return 'Mnth';
      case 'mp':       return 'MP';
      case 'atm':      return 'ATM';
      case 'ceWall':   return 'CE-W';
      case 'peWall':   return 'PE-W';
      case 'day':      return 'Day';
    }
  }
  function srcColor(s: Src): string {
    switch (s) {
      case 'pivot':    return 'text-accent-info';
      case 'prevD':    return 'text-ink';
      case 'or':       return 'text-violet-300';
      case 'vwap':
      case 'vwapBand': return 'text-accent-warn';
      case 'cam':      return 'text-cyan-300';
      case 'week':     return 'text-fuchsia-300';
      case 'month':    return 'text-rose-300';
      case 'mp':
      case 'peWall':   return 'text-accent-bull';
      case 'ceWall':   return 'text-accent-bear';
      case 'atm':      return 'text-accent-info';
      case 'day':      return 'text-ink-muted';
    }
  }
  function zoneStrengthCls(n: number): string {
    if (n >= 4) return 'bg-accent-info/10 border-accent-info/40';
    if (n >= 3) return 'bg-accent-warn/10 border-accent-warn/30';
    return 'bg-bg-700/30 border-line';
  }
  function zoneLabel(n: number): string {
    if (n >= 4) return 'CRITICAL';
    if (n >= 3) return 'STRONG';
    if (n >= 2) return 'moderate';
    return 'single';
  }
</script>

<div class="card overflow-hidden"
     data-tip="Groups every actionable price level from every system (floor pivots, prev-day H/L/C, opening range, VWAP+bands, Camarilla pivots, weekly/monthly pivots, ATM, Max Pain, top OI walls, day H/L) into proximity clusters within ±5 basis points. Zones with 3+ overlapping sources = CRITICAL S/R (the market's memory converges). Zones with 2 = moderate confluence.">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Confluence Zones</span>
    <span class="text-[10px] text-ink-dim">multi-source clusters within ±5 bps</span>
    {#if strongZones.length}
      <span class="ml-auto text-[10px] text-accent-info">{strongZones.length} strong zone{strongZones.length > 1 ? 's' : ''}</span>
    {/if}
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !hotZones.length || spot == null}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="p-3 space-y-2">
      {#each hotZones as z (z.center)}
        {@const side = z.center >= spot ? 'above' : 'below'}
        {@const dist = z.center - spot}
        <div class="rounded-md border {zoneStrengthCls(z.sources.length)} p-2.5">
          <div class="flex items-baseline gap-2 flex-wrap">
            <span class="num text-lg font-bold {side === 'above' ? 'text-accent-bear' : 'text-accent-bull'}">
              {fmtNum(z.center, 2)}
            </span>
            {#if z.max - z.min > 0.5}
              <span class="text-[10px] num text-ink-dim">band {fmtNum(z.min, 1)}–{fmtNum(z.max, 1)}</span>
            {/if}
            <span class="text-[10px] uppercase font-semibold ml-1
                         {z.sources.length >= 4 ? 'text-accent-info'
                          : z.sources.length >= 3 ? 'text-accent-warn'
                          : 'text-ink-muted'}">
              {zoneLabel(z.sources.length)} · {z.sources.length}×
            </span>
            <span class="text-[10px] num ml-auto {side === 'above' ? 'text-accent-bear' : 'text-accent-bull'}">
              {side === 'above' ? '+' : '−'}{Math.abs(dist).toFixed(1)} pts ({(Math.abs(dist) / spot * 100).toFixed(2)}%)
            </span>
          </div>
          <div class="mt-1.5 flex flex-wrap gap-1">
            {#each z.sources as s}
              <span class="text-[10px] px-1.5 py-0.5 rounded {srcColor(s.src)} bg-bg-900/40 border border-line/40 whitespace-nowrap">
                <span class="opacity-70">{srcTag(s.src)}</span> <span class="font-semibold">{s.name}</span>
              </span>
            {/each}
          </div>
        </div>
      {/each}
    </div>
    <div class="px-3 py-1.5 border-t border-line/40 text-[10px] text-ink-dim">
      Trading zones ranked by number of overlapping sources. Strong zones tend to hold on first test — plan reversals there. Multiple critical zones ahead = strong resistance/support wall.
    </div>
  {/if}
</div>
