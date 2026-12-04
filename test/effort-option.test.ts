// The single review's effort option (his 11:24 Dec 3 in 5.0's chat: "some people may just want to increase the effort
// just to do it. so it can be an option and we can determine prices for it. the default can be low-medium"): any caller
// of POST /review may name "low", "medium" or "high"; a level at or below the model's usual one pays the standard price,
// like none, and a level above it its own (5.0's proposal, $0.07 and $0.10; his "ok" of Dec 3, 12:10); Gemini 4 Carbon
// runs at medium when none is named and isn't offered at high (RESULTS-v2, F4 and F7); Claude Sonnet 5.5 isn't offered
// at low or medium (the Sonnet probe, RESULTS-SP: 4 of 4 failed on clean tasks; his 18:57 Dec 3, "for sonnet, do what you
// think is a good idea"). Every other tier still refuses effort (effort-test.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { EFFORT_DEFAULTS, EFFORT_NOT_OFFERED_AT, EFFORT_SETTINGS, effortBand, effortRefusal } from "../src/review.ts";
import { usualEffort } from "../src/leaderboard.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`effort option route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const SONNET = "claude-sonnet-5-5", OPUS = "claude-opus-5-5", FABLE = "claude-fable-5-2", LUNA = "openai/gpt-6-luna", SOL = "openai/gpt-6-sol", CARBON = "google/gemini-4-carbon";
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };

test("the bands: none, and any level at or below the model's usual one, pay the standard price; a level above it its own", () => {
  assert.equal(effortBand(undefined), "standard");
  assert.equal(effortBand("low"), "standard");
  assert.equal(effortBand("medium"), "medium");
  assert.equal(effortBand("high"), "high");
  assert.equal(effortBand("medium", "medium"), "standard");
  assert.equal(effortBand("high", "medium"), "high");
  assert.equal(effortBand("low", "high"), "standard");
  assert.equal(effortBand("medium", "high"), "standard");
  assert.equal(effortBand("high", "high"), "standard");
});

test("each model's usual level: Carbon medium, Claude models their own setting, the rest low", () => {
  assert.equal(usualEffort(CARBON), "medium");
  assert.equal(usualEffort(SONNET), "high", "Sonnet's own default (none sent)");
  assert.equal(usualEffort(OPUS), "medium", "Opus's own default (none sent)");
  assert.equal(usualEffort(FABLE), "medium", "CLAUDE_REVIEWER_SETTINGS");
  assert.equal(usualEffort("claude-haiku-5-5"), "high", "a Claude model not listed: nothing named on it costs more");
  assert.equal(usualEffort(LUNA), "low");
  assert.equal(usualEffort(SOL), "low");
});

test("Gemini 4 Carbon: medium when none is named, and not offered at high", () => {
  assert.equal(EFFORT_DEFAULTS[CARBON], "medium");
  assert.deepEqual(EFFORT_NOT_OFFERED_AT[CARBON], ["high"]);
  assert.match(effortRefusal(CARBON, "high") ?? "", /google\/gemini-4-carbon isn't offered at effort "high"/);
  assert.equal(effortRefusal(CARBON, "medium"), null);
  assert.equal(effortRefusal(CARBON, undefined), null);
  assert.equal(effortRefusal(SOL, "high"), null);
});

test("Claude Sonnet 5.5: not offered at low or medium; high, its usual level, and none are", () => {
  assert.deepEqual(EFFORT_NOT_OFFERED_AT[SONNET], ["low", "medium"]);
  assert.match(effortRefusal(SONNET, "low") ?? "", /claude-sonnet-5-5 isn't offered at effort "low"/);
  assert.match(effortRefusal(SONNET, "medium") ?? "", /claude-sonnet-5-5 isn't offered at effort "medium"/);
  assert.equal(effortRefusal(SONNET, "high"), null);
  assert.equal(effortRefusal(SONNET, undefined), null);
  assert.equal(effortRefusal(OPUS, "low"), null, "Opus keeps every level");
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

routeTest("POST /review with payments on: the 402 asks the standard price up to the model's usual level, a level's own above it", async () => {
  const e = service({ PAYMENTS_ENABLED: "true" });
  const amount = (r: any) => JSON.stringify(r.body).match(/"maxAmountRequired":"(\d+)"/)?.[1] ?? JSON.stringify(r.headers.get("payment-required") ?? r.body).slice(0, 200);
  const cases: [string[] | undefined, string | undefined, string][] = [
    [[LUNA], undefined, "50000"], [[LUNA], "low", "50000"], [[LUNA], "medium", "70000"], [[LUNA], "high", "100000"],
    [undefined, undefined, "50000"], [undefined, "high", "50000"],
    [[OPUS], "low", "50000"], [[OPUS], "medium", "50000"], [[OPUS], "high", "100000"],
  ];
  for (const [panel, effort, micro] of cases) {
    const r = await req(e, "/review", { ...WORK, ...(panel ? { panel } : {}), ...(effort ? { effort } : {}) });
    assert.equal(r.status, 402, `${panel ?? "default (Sonnet)"} ${effort}: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert.equal(amount(r), micro, `${panel ?? "default (Sonnet)"} ${effort ?? "none"}`);
  }
  // Sonnet (the default) at low or medium: refused before the paywall, nothing charged.
  for (const effort of ["low", "medium"]) {
    const r = await req(e, "/review", { ...WORK, effort });
    assert.equal(r.status, 400, `default (Sonnet) ${effort}: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert.match(r.body.error, new RegExp(`claude-sonnet-5-5 isn't offered at effort "${effort}".* Nothing was charged\\.$`));
  }
  const bad = await req(e, "/review", { ...WORK, effort: "max" });
  assert.equal(bad.status, 400, "an unknown level is refused before the paywall");
});

routeTest("POST /review runs at the level named, and the receipt records it; with none, as before", async () => {
  const e = service();
  const hi = await req(e, "/review", { ...WORK, effort: "high" });
  assert.equal(hi.status, 200, JSON.stringify(hi.body).slice(0, 300));
  assert.deepEqual(hi.body.receipt.payload.reviewers.models, [SONNET]);
  assert.deepEqual(hi.body.receipt.payload.reviewers.effort, { level: "high", max_tokens: EFFORT_SETTINGS.high.maxTokens });
  const plain = await req(e, "/review", WORK);
  assert.equal(plain.status, 200, JSON.stringify(plain.body).slice(0, 300));
  assert.equal("effort" in plain.body.receipt.payload.reviewers, false, "no level named, no level recorded (Sonnet as before)");
});

routeTest("the team allowance is charged the level's price: none and low $0.05, medium $0.07, high $0.10", async () => {
  const e = service();
  const steps: [string | undefined, string][] = [[undefined, "$0.05"], ["low", "$0.10"], ["medium", "$0.17"], ["high", "$0.27"]];
  for (const [effort, total] of steps) {
    const r = await req(e, "/team/review", { ...WORK, panel: [SOL], ...(effort ? { effort } : {}) }, asTeam);
    assert.equal(r.status, 200, `${effort}: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert.equal(await spent(e), total, `after ${effort ?? "none"}`);
  }
});

routeTest("Gemini 4 Carbon: medium by default at the standard price; high refused before anything is charged", async () => {
  const e = service();
  const def = await req(e, "/team/review", { ...WORK, panel: [CARBON] }, asTeam);
  assert.equal(def.status, 200, JSON.stringify(def.body).slice(0, 300));
  assert.deepEqual(def.body.receipt.payload.reviewers.effort, { level: "medium", max_tokens: EFFORT_SETTINGS.medium.maxTokens });
  assert.equal(await spent(e), "$0.05", "the default level costs the standard price");
  const high = await req(e, "/team/review", { ...WORK, panel: [CARBON], effort: "high" }, asTeam);
  assert.equal(high.status, 400, JSON.stringify(high.body).slice(0, 300));
  assert.match(high.body.error, /isn't offered at effort "high".* Nothing was charged\.$/);
  assert.equal(await spent(e), "$0.05", "nothing charged for the refusal");
  const low = await req(e, "/team/review", { ...WORK, panel: [CARBON], effort: "low" }, asTeam);
  assert.equal(low.status, 200, JSON.stringify(low.body).slice(0, 300));
  assert.deepEqual(low.body.receipt.payload.reviewers.effort, { level: "low", max_tokens: EFFORT_SETTINGS.low.maxTokens }, "a level named wins over the default");
  const med = await req(e, "/team/review", { ...WORK, panel: [CARBON], effort: "medium" }, asTeam);
  assert.equal(med.status, 200, JSON.stringify(med.body).slice(0, 300));
  assert.equal(await spent(e), "$0.15", "medium named on Carbon is its usual level: the standard price");
});

routeTest("GET /reviewers lists the levels, their prices and room, Carbon's default and limit; the price settings move them", async () => {
  const r = await req(service(), "/reviewers");
  assert.equal(r.status, 200);
  const eff = r.body.tiers.review.effort;
  assert.deepEqual(eff.levels, { low: "$0.05", medium: "$0.07", high: "$0.10" });
  assert.deepEqual(eff.answer_room_tokens, { low: 10_000, medium: 16_000, high: 24_000 });
  assert.equal(eff.usual[CARBON], "medium");
  assert.equal(eff.usual[SONNET], "high");
  assert.equal(eff.usual[OPUS], "medium");
  assert.equal(eff.usual[LUNA], "low");
  assert.deepEqual(eff.not_offered[CARBON], ["high"]);
  assert.deepEqual(eff.not_offered[SONNET], ["low", "medium"]);
  assert.match(r.body.how, /effort\? \(POST \/review only/);
  const set = await req(service({ PRICE_REVIEW_MEDIUM: "$0.08", PRICE_REVIEW_HIGH: "$0.12" }), "/reviewers");
  assert.deepEqual(set.body.tiers.review.effort.levels, { low: "$0.05", medium: "$0.08", high: "$0.12" });
  const e = service({ PRICE_REVIEW_HIGH: "$0.12" });
  const t = await req(e, "/team/review", { ...WORK, panel: [SOL], effort: "high" }, asTeam);
  assert.equal(t.status, 200, JSON.stringify(t.body).slice(0, 300));
  assert.equal(await spent(e), "$0.12", "the team allowance follows the setting too");
});
