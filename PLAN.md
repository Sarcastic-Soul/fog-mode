# Fog Mode: build plan

> Written on day 1 (17 Dec 2026), before the build. Kept as the original plan; some details
> changed while building (for example, change times are now 5 min on the same platform and
> 15 min otherwise). [README.md](README.md) describes what was actually built.

Hackathon: WinterHacks (Dec 17–20, 2026). Idea: "Fog Mode" from the event's six ideas.
Goal: top 8 (out of ~1000).

## The product in one line

You have a two-train trip with a change at a junction. In fog, train A runs late.
Fog Mode watches train A, **predicts** whether you will miss train B, warns you early,
and shows the next trains that still get you there.

What makes it more than a delay alert: the prediction. It uses today's live delay
**plus** how much this train usually loses on the stretch still ahead, compared with the
real connection time at the junction (halt time, platform change, train B's own delay).

## Fully serverless: nothing runs all the time

- No server. Lambda runs only when something happens.
- Polling happens only while a trip is being watched: when a user starts watching a trip,
  we create one **EventBridge Scheduler** schedule for that trip
  (every 10 min, from train A's departure until train B leaves the junction).
  It deletes itself when done (`ActionAfterCompletion: DELETE`).
- No watched trips = zero Lambda runs, zero NTES calls, close to zero cost.

## Architecture

```
React app (Amplify Hosting)
   │  Amplify Data (AppSync GraphQL): trips, status, alternatives, live updates
   ▼
DynamoDB tables: Trip, TripStatus, ApiCache
   ▲
   ├── Lambda watchTrip   (called when user starts a trip)
   │      reads both schedules (cache first), works out the planned buffer,
   │      creates the EventBridge Scheduler schedule, runs the first check now
   │
   └── Lambda checkTrip   (target of the schedule)
          1. gets train A + B live status: ApiCache -> NTES (or S3 replay)
          2. predicts arrival at the junction and the risk (low / medium / high)
          3. writes TripStatus (the UI updates live through AppSync)
          4. if risk went up: SNS email alert + fetch alternative trains

Replay data: S3 bucket of recorded real NTES responses.
```

AWS services shown in the demo: Amplify (hosting + Data/AppSync), Lambda,
EventBridge Scheduler, DynamoDB, SNS, S3, SSM. This matches the event's suggested stack
(EventBridge, Lambda, DynamoDB, SNS).

Stack: TypeScript everywhere. Amplify Gen2 (`npx ampx sandbox` for dev), React + Vite
frontend, CDK escape hatch in `amplify/backend.ts` for Scheduler and SNS.

## Prediction (simple, explainable)

```
A_eta_junction   = A_sched_arr_junction + current_delay_A + expected_extra_delay
expected_extra_delay = (avg delay of A at junction - avg delay of A at its current station)
                       over A's recent runs (NTES last ~3 runs + our recordings), x fog factor
B_departs        = B_sched_dep_junction + current_delay_B (B is often late too)
transfer_time    = 10 min same platform / 20 min platform change (user can edit)
slack            = B_departs - A_eta_junction - transfer_time

slack > 20 min  -> low risk
0 to 20 min     -> medium risk
< 0             -> high risk: alert + show alternatives
```

The UI shows each part of this sum, so the user (and the judges) can see why.

## Data source: NTES (official), via the NTES Android-app backend

Tested 2026-12-17: works from the laptop **and from a Lambda in ap-south-1** (39 ms).
No key, no sign-up, no quota. Node port of the `ntes-client` crypto (AES-128-CBC + MD5),
zero dependencies: `amplify/lib/ntes.ts`. Sample responses: `fixtures/ntes/`.

| Need | NTES call (`subService=`) | Key fields |
|---|---|---|
| Live delay per station (train A and B) | `ShowFullRunJson` (live_status) | `STNS[].SC, STA, STD, ETA, ETD, DARR, DDEP, PF`; `CPOS`, `LTIME`, `LDEL` |
| Timetable | `GetTrainSchedule` | stations, times, run dates |
| Recent runs = our delay history | `GetTrainInstance` (last ~3 runs) + `ShowFullRunJson` per past date | actual delay per station on past days |
| Alternatives at the junction | `TrainsAtStationJson` (next N hours) | live `DelayArr/DelayDep`, `Platform`, `Cancel` |
| All trains between two stations | `TrainBtwStnJson` | `DepTimeFrom`, `ArrTimeTo`, `DayOfRun` |
| Rescheduled / cancelled / diverted | `TrainExcpInfo` | `SchArr[].RS/SC/DV`, `ExcpMsg` |

Rules: be gentle (one call per trip every 10 min, cache in DynamoDB), unofficial so it may
change; backup = RailRadar (needs phone number) or irctc.dev (Google sign-in).

Pitch detail: NTES's own ETA is optimistic (it expected the 3.5 h late Rajdhani to recover
~2 h). Fog Mode corrects it using how the train actually ran in recent days.

## Replay mode (the demo cannot break)

- A recorder saves raw NTES responses to S3 during real fog mornings (04:00–10:00 IST).
- In replay mode, `checkTrip` reads the snapshot for "trip clock" time instead of calling
  the API, and the clock runs fast (1 real minute = 10 trip minutes).
- The UI shows a clear label: "Replaying real data recorded on 18 Dec 2026".

## Alerts

SNS **email** (plus live in-app updates). Not SMS: SMS to Indian numbers needs DLT
registration, which cannot be done in 3 days.

## Day plan

**Day 1 (Thu) — done**
- ~~Data source test~~ done: NTES works locally and from Lambda
- Pick 2–3 real fog-prone trips (train A + junction + train B)
- Repo + Amplify Gen2 skeleton, prediction function with tests on fixtures
- Start the recorder for tomorrow morning's fog
- Also done early: full backend deployed to sandbox (fog-engine Lambda, Scheduler per trip,
  DynamoDB cache, S3 recordings, SNS email), tested on a real live trip

**Day 2 (Fri)**
- watchTrip + checkTrip Lambdas, Scheduler, DynamoDB, SNS email
- Replay mode from S3
- Alternatives (`/trains/between`)

**Day 3 (Sat)**
- UI (load `design-guardrails` first): trip form, timeline of A heading to the junction,
  shrinking buffer, risk card, alternatives list
- Deploy to Amplify Hosting, end-to-end run in replay mode
- Demo video (AI pipeline)

**Day 4 (Sun)**
- Fix and polish, writeup (list AI tools used), submit before midnight IST

## Risks

| Risk | Plan |
|---|---|
| NTES changes its app key/format | replay mode from S3; RailRadar/irctc.dev as backup |
| No real fog on recording days | replay the worst recorded day, label it honestly |
| AWS cost on the old account | serverless only, no EC2/NAT, $5 budget alert |
| Too much scope | cut order: cancellations, then alternatives' live info, then email; keep prediction + timeline |
