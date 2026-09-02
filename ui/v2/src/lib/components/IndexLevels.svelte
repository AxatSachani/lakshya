<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum } from '$lib/format';
  import { floorPivots, atr, openingRange, anchoredVwap, dayRange } from '$lib/indexCalc';
  import type { CandleResp, Underlying } from '$lib/api/types';
  import ConfluenceZones from './ConfluenceZones.svelte';
  import PivotSystemsCard from './PivotSystemsCard.svelte';
  import VwapBandsCard from './VwapBandsCard.svelte';
  import Skeleton from './Skeleton.svelte';

  let { underlying }: { underlying: Underlying } = $props();

  let daily = $state<CandleResp | null>(null);
  let intraday = $state<CandleResp | null>(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    try {
      const [d, i] = await Promise.all([
        market.candles(underlying, 'D'),
        market.candles(underlying, '5')
      ]);
      daily = d;
      intraday = i;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 60_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  let tick = $derived($spots[underlying]);
  let ltp = $derived(tick?.ltp ?? null);

  let pivots = $derived(daily ? floorPivots(daily.bars) : null);
  let atr14 = $derived(daily ? atr(daily.bars, 14) : null);
  let or = $derived(intraday ? openingRange(intraday.bars, 30) : null);
  let avwap = $derived(intraday ? anchoredVwap(intraday.bars) : null);
  let dr = $derived(intraday ? dayRange(intraday.bars) : null);

  // Sorted ladder of all levels for "next-up / next-down"
  type LevelRow = { name: string; price: number; kind: 'pivot' | 'range' | 'vwap' | 'prev' | 'or' };
  let ladder = $derived.by(() => {
    const arr: LevelRow[] = [];
    if (pivots) {
      arr.push({ name: 'R3', price: pivots.r3, kind: 'pivot' });
      arr.push({ name: 'R2', price: pivots.r2, kind: 'pivot' });
      arr.push({ name: 'R1', price: pivots.r1, kind: 'pivot' });
      arr.push({ name: 'Pivot', price: pivots.pp, kind: 'pivot' });
      arr.push({ name: 'S1', price: pivots.s1, kind: 'pivot' });
      arr.push({ name: 'S2', price: pivots.s2, kind: 'pivot' });
      arr.push({ name: 'S3', price: pivots.s3, kind: 'pivot' });
      arr.push({ name: 'Prev High', price: pivots.basis.high, kind: 'prev' });
      arr.push({ name: 'Prev Low', price: pivots.basis.low, kind: 'prev' });
      arr.push({ name: 'Prev Close', price: pivots.basis.close, kind: 'prev' });
    }
    if (or) {
      arr.push({ name: 'OR High', price: or.high, kind: 'or' });
      arr.push({ name: 'OR Low', price: or.low, kind: 'or' });
    }
    if (avwap != null) arr.push({ name: 'AVWAP', price: avwap, kind: 'vwap' });
    if (dr) {
      arr.push({ name: 'Day Open', price: dr.open, kind: 'range' });
      arr.push({ name: 'Day High', price: dr.high, kind: 'range' });
      arr.push({ name: 'Day Low', price: dr.low, kind: 'range' });
    }
    arr.sort((a, b) => b.price - a.price);
    return arr;
  });

  let nextUp = $derived.by(() => {
    if (ltp == null) return null;
    return [...ladder].filter((l) => l.price > ltp).slice(-3); // 3 closest above
  });
  let nextDown = $derived.by(() => {
    if (ltp == null) return null;
    return [...ladder].filter((l) => l.price < ltp).slice(0, 3); // 3 closest below
  });

  function kindClass(k: LevelRow['kind']): string {
    if (k === 'pivot') return 'text-accent-info';
    if (k === 'vwap') return 'text-accent-warn';
    if (k === 'or') return 'text-violet-300';
    if (k === 'prev') return 'text-ink';
    return 'text-ink-muted';
  }

  let rangePct = $derived.by(() => {
    if (!dr || !ltp) return null;
    if (dr.high === dr.low) return null;
    return ((ltp - dr.low) / (dr.high - dr.low)) * 100;
  });

  // Expected day range from ATR
  let expected = $derived.by(() => {
    if (!atr14 || !pivots || !dr) return null;
    const usedRange = dr.high - dr.low;
    const usedPct = (usedRange / atr14) * 100;
    return { atr: atr14, usedRange, usedPct };
  });
</script>

<div class="space-y-3">
  {#if err}
    <div class="card card-pad text-[11px] text-accent-bear">{err}</div>
  {/if}

  <!-- Headline strip -->
  <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">Spot</div>
      <div class="num text-xl text-ink">{ltp ? fmtNum(ltp, 2) : '—'}</div>
      {#if rangePct != null}
        <div class="text-[10px] text-ink-muted">{rangePct.toFixed(0)}% of day-range</div>
      {/if}
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">Anchored VWAP</div>
      <div class="num text-xl {ltp && avwap != null ? (ltp >= avwap ? 'text-accent-bull' : 'text-accent-bear') : 'text-ink'}">
        {avwap != null ? fmtNum(avwap, 2) : '—'}
      </div>
      {#if ltp && avwap != null}
        <div class="text-[10px] text-ink-muted num">{(ltp - avwap >= 0 ? '+' : '') + (ltp - avwap).toFixed(1)} vs spot</div>
      {/if}
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">Day Range</div>
      <div class="num text-base text-ink">{dr ? `${fmtNum(dr.low, 1)} – ${fmtNum(dr.high, 1)}` : '—'}</div>
      {#if dr}
        <div class="text-[10px] text-ink-muted num">{(dr.high - dr.low).toFixed(1)} pts</div>
      {/if}
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">ATR(14) Daily</div>
      <div class="num text-xl text-ink">{atr14 != null ? fmtNum(atr14, 1) : '—'}</div>
      {#if expected}
        <div class="text-[10px] {expected.usedPct > 90 ? 'text-accent-warn' : 'text-ink-muted'}">
          {expected.usedPct.toFixed(0)}% used today
        </div>
      {/if}
    </div>
  </div>

  <!-- Confluence Zones — top billing, synthesizes everything -->
  <ConfluenceZones {underlying} />

  <!-- Pivot Systems (Camarilla · Weekly · Monthly) + VWAP Bands -->
  <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
    <div class="lg:col-span-2">
      <PivotSystemsCard {underlying} />
    </div>
    <VwapBandsCard {underlying} />
  </div>

  <!-- Next-up / Next-down -->
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
    <div class="card overflow-hidden">
      <div class="px-3 py-2 border-b border-line">
        <span class="text-xs uppercase tracking-wider text-ink-muted">Nearest Resistance (above spot)</span>
      </div>
      <table class="w-full text-[11px]">
        <thead class="text-ink-dim">
          <tr>
            <th class="text-left font-normal py-1 pl-3">Level</th>
            <th class="text-right font-normal py-1">Price</th>
            <th class="text-right font-normal py-1 pr-3">Distance</th>
          </tr>
        </thead>
        <tbody class="num">
          {#each (nextUp ?? []) as l}
            <tr class="border-t border-line/40">
              <td class="py-1 pl-3 font-medium {kindClass(l.kind)}">{l.name}</td>
              <td class="py-1 text-right text-ink">{fmtNum(l.price, 2)}</td>
              <td class="py-1 text-right pr-3 text-ink-muted">
                {ltp ? '+' + (l.price - ltp).toFixed(1) + ' pts' : '—'}
                <span class="text-[10px] text-ink-dim ml-1">
                  {ltp ? '(' + (((l.price - ltp) / ltp) * 100).toFixed(2) + '%)' : ''}
                </span>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <div class="card overflow-hidden">
      <div class="px-3 py-2 border-b border-line">
        <span class="text-xs uppercase tracking-wider text-ink-muted">Nearest Support (below spot)</span>
      </div>
      <table class="w-full text-[11px]">
        <thead class="text-ink-dim">
          <tr>
            <th class="text-left font-normal py-1 pl-3">Level</th>
            <th class="text-right font-normal py-1">Price</th>
            <th class="text-right font-normal py-1 pr-3">Distance</th>
          </tr>
        </thead>
        <tbody class="num">
          {#each (nextDown ?? []) as l}
            <tr class="border-t border-line/40">
              <td class="py-1 pl-3 font-medium {kindClass(l.kind)}">{l.name}</td>
              <td class="py-1 text-right text-ink">{fmtNum(l.price, 2)}</td>
              <td class="py-1 text-right pr-3 text-ink-muted">
                {ltp ? '-' + (ltp - l.price).toFixed(1) + ' pts' : '—'}
                <span class="text-[10px] text-ink-dim ml-1">
                  {ltp ? '(-' + (((ltp - l.price) / ltp) * 100).toFixed(2) + '%)' : ''}
                </span>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>

  <!-- Full level ladder visualization -->
  <div class="card card-pad">
    <div class="flex items-center justify-between mb-2">
      <span class="text-xs uppercase tracking-wider text-ink-muted">Level Ladder</span>
      <div class="flex items-center gap-3 text-[10px] text-ink-dim">
        <span class="text-accent-info">● pivot</span>
        <span class="text-accent-warn">● avwap</span>
        <span class="text-violet-300">● OR</span>
        <span>● prev D</span>
      </div>
    </div>
    {#if ladder.length === 0}
      <div class="space-y-2"><Skeleton h="14px" w="60%" /><Skeleton variant="card" h="140px" /><Skeleton lines={4} h="12px" /></div>
    {:else}
      {@const max = Math.max(...ladder.map((l) => l.price))}
      {@const min = Math.min(...ladder.map((l) => l.price))}
      <div class="space-y-0.5">
        {#each ladder as l}
          {@const pct = max === min ? 0 : ((l.price - min) / (max - min)) * 100}
          {@const isHere = ltp != null && Math.abs(l.price - ltp) / l.price < 0.0005}
          <div class="flex items-center gap-2 text-[11px]" style="padding-left:{pct.toFixed(1)}%; max-width: 100%;">
            <span class="font-medium {kindClass(l.kind)} {isHere ? 'underline' : ''}">{l.name}</span>
            <span class="num text-ink">{fmtNum(l.price, 2)}</span>
            {#if ltp != null}
              <span class="num text-[10px] {l.price >= ltp ? 'text-accent-bear/70' : 'text-accent-bull/70'}">
                {l.price >= ltp ? '+' : ''}{(l.price - ltp).toFixed(1)}
              </span>
            {/if}
          </div>
        {/each}
        {#if ltp != null}
          {@const pct = max === min ? 0 : ((ltp - min) / (max - min)) * 100}
          <div class="flex items-center gap-2 text-[11px] py-1 border-y border-accent-info/40 bg-accent-info/5"
               style="padding-left:{pct.toFixed(1)}%; max-width: 100%;">
            <span class="font-bold text-accent-info">▶ SPOT</span>
            <span class="num text-accent-info font-semibold">{fmtNum(ltp, 2)}</span>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  <!-- Detail tables -->
  <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
    {#if pivots}
      <div class="card card-pad">
        <div class="text-xs uppercase tracking-wider text-ink-muted mb-2">Floor Pivots</div>
        <table class="w-full text-[11px] num">
          <tbody>
            {#each [['R3', pivots.r3],['R2',pivots.r2],['R1',pivots.r1],['Pivot',pivots.pp],['S1',pivots.s1],['S2',pivots.s2],['S3',pivots.s3]] as row}
              <tr class="border-t border-line/40 first:border-0">
                <td class="py-1 text-accent-info">{row[0]}</td>
                <td class="py-1 text-right text-ink">{fmtNum(row[1] as number, 2)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        <div class="mt-2 text-[10px] text-ink-dim">basis: prev {pivots.basis.date} · H {fmtNum(pivots.basis.high,1)} / L {fmtNum(pivots.basis.low,1)} / C {fmtNum(pivots.basis.close,1)}</div>
      </div>
    {/if}

    {#if or}
      <div class="card card-pad">
        <div class="text-xs uppercase tracking-wider text-ink-muted mb-2">Opening Range (30m)</div>
        <table class="w-full text-[11px] num">
          <tbody>
            <tr><td class="py-1 text-violet-300">OR High</td><td class="py-1 text-right text-ink">{fmtNum(or.high, 2)}</td></tr>
            <tr class="border-t border-line/40"><td class="py-1 text-violet-300">OR Low</td><td class="py-1 text-right text-ink">{fmtNum(or.low, 2)}</td></tr>
            <tr class="border-t border-line/40"><td class="py-1 text-ink-muted">Width</td><td class="py-1 text-right text-ink-muted">{(or.high - or.low).toFixed(1)} pts</td></tr>
          </tbody>
        </table>
        {#if ltp != null}
          <div class="mt-2 text-[10px]">
            {#if ltp > or.high}
              <span class="text-accent-bull">▲ Above OR-high → breakout context</span>
            {:else if ltp < or.low}
              <span class="text-accent-bear">▼ Below OR-low → breakdown context</span>
            {:else}
              <span class="text-ink-muted">↔ Inside OR — chop zone</span>
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    {#if dr}
      <div class="card card-pad">
        <div class="text-xs uppercase tracking-wider text-ink-muted mb-2">Today's Range</div>
        <table class="w-full text-[11px] num">
          <tbody>
            <tr><td class="py-1 text-ink-muted">Open</td><td class="py-1 text-right text-ink">{fmtNum(dr.open, 2)}</td></tr>
            <tr class="border-t border-line/40"><td class="py-1 text-accent-bull">High</td><td class="py-1 text-right text-ink">{fmtNum(dr.high, 2)}</td></tr>
            <tr class="border-t border-line/40"><td class="py-1 text-accent-bear">Low</td><td class="py-1 text-right text-ink">{fmtNum(dr.low, 2)}</td></tr>
            <tr class="border-t border-line/40"><td class="py-1 text-ink-muted">Width</td><td class="py-1 text-right text-ink-muted">{(dr.high - dr.low).toFixed(1)} pts</td></tr>
            {#if expected}
              <tr class="border-t border-line/40"><td class="py-1 text-ink-muted">vs ATR14</td>
                <td class="py-1 text-right {expected.usedPct > 90 ? 'text-accent-warn' : 'text-ink-muted'}">{expected.usedPct.toFixed(0)}%</td>
              </tr>
            {/if}
          </tbody>
        </table>
        {#if rangePct != null}
          <div class="mt-2 text-[10px]">
            Position: <span class="num text-ink">{rangePct.toFixed(0)}%</span>
            <span class="text-ink-dim">
              {#if rangePct > 80}
                · near high
              {:else if rangePct < 20}
                · near low
              {:else}
                · mid
              {/if}
            </span>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>
