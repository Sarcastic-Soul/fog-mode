# Fog Mode

**Will the late train make you miss your connection? Find out before you reach the platform.**

Live: **https://main.ddw1ldnllfxj1.amplifyapp.com** · Built solo for WinterHacks (WeMakeDevs x AWS), Dec 17–20, 2026.

## The problem

Every winter, fog across North India makes long-distance trains run hours late. On the night of 17 Dec 2026, the Howrah Rajdhani left New Delhi 3 h 10 min late. Anyone changing at Kanpur for the 23:10 Pushpak Express to Bhopal was going to miss it, but at 23:40 NTES, the official Indian Railways enquiry system, still expected the Rajdhani at Kanpur at 00:54. Fog Mode said about 01:26. It actually arrived at **01:58**, 268 minutes late.

Many long trips in India need a change of train. When the first train is late, you usually find out on the platform at 2 a.m., after the second train has gone. NTES shows each train on its own, and tends to assume a late train will make up time. In fog, it often doesn't.

## What Fog Mode does

1. You enter your two trains and the station where you change. The station and destination lists fill in from the timetables.
2. Fog Mode follows the first train live and estimates when it will **really** reach the junction, as a time range.
3. It shows the **chance you miss** the second train, in plain words, with the reasons ("losing time today", "lost 21 min on this stretch on its last 3 runs").
4. If the risk goes up, it **alerts you** by email or as a **phone notification** (install it as a web app, no app store), and lists what you can do instead: **stay on the first train** when it reaches a later stop before your connection leaves, or **other trains** that still get you there, including ones from other stations in the same city (with time to get across town) and how much later each gets you in.
5. **"What should I do?" in English and Hindi.** When the risk goes up, an LLM on Amazon Bedrock (Kimi K3) turns the numbers into 2–4 plain steps. It only words the advice: every train, time and chance comes from Fog Mode's own estimates, and the prompt forbids adding anything else. The model was picked in a bake-off of 8 Bedrock models on two recorded fog nights (`scripts/advice-bakeoff.mts`): it was the only one that never offered a train you can't reach and that wrote clean Hindi.
6. **A fog map.** The first train's real track, where it is now, the junction, the second train's route on, and the fog that airports along the way are reporting (visibility in metres). The home page shows every train Fog Mode follows under tonight's fog, or a recorded fog night you can play through. Switch between a colour map and satellite photos.
7. **A 3D view, just for fun.** Ride behind the train in 3D: an Indian electric loco and LHB coaches in the train's livery, broad-gauge track under overhead wires, stations with platforms and yellow Hindi/English name boards, real terrain under satellite imagery, and the sky and fog set by the trip's time and the airport reports. Built with three.js on MapLibre; it only loads when you open it.
8. **Replay mode** plays back real fog nights recorded from NTES at 6–30× speed, so anyone can see it work at any time of day.

## Does it work? An honest backtest

Every NTES response the app fetched is saved to S3. [`scripts/backtest.mts`](scripts/backtest.mts) replays those recordings and compares Fog Mode's estimate, NTES's estimate and the real arrival, using the same `predict()` code that runs in production.

599 points from 12 real runs of 11 trains (17 Dec 23:12 to 18 Dec 09:20 IST):

| Time before the train arrived | Points | Fog Mode average error | NTES average error | Fog Mode closer |
|---|---|---|---|---|
| 0–1 h | 20 | 12 min | 11 min | 50% |
| 1–3 h | 227 | 17 min | 31 min | 85% |
| 3–6 h | 231 | 25 min | 49 min | 86% |
| 6 h+ | 121 | 41 min | 69 min | 90% |
| **All** | **599** | **25 min** | **45 min** | **85%** |

Asked "will I make a train that leaves 10–45 min after mine?", Fog Mode was right **78%** of the time and NTES **64%**. For trains already 30+ min late, it was 79% against 57%.

Two examples from the data:
- 12423 Dibrugarh Rajdhani, at 06:10, about 3 hours out of Rangiya: NTES said 07:58, Fog Mode 09:17. It arrived at **09:07**.
- 12565 Bihar Sampark Kranti into New Delhi, at 02:40: NTES said 05:05, Fog Mode 06:32. It arrived at **05:42**. Fog Mode was too pessimistic here, because the train had lost most of its time early on and then held steady.

Real fog data is on the map, but it is **not** in the estimate: we tested adding it (airport visibility on the route ahead) and it didn't help out of sample, and it made things worse for trains already running late. Details in [docs/accuracy.md](docs/accuracy.md#does-real-fog-data-make-the-estimate-better-not-yet).

Limits, stated plainly: this is about 10 hours of recordings from one fairly mild fog night, so points from the same run are linked. In the last hour NTES is as good or slightly better. Full method and caveats: [docs/accuracy.md](docs/accuracy.md).

## How the estimate works

Predicted delay at the junction = **delay now** + the average of two signals:

- **Today's pace:** if the train has lost *x* minutes per km since it left, it will probably keep doing so for the km that are left (capped).
- **Past runs:** how much delay its last 3 finished runs gained between the same point and the junction.

If neither is available it falls back to NTES's own estimate. The spread (σ) grows with distance left, with how much past runs varied, and with how far we disagree with NTES. Slack = B's departure − A's estimated arrival − time to change (5 min on the same platform, 15 otherwise). Chance of missing = Φ(−slack / σ). Code: [`amplify/lib/predict.ts`](amplify/lib/predict.ts).

## Architecture (all serverless, ap-south-1)

```mermaid
flowchart LR
  U[Browser] -->|static site| H[Amplify Hosting]
  U -->|map tiles, key locked to the site| M[Amazon Location Service]
  U -->|GraphQL + live updates| A[AWS AppSync]
  A -->|resolvers| L[Lambda: fog-engine]
  A <-->|Trip records| T[(DynamoDB: Trip)]
  L -->|create / delete one schedule per trip| S[EventBridge Scheduler]
  S -->|every 10 min, or 1 min in replay| L
  L -->|writes Trip, AppSync pushes it to the page| A
  L <--> C[(DynamoDB: NTES cache, TTL)]
  L -->|every response recorded| R[(S3: recordings, 1-year expiry)]
  L -->|alert emails, filtered per trip| N[SNS]
  L -->|"what should I do?", EN + HI| B[Amazon Bedrock: Kimi K3]
  L -->|Web Push, signed with a key in SSM| P[Phone / browser notifications]
  L -->|HTTPS| X[NTES, Indian Railways]
  L -->|HTTPS, every 10 min| W[Airport fog reports, METAR]
```

| AWS service | What it does here |
|---|---|
| **Amplify Gen2 + Hosting** | Backend as TypeScript code (CDK underneath), and hosting for the React site |
| **AppSync** | GraphQL API, plus subscriptions that push each new estimate to the open page |
| **Lambda** | One function, `fog-engine`: API resolvers, the per-trip check, and the recorder |
| **EventBridge Scheduler** | One schedule per watched trip, created at runtime. It deletes itself when the trip ends. A second schedule runs the recorder every 10 min |
| **DynamoDB** | Trip records (with TTL) and a short cache of NTES responses (TTL), so we stay gentle with NTES |
| **S3** | Every NTES response and airport fog report, saved for replay mode and the backtest. Private, 1-year expiry |
| **Amazon Location Service** | Map tiles: colour map with hill shading, and satellite imagery (also under the 3D view). The browser key can only fetch tiles, only from this site |
| **SNS** | Email alerts. One topic, with each subscription filtered to its own trip id |
| **Amazon Bedrock** | Kimi K3 through the India inference profile (requests stay in ap-south-1/ap-south-2) writes the "what should I do?" steps in English and Hindi. Called only when the risk goes up or clears, capped at 20 calls an hour |
| **SSM Parameter Store** | The Web Push signing key, as an Amplify secret (SecureString) |
| **IAM, CloudWatch Logs, CloudFormation** | Least-privilege roles (PassRole limited to the Scheduler role), 1-month log retention, everything deployed as one stack |

Nothing runs when nobody is watching, apart from the small recorder. Cost so far is a few cents.

**Guardrails on the public API:** input validation, at most 25 trips watched at once, rate limits on new trips and lookups (DynamoDB counters), trips can't be listed by the public, and email subscribe can fail without breaking a trip.

## Run it yourself

```bash
npm install
AWS_REGION=ap-south-1 npx ampx sandbox --once --profile <aws-profile>   # deploys the backend, writes amplify_outputs.json
scripts/map-key.sh                                # writes the map key to .env.local
npm run dev                                       # http://localhost:5173
npm test                                          # model, parsing and planning tests
AMPLIFY_APP_ID=<id> scripts/deploy-web.sh         # build and upload the site to Amplify Hosting
```

## Built during the event

All the code was written from Dec 17, 2026 onwards (see the git history). Before the event: reading the rules and choosing the idea.

## AI tools used

- **Claude Code** (Anthropic) did most of the coding, with me deciding the direction: the idea and data source research, the backend, the UI, and a group of review agents that tested the app against the judging criteria before the final fixes.
- Design skills used inside Claude Code: my own `design-guardrails` rules, `minimalist-skill` and `dataviz` (the chart colours were checked with its colour-blindness validator).
- The demo video is made with my own AI video pipeline.

## Data source and credits

- Train data comes from **NTES** (enquiry.indianrail.gov.in), the public Indian Railways running-status service, through the same endpoint its Android app uses. The request format is ported from [x64vbhv/ntes-client](https://github.com/x64vbhv/ntes-client) (MIT). This is not an official API. Fog Mode keeps its calls low (caching, one call at a time), and replay mode works without NTES at all.
- Fog: airport weather reports (METAR) from [aviationweather.gov](https://aviationweather.gov/data/api/) (NOAA). A weather model was no use for fog: at 04:30 on 18 Dec, Open-Meteo said 5.4 km visibility at Lucknow airport while the airport itself reported 50 m.
- Station coordinates: [datameet/railways](https://github.com/datameet/railways) (CC0). Map tiles and satellite imagery: Amazon Location Service. 3D terrain: [Terrain Tiles on AWS Open Data](https://registry.opendata.aws/terrain-tiles/) (Mapzen, see its attribution). 3D models are our own, built in code with [three.js](https://threejs.org/).
- Fonts: Instrument Serif, Geist and Geist Mono (Google Fonts, OFL). Icons: Phosphor.
- Estimates, not promises. Always check the station announcements.

More notes: [PLAN.md](PLAN.md) (the day-1 plan). Event rules: [docs/hackathon](docs/hackathon). License: MIT ([LICENSE](LICENSE)); third-party notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
