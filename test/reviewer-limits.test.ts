// Reviewer limits: Claude Fable's room on review-5x3, and a longer call for the OpenRouter reviewers that reason slowly
// on the single tiers (Grok 4.7, Qwen 3.8 Max).
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI5_ROOM, MULTI_MAX_TOKENS, multiMaxTokens, multiReviewerHow, multi5MaxTokens } from "../src/multipart.ts";
import { EFFORT_SETTINGS, REVIEWER_BUDGET_MS, REVIEWER_CALL_LIMIT_MS, REVIEWER_CALL_TIMEOUT_MS, reviewerCallLimitMs } from "../src/review.ts";

const FABLE = "claude-fable-5-2", GROK = "x-ai/grok-4.7", QWEN = "qwen/qwen3.8-max-0902", LUNA = "openai/gpt-6-luna", ASTRA = "openai/gpt-6-astra";
const input = { task: "Check that the three parts fit together and do what the task says.", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] } as any;

test("review-5x3 gives Claude Fable its single-review room; the others and the other tiers keep theirs", () => {
  assert.equal(MULTI5_ROOM[FABLE], EFFORT_SETTINGS.medium.maxTokens);
  assert.equal(multiReviewerHow(FABLE, input, "t", {}, "review-5x3").anthropicMaxTokens, 16_000);
  assert.equal(multiReviewerHow(FABLE, input, "t", {}, "review-3x3").anthropicMaxTokens, MULTI_MAX_TOKENS);
  assert.equal(multiReviewerHow(ASTRA, input, "t", {}, "review-5x3").openRouterMaxTokens, MULTI_MAX_TOKENS);
  assert.equal(multiReviewerHow(LUNA, input, "t", {}, "review-5x3").openRouterMaxTokens, 4_000, "the live test's lower room stays");
  assert.equal(multiReviewerHow(FABLE, input, "t", {}, "review-5x3-max").anthropicMaxTokens, multi5MaxTokens(FABLE), "max keeps its own room");
});

test("the settings still only lower a room, on review-5x3 too", () => {
  const env = { MULTI_PART_MAX_TOKENS: `${FABLE}=8000` };
  assert.equal(multiReviewerHow(FABLE, input, "t", env, "review-5x3").anthropicMaxTokens, 8_000);
  assert.equal(multiMaxTokens(FABLE, { MULTI_PART_MAX_TOKENS: `${FABLE}=99999` }, 16_000), 16_000, "never raised");
  assert.equal(multiMaxTokens(FABLE), MULTI_MAX_TOKENS, "the default base is unchanged");
});

test("Grok 4.7 and Qwen 3.8 Max get 200 s a call on the single tiers; the multi-part tiers and other models keep theirs", () => {
  for (const m of [GROK, QWEN]) {
    assert.equal(reviewerCallLimitMs(m, REVIEWER_CALL_TIMEOUT_MS, false), 200_000, m);
    assert.equal(reviewerCallLimitMs(m, 120_000, true), 120_000, `${m} on a multi-part tier`);
  }
  assert.equal(reviewerCallLimitMs(LUNA, REVIEWER_CALL_TIMEOUT_MS, false), REVIEWER_CALL_TIMEOUT_MS);
  assert.equal(reviewerCallLimitMs(FABLE, REVIEWER_CALL_TIMEOUT_MS, false), 200_000, "Fable's own setting, as before");
  assert.equal(reviewerCallLimitMs(LUNA, REVIEWER_CALL_TIMEOUT_MS, false, EFFORT_SETTINGS.high.callTimeoutMs), 200_000, "the effort test's level, as before");
  for (const ms of Object.values(REVIEWER_CALL_LIMIT_MS)) assert.ok(ms < REVIEWER_BUDGET_MS, "one long try fits the budget");
});
