<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { anchoredVwap, openingRange } from '$lib/indexCalc';
  import type { CandleResp, ChainResp, DeepBias, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let intraday = $state<CandleResp | null>(null);
  let chain = $state<ChainResp | null>(null);
  let bias = $state<DeepBias | null>(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  let tick = $derived($spots[underlying]);
  let spot = $derived(tick?.ltp ?? null);

  async function load() {
    try {
      const [i, c, b] = await Promise.all([
        market.candles(underlying, '5', true),
        market.chain(underlying),
        market.deepBias(underlying),
      ]);
      intraday = i;
      chain = c;
      bias = b;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 60_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  let avwap = $derived(intraday ? anchoredVwap(intraday.bars) : null);
  let or30 = $derived(intraday ? openingRange(intraday.bars, 30) : null);

  type Verdict = { signal: string; direction: 'bull' | 'bear' | 'neutral'; line: string };

  let verdicts = $derived.by<Verdict[]>(() => {
    const arr: Verdict[] = [];

    // Multi-TF bias composite
    if (bias) {
      const s = bias.composite.score;
      if (s >= 5)      arr.push({ signal: 'Bias',     direction: 'bull',    line: `composite ${s} — strong bullish` });
      else if (s >= 2) arr.push({ signal: 'Bias',     direction: 'bull',    line: `composite ${s} — bullish` });
      else if (s <= -5) arr.push({ signal: 'Bias',    direction: 'bear',    line: `composite ${s} — strong bearish` });
      else if (s <= -2) arr.push({ signal: 'Bias',    direction: 'bear',    line: `composite ${s} — bearish` });
      else             arr.push({ signal: 'Bias',     direction: 'neutral', line: `composite ${s} — neutral` });
    }

    // VWAP
    if (avwap != null && spot != null) {
      const diff = ((spot - avwap) / avwap) * 100;
      if (Math.abs(diff) < 0.1)
        arr.push({ signal: 'VWAP', direction: 'neutral', line: 'spot pinned at AVWAP' });
      else if (spot >= avwap)
        arr.push({ signal: 'VWAP', direction: 'bull',    line: `spot +${diff.toFixed(2)}% above AVWAP — intraday strength` });
      else
        arr.push({ signal: 'VWAP', direction: 'bear',    line: `spot ${diff.toFixed(2)}% below AVWAP — intraday weakness` });
    }

    // Opening Range
    if (or30 && spot != null) {
      if (spot > or30.high)
        arr.push({ signal: 'OR',   direction: 'bull',    line: `above OR-H · momentum long bias` });
      else if (spot < or30.low)
        arr.push({ signal: 'OR',   direction: 'bear',    line: `below OR-L · momentum short bias` });
      else
        arr.push({ signal: 'OR',   direction: 'neutral', line: 'inside OR · range / chop' });
    }

    // Max Pain pull
    if (chain && spot != null) {
      const mp = chain.analytics.maxPain.strike;
      const dist = spot - mp;
      if (Math.abs(dist) < 30)
        arr.push({ signal: 'MP',   direction: 'neutral', line: `pinned near MP ${mp} · expect range` });
      else if (dist > 0)
        arr.push({ signal: 'MP',   direction: 'bear',    line: `spot ${dist.toFixed(0)} above MP ${mp} · gravity ↓` });
      else
        arr.push({ signal: 'MP',   direction: 'bull',    line: `spot ${Math.abs(dist).toFixed(0)} below MP ${mp} · gravity ↑` });
    }

    // PCR
    if (chain) {
      const p = chain.analytics.pcr.pcr;
      if (p == null) {
        // skip
      } else if (p >= 1.3)
        arr.push({ signal: 'PCR',  direction: 'bull',    line: `PCR ${p.toFixed(2)} · put-heavy · contrarian bullish` });
      else if (p < 0.7)
        arr.push({ signal: 'PCR',  direction: 'bear',    line: `PCR ${p.toFixed(2)} · call-heavy · contrarian bearish` });
      else
        arr.push({ signal: 'PCR',  direction: 'neutral', line: `PCR ${p.toFixed(2)} · balanced` });
    }

    // IV regime
    if (chain) {
      const r = chain.analytics.ivRegime.label;
      const v = chain.analytics.ivRegime.atmIV;
      if (r === 'low')
        arr.push({ signal: 'IV',   direction: 'neutral', line: `IV ${v?.toFixed(1) ?? '—'} · low · cheap premium · buy bias` });
      else if (r === 'high')
        arr.push({ signal: 'IV',   direction: 'neutral', line: `IV ${v?.toFixed(1) ?? '—'} · high · crush risk · sell bias` });
      else if (r === 'elevated')
        arr.push({ signal: 'IV',   direction: 'neutral', line: `IV ${v?.toFixed(1) ?? '—'} · elevated · cautious` });
      else
        arr.push({ signal: 'IV',   direction: 'neutral', line: `IV ${v?.toFixed(1) ?? '—'} · normal` });
    }

    return arr;
  });

  // Final read = directional alignment across non-neutral verdicts (Bias/VWAP/OR/MP/PCR).
  // IV is excluded from directional vote (it's an environment, not a direction).
  let finalRead = $derived.by(() => {
    const directional = verdicts.filter((v) => v.signal !== 'IV');
    const bull = directional.filter((v) => v.direction === 'bull').length;
    const bear = directional.filter((v) => v.direction === 'bear').length;
    const neutral = directional.filter((v) => v.direction === 'neutral').length;
    const total = directional.length || 1;
    const dominantN = Math.max(bull, bear);
    const side = bull > bear ? 'bull' : bear > bull ? 'bear' : 'none';

    let verdict: 'aligned' | 'leaning' | 'mixed' | 'conflicted';
    if (dominantN === total && side !== 'none')      verdict = 'aligned';
    else if (dominantN >= total - 1 && side !== 'none') verdict = 'leaning';
    else if (bull > 0 && bull === bear)               verdict = 'conflicted';
    else                                              verdict = 'mixed';

    return { bull, bear, neutral, side, verdict };
  });

  function dirCls(d: 'bull' | 'bear' | 'neutral'): string {
    if (d === 'bull') return 'text-accent-bull';
    if (d === 'bear') return 'text-accent-bear';
    return 'text-ink-muted';
  }
  function dirDot(d: 'bull' | 'bear' | 'neutral'): string {
    if (d === 'bull') return '▲';
    if (d === 'bear') return '▼';
    return '◆';
  }
</script>

<div class="card overflow-hidden"
     data-tip="Trade Decision Matrix — synthesizes 6 independent signals (multi-TF Bias, VWAP position, Opening Range position, Max Pain pull, PCR, IV regime) into a single read. ALIGNED = all directional signals agree (high conviction setup). LEANING = 1 dissenter (moderate). MIXED = 2 dissenters. CONFLICTED = even split (do not trade).">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Trade Decision Matrix</span>
    <span class="text-[10px] text-ink-dim">6 signals · synthesized</span>
    {#if finalRead}
      {@const fr = finalRead}
      <span class="ml-auto text-[10px] font-semibold uppercase tracking-wider"
            class:text-accent-bull={fr.verdict !== 'conflicted' && fr.side === 'bull'}
            class:text-accent-bear={fr.verdict !== 'conflicted' && fr.side === 'bear'}
            class:text-accent-warn={fr.verdict === 'conflicted'}
            class:text-ink-muted={fr.verdict === 'mixed'}>
        {#if fr.verdict === 'aligned'}
          ✔ ALIGNED {fr.side.toUpperCase()}
        {:else if fr.verdict === 'leaning'}
          → LEANING {fr.side.toUpperCase()}
        {:else if fr.verdict === 'conflicted'}
          ⚠ CONFLICTED · stand aside
        {:else}
          ◆ MIXED
        {/if}
      </span>
    {/if}
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !verdicts.length}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-x divide-y divide-line/40">
      {#each verdicts as v}
        <div class="px-3 py-2">
          <div class="flex items-center gap-1.5 mb-0.5">
            <span class="text-[10px] uppercase tracking-wider text-ink-dim">{v.signal}</span>
            <span class="text-[12px] {dirCls(v.direction)} font-bold ml-auto">{dirDot(v.direction)}</span>
          </div>
          <div class="text-[11px] {dirCls(v.direction)} font-medium leading-tight">{v.line}</div>
        </div>
      {/each}
    </div>

    {#if finalRead}
      {@const fr = finalRead}
      <div class="px-3 py-2 border-t border-line/40 text-[10px] flex items-center gap-3">
        <span class="text-ink-dim">Vote:</span>
        <span class="num text-accent-bull">{fr.bull} bull</span>
        <span class="text-ink-dim">·</span>
        <span class="num text-accent-bear">{fr.bear} bear</span>
        <span class="text-ink-dim">·</span>
        <span class="num text-ink-muted">{fr.neutral} neutral</span>
        <span class="ml-auto text-ink-dim italic">
          {#if fr.verdict === 'aligned'}
            high-conviction directional setup
          {:else if fr.verdict === 'leaning'}
            moderate conviction · size down or wait for one more signal
          {:else if fr.verdict === 'conflicted'}
            stand aside · range-bound conditions
          {:else}
            unclear · scalp only or pass
          {/if}
        </span>
      </div>
    {/if}
  {/if}
</div>
