<script lang="ts">
  import { page } from '$app/stores';
  import { base } from '$app/paths';
  import { indexCardsVisible } from '$lib/stores/scrollState';
  import StatusBar from './StatusBar.svelte';
  import IndexTickerStrip from './IndexTickerStrip.svelte';
  import IndexHeaderStrip from './IndexHeaderStrip.svelte';
  import NotificationBell from './NotificationBell.svelte';
  import { currentIndexTab } from '$lib/stores/indexTab';
  import type { Underlying } from '$lib/api/types';

  const links: { href: string; label: string }[] = [
    { href: '/positions', label: 'Positions' },
    { href: '/index/nifty', label: 'NIFTY' },
    { href: '/index/banknifty', label: 'BANKNIFTY' },
    { href: '/index/sensex', label: 'SENSEX' },
    { href: '/history', label: 'History' },
    { href: '/rr', label: 'R:R Calc' },
    { href: '/auto-trade', label: 'Auto-trade' }
  ];

  let path = $derived($page.url.pathname.replace(base, '') || '/');
  let mobileOpen = $state(false);

  // Detect /index/<u> pages so we can swap the nav links for index ticker pills.
  let currentIndex = $derived.by<Underlying | null>(() => {
    const m = path.match(/^\/index\/([a-z]+)/i);
    if (!m) return null;
    const u = m[1].toUpperCase() as Underlying;
    return ['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(u) ? u : null;
  });

  // Reads from the currentIndexTab store (set by /index/[u]/+page.svelte on
  // both mount and every tab click). Store-based so we don't depend on
  // whether $page.url reactivity fires after shallow routing.
  let excludeCurrentFromStrip = $derived($currentIndexTab === 'overview');

  // Show the ticker only on the overview page once cards are out of view.
  let onOverview = $derived(path === '/');
  let showTicker = $derived(onOverview && !$indexCardsVisible);
</script>

<header class="border-b border-line bg-bg-800/70 backdrop-blur sticky top-0 z-30">
  <div class="px-3 sm:px-4 h-12 flex items-center gap-3 sm:gap-4">
    <a href="{base}/" class="flex items-center gap-2 shrink-0 group" title="Lakshya — intraday options scanner">
      <img src="{base}/logo.svg" alt="" width="26" height="26" class="shrink-0 group-hover:rotate-[8deg] transition-transform duration-300" />
      <span class="font-semibold tracking-wide text-ink group-hover:text-accent-info transition-colors text-sm sm:text-base">
        LAKSHYA
      </span>
    </a>

    <!-- Centre slot:
         · /index/<u>  → "Overview" link + ticker pills for the OTHER indices + India VIX
         · /           → nav links (or live ticker once index cards scroll out)
    -->
    {#if currentIndex}
      <a
        href="{base}/positions"
        class="hidden md:inline-flex px-2 py-1 rounded-md text-sm text-ink-muted hover:text-ink hover:bg-bg-700/50 transition-colors shrink-0"
      >Positions</a>
      <div class="hidden md:block flex-1 min-w-0">
        <IndexHeaderStrip current={currentIndex} excludeCurrent={excludeCurrentFromStrip} />
      </div>
    {:else if showTicker}
      <div class="flex-1 min-w-0">
        <IndexTickerStrip />
      </div>
    {:else}
      <nav class="hidden md:flex items-center gap-1 text-sm">
        {#each links as l}
          {@const active = (l.href === '/' && path === '/') || (l.href !== '/' && path.startsWith(l.href))}
          <a
            href="{base}{l.href}"
            class="px-2 py-1 rounded-md transition-colors {active ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
          >{l.label}</a>
        {/each}
      </nav>
    {/if}

    <div class="ml-auto flex items-center gap-2 sm:gap-3 shrink-0">
      <NotificationBell />
      <a
        href="{base}/settings"
        class="inline-flex items-center justify-center h-8 w-8 rounded-md hover:bg-bg-700 text-ink-muted hover:text-ink transition-colors"
        title="Settings"
        aria-label="Settings"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="3"/>
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
        </svg>
      </a>
      <div class="hidden md:block"><StatusBar /></div>
      <button
        class="md:hidden h-8 w-8 inline-flex items-center justify-center rounded-md hover:bg-bg-700 text-ink-muted"
        onclick={() => (mobileOpen = !mobileOpen)}
        aria-label="menu"
      >
        {#if mobileOpen}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M6 18L18 6"/></svg>
        {:else}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M3 12h18M3 18h18"/></svg>
        {/if}
      </button>
    </div>
  </div>

  <!-- Mobile drawer -->
  {#if mobileOpen}
    <div class="md:hidden border-t border-line bg-bg-800">
      <nav class="px-3 py-2 flex flex-col gap-0.5">
        {#each links as l}
          {@const active = (l.href === '/' && path === '/') || (l.href !== '/' && path.startsWith(l.href))}
          <a
            href="{base}{l.href}"
            class="px-3 py-2 rounded text-sm {active ? 'bg-bg-700 text-ink' : 'text-ink-muted hover:bg-bg-700/60'}"
            onclick={() => (mobileOpen = false)}
          >{l.label}</a>
        {/each}
        <div class="px-3 py-2"><StatusBar /></div>
      </nav>
    </div>
  {/if}
</header>
