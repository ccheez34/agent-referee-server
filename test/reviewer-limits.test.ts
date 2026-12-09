// Reviewer limits: Claude Fable's room on review-5x3, and one long call for the reviewers that reason slowly on the
// single tiers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MULTI5_ROOM, MULTI_MAX_TOKENS, multiMaxTokens, multiReviewerHow, multi5MaxTokens } from "../src/multipart.ts";
import { EFFORT_SETTINGS, REVIEWER_BUDGET_MS, REVIEWER_CALL_LIMIT_MS, REVIEWER_LONG_CALL_MS, REVIEWER_CALL_TIMEOUT_MS, reviewerCallLimitMs, runOneReviewer } from "../src/review.ts";

const FABLE = "claude-fable-5-2", LUNA = "openai/gpt-6-luna", ASTRA = "openai/gpt-6-astra";
const input = { task: "Check that the three parts fit together and do what the task says.", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] } as any;

test("review-5x3 gives Claude Fable the high level's room; the others and the other tiers keep theirs", () => {
  assert.equal(MULTI5_ROOM[FABLE], EFFORT_SETTINGS.high.maxTokens);
  assert.equal(multiReviewerHow(FABLE, input, "t", {}, "review-5x3").anthropicMaxTokens, 24_000);
  assert.equal(multiReviewerHow(FABLE, input, "t", {}, "review-3x3").anthropicMaxTokens, MULTI_MAX_TOKENS);
  assert.equal(multiReviewerHow(ASTRA, input, "t", {}, "review-5x3").openRouterMaxTokens, MULTI_MAX_TOKENS);
  assert.equal(multiReviewerHow(LUNA, input, "t", {}, "review-5x3").openRouterMaxTokens, 4_000, "the live test's lower room stays");
  assert.equal(multiReviewerHow(FABLE, input, "t", {}, "review-5x3-max").anthropicMaxTokens, multi5MaxTokens(FABLE), "max keeps its own room");
});

test("the settings still only lower a room, on review-5x3 too", () => {
  const env = { MULTI_PART_MAX_TOKENS: `${FABLE}=8000` };
  assert.equal(multiReviewerHow(FABLE, input, "t", env, "review-5x3").anthropicMaxTokens, 8_000);
  assert.equal(multiMaxTokens(FABLE, { MULTI_PART_MAX_TOKENS: `${FABLE}=99999` }, 24_000), 24_000, "never raised");
  assert.equal(multiMaxTokens(FABLE), MULTI_MAX_TOKENS, "the default base is unchanged");
});

// The nine reviewers named in GET /reviewers' timeouts line, every one of them (a review found the first version checked 7).
const SLOW = ["claude-fable-5-2", "openai/gpt-6-astra", "google/gemini-4-carbon", "x-ai/grok-4.7", "qwen/qwen3.8-max-0902", "moonshotai/kimi-k3.1-pro", "moonshotai/kimi-k3", "mistralai/mistral-large-4-0", "deepseek/deepseek-v4-pro-0813"];

test("the slow reviewers get one long call (235 s) on the single tiers; the multi-part tiers and other models keep theirs", () => {
  assert.equal(REVIEWER_LONG_CALL_MS, 235_000);
  assert.deepEqual(Object.keys(REVIEWER_CALL_LIMIT_MS).sort(), [...SLOW].sort(), "exactly the nine slow reviewers");
  for (const m of SLOW) {
    assert.equal(reviewerCallLimitMs(m, REVIEWER_CALL_TIMEOUT_MS, false), 235_000, m);
    assert.equal(reviewerCallLimitMs(m, 120_000, true), 120_000, `${m} on a multi-part tier`);
  }
  assert.equal(reviewerCallLimitMs(LUNA, REVIEWER_CALL_TIMEOUT_MS, false), REVIEWER_CALL_TIMEOUT_MS);
  assert.equal(reviewerCallLimitMs(LUNA, REVIEWER_CALL_TIMEOUT_MS, false, EFFORT_SETTINGS.high.callTimeoutMs), 200_000, "the effort test's level, as before");
  for (const ms of Object.values(REVIEWER_CALL_LIMIT_MS)) assert.ok(ms < REVIEWER_BUDGET_MS, "one long try fits the budget");
});

test("a slow reviewer's long call is still cut to the time left", async () => {
  const orig = globalThis.fetch;
  let t = 0;
  globalThis.fetch = (async () => {
    t += 1_000;
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine." }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any;
  const origTimeout = AbortSignal.timeout;
  const limits: number[] = [];
  (AbortSignal as any).timeout = (ms: number) => (limits.push(ms), origTimeout.call(AbortSignal, ms));
  try {
    const work = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" } as any, FABLE, 1, work as any, undefined, { budgetMs: 120_000, sleep: async () => {}, now: () => t });
    assert.deepEqual(limits, [120_000], "235 s asked, 120 s left: the call gets 120 s");
  } finally {
    globalThis.fetch = orig;
    (AbortSignal as any).timeout = origTimeout;
  }
});

// ---------- four of five: a five-reviewer tier still counts when one reviewer gives no answer ----------
import { decideReview, fourOfFive, missingVote, reviewPayload, type ReviewVote } from "../src/review.ts";

const FIVE = ["claude-fable-5-2", "openai/gpt-6-astra", "google/gemini-4-carbon", "x-ai/grok-4.7", "moonshotai/kimi-k3.1-pro"];
const vote = (i: number, verdict: ReviewVote["verdict"]): ReviewVote => ({ reviewer: i + 1, model: FIVE[i], verdict, confidence: "high", issues: [], reasoning: "ok" });
const ok = (v: ReviewVote): PromiseSettledResult<ReviewVote> => ({ status: "fulfilled", value: v });
const no = (msg: string): PromiseSettledResult<ReviewVote> => ({ status: "rejected", reason: new Error(msg) });

test("four of five: one reviewer out of time, the receipt keeps its seat and says so", () => {
  const settled = [ok(vote(0, "pass")), ok(vote(1, "pass")), ok(vote(2, "pass")), no("x-ai/grok-4.7: reviewer timed out after 235s"), ok(vote(4, "needs_changes"))];
  const votes = fourOfFive("review-5", FIVE, settled, false)!;
  assert.equal(votes.length, 5);
  assert.deepEqual(votes[3], { reviewer: 4, model: "x-ai/grok-4.7", verdict: "cannot_assess", confidence: "low", issues: ["Ran out of time: this reviewer gave no verdict on the work."], reasoning: "Ran out of time, so this entry holds no review. The other four reviewers' votes decide: 3 of the 5 entries must agree for a verdict.", answered: false });
  assert.equal(decideReview("majority", votes.map((v) => v.verdict)).verdict, "pass");
  // Two against two with one missing: no verdict (split), as 3 of 5 must agree.
  const even = fourOfFive("review-5", FIVE, [ok(vote(0, "pass")), ok(vote(1, "pass")), no("timed out"), ok(vote(3, "fail")), ok(vote(4, "fail"))], false)!;
  assert.equal(decideReview("majority", even.map((v) => v.verdict)).verdict, "split");
});

test("four of five: not for other tiers, nor for two missing; the multi-part entry carries issues_dropped", () => {
  const one = [ok(vote(0, "pass")), ok(vote(1, "pass")), ok(vote(2, "pass")), no("timed out"), ok(vote(4, "pass"))];
  assert.equal(fourOfFive("review-3", FIVE, one, false), null);
  assert.equal(fourOfFive("review-5", FIVE, [ok(vote(0, "pass")), no("timed out"), ok(vote(2, "pass")), no("timed out"), ok(vote(4, "pass"))], false), null);
  assert.equal(fourOfFive("review-5", FIVE, FIVE.map((_, i) => ok(vote(i, "pass"))), false), null, "all five answered: nothing to fill");
  for (const tier of ["review-5x3", "review-5x3-max"]) assert.equal(fourOfFive(tier, FIVE, one, true)![3].issues_dropped, 0, tier);
  assert.match(missingVote(2, FIVE[1], new Error("reviewer ran out of tokens before finishing its answer"), false).issues[0], /^Didn't give a usable answer/);
});

test("four of five: \"Ran out of time\" only for the service's own timeout, never for a provider's text", () => {
  const label = (m: string) => missingVote(4, FIVE[3], new Error(m), false).issues[0];
  assert.match(label("x-ai/grok-4.7: reviewer timed out after 235s"), /^Ran out of time:/);
  // A provider's words are never taken for the service's own timeout, even when they mention time or a budget.
  for (const m of [
    "claude-fable-5-2: reviewer API returned 400: max_tokens must be greater than thinking.budget_tokens",
    "x-ai/grok-4.7: reviewer API returned 504: deadline exceeded",
    "qwen/qwen3.8-max-0902: reviewer request failed: The operation timed out at the provider",
    "x-ai/grok-4.7: reviewer API returned 429: no time left in this minute's quota",
  ]) assert.match(label(m), /^Didn't give a usable answer:/, m);
});

test("four of five: the signed payload counts the missing entry in the tally, and 3 of 5 decide", async () => {
  const votes = fourOfFive("review-5", FIVE, [ok(vote(0, "pass")), ok(vote(1, "needs_changes")), ok(vote(2, "pass")), no("timed out"), ok(vote(4, "pass"))], false)!;
  const p: any = await reviewPayload({ tier: "review-5", input: { task: "Add 2 and 2.", output: "4" } as any, commitment: { models: FIVE, decision_rule: "majority" } as any, votes, id: "x" });
  assert.equal(p.votes.length, 5);
  assert.deepEqual(p.result.tally, { pass: 3, needs_changes: 1, fail: 0, cannot_assess: 1 });
  assert.equal(p.result.verdict, "pass");
  assert.equal(p.result.unanimous, false);
});
