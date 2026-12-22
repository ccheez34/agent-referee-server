// A wallet's record goes 180 days after it settled up (or the operator unblocked it), and a refund-list entry 180 days
// after it was marked refunded. What is still owed, barred or to refund has no end date.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Health, KEEP_SETTLED_MS, STRIKE_WINDOW_MS, capUnjudged, recordDue } from "../src/health.ts";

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
  await s.call("settled-up", { wallet: A });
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
  await s.call("settled-up", { wallet: A });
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
  assert.equal((await s.call("settled-up", { wallet: B })).unblocked, true, "a wallet that paid is let back in");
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
    await s.call("settled-up", { wallet: A });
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
