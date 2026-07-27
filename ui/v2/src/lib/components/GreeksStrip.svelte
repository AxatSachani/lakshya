<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtCompact, fmtPct } from '$lib/format';
  import type { StrikeSnapshot } from '$lib/api/types';

  // One-line live snapshot above a scalper pane. Polls strikeSnapshot every 8s.
  let { symbol }: { symbol: string } = $props();

  let snap: StrikeSnapshot | null = $state(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    try {
      snap = await market.strikeSnapshot(symbol);
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 8_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void symbol; load(); });
</script>

<div class="flex items-center gap-2 px-2 py-1 text-[10px] num bg-bg-700/30 rounded-md border border-line/50">
  {#if err}
    <span class="text-accent-bear">err</span>
  {:else if !snap}
    <span class="text-ink-dim">…</span>
  {:else}
    {@const ce = snap.parsed.optionType === 'CE'}
    {@const leg = snap.leg}
    <span class={`uppercase tracking-wider ${ce ? 'text-accent-bear' : 'text-accent-bull'}`}>{snap.parsed.optionType}</span>
    <span class="text-ink">{snap.parsed.strike}</span>
    <span class="text-ink-dim">·</span>
    <span class="text-ink">₹{fmtNum(leg.ltp, 1)}</span>
    <span class="text-ink-dim">·</span>
    <span class="text-ink-muted">Δ {leg.delta != null ? leg.delta.toFixed(2) : '—'}</span>
    <span class="text-accent-bear">θ{leg.theta != null ? leg.theta.toFixed(1) : '—'}</span>
    <span class="text-ink-muted">IV {leg.iv != null ? leg.iv.toFixed(1) : '—'}</span>
    <span class="text-ink-dim ml-auto">OI {fmtCompact(leg.oi)}</span>
  {/if}
</div>
