<script lang="ts">
  // Idea action bar — same 7 controls the legacy /history.html expanded
  // row exposed, styled to match:
  //   I took this · Hit T1 (green) · Hit T2 (green) · Hit Stop (red)
  //   Dismiss · Reopen · 🤖 Auto-label / Re-label (blue-tinted) ·
  //   💾 Save Notes (filled accent) · 📨 Telegram / Resend (teal-blue) ·
  //   sent-count trailer (✓ Nx · date IST)
  //
  // Backend: /api/archive/ideas/:id (PATCH status/notes),
  //          /api/archive/ideas/:id/send-telegram,
  //          /api/archive/ideas/:id/auto-label.
  //
  // Parent supplies onChanged(updatedIdea) so lists splice the update
  // in-place without refetching.

  import type { Idea } from '$lib/api/types';

  let { idea, onChanged }: { idea: Idea; onChanged?: (updated: Idea) => void } = $props();

  let busy = $state<Record<string, boolean>>({});
  let toast = $state<{ kind: 'ok' | 'err'; msg: string } | null>(null);
  let notesDraft = $state(idea.notes || '');
  // Sync draft when parent replaces the idea (e.g. after auto-label refresh)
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
      showToast('ok', 'Notes saved');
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

<div class="ia-root">
  <!-- Notes textarea (legacy) -->
  <div class="ia-notes-wrap">
    <label for={`notes-${idea.id}`} class="ia-label">Notes</label>
    <textarea
      id={`notes-${idea.id}`}
      bind:value={notesDraft}
      placeholder="Your personal note for this idea…"
      class="ia-notes"
    ></textarea>
  </div>

  <!-- Actions row -->
  <div class="ia-actions">
    <button
      class="ia-btn"
      onclick={(e) => { e.stopPropagation(); setStatus('followed'); }}
      disabled={busy.followed}
      title="Mark that you took this trade (status → followed). Sends outcome_followed reply to the original Telegram idea message."
    >{busy.followed ? '…' : 'I took this'}</button>

    <button
      class="ia-btn success"
      onclick={(e) => { e.stopPropagation(); setStatus('hit_t1'); }}
      disabled={busy.hit_t1}
      title="Mark this trade as Hit T1 (first profit target). Terminal outcome — recommended: book 50% here."
    >{busy.hit_t1 ? '…' : 'Hit T1'}</button>

    <button
      class="ia-btn success"
      onclick={(e) => { e.stopPropagation(); setStatus('hit_t2'); }}
      disabled={busy.hit_t2}
      title="Mark this trade as Hit T2 (extended target). Terminal outcome — full win."
    >{busy.hit_t2 ? '…' : 'Hit T2'}</button>

    <button
      class="ia-btn danger"
      onclick={(e) => { e.stopPropagation(); setStatus('hit_stop'); }}
      disabled={busy.hit_stop}
      title="Mark this trade as Hit Stop. Terminal outcome — full loss."
    >{busy.hit_stop ? '…' : 'Hit Stop'}</button>

    <button
      class="ia-btn"
      onclick={(e) => { e.stopPropagation(); setStatus('dismissed'); }}
      disabled={busy.dismissed}
      title="Dismiss the idea — you passed on it. Stays in archive for analysis."
    >{busy.dismissed ? '…' : 'Dismiss'}</button>

    <button
      class="ia-btn"
      onclick={(e) => { e.stopPropagation(); setStatus('open'); }}
      disabled={busy.open}
      title="Re-open a closed idea (undo a terminal mark)."
    >{busy.open ? '…' : 'Reopen'}</button>

    <button
      class="ia-btn auto-btn"
      onclick={(e) => { e.stopPropagation(); runAutoLabel(); }}
      disabled={busy.autoLabel || !eligible}
      title={eligible ? 'Reconstruct what would have happened from 1m option premium bars. T1 touch seals as hit_t1; T2 seals as hit_t2; SL only seals if neither target was touched first.' : autoLabelReason()}
    >{busy.autoLabel ? '…' : '🤖'} {idea.auto_label_run_at ? 'Re-label' : 'Auto-label'}</button>

    <button
      class="ia-btn primary"
      onclick={(e) => { e.stopPropagation(); saveNotes(); }}
      disabled={busy.notes}
      title="Persist the notes textarea above to the archive."
    >{busy.notes ? '…' : 'Save Notes'}</button>

    <button
      class="ia-btn tg-btn"
      onclick={(e) => { e.stopPropagation(); sendTelegram(); }}
      disabled={busy.telegram}
      title={sentCount > 0 ? `Already sent ${sentCount}× — click to send again` : 'Send this idea to the configured Telegram channel'}
    >{busy.telegram ? '…' : '📨'} {sentCount > 0 ? 'Resend Telegram' : 'Telegram'}</button>

    {#if idea.telegram_sent_at}
      <span class="ia-sent" title={`Last sent: ${new Date(idea.telegram_sent_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`}>
        <span class="tg-ok">✓</span> {sentCount}× sent · {fmtSentAt(idea.telegram_sent_at)}
      </span>
    {/if}
  </div>

  {#if toast}
    <div class="ia-toast {toast.kind}">{toast.msg}</div>
  {/if}
</div>

<style>
  /* Match legacy /history.html expanded-row visuals. Scoped so we don't
     leak the naked-element styles into the rest of the app. */
  .ia-root {
    color: #c9d1d9;
    font: 12px ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .ia-label {
    display: block;
    font-size: 10px;
    color: #8b949e;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin-bottom: 4px;
    font-weight: 600;
  }
  .ia-notes-wrap { margin-bottom: 10px; }
  .ia-notes {
    width: 100%;
    min-height: 60px;
    background: #0d1117;
    border: 1px solid #30363d;
    color: #c9d1d9;
    padding: 8px;
    border-radius: 4px;
    font: inherit;
    font-size: 11px;
    resize: vertical;
    outline: none;
  }
  .ia-notes:focus { border-color: #58a6ff; }

  .ia-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 10px;
  }
  .ia-btn {
    background: #0d1117;
    border: 1px solid #30363d;
    color: #c9d1d9;
    padding: 4px 10px;
    border-radius: 4px;
    font: inherit;
    font-size: 10px;
    cursor: pointer;
    transition: border-color 0.12s, color 0.12s, background 0.12s;
  }
  .ia-btn:not(:disabled):hover {
    border-color: #58a6ff;
    color: #58a6ff;
  }
  .ia-btn:disabled { opacity: 0.4; cursor: not-allowed; }

  .ia-btn.success { color: #14d68a; border-color: #14d68a; }
  .ia-btn.success:not(:disabled):hover { background: rgba(20, 214, 138, 0.10); color: #14d68a; border-color: #14d68a; }

  .ia-btn.danger { color: #f85149; border-color: #f85149; }
  .ia-btn.danger:not(:disabled):hover { background: rgba(248, 81, 73, 0.10); color: #f85149; border-color: #f85149; }

  .ia-btn.primary {
    background: #58a6ff;
    color: #0d1117;
    border-color: #58a6ff;
    font-weight: 700;
  }
  .ia-btn.primary:not(:disabled):hover { opacity: 0.9; color: #0d1117; }

  .ia-btn.auto-btn {
    background: rgba(88, 166, 255, 0.10);
    border-color: rgba(88, 166, 255, 0.35);
    color: #58a6ff;
  }
  .ia-btn.auto-btn:not(:disabled):hover { background: rgba(88, 166, 255, 0.22); }

  .ia-btn.tg-btn {
    background: rgba(56, 142, 224, 0.15);
    border-color: rgba(56, 142, 224, 0.40);
    color: #6fb6f2;
  }
  .ia-btn.tg-btn:not(:disabled):hover { background: rgba(56, 142, 224, 0.28); color: #6fb6f2; border-color: rgba(56, 142, 224, 0.55); }

  .ia-sent {
    font-size: 10px;
    color: #8b949e;
    padding: 4px 8px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid #30363d;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .ia-sent .tg-ok { color: #14d68a; font-weight: 700; }

  .ia-toast {
    margin-top: 8px;
    font-size: 10px;
  }
  .ia-toast.ok  { color: #14d68a; }
  .ia-toast.err { color: #f85149; }
</style>
