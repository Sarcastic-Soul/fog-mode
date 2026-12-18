// Display helpers. All times are epoch ms and shown in IST.
const TZ = "Asia/Kolkata";
export const MIN = 60_000;

const clockFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short" });
const weekdayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short" });

export const clock = (t?: number | null) => (t == null ? "--:--" : clockFmt.format(t));
export const dayLabel = (t: number) => dayFmt.format(t).replace(",", "");
export const weekday = (t: number) => weekdayFmt.format(t);

/** "2 h 14 min", "45 min" */
export function duration(min: number) {
  const m = Math.round(Math.abs(min));
  const h = Math.floor(m / 60);
  if (!h) return `${m} min`;
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** Today's date in IST as YYYY-MM-DD. */
export function todayIST() {
  return new Date(Date.now() + 330 * MIN).toISOString().slice(0, 10);
}

/** NTES names are upper case ("HWH RAJDHANI"). Title-case words, keep codes like HWH as they are. */
export function nice(name?: string | null) {
  if (!name) return "";
  return name
    .split(/\s+/)
    .map((w) => {
      if (w === "JN") return "Jn";
      if (w === "EXP") return "Express";
      if (!/[AEIOU]/i.test(w) || /\d/.test(w)) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(" ");
}

/** a.json() fields may arrive as a JSON string or an object. */
export function json<T>(v: unknown): T | null {
  if (v == null) return null;
  if (typeof v !== "string") return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}
