<script lang="ts">
  import '../app.css';
  import { onMount, onDestroy } from 'svelte';
  import { startFeed, stopFeed } from '$lib/stores/feed';
  import NavBar from '$lib/components/NavBar.svelte';
  import StaleFeedBanner from '$lib/components/StaleFeedBanner.svelte';
  import ToastHost from '$lib/components/ToastHost.svelte';
  import { startIdeaAlerts, stopIdeaAlerts } from '$lib/notifications/ideaAlerts';
  import { startHistoryPolling, stopHistoryPolling } from '$lib/notifications/history';

  let { children } = $props();

  onMount(() => {
    startFeed();
    startIdeaAlerts();
    startHistoryPolling();
  });
  onDestroy(() => {
    stopFeed();
    stopIdeaAlerts();
    stopHistoryPolling();
  });
</script>

<div class="min-h-screen flex flex-col">
  <NavBar />
  <StaleFeedBanner />
  <main class="flex-1">
    {@render children?.()}
  </main>
  <ToastHost />
</div>
