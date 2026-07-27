<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { spots } from '$lib/stores/feed';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import Sparkline from './Sparkline.svelte';
  import RefreshTimer from './RefreshTimer.svelte';
  import { marketStatus } from '$lib/stores/marketHours';

  let bars: Array<{ time: number; close: number }> = $state([]);
  let err = $state<string | null>(null);
  let lastAt = $state<number | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  const POLL_MS = 60_000;

  let vix = $derived($spots['INDIAVIX']);

  // Regime buckets — same thresholds as optionChain.computeIVRegime so the
  // dashboard language matches what the scanner uses internally.
  let regime = $derived.by(() => {
    const v = vix?.ltp;
    if (v == null) return { label: '—', tone: 'neutral' as const, color: '#8b96a8' };
    if (v < 11) return { label: 'low', tone: 'info' as const, color: '#5aa9ff' };
    if (v < 16) return { label: 'normal', tone: 'neutral' as const, color: '#8b96a8' };
    if (v < 22) return { label: 'elevated', tone: 'warn' as const, color: '#ffaa33' };
    return { label: 'high', tone: 'bear' as const, color: '#ff5577' };
  });

  async function load() {
    try {
      const r = await market.candles('INDIAVIX', '5', true);
      bars = r.bars.map((b) => ({ time: b.time, close: b.close }));
      lastAt = Date.now();
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => {
    load();
    pollTimer = setInterval(() => { if ($marketStatus.open) load(); }, POLL_MS);
  });
  onDestroy(() => clearInterval(pollTimer));

  let up = $derived((vix?.changePct ?? 0) >= 0);
</script>

<div class="card card-pad">
  <div class="flex items-baseline justify-between">
    <div class="flex items-center gap-2">
      <div class="text-xs uppercase tracking-wider text-ink-muted">India VIX</div>
      <span class="pill pill-{regime.tone === 'info' ? 'info' : regime.tone === 'warn' ? 'warn' : regime.tone === 'bear' ? 'bear' : 'neutral'}">{regime.label}</span>
    </div>
    <div class={`text-xs num ${up ? 'text-accent-bear' : 'text-accent-bull'}`}>
      {fmtPct(vix?.changePct)}
    </div>
  </div>

  <div class="flex items-baseline gap-3 mt-1">
    <div class="num text-3xl leading-tight">{fmtNum(vix?.ltp)}</div>
    <div class="text-xs text-ink-dim">
      {vix?.changePoints != null ? `${vix.changePoints >= 0 ? '+' : ''}${fmtNum(vix.changePoints)}` : ''}
    </div>
  </div>

  <div class="mt-3">
    {#if err && !bars.length}
      <div class="h-[56px] rounded bg-bg-700/30 flex items-center justify-center text-[10px] text-ink-dim">history loading…</div>
    {:else}
      <Sparkline {bars} color={regime.color} height={56} />
    {/if}
  </div>

  <div class="flex items-center justify-between mt-2">
    <div class="text-[10px] text-ink-dim leading-relaxed flex-1 pr-2">
      Up VIX → premium expanding · option buyers favored.
    </div>
    <RefreshTimer {lastAt} intervalMs={POLL_MS} compact />
  </div>
</div>
