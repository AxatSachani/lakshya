<script lang="ts">
  import { page } from '$app/stores';
  import { base } from '$app/paths';
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import { fmtNum, fmtPct, fmtPoints } from '$lib/format';
  import type { Underlying, ChainResp } from '$lib/api/types';

  import ScalperChart from '$lib/components/ScalperChart.svelte';
  import GreeksStrip from '$lib/components/GreeksStrip.svelte';

  const VALID: Underlying[] = ['NIFTY', 'BANKNIFTY', 'SENSEX'];

  let u = $derived.by(() => {
    const v = ($page.params.u || '').toUpperCase() as Underlying;
    return VALID.includes(v) ? v : 'NIFTY';
  });

  let tick = $derived($spots[u]);
  let chain: ChainResp | null = $state(null);
  let chainErr = $state<string | null>(null);
  let tf = $state('5');
  let offset = $state(0);            // -2 .. +2 strikes from ATM
  let focusedPane = $state<'left' | 'center' | 'right'>('center');
  let pollTimer: ReturnType<typeof setInterval>;

  // Load chain (gives us ATM, expiry, full strike grid). Refresh every 30s.
  async function loadChain() {
    try {
      chain = await market.chain(u);
      chainErr = null;
    } catch (e) {
      chainErr = (e as Error).message;
    }
  }
  onMount(() => { loadChain(); pollTimer = setInterval(loadChain, 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void u; loadChain(); });

  // Strike step inferred from chain rows
  let step = $derived.by(() => {
    if (!chain?.rows?.length) return null;
    const a = chain.rows.find((r) => r.strike === chain!.atm);
    if (!a) return null;
    const idx = chain.rows.indexOf(a);
    if (idx + 1 < chain.rows.length) return chain.rows[idx + 1].strike - a.strike;
    if (idx > 0) return a.strike - chain.rows[idx - 1].strike;
    return null;
  });

  // Resolve picked strike (ATM + offset * step) to actual chain row.
  let pickedRow = $derived.by(() => {
    if (!chain?.atm || step == null) return null;
    const target = chain.atm + offset * step;
    return chain.rows.find((r) => r.strike === target) || null;
  });

  // Build the URL-style symbol per side for the chart endpoint.
  function buildSym(side: 'CE' | 'PE'): string | null {
    if (!chain || !pickedRow) return null;
    return `${u}-${chain.expiry}-${pickedRow.strike}-${side}`;
  }

  let putSym = $derived(buildSym('PE'));
  let callSym = $derived(buildSym('CE'));

  // Display chip labels for the picker
  const offsets = [-2, -1, 0, 1, 2];
  function offsetLabel(o: number): string {
    if (o === 0) return 'ATM';
    return o > 0 ? `ATM+${o}` : `ATM${o}`;
  }
  function offsetStrike(o: number): number | null {
    if (!chain?.atm || step == null) return null;
    return chain.atm + o * step;
  }

  // ---------- Hotkeys ----------
  function onKey(e: KeyboardEvent) {
    // Ignore when typing in inputs
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    switch (e.key) {
      case '1': focusedPane = 'left';  e.preventDefault(); break;
      case '2': focusedPane = 'center'; e.preventDefault(); break;
      case '3': focusedPane = 'right'; e.preventDefault(); break;
      case 'ArrowLeft':  if (offset > -2) { offset -= 1; e.preventDefault(); } break;
      case 'ArrowRight': if (offset <  2) { offset += 1; e.preventDefault(); } break;
      case 'c': case 'C': focusedPane = 'right'; e.preventDefault(); break;
      case 'p': case 'P': focusedPane = 'left';  e.preventDefault(); break;
      case '0': offset = 0; e.preventDefault(); break;
    }
  }
  onMount(() => { window.addEventListener('keydown', onKey); });
  onDestroy(() => { window.removeEventListener('keydown', onKey); });
</script>

<div class="px-4 py-3 space-y-3">
  <!-- Header -->
  <div class="flex items-center gap-3 flex-wrap">
    <a class="text-ink-muted hover:text-ink text-sm" href="{base}/index/{u.toLowerCase()}">←</a>
    <h1 class="text-lg font-semibold">{u} Scalper</h1>
    {#if tick}
      <span class="num text-xl text-ink">{fmtNum(tick.ltp)}</span>
      {@const up = (tick.changePct ?? 0) >= 0}
      <span class={`text-sm num ${up ? 'text-accent-bull' : 'text-accent-bear'}`}>
        {fmtPct(tick.changePct)}
      </span>
    {/if}
    {#if chain}
      <span class="text-[11px] text-ink-dim">
        exp {chain.expiry} · ATM <span class="num text-ink">{chain.atm}</span>
        {#if step}· step <span class="num text-ink">{step}</span>{/if}
        · MP <span class="num text-accent-warn">{chain.analytics.maxPain.strike}</span>
        · IV <span class="num text-ink">{chain.analytics.ivRegime.atmIV ?? '—'}</span>
        ({chain.analytics.ivRegime.label})
      </span>
    {/if}

    <div class="ml-auto flex items-center gap-2">
      <!-- TF picker -->
      {#each [{ id: '1', label: '1m' }, { id: '5', label: '5m' }, { id: '15', label: '15m' }] as t}
        <button class="px-2 py-0.5 text-[11px] rounded {tf === t.id ? 'bg-accent-info/20 text-accent-info' : 'text-ink-muted hover:text-ink'}"
                onclick={() => (tf = t.id)}>{t.label}</button>
      {/each}
      <a class="btn" href="{base}/index/{u.toLowerCase()}">Index Detail</a>
    </div>
  </div>

  <!-- Strike picker chips -->
  <div class="card card-pad flex items-center gap-2 flex-wrap">
    <span class="text-[10px] uppercase tracking-wider text-ink-muted mr-2">Strike</span>
    {#each offsets as o}
      {@const sel = offset === o}
      {@const k = offsetStrike(o)}
      <button
        class={`px-3 py-1.5 rounded-md border text-xs ${sel ? 'bg-accent-info/20 border-accent-info/40 text-accent-info' : 'bg-bg-700 border-line text-ink-muted hover:text-ink'}`}
        onclick={() => (offset = o)}
      >
        <div class="num text-[11px] font-medium">{offsetLabel(o)}</div>
        {#if k != null}<div class="text-[10px] mt-0.5 text-ink-dim num">{k}</div>{/if}
      </button>
    {/each}
    <span class="ml-auto text-[10px] text-ink-dim font-mono">
      keys: <kbd class="px-1 bg-bg-700 rounded">1</kbd>/<kbd class="px-1 bg-bg-700 rounded">2</kbd>/<kbd class="px-1 bg-bg-700 rounded">3</kbd> focus
      · <kbd class="px-1 bg-bg-700 rounded">←</kbd>/<kbd class="px-1 bg-bg-700 rounded">→</kbd> strike
      · <kbd class="px-1 bg-bg-700 rounded">c</kbd>/<kbd class="px-1 bg-bg-700 rounded">p</kbd> side
      · <kbd class="px-1 bg-bg-700 rounded">0</kbd> ATM
    </span>
  </div>

  {#if chainErr}<div class="card card-pad text-[11px] text-accent-bear">chain: {chainErr}</div>{/if}

  <!-- 3-pane row: PUT | INDEX | CALL -->
  <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
    <!-- PUT pane (left) -->
    <div class="space-y-2">
      {#if putSym}<GreeksStrip symbol={putSym} />{/if}
      {#if putSym}
        <ScalperChart kind="option" target={putSym} paneId="left" {tf} accent="#26d782" height={460} focused={focusedPane === 'left'} />
      {:else}
        <div class="card card-pad h-[500px] flex items-center justify-center text-xs text-ink-dim">
          {chain ? 'no PE leg at this offset' : 'waiting for chain…'}
        </div>
      {/if}
    </div>

    <!-- INDEX pane (center) -->
    <div class="space-y-2">
      <div class="flex items-center gap-2 px-2 py-1 text-[10px] num bg-bg-700/30 rounded-md border border-line/50">
        <span class="uppercase tracking-wider text-accent-info">{u}</span>
        {#if tick}
          <span class="text-ink ml-auto">{fmtNum(tick.ltp)}</span>
          {@const up = (tick.changePct ?? 0) >= 0}
          <span class={`${up ? 'text-accent-bull' : 'text-accent-bear'}`}>{fmtPct(tick.changePct)}</span>
        {/if}
      </div>
      <ScalperChart kind="index" target={u} paneId="center" {tf} accent="#5aa9ff" height={460} focused={focusedPane === 'center'} />
    </div>

    <!-- CALL pane (right) -->
    <div class="space-y-2">
      {#if callSym}<GreeksStrip symbol={callSym} />{/if}
      {#if callSym}
        <ScalperChart kind="option" target={callSym} paneId="right" {tf} accent="#ff5577" height={460} focused={focusedPane === 'right'} />
      {:else}
        <div class="card card-pad h-[500px] flex items-center justify-center text-xs text-ink-dim">
          {chain ? 'no CE leg at this offset' : 'waiting for chain…'}
        </div>
      {/if}
    </div>
  </div>
</div>
