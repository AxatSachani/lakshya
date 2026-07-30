<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market, type TapeSnapshot, type OiFlowSnapshot, type V2SignalsSummary } from '$lib/api/market';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import type { Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let tape = $state<TapeSnapshot | null>(null);
  let oi = $state<OiFlowSnapshot | null>(null);
  let sig = $state<V2SignalsSummary | null>(null);
  let err = $state<string | null>(null);
  let stopPoll: (() => void) | null = null;

  async function load() {
    try {
      const [t, o, s] = await Promise.all([
        market.tape(underlying),
        market.oiFlow(underlying),
        market.v2Signals(underlying),
      ]);
      tape = t.data;
      oi = o.data;
      sig = s.data;
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); stopPoll = visibleInterval(load, 30_000); });
  onDestroy(() => { stopPoll?.(); });
  $effect(() => { void underlying; load(); });

  const dirTone = (d?: string | null) =>
    d === 'bullish' ? 'text-accent-bull' :
    d === 'bearish' ? 'text-accent-bear' :
    'text-ink-dim';
  const arrow = (d?: string | null) => d === 'bullish' ? '▲' : d === 'bearish' ? '▼' : '·';
</script>

<div class="rounded-lg border border-white/8 bg-slate-900/40 p-3">
  <div class="mb-2 flex items-center justify-between">
    <div class="text-xs font-semibold uppercase tracking-wide text-ink-dim">V2 Signals</div>
    <div class="text-[10px] text-ink-dim">tape · OI flow · FVG · OB</div>
  </div>

  {#if err}
    <div class="text-xs text-accent-bear">error: {err}</div>
  {:else}
    <!-- Row 1: Tape -->
    <div class="flex items-center justify-between border-b border-white/5 pb-1.5 text-xs">
      <span class="text-ink-dim">Tape</span>
      {#if tape}
        <span class="font-mono {dirTone(tape.direction)}">
          {arrow(tape.direction)} {tape.ratio.toFixed(2)}×
        </span>
        <span class="text-[10px] text-ink-dim">
          {#if tape.delta_5m != null}5m Δ: {tape.delta_5m > 0 ? '+' : ''}{tape.delta_5m}{:else}warming{/if}
        </span>
      {:else}
        <span class="text-ink-dim">—</span>
      {/if}
    </div>

    <!-- Row 2: OI Flow -->
    <div class="flex items-center justify-between border-b border-white/5 py-1.5 text-xs">
      <span class="text-ink-dim">OI flow</span>
      {#if oi}
        <span class="font-mono {dirTone(oi.direction)}">
          {arrow(oi.direction)} {oi.score >= 0 ? '+' : ''}{oi.score}
        </span>
        <span class="text-[10px] text-ink-dim" title={oi.sampled_at}>
          idea #{oi.idea_id}
        </span>
      {:else}
        <span class="text-ink-dim">no idea yet</span>
      {/if}
    </div>

    <!-- Row 3: FVG counts per tf -->
    <div class="py-1.5">
      <div class="mb-0.5 flex items-center justify-between text-xs">
        <span class="text-ink-dim">FVG</span>
        <span class="text-[10px] text-ink-dim">bull / bear</span>
      </div>
      <div class="grid grid-cols-3 gap-1 text-[11px]">
        {#each ['5m', '15m', '1H'] as tf}
          {@const c = sig?.fvg?.[tf]}
          <div class="rounded bg-slate-800/50 px-1.5 py-0.5">
            <div class="text-[9px] text-ink-dim">{tf}</div>
            <div class="font-mono">
              <span class="text-accent-bull">{c?.bull ?? 0}</span>
              <span class="text-ink-dim">/</span>
              <span class="text-accent-bear">{c?.bear ?? 0}</span>
            </div>
          </div>
        {/each}
      </div>
    </div>

    <!-- Row 4: OB counts per tf -->
    <div class="border-t border-white/5 pt-1.5">
      <div class="mb-0.5 flex items-center justify-between text-xs">
        <span class="text-ink-dim">OB</span>
        <span class="text-[10px] text-ink-dim">bull / bear</span>
      </div>
      <div class="grid grid-cols-3 gap-1 text-[11px]">
        {#each ['5m', '15m', '1H'] as tf}
          {@const c = sig?.ob?.[tf]}
          <div class="rounded bg-slate-800/50 px-1.5 py-0.5">
            <div class="text-[9px] text-ink-dim">{tf}</div>
            <div class="font-mono">
              <span class="text-accent-bull">{c?.bull ?? 0}</span>
              <span class="text-ink-dim">/</span>
              <span class="text-accent-bear">{c?.bear ?? 0}</span>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>
