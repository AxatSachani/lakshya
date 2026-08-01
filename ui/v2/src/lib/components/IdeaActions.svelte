<script lang="ts">
  // Reusable idea-action bar — the full set of buttons the legacy
  // /history.html expanded row exposed:
  //   I took this · Hit T1 · Hit T2 · Hit Stop · Dismiss · Reopen
  //   Auto-label / Re-label · Notes textarea + Save · Telegram / Resend
  //
  // Backend: /api/archive/ideas/:id (PATCH status/notes),
  //          /api/archive/ideas/:id/send-telegram,
  //          /api/archive/ideas/:id/auto-label — the archive endpoints
  //          are dual-writers so SQLite mirrors stay in sync.
  //
  // Parent supplies `onChanged(updatedIdea)` and gets the fresh row
  // back so it can splice into its list.

  import type { Idea } from '$lib/api/types';

  let { idea, onChanged }: {
    idea: Idea;
    onChanged?: (updated: Idea) => void;
  } = $props();

  let busy = $state<Record<string, boolean>>({});
  let toast = $state<{ kind: 'ok' | 'err'; msg: string } | null>(null);
  let notesDraft = $state(idea.notes || '');
  // Keep local draft synced when parent replaces the idea prop
  $effect(() => { notesDraft = idea.notes || ''; });

  function showToast(kind: 'ok' | 'err', msg: string) {
    toast = { kind, msg };
    setTimeout(() => { if (toast?.msg === msg) toast = null; }, 3500);
  }

  async function setStatus(status: string) {
    busy = { ...busy, [status]: true };
    try {
      const r = await fetch(`/api/archive/ideas/${idea.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!r.ok) throw new Error((await r.text()).slice(0, 200));
      const j = await r.json();
      onChanged?.(j.idea);
      showToast('ok', `${status.replace('_', ' ')} ✓`);
    } catch (e) {
      showToast('err', (e as Error).message);
    } finally {
      busy = { ...busy, [status]: false };
    }
  }

  async function saveNotes() {
    busy = { ...busy, notes: true };
    try {
      const r = await fetch(`/api/archive/ideas/${idea.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ notes: notesDraft }),
      });
      if (!r.ok) throw new Error((await r.text()).slice(0, 200));
      const j = await r.json();
      onChanged?.(j.idea);
      showToast('ok', 'notes saved');
    } catch (e) {
      showToast('err', (e as Error).message);
    } finally {
      busy = { ...busy, notes: false };
    }
  }

  function autoLabelEligible(): boolean {
    if (!idea.created_at) return false;
    const ageH = (Date.now() - new Date(idea.created_at).getTime()) / 3600000;
    if (ageH < 1) return false;
    const prem = idea.enrichment?.premium;
    return !!(idea.enrichment?.leg?.symbol && prem?.entry != null && prem?.stop != null && prem?.target_1 != null);
  }
  function autoLabelReason(): string {
    if (!idea.created_at) return 'no created_at';
    const ageH = (Date.now() - new Date(idea.created_at).getTime()) / 3600000;
    if (ageH < 1) return 'available 1 hour after idea creation';
    return 'missing leg / premium data — older idea pre-enrichment';
  }
  async function runAutoLabel() {
    busy = { ...busy, autoLabel: true };
    try {
      const r = await fetch(`/api/archive/ideas/${idea.id}/auto-label`, { method: 'POST' });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
      onChanged?.(j.idea);
      showToast('ok', `Auto-labelled: ${j.result?.status?.replace('_', ' ') ?? 'done'}`);
    } catch (e) {
      showToast('err', `Auto-label failed: ${(e as Error).message}`);
    } finally {
      busy = { ...busy, autoLabel: false };
    }
  }

  async function sendTelegram(confirm = false) {
    busy = { ...busy, telegram: true };
    try {
      const r = await fetch(`/api/archive/ideas/${idea.id}/send-telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm }),
      });
      if (r.status === 409) {
        const j = await r.json();
        if (window.confirm(`Already sent ${j.count}× (last ${new Date(j.sentAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}). Send again?`)) {
          busy = { ...busy, telegram: false };
          return sendTelegram(true);
        }
        return;
      }
      if (!r.ok) throw new Error((await r.text()).slice(0, 200));
      const j = await r.json();
      showToast('ok', `Sent to Telegram · ${j.count}× total`);
      onChanged?.({
        ...idea,
        telegram_send_count: j.count,
        telegram_sent_at: j.sent_at,
        telegram_message_id: j.message_id,
      });
    } catch (e) {
      showToast('err', (e as Error).message);
    } finally {
      busy = { ...busy, telegram: false };
    }
  }

  function fmtSentAt(iso: string | null | undefined): string {
    if (!iso) return '';
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
      hour12: false, timeZone: 'Asia/Kolkata',
    });
  }

  const eligible = $derived(autoLabelEligible());
  const sentCount = $derived(idea.telegram_send_count || 0);
</script>

<div class="space-y-2">
  <!-- Notes -->
  <div>
    <label for={`notes-${idea.id}`} class="text-[9px] uppercase tracking-wider text-ink-dim font-medium block mb-1">Notes</label>
    <textarea
      id={`notes-${idea.id}`}
      bind:value={notesDraft}
      rows="2"
      placeholder="Your personal note for this idea…"
      class="w-full text-[11px] bg-bg-800 border border-line rounded px-2 py-1 text-ink placeholder:text-ink-dim focus:outline-none focus:border-accent-info/60 resize-y"
    ></textarea>
  </div>

  <!-- Actions row: status buttons + auto-label + notes-save + telegram -->
  <div class="flex flex-wrap items-center gap-1.5 text-[10px]">
    <button class="btn btn-xs" onclick={(e) => { e.stopPropagation(); setStatus('followed'); }}
            disabled={busy.followed}
            title="Mark that you took this trade (status → followed). Sends outcome_followed reply to the original Telegram idea message.">
      {busy.followed ? '…' : '✓'} I took this
    </button>
    <button class="btn btn-xs bg-accent-bull/15 border border-accent-bull/30 text-accent-bull hover:bg-accent-bull/25"
            onclick={(e) => { e.stopPropagation(); setStatus('hit_t1'); }}
            disabled={busy.hit_t1}
            title="Mark this trade hit Target 1 (first profit target). Terminal outcome — book 50% here in practice.">
      {busy.hit_t1 ? '…' : ''} Hit T1
    </button>
    <button class="btn btn-xs bg-accent-bull/15 border border-accent-bull/30 text-accent-bull hover:bg-accent-bull/25"
            onclick={(e) => { e.stopPropagation(); setStatus('hit_t2'); }}
            disabled={busy.hit_t2}
            title="Mark this trade hit Target 2 (extended profit target). Terminal outcome — full win.">
      {busy.hit_t2 ? '…' : ''} Hit T2
    </button>
    <button class="btn btn-xs bg-accent-bear/15 border border-accent-bear/30 text-accent-bear hover:bg-accent-bear/25"
            onclick={(e) => { e.stopPropagation(); setStatus('hit_stop'); }}
            disabled={busy.hit_stop}
            title="Mark this trade hit Stop Loss. Terminal outcome — full loss.">
      {busy.hit_stop ? '…' : ''} Hit Stop
    </button>
    <button class="btn btn-xs" onclick={(e) => { e.stopPropagation(); setStatus('dismissed'); }}
            disabled={busy.dismissed}
            title="Dismiss the idea — you passed on it. Removes from Open list but stays in archive for analysis.">
      {busy.dismissed ? '…' : ''} Dismiss
    </button>
    <button class="btn btn-xs" onclick={(e) => { e.stopPropagation(); setStatus('open'); }}
            disabled={busy.open}
            title="Re-open a closed idea (undo a terminal mark).">
      {busy.open ? '…' : ''} Reopen
    </button>

    <span class="text-ink-dim/50 mx-0.5">·</span>

    <button class="btn btn-xs bg-accent-info/10 border border-accent-info/30 text-accent-info hover:bg-accent-info/20 disabled:opacity-40 disabled:cursor-not-allowed"
            onclick={(e) => { e.stopPropagation(); runAutoLabel(); }}
            disabled={busy.autoLabel || !eligible}
            title={eligible ? 'Reconstruct what would have happened from 1m option premium bars. Terminal is sealed on first touch of T1/T2/SL; ambiguous bars resolve toward SL only when the trade has not yet reached T1.' : autoLabelReason()}>
      {busy.autoLabel ? '…' : '🤖'} {idea.auto_label_run_at ? 'Re-label' : 'Auto-label'}
    </button>

    <button class="btn btn-xs bg-accent-info text-white border border-accent-info hover:brightness-110"
            onclick={(e) => { e.stopPropagation(); saveNotes(); }}
            disabled={busy.notes}
            title="Persist the notes textarea above to the archive.">
      {busy.notes ? '…' : '💾'} Save Notes
    </button>

    <button class="btn btn-xs" onclick={(e) => { e.stopPropagation(); sendTelegram(); }}
            disabled={busy.telegram}
            title={sentCount > 0 ? `Already sent ${sentCount}× · click to send again` : 'Send this idea to the configured Telegram channel'}>
      {busy.telegram ? '…' : '📨'} {sentCount > 0 ? 'Resend Telegram' : 'Telegram'}
    </button>

    {#if idea.telegram_sent_at}
      <span class="text-[9px] text-ink-dim ml-1"
            title={`Last sent: ${new Date(idea.telegram_sent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`}>
        <span class="text-accent-bull">✓</span> {sentCount}× · {fmtSentAt(idea.telegram_sent_at)}
      </span>
    {/if}
  </div>

  {#if toast}
    <div class="text-[10px] {toast.kind === 'ok' ? 'text-accent-bull' : 'text-accent-bear'}">{toast.msg}</div>
  {/if}
</div>

<style>
  .btn-xs {
    padding: 3px 8px;
    border-radius: 4px;
    font-size: 10px;
    line-height: 1;
    background: var(--bg-700, rgba(255, 255, 255, 0.06));
    border: 1px solid var(--line, rgba(255, 255, 255, 0.1));
    color: var(--ink, #d4d4d8);
    transition: background 0.15s, border-color 0.15s;
    cursor: pointer;
  }
  .btn-xs:not(:disabled):hover { background: rgba(255, 255, 255, 0.1); }
  .btn-xs:disabled { opacity: 0.4; cursor: not-allowed; }
</style>
