<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market, type DailyLevels, type BasisSnapshot } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import type { Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let levels = $state<DailyLevels | null>(null);
  let basis = $state<BasisSnapshot | null>(null);
  let err = $state<string | null>(null);
  let stopPoll: (() => void) | null = null;

  async function load() {
    try {
      const [l, b] = await Promise.all([
        market.levels(underlying),
        market.basis(underlying),
      ]);
      levels = l.data;
      basis = b.data;
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); stopPoll = visibleInterval(load, 30_000); });
  onDestroy(() => { stopPoll?.(); });
  $effect(() => { void underlying; load(); });

  let tick = $derived($spots[underlying]);
  let spot = $derived(tick?.ltp ?? basis?.spot ?? null);

  // Sort levels for above/below display
  type Row = { name: string; price: number; kind: 'pdh' | 'pdl' | 'poc' | 'vah' | 'val' };
  let rows = $derived.by<Row[]>(() => {
    if (!levels) return [];
    const out: Row[] = [];
    if (levels.pdh != null) out.push({ name: 'PDH', price: levels.pdh, kind: 'pdh' });
    if (levels.vah != null) out.push({ name: 'VAH', price: levels.vah, kind: 'vah' });
    if (levels.poc != null) out.push({ name: 'POC', price: levels.poc, kind: 'poc' });
    if (levels.val != null) out.push({ name: 'VAL', price: levels.val, kind: 'val' });
    if (levels.pdl != null) out.push({ name: 'PDL', price: levels.pdl, kind: 'pdl' });
    return out.sort((a, b) => b.price - a.price);
  });

  const stateTone = (s?: string) =>
    s === 'widening' ? 'text-accent-bull' :
    s === 'compressing' ? 'text-accent-bear' :
    s === 'inverted' ? 'text-accent-bear' :
    'text-ink-dim';
</script>

<div class="rounded-lg border border-white/8 bg-slate-900/40 p-3">
  <div class="mb-2 flex items-center justify-between">
    <div class="text-xs font-semibold uppercase tracking-wide text-ink-dim">
      Prior-day levels · Basis
    </div>
    <div class="text-[10px] text-ink-dim">{levels?.trade_date ?? '—'}</div>
  </div>

  {#if err}
    <div class="text-xs text-accent-bear">error: {err}</div>
  {:else}
    <!-- Levels ladder — 5 rows, above/below spot color-coded -->
    <div class="space-y-0.5">
      {#each rows as row}
        {@const above = spot != null && row.price > spot}
        {@const dist = spot != null ? Math.abs(row.price - spot) : 0}
        {@const distPct = spot != null && spot > 0 ? (dist / spot) * 100 : 0}
        <div class="flex items-center justify-between text-xs">
          <span class="w-8 text-ink-dim">{row.name}</span>
          <span class="font-mono text-ink">{row.price.toFixed(2)}</span>
          {#if spot != null}
            <span class="text-[10px] {above ? 'text-accent-bull' : 'text-accent-bear'}">
              {above ? '+' : '−'}{dist.toFixed(0)}
              <span class="text-ink-dim">({distPct.toFixed(2)}%)</span>
            </span>
          {/if}
        </div>
      {/each}
      {#if !rows.length}
        <div class="text-xs text-ink-dim">levels not computed yet</div>
      {/if}
    </div>

    <!-- Basis strip -->
    <div class="mt-3 border-t border-white/6 pt-2 text-xs">
      <div class="flex items-center justify-between">
        <span class="text-ink-dim">Basis</span>
        {#if basis}
          <span class="font-mono {basis.basis_pts >= 0 ? 'text-ink' : 'text-accent-bear'}">
            {basis.basis_pts >= 0 ? '+' : ''}{basis.basis_pts.toFixed(1)}
            <span class="text-[10px] text-ink-dim">({basis.basis_bps} bps)</span>
          </span>
        {:else}
          <span class="text-ink-dim">—</span>
        {/if}
      </div>
      {#if basis}
        <div class="mt-0.5 flex items-center justify-between text-[10px]">
          <span class="{stateTone(basis.state)}">{basis.state}</span>
          {#if basis.delta_bps_5m != null}
            <span class="{basis.delta_bps_5m > 0 ? 'text-accent-bull' : basis.delta_bps_5m < 0 ? 'text-accent-bear' : 'text-ink-dim'}">
              5m Δ: {basis.delta_bps_5m > 0 ? '+' : ''}{basis.delta_bps_5m} bps
            </span>
          {:else}
            <span class="text-ink-dim">warming up</span>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>
