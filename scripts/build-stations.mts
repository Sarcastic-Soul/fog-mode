// Builds amplify/lib/stations.json: station code -> [lon, lat], for the map.
// Source: datameet/railways stations.json (CC0), https://github.com/datameet/railways
// Usage: npx tsx scripts/build-stations.mts <path to datameet stations.json>
import { readFileSync, writeFileSync } from "node:fs";

// Stations renamed after the dataset was made: new code -> old code in the dataset.
const RENAMED: Record<string, string> = {
  PRYJ: "ALD", // Prayagraj Jn (Allahabad)
  PRRB: "ALY", // Prayagraj Rambagh
  PCOI: "COI", // Prayagraj Chheoki
  DDU: "MGS", // Pt. Deen Dayal Upadhyaya Jn (Mughal Sarai)
  CSMT: "CST", // Mumbai CSMT
  RKMP: "HBJ", // Rani Kamalapati (Habibganj)
  VGLJ: "JHS", // Virangana Lakshmibai Jhansi
  AYC: "FD", // Ayodhya Cantt (Faizabad)
  BNRS: "BSBS", // Banaras (Manduadih)
};

const path = process.argv[2];
if (!path) throw new Error("pass the path to datameet stations.json");
const geo = JSON.parse(readFileSync(path, "utf8"));
const out: Record<string, [number, number]> = {};
for (const f of geo.features) {
  const c = f.geometry?.coordinates;
  const code = f.properties?.code;
  if (!c || !code || !/^[A-Z]{1,5}$/.test(code)) continue;
  const [lon, lat] = c;
  // India's rough bounding box; drops a few bad points.
  if (lon < 67 || lon > 98 || lat < 6 || lat > 37) continue;
  out[code] = [Math.round(lon * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4];
}
for (const [now, old] of Object.entries(RENAMED)) if (!out[now] && out[old]) out[now] = out[old];
writeFileSync(new URL("../amplify/lib/stations.json", import.meta.url), JSON.stringify(out));
console.log(`${Object.keys(out).length} stations`);
