// Recorded real fog mornings that can be replayed (filled in after recording).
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

export const SCENARIOS: Scenario[] = [];
