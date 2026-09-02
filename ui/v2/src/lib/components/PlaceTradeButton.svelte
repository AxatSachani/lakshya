<script lang="ts">
  // "Place trade" button — shows on each open idea (grid + list views).
  // Client-side gate check gives instant enable/disable + reason tooltip.
  // Click → confirm modal → POST /orders → refreshAutoTrade().
  //
  // Phase 2A: paper-mode orders write to DB immediately with status=filled.
  // Phase 2B will just flip the paper_mode config toggle to send real orders.

  import { onMount } from 'svelte';
  import { fmtNum } from '$lib/format';
  import { autoTradeApi, type AutoTradeOrder } from '$lib/api/autoTrade';
  import {
    autoTradeConfig, angelBalance, openOrders,
    ensureAutoTradeLoaded, refreshAutoTrade,
  } from '$lib/stores/autoTradeStore';
  import { evaluateGate } from '$lib/api/autoTradeGate';
  import type { Idea } from '$lib/api/types';

  let { idea, size = 'sm' }: { idea: Idea; size?: 'sm' | 'md' } = $props();

  let confirming = $state(false);
  let placing = $state(false);
  let error = $state<string | null>(null);

  onMount(() => { ensureAutoTradeLoaded(); });

  // Reactive gate — re-evaluates whenever config/balance/idea changes.
  const gate = $derived(evaluateGate(idea, $autoTradeConfig, $angelBalance));

  // Hide button entirely when the SYMBOL is disabled or MASTER is off.
  // Rationale (user request 2026-08-12): a disabled state cluttering every
  // idea tile isn't useful when the user has explicitly turned that symbol
  // off — they don't want to be prompted to enable it, they want it gone.
  // Other gate rejections (insufficient capital, confidence filter) still
  // show the disabled button with tooltip so the user can fix the config.
  const hideEntirely = $derived.by(() => {
    const cfg = $autoTradeConfig;
    if (!cfg) return true;                                  // config not loaded → hide
    if (!cfg.enabled) return true;                          // master off → hide
    const underlying = String(idea.symbol || '').replace(/^(NSE|BSE):/, '');
    const symCfg = cfg.symbols_config[underlying as 'NIFTY' | 'BANKNIFTY' | 'SENSEX'];
    if (!symCfg?.enabled) return true;                      // symbol off → hide
    return false;
  });

  // Already an open order for this idea? Hide the button in that case; show a badge instead.
  const existingOrder = $derived<AutoTradeOrder | null>(
    $openOrders.find(o => o.idea_id === idea.id) ?? null,
  );

  // Live-mode confirm buttons use TAKE RISK (red, left) + IGNORE (green,
  // right) instead of the neutral Cancel/Confirm — makes the risk explicit
  // when real money is at stake. Paper mode keeps the neutral buttons.
  const isLive = $derived(!!$autoTradeConfig && !$autoTradeConfig.paper_mode);

  async function place() {
    placing = true;
    error = null;
    try {
      await autoTradeApi.placeOrder(idea.id);
      confirming = false;
      await refreshAutoTrade();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      placing = false;
    }
  }

  const sizeCls = $derived(size === 'md' ? 'h-8 px-3 text-xs' : 'h-6 px-2 text-[10px]');
</script>

{#if hideEntirely}
  <!-- Symbol/master disabled — render nothing (user preference). -->
{:else if existingOrder}
  <span class="inline-flex items-center gap-1 {sizeCls} rounded bg-accent-info/15 text-accent-info font-semibold uppercase tracking-wide"
        title={`Order #${existingOrder.id} — ${existingOrder.status} (${existingOrder.paper_mode ? 'paper' : 'live'})`}>
    ✓ Placed #{existingOrder.id}
  </span>
{:else}
  <button
    onclick={(e) => { e.stopPropagation(); confirming = true; }}
    disabled={!gate.can_place || placing}
    title={gate.can_place
      ? `Place trade · ${gate.computed.qty} × ₹${gate.computed.entry_price?.toFixed(2)} = ₹${fmtNum(gate.computed.capital_needed ?? 0, 0)}${$autoTradeConfig?.paper_mode ? ' (paper mode)' : ''}`
      : gate.reason || 'Auto-trade not ready'}
    class="inline-flex items-center gap-1 {sizeCls} rounded border font-semibold uppercase tracking-wide transition-colors
      {gate.can_place
        ? ($autoTradeConfig?.paper_mode
          ? 'border-accent-info/50 bg-accent-info/10 text-accent-info hover:bg-accent-info/20'
          : 'border-accent-bull/50 bg-accent-bull/10 text-accent-bull hover:bg-accent-bull/20')
        : 'border-line bg-bg-900/60 text-ink-dim cursor-not-allowed'}"
  >
    {#if placing}…{:else}⚡ Place trade{/if}
    {#if $autoTradeConfig?.paper_mode && gate.can_place}<span class="text-[8px] opacity-70">PAPER</span>{/if}
  </button>
{/if}

<!-- Confirm modal -->
{#if confirming}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onclick={(e) => { if (e.target === e.currentTarget) confirming = false; }}>
    <div class="max-w-md w-[90%] rounded-lg border border-line bg-bg-800 shadow-2xl p-4 space-y-3">
      <div class="flex items-baseline justify-between">
        <h3 class="text-sm font-semibold text-ink">Confirm place trade</h3>
        <span class="text-[9px] uppercase font-semibold px-1.5 py-0.5 rounded {$autoTradeConfig?.paper_mode ? 'bg-accent-info/20 text-accent-info' : 'bg-accent-bear/20 text-accent-bear'}">
          {$autoTradeConfig?.paper_mode ? 'PAPER' : 'LIVE'}
        </span>
      </div>

      <div class="text-[11px] space-y-1.5">
        <div class="grid grid-cols-2 gap-2 p-2 rounded bg-bg-900/60 border border-line/60">
          <div><span class="text-ink-dim uppercase text-[9px]">Symbol</span><br><b class="text-ink">{gate.computed.underlying} {idea.trade_type === 'CE_buy' ? 'CE' : 'PE'} {idea.strike ?? ''}</b></div>
          <div><span class="text-ink-dim uppercase text-[9px]">Confidence</span><br><b class="text-ink">{idea.confidence || '—'}</b></div>
          <div><span class="text-ink-dim uppercase text-[9px]">Lots × size</span><br><b class="text-ink">{gate.computed.lots} × {gate.computed.lot_size} = {gate.computed.qty}</b></div>
          <div><span class="text-ink-dim uppercase text-[9px]">Entry premium</span><br><b class="text-ink">₹{gate.computed.entry_price?.toFixed(2)}</b></div>
          <div><span class="text-ink-dim uppercase text-[9px]">Capital needed</span><br><b class="text-accent-warn">₹{fmtNum(gate.computed.capital_needed ?? 0, 0)}</b></div>
          <div><span class="text-ink-dim uppercase text-[9px]">Alloc ({gate.computed.allocation_mode})</span><br><b class="text-ink">{gate.computed.allocated_cap == null ? 'MAX' : '₹' + fmtNum(gate.computed.allocated_cap, 0)}</b></div>
          <div><span class="text-ink-dim uppercase text-[9px]">Stop / T1 / T2</span><br><b class="text-ink text-[10px]">₹{gate.computed.stop_price?.toFixed(2) ?? '—'} / ₹{gate.computed.target_1?.toFixed(2) ?? '—'} / ₹{gate.computed.target_2?.toFixed(2) ?? '—'}</b></div>
          <div><span class="text-ink-dim uppercase text-[9px]">Angel available</span><br><b class="text-ink">₹{fmtNum($angelBalance?.available_cash ?? 0, 0)}</b></div>
        </div>
        {#if $autoTradeConfig?.paper_mode}
          <div class="text-[10px] text-accent-info">Paper mode — order will be written to DB with a simulated fill at ₹{gate.computed.entry_price?.toFixed(2)}. No broker call.</div>
        {:else}
          <div class="text-[10px] text-accent-bear font-semibold">⚠ LIVE mode — this will place a real order at Angel One.</div>
        {/if}
        {#if error}
          <div class="text-[11px] p-2 rounded bg-accent-bear/10 border border-accent-bear/30 text-accent-bear">{error}</div>
        {/if}
      </div>

      {#if isLive}
        <!-- LIVE mode: red TAKE RISK on left (do the trade), green IGNORE on right (walk away). -->
        <div class="flex gap-2">
          <button onclick={place} disabled={placing}
            class="flex-1 h-10 rounded font-bold uppercase tracking-wider text-sm bg-accent-bear text-white hover:bg-accent-bear/80 disabled:opacity-50">
            {placing ? 'Placing…' : '⚠ Take risk'}
          </button>
          <button onclick={() => (confirming = false)} disabled={placing}
            class="flex-1 h-10 rounded font-bold uppercase tracking-wider text-sm bg-accent-bull text-white hover:bg-accent-bull/80 disabled:opacity-50">
            Ignore
          </button>
        </div>
      {:else}
        <!-- Paper mode: neutral Cancel/Confirm — no real money at stake. -->
        <div class="flex gap-2 justify-end">
          <button onclick={() => (confirming = false)} disabled={placing}
            class="px-3 h-8 rounded border border-line text-xs text-ink-muted hover:text-ink hover:border-ink-muted">Cancel</button>
          <button onclick={place} disabled={placing}
            class="px-4 h-8 rounded text-xs font-semibold bg-accent-info text-white hover:bg-accent-info/80 disabled:opacity-50">
            {placing ? 'Placing…' : 'Place paper trade'}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}
