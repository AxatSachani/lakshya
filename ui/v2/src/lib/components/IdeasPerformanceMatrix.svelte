<script lang="ts">
  import type { Idea } from '$lib/api/types';

  let { ideas }: { ideas: Idea[] } = $props();

  // Only closed & auto-labeled ideas count toward stats
  function isWin(i: Idea): boolean {
    return i.auto_label_status === 'hit_t1' || i.auto_label_status === 'hit_t2';
  }
  function isLoss(i: Idea): boolean {
    return i.auto_label_status === 'hit_sl';
  }
  function isCounted(i: Idea): boolean { return isWin(i) || isLoss(i); }

  let counted = $derived(ideas.filter(isCounted));

  // ── Confidence × Trade type matrix ───────────────────────────────────
  type Cell = { count: number; wins: number };
  const CONFS = ['High', 'Medium', 'Low'] as const;
  const TYPES = ['CE_buy', 'PE_buy'] as const;

  let matrix = $derived.by<Record<string, Cell>>(() => {
    const m: Record<string, Cell> = {};
    for (const conf of CONFS) {
      for (const t of TYPES) {
        m[`${conf}|${t}`] = { count: 0, wins: 0 };
      }
    }
    for (const i of counted) {
      const key = `${i.confidence || 'Low'}|${i.trade_type}`;
      if (!m[key]) m[key] = { count: 0, wins: 0 };
      m[key].count++;
      if (isWin(i)) m[key].wins++;
    }
    return m;
  });

  // ── Hour of day (IST) ─────────────────────────────────────────────
  function istHour(iso?: string): number | null {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
    return ist.getUTCHours();
  }
  const HOURS = [9, 10, 11, 12, 13, 14, 15]; // market hours 9-15 IST

  let byHour = $derived.by(() => {
    const m: Record<number, Cell> = {};
    for (const h of HOURS) m[h] = { count: 0, wins: 0 };
    for (const i of counted) {
      const h = istHour(i.created_at);
      if (h == null || !HOURS.includes(h)) continue;
      m[h].count++;
      if (isWin(i)) m[h].wins++;
    }
    return m;
  });

  // ── Overall stats ────────────────────────────────────────────────────
  let overall = $derived.by(() => {
    const c = counted.length;
    const wins = counted.filter(isWin).length;
    const losses = counted.filter(isLoss).length;
    const mfeVals = counted.map((i) => i.auto_label_max_favor_pct).filter((v): v is number => v != null);
    const maeVals = counted.map((i) => i.auto_label_max_adverse_pct).filter((v): v is number => v != null);
    const avgMfe = mfeVals.length ? mfeVals.reduce((s, x) => s + x, 0) / mfeVals.length : null;
    const avgMae = maeVals.length ? maeVals.reduce((s, x) => s + x, 0) / maeVals.length : null;
    return { count: c, wins, losses, wr: c > 0 ? (wins / c) * 100 : null, avgMfe, avgMae };
  });

  // ── Best / worst trades ──────────────────────────────────────────────
  let best = $derived.by(() => {
    const arr = counted.filter((i) => i.auto_label_max_favor_pct != null);
    arr.sort((a, b) => (b.auto_label_max_favor_pct ?? 0) - (a.auto_label_max_favor_pct ?? 0));
    return arr.slice(0, 3);
  });
  let worst = $derived.by(() => {
    const arr = counted.filter((i) => i.auto_label_max_adverse_pct != null);
    arr.sort((a, b) => (a.auto_label_max_adverse_pct ?? 0) - (b.auto_label_max_adverse_pct ?? 0));
    return arr.slice(0, 3);
  });

  function wrColor(wr: number | null, n: number): string {
    if (wr == null || n === 0) return 'rgba(94,104,119,0.10)';
    if (n < 3) return `rgba(139,150,168,${(0.10 + wr / 200).toFixed(2)})`;
    if (wr >= 60) return `rgba(38,215,130,${(0.20 + (wr - 60) / 100).toFixed(2)})`;
    if (wr >= 40) return `rgba(255,170,51,${(0.15 + (wr - 40) / 200).toFixed(2)})`;
    return `rgba(255,85,119,${(0.20 + (40 - wr) / 100).toFixed(2)})`;
  }
  function wrText(wr: number | null): string {
    if (wr == null) return '—';
    return wr.toFixed(0) + '%';
  }

  function labelHour(h: number): string {
    return h + ':00';
  }
</script>

<div class="card overflow-hidden"
     data-tip="Backward-looking performance stats for this index. Only counts ideas that were auto-labeled to hit_t1 / hit_t2 (win) or hit_sl (loss). Confidence × Trade-type matrix shows which cohorts actually work. Hour-of-day heatmap reveals when your setups pay best. Best/worst list highlights the extremes.">
  <div class="px-3 py-2 border-b border-line flex items-center gap-2 flex-wrap">
    <span class="text-xs uppercase tracking-wider text-ink-muted">Performance Analytics</span>
    <span class="text-[10px] text-ink-dim">based on {overall.count} auto-labeled ideas</span>
    {#if overall.wr != null}
      <span class="ml-auto text-[11px] uppercase font-semibold {overall.wr >= 50 ? 'text-accent-bull' : 'text-accent-bear'}">
        overall {overall.wr.toFixed(0)}% WR
      </span>
    {/if}
  </div>

  {#if overall.count === 0}
    <div class="p-4 text-xs text-ink-dim text-center">
      No auto-labeled ideas for this index yet.
      <div class="text-[10px] mt-1">Run auto-label on closed ideas from the History page to populate.</div>
    </div>
  {:else}
    <div class="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-line/40">
      <!-- Confidence × Type matrix -->
      <div class="p-3">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim mb-2">Confidence × Trade Type</div>
        <div class="grid grid-cols-3 gap-1 text-[10px]">
          <div></div>
          <div class="text-center text-accent-bull font-semibold uppercase text-[9px]">CE</div>
          <div class="text-center text-accent-bear font-semibold uppercase text-[9px]">PE</div>
          {#each CONFS as conf}
            {@const ceCell = matrix[`${conf}|CE_buy`]}
            {@const peCell = matrix[`${conf}|PE_buy`]}
            {@const ceWr = ceCell.count > 0 ? (ceCell.wins / ceCell.count) * 100 : null}
            {@const peWr = peCell.count > 0 ? (peCell.wins / peCell.count) * 100 : null}
            <div class="text-[10px] uppercase tracking-wider text-ink-dim self-center">{conf}</div>
            <div class="rounded p-2 text-center" style="background: {wrColor(ceWr, ceCell.count)};">
              <div class="text-[12px] font-bold text-ink">{wrText(ceWr)}</div>
              <div class="text-[9px] text-ink-dim num">{ceCell.wins}/{ceCell.count}</div>
            </div>
            <div class="rounded p-2 text-center" style="background: {wrColor(peWr, peCell.count)};">
              <div class="text-[12px] font-bold text-ink">{wrText(peWr)}</div>
              <div class="text-[9px] text-ink-dim num">{peCell.wins}/{peCell.count}</div>
            </div>
          {/each}
        </div>
        {#if overall.avgMfe != null && overall.avgMae != null}
          <div class="mt-3 pt-2 border-t border-line/40 text-[10px] text-ink-dim">
            avg peak MFE
            <span class="num text-accent-bull">{overall.avgMfe >= 0 ? '+' : ''}{overall.avgMfe.toFixed(1)}%</span>
            <span class="mx-1">·</span>
            avg peak MAE
            <span class="num text-accent-bear">{overall.avgMae.toFixed(1)}%</span>
          </div>
        {/if}
      </div>

      <!-- Hour-of-day heatmap -->
      <div class="p-3">
        <div class="text-[10px] uppercase tracking-wider text-ink-dim mb-2">Win Rate by Hour (IST)</div>
        <div class="grid grid-cols-7 gap-1 text-[10px]">
          {#each HOURS as h}
            {@const cell = byHour[h]}
            {@const wr = cell.count > 0 ? (cell.wins / cell.count) * 100 : null}
            <div class="rounded p-1.5 text-center" style="background: {wrColor(wr, cell.count)};">
              <div class="text-[9px] text-ink-dim">{labelHour(h)}</div>
              <div class="text-[11px] font-bold text-ink">{wrText(wr)}</div>
              <div class="text-[8px] text-ink-dim num">{cell.wins}/{cell.count}</div>
            </div>
          {/each}
        </div>
        <div class="mt-3 pt-2 border-t border-line/40 grid grid-cols-2 gap-2 text-[10px]">
          <div>
            <div class="text-accent-bull uppercase tracking-wider mb-0.5">Best trades</div>
            {#each best as b (b.id)}
              <div class="num text-[10px] text-ink truncate">
                <span class="text-accent-bull">+{b.auto_label_max_favor_pct?.toFixed(1)}%</span>
                <span class="text-ink-dim ml-1">{b.strike ?? '—'} {b.trade_type === 'CE_buy' ? 'CE' : 'PE'}</span>
              </div>
            {/each}
            {#if !best.length}<div class="text-ink-dim">—</div>{/if}
          </div>
          <div>
            <div class="text-accent-bear uppercase tracking-wider mb-0.5">Worst trades</div>
            {#each worst as w (w.id)}
              <div class="num text-[10px] text-ink truncate">
                <span class="text-accent-bear">{w.auto_label_max_adverse_pct?.toFixed(1)}%</span>
                <span class="text-ink-dim ml-1">{w.strike ?? '—'} {w.trade_type === 'CE_buy' ? 'CE' : 'PE'}</span>
              </div>
            {/each}
            {#if !worst.length}<div class="text-ink-dim">—</div>{/if}
          </div>
        </div>
      </div>
    </div>
  {/if}
</div>
