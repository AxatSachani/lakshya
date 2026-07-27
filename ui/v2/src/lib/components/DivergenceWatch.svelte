<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { market } from '$lib/api/market';
  import { spots } from '$lib/stores/feed';
  import type { Stock, BreadthEntry, Underlying } from '$lib/api/types';

  let { underlying }: { underlying: Underlying } = $props();

  let stocks: Stock[] = $state([]);
  let breadth: BreadthEntry | null = $state(null);
  let err = $state<string | null>(null);
  let pollTimer: ReturnType<typeof setInterval>;

  let tick = $derived($spots[underlying]);

  async function load() {
    try {
      const [s, b] = await Promise.all([market.stocks(underlying), market.breadth()]);
      stocks = s.stocks;
      breadth = b.breadth[underlying as 'NIFTY' | 'BANKNIFTY' | 'SENSEX'] ?? null;
      err = null;
    } catch (e) {
      err = (e as Error).message;
    }
  }
  onMount(() => { load(); pollTimer = setInterval(load, 30_000); });
  onDestroy(() => clearInterval(pollTimer));
  $effect(() => { void underlying; load(); });

  // Weighted internal %change (from constituents)
  let weightedInternal = $derived.by(() => {
    if (!stocks.length) return null;
    return stocks.reduce((a, s) => a + (s.weight_pct ?? 0) * (s.changePct ?? 0), 0) / 100;
  });

  let headline = $derived(tick?.changePct ?? null);

  // Weighted - Headline gap (positive means internal > headline)
  let gap = $derived.by(() => {
    if (weightedInternal == null || headline == null) return null;
    return weightedInternal - headline;
  });

  // Breadth direction (from A/D)
  let breadthDir = $derived.by(() => {
    if (!breadth || !breadth.total) return null;
    const upPct = (breadth.up / breadth.total) * 100;
    return { upPct, dir: upPct > 55 ? 'up' : upPct < 45 ? 'down' : 'flat' };
  });

  // Verdict logic
  let verdict = $derived.by(() => {
    if (headline == null || weightedInternal == null || !breadthDir) return null;

    const hSign = Math.abs(headline) < 0.05 ? 0 : (headline > 0 ? 1 : -1);
    const wSign = Math.abs(weightedInternal) < 0.05 ? 0 : (weightedInternal > 0 ? 1 : -1);
    const bSign = breadthDir.dir === 'up' ? 1 : breadthDir.dir === 'down' ? -1 : 0;

    const gapAbs = Math.abs(gap ?? 0);

    // ALIGNED: all three point same non-zero direction
    if (hSign !== 0 && hSign === wSign && hSign === bSign && gapAbs < 0.15) {
      return {
        kind: 'aligned',
        tone: hSign > 0 ? 'bull' : 'bear',
        title: hSign > 0 ? 'Broad-based rally' : 'Broad-based decline',
        detail: hSign > 0
          ? 'Index, weighted internals, and breadth all point up. Rally has depth — momentum trades favored.'
          : 'Index, weighted internals, and breadth all point down. Selloff has depth — bounce trades risky.'
      };
    }

    // BREADTH DIVERGENCE: index moving one way but breadth against
    if (hSign !== 0 && bSign !== 0 && hSign !== bSign) {
      return {
        kind: 'breadth',
        tone: 'warn',
        title: 'Breadth divergence — weak move',
        detail: hSign > 0
          ? 'Index up but most stocks down. Rally being carried by a handful of heavyweights — fragile. Fade the strength or size down long positions.'
          : 'Index down but most stocks up. Selloff concentrated in heavyweights — likely a bounce coming. Cautious shorts.'
      };
    }

    // HEAVYWEIGHT-LED: index chg meaningfully different from weighted chg, both same direction
    if (hSign === wSign && hSign !== 0 && gapAbs >= 0.15) {
      const worse = Math.abs(headline) > Math.abs(weightedInternal);
      return {
        kind: 'heavyweight',
        tone: 'warn',
        title: worse
          ? (hSign > 0 ? 'Heavyweight-led rally' : 'Heavyweight-led selloff')
          : 'Broad move · light heavyweights',
        detail: worse
          ? 'Index moving more than the average stock — top-weight names are amplifying. Move will fade if leaders roll over.'
          : 'Index moving less than the average stock — heavyweights lagging while smaller names run. Sustainable if heavyweights catch up.'
      };
    }

    // BROAD DIVERGENCE: index vs weighted internal in different directions
    if (hSign !== 0 && wSign !== 0 && hSign !== wSign) {
      return {
        kind: 'broad',
        tone: 'warn',
        title: 'Internal divergence — index misleading',
        detail: 'Index and weighted internal move disagree — likely a single heavyweight distorting the print. Read the internals over the headline.'
      };
    }

    // Default: quiet / low-conviction
    return {
      kind: 'quiet',
      tone: 'neutral',
      title: 'Low conviction · quiet tape',
      detail: 'All three metrics near flat. Range-bound / low-volatility tape.'
    };
  });

  function toneClass(t: string): { bg: string; border: string; txt: string } {
    if (t === 'bull') return { bg: 'bg-accent-bull/10', border: 'border-accent-bull/30', txt: 'text-accent-bull' };
    if (t === 'bear') return { bg: 'bg-accent-bear/10', border: 'border-accent-bear/30', txt: 'text-accent-bear' };
    if (t === 'warn') return { bg: 'bg-accent-warn/10', border: 'border-accent-warn/30', txt: 'text-accent-warn' };
    return { bg: 'bg-bg-700/40', border: 'border-line', txt: 'text-ink-muted' };
  }
</script>

<div class="card overflow-hidden"
     data-tip="Compares three views of today's move: (1) INDEX HEADLINE — official %change of the index; (2) WEIGHTED INTERNAL — the same %change re-computed from constituents (Σ weight × chg); (3) BREADTH — % of stocks up. When these agree, the move is legitimate. When they diverge, the headline is often misleading — heavyweights distorting the print, or a fake rally with narrow participation.">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Divergence Watch</span>
    <span class="text-[10px] text-ink-dim">headline vs internal vs breadth</span>
    <span class="ml-auto tip-hint">i</span>
  </div>

  {#if err}
    <div class="p-3 text-[11px] text-accent-bear">{err}</div>
  {:else if !stocks.length || !breadth || !verdict}
    <div class="p-3 text-xs text-ink-dim">loading…</div>
  {:else}
    {@const t = toneClass(verdict.tone)}
    <div class="p-3 flex flex-col lg:flex-row gap-3">
      <!-- Three metrics side by side -->
      <div class="grid grid-cols-3 gap-2 lg:flex-1">
        <div class="rounded-md bg-bg-700/40 p-2.5">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Index headline</div>
          <div class="num text-lg font-bold {(headline ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
            {headline != null ? (headline >= 0 ? '+' : '') + headline.toFixed(2) + '%' : '—'}
          </div>
          <div class="text-[9px] text-ink-muted">the number on TV</div>
        </div>
        <div class="rounded-md bg-bg-700/40 p-2.5">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Weighted internal</div>
          <div class="num text-lg font-bold {(weightedInternal ?? 0) >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
            {weightedInternal != null ? (weightedInternal >= 0 ? '+' : '') + weightedInternal.toFixed(2) + '%' : '—'}
          </div>
          <div class="text-[9px] text-ink-muted">Σ weight × chg</div>
        </div>
        <div class="rounded-md bg-bg-700/40 p-2.5">
          <div class="text-[10px] uppercase tracking-wider text-ink-dim">Breadth · A/D</div>
          <div class="num text-lg font-bold">
            <span class="text-accent-bull">{breadth.up}</span>
            <span class="text-ink-dim text-sm">/</span>
            <span class="text-accent-bear">{breadth.down}</span>
          </div>
          <div class="text-[9px] text-ink-muted num">{breadthDir?.upPct.toFixed(0) ?? '—'}% up</div>
        </div>
      </div>

      <!-- Verdict -->
      <div class="rounded-md border {t.border} {t.bg} p-3 lg:min-w-[320px] lg:max-w-[380px]">
        <div class="flex items-center gap-2 mb-1">
          {#if verdict.kind === 'aligned'}
            <span class="{t.txt}">✔</span>
          {:else if verdict.kind === 'quiet'}
            <span class="{t.txt}">◆</span>
          {:else}
            <span class="{t.txt}">⚠</span>
          {/if}
          <span class="text-[11px] uppercase tracking-wider font-semibold {t.txt}">{verdict.title}</span>
        </div>
        <div class="text-[11px] text-ink leading-relaxed">{verdict.detail}</div>
        {#if gap != null}
          <div class="mt-2 pt-2 border-t border-line/50 text-[10px] text-ink-dim">
            internal − headline gap:
            <span class="num {gap >= 0 ? 'text-accent-bull' : 'text-accent-bear'}">
              {gap >= 0 ? '+' : ''}{gap.toFixed(2)}pp
            </span>
            {#if Math.abs(gap) < 0.05}
              · aligned
            {:else if Math.abs(gap) < 0.2}
              · minor divergence
            {:else}
              · major divergence
            {/if}
          </div>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  :global(.tip-hint) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: rgba(90,169,255,0.18);
    color: #5aa9ff;
    font-size: 9px;
    font-weight: 700;
    font-style: italic;
    cursor: help;
  }
</style>
