// The price cap on OpenRouter calls (judge.ts OPENROUTER_MAX_PRICE): every model the service names has one, each call
// carries it as provider.max_price, and the multi-part tiers don't draw a model without one.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OPENROUTER_MAX_PRICE, callModel, openRouterMaxPrice, openRouterProvider, priceCapChecked, viaOpenRouter } from "../src/judge.ts";
import { DEFAULT_REVIEW_5_MODELS } from "../src/review.ts";
import { MultiClosedError, multi5Commitment, multiModels } from "../src/multipart.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const FABLE = "claude-fable-5-2", GROK = "x-ai/grok-4.7", KIMI = "moonshotai/kimi-k3.1-pro", CARBON = "google/gemini-4-carbon";
const ARGON = "google/gemini-4-argon", FLASH = "google/gemini-3.7-flash", SOL = "openai/gpt-6-sol";
type Cap = { prompt: number; completion: number } | null;
/** Runs fn with some caps set (null: none), then puts the table back. */
async function withCaps(set: Record<string, Cap>, fn: () => unknown) {
  const saved = Object.fromEntries(Object.keys(set).map((m) => [m, m in OPENROUTER_MAX_PRICE ? OPENROUTER_MAX_PRICE[m] : undefined]));
  Object.assign(OPENROUTER_MAX_PRICE, set);
  try {
    await fn();
  } finally {
    for (const [m, v] of Object.entries(saved)) {
      if (v === undefined) delete OPENROUTER_MAX_PRICE[m];
      else OPENROUTER_MAX_PRICE[m] = v as Cap;
    }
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
