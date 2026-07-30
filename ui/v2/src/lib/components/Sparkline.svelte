<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { createChart, LineStyle, type IChartApi, type ISeriesApi, type Time } from 'lightweight-charts';

  let {
    bars,
    height = 48,
    color = '#5aa9ff',
    tooltip = true,
    fmt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }: {
    bars: Array<{ time: number; close: number }>;
    height?: number;
    color?: string;
    tooltip?: boolean;
    fmt?: (n: number) => string;
  } = $props();

  // start.sh audit fix: bind:this targets need $state in Svelte 5 so the
  // ResizeObserver + createChart mount fire against the latest node.
  let el = $state<HTMLDivElement | undefined>(undefined);
  let chart: IChartApi | null = null;
  let series: ISeriesApi<'Line'> | null = null;

  // Tooltip state
  let tipShown = $state(false);
  let tipX = $state(0);
  let tipY = $state(0);
  let tipValue = $state<number | null>(null);
  let tipTime = $state<number | null>(null);

  onMount(() => {
    chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: { background: { color: 'transparent' }, textColor: '#5e6877', fontSize: 9, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      rightPriceScale: { visible: false },
      leftPriceScale: { visible: false },
      timeScale: { visible: false, borderVisible: false },
      crosshair: {
        mode: tooltip ? 1 : 0,
        vertLine: { visible: tooltip, style: LineStyle.Dashed, color: '#2c3645', width: 1 },
        horzLine: { visible: tooltip, style: LineStyle.Dashed, color: '#2c3645', width: 1 }
      },
      handleScale: false,
      handleScroll: false
    });
    series = chart.addLineSeries({ color, lineWidth: 1.5, priceLineVisible: false, lastValueVisible: false });
    _render();

    if (tooltip) {
      chart.subscribeCrosshairMove((param) => {
        if (!param.time || !param.point || !series) {
          tipShown = false;
          return;
        }
        const data = param.seriesData.get(series) as { value?: number } | undefined;
        if (data?.value == null) {
          tipShown = false;
          return;
        }
        tipValue = data.value;
        tipTime = param.time as number;
        tipX = param.point.x;
        tipY = param.point.y;
        tipShown = true;
      });
    }

    const ro = new ResizeObserver(() => { if (chart && el) chart.applyOptions({ width: el.clientWidth }); });
    ro.observe(el);
    return () => ro.disconnect();
  });

  function _render() {
    if (!series) return;
    const data = (bars || []).map((b) => ({ time: b.time as Time, value: b.close }));
    series.setData(data);
    chart?.timeScale().fitContent();
  }

  $effect(() => { void bars; _render(); });

  onDestroy(() => { try { chart?.remove(); } catch { /* */ } });

  function fmtTime(unixSec: number): string {
    const d = new Date(unixSec * 1000);
    return d.toLocaleString('en-IN', {
      day: '2-digit', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false
    });
  }
</script>

<div bind:this={el} style="height: {height}px; width: 100%;" class="relative">
  {#if tooltip && tipShown && tipValue != null && tipTime != null}
    <div
      class="pointer-events-none absolute z-10 px-2 py-1 rounded-md bg-bg-900/95 border border-line text-[10px] num shadow-lg whitespace-nowrap"
      style="left: {Math.min(tipX + 8, (el?.clientWidth ?? 200) - 120)}px; top: {Math.max(tipY - 30, 4)}px;"
    >
      <div class="text-ink font-medium">{fmt(tipValue)}</div>
      <div class="text-ink-dim">{fmtTime(tipTime)}</div>
    </div>
  {/if}
</div>
