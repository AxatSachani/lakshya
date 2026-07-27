<script lang="ts">
  import { unreadCount, notificationHistory } from '$lib/notifications/history';
  import { notificationPrefs } from '$lib/notifications/prefs';
  import NotificationCenter from './NotificationCenter.svelte';

  let open = $state(false);

  // Pulse animation when a new notification lands (first item id changes)
  let pulseKey = $state(0);
  let lastId: string | null = null;
  $effect(() => {
    const first = $notificationHistory[0]?.id ?? null;
    if (first && first !== lastId) {
      lastId = first;
      if (!open) pulseKey++;
    }
  });

  // Snooze indicator
  let now = $state(Date.now());
  let timer: ReturnType<typeof setInterval>;
  $effect(() => {
    if (!$notificationPrefs.snoozeUntil) return;
    timer = setInterval(() => (now = Date.now()), 5000);
    return () => clearInterval(timer);
  });
  let snoozed = $derived($notificationPrefs.snoozeUntil > now || $notificationPrefs.dnd);
</script>

<button
  class="relative inline-flex items-center justify-center h-8 w-8 rounded-md hover:bg-bg-700 transition-colors {snoozed ? 'text-ink-dim' : 'text-ink-muted hover:text-ink'}"
  onclick={() => (open = true)}
  title={snoozed ? ($notificationPrefs.dnd ? 'DND on — notifications silenced' : 'Snoozed') : 'Notifications'}
  aria-label="Open notifications"
>
  {#key pulseKey}
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
         class={pulseKey > 0 && !open ? 'nb-pulse' : ''}>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/>
      <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
    </svg>
  {/key}

  {#if $unreadCount > 0 && !snoozed}
    <span class="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 rounded-full bg-accent-warn text-bg-900 text-[9px] font-bold flex items-center justify-center num">
      {$unreadCount > 99 ? '99+' : $unreadCount}
    </span>
  {:else if snoozed}
    <span class="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-accent-bear"></span>
  {/if}
</button>

<NotificationCenter bind:open />

<style>
  .nb-pulse {
    animation: nb-ring 700ms ease-out;
    transform-origin: 50% 6px;
  }
  @keyframes nb-ring {
    0%   { transform: rotate(0deg) scale(1); }
    15%  { transform: rotate(-14deg) scale(1.12); }
    30%  { transform: rotate(12deg)  scale(1.12); }
    45%  { transform: rotate(-8deg)  scale(1.06); }
    60%  { transform: rotate(6deg)   scale(1.06); }
    100% { transform: rotate(0deg)   scale(1); }
  }
</style>
