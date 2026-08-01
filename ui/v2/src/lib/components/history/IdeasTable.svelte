<script lang="ts">
  // Rich table view for the /history route — replaces the legacy
  // <table id="ideas-tbl"> with SvelteKit + Tailwind. Same columns and
  // expansion behavior: Date · Symbol · Trade · Conf · Strike · Spot ·
  // Entry ₹ · Stop ₹ · T1 ₹ · T2 ₹ · Status · P&L · Notes.
  //
  // Click a row to expand its full detail (reasoning, warnings, greeks,
  // auto-label narrative). Same information IdeaTile shows, laid out
  // horizontally so an analyst can scan 100 rows at once.

  import type { Idea } from '$lib/api/types';
  import { fmtNum } from '$lib/format';

  let { ideas }: { ideas: Idea[] } = $props();

  let expanded = $state<Set<number>>(new Set());
  function toggle(id: number) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id); else next.add(id);
    expanded = next;
  }

  function fmtIstDate(iso: string | undefined): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'Asia/Kolkata' });
  }
  function fmtIstTime(iso: string | undefined): string {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
  }

  function fmtExpiry(s: string | null | undefined): string | null {
    if (!s) return null;
    const m = String(s).replace(/-/g, '').match(/^(\d{1,2})([A-Z]{3})(?:\d{2,4})?$/i);
    return m ? m[1].padStart(2, '0') + m[2].toUpperCase() : null;
  }
  // Compact leg-symbol pretty-print. Priority: enrichment (highest fidelity), then
  // parse legSymbol for NSE / BSE naming schemes.
  function prettyLeg(idea: Idea): { prefix: string; strike: string } | null {
    const e = idea.enrichment;
    if (e?.underlying && e?.pickedStrike && e?.expiry) {
      const tt = idea.trade_type === 'CE_buy' ? 'CE' : idea.trade_type === 'PE_buy' ? 'PE' : '';
      const exp = fmtExpiry(e.expiry);
      if (exp && tt) return { prefix: `${e.underlying}${exp}`, strike: `${e.pickedStrike}${tt}` };
    }
    const leg = idea.leg_symbol;
    if (!leg) return null;
    const isBse = /^(SENSEX|BANKEX)/.test(leg);
    if (!isBse) {
      const m = leg.match(/^([A-Z]+?)(\d{1,2})([A-Z]{3})(\d{2})(\d{3,7})(CE|PE)$/);
      if (m) return { prefix: `${m[1]}${m[2]}${m[3]}`, strike: `${m[5]}${m[6]}` };
    }
    const m = leg.match(/^([A-Z]+?)(\d{1,2})([A-Z]{3})(\d{3,7})(CE|PE)$/);
    if (m) return { prefix: `${m[1]}${m[2]}${m[3]}`, strike: `${m[4]}${m[5]}` };
    return { prefix: leg, strike: '' };
  }

  // Realised P&L for manually terminated trades (matches legacy formula).
  function realizedPL(i: Idea): { pct: number; rupees: number; cls: string } | null {
    const prem = i.enrichment?.premium;
    if (!prem || prem.entry == null) return null;
    let outcome: number | null = null;
    if (i.status === 'hit_t1' && prem.target_1 != null) outcome = prem.target_1;
    else if (i.status === 'hit_t2' && prem.target_2 != null) outcome = prem.target_2;
    else if (i.status === 'hit_stop' && prem.stop != null) outcome = prem.stop;
    if (outcome == null) return null;
    const pct = ((outcome - prem.entry) / prem.entry) * 100;
    return { pct, rupees: outcome - prem.entry, cls: pct >= 0 ? 'text-accent-bull' : 'text-accent-bear' };
  }

  // Colored status pill class
  function statusPill(status: string): string {
    if (status === 'hit_t2') return 'text-accent-bull bg-accent-bull/25';
    if (status === 'hit_t1') return 'text-accent-bull bg-accent-bull/15';
    if (status === 'followed') return 'text-accent-info bg-accent-info/15';
    if (status === 'open') return 'text-accent-info bg-accent-info/15';
    if (status === 'hit_stop') return 'text-accent-bear bg-accent-bear/15';
    if (status === 'dismissed') return 'text-ink-muted bg-ink-dim/15';
    return 'text-ink-muted bg-ink-dim/15';
  }
  function autoLabelPill(status: string | null | undefined): { txt: string; cls: string } | null {
    if (!status) return null;
    if (status === 'hit_t1') return { txt: 'T1', cls: 'text-accent-bull' };
    if (status === 'hit_t2') return { txt: 'T2', cls: 'text-accent-bull' };
    if (status === 'hit_sl') return { txt: 'SL', cls: 'text-accent-bear' };
    if (status === 'expired') return { txt: 'exp', cls: 'text-ink-muted' };
    if (status === 'never_triggered') return { txt: 'never', cls: 'text-ink-dim' };
    return { txt: status, cls: 'text-ink-dim' };
  }
</script>

<!-- Horizontally-scrollable container so the table never blows out the page width.
     The <div> owns the scrollbar; <table> itself uses min-width so columns don't collapse. -->
<div class="card overflow-hidden">
  <div class="overflow-x-auto">
    <table class="w-full min-w-[1200px] text-[11px]">
      <thead class="bg-bg-800/60 sticky top-0 z-10">
        <tr class="text-[9px] uppercase text-ink-dim border-b border-line/40">
          <th class="text-left pl-3 py-2 font-medium">Date</th>
          <th class="text-left py-2 font-medium">Symbol</th>
          <th class="text-left py-2 font-medium">Trade</th>
          <th class="text-left py-2 font-medium">Conf</th>
          <th class="text-left py-2 font-medium">Strike</th>
          <th class="text-right py-2 font-medium">Spot</th>
          <th class="text-right py-2 font-medium">Entry ₹</th>
          <th class="text-right py-2 font-medium">Stop ₹</th>
          <th class="text-right py-2 font-medium">T1 ₹</th>
          <th class="text-right py-2 font-medium">T2 ₹</th>
          <th class="text-left py-2 font-medium">Status</th>
          <th class="text-right py-2 font-medium">P&amp;L</th>
          <th class="text-left pr-3 py-2 font-medium">Notes</th>
        </tr>
      </thead>
      <tbody>
        {#each ideas as i (i.id)}
          {@const symShort = i.symbol.replace(/^(NSE|BSE):/, '')}
          {@const prem = i.enrichment?.premium}
          {@const entry = prem?.entry ?? i.premium_at_emit ?? null}
          {@const leg = prettyLeg(i)}
          {@const pl = realizedPL(i)}
          {@const auto = autoLabelPill(i.auto_label_status)}
          {@const isOpen = expanded.has(i.id)}
          {@const notesPreview = i.notes ? (i.notes.length > 22 ? i.notes.slice(0, 22) + '…' : i.notes) : '—'}
          <tr class="border-t border-line/20 hover:bg-bg-700/30 cursor-pointer transition-colors"
              onclick={() => toggle(i.id)}
              title="Click to expand full detail">
            <td class="pl-3 py-1.5">
              <div class="flex items-center gap-1">
                <span class="text-ink-dim text-[10px]">{isOpen ? '▾' : '▸'}</span>
                <div>
                  <div class="text-ink">{fmtIstDate(i.created_at)}</div>
                  <div class="text-[9px] text-ink-dim">{fmtIstTime(i.created_at)} IST</div>
                </div>
              </div>
            </td>
            <td class="py-1.5 font-semibold text-ink">{symShort}</td>
            <td class="py-1.5">
              <span class="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded {i.trade_type === 'CE_buy' ? 'bg-accent-bull/15 text-accent-bull' : 'bg-accent-bear/15 text-accent-bear'}">
                {i.trade_type === 'CE_buy' ? 'CE' : 'PE'}
              </span>
            </td>
            <td class="py-1.5">
              <span class="text-[10px] font-medium px-1.5 py-0.5 rounded
                {i.confidence === 'High' ? 'bg-accent-info/15 text-accent-info'
                 : i.confidence === 'Medium' ? 'bg-accent-warn/15 text-accent-warn'
                 : 'bg-ink-dim/10 text-ink-muted'}">{i.confidence || '—'}</span>
            </td>
            <td class="py-1.5">
              {#if leg}
                <div class="text-[9px] text-ink-dim leading-tight">{leg.prefix}</div>
                <div class="text-ink font-medium leading-tight">{leg.strike}</div>
              {:else}
                <span class="text-ink-dim">—</span>
              {/if}
            </td>
            <td class="py-1.5 num text-right text-ink">{i.spot != null ? fmtNum(i.spot, 2) : '—'}</td>
            <td class="py-1.5 num text-right font-medium text-ink">{entry != null ? '₹' + fmtNum(entry, 2) : '—'}</td>
            <td class="py-1.5 num text-right">
              {#if prem?.stop != null}
                <div class="text-accent-bear/90">{fmtNum(prem.stop, 2)}</div>
                {#if entry != null}<div class="text-[9px] text-accent-bear/60">−₹{fmtNum(entry - prem.stop, 2)}</div>{/if}
              {:else}<span class="text-ink-dim">—</span>{/if}
            </td>
            <td class="py-1.5 num text-right">
              {#if prem?.target_1 != null}
                <div class="text-accent-bull/90">{fmtNum(prem.target_1, 2)}</div>
                {#if prem.pct_t1 != null}<div class="text-[9px] text-accent-bull/60">+{prem.pct_t1}%</div>{/if}
              {:else}<span class="text-ink-dim">—</span>{/if}
            </td>
            <td class="py-1.5 num text-right">
              {#if prem?.target_2 != null}
                <div class="text-accent-bull/90">{fmtNum(prem.target_2, 2)}</div>
                {#if prem.pct_t2 != null}<div class="text-[9px] text-accent-bull/60">+{prem.pct_t2}%</div>{/if}
              {:else}<span class="text-ink-dim">—</span>{/if}
            </td>
            <td class="py-1.5">
              <span class="text-[9px] uppercase font-semibold px-1.5 py-0.5 rounded {statusPill(i.status)}">
                {(i.status || '').replace('_', ' ')}
              </span>
              {#if auto}
                <span class="text-[9px] {auto.cls} ml-1">🤖 {auto.txt}
                  {#if i.auto_label_status === 'hit_sl' && i.auto_label_max_favor_pct != null && i.auto_label_max_favor_pct > 10}
                    <span class="text-ink-dim">(peaked +{i.auto_label_max_favor_pct.toFixed(0)}%)</span>
                  {/if}
                  {#if i.auto_label_near_miss}<span class="text-accent-warn ml-0.5">⚡</span>{/if}
                </span>
              {/if}
            </td>
            <td class="py-1.5 num text-right">
              {#if pl}
                <div class="{pl.cls} font-medium">{pl.pct >= 0 ? '+' : ''}{pl.pct.toFixed(1)}%</div>
                <div class="text-[9px] {pl.cls}/70">{pl.pct >= 0 ? '+' : '−'}₹{Math.abs(pl.rupees).toFixed(2)}</div>
              {:else}
                <span class="text-ink-dim">—</span>
              {/if}
            </td>
            <td class="pr-3 py-1.5 text-ink-muted max-w-[160px] truncate" title={i.notes || ''}>
              {notesPreview}
            </td>
          </tr>

          {#if isOpen}
            <tr class="bg-bg-800/40">
              <td colspan="13" class="px-4 py-3">
                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-[11px]">
                  {#if i.reasoning?.length}
                    <div>
                      <div class="text-[9px] uppercase tracking-wider text-ink-dim mb-1 font-medium">Thesis</div>
                      <ul class="space-y-0.5 pl-3 list-disc marker:text-ink-dim">
                        {#each i.reasoning as r}<li class="text-ink">{r}</li>{/each}
                      </ul>
                    </div>
                  {/if}
                  {#if i.warnings?.length}
                    <div>
                      <div class="text-[9px] uppercase tracking-wider text-accent-warn mb-1 font-medium">Warnings</div>
                      <ul class="space-y-0.5 pl-3 list-disc marker:text-accent-warn/60">
                        {#each i.warnings as w}<li class="text-ink">{w}</li>{/each}
                      </ul>
                    </div>
                  {/if}
                  <div class="grid grid-cols-2 gap-x-3 gap-y-1">
                    {#if i.max_pain != null}
                      <div><div class="text-[9px] uppercase text-ink-dim">Max Pain</div><div class="num text-ink">{i.max_pain} <span class="text-[9px] text-ink-dim">({i.max_pain_bias ?? '—'})</span></div></div>
                    {/if}
                    {#if i.pcr != null}<div><div class="text-[9px] uppercase text-ink-dim">PCR</div><div class="num text-ink">{i.pcr.toFixed(2)}</div></div>{/if}
                    {#if i.iv != null}<div><div class="text-[9px] uppercase text-ink-dim">IV</div><div class="num text-ink">{i.iv.toFixed(1)} <span class="text-[9px] text-ink-dim">({i.iv_regime ?? '—'})</span></div></div>{/if}
                    {#if i.delta != null}<div><div class="text-[9px] uppercase text-ink-dim">Δ</div><div class="num text-ink">{i.delta.toFixed(2)}</div></div>{/if}
                    {#if i.auto_label_max_favor_pct != null}<div><div class="text-[9px] uppercase text-ink-dim">MFE</div><div class="num text-accent-bull">+{i.auto_label_max_favor_pct.toFixed(1)}%</div></div>{/if}
                    {#if i.auto_label_max_adverse_pct != null}<div><div class="text-[9px] uppercase text-ink-dim">MAE</div><div class="num text-accent-bear">{i.auto_label_max_adverse_pct.toFixed(1)}%</div></div>{/if}
                  </div>
                </div>
                {#if i.auto_label_trace?.summary}
                  <div class="mt-3 pt-2 border-t border-line/40">
                    <div class="text-[9px] uppercase tracking-wider text-ink-dim mb-1 font-medium">Auto-label narrative</div>
                    <div class="text-ink text-[11px] leading-relaxed">{i.auto_label_trace.summary}</div>
                  </div>
                {/if}
                {#if i.invalidation}
                  <div class="mt-2 text-[10px] text-ink-muted italic">Invalidation: {i.invalidation}</div>
                {/if}
              </td>
            </tr>
          {/if}
        {/each}
      </tbody>
    </table>
  </div>
</div>
