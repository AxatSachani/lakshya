<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import type { ChainResp, Underlying } from '$lib/api/types';
  import Skeleton from './Skeleton.svelte';

  let { underlying }: { underlying: Underlying } = $props();

  let data = $state<ChainResp | null>(null);
  let err = $state<string | null>(null);
  let stopPoll: (() => void) | null = null;

  let tick = $derived($spots[underlying]);
  let spot = $derived(tick?.ltp ?? data?.spot ?? null);
  let atm = $derived(data?.atm ?? null);

  async function load() {
    try { data = await market.chain(underlying); err = null; }
    catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); stopPoll = visibleInterval(load, 60_000); });
  onDestroy(() => { stopPoll?.(); });
  $effect(() => { void underlying; load(); });

  // For each candidate expiry-settlement price, compute total writer payout.
  // = Σ ce_oi × max(0, settle - strike) + Σ pe_oi × max(0, strike - settle)
  // Min of this curve = "Max Pain" — strike where writers lose the least.
  type Pt = { strike: number; loss: number };
  let landscape = $derived.by<Pt[]>(() => {
    if (!data || !data.rows.length) return [];
    const out: Pt[] = [];
    for (const candidate of data.rows) {
      let loss = 0;
      for (const r of data.rows) {
        const ceOi = r.CE?.oi ?? 0;
        const peOi = r.PE?.oi ?? 0;
        if (ceOi > 0) loss += ceOi * Math.max(0, candidate.strike - r.strike);
        if (peOi > 0) loss += peOi * Math.max(0, r.strike - candidate.strike);
      }
      out.push({ strike: candidate.strike, loss });
    }
    return out;
  });

  let loMax = $derived.by(() => {
    if (!landscape.length) return { min: 0, max: 1 };
    let mn = Infinity, mx = -Infinity;
    for (const p of landscape) { if (p.loss < mn) mn = p.loss; if (p.loss > mx) mx = p.loss; }
    return { min: mn, max: mx };
  });
  let mpStrike = $derived(landscape.find((p) => p.loss === loMax.min)?.strike ?? null);
  let mpDist = $derived.by(() => {
    if (mpStrike == null || spot == null) return null;
    return spot - mpStrike;
  });

  // Color each bar by relative pain (0..1): 0 = min loss (max pain, green-ish), 1 = max loss (red-ish)
  function painColor(loss: number): string {
    const range = loMax.max - loMax.min || 1;
    const t = (loss - loMax.min) / range;
    // green at t=0 → yellow at 0.5 → red at 1
    if (t < 0.5) {
      const k = t / 0.5;
      const r = Math.round(38 + (255 - 38) * k);
      const g = Math.round(215 + (170 - 215) * k);
      const b = Math.round(130 + (51 - 130) * k);
      return `rgba(${r},${g},${b},0.78)`;
    } else {
      const k = (t - 0.5) / 0.5;
      const r = Math.round(255 + (255 - 255) * k);
      const g = Math.round(170 + (85 - 170) * k);
      const b = Math.round(51 + (119 - 51) * k);
      return `rgba(${r},${g},${b},0.78)`;
    }
  }

  function compactLoss(n: number): string {
    if (!Number.isFinite(n)) return '—';
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e7) return (n / 1e7).toFixed(2) + 'Cr';
    if (n >= 1e5) return (n / 1e5).toFixed(2) + 'L';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }
</script>

<div class="card overflow-hidden"
     data-tip="Per-strike writer-loss landscape. For each candidate settlement price, we sum the payout option writers would owe option buyers across the entire chain. Lowest point = Max Pain (where writers profit most → price is theoretically attracted there). High points = strikes that would hurt writers the most → they actively defend against price reaching them.">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Max Pain Landscape</span>
    <span class="text-[10px] text-ink-dim">writer loss at every potential settlement</span>
    {#if mpStrike != null}
      <span class="ml-auto text-[10px]">
        <span class="text-ink-dim">MP</span>
        <span class="num font-semibold text-accent-bull">{mpStrike}</span>
        {#if mpDist != null}
          <span class="text-ink-dim">·</span>
          <span class="num {mpDist > 0 ? 'text-accent-bear' : 'text-accent-bull'}">
            spot {mpDist >= 0 ? '+' : ''}{mpDist.toFixed(0)}
          </span>
        {/if}
      </span>
    {/if}
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !data || !landscape.length}
    <div class="p-3 space-y-2"><Skeleton h="14px" w="40%" /><Skeleton variant="card" h="180px" /></div>
  {:else}
    <div class="px-3 py-2">
      <div class="grid grid-cols-[60px_1fr_72px] text-[9px] uppercase tracking-wider text-ink-dim mb-1.5">
        <div>strike</div>
        <div class="pl-1">writer pain (lower = max pain)</div>
        <div class="text-right">loss units</div>
      </div>
      <div class="space-y-0.5 max-h-[440px] overflow-y-auto">
        {#each landscape as p (p.strike)}
          {@const pct = ((p.loss - loMax.min) / (loMax.max - loMax.min || 1)) * 100}
          {@const isMp = p.strike === mpStrike}
          {@const isAtm = p.strike === atm}
          {@const isSpot = spot != null && Math.abs(p.strike - spot) < (data.rows[1]?.strike - data.rows[0]?.strike) / 2}
          <div class="grid grid-cols-[60px_1fr_72px] items-center gap-2 text-[10px]
                      {isMp ? 'bg-accent-bull/8 -mx-1 px-1 py-px rounded' : ''}">
            <div class="num {isMp ? 'text-accent-bull font-bold' : isAtm ? 'text-accent-info font-medium' : 'text-ink'}">
              {p.strike}
              {#if isMp}<span class="text-[9px] ml-1 text-accent-bull">MP</span>
              {:else if isAtm}<span class="text-[9px] ml-1 text-accent-info">ATM</span>
              {/if}
            </div>
            <div class="relative h-3.5 bg-bg-700/15 rounded-sm overflow-hidden">
              <div class="absolute top-0 left-0 bottom-0 transition-all"
                   style="width: {Math.max(2, pct).toFixed(1)}%; background: {painColor(p.loss)};"></div>
              {#if isSpot}
                <!-- Spot marker -->
                <div class="absolute top-0 bottom-0 w-0.5 bg-accent-info" style="left: 0%; width: 2px;" title="current spot"></div>
              {/if}
            </div>
            <div class="num text-right text-[10px] text-ink-muted">{compactLoss(p.loss)}</div>
          </div>
        {/each}
      </div>

      <div class="mt-2 pt-2 border-t border-line/40 text-[10px] text-ink-dim leading-tight">
        {#if mpStrike != null && spot != null}
          {#if Math.abs(spot - mpStrike) < (data.rows[1]?.strike - data.rows[0]?.strike) || 0}
            spot pinned at Max Pain — likely range-bound into expiry
          {:else if spot > mpStrike}
            spot is <span class="num text-ink">{(spot - mpStrike).toFixed(0)}</span> above MP — gravitational pull ↓ toward writers' preferred level
          {:else}
            spot is <span class="num text-ink">{(mpStrike - spot).toFixed(0)}</span> below MP — gravitational pull ↑ toward writers' preferred level
          {/if}
        {/if}
      </div>
    </div>
  {/if}
</div>
