// The team's effort test (his yes to EFFORT-PLAN-v1, 97b4105022f6, Dec 2 09:06): POST /team/review may carry "effort"
// ("low", "medium" or "high"); its reviewer gets that effort with that level's answer room and call limit, and the receipt
// records both. Everywhere else "effort" is refused, so nobody thinks they got a higher effort than the one that ran.
// Since his 11:24 of Dec 3 the single review takes it from every caller, each level at its own price: effort-option.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { EFFORT_SETTINGS, EFFORT_NOT_OFFERED, REVIEWER_MAX_TOKENS, runOneReviewer, validateReview } from "../src/review.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`effort route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const OPUS = "claude-opus-5-5", SONNET = "claude-sonnet-5-5", FABLE = "claude-fable-5-2", SOL = "openai/gpt-6-sol", NEON = "google/gemini-4-neon";
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };
const ANSWER = JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine. It adds." });

/** Runs one reviewer against a stubbed provider and returns what was sent and each call's time limit. */
async function sent(model: string, input: any, opts: any = {}) {
  const orig = globalThis.fetch;
  const origTimeout = AbortSignal.timeout;
  const bodies: any[] = [];
  const limits: number[] = [];
  (AbortSignal as any).timeout = (ms: number) => (limits.push(ms), origTimeout.call(AbortSignal, ms));
  globalThis.fetch = (async (u: any, i: any) => {
    bodies.push(JSON.parse(i.body));
    return String(u).includes("openrouter")
      ? new Response(JSON.stringify({ model, choices: [{ message: { content: ANSWER }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 20 } }))
      : new Response(JSON.stringify({ model, content: [{ type: "text", text: ANSWER }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 20 } }));
  }) as any;
  try {
    await runOneReviewer({ ANTHROPIC_API_KEY: "a", OPENROUTER_API_KEY: "o" }, model, 1, input, undefined, { sleep: async () => {}, ...opts });
  } finally {
    globalThis.fetch = orig;
    (AbortSignal as any).timeout = origTimeout;
  }
  return { body: bodies[0], limit: limits[0] };
}

test("the levels: room 10,000 / 16,000 / 24,000 tokens and call limits 100 / 150 / 200 s", () => {
  assert.deepEqual(EFFORT_SETTINGS, {
    low: { maxTokens: 10_000, callTimeoutMs: 100_000 },
    medium: { maxTokens: 16_000, callTimeoutMs: 150_000 },
    high: { maxTokens: 24_000, callTimeoutMs: 200_000 },
  });
});

test("an OpenRouter reviewer gets the level as reasoning.effort, with its room and call limit; without one, low and 10,000 as before", async () => {
  for (const level of ["low", "medium", "high"] as const) {
    const s = await sent(SOL, { ...WORK, effort: level });
    assert.deepEqual(s.body.reasoning, { effort: level, exclude: true }, level);
    assert.equal(s.body.max_tokens, EFFORT_SETTINGS[level].maxTokens, level);
    assert.equal(s.limit, EFFORT_SETTINGS[level].callTimeoutMs, level);
  }
  const plain = await sent(SOL, WORK);
  assert.deepEqual(plain.body.reasoning, { effort: "low", exclude: true });
  assert.equal(plain.body.max_tokens, 10_000);
  assert.equal(plain.limit, 100_000);
});

test("a Claude reviewer gets the level as output_config.effort, over its usual settings (Fable's too); without one, unchanged", async () => {
  const hi = await sent(OPUS, { ...WORK, effort: "high" });
  assert.deepEqual(hi.body.output_config, { effort: "high" });
  assert.equal(hi.body.max_tokens, 24_000);
  assert.equal(hi.limit, 200_000);
  // Review bb696773b8f9 (Opus, point 2): the Claude models' call limits at medium and high too.
  const opusMed = await sent(OPUS, { ...WORK, effort: "medium" });
  assert.deepEqual([opusMed.body.output_config, opusMed.body.max_tokens, opusMed.limit], [{ effort: "medium" }, 16_000, 150_000], "the level's call limit is the longer one");
  const sonnetHi = await sent(SONNET, { ...WORK, effort: "high" });
  assert.deepEqual([sonnetHi.body.output_config, sonnetHi.body.max_tokens, sonnetHi.limit], [{ effort: "high" }, 24_000, 200_000]);
  const plain = await sent(OPUS, WORK);
  assert.equal(plain.body.output_config, undefined, "Opus keeps its own default when no effort is asked");
  assert.deepEqual([plain.body.max_tokens, plain.limit], [16_000, 130_000], "with its own room and call limit (CLAUDE_REVIEWER_SETTINGS)");
  const sonnet = await sent(SONNET, WORK);
  assert.deepEqual([sonnet.body.output_config, sonnet.body.max_tokens, sonnet.limit], [undefined, REVIEWER_MAX_TOKENS, 100_000]);
  const fableLow = await sent(FABLE, { ...WORK, effort: "low" });
  assert.deepEqual(fableLow.body.output_config, { effort: "low" });
  assert.equal(fableLow.body.max_tokens, 10_000);
  assert.equal(fableLow.limit, 235_000, "Fable keeps its long call (the budget less 5 s)");
  const fable = await sent(FABLE, WORK);
  assert.deepEqual(fable.body.output_config, { effort: "medium" }, "Fable's usual setting when no effort is asked");
});

test("the multi-part tiers' own settings win: an effort on the input never reaches a call made with them", async () => {
  const how = { system: "s", user: "u", anthropicMaxTokens: 12_000, openRouterMaxTokens: 12_000, maxTries: 2, minTryMs: 60_000, callMarginMs: 0, parse: () => ({ verdict: "pass", confidence: "high", issues: [], reasoning: "r" }) };
  const s = await sent(SOL, { ...WORK, effort: "high" }, { how });
  assert.deepEqual(s.body.reasoning, { effort: "low", exclude: true });
  assert.equal(s.body.max_tokens, 12_000);
});

test("validateReview: effort only where allowed, and only the three levels", () => {
  const no = validateReview({ ...WORK, effort: "high" }, "review");
  assert.ok(!no.ok && no.error === EFFORT_NOT_OFFERED);
  const bad = validateReview({ ...WORK, effort: "max" }, "review", { effort: true });
  assert.ok(!bad.ok && /effort must be "low", "medium" or "high"/.test(bad.error));
  const ok = validateReview({ ...WORK, effort: "medium" }, "review", { effort: true });
  assert.ok(ok.ok && ok.value.effort === "medium");
  const none = validateReview(WORK, "review", { effort: true });
  assert.ok(none.ok && none.value.effort === undefined);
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
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };

routeTest("POST /team/review with effort: the receipt records the level and the room; without it, no effort in the receipt", async () => {
  for (const level of ["low", "medium", "high"] as const) {
    const r = await req(service(), "/team/review", { ...WORK, panel: [SOL], effort: level }, asTeam);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.deepEqual(r.body.receipt.payload.reviewers.effort, { level, max_tokens: EFFORT_SETTINGS[level].maxTokens });
    assert.ok(Array.isArray(r.body.calls) && r.body.calls.length >= 1, "the team gets each call's time and tokens");
  }
  const plain = await req(service(), "/team/review", { ...WORK, panel: [NEON] }, asTeam);
  assert.equal(plain.status, 200, JSON.stringify(plain.body).slice(0, 300));
  assert.equal("effort" in plain.body.receipt.payload.reviewers, false);
});

routeTest("effort is refused before anything runs on the public panel, free and other team routes, and for an unknown level", async () => {
  const pub = await req(service({ PAYMENTS_ENABLED: "true" }), "/review-3", { ...WORK, effort: "high" });
  assert.equal(pub.status, 400, JSON.stringify(pub.body).slice(0, 300));
  assert.equal(pub.body.error, `${EFFORT_NOT_OFFERED} Nothing was charged.`);
  const free = await req(service(), "/free/review", { ...WORK, effort: "high" });
  assert.equal(free.status, 400, JSON.stringify(free.body).slice(0, 300));
  assert.equal(free.body.error.startsWith(EFFORT_NOT_OFFERED), true, free.body.error);
  assert.doesNotMatch(free.body.error, /team/, "the refusal doesn't name the team's route");
  const three = await req(service(), "/team/review-3", { ...WORK, effort: "high" }, asTeam);
  assert.equal(three.status, 400, JSON.stringify(three.body).slice(0, 300));
  const max = await req(service(), "/team/review", { ...WORK, effort: "max" }, asTeam);
  assert.equal(max.status, 400);
  assert.match(max.body.error, /effort must be "low", "medium" or "high"/);
  const multi = await req(service({ MULTI_PART_ENABLED: "true" }), "/team/review-3x2", { task: WORK.task, pieces: [{ text: "a" }, { text: "b" }], effort: "high" }, asTeam);
  assert.equal(multi.status, 400, "the multi-part tiers refuse unknown fields");
});

// Review bb696773b8f9 (Opus points 1 and 3, Sol points 1 to 3): every route that takes a review refuses "effort" with
// the same neutral message, no provider call and no charge; GET /reviewers itself carries the label.
routeTest("every review route but POST /review and POST /team/review refuses effort: the same message, no provider call, nothing charged", async () => {
  // FAKE_AI off, so any model call would go through fetch, which this test records (and answers with an error).
  const e = service({ PAYMENTS_ENABLED: "true", REVIEW_5_OPEN: "true", REVIEW_3_PRO_OPEN: "true", FAKE_AI: "false" });
  const before = (await req(e, "/team/allowance", undefined, asTeam)).body;
  assert.ok(before?.team, JSON.stringify(before).slice(0, 300));
  const orig = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = (async (u: any) => (fetched.push(String(u instanceof Request ? u.url : u)), new Response("{}", { status: 599 }))) as any;
  try {
    const routes: [string, Record<string, string>][] = [
      ...["/review-3", "/review-3-pro", "/review-5", "/free/review", "/free/review-3"].map((p) => [p, {}] as [string, Record<string, string>]),
      ...["/team/review-3", "/team/review-3-pro", "/team/review-5"].map((p) => [p, asTeam] as [string, Record<string, string>]),
    ];
    for (const [path, headers] of routes) {
      const r = await req(e, path, { ...WORK, effort: "high" }, headers);
      assert.equal(r.status, 400, `${path}: ${JSON.stringify(r.body).slice(0, 300)}`);
      assert.ok(String(r.body?.error).startsWith(EFFORT_NOT_OFFERED), `${path}: ${r.body?.error}`);
      assert.doesNotMatch(r.body.error, /team/, `${path}: the refusal doesn't name the team's route`);
    }
    const bad = await req(e, "/team/review", { ...WORK, effort: "max" }, asTeam);
    assert.equal(bad.status, 400);
  } finally {
    globalThis.fetch = orig;
  }
  assert.deepEqual(fetched, [], "nothing was fetched: no provider call, no payment check");
  const after = (await req(e, "/team/allowance", undefined, asTeam)).body;
  assert.deepEqual(after.team, before.team, "the team allowance wasn't charged");
});

routeTest("GET /reviewers carries the label itself: the board link, the rows' day, and each model's row and effort here", async () => {
  const r = await req(service(), "/reviewers");
  assert.equal(r.status, 200);
  const lb = r.body.leaderboard;
  assert.equal(lb.url, "https://artificialanalysis.ai/leaderboards/models");
  assert.match(lb.rows_read, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(lb.models["x-ai/grok-4.7"], { board_row: "Grok 4.7 Xhigh", effort_here: "low" });
  assert.deepEqual(lb.models["claude-opus-5-5"], { board_row: "Claude Opus 5.5 Max, Default Fallback", effort_here: "medium (the model's default; none sent)" });
  assert.deepEqual(lb.models["openai/gpt-6-sol"], { board_row: null, effort_here: "low" });
});
