// Index option lot sizes, used only when Angel One's instrument master isn't loaded.
// The exchange revises these from time to time (last change: January 2026 contracts);
// the instrument master's `lotsize` is always the source of truth.
export const FALLBACK_LOT_SIZES = Object.freeze({
  NIFTY: 65,
  BANKNIFTY: 30,
  FINNIFTY: 60,
  MIDCPNIFTY: 120,
  SENSEX: 20,
});
