<script lang="ts">
  import { page } from '$app/stores';
  import { base } from '$app/paths';
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import type { StrikeSnapshot } from '$lib/api/types';

  import StrikeChart from '$lib/components/StrikeChart.svelte';
  import GreeksCard from '$lib/components/GreeksCard.svelte';
  import TargetSolver from '$lib/components/TargetSolver.svelte';

  let symbol = $derived($page.params.sym);
  let tf = $state('5');
  let snap: StrikeSnapshot | null = $state(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    try {
      snap = await market.strikeSnapshot(symbol);
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => { load(); pollTimer = setInterval(load, 20_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void symbol; load(); });
</script>

<div class="px-4 py-4 space-y-3">
  <!-- Header -->
  <div class="flex items-center gap-3 flex-wrap">
    <a class="text-ink-muted hover:text-ink text-sm"
       href="{base}/index/{(snap?.parsed.underlying || 'NIFTY').toLowerCase()}">←</a>
    <h1 class="text-lg font-semibold">{snap?.leg.symbol || symbol}</h1>
    {#if snap?.leg.ltp != null}
      <span class="num text-2xl text-ink">₹{fmtNum(snap.leg.ltp, 2)}</span>
    {/if}
    {#if snap}
      <span class="text-[11px] text-ink-dim">
        Strike <span class="num text-ink">{snap.parsed.strike}</span>
        · {snap.parsed.optionType}
        · exp {snap.expiry}
      </span>
    {/if}
    {#if err}
      <span class="text-[11px] text-accent-bear">err: {err}</span>
    {/if}
    {#if snap}
      <a class="ml-auto btn" href="{base}/scalper/{snap.parsed.underlying.toLowerCase()}">Scalper →</a>
    {/if}
  </div>

  <!-- Top: chart (2/3) + greeks (1/3) -->
  <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
    <div class="lg:col-span-2">
      <StrikeChart {symbol} bind:tf height={420} />
    </div>
    <GreeksCard {snap} />
  </div>

  <!-- Bottom: target solver + market context -->
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
    <TargetSolver {snap} />

    <div class="card card-pad space-y-3">
      <div class="text-xs uppercase tracking-wider text-ink-muted">Notes</div>
      <div class="text-[11px] text-ink-dim leading-relaxed space-y-2">
        <p>
          <span class="text-ink">Spot overlay</span> on the chart is the index futures
          (left axis). Watch for premium moves that don't correlate with spot —
          that's IV / OI flow.
        </p>
        <p>
          <span class="text-ink">Theta as %/day</span> shows daily decay. If your
          trade thesis needs more than 1–2 days to play out, theta will eat into
          target premium even if spot moves correctly.
        </p>
        <p>
          <span class="text-ink">Historical OI / IV time series</span> aren't
          available from Angel One's candle API. We will record ticks live in a
          follow-up phase and surface them here.
        </p>
      </div>
    </div>
  </div>
</div>
