# Engine Calibration Report — 2026-06-26

Batch auto-label run on 193 archived ideas. Dataset: ideas emitted between early June and 25 June 2026.

| Bucket | Count |
|---|---|
| Attempted | 193 |
| Labelled successfully | 78 |
| Errors (expired contracts) | 115 |
| Entered trades | 55 |
| Never triggered | 23 |
| Expired (no terminal) | 1 |

## Top-level results

- **Win rate (W/closed):** 33.3% (18 wins / 36 losses)
- **Average MFE:** +34.7% peak return
- **Average MAE:** −23.4% peak drawdown
- **Near misses:** 18.2% of entered trades came within 2% of T1 before reversing

## Critical findings

### 1. High confidence = 0% win rate (CRITICAL)

Every High-confidence trade lost. 20/20.

Root cause: every High trade also had the "Max Pain headwind" enrichment warning, but the enrichment's `confidenceShift -= 1` for headwind wasn't strong enough to trigger the downgrade ladder (needs ≤ −1.5). The technical bias score (`bullScore + bearScore ≥ 7`) was overriding the options-market warning.

**Fix applied:** `enrich.js` headwind shift changed `-= 1` → `-= 2`. Single headwind now forces High → Medium downgrade.

### 2. PE_buy + High = 0/13 wins, PE_buy + Medium = 7/12 (58%)

PE_buy at High confidence is the worst single cohort in the dataset. Hypothesis: PE_buy triggers most readily at peak bearish technical bias, but at peak bearish bias the index has already moved down — putting Max Pain above current spot (since Max Pain is sticky), which the engine correctly flags as headwind but doesn't act on.

**Fix:** Resolved by #1's headwind recalibration.

### 3. Time-of-day decay (UNFIXED)

| Window IST | N | WR |
|---|---|---|
| 11:00–12:00 | 15 | **73.3%** |
| 12:00–13:00 | 17 | 23.5% |
| 13:00–14:00 | 6 | 16.7% |
| 14:00–15:00 | 2 | 0% |
| 15:00+ | 12 | **8.3%** |

Win rate degrades monotonically after 12:00 IST. After 14:00 the engine is essentially generating losing trades. The "lunch lull demote" and "skip last 30 min" filters originally opted out of in V1 are strongly supported.

**Status:** Not yet patched. Requires user decision (changes scanner emit behavior).

### 4. Max Pain neutral outperforms (UNFIXED → FIXED)

Max Pain neutral = 67% WR (n=9) — the strongest predictor of a win, but only 16% of trades. Previously not weighted (silent default branch).

**Fix applied:** `enrich.js` neutral branch now adds `+1.5` shift. Acknowledges this is the most predictive single signal in the dataset.

### 5. Peak comes fast, death is slow (UNFIXED)

- Median bars-to-MFE: 9 minutes
- 70% of trades peak in first 15 minutes
- Average bars to SL: 90 minutes

Implication: most trades have a ~75-minute window after peak to exit at profit. The engine waits for level hits (₹value of T1) but the market gives the exit signal much earlier in the form of momentum decay.

**Possible fix (UNFIXED):** Partial-book rule at +20% MFE OR a peak-from-current-decline trail (book remainder when premium retraces 30% from peak).

### 6. Trail-stop simulation: would've saved 34 of 36 SL trades

| Avg saved per trade when trail triggered | +25.4% |

5m EMA21 trail-stop turned the −23.4% avg drawdown into roughly +2% avg outcome. Trail-stop on idea card is a near-must-build.

**Status:** V2 #8 (notification-only) was added but is insufficient — user has to act on each alert. Need a tighter UX (e.g. confirmation dialog with single click).

## Patches applied in this session

```diff
- if (maxPainBias === 'headwind') { confidenceShift -= 1; ... }
+ // 2026-06-26 RECALIBRATION: headwind 27% WR vs neutral 67% WR (n=55 entered)
+ if (maxPainBias === 'headwind') { confidenceShift -= 2; ... }  // forces High → Medium
+ if (maxPainBias === 'neutral')  { confidenceShift += 1.5; ... } // rewards strongest predictor
```

## Recommended next steps (not yet applied)

1. **Session windows (V2 #5):** Block fresh emits after 14:00 IST, demote after 12:30  *(skipped per user)*
2. **Partial booking rule:** Notification at +20% MFE suggesting partial book  *(in progress)*
3. **Tighter trail-stop UX:** Single-click exit from notification + Telegram one-click  *(in progress)*
4. **Re-evaluate after another 50 labelled trades** with new calibration patches applied
5. ~~**Investigate why High tier was so dominated by Max Pain headwind**~~  → **RESOLVED, see below**

## Root-cause investigation (2026-06-26 evening)

Ran correlation analysis on bullScore, RSI, and Max Pain offset for all 20 High-confidence trades. Findings:

| Metric | High (n=20) | Medium (n=24) |
|---|---|---|
| Avg \|spot − MaxPain\| offset | **0.56%** | 0.34% |
| In neutral zone (±0.2% of spot) | **0/20 (0%)** | 9/24 (38%) |
| 15m RSI in extreme zone (>70 or <30) | **20/20 (100%)** | 10/22 (45%) |
| Headwind direction match | **100%** | 63% |

Specifically:
- 7/7 CE_buy + High: Max Pain BELOW spot (100% headwind)
- 13/13 PE_buy + High: Max Pain ABOVE spot (100% headwind)

### Diagnosis: bias-scorer is a contrarian indicator masquerading as continuation

The `bullScore + bearScore ≥ 7` rule fires at peak technical momentum — which is exactly the condition where the index has already moved 0.4–0.8% from morning open. That deterministically positions spot away from the (sticky) Max Pain → headwind.

The technical-bias scorer correctly identifies "trend is strong" but conflates that with "trade is about to happen". By the time bias maxes out, **the move has already happened** and the trade is mean-reversion bait.

### Structural fix applied

```diff
  let finalConfidence = idea.confidence;
  if (confidenceShift >= 1.5) finalConfidence = upgrade(finalConfidence);
  if (confidenceShift <= -1.5) finalConfidence = downgrade(finalConfidence);
+ // Cap High when Max Pain headwind is present
+ if (maxPainBias === 'headwind' && finalConfidence === 'High') {
+   finalConfidence = 'Medium';
+   adjustments.push('cap: MaxPain headwind forces max confidence = Medium');
+ }
```

This is a **confidence cap**, not a shift — no upward override possible from technical bias when Max Pain disagrees. Empirically: this would have correctly demoted all 20 High-confidence trades to Medium where they actually belonged (with their cohort's 54% WR baseline).

### What this means going forward

- Until bullScore-style thresholds are redesigned to detect "trade is about to happen" rather than "move just happened", **High should be gated by Max Pain neutrality / tailwind**.
- A future engine version could revisit by adding "early-in-trend" detection (e.g. price within X% of EMA20 reclaim, or first breakout bar after consolidation) — but that's a V3 redesign, not a tweak.
