<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum } from '$lib/format';
  import { camarillaPivots, weeklyPivots, monthlyPivots } from '$lib/indexCalc';
  import type { CandleResp, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let daily = $state<CandleResp | null>(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  let tick = $derived($spots[underlying]);
  let spot = $derived(tick?.ltp ?? null);

  async function load() {
    try { daily = await market.candles(underlying, 'D', true); err = null; }
    catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 120_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  let cam = $derived(daily ? camarillaPivots(daily.bars) : null);
  let wk  = $derived(daily ? weeklyPivots(daily.bars)  : null);
  let mo  = $derived(daily ? monthlyPivots(daily.bars) : null);
</script>

<div class="card overflow-hidden"
     data-tip="Alternative pivot systems that reveal what classic floor pivots miss. Camarilla H3/L3 = high-probability intraday reversal levels; H4/L4 = breakout triggers. Weekly and Monthly pivots give higher-timeframe reference — helps you see whether today's move is meaningful in the bigger picture.">
  <div class="px-3 py-2 border-b border-line">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Pivot Systems</span>
    <span class="text-[10px] text-ink-dim ml-2">Camarilla · Weekly · Monthly</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !daily}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-line/40">

      <!-- Camarilla -->
      <div class="px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-cyan-300 font-semibold mb-1.5">Camarilla</div>
        <div class="text-[9px] text-ink-dim mb-1.5">H3/L3 = reversal · H4/L4 = breakout</div>
        {#if cam}
          <table class="w-full text-[11px] num">
            <tbody>
              {#each [
                ['H4', cam.h4, 'breakout'],
                ['H3', cam.h3, 'reversal'],
                ['H2', cam.h2, ''],
                ['H1', cam.h1, ''],
                ['L1', cam.l1, ''],
                ['L2', cam.l2, ''],
                ['L3', cam.l3, 'reversal'],
                ['L4', cam.l4, 'breakout']
              ] as row}
                {@const isKey = row[2] !== ''}
                {@const isRes = String(row[0]).startsWith('H')}
                <tr class="border-t border-line/30 first:border-0 {isKey ? 'bg-cyan-500/5' : ''}">
                  <td class="py-1 pl-1 {isRes ? 'text-accent-bear' : 'text-accent-bull'} {isKey ? 'font-bold' : ''}">{row[0]}</td>
                  <td class="py-1 text-right text-ink {isKey ? 'font-semibold' : ''}">{fmtNum(row[1] as number, 2)}</td>
                  <td class="py-1 text-right pr-1 text-[9px] text-ink-dim uppercase">{row[2]}</td>
                </tr>
              {/each}
            </tbody>
          </table>
          <div class="mt-2 text-[10px] text-ink-dim">
            basis: prev {cam.basis.date} · range {(cam.basis.high - cam.basis.low).toFixed(1)} pts
          </div>
        {/if}
      </div>

      <!-- Weekly -->
      <div class="px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-fuchsia-300 font-semibold mb-1.5">Weekly Pivots</div>
        <div class="text-[9px] text-ink-dim mb-1.5">from last completed week</div>
        {#if wk}
          <table class="w-full text-[11px] num">
            <tbody>
              {#each [
                ['R3', wk.r3, 'text-accent-bear'],
                ['R2', wk.r2, 'text-accent-bear/80'],
                ['R1', wk.r1, 'text-accent-bear/60'],
                ['PP', wk.pp, 'text-fuchsia-300 font-bold'],
                ['S1', wk.s1, 'text-accent-bull/60'],
                ['S2', wk.s2, 'text-accent-bull/80'],
                ['S3', wk.s3, 'text-accent-bull']
              ] as row}
                {@const near = spot != null && Math.abs((row[1] as number) - spot) / spot < 0.003}
                <tr class="border-t border-line/30 first:border-0 {near ? 'bg-fuchsia-500/8' : ''}">
                  <td class="py-1 pl-1 {row[2]}">{row[0]}</td>
                  <td class="py-1 text-right text-ink">{fmtNum(row[1] as number, 2)}</td>
                  {#if spot != null}
                    <td class="py-1 text-right pr-1 text-[9px] num text-ink-dim">
                      {((row[1] as number) - spot).toFixed(0)}
                    </td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
          <div class="mt-2 text-[10px] text-ink-dim">
            basis: {wk.basis.date}
          </div>
        {:else}
          <div class="text-[10px] text-ink-dim">need ≥ 6 daily bars</div>
        {/if}
      </div>

      <!-- Monthly -->
      <div class="px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider text-rose-300 font-semibold mb-1.5">Monthly Pivots</div>
        <div class="text-[9px] text-ink-dim mb-1.5">from last completed month</div>
        {#if mo}
          <table class="w-full text-[11px] num">
            <tbody>
              {#each [
                ['R3', mo.r3, 'text-accent-bear'],
                ['R2', mo.r2, 'text-accent-bear/80'],
                ['R1', mo.r1, 'text-accent-bear/60'],
                ['PP', mo.pp, 'text-rose-300 font-bold'],
                ['S1', mo.s1, 'text-accent-bull/60'],
                ['S2', mo.s2, 'text-accent-bull/80'],
                ['S3', mo.s3, 'text-accent-bull']
              ] as row}
                {@const near = spot != null && Math.abs((row[1] as number) - spot) / spot < 0.005}
                <tr class="border-t border-line/30 first:border-0 {near ? 'bg-rose-500/8' : ''}">
                  <td class="py-1 pl-1 {row[2]}">{row[0]}</td>
                  <td class="py-1 text-right text-ink">{fmtNum(row[1] as number, 2)}</td>
                  {#if spot != null}
                    <td class="py-1 text-right pr-1 text-[9px] num text-ink-dim">
                      {((row[1] as number) - spot).toFixed(0)}
                    </td>
                  {/if}
                </tr>
              {/each}
            </tbody>
          </table>
          <div class="mt-2 text-[10px] text-ink-dim">
            basis: {mo.basis.date}
          </div>
        {:else}
          <div class="text-[10px] text-ink-dim">need ≥ 10 daily bars</div>
        {/if}
      </div>

    </div>
  {/if}
</div>
