<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots, optionTicks } from '$lib/stores/feed';
  import { fmtNum } from '$lib/format';
  import { legSymbolToUrlSym } from '$lib/api/idea_helpers';
  import type { Idea, Underlying } from '$lib/api/types';

  let { idea }: { idea: Idea } = $props();

  let currentPremium = $state<number | null>(null);
  let currentDelta = $state<number | null>(null);
  let currentIv = $state<number | null>(null);
  let currentTheta = $state<number | null>(null);
  let currentOi = $state<number | null>(null);
  let err = $state<string | null>(null);
  let peak = $state<number | null>(null);
  let trough = $state<number | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  // start.sh audit fix: derive every idea.* field via $derived so the tracker
  // updates when the parent hot-swaps the idea prop (e.g. status change).
  let isCe = $derived(idea.trade_type === 'CE_buy');
  let entry = $derived(idea.premium_at_emit ?? idea.enrichment?.premium?.entry ?? null);
  let stopP = $derived(idea.enrichment?.premium?.stop ?? null);
  let t1P = $derived(idea.enrichment?.premium?.target_1 ?? null);
  let t2P = $derived(idea.enrichment?.premium?.target_2 ?? null);
  let riskPerLot = $derived(idea.enrichment?.premium?.risk_per_lot ?? null);
  let pctT1 = $derived(idea.enrichment?.premium?.pct_t1 ?? null);
  let pctT2 = $derived(idea.enrichment?.premium?.pct_t2 ?? null);
  let spotAtEmit = $derived(idea.spot ?? idea.enrichment?.spot ?? null);
  let stopSpot = $derived(idea.stop ?? null);
  let t1Spot = $derived(idea.target_1 ?? null);
  let t2Spot = $derived(idea.target_2 ?? null);
  let riskPoints = $derived(idea.risk_points ?? null);
  let strike = $derived(idea.strike ?? idea.enrichment?.pickedStrike ?? null);
  let atm = $derived(idea.enrichment?.atm ?? null);
  let expiry = $derived(idea.enrichment?.expiry ?? null);

  let rawLeg = $derived(idea.leg_symbol || idea.enrichment?.leg?.symbol || '');
  let apiSym = $derived(legSymbolToUrlSym(rawLeg) || rawLeg);

  // Greeks at emit
  let deltaEmit = $derived(idea.delta ?? idea.enrichment?.leg?.delta ?? null);
  let thetaEmit = $derived(idea.theta ?? idea.enrichment?.leg?.theta ?? null);
  let ivEmit = $derived(idea.iv ?? idea.enrichment?.leg?.iv ?? null);
  let oiEmit = $derived(idea.oi ?? idea.enrichment?.leg?.oi ?? null);
  let ivRegime = $derived(idea.iv_regime ?? idea.enrichment?.ivRegime?.label ?? null);
  let atmIv = $derived(idea.atm_iv ?? idea.enrichment?.ivRegime?.atmIV ?? null);
  let maxPain = $derived(idea.max_pain ?? idea.enrichment?.maxPain?.strike ?? null);
  let maxPainBias = $derived(idea.max_pain_bias ?? idea.enrichment?.maxPain?.bias ?? null);
  let pcr = $derived(idea.pcr ?? idea.enrichment?.pcr?.value ?? null);

  // Live underlying spot
  let underlyingKey = $derived.by<Underlying>(() => {
    const s = (idea.symbol || '').split(':')[1] || 'NIFTY';
    return s.toUpperCase() as Underlying;
  });
  let liveSpot = $derived($spots[underlyingKey]?.ltp ?? null);

  async function load() {
    if (!apiSym) { err = 'no leg symbol'; return; }
    try {
      const r = await market.strikeSnapshot(apiSym);
      const ltp = r.leg.ltp ?? null;
      currentPremium = ltp;
      currentDelta = r.leg.delta ?? null;
      currentIv = r.leg.iv ?? null;
      currentTheta = r.leg.theta ?? null;
      currentOi = r.leg.oi ?? null;
      err = null;
      if (ltp != null) {
        peak = peak == null ? ltp : Math.max(peak, ltp);
        trough = trough == null ? ltp : Math.min(trough, ltp);
      }
    } catch (e) { err = (e as Error).message; }
  }
  // Baseline snapshot poll — refreshes delta / theta / IV / OI (not in tick
  // stream). Bumped to 30s since ltp updates from the live SSE tick pipeline
  // below on every WebSocket option tick (~100-500ms).
  onMount(() => { load(); pollTimer = setInterval(load, 30_000); });
  onDestroy(() => clearInterval(pollTimer));

  // Live-tick overlay: whenever a fresh tick lands for this idea's leg symbol
  // (via /api/stream option_tick SSE events), override the polled premium so
  // the P&L, ladder position, MFE/MAE, and zone label all update in real time.
  // The store keys by leg symbol (feed.ts falls back to symbol when the tick
  // payload has no token field).
  $effect(() => {
    const tick = $optionTicks[rawLeg];
    if (!tick || tick.ltp == null) return;
    currentPremium = tick.ltp;
    if (tick.oi != null) currentOi = tick.oi;
    peak = peak == null ? tick.ltp : Math.max(peak, tick.ltp);
    trough = trough == null ? tick.ltp : Math.min(trough, tick.ltp);
  });

  // Live P&L %
  let pnlPct = $derived.by(() => {
    if (entry == null || currentPremium == null) return null;
    return ((currentPremium - entry) / entry) * 100;
  });

  // Ladder position 0..100 (SL ← entry → T2)
  let ladderPct = $derived.by(() => {
    if (currentPremium == null || entry == null || stopP == null || t2P == null) return null;
    const p = currentPremium;
    if (p <= stopP) return 0;
    if (p >= t2P) return 100;
    if (p < entry) return ((p - stopP) / (entry - stopP)) * 50;
    return 50 + ((p - entry) / (t2P - entry)) * 50;
  });
  let t1LadderPct = $derived.by(() => {
    if (entry == null || t1P == null || t2P == null || t2P === entry) return null;
    return 50 + ((t1P - entry) / (t2P - entry)) * 50;
  });

  // Time elapsed
  let elapsedMin = $state<number | null>(null);
  let timerId: ReturnType<typeof setInterval>;
  onMount(() => {
    function tick() {
      if (!idea.created_at) return;
      const created = new Date(idea.created_at).getTime();
      elapsedMin = Math.floor((Date.now() - created) / 60000);
    }
    tick();
    timerId = setInterval(tick, 15_000);
  });
  onDestroy(() => clearInterval(timerId));

  let urgency = $derived.by(() => {
    if (elapsedMin == null) return 'ok';
    if (elapsedMin >= 20) return 'critical';
    if (elapsedMin >= 15) return 'warn';
    return 'ok';
  });

  let currentZone = $derived.by(() => {
    if (currentPremium == null || entry == null || stopP == null || t1P == null || t2P == null) return null;
    const p = currentPremium;
    if (p >= t2P) return { txt: 'AT T2', tone: 'bull-deep' };
    if (p >= t1P) return { txt: 'PAST T1', tone: 'bull' };
    if (p >= entry) return { txt: 'ABOVE ENTRY', tone: 'bull-light' };
    if (p >= (entry + stopP) / 2) return { txt: 'BELOW ENTRY', tone: 'bear-light' };
    return { txt: 'NEAR SL', tone: 'bear' };
  });

  function toneCls(t: string): { bg: string; border: string; txt: string } {
    if (t === 'bull-deep') return { bg: 'bg-accent-bull/20', border: 'border-accent-bull/50', txt: 'text-accent-bull' };
    if (t === 'bull') return { bg: 'bg-accent-bull/12', border: 'border-accent-bull/35', txt: 'text-accent-bull' };
    if (t === 'bull-light') return { bg: 'bg-accent-bull/8', border: 'border-accent-bull/25', txt: 'text-accent-bull/80' };
    if (t === 'bear-light') return { bg: 'bg-accent-bear/8', border: 'border-accent-bear/25', txt: 'text-accent-bear/80' };
    if (t === 'bear') return { bg: 'bg-accent-bear/15', border: 'border-accent-bear/40', txt: 'text-accent-bear' };
    return { bg: 'bg-bg-700/40', border: 'border-line', txt: 'text-ink-muted' };
  }
  let zoneCls = $derived(currentZone ? toneCls(currentZone.tone) : { bg: '', border: 'border-line', txt: 'text-ink' });

  let mfePct = $derived.by(() => (entry != null && peak != null) ? ((peak - entry) / entry) * 100 : null);
  let maePct = $derived.by(() => (entry != null && trough != null) ? ((trough - entry) / entry) * 100 : null);

  let confBadge = $derived.by(() => {
    const c = idea.confidence || '';
    if (c === 'High') return { txt: 'HIGH', cls: 'bg-accent-info/20 text-accent-info' };
    if (c === 'Medium') return { txt: 'MED', cls: 'bg-accent-warn/20 text-accent-warn' };
    return { txt: 'LOW', cls: 'bg-ink-dim/20 text-ink-muted' };
  });

  function pctFromEntry(v: number | null): string {
    if (v == null || entry == null) return '';
    const p = ((v - entry) / entry) * 100;
    return (p >= 0 ? '+' : '') + p.toFixed(1) + '%';
  }

  function fmtIST(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false
    });
  }
</script>

<div class="card overflow-hidden border {zoneCls.border}">
  <!-- 1. HEADER -->
  <div class="{zoneCls.bg} px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap">
    <span class="text-[13px] font-bold uppercase {isCe ? 'text-accent-bull' : 'text-accent-bear'}">
      {isCe ? '↗ CE' : '↘ PE'} {strike ?? ''}
    </span>
    <span class="text-[10px] text-ink-dim num">{rawLeg}</span>
    <span class="text-[9px] uppercase px-1.5 py-0.5 rounded {confBadge.cls}">{confBadge.txt}</span>
    {#if idea.created_at}
      <span class="text-[10px] text-ink-dim">{fmtIST(idea.created_at)}</span>
    {/if}
    {#if currentZone}
      <span class="text-[10px] uppercase font-semibold ml-auto {zoneCls.txt}">{currentZone.txt}</span>
    {/if}
  </div>

  <div class="p-3 space-y-3">
    <!-- 2. LIVE P&L headline -->
    <div class="flex items-baseline justify-between gap-3">
      <div>
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Live P&L</div>
        {#if pnlPct != null}
          <div class="num text-3xl font-bold {pnlPct >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
            {pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(1)}%
          </div>
        {:else}
          <div class="num text-2xl text-ink-dim">—</div>
        {/if}
      </div>
      <div class="text-right">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Current · Entry</div>
        <div class="num text-2xl">
          <span class={pnlPct != null && pnlPct >= 0 ? 'text-accent-bull' : pnlPct != null ? 'text-accent-bear' : 'text-ink'}>
            {currentPremium != null ? fmtNum(currentPremium, 2) : '—'}
          </span>
          <span class="text-ink-dim mx-1 text-lg">·</span>
          <span class="text-ink-muted text-lg">{entry != null ? fmtNum(entry, 2) : '—'}</span>
        </div>
      </div>
    </div>

    <!-- 3. LADDER BAR -->
    {#if ladderPct != null && stopP != null && entry != null && t1P != null && t2P != null}
      <div>
        <div class="relative h-4 rounded-md bg-bg-700/40 overflow-hidden border border-line">
          <div class="absolute inset-y-0 left-0" style="width:50%; background: linear-gradient(to right, rgba(255,85,119,0.35), rgba(255,85,119,0.08));"></div>
          <div class="absolute inset-y-0 right-0" style="width:50%; background: linear-gradient(to left, rgba(38,215,130,0.35), rgba(38,215,130,0.08));"></div>
          <div class="absolute top-0 bottom-0 border-l border-dashed border-accent-bull/50" style="left:50%"></div>
          {#if t1LadderPct != null}
            <div class="absolute top-0 bottom-0 border-l border-dashed border-accent-bull/30" style="left:{t1LadderPct.toFixed(1)}%"></div>
          {/if}
          <div class="absolute top-1/2 -translate-y-1/2 w-1 h-full bg-white rounded-full"
               style="left: calc({ladderPct.toFixed(1)}% - 2px); box-shadow: 0 0 6px rgba(255,255,255,0.7);"></div>
        </div>
        <div class="flex justify-between text-[9px] num mt-1">
          <span class="text-accent-bear">SL {fmtNum(stopP, 1)}</span>
          <span class="text-ink-muted">Entry {fmtNum(entry, 1)}</span>
          <span class="text-accent-bull/80">T1 {fmtNum(t1P, 1)}</span>
          <span class="text-accent-bull">T2 {fmtNum(t2P, 1)}</span>
        </div>
      </div>
    {/if}

    <!-- 4. LEVELS DETAIL -->
    <div class="rounded-md border border-line/50 bg-bg-700/20 divide-y divide-line/40">
      <div class="px-2.5 py-1 text-[10px] uppercase tracking-wider text-ink-dim">Levels · Premium</div>
      <table class="w-full text-[11px] num">
        <tbody>
          <tr class="border-t border-line/40">
            <td class="py-1 pl-2.5 text-ink-muted">Entry</td>
            <td class="py-1 text-right text-ink font-semibold">{entry != null ? fmtNum(entry, 2) : '—'}</td>
            <td class="py-1 pr-2.5 text-right text-[10px] text-ink-dim">baseline</td>
          </tr>
          <tr class="border-t border-line/40">
            <td class="py-1 pl-2.5 text-accent-bear">Stop</td>
            <td class="py-1 text-right text-ink">{stopP != null ? fmtNum(stopP, 2) : '—'}</td>
            <td class="py-1 pr-2.5 text-right text-accent-bear/80 text-[10px]">{pctFromEntry(stopP)}</td>
          </tr>
          <tr class="border-t border-line/40">
            <td class="py-1 pl-2.5 text-accent-bull/70">Target 1</td>
            <td class="py-1 text-right text-ink">{t1P != null ? fmtNum(t1P, 2) : '—'}</td>
            <td class="py-1 pr-2.5 text-right text-accent-bull/80 text-[10px]">
              {pctT1 != null ? '+' + pctT1.toFixed(1) + '%' : pctFromEntry(t1P)}
            </td>
          </tr>
          <tr class="border-t border-line/40">
            <td class="py-1 pl-2.5 text-accent-bull">Target 2</td>
            <td class="py-1 text-right text-ink">{t2P != null ? fmtNum(t2P, 2) : '—'}</td>
            <td class="py-1 pr-2.5 text-right text-accent-bull text-[10px]">
              {pctT2 != null ? '+' + pctT2.toFixed(1) + '%' : pctFromEntry(t2P)}
            </td>
          </tr>
          {#if riskPerLot != null}
            <tr class="border-t border-line/40 bg-bg-900/40">
              <td class="py-1 pl-2.5 text-[10px] text-ink-dim uppercase">Risk / lot</td>
              <td class="py-1 text-right text-ink">₹{fmtNum(riskPerLot, 0)}</td>
              <td class="py-1 pr-2.5 text-right text-[10px] text-ink-dim">
                R/R {pctT1 != null && stopP != null && entry != null ? (pctT1 / Math.abs(((stopP - entry) / entry) * 100)).toFixed(1) : '—'}
                · {pctT2 != null && stopP != null && entry != null ? (pctT2 / Math.abs(((stopP - entry) / entry) * 100)).toFixed(1) : '—'}
              </td>
            </tr>
          {/if}
        </tbody>
      </table>
    </div>

    <!-- 5. SPOT / STRIKE CONTEXT -->
    <div class="grid grid-cols-2 gap-2">
      <div class="rounded-md border border-line/50 bg-bg-700/20 p-2.5">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim mb-1">Underlying · Spot</div>
        <table class="w-full text-[11px] num">
          <tbody>
            <tr><td class="py-0.5 text-ink-muted">At emit</td><td class="py-0.5 text-right text-ink">{spotAtEmit != null ? fmtNum(spotAtEmit, 1) : '—'}</td></tr>
            <tr><td class="py-0.5 text-ink-muted">Live</td>
              <td class="py-0.5 text-right {liveSpot != null && spotAtEmit != null && ((isCe && liveSpot >= spotAtEmit) || (!isCe && liveSpot <= spotAtEmit)) ? 'text-accent-bull' : liveSpot != null && spotAtEmit != null ? 'text-accent-bear' : 'text-ink'}">
                {liveSpot != null ? fmtNum(liveSpot, 1) : '—'}
              </td>
            </tr>
            {#if liveSpot != null && spotAtEmit != null}
              <tr><td class="py-0.5 text-ink-dim text-[10px]">Δ from emit</td>
                <td class="py-0.5 text-right text-[10px] {liveSpot >= spotAtEmit ? 'text-accent-bull' : 'text-accent-bear'}">
                  {liveSpot >= spotAtEmit ? '+' : ''}{(liveSpot - spotAtEmit).toFixed(1)} pts
                </td>
              </tr>
            {/if}
            {#if stopSpot != null && t1Spot != null && t2Spot != null}
              <tr class="border-t border-line/40"><td class="py-0.5 text-accent-bear text-[10px]">Spot Stop</td><td class="py-0.5 text-right text-ink">{fmtNum(stopSpot, 1)}</td></tr>
              <tr><td class="py-0.5 text-accent-bull/70 text-[10px]">Spot T1</td><td class="py-0.5 text-right text-ink">{fmtNum(t1Spot, 1)}</td></tr>
              <tr><td class="py-0.5 text-accent-bull text-[10px]">Spot T2</td><td class="py-0.5 text-right text-ink">{fmtNum(t2Spot, 1)}</td></tr>
              {#if riskPoints != null}
                <tr><td class="py-0.5 text-ink-dim text-[10px]">Risk</td><td class="py-0.5 text-right text-ink-muted text-[10px] num">{riskPoints} pts</td></tr>
              {/if}
            {/if}
          </tbody>
        </table>
      </div>

      <div class="rounded-md border border-line/50 bg-bg-700/20 p-2.5">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim mb-1">Strike · Expiry</div>
        <table class="w-full text-[11px] num">
          <tbody>
            <tr><td class="py-0.5 text-ink-muted">Strike</td><td class="py-0.5 text-right text-ink">{strike ?? '—'}</td></tr>
            {#if atm != null}
              <tr><td class="py-0.5 text-ink-muted">ATM</td>
                <td class="py-0.5 text-right text-ink">{atm}
                  <span class="text-[9px] text-ink-dim ml-1">
                    ({strike != null ? (strike > atm ? 'OTM' : strike < atm ? 'ITM' : 'ATM') : ''})
                  </span>
                </td>
              </tr>
            {/if}
            {#if expiry}<tr><td class="py-0.5 text-ink-muted">Expiry</td><td class="py-0.5 text-right text-ink">{expiry}</td></tr>{/if}
            <tr class="border-t border-line/40"><td class="py-0.5 text-ink-dim text-[10px]">OI @ emit</td><td class="py-0.5 text-right text-ink-muted num text-[10px]">{oiEmit != null ? fmtNum(oiEmit, 0) : '—'}</td></tr>
            <tr><td class="py-0.5 text-ink-dim text-[10px]">OI now</td><td class="py-0.5 text-right text-ink-muted num text-[10px]">{currentOi != null ? fmtNum(currentOi, 0) : '—'}</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 6. GREEKS + OPTIONS CONTEXT -->
    <div class="rounded-md border border-line/50 bg-bg-700/20 p-2.5">
      <div class="text-[10px] uppercase tracking-wider text-ink-dim mb-1.5">Greeks · @emit → now</div>
      <div class="grid grid-cols-4 gap-2 text-[11px] num">
        <div>
          <div class="text-[9px] text-ink-dim uppercase">Δ Delta</div>
          <div class="text-ink">{deltaEmit != null ? deltaEmit.toFixed(2) : '—'}
            <span class="text-ink-dim mx-0.5">→</span>
            <span class={currentDelta != null && deltaEmit != null && currentDelta > deltaEmit ? 'text-accent-bull' : currentDelta != null && deltaEmit != null && currentDelta < deltaEmit ? 'text-accent-bear' : 'text-ink'}>
              {currentDelta != null ? currentDelta.toFixed(2) : '—'}
            </span>
          </div>
        </div>
        <div>
          <div class="text-[9px] text-ink-dim uppercase">θ Theta</div>
          <div class="text-ink">{thetaEmit != null ? thetaEmit.toFixed(1) : '—'}
            <span class="text-ink-dim mx-0.5">→</span>
            <span class="text-ink">{currentTheta != null ? currentTheta.toFixed(1) : '—'}</span>
          </div>
        </div>
        <div>
          <div class="text-[9px] text-ink-dim uppercase">IV</div>
          <div class="text-ink">{ivEmit != null ? ivEmit.toFixed(1) : '—'}
            <span class="text-ink-dim mx-0.5">→</span>
            <span class={currentIv != null && ivEmit != null && currentIv > ivEmit ? 'text-accent-bull' : currentIv != null && ivEmit != null && currentIv < ivEmit ? 'text-accent-bear' : 'text-ink'}>
              {currentIv != null ? currentIv.toFixed(1) : '—'}
            </span>
          </div>
        </div>
        <div>
          <div class="text-[9px] text-ink-dim uppercase">IV Regime</div>
          <div class="text-ink capitalize">{ivRegime ?? '—'}
            {#if atmIv != null}
              <span class="text-[9px] text-ink-dim ml-0.5 num">(ATM {atmIv.toFixed(1)})</span>
            {/if}
          </div>
        </div>
      </div>
    </div>

    <!-- 7. OPTIONS FLOW CONTEXT -->
    <div class="grid grid-cols-2 gap-2">
      <div class="rounded-md border border-line/50 bg-bg-700/20 p-2.5">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Max Pain</div>
        <div class="num text-sm font-semibold text-ink mt-0.5">{maxPain ?? '—'}
          {#if maxPainBias}
            <span class="text-[10px] uppercase ml-1
                         {maxPainBias === 'tailwind' ? 'text-accent-bull'
                          : maxPainBias === 'headwind' ? 'text-accent-bear'
                          : 'text-ink-muted'}">
              {maxPainBias}
            </span>
          {/if}
        </div>
        {#if maxPain != null && liveSpot != null}
          <div class="text-[10px] text-ink-dim num mt-0.5">
            spot {liveSpot >= maxPain ? '+' : ''}{(liveSpot - maxPain).toFixed(0)} vs MP
          </div>
        {/if}
      </div>
      <div class="rounded-md border border-line/50 bg-bg-700/20 p-2.5">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">PCR @ emit</div>
        <div class="num text-sm font-semibold text-ink mt-0.5">
          {pcr != null ? pcr.toFixed(2) : '—'}
          {#if pcr != null}
            <span class="text-[10px] uppercase ml-1
                         {pcr >= 1.3 ? 'text-accent-bull' : pcr < 0.7 ? 'text-accent-bear' : 'text-ink-muted'}">
              {pcr >= 1.3 ? 'bullish' : pcr < 0.7 ? 'bearish' : 'neutral'}
            </span>
          {/if}
        </div>
      </div>
    </div>

    <!-- 8. TRADE THESIS -->
    {#if idea.reasoning?.length}
      <div class="rounded-md border border-accent-info/25 bg-accent-info/5 p-2.5">
        <div class="text-[10px] uppercase tracking-wider text-accent-info font-semibold mb-1">
          Thesis · {idea.reasoning.length} reason{idea.reasoning.length > 1 ? 's' : ''}
        </div>
        <ul class="space-y-0.5 text-[11px] text-ink pl-4 list-disc marker:text-accent-info/60 leading-snug">
          {#each idea.reasoning as r}<li>{r}</li>{/each}
        </ul>
      </div>
    {/if}

    <!-- 9. WARNINGS -->
    {#if idea.warnings?.length}
      <div class="rounded-md border border-accent-warn/30 bg-accent-warn/8 p-2.5">
        <div class="text-[10px] uppercase tracking-wider text-accent-warn font-semibold mb-1">
          ⚠ Warnings · {idea.warnings.length}
        </div>
        <ul class="space-y-0.5 text-[11px] text-ink pl-4 list-disc marker:text-accent-warn/70 leading-snug">
          {#each idea.warnings as w}<li>{w}</li>{/each}
        </ul>
      </div>
    {/if}

    <!-- 10. INVALIDATION -->
    {#if idea.invalidation}
      <div class="rounded-md border border-accent-bear/25 bg-accent-bear/5 p-2.5">
        <div class="text-[10px] uppercase tracking-wider text-accent-bear font-semibold mb-1">Invalidation</div>
        <div class="text-[11px] text-ink leading-snug">{idea.invalidation}</div>
      </div>
    {/if}

    <!-- 11. TIME + SESSION METRICS -->
    <div class="grid grid-cols-3 gap-2 text-[10px]">
      <div class="rounded bg-bg-700/40 px-2 py-1.5">
        <div class="text-ink-dim uppercase tracking-wider text-[9px]">Time in trade</div>
        <div class="num font-semibold {urgency === 'critical' ? 'text-accent-bear' : urgency === 'warn' ? 'text-accent-warn' : 'text-ink'}">
          {elapsedMin != null ? elapsedMin + 'm' : '—'}
          {#if urgency === 'critical'}<span class="text-[8px] ml-1">⚠ time stop</span>
          {:else if urgency === 'warn'}<span class="text-[8px] ml-1">approaching</span>
          {/if}
        </div>
      </div>
      <div class="rounded bg-bg-700/40 px-2 py-1.5">
        <div class="text-ink-dim uppercase tracking-wider text-[9px]">Session MFE / MAE</div>
        <div class="num text-[10px]">
          <span class="text-accent-bull">{mfePct != null ? (mfePct >= 0 ? '+' : '') + mfePct.toFixed(1) + '%' : '—'}</span>
          <span class="text-ink-dim mx-1">·</span>
          <span class="text-accent-bear">{maePct != null ? maePct.toFixed(1) + '%' : '—'}</span>
        </div>
      </div>
      <div class="rounded bg-bg-700/40 px-2 py-1.5">
        <div class="text-ink-dim uppercase tracking-wider text-[9px]">Peak · Trough</div>
        <div class="num text-[10px] text-ink">
          <span class="text-accent-bull">{peak != null ? fmtNum(peak, 1) : '—'}</span>
          <span class="text-ink-dim mx-1">·</span>
          <span class="text-accent-bear">{trough != null ? fmtNum(trough, 1) : '—'}</span>
        </div>
      </div>
    </div>

    {#if err}
      <div class="text-[10px] text-accent-bear">live tracking error: {err}</div>
    {/if}
  </div>
</div>
