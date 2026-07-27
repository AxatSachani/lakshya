<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct, biasTone } from '$lib/format';
  import type { DeepBias } from '$lib/api/types';

  let { underlying }: { underlying: string } = $props();

  let data: DeepBias | null = $state(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    try {
      data = await market.deepBias(underlying);
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => { load(); pollTimer = setInterval(load, 60_000); });
  onDestroy(() => clearInterval(pollTimer));

  $effect(() => { void underlying; load(); });

  let scoreCls = $derived.by(() => {
    const s = data?.composite.score ?? 0;
    if (s >= 5) return { txt: 'text-accent-bull', bg: 'bg-accent-bull/15', border: 'border-accent-bull/30' };
    if (s >= 2) return { txt: 'text-accent-bull', bg: 'bg-accent-bull/10', border: 'border-accent-bull/20' };
    if (s <= -5) return { txt: 'text-accent-bear', bg: 'bg-accent-bear/15', border: 'border-accent-bear/30' };
    if (s <= -2) return { txt: 'text-accent-bear', bg: 'bg-accent-bear/10', border: 'border-accent-bear/20' };
    return { txt: 'text-ink', bg: 'bg-bg-700', border: 'border-line' };
  });

  function adxLabel(adxV: number | undefined | null): string {
    if (adxV == null) return '—';
    if (adxV < 20) return 'weak/range';
    if (adxV < 25) return 'developing';
    if (adxV < 40) return 'trending';
    return 'strong';
  }

  // Gauge position: cap composite score to [-10, +10] for visualization.
  let gauge = $derived.by(() => {
    const s = data?.composite.score ?? 0;
    const pos = Math.max(-10, Math.min(10, s));
    return { pos, pct: ((pos + 10) / 20) * 100 };
  });

  // Conviction: how aligned the per-TF biases are.
  let conviction = $derived.by(() => {
    const bd = data?.composite.breakdown ?? [];
    const biases = bd.map((b) => b.bias);
    const bullN = biases.filter((b) => b === 'Bullish').length;
    const bearN = biases.filter((b) => b === 'Bearish').length;
    const neutralN = biases.length - bullN - bearN;
    const total = biases.length || 1;
    const side: 'Bullish' | 'Bearish' | 'None' =
      bullN > bearN ? 'Bullish' : bearN > bullN ? 'Bearish' : 'None';
    const dominantN = Math.max(bullN, bearN);
    let kind: 'aligned' | 'dominant' | 'conflicted' | 'mixed';
    if (dominantN === total && side !== 'None') kind = 'aligned';
    else if (dominantN >= total - 1 && side !== 'None') kind = 'dominant';
    else if (bullN > 0 && bullN === bearN) kind = 'conflicted';
    else kind = 'mixed';
    const tfsByBias = (b: string) => bd.filter((x) => x.bias === b).map((x) => x.tf).join('+');
    return {
      kind, side, bullN, bearN, neutralN,
      bullTFs: tfsByBias('Bullish'),
      bearTFs: tfsByBias('Bearish'),
    };
  });
</script>

<div class="card card-pad space-y-3">
  <div class="flex items-center justify-between">
    <div class="text-xs uppercase tracking-wider text-ink-muted">Deep Bias</div>
    <div class="text-[10px] text-ink-dim">60s refresh</div>
  </div>

  {#if err}
    <div class="text-[11px] text-accent-bear">{err}</div>
  {:else if !data}
    <div class="h-24 rounded bg-bg-700/40 animate-pulse"></div>
  {:else}
    <!-- Composite score -->
    <div class={`rounded-lg border ${scoreCls.border} ${scoreCls.bg} p-3`}>
      <div class="flex items-baseline justify-between">
        <span class={`text-2xl num font-semibold ${scoreCls.txt}`}>{data.composite.score >= 0 ? '+' : ''}{data.composite.score}</span>
        <span class={`text-xs uppercase tracking-wider ${scoreCls.txt}`}>{data.composite.label}</span>
      </div>

      <!-- Visual gauge: -10 (strong bear) ↔ +10 (strong bull) -->
      <div class="mt-2.5">
        <div class="relative h-2 rounded-full overflow-hidden"
             style="background: linear-gradient(to right, rgba(255,85,119,0.65), rgba(255,85,119,0.35) 35%, rgba(94,104,119,0.4) 50%, rgba(38,215,130,0.35) 65%, rgba(38,215,130,0.65));">
          <div class="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow"
               style="left: calc({gauge.pct.toFixed(1)}% - 6px); box-shadow: 0 0 0 2px rgba(8,12,18,0.85);"></div>
        </div>
        <div class="flex justify-between text-[9px] num text-ink-dim mt-1">
          <span>−10 strong bear</span><span>0</span><span>+10 strong bull</span>
        </div>
      </div>

      <!-- Conviction line: how aligned are the per-TF biases? -->
      <div class="mt-2 rounded-md bg-bg-900/40 px-2.5 py-1.5 text-[10px] leading-tight">
        <div class="flex items-center justify-between gap-2">
          <span class="uppercase tracking-wider text-ink-dim">Conviction</span>
          {#if conviction.kind === 'aligned'}
            <span class="font-semibold {conviction.side === 'Bullish' ? 'text-accent-bull' : 'text-accent-bear'}">▲ ALL ALIGNED</span>
          {:else if conviction.kind === 'dominant'}
            <span class="font-semibold {conviction.side === 'Bullish' ? 'text-accent-bull' : 'text-accent-bear'}">DOMINANT {conviction.side.toLowerCase()}</span>
          {:else if conviction.kind === 'conflicted'}
            <span class="font-semibold text-accent-warn">⚠ CONFLICTED</span>
          {:else}
            <span class="font-semibold text-ink-muted">MIXED</span>
          {/if}
        </div>
        <div class="mt-0.5 text-[10px] text-ink-dim">
          {#if conviction.bullN > 0}<span class="text-accent-bull">{conviction.bullN} bull ({conviction.bullTFs})</span>{/if}
          {#if conviction.bullN > 0 && conviction.bearN > 0}<span class="text-ink-dim"> · </span>{/if}
          {#if conviction.bearN > 0}<span class="text-accent-bear">{conviction.bearN} bear ({conviction.bearTFs})</span>{/if}
          {#if conviction.neutralN > 0}<span class="text-ink-dim"> · {conviction.neutralN} neutral</span>{/if}
        </div>
      </div>

      <div class="mt-2 flex gap-1.5">
        {#each data.composite.breakdown as b}
          {@const tone = biasTone(b.bias)}
          {@const cls = tone === 'bull' ? 'bg-accent-bull/30 text-accent-bull' : tone === 'bear' ? 'bg-accent-bear/30 text-accent-bear' : 'bg-accent-neutral/20 text-accent-neutral'}
          <div class={`flex-1 rounded text-center py-1 text-[10px] ${cls}`} title={`${b.bias} · contribution ${b.contribution} · weight ${b.weight}`}>
            <div class="font-medium">{b.tf}</div>
            <div class="num">{b.contribution >= 0 ? '+' : ''}{b.contribution}</div>
          </div>
        {/each}
      </div>
    </div>

    <!-- Structure + divergence -->
    <div class="grid grid-cols-2 gap-2 text-[11px]">
      <div class="rounded-md bg-bg-700/50 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">Structure</div>
        <div class="text-ink">{data.structure?.label || '—'}</div>
        {#if data.structure?.detail}<div class="text-[10px] text-ink-dim mt-0.5">{data.structure.detail}</div>{/if}
      </div>
      <div class="rounded-md bg-bg-700/50 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">Divergence</div>
        {#if data.divergence?.bullish || data.divergence?.bearish}
          <div class={data.divergence.bullish ? 'text-accent-bull' : 'text-accent-bear'}>
            {data.divergence.bullish ? 'Bullish' : 'Bearish'}
          </div>
          {#if data.divergence.detail}<div class="text-[10px] text-ink-dim mt-0.5 num">{data.divergence.detail}</div>{/if}
        {:else}
          <div class="text-ink-dim">none</div>
        {/if}
      </div>
    </div>

    <!-- S/R -->
    {#if data.sr}
      <div class="rounded-md bg-bg-700/50 px-2.5 py-2 space-y-1.5">
        <div class="text-[10px] uppercase text-ink-dim">Support / Resistance (15m swings)</div>
        <div class="space-y-0.5">
          {#each data.sr.resistance.slice(0,2) as r}
            <div class="flex items-center justify-between text-[11px]">
              <span class="text-accent-bear">R</span>
              <span class="num text-ink">{fmtNum(r.price)}</span>
              <span class="text-[10px] text-ink-dim">×{r.count}</span>
            </div>
          {/each}
          {#each data.sr.support.slice(0,2) as s}
            <div class="flex items-center justify-between text-[11px]">
              <span class="text-accent-bull">S</span>
              <span class="num text-ink">{fmtNum(s.price)}</span>
              <span class="text-[10px] text-ink-dim">×{s.count}</span>
            </div>
          {/each}
        </div>
      </div>
    {/if}

    <!-- Per-TF indicator table -->
    <div class="space-y-1">
      <div class="text-[10px] uppercase tracking-wider text-ink-dim">Indicators</div>
      <table class="w-full text-[11px]">
        <thead class="text-ink-dim">
          <tr>
            <th class="text-left font-normal">TF</th>
            <th class="text-right font-normal">RSI</th>
            <th class="text-right font-normal">MACD H</th>
            <th class="text-right font-normal">ADX</th>
            <th class="text-right font-normal">Trend</th>
          </tr>
        </thead>
        <tbody>
          {#each Object.entries(data.perTF) as [tf, s]}
            <tr class="border-t border-line/50">
              <td class="py-1 text-ink-muted">{tf}</td>
              <td class={`py-1 text-right num ${(s.rsi ?? 50) > 55 ? 'text-accent-bull' : (s.rsi ?? 50) < 45 ? 'text-accent-bear' : 'text-ink'}`}>{s.rsi != null ? s.rsi.toFixed(1) : '—'}</td>
              <td class={`py-1 text-right num ${(s.macd?.hist ?? 0) > 0 ? 'text-accent-bull' : 'text-accent-bear'}`}>{s.macd?.hist != null ? s.macd.hist.toFixed(2) : '—'}</td>
              <td class="py-1 text-right num text-ink">{s.adx?.adx != null ? s.adx.adx.toFixed(1) : '—'}</td>
              <td class="py-1 text-right text-[10px] text-ink-dim">{adxLabel(s.adx?.adx)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
