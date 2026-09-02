<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import type { Idea, Underlying } from '$lib/api/types';
  import LiveIdeaTracker from './LiveIdeaTracker.svelte';
  import IdeaTile from './IdeaTile.svelte';
  import IdeasPerformanceMatrix from './IdeasPerformanceMatrix.svelte';
  import IndexPositionsStrip from './IndexPositionsStrip.svelte';

  let { underlying }: { underlying: Underlying } = $props();

  const SYM_MAP: Record<string, string> = {
    NIFTY: 'NSE:NIFTY',
    BANKNIFTY: 'NSE:BANKNIFTY',
    SENSEX: 'BSE:SENSEX',
    INDIAVIX: 'NSE:INDIAVIX',
  };

  let allIdeas = $state<Idea[]>([]);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let refreshing = $state(false);

  async function load() {
    refreshing = true;
    try {
      const r = await market.ideas();
      allIdeas = r.ideas || [];
      err = null;
    } catch (e) {
      err = (e as Error).message;
    } finally {
      refreshing = false;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 20_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  let mySymbol = $derived(SYM_MAP[underlying] || '');
  let indexIdeas = $derived(allIdeas.filter((i) => i.symbol === mySymbol));

  // Split into live vs history
  let openIdeas = $derived(indexIdeas.filter((i) => i.status === 'open' || i.status === 'followed'));

  // ── Filters ──────────────────────────────────────────────────────────
  type StatusFilter = 'all' | 'wins' | 'losses' | 'pending' | 'dismissed';
  type TypeFilter = 'all' | 'CE' | 'PE';
  type ConfFilter = 'all' | 'High' | 'Medium' | 'Low';
  type SortKey = 'time-desc' | 'time-asc' | 'mfe-desc' | 'mae-asc' | 'confidence';

  let statusFilter = $state<StatusFilter>('all');
  let typeFilter = $state<TypeFilter>('all');
  let confFilter = $state<ConfFilter>('all');
  let sortBy = $state<SortKey>('time-desc');

  let historyIdeas = $derived(indexIdeas.filter((i) =>
    i.status === 'hit_t1' || i.status === 'hit_t2' || i.status === 'hit_stop' || i.status === 'dismissed'
  ));

  let filtered = $derived.by(() => {
    let arr = [...historyIdeas];

    if (statusFilter === 'wins')       arr = arr.filter((i) => i.status === 'hit_t1' || i.status === 'hit_t2');
    else if (statusFilter === 'losses')   arr = arr.filter((i) => i.status === 'hit_stop');
    else if (statusFilter === 'dismissed') arr = arr.filter((i) => i.status === 'dismissed');
    else if (statusFilter === 'pending')   arr = arr.filter((i) => i.auto_label_status == null);

    if (typeFilter === 'CE') arr = arr.filter((i) => i.trade_type === 'CE_buy');
    else if (typeFilter === 'PE') arr = arr.filter((i) => i.trade_type === 'PE_buy');

    if (confFilter !== 'all') arr = arr.filter((i) => i.confidence === confFilter);

    if (sortBy === 'time-desc') arr.sort((a, b) => (b.id || 0) - (a.id || 0));
    else if (sortBy === 'time-asc') arr.sort((a, b) => (a.id || 0) - (b.id || 0));
    else if (sortBy === 'mfe-desc') arr.sort((a, b) => (b.auto_label_max_favor_pct ?? -Infinity) - (a.auto_label_max_favor_pct ?? -Infinity));
    else if (sortBy === 'mae-asc') arr.sort((a, b) => (a.auto_label_max_adverse_pct ?? Infinity) - (b.auto_label_max_adverse_pct ?? Infinity));
    else if (sortBy === 'confidence') {
      const rank: Record<string, number> = { High: 3, Medium: 2, Low: 1 };
      arr.sort((a, b) => (rank[b.confidence || ''] || 0) - (rank[a.confidence || ''] || 0));
    }

    return arr;
  });

  // ── Header KPIs ──────────────────────────────────────────────────────
  let kpis = $derived.by(() => {
    const total = indexIdeas.length;
    const closed = indexIdeas.filter((i) => i.auto_label_status === 'hit_t1' || i.auto_label_status === 'hit_t2' || i.auto_label_status === 'hit_sl');
    const wins = closed.filter((i) => i.auto_label_status !== 'hit_sl');
    const wr = closed.length > 0 ? (wins.length / closed.length) * 100 : null;
    const mfeVals = closed.map((i) => i.auto_label_max_favor_pct).filter((v): v is number => v != null);
    const avgMfe = mfeVals.length ? mfeVals.reduce((s, x) => s + x, 0) / mfeVals.length : null;
    const today = indexIdeas.filter((i) => {
      if (!i.created_at) return false;
      const d = new Date(i.created_at);
      const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
      const todayStr = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
      return ist.toISOString().slice(0, 10) === todayStr;
    });
    return { total, wr, avgMfe, todayCount: today.length, openCount: openIdeas.length };
  });
</script>

<div class="space-y-3">
  <!-- KPI Bar -->
  <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
    <div class="card card-pad">
      <div class="text-[10px] uppercase tracking-wider text-ink-dim">Total Ideas</div>
      <div class="num text-2xl font-bold text-ink">{kpis.total}</div>
      <div class="text-[10px] text-ink-muted">{underlying} · last 24h scan</div>
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase tracking-wider text-ink-dim">Live Ideas</div>
      <div class="num text-2xl font-bold {kpis.openCount > 0 ? 'text-accent-info' : 'text-ink-muted'}">
        {kpis.openCount}
      </div>
      <div class="text-[10px] text-ink-muted">open + followed</div>
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase tracking-wider text-ink-dim">Auto-Label WR</div>
      <div class="num text-2xl font-bold {kpis.wr != null && kpis.wr >= 50 ? 'text-accent-bull' : kpis.wr != null ? 'text-accent-bear' : 'text-ink-muted'}">
        {kpis.wr != null ? kpis.wr.toFixed(0) + '%' : '—'}
      </div>
      <div class="text-[10px] text-ink-muted">on labeled closed</div>
    </div>
    <div class="card card-pad">
      <div class="text-[10px] uppercase tracking-wider text-ink-dim">Avg Peak MFE</div>
      <div class="num text-2xl font-bold {kpis.avgMfe != null && kpis.avgMfe >= 0 ? 'text-accent-bull' : kpis.avgMfe != null ? 'text-accent-bear' : 'text-ink-muted'}">
        {kpis.avgMfe != null ? (kpis.avgMfe >= 0 ? '+' : '') + kpis.avgMfe.toFixed(1) + '%' : '—'}
      </div>
      <div class="text-[10px] text-ink-muted">peak favorable return</div>
    </div>
  </div>

  {#if err}
    <div class="card card-pad text-[11px] text-accent-bear">{err}</div>
  {/if}

  <!-- Positions strip — shows all taken (followed) ideas as active positions
       with live P&L. Silent no-op if you have none for this index. -->
  <IndexPositionsStrip {underlying} />

  <!-- Live tracker section -->
  {#if openIdeas.length > 0}
    <div class="card">
      <div class="px-3 py-2 border-b border-line flex items-center gap-2">
        <span class="text-xs uppercase tracking-wider text-accent-info">Live Ideas · {openIdeas.length}</span>
        <span class="text-[10px] text-ink-dim">tracked every 15s</span>
        {#if refreshing}
          <span class="text-[10px] text-ink-dim ml-auto">syncing…</span>
        {/if}
      </div>
      <div class="p-3 grid grid-cols-1 xl:grid-cols-2 gap-3">
        {#each openIdeas as idea (idea.id)}
          <LiveIdeaTracker {idea} />
        {/each}
      </div>
    </div>
  {:else}
    <div class="card card-pad text-center">
      <div class="text-xs text-ink-dim">No live ideas for {underlying} right now.</div>
      <div class="text-[10px] text-ink-muted mt-1">New ideas are scanned every 5 minutes during market hours.</div>
    </div>
  {/if}

  <!-- Filter & sort strip -->
  <div class="card px-3 py-2 flex items-center gap-2 flex-wrap">
    <span class="text-[10px] uppercase tracking-wider text-ink-dim">Filter:</span>

    {#each [['all','All'], ['wins','Wins'], ['losses','Losses'], ['pending','Un-labeled'], ['dismissed','Dismissed']] as [k, label]}
      <button
        class="px-2 py-0.5 text-[10px] rounded {statusFilter === k ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
        onclick={() => (statusFilter = k as StatusFilter)}
      >{label}</button>
    {/each}

    <span class="text-ink-dim">·</span>

    {#each [['all','All'], ['CE','CE'], ['PE','PE']] as [k, label]}
      <button
        class="px-2 py-0.5 text-[10px] rounded {typeFilter === k ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
        onclick={() => (typeFilter = k as TypeFilter)}
      >{label}</button>
    {/each}

    <span class="text-ink-dim">·</span>

    {#each [['all','Any'], ['High','High'], ['Medium','Med'], ['Low','Low']] as [k, label]}
      <button
        class="px-2 py-0.5 text-[10px] rounded {confFilter === k ? 'bg-bg-700 text-ink' : 'text-ink-dim hover:text-ink-muted'}"
        onclick={() => (confFilter = k as ConfFilter)}
      >{label}</button>
    {/each}

    <span class="ml-auto text-[10px] text-ink-dim">Sort:</span>
    <select class="bg-bg-700/60 border border-line rounded px-1.5 py-0.5 text-[10px] text-ink"
            bind:value={sortBy}>
      <option value="time-desc">Newest first</option>
      <option value="time-asc">Oldest first</option>
      <option value="mfe-desc">Best MFE</option>
      <option value="mae-asc">Worst MAE</option>
      <option value="confidence">Confidence</option>
    </select>

    <span class="text-[10px] text-ink-dim">{filtered.length} of {historyIdeas.length}</span>
  </div>

  <!-- History grid -->
  {#if filtered.length > 0}
    <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
      {#each filtered as idea (idea.id)}
        <IdeaTile {idea} showAutoTradeButton={true} />
      {/each}
    </div>
  {:else}
    <div class="card card-pad text-center text-xs text-ink-dim">
      No ideas match the current filters.
    </div>
  {/if}

  <!-- Performance analytics -->
  {#if indexIdeas.length > 0}
    <IdeasPerformanceMatrix ideas={indexIdeas} />
  {/if}
</div>
