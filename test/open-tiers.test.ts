// review-3-pro and review-5 behind their two switches (REVIEW_3_PRO_OPEN, REVIEW_5_OPEN): while a switch is off, no page offers
// its tier and the route refuses; once it is "true", the route and every page that lists the review tiers open together, with
// the models of the settings and the companies that read the work. A failed review on either isn't charged and counts as
// three of an address's allowed failures; the team's own calls count as one. Route tests need the installed dependencies.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MatchRoom } from "../src/match.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Gate } from "../src/gate.ts";
import { Ledger } from "../src/ledger.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { reviewLimitRefusal } from "../src/paywatch.ts";
import { FAIL_WEIGHT, REVIEW_TIERS, failedOnProviders } from "../src/review.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`open-tiers route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
const TEAM_TOKEN = "t".repeat(40), asTeam = { "x-team-token": TEAM_TOKEN, "x-team-member": "m1" };
const WORK = { task: "Add 2 and 2 and give only the number.", output: "4" };
const PRO = { REVIEW_3_PRO_OPEN: "true" }, FIVE = { REVIEW_5_OPEN: "true" };

function mem() {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list(o: { prefix?: string } = {}) { return new Map([...d.keys()].filter((k) => k.startsWith(o.prefix ?? "")).sort().map((k) => [k, structuredClone(d.get(k))])); }, async deleteAll() { d.clear(); }, async setAlarm() {}, async getAlarm() { return null; }, async deleteAlarm() {} }, blockConcurrencyWhile: async (f: () => Promise<unknown>) => f() };
}
const ns = (make: () => any) => { const objs = new Map<string, any>(); return { idFromName: (n: string) => n, get: (id: string) => { if (!objs.has(id)) objs.set(id, make()); const o = objs.get(id); return { fetch: (u: any, i?: any) => o.fetch(u instanceof Request ? u : new Request(u, i)) }; } }; };
/** The service with payments off and made-up AI answers. asked collects every call to the usage ledger. */
function service(extra: Record<string, unknown> = {}, asked: any[] = []) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys, PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake", FREE_REVIEW_DAILY_BUDGET_USD: "3.00",
    TEAM_TOKEN, TEAM_MEMBERS: "m1", TEAM_MEMBER_DAILY_USD: "50.00", TEAM_DAILY_USD: "80.00",
    GATES: ns(() => new Gate(mem() as any)), HEALTH: ns(() => new Health(mem() as any)), ...extra,
  };
  const ledger = ns(() => new Ledger(mem() as any, e));
  e.LEDGER = { idFromName: ledger.idFromName, get: (id: string) => { const o = ledger.get(id); return { fetch: async (u: any, i?: any) => { const r = u instanceof Request ? u : new Request(u, i); asked.push({ action: new URL(r.url).pathname.slice(1), body: await r.clone().json().catch(() => null) }); return o.fetch(r); } }; } };
  e.MATCHES = ns(() => new MatchRoom(mem() as any, e));
  return e;
}
const ctx = { waitUntil() {}, passThroughOnException() {} };
const call = async (e: any, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const h = { "cf-connecting-ip": "203.0.113.9", ...headers };
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers: h } : { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(body) }), e, ctx);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, body: json };
};
/** Every page that lists what the service sells, as one text each. */
const pages = async (e: any) => ({
  start: await call(e, "/?format=json"), llms: await call(e, "/llms.txt"), landing: await call(e, "/", undefined, { accept: "text/html" }), reviewers: await call(e, "/reviewers"), consent: await call(e, "/consent"),
});
const ways: [string, Record<string, string>, string[]][] = [["both closed", {}, []], ["review-3-pro alone", PRO, ["review-3-pro"]], ["review-5 alone", FIVE, ["review-5"]], ["both open", { ...PRO, ...FIVE }, ["review-3-pro", "review-5"]]];
const quiet = async <T>(f: () => Promise<T>) => { const real = console.error; console.error = () => {}; try { return await f(); } finally { console.error = real; } };

routeTest("a page offers review-3-pro and review-5 only while their own switch is on, with the route, the price and the models of the settings", async () => {
  const about = { "review-3-pro": ["$0.75", "Claude Fable 5.2, GPT-6 Astra and Gemini 4 Carbon"], "review-5": ["$1.00", "Claude Fable 5.2, GPT-6 Astra, Gemini 4 Carbon, Grok 4.7 and Kimi K3.1 Pro"] } as Record<string, string[]>;
  for (const [name, env, open] of ways) {
    const p = await pages(service(env));
    const listed = Object.values(p.start.body.tiers).map((t: any) => t.tier).filter((t) => t in about);
    assert.deepEqual(listed, open, `${name}: GET /`);
    for (const tier of Object.keys(about)) {
      const is = open.includes(tier), [price, models] = about[tier];
      const lines = { "GET /": JSON.stringify(Object.values(p.start.body.tiers).find((t: any) => t.tier === tier) ?? ""), "llms.txt": p.llms.text.split("\n").find((l) => l.startsWith(`- ${tier} (`)) ?? "", "the landing page": p.landing.text.split("\n").find((l) => l.includes(`<td>${tier}</td>`)) ?? "" };
      for (const [page, line] of Object.entries(lines)) {
        if (is) assert.ok(line.includes(price) && line.includes(models), `${name}, ${page}, ${tier}: ${line}`);
        else assert.ok(!line.includes(tier), `${name}, ${page}, ${tier}: ${line}`);
      }
      const row = p.reviewers.body.tiers[tier];
      assert.deepEqual([row.open, /^Not open yet/.test(row.note)], [is, !is], `${name}: GET /reviewers, ${tier}`);
      assert.equal((await call(service(env), `/${tier}`, WORK)).status, is ? 200 : 503, `${name}: POST /${tier}`);
    }
    const routes = ["review", "review-3", ...open];
    assert.ok(p.reviewers.body.how.startsWith(`POST ${routes.map((t) => `/${t}`).join(" or ")} (x402 paid`), `${name}: ${p.reviewers.body.how.slice(0, 90)}`);
    const flow = p.start.body.flow.find((l: string) => l.startsWith("Sealed review (one agent"));
    assert.ok(flow.includes(`POST ${routes.map((t) => `https://x/${t}`).join(" or ")} (x402 paid)`), `${name}: ${flow.slice(0, 160)}`);
    assert.ok(flow.includes(`(${["review-3", ...open].join(", ")} can be split)`), `${name}: ${flow}`);
  }
});

routeTest("the models on the pages are the settings', not a list of their own", async () => {
  const p = await pages(service({ ...PRO, ...FIVE, REVIEW_3_PRO_MODELS: "claude-opus-5-5,openai/gpt-6-astra,google/gemini-4-carbon" }));
  const names = "Claude Opus 5.5, GPT-6 Astra and Gemini 4 Carbon";
  assert.ok(p.llms.text.includes(`(by default ${names})`) && p.landing.text.includes(`${names} by default`) && p.start.text.includes(`(by default ${names})`));
  const ask = await call(service({ ...PRO, PAYMENTS_ENABLED: "true", REVIEW_3_PRO_MODELS: "claude-opus-5-5,openai/gpt-6-astra,google/gemini-4-carbon" }), "/review-3-pro", WORK);
  assert.equal(ask.status, 402);
  assert.ok(ask.body.accepts[0].description.includes(names), ask.body.accepts[0].description);
});

routeTest("the companies that read the work are named with the tier that sends it to them", async () => {
  for (const [name, env, open] of ways) {
    const p = await pages(service(env)), five = open.includes("review-5");
    assert.equal(p.reviewers.body.privacy.includes("; on review-5 also xAI (Grok) and Moonshot AI, through OpenRouter)."), five, `${name}: ${p.reviewers.body.privacy}`);
    assert.ok(!p.reviewers.body.privacy.includes("on review-3-pro"), `${name}: its three are review-3's companies`);
    assert.ok(p.reviewers.body.privacy.includes(`Google and OpenAI through OpenRouter for ${["review-3", ...open].join(", ")}`), `${name}: every open tier that sends the work there: ${p.reviewers.body.privacy}`);
    const read = p.consent.body.read_by.map((c: any) => c.company);
    for (const c of ["Anthropic", "OpenAI", "Google", ...(five ? ["xAI (Grok)", "Moonshot AI"] : [])]) assert.ok(read.includes(c), `${name}: GET /consent names ${c}: ${read}`);
  }
  // with no opt-in models set, only the open tier can bring those two companies into the notice
  const readBy = async (env: Record<string, string>) => (await call(service({ OPT_IN_MODELS: "", ...env }), "/consent")).body.read_by.map((c: any) => c.company);
  for (const env of [{}, PRO]) assert.ok(!(await readBy(env)).some((c: string) => ["xAI (Grok)", "Moonshot AI"].includes(c)), "nobody's text goes there while review-5 is closed");
  assert.ok((await readBy(FIVE)).includes("xAI (Grok)") && (await readBy(FIVE)).includes("Moonshot AI"));
});

routeTest("a failed review-3-pro or review-5 counts as three allowed failures, says so, and is counted by its tier; a failed review-3 as one", async () => {
  for (const [tier, stat] of [["review-3-pro", "paid_failed_review3-pro"], ["review-5", "paid_failed_review5"], ["review-3", ""], ["review", ""]]) {
    const asked: any[] = [], e = service({ ...PRO, ...FIVE }, asked), weight = stat ? 3 : 1;
    const done: number[] = [];
    await quiet(async () => {
      for (let i = 0; i < 12; i++) {
        const r = await call(e, `/${tier}`, WORK, { "x-test-fake-mix": "cut:1" });
        done.push(r.status);
        if (r.status === 502) assert.ok(r.body.error.endsWith(weight === 3 ? "Nothing was charged; this failed review counts as 3 of today's allowed failures. Try again." : "Nothing was charged; try again."), r.body.error);
        else assert.match(r.body.error, /^review_fail_limit: too many failed reviews from your IP address today \(10, plus one per successful review\)/);
      }
    });
    // ten allowed failures: the fourth one of three starts at nine and is the last
    assert.deepEqual(done, Array.from({ length: 12 }, (_, i) => (i < (weight === 3 ? 4 : 10) ? 502 : 429)), tier);
    const fails = asked.filter((a) => a.action === "review-fails" && a.body.record);
    assert.deepEqual([...new Set(fails.map((a) => a.body.weight ?? 1))], [weight], tier);
    assert.equal(asked.filter((a) => a.action === "stat" && a.body.name === "paid_failed").length, fails.length);
    assert.deepEqual([...new Set(asked.filter((a) => a.action === "stat" && a.body.name.startsWith("paid_failed_")).map((a) => a.body.name))], stat ? [stat] : [], tier);
  }
});

test("only a provider's trouble counts as one: 429, any 5xx, no connection, a refused key; any other reason beside it, and it doesn't", () => {
  const ok = { status: "fulfilled", value: {} } as const, no = (m: string) => ({ status: "rejected", reason: new Error(`google/gemini-4-carbon: ${m}`) }) as const;
  const down = ["reviewer API returned 529: Overloaded", "reviewer API returned 500", "reviewer API returned 503: the answer was cut off", "reviewer API returned 429: rate limit", "reviewer request failed: fetch failed", "reviewer API returned 401: invalid x-api-key"];
  const other = ["reviewer ran out of tokens before finishing its answer", "reviewer timed out after 235s", "reviewer returned an invalid score", "reviewer API returned 400: too long", "reviewer API returned 403: your input was flagged", "reviewer API returned 404: no such model"];
  for (const a of down) {
    for (const seats of [[ok, no(a), ok], [no(a), ok, ok], [ok, ok, no(a)], ...down.map((b) => [no(a), ok, no(b)])]) assert.equal(failedOnProviders(seats), true, a);
    for (const b of other) for (const seats of [[no(a), ok, no(b)], [no(b), ok, no(a)], [no(b), no(a), no(a)]]) assert.equal(failedOnProviders(seats), false, `${a} beside ${b}`);
  }
  for (const b of other) assert.equal(failedOnProviders([ok, no(b), ok]), false, b);
});

routeTest("a provider that is down uses up one allowed failure on the dearer tiers too, not three", async () => {
  await Promise.all((["review-3-pro", "review-5"] as const).flatMap((tier) => ["500:1", "429:1"].map(async (mix) => {
    const asked: any[] = [], r = await call(service({ ...PRO, ...FIVE }, asked), `/${tier}`, WORK, { "x-test-fake-mix": mix });
    assert.equal(r.status, 502, `${tier}, ${mix}: ${r.text.slice(0, 160)}`);
    assert.ok(r.body.error.endsWith("Nothing was charged; an AI provider is down or busy, so wait a few minutes and try again."), r.body.error);
    const fails = asked.filter((a) => a.action === "review-fails").map((a) => a.body);
    assert.deepEqual([fails.filter((x) => x.reserve).map((x) => x.weight), fails.filter((x) => x.record).map((x) => x.weight ?? 1)], [[3], [1]], `${tier}, ${mix}: room for three is held while it runs, one is written down`);
    assert.ok(asked.some((a) => a.action === "stat" && a.body.name === `paid_failed_${tier.replace("-", "")}`), `${tier}, ${mix}: still counted as a failure of its tier`);
  })));
});

routeTest("a good review-5 gives its address one more allowed failure, as every review does", async () => {
  const e = service(FIVE), done: number[] = [];
  await quiet(async () => {
    for (const mix of ["", "", "", "cut:1", "cut:1", "cut:1", "cut:1", "cut:1", "cut:1"]) done.push((await call(e, "/review-5", WORK, mix ? { "x-test-fake-mix": mix } : {})).status);
  });
  assert.deepEqual(done, [200, 200, 200, 502, 502, 502, 502, 502, 429], "13 allowed: 0, 3, 6, 9 and 12 are under it, 15 isn't");
});

/** A payment service that finds every payment valid and settles it, and a payment for it. */
function payments() {
  const real = globalThis.fetch, calls = { verify: 0, settle: 0 };
  globalThis.fetch = (async (u: any, init: any) => {
    const url = String(u), payer = init?.body ? JSON.parse(init.body)?.paymentPayload?.payload?.authorization?.from : undefined;
    if (url.endsWith("/verify")) return calls.verify++, new Response(JSON.stringify({ isValid: true, payer }));
    if (url.endsWith("/settle")) return calls.settle++, new Response(JSON.stringify({ success: true, transaction: "0x" + "cd".repeat(32), network: "base-sepolia", payer }));
    return real(u, init);
  }) as any;
  return { calls, restore: () => (globalThis.fetch = real) };
}
const paying = (micro: string) => ({ "x-payment": Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "base-sepolia", payload: { signature: "0x" + "ab".repeat(65), authorization: { from: "0x" + "c".repeat(40), to: "0x0000000000000000000000000000000000000001", value: micro, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: "0x" + "1".repeat(64) } } })).toString("base64") });

routeTest("paid for real: a good one settles once at its price; a failed one takes no money and counts as three, also when only the payment service took the payment for a good one", async () => {
  for (const [tier, price] of [["review-3-pro", "750000"], ["review-5", "1000000"]]) {
    const open = { ...PRO, ...FIVE, PAYMENTS_ENABLED: "true" };
    const ask = await call(service(open), `/${tier}`, WORK);
    assert.deepEqual([ask.status, ask.body.accepts[0].maxAmountRequired], [402, price], tier);
    // the second payment signs for less than the price: the service's own quick look passes it by, and the payment service decides
    for (const [micro, mix, status, settled] of [[price, "", 200, 1], [price, "cut:1", 502, 0], ["40000", "cut:1", 502, 0]] as const) {
      const f = payments(), asked: any[] = [];
      try {
        const r = await quiet(() => call(service(open, asked), `/${tier}`, WORK, { ...paying(micro), ...(mix ? { "x-test-fake-mix": mix } : {}) }));
        assert.deepEqual([r.status, f.calls.settle], [status, settled], `${tier}, ${micro}, ${mix}: ${r.text.slice(0, 200)}`);
        const fails = asked.filter((x) => x.action === "review-fails").map((x) => x.body);
        assert.deepEqual(fails.filter((x) => x.reserve).map((x) => x.weight ?? 1), [3], `${tier}, ${micro}: room for three failures is held`);
        assert.deepEqual(fails.filter((x) => x.record).map((x) => x.weight ?? 1), status === 502 ? [3] : [], `${tier}, ${micro}: what is written down`);
      } finally { f.restore(); }
    }
  }
});

routeTest("the team's own calls count as one failure each, and their answer stays as it was", async () => {
  const asked: any[] = [], e = service({}, asked);
  const r = await quiet(() => call(e, "/team/review-3-pro", WORK, { ...asTeam, "x-test-fake-mix": "cut:1" }));
  assert.equal(r.status, 502);
  assert.ok(r.body.error.endsWith("Nothing was charged; try again.") && Array.isArray(r.body.calls), r.body.error);
  for (const a of asked.filter((x) => x.action === "review-fails")) assert.equal(a.body.weight ?? 1, 1, JSON.stringify(a.body));
  assert.ok(!asked.some((a) => a.action === "stat" && String(a.body.name).startsWith("paid_failed")));
});

routeTest("the pages say what a failed one uses up, for the tiers that are open", async () => {
  const says: Record<string, string> = { "both closed": "", "review-3-pro alone": "a failed review-3-pro uses up 3 of them, 1 if an AI provider was down", "review-5 alone": "a failed review-5 uses up 3 of them, 1 if an AI provider was down", "both open": "a failed review-3-pro or review-5 uses up 3 of them, 1 if an AI provider was down" };
  for (const [name, env] of ways) {
    const p = await pages(service(env)), text = says[name];
    for (const [page, body] of [["GET /", p.start.text], ["llms.txt", p.llms.text]]) {
      assert.equal(body.includes("uses up 3 of them"), !!text, `${name}, ${page}`);
      assert.ok(body.includes(text ? `plus one per successful review; ${text})` : "plus one per successful review)"), `${name}, ${page}`);
    }
    const limit = p.reviewers.body.failed_review_limit;
    assert.ok(text ? limit.includes(`provider hour. A${text.slice(1)}; it costs the service more. If failed`) : limit.includes("provider hour. If failed"), `${name}: ${limit}`);
  }
});

test("the number of reviews that may run at once counts them by their weight", () => {
  const at = (weight: number | undefined, f = {}) => /about (\d+) at a time/.exec(reviewLimitRefusal({ reason: "too_many_in_flight", count: 0, ok: 0, ...f }, 10, 20, weight).message)?.[1];
  assert.deepEqual([at(undefined), at(1), at(3), at(3, { count: 9 }), at(3, { count: 10 })], ["30", "30", "10", "7", "6"]);
  assert.equal(/about (\d+) at a time/.exec(reviewLimitRefusal({ reason: "too_many_in_flight", count: 10, ok: 0 }, 10, 1, 3).message)?.[1], "1", "never none at all");
  assert.deepEqual(REVIEW_TIERS.map((t) => FAIL_WEIGHT[t]), [1, 1, 3, 3]);
});

routeTest("an address may have ten of them running at once, and the eleventh is told so", async () => {
  const e = service({ ...FIVE, FAKE_AI_DELAY_MS: "300-400" });
  const all = await Promise.all(Array.from({ length: 11 }, () => call(e, "/review-5", WORK)));
  const busy = all.filter((r) => r.status === 503);
  assert.equal(all.filter((r) => r.status === 200).length, 10, all.map((r) => r.status).join());
  assert.equal(busy.length, 1);
  assert.match(busy[0].body.error, /too many of your reviews are running at once \(about 10 at a time from one address\)/);
});

routeTest("a closed five-reviewer tier for three pieces points to a route that is open", async () => {
  assert.match((await call(service(), "/review-5x3", {})).body.error, /POST \/review-3 reviews one piece of up to \d+ characters\.$/);
  assert.match((await call(service(FIVE), "/review-5x3-max", {})).body.error, /POST \/review-5 reviews one piece of up to \d+ characters with the same five reviewers\.$/);
});
