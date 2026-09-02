<script lang="ts">
  // History — comprehensive insights dashboard. Every panel keys off the
  // same filter set (date range / status / symbol / trade / confidence)
  // so the whole surface always shows one cohort.
  //
  // Every field, section header, chip, and cell has a `title` tooltip
  // explaining what it means. Layout is optimized for information
  // density: no panel wastes space on decoration, and secondary detail
  // sits in tooltips rather than always-visible text.

  import { onMount } from 'svelte';
  import { market, type ArchiveQuery, type ArchiveSummary } from '$lib/api/market';
  import type { Idea } from '$lib/api/types';
  import { fmtNum } from '$lib/format';
  import IdeaTile from '$lib/components/IdeaTile.svelte';
  import IdeasTable from '$lib/components/history/IdeasTable.svelte';
  import HelpTip from '$lib/components/HelpTip.svelte';
  import HistoryChart from '$lib/components/history/HistoryChart.svelte';

  const PRESETS: Array<{ label: string; days: number }> = [
    { label: '7d', days: 7 }, { label: '30d', days: 30 }, { label: '90d', days: 90 },
  ];
  const STATUS_OPTIONS = ['open', 'followed', 'hit_t1', 'hit_t2', 'hit_stop', 'dismissed'];
  const SYMBOL_OPTIONS = ['', 'NIFTY', 'BANKNIFTY', 'SENSEX'];
  const TRADE_OPTIONS: Array<'' | 'CE_buy' | 'PE_buy'> = ['', 'CE_buy', 'PE_buy'];
  const CONF_OPTIONS = ['High', 'Medium', 'Low'];

  const SMALL_N = 5;              // WR below this sample size → grey
  const VIEW_KEY = 'history.view.v1';

  // Friendly labels + tooltips for domain-specific SL causes / IV regimes /
  // Max Pain biases — hover any pill to see the interpretation.
  const SL_CAUSE_LABEL: Record<string, { label: string; help: string }> = {
    noise_stop:                  { label: 'Noise stop',        help: 'Hit SL within a few bars with no meaningful excursion. Entry was probably against the tape or right into a reversal.' },
    thesis_invalidated_pre_sl:   { label: 'Thesis invalidated', help: 'A structural signal (VWAP break, EMA cross, invalidation level) fired before SL — the setup died first, then SL just cleaned up.' },
    follow_through_failed:       { label: 'Follow-through failed', help: 'Trade moved in favour briefly but the anticipated continuation never came — momentum stalled and reversed.' },
    session_edge:                { label: 'Session edge',       help: 'SL hit near session edge (open/close) — usually gap risk or last-hour liquidation, not the setup itself.' },
    mp_snap:                     { label: 'Max Pain snap',      help: 'Price snapped back toward Max Pain — the gamma/pin dynamic overrode the directional bias.' },
    unknown:                     { label: 'Unknown',            help: 'SL cause not tagged (older labeler runs or missing data).' },
  };
  const IV_REGIME_HELP: Record<string, string> = {
    high:     'ATM IV in top decile — high premium expansion risk; naked long buys pay for volatility.',
    elevated: 'ATM IV above trailing avg — options are richer than usual.',
    normal:   'ATM IV near trailing avg — baseline conditions.',
    low:      'ATM IV in bottom decile — options are cheap; asymmetric payoff for long buys.',
    unknown:  'IV regime not tagged at emit.',
  };
  const MP_BIAS_HELP: Record<string, string> = {
    tailwind: 'Max Pain sits with the trade direction — pinning dynamics help the position.',
    headwind: 'Max Pain sits against the trade — theta drag toward the pin.',
    neutral:  'Max Pain roughly equidistant — no gamma tailwind or headwind.',
    unknown:  'Max Pain bias not tagged at emit.',
  };
  const ENGINE_HELP: Record<string, string> = {
    v1: 'V1 — momentum-confirmation engine. Emits when 5m/15m/1H stack confirms bias.',
    v2: 'V2 — two-stage anticipation engine. Watchlist scorer (OI/tape/basis/breadth) + structural trigger (pullback/FVG/OB/level reclaim).',
  };

  function isoDaysAgo(n: number): string { return new Date(Date.now() - n * 86400 * 1000).toISOString().slice(0, 10); }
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
    from = isoDaysAgo(days); to = todayIso();
    void load();
  }
  function toggleSet(s: Set<string>, val: string): Set<string> {
    const n = new Set(s);
    if (n.has(val)) n.delete(val); else n.add(val);
    return n;
  }
  function filterSymbol(sym: string) { symbol = sym; void load(); }
  function filterConfidence(c: string) { if (!CONF_OPTIONS.includes(c)) return; selectedConf = new Set([c]); void load(); }
  function filterDirConf(t: 'CE_buy' | 'PE_buy', c: string) { trade = t; selectedConf = new Set([c]); void load(); }

  // Splice a single updated idea back into the local ideas[] after an
  // in-place action (status change / auto-label / telegram send). Keeps
  // the tile / row hot-updating without refetching the whole list.
  //
  // Summary panels are aggregate stats and only refresh on full reload;
  // they'll re-sync next time the user hits Refresh or changes a filter.
  function onIdeaChanged(updated: Idea) {
    const idx = ideas.findIndex((x) => x.id === updated.id);
    if (idx < 0) return;
    // Preserve existing fields not returned by the archive PATCH (e.g. enrichment).
    const merged = { ...ideas[idx], ...updated };
    ideas = [...ideas.slice(0, idx), merged, ...ideas.slice(idx + 1)];
  }

  async function load() {
    loading = true; err = null;
    const q: ArchiveQuery = {
      from, to,
      status: selectedStatuses.size ? [...selectedStatuses] : undefined,
      symbol: symbol || undefined, trade: trade || undefined,
      confidence: selectedConf.size ? [...selectedConf] : undefined,
      excludeToday, limit: 2000,
    };
    try {
      const [ir, sr] = await Promise.all([market.archiveIdeas(q), market.archiveSummary(q)]);
      ideas = ir.ideas || [];
      summary = sr;
      lastLoadAt = Date.now();
    } catch (e) { err = (e as Error).message; }
    finally { loading = false; }
  }

  // ── Formatting helpers ──────────────────────────────────
  function winRateTone(pct: number | null | undefined, closed: number): 'good' | 'bad' | 'mid' {
    if (pct == null || closed < SMALL_N) return 'mid';
    if (pct >= 55) return 'good';
    if (pct <= 35) return 'bad';
    return 'mid';
  }
  function toneClass(tone: 'good' | 'bad' | 'mid'): string {
    return tone === 'good' ? 'text-accent-bull' : tone === 'bad' ? 'text-accent-bear' : 'text-accent-warn';
  }
  function toneBg(tone: 'good' | 'bad' | 'mid'): string {
    return tone === 'good' ? 'bg-accent-bull' : tone === 'bad' ? 'bg-accent-bear' : 'bg-accent-warn';
  }
  function fmtSignedPct(n: number | null | undefined, d = 1): string {
    if (n == null || !Number.isFinite(n)) return '—';
    return (n >= 0 ? '+' : '') + n.toFixed(d) + '%';
  }
  function fmtMinutes(m: number | null | undefined): string {
    if (m == null) return '—';
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest ? `${h}h ${rest}m` : `${h}h`;
  }
  function fmtIstDate(iso?: string | null): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
  }

  // ── Derived: compact alert chips (was 3 full-width boxes) ─
  type Chip = { tone: 'good' | 'bad' | 'warn'; icon: string; label: string; help: string };
  let chips = $derived.by<Chip[]>(() => {
    if (!summary) return [];
    const out: Chip[] = [];
    const cal = summary.calibration_health;
    if (cal?.state === 'inverted')      out.push({ tone: 'bad',  icon: '🚨', label: 'Confidence inverted',       help: cal.message || '' });
    else if (cal?.state === 'flat')     out.push({ tone: 'warn', icon: '⚠',  label: 'Tiers not differentiating', help: cal.message || '' });
    else if (cal?.state === 'monotonic') out.push({ tone: 'good', icon: '✓',  label: 'Confidence calibrated',     help: cal.message || '' });
    if ((summary.near_misses || 0) > 0) {
      out.push({ tone: 'warn', icon: '⚡', label: `${summary.near_misses} near miss${summary.near_misses! > 1 ? 'es' : ''}`,
                 help: 'SL trades that came within 2% of T1 — would have been wins with tighter exits.' });
    }
    const ti = summary.trail_impact;
    if (ti && ti.sl_saved_count > 0) {
      out.push({ tone: 'good', icon: '🎯', label: `Trail saves +${ti.sl_saved_count}`,
                 help: `Avg recovery: +${ti.sl_avg_recovery_pct ?? '—'}% per saved trade. ${ti.win_cut_short_count} winners would have been cut short (net positive).` });
    }
    // Followed-vs-labelled coverage — how much of your surface actually got labelled
    if (summary.total && summary.auto_labelled != null) {
      const pct = Math.round((summary.auto_labelled / summary.total) * 100);
      out.push({ tone: pct >= 80 ? 'good' : pct >= 50 ? 'warn' : 'bad', icon: '🧪',
                 label: `${pct}% auto-labelled`,
                 help: `${summary.auto_labelled} of ${summary.total} ideas have a labeled outcome. Unlabelled = expired data window (>5d old with no 1m candles) or scanner didn't record entry.` });
    }
    return out;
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

  // Equity curve max/min for sparkline scaling.
  let eqMax = $derived(Math.max(0, ...((summary?.equity_curve || []).map((d) => d.cumulative_net))));
  let eqMin = $derived(Math.min(0, ...((summary?.equity_curve || []).map((d) => d.cumulative_net))));
  let eqRange = $derived(eqMax - eqMin || 1);
</script>

<div class="px-4 py-3 space-y-3">
  <!-- ═════ HEADER ═════ -->
  <div class="flex items-center gap-3 flex-wrap">
    <h1 class="text-lg font-semibold" title="Idea archive — every scanner emission ever, with auto-labelled counterfactual outcomes.">History</h1>
    {#if summary}
      <span class="text-[10px] text-ink-dim" title="Ideas in the current filter · manual W/L totals">
        {summary.total} ideas · {summary.wins} W · {summary.losses} L
      </span>
    {/if}
    {#if lastLoadAt}
      <span class="text-[10px] text-ink-dim" title="Local time this page last fetched from the archive.">
        loaded {new Date(lastLoadAt).toLocaleTimeString('en-IN', { hour12: false })}
      </span>
    {/if}
    <div class="ml-auto flex items-center gap-1">
      <span class="text-[10px] text-ink-dim mr-1">View</span>
      <button
        class="text-[11px] px-2 py-1 rounded border transition-colors {viewMode === 'grid' ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        onclick={() => setView('grid')} title="Grid view — one card per idea. Faster visual scan.">▦ Grid</button>
      <button
        class="text-[11px] px-2 py-1 rounded border transition-colors {viewMode === 'list' ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        onclick={() => setView('list')} title="List view — dense table with all numbers side-by-side.">☰ List</button>
    </div>
    <button class="btn text-xs" onclick={() => load()} disabled={loading} title="Re-fetch ideas + summary for the current filter set.">
      {loading ? 'Loading…' : 'Refresh'}
    </button>
    <button class="btn text-xs" onclick={exportCsv} disabled={!ideas.length}
            title="Download visible ideas as CSV with every auto-label field. Use for offline analysis or ML training.">
      Export CSV ({ideas.length})
    </button>
  </div>

  <!-- ═════ FILTER PANEL ═════ -->
  <section class="card p-3 space-y-2">
    <div class="flex items-center gap-2 flex-wrap">
      <span class="text-[10px] uppercase tracking-wider text-ink-muted" title="Date range applied to every panel below.">Range</span>
      {#each PRESETS as p}
        <button
          class="text-[10px] px-2 py-1 rounded transition-colors {activePreset === p.days ? 'bg-accent-info/15 text-accent-info' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
          onclick={() => applyPreset(p.days)}>Last {p.label}</button>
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
      <label class="text-[10px] text-ink-muted flex items-center gap-1"
             title="Hide today's date so mid-day stats don't fluctuate as new ideas resolve.">
        <input type="checkbox" bind:checked={excludeToday} onchange={() => load()} class="accent-accent-info" />
        exclude today
      </label>
    </div>

    <div class="flex items-center gap-3 flex-wrap">
      <span class="text-[10px] uppercase tracking-wider text-ink-muted" title="Your manual decision status: open / followed / dismissed, or terminal outcome you marked.">Status</span>
      {#each STATUS_OPTIONS as s}
        {@const on = selectedStatuses.has(s)}
        <button class="text-[10px] px-1.5 py-0.5 rounded border transition-colors {on ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
                onclick={() => { selectedStatuses = toggleSet(selectedStatuses, s); void load(); }}>{s}</button>
      {/each}
      <span class="text-[10px] uppercase tracking-wider text-ink-muted ml-2">Symbol</span>
      <select bind:value={symbol} onchange={() => load()} class="bg-bg-800 border border-line text-ink text-[11px] rounded px-1.5 py-0.5">
        {#each SYMBOL_OPTIONS as s}<option value={s}>{s || 'all'}</option>{/each}
      </select>
      <span class="text-[10px] uppercase tracking-wider text-ink-muted">Trade</span>
      <select bind:value={trade} onchange={() => load()} class="bg-bg-800 border border-line text-ink text-[11px] rounded px-1.5 py-0.5">
        {#each TRADE_OPTIONS as t}<option value={t}>{t || 'all'}</option>{/each}
      </select>
      <span class="text-[10px] uppercase tracking-wider text-ink-muted">Conf</span>
      {#each CONF_OPTIONS as c}
        {@const on = selectedConf.has(c)}
        <button class="text-[10px] px-1.5 py-0.5 rounded border transition-colors {on ? 'border-accent-info/40 bg-accent-info/10 text-accent-info' : 'border-line text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
                onclick={() => { selectedConf = toggleSet(selectedConf, c); void load(); }}>{c}</button>
      {/each}
    </div>
  </section>

  {#if err}<div class="card p-3 text-[11px] text-accent-bear">{err}</div>{/if}

  {#if summary}
    <!-- ═════ COMPACT METRIC STRIP (was 4 large tiles → 8 dense tiles) ═════ -->
    <section class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-2">
      <div class="card p-2" title="Total ideas the scanner emitted in this filter range.">
        <div class="text-[9px] uppercase text-ink-muted">Ideas</div>
        <div class="num text-lg font-semibold text-ink leading-tight">{summary.total}</div>
        <div class="text-[9px] text-ink-dim">{summary.auto_labelled} labelled</div>
      </div>
      <div class="card p-2" title="Auto-labeler win rate = wins / (wins + losses). Excludes never-triggered and expired ideas. This is the trader-neutral view.">
        <div class="text-[9px] uppercase text-ink-muted">🎯 Auto WR</div>
        <div class="num text-lg font-semibold leading-tight {summary.auto_win_rate_pct != null && summary.auto_win_rate_pct >= 45 ? 'text-accent-bull' : 'text-accent-warn'}">
          {summary.auto_win_rate_pct != null ? summary.auto_win_rate_pct.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[9px] text-ink-dim">{summary.auto_wins}W / {summary.auto_losses}L</div>
      </div>
      <div class="card p-2" title="Max Favorable Excursion — how far in-the-money the average trade got before terminal. Larger MFE = more room for partial booking.">
        <div class="text-[9px] uppercase text-ink-muted">📈 Avg MFE</div>
        <div class="num text-lg font-semibold text-accent-bull leading-tight">{fmtSignedPct(summary.avg_mfe_pct)}</div>
        <div class="text-[9px] text-ink-dim">peak return</div>
      </div>
      <div class="card p-2" title="Max Adverse Excursion — deepest drawdown each trade endured before terminal. If |MAE| > your stop %, trades are taking too much pain.">
        <div class="text-[9px] uppercase text-ink-muted">📉 Avg MAE</div>
        <div class="num text-lg font-semibold text-accent-bear leading-tight">{summary.avg_mae_pct != null ? summary.avg_mae_pct.toFixed(1) + '%' : '—'}</div>
        <div class="text-[9px] text-ink-dim">peak drawdown</div>
      </div>
      <div class="card p-2" title="Of the trades that hit T1, what % continued to T2? Higher = leaving less on the table by booking early.">
        <div class="text-[9px] uppercase text-ink-muted">T2 capture</div>
        <div class="num text-lg font-semibold text-accent-info leading-tight">{summary.t2_capture_pct != null ? summary.t2_capture_pct.toFixed(1) + '%' : '—'}</div>
        <div class="text-[9px] text-ink-dim">T2 / (T1+T2)</div>
      </div>
      <div class="card p-2" title="Average minutes from entry to terminal outcome. Wins should be << losses (winners exit fast at T1, losers drag to SL). If inverted, hold-time is misallocated.">
        <div class="text-[9px] uppercase text-ink-muted">⏱ Time W/L</div>
        <div class="num text-lg font-semibold text-ink leading-tight">
          <span title="Avg minutes to win">{fmtMinutes(summary.avg_win_minutes)}</span>
          <span class="text-ink-dim mx-0.5">/</span>
          <span title="Avg minutes to loss">{fmtMinutes(summary.avg_loss_minutes)}</span>
        </div>
        <div class="text-[9px] text-ink-dim">wins / losses</div>
      </div>
      <div class="card p-2" title="Manual win rate = your (hit_t1 + hit_t2) / (marked wins + losses). Only counts trades where you actively marked terminal outcomes.">
        <div class="text-[9px] uppercase text-ink-muted">Manual WR</div>
        <div class="num text-lg font-semibold leading-tight {summary.win_rate_pct != null && summary.win_rate_pct >= 45 ? 'text-accent-bull' : 'text-accent-warn'}">
          {summary.win_rate_pct != null ? summary.win_rate_pct.toFixed(1) + '%' : '—'}
        </div>
        <div class="text-[9px] text-ink-dim">{summary.wins}W / {summary.losses}L</div>
      </div>
      <div class="card p-2" title="Fraction of ideas you chose to follow (marked followed / total). Higher = looser filter; low = you're picky.">
        <div class="text-[9px] uppercase text-ink-muted">Followed</div>
        <div class="num text-lg font-semibold text-ink leading-tight">{summary.total ? Math.round(summary.followed / summary.total * 100) : 0}%</div>
        <div class="text-[9px] text-ink-dim">{summary.followed} / {summary.total}</div>
      </div>
    </section>

    <!-- ═════ COMPACT ALERT CHIP BAR (was 3 full-width bordered boxes) ═════ -->
    {#if chips.length}
      <div class="card p-2 flex items-center gap-2 flex-wrap text-[11px]" title="Health signals — hover any chip for detail.">
        <span class="text-[10px] uppercase text-ink-dim tracking-wider">Health</span>
        {#each chips as c}
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px]
            {c.tone === 'good' ? 'border-accent-bull/40 bg-accent-bull/10 text-accent-bull'
             : c.tone === 'bad' ? 'border-accent-bear/40 bg-accent-bear/10 text-accent-bear'
             : 'border-accent-warn/40 bg-accent-warn/10 text-accent-warn'}"
                title={c.help}>
            <span>{c.icon}</span>
            <span class="font-medium">{c.label}</span>
          </span>
        {/each}
      </div>
    {/if}

    <!-- ═════ DECISIONS STRIP (always visible; was collapsible) ═════ -->
    <section class="card p-2" title="Your manual decisions vs the auto-labeler outcomes. Compare to see if you filtered well.">
      <div class="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-1.5 text-[11px]">
        <!-- Manual side -->
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Ideas you haven't marked yet.">
          <div class="num text-base font-semibold text-ink">{summary.open}</div>
          <div class="text-[9px] uppercase text-ink-muted">Open</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Ideas you marked as followed (took the trade).">
          <div class="num text-base font-semibold text-accent-info">{summary.followed}</div>
          <div class="text-[9px] uppercase text-ink-muted">Followed</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Ideas you marked hit_t1 or hit_t2 manually.">
          <div class="num text-base font-semibold text-accent-bull">{summary.wins}</div>
          <div class="text-[9px] uppercase text-ink-muted">Man W</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Ideas you marked hit_stop manually.">
          <div class="num text-base font-semibold text-accent-bear">{summary.losses}</div>
          <div class="text-[9px] uppercase text-ink-muted">Man L</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Ideas you passed on / dismissed.">
          <div class="num text-base font-semibold text-ink-muted">{summary.dismissed}</div>
          <div class="text-[9px] uppercase text-ink-muted">Dismissed</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Ideas with a successful auto-label run.">
          <div class="num text-base font-semibold text-ink">{summary.auto_labelled}</div>
          <div class="text-[9px] uppercase text-ink-muted">Labelled</div>
        </div>
        <!-- Auto side -->
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Auto-label found the trade would have hit T1 (first target) first.">
          <div class="num text-base font-semibold text-accent-bull">{summary.auto_hit_t1}</div>
          <div class="text-[9px] uppercase text-ink-muted">Auto T1</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Auto-label found the trade would have hit T2 (extended target) — implies T1 hit too.">
          <div class="num text-base font-semibold text-accent-bull">{summary.auto_hit_t2}</div>
          <div class="text-[9px] uppercase text-ink-muted">Auto T2</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Auto-label found the trade would have hit SL first.">
          <div class="num text-base font-semibold text-accent-bear">{summary.auto_hit_sl}</div>
          <div class="text-[9px] uppercase text-ink-muted">Auto SL</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Auto-label ran out of window (expired) before hitting anything.">
          <div class="num text-base font-semibold text-ink-muted">{summary.auto_expired}</div>
          <div class="text-[9px] uppercase text-ink-muted">Expired</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Entry price was never touched — the option premium never got to entry level. These aren't losses; the trade never triggered.">
          <div class="num text-base font-semibold text-ink-muted">{summary.auto_never_triggered}</div>
          <div class="text-[9px] uppercase text-ink-muted">Never Trig</div>
        </div>
        <div class="p-1.5 rounded bg-bg-800/40 text-center" title="Manual win rate = manual (T1+T2) / manual (W+L). Blank if no manual outcomes marked.">
          <div class="num text-base font-semibold {summary.win_rate_pct != null && summary.win_rate_pct >= 45 ? 'text-accent-bull' : 'text-accent-warn'}">
            {summary.win_rate_pct != null ? summary.win_rate_pct + '%' : '—'}
          </div>
          <div class="text-[9px] uppercase text-ink-muted">Man WR</div>
        </div>
      </div>
    </section>

    <!-- ═════ PATTERN GRID (3 cols × 3 rows) ═════ -->
    <section class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
      <!-- ── Confidence calibration ── -->
      <div class="card p-3" title="Do High-tier setups actually beat Medium and Low? A healthy engine shows High > Medium > Low win rates. Inverted = confidence-assignment rules are broken.">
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
                <th class="text-right py-1 font-medium" title="All ideas in this tier">Total</th>
                <th class="text-right py-1 font-medium" title="Ideas with a labelled outcome">Lbl</th>
                <th class="text-right py-1 font-medium" title="hit_t1 or hit_t2">W</th>
                <th class="text-right py-1 font-medium" title="hit_sl">L</th>
                <th class="text-right py-1 font-medium" title="W / (W+L). Delta vs cohort baseline shown when n≥5.">WR</th>
                <th class="text-right py-1 font-medium" title="Avg Max Favorable Excursion — how big the peak got.">MFE</th>
              </tr>
            </thead>
            <tbody>
              {#each rows as r}
                {@const closed = r.wins + r.losses}
                {@const tone = winRateTone(r.win_rate_pct, closed)}
                {@const delta = (r.win_rate_pct != null && baseline != null && closed >= SMALL_N) ? r.win_rate_pct - baseline : null}
                <tr class="border-t border-line/20 hover:bg-bg-700/30 cursor-pointer" onclick={() => filterConfidence(r.confidence)}
                    title="Click to filter dashboard to {r.confidence} tier ideas only.">
                  <td class="py-1">
                    <span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded {r.confidence === 'High' ? 'bg-accent-info/20 text-accent-info' : r.confidence === 'Medium' ? 'bg-accent-warn/20 text-accent-warn' : 'bg-ink-dim/15 text-ink-muted'}">{r.confidence}</span>
                  </td>
                  <td class="py-1 num text-right text-ink">{r.total}</td>
                  <td class="py-1 num text-right text-ink-muted">{r.labelled}</td>
                  <td class="py-1 num text-right text-accent-bull/80">{r.wins}</td>
                  <td class="py-1 num text-right text-accent-bear/80">{r.losses}</td>
                  <td class="py-1 num text-right">
                    {#if r.win_rate_pct != null}
                      <span class="{toneClass(tone)} font-medium">{r.win_rate_pct.toFixed(1)}%</span>
                      {#if delta != null && Math.abs(delta) >= 0.5}
                        <span class="text-[9px] ml-1 {delta > 0 ? 'text-accent-bull' : 'text-accent-bear'}" title="vs cohort baseline {baseline?.toFixed(1)}%">{delta > 0 ? '+' : ''}{delta.toFixed(1)}</span>
                      {/if}
                      {#if closed < SMALL_N}<span class="text-[9px] text-ink-dim ml-1" title="n < 5 — sample too small to trust.">n={closed}</span>{/if}
                    {:else}<span class="text-ink-dim">—</span>{/if}
                  </td>
                  <td class="py-1 num text-right text-accent-bull/70">{r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no auto-labelled trades yet</div>{/if}
      </div>

      <!-- ── By symbol ── -->
      <div class="card p-3" title="Per-underlying breakdown — which index (NIFTY/BANKNIFTY/SENSEX) delivers the best risk-adjusted results?">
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
                  <th class="text-right py-1 font-medium" title="Labelled ideas">Lbl</th>
                  <th class="text-right py-1 font-medium">W</th>
                  <th class="text-right py-1 font-medium">L</th>
                  <th class="text-right py-1 font-medium">WR</th>
                  <th class="text-right py-1 font-medium">MFE</th>
                  <th class="text-right py-1 font-medium" title="Avg Max Adverse Excursion — deeper = more heat before resolving.">MAE</th>
                </tr>
              </thead>
              <tbody>
                {#each rows as r}
                  {@const closed = r.wins + r.losses}
                  {@const tone = winRateTone(r.win_rate_pct, closed)}
                  {@const delta = (r.win_rate_pct != null && baseline != null && closed >= SMALL_N) ? r.win_rate_pct - baseline : null}
                  <tr class="border-t border-line/20 hover:bg-bg-700/30 cursor-pointer" onclick={() => filterSymbol(r.symbol)}
                      title="Click to filter dashboard to {r.symbol} only.">
                    <td class="py-1 font-medium text-ink">{r.symbol}</td>
                    <td class="py-1 num text-right text-ink-muted">{r.labelled}</td>
                    <td class="py-1 num text-right text-accent-bull/80">{r.wins}</td>
                    <td class="py-1 num text-right text-accent-bear/80">{r.losses}</td>
                    <td class="py-1 num text-right">
                      {#if r.win_rate_pct != null}
                        <span class="{toneClass(tone)} font-medium">{r.win_rate_pct.toFixed(1)}%</span>
                        {#if delta != null && Math.abs(delta) >= 0.5}
                          <span class="text-[9px] ml-1 {delta > 0 ? 'text-accent-bull' : 'text-accent-bear'}" title="vs cohort baseline {baseline?.toFixed(1)}%">{delta > 0 ? '+' : ''}{delta.toFixed(1)}</span>
                        {/if}
                      {:else}<span class="text-ink-dim">—</span>{/if}
                    </td>
                    <td class="py-1 num text-right text-accent-bull/70">{r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—'}</td>
                    <td class="py-1 num text-right text-accent-bear/70">{r.avg_mae != null ? r.avg_mae.toFixed(1) + '%' : '—'}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no auto-labelled trades in range</div>{/if}
        {/if}
      </div>

      <!-- ── By engine version ── -->
      <div class="card p-3" title="V1 (momentum-confirmation) vs V2 (two-stage anticipation) — which engine performs better on this dataset?">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">By engine</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">V1 vs V2 head-to-head</span>
        </div>
        {#if summary.by_engine?.length}
          <table class="w-full text-[11px]">
            <thead>
              <tr class="text-[9px] uppercase text-ink-dim border-b border-line/30">
                <th class="text-left py-1 font-medium">Engine</th>
                <th class="text-right py-1 font-medium">Total</th>
                <th class="text-right py-1 font-medium">Lbl</th>
                <th class="text-right py-1 font-medium">W</th>
                <th class="text-right py-1 font-medium">L</th>
                <th class="text-right py-1 font-medium">WR</th>
                <th class="text-right py-1 font-medium">MFE</th>
              </tr>
            </thead>
            <tbody>
              {#each summary.by_engine as r}
                {@const closed = r.wins + r.losses}
                {@const tone = winRateTone(r.win_rate_pct, closed)}
                <tr class="border-t border-line/20" title={ENGINE_HELP[r.engine_version] || ''}>
                  <td class="py-1">
                    <span class="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded {r.engine_version === 'v2' ? 'bg-accent-info/20 text-accent-info' : 'bg-ink-dim/15 text-ink-muted'}">{r.engine_version}</span>
                  </td>
                  <td class="py-1 num text-right text-ink">{r.total}</td>
                  <td class="py-1 num text-right text-ink-muted">{r.labelled}</td>
                  <td class="py-1 num text-right text-accent-bull/80">{r.wins}</td>
                  <td class="py-1 num text-right text-accent-bear/80">{r.losses}</td>
                  <td class="py-1 num text-right">
                    {#if r.win_rate_pct != null}
                      <span class="{toneClass(tone)} font-medium">{r.win_rate_pct.toFixed(1)}%</span>
                      {#if closed < SMALL_N}<span class="text-[9px] text-ink-dim ml-1" title="n < 5">n={closed}</span>{/if}
                    {:else}<span class="text-ink-dim">—</span>{/if}
                  </td>
                  <td class="py-1 num text-right text-accent-bull/70">{r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no engine data</div>{/if}
      </div>

      <!-- ── Direction × Confidence ── -->
      <div class="card p-3" title="Cross-tab of trade-direction × confidence tier. Broken cohorts (e.g. PE × High = 0% WR) point at engine bugs.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">Direction × Confidence</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">find broken cohorts</span>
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
                  <div class="rounded border border-line/30 bg-bg-800/40 p-1.5 text-center opacity-60" title={`${d === 'CE_buy' ? 'CE buy' : 'PE buy'} × ${t}: no labelled trades in this range.`}>
                    <div class="text-ink-dim text-sm">—</div>
                    <div class="text-[8px] text-ink-dim">no labels</div>
                  </div>
                {:else}
                  {@const closed = cell.wins + cell.losses}
                  {@const tone = winRateTone(cell.win_rate_pct, closed)}
                  <button class="rounded border border-line/40 bg-bg-800/60 hover:bg-bg-700/60 p-1.5 text-center cursor-pointer transition-colors"
                          onclick={() => filterDirConf(d, t)}
                          title={`${d === 'CE_buy' ? 'CE buy' : 'PE buy'} × ${t}\n${cell.wins}W / ${cell.losses}L (n=${cell.labelled})\nWR: ${cell.win_rate_pct ?? '—'}%\nMFE: ${cell.avg_mfe != null ? fmtSignedPct(cell.avg_mfe) : '—'}\n\nClick to filter dashboard to this cohort.`}>
                    <div class="text-base font-semibold {toneClass(tone)}">{cell.win_rate_pct == null ? '—' : cell.win_rate_pct + '%'}</div>
                    <div class="text-[9px] text-ink-dim">n={cell.labelled} · {cell.avg_mfe != null ? fmtSignedPct(cell.avg_mfe) : '—'}</div>
                  </button>
                {/if}
              {/each}
            {/each}
          </div>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no data</div>{/if}
      </div>

      <!-- ── Time of day ── -->
      <div class="card p-3">
        <div class="flex items-baseline gap-2 mb-2 flex-wrap">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold flex items-center">
            Time of day
            <HelpTip text={`Idea-creation hour (IST) vs auto-label win rate.

• X-axis: hour the scanner emitted the idea (09-15 IST market hours).
• Bar height: WR for that hour = wins / (wins + losses).
• Bar color: green ≥55%, red ≤35%, amber in between.
• Dashed line: 50% WR baseline.
• Hover a bar for W/L, sample size, and avg MFE.

Historical pattern: 11-12 IST performs best (post-open direction clarity), 13-14 IST is pin-drift territory, and 09:15 / 14:45+ are already suppressed by the engine's session gates.

Small samples (n<5) are shown greyed — insufficient signal.`} />
          </div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">IST hour · win rate</span>
          {#if summary.by_hour?.length}
            {@const totalN = (summary.by_hour || []).filter((r) => r.hour >= 9 && r.hour <= 15).reduce((s, r) => s + r.labelled, 0)}
            <span class="ml-auto text-[10px] text-ink-dim num">n = {totalN}</span>
          {/if}
        </div>
        {#if summary.by_hour?.length}
          {@const bars = (summary.by_hour || []).filter((r) => r.hour >= 9 && r.hour <= 15)}
          {#if bars.length}
            <HistoryChart
              mode="bar-pct"
              height={160}
              data={bars.map((r) => {
                const closed = r.wins + r.losses;
                const tone = winRateTone(r.win_rate_pct, closed);
                const dim = closed < SMALL_N;
                return {
                  label: String(r.hour).padStart(2, '0'),
                  value: r.win_rate_pct,
                  tone,
                  dim,
                  tooltipTitle: `Hour ${String(r.hour).padStart(2, '0')}:00–${String(r.hour).padStart(2, '0')}:59 IST`,
                  tooltip: [
                    { k: 'Win rate', v: r.win_rate_pct != null ? r.win_rate_pct.toFixed(1) + '%' : '—',
                      tone: tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : 'muted' },
                    { k: 'Wins',     v: String(r.wins),   tone: 'good' },
                    { k: 'Losses',   v: String(r.losses), tone: 'bad' },
                    { k: 'Labelled', v: String(r.labelled) },
                    { k: 'Avg MFE',  v: r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—', tone: 'good' },
                    ...(dim ? [{ k: '⚠', v: 'sample n < 5', tone: 'muted' as const }] : []),
                  ],
                };
              })}
            />
          {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no labelled trades in market hours</div>{/if}
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no data</div>{/if}
      </div>

      <!-- ── Weekday ── -->
      <div class="card p-3">
        <div class="flex items-baseline gap-2 mb-2 flex-wrap">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold flex items-center">
            Weekday
            <HelpTip text={`Weekday breakdown of auto-label win rate (Mon-Fri).

• X-axis: day of the week the scanner emitted the idea.
• Bar height + color: same WR + tone semantics as the hour chart.
• Dashed line: 50% WR baseline.
• Blue "e" chip under a weekday: index expiry day.
    Tue = NIFTY/BANKNIFTY weekly expiry
    Thu = NIFTY monthly
    Fri = SENSEX weekly

Expiry days carry gamma-pin risk — engine emits more but WR often dips because moves are choppier and mean-revert to Max Pain.`} />
          </div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">Mon-Fri · win rate</span>
          {#if summary.by_weekday?.length}
            {@const totalN = summary.by_weekday.reduce((s, r) => s + r.labelled, 0)}
            <span class="ml-auto text-[10px] text-ink-dim num">n = {totalN}</span>
          {/if}
        </div>
        {#if summary.by_weekday?.length}
          {@const EXPIRY_DAY: Record<string, string> = { Tue: 'NIFTY / BANKNIFTY weekly', Thu: 'NIFTY monthly', Fri: 'SENSEX weekly' }}
          <HistoryChart
            mode="bar-pct"
            height={160}
            data={summary.by_weekday.map((r) => {
              const closed = r.wins + r.losses;
              const tone = winRateTone(r.win_rate_pct, closed);
              const dim = closed < SMALL_N;
              const expiry = EXPIRY_DAY[r.weekday];
              return {
                label: r.weekday,
                value: r.win_rate_pct,
                tone,
                dim,
                subLabel: expiry
                  ? { text: 'expiry', kind: 'expiry' as const, help: `Expiry day: ${expiry}` }
                  : undefined,
                tooltipTitle: `${r.weekday} — Indian market`,
                tooltip: [
                  { k: 'Win rate', v: r.win_rate_pct != null ? r.win_rate_pct.toFixed(1) + '%' : '—',
                    tone: tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : 'muted' },
                  { k: 'Wins',     v: String(r.wins),   tone: 'good' },
                  { k: 'Losses',   v: String(r.losses), tone: 'bad' },
                  { k: 'Labelled', v: String(r.labelled) },
                  { k: 'Avg MFE',  v: r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—', tone: 'good' },
                  ...(expiry ? [{ k: 'Expiry', v: expiry, tone: 'info' as const }] : []),
                  ...(dim ? [{ k: '⚠', v: 'sample n < 5', tone: 'muted' as const }] : []),
                ],
              };
            })}
          />
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no data</div>{/if}
      </div>

      <!-- ── MFE distribution ── -->
      <div class="card p-3" title="Histogram of Max Favorable Excursion buckets across labelled trades. Heavy on Solid (15-30%) + Strong (30-60%) is healthy. Lots of Duds (<5%) = entry filter is weak.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">Peak return (MFE)</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">how big peaks got</span>
        </div>
        {#if summary.mfe_distribution?.length && summary.mfe_distribution.reduce((s, b) => s + b.count, 0) > 0}
          <div class="space-y-1.5">
            {#each summary.mfe_distribution as b}
              <div class="grid grid-cols-[minmax(0,88px)_1fr_auto_auto] gap-2 items-center text-[10px]" title={`${b.label} (${b.range}) — ${b.count} trades, ${b.pct.toFixed(1)}% of cohort`}>
                <div class="text-ink"><span class="font-semibold">{b.label}</span> <span class="text-ink-dim">{b.range}</span></div>
                <div class="h-2 rounded bg-bg-700/60 overflow-hidden"><div class="h-full bg-accent-bull rounded" style="width: {b.pct}%"></div></div>
                <div class="num text-ink-muted w-9 text-right">{b.pct.toFixed(1)}%</div>
                <div class="num text-ink-dim w-6 text-right">{b.count}</div>
              </div>
            {/each}
          </div>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no labelled trades</div>{/if}
      </div>

      <!-- ── MAE distribution ── -->
      <div class="card p-3" title="Histogram of Max Adverse Excursion buckets. Painful/Brutal-heavy = stops too loose or entry timing weak; trail-stop could help.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">Drawdown (MAE)</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">how brutal dips got</span>
        </div>
        {#if summary.mae_distribution?.length && summary.mae_distribution.reduce((s, b) => s + b.count, 0) > 0}
          <div class="space-y-1.5">
            {#each summary.mae_distribution as b}
              <div class="grid grid-cols-[minmax(0,88px)_1fr_auto_auto] gap-2 items-center text-[10px]" title={`${b.label} (${b.range}) — ${b.count} trades, ${b.pct.toFixed(1)}% of cohort`}>
                <div class="text-ink"><span class="font-semibold">{b.label}</span> <span class="text-ink-dim">{b.range}</span></div>
                <div class="h-2 rounded bg-bg-700/60 overflow-hidden"><div class="h-full bg-accent-bear rounded" style="width: {b.pct}%"></div></div>
                <div class="num text-ink-muted w-9 text-right">{b.pct.toFixed(1)}%</div>
                <div class="num text-ink-dim w-6 text-right">{b.count}</div>
              </div>
            {/each}
          </div>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no labelled trades</div>{/if}
      </div>

      <!-- ── SL cause distribution ── -->
      <div class="card p-3" title="Why SL-labelled trades stopped out. Categorized by the labeler: noise_stop / thesis_invalidated / follow_through_failed / session_edge / mp_snap.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">SL cause of death</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">why losses died</span>
        </div>
        {#if summary.sl_cause_distribution?.length}
          {@const total = summary.sl_cause_distribution.reduce((s, r) => s + r.n, 0)}
          <div class="space-y-1.5">
            {#each summary.sl_cause_distribution as r}
              {@const meta = SL_CAUSE_LABEL[r.cause] || { label: r.cause, help: '' }}
              {@const pct = total ? (r.n / total * 100) : 0}
              <div class="grid grid-cols-[minmax(0,120px)_1fr_auto] gap-2 items-center text-[10px]"
                   title={`${meta.label} — ${r.n} SL trades (${pct.toFixed(1)}%).\navg MFE ${fmtSignedPct(r.avg_mfe)} · avg MAE ${r.avg_mae != null ? r.avg_mae.toFixed(1) + '%' : '—'} · avg ${r.avg_bars ?? '—'}m to SL.\n\n${meta.help}`}>
                <div class="text-ink font-medium">{meta.label}</div>
                <div class="h-2 rounded bg-bg-700/60 overflow-hidden"><div class="h-full bg-accent-warn rounded" style="width: {pct}%"></div></div>
                <div class="num text-ink-dim w-8 text-right">{r.n}</div>
              </div>
            {/each}
          </div>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no SL trades in range</div>{/if}
      </div>
    </section>

    <!-- ═════ CONTEXTUAL BUCKETS (3 cols) ═════ -->
    <section class="grid grid-cols-1 md:grid-cols-3 gap-3">
      <!-- IV regime -->
      <div class="card p-3" title="Performance grouped by IV regime at emit (high / normal / low ATM IV). Long buys usually favor low-IV cohorts (cheap options).">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">By IV regime</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">volatility bucket</span>
        </div>
        {#if summary.by_iv_regime?.length}
          <table class="w-full text-[11px]">
            <thead>
              <tr class="text-[9px] uppercase text-ink-dim border-b border-line/30">
                <th class="text-left py-1 font-medium">Regime</th>
                <th class="text-right py-1 font-medium">n</th>
                <th class="text-right py-1 font-medium">W/L</th>
                <th class="text-right py-1 font-medium">WR</th>
                <th class="text-right py-1 font-medium">MFE</th>
              </tr>
            </thead>
            <tbody>
              {#each summary.by_iv_regime as r}
                {@const closed = r.wins + r.losses}
                {@const tone = winRateTone(r.win_rate_pct, closed)}
                <tr class="border-t border-line/20" title={IV_REGIME_HELP[r.iv_regime] || ''}>
                  <td class="py-1 text-ink capitalize">{r.iv_regime}</td>
                  <td class="py-1 num text-right text-ink-muted">{r.labelled}</td>
                  <td class="py-1 num text-right"><span class="text-accent-bull/80">{r.wins}</span><span class="text-ink-dim mx-0.5">/</span><span class="text-accent-bear/80">{r.losses}</span></td>
                  <td class="py-1 num text-right {toneClass(tone)}">{r.win_rate_pct != null ? r.win_rate_pct.toFixed(1) + '%' : '—'}</td>
                  <td class="py-1 num text-right text-accent-bull/70">{r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no data</div>{/if}
      </div>

      <!-- Max Pain bias -->
      <div class="card p-3" title="Performance grouped by Max Pain bias at emit. Tailwind = MP on trade side; headwind = MP against; neutral = roughly equidistant.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">By Max Pain bias</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">pin dynamics</span>
        </div>
        {#if summary.by_max_pain_bias?.length}
          <table class="w-full text-[11px]">
            <thead>
              <tr class="text-[9px] uppercase text-ink-dim border-b border-line/30">
                <th class="text-left py-1 font-medium">Bias</th>
                <th class="text-right py-1 font-medium">n</th>
                <th class="text-right py-1 font-medium">W/L</th>
                <th class="text-right py-1 font-medium">WR</th>
                <th class="text-right py-1 font-medium">MFE</th>
              </tr>
            </thead>
            <tbody>
              {#each summary.by_max_pain_bias as r}
                {@const closed = r.wins + r.losses}
                {@const tone = winRateTone(r.win_rate_pct, closed)}
                <tr class="border-t border-line/20" title={MP_BIAS_HELP[r.max_pain_bias] || ''}>
                  <td class="py-1 text-ink capitalize">{r.max_pain_bias}</td>
                  <td class="py-1 num text-right text-ink-muted">{r.labelled}</td>
                  <td class="py-1 num text-right"><span class="text-accent-bull/80">{r.wins}</span><span class="text-ink-dim mx-0.5">/</span><span class="text-accent-bear/80">{r.losses}</span></td>
                  <td class="py-1 num text-right {toneClass(tone)}">{r.win_rate_pct != null ? r.win_rate_pct.toFixed(1) + '%' : '—'}</td>
                  <td class="py-1 num text-right text-accent-bull/70">{r.avg_mfe != null ? fmtSignedPct(r.avg_mfe) : '—'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no data</div>{/if}
      </div>

      <!-- Trail-stop impact (compact horizontal) -->
      <div class="card p-3" title="Counterfactual: if you'd used a 5m EMA21 trail-stop, how would outcomes have differed?">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">🎯 Trail-stop</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">would trailing help?</span>
        </div>
        {#if summary.trail_impact && summary.trail_impact.trail_hit_count != null}
          {@const t = summary.trail_impact}
          {@const net = (t.sl_saved_count || 0) - (t.win_cut_short_count || 0)}
          <div class="grid grid-cols-2 gap-2 text-[11px]">
            <div class="p-2 rounded bg-bg-800/40" title="Trades that actually hit SL, but where a 5m EMA21 trail would have exited earlier at a better price.">
              <div class="num text-xl font-semibold text-accent-bull">+{t.sl_saved_count}</div>
              <div class="text-[9px] text-ink-muted">SL saved</div>
              <div class="text-[9px] text-accent-bull">avg +{t.sl_avg_recovery_pct ?? '—'}%</div>
            </div>
            <div class="p-2 rounded bg-bg-800/40" title="Trades that hit T1/T2 in reality, but trail would have exited before.">
              <div class="num text-xl font-semibold text-accent-bear">−{t.win_cut_short_count}</div>
              <div class="text-[9px] text-ink-muted">Cut short</div>
              <div class="text-[9px] text-ink-dim">wins lost</div>
            </div>
          </div>
          <div class="mt-2 text-[10px] text-ink-muted text-center" title="Net = saved − cut short. Positive = trail is a net win.">
            Net: <b class="{net > 0 ? 'text-accent-bull' : net < 0 ? 'text-accent-bear' : 'text-ink'}">{net >= 0 ? '+' : ''}{net}</b>
            · {t.trail_hit_count} triggers · {t.trail_rode_count} stayed loose
          </div>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no trail-stop data</div>{/if}
      </div>
    </section>

    <!-- ═════ BEST / WORST HIGHLIGHT (2 cols) ═════ -->
    {@const fmtIstDay = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })}
    {@const fmtIstMin = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })}
    {@const confChip = (c: string | null) => c === 'High' ? 'bg-accent-info/15 text-accent-info' : c === 'Medium' ? 'bg-accent-warn/15 text-accent-warn' : 'bg-ink-dim/10 text-ink-muted'}
    <section class="grid grid-cols-1 md:grid-cols-2 gap-3">
      <!-- ── 🏆 BEST TRADES ── -->
      <div class="card p-3" title="Biggest 3 wins by MFE. Cards show entry, which target was hit (T1 or T2), and the OTHER target faded so you can see what the trade would have paid if held longer.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">🏆 Best trades</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">top 3 by peak return</span>
        </div>
        {#if summary.best_trades?.length}
          <div class="space-y-2">
            {#each summary.best_trades as r}
              {@const side = r.trade_type === 'CE_buy' ? 'CE' : 'PE'}
              {@const hitT2 = r.status === 'hit_t2'}
              <div class="rounded border border-accent-bull/25 bg-accent-bull/[0.04] px-2.5 py-2 text-[11px]">
                <!-- Row 1: id · symbol · date -->
                <div class="flex items-center gap-2 mb-1.5">
                  <span class="text-[9px] text-ink-dim">#{r.id}</span>
                  <span class="font-semibold text-ink">{r.symbol}</span>
                  <span class="text-[10px] font-medium px-1.5 py-0.5 rounded {r.trade_type === 'CE_buy' ? 'bg-accent-bull/15 text-accent-bull' : 'bg-accent-bear/15 text-accent-bear'}">{side}</span>
                  <span class="text-[10px] font-medium px-1.5 py-0.5 rounded {confChip(r.confidence)}">{r.confidence || '—'}</span>
                  <span class="ml-auto text-[10px] text-ink-dim num" title={`Idea created ${new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`}>
                    {fmtIstDay(r.created_at)} · {fmtIstMin(r.created_at)}
                  </span>
                </div>
                <!-- Row 2: entry → hit target · peak · time -->
                <div class="grid grid-cols-4 gap-x-2 gap-y-1 text-[10px]">
                  <div>
                    <div class="text-[9px] uppercase text-ink-dim">Entry</div>
                    <div class="num text-ink font-medium">₹{r.entry_price ?? '—'}</div>
                  </div>
                  <div>
                    <div class="text-[9px] uppercase text-ink-dim" title="Which target was actually hit — resolved by the auto-labeler.">Hit {hitT2 ? 'T2' : 'T1'}</div>
                    <div class="num text-accent-bull font-semibold">
                      ₹{hitT2 ? (r.premium.target_2 ?? r.exit_price) : (r.premium.target_1 ?? r.exit_price)}
                      <span class="text-[9px] font-normal ml-0.5">+{hitT2 ? r.premium.pct_t2 : r.premium.pct_t1}%</span>
                    </div>
                  </div>
                  {#if hitT2}
                    <div title="Both targets hit — showing T1 as a reference.">
                      <div class="text-[9px] uppercase text-ink-dim">T1</div>
                      <div class="num text-accent-bull/40 font-medium">
                        ₹{r.premium.target_1}
                        {#if r.premium.pct_t1 != null}<span class="text-[9px] font-normal ml-0.5">+{r.premium.pct_t1}%</span>{/if}
                      </div>
                    </div>
                  {:else if r.t2_reached}
                    <div title={`Auto-label sealed at T1 (its convention), but price actually stretched past T2 by ${r.t2_overshoot_pct?.toFixed(1)}% (peak ₹${r.peak_after_t1}). A scale-out plan holding half to T2 would have collected the full T2 payout.`}>
                      <div class="text-[9px] uppercase text-accent-bull font-semibold">✓ T2 reached</div>
                      <div class="num text-accent-bull font-semibold">
                        ₹{r.premium.target_2}
                        {#if r.premium.pct_t2 != null}<span class="text-[9px] font-normal ml-0.5">+{r.premium.pct_t2}%</span>{/if}
                      </div>
                    </div>
                  {:else}
                    <div title="Trade stopped booking at T1. If held to T2 the payout would have been this (would-have-been).">
                      <div class="text-[9px] uppercase text-ink-dim">T2 (miss)</div>
                      <div class="num text-accent-bull/40 font-medium">
                        ₹{r.premium.target_2}
                        {#if r.premium.pct_t2 != null}<span class="text-[9px] font-normal ml-0.5">+{r.premium.pct_t2}%</span>{/if}
                      </div>
                    </div>
                  {/if}
                  <div title="Peak premium and the point-in-time it was reached from entry.">
                    <div class="text-[9px] uppercase text-ink-dim">Peak</div>
                    <div class="num text-accent-bull font-semibold">
                      +{r.mfe}%
                      {#if r.bars_to_mfe != null}<span class="text-[9px] font-normal text-ink-dim ml-0.5">@ {r.bars_to_mfe}m</span>{/if}
                    </div>
                  </div>
                </div>
                <!-- Row 3: sub-line: drawdown survived + time to outcome + stop-loss for context -->
                <div class="mt-1.5 pt-1 border-t border-line/20 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9px] text-ink-dim">
                  {#if r.mae != null}
                    <span title="Deepest drawdown the trade endured before winning — trader would have had to sit through this.">
                      DD survived <b class="text-accent-bear/70 num">{r.mae}%</b>
                      {#if r.bars_to_mae != null}<span class="num"> @ {r.bars_to_mae}m</span>{/if}
                    </span>
                  {/if}
                  {#if r.bars != null}
                    <span title="Minutes from entry to terminal outcome (hit T1 or T2).">
                      Duration <b class="text-ink num">{r.bars}m</b>
                    </span>
                  {/if}
                  {#if r.premium.stop != null}
                    <span title="Stop premium — the trade was risking this.">
                      SL was ₹<b class="text-accent-bear/70 num">{r.premium.stop}</b>
                    </span>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no wins in range</div>{/if}
      </div>

      <!-- ── 💥 WORST TRADES ── -->
      <div class="card p-3" title="Worst 3 losses by MAE. Cards show entry, SL exit with % loss, the T1/T2 targets that never triggered (faded), and the peak the trade reached BEFORE reversing — the 'regret' number.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">💥 Worst trades</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">top 3 by drawdown</span>
        </div>
        {#if summary.worst_trades?.length}
          <div class="space-y-2">
            {#each summary.worst_trades as r}
              {@const side = r.trade_type === 'CE_buy' ? 'CE' : 'PE'}
              {@const causeMeta = r.sl_cause ? (SL_CAUSE_LABEL[r.sl_cause] || { label: r.sl_cause, help: '' }) : null}
              <div class="rounded border border-accent-bear/25 bg-accent-bear/[0.04] px-2.5 py-2 text-[11px]">
                <!-- Row 1: id · symbol · date -->
                <div class="flex items-center gap-2 mb-1.5">
                  <span class="text-[9px] text-ink-dim">#{r.id}</span>
                  <span class="font-semibold text-ink">{r.symbol}</span>
                  <span class="text-[10px] font-medium px-1.5 py-0.5 rounded {r.trade_type === 'CE_buy' ? 'bg-accent-bull/15 text-accent-bull' : 'bg-accent-bear/15 text-accent-bear'}">{side}</span>
                  <span class="text-[10px] font-medium px-1.5 py-0.5 rounded {confChip(r.confidence)}">{r.confidence || '—'}</span>
                  <span class="ml-auto text-[10px] text-ink-dim num" title={`Idea created ${new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST`}>
                    {fmtIstDay(r.created_at)} · {fmtIstMin(r.created_at)}
                  </span>
                </div>
                <!-- Row 2: entry · SL exit (loss) · peak (regret) · time -->
                <div class="grid grid-cols-4 gap-x-2 gap-y-1 text-[10px]">
                  <div>
                    <div class="text-[9px] uppercase text-ink-dim">Entry</div>
                    <div class="num text-ink font-medium">₹{r.entry_price ?? '—'}</div>
                  </div>
                  <div title="Auto-labeler exit price (SL hit).">
                    <div class="text-[9px] uppercase text-ink-dim">Hit SL</div>
                    <div class="num text-accent-bear font-semibold">
                      ₹{r.exit_price ?? r.premium.stop ?? '—'}
                      <span class="text-[9px] font-normal ml-0.5">{r.mae}%</span>
                    </div>
                  </div>
                  <div title="Highest premium the trade reached before reversing to SL — the 'almost won' moment.">
                    <div class="text-[9px] uppercase text-ink-dim">Peak (regret)</div>
                    <div class="num text-accent-bull/85 font-semibold">
                      ₹{r.mfe_price ?? '—'}
                      {#if r.mfe != null}<span class="text-[9px] font-normal ml-0.5">+{r.mfe}%</span>{/if}
                    </div>
                    {#if r.bars_to_mfe != null}<div class="text-[8px] text-ink-dim num">peaked @ {r.bars_to_mfe}m</div>{/if}
                  </div>
                  <div title="Minutes from entry to SL — how long the trade lasted.">
                    <div class="text-[9px] uppercase text-ink-dim">Time to SL</div>
                    <div class="num text-ink font-medium">{r.bars ?? '—'}m</div>
                  </div>
                </div>
                <!-- Row 3: missed targets (faded) -->
                <div class="mt-1.5 grid grid-cols-2 gap-x-2 text-[10px]">
                  <div title="T1 target that never triggered. If price had held, this would have been the exit.">
                    <div class="text-[9px] uppercase text-ink-dim">T1 (missed)</div>
                    <div class="num text-accent-bull/40 font-medium">
                      ₹{r.premium.target_1 ?? '—'}
                      {#if r.premium.pct_t1 != null}<span class="text-[9px] font-normal ml-0.5">+{r.premium.pct_t1}%</span>{/if}
                    </div>
                  </div>
                  <div title="T2 target that never triggered.">
                    <div class="text-[9px] uppercase text-ink-dim">T2 (missed)</div>
                    <div class="num text-accent-bull/40 font-medium">
                      ₹{r.premium.target_2 ?? '—'}
                      {#if r.premium.pct_t2 != null}<span class="text-[9px] font-normal ml-0.5">+{r.premium.pct_t2}%</span>{/if}
                    </div>
                  </div>
                </div>
                <!-- Row 4: SL cause + planned stop -->
                <div class="mt-1.5 pt-1 border-t border-line/20 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9px] text-ink-dim">
                  {#if causeMeta}
                    <span title={causeMeta.help}>
                      Cause <b class="text-accent-warn">{causeMeta.label}</b>
                    </span>
                  {/if}
                  {#if r.premium.stop != null}
                    <span title="The stop premium the scanner planned at emit — what the trader would have set.">
                      Planned SL ₹<b class="text-accent-bear/70 num">{r.premium.stop}</b>
                    </span>
                  {/if}
                </div>
              </div>
            {/each}
          </div>
        {:else}<div class="text-[11px] text-ink-dim italic text-center py-4">no SL trades in range</div>{/if}
      </div>
    </section>

    <!-- ═════ TRADE-COUNT MOMENTUM (daily cumulative W − L) ═════ -->
    {#if summary.equity_curve?.length}
      {@const curve = summary.equity_curve}
      {@const latest = curve[curve.length - 1].cumulative_net}
      {@const firstDay = curve[0].day}
      {@const lastDay = curve[curve.length - 1].day}
      <!-- Zero-anchored scale: bars grow up from zero for positive, down for
           negative. zeroTop = the % from the top where zero sits. -->
      {@const zeroTop = eqRange > 0 ? ((eqMax - 0) / eqRange) * 100 : 50}
      <section class="card p-3">
        <div class="flex items-baseline gap-2 mb-2 flex-wrap">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold flex items-center">
            Trade-count momentum
            <HelpTip text={`Daily cumulative (wins − losses) as auto-labelled trades resolve.

• X-axis: one bar per IST calendar day in the filter range.
• Y-axis: running total of W − L up to that day.
• Bar color: green when cumulative ≥ 0, red when below.
• Hover a day for its individual W/L and running total.

Positive slope = winning streak. Flat = balanced. Negative slope = losing streak.
Use it to spot rough patches ("4 red days in a row → pull risk") or momentum ("6 green days → engine is on").

⚠ NOT P&L in ₹ — we don't track your position sizing. This is a count-based streak indicator only. For real ₹ P&L you'd need broker integration, which is deliberately out of scope (Angel is read-only).`} />
          </div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">daily W − L, cumulative</span>
          <span class="ml-auto flex items-baseline gap-3">
            <span class="text-[10px] text-ink-dim">
              {curve.length}d · peak <span class="text-accent-bull num">+{eqMax}</span> · trough <span class="text-accent-bear num">{eqMin}</span>
            </span>
            <span class="text-[10px] text-ink-dim">Now</span>
            <span class="num text-lg font-semibold leading-none {latest >= 0 ? 'text-accent-bull' : 'text-accent-bear'}"
                  title="Current cumulative net (wins minus losses since {firstDay}).">
              {latest >= 0 ? '+' : ''}{latest}
            </span>
          </span>
        </div>
        <HistoryChart
          mode="cumulative"
          height={140}
          data={curve.map((d) => {
            const v = d.cumulative_net;
            const dayLabel = d.day.slice(5);   // MM-DD
            return {
              label: dayLabel,
              value: v,
              tooltipTitle: new Date(d.day).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }),
              tooltip: [
                { k: 'Day W/L',   v: `${d.wins}W / ${d.losses}L` },
                { k: 'Day net',   v: (d.net >= 0 ? '+' : '') + d.net, tone: d.net > 0 ? 'good' : d.net < 0 ? 'bad' : 'muted' },
                { k: 'Cumulative', v: (v >= 0 ? '+' : '') + v, tone: v >= 0 ? 'good' : 'bad' },
                { k: 'Labelled',   v: String(d.labelled) },
              ],
            };
          })}
        />
      </section>
    {/if}

    <!-- ═════ NEAR-MISS SPOTLIGHT ═════ -->
    {#if summary.near_miss_spotlight?.length}
      <section class="card p-3" title="Top-6 SL trades that peaked ≥+30% before reversing — the 'almost won' cohort. Trail-stop would have saved most of these.">
        <div class="flex items-baseline gap-2 mb-2">
          <div class="text-[11px] uppercase tracking-wider text-ink-muted font-semibold">⚡ Near-miss spotlight</div>
          <span class="text-[9px] text-accent-info bg-accent-info/10 px-1.5 py-0.5 rounded">SL hits that peaked above +30%</span>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
          {#each summary.near_miss_spotlight as r}
            {@const side = r.trade_type === 'CE_buy' ? 'CE' : 'PE'}
            {@const trailNote = r.trail_status === 'hit_trail' && r.trail_price
              ? `Trail would have exited @ ₹${r.trail_price.toFixed(1)}`
              : r.trail_status === 'rode_to_outcome' ? 'Trail rode all the way down' : ''}
            <div class="rounded border border-accent-warn/30 bg-accent-warn/5 p-2"
                 title={`Idea #${r.id} · ${r.symbol} ${side} · ${r.confidence || 'no tier'}\nEntered ₹${r.entry_price} → peaked ₹${r.mfe_price} (+${r.mfe_pct}%)\n→ collapsed to ₹${r.exit_price} (SL, ${r.mae_pct}% peak drawdown)\nTiming: peaked ${r.bars_to_mfe}m after entry, SL hit ${r.bars_to_outcome}m after entry.\n${trailNote || ''}`}>
              <div class="flex items-baseline justify-between mb-1">
                <span class="text-[10px] text-ink-dim">#{r.id}</span>
                <span class="text-[9px] uppercase font-medium text-ink-muted">{r.confidence || '—'}</span>
              </div>
              <div class="text-[12px] font-semibold text-ink">{r.symbol} <span class="text-[10px] text-ink-muted">{side}</span></div>
              <div class="text-[11px] mt-1">
                <span class="text-accent-bull font-medium">+{r.mfe_pct}%</span>
                <span class="text-ink-dim mx-1">→</span>
                <span class="text-accent-bear">{r.mae_pct}% · SL</span>
              </div>
              <div class="text-[9px] text-ink-muted mt-0.5">
                Peaked <b class="text-ink">{r.bars_to_mfe}m</b> · SL <b class="text-ink">{r.bars_to_outcome}m</b>
                {#if trailNote}<br><span class="text-accent-info">{trailNote}</span>{/if}
              </div>
            </div>
          {/each}
        </div>
      </section>
    {/if}
  {/if}

  <!-- ═════ IDEAS: grid or list view ═════ -->
  {#if ideas.length}
    <div class="flex items-center gap-2">
      <div class="text-[10px] uppercase tracking-wider text-ink-muted font-semibold">Ideas</div>
      <span class="text-[10px] text-ink-dim">{ideas.length} in current filter</span>
    </div>
    {#if viewMode === 'grid'}
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
        {#each ideas as idea (idea.id)}
          <IdeaTile {idea} onChanged={onIdeaChanged} />
        {/each}
      </div>
    {:else}
      <IdeasTable {ideas} onChanged={onIdeaChanged} />
    {/if}
  {:else if !loading && !err}
    <div class="card p-4 text-[11px] text-ink-dim italic text-center">No ideas match these filters.</div>
  {/if}
</div>
