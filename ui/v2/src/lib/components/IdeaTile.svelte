<script lang="ts">
  import { fmtNum } from '$lib/format';
  import type { Idea } from '$lib/api/types';

  let { idea }: { idea: Idea } = $props();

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
    <span class="text-[9px] uppercase px-1.5 py-0.5 rounded ml-auto {statusMeta.cls}">{statusMeta.txt}</span>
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
      {#if idea.reasoning?.length}
        <div>
          <div class="text-ink-dim uppercase tracking-wider mb-1">Thesis</div>
          <ul class="space-y-0.5 pl-3 list-disc marker:text-ink-dim">
            {#each idea.reasoning as r}<li class="text-ink">{r}</li>{/each}
          </ul>
        </div>
      {/if}
      {#if idea.warnings?.length}
        <div>
          <div class="text-accent-warn uppercase tracking-wider mb-1">Warnings</div>
          <ul class="space-y-0.5 pl-3 list-disc marker:text-accent-warn/60">
            {#each idea.warnings as w}<li class="text-ink">{w}</li>{/each}
          </ul>
        </div>
      {/if}
      <div class="grid grid-cols-2 gap-2 pt-1 border-t border-line/40">
        {#if idea.max_pain != null}
          <div>
            <div class="text-ink-dim uppercase">Max Pain @ emit</div>
            <div class="num text-ink">{idea.max_pain} <span class="text-[9px] text-ink-dim">({idea.max_pain_bias ?? '—'})</span></div>
          </div>
        {/if}
        {#if idea.pcr != null}
          <div>
            <div class="text-ink-dim uppercase">PCR @ emit</div>
            <div class="num text-ink">{idea.pcr.toFixed(2)}</div>
          </div>
        {/if}
        {#if idea.iv != null}
          <div>
            <div class="text-ink-dim uppercase">IV @ emit</div>
            <div class="num text-ink">{idea.iv.toFixed(1)} <span class="text-[9px] text-ink-dim">({idea.iv_regime ?? '—'})</span></div>
          </div>
        {/if}
        {#if idea.delta != null}
          <div>
            <div class="text-ink-dim uppercase">Δ @ emit</div>
            <div class="num text-ink">{idea.delta.toFixed(2)}</div>
          </div>
        {/if}
      </div>
      {#if idea.auto_label_trace?.summary}
        <div class="mt-1 pt-2 border-t border-line/40">
          <div class="text-ink-dim uppercase mb-1">Auto-label narrative</div>
          <div class="text-ink text-[10px] leading-relaxed">{idea.auto_label_trace.summary}</div>
        </div>
      {/if}
      {#if idea.invalidation}
        <div class="pt-2 border-t border-line/40 text-[10px] text-ink-muted italic">
          Invalidation: {idea.invalidation}
        </div>
      {/if}
    </div>
  {/if}
</div>
