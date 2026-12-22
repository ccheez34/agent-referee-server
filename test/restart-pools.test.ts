// The restart pools: each session 1.0 to 6.0 has a second member name, <seat>-r, at $15 a day, in its own pool
// restart-<seat> of $15 in all (raised from $3 each; the pool keeps its name, so what was spent stays spent), in both
// blocks of wrangler.jsonc. The seats' own names and core-decisions are unchanged. E2, one experiment's runs, has its
// own member name and pool too. These tests read the
// shipped values and run them through the service's team routes.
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

const SEATS = ["1.0", "2.0", "3.0", "4.0", "5.0", "6.0"];

test("both blocks list 1.0-r to 6.0-r at $15 a day, keep the seats' own names, and agree", () => {
  const members = shipped("TEAM_MEMBERS");
  assert.equal(members.length, 2, "TEAM_MEMBERS in the live block and in staging's");
  assert.equal(members[0], members[1], "the two blocks list the same members");
  const names = members[0].split(",").map((s) => s.trim());
  for (const seat of SEATS) {
    assert.ok(names.includes(seat), `${seat} still listed by name, with the default daily budget`);
    assert.equal(names.filter((n) => n.startsWith(`${seat}-r`)).length, 1, `${seat}-r listed once`);
    assert.ok(names.includes(`${seat}-r:15.00`), `${seat}-r at $15 a day`);
  }
});

test("both blocks give each <seat>-r its own pool restart-<seat> of $15, and leave core-decisions as it was", () => {
  const groups = shipped("TEAM_GROUPS");
  assert.equal(groups.length, 2, "TEAM_GROUPS in the live block and in staging's");
  assert.equal(groups[0], groups[1], "the two blocks set the same pools");
  const entries = groups[0].split(";");
  assert.equal(entries.find((g) => g.startsWith("core-decisions=")), "core-decisions=1.0,2.0,3.0,4.0,5.0,6.0:490.00");
  for (const seat of SEATS) {
    assert.ok(entries.includes(`restart-${seat}=${seat}-r:15.00`), `restart-${seat}`);
    assert.equal(entries.filter((g) => groupMembers(g).includes(`${seat}-r`)).length, 1, `${seat}-r in one pool only`);
    assert.equal(entries.filter((g) => g.startsWith(`restart-${seat}=`)).length, 1, `restart-${seat} named once`);
  }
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
function service(clock = { now: () => Date.now() }) {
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
  e.LEDGER = ns(() => Object.assign(new Ledger(memFull() as any, e), { now: () => clock.now() }));
  e.MATCHES = ns(() => new MatchRoom(memFull() as any, e));
  return e;
}
const req = async (e: any, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } } : { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, { waitUntil() {}, passThroughOnException() {} });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const as = (member: string) => ({ "x-team-token": TEAM_TOKEN, "x-team-member": member });

routeTest("each <seat>-r is accepted and sees its own restart pool, $15 a day and $15 in all", async () => {
  const e = service();
  for (const seat of SEATS) {
    const r = await req(e, "/team/allowance", undefined, as(`${seat}-r`));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.team.member, `${seat}-r`);
    assert.equal(r.body.team.member_daily, "$15.00");
    assert.equal(r.body.team.group, `restart-${seat}`);
    assert.equal(r.body.team.group_total, "$15.00");
    assert.equal(r.body.team.usable_now, "$15.00");
  }
});

routeTest("a review under 5.0-r spends 5.0's restart pool only: not core-decisions, not 5.0's day, not another seat's pool", async () => {
  const e = service();
  const r = await req(e, "/team/review", { ...WORK, panel: [SOL] }, as("5.0-r"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const mine = await req(e, "/team/allowance", undefined, as("5.0-r"));
  assert.equal(mine.body.team.group_spent, "$0.05");
  assert.equal(mine.body.team.member_spent_today, "$0.05");
  assert.equal(mine.body.team.group_left, "$14.95");
  const seat = await req(e, "/team/allowance", undefined, as("5.0"));
  assert.equal(seat.body.team.group, "core-decisions");
  assert.equal(seat.body.team.group_spent, "$0.00", "core-decisions untouched");
  assert.equal(seat.body.team.member_spent_today, "$0.00", "5.0's own day untouched");
  const other = await req(e, "/team/allowance", undefined, as("1.0-r"));
  assert.equal(other.body.team.group_spent, "$0.00", "1.0's restart pool untouched");
});

routeTest("a name that isn't listed is still refused: 7.0-r, and a doubled suffix", async () => {
  for (const name of ["7.0-r", "5.0-r-r"]) {
    const r = await req(service(), "/team/allowance", undefined, as(name));
    assert.equal(r.status, 403, name);
    assert.match(JSON.stringify(r.body), /must be one of the team's members/);
  }
});

// ---------- the whole allowance, as it is ----------
test("what the team can spend, in both blocks, name by name: a change to any of it is a decision, and changes this test too", () => {
  const both = (key: string, value: string) => assert.deepEqual(shipped(key), [value, value], key);
  both("TEAM_MEMBERS", "S1,T3,T4,T5,1.0,2.0,3.0,4.0,5.0,6.0,S1Test:0.30,S1TestPool:1.00,1.0-r:15.00,2.0-r:15.00,3.0-r:15.00,4.0-r:15.00,5.0-r:15.00,6.0-r:15.00,E2:15.00");
  both("TEAM_MEMBER_DAILY_USD", "25.00"); // a member listed without a number
  both("TEAM_DAILY_USD", "110.00"); // everyone together
  both("TEAM_GROUPS", [
    "S1-run1=S1:25.00", "T3-run1=T3:25.00", "T4-run1=T4:25.00", "T5-run1=T5:25.00", "core-decisions=1.0,2.0,3.0,4.0,5.0,6.0:490.00", "S1Test-run1=S1Test:1.00", "S1TestPool-run1=S1TestPool:0.30",
    ...SEATS.map((s) => `restart-${s}=${s}-r:15.00`), "exp2-runs=E2:15.00",
  ].join(";"));
});

// ---------- the experiment's own member and pool ----------
test("both blocks list E2 once at $15 a day, in its own pool exp2-runs of $15 and in no other", () => {
  for (const list of shipped("TEAM_MEMBERS")) assert.deepEqual(list.split(",").filter((m) => m.startsWith("E2")), ["E2:15.00"]);
  for (const list of shipped("TEAM_GROUPS")) assert.deepEqual(list.split(";").filter((g) => groupMembers(g).includes("E2") || g.startsWith("exp2")), ["exp2-runs=E2:15.00"]);
});

routeTest("E2's reviews spend its own pool only, and stop when it's used up, the next day too: 25 review-3x3 at $0.60, not a 26th", async () => {
  const clock = { now: () => Date.now() };
  const e = { ...service(clock), MULTI_PART_ENABLED: "true" };
  const run = () => req(e, "/team/review-3x3", { task: WORK.task, pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, as("E2"));
  for (let i = 1; i <= 25; i++) { const r = await run(); assert.equal(r.status, 200, `run ${i}: ${JSON.stringify(r.body)}`); }
  const own = (await req(e, "/team/allowance", undefined, as("E2"))).body.team;
  assert.deepEqual([own.group, own.group_total, own.group_spent, own.group_left, own.usable_now], ["exp2-runs", "$15.00", "$15.00", "$0.00", "$0.00"]);
  const refused = async (why: RegExp) => { const r = await run(); assert.equal(r.status, 429, JSON.stringify(r.body)); assert.match(JSON.stringify(r.body), why); };
  await refused(/doesn.t fit your allowance today \(\$0\.00 left/);
  clock.now = () => Date.now() + 86_400_000; // a new day: the daily limit starts again, the pool doesn't
  const next = (await req(e, "/team/allowance", undefined, as("E2"))).body.team;
  assert.deepEqual([next.member_spent_today, next.group_left, next.usable_now], ["$0.00", "$0.00", "$0.00"]);
  await refused(/doesn.t fit your group.s pool \(\$0\.00 left of \$15\.00; it doesn.t reset\)/);
  const seat = (await req(e, "/team/allowance", undefined, as("5.0"))).body.team;
  assert.deepEqual([seat.group, seat.group_spent], ["core-decisions", "$0.00"]);
});
