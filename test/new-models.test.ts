// New models (src/judge.ts NEW_MODELS; PLAN revision 4 of the panels' new models, with 2.0's five points): a model from
// a company already in the pool, too new for a record here. A request may name it on review and review-3 while its price
// is at or under the dearest model those tiers already take; it's never drawn, never a default, never a judge until a
// judge trial lists it, and not taken on the multi-part tiers. It ships switched off: until NEW_MODELS_ENABLED is "true"
// only a team-allowance call may name one. Bad settings stop the service, with the entry named.
// The price table (src/prices.ts) has dated rows, and the multi-part reviews' two cost measures are checked against the
// prices on each day it knows a change. Route tests need the installed dependencies, as in routes.test.ts.
import { test } from "node:test";
import { LONGEST_FOCUS_CHARS } from "../src/presets.ts";
import { MULTI_SYSTEM, MULTI_SYSTEM_PRESET } from "../src/multipart.ts";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { randomToken } from "../src/logic.ts";
import {
  DEFAULT_MODEL_POOL, DEFAULT_NEW_MODELS, DEFAULT_OPT_IN_MODELS, allowedModels, choosePanel, companyOf, defaultJudgeModels, isNewModel, judgeAllowed, judgePool, judgeTierClosed,
  modelPool, newModelPriceProblem, newModels, newModelsNotOpen, newModelsOpen, newUntrialed, optInModels, trialedJudges,
} from "../src/judge.ts";
import { defaultModelsBySetting, newModelsProblems } from "../src/settings.ts";
import { DEFAULT_REVIEW_3_MODELS, freeReviewTakes, reviewCommitment, reviewModels, reviewPriceBand } from "../src/review.ts";
import {
  DEFAULT_MULTI_PART_EXCLUDE, LIVE_TEST_LONGEST_ANSWERS, MULTI_DEFAULT_PRICES, MULTI_TIERS, multiCommitment, multiExcluded, multiModels, multiReviewCostsUsd, multiReviewInputTokens, panelForcedCaseUsd, panelWorstCaseUsd,
} from "../src/multipart.ts";
import { MODEL_PRICES, hasPriceRows, priceOn, priceTableProblems } from "../src/prices.ts";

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

const OPUS = "claude-opus-5-5", SONNET = "claude-sonnet-5-5", HAIKU = "claude-haiku-5-5";
const LUNA = "openai/gpt-6-luna", ARGON = "google/gemini-4-argon", FLASH = "google/gemini-3.7-flash";
const CARBON = "google/gemini-4-carbon", NEON = "google/gemini-4-neon", HYDROGEN = "google/gemini-4-hydrogen", FLASH38 = "google/gemini-3.8-flash";
const MISTRAL = "mistralai/mistral-large-4-0", KIMI = "moonshotai/kimi-k3";
const SOL = "openai/gpt-6-sol", ASTRA = "openai/gpt-6-astra";
// Sol and Astra joined the list on his word of Nov 28 (07:05): "we need Sol and Astra".
const NEW = [CARBON, NEON, HYDROGEN, FLASH38, SOL, ASTRA];
/** The new models priced at or under Opus: every one but Astra ($10 / $50). */
const NEW_COVERED = NEW.filter((m) => m !== ASTRA);
/** A three-company review-3 panel naming m last: Opus, then Luna, or Argon where m is OpenAI's own (Sol, Astra). */
const trio = (m: string) => [OPUS, m.startsWith("openai/") ? ARGON : LUNA, m];
/** The judge settings wrangler.jsonc ships (as in judge-no-claude.test.ts). */
const SHIPPED = { JUDGE_MODEL: FLASH, JUDGE_MODEL_POOL: [LUNA, ARGON, FLASH].join(","), JUDGE_EXCLUDE: MISTRAL, PANEL_2_MODELS: [LUNA, ARGON].join(","), PANEL_3_MODELS: [LUNA, FLASH].join(","), REVIEW_3_MODELS: [OPUS, SOL, NEON].join(",") };

/** New models open to every caller (the switch on), and a team-allowance caller (who may name one while it's off). */
const OPEN = { NEW_MODELS_ENABLED: "true" };
const TEAM_CALL = { team: true };

const at = (iso: string) => Date.parse(iso);
const NOV_24 = at("2026-11-24T12:00:00Z");
const NOV_30_LAST = at("2026-11-30T23:59:59Z");
const DEC_1 = at("2026-12-01T00:00:00Z");
const JAN_1 = at("2027-01-01T00:00:00Z");
/** Runs f with the clock at t (the code under test reads Date.now() where a route gives it no time). */
async function atTime<T>(t: number, f: () => T | Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => t;
  try {
    return await f();
  } finally {
    Date.now = real;
  }
}
/** Adds price rows for a stand-in model while f runs. */
async function withPrice<T>(model: string, rows: typeof MODEL_PRICES[string], f: () => T | Promise<T>): Promise<T> {
  const before = MODEL_PRICES[model];
  MODEL_PRICES[model] = rows;
  try {
    return await f();
  } finally {
    if (before === undefined) delete MODEL_PRICES[model];
    else MODEL_PRICES[model] = before;
  }
}

// ---------- the class ----------

test("new models: the default list is Carbon, Neon, Hydrogen and 3.8 Flash; NEW_MODELS replaces it, and \"\" turns them off", () => {
  assert.deepEqual(newModels({}), NEW);
  assert.equal(DEFAULT_NEW_MODELS, NEW.join(","));
  assert.deepEqual(newModels({ NEW_MODELS: `${NEON}, ${CARBON}` }), [NEON, CARBON]);
  assert.deepEqual(newModels({ NEW_MODELS: "" }), []);
  for (const m of NEW) assert.ok(isNewModel({}, m), m);
  for (const m of [OPUS, LUNA, ARGON, FLASH, MISTRAL]) assert.ok(!isNewModel({}, m), m);
  // No default list holds a new model, and the shipped settings give no problem.
  for (const list of [DEFAULT_MODEL_POOL, DEFAULT_OPT_IN_MODELS, DEFAULT_MULTI_PART_EXCLUDE]) for (const m of NEW) assert.ok(!list.split(",").includes(m), `${m} in a default list`);
  assert.deepEqual(DEFAULT_REVIEW_3_MODELS.split(",").filter((m) => NEW.includes(m)), [SOL, NEON], "review-3's default panel holds exactly the two decided after their trials");
  assert.deepEqual(newModelsProblems({}), []);
  assert.deepEqual(newModelsProblems(SHIPPED), []);
});

test("new models, once open: a request may name one on review and review-3 (an exact list, an agreed set), and the receipt's selection says so", async () => {
  // Astra stays team-only on price (see the money-rule test), so the public calls here name the others.
  for (const m of NEW_COVERED) {
    assert.ok(allowedModels({}).includes(m));
    const one = await reviewCommitment("review", OPEN, [m], undefined, 0, NOV_24);
    assert.deepEqual(one.models, [m]);
    assert.equal(one.panel_selection?.mode, "custom");
    const three = await reviewCommitment("review-3", OPEN, trio(m), undefined, 0, NOV_24);
    assert.deepEqual(three.models, trio(m));
  }
  assert.ok(allowedModels({}).includes(ASTRA));
  const set = await reviewCommitment("review-3", OPEN, [[SONNET, LUNA, NEON], [OPUS, LUNA, HYDROGEN]], () => 0.99, 0, NOV_24);
  assert.deepEqual(set.models, [OPUS, LUNA, HYDROGEN]);
  assert.equal(set.panel_selection?.mode, "random_set");
  // With new models off altogether (NEW_MODELS ""), naming one is refused as outside the pool, as before this change.
  await assert.rejects(reviewCommitment("review", { ...OPEN, NEW_MODELS: "" }, [NEON], undefined, 0, NOV_24), /Not in the approved model pool: google\/gemini-4-neon/);
});

test("new models ship switched off: until NEW_MODELS_ENABLED is exactly \"true\", only a team-allowance call may name one", async () => {
  assert.equal(newModelsOpen({}), false);
  assert.equal(newModelsOpen(OPEN), true);
  for (const v of ["TRUE", "True", "1", "yes", "on", " true", "false", ""]) assert.equal(newModelsOpen({ NEW_MODELS_ENABLED: v }), false, JSON.stringify(v));
  for (const env of [{}, { NEW_MODELS_ENABLED: "false" }, { NEW_MODELS_ENABLED: "TRUE" }, { NEW_MODELS_ENABLED: "1" }]) {
    // A public (or free) request: refused, with the reason, in every panel form that names one.
    await assert.rejects(reviewCommitment("review", env, [NEON], undefined, 0, NOV_24), /^Error: google\/gemini-4-neon is a new model that isn't open yet: the service is trying it first\. GET \/reviewers lists new_models and says when they open\.$/);
    await assert.rejects(reviewCommitment("review-3", env, [OPUS, LUNA, CARBON], undefined, 0, NOV_24), /google\/gemini-4-carbon is a new model that isn't open yet/);
    await assert.rejects(reviewCommitment("review-3", env, [OPUS, LUNA, HYDROGEN], undefined, 0, NOV_24, {}), /isn't open yet/);
    await assert.rejects(reviewCommitment("review-3", env, [OPUS, LUNA, HYDROGEN], undefined, 0, NOV_24, { team: false }), /isn't open yet/);
    // An agreed set that names one is refused whichever set the draw would take: every named model is checked.
    for (const r of [0, 0.5, 0.99])
      await assert.rejects(reviewCommitment("review-3", env, [[SONNET, LUNA, ARGON], [OPUS, LUNA, HYDROGEN], [OPUS, LUNA, FLASH38]], () => r, 0, NOV_24), /google\/gemini-4-hydrogen, google\/gemini-3\.8-flash are new models that aren't open yet: the service is trying them first/);
    // A team-allowance call (the owner's own sessions): taken, for the trials.
    for (const m of NEW) assert.deepEqual((await reviewCommitment("review-3", env, trio(m), undefined, 0, NOV_24, TEAM_CALL)).models, trio(m));
    assert.deepEqual((await reviewCommitment("review", env, [NEON], undefined, 0, NOV_24, TEAM_CALL)).models, [NEON]);
    // Requests that name none are as before, for everyone.
    assert.deepEqual((await reviewCommitment("review-3", env, [OPUS, LUNA, ARGON], undefined, 0, NOV_24)).models, [OPUS, LUNA, ARGON]);
    // review-3's own default holds two new models: it's served to everyone, asked for or named, in full or in part.
    assert.deepEqual((await reviewCommitment("review-3", env, undefined, undefined, 0, NOV_24)).models, [OPUS, SOL, NEON]);
    assert.deepEqual((await reviewCommitment("review-3", env, [OPUS, SOL, NEON], undefined, 0, NOV_24)).models, [OPUS, SOL, NEON]);
    assert.deepEqual((await reviewCommitment("review-3", env, [SONNET, LUNA, NEON], undefined, 0, NOV_24)).models, [SONNET, LUNA, NEON]);
    await assert.rejects(reviewCommitment("review-3", env, [OPUS, SOL, CARBON], undefined, 0, NOV_24), /^Error: google\/gemini-4-carbon is a new model that isn't open yet/, "only the one that isn't on the default is named");
    await assert.rejects(reviewCommitment("review", env, [SOL], undefined, 0, NOV_24), /openai\/gpt-6-sol is a new model that isn't open yet/, "review has its own default, Claude Sonnet alone");
    assert.equal((await reviewCommitment("review-3", env, "rotate", undefined, 0, NOV_24)).models.length, 3);
  }
  assert.equal(newModelsNotOpen([NEON]), "google/gemini-4-neon is a new model that isn't open yet: the service is trying it first. GET /reviewers lists new_models and says when they open.");
});

test("new models: never drawn (the draw's candidates are the pool alone, checked on the candidate list), and a default only on review-3, as decided", async () => {
  // "rotate" draws from modelPool, and the commitment records the candidates it drew from.
  for (const tier of ["review", "review-3"] as const) {
    const c = await reviewCommitment(tier, {}, "rotate", undefined, 0, NOV_24);
    assert.deepEqual(c.panel_selection?.pool, modelPool({}), `${tier}: the candidates`);
    for (const m of NEW) assert.ok(!c.panel_selection!.pool!.includes(m), `${tier}: ${m} among the candidates`);
  }
  for (const m of NEW) assert.ok(!modelPool({}).includes(m) && !optInModels({}).includes(m));
  // Every value the random source can give draws a pool model (each company's every model reached).
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) {
    const vals = [i / 40, j / 40, (i + j) / 80, (i * 7 % 40) / 40, (j * 3 % 40) / 40, 0.5];
    let k = 0;
    for (const m of choosePanel("rotate", 3, modelPool({}), () => vals[k++ % vals.length], allowedModels({})).models) seen.add(m);
  }
  assert.deepEqual([...seen].sort(), [...modelPool({})].sort(), "every pool model can be drawn, and nothing else");
  // Defaults: the tiers' own models with no settings and with the shipped ones.
  for (const env of [{}, SHIPPED]) {
    for (const m of reviewModels("review", env)) assert.ok(!NEW.includes(m), `${m} is a review default`);
    assert.deepEqual(reviewModels("review-3", env), [OPUS, SOL, NEON], "review-3's default is the one exception, by the code's own list");
  }
  for (const tier of ["judge", "judge-2"] as const) for (const m of defaultJudgeModels({ ...SHIPPED }, tier)) assert.ok(!NEW.includes(m), `${m} is a ${tier} default`);
});

// ---------- 2.0's point 3: the settings checked at start ----------

test("new models: each bad setting is a problem that names its entry", () => {
  const p = (env: Record<string, string>) => newModelsProblems(env).join(" | ");
  // a company with no model in the pool
  assert.match(p({ NEW_MODELS: "mistralai/mistral-next" }), /NEW_MODELS: mistralai\/mistral-next's company \(mistralai\) has no model in MODEL_POOL/);
  assert.match(p({ MODEL_POOL: [OPUS, LUNA].join(",") }), /NEW_MODELS: google\/gemini-4-carbon's company \(google\) has no model in MODEL_POOL/, "the default list, against a pool without Google");
  assert.equal(p({ MODEL_POOL: [OPUS, LUNA].join(","), NEW_MODELS: "" }), "", "and off, it's fine");
  // also in the pool (as set, or the code's default), or in the opt-in list
  assert.match(p({ MODEL_POOL: `${DEFAULT_MODEL_POOL},${NEON}` }), /MODEL_POOL gives google\/gemini-4-neon, a new model \(NEW_MODELS\): a new model is never drawn and never a default/);
  assert.match(p({ NEW_MODELS: ARGON }), /MODEL_POOL gives google\/gemini-4-argon, a new model/, "a model of the default pool listed as new");
  assert.match(p({ OPT_IN_MODELS: `${MISTRAL},${NEON}` }), /NEW_MODELS: google\/gemini-4-neon is also in OPT_IN_MODELS/);
  // no price row
  assert.match(p({ NEW_MODELS: "google/gemini-5-unpriced" }), /NEW_MODELS: google\/gemini-5-unpriced has no row in the price table/);
  // a default of any tier: each setting that picks default models, a list or a single model
  for (const key of ["REVIEW_3_MODELS", "ADVICE_3_MODELS", "PANEL_MODELS", "PANEL_2_MODELS", "PANEL_3_MODELS", "JUDGE_MODEL_POOL"])
    assert.match(p({ [key]: `${LUNA},${HYDROGEN}` }), new RegExp(`${key} gives google/gemini-4-hydrogen, a new model \\(NEW_MODELS\\)`), key);
  for (const key of ["REVIEW_MODEL", "JUDGE_MODEL"]) assert.match(p({ [key]: HYDROGEN }), new RegExp(`${key} gives google/gemini-4-hydrogen, a new model`), key);
  // ... and the code's own defaults count: a default reviewer or judge listed as new, with a pool that doesn't hold it
  assert.match(p({ MODEL_POOL: [OPUS, LUNA, ARGON].join(","), NEW_MODELS: SONNET }), /REVIEW_MODEL gives claude-sonnet-5-5, a new model/);
  // review-3's default may hold the new models of the code's own default panel, in any mix, and no other new model
  for (const ok of [[OPUS, SOL, NEON], [SONNET, SOL, ARGON], [OPUS, LUNA, NEON]]) assert.equal(p({ REVIEW_3_MODELS: ok.join(",") }), "", ok.join(","));
  assert.equal(p({ REVIEW_3_MODELS: [OPUS, SOL, CARBON].join(",") }), "REVIEW_3_MODELS gives google/gemini-4-carbon, a new model (NEW_MODELS): a new model is never drawn and never a default. Change REVIEW_3_MODELS, or take google/gemini-4-carbon out of NEW_MODELS once its trials are done.");
  assert.match(p({ REVIEW_3_MODELS: [OPUS, ASTRA, NEON].join(",") }), /^REVIEW_3_MODELS gives openai\/gpt-6-astra, a new model [^|]*$/);
  // ... spaces and a comma too many hide nothing, and spoil nothing
  for (const key of ["REVIEW_3_MODELS", "ADVICE_3_MODELS"]) assert.match(p({ [key]: ` ${OPUS} , ${ASTRA},${ARGON} ,` }), new RegExp(`^${key} gives openai/gpt-6-astra, a new model [^|]*$`), key);
  assert.equal(p({ REVIEW_3_MODELS: ` ${OPUS} , ${SOL}, ${NEON} ,` }), "");
  // ... and in fourth place it's named beside the model too many, not hidden by it
  assert.match(p({ REVIEW_3_MODELS: [OPUS, SOL, NEON, ASTRA].join(",") }), /^REVIEW_3_MODELS gives [^|]*: review-3 takes three models [^|]* \| REVIEW_3_MODELS gives openai\/gpt-6-astra, a new model [^|]*$/);
  for (const key of ["REVIEW_MODEL", "JUDGE_MODEL", "PANEL_2_MODELS", "PANEL_3_MODELS", "JUDGE_MODEL_POOL", "MODEL_POOL"]) assert.match(p({ [key]: key === "MODEL_POOL" ? `${DEFAULT_MODEL_POOL},${SOL}` : SOL }), new RegExp(`${key} gives openai/gpt-6-sol, a new model`), `${key}: the exception is review-3's alone`);
  assert.match(p({ MODEL_POOL: [OPUS, LUNA, ARGON].join(","), NEW_MODELS: HAIKU }), /JUDGE_MODEL gives claude-haiku-5-5, a new model/);
  assert.deepEqual(Object.keys(defaultModelsBySetting({})), ["MODEL_POOL", "REVIEW_MODEL", "REVIEW_3_MODELS", "REVIEW_3_PRO_MODELS", "REVIEW_5_MODELS", "ADVICE_3_MODELS", "JUDGE_MODEL", "PANEL_MODELS", "PANEL_2_MODELS", "PANEL_3_MODELS", "JUDGE_MODEL_POOL"]);
  // review-5's panel may hold a new model (his decision of Nov 27: Carbon is in its default), but it needs five companies
  assert.equal(p({}), "", "the shipped defaults, review-5's Carbon included, are fine");
  assert.equal(p({ REVIEW_5_MODELS: `claude-fable-5-2,${LUNA},${HYDROGEN},deepseek/deepseek-v4-pro-0813,${MISTRAL}` }), "", "another new model in review-5's five is fine too");
  assert.match(p({ REVIEW_5_MODELS: `claude-fable-5-2,${OPUS},${LUNA},${ARGON},${MISTRAL}` }), /REVIEW_5_MODELS gives .*: review-5 takes five models from five different companies/, "two from one company");
  assert.match(p({ REVIEW_5_MODELS: `${OPUS},${LUNA},${ARGON},${MISTRAL}` }), /review-5 takes five models from five different companies/, "only four");
  // a trialed judge that isn't new
  assert.match(p({ TRIALED_JUDGES: ARGON }), /TRIALED_JUDGES: google\/gemini-4-argon isn't in NEW_MODELS/);
  assert.equal(p({ TRIALED_JUDGES: NEON }), "");
  // several at once: every one is named
  const many = newModelsProblems({ ...SHIPPED, NEW_MODELS: `mistralai/mistral-next,${NEON}`, JUDGE_MODEL: NEON, TRIALED_JUDGES: ARGON });
  assert.deepEqual(many.map((x) => x.split(/[:,]| gives /)[0]), ["NEW_MODELS", "NEW_MODELS", "JUDGE_MODEL", "TRIALED_JUDGES"], many.join(" | "));
});

routeTest("new models: a bad setting stops the service on every route with the entry named, and /health says why", async () => {
  const bad = { ...keys, ...SHIPPED, JUDGE_MODEL_POOL: [LUNA, ARGON, FLASH, NEON].join(",") };
  for (const path of ["/", "/reviewers", "/judge", "/llms.txt", "/review", "/matches"]) {
    const res = await app.fetch(new Request(`https://x${path}`, path === "/review" || path === "/matches" ? { method: "POST", body: "{}" } : {}), bad, ctx);
    assert.equal(res.status, 503, path);
    const body = await res.json();
    assert.match(body.error, /settings have a problem.*Nothing was charged/);
    assert.deepEqual(body.settings_problems, ["JUDGE_MODEL_POOL gives google/gemini-4-neon, a new model (NEW_MODELS): a new model is never drawn and never a default. Change JUDGE_MODEL_POOL, or take google/gemini-4-neon out of NEW_MODELS once its trials are done."]);
  }
  const health = await app.fetch(new Request("https://x/health"), bad, ctx);
  assert.equal(health.status, 503);
  const h = await health.json();
  assert.equal(h.ok, false);
  assert.equal(h.status, "down");
  assert.equal(h.checks.settings, "problem");
  assert.match(h.settings_problems[0], /^JUDGE_MODEL_POOL gives google\/gemini-4-neon/);
  // The control: the same settings without the bad entry serve, and /health shows the check as ok.
  const good = { ...keys, ...SHIPPED };
  assert.equal((await app.fetch(new Request("https://x/reviewers"), good, ctx)).status, 200);
  const ok = await (await app.fetch(new Request("https://x/health"), good, ctx)).json();
  assert.equal(ok.checks.settings, "ok");
  assert.equal(ok.settings_problems, undefined);
});

// ---------- 2.0's point 2: judging off by construction ----------

function mem() {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); }, async setAlarm() {}, async deleteAlarm() {}, async getAlarm() { return null; } } };
}
function ns<T extends { fetch(r: Request): Promise<Response> }>(make: () => T) {
  const objs = new Map<string, T>();
  return { objs, idFromName: (x: string) => x, get: (id: string) => ({ fetch: async (u: string, i?: RequestInit) => { if (!objs.has(id)) objs.set(id, make()); return objs.get(id)!.fetch(new Request(u, i)); } }) };
}
function world(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  const env: any = { ...keys, ANTHROPIC_API_KEY: "a", OPENROUTER_API_KEY: "o", ...SHIPPED, HEALTH: ns(() => new Health(mem() as any)), ...extra };
  const rooms = new Map<string, MatchRoom>();
  const call = async (id: string, action: string, body?: unknown) => {
    const room = rooms.get(id) ?? (rooms.set(id, new MatchRoom(mem() as any, env)), rooms.get(id)!);
    room.m = undefined;
    const res = await room.fetch(new Request(`https://match/${action}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as any };
  };
  return { env, call };
}
const create = (w: ReturnType<typeof world>, input: Record<string, unknown>) => {
  const id = randomToken(12);
  return w.call(id, "create", { id, input: { seats: ["alpha", "beta"], rules: "Pick the cheaper plan; if equal, the faster one.", ...input } }).then((r) => ({ id, ...r }));
};
const committed = (body: any): string[] => (body.match?.judge ?? body.judge)?.panel?.map((p: any) => p.model) ?? [(body.match?.judge ?? body.judge)?.model];

test("new models: none may judge, named or drawn, in any panel form; the judges' lists leave them out", async () => {
  for (const env of [{}, SHIPPED, { CLAUDE_JUDGES_ENABLED: "true" }]) {
    for (const m of NEW) {
      assert.ok(newUntrialed(env, m), m);
      assert.ok(!judgePool(env).includes(m) && !judgeAllowed(env).includes(m), `${m} offered as a judge`);
    }
  }
  const w = world();
  const forms: Record<string, unknown>[] = [
    { tier: "judge-2", panel: [LUNA, NEON] },
    { tier: "judge-2", panel: [[LUNA, ARGON], [LUNA, CARBON]] },
    { tier: "judge-3", panel: [LUNA, HYDROGEN, MISTRAL] },
    { tier: "judge-3", panel: { picks: { alpha: LUNA, beta: FLASH38 } } },
  ];
  for (const input of forms) {
    const c = await create(w, input);
    assert.equal(c.status, 400, JSON.stringify(input));
    assert.match(c.body.error, /Not in the approved model pool: google\/gemini-(4-neon|4-carbon|4-hydrogen|3\.8-flash)/, JSON.stringify(c.body));
  }
  // Drawn: the candidates of a judge draw are the judge pool, which holds no new model (checked on the candidate list).
  for (let i = 0; i < 20; i++) {
    const c = await create(w, { tier: "judge-2", panel: "rotate" });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const pool = (c.body.match?.judge ?? c.body.judge).panel_selection.pool;
    assert.deepEqual(pool, [LUNA, ARGON, FLASH]);
    assert.ok(committed(c.body).every((m) => !NEW.includes(m)));
  }
});

test("new models: one judges only once TRIALED_JUDGES lists it, and then only while its price is at or under the judge pool's dearest", async () => {
  assert.deepEqual(trialedJudges({}), []);
  assert.deepEqual(trialedJudges({ TRIALED_JUDGES: `${HYDROGEN}, ${NEON}` }), [HYDROGEN, NEON]);
  const env = { ...SHIPPED, TRIALED_JUDGES: HYDROGEN };
  assert.ok(!newUntrialed(env, HYDROGEN) && newUntrialed(env, NEON));
  assert.ok(judgeAllowed(env).includes(HYDROGEN), "a trialed new model may be named");
  assert.ok(!judgePool(env).includes(HYDROGEN), "and still isn't drawn");
  assert.ok(!judgeAllowed(env).includes(NEON));
  const w = world({ TRIALED_JUDGES: `${HYDROGEN},${NEON}` });
  const ok = await create(w, { tier: "judge-2", panel: [LUNA, HYDROGEN] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual(committed(ok.body), [LUNA, HYDROGEN]);
  // Neon ($3 / $15) is above the judge pool's dearest today (Argon, $2 / $10) and at or under it from Dec 1 ($4 / $20).
  const dear = await atTime(NOV_24, () => create(w, { tier: "judge-2", panel: [LUNA, NEON] }));
  assert.equal(dear.status, 400, JSON.stringify(dear.body));
  assert.match(dear.body.error, /google\/gemini-4-neon isn't taken on judge-2 for now: its price \(\$3 \/ \$15 per million tokens \(input \/ output\)\) is above the dearest model this tier already takes \(\$2 \/ \$10\)/);
  const later = await atTime(DEC_1, () => create(w, { tier: "judge-2", panel: [LUNA, NEON] }));
  assert.equal(later.status, 201, JSON.stringify(later.body));
  // Every named model is checked, not only a drawn set: agreed sets with one too-dear judge are refused every time
  // (30 tries: a check of the drawn set alone would let about half of them through).
  for (let i = 0; i < 30; i++) {
    const sets = await atTime(NOV_24, () => create(w, { tier: "judge-2", panel: [[LUNA, ARGON], [LUNA, NEON]] }));
    assert.equal(sets.status, 400, JSON.stringify(sets.body));
    assert.match(sets.body.error, /google\/gemini-4-neon isn't taken on judge-2 for now/);
  }
  // A default that names an untrialed new model can't be reached (the settings check stops the service); the tier's own
  // rule closes it too.
  assert.match(String(judgeTierClosed({ ...SHIPPED, JUDGE_MODEL: NEON }, "judge")), /hasn't passed its judge trial/);
  assert.equal(judgeTierClosed({ ...SHIPPED, JUDGE_MODEL: NEON, TRIALED_JUDGES: NEON }, "judge"), null);
});

// ---------- 2.0's point 1: the money path ----------

test("the price table: well formed, every pool and new model priced today, and each dated change applies from its day", async () => {
  assert.deepEqual(priceTableProblems(), []);
  assert.deepEqual(priceTableProblems({ x: [{ from: "2026-13-01", in: 1, out: 1, source: "s" }, { from: "2026-01-01", in: 0, out: 1, source: "" }] }).length, 4);
  for (const m of [...modelPool({}).filter((x) => x !== HAIKU), ...NEW]) {
    assert.ok(hasPriceRows(m), `${m} has no price row`);
    assert.ok(priceOn(m, NOV_24), `${m} has no price today`);
  }
  assert.equal(priceOn("nobody/unknown", NOV_24), null);
  assert.equal(priceOn(CARBON, at("2026-11-09T23:59:59Z")), null, "before a model's first row it has no price");
  for (const m of [ARGON, CARBON]) {
    assert.deepEqual([priceOn(m, at("2026-11-30T23:59:59Z"))!.in, priceOn(m, at("2026-11-30T23:59:59Z"))!.out], [2, 10], m);
    assert.deepEqual([priceOn(m, DEC_1)!.in, priceOn(m, DEC_1)!.out], [4, 20], m);
  }
  for (const m of [FLASH, FLASH38]) {
    assert.deepEqual([priceOn(m, at("2026-12-31T23:59:59Z"))!.in, priceOn(m, at("2026-12-31T23:59:59Z"))!.out], [0.75, 3.75], m);
    assert.deepEqual([priceOn(m, JAN_1)!.in, priceOn(m, JAN_1)!.out], [1.5, 7.5], m);
  }
  assert.deepEqual([priceOn(NEON, DEC_1)!.in, priceOn(NEON, DEC_1)!.out], [3, 15]);
  assert.deepEqual([priceOn(HYDROGEN, DEC_1)!.in, priceOn(HYDROGEN, DEC_1)!.out], [1.5, 7.5]);
  // an announced end with no next price: unpriced from that day
  await withPrice("google/stand-in", [{ from: "2026-11-01", until: "2026-12-01", in: 1, out: 5, source: "test" }], () => {
    assert.ok(priceOn("google/stand-in", at("2026-11-30T23:59:59Z")));
    assert.equal(priceOn("google/stand-in", DEC_1), null);
  });
  // and a later row's announced end doesn't bring an older row back: unpriced, never the old price (so a new model is refused)
  await withPrice("google/stand-in", [{ from: "2026-10-01", in: 1, out: 5, source: "test" }, { from: "2026-11-01", until: "2026-12-01", in: 2, out: 10, source: "test" }], () => {
    assert.equal(priceOn("google/stand-in", at("2026-10-31T23:59:59Z"))!.in, 1);
    assert.equal(priceOn("google/stand-in", at("2026-11-30T23:59:59Z"))!.in, 2);
    assert.equal(priceOn("google/stand-in", DEC_1), null);
    assert.match(newModelPriceProblem({ NEW_MODELS: "google/stand-in" }, "google/stand-in", "review-3", DEC_1)!, /no recorded price for today/);
    assert.equal(newModelPriceProblem({ NEW_MODELS: "google/stand-in" }, "google/stand-in", "review-3", at("2026-11-30T23:59:59Z")), null);
  });
  // rows out of order (the table's own check refuses them; priceOn doesn't lean on it): still the latest row that has started
  await withPrice("google/stand-in", [{ from: "2026-11-01", in: 2, out: 10, source: "test" }, { from: "2026-10-01", in: 1, out: 5, source: "test" }], () => {
    assert.equal(priceOn("google/stand-in", at("2026-11-30T23:59:59Z"))!.in, 2);
    assert.equal(priceOn("google/stand-in", at("2026-10-31T23:59:59Z"))!.in, 1);
  });
});

test("the money rule on review and review-3: a new model is taken while its price is at or under the dearest pool model, on the day", async () => {
  // Today every new model but Astra passes; on Dec 1 Carbon costs what Opus does ($4 / $20) and still passes.
  for (const t of [NOV_24, DEC_1, JAN_1]) for (const m of NEW_COVERED) assert.equal(newModelPriceProblem({}, m, "review-3", t), null, `${m} at ${new Date(t).toISOString()}`);
  // Astra ($10 / $50) is above Opus, so the cover rule alone would refuse it (on review, it still does) ...
  for (const t of [NOV_24, DEC_1]) assert.match(String(newModelPriceProblem({}, ASTRA, "review-3", t)), /above the dearest model this tier already takes/);
  await assert.rejects(reviewCommitment("review", OPEN, [ASTRA], undefined, 0, NOV_24), /openai\/gpt-6-astra isn't taken on review for now: its price/);
  // ... but on review-3 a model priced above Opus pays its own way at review-3's plus price (his 17:16 Nov 28), for anyone.
  assert.deepEqual((await reviewCommitment("review-3", OPEN, [OPUS, ASTRA, ARGON], undefined, 0, NOV_24)).models, [OPUS, ASTRA, ARGON]);
  assert.equal(reviewPriceBand("review-3", [OPUS, ASTRA, ARGON], NOV_24), "plus");
  assert.deepEqual((await reviewCommitment("review-3", OPEN, [OPUS, ASTRA, ARGON], undefined, 0, NOV_24, TEAM_CALL)).models, [OPUS, ASTRA, ARGON]);
  // A model that isn't new is never refused here, priced or not.
  for (const m of [OPUS, HAIKU, MISTRAL, "nobody/unknown"]) assert.equal(newModelPriceProblem({}, m, "review", NOV_24), null, m);
  // A stand-in above Opus on output only, on input only, and on both: refused before payment, with the reason.
  const DEAR = "google/stand-in-dear";
  for (const [i, o] of [[4, 25], [5, 20], [5, 25]]) {
    await withPrice(DEAR, [{ from: "2026-11-01", in: i, out: o, source: "test" }], async () => {
      const env = { ...OPEN, NEW_MODELS: DEAR };
      assert.deepEqual(newModelsProblems(env), []);
      assert.match(String(newModelPriceProblem(env, DEAR, "review-3", NOV_24)), new RegExp(`its price \\(\\$${i} / \\$${o} per million tokens \\(input / output\\)\\) is above the dearest model this tier already takes \\(\\$4 / \\$20\\)`));
      // on review-3 it's priced above Opus, so it's taken as the one such model at the plus price (his 17:16 Nov 28)
      assert.deepEqual((await reviewCommitment("review-3", env, [OPUS, LUNA, DEAR], undefined, 0, NOV_24)).models, [OPUS, LUNA, DEAR]);
      assert.equal(reviewPriceBand("review-3", [OPUS, LUNA, DEAR], NOV_24), "plus");
      await assert.rejects(reviewCommitment("review", env, [DEAR], undefined, 0, NOV_24), /isn't taken on review for now/);
    });
  }
  // On the day: a stand-in at $2 / $10 that doubles to $5 / $25 is taken the day before and refused from its day.
  const RISES = "google/stand-in-rises";
  await withPrice(RISES, [{ from: "2026-11-01", in: 2, out: 10, source: "test" }, { from: "2026-12-01", in: 5, out: 25, source: "test" }], async () => {
    const env = { ...OPEN, NEW_MODELS: RISES };
    assert.deepEqual((await reviewCommitment("review", env, [RISES], undefined, 0, at("2026-11-30T23:59:59Z"))).models, [RISES]);
    await assert.rejects(reviewCommitment("review", env, [RISES], undefined, 0, DEC_1), /isn't taken on review for now: its price \(\$5 \/ \$25/);
    // A team-allowance call skips the money rule (his 07:05 Nov 28: team-only until there's a better price; before, it bound
    // the team too). The rule still binds every named model of a public call, not only a drawn set.
    assert.deepEqual((await reviewCommitment("review", { NEW_MODELS: RISES }, [RISES], undefined, 0, DEC_1, TEAM_CALL)).models, [RISES]);
    // On review-3 from Dec 1 it's priced above Opus, so an agreed set naming it is charged the plus price whichever set
    // is drawn (every named model counts, so the price is known before payment).
    for (const r of [0, 0.99]) {
      assert.equal((await reviewCommitment("review-3", env, [[OPUS, LUNA, ARGON], [OPUS, LUNA, RISES]], () => r, 0, DEC_1)).models.length, 3);
      assert.equal(reviewPriceBand("review-3", [[OPUS, LUNA, ARGON], [OPUS, LUNA, RISES]], DEC_1), "plus");
    }
    assert.equal(reviewPriceBand("review-3", [[OPUS, LUNA, ARGON], [OPUS, LUNA, RISES]], at("2026-11-30T12:00:00Z")), "standard");
  });
  // No price that day: refused (an unknown cost is never taken).
  await withPrice(RISES, [{ from: "2026-11-01", until: "2026-12-01", in: 2, out: 10, source: "test" }], async () => {
    assert.match(String(newModelPriceProblem({ NEW_MODELS: RISES }, RISES, "review", DEC_1)), /has no recorded price for today/);
  });
  // The comparison is against the pool as set: with a pool whose dearest is Sonnet ($2 / $10), Neon ($3 / $15) is refused.
  const cheapPool = { MODEL_POOL: [SONNET, LUNA, FLASH].join(",") };
  assert.match(String(newModelPriceProblem(cheapPool, NEON, "review-3", NOV_24)), /above the dearest model this tier already takes \(\$2 \/ \$10\)/);
  assert.equal(newModelPriceProblem(cheapPool, HYDROGEN, "review-3", NOV_24), null);
  // One model must cover both prices (1.0's F1): with a pool of $4 / $10 and $1 / $20, a new model at $3 / $15 or at
  // $4 / $20 is dearer than each of them at every mix of input and output, though under the two maxima.
  await withPrice("google/pool-a", [{ from: "2026-11-01", in: 4, out: 10, source: "test" }], () =>
    withPrice("google/pool-b", [{ from: "2026-11-01", in: 1, out: 20, source: "test" }], () =>
      withPrice("google/new-n", [{ from: "2026-11-01", in: 3, out: 15, source: "test" }, { from: "2026-11-10", in: 4, out: 20, source: "test" }, { from: "2026-11-20", in: 4, out: 10, source: "test" }, { from: "2026-11-22", in: 1, out: 20, source: "test" }, { from: "2026-11-23", in: 1, out: 10, source: "test" }], () => {
        const env = { MODEL_POOL: "google/pool-a,google/pool-b", NEW_MODELS: "google/new-n" };
        const why = (d: string) => newModelPriceProblem(env, "google/new-n", "review", at(d));
        assert.match(String(why("2026-11-05T00:00:00Z")), /its price \(\$3 \/ \$15 per million tokens \(input \/ output\)\) is above each of the dearest models this tier already takes \(\$4 \/ \$10, \$1 \/ \$20\)\.$/);
        assert.match(String(why("2026-11-15T00:00:00Z")), /its price \(\$4 \/ \$20 .* is above each of the dearest models this tier already takes \(\$4 \/ \$10, \$1 \/ \$20\)/);
        assert.equal(why("2026-11-21T00:00:00Z"), null, "at pool-a's own price");
        assert.equal(why("2026-11-22T12:00:00Z"), null, "at pool-b's own price");
        assert.equal(why("2026-11-24T00:00:00Z"), null, "under both");
      })));
  // A pool with no priced model at all: nothing to compare with, so refused.
  assert.match(String(newModelPriceProblem({ MODEL_POOL: "google/unpriced-a" }, NEON, "review", NOV_24)), /no model of the pool has a recorded price/);
});

test("the money rule compares a new model with what this request can take: on a long input a light model's price doesn't cover it (the paid review's finding)", async () => {
  // A pool whose dearest model is a light one. A short input may take it, so its price covers the new model. A long input
  // can't (light models are left out of long reviews), and the new model is then dearer than every model it could name.
  const LIGHT = "google/pool-light";
  await withPrice(LIGHT, [{ from: "2026-11-01", in: 9, out: 45, source: "test" }], () =>
    withPrice("google/new-n", [{ from: "2026-11-01", in: 3, out: 15, source: "test" }], async () => {
      const env = { ...OPEN, MODEL_POOL: `${LIGHT},${SONNET},${LUNA}`, LIGHT_REVIEW_MODELS: LIGHT, LONG_REVIEW_CHARS: "6000", NEW_MODELS: "google/new-n" };
      const panel = [SONNET, LUNA, "google/new-n"];
      assert.deepEqual((await reviewCommitment("review-3", env, panel, undefined, 6000, NOV_24)).models, panel, "a short input: the light model's price covers it");
      await assert.rejects(
        reviewCommitment("review-3", env, panel, undefined, 6001, NOV_24),
        /google\/new-n isn't taken on review-3 for now: its price \(\$3 \/ \$15 per million tokens \(input \/ output\)\) is above the dearest model this tier already takes \(\$2 \/ \$10\)\.$/,
      );
      await assert.rejects(reviewCommitment("review", env, ["google/new-n"], undefined, 6001, NOV_24), /google\/new-n isn't taken on review for now: its price/);
      // A pool whose dearest model isn't a light one: a long input changes nothing.
      const env2 = { ...env, MODEL_POOL: `${OPUS},${SONNET},${LUNA},${HAIKU}`, LIGHT_REVIEW_MODELS: HAIKU };
      assert.deepEqual((await reviewCommitment("review-3", env2, panel, undefined, 12000, NOV_24)).models, panel);
    }));
});

routeTest("new models: the routes list them (GET /reviewers and GET /judge), each list in its own field", async () => {
  const env = { ...keys, ...SHIPPED };
  const r = await (await app.fetch(new Request("https://x/reviewers"), env, ctx)).json();
  assert.deepEqual(r.new_models, NEW);
  assert.equal(r.new_models_open, false, "shipped switched off");
  assert.match(r.new_models_note, /While new_models_open is false they aren't offered yet: the service is trying them first, and a request that names one is refused before payment \(the ones on the default panel of review-3, review-3-pro or review-5 are the exception on that tier: naming one is taken as the default is\)/);
  assert.match(r.new_models_note, /On review and review-3 they're never drawn by "rotate", and never a default except where the service decided it after its own trials \(tiers\["review-3"\]\.models gives review-3's default panel; review-5 has its own default and "rotate" pool, which tiers\["review-5"\] gives\); they don't compare positions in a match until they pass a trial for it, and aren't taken on the multi-part tiers/);
  assert.equal((await (await app.fetch(new Request("https://x/reviewers"), { ...env, ...OPEN }, ctx)).json()).new_models_open, true);
  for (const m of NEW) assert.ok(!r.model_pool.includes(m) && !r.opt_in_models.includes(m), `${m} in another list`);
  assert.deepEqual(r.opt_in_models, optInModels({}), "opt_in_models keeps its form");
  const j = await (await app.fetch(new Request("https://x/judge"), env, ctx)).json();
  assert.deepEqual(j.new_models, [], "no new model has passed a judge trial");
  assert.match(j.new_models_note, /passed a trial as an evaluator: only they may compare positions/);
  for (const m of NEW) assert.ok(!j.model_pool.includes(m) && !j.opt_in_models.includes(m));
  const trialed = await (await app.fetch(new Request("https://x/judge"), { ...env, TRIALED_JUDGES: HYDROGEN }, ctx)).json();
  assert.deepEqual(trialed.new_models, [HYDROGEN]);
  assert.ok(!trialed.opt_in_models.includes(HYDROGEN) && !trialed.model_pool.includes(HYDROGEN));
  const off = await (await app.fetch(new Request("https://x/reviewers"), { ...env, NEW_MODELS: "" }, ctx)).json();
  assert.deepEqual(off.new_models, []);
});

// ---------- shipped switched off: the routes ----------

/** A whole service for route tests, as in routes.test.ts: fake AI answers, no payments, its own storage. */
function memFull() {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list(o: { prefix?: string } = {}) { return new Map([...d.keys()].filter((k) => k.startsWith(o.prefix ?? "")).sort().map((k) => [k, structuredClone(d.get(k))])); }, async deleteAll() { d.clear(); }, async setAlarm() {} } };
}
const TEAM_TOKEN = "t".repeat(40);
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
const post = async (e: any, path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
const asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };
const WORK = { task: "Add 2 and 2 and give only the number.", output: "4" };

routeTest("shipped switched off, on the routes: a public or free request naming a new model is refused before anything runs; a team-allowance call runs it; the switch opens it", async () => {
  const off = service();
  // Public, paid route: refused before payment and before any AI call, with the reason.
  for (const [path, panel] of [["/review", [NEON]], ["/review-3", [OPUS, LUNA, CARBON]], ["/review-3", [[OPUS, LUNA, ARGON], [OPUS, LUNA, HYDROGEN]]]] as const) {
    const r = await post(off, path, { ...WORK, panel });
    assert.equal(r.status, 400, `${path}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.error, /new model that isn't open yet: the service is trying it first\. GET \/reviewers lists new_models and says when they open\. Nothing was charged\.$/);
  }
  // Free route: the same, and the free review isn't used up.
  const free = await post(off, "/free/review", { ...WORK, panel: [NEON] });
  assert.equal(free.status, 400, JSON.stringify(free.body));
  assert.match(free.body.error, /google\/gemini-4-neon is a new model that isn't open yet.* Your free review wasn't used\.$/);
  // The hosted MCP server's route follows the public rule too (it's off here: no INTERNAL_TOKEN), so nothing to name.
  // The same service still serves requests that name none.
  assert.equal((await post(off, "/review", WORK)).status, 200);
  // A team-allowance call: it runs, the new model sits where it was named, and the receipt says so.
  for (const m of NEW) {
    const t = await post(off, "/team/review-3", { ...WORK, panel: trio(m) }, asTeam);
    assert.equal(t.status, 200, `${m}: ${JSON.stringify(t.body).slice(0, 300)}`);
    assert.deepEqual(t.body.receipt.payload.reviewers.models, trio(m));
    assert.equal(t.body.receipt.payload.funding, "team");
    assert.equal(t.body.receipt.payload.votes[2].model, m);
  }
  const solo = await post(off, "/team/review", { ...WORK, panel: [HYDROGEN] }, asTeam);
  assert.equal(solo.status, 200, JSON.stringify(solo.body).slice(0, 300));
  assert.deepEqual(solo.body.receipt.payload.reviewers.models, [HYDROGEN]);
  // A team token that doesn't match never opens it (401, as for any team call).
  assert.equal((await post(off, "/team/review", { ...WORK, panel: [NEON] }, { "x-team-token": "x".repeat(40), "x-team-member": "5.0" })).status, 401);
  // The team's multi-part routes take the live cost test's seats (his "yes to plan edfc3553fcc4", Nov 29: Neon is one)
  // and refuse any other new model, as anyone's do.
  const pieces = [{ text: "piece one" }, { text: "piece two" }];
  const trial = await post(service({ MULTI_PART_ENABLED: "true" }), "/team/review-3x2", { task: WORK.task, pieces, panel: [SONNET, LUNA, NEON] }, asTeam);
  assert.equal(trial.status, 200, JSON.stringify(trial.body).slice(0, 300));
  const multi = await post(service({ MULTI_PART_ENABLED: "true" }), "/team/review-3x2", { task: WORK.task, pieces, panel: [SONNET, LUNA, HYDROGEN] }, asTeam);
  assert.equal(multi.status, 400, JSON.stringify(multi.body).slice(0, 300));
  assert.match(multi.body.error, /Not eligible for multi-part reviews: google\/gemini-4-hydrogen/);
  // Switched on (its own deploy): the public and the free routes take it.
  const on = service(OPEN);
  const open = await post(on, "/review-3", { ...WORK, panel: [OPUS, LUNA, NEON] });
  assert.equal(open.status, 200, JSON.stringify(open.body).slice(0, 300));
  assert.deepEqual(open.body.receipt.payload.reviewers.models, [OPUS, LUNA, NEON]);
  assert.equal((await post(on, "/free/review", { ...WORK, panel: [HYDROGEN] })).status, 200);
  // "TRUE" isn't "true": still off.
  assert.equal((await post(service({ NEW_MODELS_ENABLED: "TRUE" }), "/review", { ...WORK, panel: [NEON] })).status, 400);
});

// ---------- which reviewers a free single review takes ----------
// Each free review counts the same against the day's budget, whoever answers. So a free single review takes the tier's
// usual reviewer (Sonnet, $2 / $10), or one that costs no more than it that day.

const DEC_29 = at("2026-12-29T12:00:00Z"), JAN_2 = at("2027-01-02T12:00:00Z");
const DEARER_THAN_SONNET = [OPUS, ARGON, NEON, CARBON, ASTRA, KIMI];

test("a free single review takes no reviewer that costs more than the usual one; every model that can be named has a price", async () => {
  for (const t of [DEC_29, JAN_2]) {
    for (const m of allowedModels({})) {
      assert.ok(priceOn(m, t), `${m} has no price: a free review would refuse it for that alone; add its row to src/prices.ts`);
      assert.equal(freeReviewTakes({}, m, t), !DEARER_THAN_SONNET.includes(m), m);
    }
  }
  // It follows the prices: Argon cost what Sonnet does until Dec 1. A dearer input or a dearer output alone is enough.
  assert.deepEqual([freeReviewTakes({}, ARGON, NOV_30_LAST), freeReviewTakes({}, ARGON, DEC_1)], [true, false]);
  for (const [row, takes] of [[{ in: 2, out: 10 }, true], [{ in: 2.1, out: 1 }, false], [{ in: 0.1, out: 10.1 }, false]] as const)
    await withPrice("x/stand-in", [{ from: "2026-11-01", ...row, source: "test" }], () => assert.equal(freeReviewTakes({}, "x/stand-in", DEC_1), takes, JSON.stringify(row)));
  assert.equal(freeReviewTakes({}, "x/stand-in", DEC_1), false, "a model with no price isn't taken");
  // Another usual reviewer moves the line; one with no price is the only one taken.
  assert.deepEqual([OPUS, CARBON, ASTRA].map((m) => freeReviewTakes({ REVIEW_MODEL: OPUS }, m, DEC_1)), [true, true, false]);
  assert.deepEqual(["x/unpriced", LUNA].map((m) => freeReviewTakes({ REVIEW_MODEL: "x/unpriced" }, m, DEC_1)), [true, false]);
});

test("a free single review: a named reviewer that costs more is refused, in a list, a set or a pick; rotate draws without them; paid, team and review-3 don't change", async () => {
  // The draw is fixed on the first set, so a refusal can't depend on which set is drawn.
  const free = (panel?: any, tier: any = "review", chars = 100) => reviewCommitment(tier, OPEN, panel, () => 0, chars, JAN_2, { free: true });
  for (const panel of [[OPUS], [[SONNET], [OPUS]], [NEON]])
    await assert.rejects(free(panel), (e: any) => /^A free single review takes no reviewer that costs more than its usual one \(claude-sonnet-5-5\), so not (claude-opus-5-5|google\/gemini-4-neon)\. GET \/reviewers/.test(e.message));
  await assert.rejects(free(["someone/else"]), (e: any) => !/free single review/.test(e.message), "a model the service doesn't know gets the usual refusal");
  await assert.rejects(reviewCommitment("review", {}, [NEON], undefined, 100, JAN_2, { free: true }), /isn't open yet/, "and a new model that isn't open yet gets its own");
  for (const m of allowedModels({}).filter((x) => !DEARER_THAN_SONNET.includes(x))) assert.deepEqual((await free([m])).models, [m]);
  assert.deepEqual((await free()).models, [SONNET]);
  const taken = modelPool({}).filter((m) => !DEARER_THAN_SONNET.includes(m));
  const draw = async (c: any, chars: number) => {
    const seen = new Set<string>();
    let x = 1;
    for (let i = 0; i < 200; i++) {
      const r = await reviewCommitment("review", OPEN, "rotate", () => (x = (x * 48271) % 2147483647) / 2147483647, chars, JAN_2, c);
      for (const m of r.models) seen.add(m);
      assert.deepEqual([...r.panel_selection!.pool!].sort(), (c.free ? taken : modelPool({})).filter((m) => chars < 7000 || m !== HAIKU).sort(), "the receipt says what was drawn from");
    }
    return [...seen].sort();
  };
  assert.deepEqual(await draw({ free: true }, 100), [...taken].sort());
  assert.deepEqual(await draw({ free: true }, 9000), taken.filter((m) => m !== HAIKU).sort());
  assert.deepEqual(await draw({}, 100), modelPool({}).sort(), "a paid one draws from the whole pool, as before");
  for (const c of [{}, { team: true }]) assert.deepEqual((await reviewCommitment("review", OPEN, [OPUS], undefined, 100, JAN_2, c)).models, [OPUS]);
  assert.deepEqual((await free([OPUS, LUNA, CARBON], "review-3")).models, [OPUS, LUNA, CARBON]);
});

routeTest("a free single review, on both free routes: a reviewer that costs more is refused before anything is used, and GET /reviewers, the front page, llms.txt and GET / say which ones are taken", async () => {
  const INTERNAL = "i".repeat(40);
  const e = service({ ...OPEN, INTERNAL_TOKEN: INTERNAL, EXT_FREE_DAILY_BUDGET_USD: "1.00" });
  for (const [path, headers] of [["/free/review", {}], ["/internal/free/review", { "x-internal-auth": INTERNAL, "x-caller-id": "someone" }]] as const) {
    for (const panel of [[OPUS], [CARBON], [[OPUS], [ARGON]]]) {
      const r = await post(e, path, { ...WORK, panel }, headers);
      assert.equal(r.status, 400, `${path} ${JSON.stringify(panel)}: ${JSON.stringify(r.body).slice(0, 200)}`);
      assert.match(r.body.error, /costs more than its usual one .* the paid review \(POST \/review\) takes the others too\. Your free review wasn't used\.$/);
    }
    for (let i = 1; i <= 3; i++) {
      const r = await post(e, path, { ...WORK, panel: i === 1 ? "rotate" : [HYDROGEN] }, headers);
      assert.deepEqual([r.status, r.body.free?.used_today], [200, i], `${path}: the refusals used none of the day's three`);
      assert.ok(!DEARER_THAN_SONNET.includes(r.body.receipt.payload.reviewers.models[0]));
    }
  }
  assert.equal((await post(e, "/review", { ...WORK, panel: [OPUS] })).status, 200, "the paid review takes it");
  // A model priced above Opus: the paid single review refuses it too, so the free refusal sends its caller to review-3.
  const astra = await post(e, "/free/review", { ...WORK, panel: [ASTRA] }, { "cf-connecting-ip": "203.0.113.8" });
  assert.match(astra.body.error, /so not openai\/gpt-6-astra\. .* takes those priced up to Opus's, and paid review-3 takes one priced above it, at its plus price\. Your free review wasn't used\.$/);
  assert.deepEqual([astra.status, (await post(e, "/review", { ...WORK, panel: [ASTRA] })).status, (await post(e, "/review-3", { ...WORK, panel: [ASTRA, SONNET, HYDROGEN] })).status], [400, 400, 200]);
  const page = async (path: string, env: any = e) => (await app.fetch(new Request(`https://x${path}`, { headers: { accept: path === "/" ? "text/html" : "*/*" } }), env, ctx)).text();
  const { free } = JSON.parse(await page("/reviewers"));
  assert.deepEqual(free.single_review_takes, allowedModels({}).filter((m) => !DEARER_THAN_SONNET.includes(m)));
  assert.match(free.reviewers, /^A free single review takes its usual reviewer \(claude-sonnet-5-5\) or one you name that costs no more/);
  const shut = JSON.parse(await page("/reviewers", service())).free.single_review_takes;
  assert.deepEqual(shut, free.single_review_takes.filter((m: string) => !NEW.includes(m)), "new models that aren't open yet aren't offered");
  assert.match(await page("/"), /A single free review takes the usual reviewer or one that costs no more/);
  assert.match(await page("/llms.txt"), /A free single review takes its usual reviewer or a named one that costs no more than it \(free\.single_review_takes at https:\/\/x\/reviewers\)/);
  const root = await (await app.fetch(new Request("https://x/", { headers: { accept: "application/json" } }), e, ctx)).text();
  assert.match(root, /A free single review takes its usual reviewer or a named one that costs no more than it/);
});

// ---------- the multi-part tiers ----------

test("new models: not taken on the multi-part tiers, by name or by MULTI_PART_OPT_IN, and never among their candidates", async () => {
  for (const who of ["review", "judge"] as const) {
    for (const env of [{}, { MULTI_PART_OPT_IN: NEW.join(",") }, { MULTI_PART_OPT_IN: NEW.join(","), TRIALED_JUDGES: NEW.join(","), CLAUDE_JUDGES_ENABLED: "true" }]) {
      const m = multiModels(env, who);
      for (const x of NEW) assert.ok(!m.eligible.includes(x) && !m.drawable.includes(x), `${who}: ${x} eligible`);
    }
  }
  for (const tier of MULTI_TIERS) {
    await assert.rejects(atTime(NOV_24, () => multiCommitment(tier, {}, [SONNET, LUNA, HYDROGEN])), /Not eligible for multi-part reviews: google\/gemini-4-hydrogen\..*new models aren't taken on these tiers until their live cost test/);
    await assert.rejects(atTime(NOV_24, () => multiCommitment(tier, { MULTI_PART_OPT_IN: NEON }, [[SONNET, LUNA, NEON]])), /Not eligible for multi-part reviews: google\/gemini-4-neon/);
  }
});

test("the multi-part reviews against their prices (his yes to MULTI-PRICES-v3, Dec 1): the old worst-case rule is dropped; with the drawn panel, what an agent can force stays under the standard price", () => {
  // His 15:16 Dec 1: "remove my rule and my involvement and recalculate off of most profitable, best for launch, and
  // least greedy"; 15:37 "best for launch". The worst case (every reviewer's whole answer room, twice) is no longer held
  // under the price; this records it, and checks that the drawn (standard) panel's forced case stays under the price.
  const price = (tier: (typeof MULTI_TIERS)[number]) => Number(MULTI_DEFAULT_PRICES[tier].replace("$", ""));
  const fmt = (x: number | null) => (x === null ? "unknown" : `$${x.toFixed(3)}`);
  const WITHOUT_ARGON = { MULTI_PART_EXCLUDE: `${OPUS},${ARGON}` };
  assert.deepEqual(MULTI_DEFAULT_PRICES, { "review-3x2": "$0.45", "review-3x3": "$0.60" });
  for (const tier of MULTI_TIERS) {
    assert.deepEqual(multiExcluded({}), [OPUS]);
    assert.deepEqual(multiModels({}).eligible, [SONNET, LUNA, ARGON, FLASH]);
    for (const t of [DEC_1, at("2026-12-31T23:59:59Z"), JAN_1]) {
      const { worst, forced } = multiReviewCostsUsd(tier, {}, t);
      assert.ok(worst !== null && worst > price(tier), `${tier} at ${new Date(t).toISOString()}: worst case ${fmt(worst)} (recorded: over the price)`);
      assert.ok(forced !== null && forced < price(tier), `${tier} at ${new Date(t).toISOString()}: what an agent can force with the drawn panel, ${fmt(forced)}, is not under $${price(tier)}`);
    }
  }
  // The numbers themselves. The worst cases are those worst-case-dec1.ts printed on Nov 21 (the same formula, then with
  // its own table), and COST-CHECK.md's of Oct 30; the forced case on Dec 1 is the $0.33 of $0.70 relayed that day.
  const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 0.0006, `${a} isn't ${b}`);
  // Presets (Nov 29) added 1,210 input tokens to the worst case (the preset paragraph, 325, and the longest focus, 885):
  // 0.586, 0.685, 0.794, 0.941, 0.456, 0.525 and 0.33 before them.
  near(multiReviewCostsUsd("review-3x2", {}, NOV_24).worst, 0.5963);
  near(multiReviewCostsUsd("review-3x3", {}, NOV_24).worst, 0.6947);
  near(multiReviewCostsUsd("review-3x2", {}, DEC_1).worst, 0.8091);
  near(multiReviewCostsUsd("review-3x3", {}, DEC_1).worst, 0.9555);
  near(multiReviewCostsUsd("review-3x2", WITHOUT_ARGON, DEC_1).worst, 0.4633);
  near(multiReviewCostsUsd("review-3x3", WITHOUT_ARGON, DEC_1).worst, 0.5317);
  near(multiReviewCostsUsd("review-3x3", {}, DEC_1).forced, 0.3372);
  assert.equal(MULTI_SYSTEM_PRESET.length - MULTI_SYSTEM.length, 325);
  assert.equal(multiReviewInputTokens("review-3x2"), 31_998 + 325 + LONGEST_FOCUS_CHARS);
  assert.equal(multiReviewInputTokens("review-3x3"), 43_998 + 325 + LONGEST_FOCUS_CHARS);
  // An unpriced model, or (for the forced case) one with no live-test answer, makes the cost unknown, never small.
  assert.equal(panelWorstCaseUsd([SONNET, "nobody/unknown"], 1000, NOV_24), null);
  assert.equal(panelForcedCaseUsd([SONNET, "nobody/unknown"], 1000, NOV_24), null);
  assert.equal(LIVE_TEST_LONGEST_ANSWERS[HYDROGEN], undefined);
  assert.equal(panelForcedCaseUsd([SONNET, HYDROGEN], 1000, NOV_24), null, "priced, but never run in the live cost test");
  assert.ok(panelWorstCaseUsd([SONNET, HYDROGEN], 1000, NOV_24)! > 0);
  // One seat per company, each company's dearest model: Opus over Sonnet, and Argon over Flash.
  const one = (m: string) => panelWorstCaseUsd([m], 10_000, NOV_24)!;
  assert.equal(panelWorstCaseUsd([OPUS, SONNET, ARGON, FLASH, LUNA], 10_000, NOV_24), one(OPUS) + one(ARGON) + one(LUNA));
  assert.ok(companyOf(OPUS) === companyOf(SONNET) && one(OPUS) > one(SONNET) && one(ARGON) > one(FLASH));
  // The forced case is one try at the longest live answer: for Sonnet, 10,000 in at $2 and 4,216 out at $10.
  near(panelForcedCaseUsd([SONNET], 10_000, NOV_24), (10_000 * 2 + 4_216 * 10) / 1e6);
  near(panelWorstCaseUsd([SONNET], 10_000, NOV_24), (2 * (10_000 * 2 + 12_000 * 10)) / 1e6);
});
