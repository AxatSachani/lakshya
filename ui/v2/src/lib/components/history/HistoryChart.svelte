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
  <div class="hc-body" style="height: {height}px;">
    <!-- Y-axis labels -->
    <div class="hc-yaxis" style="width: {AXIS_W}px;">
      {#each grid as g}
        <div class="hc-yl" style="top: {yPct(g)}%;">
          {mode === 'bar-pct' ? g + '%' : (g >= 0 ? '+' : '') + g}
        </div>
      {/each}
    </div>

    <!-- Plot area -->
    <div class="hc-plot">
      <!-- Horizontal gridlines -->
      {#each grid as g}
        <div class="hc-gridline" class:zero={mode === 'cumulative' && g === 0}
             style="top: {yPct(g)}%;"></div>
      {/each}

      <!-- Optional baseline (e.g. 50% WR marker) with end-cap label chip -->
      {#if baseline != null}
        <div class="hc-baseline" style="top: {yPct(baseline)}%;" title={baselineLabel}></div>
        <div class="hc-baseline-chip" style="top: {yPct(baseline)}%;">
          {mode === 'bar-pct' ? baseline + '%' : (baseline >= 0 ? '+' : '') + baseline}
        </div>
      {/if}

      <!-- Column highlight — subtle tinted background on the hovered column -->
      {#if hoverIdx != null}
        {@const cw = 100 / data.length}
        <div class="hc-colhover" style="left: {hoverIdx * cw}%; width: {cw}%;"></div>
      {/if}

      <!-- Bars row — one flex column per datum -->
      <div class="hc-bars">
        {#each data as d, i}
          {@const t = d.tone ?? 'mid'}
          {@const isHover = hoverIdx === i}
          <div class="hc-cell"
               class:dim={hoverIdx != null && !isHover}
               onmouseenter={(e) => onEnter(i, e)}
               onmouseleave={onLeave}>
            {#if d.value != null}
              {#if mode === 'bar-pct'}
                {@const barH = Math.max(2, (d.value / (yMax || 1)) * 100)}
                <div class="hc-bar {toneClass(t)} {d.dim ? 'sample-dim' : ''}"
                     class:hover={isHover}
                     style="bottom: 0; height: {barH}%;"></div>
                {#if !d.dim && isHover}
                  <div class="hc-val {toneText(t)}" style="bottom: {barH}%;">{d.value.toFixed(1)}%</div>
                {/if}
              {:else}
                <!-- cumulative: grow up from zero baseline for positive, down for negative -->
                {@const zeroTop = yPct(0)}
                {@const vTop = yPct(d.value)}
                {@const posTop = Math.min(vTop, zeroTop)}
                {@const barH = Math.abs(vTop - zeroTop)}
                {@const isPos = d.value >= 0}
                <div class="hc-bar {isPos ? 'bg-accent-bull' : 'bg-accent-bear'} {d.dim ? 'sample-dim' : ''}"
                     class:hover={isHover}
                     class:negative={!isPos}
                     style="top: {posTop}%; height: {barH}%;"></div>
                {#if isHover}
                  <div class="hc-val {isPos ? 'text-accent-bull' : 'text-accent-bear'}"
                       style={isPos ? `bottom: ${100 - vTop}%;` : `top: ${vTop}%;`}>
                    {isPos ? '+' : ''}{d.value}
                  </div>
                {/if}
              {/if}
            {:else}
              <div class="hc-empty"></div>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  </div>

  <!-- X-axis label row -->
  <div class="hc-xaxis" style="padding-left: {AXIS_W}px;">
    {#each data as d, i}
      <div class="hc-xtick" class:hover={hoverIdx === i}>
        <div class="hc-xlabel">{d.label}</div>
        {#if d.subLabel}
          <div class="hc-xsub" class:expiry={d.subLabel.kind === 'expiry'}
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
  /* ───── Root + body layout ───── */
  .hc-root { position: relative; }
  .hc-body { display: flex; }

  /* ───── Y-axis (left) ───── */
  .hc-yaxis {
    position: relative;
    font-size: 10px;
    color: #8b949e;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .hc-yl {
    position: absolute;
    right: 8px;
    transform: translateY(-50%);
    line-height: 1;
    letter-spacing: 0.2px;
  }

  /* ───── Plot area (right of y-axis) ───── */
  .hc-plot {
    flex: 1;
    min-width: 0;
    position: relative;
    background:
      linear-gradient(180deg, rgba(255,255,255,0.008) 0%, rgba(0,0,0,0.15) 100%),
      rgba(0, 0, 0, 0.10);
    border: 1px solid rgba(255, 255, 255, 0.04);
    border-radius: 6px;
    overflow: hidden;
  }

  /* Horizontal gridlines rendered as absolute divs */
  .hc-gridline {
    position: absolute;
    left: 0; right: 0;
    height: 1px;
    background: rgba(255, 255, 255, 0.05);
    pointer-events: none;
  }
  .hc-gridline.zero {
    background: rgba(255, 255, 255, 0.18);
    box-shadow: 0 1px 0 rgba(0, 0, 0, 0.4);
  }

  /* Baseline (e.g. 50% WR) — dashed with a floating end-cap chip */
  .hc-baseline {
    position: absolute;
    left: 0; right: 0;
    border-top: 1px dashed rgba(88, 166, 255, 0.55);
    pointer-events: none;
  }
  .hc-baseline-chip {
    position: absolute;
    right: 4px;
    transform: translateY(-50%);
    font-size: 9px;
    font-weight: 700;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    color: #58a6ff;
    background: #161b22;
    padding: 1px 5px;
    border-radius: 3px;
    border: 1px solid rgba(88, 166, 255, 0.35);
    line-height: 1;
    pointer-events: none;
    letter-spacing: 0.2px;
  }

  /* Hovered-column vertical tint */
  .hc-colhover {
    position: absolute;
    top: 0; bottom: 0;
    background: linear-gradient(180deg, rgba(88, 166, 255, 0.10), rgba(88, 166, 255, 0.02));
    pointer-events: none;
    transition: left 0.15s ease;
  }

  /* ───── Bars ───── */
  .hc-bars {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: stretch;
  }
  .hc-cell {
    flex: 1;
    min-width: 0;
    position: relative;
    cursor: pointer;
    transition: opacity 0.15s ease;
  }
  .hc-cell.dim .hc-bar:not(.hover) { opacity: 0.35 !important; }
  .hc-cell + .hc-cell { margin-left: 1px; }

  /* Bar — gradient fill + top-only rounding + drop shadow on hover */
  .hc-bar {
    position: absolute;
    left: 14%;
    right: 14%;
    min-height: 1px;
    border-radius: 4px 4px 0 0;
    opacity: 0.82;
    transition: opacity 0.15s ease, filter 0.15s ease, transform 0.15s ease;
    background-repeat: no-repeat;
  }
  /* Gradient overlays — vertical fade from strong color at top to muted at bottom */
  .hc-bar.bg-accent-bull {
    background-image: linear-gradient(180deg, rgba(20, 214, 138, 1.00) 0%, rgba(20, 214, 138, 0.55) 100%);
    background-color: transparent;
  }
  .hc-bar.bg-accent-bear {
    background-image: linear-gradient(180deg, rgba(248, 81, 73, 1.00) 0%, rgba(248, 81, 73, 0.55) 100%);
    background-color: transparent;
  }
  .hc-bar.bg-accent-warn {
    background-image: linear-gradient(180deg, rgba(255, 181, 71, 1.00) 0%, rgba(255, 181, 71, 0.55) 100%);
    background-color: transparent;
  }
  /* Cumulative-mode negative bars flip the gradient so the color is stronger
     at the BOTTOM (they grow downward from zero). */
  .hc-bar.negative {
    border-radius: 0 0 4px 4px;
    background-image: linear-gradient(180deg, rgba(248, 81, 73, 0.55) 0%, rgba(248, 81, 73, 1.00) 100%) !important;
  }
  .hc-bar.hover {
    opacity: 1 !important;
    filter: brightness(1.10) drop-shadow(0 2px 6px rgba(0,0,0,0.45));
    transform: scaleY(1.02);
    transform-origin: bottom;
  }
  .hc-bar.negative.hover { transform-origin: top; }
  .hc-bar.sample-dim { opacity: 0.25; filter: saturate(0.5); }

  /* Empty-column marker (no data for the bucket) */
  .hc-empty {
    position: absolute;
    bottom: 0; left: 20%; right: 20%;
    height: 2px;
    background: rgba(139, 148, 158, 0.35);
    border-radius: 1px;
  }

  /* Value label above bar (hover-only) */
  .hc-val {
    position: absolute;
    left: 0; right: 0;
    text-align: center;
    font-size: 10px;
    font-weight: 700;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    margin-bottom: 4px;
    padding: 2px 4px;
    pointer-events: none;
    transform: translateY(-100%);
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7);
    letter-spacing: 0.2px;
  }

  /* ───── X-axis labels ───── */
  .hc-xaxis {
    display: flex;
    margin-top: 6px;
  }
  .hc-xtick {
    flex: 1;
    min-width: 0;
    text-align: center;
    line-height: 1.1;
    color: #8b949e;
    transition: color 0.12s ease;
  }
  .hc-xtick.hover .hc-xlabel { color: #c9d1d9; font-weight: 700; }
  .hc-xlabel {
    font-size: 10px;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.2px;
  }
  .hc-xsub {
    display: inline-block;
    margin-top: 2px;
    font-size: 8px;
    padding: 1px 4px;
    border-radius: 2px;
    line-height: 1.2;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    color: #8b949e;
    background: rgba(139, 148, 158, 0.08);
  }
  .hc-xsub.expiry {
    color: #58a6ff;
    background: rgba(88, 166, 255, 0.12);
    border: 0.5px solid rgba(88, 166, 255, 0.30);
    font-weight: 600;
  }

  /* ───── Floating tooltip ───── */
  .hc-tip {
    position: absolute;
    transform: translate(-50%, -100%);
    background: #0a0d12;
    border: 1px solid #30363d;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
    padding: 8px 12px;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-size: 11px;
    color: #c9d1d9;
    pointer-events: none;
    z-index: 40;
    white-space: nowrap;
    animation: hc-tip-in 0.14s ease-out;
  }
  @keyframes hc-tip-in {
    from { opacity: 0; transform: translate(-50%, calc(-100% + 6px)); }
    to   { opacity: 1; transform: translate(-50%, -100%); }
  }
  /* Little pointer arrow at the bottom of the tooltip */
  .hc-tip::after {
    content: '';
    position: absolute;
    left: 50%;
    bottom: -6px;
    transform: translateX(-50%);
    width: 0;
    height: 0;
    border-left: 6px solid transparent;
    border-right: 6px solid transparent;
    border-top: 6px solid #30363d;
  }
  .hc-tip::before {
    content: '';
    position: absolute;
    left: 50%;
    bottom: -5px;
    transform: translateX(-50%);
    width: 0;
    height: 0;
    border-left: 5px solid transparent;
    border-right: 5px solid transparent;
    border-top: 5px solid #0a0d12;
    z-index: 1;
  }
  .hc-tip-title {
    font-size: 10px;
    font-weight: 700;
    color: #58a6ff;
    margin-bottom: 5px;
    padding-bottom: 5px;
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
    padding-right: 14px;
    font-weight: 600;
  }
  .hc-tip-v {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    text-align: right;
  }
</style>
