<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import {
    notificationHistory, markRead, markAllRead,
    dismissNotification, undismissNotification, clickNotification,
    fireAction, refreshHistory, setShowDismissed,
    unreadCount, kindCounts, type NotificationEntry, type NotificationKind
  } from '$lib/notifications/history';
  import { notificationPrefs } from '$lib/notifications/prefs';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  let panel: HTMLDivElement | undefined = $state();
  let filter: 'all' | 'unread' | 'dismissed' | NotificationKind = $state('all');
  let priorityFilter: 'all' | 'critical' | 'high' | 'medium' | 'low' = $state('all');
  let searchQuery = $state('');
  let showDismissedMode = $state(false);

  function toggleShowDismissed() {
    showDismissedMode = !showDismissedMode;
    setShowDismissed(showDismissedMode);
  }

  onMount(() => {
    function onKey(e: KeyboardEvent) {
      if (!open) return;
      if (e.key === 'Escape') { open = false; e.preventDefault(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function fmtRel(ts: number): string {
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.floor(h / 24);
    return `${d}d ago`;
  }

  function fmtDate(ts: number): string {
    return new Date(ts).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  }

  function dayKey(ts: number): string {
    const d = new Date(ts + 5.5 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  }

  function dayLabel(key: string): string {
    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    if (key === today) return 'Today';
    const y = new Date(Date.now() + 5.5 * 3600 * 1000 - 86400000).toISOString().slice(0, 10);
    if (key === y) return 'Yesterday';
    return new Date(key).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function kindIcon(k: NotificationKind): string {
    switch (k) {
      case 'idea': return '💡';
      case 'idea_timestop': return '⏱';
      case 'idea_trail_break': return '📉';
      case 'idea_partial_book': return '💰';
      case 'idea_thesis_invalidated': return '⚠';
      case 'idea_oi_flip': return '↔';
      case 'system': return '⚙';
    }
  }
  function kindLabel(k: NotificationKind): string {
    switch (k) {
      case 'idea': return 'New Idea';
      case 'idea_timestop': return 'Time Stop';
      case 'idea_trail_break': return 'Trail Break';
      case 'idea_partial_book': return 'Partial Book';
      case 'idea_thesis_invalidated': return 'Thesis Dead';
      case 'idea_oi_flip': return 'OI Flip';
      case 'system': return 'System';
    }
  }
  function priorityDot(p: string): string {
    if (p === 'critical') return 'bg-accent-bear';
    if (p === 'high') return 'bg-accent-warn';
    if (p === 'medium') return 'bg-accent-info';
    if (p === 'low') return 'bg-ink-dim';
    return 'bg-ink-dim';
  }

  let filtered = $derived.by<NotificationEntry[]>(() => {
    let arr = [...$notificationHistory];
    // When showDismissedMode is on, the store already contains dismissed rows.
    // If a specific filter tab is chosen, apply it.
    if (filter === 'unread') arr = arr.filter((n) => !n.read && !n.dismissed);
    else if (filter === 'dismissed') arr = arr.filter((n) => n.dismissed);
    else if (filter !== 'all') arr = arr.filter((n) => n.kind === filter && !n.dismissed);
    else if (!showDismissedMode) arr = arr.filter((n) => !n.dismissed);
    if (priorityFilter !== 'all') arr = arr.filter((n) => n.priority === priorityFilter);
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      arr = arr.filter((n) =>
        n.title.toLowerCase().includes(q) ||
        (n.body ?? '').toLowerCase().includes(q)
      );
    }
    return arr;
  });

  let grouped = $derived.by(() => {
    const g = new Map<string, NotificationEntry[]>();
    for (const n of filtered) {
      const k = dayKey(new Date(n.created_at).getTime());
      if (!g.has(k)) g.set(k, []);
      g.get(k)!.push(n);
    }
    return Array.from(g.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  });

  // Snooze countdown (DND / snooze prefs live in /v2/settings — this just
  // computes the human-readable "muted · Xm Ys left" pill shown in the header.)
  let now = $state(Date.now());
  let tickTimer: ReturnType<typeof setInterval>;
  onMount(() => { tickTimer = setInterval(() => (now = Date.now()), 1000); });
  onDestroy(() => clearInterval(tickTimer));
  let snoozeRemaining = $derived.by(() => {
    const rem = $notificationPrefs.snoozeUntil - now;
    if (rem <= 0) return null;
    const m = Math.floor(rem / 60000);
    const s = Math.floor((rem % 60000) / 1000);
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  });

  // Auto-mark entries as read after they're visible for 2s (only unread items)
  let seenTimer: ReturnType<typeof setTimeout>;
  $effect(() => {
    if (!open) return;
    // Refresh from server when opening
    void refreshHistory();
    clearTimeout(seenTimer);
    seenTimer = setTimeout(() => {
      for (const n of filtered.slice(0, 10)) if (!n.read && !n.dismissed) void markRead(n.id);
    }, 2500);
  });

  async function fireActionOnEntry(entry: NotificationEntry, action: { status: string; reason: string }) {
    if (!entry.idea_id) return;
    // Record on notification row + fire the actual idea close in parallel
    try {
      await Promise.all([
        fireAction(entry.id, action.status, action.reason),
        fetch(`/api/ideas/${entry.idea_id}/close`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: action.status, reason: action.reason }),
        }),
      ]);
    } catch (e) {
      console.warn('notification action failed', e);
    }
  }

  function openHref(entry: NotificationEntry) {
    void clickNotification(entry.id);
    if (entry.href) window.location.href = entry.href;
  }
</script>

{#if open}
  <!-- Overlay -->
  <div
    class="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
    role="button"
    tabindex="-1"
    aria-label="Close notification panel"
    onclick={() => (open = false)}
    onkeydown={(e) => { if (e.key === 'Enter') open = false; }}
  ></div>

  <!-- Panel -->
  <div
    bind:this={panel}
    class="fixed top-0 right-0 h-screen w-full sm:w-[420px] z-50 bg-bg-800 border-l border-line shadow-2xl flex flex-col nc-enter"
    role="dialog"
    aria-modal="true"
  >
    <!-- Header -->
    <div class="px-4 py-3 border-b border-line flex items-center gap-2 shrink-0">
      <span class="text-sm font-semibold uppercase tracking-wider text-ink">Notifications</span>
      {#if $unreadCount > 0}
        <span class="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-accent-warn text-bg-900 num">{$unreadCount}</span>
      {/if}
      {#if snoozeRemaining}
        <span class="text-[10px] px-1.5 py-0.5 rounded bg-accent-warn/15 text-accent-warn num">
          snoozed · {snoozeRemaining} left
        </span>
      {:else if $notificationPrefs.dnd}
        <span class="text-[10px] px-1.5 py-0.5 rounded bg-accent-bear/15 text-accent-bear uppercase">DND</span>
      {/if}
      <a
        href="{base}/settings"
        class="ml-auto p-1 rounded text-ink-muted hover:text-ink hover:bg-bg-700"
        title="Open Settings"
        aria-label="Open Settings"
        onclick={() => (open = false)}
      >⚙</a>
      <button
        class="p-1 rounded text-ink-muted hover:text-ink hover:bg-bg-700"
        onclick={() => (open = false)}
        title="Close (Esc)"
        aria-label="Close"
      >✕</button>
    </div>

    <!-- Filter tabs -->
    <div class="px-3 py-2 border-b border-line flex items-center gap-1 overflow-x-auto shrink-0">
      {#each [
        ['all','All',$kindCounts.all],
        ['unread','Unread',$unreadCount],
        ['idea','Ideas',$kindCounts.idea],
        ['idea_timestop','Time',$kindCounts.idea_timestop],
        ['idea_trail_break','Trail',$kindCounts.idea_trail_break],
        ['idea_partial_book','Book',$kindCounts.idea_partial_book],
        ['idea_thesis_invalidated','Thesis',$kindCounts.idea_thesis_invalidated],
        ['idea_oi_flip','OI',$kindCounts.idea_oi_flip],
        ['dismissed','Dismissed',$kindCounts.dismissed]
      ] as [k, label, count]}
        <button
          class="px-2 py-1 text-[10px] uppercase tracking-wider rounded transition-colors whitespace-nowrap
                 {filter === k ? 'bg-accent-info/15 text-accent-info' : 'text-ink-muted hover:text-ink hover:bg-bg-700/50'}"
          onclick={() => {
            filter = k as typeof filter;
            if (k === 'dismissed' && !showDismissedMode) toggleShowDismissed();
          }}
        >
          {label}
          {#if Number(count) > 0}
            <span class="ml-1 text-[9px] num opacity-80">{count}</span>
          {/if}
        </button>
      {/each}
    </div>

    <!-- Search + priority filter -->
    <div class="px-3 py-2 border-b border-line/60 flex items-center gap-2 shrink-0">
      <input
        type="text"
        placeholder="Search title or body…"
        bind:value={searchQuery}
        class="flex-1 bg-bg-700/60 border border-line rounded px-2 py-1 text-[11px] text-ink placeholder:text-ink-dim"
      />
      <select bind:value={priorityFilter} class="bg-bg-700/60 border border-line rounded px-1.5 py-1 text-[10px] text-ink">
        <option value="all">Any priority</option>
        <option value="critical">Critical</option>
        <option value="high">High</option>
        <option value="medium">Medium</option>
        <option value="low">Low</option>
      </select>
    </div>

    <!-- List -->
    <div class="flex-1 overflow-y-auto">
      {#if $notificationHistory.length === 0}
        <div class="p-6 text-center text-xs text-ink-dim">
          No notifications yet.<br/>
          <span class="text-[10px] text-ink-muted">New ideas, trail breaks, and time stops will appear here.</span>
        </div>
      {:else if filtered.length === 0}
        <div class="p-6 text-center text-xs text-ink-dim">No matches for the current filters.</div>
      {:else}
        {#each grouped as [dk, items]}
          <div class="sticky top-0 z-10 px-3 py-1 bg-bg-800/95 backdrop-blur border-b border-line/40 text-[10px] uppercase tracking-wider text-ink-dim">
            {dayLabel(dk)} · {items.length}
          </div>
          {#each items as n (n.id)}
            {@const createdMs = new Date(n.created_at).getTime()}
            <div class="px-3 py-2.5 border-b border-line/40 group relative
                        {n.dismissed ? 'opacity-60' : ''}
                        {!n.read && !n.dismissed ? 'bg-accent-info/[0.04]' : ''}
                        hover:bg-bg-700/40">
              <div class="flex items-start gap-2">
                <div class="text-lg leading-none pt-0.5">{kindIcon(n.kind)}</div>
                <div class="flex-1 min-w-0">
                  <div class="flex items-baseline gap-1.5 flex-wrap">
                    {#if !n.read && !n.dismissed}
                      <span class="w-1.5 h-1.5 rounded-full {priorityDot(n.priority)}"></span>
                    {/if}
                    <span class="text-[11px] font-semibold text-ink truncate">{n.title}</span>
                    <span class="text-[9px] text-ink-dim ml-auto shrink-0" title={fmtDate(createdMs)}>{fmtRel(createdMs)}</span>
                  </div>
                  {#if n.body}
                    <div class="text-[10px] text-ink-muted mt-0.5 leading-snug">{n.body}</div>
                  {/if}
                  <div class="flex items-center gap-1.5 mt-1.5 flex-wrap">
                    <span class="text-[9px] uppercase tracking-wider text-ink-dim">{kindLabel(n.kind)}</span>
                    <span class="text-[9px] uppercase font-medium
                                 {n.priority === 'critical' ? 'text-accent-bear'
                                  : n.priority === 'high' ? 'text-accent-warn'
                                  : n.priority === 'medium' ? 'text-accent-info'
                                  : 'text-ink-dim'}">{n.priority}</span>
                    {#if n.symbol}
                      <span class="text-[9px] px-1 py-0.5 rounded bg-bg-700 text-ink-muted">{n.symbol}</span>
                    {/if}
                    {#if n.clicked_at}
                      <span class="text-[9px] text-accent-info/80">✓ opened</span>
                    {/if}
                    {#if n.action_taken}
                      <span class="text-[9px] text-accent-bull/80">✓ acted · {n.action_taken}</span>
                    {/if}
                    {#if n.dismissed}
                      <span class="text-[9px] text-ink-dim italic">dismissed</span>
                    {/if}
                    {#if !n.dismissed && n.actions_json?.length}
                      <div class="flex gap-1 ml-auto">
                        {#each n.actions_json.slice(0, 2) as a}
                          <button class="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-bg-700 hover:bg-accent-info/15 text-ink hover:text-accent-info"
                            onclick={() => fireActionOnEntry(n, a)}>{a.label}</button>
                        {/each}
                      </div>
                    {/if}
                    {#if n.href}
                      <button class="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded text-accent-info hover:bg-accent-info/10 {(!n.dismissed && n.actions_json?.length) ? '' : 'ml-auto'}"
                        onclick={() => openHref(n)}>Open →</button>
                    {/if}
                  </div>
                </div>
                {#if n.dismissed}
                  <button
                    class="opacity-0 group-hover:opacity-100 transition-opacity text-ink-dim hover:text-accent-info text-[10px] p-0.5"
                    title="Restore"
                    aria-label="Restore"
                    onclick={() => undismissNotification(n.id)}
                  >↺</button>
                {:else}
                  <button
                    class="opacity-0 group-hover:opacity-100 transition-opacity text-ink-dim hover:text-accent-bear text-[10px] p-0.5"
                    title="Dismiss (kept in DB)"
                    aria-label="Dismiss"
                    onclick={() => dismissNotification(n.id)}
                  >✕</button>
                {/if}
              </div>
            </div>
          {/each}
        {/each}
      {/if}
    </div>

    <!-- Footer -->
    <div class="px-3 py-2 border-t border-line flex items-center gap-2 text-[10px] shrink-0">
      <button
        class="text-ink-muted hover:text-ink disabled:opacity-40"
        disabled={$unreadCount === 0}
        onclick={markAllRead}
      >Mark all read</button>
      <span class="text-ink-dim">·</span>
      <label class="flex items-center gap-1 cursor-pointer text-ink-dim hover:text-ink">
        <input type="checkbox" checked={showDismissedMode} onchange={toggleShowDismissed} />
        <span>Show dismissed</span>
      </label>
      <span class="ml-auto text-ink-dim" title="Notifications sync across all your devices. Dismiss hides them here but keeps them in history so you can review later.">
        {$notificationHistory.length} in history
      </span>
    </div>
  </div>
{/if}

<style>
  .nc-enter { animation: nc-in 220ms cubic-bezier(0.16, 1, 0.3, 1); }
  @keyframes nc-in {
    from { transform: translateX(100%); opacity: 0; }
    to   { transform: translateX(0);    opacity: 1; }
  }
</style>
