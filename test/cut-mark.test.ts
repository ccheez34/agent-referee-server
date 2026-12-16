// The service never cuts a model's text silently (Dec 15). A review was found whose second issue ended mid-sentence at
// exactly 300 characters, with nothing to say that the service, not the reviewer, had cut it. Now a text the service
// shortens ends with U+2026, and the single-piece prompt tells reviewers the 300 characters.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CUT_MARK, keepUpTo } from "../src/logic.ts";
import { REVIEW_LIMITS, REVIEW_SYSTEM, REVIEW_SYSTEM_PRESET, parseReview, parseReviewCapped } from "../src/review.ts";
import { parseVote } from "../src/judge.ts";
import { MULTI_FORMAT_VERSION } from "../src/multipart.ts";

const MARK = "\u2026";
const ans = (o: object) => JSON.stringify({ verdict: "needs_changes", confidence: "high", issues: [], reasoning: "Two sentences. Here.", ...o });
const loneHalf = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test("keepUpTo: a text within the limit comes back unchanged; a longer one is cut to the limit and ends with the mark", () => {
  assert.equal(CUT_MARK, MARK);
  assert.equal(keepUpTo("", 300), "");
  assert.equal(keepUpTo("a".repeat(300), 300), "a".repeat(300));
  assert.equal(keepUpTo("b".repeat(301), 300), "b".repeat(299) + MARK);
  assert.equal(keepUpTo("x".repeat(5000), 300).length, 300);
  assert.equal(keepUpTo("ends with its own mark" + MARK, 300), "ends with its own mark" + MARK, "a model's own ellipsis is left alone");
});

test("keepUpTo never splits a surrogate pair at the cut", () => {
  const split = "a".repeat(298) + "\u{1F600}" + "tail"; // the pair sits at 298-299: a cut at 299 would split it
  const cut = keepUpTo(split, 300);
  assert.equal(cut, "a".repeat(298) + MARK);
  assert.ok(!loneHalf.test(cut));
  const whole = "a".repeat(297) + "\u{1F600}" + "tail"; // the pair at 297-298 fits before the cut: it stays whole
  assert.equal(keepUpTo(whole, 300), "a".repeat(297) + "\u{1F600}" + MARK);
  assert.ok(!loneHalf.test(keepUpTo(whole, 300)));
});

test("a review's issue over 300 characters is cut with the mark; one of exactly 300 is kept whole", () => {
  const long = "The plan never says who pays for the second round, ".repeat(9); // 459 characters
  const exact = "y".repeat(300);
  const v = parseReview(ans({ issues: [long, exact, "short"] }));
  assert.equal(v.issues[0].length, REVIEW_LIMITS.maxIssueLen);
  assert.equal(v.issues[0], long.slice(0, 299) + MARK);
  assert.equal(v.issues[1], exact, "exactly at the limit: unchanged, no mark");
  assert.equal(v.issues[2], "short");
});

test("a review's reasoning over 2,000 characters is cut with the mark; 2,000 is kept whole", () => {
  assert.equal(REVIEW_LIMITS.maxReasoningLen, 2000);
  assert.equal(parseReview(ans({ reasoning: "R".repeat(2001) })).reasoning, "R".repeat(1999) + MARK);
  assert.equal(parseReview(ans({ reasoning: "S".repeat(2000) })).reasoning, "S".repeat(2000));
});

test("the multi-part tiers' reader marks the same cuts, and still counts the issues it dropped", () => {
  const v = parseReviewCapped(ans({ issues: ["[all] " + "z".repeat(400), ...Array(15).fill("[piece 1] fine")], reasoning: "Q".repeat(2500) }), undefined, 15);
  assert.equal(v.issues[0], ("[all] " + "z".repeat(400)).slice(0, 299) + MARK);
  assert.equal(v.reasoning, "Q".repeat(1999) + MARK);
  assert.equal(v.issues.length, 15);
  assert.equal(v.dropped, 1);
});

test("a judge's reasoning, rule_applied and mistrial reason are cut with the mark", () => {
  const seats = ["alpha", "beta"];
  const won = parseVote(JSON.stringify({ winner: "alpha", rule_applied: "r".repeat(1001), reasoning: "j".repeat(2001), confidence: "high" }), seats, undefined, true);
  assert.equal(won.rule_applied, "r".repeat(999) + MARK);
  assert.equal(won.reasoning, "j".repeat(1999) + MARK);
  const kept = parseVote(JSON.stringify({ winner: "beta", rule_applied: "k".repeat(1000), reasoning: "m".repeat(2000), confidence: "low" }), seats, undefined, true);
  assert.equal(kept.rule_applied, "k".repeat(1000));
  assert.equal(kept.reasoning, "m".repeat(2000));
  const mistrial = parseVote(JSON.stringify({ winner: "MISTRIAL", mistrial_reason: "n".repeat(501), reasoning: "Short.", confidence: "medium" }), seats, undefined, true);
  assert.equal(mistrial.mistrial_reason, "n".repeat(499) + MARK);
});

test("the single-piece prompts tell reviewers the 300 characters; the multi-part format stays as deployed", () => {
  for (const p of [REVIEW_SYSTEM, REVIEW_SYSTEM_PRESET]) assert.match(p, /each one sentence of at most 300\ncharacters: the service cuts a longer one\)/);
  assert.equal(MULTI_FORMAT_VERSION, "agent-referee-review-v4-multi", "the multi-part prompt changes with its next format, not here");
});
