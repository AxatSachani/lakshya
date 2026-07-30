<script lang="ts">
  // P3.Future.3: V2 archive-history view. Replaces the legacy static
  // /history.html — same backend endpoints (/api/archive/*), rendered in
  // the SPA so navigation is instant and state persists across filter changes.

  import { onMount } from 'svelte';
  import { market, type ArchiveQuery, type ArchiveSummary } from '$lib/api/market';
  import type { Idea } from '$lib/api/types';
  import IdeaTile from '$lib/components/IdeaTile.svelte';

  const PRESETS: Array<{ label: string; days: number }> = [
    { label: '7d', days: 7 },
    { label: '30d', days: 30 },
    { label: '90d', days: 90 },
  ];
  const STATUS_OPTIONS = ['open', 'followed', 'hit_t1', 'hit_t2', 'hit_stop', 'dismissed'];
  const SYMBOL_OPTIONS = ['', 'NIFTY', 'BANKNIFTY', 'SENSEX'];
  const TRADE_OPTIONS: Array<'' | 'CE_buy' | 'PE_buy'> = ['', 'CE_buy', 'PE_buy'];
  const CONF_OPTIONS = ['High', 'Medium', 'Low'];

  function isoDaysAgo(n: number): string {
    const d = new Date(Date.now() - n * 86400 * 1000);
    return d.toISOString().slice(0, 10);
  }
  function todayIso(): string {
    return new Date().toISOString().slice(0, 10);
  }

  // Query state
  let from = $state(isoDaysAgo(30));
  let to   = $state(todayIso());
  let selectedStatuses = $state<Set<string>>(new Set());
  let symbol = $state('');
  let trade  = $state<'' | 'CE_buy' | 'PE_buy'>('');
  let selectedConf = $state<Set<string>>(new Set());
  let excludeToday = $state(true);
  let activePreset = $state<number | null>(30);

  // Result state
  let ideas = $state<Idea[]>([]);
  let summary = $state<ArchiveSummary | null>(null);
  let loading = $state(false);
  let err = $state<string | null>(null);
  let lastLoadAt = $state<number | null>(null);

  function applyPreset(days: number) {
    activePreset = days;
    from = isoDaysAgo(days);
    to   = todayIso();
    void load();
  }
  function toggleSet(s: Set<string>, val: string): Set<string> {
    const n = new Set(s);
    if (n.has(val)) n.delete(val); else n.add(val);
    return n;
  }

  async function load() {
    loading = true; err = null;
    const q: ArchiveQuery = {
      from, to,
      status: selectedStatuses.size ? [...selectedStatuses] : undefined,
      symbol: symbol || undefined,
      trade: trade || undefined,
      confidence: selectedConf.size ? [...selectedConf] : undefined,
      excludeToday,
      limit: 1000,
    };
    try {
      const [ir, sr] = await Promise.all([
        market.archiveIdeas(q),
        market.archiveSummary(q),
      ]);
      ideas = ir.ideas || [];
      summary = sr;
      lastLoadAt = Date.now();
    } catch (e) {
      err = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  onMount(() => { void load(); });

  // Client-side CSV export (visible ideas, all auto-label fields flattened).
  function exportCsv() {
    if (!ideas.length) return;
    const cols = [
      'id', 'created_at', 'ist_time', 'symbol', 'trade_type', 'direction', 'status', 'confidence',
      'spot', 'strike', 'leg_symbol', 'premium_at_emit', 'stop', 'target_1', 'target_2', 'risk_points',
      'delta', 'theta', 'iv', 'iv_regime', 'atm_iv', 'max_pain', 'max_pain_bias', 'pcr',
      'engine_version', 'watchlist_signal_id',
      'auto_label_status', 'auto_label_entered_at', 'auto_label_outcome_at',
      'auto_label_entry_price', 'auto_label_exit_price',
      'auto_label_max_favor_pct', 'auto_label_max_adverse_pct',
      'auto_label_bars_to_outcome', 'auto_label_bars_to_mfe', 'auto_label_bars_to_mae',
      'auto_label_near_miss', 'auto_label_trail_status',
      'auto_label_sl_cause',
      'followed_at', 'telegram_send_count',
    ];
    const esc = (v: unknown): string => {
      if (v == null) return '';
      const s = typeof v === 'string' ? v : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = [cols.join(',')];
    for (const i of ideas) {
      rows.push(cols.map((c) => esc((i as Record<string, unknown>)[c])).join(','));
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lakshya-history-${from}_to_${to}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }
</script>

<div class="px-4 py-4 space-y-4">
  <div class="flex items-center gap-3 flex-wrap">
    <h1 class="text-lg font-semibold">History</h1>
    {#if lastLoadAt}
      <span class="text-[10px] text-ink-dim">loaded {new Date(lastLoadAt).toLocaleTimeString('en-IN', { hour12: false })}</span>
    {/if}
    <button class="ml-auto btn text-xs" onclick={() => load()} disabled={loading}>
      {loading ? 'Loading…' : 'Refresh'}
    </button>
    <button class="btn text-xs" onclick={exportCsv} disabled={!ideas.length}>Export CSV ({ideas.length})</button>
  </div>

  <!-- Filter panel -->
  <section class="card p-3 space-y-2">
    <div class="flex items-center gap-2 flex-wrap">
      <span class="text-[10px] uppercase tracking-wider text-ink-muted">Range</span>
      {#each PRESETS as p}
        <button
          class="text-[10px] px-2 py-1 rounded transition-colors {activePreset === p.days ? 'bg-accent-info/15 text-accent-info' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
          onclick={() => applyPreset(p.days)}
        >Last {p.label}</button>
      {/each}
      <span class="text-[10px] text-ink-dim">or</span>
      <label class="text-[10px] text-ink-muted">From
        <input type="date" bind:value={from} onchange={() => { activePreset = null; void load(); }}
               class="ml-1 bg-bg-800 border border-line text-ink text-[11px] rounded px-1.5 py-0.5" />
      </label>
      <label class="text-[10px] text-ink-muted">To
        <input type="date" bind:value={to} onchange={() => { activePreset = null; void load(); }}
               class="ml-1 bg-bg-800 border border-line text-ink text-[11px] rounded px-1.5 py-0.5" />
      </label>
      <label class="text-[10px] text-ink-muted flex items-center gap-1">
        <input type="checkbox" bind:checked={excludeToday} onchange={() => load()} class="accent-accent-info" />
        exclude today
      </label>
    </div>

    <div class="flex items-center gap-3 flex-wrap">
      <span class="text-[10px] uppercase tracking-wider text-ink-muted">Status</span>
      {#each STATUS_OPTIONS as s}
        {@const on = selectedStatuses.has(s)}
        <button
          class="text-[10px] px-1.5 py-0.5 rounded border transition-colors {on ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
          onclick={() => { selectedStatuses = toggleSet(selectedStatuses, s); void load(); }}
        >{s}</button>
      {/each}

      <span class="text-[10px] uppercase tracking-wider text-ink-muted ml-2">Symbol</span>
      <select bind:value={symbol} onchange={() => load()} class="bg-bg-800 border border-line text-ink text-[11px] rounded px-1.5 py-0.5">
        {#each SYMBOL_OPTIONS as s}
          <option value={s}>{s || 'all'}</option>
        {/each}
      </select>

      <span class="text-[10px] uppercase tracking-wider text-ink-muted">Trade</span>
      <select bind:value={trade} onchange={() => load()} class="bg-bg-800 border border-line text-ink text-[11px] rounded px-1.5 py-0.5">
        {#each TRADE_OPTIONS as t}
          <option value={t}>{t || 'all'}</option>
        {/each}
      </select>

      <span class="text-[10px] uppercase tracking-wider text-ink-muted">Conf</span>
      {#each CONF_OPTIONS as c}
        {@const on = selectedConf.has(c)}
        <button
          class="text-[10px] px-1.5 py-0.5 rounded border transition-colors {on ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
          onclick={() => { selectedConf = toggleSet(selectedConf, c); void load(); }}
        >{c}</button>
      {/each}
    </div>
  </section>

  {#if err}
    <div class="card p-3 text-[11px] text-accent-bear">{err}</div>
  {/if}

  <!-- Summary -->
  {#if summary}
    <section class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2">
      <div class="card p-2 text-center">
        <div class="num text-lg font-semibold text-ink">{summary.total}</div>
        <div class="text-[9px] uppercase text-ink-muted mt-0.5">Ideas</div>
      </div>
      <div class="card p-2 text-center">
        <div class="num text-lg font-semibold text-accent-bull">{summary.auto_wins}</div>
        <div class="text-[9px] uppercase text-ink-muted mt-0.5">Auto Wins</div>
      </div>
      <div class="card p-2 text-center">
        <div class="num text-lg font-semibold text-accent-bear">{summary.auto_losses}</div>
        <div class="text-[9px] uppercase text-ink-muted mt-0.5">Auto SL</div>
      </div>
      <div class="card p-2 text-center">
        <div class="num text-lg font-semibold {summary.auto_win_rate_pct != null && summary.auto_win_rate_pct >= 40 ? 'text-accent-bull' : 'text-accent-warn'}">
          {summary.auto_win_rate_pct != null ? summary.auto_win_rate_pct.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[9px] uppercase text-ink-muted mt-0.5">Auto WR</div>
      </div>
      <div class="card p-2 text-center" title="Average maximum favor excursion — how far in-the-money the trade got at its peak">
        <div class="num text-lg font-semibold text-accent-bull">
          {summary.avg_mfe_pct != null ? summary.avg_mfe_pct.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[9px] uppercase text-ink-muted mt-0.5">Avg MFE</div>
      </div>
      <div class="card p-2 text-center" title="Average maximum adverse excursion — how far under-water the trade got at worst">
        <div class="num text-lg font-semibold text-accent-bear">
          {summary.avg_mae_pct != null ? summary.avg_mae_pct.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[9px] uppercase text-ink-muted mt-0.5">Avg MAE</div>
      </div>
      <div class="card p-2 text-center" title="Of the trades that hit T1, what fraction continued to T2?">
        <div class="num text-lg font-semibold text-accent-info">
          {summary.t2_capture_pct != null ? summary.t2_capture_pct.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[9px] uppercase text-ink-muted mt-0.5">T2 Capture</div>
      </div>
    </section>

    <!-- Per-symbol breakdown -->
    {#if summary.by_symbol?.length}
      <section class="card p-3">
        <div class="text-[10px] uppercase tracking-wider text-ink-muted mb-2 font-semibold">By symbol</div>
        <ul class="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
          {#each summary.by_symbol as r}
            <li class="flex items-center gap-2 rounded border border-line/40 px-2 py-1.5 bg-bg-700/25">
              <span class="font-medium text-ink w-20">{r.symbol}</span>
              <span class="num text-ink">{r.labelled}</span>
              <span class="text-ink-dim">·</span>
              <span class="num text-accent-bull">{r.wins}W</span>
              <span class="num text-accent-bear">{r.losses}L</span>
              <span class="ml-auto num {r.win_rate_pct != null && r.win_rate_pct >= 40 ? 'text-accent-bull' : 'text-accent-warn'}">
                {r.win_rate_pct != null ? r.win_rate_pct.toFixed(1) + '%' : '—'}
              </span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}

  <!-- Ideas grid -->
  {#if ideas.length}
    <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
      {#each ideas as idea (idea.id)}
        <IdeaTile {idea} />
      {/each}
    </div>
  {:else if !loading && !err}
    <div class="card p-4 text-[11px] text-ink-dim italic text-center">No ideas match these filters.</div>
  {/if}
</div>
