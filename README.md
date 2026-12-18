# Fog Mode

Every winter, fog makes North Indian trains run hours late. If your trip has a change of train at a junction, a late first train can make you miss the second one, and you usually find out on the platform.

Fog Mode watches your first train, predicts when it will really reach the junction, tells you how likely you are to miss your connection, and lists other trains from the junction that still get you home.

Built solo for WinterHacks (WeMakeDevs x AWS), Dec 17–20, 2026.

## How it works

- **Live data** from NTES, the Indian Railways running status system: delay at every station, platforms, timetables and the station board.
- **Prediction:** delay now, plus how fast the train is losing time today, plus how it did on the same stretch over its last 3 runs. The result is a time range and a chance of missing the connection, with reasons in plain English.
- **Alerts** by email when the risk goes up.
- **Replay mode:** real fog mornings are recorded, so the demo can replay them at 10x speed.

## AWS services

All serverless, in `ap-south-1`:

| Service | Used for |
|---|---|
| AWS Amplify Gen2 | App, hosting and backend as code |
| AWS AppSync | GraphQL API and live updates to the page |
| AWS Lambda | `fog-engine`: API, per-trip checks, recorder |
| Amazon EventBridge Scheduler | One schedule per watched trip, deleted when the trip ends |
| Amazon DynamoDB | Trips and a short cache of NTES responses |
| Amazon S3 | Recorded NTES responses for replay |
| Amazon SNS | Email alerts, filtered per trip |

## Run it

```bash
npm install
npx ampx sandbox --profile <your-aws-profile>   # deploys the backend, writes amplify_outputs.json
npm run dev
npm test
```

More detail in [PLAN.md](PLAN.md). Event notes are in [docs/hackathon](docs/hackathon).

## Credits

- NTES request format ported from [x64vbhv/ntes-client](https://github.com/x64vbhv/ntes-client) (MIT).
- Built with help from Claude Code.
