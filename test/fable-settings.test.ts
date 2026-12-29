// Claude Fable on the reviews (his 09:15 Nov 29, "C now, then A"): held from public review-3 until its fix is measured; a
// team call may still name it. Fable's calls send effort "medium", 16,000 tokens of room and a 200-second limit.
// Claude Opus gets the room too (Dec 29), and a call of up to 130 seconds, with no effort sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { CLAUDE_REVIEWER_SETTINGS, REVIEW_3_HELD_MODELS, REVIEWER_BUDGET_MS, REVIEWER_MAX_TOKENS, runOneReviewer } from "../src/review.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`Fable route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const ctx = { waitUntil() {}, passThroughOnException() {} };
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
const SONNET = "claude-sonnet-5-5", OPUS = "claude-opus-5-5", LUNA = "openai/gpt-6-luna", FLASH = "google/gemini-3.7-flash", SOL = "openai/gpt-6-sol", NEON = "google/gemini-4-neon", FABLE = "claude-fable-5-2", ASTRA = "openai/gpt-6-astra";
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };

test("Fable's reviewer call: effort medium, 16,000 tokens, up to 200 s; Opus the same room with no effort sent; other Claude models unchanged (8,000)", async () => {
  assert.deepEqual(REVIEW_3_HELD_MODELS, [FABLE]);
  assert.deepEqual(CLAUDE_REVIEWER_SETTINGS, { [OPUS]: { maxTokens: 16_000, callTimeoutMs: 130_000 }, [FABLE]: { effort: "medium", maxTokens: 16_000, callTimeoutMs: 200_000 } });
  const orig = globalThis.fetch;
  const seen: any[] = [];
  globalThis.fetch = (async (_u: any, i: any) => {
    seen.push({ body: JSON.parse(i.body), signal: i.signal });
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine. It adds." }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
  }) as any;
  try {
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, FABLE, 1, WORK, undefined, { sleep: async () => {} });
    assert.deepEqual(seen[0].body.output_config, { effort: "medium" });
    assert.equal(seen[0].body.max_tokens, 16_000);
    assert.equal(seen[0].body.temperature, undefined, "Fable refuses sampling parameters");
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, OPUS, 1, WORK, undefined, { sleep: async () => {} });
    assert.equal(seen[1].body.output_config, undefined, "Opus runs at its own default effort, as before");
    assert.equal(seen[1].body.max_tokens, 16_000);
    // the multi-part tiers' own settings ("how") win: no Fable tuning there
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, FABLE, 1, WORK, undefined, { sleep: async () => {}, how: { system: "s", user: "u", anthropicMaxTokens: 12_000, openRouterMaxTokens: 12_000, maxTries: 2, minTryMs: 60_000, callMarginMs: 5_000, parse: () => ({ verdict: "pass", confidence: "high", issues: [], reasoning: "ok" }) } as any });
    assert.equal(seen[2].body.output_config, undefined);
    assert.equal(seen[2].body.max_tokens, 12_000);
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, SONNET, 1, WORK, undefined, { sleep: async () => {} });
    assert.equal(seen[3].body.output_config, undefined);
    assert.equal(seen[3].body.max_tokens, REVIEWER_MAX_TOKENS);
  } finally {
    globalThis.fetch = orig;
  }
});

test("the long calls: Fable's 235 s and Opus's 130 s, so a call that would take 120 s isn't cut at 100 s; Sonnet keeps 100 s", async () => {
  const orig = globalThis.fetch;
  let t = 0;
  globalThis.fetch = (async () => {
    t += 120_000; // a fake clock: each call "takes" 120 s
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine." }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
  }) as any;
  const origTimeout = AbortSignal.timeout;
  const limits: number[] = [];
  (AbortSignal as any).timeout = (ms: number) => (limits.push(ms), origTimeout.call(AbortSignal, ms));
  try {
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, FABLE, 1, WORK, undefined, { sleep: async () => {}, now: () => t });
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, OPUS, 1, WORK, undefined, { sleep: async () => {}, now: () => t });
    await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, SONNET, 1, WORK, undefined, { sleep: async () => {}, now: () => t });
    // Fable's call gets 235 s (the 240 s budget less 5 s), Opus's 130 s; Sonnet's keeps 100 s
    assert.deepEqual(limits, [235_000, 130_000, 100_000]);
  } finally {
    globalThis.fetch = orig;
    (AbortSignal as any).timeout = origTimeout;
  }
});

test("cut off at the token limit: asked again only while as much time is left as that call took, so Opus's full room is one try", async () => {
  const orig = globalThis.fetch, origTimeout = AbortSignal.timeout;
  const reply = (text: string, stop: string) => new Response(JSON.stringify({ content: [{ type: "text", text }], stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
  // Each run: the first answer is cut off after `took` seconds with nothing to read, the second is a good one.
  const run = async (model: string, took: number, first: [string, string] = ["", "max_tokens"]) => {
    let t = 0, calls = 0;
    const limits: number[] = [], cuts: any[] = [];
    globalThis.fetch = (async () => (++calls === 1 ? ((t += took * 1000), reply(...first)) : ((t += 34_000), reply(JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine." }), "end_turn")))) as any;
    (AbortSignal as any).timeout = (ms: number) => (limits.push(ms), origTimeout.call(AbortSignal, ms));
    const got = await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, model, 1, WORK, undefined, { sleep: async () => {}, now: () => t, onCutOff: (c) => cuts.push(c) }).then((v) => v.verdict, (e) => e.message);
    return { got, calls, limits, cuts: cuts.map((c) => [c.model, c.max_tokens, c.try_number]) };
  };
  const RAN_OUT = (m: string) => `${m}: reviewer ran out of tokens before finishing its answer`;
  try {
    // 16,000 tokens of thinking on a fast day, and no answer: 115 s are left of 240, so it isn't asked again.
    assert.deepEqual(await run(OPUS, 125), { got: RAN_OUT(OPUS), calls: 1, limits: [130_000], cuts: [[OPUS, 16_000, 1]] });
    // 8,000 tokens in 85 s, as before: 155 s are left, so it is.
    assert.deepEqual(await run(SONNET, 85), { got: "pass", calls: 2, limits: [100_000, 100_000], cuts: [[SONNET, REVIEWER_MAX_TOKENS, 1]] });
    // The line between them: exactly as much time left as the call took, and a second less.
    assert.equal((await run(OPUS, REVIEWER_BUDGET_MS / 2000)).got, "pass");
    assert.equal((await run(OPUS, REVIEWER_BUDGET_MS / 2000 + 1)).got, RAN_OUT(OPUS));
    // An unreadable answer that wasn't cut off still gets its second try, in the time that is left.
    assert.deepEqual(await run(OPUS, 125, ["not JSON", "end_turn"]), { got: "pass", calls: 2, limits: [130_000, REVIEWER_BUDGET_MS - 125_000], cuts: [] });
  } finally {
    globalThis.fetch = orig;
    (AbortSignal as any).timeout = origTimeout;
  }
});

test("when Opus's first call hangs, enough time is left for an answer as long as its longest so far", async () => {
  const orig = globalThis.fetch, origTimeout = AbortSignal.timeout;
  // The first call never answers and ends at its limit; the second takes `second` seconds, or ends at its own limit.
  const run = async (second: number) => {
    let t = 0, limit = 0, calls = 0;
    (AbortSignal as any).timeout = (ms: number) => ((limit = ms), new AbortController().signal);
    globalThis.fetch = (async () => {
      const takes = ++calls === 1 ? Infinity : second * 1000;
      t += Math.min(takes, limit);
      if (takes > limit) throw new DOMException("timed out", "TimeoutError");
      return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fine." }) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
    }) as any;
    const got = await runOneReviewer({ ANTHROPIC_API_KEY: "a" }, OPUS, 1, WORK, undefined, { sleep: async () => {}, now: () => t }).then((v) => v.verdict, (e) => e.message);
    return { got, calls, seconds: t / 1000 };
  };
  try {
    assert.deepEqual(await run(20), { got: "pass", calls: 2, seconds: 150 });
    assert.deepEqual(await run(95), { got: "pass", calls: 2, seconds: 225 });
    assert.deepEqual(await run(110), { got: "pass", calls: 2, seconds: 240 });
    assert.deepEqual(await run(111), { got: `${OPUS}: reviewer timed out after 110s`, calls: 2, seconds: 240 });
  } finally {
    globalThis.fetch = orig;
    (AbortSignal as any).timeout = origTimeout;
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


routeTest("public review-3 refuses Fable before payment (nothing charged); the team route takes it; /reviewers lists Astra only as stronger", async () => {
  const pub = await req(service({ PAYMENTS_ENABLED: "true" }), "/review-3", { ...WORK, panel: [FABLE, SOL, NEON] });
  assert.equal(pub.status, 400, JSON.stringify(pub.body).slice(0, 300));
  assert.match(pub.body.error, /^claude-fable-5-2 isn't offered on review-3 for now: .* Nothing was charged\.$/);
  const free = await req(service(), "/free/review-3", { ...WORK, panel: [FABLE, SOL, NEON] });
  assert.equal(free.status, 400);
  assert.match(free.body.error, /isn't offered on review-3 for now/);
  const astra = await req(service({ PAYMENTS_ENABLED: "true", NEW_MODELS_ENABLED: "true" }), "/review-3", { ...WORK, panel: [OPUS, ASTRA, NEON] });
  assert.equal(astra.status, 402, "Astra is still offered at the plus price");
  const team = await req(service(), "/team/review-3", { ...WORK, panel: [FABLE, SOL, NEON] }, asTeam);
  assert.equal(team.status, 200, JSON.stringify(team.body).slice(0, 300));
  assert.deepEqual(team.body.receipt.payload.reviewers.models, [FABLE, SOL, NEON]);
  const pro = await req(service(), "/team/review-3-pro", WORK, asTeam);
  assert.equal(pro.status, 200, "review-3-pro (team-only) keeps Fable, for the measurement");
  const r = await req(service(), "/reviewers");
  assert.deepEqual(r.body.stronger_models, [ASTRA]);
  assert.match(r.body.timeouts, /Claude Fable, GPT-6 Astra.*one call of 235 seconds/);
  assert.match(r.body.timeouts, new RegExp(`Claude Opus gets ${CLAUDE_REVIEWER_SETTINGS[OPUS].callTimeoutMs / 1000};`), "the page's number is the code's");
  assert.match(r.body.timeouts, /Claude Opus gets 130;/);
});
