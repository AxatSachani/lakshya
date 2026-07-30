<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import type { ChainResp, ChainRow, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let data = $state<ChainResp | null>(null);
  let stopPoll: (() => void) | null = null;

  let tick = $derived($spots[underlying]);
  let spot = $derived(tick?.ltp ?? data?.spot ?? null);

  async function load() {
    try { data = await market.chain(underlying); } catch {}
  }
  onMount(() => { load(); stopPoll = visibleInterval(load, 60_000); });
  onDestroy(() => { stopPoll?.(); });
  $effect(() => { void underlying; load(); });

  type RankedRow = { strike: number; value: number; ltp: number | null; distFromSpot: number | null };

  function topBy(side: 'CE' | 'PE', field: 'oi' | 'oiChange', n = 3): RankedRow[] {
    if (!data) return [];
    const rows: RankedRow[] = [];
    for (const r of data.rows) {
      const leg = side === 'CE' ? r.CE : r.PE;
      if (!leg) continue;
      const v = field === 'oi' ? (leg.oi ?? 0) : (leg.oiChange ?? 0);
      if (field === 'oi' && v <= 0) continue;
      if (field === 'oiChange' && v === 0) continue;
      rows.push({
        strike: r.strike,
        value: v,
        ltp: leg.ltp ?? null,
        distFromSpot: spot != null ? r.strike - spot : null,
      });
    }
    // Sort by absolute value for oiChange, direct for oi
    if (field === 'oiChange') rows.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    else rows.sort((a, b) => b.value - a.value);
    return rows.slice(0, n);
  }

  let topCeOi = $derived(topBy('CE', 'oi'));
  let topPeOi = $derived(topBy('PE', 'oi'));
  let topCeChange = $derived(topBy('CE', 'oiChange'));
  let topPeChange = $derived(topBy('PE', 'oiChange'));

  function compact(n: number): string {
    if (!Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1e7) return (n / 1e7).toFixed(1) + 'Cr';
    if (a >= 1e5) return (n / 1e5).toFixed(1) + 'L';
    if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(Math.round(n));
  }
</script>

<div class="card overflow-hidden"
     data-tip="At-a-glance ranked lists of where positioning concentrates. Top OI = strikes with biggest cumulative positions (acts as S/R magnets). Top Buildup = strikes seeing biggest fresh additions today (where new money is flowing — best read on intraday positioning intent).">
  <div class="px-3 py-2 border-b border-line">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Top Strikes</span>
    <span class="text-[10px] text-ink-dim ml-2">by OI and today's buildup</span>
  </div>

  {#if !data}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    {#snippet col(title: string, side: 'CE' | 'PE', rows: RankedRow[], hint: string, showSign: boolean)}
      {@const baseTone = side === 'CE' ? 'text-accent-bear' : 'text-accent-bull'}
      <div class="px-3 py-2">
        <div class="text-[10px] uppercase tracking-wider {baseTone} font-semibold mb-1">{title}</div>
        <div class="text-[9px] text-ink-dim mb-1.5">{hint}</div>
        {#if !rows.length}
          <div class="text-[10px] text-ink-dim">no activity</div>
        {:else}
          <table class="w-full text-[10px] num">
            <tbody>
              {#each rows as r (r.strike)}
                {@const isPos = r.value >= 0}
                {@const valTone = showSign
                  ? (isPos ? baseTone + ' font-medium' : 'text-ink-muted font-medium')
                  : baseTone + ' font-medium'}
                <tr class="border-t border-line/30 first:border-0">
                  <td class="py-1 font-semibold text-ink">{r.strike}</td>
                  <td class="py-1 text-right">
                    <span class="{valTone}">
                      {#if showSign}{isPos ? '+' : '−'}{compact(Math.abs(r.value))}{:else}{compact(r.value)}{/if}
                    </span>
                  </td>
                  {#if showSign}
                    <td class="py-1 pl-1.5 text-right text-[9px] text-ink-dim uppercase">
                      {isPos ? 'build' : 'unwind'}
                    </td>
                  {/if}
                  <td class="py-1 pl-2 text-right text-[9px] text-ink-dim">
                    {#if r.distFromSpot != null}
                      {r.distFromSpot >= 0 ? '+' : ''}{r.distFromSpot.toFixed(0)}
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </div>
    {/snippet}

    <div class="grid grid-cols-2 sm:grid-cols-4 divide-x divide-line/40">
      {@render col('Top CE OI', 'CE', topCeOi, 'biggest CE writers — resistance levels', false)}
      {@render col('Top PE OI', 'PE', topPeOi, 'biggest PE writers — support levels', false)}
      {@render col('Top CE Change', 'CE', topCeChange, 'biggest CE OI moves — buildup ↑ or unwind ↓', true)}
      {@render col('Top PE Change', 'PE', topPeChange, 'biggest PE OI moves — buildup ↑ or unwind ↓', true)}
    </div>
  {/if}
</div>
