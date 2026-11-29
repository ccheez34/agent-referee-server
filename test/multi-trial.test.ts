// The 3-piece tiers' live cost test (his "yes to plan edfc3553fcc4", Nov 29): team-allowance calls may name the new seats on
// review-3x2 and review-3x3 to measure them; the public, the draws and the judge tiers are unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { MULTI_PART_TEAM_TRIAL_MODELS, multiCommitment, multiModels, multiReviewerHow, validateMultiReview } from "../src/multipart.ts";
let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`multi-part trial route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const ctx = { waitUntil() {}, passThroughOnException() {} };
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
const OPUS = "claude-opus-5-5", LUNA = "openai/gpt-6-luna", FLASH = "google/gemini-3.7-flash", SOL = "openai/gpt-6-sol", NEON = "google/gemini-4-neon", FABLE = "claude-fable-5-2", ASTRA = "openai/gpt-6-astra";
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };

test("the trial seats: team calls only, review tiers only, never drawn; Fable keeps its effort setting there", async () => {
  assert.deepEqual([...MULTI_PART_TEAM_TRIAL_MODELS], [OPUS, FABLE, SOL, ASTRA, NEON, "google/gemini-4-carbon"]);
  const pub = multiModels({}), team = multiModels({}, "review", { team: true }), judge = multiModels({}, "judge", { team: true });
  for (const m of MULTI_PART_TEAM_TRIAL_MODELS) {
    assert.ok(!pub.eligible.includes(m), `public: ${m}`);
    assert.ok(team.eligible.includes(m), `team: ${m}`);
    assert.ok(!team.drawable.includes(m), `never drawn: ${m}`);
    assert.ok(!judge.eligible.includes(m), `judge tiers: ${m}`);
  }
  await assert.rejects(multiCommitment("review-3x3", {}, [OPUS, SOL, NEON]), /Not eligible for multi-part reviews/);
  assert.deepEqual((await multiCommitment("review-3x3", {}, [OPUS, SOL, NEON], undefined, { team: true })).models, [OPUS, SOL, NEON]);
  assert.deepEqual((await multiCommitment("review-3x2", {}, [FABLE, ASTRA, "google/gemini-4-carbon"], undefined, { team: true })).models, [FABLE, ASTRA, "google/gemini-4-carbon"]);
  for (let k = 0; k < 10; k++) for (const m of (await multiCommitment("review-3x3", {}, "rotate", undefined, { team: true })).models) assert.ok(pub.drawable.includes(m), `rotate drew ${m}`);
  const v = validateMultiReview({ task: WORK.task, pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, "review-3x3");
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.equal(multiReviewerHow(FABLE, v.value, "0123456789abcdef").anthropicEffort, "medium");
  assert.equal(multiReviewerHow(OPUS, v.value, "0123456789abcdef").anthropicEffort, undefined);
  assert.equal(multiReviewerHow(SOL, v.value, "0123456789abcdef").anthropicEffort, undefined);
});

// ---------- routes ----------
const TEAM_TOKEN = "t".repeat(40);
function memFull() {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list(o: { prefix?: string } = {}) { return new Map([...d.keys()].filter((k) => k.startsWith(o.prefix ?? "")).sort().map((k) => [k, structuredClone(d.get(k))])); }, async deleteAll() { d.clear(); }, async setAlarm() {} } };
}
const ns = (make: () => any) => { const objs = new Map<string, any>(); return { idFromName: (n: string) => n, get: (id: string) => { if (!objs.has(id)) objs.set(id, make()); const o = objs.get(id); return { fetch: (u: any, i?: any) => o.fetch(u instanceof Request ? u : new Request(u, i)) }; } }; };
function service(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys,
    REVIEW_3_MODELS: [OPUS, LUNA, FLASH].join(","),
    PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake",
    FREE_REVIEW_DAILY_BUDGET_USD: "3.00",
    TEAM_TOKEN, TEAM_MEMBERS: "1.0,2.0,3.0,4.0,5.0", TEAM_MEMBER_DAILY_USD: "5.00", TEAM_DAILY_USD: "8.00",
    GATES: ns(() => new Gate(memFull() as any)),
    HEALTH: ns(() => new Health(memFull() as any)),
    ...extra,
  };
  e.LEDGER = ns(() => new Ledger(memFull() as any, e));
  e.MATCHES = ns(() => new MatchRoom(memFull() as any, e));
  return e;
}
const req = async (e: any, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } } : { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
};
const asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };



routeTest("routes: the public review-3x3 refuses Sol before payment; the team's runs it", async () => {
  const body = { task: WORK.task, pieces: [{ text: "function add(a, b) {" }, { text: "  return a + b;" }, { text: "}" }], panel: [OPUS, SOL, NEON] };
  const pub = await req(service({ MULTI_PART_ENABLED: "true" }), "/review-3x3", body);
  assert.equal(pub.status, 400, JSON.stringify(pub.body).slice(0, 300));
  assert.match(pub.body.error, /Not eligible for multi-part reviews: .*Nothing was charged\.$/);
  const team = await req(service({ MULTI_PART_ENABLED: "true" }), "/team/review-3x3", body, asTeam);
  assert.equal(team.status, 200, JSON.stringify(team.body).slice(0, 300));
  assert.deepEqual(team.body.receipt.payload.reviewers.models, [OPUS, SOL, NEON]);
});
