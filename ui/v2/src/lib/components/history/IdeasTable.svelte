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
  import IdeaActions from '../IdeaActions.svelte';

  let { ideas, onChanged }: { ideas: Idea[]; onChanged?: (updated: Idea) => void } = $props();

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
                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-[11px]">
                  <!-- Column 1: spot + premium levels -->
                  <div class="space-y-1">
                    <div class="text-[9px] uppercase tracking-wider text-ink-dim font-medium mb-1">Levels</div>
                    {#if i.spot != null}<div title="Underlying spot price at emit."><span class="text-ink-dim">Spot</span> <span class="num text-ink">{fmtNum(i.spot, 2)}</span></div>{/if}
                    {#if i.stop != null}
                      <div title="Spot-level stop — hit this and the setup is invalidated."><span class="text-ink-dim">Spot stop</span> <span class="num text-ink">{fmtNum(i.stop, 2)}</span> {#if i.risk_points != null}<span class="text-[9px] text-ink-dim">({fmtNum(i.risk_points, 1)} pts)</span>{/if}</div>
                    {/if}
                    {#if i.enrichment?.premium?.entry != null}<div title="Entry premium — expected option price at entry."><span class="text-ink-dim">Entry ₹</span> <span class="num text-ink">₹{fmtNum(i.enrichment.premium.entry, 2)}</span></div>{/if}
                    {#if i.enrichment?.premium?.stop != null}<div title="Stop premium — exit at this option price if hit."><span class="text-ink-dim">Stop ₹</span> <span class="num text-accent-bear/80">₹{fmtNum(i.enrichment.premium.stop, 2)}</span></div>{/if}
                    {#if i.enrichment?.premium?.target_1 != null}<div title="T1 premium — first profit target."><span class="text-ink-dim">T1 ₹</span> <span class="num text-accent-bull/80">₹{fmtNum(i.enrichment.premium.target_1, 2)}</span> {#if i.enrichment.premium.pct_t1 != null}<span class="text-[9px] text-accent-bull/60">+{i.enrichment.premium.pct_t1}%</span>{/if}</div>{/if}
                    {#if i.enrichment?.premium?.target_2 != null}<div title="T2 premium — extended profit target."><span class="text-ink-dim">T2 ₹</span> <span class="num text-accent-bull/80">₹{fmtNum(i.enrichment.premium.target_2, 2)}</span> {#if i.enrichment.premium.pct_t2 != null}<span class="text-[9px] text-accent-bull/60">+{i.enrichment.premium.pct_t2}%</span>{/if}</div>{/if}
                  </div>

                  <!-- Column 2: greeks + IV + max pain + PCR -->
                  <div class="space-y-1">
                    <div class="text-[9px] uppercase tracking-wider text-ink-dim font-medium mb-1">Greeks &amp; regime</div>
                    {#if i.delta != null}<div title="Delta — premium sensitivity to a 1-point spot move."><span class="text-ink-dim">Δ</span> <span class="num text-ink">{i.delta.toFixed(2)}</span></div>{/if}
                    {#if i.theta != null}<div title="Theta — daily premium decay in ₹."><span class="text-ink-dim">θ</span> <span class="num text-ink">{i.theta.toFixed(1)}</span></div>{/if}
                    {#if i.iv != null}<div title="Leg IV at emit + ATM IV regime."><span class="text-ink-dim">IV</span> <span class="num text-ink">{i.iv.toFixed(1)}</span> <span class="text-[9px] text-ink-dim">({i.iv_regime ?? '—'})</span></div>{/if}
                    {#if i.max_pain != null}<div title="Max Pain strike + directional bias."><span class="text-ink-dim">Max Pain</span> <span class="num text-ink">{i.max_pain}</span> <span class="text-[9px] text-ink-dim">({i.max_pain_bias ?? '—'})</span></div>{/if}
                    {#if i.pcr != null}<div title="Put-Call ratio at emit."><span class="text-ink-dim">PCR</span> <span class="num text-ink">{i.pcr.toFixed(2)}</span></div>{/if}
                    {#if i.confidence}<div title="Confidence tier assigned at emit."><span class="text-ink-dim">Conf</span> <span class="text-ink">{i.confidence}</span></div>{/if}
                    {#if i.engine_version}<div title="Which engine emitted this idea."><span class="text-ink-dim">Engine</span> <span class="font-mono text-ink">{i.engine_version}</span></div>{/if}
                  </div>

                  <!-- Column 3: excursion / auto-label KPIs -->
                  <div class="space-y-1">
                    <div class="text-[9px] uppercase tracking-wider text-ink-dim font-medium mb-1">Excursion</div>
                    {#if i.auto_label_max_favor_pct != null}<div title="Max Favorable Excursion — peak return before terminal."><span class="text-ink-dim">MFE</span> <span class="num text-accent-bull">{i.auto_label_max_favor_pct >= 0 ? '+' : ''}{i.auto_label_max_favor_pct.toFixed(1)}%</span> {#if i.auto_label_bars_to_mfe != null}<span class="text-[9px] text-ink-dim">@ {i.auto_label_bars_to_mfe}m</span>{/if}</div>{/if}
                    {#if i.auto_label_max_adverse_pct != null}<div title="Max Adverse Excursion — deepest drawdown before terminal."><span class="text-ink-dim">MAE</span> <span class="num text-accent-bear">{i.auto_label_max_adverse_pct.toFixed(1)}%</span> {#if i.auto_label_bars_to_mae != null}<span class="text-[9px] text-ink-dim">@ {i.auto_label_bars_to_mae}m</span>{/if}</div>{/if}
                    {#if i.auto_label_bars_to_outcome != null}<div title="Minutes from entry to terminal outcome."><span class="text-ink-dim">Bars→outcome</span> <span class="num text-ink">{i.auto_label_bars_to_outcome}m</span></div>{/if}
                    {#if i.auto_label_trail_status}<div title="What a 5m EMA21 trail-stop would have done."><span class="text-ink-dim">Trail</span> <span class="text-ink">{i.auto_label_trail_status}</span></div>{/if}
                    {#if i.auto_label_sl_cause}<div title="Why the auto-labeler thinks this SL trade died."><span class="text-ink-dim">SL cause</span> <span class="text-accent-warn/90">{i.auto_label_sl_cause}</span></div>{/if}
                  </div>

                  <!-- Column 4: timestamps -->
                  <div class="space-y-1">
                    <div class="text-[9px] uppercase tracking-wider text-ink-dim font-medium mb-1">Timeline (IST)</div>
                    {#if i.created_at}<div><span class="text-ink-dim">Created</span> <span class="text-ink">{new Date(i.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
                    {#if i.followed_at}<div><span class="text-ink-dim">Followed</span> <span class="text-accent-info">{new Date(i.followed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
                    {#if i.hit_t1_at}<div><span class="text-ink-dim">Hit T1</span> <span class="text-accent-bull">{new Date(i.hit_t1_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
                    {#if i.hit_t2_at}<div><span class="text-ink-dim">Hit T2</span> <span class="text-accent-bull">{new Date(i.hit_t2_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
                    {#if i.hit_stop_at}<div><span class="text-ink-dim">Hit Stop</span> <span class="text-accent-bear">{new Date(i.hit_stop_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
                    {#if i.dismissed_at}<div><span class="text-ink-dim">Dismissed</span> <span class="text-ink-muted">{new Date(i.dismissed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
                    {#if i.auto_label_run_at}<div><span class="text-ink-dim">Auto-label run</span> <span class="text-ink">{new Date(i.auto_label_run_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' })}</span></div>{/if}
                  </div>
                </div>

                {#if i.reasoning?.length || i.warnings?.length}
                  <div class="mt-3 pt-2 border-t border-line/40 grid grid-cols-1 md:grid-cols-2 gap-4">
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
                  </div>
                {/if}

                {#if i.auto_label_trace?.summary}
                  <div class="mt-3 pt-2 border-t border-line/40">
                    <div class="text-[9px] uppercase tracking-wider text-ink-dim mb-1 font-medium">Auto-label narrative</div>
                    <div class="text-ink text-[11px] leading-relaxed">{i.auto_label_trace.summary}</div>
                  </div>
                {/if}

                {#if i.invalidation}
                  <div class="mt-2 text-[10px] text-ink-muted italic"
                       title="Structural condition that invalidates the setup.">Invalidation: {i.invalidation}</div>
                {/if}

                <!-- Action bar -->
                <div class="mt-3 pt-2 border-t border-line/40">
                  <IdeaActions idea={i} onChanged={onChanged} />
                </div>
              </td>
            </tr>
          {/if}
        {/each}
      </tbody>
    </table>
  </div>
</div>
