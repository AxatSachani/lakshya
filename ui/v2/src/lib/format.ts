// Indian-locale formatters reused across L0/L1/L2/L3.

export function fmtNum(n: number | null | undefined, d = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtCompact(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 1e7) return (n / 1e7).toFixed(2) + 'Cr';
  if (Math.abs(n) >= 1e5) return (n / 1e5).toFixed(2) + 'L';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  return String(n);
}

export function fmtPct(n: number | null | undefined, d = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const s = n.toFixed(d);
  return (n >= 0 ? '+' : '') + s + '%';
}

export function fmtPoints(n: number | null | undefined, d = 2): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const s = fmtNum(Math.abs(n), d);
  return (n >= 0 ? '+' : '-') + s;
}

// Parse "27MAY2026" → Date at 15:30 IST.
export function parseExpiry(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = s.match(/^(\d{1,2})([A-Z]{3})(\d{4})$/i);
  if (!m) return null;
  const months: Record<string, number> = {
    JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
    JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11
  };
  const mo = months[m[2].toUpperCase()];
  if (mo == null) return null;
  return new Date(Date.UTC(+m[3], mo, +m[1], 10, 0, 0)); // 15:30 IST = 10:00 UTC
}

export function ttmHuman(s: string | null | undefined, nowMs = Date.now()): string {
  const d = parseExpiry(s);
  if (!d) return '—';
  const ms = d.getTime() - nowMs;
  if (ms <= 0) return 'expired';
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function biasTone(b: 'Bullish' | 'Bearish' | 'Neutral' | string | undefined):
  'bull' | 'bear' | 'neutral' {
  if (b === 'Bullish') return 'bull';
  if (b === 'Bearish') return 'bear';
  return 'neutral';
}
