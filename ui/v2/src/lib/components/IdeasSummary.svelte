<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { base } from '$app/paths';
  import { market } from '$lib/api/market';
  import { fmtNum, fmtPct, fmtCompact } from '$lib/format';
  import { legSymbolToUrlSym } from '$lib/api/idea_helpers';
  import RefreshTimer from './RefreshTimer.svelte';
  import NotificationGear from './NotificationGear.svelte';
  import PlaceTradeButton from './PlaceTradeButton.svelte';
  import { marketStatus } from '$lib/stores/marketHours';
  import type { Idea } from '$lib/api/types';

  let ideas: Idea[] = $state([]);
  let err = $state<string | null>(null);
  let lastAt = $state<number | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;
  let sending: Record<number, boolean> = $state({});
  let actionBusy: Record<number, boolean> = $state({});
  let autoLabelBusy: Record<number, boolean> = $state({});
  let expanded: Record<number, boolean> = $state({});
  let toast = $state<{ kind: 'ok' | 'err'; msg: string } | null>(null);
  // V2: when on, fetches all idea statuses (not just open) so user can
  // auto-label dismissed/closed ideas they didn't take.
  let showClosed = $state(false);
  const POLL_MS = 20_000;

  // Priority filter — multi-select. Empty set = show all. Persisted in
  // localStorage so the user's preference survives navigation/refresh.
  type ConfKey = 'High' | 'Medium' | 'Low';
  const ALL_LEVELS: ConfKey[] = ['High', 'Medium', 'Low'];
  let selectedLevels: Set<ConfKey> = $state(new Set());

  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem('ideas.priorityFilter');
      if (raw) {
        const arr = JSON.parse(raw) as ConfKey[];
        selectedLevels = new Set(arr.filter((l) => ALL_LEVELS.includes(l)));
      }
    } catch { /* ignore corrupt prefs */ }
  }

  function toggleLevel(l: ConfKey) {
    const next = new Set(selectedLevels);
    if (next.has(l)) next.delete(l); else next.add(l);
    selectedLevels = next;
    try { window.localStorage.setItem('ideas.priorityFilter', JSON.stringify([...next])); } catch { /* ignore */ }
  }
  function clearLevels() {
    selectedLevels = new Set();
    try { window.localStorage.removeItem('ideas.priorityFilter'); } catch { /* ignore */ }
  }

  // Lot sizes per underlying (contract quantities per lot). Used to compute
  // 1-lot rupee invest / target-profit / SL-loss on the tile.
  const LOT_SIZE: Record<string, number> = { NIFTY: 65, BANKNIFTY: 30, SENSEX: 20 };
  function lotSizeFor(symbol: string | undefined): number {
    if (!symbol) return 0;
    const s = symbol.replace(/^(NSE|BSE):/, '').toUpperCase();
    return LOT_SIZE[s] ?? 0;
  }
  function fmtInr(n: number | null | undefined): string {
    if (n == null || !Number.isFinite(n)) return '—';
    const a = Math.abs(n);
    if (a >= 1e7) return '₹' + (n / 1e7).toFixed(2) + 'Cr';
    if (a >= 1e5) return '₹' + (n / 1e5).toFixed(2) + 'L';
    if (a >= 1e3) return '₹' + (n / 1e3).toFixed(1) + 'K';
    return '₹' + Math.round(n).toLocaleString('en-IN');
  }

  async function load() {
    try {
      // Default: show BOTH untaken (open) AND taken but not yet resolved
      // (followed) ideas — so "I took this" doesn't make the trade disappear.
      // showClosed also pulls in hit_t1 / hit_t2 / hit_stop / dismissed.
      const r = showClosed ? await market.ideas() : await market.ideas('open,followed');
      ideas = r.ideas || [];
      lastAt = Date.now();
      err = null;
    } catch (e) { err = (e as Error).message; }
  }
  $effect(() => { showClosed; load(); });

  onMount(() => {
    load();
    pollTimer = setInterval(() => { if ($marketStatus.open) load(); }, POLL_MS);
  });
  onDestroy(() => clearInterval(pollTimer));

  function shortSym(s: string | undefined): string {
    return s ? s.replace(/^(NSE|BSE):/, '') : '';
  }
  function isCe(i: Idea): boolean { return i.trade_type === 'CE_buy'; }

  // Created time → "Today 14:35" / "Yesterday 14:35" / "21 Jun 14:35".
  // Uses IST throughout since the scanner timestamps are IST-relative.
  function fmtCreated(iso: string | undefined): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' };
    const time = d.toLocaleTimeString('en-IN', opts);
    // Compare yyyy-mm-dd in IST so day boundaries are correct.
    const istDay = (x: Date) => {
      const offs = 5.5 * 3600 * 1000;
      return new Date(x.getTime() + offs).toISOString().slice(0, 10);
    };
    const today = istDay(new Date());
    const that = istDay(d);
    if (that === today) return `Today ${time}`;
    const y = new Date(Date.now() - 86400 * 1000);
    if (istDay(y) === that) return `Yest ${time}`;
    const dateLabel = d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
    return `${dateLabel} ${time}`;
  }

  // Filter applied to the visible list. Selected = empty ⇒ show all.
  let visibleIdeas = $derived.by(() => {
    if (selectedLevels.size === 0) return ideas;
    return ideas.filter((i) => selectedLevels.has((i.confidence as ConfKey) ?? 'Low'));
  });

  // Pill counts based on the unfiltered set (so user always sees the total).
  let levelCounts = $derived.by(() => {
    const m: Record<ConfKey, number> = { High: 0, Medium: 0, Low: 0 };
    for (const i of ideas) {
      const k = (i.confidence as ConfKey) ?? 'Low';
      if (m[k] != null) m[k]++; else m.Low++;
    }
    return m;
  });

  let counts = $derived.by(() => {
    const bull = visibleIdeas.filter(isCe).length;
    const bear = visibleIdeas.filter((i) => i.trade_type === 'PE_buy').length;
    return { bull, bear, total: visibleIdeas.length };
  });

  function strikeHref(idea: Idea): string | null {
    const leg = idea.leg_symbol;
    if (!leg) return null;
    const sym = legSymbolToUrlSym(leg);
    return sym ? `${base}/strike/${encodeURIComponent(sym)}` : null;
  }

  async function sendTelegram(idea: Idea, confirm = false) {
    sending = { ...sending, [idea.id]: true };
    try {
      const r = await fetch(`/api/ideas/${idea.id}/send-telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm })
      });
      if (r.status === 409) {
        const j = await r.json();
        if (window.confirm(`Already sent ${j.count}× (last ${new Date(j.sentAt).toLocaleString('en-IN')}). Send again?`)) {
          return sendTelegram(idea, true);
        }
        return;
      }
      if (!r.ok) {
        const t = await r.text();
        toast = { kind: 'err', msg: t.slice(0, 120) };
      } else {
        const j = await r.json();
        toast = { kind: 'ok', msg: `Sent to Telegram · ${j.count}× total` };
        idea.telegram_send_count = (idea.telegram_send_count || 0) + 1;
        idea.telegram_sent_at = j.sent_at;
        ideas = ideas;
      }
    } catch (e) {
      toast = { kind: 'err', msg: (e as Error).message };
    } finally {
      sending = { ...sending, [idea.id]: false };
      setTimeout(() => (toast = null), 3500);
    }
  }

  async function setStatus(idea: Idea, status: string) {
    actionBusy = { ...actionBusy, [idea.id]: true };
    try {
      const r = await fetch(`/api/ideas/${idea.id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      if (!r.ok) throw new Error(await r.text());
      // When showing closed ideas, keep the card visible (its status badge updates).
      if (showClosed) {
        const r2 = await fetch(`/api/ideas`);
        if (r2.ok) ideas = (await r2.json()).ideas || [];
      } else {
        ideas = ideas.filter((i) => i.id !== idea.id);
      }
      toast = { kind: 'ok', msg: `${status.replace('_', ' ')} ✓` };
    } catch (e) {
      toast = { kind: 'err', msg: (e as Error).message };
    } finally {
      actionBusy = { ...actionBusy, [idea.id]: false };
      setTimeout(() => (toast = null), 3500);
    }
  }

  // V2: trigger the auto-outcome labeler for a single idea.
  // Disabled for ideas created < 1h ago (no useful 1m data yet).
  async function runAutoLabel(idea: Idea) {
    autoLabelBusy = { ...autoLabelBusy, [idea.id]: true };
    try {
      const r = await fetch(`/api/ideas/${idea.id}/auto-label`, { method: 'POST' });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
      // Merge the updated auto_label_* fields back into the local list
      ideas = ideas.map((i) => (i.id === idea.id ? { ...i, ...j.idea } : i));
      toast = { kind: 'ok', msg: `Auto-labelled: ${j.result.status.replace('_', ' ')}` };
    } catch (e) {
      toast = { kind: 'err', msg: `Auto-label failed: ${(e as Error).message}` };
    } finally {
      autoLabelBusy = { ...autoLabelBusy, [idea.id]: false };
      setTimeout(() => (toast = null), 4500);
    }
  }
  function autoLabelEligible(idea: Idea): boolean {
    if (!idea.created_at) return false;
    return Date.now() - new Date(idea.created_at).getTime() >= 60 * 60 * 1000;
  }
  function autoLabelOutcomeColor(s: string | null | undefined): string {
    if (s === 'hit_t1' || s === 'hit_t2') return 'text-accent-bull';
    if (s === 'hit_sl') return 'text-accent-bear';
    return 'text-ink-muted';
  }
  function autoLabelOutcomeLabel(s: string | null | undefined): string {
    if (s === 'hit_t1') return 'Hit T1';
    if (s === 'hit_t2') return 'Hit T2';
    if (s === 'hit_sl') return 'Hit SL';
    if (s === 'expired') return 'Expired (no terminal)';
    if (s === 'never_triggered') return 'Never triggered';
    return s || '—';
  }
  function fmtTime(iso: string | null | undefined): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
  }
  function fmtRupee(v: number | null | undefined): string {
    if (v == null) return '—';
    return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
  }
</script>

<!-- flex column so the inner list can flex-1 and fill whatever vertical
     space the parent grid cell allocates (dashboard stretches this card
     to match the taller left column). -->
<div class="card card-pad flex flex-col h-full min-h-0">
  <div class="flex items-center justify-between mb-2">
    <div class="text-xs uppercase tracking-wider text-ink-muted">Open Ideas</div>
    <div class="flex items-center gap-2 text-[10px]">
      <NotificationGear />
      <span class="pill pill-bull">{counts.bull} CE</span>
      <span class="pill pill-bear">{counts.bear} PE</span>
    </div>
  </div>
  <div class="mb-3 flex items-center justify-between gap-2 flex-wrap">
    <div class="flex items-center gap-3">
      <RefreshTimer {lastAt} intervalMs={POLL_MS} />
      <!-- V2: show closed ideas so user can auto-label trades they didn't take -->
      <label class="flex items-center gap-1.5 cursor-pointer text-[10px] text-ink-muted hover:text-ink select-none"
             title="Include dismissed / closed ideas so you can run the auto-outcome labeler on them">
        <input type="checkbox" bind:checked={showClosed}
               class="w-3 h-3 accent-accent-info" />
        Show closed
      </label>
    </div>
    <!-- Priority filter chips -->
    {#if ideas.length}
      <div class="inline-flex items-center gap-1">
        <span class="text-[10px] uppercase tracking-wider text-ink-dim mr-1">Priority</span>
        {#each ALL_LEVELS as lvl}
          {@const active = selectedLevels.has(lvl)}
          {@const n = levelCounts[lvl]}
          {@const tone = lvl === 'High' ? 'bull' : lvl === 'Medium' ? 'warn' : 'neutral'}
          {@const activeCls = tone === 'bull'
            ? 'bg-accent-bull/20 text-accent-bull border-accent-bull/40'
            : tone === 'warn'
              ? 'bg-accent-warn/20 text-accent-warn border-accent-warn/40'
              : 'bg-accent-neutral/20 text-ink border-accent-neutral/40'}
          {@const idleCls = n === 0
            ? 'bg-bg-700/40 text-ink-dim/60 border-line/40 cursor-not-allowed'
            : 'bg-bg-700/60 text-ink-muted border-line hover:text-ink hover:bg-bg-700'}
          <button
            type="button"
            class={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-medium border transition-colors ${active ? activeCls : idleCls}`}
            disabled={n === 0 && !active}
            onclick={() => toggleLevel(lvl)}
            title={active ? `Hide ${lvl} priority ideas` : `Show only ${lvl} priority ideas`}
          >
            <span class={`h-1.5 w-1.5 rounded-full ${tone === 'bull' ? 'bg-accent-bull' : tone === 'warn' ? 'bg-accent-warn' : 'bg-accent-neutral'}`}></span>
            {lvl}
            <span class="num opacity-70">{n}</span>
          </button>
        {/each}
        {#if selectedLevels.size > 0}
          <button
            type="button"
            class="text-[10px] text-ink-dim hover:text-ink ml-0.5"
            onclick={clearLevels}
            title="Clear filter — show all"
          >clear</button>
        {/if}
      </div>
    {/if}
  </div>

  {#if err}
    <div class="text-[11px] text-accent-bear">{err}</div>
  {:else if !ideas.length}
    <div class="text-xs text-ink-dim text-center py-6">no open ideas — scanner runs every 5m during market hours</div>
  {:else if !visibleIdeas.length}
    <div class="text-xs text-ink-dim text-center py-6">
      no ideas match the priority filter
      <button class="ml-1 text-accent-info hover:underline" onclick={clearLevels}>show all</button>
    </div>
  {:else}
    <div class="space-y-3 flex-1 min-h-0 overflow-y-auto pr-1">
      {#each visibleIdeas as idea (idea.id)}
        {@const ce = isCe(idea)}
        {@const sym = shortSym(idea.symbol)}
        {@const href = strikeHref(idea)}
        {@const prem = idea.enrichment?.premium}
        {@const adj = idea.enrichment?.confidenceAdjustments || []}
        {@const ivR = idea.enrichment?.ivRegime}
        {@const mp = idea.enrichment?.maxPain}
        {@const pcrV = idea.enrichment?.pcr}
        {@const thetaPctDay = idea.enrichment?.thetaPctPerDay}
        {@const isExp = expanded[idea.id]}
        {@const sentCount = idea.telegram_send_count || 0}
        {@const createdLabel = fmtCreated(idea.created_at || idea.ist_time)}
        {@const isTaken = idea.status === 'followed'}
        <div class={`rounded-lg border ${isTaken ? 'border-accent-info/50 bg-accent-info/[0.06] ring-1 ring-accent-info/25'
                                                : ce ? 'border-accent-bull/25 bg-accent-bull/[0.04]'
                                                     : 'border-accent-bear/25 bg-accent-bear/[0.04]'} overflow-hidden`}>
          <!-- Header row: side dot + symbol + confidence + send + details -->
          <div class="flex items-center flex-wrap gap-x-2 gap-y-1 px-3 py-2 border-b border-line/40">
            <span class={`h-2.5 w-2.5 rounded-full shrink-0 ${ce ? 'bg-accent-bull' : 'bg-accent-bear'}`}></span>
            {#if href}
              <a class="text-[13px] font-semibold flex items-center gap-1.5 hover:text-accent-info" {href}>
                <span class="text-ink">{sym}</span>
                <span class={ce ? 'text-accent-bull' : 'text-accent-bear'}>{ce ? 'CE' : 'PE'}</span>
                {#if idea.strike != null}<span class="num text-ink">{fmtNum(idea.strike, 0)}</span>{/if}
              </a>
            {:else}
              <span class="text-[13px] font-semibold flex items-center gap-1.5">
                <span class="text-ink">{sym}</span>
                <span class={ce ? 'text-accent-bull' : 'text-accent-bear'}>{ce ? 'CE' : 'PE'}</span>
                {#if idea.strike != null}<span class="num text-ink">{fmtNum(idea.strike, 0)}</span>{/if}
              </span>
            {/if}
            {#if idea.confidence}
              <span class={`pill text-[9px] ${idea.confidence === 'High' ? 'pill-bull' : idea.confidence === 'Medium' ? 'pill-warn' : 'pill-neutral'}`}>{idea.confidence}</span>
            {/if}
            {#if idea.status === 'followed'}
              <span class="pill text-[9px] bg-accent-info/20 text-accent-info uppercase tracking-wider font-semibold" title="You marked this idea as taken. It stays here until you close it (Hit T1/T2/SL) or dismiss it.">
                ✓ Taken
              </span>
            {/if}
            {#if createdLabel}
              <span class="text-[10px] text-ink-dim num inline-flex items-center gap-1" title={`Created at ${idea.created_at || idea.ist_time}`}>
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                {createdLabel}
              </span>
            {/if}

            <!-- Send to Telegram button: clear text + dynamic state -->
            <div class="ml-auto flex items-center gap-1.5">
              <!-- ⚡ Place trade button (only for open + followed ideas; auto-hidden
                   when the auto-trade config disables the symbol / master). -->
              {#if idea.status === 'open' || idea.status === 'followed'}
                <PlaceTradeButton {idea} size="md" />
              {/if}
              <button
                class={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors disabled:opacity-50
                  ${sentCount > 0
                    ? 'bg-bg-700 text-ink-muted hover:bg-bg-600 border border-line'
                    : 'bg-accent-info/15 text-accent-info hover:bg-accent-info/25 border border-accent-info/30'}`}
                disabled={sending[idea.id]}
                onclick={() => sendTelegram(idea)}
                title={sentCount > 0 ? `Already sent ${sentCount}× — click to send again (will confirm)` : 'Send this idea to Telegram'}
              >
                {#if sending[idea.id]}
                  <svg class="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none">
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/>
                    <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"/>
                  </svg>
                  sending…
                {:else if sentCount > 0}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M20 6L9 17l-5-5"/></svg>
                  Sent {sentCount}× · Resend
                {:else}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/></svg>
                  Telegram
                {/if}
              </button>
              <button
                class="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] text-ink-muted hover:text-ink hover:bg-bg-700/60 border border-line"
                onclick={() => (expanded[idea.id] = !isExp)}
                title={isExp ? 'Hide details' : 'Show full details'}
              >
                {isExp ? 'Hide' : 'Details'}
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"
                     style={`transition: transform 200ms; transform: rotate(${isExp ? 180 : 0}deg);`}>
                  <path d="M6 9l6 6 6-6"/>
                </svg>
              </button>
            </div>
          </div>

          <!-- Premium quad: entry / T1 / T2 / stop. Under each price, the
               1-lot rupee amount (invest at entry, profit at targets, loss
               at SL). SL also carries its own -% loss line to mirror T1/T2. -->
          {#if prem}
            {@const lot = lotSizeFor(idea.symbol)}
            {@const invest = lot > 0 ? prem.entry * lot : null}
            {@const t1Profit = lot > 0 && prem.target_1 != null ? (prem.target_1 - prem.entry) * lot : null}
            {@const t2Profit = lot > 0 && prem.target_2 != null ? (prem.target_2 - prem.entry) * lot : null}
            {@const slLoss = lot > 0 && prem.stop != null ? (prem.entry - prem.stop) * lot : null}
            {@const slPct = prem.stop != null && prem.entry ? ((prem.stop - prem.entry) / prem.entry) * 100 : null}
            <div class="grid grid-cols-4 divide-x divide-line/30">
              <div class="px-2 py-2 text-center" title="Invest = entry premium × {lot} qty (1 lot)">
                <div class="text-[9px] uppercase text-ink-dim tracking-wider">Entry</div>
                <div class="num text-[13px] text-ink font-medium">₹{fmtNum(prem.entry, 1)}</div>
                {#if invest != null}
                  <div class="text-[9px] text-ink-muted num" title="1 lot × {lot}">{fmtInr(invest)}</div>
                {/if}
              </div>
              <div class="px-2 py-2 text-center" title="Profit at T1 for 1 lot ({lot} qty)">
                <div class="text-[9px] uppercase text-ink-dim tracking-wider">Target 1</div>
                <div class="num text-[13px] text-accent-bull font-medium">₹{fmtNum(prem.target_1, 1)}</div>
                <div class="text-[9px] text-accent-bull/70 num">+{prem.pct_t1?.toFixed(1)}%</div>
                {#if t1Profit != null}
                  <div class="text-[9px] text-accent-bull num">+{fmtInr(t1Profit)}</div>
                {/if}
              </div>
              <div class="px-2 py-2 text-center" title="Profit at T2 for 1 lot ({lot} qty)">
                <div class="text-[9px] uppercase text-ink-dim tracking-wider">Target 2</div>
                <div class="num text-[13px] text-accent-bull font-medium">₹{fmtNum(prem.target_2, 1)}</div>
                <div class="text-[9px] text-accent-bull/70 num">+{prem.pct_t2?.toFixed(1)}%</div>
                {#if t2Profit != null}
                  <div class="text-[9px] text-accent-bull num">+{fmtInr(t2Profit)}</div>
                {/if}
              </div>
              <div class="px-2 py-2 text-center" title="Loss at SL for 1 lot ({lot} qty)">
                <div class="text-[9px] uppercase text-ink-dim tracking-wider">Stop</div>
                <div class="num text-[13px] text-accent-bear font-medium">₹{fmtNum(prem.stop, 1)}</div>
                {#if slPct != null}
                  <div class="text-[9px] text-accent-bear/70 num">{slPct.toFixed(1)}%</div>
                {/if}
                {#if slLoss != null}
                  <div class="text-[9px] text-accent-bear num">−{fmtInr(slLoss)}</div>
                {/if}
              </div>
            </div>
          {/if}

          <!-- Greeks chips row -->
          <div class="px-3 py-2 border-t border-line/30 flex flex-wrap gap-1.5">
            {#if idea.delta != null}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-700/60 text-[10px]">
                <span class="text-ink-dim">Δ</span><span class="num text-ink">{idea.delta.toFixed(2)}</span>
              </span>
            {/if}
            {#if idea.theta != null}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-accent-bear/10 text-[10px]">
                <span class="text-accent-bear/70">θ</span>
                <span class="num text-accent-bear">{idea.theta.toFixed(1)}</span>
                {#if thetaPctDay != null}<span class="text-ink-dim text-[9px]">({thetaPctDay.toFixed(1)}%/d)</span>{/if}
              </span>
            {/if}
            {#if idea.enrichment?.leg?.vega != null}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-700/60 text-[10px]">
                <span class="text-ink-dim">vega</span><span class="num text-ink">{idea.enrichment.leg.vega.toFixed(1)}</span>
              </span>
            {/if}
            {#if idea.iv != null}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-700/60 text-[10px]">
                <span class="text-ink-dim">IV</span><span class="num text-ink">{idea.iv.toFixed(1)}%</span>
              </span>
            {/if}
            {#if ivR?.label}
              {@const ivCls = ivR.label === 'low' ? 'bg-accent-info/15 text-accent-info'
                            : ivR.label === 'normal' ? 'bg-accent-neutral/15 text-ink-muted'
                            : ivR.label === 'elevated' ? 'bg-accent-warn/15 text-accent-warn'
                            : 'bg-accent-bear/20 text-accent-bear'}
              <span class={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] ${ivCls}`} title="IV regime — premium pricing context">
                IV {ivR.label}
              </span>
            {/if}
            {#if idea.oi != null}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-700/60 text-[10px]">
                <span class="text-ink-dim">OI</span><span class="num text-ink">{fmtCompact(idea.oi)}</span>
              </span>
            {/if}
            {#if mp}
              {@const mpCls = mp.bias === 'tailwind' ? 'text-accent-bull' : mp.bias === 'headwind' ? 'text-accent-bear' : 'text-ink-muted'}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-700/60 text-[10px]">
                <span class="text-ink-dim">MP</span><span class="num text-ink">{mp.strike}</span>
                <span class={`text-[9px] ${mpCls}`}>({mp.bias})</span>
              </span>
            {/if}
            {#if pcrV && pcrV.value != null}
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-700/60 text-[10px]">
                <span class="text-ink-dim">PCR</span><span class="num text-ink">{pcrV.value.toFixed(2)}</span>
              </span>
            {/if}
          </div>

          <!-- Confidence adjustments — V1's "→" insight lines -->
          {#if adj.length}
            <div class="px-3 py-2 border-t border-line/30 space-y-1">
              <div class="text-[9px] uppercase text-ink-dim tracking-wider">Considerations</div>
              {#each adj as a}
                <div class="text-[11px] text-ink-muted flex gap-1.5">
                  <span class="text-accent-info shrink-0">→</span><span>{a}</span>
                </div>
              {/each}
            </div>
          {/if}

          <!-- Always-visible status actions -->
          <div class="flex flex-wrap items-center gap-1 px-3 py-2 border-t border-line/30 bg-bg-900/30">
            <button class="text-[10px] btn disabled:opacity-50"
                    disabled={actionBusy[idea.id]}
                    onclick={() => setStatus(idea, 'followed')}>
              {#if actionBusy[idea.id]}…{:else}<span class="mr-1">✓</span>{/if}I took this
            </button>
            <button class="text-[10px] btn text-accent-bull border-accent-bull/30 hover:bg-accent-bull/10 disabled:opacity-50"
                    disabled={actionBusy[idea.id]}
                    onclick={() => setStatus(idea, 'hit_t1')}>Hit T1</button>
            <button class="text-[10px] btn text-accent-bull border-accent-bull/30 hover:bg-accent-bull/10 disabled:opacity-50"
                    disabled={actionBusy[idea.id]}
                    onclick={() => setStatus(idea, 'hit_t2')}>Hit T2</button>
            <button class="text-[10px] btn text-accent-bear border-accent-bear/30 hover:bg-accent-bear/10 disabled:opacity-50"
                    disabled={actionBusy[idea.id]}
                    onclick={() => setStatus(idea, 'hit_stop')}>Hit SL</button>
            <!-- V2: Auto-label — reconstruct counterfactual outcome from 1m premium bars -->
            <button class="text-[10px] btn text-accent-info border-accent-info/30 hover:bg-accent-info/10 disabled:opacity-40 disabled:cursor-not-allowed"
                    disabled={autoLabelBusy[idea.id] || !autoLabelEligible(idea)}
                    title={autoLabelEligible(idea) ? 'Reconstruct what would have happened from 1m premium bars' : 'Available 1 hour after idea creation'}
                    onclick={() => runAutoLabel(idea)}>
              {#if autoLabelBusy[idea.id]}…{:else}<span class="mr-1">🤖</span>{/if}{idea.auto_label_run_at ? 'Re-label' : 'Auto-label'}
            </button>
            <button class="text-[10px] btn text-ink-dim ml-auto disabled:opacity-50"
                    disabled={actionBusy[idea.id]}
                    onclick={() => setStatus(idea, 'dismissed')}>Dismiss</button>
          </div>

          <!-- V2: Auto-label rich result section. Mirrors history.html depth. -->
          {#if idea.auto_label_run_at}
            {@const isNearMiss = idea.auto_label_near_miss === true || idea.auto_label_near_miss === 1}
            {@const mfePct = idea.auto_label_max_favor_pct}
            {@const maePct = idea.auto_label_max_adverse_pct}
            {@const entryP = idea.auto_label_entry_price}
            {@const exitP = idea.auto_label_exit_price}
            {@const exitPct = (entryP && exitP) ? ((+exitP - +entryP) / +entryP) * 100 : null}
            {@const trace = idea.auto_label_trace}
            <div class="px-3 py-2.5 border-t border-line/30 bg-accent-info/[0.04]">
              <div class="flex items-center justify-between gap-2 mb-2">
                <div class="flex items-center gap-1.5 text-[10px] uppercase tracking-wider">
                  <span class="text-accent-info">🤖</span>
                  <span class="text-ink-dim">Auto-label</span>
                  <span class="text-ink-dim/70">· run {fmtTime(idea.auto_label_run_at)}</span>
                </div>
                <div class="flex items-center gap-1.5">
                  {#if idea.auto_label_status}
                    <span class={`text-[10px] font-semibold ${autoLabelOutcomeColor(idea.auto_label_status)}`}>
                      {autoLabelOutcomeLabel(idea.auto_label_status)}
                    </span>
                  {/if}
                  {#if isNearMiss}
                    <span class="text-[9px] font-bold tracking-wider px-1.5 py-0.5 rounded bg-accent-warn/15 text-accent-warn">NEAR MISS</span>
                  {/if}
                </div>
              </div>

              {#if idea.auto_label_error}
                <div class="text-[10px] text-accent-bear/85">Error: {idea.auto_label_error}</div>
              {:else if idea.auto_label_status === 'never_triggered'}
                <div class="text-[11px] text-ink-muted">{trace?.summary || `Entry premium was never touched.`}</div>
              {:else if idea.auto_label_entered_at}
                <!-- 4-row trade-flow grid -->
                <div class="grid grid-cols-[60px_70px_1fr_auto] gap-x-3 gap-y-0.5 text-[11px] num">
                  <div class="text-ink-dim font-semibold">Entered</div>
                  <div class="text-ink">{fmtTime(idea.auto_label_entered_at)}</div>
                  <div class="text-ink">{fmtRupee(entryP)}</div>
                  <div class="text-[9px] uppercase text-ink-dim">entry</div>

                  <div class="text-ink-dim font-semibold">Peaked</div>
                  <div class="text-ink">{fmtTime(idea.auto_label_mfe_at)}</div>
                  <div>
                    <span class="text-ink">{fmtRupee(idea.auto_label_mfe_price)}</span>
                    <span class="text-ink-dim ml-1">(</span><span class={mfePct != null && mfePct >= 0 ? 'text-accent-bull' : 'text-accent-bear'}>{mfePct == null ? '—' : (mfePct >= 0 ? '+' : '') + mfePct.toFixed(1) + '%'}</span><span class="text-ink-dim">)</span>
                  </div>
                  <div class="text-[9px] uppercase text-accent-bull">← MFE</div>

                  <div class="text-ink-dim font-semibold">Bottomed</div>
                  <div class="text-ink">{fmtTime(idea.auto_label_mae_at)}</div>
                  <div>
                    <span class="text-ink">{fmtRupee(idea.auto_label_mae_price)}</span>
                    <span class="text-ink-dim ml-1">(</span><span class="text-accent-bear">{maePct == null ? '—' : maePct.toFixed(1) + '%'}</span><span class="text-ink-dim">)</span>
                  </div>
                  <div class="text-[9px] uppercase text-accent-bear">← MAE</div>

                  <div class="text-ink-dim font-semibold">{idea.auto_label_status === 'hit_sl' ? 'Stopped' : 'Closed'}</div>
                  <div class="text-ink">{fmtTime(idea.auto_label_outcome_at)}</div>
                  <div>
                    <span class="text-ink">{fmtRupee(exitP)}</span>
                    {#if exitPct != null}
                      <span class="text-ink-dim ml-1">(</span><span class={exitPct >= 0 ? 'text-accent-bull font-semibold' : 'text-accent-bear font-semibold'}>{exitPct >= 0 ? '+' : ''}{exitPct.toFixed(1)}%</span><span class="text-ink-dim">)</span>
                    {/if}
                  </div>
                  <div class="text-[9px] uppercase text-accent-info">final</div>
                </div>

                {#if isNearMiss && trace?.near_misses}
                  <div class="mt-2 px-2 py-1.5 border-l-2 border-accent-warn bg-accent-warn/10 rounded text-[10.5px] text-accent-warn">
                    {#if idea.auto_label_status === 'hit_sl' && trace.near_misses.t1}
                      <b>Near miss:</b> came within {trace.near_misses.t1.missed_by_pct.toFixed(1)}% (₹{(+trace.near_misses.t1.missed_by).toFixed(2)}) of T1 before reversing to SL.
                    {:else if idea.auto_label_status === 'hit_t1' && trace.near_misses.t2}
                      <b>Near miss:</b> reached within {trace.near_misses.t2.missed_by_pct.toFixed(1)}% (₹{(+trace.near_misses.t2.missed_by).toFixed(2)}) of T2 after hitting T1.
                    {/if}
                  </div>
                {/if}

                {#if idea.auto_label_trail_status}
                  {@const tp = idea.auto_label_trail_price}
                  {@const tpct = (entryP && tp) ? ((+tp - +entryP) / +entryP) * 100 : null}
                  <div class="mt-2 px-2 py-1.5 border-l-2 border-accent-info/60 bg-accent-info/[0.06] rounded text-[10.5px] text-ink-muted">
                    <span class="text-[9px] uppercase tracking-wider text-ink-dim mr-1.5">Trail-stop sim:</span>
                    {#if idea.auto_label_trail_status === 'hit_trail'}
                      triggered at {fmtTime(idea.auto_label_trail_at)} @ {fmtRupee(tp)}
                      {#if tpct != null}<span class={tpct >= 0 ? 'text-accent-bull ml-1' : 'text-accent-bear ml-1'}>({tpct >= 0 ? '+' : ''}{tpct.toFixed(1)}%)</span>{/if}
                      {#if idea.auto_label_status === 'hit_sl' && tpct != null && exitPct != null && tpct > exitPct}
                        <span class="text-accent-bull font-semibold ml-1">→ {(tpct - exitPct).toFixed(1)} pts better than actual</span>
                      {/if}
                    {:else if idea.auto_label_trail_status === 'rode_to_outcome'}
                      EMA21 never broke — would have ridden to actual outcome.
                    {:else}
                      {idea.auto_label_trail_status}
                    {/if}
                  </div>
                {/if}

                {#if trace?.summary}
                  <div class="mt-2 text-[10.5px] text-ink-dim leading-snug">{trace.summary}</div>
                {/if}

                <div class="mt-2 pt-2 border-t border-line/30 flex gap-3 text-[9.5px] text-ink-dim flex-wrap">
                  {#if idea.auto_label_bars_to_outcome != null}<span><b class="text-ink">{idea.auto_label_bars_to_outcome}m</b> total</span>{/if}
                  {#if idea.auto_label_bars_to_mfe != null}<span>MFE at <b class="text-ink">{idea.auto_label_bars_to_mfe}m</b></span>{/if}
                  {#if idea.auto_label_bars_to_mae != null}<span>MAE at <b class="text-ink">{idea.auto_label_bars_to_mae}m</b></span>{/if}
                  {#if trace?.post_t1}<span>Post-T1 peak: <b class="text-ink">{fmtRupee(trace.post_t1.peak_after_t1)}</b></span>{/if}
                </div>
              {/if}
            </div>
          {/if}

          <!-- Expanded: spot levels + reasoning + warnings (actions promoted above) -->
          {#if isExp}
            <div class="border-t border-line/30 px-3 py-2 space-y-2.5">
              <!-- Spot-level levels -->
              <div>
                <div class="text-[9px] uppercase text-ink-dim tracking-wider mb-1">Spot Levels (for trigger reference)</div>
                <div class="grid grid-cols-4 gap-2 text-[10px] num">
                  <div><span class="text-ink-dim">Spot</span> <span class="text-ink">{fmtNum(idea.spot, 0)}</span></div>
                  <div><span class="text-ink-dim">SL</span> <span class="text-accent-bear">{fmtNum(idea.stop, 0)}</span></div>
                  <div><span class="text-ink-dim">T1</span> <span class="text-accent-bull">{fmtNum(idea.target_1, 0)}</span></div>
                  <div><span class="text-ink-dim">T2</span> <span class="text-accent-bull">{fmtNum(idea.target_2, 0)}</span></div>
                </div>
              </div>

              {#if idea.reasoning?.length}
                <div>
                  <div class="text-[9px] uppercase text-ink-dim tracking-wider mb-1">Reasoning</div>
                  <ul class="space-y-0.5 text-[11px] text-ink-muted">
                    {#each idea.reasoning as r}<li class="flex gap-1.5"><span class="text-ink-dim shrink-0">•</span><span>{r}</span></li>{/each}
                  </ul>
                </div>
              {/if}

              {#if idea.warnings?.length}
                <div>
                  <div class="text-[9px] uppercase text-accent-warn tracking-wider mb-1">⚠ Warnings</div>
                  <ul class="space-y-0.5 text-[11px] text-accent-warn/85">
                    {#each idea.warnings as w}<li class="flex gap-1.5"><span class="shrink-0">•</span><span>{w}</span></li>{/each}
                  </ul>
                </div>
              {/if}

              {#if idea.invalidation}
                <div class="text-[11px] text-ink-muted">
                  <span class="text-ink-dim text-[9px] uppercase tracking-wider mr-1">Invalidation:</span>{idea.invalidation}
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if toast}
    <div class={`mt-2 text-[11px] px-2 py-1 rounded ${toast.kind === 'ok' ? 'bg-accent-bull/15 text-accent-bull' : 'bg-accent-bear/15 text-accent-bear'}`}>
      {toast.msg}
    </div>
  {/if}
</div>
