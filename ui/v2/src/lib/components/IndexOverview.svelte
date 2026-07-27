<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum, fmtPct, fmtPoints } from '$lib/format';
  import { squarify, type Tile } from '$lib/treemap';
  import type { Stock, Underlying, BreadthEntry } from '$lib/api/types';
  import DeepBiasCard from './DeepBiasCard.svelte';
  import Sparkline from './Sparkline.svelte';
  import OptionsSnapshotStrip from './OptionsSnapshotStrip.svelte';

  let { underlying }: { underlying: Underlying } = $props();

  let stocks: Stock[] = $state([]);
  let breadth: BreadthEntry | null = $state(null);
  let sparkBars: { time: number; close: number }[] = $state([]);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let sparkTimer: ReturnType<typeof setInterval>;
  let mapHost: HTMLDivElement | undefined = $state(undefined);
  let mapW = $state(640);
  const MAP_H = 580;
  // Single-row header — height + visible columns adapt to the sector tile width
  const SECTOR_HEADER_H = 24;
  function headerHForSector(h: number, w: number): number {
    if (h < 28 || w < 50) return 0; // tile too small for a header at all
    return SECTOR_HEADER_H;
  }
  // Decide which header columns to show based on sector tile width.
  // Sector name is ALWAYS shown; everything else fades in as width grows.
  function headerCols(w: number) {
    return {
      chg:     w >= 78,
      weight:  w >= 130,
      breadth: w >= 180,
    };
  }
  let hoverContrib: Stock | null = $state(null);
  let hoverSector: { sector: string; weight: number; impact: number; up: number; down: number; count: number } | null = $state(null);
  let mouseX = $state(0);
  let mouseY = $state(0);
  const TIP_W = 220;
  const TIP_H_STOCK = 130;
  const TIP_H_SECTOR = 130;
  function onMapMove(e: MouseEvent) {
    if (!mapHost) return;
    const r = mapHost.getBoundingClientRect();
    mouseX = e.clientX - r.left;
    mouseY = e.clientY - r.top;
  }

  async function load() {
    try {
      const [s, b] = await Promise.all([market.stocks(underlying), market.breadth()]);
      stocks = s.stocks;
      breadth = b.breadth[underlying as 'NIFTY' | 'BANKNIFTY' | 'SENSEX'] ?? null;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  async function loadSpark() {
    try {
      const c = await market.candles(underlying, '5', false);
      sparkBars = c.bars.map((b) => ({ time: b.time, close: b.close }));
    } catch { sparkBars = []; }
  }
  onMount(() => {
    load();
    loadSpark();
    pollTimer = setInterval(load, 30_000);
    sparkTimer = setInterval(loadSpark, 90_000);
    const ro = new ResizeObserver(() => {
      if (mapHost) mapW = Math.max(320, mapHost.clientWidth);
    });
    if (mapHost) ro.observe(mapHost);
    return () => ro.disconnect();
  });
  onDestroy(() => { clearInterval(pollTimer); clearInterval(sparkTimer); });
  $effect(() => { void underlying; load(); loadSpark(); });

  let tick = $derived($spots[underlying]);
  let allSpots = $derived($spots);
  let tickUp = $derived((tick?.changePct ?? 0) >= 0);
  let tickTone = $derived(tickUp ? 'text-accent-bull' : 'text-accent-bear');
  let tickBorder = $derived(tickUp ? 'border-accent-bull/25' : 'border-accent-bear/25');
  let sparkColor = $derived(tickUp ? '#26d782' : '#ff5577');

  // ── Weighted Mood: sum of (weight × change) / 100 ──────────────────
  let weightedMood = $derived.by(() => {
    if (!stocks.length) return null;
    const v = stocks.reduce((a, s) => a + (s.weight_pct ?? 0) * (s.changePct ?? 0), 0) / 100;
    // Interpretation thresholds
    let label = 'flat', tone = 'neutral';
    if (v > 0.5) { label = 'strong bullish'; tone = 'bull-deep'; }
    else if (v > 0.15) { label = 'bullish'; tone = 'bull'; }
    else if (v > -0.15) { label = 'neutral'; tone = 'neutral'; }
    else if (v > -0.5) { label = 'bearish'; tone = 'bear'; }
    else { label = 'strong bearish'; tone = 'bear-deep'; }
    return { value: v, label, tone };
  });

  // ── Breadth A/D ─────────────────────────────────────────────────────
  let ad = $derived.by(() => {
    if (!breadth) return null;
    const total = breadth.total || 1;
    const upPct = (breadth.up / total) * 100;
    const dnPct = (breadth.down / total) * 100;
    const flatPct = ((breadth.flat + breadth.unknown) / total) * 100;
    const ratio = breadth.down ? breadth.up / breadth.down : (breadth.up ? Infinity : 0);
    let label = 'mixed', tone = 'neutral';
    if (!Number.isFinite(ratio) || ratio >= 2) { label = 'broad rally'; tone = 'bull-deep'; }
    else if (ratio >= 1.3) { label = 'positive'; tone = 'bull'; }
    else if (ratio >= 0.77) { label = 'mixed'; tone = 'neutral'; }
    else if (ratio >= 0.5) { label = 'negative'; tone = 'bear'; }
    else { label = 'broad sell-off'; tone = 'bear-deep'; }
    return { ...breadth, upPct, dnPct, flatPct, ratio, label, tone };
  });

  // ── RS vs Peers ──────────────────────────────────────────────────────
  let rs = $derived.by(() => {
    const items = (['NIFTY', 'BANKNIFTY', 'SENSEX'] as const).map((k) => ({
      name: k,
      pct: allSpots[k]?.changePct ?? null,
      isMe: k === underlying
    }));
    const valid = items.filter((x) => x.pct != null) as { name: string; pct: number; isMe: boolean }[];
    const avg = valid.length ? valid.reduce((a, b) => a + b.pct, 0) / valid.length : null;
    const sorted = [...valid].sort((a, b) => b.pct - a.pct);
    const leader = sorted[0];
    const laggard = sorted[sorted.length - 1];
    const me = valid.find((x) => x.isMe);
    const myRank = me ? sorted.findIndex((x) => x.isMe) + 1 : null;
    const range = leader && laggard ? leader.pct - laggard.pct : null;
    return { items, sorted, avg, leader, laggard, me, myRank, range };
  });

  // ── Sector aggregation ──────────────────────────────────────────────
  type SectorRow = { sector: string; weight: number; impact: number; count: number; up: number; down: number; list: Stock[] };
  let sectors = $derived.by<SectorRow[]>(() => {
    const map = new Map<string, SectorRow>();
    for (const s of stocks) {
      const k = (s.sector || s.industry || 'Other').trim() || 'Other';
      if (!map.has(k)) map.set(k, { sector: k, weight: 0, impact: 0, count: 0, up: 0, down: 0, list: [] });
      const m = map.get(k)!;
      m.weight += s.weight_pct ?? 0;
      m.impact += ((s.weight_pct ?? 0) * (s.changePct ?? 0)) / 100;
      m.count += 1;
      if ((s.changePct ?? 0) > 0.1) m.up++;
      else if ((s.changePct ?? 0) < -0.1) m.down++;
      m.list.push(s);
    }
    return Array.from(map.values())
      .filter((s) => s.weight > 0.05)
      .sort((a, b) => b.weight - a.weight);
  });

  // Outer treemap: one tile per sector, sized by sector weight
  let sectorTiles = $derived.by(() => {
    if (!sectors.length || mapW <= 0) return [];
    return squarify(sectors, (s) => s.weight, { x: 0, y: 0, w: mapW, h: MAP_H });
  });

  // Inner tiles: per-sector squarify of constituents, sized by stock weight.
  // Skip tiles too small to be readable AND merge their footprint into a sibling
  // so we don't leave visual "empty" slivers in the bottom-right.
  const MIN_TILE_W = 16;
  const MIN_TILE_H = 12;
  let innerTiles = $derived.by(() => {
    const out: (Tile<Stock> & { sectorKey: string })[] = [];
    for (const st of sectorTiles) {
      const hH = headerHForSector(st.h, st.w);
      const innerBounds = {
        x: st.x + 2,
        y: st.y + hH,
        w: Math.max(0, st.w - 4),
        h: Math.max(0, st.h - hH - 2)
      };
      if (innerBounds.w <= 4 || innerBounds.h <= 4) continue;
      const tiles = squarify(st.list, (s) => s.weight_pct ?? 0, innerBounds, 0);
      for (const t of tiles) {
        if (t.w < MIN_TILE_W || t.h < MIN_TILE_H) continue; // skip unreadable slivers
        out.push({ ...t, sectorKey: st.sector });
      }
    }
    return out;
  });

  // Matches sibling SectorHeatmap palette: green = rgba(38,215,130) · red = rgba(255,85,119).
  // Lower-saturation alpha range (0.10 → 0.45) for sectors as backdrop and
  // mid-saturation (0.18 → 0.55) for stock leaves so the leaves read on top.
  function bgFor(pct: number | null | undefined): string {
    if (pct == null) return 'rgba(94,104,119,0.10)';
    const cap = Math.min(2.5, Math.abs(pct)) / 2.5;
    const alpha = 0.18 + cap * 0.37;
    return pct >= 0
      ? `rgba(38,215,130,${alpha.toFixed(2)})`
      : `rgba(255,85,119,${alpha.toFixed(2)})`;
  }
  function borderFor(pct: number | null | undefined): string {
    if (pct == null) return 'rgba(255,255,255,0.06)';
    const cap = Math.min(2.5, Math.abs(pct)) / 2.5;
    const alpha = 0.20 + cap * 0.30;
    return pct >= 0
      ? `rgba(38,215,130,${alpha.toFixed(2)})`
      : `rgba(255,85,119,${alpha.toFixed(2)})`;
  }
  function sectorBgLight(s: SectorRow): string {
    const wPct = s.weight > 0 ? (s.impact / s.weight) * 100 : 0;
    if (wPct == null) return 'rgba(94,104,119,0.06)';
    const cap = Math.min(2.5, Math.abs(wPct)) / 2.5;
    const alpha = 0.08 + cap * 0.20;
    return wPct >= 0
      ? `rgba(38,215,130,${alpha.toFixed(2)})`
      : `rgba(255,85,119,${alpha.toFixed(2)})`;
  }

  // Sector frame uses a lighter wash so inner stock leaves visually pop above it.
  function sectorBg(s: SectorRow): string { return sectorBgLight(s); }
  function sectorBorder(s: SectorRow): string {
    const wPct = s.weight > 0 ? (s.impact / s.weight) * 100 : 0;
    return borderFor(wPct);
  }

  // ── tone helpers for KPI styling ────────────────────────────────────
  function toneBg(t: string): string {
    if (t === 'bull-deep') return 'bg-accent-bull/20 border-accent-bull/40';
    if (t === 'bull') return 'bg-accent-bull/10 border-accent-bull/25';
    if (t === 'bear-deep') return 'bg-accent-bear/20 border-accent-bear/40';
    if (t === 'bear') return 'bg-accent-bear/10 border-accent-bear/25';
    return 'bg-bg-700/40 border-line';
  }
  function toneText(t: string): string {
    if (t.startsWith('bull')) return 'text-accent-bull';
    if (t.startsWith('bear')) return 'text-accent-bear';
    return 'text-ink-muted';
  }

  function tilePx(w: number, h: number, full: number, half: number, min = 9): number {
    const m = Math.min(w, h);
    if (m >= 90) return full;
    if (m >= 50) return half;
    return min;
  }
</script>

<div class="space-y-3 ovw">
  {#if err}
    <div class="card card-pad text-[11px] text-accent-bear">{err}</div>
  {/if}

  <!-- KPI Row: Current index card · Mood gauge · Breadth split-box · RS panel -->
  <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">

    <!-- CURRENT INDEX CARD (with chart) -->
    <div class="card card-pad border {tickBorder}"
         data-tip="Current index spot, %change, point-change and intraday 5m chart. The chart context here mirrors the Chart tab but with the rest of this Overview's signals side-by-side.">
      <div class="flex items-center justify-between mb-1">
        <span class="text-[10px] uppercase tracking-wider text-ink-muted">{underlying}</span>
        <span class="num text-[11px] font-semibold {tickTone}">{fmtPct(tick?.changePct)}</span>
      </div>
      <div class="flex items-baseline gap-2">
        <span class="num text-2xl font-bold text-ink leading-tight">{fmtNum(tick?.ltp)}</span>
        <span class="num text-[11px] {tickTone}">{fmtPoints(tick?.changePoints)}</span>
      </div>
      <div class="mt-2">
        {#if sparkBars.length}
          <Sparkline bars={sparkBars} color={sparkColor} height={44} />
        {:else}
          <div class="h-[44px] rounded bg-bg-700/30 animate-pulse"></div>
        {/if}
      </div>
      <div class="mt-1 flex items-center justify-between text-[9px] text-ink-dim num">
        <span>prev {tick?.prevClose != null ? fmtNum(tick.prevClose, 1) : '—'}</span>
        <span>intraday 5m</span>
      </div>
    </div>

    <!-- WEIGHTED MOOD GAUGE -->
    <div class="card card-pad border {weightedMood ? toneBg(weightedMood.tone) : 'border-line'}"
         data-tip="Weighted Mood = Σ(stock weight × stock %chg) / 100. Sums each constituent's actual contribution to the index. Captures internal pressure even when the headline number masks it. Beyond ±0.5% = strong directional pressure.">
      <div class="flex items-center justify-between mb-1">
        <span class="text-[10px] uppercase tracking-wider text-ink-muted">Weighted Mood</span>
        <span class="tip-hint" aria-label="info">i</span>
      </div>
      {#if weightedMood}
        <div class="flex items-baseline gap-2 mb-2">
          <span class="num text-2xl font-semibold {toneText(weightedMood.tone)}">
            {weightedMood.value >= 0 ? '+' : ''}{weightedMood.value.toFixed(2)}%
          </span>
          <span class="text-[10px] uppercase {toneText(weightedMood.tone)}">{weightedMood.label}</span>
        </div>
        <!-- Gauge: -1% .. +1% range, capped -->
        {@const pos = Math.max(-1, Math.min(1, weightedMood.value))}
        {@const pct = (pos + 1) / 2 * 100}
        <!-- Gauge: red→neutral→green gradient with white circle marker (matches DeepBias) -->
        <div class="relative h-2 rounded-full overflow-hidden"
             style="background: linear-gradient(to right, rgba(255,85,119,0.65), rgba(255,85,119,0.35) 35%, rgba(94,104,119,0.4) 50%, rgba(38,215,130,0.35) 65%, rgba(38,215,130,0.65));">
          <div class="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow"
               style="left: calc({pct.toFixed(1)}% - 6px); box-shadow: 0 0 0 2px rgba(8,12,18,0.85);"></div>
        </div>
        <div class="flex justify-between text-[9px] text-ink-dim mt-1 num">
          <span>−1%</span><span>0</span><span>+1%</span>
        </div>
        <div class="mt-2 text-[10px] text-ink-dim">
          Index headline: <span class="num {(tick?.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">{tick ? fmtPct(tick.changePct) : '—'}</span>
          {#if weightedMood && tick}
            {@const gap = weightedMood.value - (tick.changePct ?? 0)}
            · gap to internal: <span class="num">{gap >= 0 ? '+' : ''}{gap.toFixed(2)}pp</span>
            {#if Math.abs(gap) > 0.15}
              <span class="text-accent-warn">· divergence</span>
            {/if}
          {/if}
        </div>
      {:else}
        <div class="h-16 animate-pulse bg-bg-700/30 rounded"></div>
      {/if}
    </div>

    <!-- BREADTH A/D BOX -->
    <div class="card card-pad border {ad ? toneBg(ad.tone) : 'border-line'}"
         data-tip="Advance / Decline = constituents up vs down on the day. Single colored split-bar makes the bias visible at a glance. Ratio ≥ 2 = broad rally, ≤ 0.5 = broad sell-off.">
      <div class="flex items-center justify-between mb-1">
        <span class="text-[10px] uppercase tracking-wider text-ink-muted">Breadth A/D</span>
        <span class="tip-hint" aria-label="info">i</span>
      </div>
      {#if ad}
        <div class="flex items-baseline gap-2 mb-2">
          <span class="num text-2xl font-semibold {toneText(ad.tone)}">
            {Number.isFinite(ad.ratio) ? ad.ratio.toFixed(2) : '∞'}
          </span>
          <span class="text-[10px] uppercase {toneText(ad.tone)}">{ad.label}</span>
          <span class="ml-auto num text-[10px] text-ink-dim">{ad.total} stocks</span>
        </div>
        <!-- Gauge: 0% up (all down, left/red) → 100% up (all up, right/green) with marker -->
        {@const upFrac = ad.upPct}
        <div class="relative h-2 rounded-full overflow-hidden"
             style="background: linear-gradient(to right, rgba(255,85,119,0.65), rgba(255,85,119,0.35) 35%, rgba(94,104,119,0.4) 50%, rgba(38,215,130,0.35) 65%, rgba(38,215,130,0.65));">
          <div class="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow"
               style="left: calc({upFrac.toFixed(1)}% - 6px); box-shadow: 0 0 0 2px rgba(8,12,18,0.85);"></div>
        </div>
        <div class="flex justify-between text-[10px] mt-1 num">
          <span class="text-accent-bear">{ad.down}↓ · {ad.dnPct.toFixed(0)}%</span>
          <span class="text-ink-dim">{ad.flat + ad.unknown}= · {((ad.flat + ad.unknown) / ad.total * 100).toFixed(0)}%</span>
          <span class="text-accent-bull">{ad.up}↑ · {ad.upPct.toFixed(0)}%</span>
        </div>
      {:else}
        <div class="h-16 animate-pulse bg-bg-700/30 rounded"></div>
      {/if}
    </div>

    <!-- RS vs PEERS -->
    <div class="card card-pad border border-line"
         data-tip="Relative Strength = your index's %chg vs peers. Tells you whether the current index is the day's leader or laggard. Useful when an idea is tied to NIFTY but BANKNIFTY is dragging — RS will flag it.">
      <div class="flex items-center justify-between mb-1">
        <span class="text-[10px] uppercase tracking-wider text-ink-muted">RS vs Peers</span>
        <span class="tip-hint" aria-label="info">i</span>
      </div>
      {#if rs.sorted.length}
        <div class="flex items-baseline gap-2 mb-2">
          <span class="num text-2xl font-semibold {toneText(rs.me && rs.me.pct >= 0 ? 'bull' : 'bear')}">
            #{rs.myRank}
          </span>
          <span class="text-[10px] uppercase text-ink-muted">of {rs.sorted.length}</span>
          {#if rs.me && rs.leader && !rs.me.isMe}
            <!-- Will not happen because me is included -->
          {/if}
          {#if rs.range != null}
            <span class="ml-auto num text-[10px] text-ink-dim">spread {rs.range.toFixed(2)}pp</span>
          {/if}
        </div>
        {@const maxAbs = Math.max(0.1, ...rs.sorted.map((x) => Math.abs(x.pct)))}
        <div class="space-y-1">
          {#each rs.sorted as p}
            {@const cap = Math.abs(p.pct) / maxAbs * 50}
            <div class="flex items-center gap-1.5 text-[11px]">
              <span class="w-16 {p.isMe ? 'text-accent-info font-semibold' : 'text-ink'}">{p.name}</span>
              <div class="flex-1 h-3 bg-bg-700/40 rounded-sm relative overflow-hidden">
                <div class="absolute top-0 bottom-0 w-px bg-ink-dim/50" style="left:50%"></div>
                <div class="absolute top-0 bottom-0 {p.pct >= 0 ? 'bg-accent-bull' : 'bg-accent-bear'}"
                  style="{p.pct >= 0 ? `left:50%; width:${cap}%` : `right:50%; width:${cap}%`}"></div>
              </div>
              <span class="w-14 text-right num {p.pct >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                {p.pct >= 0 ? '+' : ''}{p.pct.toFixed(2)}%
              </span>
            </div>
          {/each}
        </div>
        {#if rs.me && rs.leader && rs.laggard}
          <div class="mt-2 text-[10px] text-ink-dim">
            {#if rs.me.isMe && rs.me === rs.leader}
              <span class="text-accent-bull">▲ Leader.</span> {underlying} is pulling the basket up.
            {:else if rs.me.isMe && rs.me === rs.laggard}
              <span class="text-accent-bear">▼ Laggard.</span> {underlying} is dragging vs peers.
            {:else if rs.leader && rs.me}
              {@const gapToLeader = rs.leader.pct - rs.me.pct}
              {underlying} is <span class="num text-ink">{gapToLeader.toFixed(2)}pp</span> behind <span class="text-accent-bull">{rs.leader.name}</span>.
            {/if}
          </div>
        {/if}
      {:else}
        <div class="h-16 animate-pulse bg-bg-700/30 rounded"></div>
      {/if}
    </div>
  </div>

  <!-- NESTED MARKET HEATMAP — full width -->
  <div class="card overflow-hidden"
       data-tip="Nested map of the entire index. Outer tiles = sectors (sized by total weight in index, colored by sector's weighted avg %chg). Inner tiles = individual constituents (sized by each stock's weight, colored by its %chg). Lets you see at one glance which sector AND which stocks are pushing or dragging.">
    <div class="px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap">
      <span class="text-xs uppercase tracking-wider text-ink-muted">Sector × Constituent Heatmap</span>
      <span class="text-[10px] text-ink-dim">outer = sector wt · inner = stock wt · color = %chg</span>
      <span class="ml-auto tip-hint">i</span>
    </div>
    <div bind:this={mapHost} class="relative" style="height:{MAP_H}px;" onmousemove={onMapMove} role="presentation">
      <!-- Outer sector frames (drawn first as background, with headers) -->
      {#each sectorTiles as st}
        {@const wPct = st.weight > 0 ? (st.impact / st.weight) * 100 : 0}
        {@const hH = headerHForSector(st.h, st.w)}
        {@const cols = headerCols(st.w)}
        {@const tone = wPct >= 0 ? 'text-accent-bull' : 'text-accent-bear'}
        <div
          class="absolute text-left"
          style="left:{st.x}px;top:{st.y}px;width:{st.w}px;height:{st.h}px;
                 display:block;
                 background:{sectorBg(st)};
                 border:1px solid {sectorBorder(st)};
                 padding:0; overflow:hidden; color:#e7ebf3;"
          role="presentation"
          onmouseenter={() => hoverSector = st}
          onmouseleave={() => { if (hoverSector && hoverSector.sector === st.sector) hoverSector = null; }}
          aria-label={st.sector}
        >
          {#if hH > 0}
            <!-- Sector header band — adaptive single row -->
            <div class="flex items-center gap-1.5 px-2 border-b border-line"
                 style="height:{hH - 1}px; background: rgba(8,12,18,0.92);">
              <!-- Sector name: always visible, never truncated -->
              <span class="text-[11px] font-bold uppercase whitespace-nowrap"
                    style="color:#ffffff; letter-spacing:0.04em; flex-shrink:0;">{st.sector}</span>

              {#if cols.weight}
                <span class="text-[10px] num whitespace-nowrap" style="color:rgba(231,235,243,0.7); flex-shrink:0;">
                  · wt {st.weight.toFixed(2)}%
                </span>
              {/if}

              {#if cols.breadth}
                <span class="text-[10px] num whitespace-nowrap" style="flex-shrink:0;">
                  · <span class="text-accent-bull font-medium">{st.up}↑</span>
                  <span class="text-accent-bear font-medium ml-0.5">{st.down}↓</span>
                </span>
              {/if}

              {#if cols.chg}
                <span class="text-[12px] num font-bold {tone} ml-auto whitespace-nowrap"
                      style="text-shadow:0 1px 2px rgba(0,0,0,0.6); flex-shrink:0;">
                  {wPct >= 0 ? '+' : ''}{wPct.toFixed(2)}%
                </span>
              {/if}
            </div>
          {/if}
        </div>
      {/each}

      <!-- Inner stock tiles — width-adaptive content ladder -->
      {#each innerTiles as t}
        {@const sym = t.symbol}
        {@const symShort = sym.length > 8 ? sym.slice(0, 7) : sym}
        {@const symTiny = sym.length > 5 ? sym.slice(0, 4) : sym}
        {@const showStacked = t.w >= 50 && t.h >= 32}
        {@const showCompact = !showStacked && t.w >= 36 && t.h >= 20}
        {@const showImpact = t.w >= 86 && t.h >= 68}
        {@const showWt = t.w >= 68 && t.h >= 50}
        <div
          class="hm-leaf absolute text-left transition-all hover:brightness-125 hover:z-10"
          style="left:{t.x}px;top:{t.y}px;width:{t.w}px;height:{t.h}px;
                 display:block;
                 background:{bgFor(t.changePct)};
                 border:1px solid {borderFor(t.changePct)};
                 padding:3px 5px; overflow:hidden;"
          role="presentation"
          onmouseenter={() => hoverContrib = t}
          onmouseleave={() => { if (hoverContrib && hoverContrib.symbol === t.symbol) hoverContrib = null; }}
          aria-label={`${sym} ${fmtPct(t.changePct)}`}
        >
          {#if showStacked}
            <div class="font-bold leading-tight truncate"
                 style="font-size:{t.w >= 96 ? 13 : 11}px; letter-spacing:0.02em;">
              {t.w >= 92 ? sym : symShort}
            </div>
            <div class="num font-semibold leading-tight"
                 style="font-size:{t.w >= 96 ? 12 : 10}px;">
              {fmtPct(t.changePct, 2)}
            </div>
            {#if showWt}
              <div class="num text-[10px] leading-tight mt-0.5" style="opacity:0.78;">
                wt {(t.weight_pct ?? 0).toFixed(2)}%
              </div>
            {/if}
            {#if showImpact}
              <div class="num text-[10px] leading-tight" style="opacity:0.68;">
                imp {(((t.weight_pct ?? 0) * (t.changePct ?? 0)) / 100) >= 0 ? '+' : ''}{(((t.weight_pct ?? 0) * (t.changePct ?? 0)) / 100).toFixed(3)}%
              </div>
            {/if}
          {:else if showCompact}
            <!-- Cramped tile: one line "SYM  ±%" -->
            <div class="font-bold leading-tight truncate" style="font-size:10px; letter-spacing:0.02em;">{symShort}</div>
            <div class="num leading-tight" style="font-size:10px;">
              {(t.changePct ?? 0) >= 0 ? '+' : ''}{(t.changePct ?? 0).toFixed(2)}%
            </div>
          {:else}
            <!-- Very small tile: SYM only (4 chars) -->
            <div class="font-bold leading-none truncate" style="font-size:9px;">{symTiny}</div>
          {/if}
        </div>
      {/each}

      <!-- Hover cards (stock takes priority over sector) — follow cursor -->
      {#if hoverContrib}
        {@const tipX = Math.min(mouseX + 14, mapW - TIP_W - 4)}
        {@const tipY = mouseY + 14 + TIP_H_STOCK > MAP_H ? mouseY - TIP_H_STOCK - 8 : mouseY + 14}
        <div class="absolute z-30 pointer-events-none rounded-md border border-line bg-bg-900/95 px-3 py-2 text-[11px] shadow-lg"
             style="left:{tipX}px; top:{tipY}px; width:{TIP_W}px;">
          <div class="flex items-center justify-between mb-1">
            <span class="font-semibold text-ink">{hoverContrib.symbol}</span>
            <span class="num {(hoverContrib.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
              {fmtPct(hoverContrib.changePct, 2)}
            </span>
          </div>
          <div class="text-ink-muted text-[10px] truncate">{hoverContrib.company_name || ''}</div>
          {#if hoverContrib.sector || hoverContrib.industry}
            <div class="text-ink-dim text-[10px]">{hoverContrib.sector || hoverContrib.industry}</div>
          {/if}
          <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 mt-1.5">
            <span class="text-ink-dim">LTP</span><span class="num text-right">{fmtNum(hoverContrib.ltp, 2)}</span>
            <span class="text-ink-dim">Weight</span><span class="num text-right">{(hoverContrib.weight_pct ?? 0).toFixed(2)}%</span>
            <span class="text-ink-dim">Day H/L</span><span class="num text-right">{fmtNum(hoverContrib.high, 1)} / {fmtNum(hoverContrib.low, 1)}</span>
            <span class="text-ink-dim">Impact</span>
            <span class="num text-right {(((hoverContrib.weight_pct ?? 0) * (hoverContrib.changePct ?? 0)) / 100) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
              {(((hoverContrib.weight_pct ?? 0) * (hoverContrib.changePct ?? 0)) / 100) >= 0 ? '+' : ''}{(((hoverContrib.weight_pct ?? 0) * (hoverContrib.changePct ?? 0)) / 100).toFixed(3)}%
            </span>
          </div>
        </div>
      {:else if hoverSector}
        {@const wPct = hoverSector.weight > 0 ? (hoverSector.impact / hoverSector.weight) * 100 : 0}
        {@const tipX = Math.min(mouseX + 14, mapW - TIP_W - 4)}
        {@const tipY = mouseY + 14 + TIP_H_SECTOR > MAP_H ? mouseY - TIP_H_SECTOR - 8 : mouseY + 14}
        <div class="absolute z-30 pointer-events-none rounded-md border border-line bg-bg-900/95 px-3 py-2 text-[11px] shadow-lg"
             style="left:{tipX}px; top:{tipY}px; width:{TIP_W}px;">
          <div class="font-semibold text-ink mb-1">{hoverSector.sector}</div>
          <div class="grid grid-cols-2 gap-x-3 gap-y-0.5">
            <span class="text-ink-dim">Weight in index</span><span class="num text-right">{hoverSector.weight.toFixed(2)}%</span>
            <span class="text-ink-dim">Avg %chg</span>
            <span class="num text-right {wPct >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
              {wPct >= 0 ? '+' : ''}{wPct.toFixed(2)}%
            </span>
            <span class="text-ink-dim">Contribution</span>
            <span class="num text-right {hoverSector.impact >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
              {hoverSector.impact >= 0 ? '+' : ''}{hoverSector.impact.toFixed(3)}%
            </span>
            <span class="text-ink-dim">Stocks</span>
            <span class="num text-right">{hoverSector.count}</span>
            <span class="text-ink-dim">Up / Down</span>
            <span class="num text-right">
              <span class="text-accent-bull">{hoverSector.up}↑</span>
              <span class="text-accent-bear ml-1">{hoverSector.down}↓</span>
            </span>
          </div>
        </div>
      {/if}
    </div>
    <div class="px-3 py-1.5 border-t border-line text-[10px] text-ink-dim flex items-center gap-3 flex-wrap">
      <span><span class="inline-block w-3 h-3 rounded-sm align-middle mr-1" style="background:rgba(38,215,130,0.6)"></span>up</span>
      <span><span class="inline-block w-3 h-3 rounded-sm align-middle mr-1" style="background:rgba(255,85,119,0.6)"></span>down</span>
      <span class="ml-auto">deeper shade = bigger move · hover for full details</span>
    </div>
  </div>

  <!-- OPTIONS SNAPSHOT + MULTI-TF BIAS, side by side -->
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
    <div class="space-y-2">
      <div class="flex items-center gap-2 px-1">
        <span class="text-xs uppercase tracking-wider text-ink-muted">Options Snapshot</span>
      </div>
      <OptionsSnapshotStrip underlying={underlying} />
    </div>
    <div class="space-y-2">
      <div class="flex items-center gap-2 px-1">
        <span class="text-xs uppercase tracking-wider text-ink-muted">Multi-Timeframe Bias</span>
        <span class="tip-hint" data-tip="Multi-timeframe technical bias composite. For each TF (1m / 5m / 15m / 1H / 1D) we compute RSI, MACD-hist, VWAP-vs-spot, ADX, and structure (HH/HL or LH/LL). Bull and bear signals are scored, weighted by timeframe (longer TFs get more weight), and summed into one composite. ≥ +5 = strong bullish · +2 to +5 = bullish · −2 to +2 = neutral · ≤ −5 = strong bearish. The idea engine uses this composite as the primary confidence driver, then applies Max-Pain / PCR / IV-regime overlays.">i</span>
      </div>
      <DeepBiasCard {underlying} />
    </div>
  </div>
</div>

<style>
  /* High-contrast white text on any colored heatmap leaf */
  :global(.ovw .hm-leaf) {
    color: #ffffff;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55), 0 0 1px rgba(0, 0, 0, 0.3);
  }
  :global(.ovw .tip-hint) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: rgba(90,169,255,0.18);
    color: #5aa9ff;
    font-size: 9px;
    font-weight: 700;
    font-style: italic;
    cursor: help;
  }
  :global(.ovw [data-tip]) { position: relative; }
  :global(.ovw [data-tip]:hover::after) {
    content: attr(data-tip);
    position: absolute;
    bottom: calc(100% + 8px);
    right: 0;
    z-index: 50;
    width: 320px;
    max-width: 80vw;
    padding: 8px 10px;
    background: #0b1018;
    border: 1px solid #222a37;
    border-radius: 6px;
    color: #e7ebf3;
    font-size: 11px;
    line-height: 1.4;
    font-weight: normal;
    text-transform: none;
    letter-spacing: 0;
    box-shadow: 0 8px 24px rgba(0,0,0,0.4);
    pointer-events: none;
    white-space: normal;
  }
  :global(.ovw [data-tip]:hover::before) {
    content: '';
    position: absolute;
    bottom: calc(100% + 2px);
    right: 14px;
    z-index: 51;
    border: 6px solid transparent;
    border-top-color: #222a37;
    pointer-events: none;
  }
</style>
