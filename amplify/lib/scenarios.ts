// Recorded real fog nights that can be replayed. Every NTES response the app fetched
// was saved to S3; a replay reads them back at `from + elapsed * speed`.
import { ist } from "./time";

export interface Scenario {
  id: string;
  label: string;
  trainA: string;
  trainB: string;
  junction: string;
  destination?: string;
  junctionDate: string; // ISO
  from: number; // epoch ms where the replay clock starts
  speed: number; // replay minutes per real minute
}

export const SCENARIOS: Scenario[] = [
  {
    // Fri 18 Dec, overnight: Bihar Sampark Kranti left Kanpur about an hour late. NTES kept
    // saying 05:05 into New Delhi; Fog Mode said around 06:20, a coin flip for the 06:45
    // Dehradun Shatabdi. It recovered after Ghaziabad, arrived 05:42, and the connection was made.
    id: "biharsk-shatabdi-delhi",
    label: "Overnight into New Delhi an hour late: will you make the 06:45 Dehradun Shatabdi?",
    trainA: "12565",
    trainB: "12017",
    junction: "NDLS",
    destination: "HW",
    junctionDate: "2026-12-18",
    from: ist(2026, 11, 18, 1, 30),
    speed: 30,
  },
  {
    // Thu 17 Dec: Rajdhani rescheduled 3h10m late out of New Delhi in fog. Due at
    // Kanpur 21:30, really there around 01:30. The Pushpak left at 23:27. Clear miss.
    // Recordings start at 23:12, so the replay starts there.
    id: "rajdhani-pushpak-kanpur",
    label: "Rajdhani 3 hours late into Kanpur: will you catch the Pushpak to Bhopal?",
    trainA: "12302",
    trainB: "12533",
    junction: "CNB",
    destination: "BPL",
    junctionDate: "2026-12-17",
    from: ist(2026, 11, 17, 23, 12),
    speed: 6,
  },
];
