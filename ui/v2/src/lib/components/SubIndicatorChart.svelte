<script lang="ts">
  // Chart 7 — small sub-indicator chart (RSI or MACD) that stacks under
  // the main IndexChart. Its own lightweight-charts instance; visible
  // time-range synced to the main chart via subscribeVisibleTimeRangeChange
  // hooks on both sides.

  import { onMount, onDestroy } from 'svelte';
  import {
    createChart, LineStyle, ColorType,
    type IChartApi, type ISeriesApi, type Time, type LineData, type HistogramData,
    type LogicalRange, type IRange
  } from 'lightweight-charts';
  import type { Candle } from '$lib/api/types';

  let { bars, type, height = 100, syncedRange = null, onVisibleRangeChange = () => {} }: {
    bars: Candle[];
    type: 'RSI' | 'MACD';
    height?: number;
    syncedRange?: IRange<Time> | null;
    onVisibleRangeChange?: (r: IRange<Time> | null) => void;
  } = $props();

  let el: HTMLDivElement;
  let chart: IChartApi | null = null;
  let series1: ISeriesApi<'Line'> | null = null;    // RSI or MACD line
  let series2: ISeriesApi<'Line'> | null = null;    // MACD signal line
  let hist:    ISeriesApi<'Histogram'> | null = null; // MACD histogram
  let _selfMoving = false;   // guard against sync feedback loop

  // Indicators
  function rsi(closes: number[], period = 14): (number | null)[] {
    const out: (number | null)[] = new Array(closes.length).fill(null);
    if (closes.length < period + 1) return out;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) gains += d; else losses -= d;
    }
    let avgG = gains / period, avgL = losses / period;
    out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
      avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
      out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
  }
  function ema(values: (number | null)[], period: number): (number | null)[] {
    const out: (number | null)[] = new Array(values.length).fill(null);
    let started = false, e = 0;
    const k = 2 / (period + 1);
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v == null) continue;
      if (!started) { e = v; started = true; out[i] = e; continue; }
      e = v * k + e * (1 - k); out[i] = e;
    }
    return out;
  }
  function macd(closes: number[]): { macd: (number | null)[]; signal: (number | null)[]; hist: (number | null)[] } {
    const e12 = ema(closes.map((v) => v as number | null), 12);
    const e26 = ema(closes.map((v) => v as number | null), 26);
    const line = closes.map((_, i) => (e12[i] != null && e26[i] != null) ? (e12[i]! - e26[i]!) : null);
    const sig = ema(line, 9);
    const h = closes.map((_, i) => (line[i] != null && sig[i] != null) ? (line[i]! - sig[i]!) : null);
    return { macd: line, signal: sig, hist: h };
  }

  function toLine(bars: Candle[], arr: (number | null)[]): LineData[] {
    return bars.map((b, i) => ({ time: b.time as Time, value: arr[i] }))
      .filter((p) => p.value != null) as LineData[];
  }

  function setupChart() {
    chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#8b96a8',
        fontSize: 10,
        fontFamily: 'ui-monospace, Menlo, monospace',
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: '#161b24', style: LineStyle.Solid },
        horzLines: { color: '#161b24', style: LineStyle.Solid },
      },
      rightPriceScale: { borderColor: '#222a37' },
      timeScale: { borderColor: '#222a37', timeVisible: true, secondsVisible: false },
    });
    if (type === 'RSI') {
      series1 = chart.addLineSeries({ color: '#a48cff', lineWidth: 1, priceLineVisible: false, lastValueVisible: true, title: 'RSI14' });
      // 30 / 70 reference lines via price lines
      series1.createPriceLine({ price: 70, color: 'rgba(255,85,119,0.4)', lineWidth: 1, lineStyle: LineStyle.Dashed, title: '70' });
      series1.createPriceLine({ price: 30, color: 'rgba(38,215,130,0.4)', lineWidth: 1, lineStyle: LineStyle.Dashed, title: '30' });
      series1.createPriceLine({ price: 50, color: 'rgba(139,150,168,0.3)', lineWidth: 1, lineStyle: LineStyle.Dotted, title: '50' });
    } else {
      hist    = chart.addHistogramSeries({ color: 'rgba(38,215,130,0.55)', priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
      series1 = chart.addLineSeries({ color: '#5aa9ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: true, title: 'MACD' });
      series2 = chart.addLineSeries({ color: '#ffaa33', lineWidth: 1, priceLineVisible: false, lastValueVisible: true, title: 'Signal' });
    }

    // Sync visible range up to parent
    chart.timeScale().subscribeVisibleTimeRangeChange((r) => {
      if (_selfMoving) return;
      onVisibleRangeChange(r);
    });
  }

  function render() {
    if (!chart || !bars?.length) return;
    const closes = bars.map((b) => b.close);
    if (type === 'RSI') {
      series1?.setData(toLine(bars, rsi(closes, 14)));
    } else {
      const m = macd(closes);
      series1?.setData(toLine(bars, m.macd));
      series2?.setData(toLine(bars, m.signal));
      const h: HistogramData[] = bars.map((b, i) => {
        const v = m.hist[i];
        if (v == null) return null as unknown as HistogramData;
        return {
          time: b.time as Time,
          value: v,
          color: v >= 0 ? 'rgba(38,215,130,0.5)' : 'rgba(255,85,119,0.5)',
        };
      }).filter(Boolean) as HistogramData[];
      hist?.setData(h);
    }
  }

  onMount(() => {
    setupChart();
    render();
    const ro = new ResizeObserver(() => { if (chart && el) chart.applyOptions({ width: el.clientWidth }); });
    ro.observe(el);
    return () => ro.disconnect();
  });
  onDestroy(() => { try { chart?.remove(); } catch { /* */ } });

  // Rerender on bars change
  $effect(() => { void bars; if (chart) render(); });

  // Apply synced visible range coming from the main chart.
  $effect(() => {
    if (!chart || !syncedRange) return;
    _selfMoving = true;
    try { chart.timeScale().setVisibleRange(syncedRange); } catch { /* */ }
    queueMicrotask(() => { _selfMoving = false; });
  });
</script>

<div class="border-t border-line/40">
  <div bind:this={el} style="height: {height}px;" class="relative"></div>
</div>
