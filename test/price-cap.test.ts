// The price cap on OpenRouter calls (judge.ts OPENROUTER_MAX_PRICE): every model the service names has one, each call
// carries it as provider.max_price, and the multi-part tiers don't draw a model without one. A model the settings name
// without a cap stops the service (settings.ts priceCapProblems); callModel never sends one; a 404 names the cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OPENROUTER_MAX_PRICE, OPENROUTER_MAX_PRICE_FROM, PriceCapMissingError, callModel, openRouterMaxPrice, openRouterProvider, priceCapChecked, priceCapNote, runOneJudge, viaOpenRouter } from "../src/judge.ts";
import { DEFAULT_REVIEW_5_MODELS, runOneReviewer } from "../src/review.ts";
import { priceCapProblems } from "../src/settings.ts";
import { MultiClosedError, multi5Commitment, multiModels } from "../src/multipart.ts";
import { MODEL_PRICES } from "../src/prices.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FABLE = "claude-fable-5-2", GROK = "x-ai/grok-4.7", KIMI = "moonshotai/kimi-k3.1-pro", CARBON = "google/gemini-4-carbon";
const NEON = "google/gemini-4-neon", ARGON = "google/gemini-4-argon", FLASH = "google/gemini-3.7-flash", SOL = "openai/gpt-6-sol";
type Cap = { prompt: number; completion: number } | null;
/** Runs fn with some caps set (null: none), then puts the tables back. The caps that change on a day are taken out for these
 * models meanwhile: from that day on they win over the ones set here (the Flash models' do from Jan 1, 2027). */
async function withCaps(set: Record<string, Cap>, fn: () => unknown) {
  const saved = Object.fromEntries(Object.keys(set).map((m) => [m, m in OPENROUTER_MAX_PRICE ? OPENROUTER_MAX_PRICE[m] : undefined]));
  const dated = Object.keys(set).filter((m) => m in OPENROUTER_MAX_PRICE_FROM).map((m) => [m, OPENROUTER_MAX_PRICE_FROM[m]] as const);
  Object.assign(OPENROUTER_MAX_PRICE, set);
  for (const [m] of dated) delete OPENROUTER_MAX_PRICE_FROM[m];
  try {
    await fn();
  } finally {
    for (const [m, v] of Object.entries(saved)) {
      if (v === undefined) delete OPENROUTER_MAX_PRICE[m];
      else OPENROUTER_MAX_PRICE[m] = v as Cap;
    }
    for (const [m, rows] of dated) OPENROUTER_MAX_PRICE_FROM[m] = rows;
  }
}
/** Every "<company>/<model>" id the service's code and settings name. Two strings in the code have that shape but are
 * no model: a sample subject and the switch that turns judges off. */
function namedModels(): string[] {
  const text = [...fs.readdirSync(path.join(root, "src")).filter((f) => f.endsWith(".ts")).map((f) => fs.readFileSync(path.join(root, "src", f), "utf8")), fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8")].join("\n");
  const ids = new Set<string>();
  for (const m of text.matchAll(/["',]((?:openai|google|x-ai|moonshotai|deepseek|mistralai|z-ai|meta-llama|qwen|minimax|cohere|amazon|nvidia)\/[a-z0-9._-]+)(?=["',])/g)) ids.add(m[1]);
  for (const notModel of ["openai/subject"]) ids.delete(notModel);
  return [...ids].sort();
}

test("every OpenRouter model the code and settings name has a price cap", () => {
  const named = namedModels();
  assert.ok(named.length >= 17, `the scan found ${named.length} model ids`);
  const missing = named.filter((m) => viaOpenRouter(m) && !priceCapChecked(m));
  assert.deepEqual(missing, [], "each needs a row in OPENROUTER_MAX_PRICE");
});

test("each cap is a positive price per million tokens, and the rows match the listings' standard prices times 1.5", () => {
  for (const [m, c] of Object.entries(OPENROUTER_MAX_PRICE)) {
    assert.ok(c && c.prompt > 0 && c.completion > 0, m);
    assert.ok(c!.completion >= c!.prompt, `${m}: an answer costs at least what the question does`);
  }
  assert.deepEqual(OPENROUTER_MAX_PRICE[GROK], { prompt: 3, completion: 9 }, "xAI's standard $2 / $6, times 1.5");
  assert.deepEqual(OPENROUTER_MAX_PRICE[KIMI], { prompt: 3, completion: 15 }, "Moonshot AI's standard $2 / $10, times 1.5");
  assert.deepEqual(OPENROUTER_MAX_PRICE[CARBON], { prompt: 6, completion: 30 }, "Google's standard $4 / $20, times 1.5");
});

test("no cap sits under the model's own price on any day prices.ts names: a cap below it leaves no ordinary host", () => {
  // Argon's cap was set from its flex tier's $2 / $10 while its standard price was $4 / $20 from Dec 1, 2026, and every
  // live call found no host (OpenRouter's 404, "No endpoints found that satisfy the max price"). This keeps that from
  // coming back, and keeps the caps ahead of the price changes the table already names (Flash on Jan 1, 2027).
  const low: string[] = [];
  for (const [m, rows] of Object.entries(MODEL_PRICES)) {
    if (!viaOpenRouter(m) || !(m in OPENROUTER_MAX_PRICE)) continue;
    for (const r of rows) {
      const at = Date.parse(`${r.from}T00:00:00Z`);
      for (const when of [at, Math.max(at, Date.now())]) {
        if (r.until && when >= Date.parse(`${r.until}T00:00:00Z`)) continue;
        const later = rows.find((x) => x.from > r.from && Date.parse(`${x.from}T00:00:00Z`) <= when);
        if (later) continue;
        const c = openRouterMaxPrice(m, when);
        if (!c || c.prompt < r.in || c.completion < r.out) low.push(`${m} on ${new Date(when).toISOString().slice(0, 10)}: cap ${c ? `$${c.prompt} / $${c.completion}` : "none"} under the price $${r.in} / $${r.out}`);
      }
    }
  }
  assert.deepEqual(low, []);
  assert.deepEqual(openRouterMaxPrice(ARGON), { prompt: 6, completion: 30 }, "Google's standard $4 / $20 (from Dec 1, 2026), times 1.5");
});

test("a dated cap change applies from its UTC day on, and only to its model", () => {
  const dec31 = Date.parse("2026-12-31T23:59:59Z"), jan1 = Date.parse("2027-01-01T00:00:00Z");
  assert.deepEqual(openRouterMaxPrice(FLASH, dec31), { prompt: 1.125, completion: 5.625 }, "the introductory $0.75 / $3.75, times 1.5");
  assert.deepEqual(openRouterMaxPrice(FLASH, jan1), { prompt: 2.25, completion: 11.25 }, "$1.50 / $7.50 from Jan 1, 2027, times 1.5");
  assert.deepEqual(openRouterMaxPrice(ARGON, jan1), { prompt: 6, completion: 30 }, "no dated change: the row stands");
  for (const [m, rows] of Object.entries(OPENROUTER_MAX_PRICE_FROM)) {
    assert.ok(m in OPENROUTER_MAX_PRICE, `${m}: a dated change for a model with a row`);
    for (const r of rows) assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(r.from) && r.prompt > 0 && r.completion >= r.prompt, `${m} ${r.from}`);
  }
});

test("priceCapChecked: a Claude model needs none; an OpenRouter model needs a positive cap", async () => {
  assert.equal(priceCapChecked(FABLE), true);
  assert.equal(priceCapChecked(GROK), true);
  assert.equal(priceCapChecked("acme/unlisted-1"), false);
  await withCaps({ [GROK]: null }, () => assert.equal(priceCapChecked(GROK), false));
  await withCaps({ [GROK]: { prompt: 0, completion: 9 } }, () => assert.equal(openRouterMaxPrice(GROK), null));
  await withCaps({ [GROK]: { prompt: 3, completion: Number.NaN } }, () => assert.equal(openRouterMaxPrice(GROK), null));
});

test("the provider object: the cap on every capped model, data_collection deny where privacy routing applies", () => {
  assert.deepEqual(openRouterProvider(GROK), { provider: { data_collection: "deny", max_price: { prompt: 3, completion: 9 } } });
  assert.deepEqual(openRouterProvider(CARBON), { provider: { max_price: { prompt: 6, completion: 30 } } }, "Google: no privacy routing, the cap alone");
  assert.deepEqual(openRouterProvider("acme/unlisted-1"), { provider: { data_collection: "deny" } }, "no cap, privacy routing as before");
  assert.deepEqual(openRouterProvider("openai/unlisted-2"), {}, "neither: no provider object, as before");
});

test("callModel sends the cap in the OpenRouter request body", async () => {
  const real = globalThis.fetch;
  const bodies: any[] = [];
  globalThis.fetch = (async (url: string, init: any) => {
    bodies.push({ url, body: JSON.parse(init.body) });
    return new Response("{}", { status: 200 });
  }) as any;
  try {
    await callModel({ OPENROUTER_API_KEY: "k", ANTHROPIC_API_KEY: "a" } as any, KIMI, "system", "user");
    await callModel({ OPENROUTER_API_KEY: "k", ANTHROPIC_API_KEY: "a" } as any, SOL, "system", "user");
    await callModel({ OPENROUTER_API_KEY: "k", ANTHROPIC_API_KEY: "a" } as any, FABLE, "system", "user");
  } finally {
    globalThis.fetch = real;
  }
  assert.match(bodies[0].url, /openrouter\.ai/);
  assert.deepEqual(bodies[0].body.provider, { data_collection: "deny", max_price: { prompt: 3, completion: 15 } });
  assert.deepEqual(bodies[1].body.provider, { max_price: { prompt: 3, completion: 15 } });
  assert.match(bodies[2].url, /anthropic\.com/);
  assert.equal(bodies[2].body.provider, undefined, "a Claude call carries no OpenRouter settings");
});

test("a pool model with no cap is never drawn for multi-part reviews; a company left with none closes the tier", async () => {
  await withCaps({ [ARGON]: null }, () => {
    const m = multiModels({});
    assert.ok(!m.drawable.includes(ARGON));
    assert.ok(m.drawable.includes(FLASH), "Google keeps Flash");
  });
  await withCaps({ [ARGON]: null, [FLASH]: null }, () => {
    assert.deepEqual(multiModels({}).missing, ["google"]);
  });
  await withCaps({ [SOL]: null }, () => {
    assert.ok(!multiModels({}, "review", { team: true }).eligible.includes(SOL), "the team's seats too");
  });
});

test("review-5x3 refuses a five with an uncapped model before payment (503); with every cap, the five are seated", async () => {
  await withCaps({ [GROK]: null }, async () => {
    for (const tier of ["review-5x3", "review-5x3-max"] as const)
      await assert.rejects(multi5Commitment(tier, {}), (e: any) => e instanceof MultiClosedError && /x-ai\/grok-4\.7 has no price cap/.test(e.message));
  });
  assert.deepEqual((await multi5Commitment("review-5x3", {})).models, DEFAULT_REVIEW_5_MODELS.split(","));
});

// ---------- a model the settings name without a cap; the last guard in callModel; a 404 that names the cap ----------

/** The settings as shipped: wrangler.jsonc's vars, and each environment's own (comments and trailing commas dropped). */
function shippedSettings(): Record<string, Record<string, string>> {
  const raw = fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8");
  let out = "", inString = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      out += ch;
      if (ch === "\\") out += raw[++i];
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && raw[i + 1] === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && raw[i + 1] === "*") {
      i = raw.indexOf("*/", i + 2) + 1;
    } else out += ch;
  }
  const cfg = JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  const sets: Record<string, Record<string, string>> = { top: cfg.vars ?? {} };
  for (const [name, e] of Object.entries<any>(cfg.env ?? {})) if (e?.vars) sets[name] = e.vars;
  return sets;
}
const UNCAPPED = "openai/unlisted-model-1";
const MODEL_SETTINGS = ["MODEL_POOL", "OPT_IN_MODELS", "NEW_MODELS", "REVIEW_MODEL", "REVIEW_3_MODELS", "REVIEW_3_PRO_MODELS", "REVIEW_5_MODELS", "ADVICE_3_MODELS", "JUDGE_MODEL", "PANEL_MODELS", "PANEL_2_MODELS", "PANEL_3_MODELS", "JUDGE_MODEL_POOL", "TRIALED_JUDGES"];

test("the service's own lists: the code's defaults and every shipped setting name no model without a cap", () => {
  assert.deepEqual(priceCapProblems({}), [], "the code's defaults");
  const sets = shippedSettings();
  assert.ok(Object.keys(sets).length >= 2, `wrangler.jsonc gave ${Object.keys(sets).join(", ")}`);
  for (const [name, vars] of Object.entries(sets)) assert.deepEqual(priceCapProblems(vars), [], `the ${name} settings`);
});

test("each setting that names models: an uncapped OpenRouter model there is a problem naming the setting; a Claude model needs no cap", async () => {
  for (const key of MODEL_SETTINGS) {
    const problems = priceCapProblems({ [key]: UNCAPPED });
    assert.ok(problems.some((p) => p.startsWith(`${key} gives ${UNCAPPED}, which goes through OpenRouter with no price cap`)), `${key}: ${problems.join(" | ")}`);
  }
  // ... past the panel's size too: a model too many is named here as well
  for (const [key, whole] of [["REVIEW_3_MODELS", ["claude-opus-5-5", SOL, NEON]], ["REVIEW_3_PRO_MODELS", [FABLE, SOL, NEON]], ["REVIEW_5_MODELS", [FABLE, SOL, NEON, "x-ai/grok-4.7", "moonshotai/kimi-k3.1-pro"]]] as [string, string[]][])
    assert.deepEqual(priceCapProblems({ [key]: [...whole, UNCAPPED].join(",") }).map((p) => p.split(", which")[0]), [`${key} gives ${UNCAPPED}`], key);
  assert.deepEqual(priceCapProblems({ REVIEW_MODEL: "claude-unlisted-9", MODEL_POOL: `${FABLE},${SOL}` }), []);
  // A shipped model whose row is taken out: every setting that gives it is named.
  await withCaps({ [FLASH]: null }, () => {
    const keys = priceCapProblems(shippedSettings().top).map((p) => p.split(" gives ")[0]);
    for (const key of ["MODEL_POOL", "JUDGE_MODEL", "JUDGE_MODEL_POOL", "PANEL_3_MODELS"]) assert.ok(keys.includes(key), `${key} in ${keys.join(", ")}`);
  });
  await withCaps({ [NEON]: null }, () => assert.deepEqual(priceCapProblems(shippedSettings().top).map((p) => p.split(" gives ")[0]), ["REVIEW_3_MODELS", "NEW_MODELS"]));
});

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`price-cap route test skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const ctx = { waitUntil() {}, passThroughOnException() {} };

routeTest("an uncapped model in a setting stops the service on every route, with the entry named; /health says why", async () => {
  const bad = { NEW_MODELS: `${CARBON},${UNCAPPED}`, MODEL_POOL: `claude-opus-5-5,${SOL},${ARGON}` };
  for (const p of ["/", "/reviewers", "/review", "/matches"]) {
    const res = await app.fetch(new Request(`https://x${p}`, p === "/review" || p === "/matches" ? { method: "POST", body: "{}" } : {}), bad, ctx);
    assert.equal(res.status, 503, p);
    const body = await res.json();
    assert.match(body.error, /settings have a problem.*Nothing was charged/);
    assert.ok(body.settings_problems.some((x: string) => x.startsWith(`NEW_MODELS gives ${UNCAPPED}, which goes through OpenRouter with no price cap`)), body.settings_problems.join(" | "));
  }
  const h = await (await app.fetch(new Request("https://x/health"), bad, ctx)).json();
  assert.equal(h.checks.settings, "problem");
  assert.ok(h.settings_problems.some((x: string) => x.startsWith(`NEW_MODELS gives ${UNCAPPED}`)), JSON.stringify(h.settings_problems));
  // The control: the same settings without the uncapped model serve.
  assert.equal((await app.fetch(new Request("https://x/reviewers"), { ...bad, NEW_MODELS: CARBON }, ctx)).status, 200);
});

/** Runs fn with fetch replaced; returns how many requests went out. */
async function withFetch(answer: () => Response, fn: () => Promise<unknown>): Promise<number> {
  const real = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = (async () => (sent++, answer())) as any;
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
  return sent;
}
const input = { task: "Add 2 and 2 and give only the number.", output: "4" };

test("the last guard: callModel sends nothing for an OpenRouter model with no cap", async () => {
  await withCaps({ [GROK]: null }, async () => {
    const sent = await withFetch(() => new Response("{}"), () =>
      assert.rejects(callModel({ OPENROUTER_API_KEY: "o" } as any, GROK, "system", "user"), (e: any) => e instanceof PriceCapMissingError && e.message === `${GROK} has no price cap set, so the service doesn't call it`));
    assert.equal(sent, 0);
  });
});

test("a reviewer or judge with no cap: one try, not reported as a network failure, and the error says why", async () => {
  await withCaps({ [GROK]: null }, async () => {
    const calls: any[] = [], seen: any[] = [];
    const sent = await withFetch(() => new Response("{}"), () =>
      assert.rejects(runOneReviewer({ OPENROUTER_API_KEY: "o" }, GROK, 1, input, undefined, { sleep: async () => {}, onCall: (c: any) => void calls.push(c), observe: (o: any) => void seen.push(o) } as any), /has no price cap set/));
    assert.equal(sent, 0);
    assert.deepEqual(calls.map((c) => c.outcome), ["error"]);
    assert.ok(!seen.some((o) => o.kind === "network"), JSON.stringify(seen));
    const jcalls: any[] = [];
    const judge = { keys: { OPENROUTER_API_KEY: "o" }, model: GROK, formatVersion: "agent-referee-judge-v4", panelist: 1, order: "sorted" as const, rules: "Pick the cheaper plan.", submissions: { alpha: "A", beta: "B" }, sleep: async () => {}, onCall: (c: any) => void jcalls.push(c) };
    const jsent = await withFetch(() => new Response("{}"), () => assert.rejects(runOneJudge(judge as any), /has no price cap set/));
    assert.equal(jsent, 0);
    assert.deepEqual(jcalls.map((c) => c.outcome), ["error"]);
  });
});

test("a 404 from a capped model names the cap; other statuses, and Claude models, don't", async () => {
  assert.match(priceCapNote(GROK, 404), /price cap of \$3 in and \$9 out per million tokens; a host priced above it isn't used/);
  for (const status of [400, 402, 429, 500]) assert.equal(priceCapNote(GROK, status), "", String(status));
  assert.equal(priceCapNote(FABLE, 404), "");
  await withCaps({ [GROK]: null }, () => assert.equal(priceCapNote(GROK, 404), "", "no cap, no note"));
  const notFound = () => new Response(JSON.stringify({ error: { message: "No endpoints found for the requested model.", code: 404 } }), { status: 404 });
  const sent = await withFetch(notFound, () =>
    assert.rejects(runOneReviewer({ OPENROUTER_API_KEY: "o" }, GROK, 1, input, undefined, { sleep: async () => {} } as any), /404: No endpoints found for the requested model\. \(calls to this model carry a price cap of \$3 in and \$9 out/));
  assert.equal(sent, 1, "a 404 isn't tried again");
  const judge = { keys: { OPENROUTER_API_KEY: "o" }, model: GROK, formatVersion: "agent-referee-judge-v4", panelist: 1, order: "sorted" as const, rules: "Pick the cheaper plan.", submissions: { alpha: "A", beta: "B" }, sleep: async () => {} };
  const jsent = await withFetch(notFound, () => assert.rejects(runOneJudge(judge as any), /404: No endpoints found for the requested model\. \(calls to this model carry a price cap of \$3 in and \$9 out/));
  assert.equal(jsent, 1, "nor for a judge");
});
