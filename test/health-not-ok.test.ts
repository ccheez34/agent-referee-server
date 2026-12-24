// /health remembers when it wasn't "ok" (src/health.ts, noteHealthAnswer, joinNotOk and the store's "not-ok" action): the
// time, the status and the reasons, for 7 days, so that a short alert of an outside monitor can still be explained
// afterwards. The answer that matters most is often given because the health store itself didn't answer, and then the note
// can't be written either, so that case has tests of its own. Route tests need the installed dependencies, as in
// routes.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Health, _resetHealthCaches, _setNotOkWaits, joinNotOk, noteHealthAnswer, type NotOkEntry } from "../src/health.ts";
import { Gate } from "../src/gate.ts";

let app: any = null;
try {
  app = (await import("../src/index.ts")).default;
} catch (e) {
  console.log(`health-not-ok route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const routeTest = app ? test : test.skip;
_setNotOkWaits([1, 1, 1]);

const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
const LUNA = "openai/gpt-6-luna", ARGON = "google/gemini-4-argon", FLASH = "google/gemini-3.7-flash", NEON = "google/gemini-4-neon";
const ADMIN = { authorization: `Bearer ${"t".repeat(40)}` };
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-23T18:10:00.000Z");
const iso = (t: number) => new Date(t).toISOString();

function mem() {
  const d = new Map<string, unknown>();
  return { d, storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); }, async setAlarm() {}, async deleteAlarm() {}, async getAlarm() { return null; } } } as any;
}
/** The health store with faults a test can switch on: `out` for every call, `failWrites` for that many writes of a note,
 * `lateFailures` for writes that arrive but whose answer is lost. `hold` keeps a write waiting. */
function store() {
  const m = mem(), h = new Health(m);
  const s = { m, h, out: false, failWrites: 0, lateFailures: 0, writes: 0, hold: null as Promise<void> | null, binding: null as any };
  s.binding = {
    idFromName: (n: string) => n,
    get: () => ({
      fetch: async (u: string, i?: RequestInit) => {
        const write = u.endsWith("/not-ok") && i?.method === "POST";
        if (write) s.writes++;
        if (write && s.hold) await s.hold;
        if (s.out || (write && s.failWrites-- > 0)) throw new Error("the store didn't answer");
        const res = await h.fetch(new Request(u, i));
        if (write && s.lateFailures-- > 0) throw new Error("its answer was lost");
        return res;
      },
    }),
  };
  return s;
}
const gates = () => {
  const objs = new Map<string, Gate>();
  return { idFromName: (n: string) => n, get: (n: string) => ({ fetch: async (u: string, i?: RequestInit) => { if (!objs.has(n)) objs.set(n, new Gate(mem())); return objs.get(n)!.fetch(new Request(u, i)); } }) };
};
const noAnswer = { idFromName: (n: string) => n, get: () => ({ fetch: async () => { throw new Error("no answer"); } }) };
/** One copy of the service. Copies share a store as the real ones do; each has its own memory and its own cached answer. */
const copy = (s: ReturnType<typeof store>, extra: Record<string, unknown> = {}): any => ({
  ...keys, ANTHROPIC_API_KEY: "a", OPENROUTER_API_KEY: "o", ADMIN_TOKEN: "t".repeat(40), GATES: gates(), HEALTH: s.binding,
  JUDGE_MODEL: FLASH, JUDGE_MODEL_POOL: [LUNA, ARGON, FLASH].join(","), PANEL_2_MODELS: [LUNA, ARGON].join(","), PANEL_3_MODELS: [LUNA, ARGON, "mistralai/mistral-large-4-0"].join(","), ...extra,
});
async function atTime<T>(t: number, f: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => t;
  try {
    return await f();
  } finally {
    Date.now = real;
  }
}
async function quietly<T>(f: (lines: string[]) => Promise<T>): Promise<T> {
  const real = console.error, lines: string[] = [];
  console.error = (l: string) => void lines.push(l);
  try {
    return await f(lines);
  } finally {
    console.error = real;
  }
}
/** Asks one copy for a page at time t, and lets its background work end. */
async function ask(env: any, t: number, path = "/health", headers: Record<string, string> = {}) {
  _resetHealthCaches();
  const later: Promise<unknown>[] = [];
  return quietly(() =>
    atTime(t, async () => {
      const res = await app.fetch(new Request(`https://x${path}`, { headers }), env, { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} });
      const text = await res.text();
      await Promise.all(later);
      return { code: res.status, text, body: JSON.parse(text) };
    }),
  );
}
const entry = (first: number, last: number, status: string, ...reasons: string[]) => ({ first_at: first, last_at: last, status, reasons }) as NotOkEntry;
const post = async (h: Health, body: unknown): Promise<any[]> => (await h.fetch(new Request("https://health/not-ok", { method: "POST", body: JSON.stringify(body) }))).json();
const kept = async (h: Health): Promise<any[]> => (await h.fetch(new Request("https://health/not-ok"))).json();

// ---------- each status, on the page ----------

const CASES: [string, Record<string, unknown>, number, string, string[]][] = [
  ["the records don't answer", { LEDGER: noAnswer }, 503, "down", ["ledger_error"]],
  ["the signing key is missing", { SIGNING_KEY: undefined }, 503, "down", ["signing_key_missing"]],
  ["a setting has a problem", { JUDGE_MODEL_POOL: [LUNA, ARGON, FLASH, NEON].join(",") }, 503, "down", ["settings_problem"]],
  ["one provider's gate doesn't answer", { GATES: { ...gates(), get: (n: string) => (n === "openrouter" ? noAnswer : gates()).get(n) } }, 200, "degraded", ["gate_unreachable:openrouter"]],
  ["a judge's key is missing", { OPENROUTER_API_KEY: undefined }, 200, "degraded", ["judge_key_missing"]],
  ["paid work is switched off", { PAID_PAUSED: "true" }, 200, "paused", ["paid_paused"]],
  ["reviews are switched off", { REVIEWS_PAUSED: "true" }, 200, "paused", ["reviews_paused"]],
];
for (const [what, bad, code, status, reasons] of CASES)
  routeTest(`${what}: "${status}" is on record with its time and why, once the service is ok again`, async () => {
    const s = store();
    const was = await ask(copy(s, bad), T0);
    assert.deepEqual([was.code, was.body.status], [code, status], was.text);
    assert.deepEqual(was.body.not_ok_last_7_days, [], "nothing was on record before it");
    // Another copy of the service, with nothing wrong: the record is the store's, not one copy's memory.
    const now = await ask(copy(s), T0 + 5 * MINUTE);
    assert.deepEqual([now.code, now.body.status], [200, "ok"], now.text);
    assert.deepEqual(now.body.not_ok_last_7_days, [{ from: iso(T0), to: iso(T0), status, reasons }]);
  });

routeTest("a service that is ok writes nothing", async () => {
  const s = store(), one = copy(s);
  for (let i = 0; i < 3; i++) assert.deepEqual((await ask(one, T0 + i * MINUTE)).body.not_ok_last_7_days, []);
  assert.deepEqual([s.writes, s.m.d.has("not_ok")], [0, false]);
});

routeTest("every answer that isn't ok is noted, so the entry shows how long it lasted", async () => {
  const s = store(), bad = copy(s, { REVIEWS_PAUSED: "true" });
  for (const t of [0, 30 * SECOND, 3 * MINUTE]) await ask(bad, T0 + t);
  assert.deepEqual((await ask(copy(s), T0 + 4 * MINUTE)).body.not_ok_last_7_days, [{ from: iso(T0), to: iso(T0 + 3 * MINUTE), status: "paused", reasons: ["reviews_paused"] }]);
});

routeTest("a page that isn't ok never holds the words a monitor looks for, whatever is on record", async () => {
  const s = store();
  for (const [, bad] of CASES) await ask(copy(s, bad), T0);
  for (const [what, bad, , status] of CASES) {
    const page = await ask(copy(s, bad), T0 + MINUTE);
    assert.equal(page.body.status, status, what);
    assert.equal(page.body.not_ok_last_7_days.length, CASES.length, "the record is on the page");
    assert.equal(page.text.includes('"status":"ok"'), false, what);
  }
  assert.ok((await ask(copy(s), T0 + 2 * MINUTE)).text.includes('"status":"ok"'));
});

routeTest("everyone sees the ten newest, with a legal alert as \"other\"; the operator sees all of it", async () => {
  const s = store();
  const list = Array.from({ length: 12 }, (_, i) => entry(T0 - (12 - i) * HOUR, T0 - (12 - i) * HOUR + MINUTE, "degraded", ...(i === 11 ? ["ledger_error_recent", "legal"] : [`reason_${i}`])));
  await atTime(T0, () => post(s.h, { entries: list }));
  const page = await ask(copy(s), T0);
  assert.deepEqual(page.body.not_ok_last_7_days[0], { from: iso(T0 - HOUR), to: iso(T0 - HOUR + MINUTE), status: "degraded", reasons: ["ledger_error_recent", "other"] });
  assert.deepEqual(page.body.not_ok_last_7_days.slice(1).map((e: any) => e.reasons[0]), [10, 9, 8, 7, 6, 5, 4, 3, 2].map((i) => `reason_${i}`));
  assert.deepEqual([page.body.legal, page.text.includes('"legal"]')], [[], false]);
  // No records here, and then records that fail: what is on file shows even when the counts can't.
  for (const extra of [{}, { LEDGER: noAnswer }]) {
    const stats = await ask(copy(s, extra), T0, "/admin/stats", ADMIN);
    assert.equal(stats.code, 503);
    assert.equal(stats.body.health_not_ok_last_7_days.length, 12);
    assert.deepEqual(stats.body.health_not_ok_last_7_days[0], { from: iso(T0 - HOUR), to: iso(T0 - HOUR + MINUTE), status: "degraded", reasons: ["ledger_error_recent", "legal"] });
  }
  const ledger = { idFromName: (n: string) => n, get: () => ({ fetch: async () => Response.json({ days: [{ day: "2026-12-23" }] }) }) };
  const whole = await ask(copy(s, { LEDGER: ledger }), T0, "/admin/stats", ADMIN);
  assert.deepEqual([whole.code, whole.body.health_not_ok_last_7_days.length], [200, 12]);
  assert.equal((await ask(copy(s), T0, "/admin/stats")).code, 401);
});

routeTest("the home page's status line knows every answer that /health gives", async () => {
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const home = await (await app.fetch(new Request("https://x/", { headers: { accept: "text/html" } }), copy(store()), ctx)).text();
  const script = home.slice(home.lastIndexOf("<script>") + "<script>".length, home.lastIndexOf("</script>")).trim();
  /** Runs the page's own script on an answer, and gives what the visitor sees. */
  const shown = async (answer: () => Promise<Response>) => {
    const dot = { style: { background: "" } }, status = { textContent: "" };
    await new Function("fetch", "document", `return ${script}`)(async (path: string) => (assert.equal(path, "/health"), answer()), { getElementById: (id: string) => (id === "dot" ? dot : status) });
    return [status.textContent, dot.style.background];
  };
  const see = async (extra: Record<string, unknown>) => {
    const { body } = await ask(copy(store(), extra), T0);
    return shown(async () => Response.json(body));
  };
  const words: Record<string, string[]> = { down: ["Service is down", "var(--bad)"], degraded: ["Up, with problems", "var(--warn)"], paused: ["Paused for now", "var(--warn)"] };
  for (const [what, bad, , status] of CASES) assert.deepEqual(await see(bad), words[status], what);
  assert.deepEqual(await see({}), ["Service is up", "var(--ok)"]);
  assert.deepEqual(await see({ USDC_PAUSED: "true" }), ["Service is up; paid use is paused for now", "var(--ok)"]);
  assert.deepEqual(await shown(async () => Response.json({ status: "new" })), ["Status unknown", "var(--muted)"]);
  assert.equal((await shown(async () => new Response("<html>", { status: 502 })))[0], "Status unavailable");
});

// ---------- the store itself is out ----------

routeTest("the health store doesn't answer: the note waits in the service, and the next /health writes it with its own time", async () => {
  const s = store(), one = copy(s);
  s.out = true;
  const was = await ask(one, T0);
  assert.deepEqual([was.code, was.body.status, was.body.reasons], [200, "degraded", ["health_store_unreachable"]]);
  assert.equal(was.body.not_ok_last_7_days, null, "a record that can't be read is never shown as an empty one");
  assert.equal((await ask(one, T0, "/admin/stats", ADMIN)).body.health_not_ok_last_7_days, null);
  assert.equal(s.writes, 4, "tried at once and three times more, in the background");
  await ask(one, T0 + MINUTE); // still out
  s.out = false;
  assert.equal((await ask(one, T0 + 2 * MINUTE)).body.status, "ok");
  const mine = [{ from: iso(T0), to: iso(T0 + MINUTE), status: "degraded", reasons: ["health_store_unreachable"] }];
  assert.deepEqual((await ask(copy(s), T0 + 3 * MINUTE)).body.not_ok_last_7_days, mine);
  const writes = s.writes;
  await ask(one, T0 + 4 * MINUTE);
  assert.equal(s.writes, writes, "written once: nothing waits any more");
});

test("two states that wait at once are both written", async () => {
  const s = store(), env: any = { HEALTH: s.binding };
  s.h.now = () => T0 + HOUR;
  s.out = true;
  await quietly(async () => {
    await noteHealthAnswer(env, { at: T0, status: "degraded", reasons: ["health_store_unreachable"] });
    await noteHealthAnswer(env, { at: T0 + MINUTE, status: "down", reasons: ["ledger_error", "health_store_unreachable"] });
    s.out = false;
    await noteHealthAnswer(env, { at: T0 + 2 * MINUTE, status: "ok", reasons: [] });
  });
  assert.deepEqual(await kept(s.h), [entry(T0, T0, "degraded", "health_store_unreachable"), entry(T0 + MINUTE, T0 + MINUTE, "down", "health_store_unreachable", "ledger_error")]);
});

test("a store that is back within seconds gets the note in the background, with no other call", async () => {
  const s = store(), env: any = { HEALTH: s.binding };
  s.h.now = () => T0;
  s.failWrites = 3;
  await quietly(() => noteHealthAnswer(env, { at: T0, status: "down", reasons: ["ledger_error"] }));
  assert.equal(s.writes, 4);
  assert.deepEqual(await kept(s.h), [entry(T0, T0, "down", "ledger_error")]);
});

test("a write that arrived but whose answer was lost is sent again, and changes nothing", async () => {
  const s = store(), env: any = { HEALTH: s.binding };
  s.h.now = () => T0;
  s.lateFailures = 2;
  await quietly(() => noteHealthAnswer(env, { at: T0, status: "down", reasons: ["ledger_error"] }));
  assert.equal(s.writes, 3);
  assert.deepEqual(await kept(s.h), [entry(T0, T0, "down", "ledger_error")]);
});

test("a write that never comes back loses nothing: the next answer brings both", async () => {
  const s = store(), env: any = { HEALTH: s.binding };
  s.h.now = () => T0 + HOUR;
  s.hold = new Promise(() => {}); // the platform stopped the work while it waited for the store
  await quietly(async () => {
    void noteHealthAnswer(env, { at: T0, status: "down", reasons: ["ledger_error"] });
    await new Promise((r) => setTimeout(r, 5));
    s.hold = null;
    await noteHealthAnswer(env, { at: T0 + 20 * MINUTE, status: "ok", reasons: [] });
  });
  assert.deepEqual(await kept(s.h), [entry(T0, T0, "down", "ledger_error")]);
});

test("an answer that joins an entry while it is being written is written too, also when its own first try fails", async () => {
  const s = store(), env: any = { HEALTH: s.binding };
  s.h.now = () => T0 + HOUR;
  let release = () => {};
  s.hold = new Promise((r) => (release = r));
  _setNotOkWaits([50, 50, 50]);
  await quietly(async () => {
    const first = noteHealthAnswer(env, { at: T0, status: "down", reasons: ["ledger_error"] });
    await new Promise((r) => setTimeout(r, 5));
    s.hold = null;
    s.failWrites = 1;
    const second = noteHealthAnswer(env, { at: T0 + MINUTE, status: "down", reasons: ["ledger_error"] });
    await new Promise((r) => setTimeout(r, 5));
    release(); // the first write ends while the second waits for its next try
    await Promise.all([first, second]);
  }).finally(() => _setNotOkWaits([1, 1, 1]));
  assert.equal(s.writes, 3);
  assert.deepEqual(await kept(s.h), [entry(T0, T0 + MINUTE, "down", "ledger_error")]);
  const writes = s.writes;
  await noteHealthAnswer(env, { at: T0 + 2 * MINUTE, status: "ok", reasons: [] });
  assert.equal(s.writes, writes, "and nothing waits any more");
});

for (const waitUntil of [true, false])
  routeTest(`the page doesn't wait for the write${waitUntil ? "" : ", also on a platform that can't go on after an answer"}`, async () => {
    const s = store(), later: Promise<unknown>[] = [];
    let release = () => {};
    s.hold = new Promise((r) => (release = r));
    _resetHealthCaches();
    await quietly(async () => {
      const ctx = waitUntil ? { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} } : undefined;
      const res = await app.fetch(new Request("https://x/health"), copy(s, { REVIEWS_PAUSED: "true" }), ctx);
      assert.equal((await res.json()).status, "paused", "answered while the write is held up");
      assert.equal((await kept(s.h)).length, 0);
      release();
      await Promise.all(later);
      await new Promise((r) => setTimeout(r, 5));
      assert.equal((await kept(s.h)).length, 1);
    });
  });

test("each answer that isn't ok leaves a line in the log, with or without a store; an ok one leaves none", async () => {
  await quietly(async (lines) => {
    await noteHealthAnswer({} as any, { at: T0, status: "down", reasons: ["settings_problem", "ledger_error", "ledger_error"] });
    await noteHealthAnswer({} as any, { at: T0, status: "ok", reasons: [] });
    assert.deepEqual(lines.map((l) => JSON.parse(l)), [{ health_event: "not_ok", status: "down", reasons: ["ledger_error", "settings_problem"] }]);
  });
});

test("the same reasons in another order are the same state", async () => {
  const s = store(), env: any = { HEALTH: s.binding };
  s.h.now = () => T0 + HOUR;
  await quietly(async () => {
    await noteHealthAnswer(env, { at: T0, status: "degraded", reasons: ["gate_unreachable:b", "gate_unreachable:a"] });
    await noteHealthAnswer(env, { at: T0 + MINUTE, status: "degraded", reasons: ["gate_unreachable:a", "gate_unreachable:b"] });
  });
  assert.deepEqual(await kept(s.h), [entry(T0, T0 + MINUTE, "degraded", "gate_unreachable:a", "gate_unreachable:b")]);
});

// ---------- how entries are joined and kept ----------

test("the same status and reasons within 10 minutes are one entry, from whichever side; anything else is another", () => {
  const a = entry(T0, T0 + MINUTE, "down", "ledger_error");
  const after = (gap: number) => entry(a.last_at + gap, a.last_at + gap, "down", "ledger_error");
  const before = (gap: number) => entry(a.first_at - gap, a.first_at - gap, "down", "ledger_error");
  assert.deepEqual(joinNotOk([a], [after(10 * MINUTE)]), [{ ...a, last_at: a.last_at + 10 * MINUTE }]);
  assert.equal(joinNotOk([a], [after(10 * MINUTE + 1)]).length, 2);
  assert.deepEqual(joinNotOk([a], [before(10 * MINUTE)]), [{ ...a, first_at: a.first_at - 10 * MINUTE }]);
  assert.deepEqual(joinNotOk([a], [before(10 * MINUTE + 1)]).map((e) => e.first_at), [a.first_at - 10 * MINUTE - 1, a.first_at], "one that comes late takes its own place in time");
  assert.equal(joinNotOk([a], [{ ...a, status: "degraded" }]).length, 2);
  assert.equal(joinNotOk([a], [{ ...a, reasons: ["ledger_error", "legal"] }]).length, 2);
  // Joined again, nothing changes; and one that closes the gap between two makes them one.
  const two = joinNotOk([a], [after(18 * MINUTE)]);
  assert.deepEqual(joinNotOk(two, two), two);
  assert.deepEqual(joinNotOk(two, [after(9 * MINUTE)]), [{ ...a, last_at: a.last_at + 18 * MINUTE }]);
});

test("the store keeps an entry for 7 days after its last answer, then drops it from storage; no more than 50 stay", async () => {
  const s = store();
  let now = T0;
  s.h.now = () => now;
  await post(s.h, { entries: [entry(T0 - DAY, T0, "down", "ledger_error")] });
  now = T0 + 7 * DAY - 1;
  assert.equal((await kept(s.h)).length, 1);
  assert.equal((s.m.d.get("not_ok") as any[]).length, 1);
  now = T0 + 7 * DAY;
  assert.deepEqual(await kept(s.h), []);
  assert.deepEqual(s.m.d.get("not_ok"), [], "gone from the storage too, with no new entry needed");
  assert.deepEqual(await post(s.h, { entries: [entry(T0, T0, "down", "ledger_error")] }), [], "one that comes that late isn't kept");
  for (let i = 0; i < 60; i++) await post(s.h, { entries: [entry(now + i, now + i, "degraded", `reason_${i}`)] });
  const list = await kept(s.h);
  assert.deepEqual([list.length, list[0].reasons[0], list.at(-1).reasons[0]], [50, "reason_10", "reason_59"], "the oldest go first");
});

test("the store takes only what has an entry's form, and one bad entry doesn't hold up the others", async () => {
  const s = store(), good = entry(T0, T0, "paused", "reviews_paused");
  s.h.now = () => T0;
  const bad = [null, 1, {}, { ...good, status: "ok" }, { ...good, first_at: "now" }, { ...good, last_at: null }, { ...good, reasons: "x" }, { ...good, reasons: [1] }];
  assert.deepEqual(await post(s.h, { entries: bad }), []);
  for (const body of [{}, null, { entries: "x" }]) assert.deepEqual(await post(s.h, body), []);
  assert.equal(s.m.d.has("not_ok"), false, "nothing to write");
  assert.deepEqual(await post(s.h, { entries: [...bad, good] }), [good]);
});
