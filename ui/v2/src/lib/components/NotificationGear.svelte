<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { notificationPrefs } from '$lib/notifications/prefs';
  import { unlockAudio, playAlert } from '$lib/notifications/sound';
  import {
    desktopSupported, desktopPermission, requestDesktopPermission
  } from '$lib/notifications/desktop';

  let open = $state(false);
  let permission = $state<'default' | 'granted' | 'denied'>('default');
  let rootEl: HTMLDivElement;
  let supported = $derived(desktopSupported());

  function refreshPermission() {
    permission = desktopPermission() as 'default' | 'granted' | 'denied';
  }

  function onDocClick(e: MouseEvent) {
    if (!rootEl) return;
    if (!rootEl.contains(e.target as Node)) open = false;
  }
  onMount(() => {
    refreshPermission();
    document.addEventListener('click', onDocClick);
  });
  onDestroy(() => document.removeEventListener('click', onDocClick));

  async function toggleSound() {
    notificationPrefs.update((p) => ({ ...p, sound: !p.sound }));
    if ($notificationPrefs.sound) {
      // Prime audio + play a sample so the user knows what it sounds like.
      unlockAudio();
      try { playAlert('neutral'); } catch { /* */ }
    }
  }

  async function toggleDesktop() {
    if (!supported) return;
    // If turning on and permission is default, request it now.
    if (!$notificationPrefs.desktop && permission === 'default') {
      const p = await requestDesktopPermission();
      permission = p as 'default' | 'granted' | 'denied';
      if (p !== 'granted') return; // user denied; don't flip the toggle
    }
    notificationPrefs.update((p) => ({ ...p, desktop: !p.desktop }));
  }

  let desktopActive = $derived($notificationPrefs.desktop && permission === 'granted');
  let desktopStateLabel = $derived.by(() => {
    if (!supported) return 'unsupported';
    if (permission === 'denied') return 'blocked';
    if (permission === 'default') return 'tap to enable';
    return $notificationPrefs.desktop ? 'on' : 'off';
  });
</script>

<div bind:this={rootEl} class="relative inline-block">
  <button
    type="button"
    class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] text-ink-muted hover:text-ink hover:bg-bg-700/60 border border-line"
    onclick={() => (open = !open)}
    title="Notification settings"
  >
    {#if $notificationPrefs.sound}
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19 12a4 4 0 0 0-2-3.46M15 9a2 2 0 0 1 0 6"/></svg>
    {:else}
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>
    {/if}
    <span class="hidden sm:inline">Alerts</span>
    <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
         style={`transition: transform 200ms; transform: rotate(${open ? 180 : 0}deg);`}>
      <path d="M6 9l6 6 6-6"/>
    </svg>
  </button>

  {#if open}
    <div class="absolute right-0 mt-1.5 w-60 rounded-md border border-line bg-bg-800 shadow-card p-2 z-30">
      <div class="text-[10px] uppercase tracking-wider text-ink-dim px-1 mb-1">Notify on new ideas</div>

      <!-- Sound toggle -->
      <button
        type="button"
        class="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-bg-700/60"
        onclick={toggleSound}
      >
        <div class="flex items-center gap-2">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="text-ink-muted">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19 12a4 4 0 0 0-2-3.46M15 9a2 2 0 0 1 0 6"/>
          </svg>
          <div class="text-left">
            <div class="text-[12px] text-ink">Sound</div>
            <div class="text-[10px] text-ink-dim">Short alert tone</div>
          </div>
        </div>
        <span class={`relative inline-block w-8 h-4 rounded-full transition-colors ${$notificationPrefs.sound ? 'bg-accent-info' : 'bg-bg-700'}`}>
          <span class={`absolute top-0.5 h-3 w-3 rounded-full bg-ink transition-transform ${$notificationPrefs.sound ? 'translate-x-4' : 'translate-x-0.5'}`}></span>
        </span>
      </button>

      <!-- Desktop toggle -->
      <button
        type="button"
        class="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-bg-700/60 disabled:opacity-50 disabled:cursor-not-allowed"
        onclick={toggleDesktop}
        disabled={!supported || permission === 'denied'}
      >
        <div class="flex items-center gap-2">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="text-ink-muted">
            <rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>
          </svg>
          <div class="text-left">
            <div class="text-[12px] text-ink">Desktop</div>
            <div class="text-[10px] text-ink-dim">{desktopStateLabel}</div>
          </div>
        </div>
        <span class={`relative inline-block w-8 h-4 rounded-full transition-colors ${desktopActive ? 'bg-accent-info' : 'bg-bg-700'}`}>
          <span class={`absolute top-0.5 h-3 w-3 rounded-full bg-ink transition-transform ${desktopActive ? 'translate-x-4' : 'translate-x-0.5'}`}></span>
        </span>
      </button>

      {#if permission === 'denied'}
        <div class="text-[10px] text-accent-bear px-2 mt-1.5 leading-snug">
          Browser denied notifications. Re-enable from the site permissions in the address bar.
        </div>
      {/if}
      <div class="text-[10px] text-ink-dim px-2 mt-2 pt-2 border-t border-line/40 leading-snug">
        In-tab toast and tab title badge are always on.
      </div>
    </div>
  {/if}
</div>
