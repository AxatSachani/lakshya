<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import type { Stock, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let stocks: Stock[] = $state([]);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let sortBy: 'impact' | 'change' | 'weight' = $state('impact');

  async function load() {
    try {
      const r = await market.stocks(underlying);
      stocks = r.stocks;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  type SectorRow = {
    sector: string;
    weight: number;        // weight in index %
    avgChg: number;        // weighted avg change %
    impact: number;        // contribution to index % move
    count: number;
    up: number;
    down: number;
  };

  let sectors = $derived.by<SectorRow[]>(() => {
    const map = new Map<string, { weight: number; impact: number; count: number; up: number; down: number }>();
    for (const s of stocks) {
      const k = (s.sector || s.industry || 'Other').trim() || 'Other';
      if (!map.has(k)) map.set(k, { weight: 0, impact: 0, count: 0, up: 0, down: 0 });
      const m = map.get(k)!;
      m.weight += s.weight_pct ?? 0;
      m.impact += ((s.weight_pct ?? 0) * (s.changePct ?? 0)) / 100;
      m.count += 1;
      if ((s.changePct ?? 0) > 0.1) m.up++;
      else if ((s.changePct ?? 0) < -0.1) m.down++;
    }
    const arr: SectorRow[] = [];
    for (const [sector, m] of map.entries()) {
      const avgChg = m.weight > 0 ? (m.impact / m.weight) * 100 : 0;
      arr.push({ sector, ...m, avgChg });
    }
    return arr;
  });

  let sorted = $derived.by(() => {
    const arr = [...sectors];
    if (sortBy === 'impact') arr.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));
    else if (sortBy === 'change') arr.sort((a, b) => b.avgChg - a.avgChg);
    else arr.sort((a, b) => b.weight - a.weight);
    return arr;
  });

  // For visual bar normalization
  let maxAbsImpact = $derived(Math.max(0.001, ...sectors.map((s) => Math.abs(s.impact))));
  let maxAbsChg = $derived(Math.max(0.1, ...sectors.map((s) => Math.abs(s.avgChg))));
</script>

<div class="card overflow-hidden"
     data-tip="Sectors ranked by their effect on the index. Impact = sector weight × sector's weighted-avg %chg / 100 — the actual contribution in points. Sort toggles between ranking by raw %chg, weight in index, or final impact.">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Sector Leaderboard</span>
    <div class="ml-auto flex items-center gap-1">
      <span class="text-[10px] text-ink-dim">sort:</span>
      <button class="px-1.5 py-0.5 text-[10px] rounded {sortBy === 'impact' ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
              onclick={() => (sortBy = 'impact')}>impact</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {sortBy === 'change' ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
              onclick={() => (sortBy = 'change')}>%chg</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {sortBy === 'weight' ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
              onclick={() => (sortBy = 'weight')}>weight</button>
    </div>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !sorted.length}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="px-3 py-2">
      <div class="grid grid-cols-[20px_1fr_90px_70px_90px] text-[9px] uppercase tracking-wider text-ink-dim mb-1.5 gap-2">
        <div>#</div>
        <div>Sector</div>
        <div class="text-center">Breadth</div>
        <div class="text-right">Wt%</div>
        <div class="text-right">%Chg / Impact</div>
      </div>
      <div class="space-y-0.5 max-h-[400px] overflow-y-auto">
        {#each sorted as s, i (s.sector)}
          {@const tone = s.avgChg >= 0 ? 'text-accent-bull' : 'text-accent-bear'}
          {@const impactTone = s.impact >= 0 ? 'text-accent-bull' : 'text-accent-bear'}
          {@const upPct = s.count > 0 ? (s.up / s.count) * 100 : 0}
          {@const dnPct = s.count > 0 ? (s.down / s.count) * 100 : 0}
          {@const flatPct = 100 - upPct - dnPct}
          {@const impactPct = (Math.abs(s.impact) / maxAbsImpact) * 100}
          <div class="grid grid-cols-[20px_1fr_90px_70px_90px] items-center gap-2 text-[11px] py-1 border-t border-line/30 first:border-0">
            <div class="text-[9px] text-ink-dim num">{i + 1}</div>
            <div class="text-ink truncate font-medium">{s.sector}</div>
            <!-- Breadth mini split bar -->
            <div class="flex items-center gap-1">
              <div class="flex h-2 w-full rounded-sm overflow-hidden border border-line/40">
                <div class="bg-accent-bull" style="width: {upPct.toFixed(1)}%"></div>
                <div class="bg-ink-dim/30" style="width: {flatPct.toFixed(1)}%"></div>
                <div class="bg-accent-bear" style="width: {dnPct.toFixed(1)}%"></div>
              </div>
              <span class="text-[9px] num text-ink-dim shrink-0">{s.up}/{s.down}</span>
            </div>
            <div class="num text-right text-ink-muted">{s.weight.toFixed(2)}</div>
            <div class="text-right">
              <div class="num text-[10px] {tone}">{s.avgChg >= 0 ? '+' : ''}{s.avgChg.toFixed(2)}%</div>
              <div class="flex items-center gap-1 justify-end">
                <div class="h-1 w-12 bg-bg-700/40 rounded-sm overflow-hidden relative">
                  <div class="absolute top-0 right-0 bottom-0 w-px bg-ink-dim/40" style="left: 50%"></div>
                  <div class="absolute top-0 bottom-0 {s.impact >= 0 ? 'bg-accent-bull' : 'bg-accent-bear'}"
                       style="{s.impact >= 0 ? `left:50%; width:${(impactPct / 2).toFixed(1)}%` : `right:50%; width:${(impactPct / 2).toFixed(1)}%`}"></div>
                </div>
                <span class="num text-[9px] {impactTone}">{s.impact >= 0 ? '+' : ''}{s.impact.toFixed(3)}%</span>
              </div>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
</div>
