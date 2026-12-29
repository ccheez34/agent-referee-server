// Review presets (presets.ts; his 04:41 and 05:21 Nov 29): a preset adds the service's FOCUS block, its criteria when the
// request has none, and on review-3 its suggested panel when the request names none. Reviews without a preset keep the
// v3 prompt byte for byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { validateCriteria, sha256Hex, canonicalJson } from "../src/logic.ts";
import { PRESET_NAMES, REVIEW_PRESETS, findPreset, presetFocusText, presetSha256 } from "../src/presets.ts";
import {
  REVIEW_FORMAT_VERSION, REVIEW_MESSAGE_FORMAT, REVIEW_MESSAGE_FORMAT_PRESET, REVIEW_PRESET_FORMAT_VERSION, REVIEW_SYSTEM, REVIEW_SYSTEM_PRESET,
  REVIEW_LIMITS, buildReviewMessage, reviewCommitment, reviewInputChars, runOneReviewer, validateReview,
} from "../src/review.ts";
import { modelPool } from "../src/judge.ts";
import { MULTI_FORMAT_VERSION, MULTI_PRESET_FORMAT_VERSION, MULTI_SYSTEM, MULTI_SYSTEM_PRESET, multiPresetPromptSha, multiPromptSha, multiReviewerHow, validateMultiReview } from "../src/multipart.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`preset route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const ctx = { waitUntil() {}, passThroughOnException() {} };
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };

const OPUS = "claude-opus-5-5", LUNA = "openai/gpt-6-luna", ARGON = "google/gemini-4-argon", FLASH = "google/gemini-3.7-flash", SOL = "openai/gpt-6-sol", NEON = "google/gemini-4-neon";
const V3_PROMPT = "6ddeb4657d84f1a4346b452ce7bb431404dbe1f05bdac62b54372628c9fa031e"; // main 06a62fb's review prompt_sha256 (v3, until Dec 15)
const V5_PROMPT = "9d505b357b42d310e8631d3cd7bf2323c8b8d3c4daa9d7b38f6483dfa1a4e22d"; // review-v5's prompt_sha256 (the TASK's and the OUTPUT's boundary lines, Dec 15; amended by BM-1, by the issue line's 300 characters and by BM-1c's line on criterion names, before its first deploy; 9bffe01fcece before BM-1c's line)
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };

test("the six presets, in order; each one's criteria pass the request rules; review-3 panels are model_pool models from three companies", () => {
  assert.deepEqual(PRESET_NAMES, ["code-review", "handoff", "fact-check", "data-organization", "writing", "evidence"]);
  for (const p of REVIEW_PRESETS) {
    assert.equal(p.version, 1, p.name);
    assert.deepEqual(validateCriteria(p.criteria), p.criteria, p.name);
    assert.ok(p.focus.length >= 3 && p.focus.every((f) => f.length > 10 && !/\n/.test(f)), p.name);
    if (p.panel_review_3) {
      assert.equal(p.panel_review_3.length, 3);
      for (const m of p.panel_review_3) assert.ok(modelPool({}).includes(m), `${p.name}: ${m} is in model_pool`);
      assert.equal(new Set(p.panel_review_3.map((m) => (m.includes("/") ? m.split("/")[0] : "anthropic"))).size, 3);
    }
  }
  assert.deepEqual(findPreset("code-review")!.panel_review_3, [OPUS, LUNA, ARGON]);
  assert.equal(findPreset("nope"), undefined);
  assert.equal(findPreset(7), undefined);
  assert.throws(() => (REVIEW_PRESETS as any).push({}), "the list is frozen");
});

// A preset is fixed text: a changed word is a new version. These are every version 1's sha256, so an edit in place fails here.
const PRESET_SHA256: Record<string, string> = {
  "code-review": "2b640b608dcb05e17e27c6f59503b899b8e003437a1a51f82dc6e350ed726f4c",
  handoff: "2e2982674e7765682cec94bf19f4b2b56fde28f4106cf733331059bf2eba9019",
  "fact-check": "c76657d4a6185fd3022b5533b88b9eaa3d4f68a6ddde63fa7db8bf018c58a359",
  "data-organization": "3455c2ee3c0088956726d7042a91259dd4f33cf7f74c69b857a3898f67671329",
  writing: "65ff700da204cbaf62aff31ace42c245d63d6ce32f27d537d6a301c510589f77",
  evidence: "7ab667dac4fe076e1b2a5e86a8dd19a8aaf7082d9f483788b0c12c54021f8ad1",
};
test("each preset's sha256 is pinned: changing a word means a new version, never an edit in place", async () => {
  for (const p of REVIEW_PRESETS) assert.equal(await presetSha256(p), PRESET_SHA256[p.name], p.name);
  assert.equal(Object.keys(PRESET_SHA256).length, REVIEW_PRESETS.length);
});

test("the evidence preset: what the reviewers are told, in order, ending with what a pass is", () => {
  const p = findPreset("evidence")!;
  const says = [
    /^Expect tool output about the work .*the task is met if it shows the work done\. Nothing proves it genuine; an agent's own words show nothing\.$/,
    /each part of the task, find what shows it done.*nothing shows, or that the choice of base, command or files hides/,
    /success word counts only with what's behind it: not an empty result, .*counts that don't add up, an unasked filter, no exit code\.$/,
    /list those that bear on the task, count the rest/,
    /^Contradictions\. A cut is only a note, unless it hides part of the task/,
    /^Unasked changes that could break something/,
    /^Every part shown done and none in doubt is a pass, .*cannot_assess, naming what would/,
  ];
  assert.equal(p.focus.length, says.length);
  says.forEach((re, i) => assert.match(p.focus[i], re));
  // The points reach the reviewers as plain bullets, so none may refer to another by a number.
  assert.ok(p.focus.every((f) => !/\bpoints? \d/.test(f)));
  assert.match(p.purpose, /never the agent's own summary\. Treat cannot_assess as not passed, read every vote, and check that the receipt's task_sha256 is your own task's\.$/);
  assert.equal(p.panel_review_3, undefined, "every tier keeps its own panel");
});

test("the preset prompt: the plain one plus one paragraph; the message gets a <focus> block after the task; reviews without a preset keep the plain one", async () => {
  assert.equal(REVIEW_FORMAT_VERSION, "agent-referee-review-v5");
  assert.equal(REVIEW_PRESET_FORMAT_VERSION, "agent-referee-review-v5-preset");
  const extra = REVIEW_SYSTEM_PRESET.length - REVIEW_SYSTEM.length;
  assert.ok(extra > 100 && extra < 500);
  const at = REVIEW_SYSTEM_PRESET.indexOf("You will also receive a FOCUS");
  assert.equal(REVIEW_SYSTEM_PRESET.slice(0, at) + REVIEW_SYSTEM_PRESET.slice(at + extra), REVIEW_SYSTEM, "only the paragraph was added");
  assert.match(REVIEW_SYSTEM_PRESET, /never by the agent/);
  assert.match(REVIEW_MESSAGE_FORMAT_PRESET, /<focus>/);
  assert.doesNotMatch(REVIEW_MESSAGE_FORMAT, /focus/);
  const plain = await reviewCommitment("review-3", {});
  assert.equal(plain.prompt_sha256, V5_PROMPT, "no preset: the plain format's fingerprint");
  assert.notEqual(plain.prompt_sha256, V3_PROMPT, "v5 moved it from v3's");
  assert.equal(plain.format_version, REVIEW_FORMAT_VERSION);
  const pre = await reviewCommitment("review-3", {}, undefined, undefined, 0, Date.now(), { preset: true });
  assert.equal(pre.format_version, REVIEW_PRESET_FORMAT_VERSION);
  assert.equal(pre.prompt_sha256, await sha256Hex(`${REVIEW_PRESET_FORMAT_VERSION}\n${REVIEW_SYSTEM_PRESET}\n${REVIEW_MESSAGE_FORMAT_PRESET}`));
  const p = findPreset("handoff")!;
  const msg = buildReviewMessage("T task here", "O", undefined, p.criteria, presetFocusText(p));
  assert.ok(msg.indexOf("=====END TASK ") < msg.indexOf("<focus>\nPreset handoff v1.") && msg.indexOf("</focus>") < msg.indexOf("<criteria>") && msg.indexOf("</criteria>") < msg.indexOf("=====OUTPUT "));
  assert.equal(buildReviewMessage("T task here", "O", undefined, undefined, undefined, "0123456789abcdef"), "=====TASK 0123456789abcdef=====\nT task here\n=====END TASK 0123456789abcdef=====\n\n=====OUTPUT 0123456789abcdef=====\nO\n=====END OUTPUT 0123456789abcdef=====", "no focus: no focus block");
});

test("validateReview: preset fills criteria and review-3's panel only when the request has none; unknown names refused; free keeps the default panel", () => {
  const v = validateReview({ ...WORK, preset: "code-review" }, "review-3");
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.deepEqual(v.value.criteria, findPreset("code-review")!.criteria);
  assert.deepEqual(v.value.panel, [OPUS, LUNA, ARGON]);
  assert.deepEqual({ ...v.value.preset, focus: undefined }, { name: "code-review", version: 1, focus: undefined, criteria_from: "preset", panel_from: "preset" });
  assert.equal(v.value.preset!.focus, presetFocusText(findPreset("code-review")!));
  assert.equal(reviewInputChars(v.value), WORK.task.length + WORK.output.length + v.value.preset!.focus.length);
  const own = validateReview({ ...WORK, preset: "code-review", criteria: [{ name: "speed", weight: 1 }], panel: [OPUS, SOL, NEON] }, "review-3");
  assert.ok(own.ok && own.value.preset!.criteria_from === "request" && own.value.preset!.panel_from === "request");
  assert.ok(own.ok && own.value.criteria!.length === 1 && (own.value.panel as string[])[1] === SOL);
  const free = validateReview({ ...WORK, preset: "code-review" }, "review-3", { presetPanel: false });
  assert.ok(free.ok && free.value.panel === undefined && free.value.preset!.panel_from === "tier default" && free.value.criteria!.length === 5);
  for (const t of ["review", "review-3-pro", "review-5"] as const) {
    const o = validateReview({ ...WORK, preset: "code-review" }, t);
    assert.ok(o.ok && o.value.panel === undefined && o.value.preset!.panel_from === "tier default", t);
  }
  const fc = validateReview({ ...WORK, preset: "fact-check" }, "review-3");
  assert.ok(fc.ok && fc.value.panel === undefined && fc.value.preset!.panel_from === "tier default", "no suggestion: review-3's default");
  for (const bad of ["nope", "", "Code-Review", 3, null, ["code-review"]]) {
    const r = validateReview({ ...WORK, preset: bad }, "review-3");
    assert.ok(!r.ok && /preset must be one of: code-review, handoff, fact-check, data-organization, writing, evidence \(/.test(r.error), String(bad));
  }
  assert.ok(validateReview(WORK, "review-3").ok && (validateReview(WORK, "review-3") as any).value.preset === undefined);
  // The longest task plus the longest focus still fits review-3's long-input rule's counting (no light model on the preset panel).
  const longest = Math.max(...REVIEW_PRESETS.map((p) => presetFocusText(p).length));
  assert.ok(longest < 1200, `focus text ${longest} characters`);
  assert.ok(REVIEW_LIMITS.maxTask > 0);
});

test("runOneReviewer sends the preset system prompt and the focus block when the input has a preset, and the plain one otherwise", async () => {
  const orig = globalThis.fetch;
  const seen: any[] = [];
  globalThis.fetch = (async (_u: any, i: any) => {
    seen.push(JSON.parse(i.body));
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine. It adds.", scores: Object.fromEntries(findPreset("writing")!.criteria.map((c) => [c.name, 9])) }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
  }) as any;
  try {
    const v = validateReview({ ...WORK, preset: "writing" }, "review");
    assert.ok(v.ok);
    if (!v.ok) return;
    const vote = await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, OPUS, 1, v.value, undefined, { sleep: async () => {} });
    assert.equal(vote.verdict, "pass");
    assert.equal(vote.total, 9 * 100);
    assert.equal(seen[0].system, REVIEW_SYSTEM_PRESET);
    assert.match(seen[0].messages[0].content, /=====END TASK [0-9a-f]{16}=====\n\n<focus>\nPreset writing v1\. When judging the OUTPUT, also look at:\n- Does it say/);
    const plain = validateReview(WORK, "review");
    assert.ok(plain.ok);
    if (!plain.ok) return;
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, OPUS, 1, plain.value, undefined, { sleep: async () => {} });
    assert.equal(seen[1].system, REVIEW_SYSTEM);
    assert.doesNotMatch(seen[1].messages[0].content, /<focus>/);
  } finally {
    globalThis.fetch = orig;
  }
});

// ---------- routes ----------
const TEAM_TOKEN = "t".repeat(40);
function memFull() {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list(o: { prefix?: string } = {}) { return new Map([...d.keys()].filter((k) => k.startsWith(o.prefix ?? "")).sort().map((k) => [k, structuredClone(d.get(k))])); }, async deleteAll() { d.clear(); }, async setAlarm() {} } };
}
const ns = (make: () => any) => { const objs = new Map<string, any>(); return { idFromName: (n: string) => n, get: (id: string) => { if (!objs.has(id)) objs.set(id, make()); const o = objs.get(id); return { fetch: (u: any, i?: any) => o.fetch(u instanceof Request ? u : new Request(u, i)) }; } }; };
function service(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys,
    REVIEW_3_MODELS: [OPUS, SOL, NEON].join(","),
    PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake",
    FREE_REVIEW_DAILY_BUDGET_USD: "3.00",
    TEAM_TOKEN, TEAM_MEMBERS: "1.0,2.0,3.0,4.0,5.0", TEAM_MEMBER_DAILY_USD: "5.00", TEAM_DAILY_USD: "8.00",
    GATES: ns(() => new Gate(memFull() as any)),
    HEALTH: ns(() => new Health(memFull() as any)),
    ...extra,
  };
  e.LEDGER = ns(() => new Ledger(memFull() as any, e));
  e.MATCHES = ns(() => new MatchRoom(memFull() as any, e));
  return e;
}
const req = async (e: any, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers: { "cf-connecting-ip": "203.0.113.7", ...headers } } : { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
};
const asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "5.0" };

routeTest("a review-3 with the code-review preset: its panel, criteria and prompt; the receipt names the preset; the price is review-3's", async () => {
  const e = service();
  const r = await req(e, "/review-3", { ...WORK, preset: "code-review" });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const p = r.body.receipt.payload;
  assert.deepEqual(p.reviewers.models, [OPUS, LUNA, ARGON]);
  assert.equal(p.reviewers.format_version, REVIEW_PRESET_FORMAT_VERSION);
  assert.deepEqual(p.criteria, findPreset("code-review")!.criteria);
  assert.deepEqual(p.preset, { name: "code-review", version: 1, sha256: await presetSha256(findPreset("code-review")!), criteria_from: "preset", panel_from: "preset" });
  assert.equal(p.task_sha256, await sha256Hex(WORK.task), "task_sha256 is still of the agent's own task");
  assert.ok(r.body.votes.every((v: any) => typeof v.total === "number"));
  const pay = await req(service({ PAYMENTS_ENABLED: "true" }), "/review-3", { ...WORK, preset: "code-review" });
  assert.equal(pay.status, 402);
  assert.match(JSON.stringify(pay.body), /"maxAmountRequired":"300000"/, "review-3's standard price, $0.30");
  // no preset: v3, no preset field
  const plain = await req(e, "/review-3", WORK);
  assert.equal(plain.body.receipt.payload.reviewers.prompt_sha256, V5_PROMPT);
  assert.equal(plain.body.receipt.payload.preset, undefined);
});

routeTest("own criteria and panel win; free reviews keep the default panel; the team route and unknown presets", async () => {
  const e = service();
  const own = await req(e, "/team/review-3", { ...WORK, preset: "handoff", panel: [OPUS, LUNA, FLASH], criteria: [{ name: "brevity", weight: 2 }] }, asTeam);
  assert.equal(own.status, 200, JSON.stringify(own.body).slice(0, 300));
  assert.deepEqual(own.body.receipt.payload.criteria, [{ name: "brevity", weight: 2 }]);
  assert.equal(own.body.receipt.payload.preset.panel_from, "request");
  assert.equal(own.body.receipt.payload.preset.criteria_from, "request");
  const free = await req(e, "/free/review-3", { ...WORK, preset: "code-review" });
  assert.equal(free.status, 200, JSON.stringify(free.body).slice(0, 300));
  assert.deepEqual(free.body.receipt.payload.reviewers.models, [OPUS, SOL, NEON]);
  assert.equal(free.body.receipt.payload.preset.panel_from, "tier default");
  assert.equal(free.body.receipt.payload.reviewers.format_version, REVIEW_PRESET_FORMAT_VERSION);
  const one = await req(e, "/review", { ...WORK, preset: "fact-check" });
  assert.equal(one.status, 200, JSON.stringify(one.body).slice(0, 300));
  assert.equal(one.body.receipt.payload.preset.name, "fact-check");
  const bad = await req(e, "/review-3", { ...WORK, preset: "poetry" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /^preset must be one of: .* Nothing was charged\.$/);
  const freeBad = await req(e, "/free/review", { ...WORK, preset: "poetry" });
  assert.equal(freeBad.status, 400);
  assert.match(freeBad.body.error, /Your free review wasn't used\.$/);
});

routeTest("the multi-part tiers take a preset: focus and criteria, the tier's own panel, the multi preset prompt; v4-multi unchanged without one", async () => {
  const e = service({ MULTI_PART_ENABLED: "true" });
  const body = { task: WORK.task, pieces: [{ text: "function add(a, b) {" }, { text: "  return a + b;\n}" }] };
  const m = await req(e, "/team/review-3x2", { ...body, preset: "code-review" }, asTeam);
  assert.equal(m.status, 200, JSON.stringify(m.body).slice(0, 300));
  const p = m.body.receipt.payload;
  assert.equal(p.reviewers.format_version, MULTI_PRESET_FORMAT_VERSION);
  assert.equal(p.reviewers.prompt_sha256, await multiPresetPromptSha());
  assert.deepEqual(p.criteria, findPreset("code-review")!.criteria);
  assert.deepEqual(p.preset, { name: "code-review", version: 1, sha256: await presetSha256(findPreset("code-review")!), criteria_from: "preset", panel_from: "tier default" });
  assert.ok(!p.reviewers.models.includes(OPUS), "the tier's own eligible models, not code-review's review-3 panel");
  const plain = await req(e, "/team/review-3x2", body, asTeam);
  assert.equal(plain.status, 200);
  assert.equal(plain.body.receipt.payload.reviewers.format_version, MULTI_FORMAT_VERSION);
  assert.equal(plain.body.receipt.payload.reviewers.prompt_sha256, await multiPromptSha());
  assert.equal(plain.body.receipt.payload.preset, undefined);
  const bad = await req(e, "/team/review-3x2", { ...body, preset: "poetry" }, asTeam);
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /^preset must be one of: /);
  // the message and prompt the reviewers get
  const v = validateMultiReview({ ...body, preset: "writing" }, "review-3x2");
  assert.ok(v.ok);
  if (!v.ok) return;
  const how = multiReviewerHow("openai/gpt-6-luna", v.value, "0123456789abcdef");
  assert.equal(how.system, MULTI_SYSTEM_PRESET);
  assert.match(how.user!, /<\/task>\n\n<focus>\nPreset writing v1\. When judging the work, also look at:/);
  const vp = validateMultiReview(body, "review-3x2");
  assert.ok(vp.ok && multiReviewerHow("openai/gpt-6-luna", vp.value, "0123456789abcdef").system === MULTI_SYSTEM);
  const extra = MULTI_SYSTEM_PRESET.length - MULTI_SYSTEM.length;
  const at = MULTI_SYSTEM_PRESET.indexOf("You will also receive a FOCUS");
  assert.equal(MULTI_SYSTEM_PRESET.slice(0, at) + MULTI_SYSTEM_PRESET.slice(at + extra), MULTI_SYSTEM, "only the paragraph was added");
});

routeTest("the evidence preset on one piece and on several: its criteria only when the request has none; the receipt names it", async () => {
  const e = service({ MULTI_PART_ENABLED: "true" });
  const task = "Fix the crash on an empty list in total(), and keep the other tests passing.";
  const diff = "diff --git a/total.js b/total.js\n-  return xs.reduce((a, b) => a + b);\n+  return xs.reduce((a, b) => a + b, 0);";
  const log = "$ npm test\ntests 12\npass 12\nfail 0\nexit code 0";
  const want = { name: "evidence", version: 1, sha256: PRESET_SHA256.evidence, panel_from: "tier default" };
  const one = await req(e, "/review-3", { task, output: `${diff}\n${log}`, preset: "evidence" });
  assert.equal(one.status, 200, JSON.stringify(one.body).slice(0, 300));
  assert.deepEqual(one.body.receipt.payload.preset, { ...want, criteria_from: "preset" });
  assert.deepEqual(one.body.receipt.payload.criteria, findPreset("evidence")!.criteria);
  assert.deepEqual(one.body.receipt.payload.reviewers.models, [OPUS, SOL, NEON], "review-3's default panel");
  const own = await req(e, "/review-3", { task, output: log, preset: "evidence", criteria: [{ name: "crash fixed", weight: 1 }] });
  assert.equal(own.status, 200, JSON.stringify(own.body).slice(0, 300));
  assert.deepEqual(own.body.receipt.payload.criteria, [{ name: "crash fixed", weight: 1 }]);
  assert.deepEqual(own.body.receipt.payload.preset, { ...want, criteria_from: "request" });
  const parts = await req(e, "/team/review-3x2", { task, pieces: [{ name: "diff", text: diff }, { name: "test output", text: log }], preset: "evidence" }, asTeam);
  assert.equal(parts.status, 200, JSON.stringify(parts.body).slice(0, 300));
  assert.deepEqual(parts.body.receipt.payload.preset, { ...want, criteria_from: "preset" });
  assert.deepEqual(parts.body.receipt.payload.criteria, findPreset("evidence")!.criteria);
});

routeTest("GET /reviewers lists the presets with their sha256, focus text and the preset prompt's fingerprint", async () => {
  const r = await req(service(), "/reviewers");
  const pr = r.body.presets;
  assert.deepEqual(pr.list.map((p: any) => p.definition.name), PRESET_NAMES);
  for (const p of pr.list) {
    const def = findPreset(p.definition.name)!;
    assert.deepEqual(p.definition, def, "listed untouched");
    assert.equal(p.sha256, await presetSha256(def));
    assert.equal(p.sha256, await sha256Hex(canonicalJson(p.definition)), "hashing the listed definition (as JSON from the wire) gives its sha256");
    assert.equal(p.focus_text, presetFocusText(def));
  }
  assert.deepEqual(pr.list.find((p: any) => p.definition.name === "code-review").review_3_panel, [OPUS, LUNA, ARGON]);
  assert.match(pr.list.find((p: any) => p.definition.name === "writing").review_3_panel, /^review-3's default panel/);
  assert.equal(pr.list.find((p: any) => p.definition.name === "writing").definition.panel_review_3, undefined);
  assert.match(r.body.free.how, /preset included/);
  assert.equal(pr.preset_prompt.format_version, REVIEW_PRESET_FORMAT_VERSION);
  assert.equal(pr.preset_prompt.prompt_sha256, await sha256Hex(`${REVIEW_PRESET_FORMAT_VERSION}\n${REVIEW_SYSTEM_PRESET}\n${REVIEW_MESSAGE_FORMAT_PRESET}`));
  assert.equal(r.body.tiers["review-3"].prompt_sha256, V5_PROMPT);
  assert.match(r.body.how, /preset\?/);
});
