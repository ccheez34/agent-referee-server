// The team's judging route (POST /team/judge, /team/judge-2, /team/judge-3): one call with both sides' positions, the
// team allowance paying both seats. The same panel draw as a match at creation, the same judges and decision rule; a
// signed receipt of its own type that says one caller sent both sides. Run against the shipped judge settings.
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

// ---------- routes, with the shipped lists ----------
const TEAM_TOKEN = "t".repeat(40);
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
    JUDGE_MODEL: shipped("JUDGE_MODEL")[0], JUDGE_MODEL_POOL: shipped("JUDGE_MODEL_POOL")[0], JUDGE_EXCLUDE: shipped("JUDGE_EXCLUDE")[0],
    PANEL_2_MODELS: shipped("PANEL_2_MODELS")[0], PANEL_3_MODELS: shipped("PANEL_3_MODELS")[0], CLAUDE_JUDGES_ENABLED: shipped("CLAUDE_JUDGES_ENABLED")[0],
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

import { verifyReceipt } from "../src/receipt.ts";
import { createHash } from "node:crypto";

const LUNA = "openai/gpt-6-luna", FLASH = "google/gemini-3.7-flash", GROK = "x-ai/grok-4.7";
const CASE = {
  seats: ["alpha", "beta"],
  rules: "The position whose code meets the task (add two integers and return the sum) wins. If both or neither do, mistrial.",
  submissions: { alpha: "function add(a, b) { return a + b; }", beta: "function add(a, b) { return a - b; }" },
};
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const spent = async (e: any, member = "5.0") => (await req(e, "/team/allowance", undefined, as(member))).body.team;

routeTest("judge-3 naming Luna, 3.7 Flash and Grok: three votes, a signed team-judgement, both seats' price from the allowance", async () => {
  const e = service();
  const r = await req(e, "/team/judge-3", { ...CASE, panel: [LUNA, FLASH, GROK] }, as("5.0"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.receipt.payload;
  assert.equal(p.type, "team-judgement");
  assert.equal(p.funding, "team");
  assert.equal(p.tier, "judge-3");
  assert.deepEqual(p.judge.panel.map((x: any) => x.model).sort(), [FLASH, GROK, LUNA].sort());
  assert.equal(p.outcome.votes.length, 3, "each judge's own vote is kept");
  assert.equal(p.outcome.decision_rule, "majority");
  assert.ok(p.outcome.winner === "alpha" || p.outcome.winner === "beta" || p.outcome.mistrial, JSON.stringify(p.outcome));
  assert.match(p.note, /One caller .* sent both sides/);
  assert.equal(p.submission_sha256.alpha, sha(CASE.submissions.alpha));
  assert.equal(p.submission_sha256.beta, sha(CASE.submissions.beta));
  assert.equal(p.rules_sha256, sha(CASE.rules));
  assert.ok(await verifyReceipt(r.body.receipt, keys.PUBLIC_KEY), "the receipt verifies");
  assert.equal(r.body.team.member_spent_today, "$0.70", "two seats at judge-3's $0.35");
  assert.equal((await spent(e)).group_spent, "$0.70");
});

routeTest("judge-3's default panel, with the shipped settings: Luna, 3.7 Flash and Grok, three companies", async () => {
  const e = service();
  const r = await req(e, "/team/judge-3", CASE, as("5.0"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.receipt.payload.judge.panel.map((x: any) => x.model).sort(), [FLASH, GROK, LUNA].sort());
  assert.equal(r.body.team.member_spent_today, "$0.70");
});

routeTest("judge-3's default panel with two companies (the settings before Grok): 503 before anything is used", async () => {
  const e = service();
  e.JUDGE_MODEL_POOL = [LUNA, "google/gemini-4-argon", FLASH].join(",");
  e.PANEL_3_MODELS = [LUNA, FLASH].join(",");
  const r = await req(e, "/team/judge-3", CASE, as("5.0"));
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.match(r.body.error, /closed|third AI company|company/i);
  assert.match(r.body.error, /Nothing was used\.$/);
  assert.equal((await spent(e)).member_spent_today, "$0.00");
});

routeTest("the single judge's default: one vote, $0.20 (two seats at $0.10)", async () => {
  const e = service();
  const r = await req(e, "/team/judge", CASE, as("5.0"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.receipt.payload.judge.model, shipped("JUDGE_MODEL")[0]);
  assert.equal(r.body.receipt.payload.type, "team-judgement");
  assert.equal(r.body.receipt.payload.funding, "team");
  assert.match(r.body.receipt.payload.note, /One caller .* sent both sides/);
  assert.ok(r.body.outcome.winner === "alpha" || r.body.outcome.winner === "beta" || r.body.outcome.mistrial, "the single judge's verdict");
  assert.ok(r.body.outcome.judge_model);
  assert.equal(r.body.team.member_spent_today, "$0.20");
});

routeTest("bad requests are refused before anything is used", async () => {
  const e = service();
  const cases: [unknown, RegExp][] = [
    [{ ...CASE, submissions: { alpha: "x" } }, /exactly one position for each seat/],
    [{ ...CASE, submissions: { alpha: "x", beta: "y", gamma: "z" } }, /exactly one position for each seat/],
    [{ ...CASE, submissions: { alpha: "", beta: "y" } }, /submissions\.alpha must be 1 to/],
    [{ ...CASE, submissions: { alpha: "x".repeat(6001), beta: "y" } }, /submissions\.alpha must be 1 to 6000/],
    [{ ...CASE, tier: "judge" }, /tier isn't taken here/],
    [{ ...CASE, demo: true }, /demo isn't taken here/],
    [{ ...CASE, rules: "short" }, /needs rules/],
    [{ ...CASE, seats: ["alpha"] }, /exactly 2 seats/],
    [{ ...CASE, submissions: { alpha: "   ", beta: "y" } }, /submissions\.alpha must be 1 to/],
    [{ ...CASE, submissions: "alpha wins" }, /exactly one position for each seat/],
    [{ ...CASE, submissions: [CASE.submissions.alpha, CASE.submissions.beta] }, /exactly one position for each seat/],
    [{ ...CASE, key: "k".repeat(32) }, /key isn't taken here/],
    [{ ...CASE, seat_wallets: {} }, /seat_wallets isn't taken here/],
    [{ ...CASE, step_seconds: 60 }, /step_seconds isn't taken here/],
    [{ ...CASE, weights: { alpha: 1, beta: 1 } }, /weights isn't taken here/],
    [{ ...CASE, options: ["a", "b"] }, /options isn't taken here/],
    [{ ...CASE, panel: [LUNA, FLASH, "made-up/model"] }, /made-up\/model/],
  ];
  for (const [body, why] of cases) {
    const r = await req(e, "/team/judge-3", body, as("5.0"));
    assert.equal(r.status, 400, `${JSON.stringify(body).slice(0, 80)}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, why);
    assert.match(r.body.error, /Nothing was used\.$/);
  }
  assert.equal((await spent(e)).member_spent_today, "$0.00");
});

routeTest("a judge that fails: 502, and the allowance is given back", async () => {
  const e = service();
  const r = await req(e, "/team/judge-3", { ...CASE, panel: [LUNA, FLASH, GROK] }, { ...as("5.0"), "x-test-fake-mix": "500:1" });
  assert.equal(r.status, 502, JSON.stringify(r.body));
  assert.match(r.body.error, /didn't give a usable verdict.*Nothing was used/);
  assert.equal((await spent(e)).member_spent_today, "$0.00");
});

routeTest("without the team's token it is refused; a Claude judge while Claude judges are off is refused", async () => {
  const e = service();
  const none = await req(e, "/team/judge-3", { ...CASE, panel: [LUNA, FLASH, GROK] });
  assert.equal(none.status, 401, "no team token: refused, as on every team route");
  const claude = await req(e, "/team/judge-3", { ...CASE, panel: [LUNA, FLASH, "claude-sonnet-5-5"] }, as("5.0"));
  assert.equal(claude.status, 400, JSON.stringify(claude.body));
  assert.match(claude.body.error, /Claude models aren't offered as judges for now/, "refused by the Claude switch, not by another check");
  assert.equal((await spent(e)).member_spent_today, "$0.00");
});

routeTest("the content screen reads the positions too (on the team's routes it counts a hit and lets it pass)", async () => {
  const e = { ...service(), CONTENT_SCREEN: "enforce" };
  const aws = "AKIA" + "Q3XZ7TK2MRB5VWNP"; // built in two parts, as in screen.test.ts
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  let r;
  try {
    r = await req(e, "/team/judge-3", { ...CASE, panel: [LUNA, FLASH, GROK], submissions: { ...CASE.submissions, beta: `key = "${aws}"` } }, as("5.0"));
  } finally {
    console.log = orig;
  }
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(lines.some((l) => l.includes('"screen":"2a"') && l.includes('"passed":"team"') && l.includes("/judge-3")), "the hit in a position was counted");
});

routeTest("judge-2 names its two judges and costs two seats at $0.20", async () => {
  // (The test service's fake judges don't score criteria, so criteria_sha256 is checked where criteria are hashed for
  // matches, not here.)
  const e = service();
  const r = await req(e, "/team/judge-2", { ...CASE, title: "add()", panel: [LUNA, FLASH] }, as("5.0"));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.receipt.payload;
  assert.equal(p.tier, "judge-2");
  assert.equal(p.title, "add()");
  assert.equal(p.outcome.votes.length, 2);
  assert.equal(p.criteria_sha256, undefined, "no criteria sent, none hashed");
  assert.equal(r.body.team.member_spent_today, "$0.40");
});

routeTest("a judgement that doesn't fit the allowance: 429 before any judge runs, nothing used", async () => {
  const e = { ...service(), TEAM_MEMBER_DAILY_USD: "0.50" };
  const r = await req(e, "/team/judge-3", { ...CASE, panel: [LUNA, FLASH, GROK] }, as("5.0"));
  assert.equal(r.status, 429, JSON.stringify(r.body));
  assert.match(r.body.error, /This judge-3 \(\$0\.70\) doesn't fit your allowance today.*Nothing was used\./);
  assert.equal(r.body.team.member_spent_today, "$0.00");
  assert.equal(r.body.receipt, undefined, "no judges ran");
});
