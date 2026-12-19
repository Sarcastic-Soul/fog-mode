// Client for NTES (National Train Enquiry System), the official Indian Railways
// running-status service, via the backend used by the NTES Android app.
// Crypto ported from github.com/x64vbhv/ntes-client (MIT, notice in THIRD_PARTY_NOTICES.md): AES-128-CBC + MD5 signature.
// Zero dependencies: only Node's built-in crypto and https.
import crypto from "node:crypto";
import https from "node:https";

const KEY = Buffer.from("8EA4DB2CC1EB3DC5");
const IV = Buffer.from("7DC5EB3BB4DB6EA8");
const SECRET = "645fbc1e56e23365f2f3c204ae0899f6";
const ENDPOINT = new URL("https://enquiry.indianrail.gov.in/crisns/AppServAnd");

export class NtesError extends Error {}

export function encodePayload(plain: string): string {
  const c = crypto.createCipheriv("aes-128-cbc", KEY, IV);
  const b64 = Buffer.concat([c.update(plain, "utf8"), c.final()]).toString("base64");
  const enc = Buffer.from(b64, "utf8").toString("hex").toUpperCase();
  const sig = crypto.createHash("md5").update(plain + SECRET).digest("hex").toUpperCase();
  return `${sig}#${enc}`;
}

export function decodePayload(enc: string): unknown {
  const body = enc.includes("#") ? enc.split("#", 2)[1] : enc;
  const b64 = Buffer.from(body, "hex").toString("utf8");
  const d = crypto.createDecipheriv("aes-128-cbc", KEY, IV);
  const text = Buffer.concat([d.update(Buffer.from(b64, "base64")), d.final()]).toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function post(body: string, timeoutMs: number): Promise<{ status: number; data: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      ENDPOINT,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          charset: "utf-8",
          "User-Agent": "Dalvik/2.1.0 (Linux; Android 11)",
        },
        // NTES only offers legacy static-RSA TLS 1.2 suites.
        ciphers: "DEFAULT@SECLEVEL=1",
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, data }));
      },
    );
    req.on("timeout", () => req.destroy(new NtesError("timeout")));
    req.on("error", reject);
    req.end(body);
  });
}

async function call(payload: string, timeoutMs = 15000): Promise<any> {
  let { status, data } = await post(JSON.stringify({ jsonIn: encodePayload(payload) }), timeoutMs);
  if (!data.trim()) {
    // NTES sometimes answers with an empty body; one retry after a short pause.
    await new Promise((r) => setTimeout(r, 1500));
    ({ status, data } = await post(JSON.stringify({ jsonIn: encodePayload(payload) }), timeoutMs));
  }
  if (!data.trim()) throw new NtesError(`empty response (HTTP ${status})`);
  let json: any;
  try {
    json = JSON.parse(data);
  } catch {
    throw new NtesError(`invalid JSON (HTTP ${status})`);
  }
  const decoded: any = json.jsonIn ? decodePayload(json.jsonIn) : json;
  const alert = decoded?.AlertMsg || decoded?.alertMsg;
  if (alert) throw new NtesError(String(alert));
  return decoded;
}

const run = (sub: string, params: string) => call(`service=TrainRunningMob&subService=${sub}&${params}`);

/** "17-Dec-2026" style date used by NTES. */
export type NtesDate = string;

export const ntes = {
  /** Train name plus its recent and upcoming runs (start dates). */
  trainInfo: (trainNo: string) => run("GetTrainInstance", `trainNo=${trainNo}`),
  /** Full timetable. */
  schedule: (trainNo: string, startDate: NtesDate = "") =>
    run("GetTrainSchedule", `trainNo=${trainNo}&startDate=${startDate}`),
  /** Live (or finished) run: every stop with scheduled, expected/actual times and delay. */
  liveStatus: (trainNo: string, startDate: NtesDate) =>
    run("ShowFullRunJson", `trainNo=${trainNo}&startDate=${startDate}`),
  /** Live board of trains at a station over the next `hours`. */
  stationBoard: (stationCode: string, hours: 2 | 4 | 8 = 4) =>
    run("TrainsAtStationJson", `jStation=${stationCode}&nHr=${hours}&jToStation=`),
  /** All trains between two stations (timetable, not live). */
  trainsBetween: (from: string, to: string) =>
    run("TrainBtwStnJson", `stnFrom=${from}&stnTo=${to}&trainType=XXX`),
  /** Rescheduled / cancelled / diverted notices. */
  exceptions: (trainNo: string) => run("TrainExcpInfo", `trainNo=${trainNo}`),
};
