// Settling up: POST /settle-up tells the store what was paid and by which payment. The store takes that off the debt,
// writes it down whatever else has happened to the wallet, does nothing the second time it sees the same payment, and
// lets the wallet back in only when nothing is owed. A mark on the record keeps two settle-ups for one wallet apart.
// The first four tests are the four cases found in review: each fails on the code before this change.
// Needs the installed dependencies (hono, x402-hono): run with npm test on a machine where npm install has run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Gate } from "../src/gate.ts";
import { Health, SETTLE_MARK_MS, MAX_SETTLE_MICRO, _resetHealthCaches, _setSettleWaits } from "../src/health.ts";
import { Ledger } from "../src/ledger.ts";
import { MatchRoom } from "../src/match.ts";
import { _clearSnapshots } from "../src/gateclient.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`settle-up tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const t = app ? test : test.skip;

const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
const mem = () => {
  const d = new Map<string, unknown>();
  return { d, storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list() { return new Map(d); }, async deleteAll() { d.clear(); }, async setAlarm() {}, async getAlarm() { return null; } } };
};
/** A namespace of objects, as the tests of the routes have it. `before` runs ahead of each request to an object. */
function ns<T extends { fetch(r: Request): Promise<Response> }>(make: () => T) {
  const objs = new Map<string, T>();
  const n = {
    objs,
    before: null as null | ((action: string, obj: T) => Promise<void> | void),
    idFromName: (x: string) => x,
    get: (id: string) => ({
      fetch: async (u: string, i?: RequestInit) => {
        if (!objs.has(id)) objs.set(id, make());
        if (n.before) await n.before(new URL(u).pathname.slice(1), objs.get(id)!);
        return objs.get(id)!.fetch(new Request(u, i));
      },
    }),
  };
  return n;
}
const PAYEE = "0x0000000000000000000000000000000000000001";
const W = "0x" + "7".repeat(40);
const tx = (n: number) => "0x" + n.toString(16).padStart(64, "0");
/** An environment with payments on and a health store whose storage and object the test can reach. */
function world(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  _setSettleWaits([1, 1, 1], [5, 5]);
  const m = mem(), h = new Health(m as any);
  const health = ns(() => h);
  const e: any = { ...keys, PAY_TO: PAYEE, NETWORK: "base-sepolia", PAYMENTS_ENABLED: "true", STAGING: "true", FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake", ADMIN_TOKEN: "a".repeat(40), CLAUDE_JUDGES_ENABLED: "true", SETTLE_FAIL_PAUSE_AFTER: "99", GATES: ns(() => new Gate(mem() as any)), HEALTH: health, ...extra };
  e.LEDGER = ns(() => new Ledger(mem() as any, e));
  e.MATCHES = ns(() => new MatchRoom(mem() as any, e));
  const ask = async (action: string, body?: unknown) => {
    const r = await h.fetch(new Request(`https://health/${action}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) }));
    return { status: r.status, body: (await r.json()) as any };
  };
  const record = () => (m.d.get("wallet_records") as any)?.[W];
  return { e, m, h, health, ask, record, blocked: () => (m.d.get("blocked_wallets") ?? []) as string[] };
}
const ctx = { waitUntil() {}, passThroughOnException() {} };
const call = async (e: any, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await app.fetch(new Request(`https://x${path}`, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers }, body: JSON.stringify(body) }), e, ctx);
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
};
/** A payment, good for as long as the payment library's own client signs one: the 120 seconds that the price asks for. */
const payHeader = (from: string, value = "50000", nonce = 1, goodForS = 120) =>
  Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "base-sepolia", payload: { signature: "0x" + "ab".repeat(65), authorization: { from, to: PAYEE, value, validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + goodForS), nonce: "0x" + String(nonce).repeat(64) } } })).toString("base64");
const pay = { "x-payment": payHeader(W) };
/** The facilitator: verify says valid; settle does what `settle` says, and each payment it takes gets a transaction of its own. */
function fakeFacilitator(settle: "ok" | "fail", verify: "ok" | "invalid" = "ok") {
  const orig = globalThis.fetch;
  const calls = { verify: 0, settle: 0, taken: [] as string[] };
  globalThis.fetch = (async (u: any, init: any) => {
    const url = String(u), body = init?.body ? JSON.parse(init.body) : {};
    const payer = body?.paymentPayload?.payload?.authorization?.from;
    if (url.endsWith("/verify")) {
      calls.verify++;
      return new Response(JSON.stringify(verify === "ok" ? { isValid: true, payer } : { isValid: false, invalidReason: "insufficient_funds", payer }), { status: 200 });
    }
    if (url.endsWith("/settle")) {
      calls.settle++;
      if (settle === "fail") return new Response(JSON.stringify({ success: false, errorReason: "insufficient_funds", transaction: "", network: "base-sepolia", payer }), { status: 200 });
      calls.taken.push(tx(calls.taken.length + 1));
      return new Response(JSON.stringify({ success: true, transaction: calls.taken.at(-1), network: "base-sepolia", payer }), { status: 200 });
    }
    return orig(u, init);
  }) as any;
  return { calls, restore: () => (globalThis.fetch = orig) };
}
/** A wallet that owes $0.05 with one strike: the store is told of a payment that failed to settle, as the paid routes tell it. */
async function owing(extra: Record<string, unknown> = {}) {
  const w = world(extra);
  assert.equal((await w.ask("settle-failure", { wallet: W, micro: 50_000, strike: true, detail: "/review: insufficient_funds", pause_after: 99 })).status, 200);
  assert.deepEqual([w.blocked(), w.record().owed_micro, w.record().strikes.length], [[W], 50_000, 1]);
  return w;
}
const settledEntries = (r: any) => r.history.filter((h: any) => h.what === "settled up").map((h: any) => [h.micro, h.detail]);
const quiet = async <T>(f: () => Promise<T>): Promise<{ out: T; lines: string[] }> => {
  const real = console.error, lines: string[] = [];
  console.error = (...a: unknown[]) => lines.push(a.join(" "));
  try { return { out: await f(), lines }; } finally { console.error = real; }
};
const soon = (ms = 40) => new Promise((r) => setTimeout(r, ms));

t("the store doesn't answer in the second after the payment: it is asked again, the payment is taken once and written down, and the wallet can pay again", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  let down = 1;
  w.health.before = (action) => { if (action === "settled-up" && down-- > 0) throw new Error("object unavailable"); };
  try {
    const p = await call(w.e, "/settle-up", { wallet: W }, pay);
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual([p.body.settled, p.body.unblocked, p.body.paid, p.body.still_owes, p.body.transaction], [true, true, "$0.05", null, tx(1)]);
    assert.ok(p.headers.get("x-payment-response"));
    assert.equal(f.calls.settle, 1, "one payment");
    assert.deepEqual([w.blocked(), w.record().owed_micro, settledEntries(w.record())], [[], 0, [[50_000, tx(1)]]]);
    assert.equal(w.record().settling, undefined, "the mark is off");
    const again = await call(w.e, "/settle-up", { wallet: W }, pay);
    assert.equal(again.status, 400, "nothing is left to settle");
    assert.equal(f.calls.settle, 1, "and nothing more is taken");
  } finally { f.restore(); }
});

t("two settle-ups for one wallet at the same moment: one payment is taken, and the other is told to wait, with nothing charged", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  try {
    const two = await Promise.all([1, 2].map(() => call(w.e, "/settle-up", { wallet: W }, pay)));
    assert.deepEqual(two.map((r) => r.status).sort(), [200, 409], JSON.stringify(two.map((r) => r.body)));
    const waited = two.find((r) => r.status === 409)!;
    assert.match(waited.body.error, /^A settle-up for this wallet is under way\. Try again in \d+ seconds\. Nothing was charged\.$/);
    assert.ok(Number(waited.headers.get("retry-after")) > 0 && Number(waited.headers.get("retry-after")) <= SETTLE_MARK_MS / 1000);
    assert.equal(f.calls.settle, 1, "one payment for one debt");
    assert.deepEqual([w.blocked(), w.record().owed_micro, settledEntries(w.record())], [[], 0, [[50_000, tx(1)]]]);
  } finally { f.restore(); }
});

t("another payment fails while the settle-up is on its way, not by the payer's fault: what was paid comes off the debt, the rest is still owed, and the wallet stays refused", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  let once = 1;
  w.health.before = async (action, h) => {
    if (action === "settled-up" && once-- > 0) await h.fetch(new Request("https://health/settle-failure", { method: "POST", body: JSON.stringify({ wallet: W, micro: 2_500_000, strike: false, detail: "/judge: facilitator down", pause_after: 99 }) }));
  };
  try {
    const p = await call(w.e, "/settle-up", { wallet: W }, pay);
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual([p.body.settled, p.body.paid, p.body.still_owes, p.body.unblocked, p.body.transaction], [true, "$0.05", "$2.50", false, tx(1)]);
    assert.match(p.body.note, /still owes \$2\.50: pay it the same way\.$/);
    assert.deepEqual([w.blocked(), w.record().owed_micro, w.record().permanent, settledEntries(w.record())], [[W], 2_500_000, false, [[50_000, tx(1)]]], "the $0.05 cleared $0.05, and the history says so");
    const st = await call(w.e, `/settle-up?wallet=${W}`);
    assert.deepEqual([st.body.blocked, st.body.owes, st.body.can_settle_up, "settling" in st.body], [true, "$2.50", true, false]);
    // The rest is paid the same way, and then the wallet is let back in.
    const rest = await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "2500000") });
    assert.deepEqual([rest.status, rest.body.unblocked, rest.body.paid, rest.body.still_owes], [200, true, "$2.50", null], JSON.stringify(rest.body));
    assert.deepEqual([w.blocked(), w.record().owed_micro, settledEntries(w.record())], [[], 0, [[50_000, tx(1)], [2_500_000, tx(2)]]]);
  } finally { f.restore(); }
});

t("a second strike lands while the settle-up is on its way: the payment is taken once, answered without an error, and stands in the banned wallet's record", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  let once = 1;
  w.health.before = async (action, h) => {
    if (action === "settled-up" && once-- > 0) await h.fetch(new Request("https://health/settle-failure", { method: "POST", body: JSON.stringify({ wallet: W, micro: 2_500_000, strike: true, detail: "/judge: insufficient_funds", pause_after: 99 }) }));
  };
  try {
    const p = await call(w.e, "/settle-up", { wallet: W }, pay);
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual([p.body.settled, p.body.paid, p.body.still_owes, p.body.unblocked, p.body.strikes, p.body.transaction], [true, "$0.05", "$2.50", false, 2, tx(1)]);
    assert.match(p.body.note, /^The payment is on record, and this wallet can't pay here/);
    assert.deepEqual([w.blocked(), w.record().permanent, w.record().owed_micro, settledEntries(w.record())], [[W], true, 2_500_000, [[50_000, tx(1)]]]);
    assert.equal(f.calls.settle, 1);
    assert.equal((await call(w.e, "/settle-up", { wallet: W }, pay)).status, 403, "a banned wallet can't settle up, before any payment");
    assert.equal(f.calls.settle, 1);
  } finally { f.restore(); }
});

t("the store never answers: the payment that was taken is answered with 200 and its transaction, never with an error, and it is written down when the store is back", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  let down = 4; // the first try and the three after it
  w.health.before = (action) => { if (action === "settled-up" && down-- > 0) throw new Error("object unavailable"); };
  try {
    const { out: p, lines } = await quiet(() => call(w.e, "/settle-up", { wallet: W }, pay));
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual([p.body.settled, p.body.recorded, p.body.unblocked, p.body.paid, p.body.transaction], [true, false, false, "$0.05", tx(1)]);
    assert.match(p.body.note, /don't pay again: write to hello@agentreferee\.ai with this transaction\.$/);
    assert.ok(p.headers.get("x-payment-response"));
    assert.deepEqual(lines.map((l) => JSON.parse(l).health_event), ["settle_up_unrecorded"]);
    assert.deepEqual(JSON.parse(lines[0]), { health_event: "settle_up_unrecorded", wallet: W, paid_micro: 50_000, tx: tx(1) });
    await soon();
    assert.deepEqual([w.blocked(), w.record().owed_micro, settledEntries(w.record())], [[], 0, [[50_000, tx(1)]]], "the try in the background wrote it down");
    assert.equal(f.calls.settle, 1);
  } finally { f.restore(); }
  // And when it stays down for every try, the log names the payment as lost to the store, once.
  const v = await owing(), g = fakeFacilitator("ok");
  v.health.before = (action) => { if (action === "settled-up") throw new Error("object unavailable"); };
  try {
    const { lines } = await quiet(async () => { const r = await call(v.e, "/settle-up", { wallet: W }, pay); await soon(); return r; });
    assert.deepEqual(lines.map((l) => JSON.parse(l).health_event), ["settle_up_unrecorded", "settle_up_lost"]);
    assert.deepEqual([v.blocked(), v.record().owed_micro], [[W], 50_000]);
  } finally { g.restore(); }
});

t("the mark: a request that only asks the price sets none; a payment that fails takes its mark off; a wrong payer sets none", async () => {
  const w = await owing();
  const fail = fakeFacilitator("fail");
  try {
    const challenge = await call(w.e, "/settle-up", { wallet: W });
    assert.equal(challenge.status, 402);
    assert.equal(challenge.body.accepts[0].maxAmountRequired, "50000");
    assert.equal(w.record().settling, undefined, "asking the price marks nothing");
    assert.equal((await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader("0x" + "8".repeat(40)) })).status, 400, "another wallet can't pay it");
    assert.equal(w.record().settling, undefined, "and marks nothing");
    let seen: unknown;
    w.health.before = (action) => { if (action === "settle-end") seen = w.record().settling; };
    const p = await call(w.e, "/settle-up", { wallet: W }, pay);
    assert.notEqual(p.status, 200, "the payment failed");
    assert.equal(typeof seen, "number", "the mark was on while the payment was tried");
    assert.equal(w.record().settling, undefined, "and is off again");
    assert.deepEqual([w.blocked(), w.record().owed_micro, settledEntries(w.record())], [[W], 50_000, []]);
  } finally { fail.restore(); }
  // A payment that the payment step refuses before any money moves never sets one: its sender hasn't been checked.
  const invalid = fakeFacilitator("ok", "invalid");
  try {
    let begun = 0;
    w.health.before = (action) => { if (action === "settle-begin") begun++; };
    const p = await call(w.e, "/settle-up", { wallet: W }, pay);
    assert.equal(p.status, 402, JSON.stringify(p.body));
    assert.deepEqual([invalid.calls.verify, invalid.calls.settle], [1, 0]);
    assert.deepEqual([begun, w.record().settling], [0, undefined], "no mark, not even while the payment was looked at");
  } finally { invalid.restore(); }
  const ok = fakeFacilitator("ok");
  try {
    w.health.before = null;
    const p = await call(w.e, "/settle-up", { wallet: W }, pay);
    assert.deepEqual([p.status, p.body.unblocked], [200, true], "the next try goes through at once");
  } finally { ok.restore(); }
});

t("the mark in the store: one of two at once may go; it runs out after its time; only its own settle-up takes it off; the operator's unblock takes it off", async () => {
  const w = await owing();
  let now = 1_800_000_000_000;
  w.h.now = () => now;
  const two = await Promise.all([1, 2].map(() => w.ask("settle-begin", { wallet: W })));
  assert.deepEqual(two.map((r) => r.body.go).sort(), [false, true]);
  const first = two.find((r) => r.body.go)!.body, second = two.find((r) => !r.body.go)!.body;
  assert.deepEqual([first.mark, first.owed_micro, first.settling], [now, 50_000, true]);
  assert.deepEqual([second.busy, second.retry_after_s, second.owed_micro], [true, SETTLE_MARK_MS / 1000, 50_000]);
  assert.deepEqual((await w.ask(`wallet?wallet=${W}`)).body, { wallet: W, blocked: true, owed_micro: 50_000, strikes: 1, permanent: false, settling: true });
  now += SETTLE_MARK_MS - 1;
  assert.deepEqual([(await w.ask("settle-begin", { wallet: W })).body.busy, (await w.ask("settle-begin", { wallet: W })).body.retry_after_s], [true, 1], "one millisecond before its end it still holds");
  assert.equal((await w.ask("settle-end", { wallet: W, mark: first.mark + 1 })).body.cleared, false, "another settle-up's end doesn't take it off");
  assert.equal(w.record().settling, first.mark);
  now += 1;
  assert.equal("settling" in (await w.ask(`wallet?wallet=${W}`)).body, false, "run out");
  const next = (await w.ask("settle-begin", { wallet: W })).body;
  assert.deepEqual([next.go, next.mark], [true, now], "a mark that ran out lets the next one through");
  assert.equal((await w.ask("settle-end", { wallet: W, mark: first.mark })).body.cleared, false, "the old settle-up can't take the new mark off");
  assert.equal((await w.ask("settle-end", { wallet: W, mark: next.mark })).body.cleared, true);
  assert.equal(w.record().settling, undefined);
  // A mark from a clock that ran ahead doesn't hold anybody up.
  const recs: any = w.m.d.get("wallet_records");
  recs[W].settling = now + 10 * SETTLE_MARK_MS;
  w.m.d.set("wallet_records", recs);
  assert.equal((await w.ask("settle-begin", { wallet: W })).body.go, true);
  // The operator's unblock takes the mark off with the rest.
  assert.equal((await w.ask("unblock", { wallet: W })).body.unblocked, true);
  assert.deepEqual([w.record().settling, w.record().owed_micro], [undefined, 0]);
  // A wallet that can't settle up gets no mark: not blocked, nothing on file, banned for good.
  assert.deepEqual([(await w.ask("settle-begin", { wallet: W })).body.go, w.record().settling], [false, undefined]);
  const other = "0x" + "5".repeat(40);
  assert.deepEqual((await w.ask("settle-begin", { wallet: other })).body, { wallet: other, blocked: false, owed_micro: null, strikes: 0, permanent: false, go: false });
});

t("the store's settled-up: the same payment twice changes nothing; a part of the debt leaves the rest owed; what it takes is checked", async () => {
  const w = await owing();
  await w.ask("settle-failure", { wallet: W, micro: 50_000, strike: false, detail: "x", pause_after: 99 });
  assert.equal(w.record().owed_micro, 100_000);
  const a = (await w.ask("settled-up", { wallet: W, paid_micro: 50_000, tx: tx(1) })).body;
  assert.deepEqual(a, { paid_micro: 50_000, owed_micro: 50_000, unblocked: false, permanent: false, strikes: 1, repeat: false, unplaced: false });
  const before = structuredClone(w.record());
  const b = (await w.ask("settled-up", { wallet: W, paid_micro: 50_000, tx: tx(1) })).body;
  assert.deepEqual(b, { ...a, repeat: true });
  assert.deepEqual(w.record(), before, "the record is as it was");
  assert.deepEqual(w.blocked(), [W]);
  const c = (await w.ask("settled-up", { wallet: W, paid_micro: 50_000, tx: tx(2) })).body;
  assert.deepEqual(c, { paid_micro: 50_000, owed_micro: 0, unblocked: true, permanent: false, strikes: 1, repeat: false, unplaced: false });
  assert.deepEqual([w.blocked(), settledEntries(w.record())], [[], [[50_000, tx(1)], [50_000, tx(2)]]]);
  // More than was owed never makes a debt below zero, and the history keeps what was paid.
  await w.ask("settle-failure", { wallet: W, micro: 10_000, strike: false, detail: "x", pause_after: 99 });
  const d = (await w.ask("settled-up", { wallet: W, paid_micro: 30_000, tx: tx(3) })).body;
  assert.deepEqual([d.owed_micro, d.unblocked, settledEntries(w.record()).at(-1)], [0, true, [30_000, tx(3)]]);
  // A wallet that is banned for good stays refused when it has paid everything: only the operator lifts a ban.
  const V = "0x" + "4".repeat(40);
  for (const _ of [1, 2]) await w.ask("settle-failure", { wallet: V, micro: 25_000, strike: true, detail: "x", pause_after: 99 });
  const banned = (await w.ask("settled-up", { wallet: V, paid_micro: 50_000, tx: tx(4) })).body;
  assert.deepEqual(banned, { paid_micro: 50_000, owed_micro: 0, unblocked: false, permanent: true, strikes: 2, repeat: false, unplaced: false });
  assert.deepEqual(w.blocked(), [V]);
  // What it takes: a wallet, a whole amount above zero and within the cap, and a payment's name in one of its three forms.
  const kept = structuredClone(w.record());
  for (const bad of [{ wallet: W }, { wallet: W, paid_micro: 50_000 }, { wallet: W, tx: tx(9) }, { wallet: "0x12", paid_micro: 1, tx: tx(9) }, { wallet: W, paid_micro: 0, tx: tx(9) }, { wallet: W, paid_micro: -5, tx: tx(9) }, { wallet: W, paid_micro: 0.5, tx: tx(9) }, { wallet: W, paid_micro: "50000", tx: tx(9) }, { wallet: W, paid_micro: MAX_SETTLE_MICRO + 1, tx: tx(9) }, { wallet: W, paid_micro: 1, tx: "" }, { wallet: W, paid_micro: 1, tx: "0x12" }, { wallet: W, paid_micro: 1, tx: tx(9).toUpperCase() }, { wallet: W, paid_micro: 1, tx: "0x" + "AB".repeat(32) }, { wallet: W, paid_micro: 1, tx: 7 }])
    assert.equal((await w.ask("settled-up", bad)).status, 400, JSON.stringify(bad));
  assert.deepEqual(w.record(), kept, "a refused call changes nothing");
  for (const good of ["x402:" + "ab".repeat(20), "off:1798059000000", tx(10)])
    assert.equal((await w.ask("settled-up", { wallet: W, paid_micro: 1, tx: good })).status, 200, good);
  assert.equal((await w.ask("settled-up", { wallet: W, paid_micro: MAX_SETTLE_MICRO, tx: tx(11) })).status, 200);
});

t("with payments switched off in the settings a settle-up clears the debt, under a payment name that says so; and the standing shows a settle-up under way", async () => {
  const w = await owing({ PAYMENTS_ENABLED: "false" });
  // A settle-up is under way: the standing says so, and a second one waits.
  const mark = (await w.ask("settle-begin", { wallet: W })).body.mark;
  const st = await call(w.e, `/settle-up?wallet=${W}`);
  assert.deepEqual([st.body.settling, st.body.can_settle_up, st.body.owes], [true, false, "$0.05"]);
  const waits = await call(w.e, "/settle-up", { wallet: W });
  assert.equal(waits.status, 409);
  await w.ask("settle-end", { wallet: W, mark });
  assert.equal((await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader("0x" + "8".repeat(40)) })).status, 400, "a payment header from another wallet is refused here too");
  assert.deepEqual([w.blocked(), w.record().owed_micro, w.record().settling], [[W], 50_000, undefined]);
  const p = await call(w.e, "/settle-up", { wallet: W });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.deepEqual([p.body.settled, p.body.unblocked, p.body.paid, p.body.still_owes], [true, true, "$0.05", null]);
  assert.match(p.body.transaction, /^off:\d+$/);
  assert.match(p.body.warning, /^One strike is on file/);
  assert.deepEqual([w.blocked(), w.record().owed_micro, settledEntries(w.record())], [[], 0, [[50_000, p.body.transaction]]]);
});

t("a settlement that names no transaction: each payment still gets a name of its own, and the store is told what the payment signs for", async () => {
  const w = await owing(), orig = globalThis.fetch;
  await w.ask("settle-failure", { wallet: W, micro: 50_000, strike: false, detail: "x", pause_after: 99 });
  globalThis.fetch = (async (u: any, init: any) => {
    const url = String(u), payer = init?.body ? JSON.parse(init.body)?.paymentPayload?.payload?.authorization?.from : undefined;
    if (url.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer }), { status: 200 });
    if (url.endsWith("/settle")) return new Response(JSON.stringify({ success: true, transaction: "", network: "base-sepolia", payer }), { status: 200 });
    return orig(u, init);
  }) as any;
  try {
    // It owes $0.10. The first payment signs for $0.06: that is what the store is told, and $0.04 is still owed.
    const p = await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "60000", 2) });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual([p.body.paid, p.body.still_owes, p.body.unblocked], ["$0.06", "$0.04", false]);
    assert.match(p.body.transaction, /^x402:[0-9a-f]{40}$/);
    const q = await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "40000", 3) });
    assert.deepEqual([q.status, q.body.paid, q.body.still_owes, q.body.unblocked], [200, "$0.04", null, true], JSON.stringify(q.body));
    assert.match(q.body.transaction, /^x402:[0-9a-f]{40}$/);
    assert.notEqual(q.body.transaction, p.body.transaction, "two payments, two names");
    assert.deepEqual([w.blocked(), w.record().owed_micro, settledEntries(w.record())], [[], 0, [[60_000, p.body.transaction], [40_000, q.body.transaction]]]);
  } finally { globalThis.fetch = orig; }
});

t("a stranger's payment, which only names the wallet as its sender, holds nobody up: the wallet's own payment goes through while the stranger's is being looked at", async () => {
  const w = await owing(), orig = globalThis.fetch;
  const forged = payHeader(W, "50000", 7);
  let looking = () => {}, answer = () => {}, settled = 0;
  const lookedAt = new Promise<void>((r) => (looking = r)), held = new Promise<void>((r) => (answer = r));
  globalThis.fetch = (async (u: any, init: any) => {
    const url = String(u), a = init?.body ? JSON.parse(init.body)?.paymentPayload?.payload?.authorization : undefined;
    const say = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.endsWith("/verify")) {
      if (a.nonce !== "0x" + "7".repeat(64)) return say({ isValid: true, payer: a.from });
      looking();
      await held;
      return say({ isValid: false, invalidReason: "invalid_exact_evm_payload_signature", payer: a.from });
    }
    if (url.endsWith("/settle")) return say({ success: true, transaction: tx(++settled), network: "base-sepolia", payer: a.from });
    return orig(u, init);
  }) as any;
  try {
    const stranger = call(w.e, "/settle-up", { wallet: W }, { "x-payment": forged });
    await lookedAt;
    const own = await call(w.e, "/settle-up", { wallet: W }, pay);
    answer();
    assert.deepEqual([own.status, own.body.unblocked], [200, true], JSON.stringify(own.body));
    assert.equal((await stranger).status, 402);
    assert.deepEqual([settled, w.blocked(), settledEntries(w.record())], [1, [], [[50_000, tx(1)]]]);
  } finally { globalThis.fetch = orig; }
});

t("a payment that signs for more than the wallet owes is refused before any money moves, and leaves no mark", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  try {
    for (const value of ["50001", "100000", "2000000000"]) {
      const p = await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, value) });
      assert.equal(p.status, 400, `${value}: ${JSON.stringify(p.body)}`);
      assert.match(p.body.error, /^This payment signs for \$[\d.]+, and the wallet owes \$0\.05\. .*Nothing was charged\.$/);
    }
    assert.deepEqual([f.calls.settle, w.record().settling, w.record().owed_micro, w.blocked()], [0, undefined, 50_000, [W]]);
    assert.equal((await call(w.e, "/settle-up", { wallet: W }, pay)).body.unblocked, true, "and the right amount goes through at once");
  } finally { f.restore(); }
});

t("every debt is asked for in whole units, in the payment library's own coin for the network", async () => {
  const { getDefaultAsset } = (await import("x402/shared")) as any;
  for (const network of ["base", "base-sepolia"]) {
    const w = world({ NETWORK: network }), W2 = "0x" + "6".repeat(40), coin = getDefaultAsset(network);
    let owed = 0;
    // $2.05, $4.10, $8.30 and $0.523905 are sums that come out broken when a price text is multiplied.
    for (const upTo of [50_000, 523_905, 2_050_000, 4_100_000, 8_300_000, 8_300_001]) {
      while (owed < upTo) { const micro = Math.min(5_000_000, upTo - owed); await w.ask("settle-failure", { wallet: W2, micro, strike: false, detail: "x", pause_after: 99 }); owed += micro; }
      const asked = (await call(w.e, "/settle-up", { wallet: W2 })).body.accepts[0];
      assert.equal(asked.maxAmountRequired, String(upTo), network);
      assert.deepEqual([asked.asset, asked.extra, coin.decimals, asked.network, asked.payTo], [coin.address, coin.eip712, 6, network, PAYEE], network);
    }
  }
});

/** A payment service that loses its answer at the first settlement: the money is taken, and the caller never hears of it. */
function loses(how: "drops" | "500") {
  const orig = globalThis.fetch, taken: string[] = [];
  globalThis.fetch = (async (u: any, init: any) => {
    const url = String(u), payer = init?.body ? JSON.parse(init.body)?.paymentPayload?.payload?.authorization?.from : undefined;
    if (url.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer }), { status: 200 });
    if (!url.endsWith("/settle")) return orig(u, init);
    taken.push(tx(taken.length + 1));
    if (taken.length === 1 && how === "drops") throw new TypeError("fetch failed");
    if (taken.length === 1) return new Response("{}", { status: 500 });
    return new Response(JSON.stringify({ success: true, transaction: taken.at(-1), network: "base-sepolia", payer }), { status: 200 });
  }) as any;
  return { taken, restore: () => (globalThis.fetch = orig) };
}

t("the payment service loses its answer while it settles: the payer is told not to pay again yet, the mark stays, and the log names the payment", async () => {
  for (const how of ["drops", "500"] as const) {
    const w = await owing(), f = loses(how);
    let now = Date.now();
    w.h.now = () => now;
    try {
      const { out: p, lines } = await quiet(() => call(w.e, "/settle-up", { wallet: W }, pay));
      assert.equal(p.status, 502, JSON.stringify(p.body));
      assert.deepEqual([p.body.settled, p.headers.get("retry-after")], ["unknown", "180"]);
      assert.match(p.body.error, /Don't pay again yet\. .* if \$0\.05 has left it, write to hello@agentreferee\.ai with the transaction; if not, pay again\.$/);
      const log = lines.map((l) => { try { return JSON.parse(l); } catch { return {}; } }).filter((l) => l.health_event);
      assert.deepEqual(log.map((l) => [l.health_event, l.wallet, l.paid_micro, l.nonce]), [["settle_up_unknown", W, 50_000, "0x" + "1".repeat(64)]]);
      const second = await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "50000", 2) });
      assert.deepEqual([second.status, f.taken.length], [409, 1], "no second payment while the first may still go through");
      assert.deepEqual([w.blocked(), w.record().owed_micro], [[W], 50_000]);
      now += SETTLE_MARK_MS;
      assert.equal((await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "50000", 3) })).status, 200, "and after its time the wallet can pay");
    } finally { f.restore(); }
  }
});

t("the payer hangs up while its payment is being settled: the work was handed to the platform, so the store still hears of it", async () => {
  const w = await owing(), f = fakeFacilitator("ok"), handed: Promise<unknown>[] = [];
  try {
    // Nobody waits for the answer: only what was handed over is waited for, as the platform does it.
    void app.fetch(new Request("https://x/settle-up", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...pay }, body: JSON.stringify({ wallet: W }) }), w.e, { waitUntil: (p: Promise<unknown>) => handed.push(p), passThroughOnException() {} });
    for (let i = 0; i < 50 && !handed.length; i++) await soon(2);
    assert.ok(handed.length, "handed over");
    await handed[0];
    assert.deepEqual([w.blocked(), settledEntries(w.record())], [[], [[50_000, tx(1)]]]);
  } finally { f.restore(); }
});

t("a payment that no record could take is named in the log, and goes after 180 days like a settled record", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  let once = 1;
  w.health.before = (action) => {
    if (action !== "settled-up" || once-- <= 0) return;
    const recs: any = w.m.d.get("wallet_records");
    recs[W].strikes = "?";
    w.m.d.set("wallet_records", recs);
  };
  try {
    const { out: p, lines } = await quiet(() => call(w.e, "/settle-up", { wallet: W }, pay));
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.deepEqual(lines.map((l) => JSON.parse(l)), [{ health_event: "settle_up_unplaced", wallet: W, paid_micro: 50_000, tx: tx(1) }]);
    const list = () => (w.m.d.get("settle_up_unplaced") ?? []) as unknown[];
    const now = Date.now(), days = (n: number) => { w.h.now = () => now + n * 86_400_000; return w.h.alarm(); };
    let next: number | null = null; // the time of the store's next look; nothing else in it is due here
    (w.m.storage as any).setAlarm = async (at: number) => { next = at; };
    w.m.d.set("wallet_records", {});
    await days(179);
    assert.deepEqual([list().length, next], [1, now + 180 * 86_400_000], "it stays, and the store looks again tomorrow");
    next = null;
    await days(181);
    assert.deepEqual([list().length, next], [0, null], "it is gone, and there's nothing left to look at");
  } finally { f.restore(); }
});

t("the store fails between writing the payment down and letting the wallet in: the next try lets it in, and the payment stands once", async () => {
  const w = await owing(), put = w.m.storage.put;
  let bad = 1;
  (w.m.storage as any).put = async (k: string, v: unknown) => { if (k === "blocked_wallets" && bad-- > 0) throw new Error("the disk says no"); return put(k, v); };
  await assert.rejects(w.ask("settled-up", { wallet: W, paid_micro: 50_000, tx: tx(1) }));
  assert.deepEqual([w.blocked(), settledEntries(w.record())], [[W], [[50_000, tx(1)]]], "written down, not let in yet");
  assert.deepEqual((await w.ask("settled-up", { wallet: W, paid_micro: 50_000, tx: tx(1) })).body, { paid_micro: 50_000, owed_micro: 0, unblocked: true, permanent: false, strikes: 1, repeat: true, unplaced: false });
  assert.deepEqual([w.blocked(), settledEntries(w.record())], [[], [[50_000, tx(1)]]]);
});

t("the mark outlives the payment it stands for, so no second payment can follow while the first may still go through", async () => {
  const w = await owing(), asked = (await call(w.e, "/settle-up", { wallet: W })).body.accepts[0];
  assert.ok(asked.maxTimeoutSeconds * 1000 < SETTLE_MARK_MS, `a payment is good for ${asked.maxTimeoutSeconds} s, the mark for ${SETTLE_MARK_MS / 1000} s`);
});

t("a record that comes late takes off its own settle-up's mark, never the next one's", async () => {
  const w = await owing();
  let now = 1_800_000_000_000;
  w.h.now = () => now;
  const first = (await w.ask("settle-begin", { wallet: W })).body.mark;
  now += SETTLE_MARK_MS;
  await w.ask("settle-failure", { wallet: W, micro: 50_000, strike: false, detail: "x", pause_after: 99 });
  const second = (await w.ask("settle-begin", { wallet: W })).body.mark;
  assert.equal((await w.ask("settled-up", { wallet: W, paid_micro: 50_000, tx: tx(1), mark: first })).body.owed_micro, 50_000);
  assert.equal(w.record().settling, second, "the second settle-up is still under way");
  assert.equal((await w.ask("settled-up", { wallet: W, paid_micro: 50_000, tx: tx(2), mark: second })).body.unblocked, true);
  assert.equal(w.record().settling, undefined);
});

t("payments that no record can take are all kept, each once: a second one of the same wallet, and another wallet's", async () => {
  const w = await owing(), V = "0x" + "4".repeat(40);
  const recs: any = w.m.d.get("wallet_records");
  recs[W].strikes = "?";
  w.m.d.set("wallet_records", recs);
  const told = [];
  for (const [wallet, n] of [[W, 1], [W, 2], [V, 1], [W, 1]] as [string, number][]) told.push((await w.ask("settled-up", { wallet, paid_micro: 50_000, tx: tx(n) })).body.repeat);
  assert.deepEqual(told, [false, false, false, true]);
  assert.deepEqual((w.m.d.get("settle_up_unplaced") as any[]).map((p) => [p.wallet, p.tx]), [[W, tx(1)], [W, tx(2)], [V, tx(1)]]);
});

t("a store that says neither yes nor why: no mark, so no payment goes on", async () => {
  const w = await owing(), f = fakeFacilitator("ok"), real = w.h.fetch.bind(w.h);
  try {
    for (const odd of [{ go: false }, { go: true, mark: undefined }]) {
      (w.h as any).fetch = async (r: Request) => {
        const res = await real(r);
        return new URL(r.url).pathname === "/settle-begin" ? new Response(JSON.stringify({ ...((await res.json()) as any), ...odd }), { status: 200 }) : res;
      };
      const p = await call(w.e, "/settle-up", { wallet: W }, pay);
      assert.equal(p.status, 503, JSON.stringify(p.body));
      assert.match(p.body.error, /Nothing was charged; try again in a minute\.$/);
      (w.h as any).fetch = real;
      w.m.d.set("wallet_records", { ...(w.m.d.get("wallet_records") as any), [W]: { ...w.record(), settling: undefined } });
    }
    assert.deepEqual([f.calls.settle, w.blocked(), w.record().owed_micro], [0, [W], 50_000]);
    assert.equal((await call(w.e, "/settle-up", { wallet: W }, pay)).body.unblocked, true, "and with a store that answers it goes through");
  } finally { f.restore(); (w.h as any).fetch = real; }
});

t("a payment that is good for longer than the mark is refused before any money moves: after a lost answer it could still go through beside a second one", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  try {
    for (const s of [300, 86_400]) {
      const p = await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "50000", 1, s) });
      assert.equal(p.status, 400, JSON.stringify(p.body));
      assert.match(p.body.error, /^This payment is good for too long: sign one that is good for 120 seconds.*Nothing was charged\.$/);
    }
    assert.deepEqual([f.calls.settle, w.record().settling, w.record().owed_micro, w.blocked()], [0, undefined, 50_000, [W]]);
    const asked = (await call(w.e, "/settle-up", { wallet: W })).body.accepts[0].maxTimeoutSeconds;
    assert.equal((await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "50000", 1, asked) })).body.unblocked, true, "as long as the price asks for is fine");
  } finally { f.restore(); }
});

t("a payment of nothing pays no debt", async () => {
  const w = await owing(), f = fakeFacilitator("ok");
  try {
    const p = await call(w.e, "/settle-up", { wallet: W }, { "x-payment": payHeader(W, "0") });
    assert.ok(p.status === 400 || p.status === 402, JSON.stringify(p.body));
    assert.deepEqual([f.calls.settle, w.record().settling, w.record().owed_micro, w.blocked()], [0, undefined, 50_000, [W]]);
  } finally { f.restore(); }
});

t("a store that can't be reached: before the payment is looked at and after, the answer is a refusal in words, and nothing is charged", async () => {
  for (const down of ["wallet", "settle-begin"]) {
    const w = await owing(), f = fakeFacilitator("ok");
    try {
      w.health.before = (action) => { if (action === down) throw new Error("the store is away"); };
      const p = await call(w.e, "/settle-up", { wallet: W }, pay);
      assert.equal(p.status, 503, `${down}: ${JSON.stringify(p.body)}`);
      assert.match(p.body.error, /Nothing was charged; try again in a minute\.$/);
      w.health.before = null;
      assert.deepEqual([f.calls.settle, w.blocked(), w.record().owed_micro], [0, [W], 50_000], down);
      assert.equal((await call(w.e, "/settle-up", { wallet: W }, pay)).body.unblocked, true, "and once it is back the payment goes through");
    } finally { f.restore(); }
  }
});
