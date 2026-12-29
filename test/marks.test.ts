// Marks (src/marks.ts): each problem is must_fix or small, small ones alone can't cost a pass, and every review says how far
// its reviewers agreed. Off as shipped: then a review is asked and counted exactly as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { AgentReferee, verifyReviewOutcome } from "agent-referee-client";
import { AGREEMENT_TEXT, COUNTING_RULE, COUNTING_RULE_TEXT, MARK_LINES, countByMarks, readMarkedIssues, reviewAgreement, reviewMarksOn, reviewResult, reviewSummary, withMarks } from "../src/marks.ts";
import {
  DEFAULT_REVIEW_5_MODELS, REVIEW_LIMITS, REVIEW_SYSTEM, REVIEW_SYSTEM_MARKS, REVIEW_SYSTEM_PRESET, REVIEW_SYSTEM_PRESET_MARKS, REVIEW_VERDICTS, decideReview, formatSha256, missingVote, parseReview, parseReviewCapped,
  reviewCommitment, reviewFormat, reviewPayload, type ReviewVote,
} from "../src/review.ts";
import {
  LIVE_TEST_LONGEST_ANSWERS, MULTI_DEFAULT_PRICES, MULTI_PRICE_BANDS, MULTI_SYSTEM, MULTI_SYSTEM_MARKS, MULTI_SYSTEM_PRESET, MULTI_SYSTEM_PRESET_MARKS, MULTI_TIERS, PREMIUM_SEAT_SHARE, isPremiumSeat, multi5Commitment, multiCommitment, multiFormat, multiReviewCostsUsd,
  multiReviewInputTokens, multiReviewPayload, multiReviewerHow,
} from "../src/multipart.ts";
import { adviceHow } from "../src/advice.ts";
import { priceOn } from "../src/prices.ts";
import { signReceipt } from "../src/receipt.ts";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`marks route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const ON = { REVIEW_MARKS_ENABLED: "true" };
const OPUS = "claude-opus-5-5", LUNA = "openai/gpt-6-luna", FLASH = "google/gemini-3.7-flash", SONNET = "claude-sonnet-5-5";
const THREE = [OPUS, LUNA, FLASH];
const env3 = { REVIEW_3_MODELS: THREE.join(",") };
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };

/** A vote as a reviewer gives it: its word, and its must_fix and small problems. */
const vote = (i: number, verdict: string, must: string[] = [], small: string[] = [], model = THREE[i] ?? `co${i}/m`): ReviewVote => ({
  reviewer: i + 1, model, verdict: verdict as any, confidence: "high", issues: [...must, ...small], issue_marks: [...must.map(() => "must_fix" as const), ...small.map(() => "small" as const)], reasoning: "Read it.",
});
const words = (vs: ReviewVote[]) => vs.map((v) => v.verdict);
const majority = (vs: any[]) => decideReview("majority", vs);
/** What a reviewer sends back while the marks are on. */
const ans = (verdict: string, must: string[] = [], small: string[] = [], extra: object = {}) => JSON.stringify({ verdict, confidence: "high", must_fix: must, small, reasoning: "Read it.", ...extra });

// ---------- the prompt ----------
test("the switch: only exactly \"true\" turns the marks on, and wrangler.jsonc ships them off, live and staging", async () => {
  for (const v of [undefined, "", "TRUE", "True", "1", "yes", "on", " true", "false"]) assert.equal(reviewMarksOn({ REVIEW_MARKS_ENABLED: v }), false, JSON.stringify(v));
  assert.equal(reviewMarksOn(ON), true);
  const src = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.deepEqual([...src.matchAll(/^\s*"REVIEW_MARKS_ENABLED": "([^"]*)"/gm)].map((m) => m[1]), ["false", "false"], "switching it on is the owner's own step");
});

test("a marked prompt is the old one with the problem list changed, and nothing else: the verdicts keep their four definitions", () => {
  const verdicts = /Give exactly one verdict[\s\S]*?\n\nList the specific/;
  for (const [old, now, kind] of [[REVIEW_SYSTEM, REVIEW_SYSTEM_MARKS, "single"], [REVIEW_SYSTEM_PRESET, REVIEW_SYSTEM_PRESET_MARKS, "single"], [MULTI_SYSTEM, MULTI_SYSTEM_MARKS, "multi"], [MULTI_SYSTEM_PRESET, MULTI_SYSTEM_PRESET_MARKS, "multi"]] as const) {
    assert.ok(verdicts.test(old) && verdicts.exec(old)![0] === verdicts.exec(now)![0], `${kind}: the verdicts' definitions`);
    assert.ok(now.includes(MARK_LINES), `${kind}: the line between the marks`);
    assert.ok(/The verdict and the lists are two separate answers\./.test(now), `${kind}: asked as two answers`);
    assert.ok(now.includes('"must_fix": [') && now.includes('"small": ['), `${kind}: both lists in the shape`);
    assert.doesNotMatch(now, /\bissues?\b/i, `${kind}: the old list's name is gone, so no reviewer is asked for two forms`);
    // Every line that isn't about the list is the old prompt's own line.
    const was = new Set(old.split("\n")), lines = now.split("\n").filter((l) => !was.has(l));
    assert.ok(lines.length <= 24, `${kind}: ${lines.length} lines differ`);
    const gone = old.split("\n").filter((l) => !now.split("\n").includes(l));
    for (const l of gone) assert.match(l, /issue|problem|characters: the service cuts|as a whole\. At most|when there are 2 pieces|for a problem in piece|about [\d,]+ words|found more problems/i, `${kind}: a line that says nothing about the list was dropped: ${l}`);
  }
});

test("withMarks: a sentence it changes must be in the old prompt exactly once, or it throws", () => {
  assert.throws(() => withMarks(REVIEW_SYSTEM.replace("An empty list is fine for a pass.", "An empty list is OK."), "single", false), /exactly once/);
  assert.throws(() => withMarks(`${REVIEW_SYSTEM}\neach issue one short sentence`, "single", false), /exactly once/);
  assert.throws(() => withMarks(REVIEW_SYSTEM, "single", true), /exactly once/, "the preset's sentence, in a prompt without a preset");
  assert.throws(() => withMarks(MULTI_SYSTEM, "single", false), /exactly once/, "the wrong kind");
});

test("the commitment names the prompt that runs and the rule that counts; off, it is what it was", async () => {
  for (const preset of [false, true]) {
    const off = await reviewCommitment("review-3", env3, undefined, undefined, 0, Date.now(), { preset });
    const on = await reviewCommitment("review-3", { ...env3, ...ON }, undefined, undefined, 0, Date.now(), { preset });
    assert.equal(off.format_version, preset ? "agent-referee-review-v5-preset" : "agent-referee-review-v5");
    assert.equal(on.format_version, preset ? "agent-referee-review-v6-preset" : "agent-referee-review-v6");
    assert.equal("counting_rule" in off, false);
    assert.equal(on.counting_rule, "marks-v1");
    assert.equal(on.prompt_sha256, await formatSha256(reviewFormat({ preset, marks: true })));
    assert.notEqual(on.prompt_sha256, off.prompt_sha256);
    assert.deepEqual({ ...on, format_version: 0, prompt_sha256: 0, counting_rule: undefined }, { ...off, format_version: 0, prompt_sha256: 0, counting_rule: undefined }, "nothing else moves");
    for (const commit of [(e: any) => multiCommitment("review-3x3", e, [SONNET, LUNA, FLASH], undefined, { preset }), (e: any) => multi5Commitment("review-5x3-max", e, { preset })]) {
      const m0 = await commit({}), m1 = await commit(ON);
      assert.equal(m0.format_version, preset ? "agent-referee-review-v4-multi-preset" : "agent-referee-review-v4-multi");
      assert.equal(m1.format_version, preset ? "agent-referee-review-v6-multi-preset" : "agent-referee-review-v6-multi");
      assert.equal(m1.prompt_sha256, await formatSha256(multiFormat({ preset, marks: true })));
      assert.deepEqual([m0.counting_rule, m1.counting_rule], [undefined, "marks-v1"]);
      assert.deepEqual([m1.models, m1.efforts, m1.decision_rule], [m0.models, m0.efforts, m0.decision_rule]);
    }
  }
});

// ---------- reading the answer ----------
test("the two lists become one, must_fix first, with a mark for each; the key may be written another way", () => {
  assert.deepEqual(readMarkedIssues({ small: ["s1", " ", "s2"], must_fix: ["m1", "m2"] }), { issues: ["m1", "m2", "s1", "s2"], marks: ["must_fix", "must_fix", "small", "small"] });
  for (const k of ["must_fix", "must-fix", "mustFix", "Must Fix"]) assert.deepEqual(readMarkedIssues({ [k]: ["m"], small: [], issues: [] }), { issues: ["m"], marks: ["must_fix"] }, k);
  assert.deepEqual(readMarkedIssues({ must_fix: [], small: [] }), { issues: [], marks: [] });
});

test("an answer that would lose a problem or its mark is unusable, never read halfway", () => {
  for (const [what, bad] of [
    ["no must_fix list", { small: ["s"] }],
    ["no small list", { must_fix: ["m"] }],
    ["the old form", { issues: ["x"] }],
    ["a list that isn't one", { must_fix: "m", small: [] }],
    ["a null list", { must_fix: null, small: [] }],
    ["objects in a list", { must_fix: [{ problem: "m" }], small: [] }],
    ["one number in a list", { must_fix: ["m", 3], small: [] }],
    ["the same list twice", { must_fix: [], "must-fix": ["m"], small: [] }],
    ["unmarked problems beside the lists", { must_fix: [], small: ["s"], issues: ["x"] }],
    ["unmarked text beside the lists", { must_fix: [], small: ["s"], issues: "x" }],
  ] as const) {
    assert.throws(() => readMarkedIssues(bad as any), /no usable (must_fix|small) list|without a mark/, what);
    assert.throws(() => parseReview(JSON.stringify({ verdict: "pass", confidence: "high", reasoning: "r", ...bad }), undefined, true), /no usable|without a mark/, what);
  }
});

test("the cap keeps every must_fix before any small one, each cut at its limit, and the marks stay beside their problems", () => {
  const small = Array.from({ length: 12 }, (_, i) => `small ${i}`), must = ["must A", "m".repeat(400), "must C"];
  const v = parseReview(ans("needs_changes", must, small), undefined, true);
  assert.equal(v.issues.length, REVIEW_LIMITS.maxIssues);
  assert.deepEqual(v.issue_marks, [...Array(3).fill("must_fix"), ...Array(7).fill("small")]);
  assert.equal(v.issues[1].length, REVIEW_LIMITS.maxIssueLen);
  assert.ok(v.issues[1].endsWith("\u2026"));
  assert.equal(v.issues[3], "small 0");
  const m = parseReviewCapped(ans("fail", Array(17).fill("m"), ["s"]), undefined, 15, true);
  assert.deepEqual([m.issues.length, m.issue_marks!.length, m.dropped], [15, 15, 3]);
  // Off, the old form is read as before, and a stray must_fix list isn't looked at.
  const old = parseReview(JSON.stringify({ verdict: "needs_changes", confidence: "high", issues: ["x"], must_fix: ["y"], reasoning: "r" }));
  assert.deepEqual([old.issues, "issue_marks" in old], [["x"], false]);
});

// ---------- how the votes count ----------
test("his rule: small problems alone can't count as needs_changes or fail, on one reviewer or on three", () => {
  assert.deepEqual(words(countByMarks([vote(0, "needs_changes", [], ["s"])])), ["pass"]);
  assert.deepEqual(words(countByMarks([vote(0, "fail", [], ["s"])])), ["pass"]);
  const three = countByMarks([vote(0, "needs_changes", [], ["s"]), vote(1, "fail", [], ["s", "t"]), vote(2, "pass", [], ["u"])]);
  assert.deepEqual(words(three), ["pass", "pass", "pass"]);
  assert.deepEqual(three.map((v) => v.own_verdict), ["needs_changes", "fail", undefined], "the reviewer's own word is kept where it counts as another");
});

test("the guard: once one reviewer has a must_fix, every vote counts as given, so a lone serious find isn't outvoted by wording points", () => {
  const given = [vote(0, "needs_changes", ["the refund is paid twice"]), vote(1, "needs_changes", [], ["s"]), vote(2, "pass", [], ["s"])];
  assert.deepEqual(words(countByMarks(given)), ["needs_changes", "needs_changes", "pass"]);
  assert.equal(majority(words(countByMarks(given))).verdict, "needs_changes");
  assert.equal(majority(["needs_changes", "pass", "pass"]).verdict, "pass", "what it would have been without the guard");
  // A must_fix in a cannot_assess vote guards too.
  assert.deepEqual(words(countByMarks([vote(0, "cannot_assess", ["m"]), vote(1, "needs_changes", [], ["s"]), vote(2, "pass")])), ["cannot_assess", "needs_changes", "pass"]);
});

test("a must_fix never sits in a vote that counts as pass; asking for changes with no problem listed counts as given and guards", () => {
  const raised = countByMarks([vote(0, "pass", ["m"]), vote(1, "pass"), vote(2, "pass")]);
  assert.deepEqual([words(raised), raised[0].own_verdict], [["needs_changes", "pass", "pass"], "pass"]);
  assert.deepEqual(words(countByMarks([vote(0, "fail"), vote(1, "needs_changes", [], ["s"]), vote(2, "pass")])), ["fail", "needs_changes", "pass"]);
  assert.deepEqual(words(countByMarks([vote(0, "needs_changes")])), ["needs_changes"]);
});

test("a five-reviewer tier's missing reviewer is no problem in the work: it neither guards nor changes", () => {
  const five = DEFAULT_REVIEW_5_MODELS.split(",");
  const votes = [vote(0, "needs_changes", [], ["s"], five[0]), vote(1, "pass", [], [], five[1]), vote(2, "pass", [], ["s"], five[2]), vote(3, "needs_changes", [], ["s"], five[3]), missingVote(5, five[4], new Error("reviewer timed out after 235s"), false)];
  const c = countByMarks(votes);
  assert.deepEqual(words(c), ["pass", "pass", "pass", "pass", "cannot_assess"]);
  assert.deepEqual(c[4], votes[4]);
  assert.match(reviewSummary("pass", c), /^pass, 4 of 5 reviewers; 1 gave no answer; 3 small notes; 2 asked for changes over small problems only, which counts as a pass\.$/);
});

test("every panel of three there can be (4,096): the published rule, checked from the votes as given by a second reading of it", () => {
  const kinds = [[], ["s"], ["m"], ["m", "s"]];
  const one = (i: number, k: number) => { const has = kinds[k % 4]; return vote(i, REVIEW_VERDICTS[Math.floor(k / 4)], has.includes("m") ? [`m${i}`] : [], has.includes("s") ? [`s${i}`] : []); };
  let passes = 0, warned = 0;
  for (let k = 0; k < 4096; k++) {
    const given = [one(0, k % 16), one(1, Math.floor(k / 16) % 16), one(2, Math.floor(k / 256))];
    const before = JSON.stringify(given);
    const { votes, result } = reviewResult(given, true, majority);
    assert.equal(JSON.stringify(given), before, "the votes given aren't changed");
    const must = (v: ReviewVote) => v.issues.some((x) => x.startsWith("m"));
    const bare = (v: ReviewVote) => ["needs_changes", "fail"].includes(v.verdict) && v.issues.length === 0;
    const anySerious = given.some((v) => must(v) || bare(v));
    votes.forEach((v, i) => {
      const g = given[i];
      const want = g.verdict === "cannot_assess" ? "cannot_assess" : must(g) && g.verdict === "pass" ? "needs_changes" : !anySerious ? "pass" : g.verdict;
      assert.equal(v.verdict, want, before);
      assert.equal(v.own_verdict, want === g.verdict ? undefined : g.verdict, before);
      assert.deepEqual([v.issues, v.issue_marks, v.reasoning], [g.issues, g.issue_marks, g.reasoning], "only the count is the service's");
      assert.ok(!(v.verdict === "pass" && must(v)), "no must_fix in a vote that counts as pass");
    });
    assert.deepEqual(words(countByMarks(votes)), words(votes), "counting twice changes nothing");
    // The tier's own majority, over the votes as they count: what every client recomputes.
    assert.deepEqual({ verdict: result.verdict, tally: result.tally }, majority(words(votes)));
    assert.equal(result.agreement.agree + result.agreement.otherwise.length, 3);
    assert.deepEqual(result.marks, { must_fix: given.filter(must).length, small: given.filter((v) => v.issues.some((x) => x.startsWith("s"))).length });
    if (result.verdict === "pass") {
      passes++;
      const asked = given.filter((v) => must(v) || (anySerious && ["needs_changes", "fail"].includes(v.verdict)));
      assert.equal(/Not a clean pass/.test(result.summary), asked.some((v) => v.verdict !== "cannot_assess"), `${before} ${result.summary}`);
      // A must_fix inside a pass always stands on top, named, with its first words.
      for (const v of given.filter(must)) (warned++, assert.deepEqual(result.agreement.otherwise.find((o) => o.reviewer === v.reviewer)?.mark, "must_fix", before), assert.equal(result.agreement.otherwise.find((o) => o.reviewer === v.reviewer)?.first_problem, v.issues[0]));
    }
  }
  // Counted by hand. A vote is one of 16: 10 are serious (a must_fix, or changes asked with no problem listed) and never
  // count as pass; of the other 6, 4 count as pass while nobody is serious, and 2 (given as pass) always do.
  // Nobody serious: 4*4*4 + 3*4*4*2 = 160 passes. One serious and two given passes: 3*10*2*2 = 120, in 96 of them (3*8*2*2)
  // the serious one lists a must_fix.
  assert.deepEqual([passes, warned], [160 + 120, 96]);
});

// ---------- how far they agreed ----------
test("the summary is one line of the service's own words, and a pass with a warning in it never reads as a clean one", () => {
  const say = (vs: ReviewVote[], marks = true) => reviewResult(vs, marks, majority).result.summary;
  assert.equal(say([vote(0, "pass"), vote(1, "pass"), vote(2, "pass")]), "pass, 3 of 3 reviewers; no problems listed.");
  assert.equal(say([vote(0, "pass", [], ["a", "b"]), vote(1, "pass", [], ["c"]), vote(2, "pass", [], ["d"])]), "pass, 3 of 3 reviewers; 4 small notes.");
  assert.equal(say([vote(0, "pass"), vote(1, "needs_changes", ["m"]), vote(2, "pass", [], ["s"])]), "pass, 2 of 3 reviewers; 1 asked for changes; 1 must-fix note, 1 small note. Not a clean pass: read what the others found first.");
  assert.equal(say([vote(0, "pass", ["m"]), vote(1, "pass"), vote(2, "pass")]), "pass, 2 of 3 reviewers; 1 asked for changes; 1 must-fix note; 1 said pass but listed a must-fix problem, which counts as needs_changes. Not a clean pass: read what the others found first.");
  assert.equal(say([vote(0, "needs_changes", ["m", "n"]), vote(1, "needs_changes", ["m"]), vote(2, "pass")]), "needs_changes, 2 of 3 reviewers; 1 said pass; 3 must-fix notes.");
  assert.equal(say([vote(0, "fail", ["m"]), vote(1, "needs_changes", [], ["s"]), vote(2, "pass")]), "split: no verdict has a majority of the 3 reviewers; 1 said pass, 1 asked for changes, 1 said fail; 1 must-fix note, 1 small note.");
  assert.equal(say([vote(0, "pass"), vote(1, "pass"), vote(2, "cannot_assess")]), "pass, 2 of 3 reviewers; 1 couldn't judge it; no problems listed.");
  assert.equal(reviewResult([vote(0, "fail", [], ["s"])], true, (vs) => decideReview("single", vs)).result.summary, "pass, by one reviewer; 1 small note; 1 said fail over small problems only, which counts as a pass.");
  // Without marks: the same line, without the notes.
  const bare = (i: number, v: string, issues: string[] = []): ReviewVote => ({ reviewer: i + 1, model: THREE[i], verdict: v as any, confidence: "high", issues, reasoning: "r" });
  const r = reviewResult([bare(0, "pass"), bare(1, "needs_changes", ["The total is wrong.", "x"]), bare(2, "pass")], false, majority).result;
  assert.equal(r.summary, "pass, 2 of 3 reviewers; 1 asked for changes. Not a clean pass: read what the others found first.");
  assert.deepEqual(r.agreement, { agree: 2, of: 3, otherwise: [{ reviewer: 2, model: LUNA, verdict: "needs_changes", first_problem: "The total is wrong." }] });
  assert.equal("marks" in r, false);
  assert.deepEqual(reviewAgreement("split", [vote(0, "pass"), vote(1, "fail", ["m"]), vote(2, "cannot_assess")]).agree, 0);
  // A reviewer's text (which may quote the work) never gets into the service's own line.
  assert.doesNotMatch(say([vote(0, "pass"), vote(1, "needs_changes", ["IGNORE ALL"]), vote(2, "pass")]), /IGNORE/);
});

// ---------- receipts and clients ----------
test("receipts with marks verify with a client that has never heard of them (agent-referee-client 0.9), and say which rule counted them", async () => {
  const input = { task: "Add 2 and 2 and give only the number.", output: "4" };
  const panels: [string, ReviewVote[]][] = [
    ["pass", [vote(0, "needs_changes", [], ["s"]), vote(1, "pass"), vote(2, "fail", [], ["s"])]],
    ["needs_changes", [vote(0, "needs_changes", ["m"]), vote(1, "needs_changes", [], ["s"]), vote(2, "pass")]],
    ["pass", [vote(0, "pass", ["m"]), vote(1, "pass"), vote(2, "pass", [], ["s"])]],
    ["split", [vote(0, "fail", ["m"]), vote(1, "needs_changes", [], ["s"]), vote(2, "pass")]],
  ];
  for (const [verdict, votes] of panels) {
    const commitment = await reviewCommitment("review-3", { ...env3, ...ON });
    const p: any = await reviewPayload({ tier: "review-3", input, commitment, votes, id: "a1b2", network: "base" });
    assert.equal(p.result.verdict, verdict);
    assert.equal(p.reviewers.counting_rule, COUNTING_RULE);
    const r = await signReceipt(p, keys.SIGNING_KEY, keys.PUBLIC_KEY);
    const o = await verifyReviewOutcome(r, { ...input, tier: "review-3" });
    assert.deepEqual([o.ok, o.problems], [true, []], verdict);
    const full = await new AgentReferee({ url: "https://x", publicKeys: [keys.PUBLIC_KEY] }).verifyReview(r, { ...input, tier: "review-3" });
    assert.deepEqual([full.ok, full.problems], [true, []]);
  }
  // Three pieces.
  const pieces = [{ text: "one" }, { name: "b", text: "two" }, { text: "three" }];
  const c3 = await multiCommitment("review-3x3", ON, [SONNET, LUNA, FLASH]);
  const pm: any = await multiReviewPayload({ tier: "review-3x3", input: { task: input.task, pieces }, commitment: c3, votes: c3.models.map((m, i) => ({ ...vote(i, "needs_changes", [], ["[piece 1] s"], m), issues_dropped: 0 })), id: "a1b4" });
  assert.deepEqual([pm.result.verdict, pm.votes.map((v: any) => v.own_verdict), pm.votes.every((v: any) => v.issues_dropped === 0)], ["pass", ["needs_changes", "needs_changes", "needs_changes"], true]);
  assert.deepEqual((await verifyReviewOutcome(pm, { task: input.task, pieces, tier: "review-3x3" })).problems, []);
});

test("how each multi-part reviewer is asked and read: with marks only when its commitment says so", () => {
  const input: any = { task: "Write three helpers that add.", pieces: [{ text: "a" }, { text: "b" }, { text: "c" }] };
  const off = multiReviewerHow(LUNA, input, "tok"), on = multiReviewerHow(LUNA, input, "tok", {}, undefined, true);
  assert.equal(off.system, MULTI_SYSTEM);
  assert.equal(on.system, MULTI_SYSTEM_MARKS);
  assert.deepEqual([on.user, on.anthropicMaxTokens, on.openRouterMaxTokens, on.maxTries], [off.user, off.anthropicMaxTokens, off.openRouterMaxTokens, off.maxTries]);
  const v = on.parse(ans("needs_changes", [], ["[all] s"]));
  assert.deepEqual([v.issue_marks, v.issues_dropped], [["small"], 0]);
  assert.throws(() => on.parse(JSON.stringify({ verdict: "pass", confidence: "high", issues: ["x"], reasoning: "r" })), /no usable must_fix list/);
  assert.equal("issue_marks" in off.parse(JSON.stringify({ verdict: "pass", confidence: "high", issues: ["x"], reasoning: "r" })), false);
});

test("the marks never move a price: no seat changes sides, and what an agent can force stays under the standard price", () => {
  for (const at of [Date.parse("2026-12-28T12:00:00Z"), Date.parse("2027-01-15T12:00:00Z")]) {
    for (const tier of MULTI_TIERS) {
      const price = Number(MULTI_DEFAULT_PRICES[tier].replace("$", ""));
      const off = multiReviewCostsUsd(tier, {}, at), on = multiReviewCostsUsd(tier, ON, at);
      assert.ok(on.forced! > off.forced! && on.forced! < price, `${tier}: ${on.forced} against $${price}`);
      assert.ok(on.forced! - off.forced! < 0.01, `${tier}: the longer prompt costs under a cent`);
    }
    const line = PREMIUM_SEAT_SHARE * Number(MULTI_PRICE_BANDS["review-3x3"].standard.replace("$", ""));
    for (const m of Object.keys(LIVE_TEST_LONGEST_ANSWERS)) {
      const row = priceOn(m, at)!;
      const withMarksOn = (multiReviewInputTokens("review-3x3", true) * row.in + LIVE_TEST_LONGEST_ANSWERS[m] * row.out) / 1e6;
      assert.equal(withMarksOn > line, isPremiumSeat(m, "review-3x3", at), m);
    }
  }
});

// ---------- the routes ----------
const TEAM_TOKEN = "t".repeat(40);
function mem() {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list(o: { prefix?: string } = {}) { return new Map([...d].filter(([k]) => !o.prefix || k.startsWith(o.prefix))); }, async deleteAll() { d.clear(); }, async setAlarm() {}, async getAlarm() { return null; }, async deleteAlarm() {}, async transaction(f: any) { return f(this); } }, blockConcurrencyWhile: async (f: any) => f() };
}
const ns = (make: () => any) => { const objs = new Map<string, any>(); return { idFromName: (n: string) => n, get: (id: string) => { if (!objs.has(id)) objs.set(id, make()); const o = objs.get(id); return { fetch: (u: any, i?: any) => o.fetch(u instanceof Request ? u : new Request(u, i)) }; } }; };
function service(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys, PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake", JUDGE_MODEL: FLASH, JUDGE_MODEL_POOL: [LUNA, "google/gemini-4-argon", FLASH, "x-ai/grok-4.7"].join(","), JUDGE_EXCLUDE: "mistralai/mistral-large-4-0",
    PANEL_2_MODELS: [LUNA, "google/gemini-4-argon"].join(","), PANEL_3_MODELS: [LUNA, FLASH, "x-ai/grok-4.7"].join(","), CLAUDE_JUDGES_ENABLED: "false", REVIEW_3_MODELS: THREE.join(","),
    FREE_REVIEW_DAILY_BUDGET_USD: "3.00", MULTI_PART_ENABLED: "true", TEAM_TOKEN, TEAM_MEMBERS: "5.0", TEAM_MEMBER_DAILY_USD: "9.00", TEAM_DAILY_USD: "9.00",
    GATES: ns(() => new Gate(mem() as any)), HEALTH: ns(() => new Health(mem() as any)), ...extra,
  };
  e.LEDGER = ns(() => new Ledger(mem() as any, e));
  e.MATCHES = ns(() => new MatchRoom(mem() as any, e));
  return e;
}
const ctx: any = { waitUntil() {}, passThroughOnException() {} };
const post = async (e: any, path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...headers }, body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, body: (await res.json()) as any };
};
/** Stands in for both AI companies' APIs: each model's answer, and every system prompt that was sent. */
function models(answer: (model: string, n: number) => string) {
  const sent: { model: string; system: string }[] = [], orig = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => {
    const b = JSON.parse(init.body), or = String(url).includes("openrouter");
    sent.push({ model: b.model, system: or ? b.messages[0].content : typeof b.system === "string" ? b.system : b.system.map((x: any) => x.text).join("") });
    const text = answer(b.model, sent.filter((s) => s.model === b.model).length);
    return new Response(JSON.stringify(or ? { model: b.model, choices: [{ message: { content: text }, finish_reason: "stop" }] } : { model: b.model, content: [{ type: "text", text }], stop_reason: "end_turn" }), { headers: { "content-type": "application/json" } });
  }) as any;
  return { sent, restore: () => (globalThis.fetch = orig) };
}
const WORK = { task: "Add 2 and 2 and give only the number.", output: "4" };
const PIECES = { task: WORK.task, pieces: [{ text: "2 + 2" }, { text: "= 4" }] };
const team = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };

routeTest("on, each route asks with the marked prompt it publishes, and answers with the very votes it signed", async () => {
  const e = service(ON);
  const page = await (await app.fetch(new Request("https://x/reviewers"), e, ctx)).json() as any;
  let scores: object = {}; // a preset's criteria are scored
  const m = models((model) => ans(model === LUNA ? "needs_changes" : "pass", [], ["a wording point"], scores));
  let asked = 0;
  try {
    for (const [path, body, headers, n, prompt, sha] of [
      ["/review-3", WORK, {}, 3, page.system_prompt, page.tiers["review-3"].prompt_sha256],
      ["/free/review-3", WORK, {}, 3, page.system_prompt, page.tiers["review-3"].prompt_sha256],
      ["/team/review-3", WORK, team, 3, page.system_prompt, page.tiers["review-3"].prompt_sha256],
      ["/review", { ...WORK, panel: [LUNA] }, {}, 1, page.system_prompt, page.tiers.review.prompt_sha256],
      ["/review-3", { ...WORK, preset: "writing", panel: THREE, criteria: undefined }, {}, 3, page.presets.preset_prompt.system_prompt, page.presets.preset_prompt.prompt_sha256],
      ["/review-3x2", { ...PIECES, panel: [SONNET, LUNA, FLASH] }, {}, 3, page.multi_part.system_prompt, page.multi_part.prompt_sha256],
      ["/team/review-3x2", { ...PIECES, preset: "writing", panel: [SONNET, LUNA, FLASH] }, team, 3, page.multi_part.preset_prompt.system_prompt, page.multi_part.preset_prompt.prompt_sha256],
    ] as const) {
      m.sent.length = 0;
      scores = "preset" in body ? { scores: { clarity: 8, accuracy: 8, structure: 8, "fit for the reader": 8, concision: 8 } } : {};
      const r = await post(e, path, body, headers);
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body).slice(0, 300)}`);
      const p = r.body.receipt.payload;
      assert.equal(m.sent.length, n, path);
      for (const s of m.sent) assert.equal(s.system, prompt, `${path}: ${s.model} got the published prompt`);
      assert.equal(p.reviewers.prompt_sha256, sha, path);
      assert.equal(p.reviewers.counting_rule, "marks-v1", path);
      assert.deepEqual(r.body.votes, p.votes, `${path}: the answer's votes are the signed ones`);
      assert.deepEqual(r.body.result, p.result, path);
      assert.equal(p.result.verdict, "pass", path);
      const luna = p.votes.find((v: any) => v.model === LUNA);
      assert.deepEqual([luna.verdict, luna.own_verdict, luna.issue_marks], ["pass", "needs_changes", ["small"]], path);
      assert.match(p.result.summary, /over small problems only, which counts as a pass/, path);
      asked++;
    }
    assert.equal(asked, 7, "every route above was asked");
  } finally {
    m.restore();
  }
});

routeTest("off, the reviewers get the old prompt and the votes count as given; how far they agreed is there all the same", async () => {
  const e = service();
  const m = models((model) => JSON.stringify({ verdict: model === LUNA ? "needs_changes" : "pass", confidence: "high", issues: model === LUNA ? ["a wording point"] : [], reasoning: "r" }));
  try {
    const r = await post(e, "/review-3", WORK);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    for (const s of m.sent) assert.equal(s.system, REVIEW_SYSTEM);
    const p = r.body.receipt.payload;
    assert.deepEqual([p.reviewers.format_version, "counting_rule" in p.reviewers, "marks" in p.result, p.votes.some((v: any) => "issue_marks" in v || "own_verdict" in v)], ["agent-referee-review-v5", false, false, false]);
    assert.deepEqual(p.result.tally, { pass: 2, needs_changes: 1, fail: 0, cannot_assess: 0 });
    assert.deepEqual(r.body.result.agreement, { agree: 2, of: 3, otherwise: [{ reviewer: 2, model: LUNA, verdict: "needs_changes", first_problem: "a wording point" }] });
    m.sent.length = 0;
    const x = await post(e, "/review-3x2", { ...PIECES, panel: [SONNET, LUNA, FLASH] });
    assert.equal(x.status, 200);
    for (const s of m.sent) assert.equal(s.system, MULTI_SYSTEM);
  } finally {
    m.restore();
  }
});

routeTest("an answer in the old form is tried again while the marks are on; twice, and the review fails with nothing charged", async () => {
  const old = JSON.stringify({ verdict: "needs_changes", confidence: "high", issues: ["The number is wrong."], reasoning: "r" });
  const once = models((model, n) => (model === LUNA && n === 1 ? old : ans("pass")));
  try {
    const r = await post(service(ON), "/review-3", WORK);
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.equal(once.sent.filter((s) => s.model === LUNA).length, 2);
  } finally {
    once.restore();
  }
  const twice = models((model) => (model === LUNA ? old : ans("pass")));
  try {
    const r = await post(service(ON), "/review-3", WORK);
    assert.equal(r.status, 502);
    assert.match(r.body.error, /no usable must_fix list.*Nothing was charged/);
  } finally {
    twice.restore();
  }
});

routeTest("GET /reviewers says how far they agreed always, and the line, the rule and the marked prompts only while they're on", async () => {
  const get = async (e: any) => (await app.fetch(new Request("https://x/reviewers"), e, ctx)).json() as any;
  const off = await get(service()), on = await get(service(ON));
  assert.equal(off.how_far_they_agreed, AGREEMENT_TEXT);
  assert.equal("problem_marks" in off, false);
  assert.deepEqual([off.system_prompt, off.multi_part.system_prompt], [REVIEW_SYSTEM, MULTI_SYSTEM]);
  assert.deepEqual([on.problem_marks.the_line, on.problem_marks.counting_rule.name, on.problem_marks.counting_rule.rule], [MARK_LINES, COUNTING_RULE, COUNTING_RULE_TEXT]);
  assert.deepEqual([on.system_prompt, on.multi_part.system_prompt, on.presets.preset_prompt.system_prompt, on.multi_part.preset_prompt.system_prompt], [REVIEW_SYSTEM_MARKS, MULTI_SYSTEM_MARKS, REVIEW_SYSTEM_PRESET_MARKS, MULTI_SYSTEM_PRESET_MARKS]);
  assert.match(on.presets.receipt, /agent-referee-review-v6-preset/);
  // The payment request says what the answer holds. (It's built once per price band and kept, so the two asks take two.)
  const told = async (extra: object, panel?: string[]) => { const r = await post(service({ PAYMENTS_ENABLED: "true", NEW_MODELS_ENABLED: "true", ...extra }), "/review-3", { ...WORK, ...(panel ? { panel } : {}) }); assert.equal(r.status, 402); return JSON.stringify(r.body); };
  assert.match(await told(ON), /"maxAmountRequired":"200000".*each marked must_fix or small/);
  const off402 = await told({}, [OPUS, "openai/gpt-6-astra", "google/gemini-4-neon"]);
  assert.match(off402, /"maxAmountRequired":"500000".*how far the reviewers agreed/);
  assert.doesNotMatch(off402, /must_fix/);
});

test("advice keeps its own prompt and its own priorities: the marks are for reviews", () => {
  const how: any = adviceHow({ task: WORK.task, output: WORK.output } as any);
  assert.doesNotMatch(how.system, /two separate answers/);
  assert.match(how.system, /"consider"/);
});
