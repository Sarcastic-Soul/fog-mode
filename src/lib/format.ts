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

// Common Indian Railways name abbreviations in NTES data.
const ABBR: Record<string, string> = {
  SHTBDI: "Shatabdi",
  SHATABDI: "Shatabdi",
  JANSHTBDI: "Jan Shatabdi",
  JANSHATABDI: "Jan Shatabdi",
  SMPRK: "Sampark",
  RJDHNI: "Rajdhani",
  DRNTO: "Duronto",
  GRTH: "Garib Rath",
  SUPFST: "Superfast",
  SPL: "Special",
  EXP: "Express",
  EXPRES: "Express",
  PASS: "Passenger",
  JN: "Jn",
  CNTL: "Central",
  CTRL: "Central",
};
// Short words that are real words, not station codes.
const WORDS = new Set(["NEW", "OLD", "AND", "THE", "MAIL", "ROAD", "CITY", "GANJ", "PUR", "WEST", "EAST", "HALT", "PORT", "FORT", "MAIN", "TOWN", "BAGH", "DHAM", "PARK", "KHAS", "KHURD", "KALAN"]);

/** NTES names are upper case ("DDN SHTBDI EXP"). Expand abbreviations, title-case words, keep codes like HWH as they are. */
export function nice(name?: string | null) {
  if (!name) return "";
  const words = name.trim().split(/\s+/);
  return words
    .map((w, i) => {
      const u = w.toUpperCase();
      if (ABBR[u]) return ABBR[u];
      // "BIHAR S KRANTI": a lone S before KRANTI is Sampark.
      if (u === "S" && words[i + 1]?.toUpperCase() === "KRANTI") return "Sampark";
      if (/\d/.test(w) || /[-/]/.test(w)) return u;
      // Codes: up to 3 letters (HWH, ASR), or 4 letters not ending in a vowel (NDLS, ANVT).
      // Four-letter place names usually end in a vowel (AGRA, PUNE, KOTA).
      if (!WORDS.has(u) && (u.length <= 3 || (u.length === 4 && !/[AEIOU]$/.test(u)))) return u;
      return u.charAt(0) + u.slice(1).toLowerCase();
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

/** "HWH RAJDHANI" → "Rajdhani", "PUSHPAK EXPRESS" → "Pushpak". Short names read better in sentences. */
export function shortName(name: string | null | undefined, no: string) {
  if (!name) return no;
  const full = nice(name);
  const words = full.split(" ").filter((w) => !/^(Express|Mail|SF|Superfast|Special|Passenger)$/i.test(w));
  // Drop leading station codes ("HWH", "NDLS-DDN") while a real word remains.
  while (words.length > 1 && /^[A-Z][A-Z-]*$/.test(words[0]) && words.slice(1).some((w) => /[a-z]/.test(w))) words.shift();
  return words.length ? words.join(" ") : full;
}

