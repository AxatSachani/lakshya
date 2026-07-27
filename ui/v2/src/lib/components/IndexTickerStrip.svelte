<script lang="ts">
  import { base } from '$app/paths';
  import { spots } from '$lib/stores/feed';
  import { fmtNum, fmtPct, fmtPoints } from '$lib/format';
  import type { Underlying } from '$lib/api/types';

  const SYMBOLS: Underlying[] = ['NIFTY', 'BANKNIFTY', 'SENSEX'];

  // One reusable "tick key" per symbol so we can force-remount the wash overlay
  // via {#key} every time the LTP changes — same pattern as IndexCard.
  let tickKeys = $state<Record<string, number>>({ NIFTY: 0, BANKNIFTY: 0, SENSEX: 0 });
  let directions = $state<Record<string, 'up' | 'down' | null>>({ NIFTY: null, BANKNIFTY: null, SENSEX: null });
  const lastLtp: Record<string, number> = { NIFTY: -1, BANKNIFTY: -1, SENSEX: -1 };

  $effect(() => {
    for (const sym of SYMBOLS) {
      const ltp = $spots[sym]?.ltp;
      if (ltp == null) continue;
      if (lastLtp[sym] < 0) { lastLtp[sym] = ltp; continue; }
      if (ltp === lastLtp[sym]) continue;
      directions[sym] = ltp > lastLtp[sym] ? 'up' : 'down';
      lastLtp[sym] = ltp;
      tickKeys[sym] = (tickKeys[sym] ?? 0) + 1;
    }
  });
</script>

<div class="flex items-center gap-1 sm:gap-2 overflow-x-auto no-scrollbar">
  {#each SYMBOLS as sym}
    {@const t = $spots[sym]}
    {@const up = (t?.changePct ?? 0) >= 0}
    {@const dir = directions[sym]}
    <a href="{base}/index/{sym.toLowerCase()}"
       class="relative overflow-hidden flex items-center gap-2 px-2.5 py-1 rounded-md border border-line bg-bg-700/40 hover:bg-bg-700/80 transition-colors shrink-0">
      <!-- Per-tick wash inside each ticker chip -->
      {#key tickKeys[sym]}
        <div class={`ticker-wash ${dir === 'up' ? 'flash-up' : dir === 'down' ? 'flash-down' : ''}`}></div>
      {/key}

      <span class="text-[10px] font-semibold tracking-wide text-ink-muted uppercase relative">{sym}</span>
      <span class="num text-[12px] font-semibold text-ink leading-none relative">{fmtNum(t?.ltp)}</span>
      <span class={`num text-[10px] leading-none relative ${up ? 'text-accent-bull' : 'text-accent-bear'}`}>
        {fmtPct(t?.changePct)}
      </span>
      <span class={`num text-[10px] leading-none relative ${up ? 'text-accent-bull/80' : 'text-accent-bear/80'} hidden sm:inline`}>
        {fmtPoints(t?.changePoints)}
      </span>
    </a>
  {/each}
</div>

<style>
  .no-scrollbar::-webkit-scrollbar { display: none; }
  .no-scrollbar { scrollbar-width: none; }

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
  .ticker-wash.flash-up   { background: rgba(38, 215, 130, 0.32); }
  .ticker-wash.flash-down { background: rgba(255, 85, 119, 0.32); }
  @keyframes ticker-wash-anim {
    0%   { opacity: 1; }
    100% { opacity: 0; }
  }
</style>
