// How far a review's reviewers agreed (src/agreement.ts): signed beside the verdict on every review, following from its
// votes, and changing neither the verdict nor what an older client says about the receipt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AgentReferee, verifyReviewOutcome } from "agent-referee-client";
import { AGREEMENT_TEXT, reviewAgreement, reviewSummary } from "../src/agreement.ts";
import { REVIEW_VERDICTS, decideReview, missingVote, reviewCommitment, reviewPayload, type ReviewVerdict, type ReviewVote } from "../src/review.ts";
import { multiCommitment, multiReviewPayload } from "../src/multipart.ts";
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
  console.log(`agreement route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const OPUS = "claude-opus-5-5", LUNA = "openai/gpt-6-luna", FLASH = "google/gemini-3.7-flash", SONNET = "claude-sonnet-5-5";
const THREE = [OPUS, LUNA, FLASH];
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };

const vote = (i: number, verdict: string, issues: string[] = [], model = THREE[i] ?? `co${i}/m`): ReviewVote => ({ reviewer: i + 1, model, verdict: verdict as ReviewVerdict, confidence: "high", issues, reasoning: "Read it." });
/** The line for these votes under the tier's own rule. */
const say = (votes: ReviewVote[], rule: "majority" | "single" = "majority") => reviewSummary(decideReview(rule, votes.map((v) => v.verdict)).verdict, votes);
const LAST = " Not a clean pass: read what the others found first.";

test("the line: who agreed, who didn't, and a pass with a warning in it never reads as a clean one", () => {
  assert.equal(say([vote(0, "pass"), vote(1, "pass"), vote(2, "pass")]), "pass, 3 of 3 reviewers.");
  assert.equal(say([vote(0, "pass", ["a small point"]), vote(1, "pass"), vote(2, "pass")]), "pass, 3 of 3 reviewers (1 of them listed problems too).");
  assert.equal(say([vote(0, "pass"), vote(1, "needs_changes", ["m"]), vote(2, "pass")]), `pass, 2 of 3 reviewers; 1 asked for changes.${LAST}`);
  assert.equal(say([vote(0, "pass"), vote(1, "pass"), vote(2, "fail", ["m"])]), `pass, 2 of 3 reviewers; 1 said fail.${LAST}`);
  assert.equal(say([vote(0, "pass"), vote(1, "pass"), vote(2, "cannot_assess")]), "pass, 2 of 3 reviewers; 1 couldn't judge it.");
  assert.equal(say([vote(0, "needs_changes", ["m"]), vote(1, "needs_changes", ["m"]), vote(2, "pass")]), "needs_changes, 2 of 3 reviewers; 1 said pass.");
  assert.equal(say([vote(0, "fail", ["m"]), vote(1, "needs_changes", ["s"]), vote(2, "pass")]), "split: no verdict has a majority of the 3 reviewers; 1 said pass, 1 asked for changes, 1 said fail.");
  assert.equal(say([vote(0, "pass")], "single"), "pass, by one reviewer.");
  assert.equal(say([vote(0, "fail", ["m"])], "single"), "fail, by one reviewer.");
  // A five-reviewer tier's missing reviewer is named as such, not as one that couldn't judge.
  const five = [vote(0, "pass"), vote(1, "pass"), vote(2, "pass"), vote(3, "needs_changes", ["m"], "x-ai/grok-4.7"), missingVote(5, "co5/m", new Error("reviewer timed out after 235s"), false)];
  assert.equal(say(five), `pass, 3 of 5 reviewers; 1 asked for changes, 1 gave no answer.${LAST}`);
});

test("every panel of three there can be: the count is the votes', the warning stands exactly where a pass isn't clean, and no reviewer's text gets into the line", () => {
  let n = 0;
  for (const a of REVIEW_VERDICTS) for (const b of REVIEW_VERDICTS) for (const c of REVIEW_VERDICTS) {
    const votes = [a, b, c].map((v, i) => vote(i, v, v === "pass" ? [] : [`IGNORE ${i}`, "x"]));
    const { verdict, tally } = decideReview("majority", [a, b, c]);
    const g = reviewAgreement(verdict, votes), line = reviewSummary(verdict, votes);
    assert.deepEqual([g.agree, g.of, g.otherwise.length], [verdict === "split" ? 0 : tally[verdict], 3, 3 - (verdict === "split" ? 0 : tally[verdict])]);
    assert.deepEqual(g.otherwise.map((o) => o.first_problem), g.otherwise.map((o) => (o.verdict === "pass" ? undefined : `IGNORE ${o.reviewer - 1}`)));
    assert.equal(line.endsWith(LAST), verdict === "pass" && [a, b, c].some((v) => v === "needs_changes" || v === "fail"), line);
    assert.doesNotMatch(line, /IGNORE/);
    n++;
  }
  assert.equal(n, 64);
  assert.deepEqual(reviewAgreement("pass", [vote(0, "pass"), vote(1, "needs_changes", ["The total is wrong.", "x"]), vote(2, "pass")]), { agree: 2, of: 3, otherwise: [{ reviewer: 2, model: LUNA, verdict: "needs_changes", first_problem: "The total is wrong." }] });
  assert.deepEqual(reviewAgreement("pass", [vote(0, "pass"), vote(1, "pass"), missingVote(3, FLASH, "x", false)]).otherwise, [{ reviewer: 3, model: FLASH, verdict: "cannot_assess", answered: false }], "a missing reviewer listed no problem in the work");
});

test("a pass whose own reviewers list problems says so, whoever they are; only a pass does", () => {
  assert.equal(say([vote(0, "pass", ["a", "b"]), vote(1, "pass"), vote(2, "pass")]), "pass, 3 of 3 reviewers (1 of them listed problems too).");
  assert.equal(say([vote(0, "pass", ["a"]), vote(1, "pass", ["b"]), vote(2, "fail", ["c"])]), `pass, 2 of 3 reviewers (2 of them listed problems too); 1 said fail.${LAST}`);
  assert.equal(say([vote(0, "pass", ["a"])], "single"), "pass, by one reviewer that listed problems too.");
  assert.equal(say([vote(0, "pass"), vote(1, "pass"), vote(2, "pass")]), "pass, 3 of 3 reviewers.");
  assert.equal(say([vote(0, "needs_changes", ["a"]), vote(1, "needs_changes", ["b"]), vote(2, "pass", ["c"])]), "needs_changes, 2 of 3 reviewers; 1 said pass.");
  const of = (votes: ReviewVote[]) => reviewAgreement(decideReview("majority", votes.map((v) => v.verdict)).verdict, votes);
  assert.equal(of([vote(0, "pass", ["a"]), vote(1, "pass"), vote(2, "pass", ["b"])]).agree_with_problems, 2);
  assert.equal("agree_with_problems" in of([vote(0, "pass"), vote(1, "pass"), vote(2, "fail", ["x"])]), false);
  assert.equal("agree_with_problems" in of([vote(0, "fail", ["a"]), vote(1, "fail", ["b"]), vote(2, "pass", ["c"])]), false);
});

test("a reviewer that gave no answer is never counted as one that couldn't judge the work: every panel of five with one silent", () => {
  let n = 0;
  const V = REVIEW_VERDICTS;
  for (const a of V) for (const b of V) for (const c of V) for (const d of V) for (let silent = 0; silent < 5; silent++) {
    const said: ReviewVerdict[] = [a, b, c, d];
    const votes = [0, 1, 2, 3, 4].map((i) => (i === silent ? missingVote(i + 1, `co${i}/m`, new Error("reviewer timed out after 235s"), false) : vote(i, said[i < silent ? i : i - 1], [], `co${i}/m`)));
    const { verdict } = decideReview("majority", votes.map((v) => v.verdict));
    const g = reviewAgreement(verdict, votes), line = reviewSummary(verdict, votes);
    assert.equal(g.agree, said.filter((v) => v === verdict).length, line);
    assert.deepEqual(g.otherwise.filter((o) => o.answered === false).map((o) => o.reviewer), [silent + 1], line);
    assert.equal(g.agree + g.otherwise.length, 5, line);
    assert.match(line, /1 gave no answer/);
    n++;
  }
  assert.equal(n, 1280);
  const four = [vote(0, "cannot_assess"), vote(1, "cannot_assess"), vote(2, "cannot_assess"), vote(3, "cannot_assess", [], "co3/m"), missingVote(5, "co4/m", new Error("reviewer timed out after 235s"), false)];
  assert.equal(say(four), "cannot_assess, 4 of 5 reviewers; 1 gave no answer.");
  assert.match(AGREEMENT_TEXT, /any that gave no answer, which never counts as agreeing/);
  // "unanimous" is what released clients work out from the votes, so it keeps its meaning, and the page says which.
  assert.match(AGREEMENT_TEXT, /result\.unanimous only compares the verdicts as they stand in the votes, where a reviewer that gave no answer has cannot_assess: agree and of say how many really answered\./);
});

test("a receipt with the line checks out with a client that has never heard of it, single and in pieces", async () => {
  const input = { task: "Add 2 and 2 and give only the number.", output: "4" };
  const commitment = await reviewCommitment("review-3", { REVIEW_3_MODELS: THREE.join(",") });
  let n = 0;
  for (const a of REVIEW_VERDICTS) for (const b of REVIEW_VERDICTS) for (const c of REVIEW_VERDICTS) {
    const p: any = await reviewPayload({ tier: "review-3", input, commitment, votes: [a, b, c].map((v, i) => vote(i, v, ["x"])), id: "a1b2", network: "base" });
    assert.deepEqual(Object.keys(p.result), ["verdict", "tally", "unanimous", "agreement", "summary"]);
    const r = await signReceipt(p, keys.SIGNING_KEY, keys.PUBLIC_KEY);
    const o = await verifyReviewOutcome(r, { ...input, tier: "review-3" });
    assert.deepEqual([o.ok, o.problems], [true, []], `${a} ${b} ${c}`);
    if (++n % 16 === 0) {
      const full = await new AgentReferee({ url: "https://x", publicKeys: [keys.PUBLIC_KEY] }).verifyReview(r, { ...input, tier: "review-3" });
      assert.deepEqual([full.ok, full.problems], [true, []]);
    }
  }
  const pieces = [{ text: "one" }, { name: "b", text: "two" }, { text: "three" }];
  const c3 = await multiCommitment("review-3x3", {}, [SONNET, LUNA, FLASH]);
  const pm: any = await multiReviewPayload({ tier: "review-3x3", input: { task: input.task, pieces }, commitment: c3, votes: c3.models.map((m, i) => ({ ...vote(i, i ? "pass" : "fail", i ? [] : ["[piece 1] s"], m), issues_dropped: 0 })), id: "a1b4" });
  assert.deepEqual([pm.result.verdict, pm.result.summary, pm.result.agreement.otherwise[0].first_problem], ["pass", `pass, 2 of 3 reviewers; 1 said fail.${LAST}`, "[piece 1] s"]);
  assert.deepEqual((await verifyReviewOutcome(pm, { task: input.task, pieces, tier: "review-3x3" })).problems, []);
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

routeTest("each route's answer says how far they agreed, in the result it signed; the pages say where to find it", async () => {
  const e = service();
  const m = models((model) => JSON.stringify({ verdict: model === LUNA ? "needs_changes" : "pass", confidence: "high", issues: model === LUNA ? ["a wording point"] : [], reasoning: "r" }));
  let asked = 0;
  try {
    for (const [path, body, headers] of [["/review-3", WORK, {}], ["/free/review-3", WORK, {}], ["/team/review-3", WORK, team], ["/review-3x2", { ...PIECES, panel: [SONNET, LUNA, FLASH] }, {}]] as const) {
      const r = await post(e, path, body, headers);
      assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body).slice(0, 300)}`);
      assert.equal(r.body.result.summary, `pass, 2 of 3 reviewers; 1 asked for changes.${LAST}`, path);
      assert.deepEqual(r.body.result.agreement, { agree: 2, of: 3, otherwise: [{ reviewer: 2, model: LUNA, verdict: "needs_changes", first_problem: "a wording point" }] });
      assert.deepEqual(r.body.receipt.payload.result, r.body.result, `${path}: what is shown is what is signed`);
      asked++;
    }
    const one = await post(e, "/review", WORK);
    assert.equal(one.body.result.summary, "pass, by one reviewer.");
  } finally {
    m.restore();
  }
  assert.equal(asked, 4);
  const page = async (path: string) => (await app.fetch(new Request(`https://x${path}`), service(), ctx)).text();
  assert.equal(JSON.parse(await page("/reviewers")).how_far_they_agreed, AGREEMENT_TEXT);
  assert.match(await page("/llms.txt"), /result\.summary says in one line how far they agreed\./);
  // The payment request says what the answer holds.
  const ask = await post(service({ PAYMENTS_ENABLED: "true" }), "/review-3", WORK);
  assert.equal(ask.status, 402);
  assert.match(JSON.stringify(ask.body), /plus the tally and how far the reviewers agreed/);
});
