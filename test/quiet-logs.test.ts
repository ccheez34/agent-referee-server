// Quiet logs (the owner's yes, Dec 16, 2026: no customer text in any log). A failed reviewer, advisor or judge call logs
// the kind of failure only (a status, a timeout, an unusable or cut-off answer), never the provider's or the parser's
// words, which can quote the text under review. Each case puts a marker in the caller's text, makes the provider fail in
// a way that quotes it back, and checks that no log line holds the marker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Gate } from "../src/gate.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Ledger } from "../src/ledger.ts";
import { MatchRoom } from "../src/match.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { failureKind } from "../src/logic.ts";
import { runOneReviewer } from "../src/review.ts";
import { priceCapNote, runOneJudge } from "../src/judge.ts";
import { ProviderCapError } from "../src/providers.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`quiet-log route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const t = app ? test : test.skip;

const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
const mem = () => {
  const d = new Map<string, unknown>();
  return {
    storage: {
      async get(k: string) { return structuredClone(d.get(k)); },
      async put(k: string, v: unknown) { d.set(k, structuredClone(v)); },
      async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; },
      async list(o: any = {}) { return new Map([...d].filter(([k]) => !o.prefix || k.startsWith(o.prefix)).slice(0, o.limit ?? 1e9)); },
      async setAlarm() {},
      async getAlarm() { return null; },
      async deleteAlarm() {},
    },
  };
};
function ns<T extends { fetch(r: Request): Promise<Response> }>(make: () => T) {
  const objs = new Map<string, T>();
  return { idFromName: (x: string) => x, get: (id: string) => ({ fetch: async (u: string, i?: RequestInit) => { if (!objs.has(id)) objs.set(id, make()); return objs.get(id)!.fetch(new Request(u, i)); } }) };
}
function env(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys,
    PAY_TO: "0x0000000000000000000000000000000000000001",
    NETWORK: "base-sepolia",
    PAYMENTS_ENABLED: "false",
    STAGING: "true",
    FAKE_AI: "false",
    ANTHROPIC_API_KEY: "fake",
    OPENROUTER_API_KEY: "fake",
    MULTI_PART_ENABLED: "true",
    GATES: ns(() => new Gate(mem() as any)),
    HEALTH: ns(() => new Health(mem() as any)),
    ...extra,
  };
  e.LEDGER = ns(() => new Ledger(mem() as any, e));
  e.MATCHES = ns(() => new MatchRoom(mem() as any, e));
  return e;
}
const ctx = { waitUntil() {}, passThroughOnException() {} };
const call = async (e: any, path: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...headers }, body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
};
function captureLogs() {
  const lines: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ["log", "error", "warn"] as const) (console as any)[k] = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  return { lines, restore: () => void Object.assign(console, orig) };
}

const MARK = "QUIETMARK-7f3a-customer-text";
const near = (init?: any) => {
  const sent = String(init?.body ?? "");
  const i = sent.indexOf(MARK);
  return i < 0 ? sent.slice(0, 60) : sent.slice(Math.max(0, i - 20), i + MARK.length + 10);
};
/** Four ways a provider can fail while quoting the request: a 400 whose message quotes it, an answer that echoes it and
 * can't be read, and a timeout or a failed request whose error names it. */
const FAILURES: Array<[string, (u: any, init?: any) => Promise<Response>]> = [
  ["a 400 that quotes the request", async (_u, init) => new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: `Request rejected near: ${near(init)}` } }), { status: 400, headers: { "content-type": "application/json" } })],
  ["an unusable answer that echoes it", async (_u, init) => {
    const text = `I can't review that. You sent: ${near(init)}`;
    return new Response(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn", choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  }],
  ["a timeout whose error names it", async (_u, init) => { const e = new Error(`aborted near: ${near(init)}`); e.name = "TimeoutError"; throw e; }],
  ["a failed request whose error names it", async (_u, init) => { const e = new Error(`fetch failed near: ${near(init)}`); e.name = "TypeError"; throw e; }],
];

async function withFailures(each: (name: string) => Promise<void>) {
  const orig = globalThis.fetch;
  const cap = captureLogs();
  try {
    for (const [name, f] of FAILURES) {
      globalThis.fetch = f as any;
      await each(name);
    }
  } finally {
    globalThis.fetch = orig;
    cap.restore();
  }
  return cap.lines;
}

t("a single review's failures log the kind only, never the caller's text", async () => {
  const lines = await withFailures(async (name) => {
    const r = await call(env(), "/review", { task: "Check this function.", output: `function add(a, b) { return a + b } // ${MARK}`, title: `Title ${MARK}` });
    assert.ok(r.status >= 500, `${name}: ${r.status} ${JSON.stringify(r.body)}`);
  });
  assert.deepEqual(lines.filter((l) => l.includes(MARK)), [], "no log line holds the caller's text");
  assert.ok(lines.some((l) => /review review failed after \d+ms: /.test(l)), "the failures were logged");
  assert.ok(lines.some((l) => /API returned 400/.test(l)) && lines.some((l) => /timed out/.test(l)) && lines.some((l) => /request failed/.test(l)) && lines.some((l) => /unusable or cut-off answer/.test(l)), "each failure was logged by its kind");
});

t("a multi-part review's failures log the kind only, never the caller's text", async () => {
  const lines = await withFailures(async (name) => {
    const r = await call(env(), "/review-3x3", { task: `Check the pieces. ${MARK}`, pieces: [{ name: `Part ${MARK}`, text: `One ${MARK}` }, { text: "Two" }, { text: "Three" }] });
    assert.ok(r.status >= 500, `${name}: ${r.status} ${JSON.stringify(r.body)}`);
  });
  assert.ok(lines.some((l) => /review review-3x3 failed after \d+ms: /.test(l)), "the failures were logged");
  assert.deepEqual(lines.filter((l) => l.includes(MARK)), [], "no log line holds the caller's text");
});

t("a free review's failures log the kind only, never the caller's text", async () => {
  const lines = await withFailures(async (name) => {
    const r = await call(env({ FREE_REVIEW_DAILY_BUDGET_USD: "3.00" }), "/free/review", { task: "Check this function.", output: `function add(a, b) { return a + b } // ${MARK}` });
    assert.ok(r.status >= 500, `${name}: ${r.status} ${JSON.stringify(r.body)}`);
  });
  assert.deepEqual(lines.filter((l) => l.includes(MARK)), [], "no log line holds the caller's text");
  assert.ok(lines.some((l) => /free review review failed after \d+ms: /.test(l)), "the failures were logged");
});

t("the team's advice failures log the kind only, never the caller's text", async () => {
  const team = { TEAM_TOKEN: "test-team-value-of-at-least-32-characters", TEAM_MEMBERS: "5.0", TEAM_MEMBER_DAILY_USD: "25.00", TEAM_DAILY_USD: "110.00" };
  const lines = await withFailures(async (name) => {
    const r = await call(env(team), "/team/advice-3", { task: "Suggest ways to make this clearer.", output: `Some work to improve. ${MARK}` }, { "x-team-token": "test-team-value-of-at-least-32-characters", "x-team-member": "5.0" });
    assert.ok(r.status >= 500, `${name}: ${r.status} ${JSON.stringify(r.body)}`);
  });
  assert.deepEqual(lines.filter((l) => l.includes(MARK)), [], "no log line holds the caller's text");
  assert.ok(lines.some((l) => /advice failed after \d+ms: /.test(l)), "the failures were logged");
});

test("a reviewer call made for advice logs the kind only (runOneReviewer, as the advice tier calls it)", async () => {
  const lines = await withFailures(async (name) => {
    await assert.rejects(
      runOneReviewer({ anthropic: "fake", openrouter: "fake" } as any, "claude-opus-5-5", 1, { task: "Suggest improvements.", output: `Some work ${MARK}` } as any, 2_000, { sleep: async () => {}, how: { where: "advice" } as any }),
      undefined,
      name,
    );
  });
  assert.ok(lines.length > 0, "the failures were logged");
  assert.deepEqual(lines.filter((l) => l.includes(MARK)), [], "no log line holds the caller's text");
});

test("a judge's failures log the kind only, never the submissions", async () => {
  const lines = await withFailures(async (name) => {
    await assert.rejects(
      runOneJudge({ keys: { anthropic: "fake", openrouter: "fake" } as any, model: "openai/gpt-6-luna", formatVersion: "agent-referee-judge-v2", panelist: 1, order: "sorted", rules: "Pick the clearer answer.", submissions: { a: `Answer A ${MARK}`, b: "Answer B" }, callTimeoutMs: 2_000, sleep: async () => {} } as any),
      undefined,
      name,
    );
  });
  assert.deepEqual(lines.filter((l) => l.includes(MARK)), [], "no log line holds the submissions");
  assert.ok(lines.some((l) => /judge openai\/gpt-6-luna panelist 1: (API returned 400|timed out|request failed)/.test(l)), "the failures were logged by kind");
});

test("failureKind names the kind from a fixed list and never repeats the message's words", () => {
  const cases: Array<[string, string]> = [
    [`claude-sonnet-5-5: reviewer timed out after 90s near ${MARK}`, "timed out"],
    [`x: Ran out of time near ${MARK}`, "timed out"],
    [`x: reviewer ran out of tokens before finishing its answer ${MARK}`, "cut off"],
    [`x: google/gemini-4-carbon has no price cap set ${MARK}`, "no price cap set"],
    [`x: reviewer API returned 429: busy near ${MARK}`, "API returned 429"],
    [`x: reviewer API error: invalid request near ${MARK}`, "API error"],
    [`x: reviewer request failed: fetch failed near ${MARK}`, "request failed"],
    [`x: reviewer returned an invalid score for ${MARK}: not a number`, "unusable answer"],
    [`x: reviewer returned unusable output ${MARK}`, "unusable answer"],
    [`something else entirely ${MARK}`, "error"],
  ];
  for (const [msg, want] of cases) {
    assert.equal(failureKind(msg), want, msg);
    assert.equal(failureKind(new Error(msg)), want, `as an Error: ${msg}`);
  }
  const all = cases.map(([m]) => failureKind(m)).join(" ");
  assert.equal(all.includes(MARK), false);
  assert.equal(failureKind(undefined), "error");
});

// The service's own words come first ("<model>: reviewer API returned 500: <the provider's words>"), so they decide the
// kind, whatever the words after them say: a timeout, a price cap or a cut-off.
test("failureKind: the service's own words at the start decide, not the words quoted after them", () => {
  const cases: Array<[string, string]> = [
    [`openai/gpt-6-luna: reviewer API returned 500: upstream says the request timed out ${MARK}`, "API returned 500"],
    [`google/gemini-4-argon: judge API returned 402: ${MARK} (calls to this model carry a price cap of $6 in and $30 out per million tokens; a host priced above it isn't used)`, "API returned 402"],
    [`claude-opus-5-5: judge request failed: the answer was cut off after a timeout ${MARK}`, "request failed"],
    [`x: reviewer API returned 503: ran out of tokens ${MARK}`, "API returned 503"],
    [`claude-sonnet-5-5: reviewer timed out after 90s ${MARK}`, "timed out"],
    ["google/gemini-4-carbon has no price cap set, so the service doesn't call it", "no price cap set"],
  ];
  for (const [msg, want] of cases) assert.equal(failureKind(msg), want, msg);
  assert.equal(cases.map(([m]) => failureKind(m)).join(" ").includes(MARK), false);
});

// Outside words also follow other phrases of the service's own: an error inside a 200 answer, and a score that's named after the
// caller's criterion or seat. They don't pick the kind either. An account limit keeps its status, and a 404 keeps the cap's hint.
test("failureKind: neither a 200 answer's error nor the caller's own names pick the kind; a 404 under a price cap says so", () => {
  const note = priceCapNote("google/gemini-4-argon", 404);
  assert.match(note, /price cap/);
  const cases: Array<[string, string]> = [
    [`x: judge API error: the upstream timed out ${MARK}`, "API error"],
    [`x: reviewer returned an invalid score for Timeout handling: missing ${MARK}`, "unusable answer"],
    [`x: judge returned an invalid score for timeout-labs / Respects the price cap: missing ${MARK}`, "unusable answer"],
    ["x: judge returned an invalid winner", "unusable answer"],
    ["x: reviewer returned no criteria scores", "unusable answer"],
    ["x: judge returned no reasoning", "unusable answer"],
    ["x: advisor returned no suggestions list", "unusable answer"],
    [`x: advisor API returned 500: the advice ran out of time near ${MARK}`, "API returned 500"],
    [new ProviderCapError("claude-opus-5-5", 402, `it timed out, says the text ${MARK}`).message, "API returned 402"],
    [`x: judge timed out after 50s; the text says x: API returned 500 ${MARK}`, "timed out"],
    [`google/gemini-4-argon: judge API returned 404: ${MARK}${note}`, "API returned 404 (a price above the model's cap can cause it)"],
    [`google/gemini-4-argon: judge API returned 404: ${MARK} about a price cap`, "API returned 404"],
  ];
  for (const [msg, want] of cases) assert.equal(failureKind(msg), want, msg);
});
