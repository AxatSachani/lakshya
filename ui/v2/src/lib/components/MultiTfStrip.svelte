<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import Sparkline from './Sparkline.svelte';
  import type { DeepBias, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  const TFS: { id: string; label: string }[] = [
    { id: '1',  label: '1m'  },
    { id: '5',  label: '5m'  },
    { id: '15', label: '15m' },
    { id: '60', label: '1H'  },
    { id: 'D',  label: '1D'  }
  ];

  let deepBias = $state<DeepBias | null>(null);
  let perTfBars = $state<Record<string, { time: number; close: number }[]>>({});
  let pollTimer: ReturnType<typeof setInterval>;
  let sparkTimer: ReturnType<typeof setInterval>;

  async function loadBias() {
    try { deepBias = await market.deepBias(underlying); } catch {}
  }
  async function loadSparks() {
    const tasks = TFS.map(async (t) => {
      try {
        const r = await market.candles(underlying, t.id, false);
        return [t.id, r.bars.slice(-40).map((b) => ({ time: b.time, close: b.close }))] as const;
      } catch {
        return [t.id, []] as const;
      }
    });
    const results = await Promise.all(tasks);
    const next: typeof perTfBars = {};
    for (const [id, bars] of results) next[id] = bars;
    perTfBars = next;
  }

  onMount(() => {
    loadBias(); loadSparks();
    pollTimer = setInterval(loadBias, 60_000);
    sparkTimer = setInterval(loadSparks, 90_000);
  });
  onDestroy(() => { clearInterval(pollTimer); clearInterval(sparkTimer); });
  $effect(() => { void underlying; loadBias(); loadSparks(); });

  function colorFor(bias: string | undefined): string {
    if (bias === 'Bullish') return '#26d782';
    if (bias === 'Bearish') return '#ff5577';
    return '#8b96a8';
  }
  function rsiTone(rsi: number | null | undefined): string {
    if (rsi == null) return 'text-ink';
    if (rsi >= 70) return 'text-accent-bear';
    if (rsi <= 30) return 'text-accent-bull';
    if (rsi >= 55) return 'text-accent-bull/80';
    if (rsi <= 45) return 'text-accent-bear/80';
    return 'text-ink';
  }
</script>

<div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
  {#each TFS as t}
    {@const snap = deepBias?.perTF?.[t.id]}
    {@const bias = snap?.bias?.bias ?? 'Neutral'}
    {@const tone = bias === 'Bullish' ? 'bull' : bias === 'Bearish' ? 'bear' : 'neutral'}
    {@const borderCls = tone === 'bull' ? 'border-accent-bull/35'
                      : tone === 'bear' ? 'border-accent-bear/35'
                      : 'border-line'}
    {@const labelCls = tone === 'bull' ? 'text-accent-bull'
                     : tone === 'bear' ? 'text-accent-bear'
                     : 'text-ink-muted'}
    {@const bars = perTfBars[t.id] ?? []}
    <div class="card card-pad border {borderCls}"
         title={`${t.label} · ${bias} · score bull ${snap?.bias?.bullScore ?? 0} / bear ${snap?.bias?.bearScore ?? 0}`}>
      <div class="flex items-baseline justify-between mb-1">
        <span class="text-[11px] font-semibold uppercase tracking-wider text-ink">{t.label}</span>
        <span class="text-[10px] uppercase font-medium {labelCls}">{bias.slice(0, 4)}</span>
      </div>

      {#if bars.length}
        <Sparkline {bars} color={colorFor(bias)} height={36} />
      {:else}
        <div class="h-9 bg-bg-700/20 rounded animate-pulse"></div>
      {/if}

      <div class="grid grid-cols-3 gap-1 mt-1.5 text-[10px] num">
        <div>
          <div class="text-ink-dim text-[8px] uppercase tracking-wider">RSI</div>
          <div class="{rsiTone(snap?.rsi)} font-medium">{snap?.rsi != null ? snap.rsi.toFixed(0) : '—'}</div>
        </div>
        <div>
          <div class="text-ink-dim text-[8px] uppercase tracking-wider">MACD H</div>
          <div class="{(snap?.macd?.hist ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-medium">
            {snap?.macd?.hist != null ? (snap.macd.hist >= 0 ? '+' : '') + snap.macd.hist.toFixed(1) : '—'}
          </div>
        </div>
        <div>
          <div class="text-ink-dim text-[8px] uppercase tracking-wider">ADX</div>
          <div class="text-ink font-medium">{snap?.adx?.adx != null ? snap.adx.adx.toFixed(0) : '—'}</div>
        </div>
      </div>

      {#if snap?.bias?.signals && snap.bias.signals.length}
        <div class="mt-1.5 text-[9px] text-ink-dim leading-tight"
             title={snap.bias.signals.join(' · ')}>
          {snap.bias.signals.slice(0, 2).join(' · ')}{snap.bias.signals.length > 2 ? '…' : ''}
        </div>
      {/if}
    </div>
  {/each}
</div>
