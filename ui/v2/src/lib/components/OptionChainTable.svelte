<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtCompact, fmtPct } from '$lib/format';
  import { visibleInterval } from '$lib/stores/pageVisible';
  import { optionTicks, type OptionTick } from '$lib/stores/feed';
  import type { ChainResp } from '$lib/api/types';
  import Skeleton from './Skeleton.svelte';

  let { underlying }: { underlying: string } = $props();

  let data: ChainResp | null = $state(null);
  let err = $state<string | null>(null);
  let stopPoll: (() => void) | null = null;

  async function load() {
    try {
      data = await market.chain(underlying);
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }

  // Phase 5 — real-time chain: initial payload from /api/chain (has full
  // rows + greeks + analytics). After mount, the option_tick SSE stream
  // patches ltp/oi/oiChange live. Polling drops to 30s and only serves as
  // a fallback for analytics refresh (max pain, PCR, IV regime — those
  // recompute across all strikes and can lag 30s without user impact).
  onMount(() => { load(); stopPoll = visibleInterval(load, 30_000); });
  onDestroy(() => { stopPoll?.(); });
  $effect(() => { void underlying; load(); });

  // Live WS-driven patch: on every option_tick that matches (underlying,
  // expiry, strike, side) in the currently-loaded chain, update the leg
  // in place. Svelte's $state proxy makes the row mutation reactive.
  $effect(() => {
    const ticks = $optionTicks;
    if (!data) return;
    for (const t of Object.values(ticks) as OptionTick[]) {
      if (t.underlying !== underlying) continue;
      if (data.expiry && t.expiry && t.expiry !== data.expiry) continue;
      const row = data.rows.find((r) => r.strike === t.strike);
      const leg = row && (t.optionType === 'CE' ? row.CE : row.PE);
      if (!leg) continue;
      if (t.ltp != null) leg.ltp = t.ltp;
      if (t.oi != null) leg.oi = t.oi;
      if (t.oiChange != null) leg.oiChange = t.oiChange;
    }
  });

  // Window the rows around ATM ±10 strikes for readability.
  let windowed = $derived.by(() => {
    if (!data?.rows?.length) return [];
    const atmIdx = data.rows.findIndex((r) => r.strike === data!.atm);
    if (atmIdx < 0) return data.rows;
    return data.rows.slice(Math.max(0, atmIdx - 10), Math.min(data.rows.length, atmIdx + 11));
  });

  let maxOI = $derived.by(() => {
    if (!windowed.length) return 1;
    let m = 0;
    for (const r of windowed) {
      if ((r.CE?.oi ?? 0) > m) m = r.CE!.oi!;
      if ((r.PE?.oi ?? 0) > m) m = r.PE!.oi!;
    }
    return m || 1;
  });

  function oiBar(oi: number | undefined | null, side: 'CE' | 'PE'): string {
    const pct = Math.min(100, ((oi ?? 0) / maxOI) * 100);
    const color = side === 'CE' ? 'rgba(255,85,119,0.2)' : 'rgba(38,215,130,0.2)';
    const dir = side === 'CE' ? 'to left' : 'to right';
    return `background: linear-gradient(${dir}, ${color} ${pct}%, transparent ${pct}%)`;
  }

  function strikeUrl(strike: number, side: 'CE' | 'PE'): string {
    if (!data) return '#';
    // Hyphen-delimited so the server can parse it back into (underlying, expiry,
    // strike, type). Format: NIFTY-16JUN2026-23250-CE.
    const sym = `${underlying}-${data.expiry}-${strike}-${side}`;
    return `${base}/strike/${encodeURIComponent(sym)}`;
  }
</script>

<div class="card overflow-hidden">
  <div class="px-3 py-2 border-b border-line flex items-center gap-3">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Option Chain</span>
    {#if data}
      <span class="text-[10px] text-ink-dim">exp {data.expiry} · spot {fmtNum(data.spot)} · ATM {data.atm}</span>
      <span class="text-[10px] text-ink-dim">
        PCR <span class="text-ink num">{data.analytics.pcr.pcr ?? '—'}</span>
        · IV <span class="text-ink num">{data.analytics.ivRegime.atmIV ?? '—'}</span>
        <span class="text-ink-muted">({data.analytics.ivRegime.label})</span>
      </span>
      <span class="text-[10px] text-ink-dim">
        Max Pain <span class="num text-accent-warn">{data.analytics.maxPain.strike}</span>
      </span>
    {/if}
    <div class="ml-auto text-[10px] text-ink-dim">25s refresh</div>
  </div>

  {#if err}
    <div class="p-4 text-[11px] text-accent-bear">{err}</div>
  {:else if !data}
    <div class="p-3">
      <Skeleton variant="table" rows={12} cols={9} />
    </div>
  {:else}
    <div class="overflow-x-auto">
      <table class="w-full text-[11px]">
        <thead class="bg-bg-700/50 text-ink-dim sticky top-0">
          <tr>
            <th colspan="4" class="text-center font-normal py-1.5 text-accent-bear/70">CALL</th>
            <th class="text-center font-medium py-1.5 text-ink">STRIKE</th>
            <th colspan="4" class="text-center font-normal py-1.5 text-accent-bull/70">PUT</th>
          </tr>
          <tr class="text-[10px]">
            <th class="text-right font-normal py-1 pr-2">OI</th>
            <th class="text-right font-normal py-1 pr-2">IV</th>
            <th class="text-right font-normal py-1 pr-2">Δ</th>
            <th class="text-right font-normal py-1 pr-3">LTP</th>
            <th class="text-center font-normal py-1"></th>
            <th class="text-left font-normal py-1 pl-3">LTP</th>
            <th class="text-left font-normal py-1 pl-2">Δ</th>
            <th class="text-left font-normal py-1 pl-2">IV</th>
            <th class="text-left font-normal py-1 pl-2">OI</th>
          </tr>
        </thead>
        <tbody class="num">
          {#each windowed as r (r.strike)}
            {@const isAtm = r.strike === data!.atm}
            {@const isMaxPain = r.strike === data!.analytics.maxPain.strike}
            <tr class={`border-t border-line/40 ${isAtm ? 'bg-accent-info/10' : ''}`}>
              <td class="py-1 pr-2 text-right" style={oiBar(r.CE?.oi, 'CE')}>{fmtCompact(r.CE?.oi)}</td>
              <td class="py-1 pr-2 text-right text-ink-muted">{r.CE?.iv != null ? r.CE.iv.toFixed(1) : '—'}</td>
              <td class="py-1 pr-2 text-right text-ink-muted">{r.CE?.delta != null ? r.CE.delta.toFixed(2) : '—'}</td>
              <td class="py-1 pr-3 text-right text-accent-bear">
                <a href={strikeUrl(r.strike, 'CE')} class="hover:underline">{r.CE?.ltp != null ? fmtNum(r.CE.ltp, 1) : '—'}</a>
              </td>
              <td class={`py-1 text-center font-medium ${isAtm ? 'text-accent-info' : 'text-ink'}`}>
                <div class="inline-flex items-center gap-1">
                  {r.strike}
                  {#if isMaxPain}<span class="inline-block h-1.5 w-1.5 rounded-full bg-accent-warn" title="Max Pain"></span>{/if}
                </div>
              </td>
              <td class="py-1 pl-3 text-accent-bull">
                <a href={strikeUrl(r.strike, 'PE')} class="hover:underline">{r.PE?.ltp != null ? fmtNum(r.PE.ltp, 1) : '—'}</a>
              </td>
              <td class="py-1 pl-2 text-ink-muted">{r.PE?.delta != null ? r.PE.delta.toFixed(2) : '—'}</td>
              <td class="py-1 pl-2 text-ink-muted">{r.PE?.iv != null ? r.PE.iv.toFixed(1) : '—'}</td>
              <td class="py-1 pl-2 text-right" style={oiBar(r.PE?.oi, 'PE')}>{fmtCompact(r.PE?.oi)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
