import { type ClientSchema, a, defineData } from "@aws-amplify/backend";
import { fogEngine } from "../functions/fog-engine/resource";

const schema = a
  .schema({
    // One watched connection. Written only by the fog-engine Lambda; the app reads it
    // and gets live updates through AppSync subscriptions.
    Trip: a
      .model({
        trainA: a.string().required(),
        trainB: a.string().required(),
        trainAName: a.string(),
        trainBName: a.string(),
        junction: a.string().required(),
        junctionName: a.string(),
        destination: a.string(),
        destinationName: a.string(),
        junctionDate: a.string().required(), // ISO date A is due at the junction
        startDateA: a.string(),
        startDateB: a.string(),
        mode: a.string(), // "live" | "replay"
        replayFrom: a.float(), // epoch ms the replay clock starts at
        replaySpeed: a.float(),
        transferMin: a.integer(),
        replayStartedAt: a.float(), // real epoch ms the replay began
        status: a.string(), // "watching" | "done" | "error"
        risk: a.string(),
        missChance: a.float(),
        prediction: a.json(),
        alternatives: a.json(),
        timeline: a.json(),
        lastChecked: a.float(),
        clockNow: a.float(), // "now" for this trip (replay time in replay mode)
        alerts: a.json(),
        message: a.string(),
        // Each check's estimate, for the "how the estimate moved" chart: [{at, fog, ntes, risk, chance}].
        track: a.json(),
        // Airport fog reports at the trip's time, and fog on the route ahead (see amplify/lib/fog.ts).
        fog: a.json(),
        advice: a.json(), // "What should I do?" in English and Hindi (Claude on Bedrock)
        // Actual arrival of train A at the junction, once known (epoch ms).
        actualArrival: a.float(),
        ttl: a.integer(), // epoch seconds; DynamoDB deletes the trip after this
      })
      // Public can read one trip by id and get its live updates; no listing of all trips.
      .authorization((allow) => [allow.publicApiKey().to(["get", "listen"])]),

    // Timetable of one train, for the trip form (pick junction / destination).
    lookupTrain: a
      .query()
      .arguments({ trainNo: a.string().required() })
      .returns(a.json())
      .handler(a.handler.function(fogEngine))
      .authorization((allow) => [allow.publicApiKey()]),

    // Start watching a connection. Returns { id } of the Trip.
    watchTrip: a
      .mutation()
      .arguments({
        trainA: a.string().required(),
        trainB: a.string().required(),
        junction: a.string().required(),
        destination: a.string(),
        junctionDate: a.string().required(),
        email: a.string(),
        transferMin: a.integer(),
        replay: a.string(), // replay scenario id, or empty for live
      })
      .returns(a.json())
      .handler(a.handler.function(fogEngine))
      .authorization((allow) => [allow.publicApiKey()]),

    stopTrip: a
      .mutation()
      .arguments({ id: a.string().required() })
      .returns(a.json())
      .handler(a.handler.function(fogEngine))
      .authorization((allow) => [allow.publicApiKey()]),

    // Get this trip's alerts as notifications on this device (a Web Push subscription, as JSON).
    subscribePush: a
      .mutation()
      .arguments({ tripId: a.string().required(), subscription: a.json().required() })
      .returns(a.json())
      .handler(a.handler.function(fogEngine))
      .authorization((allow) => [allow.publicApiKey()]),

    // Trains we follow and the fog airports report: now, or at a recorded past time ("at", epoch ms).
    fogNow: a
      .query()
      .arguments({ at: a.float() })
      .returns(a.json())
      .handler(a.handler.function(fogEngine))
      .authorization((allow) => [allow.publicApiKey()]),

    // Recorded real fog days that can be replayed.
    listReplays: a
      .query()
      .returns(a.json())
      .handler(a.handler.function(fogEngine))
      .authorization((allow) => [allow.publicApiKey()]),
  })
  .authorization((allow) => [allow.resource(fogEngine)]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: {
    defaultAuthorizationMode: "apiKey",
    apiKeyAuthorizationMode: { expiresInDays: 365 },
  },
});
