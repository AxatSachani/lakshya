<script lang="ts">
  import { base } from '$app/paths';
  import { spots } from '$lib/stores/feed';
  import { fmtNum, fmtPct, fmtPoints } from '$lib/format';
  import type { Underlying } from '$lib/api/types';

  let {
    current,
    excludeCurrent = true
  }: { current: Underlying; excludeCurrent?: boolean } = $props();

  // When excludeCurrent = true (default, used on Overview tab where the current
  // index is already rendered in detail), the strip hides it. On other tabs
  // the current index needs to show too, so pass excludeCurrent={false}.
  const ALL = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'INDIAVIX'] as const;
  type Sym = typeof ALL[number];
  let shown = $derived((excludeCurrent ? ALL.filter((s) => s !== current) : [...ALL]) as Sym[]);

  // Tick wash on LTP change — same pattern as IndexTickerStrip
  let tickKeys = $state<Record<Sym, number>>({ NIFTY: 0, BANKNIFTY: 0, SENSEX: 0, INDIAVIX: 0 });
  let directions = $state<Record<Sym, 'up' | 'down' | null>>({ NIFTY: null, BANKNIFTY: null, SENSEX: null, INDIAVIX: null });
  const lastLtp: Record<Sym, number> = { NIFTY: -1, BANKNIFTY: -1, SENSEX: -1, INDIAVIX: -1 };
  $effect(() => {
    for (const s of ALL) {
      const ltp = $spots[s]?.ltp;
      if (ltp == null) continue;
      if (lastLtp[s] < 0) { lastLtp[s] = ltp; continue; }
      if (ltp === lastLtp[s]) continue;
      directions[s] = ltp > lastLtp[s] ? 'up' : 'down';
      lastLtp[s] = ltp;
      tickKeys[s] = (tickKeys[s] ?? 0) + 1;
    }
  });

  function vixRegime(v: number | undefined | null): { label: string; color: string } | null {
    if (v == null) return null;
    if (v < 11) return { label: 'low', color: '#5aa9ff' };
    if (v < 16) return { label: 'normal', color: '#8b96a8' };
    if (v < 22) return { label: 'elevated', color: '#ffaa33' };
    return { label: 'high', color: '#ff5577' };
  }
</script>

<div class="flex items-center gap-2 flex-nowrap overflow-x-auto no-scrollbar">
  {#each shown as sym (sym)}
    {@const t = $spots[sym]}
    {@const isVix = sym === 'INDIAVIX'}
    {@const up = (t?.changePct ?? 0) >= 0}
    {@const dir = directions[sym]}
    <!-- For VIX, rising vol = bad for buyers, so invert tone for color cue -->
    {@const tone = isVix ? (up ? 'bear' : 'bull') : (up ? 'bull' : 'bear')}
    {@const txt = tone === 'bull' ? 'text-accent-bull' : 'text-accent-bear'}
    {@const reg = isVix ? vixRegime(t?.ltp) : null}
    {@const baseHref = isVix ? null : `${base}/index/${sym.toLowerCase()}`}

    <svelte:element this={baseHref ? 'a' : 'div'}
      href={baseHref}
      class="ticker-pill relative overflow-hidden flex items-center gap-2 px-3 py-1.5 rounded-md border border-line bg-bg-700/50 hover:bg-bg-700/80 transition-colors shrink-0"
    >
      {#key tickKeys[sym]}
        <div class="ticker-wash {dir === 'up' ? 'flash-up' : dir === 'down' ? 'flash-down' : ''}"></div>
      {/key}

      <span class="text-[10px] font-semibold tracking-wider text-ink-muted uppercase relative">
        {isVix ? 'INDIA VIX' : sym}
      </span>
      {#if reg}
        <span class="text-[9px] font-medium uppercase px-1 rounded relative"
              style="color:{reg.color}; background: color-mix(in srgb, {reg.color} 18%, transparent);">{reg.label}</span>
      {/if}
      <span class="num text-[13px] font-bold text-ink leading-none relative">{fmtNum(t?.ltp)}</span>
      <span class="num text-[11px] font-semibold leading-none relative {txt}">
        {fmtPct(t?.changePct)}
      </span>
      <span class="num text-[11px] leading-none relative {txt} hidden sm:inline" style="opacity:0.85;">
        {fmtPoints(t?.changePoints)}
      </span>
    </svelte:element>
  {/each}
</div>

<style>
  .ticker-wash {
    position: absolute;
    inset: 0;
    border-radius: 6px;
    opacity: 0;
    pointer-events: none;
    z-index: 0;
  }
  .ticker-wash.flash-up,
  .ticker-wash.flash-down {
    animation: ticker-wash-anim 800ms ease-out forwards;
  }
  .ticker-wash.flash-up   { background: rgba(38, 215, 130, 0.28); }
  .ticker-wash.flash-down { background: rgba(255, 85, 119, 0.28); }
  @keyframes ticker-wash-anim {
    0%   { opacity: 1; }
    100% { opacity: 0; }
  }
  .no-scrollbar::-webkit-scrollbar { display: none; }
  .no-scrollbar { scrollbar-width: none; }
</style>
