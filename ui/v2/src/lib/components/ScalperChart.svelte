<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import {
    createChart, CrosshairMode, LineStyle, ColorType,
    type IChartApi, type ISeriesApi, type Time, type CandlestickData
  } from 'lightweight-charts';
  import { market } from '$lib/api/market';
  import { crosshair } from '$lib/stores/crosshair';
  import type { Candle } from '$lib/api/types';

  // Either kind: "option" (strike symbol like NIFTY-16JUN2026-23250-CE) or
  // "index" (underlying like NIFTY — fetches futures candles).
  let {
    kind,
    target,             // option symbol OR underlying
    paneId,
    tf,
    accent = '#26d782',
    height = 320,
    focused = false
  }: {
    kind: 'option' | 'index';
    target: string;
    paneId: string;
    tf: string;
    accent?: string;
    height?: number;
    focused?: boolean;
  } = $props();

  let el: HTMLDivElement;
  let chart: IChartApi | null = null;
  let series: ISeriesApi<'Candlestick'> | null = null;
  let bars: Candle[] = $state([]);
  let lastBar = $derived(bars.at(-1));
  let err = $state<string | null>(null);
  let loading = $state(false);
  let pollTimer: ReturnType<typeof setInterval>;
  let unsub: (() => void) | null = null;

  async function load() {
    loading = true;
    try {
      if (kind === 'option') {
        const r = await market.strikeCandles(target, tf);
        bars = r.optionBars;
      } else {
        const r = await market.candles(target, tf);
        bars = r.bars;
      }
      err = null;
      _render();
    } catch (e) {
      err = (e as Error).message;
      bars = [];
    } finally {
      loading = false;
    }
  }

  function _render() {
    if (!series) return;
    const data: CandlestickData[] = bars.map((b) => ({
      time: b.time as Time, open: b.open, high: b.high, low: b.low, close: b.close
    }));
    series.setData(data);
    chart?.timeScale().fitContent();
  }

  function setupChart() {
    chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#5e6877',
        fontSize: 10,
        fontFamily: 'ui-monospace, Menlo, monospace',
        attributionLogo: false
      },
      grid: {
        vertLines: { color: '#161b24', style: LineStyle.Solid },
        horzLines: { color: '#161b24', style: LineStyle.Solid }
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#5aa9ff', style: LineStyle.Dashed, width: 1 },
        horzLine: { color: '#5aa9ff', style: LineStyle.Dashed, width: 1 }
      },
      rightPriceScale: { borderColor: '#222a37' },
      timeScale: { borderColor: '#222a37', timeVisible: true, secondsVisible: false }
    });
    series = chart.addCandlestickSeries({
      upColor: '#26d782', borderUpColor: '#26d782', wickUpColor: '#26d782',
      downColor: '#ff5577', borderDownColor: '#ff5577', wickDownColor: '#ff5577'
    });

    // Publish our crosshair to the shared store, so other panes can mirror it.
    chart.subscribeCrosshairMove((param) => {
      const t = param.time as number | undefined;
      if (t == null) return;
      crosshair.set({ time: t, source: paneId });
    });
  }

  // Find the bar at-or-before a target time so setCrosshairPosition has a price
  // to anchor on the other panes.
  function closeAt(time: number): number | null {
    if (!bars.length) return null;
    let lo = 0, hi = bars.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time <= time) { idx = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return idx >= 0 ? bars[idx].close : null;
  }

  onMount(() => {
    setupChart();
    load();
    pollTimer = setInterval(load, 30_000);
    const ro = new ResizeObserver(() => { if (chart && el) chart.applyOptions({ width: el.clientWidth }); });
    ro.observe(el);

    unsub = crosshair.subscribe(({ time, source }) => {
      if (!chart || !series) return;
      if (source === paneId) return; // don't echo back
      if (time == null) {
        chart.clearCrosshairPosition();
        return;
      }
      const price = closeAt(time);
      if (price == null) return;
      try { chart.setCrosshairPosition(price, time as Time, series); } catch { /* ignore */ }
    });

    return () => { ro.disconnect(); unsub?.(); };
  });

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer);
    unsub?.();
    try { chart?.remove(); } catch { /* ignore */ }
  });

  $effect(() => {
    void target; void tf;
    if (chart) load();
  });

  function fmt(n: number | undefined | null) {
    if (n == null) return '—';
    return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
</script>

<div class={`card overflow-hidden ${focused ? 'ring-1 ring-accent-info/50' : ''}`}>
  <!-- Header (no TF picker — TF is shared across all 3 panes) -->
  <div class="px-2 py-1.5 border-b border-line flex items-center gap-2 text-[10px]">
    <span class="uppercase tracking-wider text-ink-muted">{kind === 'option' ? target.split('-')[3] + ' ' + target.split('-')[2] : target}</span>
    {#if lastBar}
      <span class="num text-ink ml-auto" style={`color: ${accent}`}>{fmt(lastBar.close)}</span>
      {#if bars.length >= 2}
        {@const chg = lastBar.close - bars[0].open}
        {@const pct = (chg / bars[0].open) * 100}
        <span class={`text-[10px] num ${chg >= 0 ? 'text-accent-bull' : 'text-accent-bear'}`}>
          {chg >= 0 ? '+' : ''}{pct.toFixed(2)}%
        </span>
      {/if}
    {/if}
  </div>
  {#if err}<div class="p-2 text-[10px] text-accent-bear">{err}</div>{/if}
  <div bind:this={el} style="height: {height}px;" class="relative">
    {#if loading && !bars.length}
      <div class="absolute inset-0 flex items-center justify-center text-[10px] text-ink-dim">loading…</div>
    {/if}
  </div>
</div>
