<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market, type ReplayResult } from '$lib/api/market';

  // P4B: Backtesting replay projection tile. Runs the current P3 gate chain
  // over historical labeled ideas and shows what WR would have been if the
  // gates were live during the window. Cached server-side for 5min.

  let data = $state<ReplayResult | null>(null);
  let days = $state(30);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  const WINDOWS: Array<[number, string]> = [
    [7, '7d'],
    [30, '30d'],
    [90, '90d'],
  ];

  async function load() {
    try {
      const r = await market.replay(days);
      data = r;
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 300_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void days; load(); });

  let sortedGates = $derived.by(() => {
    if (!data?.suppressions_by_gate) return [];
    return Object.entries(data.suppressions_by_gate).sort((a, b) => b[1] - a[1]);
  });
  let deltaTone = $derived.by(() => {
    const d = data?.projected.wr_delta_pct;
    if (d == null) return 'text-ink-muted';
    if (d >= 5) return 'text-accent-bull';
    if (d >= 0) return 'text-accent-info';
    return 'text-accent-bear';
  });
</script>

<section class="card p-3">
  <div class="flex items-center gap-2 mb-2">
    <h3 class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">Backtesting replay</h3>
    {#if data?.generated_at}
      <span class="text-[10px] text-ink-dim">as of {new Date(data.generated_at).toLocaleTimeString('en-IN', { hour12: false })}</span>
    {/if}
    <div class="ml-auto flex items-center gap-0.5">
      {#each WINDOWS as [d, label]}
        <button
          type="button"
          onclick={() => (days = d)}
          class="text-[10px] px-1.5 py-0.5 rounded transition-colors {days === d ? 'bg-accent-info/15 text-accent-info' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        >{label}</button>
      {/each}
    </div>
  </div>

  {#if err}
    <div class="text-[10px] text-accent-bear">{err}</div>
  {:else if !data}
    <div class="text-[10px] text-ink-dim italic">Loading…</div>
  {:else if !data.total_labeled}
    <div class="text-[10px] text-ink-dim italic">No labeled ideas in this window.</div>
  {:else}
    <!-- WR comparison headline -->
    <div class="grid grid-cols-3 gap-2 mb-2 text-center">
      <div class="rounded border border-line/40 px-2 py-1.5 bg-bg-700/25">
        <div class="text-[9px] uppercase text-ink-dim mb-0.5">Actual WR</div>
        <div class="num text-lg font-semibold text-ink-muted">{data.actual.win_rate_pct != null ? data.actual.win_rate_pct.toFixed(1) + '%' : '—'}</div>
        <div class="text-[9px] text-ink-dim">{data.actual.wins}W · {data.actual.losses}L</div>
      </div>
      <div class="rounded border border-line/40 px-2 py-1.5 bg-bg-700/25">
        <div class="text-[9px] uppercase text-ink-dim mb-0.5">Projected WR</div>
        <div class="num text-lg font-semibold {deltaTone}">{data.projected.win_rate_pct_adjusted != null ? data.projected.win_rate_pct_adjusted.toFixed(1) + '%' : '—'}</div>
        <div class="text-[9px] text-ink-dim">{data.projected.wins_adjusted}W · {data.projected.losses}L</div>
      </div>
      <div class="rounded border border-line/40 px-2 py-1.5 bg-bg-700/25">
        <div class="text-[9px] uppercase text-ink-dim mb-0.5">Δ</div>
        <div class="num text-lg font-semibold {deltaTone}">
          {data.projected.wr_delta_pct != null ? (data.projected.wr_delta_pct >= 0 ? '+' : '') + data.projected.wr_delta_pct.toFixed(1) + ' pts' : '—'}
        </div>
        <div class="text-[9px] text-ink-dim">{data.total_labeled} labeled</div>
      </div>
    </div>

    <!-- Suppressions breakdown -->
    <div class="text-[10px] text-ink-muted mb-1 flex items-baseline gap-2">
      <span class="uppercase tracking-wider font-semibold">Would-suppress by gate</span>
      <span class="text-ink-dim">total {data.projected.suppressed_total} · pass {data.projected.passed_emit_gates}</span>
    </div>
    <ul class="space-y-1">
      {#each sortedGates as [gate, n]}
        {@const pct = data.total_labeled ? (100 * n / data.total_labeled) : 0}
        <li class="text-[10px]">
          <div class="flex items-baseline gap-2">
            <span class="font-medium text-ink truncate">{gate}</span>
            <span class="num text-ink-muted">{n}</span>
            <span class="text-ink-dim ml-auto">{pct.toFixed(0)}%</span>
          </div>
          <div class="mt-0.5 h-1 rounded bg-bg-700/50 overflow-hidden">
            <div class="h-full bg-accent-warn/50" style="width: {pct.toFixed(2)}%"></div>
          </div>
        </li>
      {/each}
    </ul>

    {#if data.early_exits.total > 0}
      <div class="mt-2 pt-2 border-t border-line/40 text-[10px] text-ink-muted">
        Early exits (thesis watcher): <span class="text-ink">{data.early_exits.total}</span>
        {#if data.early_exits.would_have_won > 0}
          <span class="text-accent-warn">· {data.early_exits.would_have_won} would-have-won lost</span>
        {/if}
      </div>
    {/if}
  {/if}
</section>
