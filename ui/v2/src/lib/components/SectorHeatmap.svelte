<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import Sparkline from './Sparkline.svelte';
  import RefreshTimer from './RefreshTimer.svelte';
  import { marketStatus } from '$lib/stores/marketHours';
  import type { Sector } from '$lib/api/types';

  let sectors: Sector[] = $state([]);
  let sparkBars: Record<string, { time: number; close: number }[]> = $state({});
  let err = $state<string | null>(null);
  let lastAt = $state<number | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let sparkTimer: ReturnType<typeof setInterval>;
  let sortBy: 'name' | 'change' = $state('change');
  const POLL_MS = 15_000;

  // Map sector keys → the symbol findIndex() can resolve (no spaces).
  const SECTOR_SYM: Record<string, string> = {
    BANK:    'NIFTYBANK',
    IT:      'NIFTYIT',
    AUTO:    'NIFTYAUTO',
    PHARMA:  'NIFTYPHARMA',
    FMCG:    'NIFTYFMCG',
    METAL:   'NIFTYMETAL',
    ENERGY:  'NIFTYENERGY',
    REALTY:  'NIFTYREALTY',
    FINSRV:  'NIFTYFINSERVICE',
    MEDIA:   'NIFTYMEDIA',
    PSUBANK: 'NIFTYPSUBANK',
  };

  async function load() {
    try {
      const r = await market.sectors();
      sectors = r.sectors;
      lastAt = Date.now();
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  async function loadSparks() {
    // Fetch in parallel; per-sector failure is fine (cell just skips sparkline).
    const tasks = sectors.map(async (s) => {
      const sym = SECTOR_SYM[s.key];
      if (!sym) return [s.key, []] as const;
      try {
        const r = await market.candles(sym, '5', true);
        return [s.key, r.bars.map((b) => ({ time: b.time, close: b.close }))] as const;
      } catch {
        return [s.key, []] as const;
      }
    });
    const results = await Promise.all(tasks);
    const next: typeof sparkBars = {};
    for (const [key, bars] of results) next[key] = bars;
    sparkBars = next;
  }

  onMount(() => {
    // Always do an initial load so the last-known data is visible after refresh.
    load();
    pollTimer = setInterval(() => { if ($marketStatus.open) load(); }, POLL_MS);
    setTimeout(() => { if ($marketStatus.open) loadSparks(); }, 1500);
    sparkTimer = setInterval(() => { if ($marketStatus.open) loadSparks(); }, 60_000);
  });
  onDestroy(() => { clearInterval(pollTimer); clearInterval(sparkTimer); });

  let sorted = $derived.by(() => {
    const arr = [...sectors];
    if (sortBy === 'change') {
      arr.sort((a, b) => (b.changePct ?? -999) - (a.changePct ?? -999));
    } else {
      arr.sort((a, b) => a.label.localeCompare(b.label));
    }
    return arr;
  });

  // Day range bar — where current LTP sits between intraday low and high.
  function rangePos(s: Sector): number | null {
    if (s.ltp == null || s.high == null || s.low == null || s.high === s.low) return null;
    return Math.max(0, Math.min(1, (s.ltp - s.low) / (s.high - s.low)));
  }

  function bgFor(pct: number | null): string {
    if (pct == null) return 'rgba(139,150,168,0.04)';
    const cap = Math.min(2.5, Math.abs(pct)) / 2.5;
    const alpha = (0.06 + cap * 0.22).toFixed(2);
    return pct >= 0 ? `rgba(38,215,130,${alpha})` : `rgba(255,85,119,${alpha})`;
  }
  function borderFor(pct: number | null): string {
    if (pct == null) return 'rgba(255,255,255,0.06)';
    const cap = Math.min(2.5, Math.abs(pct)) / 2.5;
    const alpha = (0.18 + cap * 0.32).toFixed(2);
    return pct >= 0 ? `rgba(38,215,130,${alpha})` : `rgba(255,85,119,${alpha})`;
  }
  function sparkColor(pct: number | null) {
    if (pct == null) return '#8b96a8';
    return pct >= 0 ? '#26d782' : '#ff5577';
  }

  // Aggregate market-mood summary
  let mood = $derived.by(() => {
    const up = sectors.filter((s) => (s.changePct ?? 0) > 0.05).length;
    const down = sectors.filter((s) => (s.changePct ?? 0) < -0.05).length;
    const flat = sectors.length - up - down;
    const avg = sectors.length
      ? sectors.reduce((a, s) => a + (s.changePct ?? 0), 0) / sectors.length
      : 0;
    return { up, down, flat, avg };
  });
</script>

<div class="card card-pad">
  <div class="flex items-center justify-between mb-3">
    <div class="flex items-center gap-3">
      <div class="text-xs uppercase tracking-wider text-ink-muted">Sectors</div>
      {#if sectors.length}
        <div class="flex items-center gap-2 text-[10px]">
          <span class="text-accent-bull num">{mood.up}↑</span>
          <span class="text-accent-bear num">{mood.down}↓</span>
          {#if mood.flat}<span class="text-ink-dim num">{mood.flat}=</span>{/if}
          <span class="text-ink-dim">·</span>
          <span class={`num ${mood.avg >= 0 ? 'text-accent-bull' : 'text-accent-bear'}`}>
            avg {mood.avg >= 0 ? '+' : ''}{mood.avg.toFixed(2)}%
          </span>
        </div>
      {/if}
    </div>
    <div class="flex items-center gap-2">
      <button class={`text-[10px] px-1.5 py-0.5 rounded ${sortBy === 'change' ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink'}`}
              onclick={() => (sortBy = 'change')}>by Δ%</button>
      <button class={`text-[10px] px-1.5 py-0.5 rounded ${sortBy === 'name' ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink'}`}
              onclick={() => (sortBy = 'name')}>A→Z</button>
      <span class="ml-2"><RefreshTimer {lastAt} intervalMs={POLL_MS} /></span>
    </div>
  </div>

  {#if err}
    <div class="text-[11px] text-accent-bear">{err}</div>
  {:else if !sectors.length}
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
      {#each Array(11) as _}
        <div class="h-28 rounded-md bg-bg-700/40 animate-pulse"></div>
      {/each}
    </div>
  {:else}
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
      {#each sorted as s (s.key)}
        {@const pos = rangePos(s)}
        <div
          class="rounded-md border p-2.5 transition-colors hover:brightness-110"
          style="background: {bgFor(s.changePct)}; border-color: {borderFor(s.changePct)}"
        >
          <div class="flex items-baseline justify-between gap-1">
            <span class="text-[11px] uppercase font-medium text-ink truncate">{s.label}</span>
            <span class={`text-[11px] num font-medium ${(s.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}`}>
              {fmtPct(s.changePct, 2)}
            </span>
          </div>
          <div class="num text-base text-ink mt-0.5">{fmtNum(s.ltp, 0)}</div>

          <div class="my-1.5">
            {#if sparkBars[s.key]?.length}
              <Sparkline bars={sparkBars[s.key]} color={sparkColor(s.changePct)} height={28} />
            {:else}
              <div class="h-7 rounded bg-bg-700/30"></div>
            {/if}
          </div>

          <!-- Day range bar: low ──●── high -->
          {#if pos != null}
            <div class="space-y-0.5">
              <div class="flex items-center justify-between text-[9px] text-ink-dim num">
                <span>{fmtNum(s.low, 0)}</span>
                <span>{fmtNum(s.high, 0)}</span>
              </div>
              <div class="relative h-1 rounded-full bg-bg-700">
                <div class={`absolute top-1/2 -translate-y-1/2 h-2 w-2 rounded-full ${(s.changePct ?? 0) >= 0 ? 'bg-accent-bull' : 'bg-accent-bear'}`}
                     style={`left: calc(${pos * 100}% - 4px);`}></div>
              </div>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
