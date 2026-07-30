<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market, type WatchlistSignal } from '$lib/api/market';
  import { visibleInterval } from '$lib/stores/pageVisible';

  let signals = $state<WatchlistSignal[]>([]);
  let err = $state<string | null>(null);
  let stopPoll: (() => void) | null = null;

  async function load() {
    try {
      const r = await market.watchlist();
      signals = (r.data || []).sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); stopPoll = visibleInterval(load, 30_000); });
  onDestroy(() => { stopPoll?.(); });

  function ago(iso: string): string {
    const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    return `${Math.floor(s / 3600)}h`;
  }

  const dirTone = (d: string) =>
    d === 'bullish' ? 'text-accent-bull' : d === 'bearish' ? 'text-accent-bear' : 'text-ink-dim';
</script>

<div class="rounded-lg border border-white/8 bg-slate-900/40 p-3">
  <div class="mb-2 flex items-center justify-between">
    <div class="text-xs font-semibold uppercase tracking-wide text-ink-dim">
      V2 Watchlist — pending pressure
    </div>
    <div class="text-[10px] text-ink-dim">{signals.length} active</div>
  </div>

  {#if err}
    <div class="text-xs text-accent-bear">error: {err}</div>
  {:else if !signals.length}
    <div class="text-xs text-ink-dim italic">no pressure signals — waiting for microstructure to cross threshold</div>
  {:else}
    <div class="space-y-1.5">
      {#each signals as sig}
        {@const sym = sig.symbol.replace(/^[A-Z]+:/, '')}
        {@const consumed = (sig as any).consumed_by_idea_id != null}
        <div class="rounded bg-slate-800/50 px-2 py-1.5">
          <div class="flex items-center justify-between text-xs">
            <div class="flex items-center gap-2">
              <span class="font-mono font-semibold {dirTone(sig.direction)}">
                {sig.direction === 'bullish' ? '▲' : '▼'} {sym}
              </span>
              <span class="font-mono text-ink">{sig.score >= 0 ? '+' : ''}{sig.score.toFixed(2)}</span>
              {#if consumed}
                <span class="rounded bg-accent-warn/20 px-1 text-[9px] text-accent-warn">emitted</span>
              {/if}
            </div>
            <span class="text-[10px] text-ink-dim">{ago(sig.created_at)} ago</span>
          </div>
          {#if sig.factors && typeof sig.factors === 'object'}
            <div class="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-ink-dim">
              {#each Object.entries(sig.factors as Record<string, any>) as [name, val]}
                {#if val && val.value !== 0 && val.note}
                  <span title={val.note}>{name}: <span class="text-ink">{typeof val.value === 'number' ? val.value.toFixed(2) : val.value}</span></span>
                {/if}
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
