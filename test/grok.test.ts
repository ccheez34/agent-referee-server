// Grok 4.7 (xAI), his 15:56 Dec 1: "we need to add Grok for review5 or mistral might ruin it". It comes in as an opt-in
// model (named, never drawn), with a price row and xAI in the consent notice, so the team can try it on review-5 first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_OPT_IN_MODELS, allowedModels, choosePanel, companyOf, judgePool, modelPool, privacyRouting } from "../src/judge.ts";
import { DEFAULT_REVIEW_3_PRO_MODELS, DEFAULT_REVIEW_5_MODELS } from "../src/review.ts";
import { priceOn } from "../src/prices.ts";
import { listedCompanies } from "../src/consent.ts";

const GROK = "x-ai/grok-4.7";

test("Grok 4.7 is an opt-in model from xAI, never in the drawn pool", () => {
  assert.ok(DEFAULT_OPT_IN_MODELS.split(",").includes(GROK));
  assert.ok(allowedModels({}).includes(GROK));
  assert.ok(!modelPool({}).includes(GROK));
  assert.equal(companyOf(GROK), "x-ai");
  // review-5's default since his 07:30 Dec 2 ("ok swap in Grok"); review-3-pro's panel and the judges' pool leave it out.
  assert.ok(DEFAULT_REVIEW_5_MODELS.split(",").includes(GROK));
  assert.ok(!DEFAULT_REVIEW_3_PRO_MODELS.split(",").includes(GROK));
  assert.ok(!judgePool({}).includes(GROK));
});

test("Grok 4.7 has its price ($2 in / $6 out) and goes only to hosts that don't collect request data", () => {
  const row = priceOn(GROK, Date.parse("2026-12-02T00:00:00Z"));
  assert.deepEqual([row?.in, row?.out], [2, 6]);
  assert.equal(priceOn(GROK, Date.parse("2026-09-20T23:59:59Z")), null);
  assert.deepEqual(priceOn(GROK, Date.parse("2026-09-21T00:00:00Z"))?.in, 2);
  assert.equal(privacyRouting(GROK), true);
});

test("xAI is named in the consent notice", () => {
  assert.ok(listedCompanies().includes("x-ai"));
});

test("rotate never draws Grok on review or review-3; a named panel of 3 or 5 may hold it", () => {
  for (let i = 0; i < 50; i++) {
    assert.ok(!choosePanel("rotate", 1, modelPool({}), Math.random, allowedModels({})).models.includes(GROK));
    assert.ok(!choosePanel("rotate", 3, modelPool({}), Math.random, allowedModels({})).models.includes(GROK));
  }
  const p = choosePanel(["claude-opus-5-5", "openai/gpt-6-luna", GROK], 3, modelPool({}), Math.random, allowedModels({}));
  assert.deepEqual(p.models, ["claude-opus-5-5", "openai/gpt-6-luna", GROK]);
  const five = ["claude-fable-5-2", "openai/gpt-6-astra", "google/gemini-4-carbon", "deepseek/deepseek-v4.1-flash", GROK];
  assert.deepEqual(choosePanel(five, 5, modelPool({}), Math.random, [...allowedModels({}), "claude-fable-5-2"]).models, five);
});

test("GET /reviewers names Grok among the opt-in models and in their note", () => {
  const r = JSON.parse(readFileSync(new URL("./fixtures/reviewers-new-models.json", import.meta.url), "utf8"));
  assert.ok(r.opt_in_models.includes(GROK));
  assert.match(r.opt_in_note, /Grok\/xAI, US/);
});
