// 6.0's own entry: ccheez34's word of Dec 3, 08:44, in 3.0's chat ("yeah do that", relayed in 3.0's 0849). wrangler.jsonc
// lists 6.0 in TEAM_MEMBERS with the default daily budget and in core-decisions, the pool 1.0 to 5.0 already share, in
// both blocks (live and staging). These tests read the shipped values and run them through the service's team routes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`team route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;

const SRC = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
/** Every value a key has in wrangler.jsonc, in file order: the live block's, then staging's. */
const shipped = (key: string) => [...SRC.matchAll(new RegExp(`"${key}":\\s*"([^"]*)"`, "g"))].map((m) => m[1]);
/** The members a TEAM_GROUPS entry names ("name=a,b:usd"). */
const groupMembers = (entry: string) => (entry.split("=")[1] ?? "").split(":")[0].split(",");

test("both blocks list 6.0 as a member with the default daily budget, and agree", () => {
  const members = shipped("TEAM_MEMBERS");
  assert.equal(members.length, 2, "TEAM_MEMBERS in the live block and in staging's");
  assert.equal(members[0], members[1], "the two blocks list the same members");
  const names = members[0].split(",").map((s) => s.trim());
  assert.ok(names.includes("6.0"), "6.0 by name, with no :usd of its own (the default daily budget)");
  for (const seat of ["1.0", "2.0", "3.0", "4.0", "5.0"]) assert.ok(names.includes(seat), `${seat} still listed`);
});

test("both blocks put 6.0 in core-decisions with 1.0 to 5.0, and the pool stays $230", () => {
  const groups = shipped("TEAM_GROUPS");
  assert.equal(groups.length, 2, "TEAM_GROUPS in the live block and in staging's");
  assert.equal(groups[0], groups[1], "the two blocks set the same pools");
  const entries = groups[0].split(";");
  assert.equal(entries.find((g) => g.startsWith("core-decisions=")), "core-decisions=1.0,2.0,3.0,4.0,5.0,6.0:230.00");
  assert.equal(entries.filter((g) => groupMembers(g).includes("6.0")).length, 1, "6.0 in one pool only");
});

// ---------- routes, with the shipped lists ----------
const TEAM_TOKEN = "t".repeat(40);
const SOL = "openai/gpt-6-sol";
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };
function memFull() {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list() { return new Map(d); }, async setAlarm() {}, async getAlarm() { return null; }, async deleteAlarm() {} } };
}
const ns = (make: () => any) => {
  const objs = new Map<string, any>();
  return { idFromName: (n: string) => n, get: (id: string) => { if (!objs.has(id)) objs.set(id, make()); const o = objs.get(id); return { fetch: (u: any, i?: any) => o.fetch(u instanceof Request ? u : new Request(u, i)) }; } };
};
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
function service() {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys,
    PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake",
    TEAM_TOKEN, TEAM_MEMBERS: shipped("TEAM_MEMBERS")[0], TEAM_GROUPS: shipped("TEAM_GROUPS")[0],
    TEAM_MEMBER_DAILY_USD: "25.00", TEAM_DAILY_USD: "110.00",
    GATES: ns(() => new Gate(memFull() as any)),
    HEALTH: ns(() => new Health(memFull() as any)),
  };
  e.LEDGER = ns(() => new Ledger(memFull() as any, e));
  e.MATCHES = ns(() => new MatchRoom(memFull() as any, e));
  return e;
}
const req = async (e: any, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } } : { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, { waitUntil() {}, passThroughOnException() {} });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const as = (member: string) => ({ "x-team-token": TEAM_TOKEN, "x-team-member": member });

routeTest("6.0 is accepted and sees the core-decisions pool, the same one 5.0 spends from", async () => {
  const e = service();
  const six = await req(e, "/team/allowance", undefined, as("6.0"));
  assert.equal(six.status, 200, JSON.stringify(six.body));
  assert.equal(six.body.team.member, "6.0");
  assert.equal(six.body.team.member_daily, "$25.00", "the default daily budget");
  assert.equal(six.body.team.group, "core-decisions");
  assert.equal(six.body.team.group_total, "$230.00");
  const r = await req(e, "/team/review", { ...WORK, panel: [SOL] }, as("5.0"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = await req(e, "/team/allowance", undefined, as("6.0"));
  assert.equal(after.body.team.group_spent, "$0.05", "5.0's review shows in the pool 6.0 sees");
  assert.equal(after.body.team.member_spent_today, "$0.00", "and not in 6.0's own day");
  const own = await req(e, "/team/review", { ...WORK, panel: [SOL] }, as("6.0"));
  assert.equal(own.status, 200, JSON.stringify(own.body));
  const last = await req(e, "/team/allowance", undefined, as("6.0"));
  assert.equal(last.body.team.member_spent_today, "$0.05");
  assert.equal(last.body.team.group_spent, "$0.10");
});

routeTest("a seat that isn't listed is still refused", async () => {
  const r = await req(service(), "/team/allowance", undefined, as("7.0"));
  assert.equal(r.status, 403);
  assert.match(JSON.stringify(r.body), /must be one of the team's members/);
});
