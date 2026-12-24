// Reviews that answer later (src/jobs.ts): the job's own rules on a stand-in for a Durable Object, whose clock, alarm and
// faults a test controls, and then the team routes through the app. What only the real runtime can show (starts that race,
// ids that Cloudflare didn't make, a service stopped half way) is in test/runtime/jobs.test.ts. Route tests need the
// installed dependencies, as in routes.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JOB_KEEP_MS, JOB_LONGEST_MS, JOB_START_WAIT_MS, JobObject, type JobRequest } from "../src/jobs.ts";
import { Gate } from "../src/gate.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Ledger } from "../src/ledger.ts";
import { MatchRoom } from "../src/match.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { NOTICE_VERSION } from "../src/consent.ts";
import { MULTI_LIMITS } from "../src/multipart.ts";

let index: any = null;
try {
  index = await import("../src/index.ts");
} catch (e) {
  console.log(`jobs route tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const app = index?.default;
const routeTest = app ? test : test.skip;

const MINUTE = 60_000, DAY = 86_400_000, T0 = Date.parse("2026-12-24T15:00:00.000Z");
const ID = "ab".repeat(32);
const SECRET_WORK = "the words under review, which no storage may hold";
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
async function quietly<T>(f: (lines: string[]) => Promise<T>): Promise<T> {
  const real = console.error, lines: string[] = [];
  console.error = (l: string) => void lines.push(String(l));
  try {
    return await f(lines);
  } finally {
    console.error = real;
  }
}

/** The storage of one object, which outlives a copy of the object. `failPuts` breaks that many writes. */
function disk() {
  const d = new Map<string, unknown>(), s = { d, alarmAt: null as number | null, failPuts: 0, ever: "" };
  const storage = {
    async get(k: string) { return structuredClone(d.get(k)); },
    async put(k: string, v: unknown) { if (s.failPuts-- > 0) throw new Error("no write"); d.set(k, structuredClone(v)); s.ever += JSON.stringify(v); },
    async deleteAll() { d.clear(); },
    async setAlarm(t: number) { s.alarmAt = t; },
  };
  return Object.assign(s, { storage });
}
/** One copy of a job's object on a disk. Its run is `answer`; `runs` counts how often it ran. */
function object(on = disk(), answer: (r: JobRequest) => Promise<Response> = async () => Response.json({ result: "fine", note: "Save it. The service keeps no copy of the review; the receipt you hold is the only record. It is not a guarantee." })) {
  const s = { on, runs: 0, now: T0, o: null as any };
  s.o = new JobObject({ storage: on.storage, id: { toString: () => ID } } as any, (r) => (s.runs++, answer(r)));
  s.o.now = () => s.now;
  assert.equal(s.o.startWaitMs, JOB_START_WAIT_MS);
  s.o.startWaitMs = 20;
  return s;
}
const request = (member = "anna", path = "/team/review", body = JSON.stringify({ task: SECRET_WORK, output: SECRET_WORK })): JobRequest => ({ member, url: `https://x${path}`, body, headers: {} });
const startWith = async (o: JobObject, sha = "sha-1", r = request()) => {
  const res = await o.fetch(new Request("https://job/start", { method: "POST", body: JSON.stringify({ request: r, request_sha256: sha }) }));
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};
const read = async (o: JobObject, member = "anna") => {
  const res = await o.fetch(new Request(`https://job/read?member=${encodeURIComponent(member)}`));
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
};
/** An answer that comes when `now` is called. Each test calls it: a job that never ends would keep this process for 14
 * minutes, the time after which it's closed. */
function held(body: unknown) {
  let now = () => {};
  const waiting = new Promise<Response>((r) => (now = () => r(Response.json(body))));
  return { answer: () => waiting, now: () => now() };
}
/** Starts a job and lets its alarm run beside the start, as the platform does. */
const startAndRun = async (s: ReturnType<typeof object>, sha?: string, r?: JobRequest) => {
  const start = startWith(s.o, sha, r);
  await flush();
  const run = s.o.alarm();
  return { start: await start, run };
};

test("a start answers 202 while the job runs, and the answer itself when it's there within a moment", async () => {
  const late = held({ result: "late" }), slow = object(disk(), late.answer);
  const { start, run } = await startAndRun(slow);
  assert.equal(start.status, 202);
  assert.deepEqual([start.body.job_id, start.body.status, start.body.poll_after_seconds, start.body.latest_at], [ID, "running", 5, new Date(T0 + 14 * MINUTE).toISOString()]);
  assert.deepEqual([start.headers.get("retry-after"), start.headers.get("preference-applied"), start.headers.get("cache-control")], ["5", "respond-async", "no-store"]);
  assert.equal((await read(slow.o)).status, 202);
  late.now();
  await run;
  const end = await read(slow.o);
  assert.deepEqual([end.status, end.body.result, end.headers.get("cache-control")], [200, "late", "no-store"]);
  assert.deepEqual(end.body.job, { job_id: ID, status: "done", ended_at: new Date(T0).toISOString(), readable_until: new Date(T0 + 7 * DAY).toISOString() });
  const quick = await startAndRun(object());
  assert.deepEqual([quick.start.status, quick.start.body.result, quick.start.body.job.status], [200, "fine", "done"]);
  const long = held({}), max = await startAndRun(object(disk(), long.answer), "s", request("anna", "/team/review-5x3-max"));
  assert.equal(max.start.body.poll_after_seconds, 15, "the long tiers are asked less often");
  long.now();
});

test("a refusal keeps its status and words, and an answer that can't be read is said to be one", async () => {
  assert.equal(JOB_START_WAIT_MS, 2_500, "long enough for a refusal, short for a connection");
  for (const [status, called] of [[200, "done"], [399, "done"], [400, "failed"], [503, "failed"]] as const) {
    const s = await startAndRun(object(disk(), async () => Response.json({}, { status })));
    assert.deepEqual([s.start.status, s.start.body.job.status], [status, called]);
  }
  const no = await startAndRun(object(disk(), async () => Response.json({ error: "This review doesn't fit your allowance." }, { status: 429 })));
  assert.deepEqual([no.start.status, no.start.body.error, no.start.body.job.status], [429, "This review doesn't fit your allowance.", "failed"]);
  assert.match(no.start.body.job.to_try_again, /new Idempotency-Key/);
  for (const text of ["Internal Server Error", "[1]", "null", ""]) {
    const odd = await startAndRun(object(disk(), async () => new Response(text, { status: 500 })));
    assert.deepEqual([odd.start.status, odd.start.body.error, odd.start.body.job.status], [500, "The job ended without a readable answer.", "failed"], text);
  }
});

test("the work under review is never written to storage; the note tells what is kept", async () => {
  const s = object();
  const { start } = await startAndRun(s);
  assert.equal(s.on.ever.includes(SECRET_WORK), false);
  assert.ok(s.on.ever.includes("fine"), "the answer is");
  assert.equal(start.body.note, `Save it. It is not a guarantee. This answer, receipt included, can be read again until ${start.body.job.readable_until} and is then deleted; save the receipt. The work itself wasn't stored.`);
});

test("the same start again finds the same job, while it runs and after its end; another request is refused", async () => {
  const s = object();
  await Promise.all([startWith(s.o), startWith(s.o), startWith(s.o)]); // no input gate on this stand-in: the object itself keeps them in turn
  await s.o.alarm();
  assert.equal((await startWith(s.o)).body.result, "fine");
  assert.equal(s.runs, 1);
  const other = await startWith(s.o, "sha-2");
  assert.deepEqual([other.status, other.body.code, other.body.job_id], [409, "idempotency_key_reused", ID]);
  // Two different requests at the same moment: one gets the key, and never the other one's answer.
  const race = object(disk(), async (r) => Response.json({ body: r.body }));
  const both = Promise.all([startWith(race.o, "sha-1", request("anna", "/team/review", "one")), startWith(race.o, "sha-2", request("anna", "/team/review", "two"))]);
  await flush();
  await race.o.alarm();
  assert.deepEqual((await both).map((r) => [r.status, r.body.body]), [[200, "one"], [409, undefined]]);
  await s.o.alarm();
  assert.equal(s.runs, 1, "an alarm after the end runs nothing");
});

test("a job that was cut off ends as failed in the next copy of its object, and never runs there", async () => {
  const cut = held({ result: "of the first copy" }), first = object(disk(), cut.answer);
  await startAndRun(first);
  const next = object(first.on);
  assert.equal((await read(next.o)).status, 202, "until the platform calls the alarm again");
  await next.o.alarm();
  const end = await read(next.o);
  assert.deepEqual([end.status, end.body.code, end.body.job.status, next.runs], [503, "job_interrupted", "failed", 0]);
  assert.match(end.body.error, /may have been counted against the allowance/);
  assert.equal((await startWith(next.o)).body.code, "job_interrupted", "the same key finds that end");
  cut.now();
  await flush();
  assert.equal((await read(next.o)).body.code, "job_interrupted", "and nothing changes it any more");
});

test("an end that couldn't be written is written when the alarm is called again, and the job doesn't run twice", async () => {
  const s = object();
  const start = startWith(s.o);
  await flush();
  s.on.failPuts = 1;
  await assert.rejects(s.o.alarm(), /no write/);
  assert.equal((await read(s.o)).status, 202);
  await s.o.alarm();
  assert.deepEqual([(await read(s.o)).body.result, s.runs], ["fine", 1]);
  await start;
});

test("a start that couldn't be written fails, and the next one starts the job", async () => {
  const s = object();
  s.on.failPuts = 1;
  await assert.rejects(startWith(s.o), /no write/);
  const { start } = await startAndRun(s);
  assert.deepEqual([start.status, s.runs], [200, 1]);
});

test("a job is closed after 14 minutes, and a result that comes later is dropped", async () => {
  assert.equal(JOB_LONGEST_MS, 14 * MINUTE);
  const late = held({ result: "too late" }), s = object(disk(), late.answer);
  const start = startWith(s.o);
  await flush();
  s.now = T0 + 14 * MINUTE;
  await s.o.alarm();
  late.now();
  await flush();
  const end = await read(s.o);
  assert.deepEqual([end.status, end.body.code, end.body.result], [504, "job_too_long", undefined]);
  await start;
});

test("a job whose alarm never came is closed by a look two minutes after its time", async () => {
  const s = object();
  await startWith(s.o);
  s.now = T0 + 16 * MINUTE;
  assert.equal((await read(s.o)).status, 202);
  s.now += 1;
  assert.equal((await read(s.o)).body.code, "job_interrupted");
  await s.o.alarm();
  assert.equal(s.runs, 0, "and its alarm, coming after all, runs nothing");
});

test("an error in the run ends the job; the log has its kind and none of its words", async () => {
  await quietly(async (lines) => {
    const s = await startAndRun(object(disk(), async () => { throw new RangeError(SECRET_WORK); }));
    assert.deepEqual([s.start.status, s.start.body.code], [500, "job_error"]);
    assert.deepEqual(lines, ["job failed: RangeError"]);
  });
});

test("an answer can be read for 7 days, by its member only; then it's deleted, and the key is free again", async () => {
  assert.equal(JOB_KEEP_MS, 7 * DAY);
  const s = object();
  await startAndRun(s);
  assert.equal(s.on.alarmAt, T0 + 7 * DAY);
  const none = await read(s.o, "ben");
  assert.deepEqual([none.status, none.body.code], [404, "job_not_found"]);
  assert.deepEqual((await read(object().o)).body, none.body, "an object that never had a job answers the same");
  s.now = T0 + 7 * DAY - 1;
  assert.equal((await read(s.o)).status, 200);
  await s.o.alarm();
  assert.ok(s.on.d.size === 1 && s.on.alarmAt === T0 + 7 * DAY, "an alarm before its time deletes nothing and comes again");
  s.now = T0 + 7 * DAY;
  assert.equal((await read(s.o)).status, 404);
  const { start } = await startAndRun(s, "sha-2");
  assert.deepEqual([start.status, s.runs], [200, 2], "the key starts a new job once the old one is out of time");
  s.now += 7 * DAY;
  await s.o.alarm();
  assert.equal(s.on.d.size, 0);
  await s.o.alarm(); // nothing there: nothing to do
});

// ---------- the team routes ----------

const TEAM_TOKEN = "t".repeat(40);
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };
const mem = () => ({ ...disk().storage, async delete() { return true; }, async deleteAlarm() {}, async getAlarm() { return null; }, async list() { return new Map(); } });
const ns = (make: (id: string) => any) => {
  const objs = new Map<string, any>();
  return { objs, idFromName: (n: string) => n, get: (id: string) => ({ fetch: (u: any, i?: any) => { if (!objs.has(id)) objs.set(id, make(id)); return objs.get(id).fetch(new Request(u, i)); } }) };
};
/** The jobs' namespace: ids of 64 hex digits, only those it made itself, and alarms that come by themselves. */
function jobs(env: any) {
  const made = new Map<string, string>(), s = { down: false, starts: 0 };
  const idOf = (name: string) => { if (!made.has(name)) made.set(name, (made.size + 1).toString(16).padStart(64, "0")); return made.get(name)!; };
  const n = ns((id) => {
    const on = disk();
    const o = new index.ReviewJob({ storage: { ...on.storage, async setAlarm(t: number) { if (t <= Date.now()) setImmediate(() => o.alarm()); } }, id: { toString: () => id } }, env);
    return o;
  });
  return Object.assign(s, {
    ...n, idFromName: idOf, newUniqueId: () => idOf(`unique ${made.size}`),
    idFromString: (id: string) => { if (![...made.values()].includes(id)) throw new TypeError("not an id of this namespace"); return id; },
    get: (id: string) => ({ fetch: async (u: any, i?: any) => { if (s.down) throw new Error("no answer"); if (String(u).endsWith("/start")) s.starts++; return n.get(id).fetch(u, i); } }),
  });
}
const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
function service(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys, PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true", FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5",
    ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake", TEAM_TOKEN, TEAM_MEMBERS: "anna,ben", TEAM_MEMBER_DAILY_USD: "8", TEAM_DAILY_USD: "40",
    GATES: ns(() => new Gate({ storage: mem() } as any)), HEALTH: ns(() => new Health({ storage: mem() } as any)), ...extra,
  };
  e.LEDGER = ns(() => new Ledger({ storage: mem() } as any, e));
  e.MATCHES = ns(() => new MatchRoom({ storage: mem() } as any, e));
  if (!("JOBS" in extra)) e.JOBS = jobs(e);
  return e;
}
const ctx = { waitUntil() {}, passThroughOnException() {} };
async function call(e: any, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.fetch(new Request(`https://x${path}`, { method: body === undefined ? "GET" : "POST", headers: { "x-team-token": TEAM_TOKEN, "x-team-member": "anna", "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), e, ctx);
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
}
const LATER = { prefer: "respond-async" };
const spent = async (e: any) => (await call(e, "/team/allowance")).body.team.member_spent_today;

routeTest("Prefer: respond-async makes a team call a job, read at /team/jobs; other wishes change nothing", async () => {
  const e = service();
  for (const prefer of ["respond-async", "Respond-Async", "wait=10, respond-async", "respond-async; x=1"]) {
    const r = await call(e, "/team/review", WORK, { prefer });
    assert.deepEqual([r.status, r.body.job?.status], [200, "done"], prefer);
    const again = await call(e, `/team/jobs/${r.body.job.job_id}`);
    assert.deepEqual([again.status, again.body], [200, r.body], prefer);
  }
  const starts = e.JOBS.starts;
  for (const headers of [{}, { prefer: "wait=10" }, { prefer: "respond-asynchronously" }]) {
    const r = await call(e, "/team/review", WORK, headers as any);
    assert.deepEqual([r.status, r.body.job], [200, undefined], JSON.stringify(headers));
    assert.match(r.body.note, /keeps no copy/);
  }
  assert.equal(e.JOBS.starts, starts);
});

routeTest("a key that can't be honored refuses the call before anything is used", async () => {
  const e = service();
  const alone = await call(e, "/team/review", WORK, { "idempotency-key": "good-key-01" });
  assert.deepEqual([alone.status, /only together with Prefer/.test(alone.body.error)], [400, true]);
  for (const key of ["short-7", "k".repeat(65), "with space 1", "with.dot.01"]) assert.equal((await call(e, "/team/review", WORK, { ...LATER, "idempotency-key": key })).status, 400, key);
  assert.deepEqual([await spent(e), e.JOBS.starts], ["$0.00", 0]);
  for (const key of ["k".repeat(8), "K_-9".repeat(16)]) assert.equal((await call(e, "/team/review", WORK, { ...LATER, "idempotency-key": key })).status, 200, key);
  // A service without the jobs' store: the wish is passed over, as the standard allows; a key is refused.
  const old = service({ JOBS: undefined });
  const now = await call(old, "/team/review", WORK, LATER);
  assert.deepEqual([now.status, now.body.job], [200, undefined]);
  const no = await call(old, "/team/review", WORK, { ...LATER, "idempotency-key": "good-key-01" });
  assert.deepEqual([no.status, await spent(old)], [503, "$0.05"]);
});

routeTest("the same key and call are one job and one payment; the key is the member's own; another call with it is refused", async () => {
  const e = service(), K = { ...LATER, "idempotency-key": "once-only-01" };
  const all = await Promise.all([1, 2, 3].map(() => call(e, "/team/review", WORK, K)));
  assert.equal(new Set(all.map((r) => r.body.receipt?.payload.review_id)).size, 1);
  // The same request with its fields in another order is the same request.
  const turned = await call(e, "/team/review", { output: WORK.output, task: WORK.task }, K);
  assert.equal(turned.body.job.job_id, all[0].body.job.job_id);
  assert.equal(await spent(e), "$0.05");
  for (const [what, path, body, headers] of [["another work", "/team/review", { ...WORK, output: "x" }, K], ["another tier", "/team/review-3", WORK, K], ["another consent", "/team/review", WORK, { ...K, "x-consent": "other" }]] as any) {
    const r = await call(e, path, body, headers);
    assert.deepEqual([r.status, r.body.code], [409, "idempotency_key_reused"], what);
  }
  const theirs = await call(e, "/team/review", WORK, { ...K, "x-team-member": "ben" });
  assert.notEqual(theirs.body.job.job_id, all[0].body.job.job_id);
  assert.equal((await call(e, `/team/jobs/${all[0].body.job.job_id}`, undefined, { "x-team-member": "ben" })).status, 404);
});

routeTest("a refusal comes back at once with the route's own status and words, and uses nothing", async () => {
  const e = service({ CONSENT_REQUIRED: "true" });
  const plain = await call(e, "/team/review", WORK), later = await call(e, "/team/review", WORK, LATER);
  assert.ok(plain.status >= 400, "no consent given");
  assert.deepEqual([later.status, later.body.error, later.body.job.status], [plain.status, plain.body.error, "failed"]);
  assert.equal((await call(e, "/team/review", WORK, { ...LATER, "x-consent": NOTICE_VERSION })).status, 200, "the consent comes along");
  assert.equal(await spent(e), "$0.05");
  for (const [what, body, status] of [["no JSON", "{", 400], ["a number", "1", 400], ["nothing", "", 400], ["too deep", `{"task":${"[".repeat(60_000)}${"]".repeat(60_000)}}`, 400], ["too big", JSON.stringify({ task: "x".repeat(MULTI_LIMITS.maxBodyBytes) }), 413]] as const) {
    const r = await call(e, "/team/review", body, LATER);
    assert.equal(r.status, status, what);
  }
  assert.equal((await call(e, "/team/review", WORK, { ...LATER, "x-team-token": "wrong" })).status, 401);
  assert.equal((await call(e, "/team/review", WORK, { ...LATER, "x-team-member": "carl" })).status, 403);
});

routeTest("a store that doesn't answer: the caller is told what to do, and a job isn't called lost", async () => {
  const e = service();
  const done = await call(e, "/team/review", WORK, LATER);
  e.JOBS.down = true;
  await quietly(async () => {
    const withKey = await call(e, "/team/review", WORK, { ...LATER, "idempotency-key": "good-key-01" });
    assert.deepEqual([withKey.status, /same Idempotency-Key/.test(withKey.body.error)], [503, true]);
    const without = await call(e, "/team/review", WORK, LATER);
    assert.deepEqual([without.status, /can't be found again/.test(without.body.error)], [503, true]);
    const look = await call(e, `/team/jobs/${done.body.job.job_id}`);
    assert.deepEqual([look.status, /look again/.test(look.body.error)], [503, true]);
  });
});

routeTest("ids that aren't a job's get one answer, without waking an object", async () => {
  const e = service();
  const woken = () => e.JOBS.objs.size;
  const before = woken();
  for (const id of ["0".repeat(64), "f".repeat(64), "abc", "F".repeat(64), `${"a".repeat(63)}.`]) {
    const r = await call(e, `/team/jobs/${id}`);
    assert.deepEqual([r.status, r.body.code], [404, "job_not_found"], id);
  }
  assert.equal(woken(), before);
  assert.equal((await call(service({ JOBS: undefined }), `/team/jobs/${"0".repeat(64)}`)).status, 404);
  assert.equal((await app.fetch(new Request(`https://x/team/jobs/${"0".repeat(64)}`), e, ctx)).status, 401);
  assert.equal((await call(e, `/team/jobs/${"0".repeat(64)}`, {})).status, 404, "nothing is posted to a job");
});

routeTest("GET /team/allowance says which routes answer later, and only where the service can", async () => {
  const has = (await call(service(), "/team/allowance")).body.answer_later;
  assert.deepEqual(has.routes, ["/team/review", "/team/review-3", "/team/review-3-pro", "/team/review-5", "/team/review-3x2", "/team/review-3x3", "/team/review-5x3", "/team/review-5x3-max", "/team/advice-3", "/team/judge", "/team/judge-2", "/team/judge-3"]);
  assert.equal((await call(service({ JOBS: undefined }), "/team/allowance")).body.answer_later, undefined);
  // Each of them does: a call without a body is refused by the job's own step, and not by the route behind it.
  const e = service();
  for (const path of has.routes) assert.equal((await call(e, path, "1", LATER)).body.error, "Send the request as JSON. Nothing was used.", path);
});

test("the settings bind the jobs' store in both blocks, and bring its class in a step of its own", async () => {
  const src = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.equal(src.match(/\{ "name": "JOBS", "class_name": "ReviewJob" \}/g)?.length, 2);
  const steps = [...src.matchAll(/\{ "tag": "(v\d+)", "new_sqlite_classes": (\[[^\]]*\]) \}/g)].map((m) => [m[1], JSON.parse(m[2])]);
  assert.deepEqual(steps, [["v1", ["MatchRoom"]], ["v2", ["Ledger"]], ["v3", ["Gate", "Health"]], ["v4", ["ReviewJob"]]]);
  if (index) assert.equal(typeof index.ReviewJob, "function");
});
