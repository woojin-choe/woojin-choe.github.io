/**
 * Service-day clock utilities (Asia/Seoul, integer seconds, supports >24:00 like 24:10).
 */

export function parseHHMMToSec(hhmm) {
  if (typeof hhmm === 'number') return hhmm;
  const parts = String(hhmm).trim().split(':').map(Number);
  if (parts.length < 2 || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`Invalid HH:MM time string: ${hhmm}`);
  }
  const [h, m, s = 0] = parts;
  return h * 3600 + m * 60 + s;
}

export function formatServiceSec(sec, showSeconds = false) {
  if (!Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  if (showSeconds) {
    return `${hh}:${mm}:${String(rem).padStart(2, '0')}`;
  }
  return `${hh}:${mm}`;
}

/**
 * Return Monday=0 .. Sunday=6 for a YYYY-MM-DD calendar date (timezone-agnostic date arithmetic).
 */
export function weekdayIndexMon0(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // Sun=0..Sat=6
  return (utcDay + 6) % 7;
}
