<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import type { Stock, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let stocks: Stock[] = $state([]);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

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

  type TierRow = {
    label: string;
    range: string;
    count: number;
    weight: number;
    avgChg: number;      // weighted avg %chg
    impact: number;
    up: number;
    down: number;
  };

  let tiers = $derived.by<TierRow[]>(() => {
    const sorted = [...stocks]
      .filter((s) => s.weight_pct != null && s.changePct != null)
      .sort((a, b) => (b.weight_pct ?? 0) - (a.weight_pct ?? 0));
    if (!sorted.length) return [];

    const groups = [
      { label: 'Top 5',    range: '#1–5',         from: 0,  to: 5 },
      { label: 'Top 6–10', range: '#6–10',        from: 5,  to: 10 },
      { label: 'Mid',      range: '#11–25',       from: 10, to: 25 },
      { label: 'Tail',     range: '#26+',         from: 25, to: sorted.length }
    ];

    return groups.map((g) => {
      const slice = sorted.slice(g.from, g.to);
      const weight = slice.reduce((a, s) => a + (s.weight_pct ?? 0), 0);
      const impact = slice.reduce((a, s) => a + ((s.weight_pct ?? 0) * (s.changePct ?? 0)) / 100, 0);
      const avgChg = weight > 0 ? (impact / weight) * 100 : 0;
      const up = slice.filter((s) => (s.changePct ?? 0) > 0.1).length;
      const down = slice.filter((s) => (s.changePct ?? 0) < -0.1).length;
      return { label: g.label, range: g.range, count: slice.length, weight, avgChg, impact, up, down };
    }).filter((t) => t.count > 0);
  });

  let maxAbsChg = $derived(Math.max(0.1, ...tiers.map((t) => Math.abs(t.avgChg))));
</script>

<div class="card overflow-hidden"
     data-tip="Splits the index constituents by weight rank into four tiers: Top 5, Next 5 (6-10), Mid (11-25), and Tail (26+). Shows how each tier is behaving separately. When Top 5 drives the whole index vs Tail contributing → top-heavy move. When Mid/Tail lead while Top lags → broad-based participation.">
  <div class="px-3 py-2 border-b border-line">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Cap-Tier Breadth</span>
    <span class="text-[10px] text-ink-dim ml-2">by weight rank</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !tiers.length}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="px-3 py-2">
      <div class="grid grid-cols-[80px_1fr_80px_60px_70px] text-[9px] uppercase tracking-wider text-ink-dim mb-1 gap-2">
        <div>Tier</div>
        <div>Breadth</div>
        <div class="text-right">Avg %chg</div>
        <div class="text-right">Weight</div>
        <div class="text-right">Impact</div>
      </div>
      <div class="space-y-1">
        {#each tiers as t}
          {@const tone = t.avgChg >= 0 ? 'text-accent-bull' : 'text-accent-bear'}
          {@const impactTone = t.impact >= 0 ? 'text-accent-bull' : 'text-accent-bear'}
          {@const chgPct = (Math.abs(t.avgChg) / maxAbsChg) * 100}
          {@const upPct = t.count > 0 ? (t.up / t.count) * 100 : 0}
          {@const dnPct = t.count > 0 ? (t.down / t.count) * 100 : 0}
          {@const flatPct = 100 - upPct - dnPct}
          <div class="grid grid-cols-[80px_1fr_80px_60px_70px] items-center gap-2 text-[11px] py-1 border-t border-line/30 first:border-0">
            <div>
              <div class="text-ink font-semibold">{t.label}</div>
              <div class="text-[9px] text-ink-dim num">{t.range} · {t.count}</div>
            </div>
            <div class="flex items-center gap-1.5">
              <div class="flex h-3 flex-1 rounded-sm overflow-hidden border border-line/40">
                <div class="bg-accent-bull" style="width: {upPct.toFixed(1)}%"></div>
                <div class="bg-ink-dim/30" style="width: {flatPct.toFixed(1)}%"></div>
                <div class="bg-accent-bear" style="width: {dnPct.toFixed(1)}%"></div>
              </div>
              <span class="text-[10px] num text-ink-dim shrink-0">{t.up}/{t.down}</span>
            </div>
            <div class="text-right">
              <div class="num text-[10px] {tone}">{t.avgChg >= 0 ? '+' : ''}{t.avgChg.toFixed(2)}%</div>
              <div class="h-1 mt-0.5 bg-bg-700/40 rounded-sm relative overflow-hidden">
                <div class="absolute top-0 bottom-0 w-px bg-ink-dim/40" style="left:50%"></div>
                <div class="absolute top-0 bottom-0 {t.avgChg >= 0 ? 'bg-accent-bull' : 'bg-accent-bear'}"
                  style="{t.avgChg >= 0 ? `left:50%; width:${(chgPct / 2).toFixed(1)}%` : `right:50%; width:${(chgPct / 2).toFixed(1)}%`}"></div>
              </div>
            </div>
            <div class="num text-right text-ink-muted text-[10px]">{t.weight.toFixed(1)}%</div>
            <div class="num text-right text-[10px] {impactTone}">{t.impact >= 0 ? '+' : ''}{t.impact.toFixed(3)}%</div>
          </div>
        {/each}
      </div>

      {#if tiers.length >= 2}
        {@const top5 = tiers[0]}
        {@const tail = tiers[tiers.length - 1]}
        <div class="mt-3 pt-2 border-t border-line/40 text-[10px] text-ink-dim leading-relaxed">
          {#if Math.abs(top5.avgChg - tail.avgChg) > 0.5}
            {#if top5.avgChg > tail.avgChg + 0.5}
              Top 5 outperforming Tail by <span class="num">{(top5.avgChg - tail.avgChg).toFixed(2)}pp</span> — heavyweights leading, tail lagging (risk-off signal for small caps).
            {:else if tail.avgChg > top5.avgChg + 0.5}
              Tail outperforming Top 5 by <span class="num">{(tail.avgChg - top5.avgChg).toFixed(2)}pp</span> — broad participation, small-caps running (risk-on).
            {/if}
          {:else}
            Top 5 and Tail moving in sync — uniform participation.
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>
