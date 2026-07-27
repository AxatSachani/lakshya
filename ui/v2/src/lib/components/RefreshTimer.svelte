<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { marketStatus } from '$lib/stores/marketHours';

  // Generic "last X ago · next in Y" countdown badge. When the market is
  // closed, the badge switches to a "market closed" pill — the parent should
  // also stop polling, but this component renders the same way either way.
  let {
    lastAt = null,
    intervalMs,
    label = '',
    compact = false
  }: {
    lastAt: number | null;
    intervalMs: number;
    label?: string;
    compact?: boolean;
  } = $props();

  let now = $state(Date.now());
  let timer: ReturnType<typeof setInterval>;
  onMount(() => { timer = setInterval(() => (now = Date.now()), 1000); });
  onDestroy(() => clearInterval(timer));

  function fmtAgo(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`.replace(/\s0s$/, '');
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }
  function fmtCountdown(ms: number): string {
    const s = Math.max(0, Math.ceil(ms / 1000));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  }
  function fmtUntilOpen(minutes: number): string {
    if (minutes < 60) return `${minutes}m`;
    const h = Math.floor(minutes / 60);
    if (h < 24) return `${h}h ${minutes % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
  }

  let isOpen = $derived($marketStatus.open);
  let ageMs = $derived(lastAt ? now - lastAt : null);
  let untilMs = $derived(lastAt ? Math.max(0, lastAt + intervalMs - now) : null);
  let isOverdue = $derived(untilMs === 0);
</script>

{#if !isOpen}
  <span class="inline-flex items-center gap-1 text-[10px] text-ink-dim leading-none">
    <span class="inline-block h-1.5 w-1.5 rounded-full bg-accent-neutral"></span>
    <span class="uppercase tracking-wider text-ink-muted">Closed</span>
    {#if !compact && $marketStatus.minutesToOpen > 0}
      <span class="text-ink-dim/70">·</span>
      <span class="num">opens in {fmtUntilOpen($marketStatus.minutesToOpen)}</span>
    {/if}
  </span>
{:else if lastAt == null}
  <span class="text-[10px] text-ink-dim">{compact ? '—' : 'waiting…'}</span>
{:else}
  <span class="inline-flex items-center gap-1 text-[10px] text-ink-dim leading-none">
    {#if label && !compact}<span class="text-ink-muted">{label}</span>{/if}
    <span class="num">{fmtAgo(ageMs!)} ago</span>
    <span class="text-ink-dim/60">·</span>
    {#if isOverdue}
      <span class="num text-accent-warn">refreshing…</span>
    {:else}
      <span class="num">next {fmtCountdown(untilMs!)}</span>
    {/if}
  </span>
{/if}
