// The review-3 tiers of his Nov 28 decisions (price sheet v3 eba312e76372; 17:16 and 17:19 in 5.0's chat): review-3 asks
// its plus price when the request names one model priced above Opus's, and refuses two; review-3-pro (Fable, Astra,
// Carbon) is a tier of its own, team-only until REVIEW_3_PRO_OPEN; free reviews take no such model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { DEFAULT_REVIEW_3_MODELS, DEFAULT_REVIEW_3_PRO_MODELS, isStrongerModel, reviewCommitment, reviewModels, reviewPriceBand } from "../src/review.ts";
import { MODEL_PRICES } from "../src/prices.ts";
import { newModelsProblems } from "../src/settings.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`review-3 tier route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const ctx = { waitUntil() {}, passThroughOnException() {} };
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };

const FABLE = "claude-fable-5-2", ASTRA = "openai/gpt-6-astra", SOL = "openai/gpt-6-sol", CARBON = "google/gemini-4-carbon", NEON = "google/gemini-4-neon";
const OPUS = "claude-opus-5-5", LUNA = "openai/gpt-6-luna", ARGON = "google/gemini-4-argon", FLASH = "google/gemini-3.7-flash", KIMI = "moonshotai/kimi-k3", MISTRAL = "mistralai/mistral-large-4-0", DEEPSEEK = "deepseek/deepseek-v4-pro-0813";
const PRO = [FABLE, ASTRA, CARBON];
const NOV_28 = Date.parse("2026-11-28T12:00:00Z"), DEC_1 = Date.parse("2026-12-01T12:00:00Z");
const SHIPPED = { JUDGE_MODEL: FLASH, JUDGE_MODEL_POOL: [LUNA, ARGON, FLASH].join(","), JUDGE_EXCLUDE: MISTRAL, PANEL_2_MODELS: [LUNA, ARGON].join(","), PANEL_3_MODELS: [LUNA, FLASH].join(","), REVIEW_3_MODELS: [OPUS, SOL, NEON].join(",") };

test("stronger models: priced above Opus's on input or output, on the day; Carbon equals Opus from Dec 1, so it isn't one", () => {
  for (const m of [FABLE, ASTRA]) assert.ok(isStrongerModel(m, NOV_28), m);
  for (const m of [OPUS, SOL, NEON, CARBON, LUNA, FLASH, DEEPSEEK, MISTRAL, "nobody/unpriced"]) assert.equal(isStrongerModel(m, NOV_28), false, m);
  assert.equal(isStrongerModel(CARBON, DEC_1), false, "Carbon at $4 / $20 equals Opus");
  // Whoever names review-3's default panel pays what the default costs, never the plus price: none of the three is a
  // stronger model on any day the price table knows.
  const days = [...new Set(Object.values(MODEL_PRICES).flatMap((rows) => rows.flatMap((r) => [r.from, ...(r.until ? [r.until] : [])])))];
  assert.ok(days.length > 5, String(days.length));
  for (const day of days) for (const m of DEFAULT_REVIEW_3_MODELS.split(",")) assert.equal(isStrongerModel(m, Date.parse(`${day}T12:00:00Z`)), false, `${m} on ${day}`);
});

test("review-3's band: plus with one stronger model, standard without; two in one panel or one set refused; other tiers standard", async () => {
  assert.equal(reviewPriceBand("review-3", undefined, NOV_28), "standard");
  assert.equal(reviewPriceBand("review-3", "rotate", NOV_28), "standard");
  assert.equal(reviewPriceBand("review-3", [OPUS, SOL, NEON], NOV_28), "standard");
  assert.equal(reviewPriceBand("review-3", [FABLE, SOL, NEON], NOV_28), "plus");
  assert.equal(reviewPriceBand("review-3", [OPUS, ASTRA, NEON], NOV_28), "plus");
  assert.throws(() => reviewPriceBand("review-3", [FABLE, ASTRA, NEON], NOV_28), /claude-fable-5-2, openai\/gpt-6-astra are each priced above Opus: review-3 takes at most one .* review-3-pro/);
  // agreed sets: one stronger model per set is fine (plus); two in one set refused
  assert.equal(reviewPriceBand("review-3", [[OPUS, LUNA, ARGON], [FABLE, LUNA, ARGON]], NOV_28), "plus");
  assert.equal(reviewPriceBand("review-3", [[FABLE, LUNA, ARGON], [OPUS, ASTRA, ARGON]], NOV_28), "plus");
  assert.throws(() => reviewPriceBand("review-3", [[OPUS, LUNA, ARGON], [FABLE, ASTRA, ARGON]], NOV_28), /at most one/);
  for (const t of ["review", "review-3-pro", "review-5"] as const) assert.equal(reviewPriceBand(t, PRO, NOV_28), "standard", t);
  // reviewCommitment refuses the same two, for the team too
  await assert.rejects(reviewCommitment("review-3", { NEW_MODELS_ENABLED: "true" }, [FABLE, ASTRA, NEON], undefined, 0, NOV_28), /at most one/);
  await assert.rejects(reviewCommitment("review-3", { NEW_MODELS_ENABLED: "true" }, [FABLE, ASTRA, NEON], undefined, 0, NOV_28, { team: true }), /at most one/);
  assert.deepEqual((await reviewCommitment("review-3", { NEW_MODELS_ENABLED: "true" }, [OPUS, ASTRA, NEON], undefined, 0, NOV_28)).models, [OPUS, ASTRA, NEON]);
  // Fable is held from public review-3 (his 09:15 Nov 29); a team call may still name it, to measure the fix
  await assert.rejects(reviewCommitment("review-3", { NEW_MODELS_ENABLED: "true" }, [FABLE, SOL, NEON], undefined, 0, NOV_28), /claude-fable-5-2 isn't offered on review-3 for now/);
  assert.deepEqual((await reviewCommitment("review-3", { NEW_MODELS_ENABLED: "true" }, [FABLE, SOL, NEON], undefined, 0, NOV_28, { team: true })).models, [FABLE, SOL, NEON]);
});

test("review-3-pro: Fable, Astra, Carbon by default, majority, three companies; its three may be named before the new-model switch; a bad setting stops the service", async () => {
  assert.deepEqual(reviewModels("review-3-pro", {}), PRO);
  assert.equal(DEFAULT_REVIEW_3_PRO_MODELS, PRO.join(","));
  const c = await reviewCommitment("review-3-pro", {});
  assert.deepEqual(c.models, PRO);
  assert.equal(c.decision_rule, "majority");
  assert.deepEqual((await reviewCommitment("review-3-pro", {}, [FABLE, ASTRA, CARBON], undefined, 0, NOV_28)).models, PRO);
  await assert.rejects(reviewCommitment("review-3-pro", {}, [FABLE, ASTRA, NEON], undefined, 0, NOV_28), /gemini-4-neon is a new model that isn't open yet/);
  for (let k = 0; k < 10; k++) assert.equal(new Set((await reviewCommitment("review-3-pro", {}, "rotate")).models.map((m) => m.split("/")[0])).size, 3);
  assert.equal(newModelsProblems(SHIPPED).join(" | "), "");
  assert.match(newModelsProblems({ ...SHIPPED, REVIEW_3_PRO_MODELS: [FABLE, OPUS, CARBON].join(",") }).join(" | "), /review-3-pro takes three models from three different companies/);
  assert.match(newModelsProblems({ ...SHIPPED, REVIEW_3_PRO_MODELS: [...PRO, KIMI].join(",") }).join(" | "), /review-3-pro takes three/);
  // review-3's own list and the advice tier's the same way: fewer reviewers, or one company twice, never at the full price
  for (const key of ["REVIEW_3_MODELS", "ADVICE_3_MODELS"])
    for (const bad of [[OPUS], [OPUS, SOL], [OPUS, SOL, SOL], [OPUS, FABLE, SOL], [OPUS, SOL, NEON, KIMI], [OPUS, "claude-sonnet-5-5", SOL, NEON]])
      assert.match(newModelsProblems({ ...SHIPPED, [key]: bad.join(",") }).join(" | "), new RegExp(`${key} gives [^|]*: (review-3|the advice tier) takes three models from three different companies`), `${key}: ${bad.join(",")}`);
  // the advice tier's default can't be a new model either
  assert.match(newModelsProblems({ ...SHIPPED, ADVICE_3_MODELS: [OPUS, SOL, NEON].join(",") }).join(" | "), /ADVICE_3_MODELS gives openai\/gpt-6-sol, a new model/);
  // review-3's stronger models don't depend on review-3-pro's setting (round 1 part A)
  assert.deepEqual((await reviewCommitment("review-3", { REVIEW_3_PRO_MODELS: [OPUS, SOL, NEON].join(","), NEW_MODELS_ENABLED: "true" }, [OPUS, ASTRA, NEON], undefined, 0, NOV_28)).models, [OPUS, ASTRA, NEON]);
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
    ...keys, ...SHIPPED,
    PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake", NEW_MODELS_ENABLED: "true",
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
const WORK = { task: "Add 2 and 2 and give only the number.", output: "4" };
const spent = async (e: any) => (await req(e, "/team/allowance", undefined, asTeam)).body.team.member_spent_today;

routeTest("review-3 with payments on: the 402 asks $0.50 when the request names one stronger model, the standard price otherwise; two refused before payment", async () => {
  const e = service({ PAYMENTS_ENABLED: "true" });
  const amount = (r: any) => JSON.stringify(r.body).match(/"maxAmountRequired":"(\d+)"/)?.[1] ?? JSON.stringify(r.headers.get("payment-required") ?? r.body).slice(0, 200);
  const std = await req(e, "/review-3", { ...WORK, panel: [OPUS, SOL, NEON] });
  assert.equal(std.status, 402, JSON.stringify(std.body).slice(0, 300));
  assert.equal(amount(std), "300000", "review-3's price, $0.30");
  const plain = await req(e, "/review-3", WORK);
  assert.equal(amount(plain), "300000", "the same with no panel named");
  const plus = await req(e, "/review-3", { ...WORK, panel: [OPUS, ASTRA, NEON] });
  assert.equal(plus.status, 402, JSON.stringify(plus.body).slice(0, 300));
  assert.equal(amount(plus), "500000", "the plus price, $0.50");
  const two = await req(e, "/review-3", { ...WORK, panel: [FABLE, ASTRA, NEON] });
  assert.equal(two.status, 400);
  assert.match(two.body.error, /at most one .* Nothing was charged\.$/);
});

routeTest("the team allowance is charged review-3's plus price for one stronger model; a free review refuses one", async () => {
  const e = service();
  const before = await spent(e);
  const t = await req(e, "/team/review-3", { ...WORK, panel: [FABLE, SOL, NEON] }, asTeam);
  assert.equal(t.status, 200, JSON.stringify(t.body).slice(0, 300));
  assert.deepEqual(t.body.receipt.payload.reviewers.models, [FABLE, SOL, NEON]);
  const after = await spent(e);
  assert.equal(Math.round((Number(after.replace("$", "")) - Number(before.replace("$", ""))) * 100), 50, `${before} -> ${after}`);
  const s = await req(e, "/team/review-3", { ...WORK, panel: [OPUS, SOL, NEON] }, asTeam);
  assert.equal(s.status, 200);
  assert.equal(Math.round((Number((await spent(e)).replace("$", "")) - Number(after.replace("$", ""))) * 100), 30);
  const free = await req(e, "/free/review-3", { ...WORK, panel: [OPUS, ASTRA, NEON] });
  assert.equal(free.status, 400, JSON.stringify(free.body).slice(0, 300));
  assert.match(free.body.error, /Free reviews don't take models priced above Opus's/);
  // the single free review too, checked on the named model itself (round 1 part B)
  const free1 = await req(e, "/free/review", { ...WORK, panel: [ASTRA] });
  assert.equal(free1.status, 400);
});

routeTest("review-3's default panel, Opus, Sol and Neon at $0.30: served free and paid, to everyone, whatever the new models' switch says; named where people and agents read it", async () => {
  for (const NEW_MODELS_ENABLED of ["true", "false", ""]) {
    const e = service({ NEW_MODELS_ENABLED });
    for (const [path, extra] of [["/review-3", {}], ["/free/review-3", {}], ["/team/review-3", asTeam]] as const) {
      const r = await req(e, path, WORK, { ...extra, "cf-connecting-ip": "203.0.113.8" });
      assert.equal(r.status, 200, `${path}, switch ${JSON.stringify(NEW_MODELS_ENABLED)}: ${JSON.stringify(r.body).slice(0, 300)}`);
      assert.deepEqual(r.body.receipt.payload.reviewers.models, [OPUS, SOL, NEON], path);
      assert.equal(r.body.receipt.payload.reviewers.panel_selection, undefined, `${path}: the tier's default, nobody's choice`);
    }
  }
  const page = async (e: any, path: string, accept = "application/json") => (await app.fetch(new Request(`https://x${path}`, { headers: { accept } }), e, ctx)).text();
  for (const [setting, names] of [[SHIPPED.REVIEW_3_MODELS, "Claude Opus 5.5, GPT-6 Sol and Gemini 4 Neon"], [[OPUS, LUNA, ARGON].join(","), "Claude Opus 5.5, GPT-6 Luna and Gemini 4 Argon"]]) {
    const e = service({ REVIEW_3_MODELS: setting });
    assert.ok((await page(e, "/", "text/html")).includes(`<td>Three reviewers from three AI companies (${names} by default); majority verdict.</td><td>$0.30 per review</td>`), "the first page");
    assert.ok((await page(e, "/llms.txt")).includes(`- review-3 ($0.30): three reviewers from three AI companies (by default ${names}), in parallel; majority verdict.`), "llms.txt");
    const j = JSON.parse(await page(e, "/")).tiers["9 review-3"];
    assert.equal(j.price, "$0.30 per review");
    assert.ok(j.what.includes(`(by default ${names})`), j.what);
  }
  // wrangler.jsonc: the live block's value, then staging's.
  const src = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const both = (key: string) => [...src.matchAll(new RegExp(`"${key}": "([^"]*)"`, "g"))].map((m) => m[1]);
  assert.deepEqual(both("REVIEW_3_MODELS"), [SHIPPED.REVIEW_3_MODELS, SHIPPED.REVIEW_3_MODELS]);
  assert.deepEqual(both("PRICE_REVIEW_3"), ["$0.30", "$0.30"]);
  const { modelNames } = await import("../src/landing.ts");
  assert.equal(modelNames(["x/<b>new</b>", OPUS]), "x/<b>new</b> and Claude Opus 5.5", "a model with no name here is shown by its id (the page escapes it)");
  assert.deepEqual([modelNames([]), modelNames([NEON])], ["", "Gemini 4 Neon"]);
  for (const m of [...DEFAULT_REVIEW_3_MODELS.split(","), ...PRO]) assert.notEqual(modelNames([m]), m, `${m} has a name`);
});

routeTest("review-3-pro on the routes: team-only until REVIEW_3_PRO_OPEN, $0.75, no free route; /reviewers lists it and review-3's plus price", async () => {
  const e = service();
  const t = await req(e, "/team/review-3-pro", WORK, asTeam);
  assert.equal(t.status, 200, JSON.stringify(t.body).slice(0, 300));
  assert.equal(t.body.receipt.payload.tier, "review-3-pro");
  assert.deepEqual(t.body.receipt.payload.reviewers.models, PRO);
  const pub = await req(e, "/review-3-pro", WORK);
  assert.equal(pub.status, 503);
  assert.match(pub.body.error, /review-3-pro isn't open yet/);
  assert.equal((await req(service({ REVIEW_3_PRO_OPEN: "true" }), "/review-3-pro", WORK)).status, 200);
  assert.equal((await req(e, "/free/review-3-pro", WORK)).status, 404);
  const closedPay = await req(service({ PAYMENTS_ENABLED: "true" }), "/review-3-pro", WORK);
  assert.equal(closedPay.status, 503, "closed: refused before the paywall");
  const r = await req(e, "/reviewers");
  assert.equal(r.body.tiers["review-3-pro"].price, "$0.75");
  assert.equal(r.body.tiers["review-3-pro"].open, false);
  assert.deepEqual(r.body.tiers["review-3-pro"].models, PRO);
  assert.equal(r.body.tiers["review-3"].price_with_one_stronger_model, "$0.50");
  assert.deepEqual(r.body.stronger_models, [ASTRA], "Fable held from public review-3 (his 09:15 Nov 29)");
  assert.equal((await req(e, "/team/allowance", undefined, asTeam)).body.prices["review-3-pro"], "$0.75");
});
