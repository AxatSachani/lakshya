<script lang="ts">
  import { onMount } from 'svelte';
  import { fmtNum } from '$lib/format';
  import {
    autoTradeApi,
    type AutoTradeConfig, type Confidence, type AllocMode, type AngelBalance, type AutoTradeOrder,
  } from '$lib/api/autoTrade';
  import { refreshAutoTrade } from '$lib/stores/autoTradeStore';

  // ── state ─────────────────────────────────────────────────────────
  let cfg = $state<AutoTradeConfig | null>(null);
  let balance = $state<AngelBalance | null>(null);
  let balanceError = $state<string | null>(null);
  let balanceLoading = $state(false);
  let saving = $state(false);
  let loadError = $state<string | null>(null);
  let saveMessage = $state<string | null>(null);

  async function refreshBalance() {
    balanceLoading = true;
    balanceError = null;
    try { balance = await autoTradeApi.balance(); }
    catch (e) {
      balance = null;
      balanceError = e instanceof Error ? e.message : String(e);
    } finally { balanceLoading = false; }
  }

  // Live orders — small panel at the bottom showing what's placed.
  let orders = $state<AutoTradeOrder[]>([]);
  let ordersLoading = $state(false);
  async function loadOrders() {
    ordersLoading = true;
    try {
      const r = await autoTradeApi.listOrders('open');
      orders = r.rows;
    } catch { /* silent */ } finally { ordersLoading = false; }
  }
  async function closeOrder(id: number) {
    if (!confirm(`Close order #${id}?`)) return;
    try {
      await autoTradeApi.closeOrder(id);
      await loadOrders();
      await refreshAutoTrade();
    } catch (e) {
      alert('Close failed: ' + (e instanceof Error ? e.message : String(e)));
    }
  }
  async function refreshStatus(id: number) {
    try {
      await autoTradeApi.refreshOrderStatus(id);
      await loadOrders();
    } catch (e) {
      alert('Refresh failed: ' + (e instanceof Error ? e.message : String(e)));
    }
  }

  // ── kill switch ────────────────────────────────────────────────────
  let killing = $state(false);
  let killResult = $state<string | null>(null);
  async function killSwitch() {
    const openCount = orders.length;
    const msg = `KILL SWITCH — this will:\n\n1. Disarm master auto-trade (block new orders)\n2. Force-close ${openCount} open position${openCount === 1 ? '' : 's'} at LTP\n\nType YES to confirm.`;
    const answer = prompt(msg);
    if (answer !== 'YES') return;
    killing = true;
    killResult = null;
    try {
      const r = await autoTradeApi.killSwitch();
      killResult = `Killed · disarmed=${r.disarmed} · closed=${r.closed.length} · failed=${r.failed.length}`;
      // Reload config + orders so UI reflects the disarmed state.
      cfg = await autoTradeApi.get();
      await loadOrders();
      await refreshAutoTrade();
    } catch (e) {
      killResult = 'Kill failed: ' + (e instanceof Error ? e.message : String(e));
    } finally { killing = false; }
  }

  onMount(async () => {
    try { cfg = await autoTradeApi.get(); }
    catch (e) { loadError = e instanceof Error ? e.message : String(e); }
    refreshBalance();
    loadOrders();
  });

  // ── derived ───────────────────────────────────────────────────────
  // Effective ₹ allocated for a symbol given the live Angel balance.
  // FIXED   → hard capital
  // PERCENT → (percent/100) × available_cash — 0 if we don't have balance yet
  // MAX     → "unbounded" — represented as null so we can render "MAX" text
  function effectiveAlloc(sym: 'NIFTY'|'BANKNIFTY'|'SENSEX'): number | null {
    if (!cfg) return 0;
    const s = cfg.symbols_config[sym];
    if (!s.enabled) return 0;
    if (s.allocation_mode === 'FIXED')   return Number(s.allocated_capital) || 0;
    if (s.allocation_mode === 'PERCENT') return balance ? (s.allocated_percent / 100) * balance.available_cash : 0;
    return null; // MAX
  }

  const totalReserved = $derived.by(() => {
    if (!cfg) return 0;
    let s = 0;
    for (const sym of ['NIFTY','BANKNIFTY','SENSEX'] as const) {
      const eff = effectiveAlloc(sym);
      if (eff != null) s += eff;
    }
    return s;
  });

  const maxSymbolCount = $derived(cfg
    ? Object.values(cfg.symbols_config).filter(c => c.enabled && c.allocation_mode === 'MAX').length
    : 0);

  const enabledSymbolsCount = $derived(cfg
    ? Object.values(cfg.symbols_config).filter(c => c.enabled).length
    : 0);

  const readyToExecute = $derived(!!cfg
    && cfg.enabled
    && enabledSymbolsCount > 0
    && cfg.filters_config.allow_confidences.length > 0);

  const overAllocated = $derived(balance != null && totalReserved > balance.available_cash);
  const utilisationPct = $derived(balance && balance.available_cash > 0
    ? Math.min(100, (totalReserved / balance.available_cash) * 100) : 0);

  // Warning: 1-lot enabled symbol with scale-out exit style — will fall
  // back to full-at-T1 for that symbol.
  const oneLotScaleoutSymbols = $derived.by(() => {
    if (!cfg) return [] as string[];
    if (cfg.execution_config.exit_style !== 'HALF_T1_HALF_TRAIL_T2') return [];
    return Object.entries(cfg.symbols_config)
      .filter(([, c]) => c.enabled && c.lots < 2)
      .map(([sym]) => sym);
  });

  // ── actions ───────────────────────────────────────────────────────
  async function save() {
    if (!cfg) return;
    saving = true;
    saveMessage = null;
    try {
      const saved = await autoTradeApi.save({
        enabled: cfg.enabled,
        paper_mode: cfg.paper_mode,
        symbols_config: cfg.symbols_config,
        filters_config: cfg.filters_config,
        execution_config: cfg.execution_config,
      });
      cfg = saved;
      saveMessage = 'Saved · ' + new Date(saved.updated_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      setTimeout(() => { saveMessage = null; }, 3000);
    } catch (e) {
      saveMessage = 'Save failed: ' + (e instanceof Error ? e.message : String(e));
    } finally {
      saving = false;
    }
  }

  function toggleConfidence(c: Confidence) {
    if (!cfg) return;
    const arr = cfg.filters_config.allow_confidences;
    cfg.filters_config.allow_confidences = arr.includes(c)
      ? arr.filter(x => x !== c)
      : [...arr, c];
  }
</script>

<svelte:head><title>Auto-trade Config — Lakshya</title></svelte:head>

<div class="max-w-[1200px] mx-auto p-3 sm:p-4 space-y-4">
  <!-- Header + Phase-1 banner -->
  <div class="flex items-baseline justify-between flex-wrap gap-2">
    <div>
      <h1 class="text-lg sm:text-xl font-semibold text-ink">Auto-trade Config</h1>
      <p class="text-xs text-ink-muted mt-0.5">
        Manual-confirm mode. When live: a "Place trade" button appears on each open idea, gated by the config below.
      </p>
    </div>
  </div>

  {#if cfg && !cfg.paper_mode}
    <div class="p-3 rounded border border-accent-bear/60 bg-accent-bear/10 text-accent-bear text-sm flex items-start gap-2">
      <span class="text-xl leading-none">🔴</span>
      <div>
        <div class="font-bold uppercase tracking-wide">LIVE trading enabled</div>
        <div class="text-[11px] mt-0.5">
          Every ⚡ Place trade click will send a real order to Angel One. Uncheck "Paper trading mode" below to switch back to simulation.
        </div>
      </div>
    </div>
  {:else}
    <div class="p-2.5 rounded border border-accent-info/30 bg-accent-info/5 text-accent-info text-xs flex items-start gap-2">
      <span class="text-base leading-none">📝</span>
      <div>
        <div class="font-semibold">Paper trading mode — no real orders will be placed.</div>
        <div class="text-[11px] mt-0.5 text-ink-muted">
          Uncheck the "Paper trading mode" toggle to go live. Every order gets simulated in the DB and shows in the positions table below.
        </div>
      </div>
    </div>
  {/if}

  {#if loadError}
    <div class="p-3 rounded border border-accent-bear/30 bg-accent-bear/5 text-accent-bear text-xs">
      Failed to load config: {loadError}
    </div>
  {:else if !cfg}
    <div class="text-ink-muted text-sm">Loading…</div>
  {:else}
    <!-- ═══ MASTER TOGGLE + STATUS ═══ -->
    <div class="p-3 rounded-lg border border-line bg-bg-800">
      <div class="flex items-center justify-between flex-wrap gap-3">
        <div class="flex items-center gap-3">
          <button
            class="relative inline-flex h-8 w-16 items-center rounded-full transition-colors {cfg.enabled ? 'bg-accent-bull' : 'bg-bg-700'}"
            onclick={() => cfg && (cfg.enabled = !cfg.enabled)}
            title={cfg.enabled ? 'Auto-trade is armed — place-trade buttons will be active' : 'Auto-trade is off — all place-trade buttons disabled'}
          >
            <span class="inline-block h-6 w-6 transform rounded-full bg-white transition-transform {cfg.enabled ? 'translate-x-9' : 'translate-x-1'}"></span>
          </button>
          <div>
            <div class="text-sm font-semibold text-ink">Master auto-trade {cfg.enabled ? 'ON' : 'OFF'}</div>
            <div class="text-[11px] text-ink-muted">
              {cfg.enabled ? 'Place-trade buttons enabled on ideas that match the rules below.' : 'All place-trade buttons are disabled.'}
            </div>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <label class="flex items-center gap-2 text-xs text-ink cursor-pointer" title="Paper mode simulates orders in the DB without touching the broker. Turn OFF to place real orders. Defaults to ON for safety.">
            <input type="checkbox" bind:checked={cfg.paper_mode} class="accent-accent-info" />
            <span>Paper trading mode</span>
            {#if cfg.paper_mode}<span class="text-[9px] px-1.5 py-0.5 rounded bg-accent-info/20 text-accent-info uppercase font-semibold">Safe</span>
            {:else}<span class="text-[9px] px-1.5 py-0.5 rounded bg-accent-bear/20 text-accent-bear uppercase font-semibold">Live orders</span>{/if}
          </label>
        </div>
      </div>

      <!-- Status readout -->
      <div class="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
        <div class="p-2 rounded border border-line/60 bg-bg-900/50">
          <div class="uppercase text-ink-dim tracking-wide">Master</div>
          <div class="mt-0.5 text-sm font-semibold {cfg.enabled ? 'text-accent-bull' : 'text-ink-muted'}">
            {cfg.enabled ? 'ARMED' : 'DISARMED'}
          </div>
        </div>
        <div class="p-2 rounded border border-line/60 bg-bg-900/50">
          <div class="uppercase text-ink-dim tracking-wide">Symbols enabled</div>
          <div class="mt-0.5 text-sm font-semibold {enabledSymbolsCount ? 'text-accent-info' : 'text-ink-muted'}">
            {enabledSymbolsCount} / 3
          </div>
        </div>
        <div class="p-2 rounded border border-line/60 bg-bg-900/50" title="Sum of allocated capital across all symbols (FIXED + PERCENT-equivalents). MAX symbols aren't counted here — they use whatever is free at order time.">
          <div class="uppercase text-ink-dim tracking-wide">Reserved (excl. MAX)</div>
          <div class="mt-0.5 text-sm font-semibold {overAllocated ? 'text-accent-bear' : 'text-ink'}">₹{fmtNum(totalReserved, 0)}</div>
        </div>
        <div class="p-2 rounded border border-line/60 bg-bg-900/50">
          <div class="uppercase text-ink-dim tracking-wide">Ready to execute?</div>
          <div class="mt-0.5 text-sm font-semibold {readyToExecute ? 'text-accent-bull' : 'text-accent-warn'}">
            {readyToExecute ? 'YES' : 'NO — check below'}
          </div>
        </div>
      </div>
    </div>

    <!-- ═══ ANGEL ONE BALANCE ═══ -->
    <div class="p-3 rounded-lg border border-line bg-bg-800">
      <div class="flex items-baseline justify-between mb-2 flex-wrap gap-2">
        <h2 class="text-sm font-semibold text-ink">Angel One account balance</h2>
        <div class="flex items-center gap-2">
          {#if balance?.fetched_at}
            <span class="text-[10px] text-ink-muted">as of {new Date(balance.fetched_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' })} {balance.cached ? '(cached 15s)' : ''}</span>
          {/if}
          <button onclick={refreshBalance} disabled={balanceLoading}
            class="px-2 h-7 rounded text-xs border border-line hover:border-accent-info hover:text-accent-info text-ink-muted disabled:opacity-50">
            {balanceLoading ? '…' : '↻ Refresh'}
          </button>
        </div>
      </div>

      {#if balanceError}
        <div class="p-2 rounded border border-accent-warn/30 bg-accent-warn/5 text-accent-warn text-xs">
          Couldn't fetch balance: {balanceError}
        </div>
      {:else if !balance}
        <div class="text-xs text-ink-muted">Loading balance from Angel…</div>
      {:else}
        <!-- Read-only balance grid -->
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[10px]">
          <div class="p-2 rounded border border-accent-info/30 bg-accent-info/5">
            <div class="uppercase text-accent-info tracking-wide">Available cash</div>
            <div class="mt-0.5 text-base font-bold text-accent-info">₹{fmtNum(balance.available_cash, 0)}</div>
          </div>
          <div class="p-2 rounded border border-line/60 bg-bg-900/50">
            <div class="uppercase text-ink-dim tracking-wide">Net</div>
            <div class="mt-0.5 text-sm text-ink">₹{fmtNum(balance.net, 0)}</div>
          </div>
          <div class="p-2 rounded border border-line/60 bg-bg-900/50">
            <div class="uppercase text-ink-dim tracking-wide">Available margin</div>
            <div class="mt-0.5 text-sm text-ink">₹{fmtNum(balance.available_margin, 0)}</div>
          </div>
          <div class="p-2 rounded border border-line/60 bg-bg-900/50" title="Today's booked P&L across all closed trades (per Angel RMS).">
            <div class="uppercase text-ink-dim tracking-wide">Realized P&L today</div>
            <div class="mt-0.5 text-sm {balance.m2m_realized >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">₹{fmtNum(balance.m2m_realized, 0)}</div>
          </div>
          <div class="p-2 rounded border border-line/60 bg-bg-900/50" title="Mark-to-market on open positions.">
            <div class="uppercase text-ink-dim tracking-wide">Unrealized P&L</div>
            <div class="mt-0.5 text-sm {balance.m2m_unrealized >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">₹{fmtNum(balance.m2m_unrealized, 0)}</div>
          </div>
        </div>

        <!-- Utilisation bar: how much of available cash is reserved by config allocations -->
        <div class="mt-3">
          <div class="flex items-baseline justify-between mb-1 text-[10px]">
            <span class="uppercase text-ink-dim tracking-wide">Reserved / Available</span>
            <span class="font-mono {overAllocated ? 'text-accent-bear font-semibold' : 'text-ink-muted'}">
              ₹{fmtNum(totalReserved, 0)} / ₹{fmtNum(balance.available_cash, 0)}
              ({fmtNum(utilisationPct, 0)}%)
              {#if maxSymbolCount > 0}<span class="text-ink-dim ml-1">+ {maxSymbolCount} MAX</span>{/if}
            </span>
          </div>
          <div class="h-2 rounded-full bg-bg-900 overflow-hidden">
            <div class="h-full transition-all {overAllocated ? 'bg-accent-bear' : utilisationPct > 80 ? 'bg-accent-warn' : 'bg-accent-info'}"
                 style="width: {utilisationPct}%"></div>
          </div>
          {#if overAllocated}
            <div class="mt-1.5 text-[11px] text-accent-bear">
              ⚠ Reserved allocation (₹{fmtNum(totalReserved, 0)}) exceeds Angel available cash (₹{fmtNum(balance.available_cash, 0)}).
              Reduce a fixed cap or lower a percentage.
            </div>
          {/if}
          {#if maxSymbolCount > 1}
            <div class="mt-1.5 text-[11px] text-accent-warn">
              ⚠ {maxSymbolCount} symbols set to MAX allocation. First order to fire takes everything free — later ones will be starved. Consider capping some.
            </div>
          {/if}
        </div>
      {/if}
    </div>

    <!-- ═══ PER-SYMBOL ═══ -->
    <div class="p-3 rounded-lg border border-line bg-bg-800">
      <div class="flex items-baseline justify-between mb-3">
        <h2 class="text-sm font-semibold text-ink">Per-symbol allocation</h2>
        <span class="text-[10px] text-ink-muted">Fixed ₹ / % of balance / MAX-available at order time</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        {#each ['NIFTY', 'BANKNIFTY', 'SENSEX'] as sym}
          {@const s = cfg.symbols_config[sym as 'NIFTY' | 'BANKNIFTY' | 'SENSEX']}
          {@const lotSize = sym === 'NIFTY' ? 65 : sym === 'BANKNIFTY' ? 30 : 20}
          {@const eff = effectiveAlloc(sym as 'NIFTY'|'BANKNIFTY'|'SENSEX')}
          {@const qty = s.lots * lotSize}
          {@const maxPremium = eff != null && qty > 0 ? eff / qty : null}
          <div class="p-2.5 rounded border {s.enabled ? 'border-accent-bull/40 bg-accent-bull/[0.03]' : 'border-line bg-bg-900/40'}">
            <div class="flex items-center justify-between mb-2">
              <span class="text-sm font-semibold text-ink">{sym}</span>
              <label class="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                <input type="checkbox" bind:checked={s.enabled} class="accent-accent-bull" />
                <span class="{s.enabled ? 'text-accent-bull' : 'text-ink-muted'}">{s.enabled ? 'On' : 'Off'}</span>
              </label>
            </div>

            <label class="block mb-1.5">
              <span class="text-[10px] uppercase text-ink-dim">Lots (×{lotSize})</span>
              <input type="number" min="1" step="1" bind:value={s.lots} disabled={!s.enabled}
                class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink disabled:opacity-40 focus:border-accent-bull outline-none" />
              <span class="text-[9px] text-ink-dim mt-0.5 block">= {qty} contracts per trade</span>
            </label>

            <!-- Mode toggle -->
            <div class="mb-1.5">
              <span class="text-[10px] uppercase text-ink-dim block mb-1">Allocation mode</span>
              <div class="grid grid-cols-3 gap-1">
                {#each (['FIXED', 'PERCENT', 'MAX'] as AllocMode[]) as m}
                  <button
                    onclick={() => (s.allocation_mode = m)}
                    disabled={!s.enabled}
                    class="text-[10px] py-1 rounded border transition-colors {s.allocation_mode === m
                      ? m === 'MAX' ? 'border-accent-warn bg-accent-warn/20 text-accent-warn font-semibold'
                      : 'border-accent-info bg-accent-info/20 text-accent-info font-semibold'
                      : 'border-line bg-bg-900 text-ink-muted hover:text-ink'} disabled:opacity-40"
                    title={m === 'FIXED' ? 'Hard ₹ cap' : m === 'PERCENT' ? '% of Angel available cash — recomputed at order time' : 'Use whatever cash is free at order time (no cap)'}
                  >{m === 'FIXED' ? 'Fixed ₹' : m === 'PERCENT' ? '%' : 'MAX'}</button>
                {/each}
              </div>
            </div>

            <!-- Mode-specific input -->
            {#if s.allocation_mode === 'FIXED'}
              <label class="block">
                <span class="text-[10px] uppercase text-ink-dim">Fixed capital ₹</span>
                <input type="number" min="0" step="1000" bind:value={s.allocated_capital} disabled={!s.enabled}
                  class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink disabled:opacity-40 focus:border-accent-bull outline-none" />
                {#if maxPremium != null}
                  <span class="text-[9px] text-ink-dim mt-0.5 block">Max premium/trade: ₹{fmtNum(maxPremium, 0)}</span>
                {/if}
              </label>
            {:else if s.allocation_mode === 'PERCENT'}
              <label class="block">
                <span class="text-[10px] uppercase text-ink-dim">% of available cash</span>
                <div class="flex gap-1 mt-0.5">
                  <input type="number" min="0" max="100" step="1" bind:value={s.allocated_percent} disabled={!s.enabled}
                    class="flex-1 h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink disabled:opacity-40 focus:border-accent-info outline-none" />
                  <span class="text-xs text-ink-muted self-center">%</span>
                </div>
                {#if balance}
                  <span class="text-[9px] text-ink-dim mt-0.5 block">
                    ≈ ₹{fmtNum((s.allocated_percent/100) * balance.available_cash, 0)}
                    {#if maxPremium != null} · Max premium/trade: ₹{fmtNum(maxPremium, 0)}{/if}
                  </span>
                {:else}
                  <span class="text-[9px] text-ink-dim mt-0.5 block">Live ₹ shown once balance loads</span>
                {/if}
              </label>
            {:else}
              <div class="p-2 rounded border border-accent-warn/30 bg-accent-warn/5">
                <div class="text-[11px] text-accent-warn font-semibold">MAX mode</div>
                <div class="text-[9px] text-ink-muted mt-0.5">
                  No pre-reserved cap. This symbol uses whatever cash is free when its order fires.
                </div>
              </div>
            {/if}
          </div>
        {/each}
      </div>

      {#if oneLotScaleoutSymbols.length > 0}
        <div class="mt-2 p-2 rounded border border-accent-warn/30 bg-accent-warn/5 text-[11px] text-accent-warn">
          ⚠ {oneLotScaleoutSymbols.join(', ')} has only 1 lot but exit style is "50% at T1, 50% trail to T2".
          1 lot can't be split — these trades will fall back to <b>full exit at T1</b>.
          Set lots ≥ 2 on those symbols to enable scale-out.
        </div>
      {/if}
    </div>

    <!-- ═══ FILTERS + SAFETY ═══ -->
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
      <div class="p-3 rounded-lg border border-line bg-bg-800">
        <h2 class="text-sm font-semibold text-ink mb-2">Signal filter</h2>
        <div class="space-y-2">
          <div>
            <span class="text-[10px] uppercase text-ink-dim block mb-1">Confidence tiers to auto-trade</span>
            <div class="flex flex-wrap gap-1.5">
              {#each (['High', 'Medium', 'Low'] as Confidence[]) as c}
                {@const active = cfg.filters_config.allow_confidences.includes(c)}
                <button onclick={() => toggleConfidence(c)}
                  class="text-xs px-2.5 py-1 rounded border transition-colors {active
                    ? c === 'High' ? 'border-accent-info bg-accent-info/20 text-accent-info font-semibold'
                    : c === 'Medium' ? 'border-accent-warn bg-accent-warn/20 text-accent-warn font-semibold'
                    : 'border-accent-bull bg-accent-bull/20 text-accent-bull font-semibold'
                    : 'border-line bg-bg-900 text-ink-muted hover:text-ink'}">
                  {active ? '✓ ' : ''}{c}
                </button>
              {/each}
            </div>
            <div class="text-[10px] text-ink-muted mt-1.5">
              Backtests showed <b class="text-accent-warn">Medium</b> was the losing cohort — default excludes it. Toggle to override.
            </div>
          </div>
        </div>
      </div>

      <div class="p-3 rounded-lg border border-line bg-bg-800">
        <h2 class="text-sm font-semibold text-ink mb-2">Safety limits (circuit breakers)</h2>
        <div class="grid grid-cols-2 gap-2">
          <label class="block">
            <span class="text-[10px] uppercase text-ink-dim">Realized daily loss cap ₹</span>
            <input type="number" min="0" step="500" bind:value={cfg.filters_config.daily_loss_limit_rupees}
              class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-bear outline-none" />
            <span class="text-[9px] text-ink-dim mt-0.5 block" title="Only booked (realized) losses count. Existing open trades run to their SL/T1/T2 — this cap just blocks new entries.">
              New trades blocked when today's <b>booked</b> loss ≥ this. Open trades keep running.
            </span>
          </label>
          <label class="block">
            <span class="text-[10px] uppercase text-ink-dim">Max concurrent positions</span>
            <input type="number" min="1" max="20" step="1" bind:value={cfg.filters_config.max_concurrent_positions}
              class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-warn outline-none" />
            <span class="text-[9px] text-ink-dim mt-0.5 block">New entries blocked past this many open.</span>
          </label>
        </div>
      </div>
    </div>

    <!-- ═══ EXECUTION ═══ -->
    <div class="p-3 rounded-lg border border-line bg-bg-800">
      <h2 class="text-sm font-semibold text-ink mb-2">Execution rules</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">Entry order type</span>
          <select bind:value={cfg.execution_config.entry_order_type}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none">
            <option value="LIMIT">LIMIT (safer)</option>
            <option value="MARKET">MARKET (fastest)</option>
          </select>
        </label>
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">Entry limit slippage %</span>
          <input type="number" min="0" max="25" step="0.5" bind:value={cfg.execution_config.entry_limit_slippage_pct}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
          <span class="text-[9px] text-ink-dim mt-0.5 block">Buy up to entry+X% only.</span>
        </label>
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">SL order type</span>
          <input type="text" value="SL-LIMIT (locked)" readonly
            class="mt-0.5 w-full h-8 px-2 rounded border border-accent-bull/40 bg-bg-900 text-sm text-accent-bull font-medium cursor-not-allowed"
            title="SL-Limit is locked per your rule — SL-Market gets hunted on illiquid strikes then price reverses. SL-Limit + slippage band avoids the sweep." />
        </label>
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">SL limit slippage %</span>
          <input type="number" min="0" max="25" step="0.5" bind:value={cfg.execution_config.sl_limit_slippage_pct}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-bear outline-none" />
          <span class="text-[9px] text-ink-dim mt-0.5 block">Limit price sits X% below SL trigger.</span>
        </label>
        <label class="block sm:col-span-2">
          <span class="text-[10px] uppercase text-ink-dim">Exit style</span>
          <select bind:value={cfg.execution_config.exit_style}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none">
            <option value="HALF_T1_HALF_TRAIL_T2">50% at T1, 50% trail to T2 (recommended)</option>
            <option value="FULL_AT_T1">100% at T1 (simplest)</option>
            <option value="FULL_TRAIL">100% trail from entry (no fixed target)</option>
          </select>
        </label>
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">Trail EMA period</span>
          <input type="number" min="2" max="200" step="1" bind:value={cfg.execution_config.trail_ema_period}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
        </label>
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">Trail timeframe</span>
          <select bind:value={cfg.execution_config.trail_ema_timeframe}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none">
            <option value="1m">1 min</option>
            <option value="3m">3 min</option>
            <option value="5m">5 min (default)</option>
            <option value="15m">15 min</option>
          </select>
        </label>
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">EOD square-off (IST)</span>
          <input type="text" pattern="[0-2][0-9]:[0-5][0-9]" bind:value={cfg.execution_config.eod_square_off_ist}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink font-mono focus:border-accent-warn outline-none" />
          <span class="text-[9px] text-ink-dim mt-0.5 block">HH:MM — all positions closed at this time.</span>
        </label>
        <label class="block">
          <span class="text-[10px] uppercase text-ink-dim">Premium headroom %</span>
          <input type="number" min="0" max="50" step="1" bind:value={cfg.execution_config.premium_headroom_pct}
            class="mt-0.5 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none"
            title="A trade is only accepted if entry×qty ≤ allocated × (1 - headroom%). Prevents 'just barely fits' trades that then blow the budget on slippage." />
          <span class="text-[9px] text-ink-dim mt-0.5 block">Reject trade if premium > alloc × (1-X%).</span>
        </label>
      </div>
    </div>

    <!-- ═══ KILL SWITCH ═══ -->
    <div class="p-3 rounded-lg border border-accent-bear/40 bg-accent-bear/[0.04]">
      <div class="flex items-center justify-between flex-wrap gap-2">
        <div class="flex-1 min-w-0">
          <div class="text-sm font-semibold text-accent-bear">🛑 Kill switch</div>
          <div class="text-[11px] text-ink-muted mt-0.5">
            Emergency stop: disarms auto-trade AND force-closes every open position at LTP. Requires typing YES to confirm.
          </div>
          {#if killResult}
            <div class="text-[11px] mt-1 {killResult.startsWith('Kill failed') ? 'text-accent-bear' : 'text-accent-warn'}">{killResult}</div>
          {/if}
        </div>
        <button onclick={killSwitch} disabled={killing || orders.length === 0}
          title={orders.length === 0 ? 'No open positions to close' : 'Emergency close all positions'}
          class="px-4 h-9 rounded font-bold text-xs uppercase tracking-wider {orders.length === 0
            ? 'bg-bg-700 text-ink-dim cursor-not-allowed'
            : 'bg-accent-bear text-white hover:bg-accent-bear/80'} disabled:opacity-50">
          {killing ? 'Killing…' : '🛑 KILL ALL'}
        </button>
      </div>
    </div>

    <!-- ═══ LIVE ORDERS ═══ -->
    <div class="p-3 rounded-lg border border-line bg-bg-800">
      <div class="flex items-baseline justify-between mb-2 flex-wrap gap-2">
        <h2 class="text-sm font-semibold text-ink">Open positions ({orders.length})</h2>
        <div class="flex items-center gap-2">
          <span class="text-[10px] text-ink-muted">Placed via the "⚡ Place trade" button on ideas · Phase 2C manages exits.</span>
          <button onclick={loadOrders} disabled={ordersLoading}
            class="px-2 h-7 rounded text-xs border border-line hover:border-accent-info hover:text-accent-info text-ink-muted disabled:opacity-50">
            {ordersLoading ? '…' : '↻'}
          </button>
        </div>
      </div>
      {#if orders.length === 0}
        <p class="text-xs text-ink-muted italic">No open orders. Go to any open idea on the dashboard or History tab and hit "⚡ Place trade".</p>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-[11px]">
            <thead>
              <tr class="text-[9px] uppercase text-ink-muted tracking-wide border-b border-line">
                <th class="text-left py-1.5 pr-2">#</th>
                <th class="text-left py-1.5 px-2">Symbol</th>
                <th class="text-left py-1.5 px-2">Mode</th>
                <th class="text-right py-1.5 px-2">Qty</th>
                <th class="text-right py-1.5 px-2">Entry ₹</th>
                <th class="text-right py-1.5 px-2">Stop</th>
                <th class="text-right py-1.5 px-2">T1 / T2</th>
                <th class="text-right py-1.5 px-2">Capital used</th>
                <th class="text-left py-1.5 px-2">Status</th>
                <th class="text-left py-1.5 px-2">Placed</th>
                <th class="text-right py-1.5 pl-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {#each orders as o}
                <tr class="border-b border-line/40 last:border-0">
                  <td class="py-1.5 pr-2 text-ink-muted">{o.id}</td>
                  <td class="py-1.5 px-2 font-medium text-ink">{o.underlying} <span class="text-[9px] {o.trade_type === 'CE_buy' ? 'text-accent-bull' : 'text-accent-bear'}">{o.trade_type === 'CE_buy' ? 'CE' : 'PE'}</span></td>
                  <td class="py-1.5 px-2">
                    <span class="text-[9px] uppercase px-1.5 py-0.5 rounded {o.paper_mode ? 'bg-accent-info/20 text-accent-info' : 'bg-accent-bear/20 text-accent-bear'} font-semibold">
                      {o.paper_mode ? 'Paper' : 'Live'}
                    </span>
                  </td>
                  <td class="py-1.5 px-2 text-right font-mono text-ink">{o.lots}×{o.lot_size}={o.qty}</td>
                  <td class="py-1.5 px-2 text-right font-mono text-ink">₹{fmtNum(Number(o.entry_price), 2)}</td>
                  <td class="py-1.5 px-2 text-right font-mono text-accent-bear/80">{o.stop_price != null ? '₹' + fmtNum(Number(o.stop_price), 2) : '—'}</td>
                  <td class="py-1.5 px-2 text-right font-mono text-accent-bull/80">
                    {o.target_1 != null ? '₹' + fmtNum(Number(o.target_1), 2) : '—'} / {o.target_2 != null ? '₹' + fmtNum(Number(o.target_2), 2) : '—'}
                  </td>
                  <td class="py-1.5 px-2 text-right font-mono text-ink">₹{fmtNum(Number(o.capital_used), 0)}</td>
                  <td class="py-1.5 px-2">
                    <span class="text-[9px] uppercase px-1.5 py-0.5 rounded {o.status === 'partial' ? 'bg-accent-warn/20 text-accent-warn' : 'bg-accent-info/15 text-accent-info'} font-semibold">
                      {o.status}
                    </span>
                    {#if o.status === 'partial' && o.t1_exit_price != null}
                      <div class="text-[9px] text-accent-bull mt-0.5">
                        ✓ Half booked @ ₹{fmtNum(Number(o.t1_exit_price), 2)}
                        {#if o.t1_realized_pnl != null}(+₹{fmtNum(Number(o.t1_realized_pnl), 0)}){/if}
                      </div>
                    {/if}
                    {#if o.peak_ltp != null}
                      <div class="text-[9px] text-ink-dim mt-0.5">peak ₹{fmtNum(Number(o.peak_ltp), 2)}</div>
                    {/if}
                  </td>
                  <td class="py-1.5 px-2 text-ink-muted text-[10px]">{new Date(o.created_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</td>
                  <td class="py-1.5 pl-2 text-right">
                    <div class="inline-flex gap-1">
                      {#if !o.paper_mode && (o.status === 'pending' || o.status === 'placed')}
                        <button onclick={() => refreshStatus(o.id)}
                          class="px-2 h-7 rounded text-xs border border-line hover:border-accent-info hover:text-accent-info text-ink-muted"
                          title="Poll Angel for latest fill status">↻</button>
                      {/if}
                      <button onclick={() => closeOrder(o.id)}
                        class="px-2 h-7 rounded text-xs border border-line hover:border-accent-bear hover:text-accent-bear text-ink-muted">
                        Close
                      </button>
                    </div>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>

    <!-- ═══ SAVE ═══ -->
    <div class="flex items-center justify-between p-3 rounded-lg border border-line bg-bg-800 sticky bottom-2 z-10 backdrop-blur">
      <div class="text-[11px] text-ink-muted">
        Last saved: <span class="font-mono">{cfg.updated_at ? new Date(cfg.updated_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}</span>
      </div>
      <div class="flex items-center gap-3">
        {#if saveMessage}
          <span class="text-xs {saveMessage.startsWith('Save failed') ? 'text-accent-bear' : 'text-accent-bull'}">{saveMessage}</span>
        {/if}
        <button onclick={save} disabled={saving}
          class="px-4 h-9 rounded bg-accent-info text-white text-sm font-semibold hover:bg-accent-info/80 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save config'}
        </button>
      </div>
    </div>
  {/if}
</div>
