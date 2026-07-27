<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct } from '$lib/format';
  import type { Stock } from '$lib/api/types';

  let { underlying }: { underlying: string } = $props();

  let stocks: Stock[] = $state([]);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let sortBy: 'weight' | 'change' | 'symbol' = $state('weight');
  let asc = $state(false);

  async function load() {
    try {
      const r = await market.stocks(underlying);
      stocks = r.stocks;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  onMount(() => { load(); pollTimer = setInterval(load, 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  let sorted = $derived.by(() => {
    const arr = [...stocks];
    arr.sort((a, b) => {
      let av: number | string, bv: number | string;
      if (sortBy === 'weight') { av = a.weight_pct ?? -1; bv = b.weight_pct ?? -1; }
      else if (sortBy === 'change') { av = a.changePct ?? 0; bv = b.changePct ?? 0; }
      else { av = a.symbol; bv = b.symbol; }
      const cmp = av < bv ? -1 : av > bv ? 1 : 0;
      return asc ? cmp : -cmp;
    });
    return arr;
  });

  // Color the row background by contribution-to-index = weight × change%
  function rowBg(s: Stock): string {
    if (s.weight_pct == null || s.changePct == null) return '';
    const impact = (s.weight_pct / 100) * s.changePct; // %change to the index attributable
    // Cap at ±0.5 (a huge mover); scale alpha
    const a = (Math.min(0.5, Math.abs(impact)) / 0.5) * 0.18;
    return impact > 0
      ? `background: linear-gradient(to left, rgba(38,215,130,${a.toFixed(2)}), transparent 70%);`
      : `background: linear-gradient(to left, rgba(255,85,119,${a.toFixed(2)}), transparent 70%);`;
  }

  function sortClick(k: typeof sortBy) {
    if (sortBy === k) asc = !asc;
    else { sortBy = k; asc = k === 'symbol'; }
  }
</script>

<div class="card overflow-hidden">
  <div class="px-3 py-2 border-b border-line flex items-center gap-3">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Constituents</span>
    <span class="text-[10px] text-ink-dim">{stocks.length} stocks</span>
    <div class="ml-auto text-[10px] text-ink-dim">30s refresh</div>
  </div>
  {#if err}
    <div class="p-4 text-[11px] text-accent-bear">{err}</div>
  {:else if !stocks.length}
    <div class="p-4 text-xs text-ink-dim">loading…</div>
  {:else}
    <div class="overflow-y-auto" style="max-height: 480px;">
      <table class="w-full text-[11px]">
        <thead class="bg-bg-700/40 text-ink-dim sticky top-0">
          <tr>
            <th class="text-left font-normal py-1.5 pl-3">#</th>
            <th class="text-left font-normal py-1.5 cursor-pointer hover:text-ink" onclick={() => sortClick('symbol')}>SYMBOL</th>
            <th class="text-right font-normal py-1.5 cursor-pointer hover:text-ink" onclick={() => sortClick('weight')}>WT%</th>
            <th class="text-right font-normal py-1.5">LTP</th>
            <th class="text-right font-normal py-1.5 pr-3 cursor-pointer hover:text-ink" onclick={() => sortClick('change')}>CHG%</th>
            <th class="text-left font-normal py-1.5 pr-3 hidden md:table-cell">SECTOR</th>
          </tr>
        </thead>
        <tbody class="num">
          {#each sorted as s (s.symbol)}
            <tr class="border-t border-line/40" style={rowBg(s)}>
              <td class="py-1 pl-3 text-ink-dim">{s.weight_rank ?? ''}</td>
              <td class="py-1 text-ink">{s.symbol}</td>
              <td class="py-1 text-right text-ink-muted">{s.weight_pct != null ? s.weight_pct.toFixed(2) : '—'}</td>
              <td class="py-1 text-right text-ink">{fmtNum(s.ltp, 2)}</td>
              <td class={`py-1 text-right pr-3 ${(s.changePct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}`}>{fmtPct(s.changePct, 2)}</td>
              <td class="py-1 pr-3 text-[10px] text-ink-dim hidden md:table-cell">{s.sector || s.industry || ''}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
