import { defineFunction, secret } from "@aws-amplify/backend";

export const fogEngine = defineFunction({
  name: "fog-engine",
  entry: "./handler.ts",
  runtime: 22,
  timeoutSeconds: 60,
  memoryMB: 1024, // more memory = more CPU: faster cold starts (~1 s at 512 MB)
  // Lives in the data stack: it is an AppSync resolver and also writes Trip records.
  resourceGroupName: "data",
  // Recorder: save live data for the watchlist trains every 10 minutes.
  schedule: "every 10m",
  logging: { retention: "1 month" },
  environment: {
    // Trains to record for replay, as "trainNo" (comma separated). Can be empty.
    RECORD_TRAINS: "12397,12565,12309,12393,12301,12302,12313,12423,12017,12029,12011,12533,12560,12392,12394,12398,12004,12424,12310",
    // Station boards to record, e.g. "NDLS,CNB".
    RECORD_BOARDS: "NDLS,CNB",
    // Web Push signing key (Amplify secret, in SSM). The public half is in amplify/lib/push-config.ts.
    VAPID_PRIVATE_KEY: secret("VAPID_PRIVATE_KEY"),
  },
});
