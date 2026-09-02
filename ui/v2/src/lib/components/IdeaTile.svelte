<script lang="ts">
  import { fmtNum } from '$lib/format';
  import type { Idea } from '$lib/api/types';
  import { t2ReachedAfterT1 } from '$lib/api/idea_helpers';
  import IdeaActions from './IdeaActions.svelte';
  import PlaceTradeButton from './PlaceTradeButton.svelte';

  // `showAutoTradeButton` defaults to false — only the dashboard's open-ideas
  // list (IdeasTab.svelte) opts in. History-tab grid view leaves it off so
  // there's no "place trade" affordance on closed / dismissed ideas.
  let {
    idea, onChanged, showAutoTradeButton = false,
  }: {
    idea: Idea;
    onChanged?: (updated: Idea) => void;
    showAutoTradeButton?: boolean;
  } = $props();

  let expanded = $state(false);

  // start.sh audit fix: derive these off `idea` reactively — otherwise a
  // parent that updates the idea (e.g. auto-label completes) leaves the
  // tile showing stale entry/stop/T1/T2 values.
  let isCe = $derived(idea.trade_type === 'CE_buy');
  let entry = $derived(idea.premium_at_emit ?? idea.enrichment?.premium?.entry ?? null);
  let stopP = $derived(idea.enrichment?.premium?.stop ?? null);
  let t1P = $derived(idea.enrichment?.premium?.target_1 ?? null);
  let t2P = $derived(idea.enrichment?.premium?.target_2 ?? null);

  // Status color
  let statusMeta = $derived.by(() => {
    const s = idea.status;
    if (s === 'hit_t2') return { txt: 'HIT T2', tone: 'bull-deep', cls: 'text-accent-bull bg-accent-bull/25' };
    if (s === 'hit_t1') return { txt: 'HIT T1', tone: 'bull', cls: 'text-accent-bull bg-accent-bull/15' };
    if (s === 'followed') return { txt: 'FOLLOWED', tone: 'info', cls: 'text-accent-info bg-accent-info/15' };
    if (s === 'open') return { txt: 'OPEN', tone: 'info', cls: 'text-accent-info bg-accent-info/15' };
    if (s === 'hit_stop') return { txt: 'HIT SL', tone: 'bear', cls: 'text-accent-bear bg-accent-bear/15' };
    if (s === 'dismissed') return { txt: 'DISMISSED', tone: 'neutral', cls: 'text-ink-muted bg-ink-dim/15' };
    return { txt: (s || 'unknown').toUpperCase(), tone: 'neutral', cls: 'text-ink-muted bg-ink-dim/15' };
  });

  // Auto-label outcome pill (may differ from manual status)
  let autoMeta = $derived.by(() => {
    const s = idea.auto_label_status;
    if (!s) return null;
    if (s === 'hit_t2') return { txt: 'Auto: T2 hit', cls: 'text-accent-bull' };
    if (s === 'hit_t1') return { txt: 'Auto: T1 hit', cls: 'text-accent-bull/80' };
    if (s === 'hit_sl') return { txt: 'Auto: SL hit', cls: 'text-accent-bear' };
    if (s === 'expired') return { txt: 'Auto: expired', cls: 'text-ink-muted' };
    if (s === 'never_triggered') return { txt: 'Auto: never entered', cls: 'text-ink-dim' };
    return { txt: `Auto: ${s}`, cls: 'text-ink-dim' };
  });

  let confBadge = $derived.by(() => {
    const c = idea.confidence || '';
    if (c === 'High') return { txt: 'HIGH', cls: 'text-accent-info' };
    if (c === 'Medium') return { txt: 'MED', cls: 'text-accent-warn' };
    return { txt: 'LOW', cls: 'text-ink-muted' };
  });

  function fmtIST(iso: string | undefined): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  let mfePct = $derived(idea.auto_label_max_favor_pct ?? null);
  let maePct = $derived(idea.auto_label_max_adverse_pct ?? null);
  let nearMiss = $derived(!!idea.auto_label_near_miss);
  // "T2 reached" — hit_t1 label but price actually pushed past T2 later.
  // The labeler seals at first terminal touch and never upgrades; we show
  // the flag so a scale-out trader can see the second leg would have paid.
  let t2Reached = $derived(t2ReachedAfterT1(idea));

  // Border tone based on outcome
  let border = $derived.by(() => {
    if (idea.auto_label_status === 'hit_t2' || idea.status === 'hit_t2') return 'border-accent-bull/40';
    if (idea.auto_label_status === 'hit_t1' || idea.status === 'hit_t1') return 'border-accent-bull/25';
    if (idea.auto_label_status === 'hit_sl' || idea.status === 'hit_stop') return 'border-accent-bear/30';
    if (idea.status === 'open' || idea.status === 'followed') return 'border-accent-info/30';
    return 'border-line';
  });
</script>

<div class="card overflow-hidden border {border}">
  <div class="px-3 py-2 flex items-center gap-2 flex-wrap">
    <span class="text-[11px] font-bold uppercase {isCe ? 'text-accent-bull' : 'text-accent-bear'}">
      {isCe ? '↗ CE' : '↘ PE'} {idea.strike ?? ''}
    </span>
    <span class="text-[9px] uppercase font-medium {confBadge.cls}">{confBadge.txt}</span>
    {#if idea.engine_version}
      <span class="text-[9px] uppercase font-mono px-1 rounded {idea.engine_version === 'v2' ? 'bg-accent-info/20 text-accent-info' : 'bg-ink-dim/15 text-ink-muted'}"
            title={idea.engine_version === 'v2' ? 'V2 anticipation engine (two-stage: pressure + trigger)' : 'V1 momentum-confirmation engine'}>
        {idea.engine_version}
      </span>
    {/if}
    <span class="text-[10px] text-ink-dim">{fmtIST(idea.created_at)}</span>
    <div class="ml-auto flex items-center gap-1.5">
      {#if showAutoTradeButton && (idea.status === 'open' || idea.status === 'followed')}
        <PlaceTradeButton {idea} size="sm" />
      {/if}
      <span class="text-[9px] uppercase px-1.5 py-0.5 rounded {statusMeta.cls}">{statusMeta.txt}</span>
    </div>
  </div>

  <!-- Compact stats -->
  <div class="px-3 py-2 border-t border-line/40 grid grid-cols-4 gap-2 text-[10px]">
    <div>
      <div class="text-[9px] uppercase text-ink-dim">Entry</div>
      <div class="num text-ink font-medium">{entry != null ? fmtNum(entry, 1) : '—'}</div>
    </div>
    <div>
      <div class="text-[9px] uppercase text-ink-dim">Stop</div>
      <div class="num text-accent-bear/80">{stopP != null ? fmtNum(stopP, 1) : '—'}</div>
    </div>
    <div>
      <div class="text-[9px] uppercase text-ink-dim">T1 / T2</div>
      <div class="num text-accent-bull/80">{t1P != null ? fmtNum(t1P, 1) : '—'}<span class="text-ink-dim mx-0.5">/</span>{t2P != null ? fmtNum(t2P, 1) : '—'}</div>
    </div>
    <div>
      <div class="text-[9px] uppercase text-ink-dim">MFE · MAE</div>
      <div class="text-[10px] num">
        <span class="text-accent-bull">{mfePct != null ? (mfePct >= 0 ? '+' : '') + mfePct.toFixed(1) + '%' : '—'}</span>
        <span class="text-ink-dim">/</span>
        <span class="text-accent-bear">{maePct != null ? maePct.toFixed(1) + '%' : '—'}</span>
      </div>
    </div>
  </div>

  <!-- Auto-label outcome line -->
  {#if autoMeta}
    <div class="px-3 py-1 border-t border-line/40 flex items-center gap-2 text-[10px]">
      <span class="{autoMeta.cls} font-medium">{autoMeta.txt}</span>
      {#if t2Reached.reached}
        <span class="text-[9px] uppercase px-1 py-0.5 rounded bg-accent-bull/20 text-accent-bull font-semibold tracking-wide"
              title={`Price actually stretched past T2 by ${t2Reached.overshoot_pct?.toFixed(1)}% after T1 sealed. The auto-labeler doesn't upgrade the outcome, but a scale-out plan holding half to T2 would have paid.`}>
          ✓ T2 reached (+{t2Reached.overshoot_pct?.toFixed(1)}%)
        </span>
      {/if}
      {#if nearMiss}
        <span class="text-accent-warn text-[9px] uppercase">near miss</span>
      {/if}
      {#if idea.auto_label_trail_status === 'hit_trail'}
        <span class="text-[9px] text-accent-info ml-auto">trail-stop would have exited</span>
      {/if}
    </div>
  {/if}

  <!-- Expandable full detail -->
  <button
    type="button"
    class="w-full px-3 py-1.5 border-t border-line/40 text-[10px] uppercase tracking-wider text-ink-dim hover:text-ink text-left flex items-center gap-1"
    onclick={() => (expanded = !expanded)}
  >
    <span>{expanded ? '▼' : '▶'}</span>
    <span>{expanded ? 'hide details' : 'show details'}</span>
    {#if idea.reasoning?.length}
      <span class="text-ink-dim ml-auto">{idea.reasoning.length} reasons</span>
    {/if}
  </button>

  {#if expanded}
    <div class="px-3 py-2 border-t border-line/40 space-y-2 text-[10px]">
      <!-- Detail grid: spot / premium / greeks / meta — matches legacy expanded row -->
      <div class="grid grid-cols-2 gap-x-3 gap-y-1">
        {#if idea.spot != null}
          <div title="Underlying spot price at idea emission."><span class="text-ink-dim uppercase">Spot @ emit</span> <span class="num text-ink">{fmtNum(idea.spot, 2)}</span></div>
        {/if}
        {#if idea.stop != null}
          <div title="Spot-level stop loss. Distance below (CE) or above (PE) entry.">
            <span class="text-ink-dim uppercase">Spot stop</span>
            <span class="num text-ink">{fmtNum(idea.stop, 2)}</span>
            {#if idea.risk_points != null}<span class="text-[9px] text-ink-dim">({fmtNum(idea.risk_points, 1)} pts)</span>{/if}
          </div>
        {/if}
        {#if idea.enrichment?.premium?.entry != null}
          <div title="Entry premium — the option price at which the scanner expects entry.">
            <span class="text-ink-dim uppercase">Entry ₹</span> <span class="num text-ink">₹{fmtNum(idea.enrichment.premium.entry, 2)}</span>
          </div>
        {/if}
        {#if idea.enrichment?.premium?.stop != null}
          <div title="Stop premium — exit at this option price if hit.">
            <span class="text-ink-dim uppercase">Stop ₹</span> <span class="num text-accent-bear/80">₹{fmtNum(idea.enrichment.premium.stop, 2)}</span>
          </div>
        {/if}
        {#if idea.enrichment?.premium?.target_1 != null}
          <div title="T1 premium — first profit target. Recommended: book 50% here.">
            <span class="text-ink-dim uppercase">T1 ₹</span>
            <span class="num text-accent-bull/80">₹{fmtNum(idea.enrichment.premium.target_1, 2)}</span>
            {#if idea.enrichment.premium.pct_t1 != null}<span class="text-[9px] text-accent-bull/60">+{idea.enrichment.premium.pct_t1}%</span>{/if}
          </div>
        {/if}
        {#if idea.enrichment?.premium?.target_2 != null}
          <div title="T2 premium — extended profit target. Recommended: book remaining 50% here or trail.">
            <span class="text-ink-dim uppercase">T2 ₹</span>
            <span class="num text-accent-bull/80">₹{fmtNum(idea.enrichment.premium.target_2, 2)}</span>
            {#if idea.enrichment.premium.pct_t2 != null}<span class="text-[9px] text-accent-bull/60">+{idea.enrichment.premium.pct_t2}%</span>{/if}
          </div>
        {/if}
        {#if idea.delta != null}
          <div title="Delta at emit — how much premium moves per 1-point spot move."><span class="text-ink-dim uppercase">Δ</span> <span class="num text-ink">{idea.delta.toFixed(2)}</span></div>
        {/if}
        {#if idea.theta != null}
          <div title="Theta at emit — daily premium decay in ₹."><span class="text-ink-dim uppercase">θ</span> <span class="num text-ink">{idea.theta.toFixed(1)}</span></div>
        {/if}
        {#if idea.iv != null}
          <div title="Leg IV at emit + ATM IV regime (high / normal / low)."><span class="text-ink-dim uppercase">IV</span> <span class="num text-ink">{idea.iv.toFixed(1)}</span> <span class="text-[9px] text-ink-dim">({idea.iv_regime ?? '—'})</span></div>
        {/if}
        {#if idea.max_pain != null}
          <div title="Max Pain strike + directional bias (tailwind / headwind / neutral)."><span class="text-ink-dim uppercase">Max Pain</span> <span class="num text-ink">{idea.max_pain}</span> <span class="text-[9px] text-ink-dim">({idea.max_pain_bias ?? '—'})</span></div>
        {/if}
        {#if idea.pcr != null}
          <div title="Put-Call ratio at emit."><span class="text-ink-dim uppercase">PCR</span> <span class="num text-ink">{idea.pcr.toFixed(2)}</span></div>
        {/if}
        {#if idea.confidence}
          <div title="Confidence tier assigned at emit."><span class="text-ink-dim uppercase">Conf</span> <span class="text-ink">{idea.confidence}</span></div>
        {/if}
      </div>

      <!-- Timestamps: created + terminal marks -->
      <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 pt-1 border-t border-line/40 text-[10px]">
        {#if idea.created_at}<div><span class="text-ink-dim uppercase">Created</span> <span class="text-ink">{new Date(idea.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
        {#if idea.followed_at}<div><span class="text-ink-dim uppercase">Followed</span> <span class="text-accent-info">{new Date(idea.followed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
        {#if idea.hit_t1_at}<div><span class="text-ink-dim uppercase">Hit T1</span> <span class="text-accent-bull">{new Date(idea.hit_t1_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
        {#if idea.hit_t2_at}<div><span class="text-ink-dim uppercase">Hit T2</span> <span class="text-accent-bull">{new Date(idea.hit_t2_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
        {#if idea.hit_stop_at}<div><span class="text-ink-dim uppercase">Hit Stop</span> <span class="text-accent-bear">{new Date(idea.hit_stop_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
        {#if idea.dismissed_at}<div><span class="text-ink-dim uppercase">Dismissed</span> <span class="text-ink-muted">{new Date(idea.dismissed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
      </div>

      {#if idea.reasoning?.length}
        <div class="pt-1 border-t border-line/40">
          <div class="text-ink-dim uppercase tracking-wider mb-1" title="Reasoning the scanner emitted at idea-creation time.">Thesis</div>
          <ul class="space-y-0.5 pl-3 list-disc marker:text-ink-dim">
            {#each idea.reasoning as r}<li class="text-ink">{r}</li>{/each}
          </ul>
        </div>
      {/if}
      {#if idea.warnings?.length}
        <div>
          <div class="text-accent-warn uppercase tracking-wider mb-1" title="Warnings the scanner attached to the idea (VIX spike, near key OI level, near expiry etc).">Warnings</div>
          <ul class="space-y-0.5 pl-3 list-disc marker:text-accent-warn/60">
            {#each idea.warnings as w}<li class="text-ink">{w}</li>{/each}
          </ul>
        </div>
      {/if}
      {#if idea.auto_label_trace?.summary}
        <div class="pt-2 border-t border-line/40">
          <div class="text-ink-dim uppercase mb-1" title="Human-readable summary of what the auto-labeler walker found.">Auto-label narrative</div>
          <div class="text-ink text-[10px] leading-relaxed">{idea.auto_label_trace.summary}</div>
        </div>
      {/if}
      {#if idea.invalidation}
        <div class="pt-2 border-t border-line/40 text-[10px] text-ink-muted italic"
             title="Structural condition that would invalidate the setup (e.g. 5m close beyond key level). If it fires before SL, the labeler tags the SL as 'thesis_invalidated_pre_sl'.">
          Invalidation: {idea.invalidation}
        </div>
      {/if}

      <!-- Action bar (status buttons + auto-label + notes + telegram) -->
      <div class="pt-2 border-t border-line/40">
        <IdeaActions {idea} onChanged={onChanged} />
      </div>
    </div>
  {/if}
</div>
