<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import { fmtNum, fmtPct } from '$lib/format';
  import { optionTicks } from '$lib/stores/feed';
  import { positionsApi, type PositionRow, type PortfolioSummary, type ClosedTodayRow,
    type BrokerPosition, type BrokerSummary } from '$lib/api/positions';

  // Source toggle — notional (derived from ideas) or broker (real from Angel).
  // Persisted in localStorage so the choice survives page reload.
  let source = $state<'notional' | 'broker'>('notional');
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem('positions.source');
      if (saved === 'broker' || saved === 'notional') source = saved;
    } catch { /* ignore */ }
  }
  function setSource(s: 'notional' | 'broker') {
    source = s;
    try { window.localStorage.setItem('positions.source', s); } catch { /* ignore */ }
    load();
  }

  let summary = $state<PortfolioSummary | null>(null);
  let positions = $state<PositionRow[]>([]);
  let closedToday = $state<ClosedTodayRow[]>([]);
  // Broker state (separate from notional so switching sources doesn't wipe
  // the other view's cached data)
  let brokerSummary = $state<BrokerSummary | null>(null);
  let brokerPositions = $state<BrokerPosition[]>([]);
  let brokerClosedToday = $state<BrokerPosition[]>([]);
  let err = $state<string | null>(null);
  let loading = $state(true);
  let refreshing = $state(false);
  let pollTimer: ReturnType<typeof setInterval>;

  // Live-tick override map: keyed by leg SYMBOL (which is what feed.ts uses
  // when the server broadcasts option_tick without a token field).
  function tokenOf(p: PositionRow): string | null {
    const s = (p.enrichment as any)?.leg?.symbol ?? p.leg_symbol;
    return s ? String(s) : null;
  }

  // Derived view: overlay live ticks on top of polled positions and recompute
  // P&L / market value / ladder position so the UI moves on every tick.
  let livePositions = $derived.by<PositionRow[]>(() => {
    const ticks = $optionTicks;
    return positions.map((p) => {
      const tok = tokenOf(p);
      const tick = tok ? ticks[tok] : null;
      if (!tick || tick.ltp == null) return p;
      const liveLtp = tick.ltp;
      const entry = p.premium_at_emit ?? p.enrichment?.premium?.entry ?? null;
      const totalQty = p.total_qty || 1;
      const marketValue = liveLtp * totalQty;
      const invested = p.invested;
      const pnlRs = (invested != null) ? marketValue - invested : null;
      const pnlPct = (pnlRs != null && invested && invested > 0) ? (pnlRs / invested) * 100 : null;
      return { ...p, current_ltp: liveLtp, market_value: marketValue, pnl_rs: pnlRs, pnl_pct: pnlPct };
    });
  });

  // Live portfolio summary derived from live positions
  let liveSummary = $derived.by<PortfolioSummary | null>(() => {
    if (!summary) return null;
    const marketValue = livePositions.reduce((s, p) => s + (p.market_value ?? 0), 0);
    const pnlRs = livePositions.reduce((s, p) => s + (p.pnl_rs ?? 0), 0);
    const winners = livePositions.filter((p) => (p.pnl_rs ?? 0) > 0).length;
    const losers  = livePositions.filter((p) => (p.pnl_rs ?? 0) < 0).length;
    return {
      ...summary,
      market_value: marketValue,
      pnl_rs: pnlRs,
      pnl_pct: summary.invested > 0 ? (pnlRs / summary.invested) * 100 : null,
      winners, losers,
    };
  });

  // Editing lots
  let editingId = $state<number | null>(null);
  let editValue = $state<string>('');

  async function load(silent = false) {
    if (!silent) refreshing = true;
    try {
      if (source === 'broker') {
        const r = await positionsApi.broker();
        brokerSummary = r.summary;
        brokerPositions = r.positions;
        brokerClosedToday = r.closed_today;
      } else {
        const r = await positionsApi.get();
        summary = r.summary;
        positions = r.positions;
        closedToday = r.closed_today;
      }
      err = null;
    } catch (e) {
      err = (e as Error).message;
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  onMount(() => {
    load();
    // Structural refresh (new/closed positions) every 30s — live P&L moves
    // between polls via the SSE optionTicks store.
    pollTimer = setInterval(() => load(true), 30_000);
  });
  onDestroy(() => clearInterval(pollTimer));

  async function saveQty(p: PositionRow) {
    const n = Math.max(1, Math.floor(Number(editValue) || 1));
    try {
      await positionsApi.setQty(p.id, n);
      editingId = null;
      editValue = '';
      await load(true);
    } catch (e) {
      console.warn('setQty failed', e);
    }
  }

  function fmtRs(n: number | null | undefined): string {
    if (n == null || !Number.isFinite(n)) return '—';
    return '₹' + fmtNum(n, 0);
  }

  function ce(p: { trade_type?: string }): boolean {
    return p.trade_type === 'CE_buy';
  }

  function shortSym(s: string | undefined): string {
    return s ? s.replace(/^(NSE|BSE):/, '') : '';
  }

  function fmtIST(iso?: string): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short',
      hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }

  // Ladder position: 0..100 where 0 = at SL, 50 = at entry, 100 = at T2
  function ladderPct(p: PositionRow): number | null {
    const entry = p.premium_at_emit ?? p.enrichment?.premium?.entry ?? null;
    const stop = p.enrichment?.premium?.stop ?? null;
    const t2 = p.enrichment?.premium?.target_2 ?? null;
    const ltp = p.current_ltp;
    if (entry == null || stop == null || t2 == null || ltp == null) return null;
    if (ltp <= stop) return 0;
    if (ltp >= t2) return 100;
    if (ltp < entry) return ((ltp - stop) / (entry - stop)) * 50;
    return 50 + ((ltp - entry) / (t2 - entry)) * 50;
  }
</script>

<div class="max-w-6xl mx-auto px-4 py-6 space-y-4">
  <div class="flex items-baseline gap-3 flex-wrap">
    <h1 class="text-xl font-semibold">Positions</h1>
    <!-- Source toggle: notional (from ideas) vs broker (real from Angel) -->
    <div class="inline-flex rounded-md overflow-hidden border border-line">
      <button
        class="px-3 py-1 text-[11px] uppercase tracking-wider transition-colors
               {source === 'notional' ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        onclick={() => setSource('notional')}
        title="Derived from your taken ideas — assumes N lots @ emit premium"
      >Notional</button>
      <button
        class="px-3 py-1 text-[11px] uppercase tracking-wider border-l border-line transition-colors
               {source === 'broker' ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
        onclick={() => setSource('broker')}
        title="Live from your Angel One account — real quantities and P&L"
      >Broker</button>
    </div>
    <span class="text-[11px] text-ink-dim">
      {source === 'notional' ? 'derived from taken ideas' : 'live from Angel One'} · updates on every tick
    </span>
    {#if refreshing}<span class="text-[10px] text-ink-dim">syncing…</span>{/if}
    <a href="{base}/" class="ml-auto text-[11px] text-ink-dim hover:text-ink">← dashboard</a>
  </div>

  {#if err}
    <div class="card card-pad text-[11px] text-accent-bear">{err}</div>
  {/if}

  {#if source === 'notional'}
  <!-- Portfolio KPI strip (uses liveSummary so numbers move on every tick) -->
  {#if liveSummary}
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
      <div class="card card-pad">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Positions</div>
        <div class="num text-2xl font-bold text-ink">{liveSummary.count}</div>
        <div class="text-[10px] text-ink-muted num">{liveSummary.winners}W · {liveSummary.losers}L</div>
      </div>
      <div class="card card-pad">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Invested</div>
        <div class="num text-2xl font-bold text-ink">{fmtRs(liveSummary.invested)}</div>
        <div class="text-[10px] text-ink-muted">total capital deployed</div>
      </div>
      <div class="card card-pad border {liveSummary.pnl_rs >= 0 ? 'border-accent-bull/30' : 'border-accent-bear/30'}">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Live P&L</div>
        <div class="num text-2xl font-bold {liveSummary.pnl_rs >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
          {liveSummary.pnl_rs >= 0 ? '+' : ''}{fmtRs(liveSummary.pnl_rs)}
        </div>
        <div class="text-[10px] num {liveSummary.pnl_rs >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
          {liveSummary.pnl_pct != null ? (liveSummary.pnl_pct >= 0 ? '+' : '') + liveSummary.pnl_pct.toFixed(2) + '%' : '—'}
        </div>
      </div>
      <div class="card card-pad border {liveSummary.realized_today_rs >= 0 ? 'border-accent-bull/30' : 'border-accent-bear/30'}">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Realized Today</div>
        <div class="num text-2xl font-bold {liveSummary.realized_today_rs >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
          {liveSummary.realized_today_rs >= 0 ? '+' : ''}{fmtRs(liveSummary.realized_today_rs)}
        </div>
        <div class="text-[10px] text-ink-muted">on {closedToday.length} closed</div>
      </div>
      <div class="card card-pad">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">Risk at Play</div>
        <div class="num text-2xl font-bold text-accent-warn">{fmtRs(liveSummary.risk_rs)}</div>
        <div class="text-[10px] text-ink-muted">max loss if all SLs hit</div>
      </div>
      <div class="card card-pad">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim">CE / PE</div>
        <div class="num text-sm font-semibold text-ink">
          <span class="text-accent-bull">{fmtRs(liveSummary.by_side.CE)}</span>
          <span class="text-ink-dim mx-1">·</span>
          <span class="text-accent-bear">{fmtRs(liveSummary.by_side.PE)}</span>
        </div>
        <div class="text-[10px] text-ink-muted">directional split</div>
      </div>
    </div>
  {/if}

  <!-- Open positions -->
  {#if loading && !positions.length}
    <div class="card card-pad text-xs text-ink-dim">loading positions…</div>
  {:else if positions.length === 0}
    <div class="card card-pad text-center">
      <div class="text-xs text-ink-dim">No open positions.</div>
      <div class="text-[10px] text-ink-muted mt-1">
        Mark ideas as "I took this" on the dashboard — they'll appear here as active positions.
      </div>
    </div>
  {:else}
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
      {#each livePositions as p (p.id)}
        {@const isCe = ce(p)}
        {@const sym = shortSym(p.symbol)}
        {@const entry = p.premium_at_emit ?? p.enrichment?.premium?.entry}
        {@const stop = p.enrichment?.premium?.stop}
        {@const t1 = p.enrichment?.premium?.target_1}
        {@const t2 = p.enrichment?.premium?.target_2}
        {@const lp = ladderPct(p)}
        <div class="card overflow-hidden border {(p.pnl_rs ?? 0) >= 0 ? 'border-accent-bull/30' : 'border-accent-bear/30'}">
          <!-- Header -->
          <div class="px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap {(p.pnl_rs ?? 0) >= 0 ? 'bg-accent-bull/[0.05]' : 'bg-accent-bear/[0.05]'}">
            <span class="text-[12px] font-bold uppercase {isCe ? 'text-accent-bull' : 'text-accent-bear'}">
              {isCe ? '↗ CE' : '↘ PE'} {p.strike ?? ''}
            </span>
            <span class="text-[10px] text-ink-dim">{sym}</span>
            {#if p.confidence}
              <span class="text-[9px] uppercase px-1.5 py-0.5 rounded {p.confidence === 'High' ? 'bg-accent-info/20 text-accent-info' : p.confidence === 'Medium' ? 'bg-accent-warn/20 text-accent-warn' : 'bg-ink-dim/20 text-ink-muted'}">
                {p.confidence}
              </span>
            {/if}
            {#if p.created_at}
              <span class="text-[10px] text-ink-dim">{fmtIST(p.created_at)}</span>
            {/if}
          </div>

          <div class="p-3 space-y-3">
            <!-- Big P&L headline -->
            <div class="flex items-baseline justify-between gap-3">
              <div>
                <div class="text-[10px] uppercase tracking-wider text-ink-dim">Live P&L</div>
                <div class="num text-2xl font-bold {(p.pnl_rs ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                  {(p.pnl_rs ?? 0) >= 0 ? '+' : ''}{fmtRs(p.pnl_rs)}
                </div>
                <div class="text-[11px] num {(p.pnl_pct ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                  {p.pnl_pct != null ? (p.pnl_pct >= 0 ? '+' : '') + p.pnl_pct.toFixed(1) + '%' : '—'}
                </div>
              </div>
              <div class="text-right">
                <div class="text-[10px] uppercase tracking-wider text-ink-dim">Current · Entry</div>
                <div class="num text-lg">
                  <span class="{(p.pnl_rs ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                    {p.current_ltp != null ? fmtNum(p.current_ltp, 2) : '—'}
                  </span>
                  <span class="text-ink-dim mx-1">·</span>
                  <span class="text-ink-muted">{entry != null ? fmtNum(entry, 2) : '—'}</span>
                </div>
                <div class="text-[10px] text-ink-muted num mt-0.5">
                  MV {fmtRs(p.market_value)} / Inv {fmtRs(p.invested)}
                </div>
              </div>
            </div>

            <!-- Ladder bar -->
            {#if lp != null}
              <div>
                <div class="relative h-4 rounded-md bg-bg-700/40 overflow-hidden border border-line">
                  <div class="absolute inset-y-0 left-0" style="width:50%; background: linear-gradient(to right, rgba(255,85,119,0.35), rgba(255,85,119,0.08));"></div>
                  <div class="absolute inset-y-0 right-0" style="width:50%; background: linear-gradient(to left, rgba(38,215,130,0.35), rgba(38,215,130,0.08));"></div>
                  <div class="absolute top-1/2 -translate-y-1/2 w-1 h-full bg-white rounded-full"
                       style="left: calc({lp.toFixed(1)}% - 2px); box-shadow: 0 0 6px rgba(255,255,255,0.7);"></div>
                </div>
                <div class="flex justify-between text-[9px] num mt-1">
                  <span class="text-accent-bear">SL {stop != null ? fmtNum(stop, 1) : '—'}</span>
                  <span class="text-ink-muted">Entry {entry != null ? fmtNum(entry, 1) : '—'}</span>
                  <span class="text-accent-bull/80">T1 {t1 != null ? fmtNum(t1, 1) : '—'}</span>
                  <span class="text-accent-bull">T2 {t2 != null ? fmtNum(t2, 1) : '—'}</span>
                </div>
              </div>
            {/if}

            <!-- Sizing + risk row -->
            <div class="rounded-md bg-bg-700/30 px-3 py-2 flex items-center gap-3 text-[11px] flex-wrap">
              <div>
                <div class="text-[9px] text-ink-dim uppercase">Lots</div>
                {#if editingId === p.id}
                  <div class="flex items-center gap-1">
                    <input type="number" min="1" step="1" bind:value={editValue}
                           class="w-16 bg-bg-800 border border-line rounded px-1.5 py-0.5 text-[11px] num"
                           onkeydown={(e) => { if (e.key === 'Enter') saveQty(p); if (e.key === 'Escape') { editingId = null; }}} />
                    <button class="text-[10px] px-1.5 py-0.5 rounded bg-accent-bull/20 text-accent-bull"
                            onclick={() => saveQty(p)}>✓</button>
                    <button class="text-[10px] text-ink-dim" onclick={() => { editingId = null; }}>✕</button>
                  </div>
                {:else}
                  <button class="num font-semibold text-ink hover:text-accent-info"
                          onclick={() => { editingId = p.id; editValue = String(p.qty_lots); }}
                          title="Click to edit"
                  >{p.qty_lots} ✎</button>
                {/if}
              </div>
              <div>
                <div class="text-[9px] text-ink-dim uppercase">Lot Size</div>
                <div class="num font-medium text-ink">{p.lot_size}</div>
              </div>
              <div>
                <div class="text-[9px] text-ink-dim uppercase">Total Qty</div>
                <div class="num font-medium text-ink">{p.total_qty}</div>
              </div>
              <div class="ml-auto">
                <div class="text-[9px] text-ink-dim uppercase">Max Risk</div>
                <div class="num font-medium text-accent-warn">{fmtRs(p.risk_rs)}</div>
              </div>
              <div>
                <div class="text-[9px] text-ink-dim uppercase">If T1</div>
                <div class="num font-medium text-accent-bull">+{fmtRs(p.target_t1_rs)}</div>
              </div>
              <div>
                <div class="text-[9px] text-ink-dim uppercase">If T2</div>
                <div class="num font-medium text-accent-bull">+{fmtRs(p.target_t2_rs)}</div>
              </div>
            </div>
          </div>
        </div>
      {/each}
    </div>
  {/if}

  <!-- Closed today -->
  {#if closedToday.length > 0}
    <div class="card overflow-hidden">
      <div class="px-3 py-2 border-b border-line flex items-center gap-2">
        <span class="text-xs uppercase tracking-wider text-ink-muted">Closed Today</span>
        <span class="text-[10px] text-ink-dim">{closedToday.length} trades</span>
      </div>
      <table class="w-full text-[11px]">
        <thead class="bg-bg-700/40 text-ink-dim">
          <tr>
            <th class="text-left font-normal py-1.5 pl-3">Symbol</th>
            <th class="text-center font-normal py-1.5">Status</th>
            <th class="text-right font-normal py-1.5">Entry</th>
            <th class="text-right font-normal py-1.5">Exit</th>
            <th class="text-right font-normal py-1.5">Qty</th>
            <th class="text-right font-normal py-1.5 pr-3">P&L</th>
          </tr>
        </thead>
        <tbody class="num">
          {#each closedToday as c (c.id)}
            <tr class="border-t border-line/40">
              <td class="py-1.5 pl-3 text-ink">
                <span class={c.trade_type === 'CE_buy' ? 'text-accent-bull' : 'text-accent-bear'}>
                  {c.trade_type === 'CE_buy' ? 'CE' : 'PE'}
                </span>
                {c.strike ?? ''}
                <span class="text-[9px] text-ink-dim ml-1">{shortSym(c.symbol)}</span>
              </td>
              <td class="py-1.5 text-center">
                <span class="text-[9px] uppercase px-1.5 py-0.5 rounded
                             {c.status === 'hit_t2' ? 'bg-accent-bull/25 text-accent-bull'
                              : c.status === 'hit_t1' ? 'bg-accent-bull/15 text-accent-bull'
                              : 'bg-accent-bear/15 text-accent-bear'}">
                  {c.status.replace('hit_', '')}
                </span>
              </td>
              <td class="py-1.5 text-right text-ink-muted">{c.entry != null ? fmtNum(c.entry, 1) : '—'}</td>
              <td class="py-1.5 text-right text-ink-muted">{c.exit != null ? fmtNum(c.exit, 1) : '—'}</td>
              <td class="py-1.5 text-right text-ink-muted">{c.qty_lots}×{c.lot_size}</td>
              <td class="py-1.5 pr-3 text-right {(c.pnl_rs ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-medium">
                {c.pnl_rs != null ? ((c.pnl_rs >= 0 ? '+' : '') + fmtRs(c.pnl_rs)) : '—'}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
  {/if}

  <!-- ═══════════════════════════ BROKER VIEW ═══════════════════════════ -->
  {#if source === 'broker'}
    {#if brokerSummary}
      {@const s = brokerSummary}
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
        <div class="card card-pad">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Open Positions</div>
          <div class="num text-2xl font-bold text-ink">{s.count}</div>
          <div class="text-[10px] text-ink-muted">{s.matched_to_ideas} matched to ideas</div>
        </div>
        <div class="card card-pad border {s.total_pnl >= 0 ? 'border-accent-bull/30' : 'border-accent-bear/30'}">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Total P&L Today</div>
          <div class="num text-2xl font-bold {s.total_pnl >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
            {s.total_pnl >= 0 ? '+' : ''}{fmtRs(s.total_pnl)}
          </div>
          <div class="text-[10px] text-ink-muted">MTM · from Angel</div>
        </div>
        <div class="card card-pad border {s.total_unrealized >= 0 ? 'border-accent-bull/30' : 'border-accent-bear/30'}">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Unrealized</div>
          <div class="num text-2xl font-bold {s.total_unrealized >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
            {s.total_unrealized >= 0 ? '+' : ''}{fmtRs(s.total_unrealized)}
          </div>
          <div class="text-[10px] text-ink-muted">open positions</div>
        </div>
        <div class="card card-pad border {s.total_realized >= 0 ? 'border-accent-bull/30' : 'border-accent-bear/30'}">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Realized</div>
          <div class="num text-2xl font-bold {s.total_realized >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
            {s.total_realized >= 0 ? '+' : ''}{fmtRs(s.total_realized)}
          </div>
          <div class="text-[10px] text-ink-muted">on {s.closed_count} closed today</div>
        </div>
        <div class="card card-pad">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Match Rate</div>
          <div class="num text-2xl font-bold text-ink">
            {s.count > 0 ? Math.round((s.matched_to_ideas / s.count) * 100) : 0}%
          </div>
          <div class="text-[10px] text-ink-muted">positions tied to ideas</div>
        </div>
      </div>
    {/if}

    {#if loading && !brokerPositions.length}
      <div class="card card-pad text-xs text-ink-dim">loading broker positions…</div>
    {:else if brokerPositions.length === 0}
      <div class="card card-pad text-center">
        <div class="text-xs text-ink-dim">No open positions in your Angel One account.</div>
        <div class="text-[10px] text-ink-muted mt-1">
          When you place actual trades, they'll appear here with live P&L from your broker.
        </div>
      </div>
    {:else}
      <div class="card overflow-hidden">
        <div class="px-3 py-2 border-b border-line">
          <span class="text-xs uppercase tracking-wider text-ink-muted">Open Broker Positions</span>
          <span class="text-[10px] text-ink-dim ml-2">real from Angel · updates every 30s</span>
        </div>
        <table class="w-full text-[11px]">
          <thead class="text-[9px] uppercase tracking-wider text-ink-dim bg-bg-700/40">
            <tr>
              <th class="text-left font-normal py-1.5 pl-3">Trading Symbol</th>
              <th class="text-center font-normal py-1.5">Idea</th>
              <th class="text-right font-normal py-1.5">Net Qty</th>
              <th class="text-right font-normal py-1.5">Avg Buy</th>
              <th class="text-right font-normal py-1.5">LTP</th>
              <th class="text-right font-normal py-1.5">Unrealized</th>
              <th class="text-right font-normal py-1.5 pr-3">P&L</th>
            </tr>
          </thead>
          <tbody class="num">
            {#each brokerPositions as p (p.tradingsymbol)}
              <tr class="border-t border-line/40 {p.pnl >= 0 ? 'hover:bg-accent-bull/[0.03]' : 'hover:bg-accent-bear/[0.03]'}">
                <td class="py-2 pl-3">
                  <div class="text-ink font-medium">{p.tradingsymbol}</div>
                  <div class="text-[9px] text-ink-dim">{p.exchange} · {p.producttype}</div>
                </td>
                <td class="py-2 text-center">
                  {#if p.idea_id}
                    <span class="text-[9px] uppercase px-1.5 py-0.5 rounded
                                 {p.confidence === 'High' ? 'bg-accent-info/20 text-accent-info'
                                  : p.confidence === 'Medium' ? 'bg-accent-warn/20 text-accent-warn'
                                  : 'bg-ink-dim/20 text-ink-muted'}">
                      #{p.idea_id} {p.confidence}
                    </span>
                    {#if p.stop != null && p.t1 != null}
                      <div class="text-[9px] text-ink-dim mt-0.5">
                        SL {fmtNum(p.stop, 0)} · T1 {fmtNum(p.t1, 0)}
                      </div>
                    {/if}
                  {:else}
                    <span class="text-[9px] text-ink-dim italic">manual</span>
                  {/if}
                </td>
                <td class="py-2 text-right {p.netqty >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-semibold">
                  {p.netqty > 0 ? '+' : ''}{p.netqty}
                </td>
                <td class="py-2 text-right text-ink-muted">{fmtNum(p.buyavgprice, 2)}</td>
                <td class="py-2 text-right {p.pnl >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-medium">
                  {fmtNum(p.ltp, 2)}
                </td>
                <td class="py-2 text-right {p.unrealized >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
                  {p.unrealized >= 0 ? '+' : ''}{fmtRs(p.unrealized)}
                </td>
                <td class="py-2 pr-3 text-right {p.pnl >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-bold">
                  {p.pnl >= 0 ? '+' : ''}{fmtRs(p.pnl)}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}

    {#if brokerClosedToday.length > 0}
      <div class="card overflow-hidden">
        <div class="px-3 py-2 border-b border-line">
          <span class="text-xs uppercase tracking-wider text-ink-muted">Closed Today (Broker)</span>
          <span class="text-[10px] text-ink-dim ml-2">{brokerClosedToday.length} positions</span>
        </div>
        <table class="w-full text-[11px]">
          <thead class="text-[9px] uppercase tracking-wider text-ink-dim bg-bg-700/40">
            <tr>
              <th class="text-left font-normal py-1.5 pl-3">Trading Symbol</th>
              <th class="text-right font-normal py-1.5">Buy Avg</th>
              <th class="text-right font-normal py-1.5">Sell Avg</th>
              <th class="text-right font-normal py-1.5">Qty</th>
              <th class="text-right font-normal py-1.5 pr-3">Realized</th>
            </tr>
          </thead>
          <tbody class="num">
            {#each brokerClosedToday as p (p.tradingsymbol)}
              <tr class="border-t border-line/40">
                <td class="py-1.5 pl-3 text-ink">{p.tradingsymbol}</td>
                <td class="py-1.5 text-right text-ink-muted">{fmtNum(p.buyavgprice, 2)}</td>
                <td class="py-1.5 text-right text-ink-muted">{fmtNum(p.sellavgprice, 2)}</td>
                <td class="py-1.5 text-right text-ink-muted">{p.buyqty}</td>
                <td class="py-1.5 pr-3 text-right {p.realized >= 0 ? 'text-accent-bull' : 'text-accent-bear'} font-medium">
                  {p.realized >= 0 ? '+' : ''}{fmtRs(p.realized)}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</div>
