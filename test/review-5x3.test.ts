// review-5x3 and review-5x3-max (his 13:27 and 13:33 Dec 3 in 5.0's chat: "review5x3 max, review5x3"; "save for 3 piece";
// prices his 14:08, "$2.50 and $5"): three pieces read by review-5's five, majority; team-only until the probe; max runs
// each model at its highest offered effort (Carbon medium). review-3x2 and review-3x3 are unchanged (their own tests).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { EFFORT_SETTINGS, DEFAULT_REVIEW_5_MODELS } from "../src/review.ts";
import { multi5Commitment, multi5MaxEffort, multiReviewerHow, multiMaxTokens } from "../src/multipart.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`review-5x3 route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const FIVE = DEFAULT_REVIEW_5_MODELS.split(",");
const FABLE = "claude-fable-5-2", CARBON = "google/gemini-4-carbon", GROK = "x-ai/grok-4.7";
const PIECE = (n: number) => ({ name: `part${n}.js`, text: `function f${n}(a, b) { return a + b; } // piece ${n}` });
const WORK = { task: "Write three JavaScript helpers that each add two integers and return the sum.", pieces: [PIECE(1), PIECE(2), PIECE(3)] };

test("max: each model at its highest offered effort and that level's room; Carbon and Fable at medium, each with its own room", async () => {
  assert.equal(multi5MaxEffort(FABLE), "medium");
  assert.equal(multi5MaxEffort(GROK), "high");
  assert.equal(multi5MaxEffort(CARBON), "medium");
  const c = await multi5Commitment("review-5x3-max", {});
  assert.deepEqual(c.models, FIVE);
  assert.equal(c.decision_rule, "majority");
  assert.deepEqual(c.efforts?.[CARBON], { level: "medium", max_tokens: 32_768 }, "Carbon's own room: the most one request allows");
  assert.deepEqual(c.efforts?.[FABLE], { level: "medium", max_tokens: 40_000 }, "Fable at medium with its own room: at high, 40,000 ran out in 405 s on Dec 18");
  assert.deepEqual(c.efforts?.[GROK], { level: "high", max_tokens: EFFORT_SETTINGS.high.maxTokens }, "the others keep their level's room");
  const plain = await multi5Commitment("review-5x3", {});
  assert.equal(plain.efforts, undefined, "review-5x3 records no effort: each model as on the multi-part tiers");
});

test("max reaches each call: Claude's output_config and OpenRouter's reasoning, room and level; plain 5x3 as review-3x3", () => {
  const input: any = { task: WORK.task, pieces: WORK.pieces };
  const hi = multiReviewerHow(GROK, input, "tok", {}, "review-5x3-max");
  assert.equal(hi.openRouterEffort, "high");
  assert.equal(hi.openRouterMaxTokens, EFFORT_SETTINGS.high.maxTokens);
  const fb = multiReviewerHow(FABLE, input, "tok", {}, "review-5x3-max");
  assert.equal(fb.anthropicEffort, "medium", "Fable's level on max reaches its call");
  assert.equal(fb.anthropicMaxTokens, 40_000, "Fable's own room reaches its call");
  const cb = multiReviewerHow(CARBON, input, "tok", {}, "review-5x3-max");
  assert.equal(cb.openRouterEffort, "medium");
  const plain = multiReviewerHow(GROK, input, "tok", {}, "review-5x3");
  assert.equal(plain.openRouterEffort, undefined);
  assert.equal(plain.openRouterMaxTokens, multiMaxTokens(GROK));
  const keyed = (h: any) => ({ a: h.anthropicMaxTokens, o: h.openRouterMaxTokens, ae: h.anthropicEffort, oe: h.openRouterEffort, sys: h.system, user: h.user });
  for (const m of [GROK, FABLE, CARBON]) assert.deepEqual(keyed(multiReviewerHow(m, input, "tok", {}, "review-3x3")), keyed(multiReviewerHow(m, input, "tok", {})), `${m}: review-3x3 unchanged`);
});

// ---------- routes ----------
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
function service(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys,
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
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } } : { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, { waitUntil() {}, passThroughOnException() {} });
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
};
const asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };
const spent = async (e: any) => (await req(e, "/team/allowance", undefined, asTeam)).body.team.member_spent_today;

routeTest("team review-5x3: review-5's five read all three pieces, majority, $2.50 from the allowance", async () => {
  const e = service({ MULTI_PART_ENABLED: "true" });
  const r = await req(e, "/team/review-5x3", WORK, asTeam);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
  assert.deepEqual(r.body.receipt.payload.reviewers.models, FIVE);
  assert.equal(r.body.receipt.payload.votes.length, 5);
  assert.equal(r.body.receipt.payload.pieces.length, 3);
  assert.ok(Array.isArray(r.body.calls) && r.body.calls.length >= 5, "the team gets each call's time and tokens, as on the single tiers");
  assert.ok(r.body.calls.every((x: any) => FIVE.includes(x.model) && typeof x.ms === "number" && typeof x.outcome === "string"));
  assert.equal(r.body.operator, undefined, "operator.calls stays the operator's");
  assert.equal(JSON.stringify(r.body.receipt).includes("try_number"), false, "never in the signed receipt");
  assert.equal(await spent(e), "$2.50");
});

routeTest("team review-5x3-max: the receipt records each reviewer's level and room; $5.00 from the allowance", async () => {
  const e = service({ MULTI_PART_ENABLED: "true" });
  const r = await req(e, "/team/review-5x3-max", WORK, asTeam);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
  assert.deepEqual(r.body.receipt.payload.reviewers.efforts[CARBON], { level: "medium", max_tokens: 32_768 }, "Carbon's own room on max");
  assert.deepEqual(r.body.receipt.payload.reviewers.efforts[GROK], { level: "high", max_tokens: EFFORT_SETTINGS.high.maxTokens });
  assert.equal(await spent(e), "$5.00");
});

routeTest("refused before anything is charged: the public routes, two pieces, a named panel; the price settings move the charge", async () => {
  const e = service({ MULTI_PART_ENABLED: "true", PAYMENTS_ENABLED: "true" });
  for (const p of ["/review-5x3", "/review-5x3-max"]) {
    const r = await req(e, p, WORK);
    assert.equal(r.status, 503, `${p}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.match(r.body.error, /isn't open yet.*Nothing was charged/);
  }
  const two = await req(e, "/team/review-5x3", { ...WORK, pieces: WORK.pieces.slice(0, 2) }, asTeam);
  assert.equal(two.status, 400, JSON.stringify(two.body).slice(0, 200));
  assert.match(two.body.error, /review-5x3/);
  const named = await req(e, "/team/review-5x3", { ...WORK, panel: [FABLE, CARBON, GROK] }, asTeam);
  assert.equal(named.status, 400);
  assert.match(named.body.error, /always seats review-5's five/);
  assert.equal(await spent(e), "$0.00", "nothing charged");
  const set = service({ MULTI_PART_ENABLED: "true", PRICE_REVIEW_5X3: "$2.00", PRICE_REVIEW_5X3_MAX: "$4.00" });
  assert.equal((await req(set, "/team/review-5x3-max", WORK, asTeam)).status, 200);
  assert.equal(await spent(set), "$4.00");
});

routeTest("GET /reviewers lists both, not open, with review-5's five, and max's levels", async () => {
  const r = await req(service(), "/reviewers");
  assert.equal(r.body.tiers["review-5x3"].open, false);
  assert.equal(r.body.tiers["review-5x3"].price, "$2.50");
  assert.deepEqual(r.body.tiers["review-5x3"].models, FIVE);
  assert.equal(r.body.tiers["review-5x3-max"].price, "$5.00");
  assert.equal(r.body.tiers["review-5x3-max"].efforts[CARBON], "medium");
});

routeTest("four of five on review-5x3: one reviewer cut off twice, the review still signs five entries, the missing one with issues_dropped 0", async () => {
  const e = service({ MULTI_PART_ENABLED: "true" });
  const seq = [0.9, 0.5, 0.9, 0.5, 0.1, 0.5, 0.9, 0.5, 0.9, 0.5, 0.1, 0.5];
  const real = Math.random;
  Math.random = () => (seq.length ? seq.shift()! : 0.9);
  let r;
  try {
    r = await req(e, "/team/review-5x3", WORK, { ...asTeam, "x-test-fake-mix": "cut:0.5" });
  } finally {
    Math.random = real;
  }
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
  const v = r.body.receipt.payload.votes;
  assert.equal(v.length, 5);
  assert.deepEqual(v.map((x: any) => x.answered ?? true), [true, true, false, true, true]);
  assert.equal(v[2].issues_dropped, 0);
  assert.equal(r.body.receipt.payload.result.verdict, "pass");
});

// Each fake call draws a pick, then a delay; the five first calls draw in reviewer order. A pick under 0.5 is cut off.
async function withPicks<T>(seq: number[], after: number, run: () => Promise<T>): Promise<T> {
  const real = Math.random;
  Math.random = () => (seq.length ? seq.shift()! : after);
  try {
    return await run();
  } finally {
    Math.random = real;
  }
}

routeTest("four of five on review-5x3-max too: one reviewer cut off twice, five entries signed, $5.00", async () => {
  const e = service({ MULTI_PART_ENABLED: "true" });
  const r = await withPicks([0.9, 0.5, 0.9, 0.5, 0.9, 0.5, 0.9, 0.5, 0.1, 0.5, 0.1, 0.5], 0.9, () =>
    req(e, "/team/review-5x3-max", WORK, { ...asTeam, "x-test-fake-mix": "cut:0.5" }),
  );
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
  const v = r.body.receipt.payload.votes;
  assert.equal(v.length, 5);
  assert.deepEqual(v.map((x: any) => x.answered ?? true), [true, true, true, true, false]);
  assert.equal(v[4].verdict, "cannot_assess");
  assert.equal(v[4].issues_dropped, 0);
  assert.match(v[4].issues[0], /^Didn't give a usable answer: /);
  assert.equal(r.body.receipt.payload.result.verdict, "pass");
  assert.equal(await spent(e), "$5.00");
});

routeTest("two missing on review-5x3: the whole review fails (502) and nothing is charged", async () => {
  const e = service({ MULTI_PART_ENABLED: "true" });
  // Reviewers 2 and 4 are cut off on every try; the others answer.
  const r = await withPicks([0.9, 0.5, 0.1, 0.5, 0.9, 0.5, 0.1, 0.5, 0.9, 0.5], 0.1, () =>
    req(e, "/team/review-5x3", WORK, { ...asTeam, "x-test-fake-mix": "cut:0.5" }),
  );
  assert.equal(r.status, 502, JSON.stringify(r.body).slice(0, 400));
  assert.match(r.body.error, /Nothing was charged/);
  assert.equal(r.body.receipt, undefined);
  assert.equal(await spent(e), "$0.00");
});
