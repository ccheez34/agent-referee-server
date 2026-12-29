// review-5 (his decision of Nov 27, 2026, in 5.0's chat): five reviewers from five AI companies, a verdict by 3 of 5 votes
// (else split), $0.35 until the price look, no free allowance. Default panel by his choice: Claude Fable, GPT-6 Astra (his
// 07:05 Nov 28, in Luna's place), Gemini 4 Carbon, DeepSeek V4 Pro, Mistral Large 4. Team-only until it has a better price:
// /review-5 refuses until REVIEW_5_OPEN is "true", while /team/review-5 runs. "rotate" draws five companies from model_pool,
// these five and the opt-in models (his 22:36 Nov 27). Route tests need the installed dependencies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { randomToken } from "../src/logic.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`new-models route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const ctx = { waitUntil() {}, passThroughOnException() {} };

const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
import { DEFAULT_REVIEW_5_MODELS, REVIEW_SIZE, decideReview, reviewCommitment, reviewModels, validateReview } from "../src/review.ts";
import { newModelsProblems } from "../src/settings.ts";
import { companyOf } from "../src/judge.ts";
import { hasPriceRows } from "../src/prices.ts";

const FABLE = "claude-fable-5-2", ASTRA = "openai/gpt-6-astra", LUNA = "openai/gpt-6-luna", CARBON = "google/gemini-4-carbon", DEEPSEEK = "deepseek/deepseek-v4-pro-0813", MISTRAL = "mistralai/mistral-large-4-0";
const OPUS = "claude-opus-5-5", ARGON = "google/gemini-4-argon", KIMI = "moonshotai/kimi-k3", QWEN = "qwen/qwen3.8-max-0902";
const KIMI_PRO = "moonshotai/kimi-k3.1-pro";
const GROK = "x-ai/grok-4.7";
const FIVE = [FABLE, ASTRA, CARBON, GROK, KIMI_PRO]; // Kimi K3.1 Pro for Mistral: his 17:15 Dec 1; Grok for DeepSeek: his 07:30 Dec 2
const SHIPPED = { JUDGE_MODEL: "google/gemini-3.7-flash", JUDGE_MODEL_POOL: [LUNA, ARGON, "google/gemini-3.7-flash"].join(","), JUDGE_EXCLUDE: MISTRAL, PANEL_2_MODELS: [LUNA, ARGON].join(","), PANEL_3_MODELS: [LUNA, "google/gemini-3.7-flash"].join(","), REVIEW_3_MODELS: [OPUS, "openai/gpt-6-sol", "google/gemini-4-neon"].join(",") };

test("review-5: his five by default, five companies, each priced; a verdict needs 3 of 5", async () => {
  assert.deepEqual(reviewModels("review-5", {}), FIVE);
  assert.equal(DEFAULT_REVIEW_5_MODELS, FIVE.join(","));
  assert.equal(new Set(FIVE.map(companyOf)).size, 5);
  // Fable is in no list but this one, so its price is in the table for the price look; the opt-in models get theirs there.
  assert.ok(hasPriceRows(FABLE));
  assert.equal(REVIEW_SIZE["review-5"], 5);
  const c = await reviewCommitment("review-5", {});
  assert.deepEqual(c.models, FIVE);
  assert.equal(c.decision_rule, "majority");
  // 3 of 5 wins; 2-2-1 is split; cannot_assess counts as a vote
  assert.equal(decideReview("majority", ["pass", "pass", "pass", "fail", "fail"]).verdict, "pass");
  assert.equal(decideReview("majority", ["pass", "pass", "needs_changes", "needs_changes", "fail"]).verdict, "split");
  assert.equal(decideReview("majority", ["cannot_assess", "cannot_assess", "cannot_assess", "pass", "pass"]).verdict, "cannot_assess");
  assert.equal(decideReview("majority", ["fail", "fail", "fail", "fail", "pass"]).verdict, "fail");
  // the shipped settings are fine with Carbon in review-5's five (his decision), and a bad five stops the service
  assert.equal(newModelsProblems(SHIPPED).join(" | "), "");
  assert.match(newModelsProblems({ ...SHIPPED, REVIEW_5_MODELS: [FABLE, OPUS, LUNA, CARBON, MISTRAL].join(",") }).join(" | "), /review-5 takes five models from five different companies/);
  // six models: refused as written, not cut to the first five (review-3 of Nov 28, part A)
  assert.match(newModelsProblems({ ...SHIPPED, REVIEW_5_MODELS: [...FIVE, KIMI].join(",") }).join(" | "), /review-5 takes five models from five different companies/);
  assert.match(newModelsProblems({ ...SHIPPED, REVIEW_5_MODELS: FIVE.slice(0, 4).join(",") }).join(" | "), /review-5 takes five/);
  // a blank or comma-only setting is refused too: at run time it would give an empty panel (reviewModels doesn't fall back
  // on it), so stopping at start is the safe reading (round 2, Nov 28: Opus and Carbon would have it fall back; 5.0 disagreed)
  for (const v of [" ", ",,"]) assert.match(newModelsProblems({ ...SHIPPED, REVIEW_5_MODELS: v }).join(" | "), /review-5 takes five/, JSON.stringify(v));
  assert.equal(newModelsProblems({ ...SHIPPED, REVIEW_5_MODELS: "" }).join(" | "), "");
  // naming review-5's own five (Astra and Carbon are new models) is taken like the default, even for the public with the
  // new-model switch off; another new model named on review-5 is still checked
  assert.deepEqual((await reviewCommitment("review-5", {}, FIVE)).models, FIVE);
  await assert.rejects(reviewCommitment("review-5", {}, [FABLE, ASTRA, "google/gemini-4-neon", DEEPSEEK, MISTRAL]), /gemini-4-neon is a new model that isn't open yet/);
});

test("review-5's panel: five named models from five companies, the default, or rotate across five companies; four or six refused", async () => {
  assert.equal(validateReview({ task: "A task long enough", output: "ok", panel: [OPUS, LUNA, ARGON, KIMI, QWEN] }, "review-5").ok, true);
  for (const panel of [[OPUS, LUNA, ARGON, KIMI], [OPUS, LUNA, ARGON, KIMI, QWEN, MISTRAL]]) {
    const v = validateReview({ task: "A task long enough", output: "ok", panel }, "review-5");
    assert.equal(v.ok, false, String(panel.length));
    assert.match((v as any).error, /an array of 5 model ids/);
  }
  // rotate (his 22:36): five different companies, drawn from model_pool, his five and the opt-in models
  const seen = new Set<string>();
  let i = 0;
  const rand = () => ((i = (i * 7919 + 104729) % 1000003) / 1000003);
  for (let k = 0; k < 40; k++) {
    const r = await reviewCommitment("review-5", {}, "rotate", rand);
    assert.equal(new Set(r.models.map(companyOf)).size, 5, r.models.join(","));
    for (const m of r.models) seen.add(m);
    assert.equal(r.panel_selection?.mode, "rotate");
    assert.ok(r.panel_selection?.pool?.includes(FABLE) && r.panel_selection?.pool?.includes(KIMI));
  }
  assert.ok(seen.has(FABLE) || seen.has(OPUS), "Anthropic comes up");
  assert.ok(seen.size > 5, `the draws vary: ${[...seen].join(",")}`);
  // a request may name Fable on review-5 (it's in review-5's five). On review-3 it was the one model priced above Opus
  // (his 17:16 Nov 28), held from public review-3 since his 09:15 Nov 29 until its fix is measured; never on the single review
  assert.deepEqual((await reviewCommitment("review-5", {}, [FABLE, LUNA, ARGON, KIMI, QWEN])).models, [FABLE, LUNA, ARGON, KIMI, QWEN]);
  await assert.rejects(reviewCommitment("review-3", {}, [FABLE, LUNA, ARGON]), /claude-fable-5-2 isn't offered on review-3 for now/);
  await assert.rejects(reviewCommitment("review", {}, [FABLE]), /Not in the approved model pool: claude-fable-5-2/);
  // ... except from the team allowance (his 22:41), on review-3 and review; never drawn there
  assert.deepEqual((await reviewCommitment("review-3", {}, [FABLE, LUNA, CARBON], undefined, 0, Date.now(), { team: true })).models, [FABLE, LUNA, CARBON]);
  assert.deepEqual((await reviewCommitment("review", {}, [FABLE], undefined, 0, Date.now(), { team: true })).models, [FABLE]);
  await assert.rejects(reviewCommitment("review", {}, [FABLE]), /Not in the approved model pool/);
  // review-3's rotate is unchanged: model_pool only
  for (let k = 0; k < 20; k++) for (const m of (await reviewCommitment("review-3", {}, "rotate", rand)).models) assert.ok(!m.includes("kimi") && m !== FABLE, m);
  await assert.rejects(reviewCommitment("review-5", {}, [OPUS, "claude-sonnet-5-5", LUNA, ARGON, KIMI]), /compan/i);
  const named = await reviewCommitment("review-5", {}, [OPUS, LUNA, ARGON, KIMI, QWEN]);
  assert.deepEqual(named.models, [OPUS, LUNA, ARGON, KIMI, QWEN]);
});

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
    ...keys, ...SHIPPED,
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
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };
const WORK = { task: "Add 2 and 2 and give only the number.", output: "4" };

routeTest("review-5 on the routes: the team's route runs his five and signs five votes; the public route refuses until REVIEW_5_OPEN; no free route", async () => {
  const e = service();
  const t = await req(e, "/team/review-5", WORK, asTeam);
  assert.equal(t.status, 200, JSON.stringify(t.body).slice(0, 400));
  assert.equal(t.body.receipt.payload.tier, "review-5");
  assert.deepEqual(t.body.receipt.payload.reviewers.models, FIVE);
  assert.equal(t.body.receipt.payload.votes.length, 5);
  assert.equal(t.body.receipt.payload.reviewers.decision_rule, "majority");
  assert.equal(t.body.receipt.payload.funding, "team");
  // the team's caller gets each reviewer call's tokens and time (for the trials), outside the signed receipt
  assert.equal(t.body.calls.length, 5);
  for (const call of t.body.calls) assert.ok(FIVE.includes(call.model) && call.outcome === "answered" && call.input_tokens > 0 && call.output_tokens > 0, JSON.stringify(call));
  assert.equal(JSON.stringify(t.body.receipt).includes("input_tokens"), false);
  // the team's allowance is charged review-5's price
  const allowance = await req(e, "/team/allowance", undefined, asTeam);
  assert.equal(allowance.body.prices["review-5"], "$1.00");
  // public route, closed: refused before anything else
  const pub = await req(e, "/review-5", WORK);
  assert.equal(pub.status, 503);
  assert.match(pub.body.error, /review-5 isn't open yet: the service is testing it first\. Nothing was charged\./);
  // opened: the public route runs (payments are off in this test service)
  const open = await req(service({ REVIEW_5_OPEN: "true" }), "/review-5", WORK);
  assert.equal(open.status, 200, JSON.stringify(open.body).slice(0, 400));
  assert.equal(open.body.receipt.payload.votes.length, 5);
  assert.equal(open.body.calls, undefined, "a public caller gets no call details");
  // no free allowance: there's no free route for it
  assert.equal((await req(e, "/free/review-5", WORK)).status, 404);
  // /reviewers lists it with its price, its five and its note
  const r = await req(e, "/reviewers");
  assert.equal(r.body.tiers["review-5"].price, "$1.00");
  assert.deepEqual(r.body.tiers["review-5"].models, FIVE);
  assert.match(r.body.tiers["review-5"].note, /3 of 5/);
  assert.equal(r.body.tiers["review-5"].open, false);
  assert.match(r.body.tiers["review-5"].note, /^Not open yet/);
  assert.doesNotMatch(r.body.how, /review-5/);
  assert.match(r.body.how_votes_combine, /review-5: a verdict with 3 or more of the 5 votes wins/);
  assert.match(r.body.split, /review-3, review-3-pro and review-5 only/);
  const ro = await req(service({ REVIEW_5_OPEN: "true" }), "/reviewers");
  assert.equal(ro.body.tiers["review-5"].open, true);
  assert.match(ro.body.tiers["review-5"].note, /^Five reviewers/);
  assert.match(ro.body.how, /or \/review-5 \(x402/);
});

routeTest("review-5 closed with payments on: refused before the paywall (no 402, no payment asked); once open, the paywall answers", async () => {
  const closed = await req(service({ PAYMENTS_ENABLED: "true" }), "/review-5", WORK);
  assert.equal(closed.status, 503, JSON.stringify(closed.body).slice(0, 300));
  assert.match(closed.body.error, /review-5 isn't open yet/);
  const opened = await req(service({ PAYMENTS_ENABLED: "true", REVIEW_5_OPEN: "true" }), "/review-5", WORK);
  assert.equal(opened.status, 402, `the paywall is live in this service: ${JSON.stringify(opened.body).slice(0, 300)}`);
});

routeTest("a team call whose reviewers fail gets the calls with the 502 (the trials count timeouts and cut-offs); nothing charged", async () => {
  const e = service();
  const t = await req(e, "/team/review-3", WORK, { ...asTeam, "x-test-fake-mix": "cut:1" });
  assert.equal(t.status, 502, JSON.stringify(t.body).slice(0, 300));
  assert.ok(Array.isArray(t.body.calls) && t.body.calls.length >= 3 && t.body.calls.every((c: any) => c.outcome === "cut_off"), JSON.stringify(t.body.calls).slice(0, 300));
  const pub = await req(service({ REVIEW_5_OPEN: "true" }), "/review-3", WORK, { "x-test-fake-mix": "cut:1" });
  assert.equal(pub.status, 502);
  assert.equal(pub.body.calls, undefined);
});

routeTest("four of five on the route: one reviewer gives no usable answer, the review still signs five entries and decides by 3 of 5", async () => {
  const e = service();
  // Each fake call draws a pick, then a delay; the five first calls draw in reviewer order. Reviewer 4 is cut off on
  // both of its tries; the others answer.
  const seq = [0.9, 0.5, 0.9, 0.5, 0.9, 0.5, 0.1, 0.5, 0.9, 0.5, 0.1, 0.5];
  const real = Math.random;
  Math.random = () => (seq.length ? seq.shift()! : 0.9);
  let t;
  try {
    t = await req(e, "/team/review-5", WORK, { ...asTeam, "x-test-fake-mix": "cut:0.5" });
  } finally {
    Math.random = real;
  }
  assert.equal(t.status, 200, JSON.stringify(t.body).slice(0, 400));
  const p = t.body.receipt.payload;
  assert.equal(p.votes.length, 5);
  assert.deepEqual(p.votes.map((v: any) => v.answered ?? true), [true, true, true, false, true]);
  assert.equal(p.votes[3].verdict, "cannot_assess");
  assert.match(p.votes[3].issues[0], /^Didn't give a usable answer: this reviewer gave no verdict on the work\.$/);
  assert.deepEqual(p.result.tally, { pass: 4, needs_changes: 0, fail: 0, cannot_assess: 1 });
  assert.equal(p.result.verdict, "pass");
  // review-3 keeps failing whole when a reviewer fails
  Math.random = () => 0.1;
  try {
    assert.equal((await req(service(), "/team/review-3", WORK, { ...asTeam, "x-test-fake-mix": "cut:0.5" })).status, 502);
  } finally {
    Math.random = real;
  }
});

routeTest("two missing on review-5: the whole review fails (502), nothing is signed and nothing is charged", async () => {
  const e = service();
  // Reviewers 2 and 4 are cut off on every try; the others answer.
  const seq = [0.9, 0.5, 0.1, 0.5, 0.9, 0.5, 0.1, 0.5, 0.9, 0.5];
  const real = Math.random;
  Math.random = () => (seq.length ? seq.shift()! : 0.1);
  let t;
  try {
    t = await req(e, "/team/review-5", WORK, { ...asTeam, "x-test-fake-mix": "cut:0.5" });
  } finally {
    Math.random = real;
  }
  assert.equal(t.status, 502, JSON.stringify(t.body).slice(0, 400));
  assert.match(t.body.error, /Nothing was charged/);
  assert.equal(t.body.receipt, undefined);
  assert.equal((await req(e, "/team/allowance", undefined, asTeam)).body.team.member_spent_today, "$0.00");
});
