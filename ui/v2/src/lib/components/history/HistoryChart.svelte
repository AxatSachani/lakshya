<script lang="ts">
  // Compact chart with left-side Y-axis, horizontal gridlines, colored bars
  // (or area for cumulative mode), and a rich floating tooltip that snaps
  // to the hovered column. Zero external deps; SVG + one absolutely-
  // positioned div for the tooltip.
  //
  // Modes:
  //   'bar-pct'    — bars grow up from bottom; y-scale is 0-100 % (WR).
  //   'cumulative' — bars grow up from a zero line for positive values,
  //                  down for negative; y-scale spans [dataMin, dataMax].
  //                  Renders a subtle area line on top of the bars.
  //
  // Each datum:
  //   label:    x-axis tick
  //   value:    number driving bar height (null → dimmed empty marker)
  //   tone:     'good' | 'bad' | 'mid'   — bar color; auto if omitted
  //   subLabel: optional small sub-label under the x-axis tick (e.g. "e" chip)
  //   tooltip:  array of "Label: value" lines shown in the floating panel

  type Datum = {
    label: string;
    value: number | null;
    tone?: 'good' | 'bad' | 'mid';
    subLabel?: { text: string; help?: string; kind?: 'expiry' | 'muted' };
    dim?: boolean;                    // render at reduced opacity (e.g. small-sample)
    tooltip?: Array<{ k: string; v: string; tone?: 'good' | 'bad' | 'mid' | 'info' | 'muted' }>;
    tooltipTitle?: string;
  };

  let {
    data,
    mode = 'bar-pct',
    height = 140,
    baseline = null,
    baselineLabel = '',
  }: {
    data: Datum[];
    mode?: 'bar-pct' | 'cumulative';
    height?: number;
    baseline?: number | null;
    baselineLabel?: string;
  } = $props();

  // Domain
  let yMin = $derived(mode === 'bar-pct'
    ? 0
    : Math.min(0, ...data.map((d) => d.value ?? 0)));
  let yMax = $derived(mode === 'bar-pct'
    ? 100
    : Math.max(0, ...data.map((d) => d.value ?? 0)));
  let yRange = $derived(Math.max(1, yMax - yMin));

  // Gridline values
  let grid = $derived.by(() => {
    if (mode === 'bar-pct') return [0, 25, 50, 75, 100];
    // For cumulative, place 5 evenly-spaced ticks
    if (yRange === 0) return [0];
    const step = Math.ceil(yRange / 4);
    const ticks: number[] = [];
    for (let v = Math.floor(yMin / step) * step; v <= yMax; v += step) ticks.push(v);
    if (!ticks.includes(yMax)) ticks.push(yMax);
    return ticks;
  });

  function yPct(v: number): number {
    // % from TOP where value sits
    return ((yMax - v) / yRange) * 100;
  }

  // Hover state — index of hovered datum, plus its screen anchor (relative
  // to the chart root) so the tooltip pops next to the bar.
  let hoverIdx = $state<number | null>(null);
  let hoverAnchor = $state<{ x: number; y: number } | null>(null);
  let rootEl: HTMLDivElement | undefined = $state();

  function onEnter(i: number, ev: MouseEvent) {
    hoverIdx = i;
    const cell = ev.currentTarget as HTMLElement;
    const root = rootEl;
    if (!root) return;
    const c = cell.getBoundingClientRect();
    const r = root.getBoundingClientRect();
    hoverAnchor = { x: c.left - r.left + c.width / 2, y: c.top - r.top };
  }
  function onLeave() { hoverIdx = null; hoverAnchor = null; }

  function toneClass(tone: 'good' | 'bad' | 'mid'): string {
    return tone === 'good' ? 'bg-accent-bull' : tone === 'bad' ? 'bg-accent-bear' : 'bg-accent-warn';
  }
  function toneText(tone: 'good' | 'bad' | 'mid'): string {
    return tone === 'good' ? 'text-accent-bull' : tone === 'bad' ? 'text-accent-bear' : 'text-accent-warn';
  }
  function tipToneClass(t: string | undefined): string {
    switch (t) {
      case 'good': return 'text-accent-bull';
      case 'bad':  return 'text-accent-bear';
      case 'info': return 'text-accent-info';
      case 'muted': return 'text-ink-dim';
      default: return 'text-ink';
    }
  }

  // Y-axis width in the SVG-less flexbox layout
  const AXIS_W = 32;                 // px reserved on the left for tick labels
</script>

<div class="hc-root" bind:this={rootEl}>
  <!-- Chart body: flex row = [ y-axis labels ] [ grid + bars column ] -->
  <div class="flex" style="height: {height}px;">
    <!-- Y-axis labels -->
    <div class="hc-yaxis relative" style="width: {AXIS_W}px;">
      {#each grid as g}
        <div class="hc-yl" style="top: {yPct(g)}%;">
          {mode === 'bar-pct' ? g + '%' : (g >= 0 ? '+' : '') + g}
        </div>
      {/each}
    </div>

    <!-- Plot area -->
    <div class="flex-1 relative hc-plot">
      <!-- Horizontal gridlines -->
      {#each grid as g}
        <div class="absolute inset-x-0 border-t border-line/25" style="top: {yPct(g)}%;"></div>
      {/each}

      <!-- Optional baseline (e.g. 50% WR marker) -->
      {#if baseline != null}
        <div class="absolute inset-x-0 border-t border-dashed border-accent-info/40" style="top: {yPct(baseline)}%;"
             title={baselineLabel}></div>
      {/if}

      <!-- Bars row — one flex column per datum -->
      <div class="absolute inset-0 flex items-stretch">
        {#each data as d, i}
          {@const t = d.tone ?? 'mid'}
          <div class="flex-1 relative cursor-help hc-cell"
               onmouseenter={(e) => onEnter(i, e)}
               onmouseleave={onLeave}>
            {#if d.value != null}
              {#if mode === 'bar-pct'}
                {@const barH = Math.max(2, (d.value / (yMax || 1)) * 100)}
                <div class="hc-bar {toneClass(t)} {d.dim ? 'opacity-25' : hoverIdx === i ? 'opacity-100' : 'opacity-80'}"
                     style="bottom: 0; height: {barH}%;"></div>
                {#if !d.dim}
                  <div class="hc-val {toneText(t)}" style="bottom: {barH}%;">{Math.round(d.value)}%</div>
                {/if}
              {:else}
                <!-- cumulative: grow up from zero baseline for positive, down for negative -->
                {@const zeroTop = yPct(0)}
                {@const vTop = yPct(d.value)}
                {@const posTop = Math.min(vTop, zeroTop)}
                {@const barH = Math.abs(vTop - zeroTop)}
                <div class="hc-bar {d.value >= 0 ? 'bg-accent-bull' : 'bg-accent-bear'} {d.dim ? 'opacity-25' : hoverIdx === i ? 'opacity-100' : 'opacity-80'}"
                     style="top: {posTop}%; height: {barH}%;"></div>
              {/if}
            {:else}
              <div class="hc-bar bg-ink-dim/20" style="bottom: 0; height: 2px;"></div>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  </div>

  <!-- X-axis label row -->
  <div class="flex mt-1" style="padding-left: {AXIS_W}px;">
    {#each data as d}
      <div class="flex-1 flex flex-col items-center text-center leading-tight">
        <div class="text-[9px] text-ink-muted num">{d.label}</div>
        {#if d.subLabel}
          <div class="text-[8px] leading-none px-1 rounded {d.subLabel.kind === 'expiry' ? 'text-accent-info bg-accent-info/10' : 'text-ink-dim'}"
               title={d.subLabel.help}>
            {d.subLabel.text}
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <!-- Floating rich tooltip that snaps to the hovered bar. -->
  {#if hoverIdx != null && hoverAnchor && data[hoverIdx]}
    {@const d = data[hoverIdx]}
    <div class="hc-tip"
         style="left: {hoverAnchor.x}px; top: {hoverAnchor.y - 8}px;">
      {#if d.tooltipTitle}
        <div class="hc-tip-title">{d.tooltipTitle}</div>
      {/if}
      {#if d.tooltip?.length}
        <table class="hc-tip-tbl">
          <tbody>
            {#each d.tooltip as row}
              <tr>
                <td class="hc-tip-k">{row.k}</td>
                <td class="hc-tip-v {tipToneClass(row.tone)}">{row.v}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>
  {/if}
</div>

<style>
  .hc-root { position: relative; }
  .hc-yaxis { font-size: 9px; color: #8b949e; font-variant-numeric: tabular-nums; }
  .hc-yl {
    position: absolute;
    right: 6px;
    transform: translateY(-50%);
    line-height: 1;
    padding-right: 2px;
  }
  .hc-plot { min-width: 0; }
  .hc-cell { min-width: 0; }
  .hc-cell + .hc-cell { margin-left: 2px; }
  .hc-bar {
    position: absolute;
    left: 8%;
    right: 8%;
    border-radius: 3px 3px 0 0;
    transition: opacity 0.12s ease;
    min-height: 1px;
  }
  .hc-cell:hover .hc-bar { opacity: 1 !important; }
  .hc-val {
    position: absolute;
    left: 0; right: 0;
    text-align: center;
    font-size: 9px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    margin-bottom: 2px;
    pointer-events: none;
    transform: translateY(-100%);
  }

  /* Floating tooltip — anchored above the hovered cell */
  .hc-tip {
    position: absolute;
    transform: translate(-50%, -100%);
    background: #0a0d12;
    border: 1px solid #30363d;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.04) inset;
    padding: 8px 10px;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-size: 11px;
    color: #c9d1d9;
    pointer-events: none;
    z-index: 40;
    white-space: nowrap;
    animation: hc-tip-in 0.12s ease-out;
  }
  @keyframes hc-tip-in {
    from { opacity: 0; transform: translate(-50%, calc(-100% + 4px)); }
    to   { opacity: 1; transform: translate(-50%, -100%); }
  }
  .hc-tip-title {
    font-size: 10px;
    font-weight: 700;
    color: #58a6ff;
    margin-bottom: 4px;
    padding-bottom: 4px;
    border-bottom: 1px dashed #30363d;
    letter-spacing: 0.3px;
  }
  .hc-tip-tbl { border-collapse: collapse; font-size: 11px; }
  .hc-tip-tbl td { padding: 2px 0; vertical-align: middle; }
  .hc-tip-k {
    color: #8b949e;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    padding-right: 10px;
    font-weight: 600;
  }
  .hc-tip-v {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    text-align: right;
  }
</style>
