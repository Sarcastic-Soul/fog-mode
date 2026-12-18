// Save one NTES response to fixtures/ntes/<name>.json.
// Usage: npx tsx scripts/fetch-fixture.ts <name> <method> [args...]
import { writeFileSync, mkdirSync } from "node:fs";
import { ntes } from "../amplify/lib/ntes";

const [name, method, ...args] = process.argv.slice(2);
const fn = (ntes as Record<string, (...a: any[]) => Promise<unknown>>)[method];
if (!name || !fn) throw new Error(`usage: <name> <${Object.keys(ntes).join("|")}> [args]`);
const res = await fn(...args);
mkdirSync("fixtures/ntes", { recursive: true });
writeFileSync(`fixtures/ntes/${name}.json`, JSON.stringify(res, null, 1));
console.log(`saved fixtures/ntes/${name}.json (${JSON.stringify(res).length} chars)`);
