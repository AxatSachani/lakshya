<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market, type SlCauseRow } from '$lib/api/market';

  // P3.Future.2: SL cause-of-death distribution. One bar per category,
  // ordered by count descending. Powers "which failure mode is hurting
  // most right now" so future tuning is data-driven, not intuition.

  let rows = $state<SlCauseRow[]>([]);
  let hours = $state(168);         // default 7-day window
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  const WINDOWS: Array<[number, string]> = [
    [24, '24h'],
    [72, '3d'],
    [168, '7d'],
    [720, '30d'],
  ];

  const CAUSE_META: Record<string, { label: string; hint: string; tone: string }> = {
    thesis_invalidated_pre_sl: {
      label: 'Thesis dead',
      hint: 'Entry FVG/OB flipped before terminal SL. P3.V2.3 watcher now auto-dismisses.',
      tone: 'text-accent-warn',
    },
    noise_stop: {
      label: 'Noise stop',
      hint: 'MFE<3% + SL within 5 bars — SL too tight for regime. P3.V2.2 anchor rewrite gives room.',
      tone: 'text-accent-info',
    },
    session_edge: {
      label: 'Session edge',
      hint: 'Opening 30m or pre-close 45m. P3.V2.4 suppresses these windows.',
      tone: 'text-accent-info',
    },
    mp_snap: {
      label: 'MP snap',
      hint: 'Max Pain headwind pulled spot to SL. P3.V1.2 magnet + V1.3 pin-zone now demote/gate at emit.',
      tone: 'text-accent-warn',
    },
    follow_through_failed: {
      label: 'No follow-through',
      hint: 'Direction right, momentum died. Least actionable — awaits confidence recalibration (P3.Future.1).',
      tone: 'text-ink-muted',
    },
  };

  async function load() {
    try {
      const r = await market.slCauses(hours);
      rows = r.data || [];
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 300_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void hours; load(); });

  let total = $derived(rows.reduce((s, r) => s + r.n, 0));
  let sorted = $derived([...rows].sort((a, b) => b.n - a.n));
</script>

<section class="card p-3">
  <div class="flex items-center gap-2 mb-2">
    <h3 class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">SL cause distribution</h3>
    <span class="text-[10px] text-ink-dim">total {total}</span>
    <div class="ml-auto flex items-center gap-0.5">
      {#each WINDOWS as [h, label]}
        <button
          type="button"
          onclick={() => (hours = h)}
          class="text-[10px] px-1.5 py-0.5 rounded transition-colors {hours === h ? 'bg-accent-info/15 text-accent-info' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        >{label}</button>
      {/each}
    </div>
  </div>

  {#if err}
    <div class="text-[10px] text-accent-bear">{err}</div>
  {:else if !rows.length}
    <div class="text-[10px] text-ink-dim italic">No labeled SL losses in this window.</div>
  {:else}
    <ul class="space-y-1.5">
      {#each sorted as r}
        {@const meta = CAUSE_META[r.cause] || { label: r.cause, hint: '', tone: 'text-ink-muted' }}
        {@const pct = total ? (100 * r.n / total) : 0}
        <li class="text-[10px]" title={meta.hint}>
          <div class="flex items-baseline gap-2">
            <span class="font-medium {meta.tone}">{meta.label}</span>
            <span class="num text-ink">{r.n}</span>
            <span class="text-ink-dim">{pct.toFixed(0)}%</span>
            {#if r.avg_mae != null}
              <span class="text-ink-dim ml-auto num">MFE {r.avg_mfe != null ? r.avg_mfe.toFixed(1) + '%' : '—'} · MAE {r.avg_mae.toFixed(1)}% · {r.avg_bars ?? '—'} bars</span>
            {/if}
          </div>
          <div class="mt-0.5 h-1 rounded bg-bg-700/50 overflow-hidden">
            <div class="h-full {meta.tone.replace('text-', 'bg-')}/60" style="width: {pct.toFixed(2)}%"></div>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>
