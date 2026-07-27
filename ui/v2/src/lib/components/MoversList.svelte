<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import RefreshTimer from './RefreshTimer.svelte';
  import { marketStatus } from '$lib/stores/marketHours';
  import type { Mover } from '$lib/api/types';

  type MoverKind = 'gainers' | 'losers' | 'oi-gainers' | 'oi-losers';
  let tab: MoverKind = $state('gainers');

  let cache: Partial<Record<MoverKind, Mover[]>> = $state({});
  let err = $state<string | null>(null);
  let lastAt = $state<number | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  const POLL_MS = 30_000;

  async function loadOne(t: MoverKind) {
    try {
      const r = await market.movers(t);
      cache[t] = (r.items || []).slice(0, 12);
      lastAt = Date.now();
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  async function loadAll() {
    // Fetch the current tab first (fast UX), then prefetch siblings in the
    // background so tab switching is instant.
    await loadOne(tab);
    const others: MoverKind[] = (['gainers', 'losers', 'oi-gainers', 'oi-losers'] as MoverKind[]).filter((t) => t !== tab);
    for (const t of others) loadOne(t);
  }

  onMount(() => {
    loadAll();
    pollTimer = setInterval(() => { if ($marketStatus.open) loadAll(); }, POLL_MS);
  });
  onDestroy(() => clearInterval(pollTimer));

  // Reload when tab changes — usually already cached.
  $effect(() => { void tab; if (!cache[tab]) loadOne(tab); });

  // For the bar width: max abs %chg in the current list.
  let maxAbsPct = $derived.by(() => {
    const arr = cache[tab] || [];
    return Math.max(0.5, ...arr.map((m) => Math.abs(m.changePct ?? 0)));
  });

  function barPct(m: Mover): number {
    return Math.min(100, (Math.abs(m.changePct ?? 0) / maxAbsPct) * 100);
  }

  const isLoser = (k: MoverKind) => k === 'losers' || k === 'oi-losers';
  const isOI = (k: MoverKind) => k === 'oi-gainers' || k === 'oi-losers';

  const TABS: { id: MoverKind; label: string }[] = [
    { id: 'gainers',    label: 'Top Gainers' },
    { id: 'losers',     label: 'Top Losers' },
    { id: 'oi-gainers', label: 'OI Buildup' },
    { id: 'oi-losers',  label: 'OI Unwinding' }
  ];
</script>

<div class="card card-pad">
  <div class="flex items-center justify-between mb-3 flex-wrap gap-2">
    <div class="flex items-center gap-3">
      <div class="text-xs uppercase tracking-wider text-ink-muted">F&amp;O Movers</div>
      <RefreshTimer {lastAt} intervalMs={POLL_MS} />
    </div>
    <div class="flex items-center gap-1">
      {#each TABS as t}
        <button
          class={`px-2 py-1 text-[11px] rounded-md transition-colors
            ${tab === t.id
              ? (isLoser(t.id) ? 'bg-accent-bear/15 text-accent-bear' : 'bg-accent-bull/15 text-accent-bull')
              : 'text-ink-muted hover:text-ink hover:bg-bg-700/60'}`}
          onclick={() => (tab = t.id)}
        >{t.label}</button>
      {/each}
    </div>
  </div>

  {#if err}
    <div class="text-[11px] text-accent-bear">{err}</div>
  {:else if !(cache[tab] || []).length}
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-2">
      {#each Array(8) as _}<div class="h-16 rounded-md bg-bg-700/40 animate-pulse"></div>{/each}
    </div>
  {:else}
    {@const loser = isLoser(tab)}
    {@const oi = isOI(tab)}
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
      {#each cache[tab] || [] as m, i (m.token + '-' + tab)}
        <div class="rounded-md bg-bg-700/40 hover:bg-bg-700/70 transition-colors p-2 flex flex-col justify-between">
          <div class="flex items-start justify-between">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5">
                <span class="text-[10px] text-ink-dim num">#{i + 1}</span>
                <span class="text-[12px] font-medium text-ink truncate">{m.symbol}</span>
              </div>
              {#if m.ltp != null}
                <div class="num text-[11px] text-ink-muted">₹{fmtNum(m.ltp, 2)}</div>
              {/if}
            </div>
            <span class={`num text-[11px] font-medium ${loser ? 'text-accent-bear' : 'text-accent-bull'}`}>
              {fmtPct(m.changePct)}
            </span>
          </div>
          <!-- Visual bar -->
          <div class="mt-1.5 h-1 rounded-full bg-bg-900/40 overflow-hidden">
            <div
              class={`h-full rounded-full ${loser ? 'bg-accent-bear' : 'bg-accent-bull'}`}
              style="width: {barPct(m)}%"
            ></div>
          </div>
        </div>
      {/each}
    </div>
    <div class="mt-2 text-[10px] text-ink-dim">
      {#if oi}
        {loser ? 'OI unwinding — long-side shorts/exits flagged' : 'OI buildup — new positions opening on the futures'}
      {:else}
        {loser ? 'Top % decliners in F&O segment' : 'Top % gainers in F&O segment'}
      {/if}
    </div>
  {/if}
</div>
