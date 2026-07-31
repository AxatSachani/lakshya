<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import {
    createChart, CrosshairMode, LineStyle, ColorType,
    type IChartApi, type ISeriesApi, type IPriceLine, type Time,
    type CandlestickData, type LineData, type HistogramData,
    type MouseEventParams
  } from 'lightweight-charts';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { floorPivots, openingRange } from '$lib/indexCalc';
  import SubIndicatorChart from './SubIndicatorChart.svelte';
  import type { CandleResp, Candle, Underlying } from '$lib/api/types';
  import type { IRange } from 'lightweight-charts';

  let {
    underlying,
    tf = $bindable('5'),
    height = 500,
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

  // ─────────── Chart handles ───────────
  // bind:this target — Svelte 5 requires $state so updates are reactive
  let el: HTMLDivElement | undefined = $state();
  let chart: IChartApi | null = null;
  let candleSeries: ISeriesApi<'Candlestick'> | null = null;
  let ema9Series:   ISeriesApi<'Line'> | null = null;
  let ema21Series:  ISeriesApi<'Line'> | null = null;
  let smma30Series: ISeriesApi<'Line'> | null = null;
  let vwapSeries:   ISeriesApi<'Line'> | null = null;
  let volSeries:    ISeriesApi<'Histogram'> | null = null;
  let resp: CandleResp | null = $state(null);
  let err = $state<string | null>(null);
  let loading = $state(false);
  let pollTimer: ReturnType<typeof setInterval>;
  // Chart 1 fix: fit-to-content only when the reason to reload is a NEW
  // series (tf/underlying/cash change or first mount) — not on every poll.
  let needsFit = true;

  // ─────────── Overlay state (pivots / PDH-L / OR / Lvls / FVG / OB) ───────────
  let overlayDaily = $state<Candle[]>([]);
  let showPivots = $state(true);
  let showPrevDay = $state(true);
  let showOR = $state(true);
  let pivotLines: IPriceLine[] = [];
  let prevLines: IPriceLine[] = [];
  let orLines: IPriceLine[] = [];
  let showLevels = $state(true);
  let showFvg = $state(true);
  let showOb = $state(false);
  let dailyLevels = $state<import('$lib/api/market').DailyLevels | null>(null);
  let fvgZones = $state<import('$lib/api/market').FvgZone[]>([]);
  let obZones = $state<import('$lib/api/market').OrderBlock[]>([]);
  let levelLines: IPriceLine[] = [];
  let fvgLines: IPriceLine[] = [];
  let obLines: IPriceLine[] = [];

  // ─────────── Chart 6: indicator toggles with localStorage persistence ───────────
  const IND_KEY = 'chart.indicators.v1';
  type IndKey = 'volume' | 'vwap' | 'ema9' | 'ema21' | 'smma30' | 'rsi' | 'macd' | 'oi';
  const DEFAULT_INDS: Record<IndKey, boolean> = {
    volume: true, vwap: true, ema9: true, ema21: true, smma30: false,
    rsi: false, macd: false,
    oi: true,
  };
  function loadInds(): Record<IndKey, boolean> {
    if (typeof window === 'undefined') return { ...DEFAULT_INDS };
    try {
      const raw = window.localStorage.getItem(IND_KEY);
      if (!raw) return { ...DEFAULT_INDS };
      const parsed = JSON.parse(raw) as Partial<Record<IndKey, boolean>>;
      return { ...DEFAULT_INDS, ...parsed };
    } catch { return { ...DEFAULT_INDS }; }
  }
  function saveInds(v: Record<IndKey, boolean>) {
    if (typeof window === 'undefined') return;
    try { window.localStorage.setItem(IND_KEY, JSON.stringify(v)); } catch { /* */ }
  }
  let inds = $state<Record<IndKey, boolean>>(loadInds());
  function toggleInd(k: IndKey) { inds = { ...inds, [k]: !inds[k] }; saveInds(inds); }

  // ─────────── Chart 2+3: crosshair-driven header + legend values ───────────
  // hoverIdx = index into resp.bars for the currently-hovered bar (or last).
  let hoverIdx = $state<number | null>(null);
  let hoveredBar = $derived.by(() => {
    if (!resp?.bars?.length) return null;
    const i = hoverIdx != null ? hoverIdx : resp.bars.length - 1;
    return resp.bars[Math.max(0, Math.min(resp.bars.length - 1, i))] ?? null;
  });
  // Pre-computed indicator series for legend lookup.
  let ema9Arr = $state<(number | null)[]>([]);
  let ema21Arr = $state<(number | null)[]>([]);
  let smma30Arr = $state<(number | null)[]>([]);
  let vwapArrState = $state<(number | null)[]>([]);
  let hoverLegend = $derived.by(() => {
    if (!resp?.bars?.length) return null;
    const i = hoverIdx != null ? hoverIdx : resp.bars.length - 1;
    const bar = resp.bars[i];
    if (!bar) return null;
    // Prior close for change calc: use previous bar's close.
    const prevClose = i > 0 ? resp.bars[i - 1].close : bar.open;
    const chgPts = bar.close - prevClose;
    const chgPct = prevClose ? (chgPts / prevClose) * 100 : 0;
    return {
      time: bar.time,
      o: bar.open, h: bar.high, l: bar.low, c: bar.close, vol: bar.volume,
      chgPts, chgPct,
      ema9:   ema9Arr[i]   ?? null,
      ema21:  ema21Arr[i]  ?? null,
      smma30: smma30Arr[i] ?? null,
      vwap:   vwapArrState[i] ?? null,
    };
  });

  async function loadDaily() {
    try {
      const r = await market.candles(underlying, 'D', false);
      overlayDaily = r.bars;
    } catch { overlayDaily = []; }
  }

  // Chart 8: cached chain for OI histogram + hover.
  let chainData = $state<import('$lib/api/types').ChainResp | null>(null);
  // Chart 8b: OI hover tooltip state — position + strike + OI numbers.
  let oiHover = $state<{
    strike: number;
    ceOi: number | null; ceChange: number | null;
    peOi: number | null; peChange: number | null;
    x: number; y: number;
  } | null>(null);
  function fmtOi(n: number | null | undefined): string {
    if (n == null || !Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1e7) return (n / 1e7).toFixed(2) + 'Cr';
    if (a >= 1e5) return (n / 1e5).toFixed(2) + 'L';
    if (a >= 1e3) return (n / 1e3).toFixed(2) + 'K';
    return String(Math.round(n));
  }
  function fmtOiChange(oi: number | null | undefined, change: number | null | undefined): string {
    if (change == null) return '—';
    const opening = (oi != null && change != null) ? oi - change : null;
    const pct = opening && opening > 0 ? (change / opening) * 100 : null;
    const sign = change >= 0 ? '+' : '−';
    const pctStr = pct != null && isFinite(pct) ? ` (${change >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(1)}%)` : '';
    return `${sign}${fmtOi(Math.abs(change))}${pctStr}`;
  }
  async function loadStructural() {
    try {
      const [l, f, o, ch] = await Promise.all([
        market.levels(underlying).catch(() => ({ data: null })),
        market.fvg(underlying).catch(() => ({ data: [] })),
        market.orderBlocks(underlying).catch(() => ({ data: [] })),
        // Chain only fetched if OI overlay is on OR we already loaded once.
        (inds.oi || chainData) ? market.chain(underlying).catch(() => null) : Promise.resolve(null),
      ]);
      dailyLevels = l.data ?? null;
      fvgZones = (f.data || []).filter((z) => ['formed', 'partial'].includes(z.status));
      obZones = (o.data || []).filter((z) => z.status === 'active');
      if (ch) chainData = ch;
    } catch { /* graceful — no chart data */ }
  }
  // Refetch chain when user turns OI on the first time
  $effect(() => {
    if (inds.oi && !chainData && enableOverlays) {
      market.chain(underlying).then((c) => { chainData = c; }).catch(() => {});
    }
  });

  function clearLines(arr: IPriceLine[]) {
    if (!candleSeries) return;
    for (const l of arr) { try { candleSeries.removePriceLine(l); } catch { /* */ } }
    arr.length = 0;
  }

  function applyOverlays() {
    if (!enableOverlays || !candleSeries) return;
    clearLines(pivotLines); clearLines(prevLines); clearLines(orLines);
    clearLines(levelLines); clearLines(fvgLines); clearLines(obLines);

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

    if (showLevels && dailyLevels) {
      const items: [string, number | null, string, LineStyle][] = [
        ['POC', dailyLevels.poc, '#ffd166', LineStyle.Solid],
        ['VAH', dailyLevels.vah, '#ffd166', LineStyle.Dotted],
        ['VAL', dailyLevels.val, '#ffd166', LineStyle.Dotted],
      ];
      for (const [title, price, color, style] of items) {
        if (price == null || !Number.isFinite(price)) continue;
        levelLines.push(candleSeries.createPriceLine({
          price, color, lineWidth: 1, lineStyle: style, title, axisLabelVisible: true
        }));
      }
    }

    // Chart 4: FVG/OB drawn as real time+price rectangles on the overlay
    // canvas (see drawZoneOverlay). Nothing to add here — the reactive
    // effect below triggers drawZoneOverlay on any toggle/data change.
    scheduleZoneRedraw();
  }
  $effect(() => {
    void showPivots; void showPrevDay; void showOR;
    void showLevels; void showFvg; void showOb;
    void overlayDaily; void resp;
    void dailyLevels; void fvgZones; void obZones;
    applyOverlays();
  });

  // ─────────── Chart 4: FVG/OB canvas overlay (time+price rectangles) ───────────
  // A transparent <canvas> sits on top of the chart. On every visible-range
  // change or data update we redraw the zones as rectangles using the chart's
  // timeToCoordinate + priceToCoordinate translators. Viewport-culled so we
  // only draw zones that intersect the current visible pane.
  let overlayCanvas = $state<HTMLCanvasElement | undefined>(undefined);
  let _zoneRedrawRaf: number | null = null;
  function scheduleZoneRedraw() {
    if (_zoneRedrawRaf != null) return;
    _zoneRedrawRaf = requestAnimationFrame(() => { _zoneRedrawRaf = null; drawZoneOverlay(); });
  }
  function drawZoneOverlay() {
    if (!overlayCanvas || !chart || !candleSeries || !el) return;
    const cssW = el.clientWidth;
    const cssH = el.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    if (overlayCanvas.width !== Math.round(cssW * dpr) || overlayCanvas.height !== Math.round(cssH * dpr)) {
      overlayCanvas.width = Math.round(cssW * dpr);
      overlayCanvas.height = Math.round(cssH * dpr);
      overlayCanvas.style.width = cssW + 'px';
      overlayCanvas.style.height = cssH + 'px';
    }
    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const timeScale = chart.timeScale();
    const priceToY = (p: number) => candleSeries!.priceToCoordinate(p);

    // Right edge for "live" zones (still active): x2 = current chart right.
    const rightEdgeX = cssW;

    function drawZone(
      z: import('$lib/api/market').FvgZone | import('$lib/api/market').OrderBlock,
      isFvg: boolean,
    ) {
      const formedTs = Math.floor(new Date(z.formed_at).getTime() / 1000) as unknown as Time;
      const x1raw = timeScale.timeToCoordinate(formedTs);
      // For active zones extend to the right edge; for closed zones snap to
      // filled_at / broken_at time.
      let x2raw: number | null = rightEdgeX;
      const closedAt = (z as any).filled_at ?? (z as any).broken_at ?? (z as any).invalidated_at ?? null;
      if (closedAt) {
        const ts = Math.floor(new Date(closedAt).getTime() / 1000) as unknown as Time;
        const c = timeScale.timeToCoordinate(ts);
        if (c != null) x2raw = c;
      }
      const y1 = priceToY(z.top);
      const y2 = priceToY(z.bottom);
      if (x1raw == null || y1 == null || y2 == null || x2raw == null) return;
      // Viewport cull: skip if fully off-screen.
      const x1 = Math.max(x1raw, 0);
      const x2 = Math.min(x2raw, cssW);
      if (x2 <= x1) return;
      const yTop = Math.min(y1, y2);
      const yBot = Math.max(y1, y2);
      if (yBot < 0 || yTop > cssH) return;
      const h = yBot - yTop;
      const w = x2 - x1;

      const bull = z.direction === 'bullish';
      const fill = isFvg
        ? (bull ? 'rgba(38,215,130,0.13)' : 'rgba(255,85,119,0.13)')
        : (bull ? 'rgba(124,227,139,0.16)' : 'rgba(255,160,128,0.16)');
      const stroke = isFvg
        ? (bull ? 'rgba(38,215,130,0.65)'  : 'rgba(255,85,119,0.65)')
        : (bull ? 'rgba(124,227,139,0.70)' : 'rgba(255,160,128,0.70)');
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(x1, yTop, w, h);
      ctx.fill();
      ctx.stroke();
      // Tag label — only if the rectangle is wide enough.
      if (w > 40) {
        ctx.fillStyle = stroke;
        ctx.font = '9px ui-monospace, Menlo, monospace';
        const tag = `${isFvg ? 'FVG' : 'OB'} ${z.timeframe}${(z as any).status === 'partial' ? '·partial' : ''}`;
        ctx.fillText(tag, x1 + 3, yTop + 10);
      }
    }

    if (enableOverlays && showFvg) for (const z of fvgZones) drawZone(z, true);
    if (enableOverlays && showOb)  for (const z of obZones)  drawZone(z, false);

    // Chart 8: OI histogram along the right edge, one bar per strike.
    // CE = red (writers = resistance) extends leftward from right edge;
    // PE = green (writers = support) also extends leftward, stacked below
    // the CE bar for the same strike. Bar width scales to the max |OI|
    // across visible strikes so the biggest write cluster fills the full band.
    if (enableOverlays && inds.oi && chainData?.rows?.length) {
      const bandW = 90;                          // pixels reserved on right side
      const barH = 4;                            // per-strike bar thickness
      const gap = 1;
      // Find visible strikes (those whose priceToCoordinate falls inside chart).
      const strikes = chainData.rows.map((r) => {
        const y = priceToY(r.strike);
        return { r, y };
      }).filter((s) => s.y != null && s.y! >= 0 && s.y! <= cssH);
      if (strikes.length) {
        const maxOI = Math.max(
          ...strikes.map((s) => Math.max(s.r.CE?.oi ?? 0, s.r.PE?.oi ?? 0)),
          1,
        );
        for (const { r, y } of strikes) {
          const ceOI = r.CE?.oi ?? 0;
          const peOI = r.PE?.oi ?? 0;
          const ceW = Math.max(0, (ceOI / maxOI) * bandW);
          const peW = Math.max(0, (peOI / maxOI) * bandW);
          // CE (red) — upper bar
          ctx.fillStyle = 'rgba(255,85,119,0.55)';
          ctx.fillRect(cssW - ceW, y! - barH - gap, ceW, barH);
          // PE (green) — lower bar
          ctx.fillStyle = 'rgba(38,215,130,0.55)';
          ctx.fillRect(cssW - peW, y! + gap, peW, barH);
          // OI change arrows (small delta triangle at bar tip)
          const drawDelta = (change: number | undefined, tipX: number, tipY: number) => {
            if (change == null || change === 0) return;
            ctx.fillStyle = change > 0 ? '#7ce38b' : '#ff9088';
            ctx.beginPath();
            if (change > 0) { ctx.moveTo(tipX, tipY); ctx.lineTo(tipX - 4, tipY - 3); ctx.lineTo(tipX - 4, tipY + 3); }
            else            { ctx.moveTo(tipX, tipY); ctx.lineTo(tipX + 4, tipY - 3); ctx.lineTo(tipX + 4, tipY + 3); }
            ctx.closePath(); ctx.fill();
          };
          if (r.CE?.oiChange != null) drawDelta(r.CE.oiChange, cssW - ceW, y! - barH - gap + barH / 2);
          if (r.PE?.oiChange != null) drawDelta(r.PE.oiChange, cssW - peW, y! + gap + barH / 2);
        }
      }
    }
  }
  $effect(() => {
    void fvgZones; void obZones; void showFvg; void showOb; void resp;
    void chainData; void inds.oi;
    scheduleZoneRedraw();
  });

  // ─────────── Indicator math ───────────
  function emaArr(values: number[], period: number): (number | null)[] {
    const out: (number | null)[] = new Array(values.length).fill(null);
    if (values.length < period) return out;
    const k = 2 / (period + 1);
    let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    out[period - 1] = e;
    for (let i = period; i < values.length; i++) { e = values[i] * k + e * (1 - k); out[i] = e; }
    return out;
  }
  // Wilder's smoothed MA (SMMA / RMA) — same as EMA with k=1/period.
  function smmaArr(values: number[], period: number): (number | null)[] {
    const out: (number | null)[] = new Array(values.length).fill(null);
    if (values.length < period) return out;
    let s = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    out[period - 1] = s;
    for (let i = period; i < values.length; i++) { s = (s * (period - 1) + values[i]) / period; out[i] = s; }
    return out;
  }
  function vwapArrCalc(bars: CandleResp['bars']): (number | null)[] {
    const hasVolume = bars.some((b) => b.volume > 0);
    if (!hasVolume) {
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
      pv += tp * b.volume; vol += b.volume;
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
    const e9 = emaArr(closes, 9);
    const e21 = emaArr(closes, 21);
    const s30 = smmaArr(closes, 30);
    const vw = vwapArrCalc(resp.bars);
    ema9Arr = e9; ema21Arr = e21; smma30Arr = s30; vwapArrState = vw;

    const toLine = (arr: (number | null)[]): LineData[] => resp!.bars
      .map((b, i) => ({ time: b.time as Time, value: arr[i] }))
      .filter((p) => p.value != null) as LineData[];

    ema9Series?.setData(toLine(e9));
    ema21Series?.setData(toLine(e21));
    smma30Series?.setData(toLine(s30));
    vwapSeries?.setData(toLine(vw));
    if (volSeries) {
      const vd: HistogramData[] = resp.bars.map((b) => ({
        time: b.time as Time,
        value: b.volume,
        color: b.close >= b.open ? 'rgba(38,215,130,0.5)' : 'rgba(255,85,119,0.5)',
      }));
      volSeries.setData(vd);
    }

    // Chart 1 fix: preserve user zoom/pan across polls. Only fit-to-content
    // when the underlying reason for a fresh series changed (mount, tf,
    // underlying, cash), not on every 30s poll.
    if (needsFit) {
      chart?.timeScale().fitContent();
      needsFit = false;
    }
  }

  // Update series visibility when the toggle map changes.
  function applyIndVisibility() {
    ema9Series?.applyOptions({ visible: inds.ema9 });
    ema21Series?.applyOptions({ visible: inds.ema21 });
    smma30Series?.applyOptions({ visible: inds.smma30 });
    vwapSeries?.applyOptions({ visible: inds.vwap });
    volSeries?.applyOptions({ visible: inds.volume });
  }
  $effect(() => { void inds; applyIndVisibility(); });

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
    // EMAs + SMMA + VWAP as line overlays on the main price scale.
    ema9Series   = chart.addLineSeries({ color: '#5aa9ff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: 'EMA9' });
    ema21Series  = chart.addLineSeries({ color: '#ffaa33', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: 'EMA21' });
    smma30Series = chart.addLineSeries({ color: '#a48cff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, title: 'SMMA30' });
    vwapSeries   = chart.addLineSeries({ color: '#f9a8d4', lineWidth: 1, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, title: 'VWAP' });

    // Volume histogram on an overlay price scale so it takes the bottom
    // ~15% of the chart without competing with price axis.
    volSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: 'vol',
      color: 'rgba(38,215,130,0.5)',
    });
    chart.priceScale('vol').applyOptions({
      scaleMargins: { top: 0.85, bottom: 0 },
    });

    applyIndVisibility();

    // Chart 2+3: crosshair → hoverIdx → header + legend update.
    // Chart 8b: also compute nearest-strike + expose to floating tooltip
    // when the cursor is within the OI histogram band on the right side.
    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (!resp?.bars?.length) { hoverIdx = null; oiHover = null; return; }
      if (param.time) {
        const tGuess = param.time as number;
        let lo = 0, hi = resp.bars.length - 1, found = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const bt = resp.bars[mid].time as number;
          if (bt === tGuess) { found = mid; break; }
          if (bt < tGuess) lo = mid + 1; else hi = mid - 1;
        }
        hoverIdx = found >= 0 ? found : null;
      } else {
        hoverIdx = null;
      }
      // OI hover: check whether the cursor sits inside the right-side OI
      // band and, if so, find the strike whose priceToCoordinate is closest
      // to param.point.y. Only when OI overlay is on and chain data loaded.
      if (!inds.oi || !chainData?.rows?.length || !param.point || !candleSeries) {
        oiHover = null; return;
      }
      const cssW = el.clientWidth;
      const bandW = 90;
      if (param.point.x < cssW - bandW) { oiHover = null; return; }
      const yPx = param.point.y;
      let bestRow: import('$lib/api/types').ChainRow | null = null;
      let bestDist = Infinity;
      for (const r of chainData.rows) {
        const y = candleSeries.priceToCoordinate(r.strike);
        if (y == null) continue;
        const d = Math.abs(y - yPx);
        if (d < bestDist) { bestDist = d; bestRow = r; }
      }
      // Only show if the cursor is within a couple of bar-rows of a strike.
      if (bestRow && bestDist < 14) {
        oiHover = {
          strike: bestRow.strike,
          ceOi: bestRow.CE?.oi ?? null,
          ceChange: bestRow.CE?.oiChange ?? null,
          peOi: bestRow.PE?.oi ?? null,
          peChange: bestRow.PE?.oiChange ?? null,
          x: param.point.x,
          y: yPx,
        };
      } else {
        oiHover = null;
      }
    });

    // Chart 5: load-more on scroll-left.
    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (!range) return;
      scheduleZoneRedraw();
      if (!resp?.bars?.length) return;
      if (range.from >= 5) return;
      void loadMoreBefore();
    });
    // Chart 7: publish visible time-range so RSI / MACD sub-charts can mirror it.
    chart.timeScale().subscribeVisibleTimeRangeChange((r) => {
      if (_ignoreMainSync) return;
      mainVisibleRange = r;
    });
  }
  // Chart 7: shared visible-range state — bidirectional sync between main
  // chart and sub-charts. _ignoreMainSync flags the source of the change
  // to prevent feedback loops.
  let mainVisibleRange = $state<IRange<Time> | null>(null);
  let _ignoreMainSync = false;
  function onSubRangeChange(r: IRange<Time> | null) {
    if (!chart || !r) return;
    _ignoreMainSync = true;
    try { chart.timeScale().setVisibleRange(r); } catch { /* */ }
    queueMicrotask(() => { _ignoreMainSync = false; });
  }

  let _loadingMore = false;
  let _noMoreOlder = false;
  async function loadMoreBefore() {
    if (_loadingMore || _noMoreOlder || !resp?.bars?.length) return;
    _loadingMore = true;
    try {
      const oldestTs = resp.bars[0].time as number;
      const days = tf === 'D' ? 90 : 5;
      const older = await market.candles(underlying, tf, cash, { before: oldestTs, days });
      const oldBars = (older.bars || []).filter((b) => (b.time as number) < oldestTs);
      if (!oldBars.length) { _noMoreOlder = true; return; }
      // Prepend to the existing series; keep resp.bars sorted ascending.
      resp = { ...resp, bars: [...oldBars, ...resp.bars] };
      _render();   // repaints with expanded data; DOES NOT re-fit (needsFit stays false)
    } catch (e) {
      // Silent — pagination failure just leaves the chart at current range.
    } finally {
      _loadingMore = false;
    }
  }

  onMount(() => {
    setupChart();
    load();
    if (enableOverlays) { loadDaily(); loadStructural(); }
    pollTimer = setInterval(() => { load(); if (enableOverlays) loadStructural(); }, 30_000);
    const ro = new ResizeObserver(() => {
      if (chart && el) chart.applyOptions({ width: el.clientWidth });
      scheduleZoneRedraw();
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  onDestroy(() => {
    if (pollTimer) clearInterval(pollTimer);
    try { chart?.remove(); } catch { /* */ }
  });

  // Reload when tf / cash / underlying changes — mark needsFit so chart re-frames.
  $effect(() => { void tf; void underlying; void cash; if (chart) { needsFit = true; load(); } });
  $effect(() => { void underlying; if (enableOverlays) { loadDaily(); loadStructural(); } });

  // Live-tick patch on the forming candle (Cash mode).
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
    try { candleSeries.update(patched); } catch { /* */ }
  });

  // Formatting helpers for the header/legend row.
  function fmt(n: number | null | undefined, d = 2): string {
    if (n == null || !Number.isFinite(n)) return '—';
    return n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtVol(n: number | null | undefined): string {
    if (n == null || !Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1e7) return (n / 1e7).toFixed(2) + 'Cr';
    if (n >= 1e5) return (n / 1e5).toFixed(2) + 'L';
    if (n >= 1e3) return (n / 1e3).toFixed(2) + 'K';
    return String(Math.round(n));
  }
</script>

<div class="card chart-card">
  <div class="flex items-center gap-2 px-3 py-2 border-b border-line flex-wrap">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Chart</span>
    <span class="text-[10px] text-ink-dim">{resp?.instrument || underlying} · {resp?.source || ''}</span>

    <!-- Cash / FUT switch -->
    <div class="inline-flex items-center rounded overflow-hidden border border-line ml-1"
         data-tip="Cash = index spot. FUT = front-month futures.">
      <button class="px-1.5 py-0.5 text-[10px] {cash ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink'}" onclick={() => (cash = true)}>Cash</button>
      <button class="px-1.5 py-0.5 text-[10px] {!cash ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink'}" onclick={() => (cash = false)}>FUT</button>
    </div>

    <!-- Indicator toggles (Chart 6) -->
    <span class="text-[10px] text-ink-dim ml-2">ind:</span>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.volume ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('volume')}>Vol</button>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.vwap   ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('vwap')}>VWAP</button>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.ema9   ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('ema9')}>EMA9</button>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.ema21  ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('ema21')}>EMA21</button>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.smma30 ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('smma30')}>SMMA30</button>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.rsi ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('rsi')}>RSI</button>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.macd ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('macd')}>MACD</button>
    <button class="px-1.5 py-0.5 text-[10px] rounded {inds.oi ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => toggleInd('oi')}>OI</button>

    {#if enableOverlays}
      <span class="text-[10px] text-ink-dim ml-2">overlays:</span>
      <button class="px-1.5 py-0.5 text-[10px] rounded {showPivots ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => (showPivots = !showPivots)}>Piv</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {showPrevDay ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => (showPrevDay = !showPrevDay)}>PrevD</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {showOR ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => (showOR = !showOR)}>OR</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {showLevels ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => (showLevels = !showLevels)}>Lvls</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {showFvg ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => (showFvg = !showFvg)}>FVG</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {showOb ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}" onclick={() => (showOb = !showOb)}>OB</button>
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

  <!-- Chart 2+3: TradingView-style header row with per-hover values. -->
  {#if hoverLegend}
    {@const upClr = hoverLegend.chgPts >= 0 ? 'text-accent-bull' : 'text-accent-bear'}
    <div class="px-3 py-1.5 border-b border-line/40 flex items-center gap-3 text-[11px] flex-wrap font-mono">
      <span class="font-semibold text-ink">{underlying} · {tf} · {resp?.source || ''}</span>
      <span class="text-ink-dim">O <span class="text-ink">{fmt(hoverLegend.o)}</span></span>
      <span class="text-ink-dim">H <span class="text-ink">{fmt(hoverLegend.h)}</span></span>
      <span class="text-ink-dim">L <span class="text-ink">{fmt(hoverLegend.l)}</span></span>
      <span class="text-ink-dim">C <span class="{upClr} font-semibold">{fmt(hoverLegend.c)}</span></span>
      <span class="{upClr}">{hoverLegend.chgPts >= 0 ? '+' : ''}{fmt(hoverLegend.chgPts)} ({hoverLegend.chgPct >= 0 ? '+' : ''}{hoverLegend.chgPct.toFixed(2)}%)</span>
      <span class="text-ink-dim">Vol <span class="text-ink">{fmtVol(hoverLegend.vol)}</span></span>
      {#if inds.vwap}<span class="text-ink-dim">VWAP <span style="color:#f9a8d4">{fmt(hoverLegend.vwap)}</span></span>{/if}
      {#if inds.ema9}<span class="text-ink-dim">EMA9 <span style="color:#5aa9ff">{fmt(hoverLegend.ema9)}</span></span>{/if}
      {#if inds.ema21}<span class="text-ink-dim">EMA21 <span style="color:#ffaa33">{fmt(hoverLegend.ema21)}</span></span>{/if}
      {#if inds.smma30}<span class="text-ink-dim">SMMA30 <span style="color:#a48cff">{fmt(hoverLegend.smma30)}</span></span>{/if}
      {#if resp?.bars?.length}<span class="ml-auto text-ink-dim">{resp.bars.length} bars</span>{/if}
    </div>
  {/if}

  <div bind:this={el} style="height: {height}px;" class="relative">
    <!-- Chart 4: FVG/OB overlay canvas. pointer-events:none so it doesn't
         intercept crosshair/pan/zoom on the chart underneath. -->
    <canvas
      bind:this={overlayCanvas}
      class="absolute inset-0 pointer-events-none"
      style="width:100%;height:100%"
    ></canvas>
    <!-- Chart 8b: floating OI tooltip anchored to cursor's Y and offset
         to the LEFT of the right-side band so it doesn't cover the bars. -->
    {#if oiHover}
      <div
        class="absolute pointer-events-none text-[10px] font-mono bg-bg-800/95 border border-line rounded px-2 py-1 shadow-lg z-10"
        style="right: 100px; top: {Math.max(0, Math.min((el?.clientHeight ?? 500) - 80, oiHover.y - 30))}px"
      >
        <div class="text-ink font-semibold mb-0.5">Strike {oiHover.strike}</div>
        <div class="grid grid-cols-[auto_auto_1fr] gap-x-2 gap-y-0.5">
          <span class="text-accent-bear">CE</span>
          <span class="text-ink num">{fmtOi(oiHover.ceOi)}</span>
          <span class="num text-right {(oiHover.ceChange ?? 0) >= 0 ? 'text-accent-bear' : 'text-accent-bull/70'}">{fmtOiChange(oiHover.ceOi, oiHover.ceChange)}</span>
          <span class="text-accent-bull">PE</span>
          <span class="text-ink num">{fmtOi(oiHover.peOi)}</span>
          <span class="num text-right {(oiHover.peChange ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear/70'}">{fmtOiChange(oiHover.peOi, oiHover.peChange)}</span>
        </div>
      </div>
    {/if}
    {#if loading && !resp}
      <div class="absolute inset-0 flex items-center justify-center text-xs text-ink-dim">loading…</div>
    {/if}
  </div>

  <!-- Chart 7: RSI + MACD as stacked sub-charts with synced time-range. -->
  {#if inds.rsi && resp?.bars?.length}
    <SubIndicatorChart
      bars={resp.bars}
      type="RSI"
      height={110}
      syncedRange={mainVisibleRange}
      onVisibleRangeChange={onSubRangeChange}
    />
  {/if}
  {#if inds.macd && resp?.bars?.length}
    <SubIndicatorChart
      bars={resp.bars}
      type="MACD"
      height={120}
      syncedRange={mainVisibleRange}
      onVisibleRangeChange={onSubRangeChange}
    />
  {/if}
</div>

<style>
  :global(.chart-card [data-tip]) { position: relative; }
  :global(.chart-card [data-tip]:hover::after) {
    content: attr(data-tip);
    position: absolute;
    bottom: calc(100% + 8px);
    left: 0;
    z-index: 60;
    width: 260px;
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
</style>
