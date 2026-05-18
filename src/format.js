/**
 * Shared formatting helpers — used by Notifier + Telegram commands so the
 * same numbers render the same way everywhere.
 */

/**
 * Price formatter that adapts to magnitude.
 * Stocks/SOL/major coins → 2 decimals. Mid-cap → 4. Meme/micro-cap → 6 or 8.
 */
export function fmtPrice(p) {
  if (!isFinite(p) || p <= 0) return '0';
  if (p >= 1) return p.toFixed(2);
  if (p >= 0.01) return p.toFixed(4);
  if (p >= 0.0001) return p.toFixed(6);
  return p.toFixed(8);
}
