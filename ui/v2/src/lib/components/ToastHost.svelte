<script lang="ts">
  import { toasts, dismissToast, type ToastAction } from '$lib/notifications/toastQueue';
  import { goto } from '$app/navigation';

  let busy: Record<number, boolean> = $state({});

  function navigate(href: string | undefined, id: number) {
    if (href) goto(href);
    dismissToast(id);
  }
  function kindLabel(k: string): string {
    if (k === 'idea_timestop') return 'Time stop';
    if (k === 'idea_trail_break') return 'Trail break';
    if (k === 'idea_partial_book') return 'Partial book · +20% peak';
    if (k === 'idea_thesis_invalidated') return 'Thesis dead · auto-dismissed';
    if (k === 'idea_oi_flip') return 'OI flipped against trade';
    return 'New idea';
  }
  // V3: inline toast action — closes the idea with a reason tag so we can
  // distinguish trail-break exits from manual closes in future ML training.
  async function fireAction(toastId: number, ideaId: number, a: ToastAction) {
    busy = { ...busy, [toastId]: true };
    try {
      const r = await fetch(`/api/ideas/${ideaId}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: a.status, reason: a.reason }),
      });
      if (!r.ok) throw new Error(await r.text());
      dismissToast(toastId);
    } catch (e) {
      // Keep the toast visible so the user sees the error
      console.warn('toast action failed:', e);
    } finally {
      busy = { ...busy, [toastId]: false };
    }
  }
  // Tone classes per toast kind. New ideas use bull/bear; alerts use warn.
  function borderClass(t: { kind: string; ce?: boolean }) {
    if (t.kind === 'idea') return t.ce ? 'border-accent-bull/45' : 'border-accent-bear/45';
    if (t.kind === 'idea_partial_book') return 'border-accent-bull/55';
    if (t.kind === 'idea_thesis_invalidated') return 'border-accent-bear/55';
    if (t.kind === 'idea_oi_flip') return 'border-accent-warn/55';
    return 'border-accent-warn/55';
  }
  function dotClass(t: { kind: string; ce?: boolean }) {
    if (t.kind === 'idea') return t.ce ? 'bg-accent-bull' : 'bg-accent-bear';
    if (t.kind === 'idea_partial_book') return 'bg-accent-bull';
    if (t.kind === 'idea_thesis_invalidated') return 'bg-accent-bear';
    return 'bg-accent-warn';
  }
  function actionBtnClass(a: ToastAction) {
    // Primary action style for "Mark exited" / "Booked" — accent-info border
    if (a.reason === 'manual') {
      return 'text-[11px] px-2 py-1 rounded border border-line text-ink-muted hover:text-ink hover:bg-bg-700/50';
    }
    if (a.reason === 'partial_book') {
      return 'text-[11px] px-2 py-1 rounded border border-accent-bull/40 text-accent-bull bg-accent-bull/10 hover:bg-accent-bull/20 font-medium';
    }
    return 'text-[11px] px-2 py-1 rounded border border-accent-info/40 text-accent-info bg-accent-info/10 hover:bg-accent-info/20 font-medium';
  }
</script>

<div class="fixed top-14 right-3 z-50 flex flex-col gap-2 max-w-[380px] pointer-events-none">
  {#each $toasts as t (t.id)}
    <div
      class={`pointer-events-auto rounded-lg border shadow-card backdrop-blur bg-bg-800/95 px-3 py-2.5 toast-enter ${borderClass(t)}`}
    >
      <div class="flex items-start gap-2">
        <span class={`mt-1 h-2 w-2 rounded-full shrink-0 ${dotClass(t)}`}></span>
        <div class="min-w-0 flex-1">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">{kindLabel(t.kind)}</div>
          <button
            type="button"
            class="text-left text-[13px] font-semibold text-ink hover:text-accent-info"
            onclick={() => navigate(t.href, t.id)}
          >{t.title}</button>
          {#if t.body}
            <div class="text-[11px] text-ink-muted num mt-0.5">{t.body}</div>
          {/if}
          {#if t.actions?.length && t.ideaId}
            <div class="flex gap-1.5 mt-2">
              {#each t.actions as a}
                <button
                  type="button"
                  disabled={busy[t.id]}
                  class={actionBtnClass(a) + ' disabled:opacity-50 disabled:cursor-not-allowed'}
                  onclick={() => fireAction(t.id, t.ideaId!, a)}
                >{busy[t.id] ? '…' : a.label}</button>
              {/each}
            </div>
          {/if}
        </div>
        <button
          type="button"
          aria-label="dismiss"
          class="text-ink-dim hover:text-ink p-0.5 -mr-1 -mt-0.5"
          onclick={() => dismissToast(t.id)}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M6 18L18 6"/></svg>
        </button>
      </div>
    </div>
  {/each}
</div>

<style>
  .toast-enter {
    animation: toast-in 220ms cubic-bezier(0.16, 1, 0.3, 1);
  }
  @keyframes toast-in {
    0%   { opacity: 0; transform: translateY(-8px) scale(0.96); }
    100% { opacity: 1; transform: translateY(0) scale(1); }
  }
</style>
