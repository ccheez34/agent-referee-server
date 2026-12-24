// A wallet's record goes 180 days after it settled up (or the operator unblocked it), and a refund-list entry 180 days
// after it was marked refunded. What is still owed, barred or to refund has no end date.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Health, KEEP_SETTLED_MS, STRIKE_WINDOW_MS, capUnjudged, readRecord, recordDue } from "../src/health.ts";

const DAY = 86_400_000, T0 = Date.UTC(2027, 0, 5);
const A = `0x${"a".repeat(40)}`, B = `0x${"b".repeat(40)}`;

/** One store over a clock the test moves. start() is a new instance over the same storage, as after a deploy or a rest. */
function store(seed: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(structuredClone(seed)));
  const w = { data, now: T0, alarm: null as number | null, fail: null as string | null, looks: 0, h: null as unknown as Health };
  const storage = {
    async get(k: string) { if (k === "unjudged") w.looks++; if (w.fail === k) throw new Error("storage is down"); return structuredClone(data.get(k)); },
    async put(k: string, v: unknown) { data.set(k, structuredClone(v)); },
    async deleteAll() { data.clear(); },
    async setAlarm(t: number) { w.alarm = t; },
  };
  const start = () => { w.h = new Health({ storage } as any); w.h.now = () => w.now; };
  start();
  const call = async (action: string, body?: unknown): Promise<any> => {
    const r = await w.h.fetch(new Request(`https://health/${action}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) }));
    assert.equal(r.status, 200, `${action}: ${r.status}`);
    return r.json();
  };
  /** Moves the clock to a day, running each alarm that comes due on the way, on a fresh instance each time. */
  const goTo = async (day: number) => {
    const end = T0 + day * DAY;
    while (w.alarm !== null && w.alarm <= end) { w.now = w.alarm; w.alarm = null; start(); await w.h.alarm(); }
    w.now = end;
  };
  return Object.assign(w, { start, call, goTo, records: () => Object.keys((data.get("wallet_records") ?? {}) as object), refunds: () => ((data.get("unjudged") ?? []) as { match_id: string }[]).map((e) => e.match_id) });
}
const failed = (wallet: string, strike = false, micro = 50_000) => ({ wallet, detail: "/review: refused", micro, strike, pause_after: 99 });
/** What POST /settle-up tells the store after a payment: the wallet, what it paid, and the payment's transaction. */
const paid = (wallet: string, paid_micro = 50_000, n = 1) => ({ wallet, paid_micro, tx: "0x" + String(n).padStart(64, "0") });
const entry = (match_id: string) => ({ entry: { match_id, tier: "judge", reason: "no verdict", payers: [] } });

test("the time is 180 days, no shorter than the time two strikes count together", () => {
  assert.equal(KEEP_SETTLED_MS, 180 * DAY);
  assert.ok(KEEP_SETTLED_MS >= STRIKE_WINDOW_MS);
});

test("a wallet that settled up: its record stays 180 days and then goes by the alarm alone; one that still owes stays", async () => {
  const s = store();
  await s.call("settle-failure", failed(A, true));
  await s.call("settle-failure", failed(B));
  assert.equal(s.alarm, null, "nothing has an end date yet, so no alarm");
  await s.goTo(10);
  await s.call("settled-up", paid(A));
  assert.equal(s.alarm, s.now + DAY, "the first look is a day away");
  await s.goTo(190 - 1 / DAY);
  assert.deepEqual(s.records(), [A, B], "one millisecond early: both there");
  await s.goTo(191);
  assert.deepEqual(s.records(), [B]);
  assert.equal(s.alarm, null, "nothing left with an end date: no alarm");
  await s.goTo(2000);
  s.start();
  const b = await s.call(`wallet?wallet=${B}`);
  assert.deepEqual([b.blocked, b.owed_micro], [true, 50_000], "what is owed is never forgotten");
  assert.deepEqual(await s.call(`wallet?wallet=${A}`), { wallet: A, blocked: false, owed_micro: null, strikes: 0, permanent: false });
});

test("a barred wallet's record stays until the bar is lifted, and 180 days after that", async () => {
  const s = store();
  await s.call("settle-failure", failed(A, true));
  await s.call("settled-up", paid(A));
  await s.goTo(179);
  await s.call("settle-failure", failed(A, true));
  assert.equal((await s.call(`wallet?wallet=${A}`)).permanent, true, "the clean-up hasn't forgotten the first strike");
  await s.goTo(1000);
  s.start();
  assert.equal((await s.call(`wallet?wallet=${A}`)).permanent, true);
  await s.call("unblock", { wallet: A, reset_strikes: true });
  await s.goTo(1179);
  assert.deepEqual(s.records(), [A]);
  await s.goTo(1181);
  assert.deepEqual(s.records(), []);
});

test("a wallet refused with nothing on its bill stays until it's unblocked", async () => {
  const s = store();
  await s.call("settle-failure", failed(A, false, 0));
  await s.goTo(400);
  s.start();
  assert.equal((await s.call(`wallet?wallet=${A}`)).blocked, true);
  assert.deepEqual(s.records(), [A]);
});

test("recordDue: a strike that still counts keeps the record, however short the time to keep", () => {
  const r = { owed_micro: 0, strikes: [T0], permanent: false, history: [{ at: T0, what: "strike", micro: 0, detail: "" }, { at: T0 + DAY, what: "settled up", micro: 0, detail: "" }] };
  assert.equal(recordDue(r, false), T0 + 181 * DAY);
  assert.equal(recordDue(r, false, 5 * DAY), T0 + STRIKE_WINDOW_MS);
  assert.equal(recordDue({ ...r, strikes: [] }, false, 5 * DAY), T0 + 6 * DAY);
  for (const kept of [recordDue(r, true), recordDue({ ...r, permanent: true }, false), recordDue({ ...r, owed_micro: 1 }, false)]) assert.equal(kept, Infinity);
});

test("the refund list: an entry goes 180 days after it's marked refunded, and marking it again adds no time", async () => {
  const s = store();
  await s.call("unjudged", entry("m1"));
  await s.call("unjudged", entry("m2"));
  await s.goTo(300);
  assert.deepEqual(s.refunds(), ["m1", "m2"], "not refunded: no end date");
  await s.call("unjudged", { refunded_match_id: "m1" });
  assert.equal(s.alarm, s.now + DAY);
  await s.goTo(400);
  await s.call("unjudged", { refunded_match_id: "m1" });
  await s.goTo(479);
  assert.deepEqual(s.refunds(), ["m1", "m2"]);
  await s.goTo(481);
  assert.deepEqual(s.refunds(), ["m2"]);
});

test("what was there before this rule: a new instance's first request clears it, and an undated refund's days start then", async () => {
  const old = (at: number) => ({ owed_micro: 0, strikes: [], permanent: false, history: [{ at, what: "settled up", micro: 1, detail: "" }] });
  const s = store({ wallet_records: { [A]: old(T0 - 200 * DAY), [B]: old(T0 - 100 * DAY) }, unjudged: [{ match_id: "m1", tier: "judge", reason: "", at: T0 - 300 * DAY, payers: [], refunded: true }] });
  await s.call("pause");
  assert.deepEqual([s.records(), s.refunds()], [[B], ["m1"]]);
  await s.call("pause");
  assert.equal(s.looks, 1, "one look per start, not one per request");
  await s.goTo(81);
  assert.deepEqual([s.records(), s.refunds()], [[], ["m1"]]);
  await s.goTo(181);
  assert.deepEqual(s.refunds(), []);
});

test("a clean-up that fails never stands in the way of a request, and the next one tries again", async () => {
  const s = store({ wallet_records: { [A]: { owed_micro: 0, strikes: [], permanent: false, history: [{ at: T0 - 200 * DAY, what: "settled up", micro: 1, detail: "" }] } } });
  s.fail = "wallet_records";
  assert.equal((await s.call("pause", { scope: "paid", on: true })).paid, true, "the pause switch works");
  s.fail = null;
  await s.call("pause");
  assert.deepEqual(s.records(), []);
  await s.call("settle-failure", failed(B));
  s.fail = "unjudged"; // read last, by the clean-up alone
  assert.equal((await s.call("settled-up", paid(B))).unblocked, true, "a wallet that paid is let back in");
  assert.equal(s.alarm, null);
  s.fail = null;
  await s.call("pause");
  assert.equal(s.alarm, s.now + DAY);
});

test("a record of another shape stays, and the others are still cleaned up", async () => {
  const old = { owed_micro: 0, strikes: [], permanent: false, history: [{ at: T0 - 200 * DAY, what: "settled up", micro: 1, detail: "" }] };
  const at = (at: unknown) => [{ ...old.history[0], at }];
  const odd: Record<string, unknown> = {
    nothing: {}, empty: null, no_history: { ...old, history: undefined }, no_strikes: { ...old, strikes: undefined },
    history_without_entries: { ...old, history: [] }, last_entry_empty: { ...old, history: [...old.history, null] }, entry_without_time: { ...old, history: at(undefined) },
    time_as_text: { ...old, history: at(String(T0 - 200 * DAY)) }, time_not_a_number: { ...old, history: at(NaN) }, time_null: { ...old, history: at(null) },
    strike_empty: { ...old, strikes: [null] }, strike_as_text: { ...old, strikes: [String(T0 - 200 * DAY)] },
    owes_unknown: { ...old, owed_micro: undefined }, owes_null: { ...old, owed_micro: null }, owes_text: { ...old, owed_micro: "50000" }, owes_less_than_nothing: { ...old, owed_micro: -1 },
    barred_unknown: { ...old, permanent: undefined }, barred_null: { ...old, permanent: null },
  };
  const s = store({ wallet_records: { ...odd, [A]: old } });
  await s.call("pause");
  assert.deepEqual(s.records(), Object.keys(odd));
  await s.goTo(1000);
  s.start();
  await s.call("pause");
  assert.deepEqual(s.records(), Object.keys(odd), "kept for a person to look at, however long");
});

// A record that isn't whole: a part is missing or isn't what this service writes, or it's no record at all.
const LAST = T0 - 10 * DAY;
const WHOLE = { owed_micro: 70_000, strikes: [LAST], permanent: false, history: [{ at: LAST, what: "strike", micro: 70_000, detail: "" }] };
const without = (k: string) => Object.fromEntries(Object.entries(WHOLE).filter(([f]) => f !== k));
const DAMAGED: Record<string, unknown> = {
  nothing: {}, text: "x", number: 5, yes: true, a_list: [WHOLE],
  no_strikes: without("strikes"), strikes_undefined: { ...WHOLE, strikes: undefined }, strikes_text: { ...WHOLE, strikes: "1" }, strikes_empty_text: { ...WHOLE, strikes: "" }, strikes_object: { ...WHOLE, strikes: {} },
  a_strike_null: { ...WHOLE, strikes: [LAST, null] }, a_strike_text: { ...WHOLE, strikes: [String(LAST)] },
  no_history: without("history"), history_text: { ...WHOLE, history: "x" }, history_empty_text: { ...WHOLE, history: "" }, history_object: { ...WHOLE, history: {} },
  an_entry_null: { ...WHOLE, history: [...WHOLE.history, null] }, an_entry_without_time: { ...WHOLE, history: [{ what: "strike" }] },
  owes_missing: without("owed_micro"), owes_null: { ...WHOLE, owed_micro: null }, owes_text: { ...WHOLE, owed_micro: "70000" }, owes_not_a_number: { ...WHOLE, owed_micro: NaN }, owes_less_than_nothing: { ...WHOLE, owed_micro: -1 },
  barred_missing: without("permanent"), barred_null: { ...WHOLE, permanent: null }, barred_text: { ...WHOLE, permanent: "no" },
};

test("a damaged record breaks no request: nobody settles up on it, a new failure is still counted, and the operator gets it back when unblocking", async () => {
  for (const [form, raw] of Object.entries(DAMAGED)) {
    const s = store({ blocked_wallets: [A, B], wallet_records: { [A]: raw, [B]: WHOLE } });
    const r: any = typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const strikes: number[] = Array.isArray(r.strikes) ? r.strikes.filter((t: unknown) => typeof t === "number") : [], owes = r.owed_micro > 0 && typeof r.owed_micro === "number" ? r.owed_micro : 0;
    const entries = Array.isArray(r.history) ? r.history.filter((h: any) => h?.at) : [];
    const kept = () => (s.data.get("wallet_records") as any)[A];
    // Its standing: refused, the amount unknown, and only the operator can lift it. Asking changes nothing.
    assert.deepEqual(await s.call(`wallet?wallet=${A}`), { wallet: A, blocked: true, owed_micro: null, strikes: strikes.length, permanent: true }, form);
    // Nobody settles up on it: a payment that comes all the same changes neither the record nor the list of refused
    // wallets, and is kept in a list of its own, for the operator.
    const no = await s.call("settled-up", paid(A));
    assert.deepEqual([no.unplaced, no.unblocked, no.owed_micro, no.permanent], [true, false, null, true], form);
    assert.deepEqual((s.data.get("settle_up_unplaced") as any[]).map((p) => [p.wallet, p.micro, p.tx]), [[A, 50_000, paid(A).tx]], form);
    assert.deepEqual([s.data.get("blocked_wallets"), kept()], [[A, B], raw], form);
    // Another payment fails: it's counted, on top of what can be read, and the damaged record goes along as it was found.
    s.now += DAY;
    assert.equal((await s.call("settle-failure", failed(A, true))).recent, 1, form);
    const after = [...strikes, s.now];
    assert.deepEqual(kept(), { owed_micro: owes + 50_000, strikes: after, permanent: after.length > 1, history: [...entries, { at: s.now, what: "strike", micro: 50_000, detail: "/review: refused" }], damaged: raw }, form);
    await s.call("settle-failure", failed(A));
    assert.deepEqual([kept().owed_micro, kept().damaged], [owes + 100_000, raw], `${form}: still the one that was found`);
    assert.deepEqual(await s.call(`wallet?wallet=${A}`), { wallet: A, blocked: true, owed_micro: null, strikes: after.length, permanent: true }, form);
    // The operator lifts it, and has the damaged record in the answer.
    assert.deepEqual(await s.call("unblock", { wallet: A }), { unblocked: true, blocked: [B], strikes: after.length, damaged: JSON.parse(JSON.stringify(raw)) }, form);
    assert.equal("damaged" in kept(), false, form);
    assert.deepEqual(await s.call(`wallet?wallet=${A}`), { wallet: A, blocked: false, owed_micro: 0, strikes: after.length, permanent: false }, form);
    // From there it's a record like any other: it goes 180 days later. The other wallet's was never touched.
    await s.goTo(180);
    assert.deepEqual(s.records(), [A, B], form);
    await s.goTo(182);
    assert.deepEqual([s.records(), (s.data.get("wallet_records") as any)[B]], [[B], WHOLE], form);
  }
});

test("unblocking a damaged record at once works too, and a wallet that isn't refused isn't barred by one", async () => {
  for (const [form, raw] of Object.entries(DAMAGED)) {
    const s = store({ blocked_wallets: [A], wallet_records: { [A]: raw } });
    const u = await s.call("unblock", { wallet: A, reset_strikes: true });
    assert.deepEqual([u.unblocked, u.strikes, u.damaged], [true, 0, JSON.parse(JSON.stringify(raw))], form);
    const free = store({ wallet_records: { [A]: raw } });
    const w = await free.call(`wallet?wallet=${A}`);
    assert.deepEqual([w.blocked, w.owed_micro, w.permanent], [false, null, false], form);
  }
  const barred = store({ blocked_wallets: [A], wallet_records: { [A]: { permanent: true } } });
  await barred.call("settle-failure", failed(A));
  assert.equal((barred.data.get("wallet_records") as any)[A].permanent, true, "a bar that can be read stays");
});

test("a record that is whole is used as it is, and one that carries a damaged one never goes by itself", async () => {
  assert.equal(readRecord(WHOLE), WHOLE);
  assert.deepEqual([readRecord(undefined), readRecord(null)], [undefined, undefined]);
  const s = store({ blocked_wallets: [A], wallet_records: { [A]: WHOLE } });
  assert.equal((await s.call("settle-failure", failed(A))).recent, 1);
  assert.equal("damaged" in (s.data.get("wallet_records") as any)[A], false);
  assert.deepEqual(Object.keys(await s.call("unblock", { wallet: A })).sort(), ["blocked", "strikes", "unblocked"]);
  // Refused wallets are a list with an end, so one can drop off it before the operator has looked.
  const waits = store({ wallet_records: { [A]: { owed_micro: 0, strikes: [], permanent: false, history: [{ at: T0 - 200 * DAY, what: "owed", micro: 0, detail: "" }], damaged: { owed_micro: "?" } } } });
  await waits.call("pause");
  await waits.goTo(1000);
  waits.start();
  await waits.call("pause");
  assert.deepEqual(waits.records(), [A]);
});

test("a refund entry of another shape stays too, and the others still go", async () => {
  const done = (match_id: string, refunded_at: unknown) => ({ match_id, tier: "judge", reason: "", at: 1, payers: [], refunded: true, refunded_at });
  const odd = [null, done("text", "2026-01-01T00:00:00Z"), done("empty", null)];
  const s = store({ unjudged: [...odd, done("m1", T0 - 181 * DAY), done("m2", T0 - 179 * DAY)] });
  await s.call("pause");
  assert.deepEqual(s.data.get("unjudged"), [...odd, done("m2", T0 - 179 * DAY)]);
  assert.equal(s.alarm, T0 + DAY);
  await s.goTo(2);
  assert.deepEqual(s.data.get("unjudged"), odd);
  assert.equal(s.alarm, null, "nothing left with a date that can be read");
  assert.deepEqual(capUnjudged([null, done("m3", 1), done("m4", 2)] as any, 2), [null, done("m4", 2)]);
  // An empty entry in the list doesn't stand in the way of the others: one is added, one marked, and the readers see only real ones.
  await s.call("unjudged", entry("m5"));
  await s.call("unjudged", { refunded_match_id: "m5" });
  const listed: any[] = await s.call("unjudged");
  assert.deepEqual(listed.map((e) => [e.match_id, e.refunded]), [["text", true], ["empty", true], ["m5", true]]);
  assert.equal((s.data.get("unjudged") as unknown[])[0], null, "still there, for a person to look at");
});

test("a daily look that fails says so and looks again a day later, however often it fails", async () => {
  const lines: string[] = [], real = console.error;
  console.error = (l: string) => void lines.push(l);
  try {
    const s = store({ wallet_records: { [A]: { owed_micro: 0, strikes: [], permanent: false, history: [{ at: T0 - 200 * DAY, what: "settled up", micro: 1, detail: "" }] } } });
    s.fail = "wallet_records";
    s.alarm = T0 + DAY;
    await s.goTo(20);
    assert.equal(s.alarm, T0 + 21 * DAY);
    assert.deepEqual([lines.length, new Set(lines).size], [20, 1], "one line a look, since each is a new start here");
    s.fail = null;
    await s.goTo(21);
    assert.deepEqual([s.records(), s.alarm], [[], null]);
  } finally { console.error = real; }
});

test("the clean-up waits for nothing but storage, so no other request can write between its look and its change", async () => {
  // While a Durable Object awaits its storage, other requests wait too; any other wait would let one in.
  const at = T0 - 200 * DAY, data = new Map<string, unknown>([["wallet_records", { [A]: { owed_micro: 0, strikes: [], permanent: false, history: [{ at, what: "settled up", micro: 1, detail: "" }] }, [B]: { owed_micro: 0, strikes: [], permanent: false, history: [{ at: T0, what: "settled up", micro: 1, detail: "" }] } }], ["unjudged", [{ match_id: "m1", refunded: true, refunded_at: at }]]]);
  let let_in = false, waits = 0, ops = 0, timer: any;
  const op = async <T>(f: () => T): Promise<T> => {
    if (let_in && ops) waits++;
    clearImmediate(timer);
    const out = f();
    ops++;
    let_in = false;
    timer = setImmediate(() => (let_in = true)); // runs only if something waits for more than storage
    return out;
  };
  const storage = { get: (k: string) => op(() => structuredClone(data.get(k))), put: (k: string, v: unknown) => op(() => void data.set(k, structuredClone(v))), setAlarm: () => op(() => {}) };
  const h = new Health({ storage } as any);
  h.now = () => T0;
  await h.alarm();
  assert.deepEqual([Object.keys(data.get("wallet_records") as object), data.get("unjudged"), ops, waits], [[B], [], 6, 0]);
});

test("a failing clean-up says so in the log once, by the kind of error alone, and again only after it has worked", async () => {
  const lines: string[] = [], real = console.error;
  console.error = (l: string) => void lines.push(l);
  try {
    const s = store();
    s.fail = "wallet_records";
    for (let i = 0; i < 3; i++) await s.call("pause");
    assert.deepEqual(lines, ['{"health_event":"clean_up_failed","detail":"Error"}'], "three requests, one line, no text of the error");
    s.fail = null;
    await s.call("pause");
    await s.call("settle-failure", failed(A));
    s.fail = "unjudged";
    await s.call("settled-up", paid(A));
    assert.equal(lines.length, 2);
  } finally { console.error = real; }
});

test("the refund list's cap: refunded entries go first, oldest first; an open one goes only when all are open", async () => {
  const e = (n: number, refunded = false) => ({ match_id: `m${n}`, tier: "judge", reason: "", at: T0, payers: [], ...(refunded ? { refunded } : {}) });
  const ids = (l: { match_id: string }[]) => l.map((x) => x.match_id);
  assert.deepEqual(ids(capUnjudged([e(1), e(2, true), e(3, true), e(4)], 3)), ["m1", "m3", "m4"]);
  assert.deepEqual(ids(capUnjudged([e(1), e(2, true), e(3), e(4)], 2)), ["m3", "m4"], "nothing refunded is left to go, so the oldest does");
  assert.deepEqual(ids(capUnjudged([e(1, true), e(2, true)], 2)), ["m1", "m2"], "within the cap nothing goes");
  const s = store({ unjudged: [e(0), ...Array.from({ length: 499 }, (_, i) => ({ ...e(i + 1, true), refunded_at: T0 }))] });
  await s.call("unjudged", entry("new"));
  assert.deepEqual([s.refunds().length, s.refunds()[0], s.refunds()[1], s.refunds().at(-1)], [500, "m0", "m2", "new"]);
});
