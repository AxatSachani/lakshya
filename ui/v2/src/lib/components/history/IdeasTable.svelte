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
  import { t2ReachedAfterT1 } from '$lib/api/idea_helpers';
  import IdeaActions from '../IdeaActions.svelte';
  // History tab intentionally does NOT show the Place-trade button — that
  // action belongs only on the dashboard's open-ideas list where the trade
  // is actionable. (User request 2026-08-12.)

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
          {@const t2r = t2ReachedAfterT1(i)}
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
              {#if t2r.reached}
                <span class="text-[9px] uppercase px-1 py-0.5 rounded bg-accent-bull/20 text-accent-bull font-semibold tracking-wide ml-1"
                      title={`Price stretched past T2 by ${t2r.overshoot_pct?.toFixed(1)}% after T1 sealed. Scale-out to T2 would have paid.`}>
                  ✓ T2 reached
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
            <tr class="expand-row">
              <td colspan="13">
                <!-- Legacy .detail-grid: labels bold-uppercase above values, auto-fit columns -->
                <div class="detail-grid">
                  <div><b>Spot / Stop / Risk</b> {i.spot != null ? fmtNum(i.spot, 2) : '—'} · {i.stop != null ? fmtNum(i.stop, 2) : '—'} {#if i.risk_points != null}({fmtNum(i.risk_points, 1)} pts){/if}</div>
                  <div><b>Entry premium</b> ₹{i.enrichment?.premium?.entry != null ? fmtNum(i.enrichment.premium.entry, 2) : (i.premium_at_emit != null ? fmtNum(i.premium_at_emit, 2) : '—')}</div>
                  <div><b>T1 premium</b> {#if i.enrichment?.premium?.target_1 != null}₹{fmtNum(i.enrichment.premium.target_1, 2)} {#if i.enrichment.premium.pct_t1 != null}<span class="up">+{i.enrichment.premium.pct_t1}%</span>{/if}{:else}—{/if}</div>
                  <div><b>T2 premium</b> {#if i.enrichment?.premium?.target_2 != null}₹{fmtNum(i.enrichment.premium.target_2, 2)} {#if i.enrichment.premium.pct_t2 != null}<span class="up">+{i.enrichment.premium.pct_t2}%</span>{/if}{:else}—{/if}</div>
                  <div><b>Stop premium</b> {i.enrichment?.premium?.stop != null ? '₹' + fmtNum(i.enrichment.premium.stop, 2) : '—'}</div>
                  <div><b>Δ · θ · IV</b> {i.delta != null ? i.delta.toFixed(2) : '—'} · {i.theta != null ? i.theta.toFixed(1) : '—'} · {i.iv != null ? i.iv.toFixed(1) : '—'}</div>
                  <div><b>IV regime · Max Pain</b> {i.iv_regime || '—'} · {i.max_pain || '—'} {#if i.max_pain_bias}<span class="dim">({i.max_pain_bias})</span>{/if}</div>
                  <div><b>PCR</b> {i.pcr != null ? i.pcr.toFixed(2) : '—'}</div>
                  <div><b>Confidence</b> {i.confidence || '—'}</div>
                  {#if i.engine_version}<div><b>Engine</b> <span class="mono">{i.engine_version}</span></div>{/if}
                  {#if i.created_at}<div><b>Created</b> {new Date(i.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>{/if}
                  {#if i.followed_at}<div><b>Followed at</b> {new Date(i.followed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>{/if}
                  {#if i.hit_t1_at}<div><b>Hit T1 at</b> {new Date(i.hit_t1_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>{/if}
                  {#if i.hit_t2_at}<div><b>Hit T2 at</b> {new Date(i.hit_t2_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>{/if}
                  {#if i.hit_stop_at}<div><b>Hit Stop at</b> {new Date(i.hit_stop_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>{/if}
                  {#if i.dismissed_at}<div><b>Dismissed at</b> {new Date(i.dismissed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div>{/if}
                </div>

                {#if i.reasoning?.length}
                  <ul class="reasoning">
                    {#each i.reasoning as r}<li>{r}</li>{/each}
                  </ul>
                {/if}

                {#if i.warnings?.length}
                  <div class="warnings">
                    <div class="w-head">Warnings</div>
                    <ul>{#each i.warnings as w}<li>{w}</li>{/each}</ul>
                  </div>
                {/if}

                <!-- Auto-label block (legacy visual) -->
                {#if i.auto_label_run_at || i.auto_label_error}
                  <div class="auto-label-block">
                    <div class="al-head">
                      <span class="al-tag">🤖 Auto-label · run {new Date(i.auto_label_run_at || Date.now()).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</span>
                      {#if i.auto_label_error}
                        <span class="badge auto_hit_sl">error</span>
                      {:else if i.auto_label_status}
                        <span class="badge auto_{i.auto_label_status}">{i.auto_label_status.replace('_', ' ')}</span>
                      {/if}
                    </div>
                    {#if i.auto_label_error}
                      <div class="al-err">{i.auto_label_error}</div>
                    {:else if i.auto_label_trace?.summary}
                      <div class="al-body">{i.auto_label_trace.summary}</div>
                    {/if}
                    {#if i.auto_label_max_favor_pct != null || i.auto_label_max_adverse_pct != null}
                      <div class="al-meta">
                        {#if i.auto_label_max_favor_pct != null}<span>MFE <b class="up">+{i.auto_label_max_favor_pct.toFixed(1)}%</b>{#if i.auto_label_bars_to_mfe != null}<span class="dim"> @ {i.auto_label_bars_to_mfe}m</span>{/if}</span>{/if}
                        {#if i.auto_label_max_adverse_pct != null}<span>MAE <b class="down">{i.auto_label_max_adverse_pct.toFixed(1)}%</b>{#if i.auto_label_bars_to_mae != null}<span class="dim"> @ {i.auto_label_bars_to_mae}m</span>{/if}</span>{/if}
                        {#if i.auto_label_bars_to_outcome != null}<span>Bars→outcome <b>{i.auto_label_bars_to_outcome}m</b></span>{/if}
                        {#if i.auto_label_trail_status}<span>Trail <b>{i.auto_label_trail_status}</b>{#if i.auto_label_trail_price != null}<span class="dim"> @ ₹{i.auto_label_trail_price.toFixed(1)}</span>{/if}</span>{/if}
                        {#if i.auto_label_sl_cause}<span>SL cause <b class="warn">{i.auto_label_sl_cause}</b></span>{/if}
                      </div>
                    {/if}
                    {#if i.auto_label_near_miss}
                      <div class="near-miss-banner"><b>Near miss:</b> came within 2% of {i.auto_label_status === 'hit_sl' ? 'T1' : 'T2'} before {i.auto_label_status === 'hit_sl' ? 'reversing to SL' : 'terminal'}.</div>
                    {/if}
                  </div>
                {/if}

                {#if i.invalidation}
                  <div class="invalidation" title="Structural condition that invalidates the setup. If it fires before SL, the labeler tags SL as 'thesis_invalidated_pre_sl'.">
                    <b>Invalidation:</b> {i.invalidation}
                  </div>
                {/if}

                <!-- Action bar -->
                <div class="actions-wrap">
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

<style>
  /* Legacy /history.html expanded-row visuals — ported verbatim so the
     expanded row looks/feels the same as the old page. Scoped to this
     component. */
  tr.expand-row td {
    background: #0a0d12;
    padding: 16px;
    border-top: none;
  }
  .detail-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 12px 24px;
    margin-bottom: 12px;
    font: 12px ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .detail-grid > div {
    font-size: 11px;
    color: #c9d1d9;
    font-variant-numeric: tabular-nums;
  }
  .detail-grid b {
    display: block;
    font-size: 9px;
    color: #8b949e;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    margin-bottom: 2px;
  }
  .detail-grid .up   { color: #14d68a; font-weight: 600; }
  .detail-grid .down { color: #f85149; font-weight: 600; }
  .detail-grid .dim  { color: #8b949e; font-size: 10px; }
  .detail-grid .mono { font-family: ui-monospace, 'SF Mono', Menlo, monospace; }

  .reasoning {
    padding-left: 16px;
    margin: 8px 0;
    color: #8b949e;
    font: 12px ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .reasoning li {
    margin-bottom: 3px;
    font-size: 10.5px;
    color: #c9d1d9;
  }

  .warnings {
    margin: 8px 0;
    padding: 8px 12px;
    background: rgba(255, 181, 71, 0.06);
    border-left: 3px solid #ffb547;
    border-radius: 4px;
    font: 12px ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .warnings .w-head {
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: #ffb547;
    font-weight: 600;
    margin-bottom: 4px;
  }
  .warnings ul { padding-left: 18px; }
  .warnings li { font-size: 10.5px; color: #c9d1d9; margin-bottom: 2px; }

  /* Auto-label block (legacy) */
  .auto-label-block {
    background: rgba(88, 166, 255, 0.05);
    border: 1px solid rgba(88, 166, 255, 0.18);
    border-radius: 5px;
    padding: 10px 12px;
    margin: 10px 0;
    font: 12px ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .auto-label-block .al-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
    font-size: 10px;
    color: #8b949e;
    text-transform: uppercase;
    letter-spacing: 0.6px;
  }
  .auto-label-block .al-tag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .auto-label-block .al-body {
    font-size: 11.5px;
    line-height: 1.6;
    color: #c9d1d9;
    font-variant-numeric: tabular-nums;
  }
  .auto-label-block .al-err {
    color: #f85149;
    font-size: 11px;
  }
  .auto-label-block .al-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 10px;
    color: #8b949e;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px dashed #30363d;
  }
  .auto-label-block .al-meta span b { color: #c9d1d9; font-weight: 600; }
  .auto-label-block .al-meta .up    { color: #14d68a; }
  .auto-label-block .al-meta .down  { color: #f85149; }
  .auto-label-block .al-meta .warn  { color: #ffb547; }
  .auto-label-block .al-meta .dim   { color: #8b949e; font-weight: 400; }

  .badge {
    padding: 2px 6px;
    border-radius: 3px;
    font-size: 9.5px;
    font-weight: 600;
    text-transform: capitalize;
  }
  .badge.auto_hit_t1 { background: rgba(20, 214, 138, 0.15); color: #14d68a; }
  .badge.auto_hit_t2 { background: rgba(20, 214, 138, 0.25); color: #14d68a; }
  .badge.auto_hit_sl { background: rgba(248, 81, 73, 0.15); color: #f85149; }
  .badge.auto_expired,
  .badge.auto_never_triggered { background: rgba(139, 148, 158, 0.15); color: #8b949e; }

  .near-miss-banner {
    background: rgba(255, 181, 71, 0.10);
    border-left: 3px solid #ffb547;
    padding: 6px 10px;
    border-radius: 4px;
    font-size: 11px;
    margin: 6px 0 0;
    color: #ffb547;
    font: 12px ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .near-miss-banner b { color: #ffb547; }

  .invalidation {
    margin: 8px 0 0;
    padding: 6px 10px;
    background: rgba(139, 148, 158, 0.06);
    border-left: 2px solid #30363d;
    border-radius: 3px;
    font-size: 10px;
    color: #8b949e;
    font-style: italic;
    font: 12px ui-monospace, 'SF Mono', Menlo, monospace;
  }
  .invalidation b { color: #c9d1d9; font-style: normal; font-weight: 600; }

  .actions-wrap {
    margin-top: 12px;
    padding-top: 10px;
    border-top: 1px dashed #30363d;
  }

  /* Expanded row highlight — matches legacy .expanded first-cell accent */
  tbody tr[data-open] td:first-child {
    border-left: 2px solid #58a6ff;
    padding-left: 8px;
  }
</style>
