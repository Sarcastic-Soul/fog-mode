# How accurate is Fog Mode? An honest backtest

Generated 2026-12-18 by `scripts/backtest.mts`. Numbers come from real NTES data, not made-up cases.

## What was tested

Our recorder saved every NTES running-status response to S3 about every 10 minutes
(2026-12-17 23:12 IST to 2026-12-18 09:20 IST). For each recorded run, and for each stop the train
really reached later (at least 60 km ahead of where the train was), we went back
through the recordings and, at each moment, compared three things:

1. **Fog Mode's prediction** for the arrival at that stop. This is the real `predict()` code,
   unchanged, using only data that existed at that moment (today's pace, plus up to 3 earlier
   runs of the same train that had already finished by then).
2. **NTES's own expected arrival** at that stop, from the same recording.
3. **What really happened**, taken from the last recording (the stop marked as arrived).

Error is the gap in minutes between the prediction and the real arrival, ignoring the sign.
Lower is better. "Fog Mode closer" is the share of points where Fog Mode's error was smaller
than NTES's (ties count half).

**Size:** 599 points from 12 runs of 11 trains
(4 of those runs were fully finished in the recordings; the rest were still running
when recording stopped, so only the stops they had reached count). Points with no NTES arrival
time were left out of the comparison (0 of them).

## Result, by how far ahead of arrival

| Time before the train arrived | Points | Fog Mode error, mean / median (min) | NTES error, mean / median (min) | Fog Mode closer |
|---|---|---|---|---|
| 0-1 h before arrival | 20 | 12.4 / 10.5 | 10.7 / 10 | 50% |
| 1-3 h before arrival | 227 | 17.3 / 14 | 30.7 / 31 | 85% |
| 3-6 h before arrival | 231 | 25.3 / 22 | 48.5 / 37 | 86% |
| 6 h+ before arrival | 121 | 40.9 / 36 | 68.5 / 69 | 90% |
| All points | 599 | 25 / 21 | 44.6 / 37 | 85% |

## Result, by how late the train already was

| Delay at the time of the prediction | Points | Fog Mode error, mean / median (min) | NTES error, mean / median (min) | Fog Mode closer |
|---|---|---|---|---|
| Under 30 min late (about on time) | 402 | 26.3 / 20.5 | 39.1 / 32 | 85% |
| 30-120 min late | 181 | 21.1 / 20 | 51.5 / 49 | 85% |
| 120+ min late | 16 | 35.6 / 35.5 | 102.6 / 107.5 | 100% |

## Result, by how much history Fog Mode had

| Past runs available | Points | Fog Mode error, mean / median (min) | NTES error, mean / median (min) | Fog Mode closer |
|---|---|---|---|---|
| No past runs available (today's pace only) | 523 | 24.2 / 20 | 43.9 / 36 | 88% |
| 1-3 past runs available | 76 | 30.7 / 32 | 48.8 / 37 | 70% |

## Result, by train

| Train | Points | Fog Mode error, mean / median (min) | NTES error, mean / median (min) | Fog Mode closer |
|---|---|---|---|---|
| 12011 KLK SHATABADI | 3 | 8 / 9 | 8 / 9 | 50% |
| 12017 DDN SHTBDI EXP | 9 | 10.7 / 14 | 12.9 / 14 | 67% |
| 12301 RAJDHANI EXPRES | 57 | 11.6 / 12 | 18.1 / 24 | 81% |
| 12302 HWH RAJDHANI | 16 | 35.6 / 35.5 | 102.6 / 107.5 | 100% |
| 12309 RJPB TEJAS RAJ | 69 | 14.9 / 14 | 38.4 / 49 | 97% |
| 12313 RAJDHANI EXPRES | 47 | 15.6 / 16 | 29.7 / 35 | 90% |
| 12393 S KRANTI SUP EX | 68 | 17.6 / 13 | 57.7 / 69 | 100% |
| 12397 MAHABODHI EXP | 27 | 20.9 / 19 | 34 / 34 | 89% |
| 12423 RAJDHANI EXP | 246 | 33.3 / 29 | 55 / 50 | 92% |
| 12533 PUSHPAK EXPRESS | 24 | 29.6 / 26.5 | 13.3 / 13 | 6% |
| 12565 BIHAR S KRANTI | 33 | 36.2 / 36 | 34.8 / 37 | 39% |

## Where Fog Mode did not win

- time before arrival: **0-1 h before arrival** (20 points): Fog Mode 12.4 min vs NTES 10.7 min, closer in 50% of points.
- train: **12533 PUSHPAK EXPRESS** (24 points): Fog Mode 29.6 min vs NTES 13.3 min, closer in 6% of points.
- train: **12565 BIHAR S KRANTI** (33 points): Fog Mode 36.2 min vs NTES 34.8 min, closer in 39% of points.

## Bias (positive means the prediction was later than the truth)

- Fog Mode: -11.4 min on average
- NTES: -44.3 min on average

## "Will I make the connection?" calls

We pretended a second train leaves -45, -30, -20, -10, 10, 20, 30, 45 minutes away from the exact make-or-miss
line (real arrival plus 15 min to change). A call is right when it says "make it" or
"miss it" correctly. This only tests the arrival time, not the full risk percentage.

- All points: Fog Mode right 78.2% of the time, NTES 64.1%.
- Only when the train was already 30+ min late (197 points): Fog Mode 79%, NTES 57.2%.

## Examples (not hand-picked for flattery)

For up to four runs, the stop the train reached last, about 3 hours before it arrived.

- **BIHAR S KRANTI 12565** (17-Dec-2026) into NEW DELHI, checked at 2026-12-18 02:40 IST, 71 min late. Fog Mode said 2026-12-18 06:32 IST (off by 50 min), NTES said 2026-12-18 05:05 IST (off by 37 min), it arrived 2026-12-18 05:42 IST.
- **RAJDHANI EXP 12423** (17-Dec-2026) into RANGIYA JN, checked at 2026-12-18 06:10 IST, 84 min late. Fog Mode said 2026-12-18 09:17 IST (off by 10 min), NTES said 2026-12-18 07:58 IST (off by 69 min), it arrived 2026-12-18 09:07 IST.
- **RJPB TEJAS RAJ 12309** (17-Dec-2026) into NEW DELHI, checked at 2026-12-18 05:40 IST, 61 min late. Fog Mode said 2026-12-18 09:13 IST (off by 29 min), NTES said 2026-12-18 07:55 IST (off by 49 min), it arrived 2026-12-18 08:44 IST.
- **S KRANTI SUP EX 12393** (17-Dec-2026) into NEW DELHI, checked at 2026-12-18 06:10 IST, 55 min late. Fog Mode said 2026-12-18 09:14 IST (off by 0 min), NTES said 2026-12-18 08:05 IST (off by 69 min), it arrived 2026-12-18 09:14 IST.

## Caveats

- **Very little data.** Only the recording window above (one night so far), 11 trains, mostly long-distance
  trains into New Delhi. This is a sanity check, not a proof.
- **Points are not independent.** Neighbouring snapshots of the same run share almost the same
  mistake, so the effective sample size is closer to the number of runs than to the number of points.
- **Mild fog.** Fog was mild on 18 Dec, so there were few big, fog-driven delays, which is the
  case Fog Mode is built for.
- **Little history.** Fog Mode's history signal needs earlier finished runs of the same train. Most
  trains here had none or one, so for many points it only used today's pace. See the history table.
- **NTES ETAs are sometimes missing** and those points are excluded; Fog Mode always gives an answer.
- **Runs still going when recording stopped** only count for the stops they had reached.
- **Actual times are NTES's own reports** (to the minute), so they carry NTES's rounding and any late updates.
- **Nothing was tuned.** The model was not changed after seeing these results.

## Does real fog data make the estimate better? (Not yet.)

Fog Mode shows the fog that airports along the route report (METAR visibility from
aviationweather.gov). We tested whether adding it to the estimate helps, with
[`scripts/fog-factor.mts`](../scripts/fog-factor.mts): one extra term, *k* minutes per km of route
ahead where the nearest airport (within 90 km) reports under 1 km visibility, checked with
leave-one-run-out cross-validation on 1,846 points from 15 runs (17–18 Dec 2026).

| | Points | Fog Mode | Fog Mode + fog term | NTES |
|---|---|---|---|---|
| All | 1846 | 25.5 min | 24.3 min | 53.6 min |
| 3–6 h before arrival | 576 | 19.5 min | 20.5 min | 48.0 min |
| Train already 30+ min late | 651 | 17.7 min | 20.3 min | 77.2 min |
| Fog on the route ahead | 473 | 31.5 min | 26.9 min | 66.2 min |

The overall gain (1.2 min) is within noise: across runs its 95% range is −1.1 to +4.5 min. It makes
things worse for trains that are already late, which are the ones that put connections at risk, and
a control using only distance ahead (no weather) did slightly better. So the estimate does **not** use
fog yet. The map shows it, because people want to know where the fog is. With more nights of
recordings this is the first thing to test again.
