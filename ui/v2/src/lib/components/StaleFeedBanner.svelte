<script lang="ts">
  import { feedStatus, lastEventAt } from '$lib/stores/feed';
  import { onMount, onDestroy } from 'svelte';

  let now = $state(Date.now());
  let timer: ReturnType<typeof setInterval>;
  onMount(() => { timer = setInterval(() => (now = Date.now()), 2000); });
  onDestroy(() => clearInterval(timer));

  // Show banner only during market hours when feed is dead or last tick > 60s old.
  function inMarketHours(d: Date): boolean {
    // Asia/Kolkata = UTC+5:30 fixed; convert here without Intl for stable behavior.
    const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
    const day = ist.getUTCDay();
    if (day === 0 || day === 6) return false;
    const hm = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    return hm >= 9 * 60 + 15 && hm <= 15 * 60 + 30;
  }

  let show = $derived.by(() => {
    if (!inMarketHours(new Date(now))) return null;
    const age = $lastEventAt ? Math.round((now - $lastEventAt) / 1000) : null;
    if ($feedStatus === 'error') return 'feed disconnected — auto-reconnecting…';
    if ($feedStatus === 'connecting') return 'feed connecting…';
    if (age != null && age > 60) return `feed stalled — last tick ${age}s ago`;
    return null;
  });
</script>

{#if show}
  <div class="px-4 py-1.5 bg-accent-warn/15 border-b border-accent-warn/30 text-[11px] text-accent-warn flex items-center gap-2">
    <span class="inline-block h-2 w-2 rounded-full bg-accent-warn animate-pulse"></span>
    <span>{show}</span>
  </div>
{/if}
