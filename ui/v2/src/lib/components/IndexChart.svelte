<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import {
    createChart, CrosshairMode, LineStyle, ColorType,
    type IChartApi, type ISeriesApi, type IPriceLine, type Time, type CandlestickData, type LineData
  } from 'lightweight-charts';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { floorPivots, openingRange } from '$lib/indexCalc';
  import type { CandleResp, Candle, Underlying } from '$lib/api/types';

  let {
    underlying,
    tf = $bindable('5'),
    height = 420,
    cash = $bindable(false),
    enableOverlays = false
  }: {
    underlying: string;
    tf?: string;
    height?: number;
    cash?: boolean;
    enableOverlays?: boolean;
  } = $props();

  const TFS: { id: string; label: string }[] = [
    { id: '1',  label: '1m' },
    { id: '5',  label: '5m' },
    { id: '15', label: '15m' },
    { id: '30', label: '30m' },
    { id: '60', label: '1H' },
    { id: 'D',  label: 'D'  }
  ];

  let el: HTMLDivElement;
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<'Candlestick'> | null = null;
  let ema20Series: ISeriesApi<'Line'> | null = null;
  let ema50Series: ISeriesApi<'Line'> | null = null;
  let vwapSeries: ISeriesApi<'Line'> | null = null;
  let resp: CandleResp | null = $state(null);
  let err = $state<string | null>(null);
  let loading = $state(false);
  let pollTimer: ReturnType<typeof setInterval>;

  // Overlay state — toggleable price lines drawn on the candleSeries.
  // Only fetched/computed when enableOverlays is true.
  let overlayDaily = $state<Candle[]>([]);
  let showPivots = $state(true);
  let showPrevDay = $state(true);
  let showOR = $state(true);
  let pivotLines: IPriceLine[] = [];
  let prevLines: IPriceLine[] = [];
  let orLines: IPriceLine[] = [];

  async function loadDaily() {
    try {
      const r = await market.candles(underlying, 'D', false);
      overlayDaily = r.bars;
    } catch { overlayDaily = []; }
  }
  function clearLines(arr: IPriceLine[]) {
    if (!candleSeries) return;
    for (const l of arr) {
      try { candleSeries.removePriceLine(l); } catch { /* ignore */ }
    }
    arr.length = 0;
  }
  function applyOverlays() {
    if (!enableOverlays || !candleSeries) return;
    clearLines(pivotLines); clearLines(prevLines); clearLines(orLines);

    if (showPivots && overlayDaily.length) {
      const p = floorPivots(overlayDaily);
      if (p) {
        const items: [string, number, string, LineStyle][] = [
          ['R3', p.r3, '#ff5577', LineStyle.Dotted],
          ['R2', p.r2, '#ff7788', LineStyle.Dotted],
          ['R1', p.r1, '#ffa0b0', LineStyle.Dotted],
          ['PP', p.pp, '#a0aabb', LineStyle.Solid],
          ['S1', p.s1, '#a0ffcc', LineStyle.Dotted],
          ['S2', p.s2, '#66ddaa', LineStyle.Dotted],
          ['S3', p.s3, '#26d782', LineStyle.Dotted],
        ];
        for (const [title, price, color, style] of items) {
          pivotLines.push(candleSeries.createPriceLine({
            price, color, lineWidth: 1, lineStyle: style, title, axisLabelVisible: true
          }));
        }
      }
    }

    if (showPrevDay && overlayDaily.length >= 2) {
      const prev = overlayDaily[overlayDaily.length - 2];
      const items: [string, number][] = [['PDH', prev.high], ['PDL', prev.low], ['PDC', prev.close]];
      for (const [title, price] of items) {
        prevLines.push(candleSeries.createPriceLine({
          price, color: '#a48cff', lineWidth: 1, lineStyle: LineStyle.Dashed, title, axisLabelVisible: true
        }));
      }
    }

    if (showOR && resp?.bars) {
      const or = openingRange(resp.bars, 30);
      if (or) {
        orLines.push(candleSeries.createPriceLine({
          price: or.high, color: '#5aa9ff', lineWidth: 1, lineStyle: LineStyle.Solid, title: 'OR-H', axisLabelVisible: true
        }));
        orLines.push(candleSeries.createPriceLine({
          price: or.low, color: '#5aa9ff', lineWidth: 1, lineStyle: LineStyle.Solid, title: 'OR-L', axisLabelVisible: true
        }));
      }
    }
  }
  $effect(() => {
    // Rerun whenever toggles change or new data arrives.
    void showPivots; void showPrevDay; void showOR;
    void overlayDaily; void resp;
    applyOverlays();
  });

  // EMA helper (port from server indicators)
  function emaArr(values: number[], period: number): (number | null)[] {
    const out: (number | null)[] = new Array(values.length).fill(null);
    if (values.length < period) return out;
    const k = 2 / (period + 1);
    let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    out[period - 1] = e;
    for (let i = period; i < values.length; i++) {
      e = values[i] * k + e * (1 - k);
      out[i] = e;
    }
    return out;
  }

  // VWAP for the visible session (intraday) or TPMA fallback.
  function vwapArr(bars: CandleResp['bars']): (number | null)[] {
    const hasVolume = bars.some((b) => b.volume > 0);
    if (!hasVolume) {
      // 20-bar TPMA
      const tps = bars.map((b) => (b.high + b.low + b.close) / 3);
      const out: (number | null)[] = new Array(bars.length).fill(null);
      for (let i = 19; i < tps.length; i++) {
        out[i] = tps.slice(i - 19, i + 1).reduce((a, b) => a + b, 0) / 20;
      }
      return out;
    }
    let pv = 0, vol = 0;
    return bars.map((b) => {
      const tp = (b.high + b.low + b.close) / 3;
      pv += tp * b.volume;
      vol += b.volume;
      return vol ? pv / vol : null;
    });
  }

  async function load() {
    loading = true;
    try {
      resp = await market.candles(underlying, tf, cash);
      err = null;
      _render();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  function _render() {
    if (!candleSeries || !resp?.bars) return;
    const data: CandlestickData[] = resp.bars.map((b) => ({
      time: b.time as Time,
      open: b.open, high: b.high, low: b.low, close: b.close
    }));
    candleSeries.setData(data);

    const closes = resp.bars.map((b) => b.close);
    const e20 = emaArr(closes, 20);
    const e50 = emaArr(closes, 50);
    const vw = vwapArr(resp.bars);

    const toLine = (arr: (number | null)[]): LineData[] => resp!.bars
      .map((b, i) => ({ time: b.time as Time, value: arr[i] }))
      .filter((p) => p.value != null) as LineData[];

    ema20Series?.setData(toLine(e20));
    ema50Series?.setData(toLine(e50));
    vwapSeries?.setData(toLine(vw));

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
      rightPriceScale: { borderColor: '#222a37' },
      timeScale: { borderColor: '#222a37', timeVisible: true, secondsVisible: false }
    });

    candleSeries = chart.addCandlestickSeries({
      upColor: '#26d782', borderUpColor: '#26d782', wickUpColor: '#26d782',
      downColor: '#ff5577', borderDownColor: '#ff5577', wickDownColor: '#ff5577'
    });
    ema20Series = chart.addLineSeries({ color: '#ffaa33', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: 'EMA20' });
    ema50Series = chart.addLineSeries({ color: '#5aa9ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: 'EMA50' });
    vwapSeries = chart.addLineSeries({ color: '#a48cff', lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, title: 'VWAP' });
  }

  onMount(() => {
    setupChart();
    load();
    if (enableOverlays) loadDaily();
    pollTimer = setInterval(load, 15_000);
    const ro = new ResizeObserver(() => { if (chart && el) chart.applyOptions({ width: el.clientWidth }); });
    ro.observe(el);
    return () => ro.disconnect();
  });

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer);
    try { chart?.remove(); } catch { /* ignore */ }
  });

  // Reload when tf / cash / underlying changes
  $effect(() => { void tf; void underlying; void cash; if (chart) load(); });
  // Reload daily on symbol change too
  $effect(() => { void underlying; if (enableOverlays) loadDaily(); });

  // Live-tick patch: when in Cash mode, update the forming candle with each
  // WebSocket spot tick so the last bar (open/high/low/close) reflects the
  // current price without waiting for the next 30s poll.
  $effect(() => {
    if (!candleSeries || !cash) return;
    const s = $spots[underlying as Underlying];
    if (!s || s.ltp == null) return;
    if (!resp?.bars?.length) return;
    const last = resp.bars[resp.bars.length - 1];
    const patched = {
      time: last.time as Time,
      open: last.open,
      high: Math.max(last.high, s.ltp),
      low: Math.min(last.low, s.ltp),
      close: s.ltp,
    };
    try { candleSeries.update(patched); } catch { /* ignore transient errors */ }
  });
</script>

<div class="card chart-card">
  <div class="flex items-center gap-2 px-3 py-2 border-b border-line flex-wrap">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Chart</span>
    <span class="text-[10px] text-ink-dim">{resp?.instrument || underlying} · {resp?.source || ''}</span>

    <!-- Cash / FUT switch — index spot vs front-month futures -->
    <div class="inline-flex items-center rounded overflow-hidden border border-line ml-1"
         data-tip="Cash = index spot (NIFTY / BANKNIFTY / SENSEX itself). FUT = front-month futures contract; tracks spot but has its own basis, gaps, and volume data. Default cash for index analysis; switch to FUT to see real volume.">
      <button
        class="px-1.5 py-0.5 text-[10px] {cash ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink'}"
        onclick={() => (cash = true)}
      >Cash</button>
      <button
        class="px-1.5 py-0.5 text-[10px] {!cash ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink'}"
        onclick={() => (cash = false)}
      >FUT</button>
    </div>

    {#if enableOverlays}
      <span class="text-[10px] text-ink-dim ml-2">overlays:</span>
      <button
        class="px-1.5 py-0.5 text-[10px] rounded {showPivots ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
        onclick={() => (showPivots = !showPivots)}
        data-tip="Floor pivots — R3 / R2 / R1 / PP / S1 / S2 / S3 derived from yesterday's high, low, close. Classic intraday support/resistance grid: PP = day's equilibrium; R1/S1 most respected, R2/R3 and S2/S3 are stretch targets. Spot above PP = bullish day, below = bearish."
      >Pivots</button>
      <button
        class="px-1.5 py-0.5 text-[10px] rounded {showPrevDay ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
        onclick={() => (showPrevDay = !showPrevDay)}
        data-tip="Previous Day H/L/C — Prior session's high (PDH), low (PDL) and close (PDC). Acts as magnets: break above PDH = continuation buyers active; break below PDL = sellers in control; rejection at these levels = fade. PDC marks yesterday's close, often re-tested at open."
      >Prev D</button>
      <button
        class="px-1.5 py-0.5 text-[10px] rounded {showOR ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
        onclick={() => (showOR = !showOR)}
        data-tip="Opening Range — high and low of the first 30 minutes (09:15–09:45 IST). Breakout above OR-H = momentum long bias; breakdown below OR-L = momentum short bias; staying inside OR = chop / range-bound day. The single most actionable intraday level for index futures."
      >OR</button>
    {/if}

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
  <div class="px-3 py-1.5 border-t border-line flex items-center gap-3 text-[10px] text-ink-dim">
    <span><span class="inline-block h-2 w-2 rounded-full bg-accent-warn align-middle mr-1"></span>EMA20</span>
    <span><span class="inline-block h-2 w-2 rounded-full bg-accent-info align-middle mr-1"></span>EMA50</span>
    <span><span class="inline-block h-2 w-2 rounded-full align-middle mr-1" style="background:#a48cff"></span>VWAP</span>
    {#if resp?.bars?.length}<span class="ml-auto">{resp.bars.length} bars</span>{/if}
  </div>
</div>

<style>
  :global(.chart-card [data-tip]) { position: relative; }
  :global(.chart-card [data-tip]:hover::after) {
    content: attr(data-tip);
    position: absolute;
    bottom: calc(100% + 8px);
    left: 0;
    z-index: 60;
    width: 280px;
    max-width: 70vw;
    padding: 8px 10px;
    background: #0b1018;
    border: 1px solid #222a37;
    border-radius: 6px;
    color: #e7ebf3;
    font-size: 11px;
    line-height: 1.45;
    font-weight: normal;
    text-transform: none;
    letter-spacing: 0;
    text-align: left;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    pointer-events: none;
    white-space: normal;
  }
  :global(.chart-card [data-tip]:hover::before) {
    content: '';
    position: absolute;
    bottom: calc(100% + 2px);
    left: 14px;
    z-index: 61;
    border: 6px solid transparent;
    border-top-color: #222a37;
    pointer-events: none;
  }
</style>
