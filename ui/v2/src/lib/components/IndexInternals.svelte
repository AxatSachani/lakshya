<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import type { Stock, BreadthEntry, Underlying } from '$lib/api/types';
  import DivergenceWatch from './DivergenceWatch.svelte';
  import CapTierBreadth from './CapTierBreadth.svelte';
  import TurnoverLeaders from './TurnoverLeaders.svelte';
  import Skeleton from './Skeleton.svelte';

  let { underlying }: { underlying: Underlying } = $props();

  let stocks: Stock[] = $state([]);
  let breadth: BreadthEntry | null = $state(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    try {
      const [s, b] = await Promise.all([market.stocks(underlying), market.breadth()]);
      stocks = s.stocks;
      breadth = b.breadth[underlying as 'NIFTY' | 'BANKNIFTY' | 'SENSEX'] ?? null;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  // Distribution buckets
  const BUCKETS = [
    { lo: -Infinity, hi: -3,   label: '< -3%',     tone: 'bear-deep' },
    { lo: -3,        hi: -2,   label: '-3 to -2%', tone: 'bear-deep' },
    { lo: -2,        hi: -1,   label: '-2 to -1%', tone: 'bear' },
    { lo: -1,        hi: -0.25,label: '-1 to -¼%', tone: 'bear' },
    { lo: -0.25,     hi: 0.25, label: '~flat',     tone: 'flat' },
    { lo: 0.25,      hi: 1,    label: '¼ to 1%',   tone: 'bull' },
    { lo: 1,         hi: 2,    label: '1 to 2%',   tone: 'bull' },
    { lo: 2,         hi: 3,    label: '2 to 3%',   tone: 'bull-deep' },
    { lo: 3,         hi: Infinity, label: '> 3%',  tone: 'bull-deep' }
  ];

  let distribution = $derived.by(() => {
    const counts = BUCKETS.map((b) => ({ ...b, count: 0, weight: 0 }));
    for (const s of stocks) {
      const p = s.changePct;
      if (p == null) continue;
      const idx = counts.findIndex((b) => p >= b.lo && p < b.hi);
      if (idx >= 0) {
        counts[idx].count++;
        counts[idx].weight += s.weight_pct ?? 0;
      }
    }
    return counts;
  });

  // Day-range positioning of constituents — % above midpoint = trending strongly today
  let rangePosition = $derived.by(() => {
    let aboveMid = 0, belowMid = 0, total = 0;
    let strongUp = 0, strongDown = 0;
    for (const s of stocks) {
      if (s.ltp == null || s.high == null || s.low == null || s.high === s.low) continue;
      const pos = (s.ltp - s.low) / (s.high - s.low);
      total++;
      if (pos >= 0.5) aboveMid++; else belowMid++;
      if (pos >= 0.8) strongUp++;
      if (pos <= 0.2) strongDown++;
    }
    return { aboveMid, belowMid, total, strongUp, strongDown };
  });

  // Magnitude stats
  let magnitudes = $derived.by(() => {
    if (!stocks.length) return null;
    const pcts = stocks.map((s) => s.changePct).filter((x): x is number => x != null);
    if (!pcts.length) return null;
    pcts.sort((a, b) => a - b);
    const med = pcts[Math.floor(pcts.length / 2)];
    const avg = pcts.reduce((a, b) => a + b, 0) / pcts.length;
    const max = Math.max(...pcts);
    const min = Math.min(...pcts);
    const stdev = Math.sqrt(pcts.reduce((a, b) => a + (b - avg) ** 2, 0) / pcts.length);
    return { med, avg, max, min, stdev, n: pcts.length };
  });

  function toneClass(t: string): string {
    if (t === 'bull-deep') return 'bg-accent-bull';
    if (t === 'bull') return 'bg-accent-bull/60';
    if (t === 'flat') return 'bg-ink-dim';
    if (t === 'bear') return 'bg-accent-bear/60';
    if (t === 'bear-deep') return 'bg-accent-bear';
    return 'bg-ink-dim';
  }
  function toneText(t: string): string {
    if (t.startsWith('bull')) return 'text-accent-bull';
    if (t.startsWith('bear')) return 'text-accent-bear';
    return 'text-ink-muted';
  }
</script>

<div class="space-y-3">
  {#if err}
    <div class="card card-pad text-[11px] text-accent-bear">{err}</div>
  {/if}

  <!-- Headline stats -->
  <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">A/D Ratio</div>
      <div class="num text-xl {breadth && breadth.up >= breadth.down ? 'text-accent-bull' : 'text-accent-bear'}">
        {breadth ? (breadth.down ? (breadth.up / breadth.down).toFixed(2) : '∞') : '—'}
      </div>
      <div class="text-[10px] text-ink-muted num">
        {breadth ? `${breadth.up}↑ / ${breadth.down}↓` : ''}
      </div>
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">% Stocks Up</div>
      <div class="num text-xl text-ink">
        {breadth && stocks.length ? ((breadth.up / stocks.length) * 100).toFixed(0) + '%' : '—'}
      </div>
      <div class="text-[10px] text-ink-muted">of {stocks.length} stocks</div>
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">Trading Near Day-High</div>
      <div class="num text-xl text-accent-bull">
        {rangePosition.total ? Math.round((rangePosition.strongUp / rangePosition.total) * 100) + '%' : '—'}
      </div>
      <div class="text-[10px] text-ink-muted">in top 20% of range</div>
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase text-ink-dim">Trading Near Day-Low</div>
      <div class="num text-xl text-accent-bear">
        {rangePosition.total ? Math.round((rangePosition.strongDown / rangePosition.total) * 100) + '%' : '—'}
      </div>
      <div class="text-[10px] text-ink-muted">in bottom 20% of range</div>
    </div>
  </div>

  <!-- Divergence watch — headline vs internals vs breadth -->
  <DivergenceWatch {underlying} />

  <!-- Cap-tier breadth + Turnover leaders side by side -->
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
    <CapTierBreadth {underlying} />
    <TurnoverLeaders {underlying} />
  </div>

  <!-- Distribution histogram -->
  <div class="card card-pad">
    <div class="flex items-center justify-between mb-3">
      <span class="text-xs uppercase tracking-wider text-ink-muted">Change% Distribution</span>
      {#if magnitudes}
        <span class="text-[10px] text-ink-dim num">
          median {magnitudes.med >= 0 ? '+' : ''}{magnitudes.med.toFixed(2)}% ·
          avg {magnitudes.avg >= 0 ? '+' : ''}{magnitudes.avg.toFixed(2)}% ·
          σ {magnitudes.stdev.toFixed(2)}%
        </span>
      {/if}
    </div>
    {#if !stocks.length}
      <div class="space-y-2"><Skeleton lines={3} h="14px" /><Skeleton variant="table" rows={6} cols={4} /></div>
    {:else}
      {@const maxCount = Math.max(1, ...distribution.map(d => d.count))}
      <div class="space-y-1">
        {#each distribution as d}
          <div class="flex items-center gap-2 text-[11px]">
            <span class="w-20 text-right num {toneText(d.tone)}">{d.label}</span>
            <div class="flex-1 h-4 bg-bg-700/30 rounded-sm relative overflow-hidden">
              <div class="absolute top-0 left-0 bottom-0 transition-all {toneClass(d.tone)}"
                   style="width:{(d.count / maxCount) * 100}%"></div>
            </div>
            <span class="w-10 text-right text-ink num">{d.count}</span>
            <span class="w-14 text-right text-[10px] text-ink-dim num">wt {d.weight.toFixed(1)}%</span>
          </div>
        {/each}
      </div>
      <div class="mt-3 text-[10px] text-ink-dim">
        {#if magnitudes && magnitudes.stdev > 1.5}
          High dispersion (σ={magnitudes.stdev.toFixed(2)}%) — index move masks divergent stock-level action.
        {:else if magnitudes && magnitudes.stdev < 0.6}
          Tight clustering (σ={magnitudes.stdev.toFixed(2)}%) — uniform sentiment, low rotation.
        {:else if magnitudes}
          Normal dispersion (σ={magnitudes.stdev.toFixed(2)}%).
        {/if}
      </div>
    {/if}
  </div>

  <!-- Range positioning bar -->
  <div class="card card-pad">
    <div class="text-xs uppercase tracking-wider text-ink-muted mb-2">Stocks by Day-Range Position</div>
    {#if rangePosition.total === 0}
      <div class="text-xs text-ink-dim">no data</div>
    {:else}
      <div class="flex h-6 rounded-sm overflow-hidden">
        <div class="bg-accent-bear flex items-center justify-center text-[10px] num text-white" style="flex:{rangePosition.strongDown}">
          {rangePosition.strongDown > 0 ? rangePosition.strongDown : ''}
        </div>
        <div class="bg-accent-bear/40 flex items-center justify-center text-[10px] num text-white"
             style="flex:{rangePosition.belowMid - rangePosition.strongDown}">
          {(rangePosition.belowMid - rangePosition.strongDown) > 0 ? (rangePosition.belowMid - rangePosition.strongDown) : ''}
        </div>
        <div class="bg-accent-bull/40 flex items-center justify-center text-[10px] num text-white"
             style="flex:{rangePosition.aboveMid - rangePosition.strongUp}">
          {(rangePosition.aboveMid - rangePosition.strongUp) > 0 ? (rangePosition.aboveMid - rangePosition.strongUp) : ''}
        </div>
        <div class="bg-accent-bull flex items-center justify-center text-[10px] num text-white" style="flex:{rangePosition.strongUp}">
          {rangePosition.strongUp > 0 ? rangePosition.strongUp : ''}
        </div>
      </div>
      <div class="grid grid-cols-4 mt-1 text-[10px] text-ink-dim">
        <div>near day low</div>
        <div>below mid</div>
        <div class="text-right">above mid</div>
        <div class="text-right">near day high</div>
      </div>
    {/if}
  </div>

  <!-- Outliers / Top movers within constituents -->
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
    {#each [
      { title: 'Strongest Constituents', side: 'up' as const },
      { title: 'Weakest Constituents', side: 'down' as const }
    ] as col}
      {@const list = [...stocks]
        .filter((s) => s.changePct != null)
        .sort((a, b) => col.side === 'up'
          ? (b.changePct! - a.changePct!)
          : (a.changePct! - b.changePct!))
        .slice(0, 8)}
      <div class="card overflow-hidden">
        <div class="px-3 py-2 border-b border-line">
          <span class="text-xs uppercase tracking-wider text-ink-muted">{col.title}</span>
        </div>
        <table class="w-full text-[11px]">
          <thead class="text-ink-dim">
            <tr>
              <th class="text-left font-normal py-1 pl-3">Symbol</th>
              <th class="text-right font-normal py-1">LTP</th>
              <th class="text-right font-normal py-1">Range</th>
              <th class="text-right font-normal py-1 pr-3">Chg%</th>
            </tr>
          </thead>
          <tbody class="num">
            {#each list as s (s.symbol)}
              {@const rpos = (s.ltp != null && s.high != null && s.low != null && s.high !== s.low)
                ? ((s.ltp - s.low) / (s.high - s.low)) * 100 : null}
              <tr class="border-t border-line/40">
                <td class="py-1 pl-3 text-ink truncate max-w-[140px]">{s.symbol}</td>
                <td class="py-1 text-right text-ink-muted">{fmtNum(s.ltp, 2)}</td>
                <td class="py-1 text-right text-[10px] text-ink-dim">
                  {rpos != null ? rpos.toFixed(0) + '%' : '—'}
                </td>
                <td class="py-1 text-right pr-3 {(s.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                  {fmtPct(s.changePct, 2)}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/each}
  </div>
</div>
