// The leaderboard label in GET /reviewers (part C of his 16:23 Dec 1 "B+C"; his 07:30 Dec 2 pick "A": link only, no scores
// copied, with the effort the service runs each model at).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOARD_ROWS, LEADERBOARD_SOURCE, leaderboardInfo, ourEffort } from "../src/leaderboard.ts";
import { allowedModels, callModel } from "../src/judge.ts";
import { reviewModels } from "../src/review.ts";

test("the label names board rows and efforts only: no score, a link, the day the rows were read", () => {
  const info = leaderboardInfo(["claude-fable-5-2", "openai/gpt-6-sol", "x-ai/grok-4.7", "x-ai/grok-4.7"]);
  assert.equal(info.url, "https://artificialanalysis.ai/leaderboards/models");
  assert.equal(info.rows_read, LEADERBOARD_SOURCE.read);
  assert.match(info.note, /none are copied here/);
  assert.match(info.note, /low effort/);
  assert.deepEqual(Object.keys(info.models), ["claude-fable-5-2", "openai/gpt-6-sol", "x-ai/grok-4.7"], "each model once, sorted");
  // No numbers anywhere but inside a row's own name: every value is a string or null.
  const walk = (x: unknown): void => {
    if (typeof x === "number") assert.fail(`a number in the label: ${x}`);
    if (x && typeof x === "object") Object.values(x).forEach(walk);
  };
  walk(info);
  assert.equal(info.models["openai/gpt-6-sol"].board_row, null, "only GPT-6.1/6.2 Sol are on the board: not this model's row");
  assert.equal(info.models["x-ai/grok-4.7"].board_row, "Grok 4.7 Xhigh");
});

test("the effort shown is the effort sent: OpenRouter models low, Fable medium, other Claude models their default", async () => {
  for (const m of ["openai/gpt-6-astra", "google/gemini-4-carbon", "moonshotai/kimi-k3.1-pro", "x-ai/grok-4.7", "deepseek/deepseek-v4-pro-0813"]) assert.equal(ourEffort(m), "low", m);
  assert.equal(ourEffort("claude-fable-5-2"), "medium");
  assert.equal(ourEffort("claude-opus-5-5"), "medium (the model's default; none sent)");
  assert.equal(ourEffort("claude-sonnet-5-5"), "high (the model's default; none sent)");
  assert.equal(ourEffort("claude-haiku-5-5"), "the model's default (none sent)");
  // judge.ts sends reasoning effort "low" to every OpenRouter model unless the team's effort test asks otherwise: if
  // that default changes, this label must change with it.
  const orig = globalThis.fetch;
  const seen: any[] = [];
  globalThis.fetch = (async (_u: any, i: any) => (seen.push(JSON.parse(i.body)), new Response("{}"))) as any;
  try {
    await callModel({ OPENROUTER_API_KEY: "k" }, "openai/gpt-6-sol", "s", "u");
    assert.deepEqual(seen[0].reasoning, { effort: "low", exclude: true });
  } finally {
    globalThis.fetch = orig;
  }
});

test("GET /reviewers (its snapshot) carries the label for every model it offers, review-5's five included", () => {
  const snap = JSON.parse(readFileSync(new URL("./fixtures/reviewers-new-models.json", import.meta.url), "utf8"));
  const lb = snap.leaderboard;
  assert.ok(lb, "no leaderboard in GET /reviewers");
  for (const m of [...allowedModels({}), ...reviewModels("review-5", {}), ...reviewModels("review-3-pro", {})]) assert.ok(lb.models[m], `no label for ${m}`);
  for (const [m, row] of Object.entries(BOARD_ROWS)) if (lb.models[m]) assert.equal(lb.models[m].board_row, row);
});
