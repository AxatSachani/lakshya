<script lang="ts">
  import { feedStatus, lastEventAt } from '$lib/stores/feed';
  import { onMount, onDestroy } from 'svelte';

  let now = $state(Date.now());
  let timer: ReturnType<typeof setInterval>;

  onMount(() => { timer = setInterval(() => (now = Date.now()), 1000); });
  onDestroy(() => clearInterval(timer));

  let dotCls = $derived.by(() => {
    switch ($feedStatus) {
      case 'open': return 'bg-accent-bull';
      case 'connecting': return 'bg-accent-warn animate-pulse';
      case 'error': return 'bg-accent-bear';
      case 'closed': return 'bg-accent-neutral';
      default: return 'bg-accent-neutral';
    }
  });

  let ageStr = $derived.by(() => {
    if (!$lastEventAt) return '—';
    const s = Math.max(0, Math.round((now - $lastEventAt) / 1000));
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    return `${m}m ago`;
  });
</script>

<div class="flex items-center gap-2 text-xs text-ink-muted">
  <span class={`inline-block h-2 w-2 rounded-full ${dotCls}`}></span>
  <span class="uppercase tracking-wider">{$feedStatus}</span>
</div>
