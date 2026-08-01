<script lang="ts">
  // History — full port of legacy /history.html V3 insights, plus grid/list view toggle.
  //
  // Data source is the same /api/archive/{ideas,summary} endpoints. The summary
  // already returns every insight the legacy page had; this component just
  // renders them idiomatically in V2 styling.

  import { onMount } from 'svelte';
  import { market, type ArchiveQuery, type ArchiveSummary } from '$lib/api/market';
  import type { Idea } from '$lib/api/types';
  import { fmtNum } from '$lib/format';
  import IdeaTile from '$lib/components/IdeaTile.svelte';
  import IdeasTable from '$lib/components/history/IdeasTable.svelte';

  const PRESETS: Array<{ label: string; days: number }> = [
    { label: '7d', days: 7 },
    { label: '30d', days: 30 },
    { label: '90d', days: 90 },
  ];
  const STATUS_OPTIONS = ['open', 'followed', 'hit_t1', 'hit_t2', 'hit_stop', 'dismissed'];
  const SYMBOL_OPTIONS = ['', 'NIFTY', 'BANKNIFTY', 'SENSEX'];
  const TRADE_OPTIONS: Array<'' | 'CE_buy' | 'PE_buy'> = ['', 'CE_buy', 'PE_buy'];
  const CONF_OPTIONS = ['High', 'Medium', 'Low'];

  const SMALL_N = 5;                        // WR below this sample size → grey
  const VIEW_KEY = 'history.view.v1';

  function isoDaysAgo(n: number): string {
    return new Date(Date.now() - n * 86400 * 1000).toISOString().slice(0, 10);
  }
  function todayIso(): string { return new Date().toISOString().slice(0, 10); }

  // ── Query state ─────────────────────────────────────────
  let from = $state(isoDaysAgo(30));
  let to   = $state(todayIso());
  let selectedStatuses = $state<Set<string>>(new Set());
  let symbol = $state('');
  let trade  = $state<'' | 'CE_buy' | 'PE_buy'>('');
  let selectedConf = $state<Set<string>>(new Set());
  let excludeToday = $state(true);
  let activePreset = $state<number | null>(30);

  // ── Result state ────────────────────────────────────────
  let ideas = $state<Idea[]>([]);
  let summary = $state<ArchiveSummary | null>(null);
  let loading = $state(false);
  let err = $state<string | null>(null);
  let lastLoadAt = $state<number | null>(null);

  // ── View toggle (grid ↔ list) with localStorage persistence ─
  let viewMode = $state<'grid' | 'list'>('grid');
  onMount(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      if (v === 'list' || v === 'grid') viewMode = v;
    } catch { /* SSR-safe */ }
    void load();
  });
  function setView(v: 'grid' | 'list') {
    viewMode = v;
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ }
  }

  // ── Filter helpers ──────────────────────────────────────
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
  function filterSymbol(sym: string) { symbol = sym; void load(); }
  function filterConfidence(c: string) {
    if (!CONF_OPTIONS.includes(c)) return;
    selectedConf = new Set([c]);
    void load();
  }
  function filterDirConf(t: 'CE_buy' | 'PE_buy', c: string) {
    trade = t;
    selectedConf = new Set([c]);
    void load();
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
      limit: 2000,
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

  // ── Rendering helpers (mirrors legacy JS) ───────────────
  function winRateTone(pct: number | null | undefined, closed: number): 'good' | 'bad' | 'mid' {
    if (pct == null || closed < SMALL_N) return 'mid';
    if (pct >= 55) return 'good';
    if (pct <= 35) return 'bad';
    return 'mid';
  }
  function toneClass(tone: 'good' | 'bad' | 'mid'): string {
    return tone === 'good' ? 'text-accent-bull'
      : tone === 'bad'  ? 'text-accent-bear'
      : 'text-accent-warn';
  }
  function toneBg(tone: 'good' | 'bad' | 'mid'): string {
    return tone === 'good' ? 'bg-accent-bull'
      : tone === 'bad'  ? 'bg-accent-bear'
      : 'bg-accent-warn';
  }
  function fmtSignedPct(n: number | null | undefined, d = 1): string {
    if (n == null || !Number.isFinite(n)) return '—';
    return (n >= 0 ? '+' : '') + n.toFixed(d) + '%';
  }

  // ── Alert strip derived from summary state ──────────────
  type Alert = { kind: 'good' | 'bad' | 'warn'; icon: string; label: string; body: string };
  let alerts = $derived.by<Alert[]>(() => {
    if (!summary) return [];
    const a: Alert[] = [];
    const cal = summary.calibration_health;
    if (cal?.state === 'inverted') a.push({ kind: 'bad',  icon: '🚨', label: 'Confidence inverted',       body: cal.message || '' });
    else if (cal?.state === 'flat')     a.push({ kind: 'warn', icon: '⚠',  label: 'Tiers not differentiating', body: cal.message || '' });
    else if (cal?.state === 'monotonic') a.push({ kind: 'good', icon: '✓',  label: 'Confidence tiers calibrated', body: cal.message || '' });
    if ((summary.near_misses || 0) > 0) {
      a.push({
        kind: 'warn', icon: '⚡',
        label: `${summary.near_misses} near miss${summary.near_misses! > 1 ? 'es' : ''}`,
        body: 'SL trades that came within 2% of T1 — would have been wins with tighter exits.',
      });
    }
    const ti = summary.trail_impact;
    if (ti && ti.sl_saved_count > 0) {
      a.push({
        kind: 'good', icon: '🎯',
        label: `Trail would save ${ti.sl_saved_count} trades`,
        body: `Avg recovery: +${ti.sl_avg_recovery_pct ?? '—'}% per saved trade. ${ti.win_cut_short_count} winners would have been cut short (net positive).`,
      });
    }
    return a;
  });

  // ── CSV export ──────────────────────────────────────────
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
    for (const i of ideas) rows.push(cols.map((c) => esc((i as Record<string, unknown>)[c])).join(','));
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `lakshya-history-${from}_to_${to}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  // ── Derived KPIs for the headline strip ─────────────────
  let hlWr    = $derived(summary?.auto_win_rate_pct);
  let hlMfe   = $derived(summary?.avg_mfe_pct);
  let hlMae   = $derived(summary?.avg_mae_pct);
  let hlWinMin  = $derived(summary?.avg_win_minutes);
  let hlLossMin = $derived(summary?.avg_loss_minutes);
</script>

<div class="px-4 py-4 space-y-4">
  <!-- Header -->
  <div class="flex items-center gap-3 flex-wrap">
    <h1 class="text-lg font-semibold">History</h1>
    {#if summary}
      <span class="text-[10px] text-ink-dim">{summary.total} ideas · {summary.wins} wins · {summary.losses} losses</span>
    {/if}
    {#if lastLoadAt}
      <span class="text-[10px] text-ink-dim">loaded {new Date(lastLoadAt).toLocaleTimeString('en-IN', { hour12: false })}</span>
    {/if}

    <!-- View toggle -->
    <div class="ml-auto flex items-center gap-1">
      <span class="text-[10px] text-ink-dim mr-1">View</span>
      <button
        class="text-[11px] px-2 py-1 rounded border transition-colors {viewMode === 'grid' ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        onclick={() => setView('grid')}
        title="Grid view — visual tiles"
      >▦ Grid</button>
      <button
        class="text-[11px] px-2 py-1 rounded border transition-colors {viewMode === 'list' ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        onclick={() => setView('list')}
        title="List view — scannable table with all key numbers"
      >☰ List</button>
    </div>

    <button class="btn text-xs" onclick={() => load()} disabled={loading}>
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

  {#if summary}
    <!-- ── HEADLINE — 4 KPIs ─────────────────────────────── -->
    <section class="grid grid-cols-2 md:grid-cols-4 gap-2">
      <div class="card p-3" title="Auto-labeler outcome: wins / (wins + losses). Excludes never-triggered and expired.">
        <div class="text-[9px] uppercase text-ink-muted mb-0.5 flex items-center gap-1">🎯 Auto-label Win Rate</div>
        <div class="num text-2xl font-semibold {hlWr != null && hlWr >= 45 ? 'text-accent-bull' : 'text-accent-warn'}">
          {hlWr != null ? hlWr.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[10px] text-ink-dim mt-0.5">
          {summary.auto_labelled ? `${summary.auto_wins} W / ${summary.auto_losses} L · ${summary.auto_labelled} labelled` : 'run auto-label to populate'}
        </div>
      </div>

      <div class="card p-3" title="Max Favorable Excursion — how far in-the-money the average trade got before terminal outcome.">
        <div class="text-[9px] uppercase text-ink-muted mb-0.5 flex items-center gap-1">📈 Avg Peak Return</div>
        <div class="num text-2xl font-semibold text-accent-bull">
          {hlMfe != null ? (hlMfe >= 0 ? '+' : '') + hlMfe.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[10px] text-ink-dim mt-0.5">MFE across entered trades</div>
      </div>

      <div class="card p-3" title="Max Adverse Excursion — the deepest drawdown each trade endured before terminal.">
        <div class="text-[9px] uppercase text-ink-muted mb-0.5 flex items-center gap-1">📉 Avg Drawdown</div>
        <div class="num text-2xl font-semibold text-accent-bear">
          {hlMae != null ? hlMae.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[10px] text-ink-dim mt-0.5">MAE across entered trades</div>
      </div>

      <div class="card p-3" title="Average minutes from entry to terminal outcome. Format wins / losses. Healthy: wins << losses.">
        <div class="text-[9px] uppercase text-ink-muted mb-0.5 flex items-center gap-1">⏱ Avg Time to Outcome</div>
        <div class="num text-2xl font-semibold text-ink">
          {hlWinMin ?? '—'}m <span class="text-ink-dim mx-0.5">/</span> {hlLossMin ?? '—'}m
        </div>
        <div class="text-[10px] text-ink-dim mt-0.5">wins / losses · T2 capture {summary.t2_capture_pct ?? '—'}%</div>
      </div>
    </section>

    <!-- ── ALERT STRIP ───────────────────────────────────── -->
    {#if alerts.length}
      <section class="space-y-1.5">
        {#each alerts as a}
          <div class="card p-2 flex items-start gap-2 border-l-2 {a.kind === 'bad' ? 'border-accent-bear' : a.kind === 'warn' ? 'border-accent-warn' : 'border-accent-bull'}">
            <span class="text-base leading-none pt-0.5">{a.icon}</span>
            <div class="text-[11px] flex-1">
              <span class="font-semibold {a.kind === 'bad' ? 'text-accent-bear' : a.kind === 'warn' ? 'text-accent-warn' : 'text-accent-bull'}">{a.label}.</span>
              <span class="text-ink-muted ml-1">{a.body}</span>
            </div>
          </div>
        {/each}
      </section>
    {/if}

    <!-- ── PATTERN GRID 2×2 ───────────────────────────────── -->
    <section class="grid grid-cols-1 lg:grid-cols-2 gap-3">
      <!-- Confidence calibration -->
      <div class="card p-3">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">Confidence calibration</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">are High setups actually better?</span>
        </div>
        {#if summary.by_confidence?.length}
          {@const rows = summary.by_confidence}
          {@const totalWins = rows.reduce((s, r) => s + r.wins, 0)}
          {@const totalClosed = rows.reduce((s, r) => s + r.wins + r.losses, 0)}
          {@const baseline = totalClosed ? (totalWins / totalClosed * 100) : null}
          <table class="w-full text-[11px]">
            <thead>
              <tr class="text-[9px] uppercase text-ink-dim border-b border-line/30">
                <th class="text-left py-1 font-medium">Tier</th>
                <th class="text-right py-1 font-medium">Total</th>
                <th class="text-right py-1 font-medium">Labelled</th>
                <th class="text-right py-1 font-medium">W</th>
                <th class="text-right py-1 font-medium">L</th>
                <th class="text-right py-1 font-medium">Win Rate</th>
                <th class="text-right py-1 font-medium">Avg MFE</th>
              </tr>
            </thead>
            <tbody>
              {#each rows as r}
                {@const closed = r.wins + r.losses}
                {@const tone = winRateTone(r.win_rate_pct, closed)}
                {@const delta = (r.win_rate_pct != null && baseline != null && closed >= SMALL_N) ? r.win_rate_pct - baseline : null}
                <tr class="border-t border-line/20 hover:bg-bg-700/30 cursor-pointer" onclick={() => filterConfidence(r.confidence)}>
                  <td class="py-1">
                    <span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded
                      {r.confidence === 'High' ? 'bg-accent-info/20 text-accent-info'
                       : r.confidence === 'Medium' ? 'bg-accent-warn/20 text-accent-warn'
                       : 'bg-ink-dim/15 text-ink-muted'}">{r.confidence}</span>
                  </td>
                  <td class="py-1 num text-right text-ink">{r.total}</td>
                  <td class="py-1 num text-right text-ink-muted">{r.labelled}</td>
                  <td class="py-1 num text-right text-accent-bull/80">{r.wins}</td>
                  <td class="py-1 num text-right text-accent-bear/80">{r.losses}</td>
                  <td class="py-1 num text-right">
                    {#if r.win_rate_pct != null}
                      <span class="{toneClass(tone)} font-medium">{r.win_rate_pct.toFixed(1)}%</span>
                      {#if delta != null && Math.abs(delta) >= 0.5}
                        <span class="text-[9px] ml-1 {delta > 0 ? 'text-accent-bull' : 'text-accent-bear'}">{delta > 0 ? '+' : ''}{delta.toFixed(1)}</span>
                      {/if}
                      {#if closed < SMALL_N}<span class="text-[9px] text-ink-dim ml-1">n={closed}</span>{/if}
                    {:else}<span class="text-ink-dim">—</span>{/if}
                  </td>
                  <td class="py-1 num text-right text-accent-bull/70">{r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <div class="text-[11px] text-ink-dim italic text-center py-4">no auto-labelled trades yet</div>
        {/if}
      </div>

      <!-- By symbol -->
      <div class="card p-3">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">By symbol</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">which index pays best?</span>
        </div>
        {#if summary.by_symbol?.length}
          {@const rows = [...summary.by_symbol].filter((r) => r.labelled > 0).sort((a, b) => (b.win_rate_pct ?? -1) - (a.win_rate_pct ?? -1))}
          {@const totalWins = rows.reduce((s, r) => s + r.wins, 0)}
          {@const totalClosed = rows.reduce((s, r) => s + r.wins + r.losses, 0)}
          {@const baseline = totalClosed ? (totalWins / totalClosed * 100) : null}
          {#if rows.length}
            <table class="w-full text-[11px]">
              <thead>
                <tr class="text-[9px] uppercase text-ink-dim border-b border-line/30">
                  <th class="text-left py-1 font-medium">Symbol</th>
                  <th class="text-right py-1 font-medium">Labelled</th>
                  <th class="text-right py-1 font-medium">W</th>
                  <th class="text-right py-1 font-medium">L</th>
                  <th class="text-right py-1 font-medium">Win Rate</th>
                  <th class="text-right py-1 font-medium">Avg MFE</th>
                  <th class="text-right py-1 font-medium">Avg MAE</th>
                </tr>
              </thead>
              <tbody>
                {#each rows as r}
                  {@const closed = r.wins + r.losses}
                  {@const tone = winRateTone(r.win_rate_pct, closed)}
                  {@const delta = (r.win_rate_pct != null && baseline != null && closed >= SMALL_N) ? r.win_rate_pct - baseline : null}
                  <tr class="border-t border-line/20 hover:bg-bg-700/30 cursor-pointer" onclick={() => filterSymbol(r.symbol)}>
                    <td class="py-1 font-medium text-ink">{r.symbol}</td>
                    <td class="py-1 num text-right text-ink-muted">{r.labelled}</td>
                    <td class="py-1 num text-right text-accent-bull/80">{r.wins}</td>
                    <td class="py-1 num text-right text-accent-bear/80">{r.losses}</td>
                    <td class="py-1 num text-right">
                      {#if r.win_rate_pct != null}
                        <span class="{toneClass(tone)} font-medium">{r.win_rate_pct.toFixed(1)}%</span>
                        {#if delta != null && Math.abs(delta) >= 0.5}
                          <span class="text-[9px] ml-1 {delta > 0 ? 'text-accent-bull' : 'text-accent-bear'}">{delta > 0 ? '+' : ''}{delta.toFixed(1)}</span>
                        {/if}
                      {:else}<span class="text-ink-dim">—</span>{/if}
                    </td>
                    <td class="py-1 num text-right text-accent-bull/70">{r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—'}</td>
                    <td class="py-1 num text-right text-accent-bear/70">{r.avg_mae != null ? r.avg_mae.toFixed(1) + '%' : '—'}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {:else}
            <div class="text-[11px] text-ink-dim italic text-center py-4">no auto-labelled trades in range</div>
          {/if}
        {/if}
      </div>

      <!-- Direction × Confidence matrix -->
      <div class="card p-3">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">Direction × Confidence</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">cross-tab · find broken cohorts</span>
        </div>
        {#if summary.by_direction_confidence?.length}
          {@const grid = (() => {
            const g: Record<string, Record<string, typeof summary.by_direction_confidence[number]>> = {};
            for (const r of summary.by_direction_confidence || []) {
              if (!g[r.trade_type]) g[r.trade_type] = {};
              g[r.trade_type][r.confidence] = r;
            }
            return g;
          })()}
          {@const dirs = ['CE_buy', 'PE_buy'] as const}
          {@const tiers = ['High', 'Medium', 'Low']}
          <div class="grid grid-cols-4 gap-1.5 text-[11px]">
            <div></div>
            {#each tiers as t}<div class="text-[10px] uppercase text-ink-dim font-medium text-center py-1">{t}</div>{/each}
            {#each dirs as d}
              <div class="text-[10px] uppercase text-ink-dim font-medium flex items-center">{d === 'CE_buy' ? 'CE buy' : 'PE buy'}</div>
              {#each tiers as t}
                {@const cell = grid[d]?.[t]}
                {#if !cell || cell.labelled === 0}
                  <div class="rounded border border-line/30 bg-bg-800/40 p-1.5 text-center opacity-60">
                    <div class="text-ink-dim text-sm">—</div>
                    <div class="text-[8px] text-ink-dim">no labels</div>
                  </div>
                {:else}
                  {@const closed = cell.wins + cell.losses}
                  {@const tone = winRateTone(cell.win_rate_pct, closed)}
                  <button
                    class="rounded border border-line/40 bg-bg-800/60 hover:bg-bg-700/60 p-1.5 text-center cursor-pointer transition-colors"
                    onclick={() => filterDirConf(d, t)}
                    title={`${d === 'CE_buy' ? 'CE buy' : 'PE buy'} × ${t}\n${cell.wins}W / ${cell.losses}L (n=${cell.labelled})\nWin rate: ${cell.win_rate_pct ?? '—'}%\nAvg MFE: ${cell.avg_mfe != null ? fmtSignedPct(cell.avg_mfe) : '—'}\n\nClick to filter dashboard.`}
                  >
                    <div class="text-base font-semibold {toneClass(tone)}">
                      {cell.win_rate_pct == null ? '—' : cell.win_rate_pct + '%'}
                    </div>
                    <div class="text-[9px] text-ink-dim">n={cell.labelled} · MFE {cell.avg_mfe != null ? fmtSignedPct(cell.avg_mfe) : '—'}</div>
                  </button>
                {/if}
              {/each}
            {/each}
          </div>
        {:else}
          <div class="text-[11px] text-ink-dim italic text-center py-4">no data</div>
        {/if}
      </div>

      <!-- Time of day (hour chart) -->
      <div class="card p-3">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">Time of day</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">IST hour-by-hour win rate</span>
        </div>
        {#if summary.by_hour?.length}
          {@const bars = (summary.by_hour || []).filter((r) => r.hour >= 9 && r.hour <= 15)}
          {#if bars.length}
            <div class="flex items-end gap-1 h-32">
              {#each bars as r}
                {@const closed = r.wins + r.losses}
                {@const tone = winRateTone(r.win_rate_pct, closed)}
                {@const h = r.win_rate_pct != null ? Math.max(4, r.win_rate_pct * 0.9) : 2}
                <div class="flex-1 flex flex-col items-center gap-0.5" title={`Hour ${r.hour}:xx IST · ${r.wins}W/${r.losses}L · n=${r.labelled}`}>
                  <div class="text-[8px] text-ink-dim">{r.win_rate_pct != null ? r.win_rate_pct.toFixed(0) + '%' : ''}</div>
                  <div class="w-full {toneBg(tone)} rounded-t opacity-80" style="height: {h}%"></div>
                  <div class="text-[9px] text-ink-muted num">{String(r.hour).padStart(2, '0')}</div>
                </div>
              {/each}
            </div>
            <div class="text-[9px] text-ink-dim text-center mt-1">hover bars for details</div>
          {:else}
            <div class="text-[11px] text-ink-dim italic text-center py-4">no labelled trades in market hours</div>
          {/if}
        {:else}
          <div class="text-[11px] text-ink-dim italic text-center py-4">no data</div>
        {/if}
      </div>
    </section>

    <!-- ── TRADE-FLOW EXCURSION (MFE / MAE histograms) ────── -->
    <section class="grid grid-cols-1 lg:grid-cols-2 gap-3">
      {#each [
        { title: 'Peak return (MFE) distribution', badge: 'how big do peaks get?', dist: summary.mfe_distribution || [], barCls: 'bg-accent-bull' },
        { title: 'Drawdown (MAE) distribution',    badge: 'how brutal were the dips?', dist: summary.mae_distribution || [], barCls: 'bg-accent-bear' },
      ] as h}
        <div class="card p-3">
          <div class="flex items-baseline gap-2 mb-2">
            <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">{h.title}</div>
            <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">{h.badge}</span>
          </div>
          {#if h.dist.length && h.dist.reduce((s, b) => s + b.count, 0) > 0}
            <div class="space-y-1.5">
              {#each h.dist as b}
                <div class="grid grid-cols-[minmax(0,110px)_1fr_auto_auto] gap-2 items-center text-[10px]" title={`${b.label} (${b.range}) · ${b.count} trade${b.count === 1 ? '' : 's'} (${b.pct.toFixed(1)}% of cohort)`}>
                  <div class="text-ink"><span class="font-semibold">{b.label}</span> <span class="text-ink-dim">{b.range}</span></div>
                  <div class="h-2 rounded bg-bg-700/60 overflow-hidden">
                    <div class="h-full {h.barCls} rounded" style="width: {b.pct}%"></div>
                  </div>
                  <div class="num text-ink-muted w-10 text-right">{b.pct.toFixed(1)}%</div>
                  <div class="num text-ink-dim w-8 text-right">{b.count}</div>
                </div>
              {/each}
            </div>
          {:else}
            <div class="text-[11px] text-ink-dim italic text-center py-4">no labelled trades</div>
          {/if}
        </div>
      {/each}
    </section>

    <!-- ── TRAIL-STOP IMPACT ──────────────────────────────── -->
    {#if summary.trail_impact}
      {@const t = summary.trail_impact}
      {@const net = (t.sl_saved_count || 0) - (t.win_cut_short_count || 0)}
      <section class="card p-3">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">🎯 Trail-stop impact</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">would trailing have helped?</span>
        </div>
        {#if t.trail_hit_count == null}
          <div class="text-[11px] text-ink-dim italic text-center py-4">no trail-stop simulation data yet</div>
        {:else}
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div class="rounded border border-line/40 bg-bg-800/40 p-2.5" title="Trades that actually hit SL, but where the 5m EMA21 trail-stop would have exited earlier at a better price.">
              <div class="text-2xl font-semibold text-accent-bull num">+{t.sl_saved_count}</div>
              <div class="text-[10px] text-ink-muted mt-0.5">
                SL trades saved by trailing<br>
                <span class="text-accent-bull">avg +{t.sl_avg_recovery_pct ?? '—'}% recovery</span>
              </div>
            </div>
            <div class="rounded border border-line/40 bg-bg-800/40 p-2.5" title="Trades that hit T1 or T2 in reality, but the trail-stop would have triggered earlier.">
              <div class="text-2xl font-semibold text-accent-bear num">−{t.win_cut_short_count}</div>
              <div class="text-[10px] text-ink-muted mt-0.5">
                Winners cut short by trailing<br>
                <span class="text-ink-dim">would have ridden to T1/T2 without</span>
              </div>
            </div>
          </div>
          <div class="mt-3 text-[11px] text-ink-muted text-center">
            Net impact:
            <b class="{net > 0 ? 'text-accent-bull' : net < 0 ? 'text-accent-bear' : 'text-ink'}">{net >= 0 ? '+' : ''}{net} trades better off</b>
            · {t.trail_hit_count} trail triggers · {t.trail_rode_count} stayed loose all the way
          </div>
        {/if}
      </section>
    {/if}

    <!-- ── NEAR-MISS SPOTLIGHT ────────────────────────────── -->
    <section class="card p-3">
      <div class="flex items-baseline gap-2 mb-2">
        <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">⚡ Near-miss spotlight</div>
        <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">SL hits that peaked above +30% — the regret cohort</span>
      </div>
      {#if summary.near_miss_spotlight?.length}
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
          {#each summary.near_miss_spotlight as r}
            {@const side = r.trade_type === 'CE_buy' ? 'CE' : 'PE'}
            {@const trailNote = r.trail_status === 'hit_trail' && r.trail_price
              ? `Trail would have exited @ ₹${r.trail_price.toFixed(1)}`
              : r.trail_status === 'rode_to_outcome' ? 'Trail rode all the way down'
              : ''}
            <div class="rounded border border-accent-warn/30 bg-accent-warn/5 p-2.5"
                 title={`Idea #${r.id} · ${r.symbol} ${side} · ${r.confidence || 'no tier'}\nEntered ₹${r.entry_price} → peaked ₹${r.mfe_price} (+${r.mfe_pct}%)\n→ collapsed to ₹${r.exit_price} (SL, ${r.mae_pct}% peak drawdown)\nTiming: peaked ${r.bars_to_mfe}m after entry, SL hit ${r.bars_to_outcome}m after entry.\n${trailNote || ''}`}>
              <div class="flex items-baseline justify-between mb-1">
                <span class="text-[10px] text-ink-dim">#{r.id}</span>
                <span class="text-[9px] uppercase font-medium text-ink-muted">{r.confidence || '—'}</span>
              </div>
              <div class="text-[13px] font-semibold text-ink">{r.symbol} <span class="text-[10px] text-ink-muted">{side}</span></div>
              <div class="text-[11px] mt-1">
                <span class="text-accent-bull font-medium">+{r.mfe_pct}%</span>
                <span class="text-ink-dim mx-1">→</span>
                <span class="text-accent-bear">{r.mae_pct}% · SL</span>
              </div>
              <div class="text-[9px] text-ink-muted mt-1">
                Peaked at <b class="text-ink">{r.bars_to_mfe}m</b> · SL at <b class="text-ink">{r.bars_to_outcome}m</b>
                {#if trailNote}<br><span class="text-accent-info">{trailNote}</span>{/if}
              </div>
            </div>
          {/each}
        </div>
      {:else}
        <div class="text-[11px] text-ink-dim italic text-center py-4">no near-misses in this date range — none of your losing trades peaked above +30%</div>
      {/if}
    </section>

    <!-- ── YOUR DECISIONS (collapsible manual-status detail) ─ -->
    <section class="card p-3">
      <details>
        <summary class="cursor-pointer text-[11px] uppercase tracking-wider text-ink-muted font-semibold flex items-center gap-2">
          <span>▸ Your decisions</span>
          <span class="text-[9px] text-ink-dim bg-ink-dim/10 px-1.5 py-0.5 rounded normal-case">manual · click to expand</span>
          <span class="ml-auto text-[10px] text-ink-dim">{summary.total} total · {summary.followed} followed · {summary.dismissed} dismissed</span>
        </summary>
        <div class="mt-3 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2">
          <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center">
            <div class="num text-lg font-semibold text-ink">{summary.total}</div>
            <div class="text-[9px] uppercase text-ink-muted mt-0.5">Total</div>
          </div>
          <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center">
            <div class="num text-lg font-semibold text-ink">{summary.open}</div>
            <div class="text-[9px] uppercase text-ink-muted mt-0.5">Open</div>
          </div>
          <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center">
            <div class="num text-lg font-semibold text-ink">{summary.followed}</div>
            <div class="text-[9px] uppercase text-ink-muted mt-0.5">Followed</div>
          </div>
          <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center">
            <div class="num text-lg font-semibold text-accent-bull">{summary.wins}</div>
            <div class="text-[9px] uppercase text-ink-muted mt-0.5">Wins (T1/T2)</div>
          </div>
          <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center">
            <div class="num text-lg font-semibold text-accent-bear">{summary.losses}</div>
            <div class="text-[9px] uppercase text-ink-muted mt-0.5">Losses</div>
          </div>
          <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center">
            <div class="num text-lg font-semibold text-ink-muted">{summary.dismissed}</div>
            <div class="text-[9px] uppercase text-ink-muted mt-0.5">Dismissed</div>
          </div>
          <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center">
            <div class="num text-lg font-semibold {summary.win_rate_pct != null && summary.win_rate_pct >= 40 ? 'text-accent-bull' : 'text-accent-warn'}">
              {summary.win_rate_pct != null ? summary.win_rate_pct + '%' : '—'}
            </div>
            <div class="text-[9px] uppercase text-ink-muted mt-0.5">Win Rate</div>
          </div>
        </div>
        <div class="mt-3">
          <div class="text-[9px] uppercase text-ink-muted font-medium mb-1.5">Auto-label outcome breakdown</div>
          <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
            <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center"><div class="num text-base font-semibold text-ink">{summary.auto_labelled}</div><div class="text-[9px] uppercase text-ink-muted mt-0.5">Labelled</div></div>
            <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center"><div class="num text-base font-semibold text-accent-bull">{summary.auto_hit_t1}</div><div class="text-[9px] uppercase text-ink-muted mt-0.5">Hit T1</div></div>
            <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center"><div class="num text-base font-semibold text-accent-bull">{summary.auto_hit_t2}</div><div class="text-[9px] uppercase text-ink-muted mt-0.5">Hit T2</div></div>
            <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center"><div class="num text-base font-semibold text-accent-bear">{summary.auto_hit_sl}</div><div class="text-[9px] uppercase text-ink-muted mt-0.5">Hit SL</div></div>
            <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center"><div class="num text-base font-semibold text-ink-muted">{summary.auto_expired}</div><div class="text-[9px] uppercase text-ink-muted mt-0.5">Expired</div></div>
            <div class="rounded border border-line/40 bg-bg-800/40 p-2 text-center"><div class="num text-base font-semibold text-ink-muted">{summary.auto_never_triggered}</div><div class="text-[9px] uppercase text-ink-muted mt-0.5">Never Triggered</div></div>
          </div>
        </div>
      </details>
    </section>
  {/if}

  <!-- ── IDEAS: grid or list view ────────────────────────── -->
  {#if ideas.length}
    {#if viewMode === 'grid'}
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
        {#each ideas as idea (idea.id)}
          <IdeaTile {idea} />
        {/each}
      </div>
    {:else}
      <IdeasTable {ideas} />
    {/if}
  {:else if !loading && !err}
    <div class="card p-4 text-[11px] text-ink-dim italic text-center">No ideas match these filters.</div>
  {/if}
</div>
