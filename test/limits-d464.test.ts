// Output limits and the team 5x3 timing (Dec 8, 2026): every seated model has a recorded output limit on every path;
// review-5x3-max's room never above it;
// team calls on the 5x3 tiers get a 600 s budget, calls that may use all of it, and a slot lease to match.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate, GATE_MAX_WAIT_MS } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { EFFORT_SETTINGS, DEFAULT_REVIEW_5_MODELS, runOneReviewer } from "../src/review.ts";
import { OPENROUTER_MAX_PRICE } from "../src/judge.ts";
import {
  MODEL_OUTPUT_LIMITS, MULTI_PART_TEAM_TRIAL_MODELS, MULTI_BUDGET_MS, MULTI_CALL_TIMEOUT_MS, MULTI_LEASE_MS, MULTI_CALL_MARGIN_MS,
  MULTI5_TEAM_BUDGET_MS, MULTI5_TEAM_LEASE_MS, MultiClosedError, multi5Commitment, multi5MaxTokens, MULTI5_MAX_ROOM_EXCEPTIONS, multi5MaxEffort, multiModels, multiReviewerHow,
  multiTiming, outputLimitChecked, pickMultiPanel,
} from "../src/multipart.ts";

const FIVE = DEFAULT_REVIEW_5_MODELS.split(",");
const FABLE = "claude-fable-5-2", ASTRA = "openai/gpt-6-astra", SOL = "openai/gpt-6-sol", CARBON = "google/gemini-4-carbon";
const NEON = "google/gemini-4-neon", GROK = "x-ai/grok-4.7", KIMI = "moonshotai/kimi-k3.1-pro";
const ARGON = "google/gemini-4-argon", FLASH = "google/gemini-3.7-flash";
/** Runs fn with some models' limits set (null: not recorded), then puts the table back. */
async function withLimits(set: Record<string, number | null>, fn: () => unknown) {
  const saved = Object.fromEntries(Object.keys(set).map((m) => [m, m in MODEL_OUTPUT_LIMITS ? MODEL_OUTPUT_LIMITS[m] : undefined]));
  Object.assign(MODEL_OUTPUT_LIMITS, set);
  try {
    await fn();
  } finally {
    for (const [m, v] of Object.entries(saved)) {
      if (v === undefined) delete MODEL_OUTPUT_LIMITS[m];
      else MODEL_OUTPUT_LIMITS[m] = v;
    }
  }
}

// ---------- 1. the rows (read Dec 8, 2026; the lower listing where two differ) ----------
test("each new row holds the figure read at its source", () => {
  assert.equal(MODEL_OUTPUT_LIMITS[FABLE], 128_000);
  assert.equal(MODEL_OUTPUT_LIMITS[ASTRA], 128_000);
  assert.equal(MODEL_OUTPUT_LIMITS[SOL], 128_000);
  assert.equal(MODEL_OUTPUT_LIMITS[CARBON], 32_768);
  assert.equal(MODEL_OUTPUT_LIMITS[NEON], 65_536);
  assert.equal(MODEL_OUTPUT_LIMITS[GROK], 450_000);
  assert.equal(MODEL_OUTPUT_LIMITS[KIMI], 131_072);
});

test("review-5's five and every team trial model have a recorded limit", () => {
  for (const m of [...FIVE, ...MULTI_PART_TEAM_TRIAL_MODELS]) assert.ok(outputLimitChecked(m), `${m}: no recorded output limit`);
  assert.equal(outputLimitChecked("moonshotai/kimi-k3"), false, "null is not a limit");
  assert.equal(outputLimitChecked("no/such-model"), false);
});

// ---------- 2. the check on every path ----------
test("every eligible model has a recorded limit, team callers included (the gap: the trial path skipped the check)", () => {
  for (const caller of [{}, { team: true }]) for (const m of multiModels({}, "review", caller).eligible) assert.ok(outputLimitChecked(m), `${m} (${JSON.stringify(caller)})`);
});

test("a team trial model with no recorded limit isn't eligible, and naming it is refused", async () => {
  await withLimits({ [SOL]: null }, () => {
    const team = multiModels({}, "review", { team: true });
    assert.ok(!team.eligible.includes(SOL));
    assert.ok(team.eligible.includes(ASTRA), "the others stay");
    assert.throws(() => pickMultiPanel({}, [SOL, "claude-sonnet-5-5", ARGON], undefined, "review", "review-3x3", { team: true }), /Not eligible for multi-part reviews: openai\/gpt-6-sol/);
  });
  assert.ok(multiModels({}, "review", { team: true }).eligible.includes(SOL), "with its limit back, eligible again");
});

test("a pool model with no recorded limit is never drawn; a company left with none closes the tier (503)", async () => {
  await withLimits({ [ARGON]: null }, () => {
    const m = multiModels({});
    assert.ok(!m.drawable.includes(ARGON));
    assert.ok(m.drawable.includes(FLASH), "Google keeps Flash");
    assert.deepEqual(m.missing, []);
  });
  await withLimits({ [ARGON]: null, [FLASH]: null }, () => {
    const m = multiModels({});
    assert.deepEqual(m.missing, ["google"]);
    assert.throws(() => pickMultiPanel({}, "rotate", undefined, "review", "review-3x3"), MultiClosedError);
  });
});

test("a model added to the pool without a limit (MODEL_POOL) isn't drawn", () => {
  const m = multiModels({ MODEL_POOL: "claude-sonnet-5-5,openai/gpt-6-luna,google/gemini-4-argon,no/such-model" });
  assert.ok(!m.drawable.includes("no/such-model"));
});

test("review-5x3 and its max refuse before payment when one of the five has no recorded limit", async () => {
  await withLimits({ [KIMI]: null }, async () => {
    for (const tier of ["review-5x3", "review-5x3-max"] as const) await assert.rejects(multi5Commitment(tier, {}), (e: any) => e instanceof MultiClosedError && /moonshotai\/kimi-k3\.1-pro has no recorded output limit/.test(e.message));
  });
  await assert.rejects(multi5Commitment("review-5x3", { REVIEW_5_MODELS: `${FABLE},${ASTRA},${CARBON},${GROK},no/such-model` }), MultiClosedError);
  assert.deepEqual((await multi5Commitment("review-5x3", {})).models, FIVE, "with every limit recorded, the five are seated");
});

// ---------- 3. the max tier's room ----------
test("max's room is its level's room, never above the published limit", async () => {
  for (const m of FIVE) assert.ok(multi5MaxTokens(m) <= (MODEL_OUTPUT_LIMITS[m] as number), m);
  assert.equal(multi5MaxTokens(GROK), EFFORT_SETTINGS.high.maxTokens, "today no limit is below the room");
  assert.equal(multi5MaxTokens(CARBON), 32_768, "Carbon's own room on max: the most one request allows");
  assert.equal(MULTI5_MAX_ROOM_EXCEPTIONS[CARBON], MODEL_OUTPUT_LIMITS[CARBON], "its room is its published limit");
  assert.equal(multi5MaxTokens(FABLE), 40_000, "Fable's own room on max: 4 of 4 tries ran out at high's 24,000 on Dec 17");
  assert.ok(multi5MaxTokens(FABLE) > EFFORT_SETTINGS.high.maxTokens && multi5MaxTokens(FABLE) < (MODEL_OUTPUT_LIMITS[FABLE] as number));
  assert.equal(multi5MaxEffort(CARBON), "medium", "its level stays medium");
  assert.equal(multi5MaxEffort(FABLE), "medium", "Fable at medium on max: at high, 40,000 ran out in 405 s on Dec 18");
  await withLimits({ [CARBON]: 20_000 }, async () => {
    assert.equal(multi5MaxTokens(CARBON), 20_000, "its own room is never above the published limit either");
    assert.deepEqual((await multi5Commitment("review-5x3-max", {})).efforts?.[CARBON], { level: "medium", max_tokens: 20_000 });
  });
  const carbonHow = multiReviewerHow(CARBON, { task: "t", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, "tok", {}, "review-5x3-max");
  assert.equal(carbonHow.openRouterMaxTokens, 32_768);
  assert.equal(carbonHow.openRouterEffort, "medium");
  assert.equal(multiReviewerHow(CARBON, { task: "t", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, "tok", {}, "review-5x3").openRouterMaxTokens === 32_768, false, "the other 5x3 tier keeps its room");
  await withLimits({ [GROK]: 8_000 }, async () => {
    assert.equal(multi5MaxTokens(GROK), 8_000);
    const c = await multi5Commitment("review-5x3-max", {});
    assert.deepEqual(c.efforts?.[GROK], { level: "high", max_tokens: 8_000 });
    const how = multiReviewerHow(GROK, { task: "t", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, "tok", {}, "review-5x3-max");
    assert.equal(how.openRouterMaxTokens, 8_000);
    assert.equal(how.openRouterEffort, "high", "the level stays");
  });
  // The Anthropic side of the same cap.
  await withLimits({ [FABLE]: 9_000 }, async () => {
    const c = await multi5Commitment("review-5x3-max", {});
    assert.deepEqual(c.efforts?.[FABLE], { level: "medium", max_tokens: 9_000 });
    const how = multiReviewerHow(FABLE, { task: "t", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, "tok", {}, "review-5x3-max");
    assert.equal(how.anthropicMaxTokens, 9_000);
    assert.equal(how.anthropicEffort, "medium", "the level stays");
  });
  // No recorded limit, no room: it fails closed (Sonnet's 4th point).
  assert.throws(() => multi5MaxTokens("no/such-model"), /no recorded output limit/);
  await withLimits({ [GROK]: null }, () => {
    assert.throws(() => multiReviewerHow(GROK, { task: "t", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, "tok", {}, "review-5x3-max"), /no recorded output limit/);
  });
});

test("a named opt-in model is eligible only with a recorded limit (Sonnet's and Neon's point)", async () => {
  const env = { OPT_IN_MODELS: "moonshotai/kimi-k3", MULTI_PART_OPT_IN: "moonshotai/kimi-k3" };
  assert.equal(MODEL_OUTPUT_LIMITS["moonshotai/kimi-k3"], null);
  assert.ok(!multiModels(env).eligible.includes("moonshotai/kimi-k3"), "null: not eligible");
  await withLimits({ "moonshotai/kimi-k3": 131_072 }, () => {
    assert.ok(multiModels(env).eligible.includes("moonshotai/kimi-k3"), "with a number, eligible");
  });
});

// ---------- 5. The team 5x3 timing ----------
test("team calls on the 5x3 tiers: a 600 s budget, calls that may use it all, and a lease of budget + slot wait + 10 s", () => {
  assert.equal(MULTI5_TEAM_BUDGET_MS, 600_000, "the team 5x3 budget");
  assert.equal(MULTI5_TEAM_LEASE_MS, MULTI5_TEAM_BUDGET_MS + GATE_MAX_WAIT_MS + 10_000);
  assert.ok(MULTI5_TEAM_LEASE_MS <= 15 * 60_000, "within the gate's longest lease");
  for (const tier of ["review-5x3", "review-5x3-max"]) assert.deepEqual(multiTiming(tier, true), { budgetMs: 600_000, callTimeoutMs: 600_000, leaseMs: 630_000 });
});

test("everything else keeps 240 s, 120 s calls and the 270 s lease: paying callers on any tier, team calls on review-3x2 and 3x3", () => {
  const old = { budgetMs: MULTI_BUDGET_MS, callTimeoutMs: MULTI_CALL_TIMEOUT_MS, leaseMs: MULTI_LEASE_MS };
  assert.deepEqual(old, { budgetMs: 240_000, callTimeoutMs: 120_000, leaseMs: 270_000 });
  for (const tier of ["review-5x3", "review-5x3-max", "review-3x3", "review-3x2"]) assert.deepEqual(multiTiming(tier, false), old, tier);
  for (const tier of ["review-3x3", "review-3x2"]) assert.deepEqual(multiTiming(tier, true), old, tier);
});

test("one long try: a reviewer that hangs gets a single call of the whole budget less the margin, not two short ones", async () => {
  const orig = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    throw Object.assign(new Error("hung"), { name: "TimeoutError" });
  }) as any;
  try {
    const t = multiTiming("review-5x3", true);
    const how = multiReviewerHow(CARBON, { task: "t", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] }, "tok", {}, "review-5x3");
    let now = 0;
    // The fake clock: the hung call used up its whole limit, so no second try fits.
    const clock = () => now;
    const p = runOneReviewer({ OPENROUTER_API_KEY: "o" } as any, CARBON, 1, {} as any, t.callTimeoutMs, { budgetMs: t.budgetMs, how, now: clock, sleep: async () => {}, onCall: (c) => { if (c.outcome === "timeout") now += t.budgetMs - MULTI_CALL_MARGIN_MS; } });
    await assert.rejects(p, new RegExp(`timed out after ${(t.budgetMs - MULTI_CALL_MARGIN_MS) / 1000}s`));
    assert.equal(calls, 1, "one long try");
  } finally {
    globalThis.fetch = orig;
  }
});

test("wiring: the multi-part handler takes its budget, call limit and both leases from multiTiming (a source check: the route tests can't wait 595 s)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const handler = src.slice(src.indexOf("async function handleMultiReview("), src.indexOf("async function runMulti()") + 2_000);
  assert.match(handler, /const timing = multiTiming\(tier, !!c\.get\("team"\)\);/);
  assert.match(handler, /reviewBudget\(\{ budgetMs: timing\.budgetMs,/);
  assert.match(handler, /runOneReviewer\(keys, m, i \+ 1, input, timing\.callTimeoutMs,/);
  assert.match(handler, /leaseMs: multiTiming\(tier, !!c\.get\("team"\)\)\.leaseMs/, "the late-admission lease");
  for (const old of ["MULTI_BUDGET_MS", "MULTI_CALL_TIMEOUT_MS", "MULTI_LEASE_MS"]) assert.ok(!src.includes(old), `index.ts still uses ${old}`);
});

// ---------- the routes ----------
let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`limits-d464 route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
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
/** The service, with every lease the gate is asked for recorded. */
function service(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const leases: number[] = [];
  const recordingGate = () => {
    const g = new Gate(memFull() as any);
    return { fetch: async (r: Request) => { const b: any = await r.clone().json().catch(() => null); if (typeof b?.lease_ms === "number") leases.push(b.lease_ms); return g.fetch(r); } };
  };
  const e: any = {
    ...keys,
    PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake",
    FREE_REVIEW_DAILY_BUDGET_USD: "3.00", MULTI_PART_ENABLED: "true",
    TEAM_TOKEN, TEAM_MEMBERS: "1.0,2.0,3.0,4.0,5.0", TEAM_MEMBER_DAILY_USD: "10.00", TEAM_DAILY_USD: "20.00",
    GATES: ns(recordingGate),
    HEALTH: ns(() => new Health(memFull() as any)),
    ...extra,
  };
  e.LEDGER = ns(() => new Ledger(memFull() as any, e));
  e.MATCHES = ns(() => new MatchRoom(memFull() as any, e));
  return { e, leases };
}
const req = async (e: any, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } } : { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, { waitUntil() {}, passThroughOnException() {} });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };
const PIECE = (n: number) => ({ name: `part${n}.js`, text: `function f${n}(a, b) { return a + b; } // piece ${n}` });
const WORK = { task: "Write three JavaScript helpers that each add two integers and return the sum.", pieces: [PIECE(1), PIECE(2), PIECE(3)] };

routeTest("team review-5x3 and its max ask the gate for the 630 s lease; team review-3x3 for the 270 s one", async () => {
  for (const p of ["/team/review-5x3", "/team/review-5x3-max"]) {
    const { e, leases } = service();
    const r = await req(e, p, WORK, asTeam);
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert.ok(leases.length > 0 && leases.every((l) => l === MULTI5_TEAM_LEASE_MS), `${p}: ${leases}`);
  }
  const { e, leases } = service();
  const r = await req(e, "/team/review-3x3", WORK, asTeam);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.ok(leases.length > 0 && leases.every((l) => l === MULTI_LEASE_MS), String(leases));
});

routeTest("a five with an unrecorded model is refused 503 before anything is charged", async () => {
  // The model gets a price cap here, so the settings check (which stops the service for a model with none) lets the
  // request reach the five's own check of output limits.
  OPENROUTER_MAX_PRICE["no/such-model"] = { prompt: 1, completion: 2 };
  try {
    const { e } = service({ REVIEW_5_MODELS: `${FABLE},${ASTRA},${CARBON},${GROK},no/such-model` });
    const r = await req(e, "/team/review-5x3", WORK, asTeam);
    assert.equal(r.status, 503, JSON.stringify(r.body).slice(0, 300));
    assert.match(r.body.error, /no\/such-model has no recorded output limit.*Nothing was charged/);
    const a = await req(e, "/team/allowance", undefined, asTeam);
    assert.equal(a.body.team.member_spent_today, "$0.00");
  } finally {
    delete OPENROUTER_MAX_PRICE["no/such-model"];
  }
});
