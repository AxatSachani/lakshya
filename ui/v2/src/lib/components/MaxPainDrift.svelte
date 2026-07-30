<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market, type MaxPainPoint } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import type { Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let points = $state<MaxPainPoint[]>([]);
  let err = $state<string | null>(null);
  let stopPoll: (() => void) | null = null;

  async function load() {
    try {
      const r = await market.maxPainHistory(underlying, 8);
      points = r.data || [];
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); stopPoll = visibleInterval(load, 60_000); });
  onDestroy(() => { stopPoll?.(); });
  $effect(() => { void underlying; load(); });

  let tick = $derived($spots[underlying]);
  let liveSpot = $derived(tick?.ltp ?? null);
  let last = $derived(points.at(-1));
  let first = $derived(points[0]);
  let drift = $derived(last && first ? last.max_pain - first.max_pain : 0);
  let driftDir = $derived(drift > 25 ? 'up' : drift < -25 ? 'down' : 'flat');

  // Very small SVG sparkline of MP over the session
  const W = 220, H = 60, PAD_X = 4, PAD_Y = 6;
  let plot = $derived.by(() => {
    if (points.length < 2) return null;
    const mps = points.map((p) => p.max_pain);
    const spotsVals = points.map((p) => p.spot).filter((v): v is number => v != null);
    const lo = Math.min(...mps, ...spotsVals);
    const hi = Math.max(...mps, ...spotsVals);
    const range = Math.max(hi - lo, 1);
    const x = (i: number) => PAD_X + ((W - 2 * PAD_X) * i) / (points.length - 1);
    const y = (v: number) => PAD_Y + (H - 2 * PAD_Y) * (1 - (v - lo) / range);
    const mpPath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(p.max_pain)}`).join(' ');
    const spotPath = points
      .map((p, i) => (p.spot != null ? `${i === 0 ? 'M' : 'L'} ${x(i)} ${y(p.spot)}` : ''))
      .filter(Boolean)
      .join(' ');
    return { mpPath, spotPath, lo, hi };
  });
</script>

<div class="rounded-lg border border-white/8 bg-slate-900/40 p-3">
  <div class="flex items-center justify-between">
    <div class="text-xs font-semibold uppercase tracking-wide text-ink-dim">Max Pain drift</div>
    {#if last}
      <div class="text-xs">
        <span class="text-ink">{last.max_pain}</span>
        {#if drift !== 0}
          <span class:text-accent-bull={driftDir === 'up'} class:text-accent-bear={driftDir === 'down'} class:text-ink-dim={driftDir === 'flat'}>
            {drift > 0 ? '+' : ''}{drift} pts
          </span>
        {/if}
      </div>
    {/if}
  </div>

  {#if err}
    <div class="mt-2 text-xs text-accent-bear">error: {err}</div>
  {:else if !points.length}
    <div class="mt-2 text-xs text-ink-dim">no drift samples yet</div>
  {:else if plot}
    <svg viewBox="0 0 {W} {H}" class="mt-2 w-full">
      <path d={plot.mpPath} fill="none" stroke="currentColor" stroke-width="1.5" class="text-accent-warn" />
      {#if plot.spotPath}
        <path d={plot.spotPath} fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="3 2" class="text-ink-dim" />
      {/if}
    </svg>
    <div class="mt-1 flex justify-between text-[10px] text-ink-dim">
      <span>MP <span class="text-accent-warn">━</span></span>
      <span>Spot <span class="text-ink-dim">┅</span></span>
      <span>{points.length} pts · 8h window</span>
    </div>
  {/if}

  {#if last && liveSpot != null}
    {@const gap = last.max_pain - liveSpot}
    <div class="mt-2 text-[11px] text-ink-dim">
      Spot vs MP: <span class="text-ink">{Math.abs(gap).toFixed(0)} pts {gap > 0 ? 'below' : 'above'}</span>
    </div>
  {/if}
</div>
