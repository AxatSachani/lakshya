<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum } from '$lib/format';
  import { vwapBands } from '$lib/indexCalc';
  import type { CandleResp, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let intraday = $state<CandleResp | null>(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  let tick = $derived($spots[underlying]);
  let spot = $derived(tick?.ltp ?? null);

  async function load() {
    try { intraday = await market.candles(underlying, '5', true); err = null; }
    catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  let vb = $derived(intraday ? vwapBands(intraday.bars) : null);

  // Where spot sits in σ units
  let sigmaZ = $derived.by(() => {
    if (vb == null || spot == null || vb.sigma === 0) return null;
    return (spot - vb.vwap) / vb.sigma;
  });

  // Interpret zone
  let interpretation = $derived.by(() => {
    if (sigmaZ == null) return null;
    const z = sigmaZ;
    if (z >= 2)  return { txt: 'Stretched above +2σ — mean-revert setup', tone: 'bear' };
    if (z >= 1)  return { txt: 'Above +1σ — extended, watch for exhaustion', tone: 'warn' };
    if (z >= 0.3) return { txt: 'Between VWAP and +1σ — normal buy zone', tone: 'bull' };
    if (z >= -0.3) return { txt: 'At VWAP — fair value / decision point', tone: 'neutral' };
    if (z >= -1)  return { txt: 'Between VWAP and −1σ — normal sell zone', tone: 'bear' };
    if (z >= -2)  return { txt: 'Below −1σ — extended, watch for exhaustion', tone: 'warn' };
    return { txt: 'Stretched below −2σ — mean-revert setup', tone: 'bull' };
  });

  function toneCls(t: string): string {
    if (t === 'bull') return 'text-accent-bull';
    if (t === 'bear') return 'text-accent-bear';
    if (t === 'warn') return 'text-accent-warn';
    return 'text-ink-muted';
  }

  // Position within the -2σ..+2σ band (0..100%)
  let bandPct = $derived.by(() => {
    if (vb == null || spot == null || vb.sigma === 0) return null;
    const lo = vb.lower2, hi = vb.upper2;
    if (hi === lo) return 50;
    return Math.max(0, Math.min(100, ((spot - lo) / (hi - lo)) * 100));
  });
</script>

<div class="card overflow-hidden"
     data-tip="Anchored VWAP with ±1σ and ±2σ standard-deviation bands. VWAP = intraday fair value. Bands show statistical range of typical prices. Between ±1σ = normal action. Beyond ±2σ (stretched) = mean-reversion setup — price rarely stays there. Uses volume weighting when available, otherwise falls back to equal-weighted typical prices.">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2">
    <span class="text-xs uppercase tracking-wider text-ink-muted">VWAP Bands</span>
    <span class="text-[10px] text-ink-dim">σ = intraday volatility {vb && !vb.usedVolume ? '· unweighted' : ''}</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !vb || spot == null}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="p-3 space-y-2.5">
      <!-- Header: spot, VWAP, σ position -->
      <div class="flex items-baseline justify-between gap-2 flex-wrap">
        <div>
          <div class="text-[10px] uppercase text-ink-dim">Spot vs VWAP</div>
          <div class="num text-lg font-bold {spot >= vb.vwap ? 'text-accent-bull' : 'text-accent-bear'}">
            {spot >= vb.vwap ? '+' : ''}{(spot - vb.vwap).toFixed(1)}
            <span class="text-[10px] font-normal text-ink-muted">
              ({((spot - vb.vwap) / vb.vwap * 100).toFixed(2)}%)
            </span>
          </div>
        </div>
        <div class="text-right">
          <div class="text-[10px] uppercase text-ink-dim">σ Position</div>
          <div class="num text-lg font-bold {sigmaZ != null && Math.abs(sigmaZ) >= 2 ? 'text-accent-warn' : (sigmaZ ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
            {sigmaZ != null ? (sigmaZ >= 0 ? '+' : '') + sigmaZ.toFixed(2) + 'σ' : '—'}
          </div>
        </div>
      </div>

      <!-- Visual band with spot marker -->
      <div class="relative h-4 rounded-full overflow-hidden bg-bg-700/40">
        <!-- Gradient reflecting -2σ..0..+2σ -->
        <div class="absolute inset-0" style="background: linear-gradient(to right,
          rgba(255,170,51,0.35) 0%,
          rgba(255,85,119,0.15) 15%,
          rgba(94,104,119,0.05) 45%,
          rgba(94,104,119,0.05) 55%,
          rgba(38,215,130,0.15) 85%,
          rgba(255,170,51,0.35) 100%);"></div>
        <!-- Midline (VWAP) -->
        <div class="absolute top-0 bottom-0 w-px bg-accent-warn" style="left:50%"></div>
        <!-- Spot marker -->
        {#if bandPct != null}
          <div class="absolute top-0 bottom-0 w-1 bg-accent-info rounded-full"
               style="left: calc({bandPct.toFixed(1)}% - 2px); box-shadow: 0 0 4px rgba(90,169,255,0.6);"></div>
        {/if}
      </div>
      <div class="flex justify-between text-[9px] num text-ink-dim -mt-1">
        <span>−2σ</span><span>−1σ</span><span class="text-accent-warn">VWAP</span><span>+1σ</span><span>+2σ</span>
      </div>

      <!-- Band table -->
      <table class="w-full text-[11px] num">
        <tbody>
          {#each [
            ['+2σ',  vb.upper2, 'text-accent-warn'],
            ['+1σ',  vb.upper1, 'text-accent-bear/70'],
            ['VWAP', vb.vwap,   'text-accent-warn font-bold'],
            ['−1σ',  vb.lower1, 'text-accent-bull/70'],
            ['−2σ',  vb.lower2, 'text-accent-warn']
          ] as row}
            {@const near = spot != null && Math.abs((row[1] as number) - spot) / spot < 0.001}
            <tr class="border-t border-line/30 first:border-0 {near ? 'bg-accent-info/10' : ''}">
              <td class="py-1 pl-1 {row[2]}">{row[0]}</td>
              <td class="py-1 text-right text-ink">{fmtNum(row[1] as number, 2)}</td>
              <td class="py-1 pr-1 text-right text-[10px] num text-ink-dim">
                {((row[1] as number) - spot).toFixed(1)}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>

      <!-- Interpretation -->
      {#if interpretation}
        <div class="rounded-md bg-bg-700/40 px-2.5 py-1.5 text-[11px] {toneCls(interpretation.tone)} font-medium">
          {interpretation.txt}
        </div>
      {/if}

      <!-- σ width context -->
      <div class="text-[10px] text-ink-dim leading-tight">
        1σ width: <span class="num text-ink">{fmtNum(vb.sigma, 1)} pts</span>
        <span class="mx-1">·</span>
        Band range: <span class="num text-ink">{fmtNum(vb.upper2 - vb.lower2, 1)} pts</span>
        <span class="mx-1">·</span>
        wider band = higher intraday volatility
      </div>
    </div>
  {/if}
</div>
