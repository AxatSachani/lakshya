<script lang="ts">
  import type { StrikeSnapshot } from '$lib/api/types';
  import { fmtNum, fmtCompact, fmtPct } from '$lib/format';

  let { snap }: { snap: StrikeSnapshot | null } = $props();

  let leg = $derived(snap?.leg);
  let ce = $derived(snap?.parsed.optionType === 'CE');

  // Theta as % of LTP per day (decay velocity).
  let thetaPctDay = $derived.by(() => {
    if (!leg?.theta || !leg?.ltp) return null;
    return (leg.theta / leg.ltp) * 100;
  });

  // ITM/OTM hint vs spot.
  let moneyness = $derived.by(() => {
    if (!snap?.spot || !snap?.parsed) return null;
    const itm = ce ? snap.spot > snap.parsed.strike : snap.spot < snap.parsed.strike;
    const distance = Math.abs(snap.spot - snap.parsed.strike);
    return { itm, distance };
  });
</script>

<div class="card card-pad space-y-3">
  <div class="flex items-center justify-between">
    <div class="text-xs uppercase tracking-wider text-ink-muted">Live Greeks</div>
    <span class={`pill ${ce ? 'pill-bear' : 'pill-bull'}`}>
      {snap?.parsed.optionType || '—'} {snap?.parsed.strike || ''}
    </span>
  </div>

  {#if !snap}
    <div class="h-32 rounded bg-bg-700/40 animate-pulse"></div>
  {:else}
    <!-- LTP + spot row -->
    <div class="grid grid-cols-2 gap-2">
      <div class="rounded-md bg-bg-700/50 px-3 py-2">
        <div class="text-[10px] uppercase text-ink-dim">LTP</div>
        <div class="num text-xl">{fmtNum(leg?.ltp, 2)}</div>
      </div>
      <div class="rounded-md bg-bg-700/50 px-3 py-2">
        <div class="text-[10px] uppercase text-ink-dim">Spot</div>
        <div class="num text-xl">{fmtNum(snap.spot, 2)}</div>
        {#if moneyness}
          <div class="text-[10px] mt-0.5 {moneyness.itm ? 'text-accent-bull' : 'text-ink-dim'}">
            {moneyness.itm ? 'ITM' : 'OTM'} by {fmtNum(moneyness.distance, 0)}
          </div>
        {/if}
      </div>
    </div>

    <!-- Greeks grid -->
    <div class="grid grid-cols-3 gap-2 text-[11px]">
      <div class="rounded-md bg-bg-700/40 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">Δ Delta</div>
        <div class="num text-sm text-ink">{leg?.delta != null ? leg.delta.toFixed(3) : '—'}</div>
      </div>
      <div class="rounded-md bg-bg-700/40 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">θ Theta/day</div>
        <div class="num text-sm text-accent-bear">{leg?.theta != null ? leg.theta.toFixed(2) : '—'}</div>
        {#if thetaPctDay != null}<div class="text-[10px] text-ink-dim">{thetaPctDay.toFixed(1)}%/day</div>{/if}
      </div>
      <div class="rounded-md bg-bg-700/40 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">vega/1%</div>
        <div class="num text-sm text-ink">{leg?.vega != null ? leg.vega.toFixed(2) : '—'}</div>
      </div>
      <div class="rounded-md bg-bg-700/40 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">γ Gamma</div>
        <div class="num text-sm text-ink">{leg?.gamma != null ? leg.gamma.toFixed(4) : '—'}</div>
      </div>
      <div class="rounded-md bg-bg-700/40 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">IV %</div>
        <div class="num text-sm text-ink">{leg?.iv != null ? leg.iv.toFixed(2) : '—'}</div>
        {#if snap.ivRegime}<div class="text-[10px] text-ink-dim">ATM {snap.ivRegime.atmIV?.toFixed(2)} {snap.ivRegime.label}</div>{/if}
      </div>
      <div class="rounded-md bg-bg-700/40 px-2.5 py-1.5">
        <div class="text-[10px] uppercase text-ink-dim">OI</div>
        <div class="num text-sm text-ink">{fmtCompact(leg?.oi)}</div>
        {#if leg?.oiChange != null}<div class="text-[10px] {leg.oiChange >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">{leg.oiChange >= 0 ? '+' : ''}{fmtCompact(leg.oiChange)}</div>{/if}
      </div>
    </div>

    <!-- Context: ATM, max pain, PCR -->
    <div class="flex items-center gap-3 text-[10px] text-ink-dim pt-1 border-t border-line">
      <span>ATM <span class="num text-ink">{snap.atm}</span></span>
      <span>MP <span class="num text-accent-warn">{snap.maxPain}</span></span>
      <span>PCR <span class="num text-ink">{snap.pcr?.pcr ?? '—'}</span></span>
      <span class="ml-auto">{snap.expiry}</span>
    </div>
  {/if}
</div>
