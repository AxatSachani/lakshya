<script lang="ts">
  // Proper SVG chart for the History insight panels. Two modes:
  //   'bar-pct'    — vertical bars, y-scale 0-100 % (win rate)
  //   'cumulative' — bars grow up/down from a zero line for a running total
  //
  // The chart takes a data[] and renders:
  //   - Y-axis with tick labels + horizontal gridlines
  //   - Optional dashed baseline (e.g. 50% WR)
  //   - Colored bars (per-bar tone)
  //   - Larger bars (18-40 px) with breathing gap
  //   - Rich floating tooltip that snaps ABOVE the hovered bar with an
  //     arrow pointer, tabular label/value rows, tone-colored values
  //   - X-axis tick labels + optional sub-label chip per column
  //
  // Zero external deps; single reusable component.

  type Datum = {
    label: string;
    value: number | null;
    tone?: 'good' | 'bad' | 'mid';
    subLabel?: { text: string; help?: string; kind?: 'expiry' | 'muted' };
    dim?: boolean;
    tooltip?: Array<{ k: string; v: string; tone?: 'good' | 'bad' | 'mid' | 'info' | 'muted' }>;
    tooltipTitle?: string;
  };

  let {
    data,
    mode = 'bar-pct',
    height = 180,
    baseline = null,
    baselineLabel = '',
    yUnit = '',
  }: {
    data: Datum[];
    mode?: 'bar-pct' | 'cumulative';
    height?: number;
    baseline?: number | null;
    baselineLabel?: string;
    yUnit?: string;              // '%', '', etc. appended to y-tick labels
  } = $props();

  // ── SVG viewport ────────────────────────────────────────
  const VB_W = 800;                                    // logical width; SVG will scale
  const PAD_L = 42;                                    // left padding for y-axis labels
  const PAD_R = 12;
  const PAD_T = 18;
  const PAD_B = 44;                                    // room for x-axis label + sub-label
  let VB_H = $derived(height);
  let plotW = $derived(VB_W - PAD_L - PAD_R);
  let plotH = $derived(VB_H - PAD_T - PAD_B);

  // ── Domain ──────────────────────────────────────────────
  let dataVals = $derived(data.map((d) => d.value ?? 0));
  let yMin = $derived(mode === 'bar-pct' ? 0 : Math.min(0, ...dataVals));
  let yMax = $derived(mode === 'bar-pct' ? 100 : Math.max(0, ...dataVals));
  let yRange = $derived(Math.max(1, yMax - yMin));

  // Gridlines
  let grid = $derived.by<number[]>(() => {
    if (mode === 'bar-pct') return [0, 25, 50, 75, 100];
    if (yRange === 0) return [0];
    // Aim for 4-5 ticks with a round step
    const rough = yRange / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(1, rough))));
    const steps = [1, 2, 5, 10].map((m) => m * mag);
    const step = steps.find((s) => yRange / s <= 5) || steps[steps.length - 1];
    const start = Math.floor(yMin / step) * step;
    const end   = Math.ceil(yMax / step) * step;
    const ticks: number[] = [];
    for (let v = start; v <= end + 0.001; v += step) ticks.push(Math.round(v * 1000) / 1000);
    return ticks;
  });

  // Y-scale: value → pixel y within plot area
  function yPx(v: number): number { return PAD_T + ((yMax - v) / yRange) * plotH; }

  // Bar geometry — center of column i (px)
  function colCx(i: number): number {
    const step = plotW / data.length;
    return PAD_L + step * (i + 0.5);
  }
  function colBarW(): number {
    const step = plotW / data.length;
    return Math.max(6, Math.min(48, step * 0.7));
  }

  // ── Hover state ─────────────────────────────────────────
  let hoverIdx = $state<number | null>(null);
  let rootEl: HTMLDivElement | undefined = $state();

  // Anchor coords are in SVG viewBox space. We convert to pixel space when
  // positioning the floating tooltip so it renders at the right screen
  // location even if the SVG scaled.
  let hoverAnchor = $derived.by(() => {
    if (hoverIdx == null) return null;
    return { cx: colCx(hoverIdx), cy: PAD_T };
  });

  function toneStroke(t: 'good' | 'bad' | 'mid' | undefined): string {
    return t === 'good' ? '#14d68a' : t === 'bad' ? '#f85149' : '#ffb547';
  }
  function tipToneClass(t: string | undefined): string {
    switch (t) {
      case 'good':  return 'text-accent-bull';
      case 'bad':   return 'text-accent-bear';
      case 'info':  return 'text-accent-info';
      case 'muted': return 'text-ink-dim';
      default:      return 'text-ink';
    }
  }
</script>

<div class="hc-root" bind:this={rootEl}>
  <svg viewBox="0 0 {VB_W} {VB_H}" preserveAspectRatio="none"
       style="width: 100%; height: {height}px; display: block;">

    <!-- Gridlines -->
    {#each grid as g}
      <line x1={PAD_L} x2={VB_W - PAD_R} y1={yPx(g)} y2={yPx(g)}
            stroke="rgba(255,255,255,0.06)" stroke-width="1" />
      <text x={PAD_L - 6} y={yPx(g) + 3} text-anchor="end"
            fill="#8b949e" font-size="10" font-family="ui-monospace, Menlo, monospace"
            style="font-variant-numeric: tabular-nums;">
        {mode === 'bar-pct'
          ? g + (yUnit || '%')
          : (g >= 0 ? '+' : '') + g + yUnit}
      </text>
    {/each}

    <!-- Baseline (e.g. 50% WR) -->
    {#if baseline != null}
      <line x1={PAD_L} x2={VB_W - PAD_R} y1={yPx(baseline)} y2={yPx(baseline)}
            stroke="#58a6ff" stroke-width="1" stroke-dasharray="4 4"
            opacity="0.5">
        <title>{baselineLabel}</title>
      </line>
    {/if}

    <!-- Bars -->
    {#each data as d, i}
      {@const tone = d.tone ?? 'mid'}
      {@const cx = colCx(i)}
      {@const bw = colBarW()}
      {@const isHover = hoverIdx === i}
      {@const opacity = d.value == null ? 0.15 : (d.dim ? 0.25 : (isHover ? 1 : 0.85))}

      {#if d.value != null}
        {#if mode === 'bar-pct'}
          {@const yTop = yPx(d.value)}
          {@const barH = yPx(0) - yTop}
          <rect x={cx - bw / 2} y={yTop} width={bw} height={Math.max(1, barH)}
                fill={toneStroke(tone)} opacity={opacity} rx="3" ry="3" />
          <!-- WR label above bar, only on hover -->
          {#if isHover}
            <text x={cx} y={yTop - 4} text-anchor="middle"
                  fill={toneStroke(tone)} font-size="11" font-weight="700"
                  font-family="ui-monospace, Menlo, monospace"
                  style="font-variant-numeric: tabular-nums;">
              {d.value.toFixed(1)}%
            </text>
          {/if}
        {:else}
          <!-- cumulative: from zero -->
          {@const yZero = yPx(0)}
          {@const yV = yPx(d.value)}
          {@const yTop = Math.min(yZero, yV)}
          {@const barH = Math.abs(yZero - yV)}
          {@const isPos = d.value >= 0}
          <rect x={cx - bw / 2} y={yTop} width={bw} height={Math.max(1, barH)}
                fill={isPos ? '#14d68a' : '#f85149'} opacity={opacity} rx="2" ry="2" />
        {/if}
      {:else}
        <!-- empty marker -->
        <line x1={cx - bw / 2} x2={cx + bw / 2}
              y1={yPx(0)} y2={yPx(0)}
              stroke="#8b949e" stroke-width="2" opacity="0.35" />
      {/if}

      <!-- Invisible full-column hit target so hovering anywhere in the
           column (not just the bar) surfaces the tooltip. -->
      <rect x={cx - (plotW / data.length) / 2} y={PAD_T}
            width={plotW / data.length} height={plotH}
            fill="transparent" style="cursor: pointer;"
            onmouseenter={() => (hoverIdx = i)}
            onmouseleave={() => (hoverIdx = null)} />
    {/each}

    <!-- Hover column highlight -->
    {#if hoverIdx != null}
      {@const cx = colCx(hoverIdx)}
      {@const cw = plotW / data.length}
      <rect x={cx - cw / 2} y={PAD_T} width={cw} height={plotH}
            fill="rgba(88,166,255,0.06)" pointer-events="none" />
    {/if}

    <!-- X-axis: labels + optional sub-label chip -->
    {#each data as d, i}
      {@const cx = colCx(i)}
      <text x={cx} y={VB_H - PAD_B + 14} text-anchor="middle"
            fill="#8b949e" font-size="10"
            font-family="ui-monospace, Menlo, monospace"
            style="font-variant-numeric: tabular-nums;">
        {d.label}
      </text>
      {#if d.subLabel}
        <g transform={`translate(${cx}, ${VB_H - PAD_B + 28})`}>
          <rect x="-22" y="-8" width="44" height="14" rx="3" ry="3"
                fill={d.subLabel.kind === 'expiry' ? 'rgba(88,166,255,0.12)' : 'rgba(139,148,158,0.10)'}
                stroke={d.subLabel.kind === 'expiry' ? 'rgba(88,166,255,0.35)' : 'transparent'}
                stroke-width="0.5">
            <title>{d.subLabel.help || d.subLabel.text}</title>
          </rect>
          <text x="0" y="2" text-anchor="middle"
                fill={d.subLabel.kind === 'expiry' ? '#58a6ff' : '#8b949e'}
                font-size="9" font-weight="600" style="pointer-events: none;">
            {d.subLabel.text}
          </text>
        </g>
      {/if}
    {/each}
  </svg>

  <!-- Floating tooltip anchored above the hovered bar. Because the SVG has
       preserveAspectRatio="none" (stretches to container), we need to
       compute the tooltip's pixel position from the SVG coordinate space. -->
  {#if hoverIdx != null && hoverAnchor && data[hoverIdx]}
    {@const d = data[hoverIdx]}
    <div class="hc-tip" style="left: {(hoverAnchor.cx / VB_W) * 100}%;">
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
      <div class="hc-tip-arrow"></div>
    </div>
  {/if}
</div>

<style>
  .hc-root {
    position: relative;
    /* Allow the tooltip to overflow the chart into the surrounding card. */
  }

  /* Chart itself */
  :global(.card .hc-root svg text) {
    user-select: none;
  }

  /* Floating tooltip — positioned above the hovered column via `left: %`
     from the parent .hc-root; translated up so it sits ABOVE the bar. */
  .hc-tip {
    position: absolute;
    bottom: calc(100% - 4px);              /* sit above the chart */
    transform: translateX(-50%);
    background: #0a0d12;
    border: 1px solid #30363d;
    border-radius: 6px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
    padding: 8px 10px;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-size: 11px;
    color: #c9d1d9;
    pointer-events: none;
    z-index: 50;
    white-space: nowrap;
    animation: hc-tip-in 0.12s ease-out;
  }
  @keyframes hc-tip-in {
    from { opacity: 0; transform: translateX(-50%) translateY(4px); }
    to   { opacity: 1; transform: translateX(-50%) translateY(0); }
  }
  .hc-tip-title {
    font-size: 10px;
    font-weight: 700;
    color: #58a6ff;
    margin-bottom: 6px;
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
    padding-right: 12px;
    font-weight: 600;
  }
  .hc-tip-v {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    text-align: right;
  }
  .hc-tip-arrow {
    position: absolute;
    bottom: -6px;
    left: 50%;
    transform: translateX(-50%);
    width: 0;
    height: 0;
    border-left: 6px solid transparent;
    border-right: 6px solid transparent;
    border-top: 6px solid #30363d;
  }
  .hc-tip-arrow::after {
    content: '';
    position: absolute;
    top: -7px;
    left: -5px;
    width: 0;
    height: 0;
    border-left: 5px solid transparent;
    border-right: 5px solid transparent;
    border-top: 5px solid #0a0d12;
  }
</style>
