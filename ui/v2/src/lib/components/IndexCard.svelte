<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import { spots } from '$lib/stores/feed';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct, fmtPoints, ttmHuman } from '$lib/format';
  import BiasDots from './BiasDots.svelte';
  import Sparkline from './Sparkline.svelte';
  import { marketStatus } from '$lib/stores/marketHours';
  import type { BiasTF, Underlying } from '$lib/api/types';

  let {
    underlying,
    biasTfs,
    biasAt,
    expiry
  }: {
    underlying: Underlying;
    biasTfs?: Record<string, BiasTF>;
    biasAt?: string | null;
    expiry?: string | null;
  } = $props();

  let spot = $derived($spots[underlying]);
  let up = $derived((spot?.changePct ?? 0) >= 0);
  let ttm = $derived(ttmHuman(expiry));

  let bars: { time: number; close: number }[] = $state([]);
  let barsErr = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function loadBars() {
    try {
      const r = await market.candles(underlying, '5', false);
      bars = r.bars.map((b) => ({ time: b.time, close: b.close }));
      barsErr = null;
    } catch (e) {
      barsErr = (e as Error).message;
    }
  }
  onMount(() => {
    loadBars();
    pollTimer = setInterval(() => { if ($marketStatus.open) loadBars(); }, 90_000);
  });
  onDestroy(() => clearInterval(pollTimer));

  // ── Tick wash (smooth, no flicker) ───────────────────────────────
  // Strategy: increment `tickKey` on each meaningful LTP change. The
  // {#key tickKey} block force-remounts the wash div, so the CSS @keyframe
  // animation runs from start every time — no manual restart juggling.
  let tickKey = $state(0);
  let direction = $state<'up' | 'down' | null>(null);
  let lastLtp = $state(-1);

  $effect(() => {
    const ltp = spot?.ltp;
    if (ltp == null) return;
    if (lastLtp < 0) { lastLtp = ltp; return; }
    if (ltp === lastLtp) return;
    direction = ltp > lastLtp ? 'up' : 'down';
    lastLtp = ltp;
    tickKey++;
  });

  let cardCls = $derived(up
    ? 'border-accent-bull/15 hover:border-accent-bull/35'
    : 'border-accent-bear/15 hover:border-accent-bear/35');

  let now = $state(Date.now());
  let ageTimer: ReturnType<typeof setInterval>;
  onMount(() => { ageTimer = setInterval(() => (now = Date.now()), 10_000); });
  onDestroy(() => clearInterval(ageTimer));
  let scanAgo = $derived.by(() => {
    if (!biasAt) return null;
    const ms = now - new Date(biasAt).getTime();
    const m = Math.floor(ms / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    return `${Math.floor(m / 60)}h${m % 60}m ago`;
  });

  let sparkColor = $derived(up ? '#26d782' : '#ff5577');
</script>

<a href="{base}/index/{underlying.toLowerCase()}"
   class={`card card-stack block transition-colors group relative overflow-hidden ${cardCls}`}>
  <!-- Tick wash gets a fresh DOM node on every tick → CSS animation always runs from scratch -->
  {#key tickKey}
    <div class={`tick-wash ${direction === 'up' ? 'flash-up' : direction === 'down' ? 'flash-down' : ''}`}></div>
  {/key}

  <div class="px-4 pt-3 pb-1.5 flex items-baseline justify-between">
    <div class="text-base font-semibold tracking-wide text-ink">{underlying}</div>
    <div class={`text-xs num font-medium ${up ? 'text-accent-bull' : 'text-accent-bear'}`}>
      {fmtPct(spot?.changePct)}
    </div>
  </div>
  <div class="px-4 flex items-baseline gap-2">
    <div class="num text-2xl leading-tight">{fmtNum(spot?.ltp)}</div>
    <div class={`text-[11px] num ${up ? 'text-accent-bull' : 'text-accent-bear'}`}>{fmtPoints(spot?.changePoints)}</div>
  </div>
  <div class="px-1 py-1">
    {#if barsErr}
      <div class="h-[52px] flex items-center justify-center text-[10px] text-ink-dim">history loading…</div>
    {:else if !bars.length}
      <div class="h-[52px] rounded bg-bg-700/30 mx-3 animate-pulse"></div>
    {:else}
      <Sparkline bars={bars} color={sparkColor} height={52} />
    {/if}
  </div>
  <div class="px-4 pb-3 flex items-center justify-between gap-2">
    <div class="flex items-center gap-2 min-w-0">
      {#if biasTfs}
        <BiasDots tfs={biasTfs} label={false} />
        {#if scanAgo}
          <span class="text-[10px] text-ink-dim num">{scanAgo}</span>
        {/if}
      {:else}
        <div class="text-[10px] text-ink-dim">bias loading…</div>
      {/if}
    </div>
    {#if expiry}
      <div class="text-[10px] text-ink-dim flex items-center gap-1 shrink-0">
        <span class="text-ink-muted">EXP</span>
        <span class="num">{ttm}</span>
      </div>
    {/if}
  </div>
</a>
