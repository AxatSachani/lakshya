<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum } from '$lib/format';
  import type { ChainResp, Underlying } from '$lib/api/types';
  import Skeleton from './Skeleton.svelte';

  let { underlying }: { underlying: Underlying } = $props();

  let data = $state<ChainResp | null>(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  let tick = $derived($spots[underlying]);

  async function load() {
    try {
      data = await market.chain(underlying);
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 60_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  // ── Max Pain ────────────────────────────────────────────────────────
  let maxPain = $derived(data?.analytics.maxPain.strike ?? null);
  let mpDist = $derived.by(() => {
    if (data == null || tick?.ltp == null) return null;
    return tick.ltp - data.analytics.maxPain.strike;
  });
  let mpPct = $derived.by(() => {
    if (mpDist == null || !tick?.ltp) return null;
    return (mpDist / tick.ltp) * 100;
  });

  // ── PCR ─────────────────────────────────────────────────────────────
  let pcr = $derived(data?.analytics.pcr.pcr ?? null);
  // Standard intraday interpretation: high PCR = put-heavy = bullish (puts being bought as hedges, contrarian).
  // Low PCR = call-heavy = bearish (calls saturated, short-term).
  // 0.7..1.3 = neutral zone.
  let pcrLabel = $derived.by(() => {
    if (pcr == null) return { txt: '—', tone: 'neutral' };
    if (pcr >= 1.3) return { txt: 'bullish (put-heavy)', tone: 'bull' };
    if (pcr >= 0.7) return { txt: 'neutral', tone: 'neutral' };
    return { txt: 'bearish (call-heavy)', tone: 'bear' };
  });

  // ── ATM IV regime ───────────────────────────────────────────────────
  let atmIV = $derived(data?.analytics.ivRegime.atmIV ?? null);
  let ivLabel = $derived(data?.analytics.ivRegime.label ?? '—');
  let ivTone = $derived.by(() => {
    const l = ivLabel;
    if (l === 'low') return 'info';
    if (l === 'normal') return 'neutral';
    if (l === 'elevated') return 'warn';
    if (l === 'high') return 'bear';
    return 'neutral';
  });

  // ── Top OI change: biggest oiChange by magnitude on each side ───────
  // Positive = fresh buildup (writers or buyers adding).
  // Negative = unwinding (positions closing). Both are actionable.
  type OIMove = { strike: number; change: number };
  let topOI = $derived.by<{ topCE: OIMove | null; topPE: OIMove | null }>(() => {
    if (!data) return { topCE: null, topPE: null };
    let topCE: OIMove | null = null, topPE: OIMove | null = null;
    for (const row of data.rows) {
      const ceCh = row.CE?.oiChange ?? 0;
      const peCh = row.PE?.oiChange ?? 0;
      if (Math.abs(ceCh) > Math.abs(topCE?.change ?? 0)) topCE = { strike: row.strike, change: ceCh };
      if (Math.abs(peCh) > Math.abs(topPE?.change ?? 0)) topPE = { strike: row.strike, change: peCh };
    }
    return { topCE, topPE };
  });

  // Color the box border + tone label to convey signal direction
  function toneTextCls(t: string): string {
    if (t === 'bull') return 'text-accent-bull';
    if (t === 'bear') return 'text-accent-bear';
    if (t === 'warn') return 'text-accent-warn';
    if (t === 'info') return 'text-accent-info';
    return 'text-ink-muted';
  }

  function shortNum(n: number | null | undefined): string {
    if (n == null) return '—';
    if (Math.abs(n) >= 1e7) return (n / 1e7).toFixed(1) + 'Cr';
    if (Math.abs(n) >= 1e5) return (n / 1e5).toFixed(1) + 'L';
    if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(n);
  }
</script>

<div class="card overflow-hidden"
     data-tip="Options-market snapshot for this expiry. Max Pain = strike where option writers profit most. PCR (put/call ratio) — high = put-heavy (contrarian bullish), low = call-heavy (contrarian bearish). ATM IV regime classifies vol. Top OI Buildup = strikes seeing the biggest recent OI growth, where fresh positioning is happening.">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Options Snapshot</span>
    {#if data?.expiry}
      <span class="text-[10px] text-ink-dim">· expiry {data.expiry}</span>
    {/if}
    {#if data?.spot && data?.atm}
      <span class="text-[10px] text-ink-dim">· ATM {data.atm}</span>
    {/if}
    <span class="ml-auto tip-hint">i</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !data}
    <div class="p-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
      <Skeleton variant="card" h="52px" />
      <Skeleton variant="card" h="52px" />
      <Skeleton variant="card" h="52px" />
      <Skeleton variant="card" h="52px" />
    </div>
  {:else}
    <div class="grid grid-cols-2">
      <!-- MAX PAIN -->
      <div class="px-3 py-3 border-r border-b border-line/40">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Max Pain</div>
        <div class="num text-xl font-bold text-ink leading-tight mt-0.5">{maxPain ?? '—'}</div>
        {#if mpDist != null && mpPct != null}
          {@const isAbove = mpDist > 0}
          <div class="text-[10px] mt-0.5 {isAbove ? 'text-accent-bear' : 'text-accent-bull'} num">
            {isAbove ? '↑' : '↓'} {Math.abs(mpDist).toFixed(0)} pts
            <span class="text-ink-dim">({mpPct >= 0 ? '+' : ''}{mpPct.toFixed(2)}%)</span>
          </div>
          <div class="text-[10px] mt-0.5 text-ink-muted">
            {#if isAbove}
              spot above MP · gravity ↓
            {:else if mpDist < 0}
              spot below MP · gravity ↑
            {:else}
              spot at MP · pinned
            {/if}
          </div>
        {/if}
      </div>

      <!-- PCR -->
      <div class="px-3 py-3 border-b border-line/40">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">PCR</div>
        <div class="num text-xl font-bold text-ink leading-tight mt-0.5">
          {pcr != null ? pcr.toFixed(2) : '—'}
        </div>
        <div class="text-[10px] mt-0.5 {toneTextCls(pcrLabel.tone)} font-medium">{pcrLabel.txt}</div>
        {#if data.analytics.pcr.ceOI && data.analytics.pcr.peOI}
          <div class="text-[10px] mt-0.5 text-ink-dim num">
            CE {shortNum(data.analytics.pcr.ceOI)} · PE {shortNum(data.analytics.pcr.peOI)}
          </div>
        {/if}
      </div>

      <!-- ATM IV -->
      <div class="px-3 py-3 border-r border-line/40">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">ATM IV</div>
        <div class="num text-xl font-bold text-ink leading-tight mt-0.5">
          {atmIV != null ? atmIV.toFixed(2) : '—'}
        </div>
        <div class="text-[10px] mt-0.5 {toneTextCls(ivTone)} uppercase font-medium">{ivLabel}</div>
        <div class="text-[10px] mt-0.5 text-ink-muted">
          {#if ivLabel === 'low'}
            cheap premiums · buy bias
          {:else if ivLabel === 'high'}
            crush risk · sell bias
          {:else if ivLabel === 'elevated'}
            premium-rich · cautious
          {:else}
            balanced
          {/if}
        </div>
      </div>

      <!-- TOP OI CHANGE -->
      <div class="px-3 py-3">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Top OI Change</div>
        {#if topOI.topCE || topOI.topPE}
          <div class="space-y-0.5 mt-0.5">
            {#if topOI.topCE}
              {@const isBuildup = topOI.topCE.change > 0}
              <div class="flex items-center gap-1.5 text-[11px]">
                <span class="text-accent-bear text-[10px] font-semibold uppercase">CE</span>
                <span class="num font-bold text-ink">{topOI.topCE.strike}</span>
                <span class="text-[9px] uppercase text-ink-dim ml-auto">{isBuildup ? 'buildup' : 'unwind'}</span>
                <span class="num text-[10px] {isBuildup ? 'text-accent-bear' : 'text-ink-muted'}">
                  {isBuildup ? '+' : '−'}{shortNum(Math.abs(topOI.topCE.change))}
                </span>
              </div>
            {/if}
            {#if topOI.topPE}
              {@const isBuildup = topOI.topPE.change > 0}
              <div class="flex items-center gap-1.5 text-[11px]">
                <span class="text-accent-bull text-[10px] font-semibold uppercase">PE</span>
                <span class="num font-bold text-ink">{topOI.topPE.strike}</span>
                <span class="text-[9px] uppercase text-ink-dim ml-auto">{isBuildup ? 'buildup' : 'unwind'}</span>
                <span class="num text-[10px] {isBuildup ? 'text-accent-bull' : 'text-ink-muted'}">
                  {isBuildup ? '+' : '−'}{shortNum(Math.abs(topOI.topPE.change))}
                </span>
              </div>
            {/if}
          </div>
          <div class="text-[10px] mt-1 text-ink-muted leading-tight">
            {#if topOI.topCE && topOI.topPE && tick?.ltp}
              {@const ceBuild = topOI.topCE.change > 0}
              {@const peBuild = topOI.topPE.change > 0}
              {@const ceAbove = topOI.topCE.strike > tick.ltp}
              {@const peBelow = topOI.topPE.strike < tick.ltp}
              {#if !ceBuild && !peBuild}
                net unwinding · positions closing on both sides
              {:else if ceBuild && peBuild && ceAbove && peBelow}
                fresh writers defending range
              {:else if ceBuild && !ceAbove}
                fresh CE writers below spot · pressure ↓
              {:else if peBuild && !peBelow}
                fresh PE writers above spot · pressure ↑
              {:else if !ceBuild && ceAbove}
                CE unwinding above · resistance easing
              {:else if !peBuild && peBelow}
                PE unwinding below · support easing
              {:else}
                mixed positioning shifts
              {/if}
            {/if}
          </div>
        {:else}
          <div class="text-[11px] text-ink-dim mt-1">no OI activity</div>
        {/if}
      </div>
    </div>
  {/if}
</div>
