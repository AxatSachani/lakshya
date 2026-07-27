<script lang="ts">
  import type { StrikeSnapshot } from '$lib/api/types';
  import { fmtNum } from '$lib/format';

  let { snap }: { snap: StrikeSnapshot | null } = $props();

  let targetPremium = $state(0);
  let initialized = $state(false);

  // Seed once when snap arrives — default to +25% of current LTP as a reasonable T1.
  $effect(() => {
    if (!initialized && snap?.leg.ltp != null) {
      targetPremium = +(snap.leg.ltp * 1.25).toFixed(2);
      initialized = true;
    }
  });

  // Linear delta + gamma quadratic approximation:
  //   ΔP ≈ Δ × Δs + 0.5 × γ × Δs²
  // Solving ΔP for Δs (positive root): Δs = (-Δ + √(Δ² + 2γ·ΔP)) / γ  (when γ ≠ 0)
  // Linear-only fallback when γ tiny: Δs = ΔP / Δ
  let solved = $derived.by(() => {
    if (!snap?.leg) return null;
    const { delta, gamma, ltp } = snap.leg;
    if (delta == null || ltp == null || delta === 0) return null;
    const deltaPremium = targetPremium - ltp;
    let spotMove: number;
    if (gamma && Math.abs(gamma) > 1e-6) {
      const a = 0.5 * gamma;
      const b = delta;
      const c = -deltaPremium;
      const disc = b * b - 4 * a * c;
      if (disc < 0) {
        spotMove = deltaPremium / delta;
      } else {
        const root1 = (-b + Math.sqrt(disc)) / (2 * a);
        const root2 = (-b - Math.sqrt(disc)) / (2 * a);
        // Pick whichever has the same sign as Δp/Δ (the linear approximation direction)
        const want = Math.sign(deltaPremium / delta);
        spotMove = Math.abs(root1) < Math.abs(root2) || Math.sign(root1) === want ? root1 : root2;
      }
    } else {
      spotMove = deltaPremium / delta;
    }
    return { spotMove, targetSpot: snap.spot + spotMove, deltaPremium };
  });

  function preset(pct: number) {
    if (snap?.leg.ltp != null) targetPremium = +(snap.leg.ltp * (1 + pct / 100)).toFixed(2);
  }
</script>

<div class="card card-pad space-y-3">
  <div class="text-xs uppercase tracking-wider text-ink-muted">Target Solver</div>

  {#if !snap}
    <div class="h-24 rounded bg-bg-700/40 animate-pulse"></div>
  {:else}
    <div class="text-[11px] text-ink-dim leading-relaxed">
      Given current Δ/γ, what spot move is needed for the premium to hit your target?
    </div>

    <!-- Target premium input -->
    <label class="block">
      <span class="text-[10px] uppercase text-ink-dim">Target Premium</span>
      <input
        type="number"
        step="0.5"
        bind:value={targetPremium}
        class="w-full mt-1 px-2 py-1.5 rounded bg-bg-900 border border-line text-ink num text-sm focus:border-accent-info outline-none"
      />
    </label>

    <!-- Presets -->
    <div class="flex items-center gap-1.5">
      <span class="text-[10px] text-ink-dim mr-1">presets:</span>
      {#each [10, 25, 50, 100] as p}
        <button class="px-2 py-0.5 text-[10px] rounded bg-bg-700 hover:bg-bg-600 text-ink-muted" onclick={() => preset(p)}>+{p}%</button>
      {/each}
      <button class="px-2 py-0.5 text-[10px] rounded bg-bg-700 hover:bg-bg-600 text-ink-muted" onclick={() => preset(-25)}>-25%</button>
    </div>

    <!-- Solved -->
    {#if solved}
      <div class="rounded-md bg-bg-700/40 p-3 space-y-2">
        <div>
          <div class="text-[10px] uppercase text-ink-dim">Spot needs to move</div>
          <div class={`num text-xl ${solved.spotMove >= 0 ? 'text-accent-bull' : 'text-accent-bear'}`}>
            {solved.spotMove >= 0 ? '+' : ''}{fmtNum(solved.spotMove, 2)} pts
          </div>
        </div>
        <div>
          <div class="text-[10px] uppercase text-ink-dim">Spot target</div>
          <div class="num text-lg text-ink">{fmtNum(solved.targetSpot, 2)}</div>
        </div>
        <div class="text-[10px] text-ink-dim leading-relaxed pt-1 border-t border-line/50">
          Premium change: <span class="num text-ink">{solved.deltaPremium >= 0 ? '+' : ''}{fmtNum(solved.deltaPremium, 2)}</span>
          · uses Δ {snap.leg.delta?.toFixed(3)}{snap.leg.gamma ? ` + γ ${snap.leg.gamma.toFixed(4)}` : ''}.
          Excludes IV/theta drift — large moves over long durations will diverge.
        </div>
      </div>
    {/if}
  {/if}
</div>
