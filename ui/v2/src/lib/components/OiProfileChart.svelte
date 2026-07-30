<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import type { ChainResp, ChainRow, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let data = $state<ChainResp | null>(null);
  let err = $state<string | null>(null);
  let mode: 'oi' | 'change' = $state('oi');
  let stopPoll: (() => void) | null = null;

  let tick = $derived($spots[underlying]);
  let atm = $derived(data?.atm ?? null);
  let spot = $derived(tick?.ltp ?? data?.spot ?? null);

  async function load() {
    try { data = await market.chain(underlying); err = null; }
    catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); stopPoll = visibleInterval(load, 60_000); });
  onDestroy(() => { stopPoll?.(); });
  $effect(() => { void underlying; load(); });

  function valueOf(row: ChainRow, side: 'CE' | 'PE'): number {
    const leg = side === 'CE' ? row.CE : row.PE;
    if (!leg) return 0;
    return mode === 'oi' ? (leg.oi ?? 0) : (leg.oiChange ?? 0);
  }

  // Max abs value across strikes for normalization
  let maxAbs = $derived.by(() => {
    if (!data) return 1;
    let m = 0;
    for (const r of data.rows) {
      const c = Math.abs(valueOf(r, 'CE'));
      const p = Math.abs(valueOf(r, 'PE'));
      if (c > m) m = c;
      if (p > m) m = p;
    }
    return m || 1;
  });

  function compact(n: number): string {
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1e7) return (n / 1e7).toFixed(1) + 'Cr';
    if (a >= 1e5) return (n / 1e5).toFixed(1) + 'L';
    if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }

  // For OI Change mode: positive = fresh buildup (bright), negative = unwinding (dim)
  function ceFill(val: number): string {
    if (mode === 'oi') return 'rgba(255,85,119,0.7)'; // CE OI = call writers = resistance (red)
    return val >= 0 ? 'rgba(255,85,119,0.8)' : 'rgba(255,85,119,0.25)';
  }
  function peFill(val: number): string {
    if (mode === 'oi') return 'rgba(38,215,130,0.7)'; // PE OI = put writers = support (green)
    return val >= 0 ? 'rgba(38,215,130,0.8)' : 'rgba(38,215,130,0.25)';
  }
</script>

<div class="card overflow-hidden">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap">
    <span class="text-xs uppercase tracking-wider text-ink-muted">OI Profile</span>
    <span class="text-[10px] text-ink-dim">CE = resistance · PE = support</span>
    <div class="ml-auto flex items-center gap-1">
      <button class="px-1.5 py-0.5 text-[10px] rounded {mode === 'oi' ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
              onclick={() => (mode = 'oi')}
              title="Total open interest at each strike (cumulative position)">Open OI</button>
      <button class="px-1.5 py-0.5 text-[10px] rounded {mode === 'change' ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
              onclick={() => (mode = 'change')}
              title="Today's OI change — positive = fresh buildup, negative = unwinding">OI Change</button>
    </div>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !data}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="px-3 py-2">
      <div class="grid grid-cols-[1fr_72px_1fr] text-[9px] uppercase tracking-wider text-ink-dim mb-1.5">
        <div class="text-right pr-2">PE · {mode === 'oi' ? 'open OI' : 'today change'}</div>
        <div class="text-center">strike</div>
        <div class="pl-2">CE · {mode === 'oi' ? 'open OI' : 'today change'}</div>
      </div>

      <div class="space-y-0.5 max-h-[440px] overflow-y-auto">
        {#each data.rows as row (row.strike)}
          {@const ceVal = valueOf(row, 'CE')}
          {@const peVal = valueOf(row, 'PE')}
          {@const cePct = (Math.abs(ceVal) / maxAbs) * 100}
          {@const pePct = (Math.abs(peVal) / maxAbs) * 100}
          {@const isAtm = atm != null && row.strike === atm}
          {@const isAboveSpot = spot != null && row.strike > spot}
          {@const isBelowSpot = spot != null && row.strike < spot}
          {@const strikeCls = isAtm ? 'text-accent-info font-bold'
                            : isAboveSpot ? 'text-ink-muted'
                            : isBelowSpot ? 'text-ink-muted'
                            : 'text-ink'}
          <div class="grid grid-cols-[1fr_72px_1fr] items-center gap-1 text-[10px]
                      {isAtm ? 'bg-accent-info/8 -mx-1.5 px-1.5 py-px rounded' : ''}">
            <!-- PE bar (grows right-to-left) -->
            <div class="flex justify-end items-center gap-1.5 pr-1">
              {#if Math.abs(peVal) > 0}
                <span class="num text-[9px] text-ink-dim shrink-0">{compact(peVal)}</span>
              {/if}
              <div class="h-3 relative bg-bg-700/15 rounded-sm overflow-hidden" style="width: 100%; max-width: 100%;">
                <div class="absolute top-0 right-0 bottom-0 transition-all"
                     style="width: {pePct.toFixed(1)}%; background: {peFill(peVal)};"></div>
              </div>
            </div>
            <!-- Strike label -->
            <div class="text-center num {strikeCls}">{row.strike}{isAtm ? ' ★' : ''}</div>
            <!-- CE bar (grows left-to-right) -->
            <div class="flex items-center gap-1.5 pl-1">
              <div class="h-3 relative bg-bg-700/15 rounded-sm overflow-hidden" style="width: 100%; max-width: 100%;">
                <div class="absolute top-0 left-0 bottom-0 transition-all"
                     style="width: {cePct.toFixed(1)}%; background: {ceFill(ceVal)};"></div>
              </div>
              {#if Math.abs(ceVal) > 0}
                <span class="num text-[9px] text-ink-dim shrink-0">{compact(ceVal)}</span>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <div class="mt-2 pt-2 border-t border-line/40 flex items-center gap-3 text-[10px] text-ink-dim">
        <span><span class="inline-block w-3 h-3 rounded-sm align-middle mr-1" style="background:rgba(38,215,130,0.7)"></span>PE side · supports</span>
        <span><span class="inline-block w-3 h-3 rounded-sm align-middle mr-1" style="background:rgba(255,85,119,0.7)"></span>CE side · resists</span>
        {#if mode === 'change'}
          <span class="ml-auto">dim = unwinding, bright = fresh buildup</span>
        {/if}
      </div>
    </div>
  {/if}
</div>
