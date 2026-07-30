<script lang="ts">
  import { onMount } from 'svelte';
  import { base } from '$app/paths';
  import { settingsApi } from '$lib/api/settings';
  import { notificationPrefs, type SoundName } from '$lib/notifications/prefs';
  import {
    playSoundByName, playTestTone, unlockAudio,
  } from '$lib/notifications/sound';
  import {
    requestDesktopPermission, desktopPermission, desktopSupported,
  } from '$lib/notifications/desktop';
  import { notificationsApi } from '$lib/api/notifications';

  let server = $state<Record<string, unknown>>({});
  let telegramConfigured = $state(false);
  let loading = $state(true);
  let err = $state<string | null>(null);
  let saveStatus = $state<Record<string, 'idle' | 'saving' | 'saved' | 'error'>>({});
  let permission = $state<NotificationPermission>('default');

  // 30-day notification stats
  let notifStats = $state<{ total: number; unread: number; dismissed: number; clicked: number; acted: number } | null>(null);

  async function refresh() {
    loading = true;
    try {
      const r = await settingsApi.get();
      server = r.settings || {};
      telegramConfigured = r.telegram_configured;
      err = null;
    } catch (e) {
      const msg = (e as Error).message || '';
      if (msg.includes('404') || msg.includes('Not Found')) {
        err = 'Server has not been restarted with the new /api/settings endpoint. Kill the UI server (PID from `lsof -i :3737`) and restart it — then reload this page.';
      } else {
        err = msg;
      }
    } finally {
      loading = false;
    }
  }

  async function loadStats() {
    try {
      const s = await notificationsApi.stats(30);
      notifStats = { total: s.total, unread: s.unread, dismissed: s.dismissed, clicked: s.clicked, acted: s.acted };
    } catch { /* ignore */ }
  }

  onMount(async () => {
    if (desktopSupported()) permission = desktopPermission();
    await refresh();
    loadStats();
  });

  async function saveServer(key: string, value: unknown) {
    saveStatus = { ...saveStatus, [key]: 'saving' };
    try {
      await settingsApi.set({ [key]: value });
      server = { ...server, [key]: value };
      saveStatus = { ...saveStatus, [key]: 'saved' };
      setTimeout(() => { saveStatus = { ...saveStatus, [key]: 'idle' }; }, 1200);
    } catch (e) {
      saveStatus = { ...saveStatus, [key]: 'error' };
      console.warn('settings save failed', e);
    }
  }

  const boolSetting = (k: string, dflt = false): boolean => {
    const v = server[k];
    return typeof v === 'boolean' ? v : dflt;
  };

  // Notification prefs actions
  function toggleSound() {
    unlockAudio();
    notificationPrefs.update((p) => ({ ...p, sound: !p.sound }));
  }
  async function toggleDesktop() {
    const cur = $notificationPrefs.desktop;
    if (!cur && permission !== 'granted') permission = await requestDesktopPermission();
    notificationPrefs.update((p) => ({ ...p, desktop: !cur }));
  }
  function toggleDnd() {
    notificationPrefs.update((p) => ({ ...p, dnd: !p.dnd }));
  }
  function setVolume(v: number) { notificationPrefs.update((p) => ({ ...p, volume: v })); }
  function setSoundChoice(level: 'critical' | 'high' | 'medium' | 'low', name: SoundName) {
    notificationPrefs.update((p) => ({ ...p, soundChoice: { ...p.soundChoice, [level]: name } }));
    unlockAudio();
    playSoundByName(name);
  }
  function setRepeats(n: number) {
    notificationPrefs.update((p) => ({ ...p, soundRepeats: n }));
  }
  function toggleType(k: keyof typeof $notificationPrefs.typeMute) {
    notificationPrefs.update((p) => ({ ...p, typeMute: { ...p.typeMute, [k]: !p.typeMute[k] } }));
  }

  // Derived toggle states
  let autoSendOn = $derived(boolSetting('telegram.autoSendNewIdeas'));
  let dndOn = $derived($notificationPrefs.dnd);
  let soundOn = $derived($notificationPrefs.sound);
  let desktopOn = $derived($notificationPrefs.desktop && permission === 'granted');

  const SOUND_OPTIONS: { name: SoundName; label: string; note: string }[] = [
    { name: 'chime', label: 'Chime',  note: 'bell major triad (default)' },
    { name: 'beep',  label: 'Beep',   note: 'classic 2-note beep-beep' },
    { name: 'ding',  label: 'Ding',   note: 'single crisp ding' },
    { name: 'alert', label: 'Alert',  note: 'urgent 3-note ascending' },
    { name: 'pop',   label: 'Pop',    note: 'short pop' },
    { name: 'soft',  label: 'Soft',   note: 'gentle tap' },
    { name: 'synth', label: 'Synth',  note: 'live Web Audio (legacy)' },
  ];
</script>

<div class="max-w-4xl mx-auto px-4 py-6 space-y-6">
  <div class="flex items-baseline gap-3">
    <h1 class="text-xl font-semibold">Settings</h1>
    <span class="text-[11px] text-ink-dim">everything in one place</span>
    {#if loading}<span class="ml-auto text-[10px] text-ink-dim">loading…</span>{/if}
  </div>

  {#if err}
    <div class="card card-pad text-[11px] text-accent-bear">error: {err}</div>
  {/if}

  <!-- ═══════════════════════ TELEGRAM ═══════════════════════ -->
  <section class="card">
    <div class="px-4 py-3 border-b border-line flex items-center gap-2">
      <h2 class="text-sm font-semibold uppercase tracking-wider text-ink">Telegram</h2>
      {#if !telegramConfigured}
        <span class="text-[10px] px-2 py-0.5 rounded bg-accent-bear/15 text-accent-bear uppercase tracking-wider">not configured</span>
      {:else}
        <span class="text-[10px] px-2 py-0.5 rounded bg-accent-bull/15 text-accent-bull uppercase tracking-wider">ready</span>
      {/if}
    </div>
    <div class="p-4 space-y-3">
      <div class="flex items-start justify-between gap-4">
        <div class="flex-1">
          <div class="text-sm font-semibold text-ink">Auto-send new ideas</div>
          <div class="text-[11px] text-ink-muted mt-0.5 max-w-lg leading-relaxed">
            When on, every new idea emitted by the scanner is delivered to your
            configured Telegram chat automatically — no need to click "Send" in the
            dashboard. Manual "Send to Telegram" and "Resend" buttons in the Ideas UI
            keep working exactly as before.
          </div>
          <div class="text-[10px] text-ink-dim mt-1 italic">
            Global setting — takes effect on all clients immediately. Server-side so it
            works even with no browser open.
          </div>
          {#if !telegramConfigured}
            <div class="text-[10px] text-accent-warn mt-1.5">
              ⚠ Telegram not configured — set <span class="num">TELEGRAM_BOT_TOKEN</span> and <span class="num">TELEGRAM_DEFAULT_CHAT_ID</span> in <span class="num">ui/.env</span>. You can still enable the toggle now; it'll take effect after config is in place.
            </div>
          {/if}
        </div>
        <!-- Custom pill toggle — bigger, clearer states -->
        <button
          class="shrink-0 relative inline-flex items-center h-8 w-14 rounded-full transition-all border-2
                 {autoSendOn ? 'bg-accent-bull/25 border-accent-bull' : 'bg-bg-700 border-line'}"
          onclick={() => saveServer('telegram.autoSendNewIdeas', !autoSendOn)}
          aria-label="Toggle auto-send new ideas"
          aria-pressed={autoSendOn}
        >
          <span class="absolute h-5 w-5 rounded-full shadow-lg transition-transform
                       {autoSendOn ? 'left-[calc(100%-1.55rem)] bg-accent-bull' : 'left-1 bg-ink-dim'}"></span>
          <span class="absolute text-[9px] uppercase font-bold tracking-wider
                       {autoSendOn ? 'left-2 text-accent-bull' : 'right-2 text-ink-dim'}">
            {autoSendOn ? 'ON' : 'OFF'}
          </span>
        </button>
      </div>
      {#if saveStatus['telegram.autoSendNewIdeas'] === 'saving'}
        <div class="text-[10px] text-ink-dim">saving…</div>
      {:else if saveStatus['telegram.autoSendNewIdeas'] === 'saved'}
        <div class="text-[10px] text-accent-bull">✓ saved · applies immediately</div>
      {:else if saveStatus['telegram.autoSendNewIdeas'] === 'error'}
        <div class="text-[10px] text-accent-bear">save failed — is the server running with the new /api/settings endpoint?</div>
      {/if}
    </div>
  </section>

  <!-- ═══════════════════════ NOTIFICATIONS ═══════════════════════ -->
  <section class="card">
    <div class="px-4 py-3 border-b border-line flex items-center gap-2">
      <h2 class="text-sm font-semibold uppercase tracking-wider text-ink">Notifications</h2>
      <span class="text-[10px] text-ink-dim">saved on this browser</span>
      {#if notifStats}
        <span class="ml-auto text-[10px] text-ink-dim num">
          last 30 days: {notifStats.total} total · {notifStats.unread} unread · {notifStats.dismissed} dismissed
        </span>
      {/if}
    </div>
    <div class="p-4 space-y-4">

      <!-- Do Not Disturb -->
      <div class="flex items-center justify-between">
        <div>
          <div class="text-sm text-ink font-medium">Do Not Disturb</div>
          <div class="text-[11px] text-ink-muted">Silence sound + desktop + toast. History still records.</div>
        </div>
        <button
          class="shrink-0 relative inline-flex items-center h-8 w-14 rounded-full transition-all border-2
                 {dndOn ? 'bg-accent-bear/25 border-accent-bear' : 'bg-bg-700 border-line'}"
          onclick={toggleDnd}
          aria-label="Toggle DND"
          aria-pressed={dndOn}
        >
          <span class="absolute h-5 w-5 rounded-full shadow-lg transition-transform
                       {dndOn ? 'left-[calc(100%-1.55rem)] bg-accent-bear' : 'left-1 bg-ink-dim'}"></span>
          <span class="absolute text-[9px] uppercase font-bold tracking-wider
                       {dndOn ? 'left-2 text-accent-bear' : 'right-2 text-ink-dim'}">
            {dndOn ? 'ON' : 'OFF'}
          </span>
        </button>
      </div>

      <!-- Sound master -->
      <div class="border-t border-line/40 pt-3 space-y-2">
        <div class="flex items-center justify-between">
          <div>
            <div class="text-sm text-ink font-medium">Sound</div>
            <div class="text-[11px] text-ink-muted">Uses OS audio pipeline — genuinely loud.</div>
          </div>
          <button
            class="shrink-0 relative inline-flex items-center h-8 w-14 rounded-full transition-all border-2
                   {soundOn ? 'bg-accent-bull/25 border-accent-bull' : 'bg-bg-700 border-line'}"
            onclick={toggleSound}
            aria-label="Toggle sound"
            aria-pressed={soundOn}
          >
            <span class="absolute h-5 w-5 rounded-full shadow-lg transition-transform
                         {soundOn ? 'left-[calc(100%-1.55rem)] bg-accent-bull' : 'left-1 bg-ink-dim'}"></span>
            <span class="absolute text-[9px] uppercase font-bold tracking-wider
                         {soundOn ? 'left-2 text-accent-bull' : 'right-2 text-ink-dim'}">
              {soundOn ? 'ON' : 'OFF'}
            </span>
          </button>
        </div>

        <div class="flex items-center gap-3 text-[11px]">
          <span class="text-ink-muted w-16">Volume</span>
          <input type="range" min="0" max="1" step="0.05" value={$notificationPrefs.volume}
                 oninput={(e) => setVolume(Number((e.target as HTMLInputElement).value))}
                 class="flex-1" />
          <span class="num text-ink w-10 text-right">{Math.round($notificationPrefs.volume * 100)}%</span>
          <button class="px-2 py-1 text-[10px] rounded bg-bg-700 text-ink hover:text-accent-info"
                  onclick={() => { unlockAudio(); playTestTone(); }}>Test</button>
        </div>

        <div class="flex items-center gap-2 text-[11px]">
          <span class="text-ink-muted w-16">Repeat</span>
          {#each [1, 2, 3] as n}
            <button
              class="px-2.5 py-1 text-[11px] rounded {$notificationPrefs.soundRepeats === n ? 'bg-accent-info/20 text-accent-info' : 'bg-bg-700 text-ink-muted hover:text-ink'}"
              onclick={() => setRepeats(n)}
            >{n}× plays</button>
          {/each}
        </div>
      </div>

      <!-- Sound per priority -->
      <div class="border-t border-line/40 pt-3">
        <div class="text-sm text-ink font-medium mb-2">Sound per priority</div>
        <div class="grid grid-cols-1 gap-2">
          {#each [
            ['critical','Critical', 'Trail-break — highest urgency'],
            ['high','High', 'New idea, time-stop, partial-book'],
            ['medium','Medium', 'Medium-confidence signals'],
            ['low','Low', 'Info / background events']
          ] as [key, label, hint]}
            <div class="grid grid-cols-[100px_1fr_auto] items-center gap-2 py-1.5 border-b border-line/30 last:border-0">
              <div>
                <div class="text-[12px] text-ink font-medium">{label}</div>
                <div class="text-[10px] text-ink-dim">{hint}</div>
              </div>
              <select
                class="bg-bg-700/60 border border-line rounded px-2 py-1 text-[11px] text-ink"
                value={$notificationPrefs.soundChoice[key as 'critical'|'high'|'medium'|'low']}
                onchange={(e) => setSoundChoice(key as 'critical'|'high'|'medium'|'low', (e.target as HTMLSelectElement).value as SoundName)}
              >
                {#each SOUND_OPTIONS as opt}
                  <option value={opt.name}>{opt.label} — {opt.note}</option>
                {/each}
              </select>
              <button
                class="px-2 py-1 text-[10px] rounded bg-bg-700 text-ink hover:text-accent-info"
                onclick={() => { unlockAudio(); playSoundByName($notificationPrefs.soundChoice[key as 'critical'|'high'|'medium'|'low']); }}
              >▶</button>
            </div>
          {/each}
        </div>
      </div>

      <!-- Desktop -->
      <div class="border-t border-line/40 pt-3">
        <div class="flex items-center justify-between">
          <div>
            <div class="text-sm text-ink font-medium">Desktop notifications</div>
            <div class="text-[11px] text-ink-muted">
              OS-level toasts — works even when the tab is hidden or the browser is minimized.
              {#if permission === 'denied'}<span class="text-accent-bear ml-1">Blocked by browser — check site permissions.</span>{/if}
            </div>
          </div>
          <button
            class="shrink-0 relative inline-flex items-center h-8 w-14 rounded-full transition-all border-2
                   {desktopOn ? 'bg-accent-bull/25 border-accent-bull' : 'bg-bg-700 border-line'}
                   {permission === 'denied' ? 'opacity-50 cursor-not-allowed' : ''}"
            onclick={toggleDesktop}
            disabled={permission === 'denied'}
            aria-label="Toggle desktop notifications"
            aria-pressed={desktopOn}
          >
            <span class="absolute h-5 w-5 rounded-full shadow-lg transition-transform
                         {desktopOn ? 'left-[calc(100%-1.55rem)] bg-accent-bull' : 'left-1 bg-ink-dim'}"></span>
            <span class="absolute text-[9px] uppercase font-bold tracking-wider
                         {desktopOn ? 'left-2 text-accent-bull' : 'right-2 text-ink-dim'}">
              {desktopOn ? 'ON' : 'OFF'}
            </span>
          </button>
        </div>
      </div>

      <!-- Per-type notify — positive semantics: checked = notify me -->
      <div class="border-t border-line/40 pt-3">
        <div class="text-sm text-ink font-medium mb-1">Notify me about</div>
        <div class="text-[11px] text-ink-muted mb-2">
          Check each event type you want to hear about. Unchecked = <strong>muted</strong> (silent — still recorded to Postgres history for later review).
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {#each [
            ['idea','New ideas','💡','fresh signals from the scanner'],
            ['idea_timestop','Time stops','⏱','20-min elapsed with no progress'],
            ['idea_trail_break','Trail breaks','📉','5m EMA21 crossed against direction'],
            ['idea_partial_book','Partial books','💰','+20% MFE reached — consider booking'],
            ['idea_thesis_invalidated','Thesis invalidated','⚠','entry FVG/OB flipped to filled/broken — trade auto-dismissed'],
            ['idea_oi_flip','OI flipped','↔','OI reloading against trade direction for 2 consecutive scans — consider exit']
          ] as [k, label, icon, hint]}
            {@const muted = $notificationPrefs.typeMute[k as keyof typeof $notificationPrefs.typeMute]}
            {@const notify = !muted}
            <label class="flex items-center gap-2.5 text-[11px] cursor-pointer py-2 px-2.5 rounded border transition-colors
                          {notify ? 'border-accent-bull/30 bg-accent-bull/5 hover:bg-accent-bull/10'
                                 : 'border-line bg-bg-700/20 hover:bg-bg-700/40'}">
              <input
                type="checkbox"
                checked={notify}
                onchange={() => toggleType(k as keyof typeof $notificationPrefs.typeMute)}
                class="accent-accent-bull"
              />
              <span class="text-base">{icon}</span>
              <div class="flex-1 min-w-0">
                <div class="text-ink font-medium">{label}</div>
                <div class="text-[10px] text-ink-dim leading-tight">{hint}</div>
              </div>
              <span class="text-[9px] uppercase font-semibold shrink-0
                           {notify ? 'text-accent-bull' : 'text-ink-dim'}">
                {notify ? 'notify' : 'muted'}
              </span>
            </label>
          {/each}
        </div>
      </div>
    </div>
  </section>

  <!-- ═══════════════════════ HISTORY ═══════════════════════ -->
  <section class="card">
    <div class="px-4 py-3 border-b border-line flex items-center gap-2">
      <h2 class="text-sm font-semibold uppercase tracking-wider text-ink">Notification History</h2>
      <span class="text-[10px] text-ink-dim">synced across all your devices</span>
    </div>
    <div class="p-4 text-[11px] text-ink-muted leading-relaxed">
      Every alert is stored permanently — dismiss hides an item but keeps it in history so you can review later.
      All your devices see the same list. Open the <span class="text-accent-info">🔔 bell</span> in the nav bar to browse it.
      {#if notifStats}
        <div class="mt-2 grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
          <div class="rounded bg-bg-700/40 px-2 py-2">
            <div class="text-[9px] text-ink-dim uppercase">Total</div>
            <div class="num text-lg text-ink">{notifStats.total}</div>
          </div>
          <div class="rounded bg-bg-700/40 px-2 py-2">
            <div class="text-[9px] text-ink-dim uppercase">Unread</div>
            <div class="num text-lg {notifStats.unread > 0 ? 'text-accent-warn' : 'text-ink'}">{notifStats.unread}</div>
          </div>
          <div class="rounded bg-bg-700/40 px-2 py-2">
            <div class="text-[9px] text-ink-dim uppercase">Clicked</div>
            <div class="num text-lg text-accent-info">{notifStats.clicked}</div>
          </div>
          <div class="rounded bg-bg-700/40 px-2 py-2">
            <div class="text-[9px] text-ink-dim uppercase">Acted</div>
            <div class="num text-lg text-accent-bull">{notifStats.acted}</div>
          </div>
          <div class="rounded bg-bg-700/40 px-2 py-2">
            <div class="text-[9px] text-ink-dim uppercase">Dismissed</div>
            <div class="num text-lg text-ink-muted">{notifStats.dismissed}</div>
          </div>
        </div>
      {/if}
    </div>
  </section>

  <div class="text-[10px] text-ink-dim text-center py-4">
    <a href="{base}/" class="hover:text-ink">← back to dashboard</a>
  </div>
</div>
