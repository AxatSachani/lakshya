<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import {
    createChart, CrosshairMode, LineStyle, ColorType,
    type IChartApi, type ISeriesApi, type Time, type CandlestickData, type LineData
  } from 'lightweight-charts';
  import { market } from '$lib/api/market';
  import type { StrikeCandles } from '$lib/api/types';

  let {
    symbol,
    tf = $bindable('5'),
    height = 400
  }: {
    symbol: string;
    tf?: string;
    height?: number;
  } = $props();

  const TFS: { id: string; label: string }[] = [
    { id: '1',  label: '1m' },
    { id: '5',  label: '5m' },
    { id: '15', label: '15m' },
    { id: '60', label: '1H' }
  ];

  let el: HTMLDivElement;
  let chart: IChartApi | null = null;
  let optSeries: ISeriesApi<'Candlestick'> | null = null;
  let spotSeries: ISeriesApi<'Line'> | null = null;
  let resp: StrikeCandles | null = $state(null);
  let err = $state<string | null>(null);
  let loading = $state(false);
  let pollTimer: ReturnType<typeof setInterval>;

  async function load() {
    loading = true;
    try {
      resp = await market.strikeCandles(symbol, tf);
      err = null;
      _render();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  function _render() {
    if (!optSeries || !spotSeries || !resp) return;
    const opts: CandlestickData[] = resp.optionBars.map((b) => ({
      time: b.time as Time, open: b.open, high: b.high, low: b.low, close: b.close
    }));
    optSeries.setData(opts);

    const spotLine: LineData[] = resp.spotBars.map((b) => ({
      time: b.time as Time, value: b.close
    }));
    spotSeries.setData(spotLine);

    chart?.timeScale().fitContent();
  }

  function setupChart() {
    chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#8b96a8',
        fontSize: 11,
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
      rightPriceScale: { borderColor: '#222a37', title: 'Premium', visible: true },
      leftPriceScale:  { borderColor: '#222a37', title: 'Spot', visible: true },
      timeScale: { borderColor: '#222a37', timeVisible: true, secondsVisible: false }
    });

    optSeries = chart.addCandlestickSeries({
      upColor: '#26d782', borderUpColor: '#26d782', wickUpColor: '#26d782',
      downColor: '#ff5577', borderDownColor: '#ff5577', wickDownColor: '#ff5577',
      priceScaleId: 'right'
    });
    spotSeries = chart.addLineSeries({
      color: '#a48cff', lineWidth: 1, lineStyle: LineStyle.Solid,
      priceLineVisible: false, lastValueVisible: false,
      priceScaleId: 'left',
      title: 'Spot'
    });
  }

  onMount(() => {
    setupChart();
    load();
    pollTimer = setInterval(load, 30_000);
    const ro = new ResizeObserver(() => { if (chart && el) chart.applyOptions({ width: el.clientWidth }); });
    ro.observe(el);
    return () => ro.disconnect();
  });

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer);
    try { chart?.remove(); } catch { /* ignore */ }
  });

  $effect(() => { void tf; void symbol; if (chart) load(); });
</script>

<div class="card">
  <div class="flex items-center gap-2 px-3 py-2 border-b border-line">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Strike Chart</span>
    <span class="text-[10px] text-ink-dim">{resp?.leg.symbol || symbol}</span>
    <div class="ml-auto flex items-center gap-1">
      {#each TFS as t}
        <button
          class="px-2 py-0.5 text-[11px] rounded {tf === t.id ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink'}"
          onclick={() => (tf = t.id)}
        >{t.label}</button>
      {/each}
    </div>
  </div>
  {#if err}
    <div class="p-4 text-[11px] text-accent-bear">chart error: {err}</div>
  {/if}
  <div bind:this={el} style="height: {height}px;" class="relative">
    {#if loading && !resp}
      <div class="absolute inset-0 flex items-center justify-center text-xs text-ink-dim">loading…</div>
    {/if}
  </div>
  <div class="px-3 py-1.5 border-t border-line flex items-center gap-4 text-[10px] text-ink-dim">
    <span><span class="inline-block w-3 h-1.5 align-middle mr-1 bg-accent-bull"></span>Premium (candles, right axis)</span>
    <span><span class="inline-block w-3 h-1.5 align-middle mr-1" style="background:#a48cff"></span>Spot (line, left axis)</span>
    {#if resp?.optionBars?.length}<span class="ml-auto">{resp.optionBars.length} bars</span>{/if}
  </div>
</div>
