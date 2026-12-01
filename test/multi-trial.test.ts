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

// ---------- prices by what a seat can cost (his yes to MULTI-PRICES-v3, da29f39f31ca; his 16:23 Dec 1, "B+C") ----------
import { MULTI_PRICE_BANDS, PREMIUM_SEAT_SHARE, isPremiumSeat, multiPriceBand, premiumSeats, seatForcedCostUsd } from "../src/multipart.ts";
const CARBON = "google/gemini-4-carbon", SONNET = "claude-sonnet-5-5", ARGON = "google/gemini-4-argon";
const DEC_2 = Date.parse("2026-12-02T12:00:00Z");

test("premium seats: what one seat can cost on the 3-piece tier against half its standard price; unmeasured models count as premium", () => {
  assert.deepEqual(MULTI_PRICE_BANDS, { "review-3x2": { standard: "$0.45", one_premium: "$0.75", premium: "$1.00" }, "review-3x3": { standard: "$0.60", one_premium: "$1.00", premium: "$1.25" } });
  assert.equal(PREMIUM_SEAT_SHARE, 0.5);
  const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 0.005, `${a} isn't about ${b}`);
  near(seatForcedCostUsd(FABLE, "review-3x3", DEC_2), 0.739);
  near(seatForcedCostUsd(ASTRA, "review-3x3", DEC_2), 0.482);
  near(seatForcedCostUsd(OPUS, "review-3x3", DEC_2), 0.273);
  near(seatForcedCostUsd(OPUS, "review-3x2", DEC_2), 0.2254); // over half of $0.45 by a hair: why one list, from 3x3
  assert.ok(!isPremiumSeat(OPUS, "review-3x2", DEC_2), "Opus is standard on both tiers");
  for (const t of ["review-3x2", "review-3x3"] as const) {
    for (const m of [FABLE, ASTRA]) assert.ok(isPremiumSeat(m, t, DEC_2), `${m} on ${t}`);
    for (const m of [OPUS, SOL, NEON, CARBON, SONNET, LUNA, ARGON, FLASH]) assert.ok(!isPremiumSeat(m, t, DEC_2), `${m} on ${t}`);
    assert.ok(isPremiumSeat("google/gemini-4-hydrogen", t, DEC_2), "priced but never measured: premium");
    assert.ok(isPremiumSeat("nobody/unknown", t, DEC_2), "unpriced: premium");
  }
  assert.deepEqual(premiumSeats([OPUS, FABLE, SOL, ASTRA, NEON, CARBON], DEC_2), [FABLE, ASTRA]);
});

test("the price band: named seats count; agreed sets take their most premium set; default and rotate by what a draw could give", () => {
  const b = (tier: "review-3x2" | "review-3x3", panel: any, env: any = {}) => multiPriceBand(tier, panel, env, DEC_2);
  for (const t of ["review-3x2", "review-3x3"] as const) {
    assert.equal(b(t, undefined), "standard");
    assert.equal(b(t, "rotate"), "standard");
    assert.equal(b(t, [OPUS, SOL, NEON]), "standard");
    assert.equal(b(t, [OPUS, ASTRA, NEON]), "one_premium");
    assert.equal(b(t, [FABLE, SOL, NEON]), "one_premium");
    assert.equal(b(t, [FABLE, ASTRA, CARBON]), "premium");
    assert.equal(b(t, [[OPUS, SOL, NEON], [FABLE, ASTRA, CARBON]]), "premium");
    // A premium model in the drawn pool makes the default and rotate dearer, before payment and on every call alike.
    assert.equal(b(t, undefined, { MODEL_POOL: `${FABLE},${LUNA},${FLASH}`, MULTI_PART_EXCLUDE: "" }), "one_premium");
  }
});

routeTest("routes: the team allowance is charged the band's price (standard, one premium seat, premium)", async () => {
  const e = service({ MULTI_PART_ENABLED: "true", TEAM_MEMBER_DAILY_USD: "20.00", TEAM_DAILY_USD: "40.00" });
  const pieces = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `piece ${i + 1}: function add(a, b) { return a + b; }` }));
  let spent = 0;
  for (const [tier, panel, price] of [
    ["review-3x3", [OPUS, SOL, NEON], 0.6],
    ["review-3x3", [FABLE, SOL, NEON], 1.0],
    ["review-3x3", [FABLE, ASTRA, CARBON], 1.25],
    ["review-3x2", [OPUS, ASTRA, NEON], 0.75],
    ["review-3x2", [FABLE, ASTRA, CARBON], 1.0],
  ] as const) {
    const r = await req(e, `/team/${tier}`, { task: WORK.task, pieces: pieces(tier === "review-3x3" ? 3 : 2), panel }, asTeam);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    spent += price;
    assert.equal(r.body.team.member_spent_today, `$${spent.toFixed(2)}`, `${tier} ${panel.join(",")}`);
  }
});

routeTest("routes: the 402 asks the band's price before payment; GET /reviewers lists the bands and the premium seats", async () => {
  const pool = { MULTI_PART_ENABLED: "true", PAYMENTS_ENABLED: "true", MODEL_POOL: `${FABLE},${LUNA},${FLASH}`, MULTI_PART_EXCLUDE: "" };
  const body = { task: WORK.task, pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] };
  const std = await req(service({ MULTI_PART_ENABLED: "true", PAYMENTS_ENABLED: "true" }), "/review-3x3", body);
  assert.equal(std.status, 402, JSON.stringify(std.body).slice(0, 300));
  assert.equal(std.body.accepts?.[0]?.maxAmountRequired, "600000");
  const one = await req(service(pool), "/review-3x3", body);
  assert.equal(one.status, 402, JSON.stringify(one.body).slice(0, 300));
  assert.equal(one.body.accepts?.[0]?.maxAmountRequired, "1000000");
  const m = (await req(service(), "/reviewers")).body.multi_part;
  assert.deepEqual(m.tiers["review-3x3"].price_with_one_premium_seat, "$1.00");
  assert.deepEqual(m.tiers["review-3x2"].price_with_premium_seats, "$1.00");
  assert.match(m.pricing, /premium seat/);
  assert.equal(m.default_panel_band, "standard");
  assert.equal((await req(service(pool), "/reviewers")).body.multi_part.default_panel_band, "one_premium");
});

const PAYEE = "0x0000000000000000000000000000000000000001";
const payHeader = (value: string) =>
  Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "base-sepolia", payload: { signature: "0x" + "ab".repeat(65), authorization: { from: "0x" + "c".repeat(40), to: PAYEE, value, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: "0x" + "1".repeat(64) } } })).toString("base64");

routeTest("routes: a named panel's 402 asks its band's price; a payment at the standard price is turned away for a premium panel", async () => {
  // Review 265c839da17ff41eafec00f8 (Opus's 5th point): named panels and the plausibility check at a premium band.
  const SONNET = "claude-sonnet-5-5";
  const e = service({ MULTI_PART_ENABLED: "true", PAYMENTS_ENABLED: "true", MODEL_POOL: [FABLE, ASTRA, SONNET, LUNA, FLASH].join(","), NEW_MODELS: "", MULTI_PART_EXCLUDE: "" });
  const body = (panel: string[]) => ({ task: WORK.task, pieces: [{ text: "a" }, { text: "b" }, { text: "c" }], panel });
  for (const [panel, amount] of [[[SONNET, LUNA, FLASH], "600000"], [[FABLE, LUNA, FLASH], "1000000"], [[FABLE, ASTRA, FLASH], "1250000"]] as const) {
    const r = await req(e, "/review-3x3", body([...panel]));
    assert.equal(r.status, 402, `${panel.join(",")}: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert.equal(r.body.accepts?.[0]?.maxAmountRequired, amount, panel.join(","));
  }
  const under = await req(e, "/review-3x3", body([FABLE, ASTRA, FLASH]), { "x-payment": payHeader("600000") });
  assert.equal(under.status, 402, JSON.stringify(under.body).slice(0, 300));
  assert.equal(under.body.accepts?.[0]?.maxAmountRequired, "1250000");
});
