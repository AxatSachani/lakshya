<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, ttmHuman } from '$lib/format';
  import type { IvTermResp } from '$lib/api/types';

  let { underlying }: { underlying: string } = $props();

  let data: IvTermResp | null = $state(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    try {
      data = await market.ivTerm(underlying);
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => { load(); pollTimer = setInterval(load, 60_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  // Normalize for bar heights — relative to max IV in series.
  let maxIv = $derived.by(() => Math.max(0.01, ...(data?.series.map((p) => p.atmIV ?? 0) || [0])));

  function regimeColor(label: string): string {
    if (label === 'low')      return '#5aa9ff';
    if (label === 'normal')   return '#8b96a8';
    if (label === 'elevated') return '#ffaa33';
    if (label === 'high')     return '#ff5577';
    return '#5e6877';
  }
</script>

<div class="card card-pad">
  <div class="flex items-center justify-between mb-3">
    <div class="text-xs uppercase tracking-wider text-ink-muted">IV Term Structure</div>
    <div class="text-[10px] text-ink-dim">60s refresh</div>
  </div>
  {#if err}
    <div class="text-[11px] text-accent-bear">{err}</div>
  {:else if !data}
    <div class="h-32 rounded bg-bg-700/40 animate-pulse"></div>
  {:else}
    <div class="grid grid-cols-3 gap-2">
      {#each data.series as p}
        {@const heightPct = p.atmIV != null ? (p.atmIV / maxIv) * 100 : 0}
        {@const color = regimeColor(p.label)}
        <div class="rounded-md bg-bg-700/40 p-2 flex flex-col">
          <div class="text-[10px] text-ink-dim text-center">{p.expiry}</div>
          <div class="text-[10px] text-ink-dim text-center mb-1.5">{ttmHuman(p.expiry)}</div>
          <div class="flex-1 flex items-end justify-center min-h-[64px]">
            <div class="w-6 rounded-t-sm transition-all" style={`height: ${heightPct}%; background: ${color}; min-height: 4px;`}></div>
          </div>
          <div class="text-center num text-sm mt-1.5" style={`color: ${color}`}>
            {p.atmIV != null ? p.atmIV.toFixed(2) : '—'}
          </div>
          <div class="text-center text-[10px] text-ink-dim">{p.label}</div>
        </div>
      {/each}
    </div>
    {#if data.series.length >= 2 && data.series[0].atmIV != null && data.series.at(-1)!.atmIV != null}
      {@const slope = data.series.at(-1)!.atmIV! - data.series[0].atmIV!}
      <div class="mt-3 text-[10px] text-ink-dim">
        {#if Math.abs(slope) < 0.5}
          flat term structure — uniform vol across expiries
        {:else if slope > 0}
          contango: far-month IV {slope.toFixed(2)}% above near-month — normal
        {:else}
          backwardation: near-month IV {Math.abs(slope).toFixed(2)}% above far — event/expiry vol spike
        {/if}
      </div>
    {/if}
  {/if}
</div>
