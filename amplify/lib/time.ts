// Time helpers. Every time in the app is a UTC epoch in milliseconds; NTES
// strings are Indian Standard Time (UTC+5:30, no daylight saving).

export const MIN = 60_000;
const IST_OFFSET = 330 * MIN;
const DAY = 24 * 60 * MIN;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthIndex = (m: string) => MONTHS.findIndex((x) => x.toLowerCase() === m.toLowerCase());

export function ist(y: number, month0: number, d: number, hh = 0, mm = 0): number {
  return Date.UTC(y, month0, d, hh, mm) - IST_OFFSET;
}

/** IST calendar parts of an epoch. */
export function istParts(epoch: number) {
  const t = new Date(epoch + IST_OFFSET);
  return {
    y: t.getUTCFullYear(),
    m: t.getUTCMonth(),
    d: t.getUTCDate(),
    hh: t.getUTCHours(),
    mm: t.getUTCMinutes(),
    weekday: t.getUTCDay(), // 0 = Sunday
  };
}

/** "17-Dec-2026" -> epoch of 00:00 IST that day. */
export function parseNtesDate(s: string): number {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(s.trim());
  if (!m) throw new Error(`bad NTES date: ${s}`);
  return ist(Number(m[3]), monthIndex(m[2]), Number(m[1]));
}

/** epoch -> "17-Dec-2026" (IST). */
export function formatNtesDate(epoch: number): string {
  const p = istParts(epoch);
  return `${String(p.d).padStart(2, "0")}-${MONTHS[p.m]}-${p.y}`;
}

/** epoch -> "2026-12-17" (IST). */
export function isoDate(epoch: number): string {
  const p = istParts(epoch);
  return `${p.y}-${String(p.m + 1).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

export function fromIsoDate(s: string): number {
  const [y, m, d] = s.split("-").map(Number);
  return ist(y, m - 1, d);
}

export const addDays = (epoch: number, n: number) => epoch + n * DAY;

/**
 * "21:30 17-Dec" -> epoch. NTES leaves out the year, so pick the year that puts
 * the time closest to `ref` (handles the Dec -> Jan change).
 * Returns null for non-times like "Source", "Destination", "SRC", "".
 */
export function parseDayMonTime(s: string | undefined | null, ref: number): number | null {
  const m = /^(\d{1,2}):(\d{2})\s+(\d{1,2})-([A-Za-z]{3})$/.exec((s ?? "").trim());
  if (!m) return null;
  const { y } = istParts(ref);
  const candidates = [y - 1, y, y + 1].map((yy) =>
    ist(yy, monthIndex(m[4]), Number(m[3]), Number(m[1]), Number(m[2])),
  );
  return candidates.reduce((a, b) => (Math.abs(b - ref) < Math.abs(a - ref) ? b : a));
}

/**
 * "22:26" (no date) -> epoch, placed on the day that is closest after `anchor - 6h`.
 * Used for the station board, where ETA has no date but STA does.
 */
export function parseClockNear(s: string | undefined | null, anchor: number): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((s ?? "").trim());
  if (!m) return null;
  const p = istParts(anchor);
  let t = ist(p.y, p.m, p.d, Number(m[1]), Number(m[2]));
  while (t < anchor - 6 * 60 * MIN) t += DAY;
  while (t > anchor + 18 * 60 * MIN) t -= DAY;
  return t;
}

/** "03:17" -> 197, "-00:05" -> -5, "On Time" / "RT" -> 0, "" / unknown -> null. */
export function parseDelay(s: string | undefined | null): number | null {
  const v = (s ?? "").trim();
  if (/^(on time|rt|right time)$/i.test(v)) return 0;
  const m = /^(-)?(\d{1,2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] ? -mins : mins;
}

export function fmtClock(epoch: number): string {
  const p = istParts(epoch);
  return `${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
}

export function fmtDuration(mins: number): string {
  const sign = mins < 0 ? "-" : "";
  const a = Math.round(Math.abs(mins));
  return a >= 60 ? `${sign}${Math.floor(a / 60)}h ${String(a % 60).padStart(2, "0")}m` : `${sign}${a} min`;
}
