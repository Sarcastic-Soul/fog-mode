// Call the deployed API from the terminal. Usage:
//   npx tsx scripts/api.mts lookupTrain '{"trainNo":"12302"}'
//   npx tsx scripts/api.mts watchTrip '{...}'
//   npx tsx scripts/api.mts getTrip '{"id":"..."}'
import { readFileSync } from "node:fs";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../amplify/data/resource";

Amplify.configure(JSON.parse(readFileSync("amplify_outputs.json", "utf8")));
const client = generateClient<Schema>();
const [op, json = "{}"] = process.argv.slice(2);
const args = JSON.parse(json);
let res: any;
if (op === "getTrip") res = await client.models.Trip.get({ id: args.id });
else if (op === "listTrips") res = await client.models.Trip.list();
else if (op in client.queries) res = await (client.queries as any)[op](args);
else res = await (client.mutations as any)[op](args);
const parse = (v: any) => { try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return v; } };
const out = res.data && typeof res.data === "object" && !Array.isArray(res.data)
  ? Object.fromEntries(Object.entries(res.data).map(([k, v]) => [k, parse(v)])) : parse(res.data);
console.log(JSON.stringify({ data: out, errors: res.errors }, null, 1).slice(0, Number(process.env.MAX ?? 4000)));
