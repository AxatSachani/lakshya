<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import RefreshTimer from './RefreshTimer.svelte';
  import { marketStatus } from '$lib/stores/marketHours';
  import type { BreadthEntry } from '$lib/api/types';

  let breadth: Partial<Record<'NIFTY' | 'BANKNIFTY' | 'SENSEX', BreadthEntry | null>> = $state({});
  let err = $state<string | null>(null);
  let lastAt = $state<number | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  const POLL_MS = 45_000;

  const indices = ['NIFTY', 'BANKNIFTY', 'SENSEX'] as const;

  async function load() {
    try {
      const r = await market.breadth();
      breadth = r.breadth;
      lastAt = Date.now();
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => {
    load();
    pollTimer = setInterval(() => { if ($marketStatus.open) load(); }, POLL_MS);
  });
  onDestroy(() => clearInterval(pollTimer));

  function pct(n: number, total: number): number {
    return total ? (n / total) * 100 : 0;
  }

  function adRatio(b: BreadthEntry): number {
    return b.down ? b.up / b.down : (b.up ? Infinity : 0);
  }

  function ratioLabel(r: number): { txt: string; tone: 'bull' | 'bear' | 'neutral' } {
    if (!Number.isFinite(r)) return { txt: 'all-up', tone: 'bull' };
    if (r >= 2.0) return { txt: 'strong-up', tone: 'bull' };
    if (r >= 1.3) return { txt: 'positive', tone: 'bull' };
    if (r >= 0.77) return { txt: 'mixed', tone: 'neutral' };
    if (r >= 0.5) return { txt: 'negative', tone: 'bear' };
    return { txt: 'strong-down', tone: 'bear' };
  }

  // Aggregate sentiment across all 3 indices.
  let overall = $derived.by(() => {
    const all = Object.values(breadth).filter(Boolean) as BreadthEntry[];
    if (!all.length) return null;
    const up = all.reduce((a, b) => a + b.up, 0);
    const down = all.reduce((a, b) => a + b.down, 0);
    const total = all.reduce((a, b) => a + b.total, 0);
    const ratio = down ? up / down : 0;
    return { up, down, total, ratio, net: up - down, ...ratioLabel(ratio) };
  });
</script>

<div class="card card-pad">
  <div class="flex items-center justify-between mb-3">
    <div class="text-xs uppercase tracking-wider text-ink-muted">Advance / Decline</div>
    <RefreshTimer {lastAt} intervalMs={POLL_MS} />
  </div>

  {#if err}
    <div class="text-[11px] text-accent-bear">{err}</div>
  {:else if !overall}
    <div class="h-32 rounded bg-bg-700/40 animate-pulse"></div>
  {:else}
    <!-- Overall sentiment -->
    {@const overallTone = overall.tone}
    {@const cls = overallTone === 'bull' ? 'bg-accent-bull/10 border-accent-bull/30 text-accent-bull'
              : overallTone === 'bear' ? 'bg-accent-bear/10 border-accent-bear/30 text-accent-bear'
              : 'bg-bg-700 border-line text-ink-muted'}
    <div class={`rounded-md border ${cls} px-3 py-2 mb-3`}>
      <div class="flex items-baseline justify-between">
        <div>
          <div class="text-[10px] uppercase tracking-wider opacity-70">Overall A/D Ratio</div>
          <div class="num text-2xl font-semibold leading-tight">
            {Number.isFinite(overall.ratio) ? overall.ratio.toFixed(2) : '∞'}
          </div>
        </div>
        <div class="text-right">
          <div class="text-[10px] uppercase tracking-wider opacity-70">{overall.txt}</div>
          <div class="num text-base">
            <span class="text-accent-bull">{overall.up}</span>
            <span class="text-ink-dim mx-0.5">/</span>
            <span class="text-accent-bear">{overall.down}</span>
          </div>
          <div class={`text-[10px] num ${overall.net >= 0 ? 'text-accent-bull' : 'text-accent-bear'}`}>
            net {overall.net >= 0 ? '+' : ''}{overall.net}
          </div>
        </div>
      </div>
    </div>

    <!-- Per-index breakdown -->
    <div class="space-y-2.5">
      {#each indices as u}
        {@const b = breadth[u]}
        <div>
          <div class="flex items-center justify-between text-[11px] mb-1">
            <span class="text-ink font-medium">{u}</span>
            {#if b}
              {@const r = adRatio(b)}
              {@const lbl = ratioLabel(r)}
              <div class="flex items-center gap-2 num">
                <span class="text-accent-bull">{b.up}↑</span>
                <span class="text-accent-bear">{b.down}↓</span>
                {#if b.flat > 0}<span class="text-ink-dim">{b.flat}=</span>{/if}
                <span class="text-ink-dim text-[10px]">ratio</span>
                <span class={`font-medium ${lbl.tone === 'bull' ? 'text-accent-bull' : lbl.tone === 'bear' ? 'text-accent-bear' : 'text-ink-muted'}`}>
                  {Number.isFinite(r) ? r.toFixed(2) : '∞'}
                </span>
              </div>
            {:else}
              <span class="text-ink-dim">—</span>
            {/if}
          </div>
          {#if b}
            <div class="flex h-2 rounded-full overflow-hidden bg-bg-700">
              <div class="bg-accent-bull transition-all" style="width: {pct(b.up, b.total)}%"></div>
              <div class="bg-accent-neutral/40" style="width: {pct(b.flat + b.unknown, b.total)}%"></div>
              <div class="bg-accent-bear transition-all" style="width: {pct(b.down, b.total)}%"></div>
            </div>
            <div class="flex items-center justify-between text-[10px] text-ink-dim mt-0.5 num">
              <span>{pct(b.up, b.total).toFixed(0)}% up</span>
              <span>{b.total} stocks</span>
              <span>{pct(b.down, b.total).toFixed(0)}% down</span>
            </div>
          {:else}
            <div class="h-2 rounded-full bg-bg-700/40 animate-pulse"></div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
