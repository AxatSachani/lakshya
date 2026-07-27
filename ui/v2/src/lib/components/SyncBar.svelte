<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';

  let lastSyncAt = $state<string | null>(null);
  let lastSyncStatus = $state<string | null>(null);
  let lastSyncStats = $state<{ inserted: number; updated: number } | null>(null);
  let busy = $state(false);
  let now = $state(Date.now());
  let pollTimer: ReturnType<typeof setInterval>;
  let tickTimer: ReturnType<typeof setInterval>;
  let toast = $state<string | null>(null);

  async function loadHealth() {
    try {
      const h = await market.archiveHealth();
      if (h.lastSync) {
        lastSyncAt = h.lastSync.run_at;
        lastSyncStatus = h.lastSync.status;
        lastSyncStats = { inserted: h.lastSync.ideas_inserted, updated: h.lastSync.ideas_updated };
      }
    } catch (e) {
      // Archive may not be mounted; silently degrade.
      lastSyncAt = null;
    }
  }

  async function syncNow() {
    if (busy) return;
    busy = true;
    toast = null;
    try {
      const r = await market.archiveSync();
      lastSyncAt = new Date().toISOString();
      lastSyncStatus = r.status;
      lastSyncStats = { inserted: r.ideas_inserted, updated: r.ideas_updated };
      toast = `synced · +${r.ideas_inserted} new · ${r.ideas_updated} updated`;
    } catch (e) {
      toast = (e as Error).message;
    } finally {
      busy = false;
      setTimeout(() => (toast = null), 3500);
    }
  }

  onMount(() => {
    loadHealth();
    pollTimer = setInterval(loadHealth, 30_000);
    tickTimer = setInterval(() => (now = Date.now()), 1000);
  });
  onDestroy(() => { clearInterval(pollTimer); clearInterval(tickTimer); });

  function fmtAgo(t: string | null): string {
    if (!t) return '—';
    const ms = now - new Date(t).getTime();
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ${m % 60}m ago`;
    return `${Math.floor(h / 24)}d ago`;
  }
</script>

<div class="flex items-center gap-2">
  <div class="flex items-center gap-1.5 text-[11px] text-ink-muted">
    <span class={`inline-block h-1.5 w-1.5 rounded-full ${lastSyncStatus === 'ok' ? 'bg-accent-bull' : lastSyncStatus ? 'bg-accent-bear' : 'bg-accent-neutral'}`}></span>
    <span>synced</span>
    <span class="num text-ink">{fmtAgo(lastSyncAt)}</span>
  </div>

  <button
    class="btn text-xs disabled:opacity-50 disabled:cursor-not-allowed"
    disabled={busy}
    onclick={syncNow}
    title="Push today's ideas to history"
  >
    {#if busy}
      <svg class="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/>
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"/>
      </svg>
      syncing
    {:else}
      Sync Now
    {/if}
  </button>

  <a href="/history.html" target="_blank" rel="noopener noreferrer" class="btn text-xs" title="View archived ideas (opens in new tab)">History ↗</a>

  {#if toast}
    <span class="text-[11px] text-accent-info ml-2">{toast}</span>
  {/if}
</div>
