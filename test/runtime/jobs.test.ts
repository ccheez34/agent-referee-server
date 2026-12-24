// Reviews that answer later (src/jobs.ts), on Cloudflare's own runtime (workerd, through wrangler dev) and not on stand-ins:
// two starts racing on one key, ids that Cloudflare didn't make, and a service that is stopped half way can only be tried
// there. The service runs with staging's settings: fake AI answers, no payments, a throwaway signing key, no network. Not
// part of `npm test`, which needs no such process: run it with `npm run test:runtime`.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "ar-jobs-"));
const TOKEN = "t".repeat(40);
const WORK = { task: "Write a function that adds two integers and returns the sum.", output: "function add(a, b) { return a + b; }" };
let base = "", child: ChildProcess | undefined, port = 0;

const freePort = () => new Promise<number>((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as any).port; s.close(() => done(p)); }); });
async function up() {
  child = spawn(join(ROOT, "node_modules/.bin/wrangler"), ["dev", "--config", join(dir, "wrangler.json"), "--local", "--ip", "127.0.0.1", "--port", String(port), "--persist-to", join(dir, "state"), "--show-interactive-dev-session=false"], {
    detached: true, stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
  });
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) return;
    await sleep(500);
  }
  throw new Error("the local runtime didn't come up");
}
/** Stops it as a crash does: at once, with everything it had in memory gone. */
async function crash() {
  const pid = child?.pid;
  child = undefined;
  if (pid) try { process.kill(-pid, "SIGKILL"); } catch {}
  for (let i = 0; i < 60 && (await fetch(`${base}/health`).then(() => true, () => false)); i++) await sleep(100);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  const c = ts.parseConfigFileTextToJson("wrangler.jsonc", readFileSync(join(ROOT, "wrangler.jsonc"), "utf8")).config;
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
  const vars = {
    ...c.env.staging.vars, FAKE_AI_DELAY_MS: "1-5", MULTI_PART_ENABLED: "true", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake", TEAM_TOKEN: TOKEN, TEAM_MEMBERS: "anna,ben,carl,dora,emil,fay", TEAM_GROUPS: "",
    SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer),
  };
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify({ name: "local-jobs", main: join(ROOT, "src/index.ts"), compatibility_date: c.compatibility_date, compatibility_flags: c.compatibility_flags, durable_objects: c.env.staging.durable_objects, migrations: c.migrations, vars }));
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  await up();
});
after(async () => {
  await crash();
  rmSync(dir, { recursive: true, force: true });
});

const as = (member: string) => ({ "x-team-token": TOKEN, "x-team-member": member });
async function call(path: string, o: { body?: unknown; member?: string; key?: string; headers?: Record<string, string> } = {}) {
  const res = await fetch(`${base}${path}`, {
    method: o.body === undefined ? "GET" : "POST",
    headers: { ...as(o.member ?? "anna"), ...(o.body === undefined ? {} : { "content-type": "application/json" }), ...(o.key ? { prefer: "respond-async", "idempotency-key": o.key } : {}), ...o.headers },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any };
}
const slow = (ms: number) => ({ "x-test-fake-delay": `${ms}-${ms}` });
const spent = async (member = "anna") => (await call("/team/allowance", { member })).body.team.member_spent_today;
async function answer(id: string, member = "anna") {
  for (let i = 0; i < 200; i++) {
    const r = await call(`/team/jobs/${id}`, { member });
    if (r.status !== 202) return r;
    await sleep(100);
  }
  throw new Error("the job didn't end");
}

test("a job gives the same answer as the call itself, whichever route it takes", { timeout: 120_000 }, async () => {
  const pieces = [{ name: "a.js", text: "function add(a, b) { return a + b; }" }, { name: "b.js", text: "console.log(add(1, 2)); // 3" }, { name: "c.js", text: "console.log(add(-1, 1)); // 0" }];
  const match = { seats: ["alpha", "beta"], rules: "The position whose code adds two integers wins. If both or neither do, mistrial.", submissions: { alpha: "a + b", beta: "a - b" } };
  const calls: [string, Record<string, unknown>][] = [
    ["/team/review", WORK], ["/team/review-3", WORK], ["/team/review-5", WORK], ["/team/advice-3", WORK], ["/team/review-3x3", { task: WORK.task, pieces }], ["/team/review-5x3-max", { task: WORK.task, pieces }], ["/team/judge-3", match],
  ];
  for (const [path, body] of calls) {
    const now = await call(path, { body, member: "ben" });
    const later = await call(path, { body, member: "ben", key: `same-answer${path.replaceAll("/", "_")}` });
    assert.deepEqual([now.status, later.status], [200, 200], `${path}: ${JSON.stringify([now.body, later.body]).slice(0, 400)}`);
    const { job, note: noteLater, ...rest } = later.body, { note: noteNow, ...plain } = now.body;
    assert.deepEqual(Object.keys(rest), Object.keys(plain), path);
    assert.equal(job.status, "done", path);
    assert.match(job.job_id, /^[0-9a-f]{64}$/);
    if (noteNow) assert.ok(!/keeps no copy/.test(noteLater) && /is then deleted/.test(noteLater), `${path}: the note tells what a job keeps`);
  }
});

test("ten starts at once with one key make one job, and it is paid once", { timeout: 60_000 }, async () => {
  const before = await spent("carl");
  const all = await Promise.all(Array.from({ length: 10 }, () => call("/team/review", { body: WORK, member: "carl", key: "race-0001", headers: slow(4000) })));
  assert.deepEqual([...new Set(all.map((r) => r.status))], [202]);
  assert.equal(new Set(all.map((r) => r.body.job_id)).size, 1);
  const end = await answer(all[0].body.job_id, "carl");
  assert.deepEqual([end.status, end.body.job.status], [200, "done"]);
  assert.deepEqual([before, await spent("carl")], ["$0.00", "$0.05"]);
  // The same start once more, after the end: the stored answer, and no new job.
  const again = await call("/team/review", { body: WORK, member: "carl", key: "race-0001" });
  assert.deepEqual([again.status, again.body.receipt.payload.review_id], [200, end.body.receipt.payload.review_id]);
  assert.equal(await spent("carl"), "$0.05");
  // Two works racing for one key: one of them gets it, whole, and every start with the other is refused.
  const works = Array.from({ length: 10 }, (_, i) => ({ ...WORK, output: `work ${i % 2}` }));
  const race = await Promise.all(works.map((body) => call("/team/review", { body, member: "carl", key: "race-0002", headers: slow(1000) })));
  const won = race.findIndex((r) => r.status === 200) % 2;
  assert.deepEqual(race.map((r) => r.status), works.map((_, i) => (i % 2 === won ? 200 : 409)));
  assert.equal(new Set(race.map((r) => r.body.job_id ?? r.body.job.job_id)).size, 1);
  assert.equal(await spent("carl"), "$0.10");
  // Another request with that key is refused, another member's start with it is a job of its own.
  const other = await call("/team/review", { body: { ...WORK, output: "return a - b" }, member: "carl", key: "race-0001" });
  assert.deepEqual([other.status, other.body.code, other.body.job_id], [409, "idempotency_key_reused", all[0].body.job_id]);
  const theirs = await call("/team/review", { body: WORK, member: "dora", key: "race-0001" });
  assert.notEqual(theirs.body.job.job_id, all[0].body.job_id);
});

test("a job is read by the member who started it only, and an id that Cloudflare didn't make wakes nothing", { timeout: 60_000 }, async () => {
  const mine = await call("/team/review", { body: WORK, member: "emil", key: "whose-0001" });
  const id: string = mine.body.job.job_id;
  assert.equal((await call(`/team/jobs/${id}`, { member: "emil" })).status, 200);
  const none = { error: "This member has no job with this id. A job can be read for 7 days after it ended.", code: "job_not_found" };
  const turned = (id[0] === "0" ? "1" : "0") + id.slice(1);
  for (const [what, path, member] of [["another member", id, "dora"], ["one digit turned", turned, "emil"], ["64 zeros", "0".repeat(64), "emil"], ["too short", "abc", "emil"], ["upper case", id.toUpperCase(), "emil"]]) {
    const r = await call(`/team/jobs/${path}`, { member });
    assert.deepEqual([r.status, r.body], [404, none], what);
    assert.equal(r.headers.get("cache-control"), "no-store", what);
  }
  assert.equal((await fetch(`${base}/team/jobs/${id}`)).status, 401, "no token");
});

test("a service that is stopped half way ends the job as failed, and never runs it again", { timeout: 120_000 }, async () => {
  const start = await call("/team/review", { body: WORK, member: "fay", key: "crash-0001", headers: slow(20_000) });
  assert.equal(start.status, 202);
  const id = start.body.job_id;
  assert.equal((await call(`/team/jobs/${id}`, { member: "fay" })).status, 202);
  await crash();
  await up();
  const end = await answer(id, "fay");
  assert.deepEqual([end.status, end.body.code, end.body.job.status], [503, "job_interrupted", "failed"]);
  const again = await call("/team/review", { body: WORK, member: "fay", key: "crash-0001", headers: slow(20_000) });
  assert.deepEqual([again.status, again.body.code, again.body.job.job_id], [503, "job_interrupted", id], "the same key finds it, and starts nothing");
  assert.equal(await spent("fay"), "$0.05", "counted once: the first run had reserved it");
  const fresh = await call("/team/review", { body: WORK, member: "fay", key: "crash-0002" });
  assert.equal(fresh.status, 200, "a new key starts a new one");
});

test("the call's country comes along into the job, and a refusal comes back at once with its own status", { timeout: 60_000 }, async () => {
  for (const [country, status] of [["CU", 451], ["JP", 200]] as const) {
    const headers = { "x-test-country": country };
    const now = await call("/team/review", { body: WORK, headers });
    const later = await call("/team/review", { body: WORK, headers, key: `country-${country}-01` });
    assert.deepEqual([now.status, later.status], [status, status], country);
    if (status !== 200) assert.deepEqual([later.body.error, later.body.job.status], [now.body.error, "failed"]);
  }
  const before = await spent();
  const bad = await call("/team/review", { body: { task: "x" }, key: "bad-body-01" });
  assert.deepEqual([bad.status, bad.body.job.status, await spent()], [400, "failed", before]);
});
