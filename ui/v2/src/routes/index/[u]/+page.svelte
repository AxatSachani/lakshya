<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/stores';
  import { base } from '$app/paths';
  import { replaceState } from '$app/navigation';
  import { spots } from '$lib/stores/feed';
  import { currentIndexTab } from '$lib/stores/indexTab';
  import type { Underlying } from '$lib/api/types';

  import IndexChart from '$lib/components/IndexChart.svelte';
  import DeepBiasCard from '$lib/components/DeepBiasCard.svelte';
  import OptionChainTable from '$lib/components/OptionChainTable.svelte';
  import IvTermPanel from '$lib/components/IvTermPanel.svelte';
  import ConstituentsTable from '$lib/components/ConstituentsTable.svelte';
  import ConstituentsHeatmap from '$lib/components/ConstituentsHeatmap.svelte';
  import IndexOverview from '$lib/components/IndexOverview.svelte';
  import IndexInternals from '$lib/components/IndexInternals.svelte';
  import IndexLevels from '$lib/components/IndexLevels.svelte';
  import MultiTfStrip from '$lib/components/MultiTfStrip.svelte';
  import OptionsSnapshotStrip from '$lib/components/OptionsSnapshotStrip.svelte';
  import OiProfileChart from '$lib/components/OiProfileChart.svelte';
  import MaxPainLandscape from '$lib/components/MaxPainLandscape.svelte';
  import TopStrikesPanel from '$lib/components/TopStrikesPanel.svelte';
  import SectorLeaderboard from '$lib/components/SectorLeaderboard.svelte';
  import MoversPanel from '$lib/components/MoversPanel.svelte';
  import LevelsOfInterest from '$lib/components/LevelsOfInterest.svelte';
  import TradeDecisionMatrix from '$lib/components/TradeDecisionMatrix.svelte';
  import IdeasTab from '$lib/components/IdeasTab.svelte';

  const VALID: Underlying[] = ['NIFTY', 'BANKNIFTY', 'SENSEX'];
  type Tab = 'overview' | 'trade' | 'ideas' | 'heatmap' | 'internals' | 'levels';
  const TABS: { id: Tab; label: string; hint: string }[] = [
    { id: 'overview',  label: 'Overview',   hint: 'KPIs · contributors heatmap · options snapshot · multi-TF bias' },
    { id: 'trade',     label: 'Trade',      hint: 'Decision matrix · chart with overlays · multi-TF · OI profile · max pain · chain · top strikes · all in one workspace' },
    { id: 'ideas',     label: 'Ideas',      hint: 'Ideas emitted for this index — live trackers, performance matrix, filters' },
    { id: 'heatmap',   label: 'Heatmap',    hint: 'Constituents treemap · sector leaderboard · movers panel' },
    { id: 'internals', label: 'Internals',  hint: 'A/D · % up · range positioning · distribution · top movers' },
    { id: 'levels',    label: 'Levels',     hint: 'Floor pivots · opening range · AVWAP · ATR · level ladder' }
  ];

  let u = $derived.by(() => {
    const v = ($page.params.u || '').toUpperCase() as Underlying;
    return VALID.includes(v) ? v : 'NIFTY';
  });

  // Tab state lives in local state and is only seeded ONCE from the URL on mount.
  // Updating URL on click is one-way via history.replaceState, so we avoid a
  // reactivity loop where the URL→state sync clobbers the user's click.
  let tab: Tab = $state('overview');
  onMount(() => {
    const q = (new URLSearchParams(window.location.search).get('tab') || 'overview') as Tab;
    if (TABS.some((t) => t.id === q)) tab = q;
    currentIndexTab.set(tab);
  });
  function selectTab(id: Tab) {
    tab = id;
    // Broadcast to NavBar via store — this is what drives whether the current
    // index appears in the top ticker strip.
    currentIndexTab.set(id);
    // Also update URL so tab is preserved on reload / deep-link.
    const url = new URL($page.url);
    url.searchParams.set('tab', id);
    replaceState(url, $page.state);
  }

  let tf = $state('5');
  // Chart & Bias tab defaults to the index spot (cash) since this is an
  // index-analysis view. User can toggle to futures from the chart header.
  let chartCash = $state(true);
</script>

<div class="px-4 py-4 space-y-3">
  <!-- Sub-nav with Scalper action on the right -->
  <div class="card overflow-hidden">
    <div class="flex items-stretch border-b border-line overflow-x-auto">
      {#each TABS as t}
        <button
          class="px-4 py-2 text-xs uppercase tracking-wider whitespace-nowrap border-b-2 transition-colors
                 {tab === t.id ? 'border-accent-info text-ink bg-bg-700/40' : 'border-transparent text-ink-muted hover:text-ink hover:bg-bg-700/20'}"
          onclick={() => selectTab(t.id)}
          title={t.hint}
        >{t.label}</button>
      {/each}
      <a
        class="ml-auto self-center mr-2 px-3 py-1.5 text-xs uppercase tracking-wider rounded-md bg-accent-info/15 text-accent-info hover:bg-accent-info/25 transition-colors whitespace-nowrap"
        href="{base}/scalper/{u.toLowerCase()}"
      >Scalper →</a>
    </div>
  </div>

  <!-- Tab content -->
  {#if tab === 'overview'}
    <IndexOverview underlying={u} />
  {:else if tab === 'trade'}
    <div class="space-y-3">
      <!-- 1. Decision snapshot — matrix + options snapshot side by side -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <TradeDecisionMatrix underlying={u} />
        <OptionsSnapshotStrip underlying={u} />
      </div>

      <!-- 2. Chart workspace + per-TF glance + bias detail (right column) -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div class="lg:col-span-2 space-y-3">
          <IndexChart underlying={u} bind:tf bind:cash={chartCash} height={520} enableOverlays={true} />
          <div>
            <div class="flex items-center gap-2 px-1 mb-2">
              <span class="text-xs uppercase tracking-wider text-ink-muted">Per-Timeframe Glance</span>
              <span class="text-[10px] text-ink-dim">price · bias · RSI · MACD-H · ADX</span>
            </div>
            <MultiTfStrip underlying={u} />
          </div>
        </div>
        <DeepBiasCard underlying={u} />
      </div>

      <!-- 3. Unified level ladder — chart + options levels in one place -->
      <LevelsOfInterest underlying={u} />

      <!-- 4. Options structure: OI profile + Max Pain landscape -->
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <OiProfileChart underlying={u} />
        <MaxPainLandscape underlying={u} />
      </div>

      <!-- 5. Full chain + IV term curve -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div class="lg:col-span-2">
          <OptionChainTable underlying={u} />
        </div>
        <IvTermPanel underlying={u} />
      </div>

      <!-- 6. Top strikes summary — actionable strike list -->
      <TopStrikesPanel underlying={u} />
    </div>
  {:else if tab === 'ideas'}
    <IdeasTab underlying={u} />
  {:else if tab === 'heatmap'}
    <div class="space-y-3">
      <ConstituentsHeatmap underlying={u} />

      <MoversPanel underlying={u} />

      <SectorLeaderboard underlying={u} />

      <details class="card">
        <summary class="px-3 py-2 text-xs uppercase tracking-wider text-ink-muted cursor-pointer hover:text-ink">
          View as table ↓
        </summary>
        <ConstituentsTable underlying={u} />
      </details>
    </div>
  {:else if tab === 'internals'}
    <IndexInternals underlying={u} />
  {:else if tab === 'levels'}
    <IndexLevels underlying={u} />
  {/if}
</div>
