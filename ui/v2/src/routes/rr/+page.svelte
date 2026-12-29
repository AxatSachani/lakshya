<script lang="ts">
  import { onMount } from 'svelte';
  import { fmtNum, fmtPct } from '$lib/format';
  import {
    rrApi,
    type RrCalculation, type RrCalculationInput, type RrTarget, type RrPresets, type TradeType,
  } from '$lib/api/rr';
  import { compute, lotsForRiskBudget, type RrResult } from '$lib/rr/calc';

  // ── form state ────────────────────────────────────────────────────
  const DEFAULT_LOT_SIZES: Record<string, number> = { NIFTY: 65, BANKNIFTY: 30, SENSEX: 20 };

  let name = $state<string>('');
  let symbol = $state<string>('NIFTY');
  let trade_type = $state<TradeType>('CE_buy');
  let lot_size = $state<number>(65);
  let lots = $state<number>(1);
  let entry_price = $state<number>(100);
  let stop_price = $state<number>(80);
  let targets = $state<RrTarget[]>([
    { price: 120, allocation_pct: 50, label: 'T1' },
    { price: 150, allocation_pct: 50, label: 'T2' },
  ]);
  let account_size = $state<number | null>(null);
  let brokerage_per_lot = $state<number | null>(20);
  let include_costs = $state<boolean>(false);
  let notes = $state<string>('');
  let showAdvanced = $state<boolean>(false);
  let riskBudget = $state<number>(5000);

  let presets = $state<RrPresets | null>(null);
  let saved = $state<RrCalculation[]>([]);
  let editingId = $state<number | null>(null);
  let saving = $state<boolean>(false);
  let loadError = $state<string | null>(null);

  // ── derived input + live compute ──────────────────────────────────
  const input = $derived<RrCalculationInput>({
    name: name.trim() || null,
    symbol: symbol.trim().toUpperCase(),
    trade_type,
    lot_size,
    lots,
    entry_price,
    stop_price,
    targets: targets.map(t => ({
      price: Number(t.price) || 0,
      allocation_pct: t.allocation_pct == null || String(t.allocation_pct) === ''
        ? null : Number(t.allocation_pct),
      label: t.label || null,
    })),
    account_size,
    brokerage_per_lot,
    include_costs,
    notes: notes.trim() || null,
  });

  const computed = $derived.by<{ result: RrResult; error: string | null }>(() => {
    try {
      return { result: compute(input), error: null };
    } catch (e) {
      // e.g. stop on the profit side of entry: show why, keep the page usable
      // with a zero-risk placeholder instead of crashing the derived graph.
      return {
        result: compute({ ...input, stop_price: input.entry_price }),
        error: e instanceof Error ? e.message : String(e),
      };
    }
  });
  const result = $derived<RrResult>(computed.result);

  // ── lifecycle ─────────────────────────────────────────────────────
  onMount(async () => {
    try {
      [presets, { rows: saved }] = await Promise.all([
        rrApi.presets(),
        rrApi.list(),
      ]);
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
    }
  });

  // Auto-fill lot size when a preset symbol is picked.
  $effect(() => {
    const s = symbol.trim().toUpperCase();
    const preset = presets?.lot_sizes[s] ?? DEFAULT_LOT_SIZES[s];
    if (preset && preset !== lot_size) lot_size = preset;
  });

  // ── actions ───────────────────────────────────────────────────────
  function addTarget() {
    const last = targets[targets.length - 1];
    const step = last ? Math.max(5, last.price - entry_price) : 20;
    targets = [...targets, {
      price: (last?.price ?? entry_price) + step,
      allocation_pct: null,
      label: `T${targets.length + 1}`,
    }];
  }
  function removeTarget(i: number) {
    targets = targets.filter((_, idx) => idx !== i);
  }
  function resetForm() {
    name = '';
    symbol = 'NIFTY';
    trade_type = 'CE_buy';
    lot_size = 65;
    lots = 1;
    entry_price = 100;
    stop_price = 80;
    targets = [
      { price: 120, allocation_pct: 50, label: 'T1' },
      { price: 150, allocation_pct: 50, label: 'T2' },
    ];
    account_size = null;
    brokerage_per_lot = 20;
    include_costs = false;
    notes = '';
    editingId = null;
  }
  function loadInto(row: RrCalculation) {
    editingId = row.id;
    name = row.name ?? '';
    symbol = row.symbol;
    trade_type = row.trade_type;
    lot_size = row.lot_size;
    lots = row.lots;
    entry_price = Number(row.entry_price);
    stop_price = Number(row.stop_price);
    targets = row.targets.map(t => ({
      price: Number(t.price),
      allocation_pct: t.allocation_pct == null ? null : Number(t.allocation_pct),
      label: t.label,
    }));
    account_size = row.account_size == null ? null : Number(row.account_size);
    brokerage_per_lot = row.brokerage_per_lot == null ? 20 : Number(row.brokerage_per_lot);
    include_costs = row.include_costs;
    notes = row.notes ?? '';
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  async function save() {
    saving = true;
    try {
      const row = editingId
        ? await rrApi.update(editingId, input)
        : await rrApi.create(input);
      saved = editingId
        ? saved.map(r => r.id === row.id ? row : r)
        : [row, ...saved];
      editingId = row.id;
    } catch (e) {
      alert('Save failed: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      saving = false;
    }
  }
  async function dismiss(id: number) {
    if (!confirm('Delete this saved calculation? This cannot be undone.')) return;
    try {
      await rrApi.remove(id);
      saved = saved.filter(r => r.id !== id);
      if (editingId === id) editingId = null;
    } catch (e) {
      alert('Delete failed: ' + (e instanceof Error ? e.message : String(e)));
    }
  }
  function applyReverseSize() {
    const n = lotsForRiskBudget(entry_price, stop_price, lot_size, riskBudget, trade_type);
    if (n > 0) lots = n;
  }

  // ── styling helpers ───────────────────────────────────────────────
  function ppTone(n: number): string {
    if (n > 0) return 'text-accent-bull';
    if (n < 0) return 'text-accent-bear';
    return 'text-ink-muted';
  }
  function rrTone(rr: number): string {
    if (rr >= 3) return 'text-accent-bull';
    if (rr >= 1.5) return 'text-accent-info';
    if (rr >= 1) return 'text-accent-warn';
    return 'text-accent-bear';
  }
  function accountRiskTone(pct: number | null): string {
    if (pct == null) return 'text-ink-muted';
    if (pct <= 1) return 'text-accent-bull';
    if (pct <= 2) return 'text-accent-info';
    if (pct <= 5) return 'text-accent-warn';
    return 'text-accent-bear';
  }

  // Payoff ladder: normalizes all key prices to a 0..100 x-position within
  // [min, max] of the plot so entry/SL/targets render on the same axis.
  const ladder = $derived.by(() => {
    const prices: { key: string; price: number; label: string; tone: string }[] = [
      { key: 'sl', price: stop_price, label: 'SL', tone: 'bear' },
      { key: 'be', price: result.break_even_price, label: 'BE', tone: 'muted' },
      { key: 'entry', price: entry_price, label: 'Entry', tone: 'info' },
      ...targets.map((t, i) => ({
        key: `t${i}`, price: Number(t.price),
        label: t.label || `T${i + 1}`, tone: 'bull',
      })),
    ].filter(p => Number.isFinite(p.price));
    if (prices.length < 2) return { markers: [], min: 0, max: 1 };
    const values = prices.map(p => p.price);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = Math.max(1e-6, max - min);
    return {
      markers: prices.map(p => ({ ...p, x: ((p.price - min) / span) * 100 })),
      min, max,
    };
  });
</script>

<svelte:head><title>R:R Calculator — Lakshya</title></svelte:head>

<div class="max-w-[1400px] mx-auto p-3 sm:p-4 space-y-4">
  <!-- Header -->
  <div class="flex items-baseline justify-between flex-wrap gap-2">
    <div>
      <h1 class="text-lg sm:text-xl font-semibold text-ink">Risk / Reward Calculator</h1>
      <p class="text-xs text-ink-muted mt-0.5">
        Standalone plan-a-trade tool. Saved plans sync via Postgres and are available from any device.
      </p>
    </div>
    {#if editingId}
      <div class="text-xs px-2 py-1 rounded bg-accent-info/10 text-accent-info border border-accent-info/30">
        Editing plan #{editingId} · <button class="underline hover:no-underline" onclick={resetForm}>New plan</button>
      </div>
    {/if}
  </div>

  {#if loadError}
    <div class="p-3 rounded border border-accent-bear/30 bg-accent-bear/5 text-accent-bear text-xs">
      Failed to load: {loadError}
    </div>
  {/if}

  <!-- Main grid: form + results -->
  <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] gap-4">
    <!-- ═══════════ Form ═══════════ -->
    <div class="space-y-3 lg:sticky lg:top-16 self-start">
      <div class="p-3 rounded-lg border border-line bg-bg-800 space-y-3">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold text-ink">Plan inputs</h2>
          <button class="text-xs text-ink-muted hover:text-ink" onclick={resetForm}>Reset</button>
        </div>

        <!-- Name -->
        <label class="block">
          <span class="text-[11px] text-ink-muted uppercase tracking-wide">Plan name (optional)</span>
          <input type="text" bind:value={name} placeholder="e.g. NIFTY 24500 CE bounce"
            class="mt-1 w-full h-9 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
        </label>

        <!-- Symbol + trade type -->
        <div class="grid grid-cols-2 gap-2">
          <label class="block">
            <span class="text-[11px] text-ink-muted uppercase tracking-wide">Symbol</span>
            <input type="text" bind:value={symbol}
              class="mt-1 w-full h-9 px-2 rounded border border-line bg-bg-900 text-sm text-ink uppercase focus:border-accent-info outline-none"
              list="rr-symbols" />
            <datalist id="rr-symbols">
              {#each Object.keys(presets?.lot_sizes ?? DEFAULT_LOT_SIZES) as s}
                <option value={s}></option>
              {/each}
            </datalist>
          </label>
          <label class="block">
            <span class="text-[11px] text-ink-muted uppercase tracking-wide">Side</span>
            <select bind:value={trade_type}
              class="mt-1 w-full h-9 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none">
              <option value="CE_buy">Buy CE (long call)</option>
              <option value="PE_buy">Buy PE (long put)</option>
              <option value="CE_sell">Sell CE (short call)</option>
              <option value="PE_sell">Sell PE (short put)</option>
            </select>
          </label>
        </div>

        <!-- Lot size + lots -->
        <div class="grid grid-cols-2 gap-2">
          <label class="block">
            <span class="text-[11px] text-ink-muted uppercase tracking-wide">Lot size</span>
            <input type="number" min="1" step="1" bind:value={lot_size}
              class="mt-1 w-full h-9 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
            <span class="text-[10px] text-ink-muted mt-0.5 block">Auto-filled from symbol preset</span>
          </label>
          <label class="block">
            <span class="text-[11px] text-ink-muted uppercase tracking-wide">Lots</span>
            <input type="number" min="1" step="1" bind:value={lots}
              class="mt-1 w-full h-9 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
            <span class="text-[10px] text-ink-muted mt-0.5 block">= {lots * lot_size} contracts</span>
          </label>
        </div>

        <!-- Entry + SL -->
        <div class="grid grid-cols-2 gap-2">
          <label class="block">
            <span class="text-[11px] text-ink-muted uppercase tracking-wide">Entry ₹</span>
            <input type="number" min="0" step="0.05" bind:value={entry_price}
              class="mt-1 w-full h-9 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
          </label>
          <label class="block">
            <span class="text-[11px] text-ink-muted uppercase tracking-wide">Stop-loss ₹</span>
            <input type="number" min="0" step="0.05" bind:value={stop_price}
              class="mt-1 w-full h-9 px-2 rounded border border-accent-bear/40 bg-bg-900 text-sm text-ink focus:border-accent-bear outline-none" />
          </label>
        </div>

        {#if computed.error}
          <p class="text-xs text-accent-bear" role="alert">{computed.error}</p>
        {/if}

        <!-- Targets -->
        <div>
          <div class="flex items-baseline justify-between mb-1">
            <span class="text-[11px] text-ink-muted uppercase tracking-wide">Targets</span>
            <button class="text-xs text-accent-info hover:underline" onclick={addTarget}>+ Add target</button>
          </div>
          <div class="space-y-1.5">
            {#each targets as t, i (i)}
              <div class="grid grid-cols-[1fr_80px_60px_28px] gap-1.5 items-center">
                <input type="number" min="0" step="0.05" bind:value={t.price} placeholder="Price ₹"
                  class="h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-bull outline-none" />
                <input type="number" min="0" max="100" step="5" bind:value={t.allocation_pct} placeholder="Alloc %"
                  class="h-8 px-2 rounded border border-line bg-bg-900 text-xs text-ink focus:border-accent-info outline-none"
                  title="Percentage of position exited at this target. Blank = auto-split." />
                <input type="text" bind:value={t.label} maxlength="8" placeholder="T{i + 1}"
                  class="h-8 px-2 rounded border border-line bg-bg-900 text-xs text-ink focus:border-accent-info outline-none" />
                <button onclick={() => removeTarget(i)}
                  class="h-8 w-7 rounded border border-line text-ink-muted hover:text-accent-bear hover:border-accent-bear/60"
                  title="Remove" disabled={targets.length <= 1}>×</button>
              </div>
            {/each}
          </div>
        </div>

        <!-- Advanced toggle -->
        <button
          class="text-xs text-ink-muted hover:text-ink flex items-center gap-1"
          onclick={() => (showAdvanced = !showAdvanced)}>
          <span>{showAdvanced ? '▼' : '▶'}</span>
          <span>Advanced (account risk, costs, notes)</span>
        </button>

        {#if showAdvanced}
          <div class="space-y-2 pt-1 border-t border-line/60">
            <div class="grid grid-cols-2 gap-2">
              <label class="block">
                <span class="text-[11px] text-ink-muted uppercase tracking-wide">Account size ₹</span>
                <input type="number" min="0" step="1000" bind:value={account_size}
                  placeholder="optional"
                  class="mt-1 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
              </label>
              <label class="block">
                <span class="text-[11px] text-ink-muted uppercase tracking-wide">Brokerage / lot</span>
                <input type="number" min="0" step="1" bind:value={brokerage_per_lot}
                  class="mt-1 w-full h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
              </label>
            </div>
            <label class="flex items-center gap-2 text-xs text-ink cursor-pointer">
              <input type="checkbox" bind:checked={include_costs} class="accent-accent-info" />
              <span>Include India brokerage + STT + GST in P&L (net R:R)</span>
            </label>
            <label class="block">
              <span class="text-[11px] text-ink-muted uppercase tracking-wide">Notes</span>
              <textarea bind:value={notes} rows="2" placeholder="e.g. IV crush risk, event day"
                class="mt-1 w-full px-2 py-1 rounded border border-line bg-bg-900 text-xs text-ink focus:border-accent-info outline-none resize-y"></textarea>
            </label>
            <!-- Reverse sizing -->
            <div class="p-2 rounded border border-line bg-bg-900/60">
              <span class="text-[11px] text-ink-muted uppercase tracking-wide">Reverse-size for risk budget</span>
              <div class="flex gap-2 mt-1">
                <input type="number" min="0" step="500" bind:value={riskBudget}
                  class="flex-1 h-8 px-2 rounded border border-line bg-bg-900 text-sm text-ink focus:border-accent-info outline-none" />
                <button onclick={applyReverseSize}
                  class="px-3 h-8 rounded border border-accent-info/40 text-accent-info text-xs hover:bg-accent-info/10">
                  Compute lots
                </button>
              </div>
              <span class="text-[10px] text-ink-muted mt-1 block">
                Snaps to whole lots that stay at/under ₹{fmtNum(riskBudget, 0)} loss on SL hit.
              </span>
            </div>
          </div>
        {/if}

        <!-- Save button -->
        <div class="flex gap-2 pt-1">
          <button onclick={save} disabled={saving}
            class="flex-1 h-9 rounded bg-accent-info text-white text-sm font-medium hover:bg-accent-info/80 disabled:opacity-50">
            {saving ? 'Saving…' : editingId ? 'Update saved plan' : 'Save plan'}
          </button>
        </div>
      </div>
    </div>

    <!-- ═══════════ Results ═══════════ -->
    <div class="space-y-3 min-w-0">
      <!-- Summary chips -->
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <div class="p-2.5 rounded border border-line bg-bg-800">
          <div class="text-[10px] uppercase text-ink-muted tracking-wide">Invested</div>
          <div class="text-sm font-semibold text-ink mt-0.5">₹{fmtNum(result.invested, 0)}</div>
        </div>
        <div class="p-2.5 rounded border border-line bg-bg-800">
          <div class="text-[10px] uppercase text-ink-muted tracking-wide">Max profit (best target)</div>
          <div class="text-sm font-semibold text-accent-bull mt-0.5">+₹{fmtNum(result.max_profit, 0)}</div>
        </div>
        <div class="p-2.5 rounded border border-line bg-bg-800">
          <div class="text-[10px] uppercase text-ink-muted tracking-wide">Max loss (at SL)</div>
          <div class="text-sm font-semibold text-accent-bear mt-0.5">₹{fmtNum(result.max_loss, 0)}</div>
        </div>
        <div class="p-2.5 rounded border border-line bg-bg-800">
          <div class="text-[10px] uppercase text-ink-muted tracking-wide" title="Weighted average R:R across all targets, respecting allocation split">
            Blended R:R
          </div>
          <div class="text-sm font-semibold mt-0.5 {rrTone(result.blended_rr ?? 0)}">
            {result.blended_rr != null ? `1 : ${fmtNum(result.blended_rr, 2)}` : '—'}
          </div>
        </div>
        <div class="p-2.5 rounded border border-line bg-bg-800">
          <div class="text-[10px] uppercase text-ink-muted tracking-wide" title="Price at which net P&L = 0">
            Break-even
          </div>
          <div class="text-sm font-semibold text-ink mt-0.5">₹{fmtNum(result.break_even_price, 2)}</div>
        </div>
        <div class="p-2.5 rounded border border-line bg-bg-800">
          <div class="text-[10px] uppercase text-ink-muted tracking-wide" title="Loss as % of account size — 1–2% is prudent">
            Account risk
          </div>
          <div class="text-sm font-semibold mt-0.5 {accountRiskTone(result.account_risk_pct)}">
            {result.account_risk_pct != null ? fmtNum(result.account_risk_pct, 2) + '%' : '—'}
          </div>
        </div>
      </div>

      {#if result.account_risk_pct != null && result.account_risk_pct > 2}
        <div class="p-2 rounded border border-accent-warn/40 bg-accent-warn/5 text-accent-warn text-xs">
          ⚠ Position risks {fmtNum(result.account_risk_pct, 2)}% of your account on a single trade — above the ≤2% rule of thumb.
        </div>
      {/if}

      <!-- Payoff ladder -->
      <div class="p-3 rounded-lg border border-line bg-bg-800">
        <div class="flex items-center justify-between mb-2">
          <h2 class="text-sm font-semibold text-ink">Payoff ladder</h2>
          <span class="text-[10px] text-ink-muted">Price scale ₹{fmtNum(ladder.min, 2)} → ₹{fmtNum(ladder.max, 2)}</span>
        </div>
        <div class="relative h-14 border-b border-line/60">
          <!-- Axis line -->
          <div class="absolute inset-x-0 top-1/2 h-px bg-line"></div>
          {#each ladder.markers as m}
            {@const tone = m.tone === 'bull' ? 'text-accent-bull border-accent-bull bg-accent-bull/10'
                         : m.tone === 'bear' ? 'text-accent-bear border-accent-bear bg-accent-bear/10'
                         : m.tone === 'info' ? 'text-accent-info border-accent-info bg-accent-info/10'
                         : 'text-ink-muted border-line bg-bg-700'}
            <div class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 flex flex-col items-center gap-0.5" style="left: {m.x}%">
              <div class="w-px h-3 {m.tone === 'bear' ? 'bg-accent-bear' : m.tone === 'bull' ? 'bg-accent-bull' : m.tone === 'info' ? 'bg-accent-info' : 'bg-line'}"></div>
              <div class="text-[10px] px-1.5 py-0.5 rounded border {tone} whitespace-nowrap">
                {m.label} <span class="opacity-70">₹{fmtNum(m.price, 2)}</span>
              </div>
            </div>
          {/each}
        </div>
      </div>

      <!-- Per-target table -->
      <div class="p-3 rounded-lg border border-line bg-bg-800">
        <h2 class="text-sm font-semibold text-ink mb-2">Per-target breakdown</h2>
        <div class="overflow-x-auto">
          <table class="w-full text-xs">
            <thead>
              <tr class="text-[10px] uppercase text-ink-muted tracking-wide border-b border-line">
                <th class="text-left py-1.5 pr-3">Label</th>
                <th class="text-right py-1.5 px-2">Price ₹</th>
                <th class="text-right py-1.5 px-2">% move</th>
                <th class="text-right py-1.5 px-2">Alloc</th>
                <th class="text-right py-1.5 px-2">Gross P&L</th>
                <th class="text-right py-1.5 px-2">Net P&L</th>
                <th class="text-right py-1.5 px-2">R:R</th>
                {#if account_size}<th class="text-right py-1.5 pl-2">Portfolio if hit</th>{/if}
              </tr>
            </thead>
            <tbody>
              {#each result.targets as tr, i}
                <tr class="border-b border-line/40 last:border-0">
                  <td class="py-1.5 pr-3 text-ink font-medium">{tr.label || `T${i + 1}`}</td>
                  <td class="py-1.5 px-2 text-right text-ink font-mono">{fmtNum(tr.price, 2)}</td>
                  <td class="py-1.5 px-2 text-right font-mono {ppTone(tr.premium_change_pct)}">{fmtPct(tr.premium_change_pct)}</td>
                  <td class="py-1.5 px-2 text-right text-ink-muted font-mono">{fmtNum(tr.allocation_pct, 0)}%</td>
                  <td class="py-1.5 px-2 text-right font-mono {ppTone(tr.gross_profit)}">₹{fmtNum(tr.gross_profit, 0)}</td>
                  <td class="py-1.5 px-2 text-right font-mono {ppTone(tr.net_profit)}">₹{fmtNum(tr.net_profit, 0)}</td>
                  <td class="py-1.5 px-2 text-right font-mono {rrTone(tr.rr)}">1 : {fmtNum(tr.rr, 2)}</td>
                  {#if account_size}
                    <td class="py-1.5 pl-2 text-right font-mono text-ink">₹{fmtNum(tr.portfolio_after_win, 0)}</td>
                  {/if}
                </tr>
              {/each}
              <!-- SL row -->
              <tr class="border-t-2 border-accent-bear/30 bg-accent-bear/5">
                <td class="py-1.5 pr-3 text-accent-bear font-semibold">SL</td>
                <td class="py-1.5 px-2 text-right text-ink font-mono">{fmtNum(stop_price, 2)}</td>
                <td class="py-1.5 px-2 text-right font-mono text-accent-bear">{fmtPct(result.sl_change_pct)}</td>
                <td class="py-1.5 px-2 text-right text-ink-muted">100%</td>
                <td class="py-1.5 px-2 text-right font-mono text-accent-bear">₹{fmtNum(result.gross_loss_at_sl, 0)}</td>
                <td class="py-1.5 px-2 text-right font-mono text-accent-bear">₹{fmtNum(result.net_loss_at_sl, 0)}</td>
                <td class="py-1.5 px-2 text-right font-mono text-accent-bear">1 : 1</td>
                {#if account_size}
                  <td class="py-1.5 pl-2 text-right font-mono text-accent-bear">₹{fmtNum(result.portfolio_after_sl ?? 0, 0)}</td>
                {/if}
              </tr>
            </tbody>
          </table>
        </div>
        {#if include_costs}
          <div class="text-[10px] text-ink-muted mt-2">
            Net figures include estimated brokerage (₹{brokerage_per_lot ?? 20}/lot round-trip), STT (0.05% on options sell), exchange txn (~0.035%), SEBI, stamp, and 18% GST. Approximate for retail discount brokers.
          </div>
        {:else}
          <div class="text-[10px] text-ink-muted mt-2">
            Showing gross P&L. Enable <span class="text-accent-info">"Include costs"</span> in Advanced for net R:R.
          </div>
        {/if}
      </div>

      <!-- Saved list -->
      <div class="p-3 rounded-lg border border-line bg-bg-800">
        <h2 class="text-sm font-semibold text-ink mb-2">Saved plans ({saved.length})</h2>
        {#if saved.length === 0}
          <p class="text-xs text-ink-muted italic">No saved plans yet. Fill in the form on the left and hit "Save plan".</p>
        {:else}
          <div class="space-y-1.5">
            {#each saved as row}
              <div class="flex items-center gap-2 p-2 rounded border border-line/60 bg-bg-900/60 hover:bg-bg-900 transition-colors">
                <div class="flex-1 min-w-0">
                  <div class="flex items-baseline gap-2 flex-wrap">
                    <span class="text-sm text-ink font-medium truncate">{row.name || `${row.symbol} plan #${row.id}`}</span>
                    <span class="text-[10px] px-1.5 py-0.5 rounded bg-bg-700 text-ink-muted">{row.symbol}</span>
                    <span class="text-[10px] px-1.5 py-0.5 rounded bg-bg-700 text-ink-muted">{row.trade_type}</span>
                    <span class="text-[10px] px-1.5 py-0.5 rounded bg-bg-700 text-ink-muted">{row.lots}L × {row.lot_size}</span>
                  </div>
                  <div class="text-[10px] text-ink-muted mt-0.5 font-mono">
                    Entry ₹{fmtNum(Number(row.entry_price), 2)} · SL ₹{fmtNum(Number(row.stop_price), 2)}
                    · Targets: {row.targets.map(t => `₹${Number(t.price).toFixed(2)}`).join(', ')}
                    · Updated {new Date(row.updated_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                  </div>
                </div>
                <button onclick={() => loadInto(row)}
                  class="px-2 h-7 rounded text-xs border border-line hover:border-accent-info hover:text-accent-info text-ink-muted">Edit</button>
                <button onclick={() => dismiss(row.id)}
                  class="px-2 h-7 rounded text-xs border border-line hover:border-accent-bear hover:text-accent-bear text-ink-muted">Dismiss</button>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </div>
</div>
