<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import type { Underlying, BiasSnapshot, ExpiriesResp } from '$lib/api/types';

  import IndexCard from '$lib/components/IndexCard.svelte';
  import VixPanel from '$lib/components/VixPanel.svelte';
  import SectorHeatmap from '$lib/components/SectorHeatmap.svelte';
  import MoversList from '$lib/components/MoversList.svelte';
  import IdeasSummary from '$lib/components/IdeasSummary.svelte';
  import BreadthPanel from '$lib/components/BreadthPanel.svelte';
  import SyncBar from '$lib/components/SyncBar.svelte';
  import MaxPainDrift from '$lib/components/MaxPainDrift.svelte';
  import LevelsBasisWidget from '$lib/components/LevelsBasisWidget.svelte';
  import V2SignalsStrip from '$lib/components/V2SignalsStrip.svelte';
  import WatchlistPanel from '$lib/components/WatchlistPanel.svelte';
  import SlCausesTile from '$lib/components/SlCausesTile.svelte';
  import ReplayTile from '$lib/components/ReplayTile.svelte';
  import { marketStatus } from '$lib/stores/marketHours';
  import { indexCardsVisible } from '$lib/stores/scrollState';

  const indices: Underlying[] = ['NIFTY', 'BANKNIFTY', 'SENSEX'];

  let biasSnap: BiasSnapshot | null = $state(null);
  let expiries: ExpiriesResp['expiries'] = $state({});
  let pollTimer: ReturnType<typeof setInterval>;
  let now = $state(Date.now());
  let nowTimer: ReturnType<typeof setInterval>;

  // Scanner LaunchAgent fires every 5 minutes during market hours.
  const SCAN_INTERVAL_MS = 5 * 60 * 1000;

  const symKey: Record<Underlying, string> = {
    NIFTY: 'NSE:NIFTY',
    BANKNIFTY: 'NSE:BANKNIFTY',
    SENSEX: 'BSE:SENSEX',
    INDIAVIX: 'NSE:INDIAVIX'
  };

  function biasForIndex(u: Underlying) {
    if (!biasSnap?.results) return undefined;
    return biasSnap.results[symKey[u]] || undefined;
  }

  async function load() {
    try {
      const [b, e] = await Promise.all([market.bias(), market.expiries()]);
      biasSnap = b;
      expiries = e.expiries;
    } catch (err) {
      console.warn('overview load failed:', (err as Error).message);
    }
  }

  // IntersectionObserver — flips the indexCardsVisible store as the index card
  // row enters/leaves the viewport. NavBar reads the store to decide whether
  // to show the link row or the live ticker.
  let sentinelEl: HTMLDivElement;
  let observer: IntersectionObserver | null = null;

  onMount(() => {
    load();
    pollTimer = setInterval(() => { if ($marketStatus.open) load(); }, 60_000);
    nowTimer = setInterval(() => (now = Date.now()), 1000);

    if (sentinelEl) {
      observer = new IntersectionObserver(
        ([entry]) => indexCardsVisible.set(entry.isIntersecting),
        { rootMargin: '-48px 0px 0px 0px' } // offset by the 48px nav height
      );
      observer.observe(sentinelEl);
      indexCardsVisible.set(true);
    }
  });
  onDestroy(() => {
    clearInterval(pollTimer); clearInterval(nowTimer);
    observer?.disconnect();
    indexCardsVisible.set(true); // reset when leaving L0
  });

  // Scanner timing — startedAt is the IST timestamp of the latest session.
  let scanAt = $derived(biasSnap?.startedAt ? new Date(biasSnap.startedAt).getTime() : null);
  let scanAgoMs = $derived(scanAt ? now - scanAt : null);
  let nextInMs = $derived(scanAt ? Math.max(0, scanAt + SCAN_INTERVAL_MS - now) : null);

  function fmtDuration(ms: number, withSeconds = true): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return withSeconds ? `${s}s` : '< 1m';
    const m = Math.floor(s / 60);
    if (m < 60) return withSeconds ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${m}m`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }

  let scanTone = $derived.by(() => {
    if (!$marketStatus.open) return 'neutral';
    if (!scanAgoMs) return 'neutral';
    if (scanAgoMs > SCAN_INTERVAL_MS * 1.5) return 'bear';
    if (scanAgoMs > SCAN_INTERVAL_MS) return 'warn';
    return 'bull';
  });

  function fmtUntilOpen(minutes: number): string {
    if (minutes < 60) return `${minutes}m`;
    const h = Math.floor(minutes / 60);
    if (h < 24) return `${h}h ${minutes % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
  }
</script>

<div class="px-4 py-4 space-y-4">
  <!-- Header: title + scan timing on left, sync controls on right -->
  <div class="flex items-center gap-3 flex-wrap">
    <h1 class="text-lg font-semibold">Market Overview</h1>
    <div class={`flex items-center gap-2 rounded-md px-2.5 py-1 text-[11px] border
      ${scanTone === 'bull' ? 'border-accent-bull/25 bg-accent-bull/5 text-accent-bull'
        : scanTone === 'warn' ? 'border-accent-warn/30 bg-accent-warn/5 text-accent-warn'
        : scanTone === 'bear' ? 'border-accent-bear/30 bg-accent-bear/5 text-accent-bear'
        : 'border-line bg-bg-700/40 text-ink-muted'}`}>
      <span class="text-[10px] uppercase tracking-wider opacity-80">Bias Scan</span>
      {#if !$marketStatus.open}
        <span class="num uppercase tracking-wider">Market Closed</span>
        {#if $marketStatus.minutesToOpen > 0}
          <span class="opacity-50">·</span>
          <span class="num">opens in {fmtUntilOpen($marketStatus.minutesToOpen)}</span>
        {/if}
        {#if scanAgoMs != null}
          <span class="opacity-50">·</span>
          <span class="num opacity-70">last {fmtDuration(scanAgoMs, false)} ago</span>
        {/if}
      {:else if scanAgoMs != null}
        <span class="num">{fmtDuration(scanAgoMs)} ago</span>
        <span class="opacity-50">·</span>
        {#if nextInMs === 0}
          <span class="num text-accent-warn">running…</span>
        {:else if nextInMs != null}
          <span class="num">next in {fmtDuration(nextInMs)}</span>
        {/if}
      {:else}
        <span>waiting…</span>
      {/if}
    </div>
    <div class="ml-auto"><SyncBar /></div>
  </div>

  <!-- Top row: 3 index cards + VIX -->
  <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
    {#each indices as u}
      <IndexCard underlying={u} biasTfs={biasForIndex(u)} biasAt={biasSnap?.startedAt} expiry={expiries[u]} />
    {/each}
    <VixPanel />
  </div>

  <!-- Sentinel just below the index cards — when this leaves the viewport,
       the navbar swaps in the live ticker strip. -->
  <div bind:this={sentinelEl} aria-hidden="true" class="h-px"></div>

  <!-- Middle row: left col-span-2 stacks Sectors + Breadth + (SL / Replay
       side-by-side band). Right col: Open Ideas capped at the left
       column's height so it never pushes the grid row taller. Trick:
       the right column is a `relative` box with the ideas card
       `absolute inset-0` inside it — the column contributes zero to
       grid row height, so the row is driven entirely by the left
       column, and Ideas fills that exact height with an internal
       scroll for any overflow. -->
  <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
    <div class="lg:col-span-2 flex flex-col gap-3">
      <SectorHeatmap />
      <BreadthPanel />
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <SlCausesTile />
        <ReplayTile />
      </div>
    </div>
    <div class="relative min-h-[400px]">
      <div class="lg:absolute lg:inset-0 flex flex-col">
        <IdeasSummary />
      </div>
    </div>
  </div>

  <!-- V2 anticipation-engine top strip: watchlist (Phase 2 pressure signals
       awaiting structural trigger). Full width above the per-index columns. -->
  <WatchlistPanel />

  <!-- V2 anticipation-engine strip: per-index leading-signal + structural
       context panels. Three widgets per index, stacked in each column:
       V2SignalsStrip (tape / OI-flow / FVG / OB), LevelsBasisWidget
       (PDH/PDL/POC + basis), MaxPainDrift (MP vs spot). -->
  <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
    {#each indices as u}
      <div class="flex flex-col gap-3">
        <V2SignalsStrip underlying={u} />
        <LevelsBasisWidget underlying={u} />
        <MaxPainDrift underlying={u} />
      </div>
    {/each}
  </div>

  <!-- Bottom band: F&O movers full-width so company names + spark lines
       have room to render without truncation. -->
  <MoversList />
</div>
