// Criteria scores in a reviewer's or a judge's answer are read leniently but never guessed: a key that copies the
// prompt's criterion line (" (weight n)", a list mark, other case or spacing) still counts, and so does a whole-number
// score given as text. Anything else is refused with what was wrong, so a failed answer shows its cause.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readCriterionScores } from "../src/logic.ts";
import { parseReview } from "../src/review.ts";
import { parseVote } from "../src/judge.ts";

const C = [
  { name: "Keeps or soundly argues the 2/4/6 cadence", weight: 2 },
  { name: "Correctness", weight: 3 },
];

test("exact names, as before", () => {
  const r = readCriterionScores({ "Keeps or soundly argues the 2/4/6 cadence": 7, Correctness: 9 }, C);
  assert.deepEqual(r, { ok: true, scores: { "Keeps or soundly argues the 2/4/6 cadence": 7, Correctness: 9 } });
});

test("a key that copies the criterion line, or differs in case and spacing, still counts", () => {
  const r = readCriterionScores({ "- Keeps or soundly argues the 2/4/6 cadence (weight 2)": 6, "  correctness ": 8 }, C);
  assert.deepEqual(r, { ok: true, scores: { "Keeps or soundly argues the 2/4/6 cadence": 6, Correctness: 8 } });
  const r2 = readCriterionScores({ "keeps or soundly argues the 2/4/6 cadence:": 5, "CORRECTNESS (weight 3)": 4 }, C);
  assert.deepEqual(r2, { ok: true, scores: { "Keeps or soundly argues the 2/4/6 cadence": 5, Correctness: 4 } });
});

test("whole-number scores given as text count; the stored scores are numbers", () => {
  const r = readCriterionScores({ "Keeps or soundly argues the 2/4/6 cadence": "7", Correctness: "9/10" }, C);
  assert.deepEqual(r, { ok: true, scores: { "Keeps or soundly argues the 2/4/6 cadence": 7, Correctness: 9 } });
});

test("refusals say what was wrong", () => {
  const half = readCriterionScores({ "Keeps or soundly argues the 2/4/6 cadence": 7.5, Correctness: 9 }, C);
  assert.deepEqual(half, { ok: false, name: "Keeps or soundly argues the 2/4/6 cadence", why: "not a whole number (7.5)" });
  const big = readCriterionScores({ "Keeps or soundly argues the 2/4/6 cadence": 7, Correctness: 11 }, C);
  assert.deepEqual(big, { ok: false, name: "Correctness", why: "outside 0 to 10 (11)" });
  const text = readCriterionScores({ "Keeps or soundly argues the 2/4/6 cadence": "high", Correctness: 9 }, C);
  assert.deepEqual(text, { ok: false, name: "Keeps or soundly argues the 2/4/6 cadence", why: "not a number (string)" });
  const missing = readCriterionScores({ "1": 7, "2": 9 }, C);
  assert.equal(missing.ok, false);
  assert.match((missing as any).why, /^missing \(the answer's keys: "1", "2"\)$/);
  assert.deepEqual(readCriterionScores([7, 9], C), { ok: false, name: "Keeps or soundly argues the 2/4/6 cadence", why: "no scores object" });
});

test("two criteria whose names only differ in case are read by their exact names only", () => {
  const twins = [{ name: "Speed", weight: 1 }, { name: "speed", weight: 1 }];
  assert.deepEqual(readCriterionScores({ Speed: 3, speed: 4 }, twins), { ok: true, scores: { Speed: 3, speed: 4 } });
  const r = readCriterionScores({ SPEED: 3, speed: 4 }, twins);
  assert.equal(r.ok, false);
  assert.equal((r as any).name, "Speed");
});

test("a key that loosely matches two answer keys is refused, not guessed", () => {
  const r = readCriterionScores({ "Correctness ": 3, correctness: 4, "Keeps or soundly argues the 2/4/6 cadence": 5 }, C);
  assert.deepEqual(r, { ok: false, name: "Correctness", why: "more than one key matches it" });
});

test("parseReview reads a copied criterion line and names the cause of a bad score", () => {
  const ok = parseReview(JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine.", scores: { "Keeps or soundly argues the 2/4/6 cadence (weight 2)": 8, Correctness: "9" } }), C);
  assert.deepEqual(ok.scores, { "Keeps or soundly argues the 2/4/6 cadence": 8, Correctness: 9 });
  assert.throws(
    () => parseReview(JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine.", scores: { "Keeps or soundly argues the 2/4/6 cadence": 8, Correctness: 8.5 } }), C),
    /reviewer returned an invalid score for Correctness: not a whole number \(8\.5\)/,
  );
});

test("a judge's scores per seat are read the same way", () => {
  const seats = ["alpha", "beta"];
  const crit = [{ name: "correctness", weight: 3 }, { name: "safe escaping", weight: 2 }];
  const v = parseVote(JSON.stringify({ winner: "beta", confidence: "high", reasoning: "Beta escapes once.", rule_applied: "the rules", scores: { alpha: { "Correctness (weight 3)": 4, "safe escaping": "2" }, beta: { correctness: 10, "Safe Escaping": 10 } } }), seats, crit, true);
  assert.deepEqual(v.scores, { alpha: { correctness: 4, "safe escaping": 2 }, beta: { correctness: 10, "safe escaping": 10 } });
  assert.throws(
    () => parseVote(JSON.stringify({ winner: "beta", confidence: "high", reasoning: "x", rule_applied: "r", scores: { alpha: { correctness: 4 }, beta: { correctness: 10, "safe escaping": 10 } } }), seats, crit, true),
    /judge returned an invalid score for alpha \/ safe escaping: missing \(the answer's keys: "correctness"\)/,
  );
});
