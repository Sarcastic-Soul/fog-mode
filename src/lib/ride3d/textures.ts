// Canvas textures: coach and loco sides, sleepers, platform coping, station name boards.
import * as THREE from "three";

export interface Livery {
  body: string; // main body colour
  band: string; // window band / stripe
  stripe: string; // thin pin stripe
  roof: string;
  name: string;
}

export function liveryFor(trainName: string): Livery {
  const n = trainName.toUpperCase();
  if (/VANDE/.test(n)) return { body: "#eef0ef", band: "#1f3c78", stripe: "#e07a1f", roof: "#c9ccce", name: "vande" };
  if (/RAJ/.test(n)) return { body: "#8f1f1b", band: "#e9d9b0", stripe: "#c8a24a", roof: "#6f7378", name: "rajdhani" };
  if (/SHT|SHATABDI|SHTBDI/.test(n)) return { body: "#27477f", band: "#ecdfbe", stripe: "#c8a24a", roof: "#6f7378", name: "shatabdi" };
  if (/DURONTO/.test(n)) return { body: "#d9b22a", band: "#2f6b3a", stripe: "#f3ecd3", roof: "#6f7378", name: "duronto" };
  if (/HUMSAFAR/.test(n)) return { body: "#2c4f86", band: "#f1ead8", stripe: "#e07a1f", roof: "#6f7378", name: "humsafar" };
  // Most LHB expresses: red/grey; ICF-era blue for the rest.
  if (/KRANTI|EXP|MAIL|SF/.test(n)) return { body: "#4d5d73", band: "#f0d24a", stripe: "#f1ead8", roof: "#6f7378", name: "express" };
  return { body: "#7d2a25", band: "#c9c5bd", stripe: "#f1ead8", roof: "#6f7378", name: "lhb" };
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!] as const;
}

function tex(c: HTMLCanvasElement, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/**
 * LHB coach side, 23.5 m long x 2.45 m high (z 1.15..3.6). Returns colour map and emissive map
 * (only the windows light up at night).
 */
export function coachSide(l: Livery) {
  const W = 1880; // 80 px per metre
  const H = 196;
  const [c, g] = canvas(W, H);
  const [e, ge] = canvas(W, H);
  ge.fillStyle = "#000";
  ge.fillRect(0, 0, W, H);
  g.fillStyle = l.body;
  g.fillRect(0, 0, W, H);
  // Window band, pin stripes below and above.
  g.fillStyle = l.band;
  g.fillRect(0, 34, W, 78);
  g.fillStyle = l.stripe;
  g.fillRect(0, 122, W, 7);
  g.fillRect(0, 26, W, 4);
  // Underframe shadow line.
  g.fillStyle = "rgba(0,0,0,0.25)";
  g.fillRect(0, H - 10, W, 10);
  // Doors near both ends (1 m wide), with grab rails and a small window.
  for (const x0 of [70, W - 70 - 80]) {
    g.fillStyle = "rgba(0,0,0,0.18)";
    g.fillRect(x0, 22, 80, H - 26);
    g.strokeStyle = "rgba(0,0,0,0.55)";
    g.lineWidth = 3;
    g.strokeRect(x0, 22, 80, H - 26);
    g.fillStyle = "#1c242c";
    g.fillRect(x0 + 18, 44, 44, 52);
    ge.fillStyle = "#ffcf7a";
    ge.fillRect(x0 + 18, 44, 44, 52);
    g.fillStyle = "#c9ccd0";
    g.fillRect(x0 - 8, 70, 4, 90);
    g.fillRect(x0 + 84, 70, 4, 90);
  }
  // A row of small square windows between the doors.
  const n = 11;
  const left = 200;
  const right = W - 200;
  const step = (right - left) / n;
  for (let i = 0; i < n; i++) {
    const x = left + i * step + step * 0.18;
    const w = step * 0.64;
    g.fillStyle = "#1b232b";
    g.fillRect(x, 46, w, 56);
    g.fillStyle = "rgba(255,255,255,0.12)";
    g.fillRect(x + 3, 49, w * 0.4, 50);
    ge.fillStyle = i % 4 === 2 ? "#d9a85c" : "#ffd28a";
    ge.fillRect(x, 46, w, 56);
  }
  return { map: tex(c), emissive: tex(e) };
}

/** WAP-7-style loco side, 20 m x 2.9 m (z 1.2..4.1): cream body, red band, a name band. */
export function locoSide(l: Livery) {
  const W = 1600;
  const H = 232;
  const [c, g] = canvas(W, H);
  g.fillStyle = "#efe8d8";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#b3261e";
  g.fillRect(0, 128, W, 46);
  g.fillStyle = l.name === "shatabdi" || l.name === "vande" ? "#27477f" : "#1f2f57";
  g.fillRect(0, 178, W, 10);
  g.fillStyle = "rgba(0,0,0,0.3)";
  g.fillRect(0, H - 14, W, 14);
  // Cab doors and windows at both ends.
  for (const x0 of [40, W - 40 - 70]) {
    g.strokeStyle = "rgba(0,0,0,0.5)";
    g.lineWidth = 3;
    g.strokeRect(x0, 30, 70, 180);
    g.fillStyle = "#1b232b";
    g.fillRect(x0 + 12, 44, 46, 56);
  }
  // Louvres in the middle.
  g.fillStyle = "rgba(60,60,60,0.35)";
  for (let x = 300; x < W - 300; x += 180) for (let y = 40; y < 110; y += 10) g.fillRect(x, y, 140, 4);
  g.fillStyle = "#b3261e";
  g.font = "700 46px 'Geist', 'Noto Sans', sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "#f6efe0";
  g.fillText("भारतीय रेल   INDIAN RAILWAYS", W / 2, 152);
  return tex(c);
}

/** Loco front: windscreens, headlight cluster, a red V. 3.15 m x 2.9 m. */
export function locoFront() {
  const W = 316;
  const H = 290;
  const [c, g] = canvas(W, H);
  const [e, ge] = canvas(W, H);
  ge.fillStyle = "#000";
  ge.fillRect(0, 0, W, H);
  g.fillStyle = "#efe8d8";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#b3261e";
  g.beginPath();
  g.moveTo(0, 150);
  g.lineTo(W / 2, 250);
  g.lineTo(W, 150);
  g.lineTo(W, 190);
  g.lineTo(W / 2, 290);
  g.lineTo(0, 190);
  g.fill();
  g.fillStyle = "#151c24";
  g.fillRect(24, 36, 122, 86);
  g.fillRect(W - 146, 36, 122, 86);
  // Headlights (top centre) and marker lights (low corners).
  g.fillStyle = "#f3f0e6";
  g.fillRect(W / 2 - 30, 8, 60, 22);
  ge.fillStyle = "#fffbe8";
  ge.fillRect(W / 2 - 30, 8, 60, 22);
  for (const x of [34, W - 54]) {
    g.fillStyle = "#f3f0e6";
    g.fillRect(x, 214, 20, 20);
    ge.fillStyle = "#fff4d0";
    ge.fillRect(x, 214, 20, 20);
  }
  return { map: tex(c), emissive: tex(e) };
}

/** Concrete sleepers on grey ballast, one sleeper per repeat (0.6 m). */
export function sleeperTexture() {
  const [c, g] = canvas(128, 64);
  g.fillStyle = "#6a665f";
  g.fillRect(0, 0, 128, 64);
  for (let i = 0; i < 160; i++) {
    g.fillStyle = `rgba(${i % 2 ? 30 : 160},${i % 2 ? 28 : 155},${i % 2 ? 26 : 148},0.35)`;
    g.fillRect(Math.random() * 128, Math.random() * 64, 2, 2);
  }
  g.fillStyle = "#b8b4aa";
  g.fillRect(0, 16, 128, 22);
  g.fillStyle = "rgba(0,0,0,0.18)";
  g.fillRect(0, 36, 128, 2);
  return tex(c, true);
}

/** Platform coping face: black and yellow bars, repeating every 1 m. */
export function copingTexture() {
  const [c, g] = canvas(64, 32);
  g.fillStyle = "#e5b80b";
  g.fillRect(0, 0, 64, 32);
  g.fillStyle = "#16181a";
  g.fillRect(0, 0, 32, 32);
  return tex(c, true);
}

/** Platform top: light concrete with expansion joints, repeating every 4 m. */
export function platformTexture() {
  const [c, g] = canvas(128, 128);
  g.fillStyle = "#b9b4a8";
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 400; i++) {
    g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`;
    g.fillRect(Math.random() * 128, Math.random() * 128, 3, 3);
  }
  g.fillStyle = "rgba(0,0,0,0.14)";
  g.fillRect(0, 0, 128, 2);
  g.fillRect(0, 0, 2, 128);
  return tex(c, true);
}

// Hindi names for stations on our routes (Indian Railways boards show Hindi above English).
const HINDI: Record<string, string> = {
  "NEW DELHI": "नई दिल्ली",
  DELHI: "दिल्ली",
  "HAZRAT NIZAMUDDIN": "हज़रत निज़ामुद्दीन",
  "ANAND VIHAR TERMINAL": "आनंद विहार टर्मिनल",
  "ANAND VIHAR": "आनंद विहार",
  GHAZIABAD: "ग़ाज़ियाबाद",
  ALIGARH: "अलीगढ़",
  KHURJA: "खुर्जा",
  TUNDLA: "टूंडला",
  ETAWAH: "इटावा",
  SHIKOHABAD: "शिकोहाबाद",
  FIROZABAD: "फ़िरोज़ाबाद",
  "KANPUR CENTRAL": "कानपुर सेंट्रल",
  KANPUR: "कानपुर",
  GOVINDPURI: "गोविंदपुरी",
  FATEHPUR: "फ़तेहपुर",
  PRAYAGRAJ: "प्रयागराज",
  LUCKNOW: "लखनऊ",
  "LUCKNOW NR": "लखनऊ",
  AGRA: "आगरा",
  "AGRA CANTT": "आगरा कैंट",
  MATHURA: "मथुरा",
  GWALIOR: "ग्वालियर",
  JHANSI: "झाँसी",
  "VIRANGANA LAKSHMIBAI": "वीरांगना लक्ष्मीबाई",
  BHOPAL: "भोपाल",
  "RANI KAMLAPATI": "रानी कमलापति",
  HARIDWAR: "हरिद्वार",
  DEHRADUN: "देहरादून",
  ROORKEE: "रुड़की",
  SAHARANPUR: "सहारनपुर",
  MEERUT: "मेरठ",
  "MEERUT CITY": "मेरठ सिटी",
  MORADABAD: "मुरादाबाद",
  BAREILLY: "बरेली",
  GORAKHPUR: "गोरखपुर",
  GONDA: "गोंडा",
  BASTI: "बस्ती",
  VARANASI: "वाराणसी",
  "PT DD UPADHYAYA": "पं. दीन दयाल उपाध्याय",
  "DD UPADHYAYA": "दीन दयाल उपाध्याय",
  GAYA: "गया",
  PATNA: "पटना",
  "PATLIPUTRA": "पाटलिपुत्र",
  HAJIPUR: "हाजीपुर",
  MUZAFFARPUR: "मुज़फ़्फ़रपुर",
  DARBHANGA: "दरभंगा",
  SAMASTIPUR: "समस्तीपुर",
  CHHAPRA: "छपरा",
  SIWAN: "सीवान",
  BALLIA: "बलिया",
  BUXAR: "बक्सर",
  ARA: "आरा",
  HOWRAH: "हावड़ा",
  SEALDAH: "सियालदह",
  ASANSOL: "आसनसोल",
  DHANBAD: "धनबाद",
  MIRZAPUR: "मिर्ज़ापुर",
  ORAI: "उरई",
  "UNNAO": "उन्नाव",
};

export function hindiName(english: string): string | null {
  const base = english
    .toUpperCase()
    .replace(/[.]/g, "")
    .replace(/\b(JN|JUNCTION|JNC)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const h = HINDI[base];
  if (!h) return null;
  return /\bJN\b|JUNCTION/i.test(english) ? `${h} जंक्शन` : h;
}

/** The yellow station name board: Hindi above English, black text, black border. */
export function nameBoard(english: string) {
  const W = 1024;
  const H = 320;
  const [c, g] = canvas(W, H);
  g.fillStyle = "#f2c41b";
  g.fillRect(0, 0, W, H);
  g.strokeStyle = "#111";
  g.lineWidth = 14;
  g.strokeRect(7, 7, W - 14, H - 14);
  g.fillStyle = "#111";
  g.textAlign = "center";
  g.textBaseline = "middle";
  const hi = hindiName(english);
  const en = english.toUpperCase().replace(/\bJN\b\.?/, "JN.");
  const fit = (text: string, size: number, family: string, y: number) => {
    let s = size;
    do {
      g.font = `700 ${s}px ${family}`;
      s -= 4;
    } while (g.measureText(text).width > W - 130 && s > 30);
    g.fillText(text, W / 2, y);
  };
  if (hi) {
    fit(hi, 120, "'Noto Sans Devanagari', 'Kohinoor Devanagari', 'Devanagari Sangam MN', 'Nirmala UI', 'Mangal', sans-serif", 108);
    fit(en, 104, "'Geist', 'Noto Sans', 'Arial', sans-serif", 232);
  } else {
    fit(en, 128, "'Geist', 'Noto Sans', 'Arial', sans-serif", H / 2);
  }
  return tex(c);
}
