// The owner-approvals Worker (owner-approvals/). Its records are the ones that the gate beside an agent checks
// (agent-referee-owner-approval-v2, gate/README.md in agent-referee-mcp). These tests need no installed packages, so
// they run anywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { APPROVAL_FORMAT, ApprovalStore, BASELINE_ACTIONS, DEFAULT_ACTIONS, canonicalJson, handle, keyIdOf, parseApproval, parsePolicy, signRecord, verifyRecord } from "../owner-approvals/src/approvals.ts";
import { PAGE, pageResponse } from "../owner-approvals/src/page.ts";
import { canonicalJson as agentRefereeCanonical } from "../src/logic.ts";

// A stand-in Durable Object state: storage, and blockConcurrencyWhile as a simple queue.
const mem = () => {
  const d = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  const st = {
    puts: [] as string[][],
    storage: {
      async get(k: string) { return structuredClone(d.get(k)); },
      async put(k: string | Record<string, unknown>, v?: unknown) {
        const entries = typeof k === "string" ? { [k]: v } : k; // the object form is one atomic write
        (st as any).puts.push(Object.keys(entries));
        for (const [kk, vv] of Object.entries(entries)) d.set(kk, structuredClone(vv));
      },
    },
    blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T> {
      const run = chain.then(f);
      chain = run.catch(() => {});
      return run;
    },
  };
  return st;
};
const OWNER = "o".repeat(40);
async function env(extra: Record<string, unknown> = {}) {
  const store = new ApprovalStore(mem());
  return { store, e: { OWNER_TOKEN: OWNER, APPROVALS: { idFromName: (x: string) => x, get: () => ({ fetch: (u: string, i?: RequestInit) => store.fetch(new Request(u, i)) }) }, ...extra } as any };
}
const req = (path: string, body?: unknown, token?: string) =>
  new Request(`https://approvals.example${path}`, body === undefined ? { headers: token ? { authorization: `Bearer ${token}` } : {} } : { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const go = async (e: any, path: string, body?: unknown, token?: string) => {
  const r = await handle(req(path, body, token), e, pageResponse);
  return { status: r.status, headers: r.headers, body: r.headers.get("content-type")?.includes("json") ? ((await r.json()) as any) : await r.text() };
};
const POLICY = "2026-11-01.1";
const COMMIT = "b".repeat(40);
const TARGET = `agent-referee-server:production@${COMMIT}`;
const SEATS = ["1.0", "2.0", "3.0", "4.0", "5.0"];
const POL = { version: POLICY, members: SEATS };
const deploy = { member: " 3.0 ", action: "deploy", target: ` ${TARGET} `, expires_in_hours: 2 };

// The gate's own shape rules, copied from agent-referee-mcp 0.6.0 (5c06536), gate/src/approvals.mjs (shapeProblem),
// so a change on either side shows up here. A v1 approval is rejected; a v1 revocation still counts.
const GATE_NONCE = /^[0-9a-f]{24,64}$/;
const GATE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const GATE_MEMBER = /^[A-Za-z0-9._-]{1,40}$/;
function gateShapeProblem(p: any): string | null {
  if (!p || typeof p !== "object") return "no payload";
  if (p.format === "agent-referee-owner-approval-v1" && p.type !== "revocation") return "format v1 names no seat";
  if (p.format !== "agent-referee-owner-approval-v2" && p.format !== "agent-referee-owner-approval-v1") return "format";
  if (!GATE_NONCE.test(String(p.nonce ?? ""))) return "nonce";
  const validTime = (v: any) => GATE_ISO.test(String(v ?? "")) && Number.isFinite(Date.parse(v));
  if (!validTime(p.issued_at)) return "issued_at";
  if (p.type === "revocation") return null;
  if (p.type !== "approval") return "type";
  if (!GATE_MEMBER.test(String(p.member ?? ""))) return "member";
  if (typeof p.action !== "string" || !p.action) return "action";
  if (typeof p.target !== "string" || !p.target) return "target";
  if (p.target_sha256 !== null && !/^[0-9a-f]{64}$/.test(String(p.target_sha256))) return "target_sha256";
  if (typeof p.policy_version !== "string") return "policy_version";
  if (!validTime(p.expires_at)) return "expires_at";
  if (Date.parse(p.expires_at) <= Date.parse(p.issued_at)) return "expires_at after issued_at";
  const uses = p.max_uses === undefined ? 1 : p.max_uses;
  if (uses !== 1) return "max_uses";
  return null;
}

test("the signed bytes are Agent Referee's canonical JSON, so one verifier works for both", () => {
  for (const v of [{ b: 1, a: [3, { z: null, y: "é" }], c: undefined }, [1, "x", { k: true }], "s", 5, null])
    assert.equal(canonicalJson(v), agentRefereeCanonical(v));
});

test("approval requests: a seat, the policy's owner-only actions, one exact plain-text target, used once (count for several), at most 24 hours", () => {
  const ok = parseApproval(deploy);
  assert.deepEqual(ok, { ok: true, value: { action: "deploy", member: "3.0", target: TARGET, target_sha256: null, count: 1, hours: 2 } });
  const hashed = parseApproval({ member: "1.0", action: "publish", target: "npm:agent-referee-client@0.11.0", target_sha256: "C".repeat(64), request_id: "r-1234567", max_uses: 1, count: 3 });
  assert.deepEqual(hashed, { ok: true, value: { action: "publish", member: "1.0", target: "npm:agent-referee-client@0.11.0", target_sha256: "c".repeat(64), count: 3, hours: 2, request_id: "r-1234567" } });
  for (const a of ["tag", "rollback", "feature_on"]) assert.equal(parseApproval({ ...deploy, action: a }).ok, true, `the policy template's ${a}`);
  for (const bad of [
    { ...deploy, action: "merge" },
    { ...deploy, action: "__proto__" },
    { ...deploy, target: "" },
    { ...deploy, target: "x".repeat(201) },
    { ...deploy, target: "two\nlines" },
    { ...deploy, target: "pay​ment" }, // a zero-width space
    { ...deploy, target: "abc‮def" }, // right to left
    { ...deploy, target: "café" },
    { ...deploy, target_sha256: COMMIT },
    { ...deploy, target_sha256: 5 },
    { ...deploy, member: undefined },
    { ...deploy, member: "" },
    { ...deploy, member: "3 0" },
    { ...deploy, member: "x".repeat(41) },
    { ...deploy, max_uses: 2 },
    { ...deploy, max_uses: 3 },
    { ...deploy, max_uses: null },
    { ...deploy, count: 21 },
    { ...deploy, count: 0 },
    { ...deploy, count: 1.5 },
    { ...deploy, expires_in_hours: 25 },
    { ...deploy, expires_in_hours: 0.1 },
    { ...deploy, expires_in_hours: "2" },
    { ...deploy, request_id: "short" },
    { ...deploy, request_id: "has spaces in it" },
  ])
    assert.equal(parseApproval(bad).ok, false, JSON.stringify(bad));
  for (const empty of [undefined, null, ""]) assert.equal((parseApproval({ ...deploy, target_sha256: empty }) as any).value.target_sha256, null);
  // Against a policy: only its seats, its actions, and its approval_max_hours.
  const pol = { members: SEATS, actions: [...BASELINE_ACTIONS, "merge"], max_hours: 12 };
  assert.equal(parseApproval({ ...deploy, member: "6.0" }, pol).ok, false, "a seat the policy doesn't list");
  assert.equal(parseApproval({ ...deploy, action: "merge" }, pol).ok, true, "an action the policy lists");
  assert.equal(parseApproval({ ...deploy, action: "tag" }, pol).ok, false, "an action it doesn't");
  assert.equal(parseApproval({ ...deploy, expires_in_hours: 13 }, pol).ok, false, "longer than the policy's hours");
  assert.equal(parseApproval({ ...deploy, expires_in_hours: 12 }, pol).ok, true);
});

test("the policy: its version, every seat, owner-only actions that keep the seven, at most 24 hours", () => {
  assert.deepEqual(parsePolicy({ version: ` ${POLICY} `, members: [" 1.0", "2.0"] }), { ok: true, value: { version: POLICY, members: ["1.0", "2.0"], actions: DEFAULT_ACTIONS, max_hours: 24 } });
  assert.deepEqual((parsePolicy({ ...POL, actions: [...BASELINE_ACTIONS, "tag"], approval_max_hours: 12 }) as any).value, { version: POLICY, members: SEATS, actions: [...BASELINE_ACTIONS, "tag"], max_hours: 12 });
  for (const bad of [
    { members: SEATS },
    { version: "two words", members: SEATS },
    { version: POLICY },
    { version: POLICY, members: [] },
    { version: POLICY, members: ["1.0", "1.0"] },
    { version: POLICY, members: ["a b"] },
    { ...POL, actions: ["deploy"] },
    { ...POL, actions: [...BASELINE_ACTIONS, "Bad-Name"] },
    { ...POL, actions: [...BASELINE_ACTIONS, "deploy"] },
    { ...POL, approval_max_hours: 25 },
    { ...POL, approval_max_hours: 1.5 },
  ])
    assert.equal(parsePolicy(bad).ok, false, JSON.stringify(bad));
  assert.match((parsePolicy({ ...POL, actions: ["deploy", "publish"] }) as any).error, /payment, delete, secret, install, rule_change/);
});

test("only the owner's token signs; wrong tokens never lock him out; nothing is signed before the policy version is set", async () => {
  const { e } = await env();
  assert.equal((await go(e, "/approve", deploy)).status, 401);
  // Anyone can send wrong tokens all day: the owner still gets through, and so does his revoke (fresh read of c3b0b64, #1).
  for (let i = 0; i < 25; i++) assert.equal((await go(e, "/approve", deploy, "w".repeat(40))).status, 401);
  assert.equal((await go(e, "/approve", deploy, OWNER)).status, 409, "no policy yet");
  for (const version of ["", "two words", "x".repeat(65), 5]) assert.equal((await go(e, "/policy", { ...POL, version }, OWNER)).status, 400, String(version));
  assert.equal((await go(e, "/policy", { version: POLICY }, OWNER)).status, 400, "the seats are needed");
  assert.equal((await go(e, "/policy", { ...POL, version: ` ${POLICY} ` }, OWNER)).status, 200);
  assert.equal((await go(e, "/approve", deploy, OWNER)).status, 200);
  const none = await env({ OWNER_TOKEN: undefined });
  assert.match((await go(none.e, "/approve", deploy, OWNER)).body.error, /No owner token/);
  const short = await env({ OWNER_TOKEN: "short" });
  assert.equal((await go(short.e, "/approve", deploy, "short")).status, 401, "a token under 32 characters never works");
});

test("the key is made inside the store, once, and never leaves it; every record carries it and verifies with it", async () => {
  const { e, store } = await env();
  // Two first calls at once still make one key.
  const [k1, k2] = await Promise.all([go(e, "/pubkey"), go(e, "/pubkey")]);
  assert.equal(k1.body.public_key, k2.body.public_key);
  assert.equal(k1.body.key_id, await keyIdOf(k1.body.public_key));
  assert.equal(k1.headers.get("access-control-allow-origin"), "*");
  await go(e, "/policy", POL, OWNER);
  const rec = (await go(e, "/approve", deploy, OWNER)).body.approval;
  assert.equal(rec.public_key, k1.body.public_key, "the envelope's key is the served key (fresh read of c3b0b64, #4)");
  assert.equal(await verifyRecord(rec, k1.body.public_key), true);
  assert.equal((await go(e, "/pubkey")).body.public_key, k1.body.public_key, "the same key later");
  // The store signs; nothing it answers carries the private key (part A review 1).
  const ask = async (action: string, body?: unknown) => (await store.fetch(new Request(`https://store/${action}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }))).json() as Promise<any>;
  const made = await ask("approve", { ...deploy, request_id: "store-0001-abcd" });
  assert.equal(await verifyRecord(made.approval, k1.body.public_key), true);
  for (const out of [made, await ask("pubkey"), await ask("key"), await ask("list")]) assert.ok(!/"d":/.test(JSON.stringify(out)), "no private key in any answer");
  assert.equal((await ask("key")).error, "Unknown action.");
  // It signs nothing it's handed: there's no "sign" or "add", and it builds every approval itself, within the limits
  // (fresh read of 1091ea5, #3: a handed-in payload got a year-long, 20-use approval signed).
  for (const a of ["sign", "add", "find-request"]) assert.equal((await ask(a, { payload: { a: 1 } })).error, "Unknown action.");
  const store400 = async (body: unknown) => (await store.fetch(new Request("https://store/approve", { method: "POST", body: JSON.stringify(body) }))).status;
  assert.equal(await store400({ ...deploy, expires_in_hours: 8760 }), 400);
  assert.equal(await store400({ ...deploy, max_uses: 21 }), 400);
  assert.equal(await store400({ ...deploy, action: "anything" }), 400);
});

test("an approval is exactly the gate's v2 record: the seat, the exact action and target, used once, and it expires; count signs several", async () => {
  const { e } = await env();
  await go(e, "/policy", POL, OWNER);
  assert.equal((await go(e, "/approve", { ...deploy, max_uses: 3 }, OWNER)).status, 400, "an approval is used once");
  const r = await go(e, "/approve", { ...deploy, count: 3 }, OWNER);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.approvals.length, 3);
  assert.equal(new Set(r.body.approvals.map((x: any) => x.payload.nonce)).size, 3, "each with its own nonce");
  for (const x of r.body.approvals) {
    assert.equal(gateShapeProblem(x.payload), null);
    assert.deepEqual([x.payload.issued_at, x.payload.expires_at, x.payload.member], [r.body.approval.payload.issued_at, r.body.approval.payload.expires_at, "3.0"]);
  }
  const rec = r.body.approval;
  const p = rec.payload;
  assert.deepEqual(Object.keys(p).sort(), ["action", "expires_at", "format", "issued_at", "max_uses", "member", "nonce", "policy_version", "target", "target_sha256", "type"]);
  assert.deepEqual([p.format, p.type, p.member, p.action, p.target, p.target_sha256, p.max_uses, p.policy_version], [APPROVAL_FORMAT, "approval", "3.0", "deploy", TARGET, null, 1, POLICY]);
  assert.equal(APPROVAL_FORMAT, "agent-referee-owner-approval-v2");
  assert.equal(gateShapeProblem({ ...p, format: "agent-referee-owner-approval-v1" }), "format v1 names no seat", "the copied rule refuses v1, as the gate does");
  assert.equal(Date.parse(p.expires_at) - Date.parse(p.issued_at), 2 * 3_600_000);
  assert.match(p.nonce, /^[0-9a-f]{32}$/);
  assert.equal(rec.algorithm, "Ed25519");
  assert.match(canonicalJson(p), /"target_sha256":null/, "null is signed as null, not dropped: the gate needs the key");
  const pub = (await go(e, "/pubkey")).body.public_key;
  assert.equal(await verifyRecord({ ...rec, payload: { ...p, member: "4.0" } }, pub), false, "another seat isn't this signature");
  const other = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const otherPub = Buffer.from((await crypto.subtle.exportKey("raw", other.publicKey)) as ArrayBuffer).toString("base64");
  assert.equal(await verifyRecord(rec, otherPub), false, "another key");
});

test("a double tap gives the first approval back, not a second one (fresh read of c3b0b64, #3)", async () => {
  const { e } = await env();
  await go(e, "/policy", POL, OWNER);
  const body = { ...deploy, request_id: "tap-0001-abcd" };
  const [a, b] = await Promise.all([go(e, "/approve", body, OWNER), go(e, "/approve", body, OWNER)]);
  assert.equal(a.body.approval.payload.nonce, b.body.approval.payload.nonce);
  const again = await go(e, "/approve", body, OWNER);
  assert.deepEqual([again.body.repeat, again.body.approval.payload.nonce], [true, a.body.approval.payload.nonce]);
  assert.equal((await go(e, "/approvals")).body.approvals.length, 1);
  assert.equal((await go(e, "/approve", { ...body, request_id: "tap-0002-abcd" }, OWNER)).body.approval.payload.nonce === a.body.approval.payload.nonce, false, "a new request id is a new approval");
  // The same id with different fields is refused, not answered with the old approval (part A review 1).
  assert.equal((await go(e, "/approve", { ...body, target: "agent-referee-server:staging" }, OWNER)).status, 409);
  assert.equal((await go(e, "/approve", { ...body, member: "4.0" }, OWNER)).status, 409, "the same id for another seat");
  assert.equal((await go(e, "/approve", { ...body, count: 2 }, OWNER)).status, 409, "the same id with another count");
  // ...and so is a different length, a newer policy version, a revoked or an expired first approval (fresh read of
  // 1091ea5, #1): a same-id call never hands back an approval other than the one asked for, or one that no longer counts.
  const shorter = await go(e, "/approve", { ...body, expires_in_hours: 0.25 }, OWNER);
  assert.deepEqual([shorter.status, shorter.body.approval], [409, undefined]);
  await go(e, "/policy", { ...POL, version: "2026-11-01.2" }, OWNER);
  assert.equal((await go(e, "/approve", body, OWNER)).status, 409, "another policy version");
  await go(e, "/policy", POL, OWNER);
  assert.equal((await go(e, "/approve", body, OWNER)).body.repeat, true, "back under the same version, it's the same approval");
  await go(e, "/revoke", { nonce: a.body.approval.payload.nonce }, OWNER);
  const afterRevoke = await go(e, "/approve", body, OWNER);
  assert.deepEqual([afterRevoke.status, /revoked or has expired/.test(afterRevoke.body.error)], [409, true]);
});

test("a double tap on count 2 gives the same two approvals back", async () => {
  const { e } = await env();
  await go(e, "/policy", POL, OWNER);
  const body = { ...deploy, count: 2, request_id: "tap-0004-abcd" };
  const [a, b] = await Promise.all([go(e, "/approve", body, OWNER), go(e, "/approve", body, OWNER)]);
  assert.deepEqual(a.body.approvals.map((x: any) => x.payload.nonce), b.body.approvals.map((x: any) => x.payload.nonce));
  assert.equal((await go(e, "/approvals")).body.approvals.length, 2);
});

test("an expired first approval isn't handed back for its request id", async () => {
  const { e, store } = await env();
  await go(e, "/policy", POL, OWNER);
  const body = { ...deploy, expires_in_hours: 0.25, request_id: "tap-0003-abcd" };
  assert.equal((await go(e, "/approve", body, OWNER)).status, 200);
  store.now = () => Date.now() + 20 * 60_000; // 20 minutes later: it expired after 15
  assert.equal((await go(e, "/approve", body, OWNER)).status, 409);
});

test("revoke-all signs and stores every revocation in one turn and one write; a store failure answers, never throws", async () => {
  const state = (() => {
    const d = new Map<string, unknown>();
    let chain: Promise<unknown> = Promise.resolve();
    const s = {
      puts: 0,
      failPut: false,
      storage: {
        async get(k: string) { return structuredClone(d.get(k)); },
        async put(k: string | Record<string, unknown>, v?: unknown) {
          const entries = typeof k === "string" ? { [k]: v } : k;
          if (s.failPut && "records" in entries) throw new Error("storage unavailable");
          if ("records" in entries) s.puts++;
          for (const [kk, vv] of Object.entries(entries)) d.set(kk, structuredClone(vv));
        },
      },
      blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T> {
        const run = chain.then(f);
        chain = run.catch(() => {});
        return run;
      },
    };
    return s;
  })();
  const store = new ApprovalStore(state);
  const e = { OWNER_TOKEN: OWNER, APPROVALS: { idFromName: (x: string) => x, get: () => ({ fetch: (u: string, i?: RequestInit) => store.fetch(new Request(u, i)) }) } } as any;
  await go(e, "/policy", POL, OWNER);
  for (const t of ["npm:a@1.0.0", "npm:b@1.0.0", "npm:c@1.0.0"]) await go(e, "/approve", { ...deploy, action: "publish", target: t }, OWNER);
  // An approval sent during revoke-all lands wholly before it (and is revoked) or wholly after it (and stays live).
  const before = state.puts;
  const [all, late] = await Promise.all([go(e, "/revoke", { all: true }, OWNER), go(e, "/approve", { ...deploy, target: "npm:d@1.0.0" }, OWNER)]);
  assert.equal(late.status, 200);
  assert.equal(state.puts - before, 2, "one write for all the revocations, one for the late approval");
  const live = (await go(e, "/status", {}, OWNER)).body.live.map((r: any) => r.payload.target);
  assert.ok((all.body.revoked === 3 && live.join() === "npm:d@1.0.0") || (all.body.revoked === 4 && live.length === 0), JSON.stringify([all.body.revoked, live]));
  await go(e, "/approve", { ...deploy, target: "npm:e@1.0.0" }, OWNER);
  const liveNow = (await go(e, "/status", {}, OWNER)).body.live.length;
  state.failPut = true;
  const failed = await go(e, "/revoke", { all: true }, OWNER);
  assert.deepEqual([failed.status, /Nothing was revoked/.test(failed.body.error)], [503, true]);
  const failedApprove = await go(e, "/approve", deploy, OWNER);
  assert.deepEqual([failedApprove.status, /Nothing was approved/.test(failedApprove.body.error)], [503, true]);
  state.failPut = false;
  assert.equal((await go(e, "/status", {}, OWNER)).body.live.length, liveNow, "the failed calls stored nothing");
  assert.equal((await go(e, "/revoke", { all: true }, OWNER)).body.revoked, liveNow, "the store still works afterwards");
});

test("revocations name the approval's nonce; revoke-all; the list is open to anyone, as the gate reads it", async () => {
  const { e } = await env();
  await go(e, "/policy", POL, OWNER);
  const a = (await go(e, "/approve", deploy, OWNER)).body.approval;
  const b = (await go(e, "/approve", { ...deploy, action: "publish", target: "npm:x@1.0.0" }, OWNER)).body.approval;
  assert.equal((await go(e, "/revoke", { nonce: "f".repeat(32) }, OWNER)).status, 404, "a mistyped nonce revokes nothing, and says so");
  assert.equal((await go(e, "/revoke", { nonce: "xyz" }, OWNER)).status, 400);
  assert.equal((await go(e, "/revoke", { nonce: a.payload.nonce })).status, 401, "revoking needs the owner's token too");
  const rv = await go(e, "/revoke", { nonce: a.payload.nonce.toUpperCase() }, OWNER);
  assert.equal(rv.status, 200, JSON.stringify(rv.body));
  const rp = rv.body.revocation.payload;
  assert.deepEqual(rp, { format: APPROVAL_FORMAT, type: "revocation", nonce: a.payload.nonce, issued_at: rp.issued_at });
  assert.equal(gateShapeProblem(rp), null);
  const status = await go(e, "/status", {}, OWNER);
  assert.deepEqual(status.body.live.map((r: any) => r.payload.nonce), [b.payload.nonce], "the revoked one isn't live");
  // Revoking it again gives the same revocation back and adds nothing (part A review 1).
  const again = await go(e, "/revoke", { nonce: a.payload.nonce }, OWNER);
  assert.deepEqual(again.body.revocation, rv.body.revocation);
  const all = await go(e, "/revoke", { all: true }, OWNER);
  assert.equal(all.body.revoked, 1);
  assert.deepEqual((await go(e, "/status", {}, OWNER)).body.live, []);
  const list = await go(e, "/approvals");
  assert.equal(list.status, 200);
  assert.deepEqual([list.body.approvals.map((r: any) => r.payload.type), Object.keys(list.body)], [["approval", "approval", "revocation", "revocation"], ["approvals"]], "exactly what the gate reads (review 2)");
  assert.equal((await go(e, "/status", {})).status, 401, "the owner's status needs his token");
  assert.deepEqual((await go(e, "/status", {}, OWNER)).body.policy, { version: POLICY, members: SEATS, actions: DEFAULT_ACTIONS, max_hours: 24 });
});

test("freeze: the list answers 423 with frozen true so every gate refuses, nothing new is signed, and revoking still works (T-051)", async () => {
  const { e, store } = await env();
  await go(e, "/policy", POL, OWNER);
  const a = (await go(e, "/approve", deploy, OWNER)).body.approval;
  assert.equal((await go(e, "/freeze", { on: "yes" }, OWNER)).status, 400);
  assert.equal((await go(e, "/freeze", { on: true })).status, 401);
  assert.deepEqual((await go(e, "/freeze", { on: true }, OWNER)).body, { frozen: true });
  const list = await go(e, "/approvals");
  assert.deepEqual([list.status, list.body.code, list.body.frozen], [423, "frozen", true]);
  assert.equal((await go(e, "/approve", deploy, OWNER)).status, 409);
  assert.equal((await go(e, "/revoke", { nonce: a.payload.nonce }, OWNER)).status, 200);
  assert.equal((await go(e, "/status", {}, OWNER)).body.frozen, true);
  // The freeze is checked inside the store, in the same turn that would sign (part A review 1; fresh read of 1091ea5).
  const late = await store.fetch(new Request("https://store/approve", { method: "POST", body: JSON.stringify(deploy) }));
  assert.deepEqual([late.status, ((await late.json()) as any).error], [409, "Approvals are frozen. Unfreeze them first. Nothing was approved."]);
  await go(e, "/freeze", { on: false }, OWNER);
  assert.equal((await go(e, "/approvals")).status, 200);
  assert.equal((await go(e, "/approvals")).body.approvals.length, 2, "the late approval wasn't stored");
});

test("the store keeps approvals 7 days past expiry and revocations 8 days past issue, so a revocation outlives its approval", async () => {
  const { e, store } = await env();
  await go(e, "/policy", POL, OWNER);
  const a = (await go(e, "/approve", { ...deploy, expires_in_hours: 2 }, OWNER)).body.approval;
  await go(e, "/revoke", { nonce: a.payload.nonce }, OWNER);
  const types = async () => (await go(e, "/approvals")).body.approvals.map((r: any) => r.payload.type);
  const h = 3_600_000;
  store.now = () => Date.now() + 7 * 24 * h + 1 * h; // 7 days and 1 hour later: both kept (it expired after 2 hours)
  assert.deepEqual(await types(), ["approval", "revocation"]);
  store.now = () => Date.now() + 7 * 24 * h + 3 * h; // the approval is gone (7 days past its expiry); its revocation isn't
  assert.deepEqual(await types(), ["revocation"]);
  store.now = () => Date.now() + 8 * 24 * h + 60_000;
  assert.deepEqual(await types(), []);
});

test("review 2: the store never drops a record to make room; it refuses new approvals when full (a revocation is never lost)", async () => {
  const { e, store } = await env();
  await go(e, "/policy", POL, OWNER);
  // Fill the store close to the cap through its own door, 20 at a time, then revoke one of the first.
  const first = (await go(e, "/approve", { ...deploy, count: 20 }, OWNER)).body.approvals[0].payload.nonce;
  for (let i = 1; i < 49; i++) assert.equal((await go(e, "/approve", { ...deploy, count: 20, target: `npm:fill@${i}` }, OWNER)).status, 200, `batch ${i}`);
  assert.equal((await go(e, "/revoke", { nonce: first }, OWNER)).status, 200);
  const before = (await go(e, "/approvals")).body.approvals;
  assert.equal(before.length, 981);
  // 20 more would pass 1000: refused, nothing dropped, the revocation still there.
  const full = await go(e, "/approve", { ...deploy, count: 20, target: "npm:one-too-many" }, OWNER);
  assert.deepEqual([full.status, /nothing is dropped.*a revocation takes room too.*7 days past their expiry/i.test(full.body.error)], [409, true]);
  const after = (await go(e, "/approvals")).body.approvals;
  assert.equal(after.length, 981);
  assert.ok(after.some((r: any) => r.payload.type === "revocation" && r.payload.nonce === first), "the revocation is still on file");
  assert.equal((await go(e, "/approve", { ...deploy, count: 19, target: "npm:fits" }, OWNER)).status, 200, "what fits is signed");
  assert.equal((await go(e, "/revoke", { all: true }, OWNER)).status, 200, "revoking never needs room");
  const full2 = (await go(e, "/approvals")).body.approvals;
  assert.ok(full2.length > 1000, "revocations are stored past the cap");
  // The re-check (Opus): the whole list is one stored value; at the cap with every approval revoked it stays far
  // under a SQLite-backed Durable Object's 2 MiB for one value.
  assert.ok(full2.length <= 2000, `at most twice the cap: ${full2.length}`);
  const bytes = new TextEncoder().encode(JSON.stringify(full2)).length;
  assert.ok(bytes < 1.5 * 1024 * 1024, `the stored list at its largest: ${bytes} bytes`);
  const s = (await go(e, "/status", {}, OWNER)).body;
  assert.deepEqual([s.max_records, typeof s.records], [1000, "number"]);
  // Old records leave by age, never by count: 8 days on, the store is empty again.
  store.now = () => Date.now() + 9 * 86_400_000;
  assert.equal((await go(e, "/approvals")).body.approvals.length, 0);
});

test("the re-check: an approval's records and its request id are stored in one atomic write", async () => {
  const { e, store } = await env();
  await go(e, "/policy", POL, OWNER);
  const puts = (store.state as any).puts as string[][];
  puts.length = 0;
  assert.equal((await go(e, "/approve", { ...deploy, count: 2, request_id: "atom-0001-abcd" }, OWNER)).status, 200);
  const writes = puts.filter((keys) => keys.includes("records") || keys.includes("rids"));
  assert.deepEqual(writes, [["records", "rids"]], "one write with both keys, not two");
});

test("review 2: a request id seen today whose approvals are gone never makes new ones", async () => {
  const { e, store } = await env();
  await go(e, "/policy", POL, OWNER);
  const body = { ...deploy, expires_in_hours: 0.25, request_id: "tap-0005-abcd" };
  assert.equal((await go(e, "/approve", body, OWNER)).status, 200);
  // The approvals age out of the store (7 days past a 15-minute expiry) while the request id is still remembered: the
  // store's clock is moved for the records only, so the id stays within its day.
  const realNow = Date.now();
  store.now = () => realNow + 7 * 86_400_000 + 3_600_000;
  const rids = await store.state.storage.get("rids");
  rids["tap-0005-abcd"].at = store.now() - 60_000; // seen a minute ago, by the store's clock
  await store.state.storage.put("rids", rids);
  const again = await go(e, "/approve", body, OWNER);
  assert.deepEqual([again.status, /no longer on file/.test(again.body.error)], [409, true]);
  assert.equal((await go(e, "/approvals")).body.approvals.length, 0, "nothing new was signed");
});

test("review 2: every store action answers in words when storage fails; the key being unreadable is a 503, not a crash", async () => {
  const state = (() => {
    const d = new Map<string, unknown>();
    let chain: Promise<unknown> = Promise.resolve();
    const s = {
      failGet: false,
      storage: {
        async get(k: string) { if (s.failGet) throw new Error("storage unavailable"); return structuredClone(d.get(k)); },
        async put(k: string | Record<string, unknown>, v?: unknown) {
          if (s.failGet) throw new Error("storage unavailable");
          for (const [kk, vv] of Object.entries(typeof k === "string" ? { [k]: v } : k)) d.set(kk, structuredClone(vv));
        },
      },
      blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T> {
        const run = chain.then(f);
        chain = run.catch(() => {});
        return run;
      },
    };
    return s;
  })();
  const store = new ApprovalStore(state);
  const e = { OWNER_TOKEN: OWNER, APPROVALS: { idFromName: (x: string) => x, get: () => ({ fetch: (u: string, i?: RequestInit) => store.fetch(new Request(u, i)) }) } } as any;
  await go(e, "/policy", POL, OWNER);
  state.failGet = true;
  for (const [path, body] of [["/approve", deploy], ["/revoke", { all: true }], ["/status", {}], ["/freeze", { on: true }], ["/policy", POL]] as const) {
    const r = await go(e, path, body, OWNER);
    assert.equal(r.status, 503, `${path}: ${JSON.stringify(r.body)}`);
    assert.match(String(r.body.error), /storage unavailable/);
  }
  assert.equal((await go(e, "/pubkey")).status, 503);
  const pub = await go(e, "/approvals");
  assert.deepEqual([pub.status, pub.body.code], [503, "unavailable"], "gates fail closed when the record can't be read");
  state.failGet = false;
  assert.equal((await go(e, "/approve", deploy, OWNER)).status, 200, "it works again afterwards");
});

test("the page needs no token, loads nothing from elsewhere, never stores the token, and never renders HTML from answers", async () => {
  const { e } = await env();
  const r = await go(e, "/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy")!, /default-src 'none'.*connect-src 'self'/);
  assert.ok(!/https?:\/\//.test(r.body), "no outside URLs");
  assert.ok(!/localStorage|sessionStorage|document\.cookie|innerHTML|insertAdjacentHTML|document\.write/.test(PAGE));
  assert.match(PAGE, /b\.disabled=on/, "buttons are off while a request is out");
  assert.match(PAGE, /request_id:rid/, "a repeated Sign sends the same request id");
  assert.ok(!/<option>deploy<\/option>/.test(PAGE), "the actions come from the policy, not a built-in list (review 2)");
  assert.match(PAGE, /else rid=crypto\.randomUUID\(\)/, "a policy load that changes the chosen seat or action makes a new request id (review 2)");
  for (const id of ["g", "v", "p", "pm", "pa"]) assert.match(PAGE, new RegExp(`<input id="${id}" autocapitalize="none" autocorrect="off"`), `${id}: a phone's keyboard would change it, and the gate compares letter by letter`);
  assert.equal((await go(e, "/nope")).status, 404);
});

// ---------- the page's own script, run on the service's real answers ----------

/** A stand-in for the browser: only what the page's script touches. A select takes its first option, as a browser's does. */
class El {
  value = "";
  textContent = "";
  className = "";
  max = "";
  disabled = false;
  onclick: null | (() => unknown) = null;
  kids: El[] = [];
  tag: string;
  typed: () => void = () => {};
  constructor(tag: string) {
    this.tag = tag;
  }
  append(...x: El[]) {
    this.kids.push(...x);
    if (this.tag === "select" && !this.value && this.kids[0]) this.value = this.kids[0].value;
  }
  replaceChildren() {
    this.kids = [];
    if (this.tag === "select") this.value = "";
  }
  addEventListener(_: string, f: () => void) {
    this.typed = f;
  }
  get text(): string {
    return [this.textContent, ...this.kids.map((k) => k.text)].filter(Boolean).join(" ");
  }
}
/** Opens the page on a service. `lose` drops the answer of the next request after the service has done it; `other` has somebody else answer it, with that status. */
function openPage(e: any) {
  const made: El[] = [], calls: { path: string; body: any; bar: string[] }[] = [], net = { lose: false, other: 0 }, timers: { f: () => void; ms: number }[] = [];
  const byId = new Map([...PAGE.matchAll(/<(\w+)[^>]*?\sid="(\w+)"([^>]*)>/g)].map(([, tag, id, rest]) => {
    const el = new El(tag);
    if (tag === "input") el.value = /value="([^"]*)"/.exec(rest)?.[1] ?? "";
    made.push(el);
    return [id, el] as const;
  }));
  const document = {
    getElementById: (id: string) => byId.get(id) ?? assert.fail(`the page has no "${id}"`),
    createElement: (tag: string) => (made.push(new El(tag)), made.at(-1)!),
    querySelectorAll: (what: string) => made.filter((x) => x.tag === what),
  };
  const fetch = async (path: string, init: RequestInit) => {
    calls.push({ path, body: JSON.parse(String(init.body)), bar: [byId.get("say")!.textContent, byId.get("say")!.className] });
    assert.ok(document.querySelectorAll("button").every((b) => b.disabled), "every button is off while a request is out");
    const r = await handle(new Request(`https://approvals.example${path}`, init), e, pageResponse);
    if (net.lose) throw ((net.lose = false), new TypeError("Failed to fetch"));
    if (net.other) return ((status) => ((net.other = 0), new Response("<!doctype html><title>Limited</title>", { status })))(net.other);
    return r;
  };
  new Function("document", "fetch", "setTimeout", PAGE.split("<script>")[1].split("</script>")[0])(document, fetch, (f: () => void, ms: number) => timers.push({ f, ms }));
  const $ = document.getElementById;
  return {
    calls,
    net,
    type: (id: string, v: string) => (($(id).value = v), $(id).typed()),
    press: async (x: string | El) => {
      const b = typeof x === "string" ? $(x) : x;
      assert.equal(b.disabled, false, "a button that is off can't be pressed");
      await b.onclick!();
    },
    off: (id: string) => $(id).disabled,
    value: (id: string) => $(id).value,
    /** The page's own timers run out; says how long they were. */
    wait: () => timers.splice(0).map((t) => (t.f(), t.ms)),
    bar: () => [$("say").textContent, $("say").className],
    list: () => $("list").text,
    rows: () => $("list").kids.filter((k) => k.className === "row"),
    whole: () => $("out").textContent,
    options: (id: string) => $(id).kids.map((k) => k.value),
  };
}
const DONE = "ok", REFUSED = "no"; // the bar in green, and in red

test("the page says what each tap did: a refusal keeps its reason, though the list is read again right after it", async () => {
  const { store, e } = await env();
  const p = openPage(e);
  await p.press("ls");
  assert.deepEqual([p.bar(), p.calls.length], [["Type your owner token first, at the top.", REFUSED], 0]);
  p.type("t", "x".repeat(40));
  await p.press("fz");
  assert.deepEqual([p.bar(), p.list()], [["Refused: That isn't the owner's token.", REFUSED], ""]);
  assert.deepEqual(p.calls.map((c) => c.path), ["/freeze"], "a wrong token isn't tried a second time for the list");
  assert.deepEqual(p.calls[0].bar, ["...", ""], "while it waits the bar has no colour");
  p.type("t", OWNER);
  await p.press("ls");
  assert.deepEqual(p.bar(), ["Policy: not set yet (fill in the Policy box). Live approvals: 0.", DONE]);
  p.type("p", "my gate 1");
  p.type("pm", "builder, reviewer");
  await p.press("pv");
  assert.match(p.bar()[0], /^Refused: version must be the gate policy's "version": 1 to 64 letters/);
  assert.equal(p.bar()[1], REFUSED);
  assert.match(p.list(), /^Policy: not set yet/, "and the list was read again");
  p.type("p", "my-gate-1");
  p.type("pm", "builder reviewer");
  await p.press("pv");
  assert.match(p.bar()[0], /^Refused: members must list every seat.*for example: planner, builder, checker/);
  p.type("pm", "builder, reviewer");
  await p.press("pv");
  assert.deepEqual(p.bar(), ["The policy is set: my-gate-1, for builder, reviewer.", DONE]);
  assert.deepEqual([p.options("m"), p.options("a")], [["builder", "reviewer"], DEFAULT_ACTIONS]);
  // The store can't write: the freeze didn't happen, and the page says so instead of only showing an unfrozen list.
  const put = store.state.storage.put;
  store.state.storage.put = async () => { throw new Error("the disk is full"); };
  await p.press("fz");
  assert.deepEqual(p.bar(), ["Not done: Couldn't store the freeze: the disk is full.", REFUSED]);
  store.state.storage.put = put;
  await p.press("fz");
  assert.deepEqual(p.bar(), ["Frozen: every gate refuses every owner-only step until you unfreeze.", DONE]);
  assert.match(p.list(), /^FROZEN\. Policy: my-gate-1, seats builder, reviewer, at most 24 hours\. Live approvals: 0\./);
  p.type("g", "test-step-1");
  await p.press("go");
  assert.deepEqual(p.bar(), ["Refused: Approvals are frozen. Unfreeze them first. Nothing was approved.", REFUSED]);
  await p.press("uf");
  assert.deepEqual(p.bar(), ["Unfrozen: live approvals count again.", DONE]);
});

test("the page: a signed approval stands in the list without another tap; neither a double tap nor a lost answer makes a second one", async () => {
  const { store, e } = await env();
  await go(e, "/policy", { version: "my-gate-1", members: ["builder", "reviewer"] }, OWNER);
  const p = openPage(e);
  p.type("t", OWNER);
  await p.press("ls");
  p.type("m", "reviewer");
  p.type("a", "publish");
  p.type("g", "test-step-1");
  await p.press("go");
  const until = new Date((await go(e, "/status", {}, OWNER)).body.live[0].payload.expires_at).toLocaleString();
  assert.deepEqual(p.bar(), [`Signed: reviewer may do this once until ${until}: publish test-step-1.`, DONE]);
  assert.match(p.list(), /Live approvals: 1\. reviewer \| publish \| test-step-1 \| until /);
  assert.ok(p.list().includes(`until ${until} | nonce `), "in the owner's own time");
  assert.equal(JSON.parse(p.whole().slice(4)).approval.payload.target, "test-step-1", "the whole answer is kept, not the list's");
  // The second tap of a double tap comes after the answer: "Sign" rests, and nothing else does.
  assert.deepEqual([p.off("go"), p.off("ra")], [true, false]);
  assert.deepEqual([p.wait(), p.off("go")], [[3000], false]);
  // The service signs, and its answer is lost: the same tap again gets the first one back.
  p.type("g", "test-step-2");
  p.type("c", "3");
  p.net.lose = true;
  await p.press("go");
  assert.deepEqual(p.bar(), ["No answer. Look at your connection, then tap the same button again: nothing is done twice.", REFUSED]);
  assert.match(p.whole(), /TypeError: Failed to fetch/);
  assert.equal(p.rows().length, 4, "the list shows what the service did all the same");
  await p.press("go");
  assert.match(p.bar()[0], /^Signed before, nothing new: reviewer may do this 3 times until .*: publish test-step-2\.$/);
  assert.equal(p.rows().length, 4);
  // After an answer that came, and a rest, the same tap is a new approval, on purpose.
  p.wait();
  await p.press("go");
  assert.match(p.bar()[0], /^Signed: /);
  assert.equal(p.rows().length, 7);
  const ids = p.calls.filter((c) => c.path === "/approve").map((c) => c.body.request_id);
  assert.deepEqual([ids[1] === ids[2], new Set(ids).size], [true, 3]);
  await p.press(p.rows()[0].kids[1]);
  assert.deepEqual([p.bar(), p.rows().length], [["Revoked: reviewer, publish test-step-1.", DONE], 6]);
  // The next one's button now stands where the finger is: a second tap doesn't revoke it.
  assert.ok(p.rows().every((r) => r.kids[1].disabled) && !p.off("ra") && !p.off("fz"));
  p.wait();
  assert.ok(p.rows().every((r) => !r.kids[1].disabled));
  await p.press("ra");
  assert.deepEqual([p.bar(), p.rows().length], [["6 approvals revoked.", DONE], 0]);
  // The list can't be read after a tap: the page says so, and shows no old rows.
  p.type("g", "test-step-3");
  p.type("c", "1");
  const real = store.fetch.bind(store);
  store.fetch = async (r: Request) => (r.url.endsWith("/list") ? Response.json({ error: "out" }, { status: 503 }) : real(r));
  await p.press("go");
  assert.match(p.bar()[0], /^Signed: reviewer may do this once /);
  assert.equal(p.list(), "The list couldn't be read. Press Show them.");
});

test("the setup guide quotes the page word for word: its parts E and F, done as they stand there", async () => {
  const guide = readFileSync(new URL("../owner-approvals/SETUP.md", import.meta.url), "utf8");
  const quoted = (bar: string[]) => assert.ok(bar[1] !== "no" && guide.includes("`" + bar[0] + "`"), `the guide doesn't have: ${bar}`);
  const { e } = await env();
  const p = openPage(e);
  for (const [token, says] of [["", "No owner token is set on this service"], ["x".repeat(20), "shorter than 32 characters"], ["another-token-of-more-than-32-letters", "That isn't the owner's token"]] as const) {
    const wrong = openPage({ ...e, OWNER_TOKEN: token });
    wrong.type("t", OWNER);
    await wrong.press("ls");
    assert.ok(wrong.bar()[0].includes(says) && guide.includes(says), `${says}: ${wrong.bar()[0]}`);
  }
  p.type("t", OWNER);
  await p.press("ls");
  quoted(p.bar());
  p.type("p", "my-gate-1");
  p.type("pm", "agent");
  await p.press("pv");
  quoted(p.bar());
  p.type("m", "agent");
  p.type("a", "delete");
  p.type("g", "test-step-1");
  assert.ok(guide.includes("the action `delete`. As the target, type `test-step-1`"));
  await p.press("go");
  const [says, until] = p.bar()[0].split(/(?<= until) /);
  quoted([says, p.bar()[1]]);
  assert.ok(until.startsWith(new Date(Date.now() + 2 * 3_600_000).toLocaleDateString()), "two hours from now");
  await p.press(p.rows()[0].kids[1]);
  quoted(p.bar());
  assert.match(p.list(), /Live approvals: 0\.$/);
  await p.press("fz");
  quoted(p.bar());
  assert.match(p.list(), /^FROZEN\. /);
  await p.press("uf");
  quoted(p.bar());
  p.type("t", "test");
  await p.press("ls");
  assert.ok(p.bar()[1] === "no" && guide.includes("`" + p.bar()[0] + "`"), p.bar()[0]);
  for (const button of ["Show them", "Set it", "Sign this approval", "Revoke every live approval", "Freeze", "Unfreeze"]) assert.ok(guide.includes(`**${button}**`) && PAGE.includes(`>${button}`), button);
  for (const label of ['Its "version"', 'Its "members"']) assert.ok(guide.includes(label) && PAGE.includes(label), label);
  const team = "planner, builder, checker";
  assert.ok(guide.includes("For one agent alone: `agent`.") && guide.includes("`" + team + "`") && PAGE.includes(`placeholder="e.g. ${team}"`), "the same example names everywhere");
  assert.equal(guide.split("builder").length, 2, "the team's names stand there once, as an example");
  assert.ok(guide.includes(`"${/<h1>(.*?)<\/h1>/.exec(PAGE)![1]}"`), "the page's name");
});

test("the page's folder can be handed out alone: its license is in it, the guide names what lies there, and nothing points out of it", () => {
  const here = (p: string) => new URL(`../${p}`, import.meta.url);
  const text = (p: string) => readFileSync(here(p), "utf8");
  assert.equal(text("owner-approvals/LICENSE"), text("LICENSE"), "the license's own text, whole");
  // What a tool leaves behind (.wrangler, node_modules) isn't part of the folder.
  const there = readdirSync(here("owner-approvals")).filter((n) => !n.startsWith(".") && n !== "node_modules");
  const says = /\*\*You see:\*\* (`src`.*)/.exec(text("owner-approvals/SETUP.md"))![1];
  assert.deepEqual([...says.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(), there.sort());
  for (const f of ["README.md", "SETUP.md", "wrangler.jsonc", ...readdirSync(here("owner-approvals/src")).map((n) => `src/${n}`)])
    assert.ok(!text(`owner-approvals/${f}`).includes("../"), `${f} points out of the folder`);
});

test("the owner's token pasted into another box is never signed, stored or shown", async () => {
  const token = 'a"b\\c' + "k".repeat(40); // written with escapes in JSON
  const { e } = await env({ OWNER_TOKEN: token });
  const p = openPage(e);
  p.type("t", token);
  p.type("p", token);
  p.type("pm", "builder");
  await p.press("pv");
  assert.deepEqual(p.bar(), ["Refused: One of the boxes holds your owner token. Empty it. Nothing was signed or stored.", REFUSED]);
  p.type("p", "my-gate-1");
  await p.press("pv");
  for (const [box, text] of [["g", ` ${token}`], ["g", `deploy with ${token} please`], ["v", token]] as const) {
    p.type("g", "test-step-1");
    p.type(box, text);
    await p.press("go");
    assert.match(p.bar()[0], /^Refused: One of the boxes holds your owner token\./, `${box}: ${text}`);
    p.type(box, "");
  }
  p.type("g", "test-step-1");
  await p.press("go");
  assert.match(p.bar()[0], /^Signed: /);
  const all = JSON.stringify([(await go(e, "/approvals")).body, (await go(e, "/status", {}, token)).body]) + p.list();
  assert.ok(all.includes("test-step-1") && !all.includes("k".repeat(40)));
});

test("a piece of the owner's token is refused too: a box cuts off what is too long for it", async () => {
  const token = "abcdefghijklmnopqrstuvwxyz0123456789" + "made-up-for-this-test-".repeat(2);
  const { e } = await env({ OWNER_TOKEN: token });
  const policy = (o: object) => go(e, "/policy", { version: "my-gate-1", members: ["builder"], ...o }, token);
  const approve = (o: object) => go(e, "/approve", { member: "builder", action: "deploy", target: "test-step-1", expires_in_hours: 1, ...o }, token);
  assert.ok(token.length > 64 && PAGE.includes('maxlength="64"'));
  const refused = async (what: string, r: Promise<{ status: number; body: any }>) => assert.deepEqual([what, (await r).status, (await r).body.error], [what, 400, "One of the boxes holds your owner token. Empty it. Nothing was signed or stored."]);
  await refused("cut to 64 for the version", policy({ version: token.slice(0, 64) }));
  assert.equal((await go(e, "/status", {}, token)).body.policy, null, "nothing was stored");
  await refused("as a seat's name", policy({ members: ["builder", token.slice(0, 40)] }));
  await refused("in a list of actions", policy({ actions: [token.slice(-16)] }));
  assert.equal((await policy({})).status, 200);
  for (let at = 0; at + 16 <= token.length; at++) await refused(`16 characters from ${at}`, approve({ target: `x${token.slice(at, at + 16)}x` }));
  await refused("as a field's name", approve({ [token.slice(5, 30)]: 1 }));
  await refused("in a revocation", go(e, "/revoke", { nonce: token.slice(0, 20) }, token));
  assert.equal((await approve({ target: `x${token.slice(0, 15)}x` })).status, 200, "15 characters are no piece");
  assert.equal((await go(e, "/approvals")).body.approvals.length, 1);
});

test("an owner token shorter than 32 characters opens nothing, and the service says why", async () => {
  const short = "s".repeat(31);
  for (const [set, sent, says] of [
    [short, short, "The owner token set on this service is shorter than 32 characters, so it opens nothing. Set a longer one."],
    [short, OWNER, "The owner token set on this service is shorter than 32 characters, so it opens nothing. Set a longer one."],
    ["s".repeat(32), short, "That isn't the owner's token."],
    [undefined, OWNER, "No owner token is set on this service."],
  ] as const) {
    const r = await go((await env({ OWNER_TOKEN: set })).e, "/status", {}, sent);
    assert.deepEqual([r.status, r.body.error], [401, says]);
  }
  assert.equal((await go((await env({ OWNER_TOKEN: "s".repeat(32) })).e, "/status", {}, "s".repeat(32))).status, 200);
});

test("the policy's approval_max_hours holds the whole way: from its box into the store, on the screen, and for what is signed", async () => {
  const { e } = await env();
  const p = openPage(e);
  p.type("t", OWNER);
  p.type("p", "my-gate-1");
  p.type("pm", "builder, reviewer,");
  p.type("ph", "3");
  await p.press("pv");
  assert.match(p.list(), /seats builder, reviewer, at most 3 hours\./);
  assert.equal((await go(e, "/status", {}, OWNER)).body.policy.max_hours, 3);
  const sign = (hours?: number) => go(e, "/approve", { member: "builder", action: "deploy", target: "x", expires_in_hours: hours }, OWNER);
  assert.deepEqual([(await sign(3.25)).status, (await sign(3)).status], [400, 200]);
  assert.equal(p.value("h"), "2", "a choice within the limit stays");
  // A shorter limit than the two hours that the page begins with: the box takes the limit, so the next tap isn't refused.
  p.type("g", "test-step-1");
  p.net.lose = true;
  await p.press("go");
  p.type("ph", "1");
  await p.press("pv");
  assert.equal(p.value("h"), "1");
  await p.press("go");
  assert.match(p.bar()[0], /^Signed: builder may do this once until /, "another time is another approval, not the first one again");
  const { issued_at, expires_at } = (await sign()).body.approval.payload;
  assert.equal(Date.parse(expires_at) - Date.parse(issued_at), 3_600_000, "without a time it is two hours, or the limit where that is shorter");
});

test("the page: after an answer that got lost, a changed box asks for another approval; the actions and the sha256 go the whole way too", async () => {
  const { e } = await env();
  const p = openPage(e);
  const sha = "0a".repeat(32);
  p.type("t", OWNER);
  p.type("p", "my-gate-1");
  p.type("pm", "builder, reviewer");
  p.type("pa", "deploy, publish, payment, delete, secret, install, rule_change, send_mail");
  await p.press("pv");
  assert.deepEqual(p.options("a").slice(-2), ["rule_change", "send_mail"]);
  p.type("g", "test-step-1");
  for (const [box, text] of [["m", "reviewer"], ["a", "send_mail"], ["g", "test-step-2"], ["v", sha], ["c", "2"], ["h", "1"]] as const) {
    p.net.lose = true;
    await p.press("go");
    p.type(box, text);
    await p.press("go");
    assert.match(p.bar()[0], /^Signed: /, `${box}: another approval, not the first one again and no refusal`);
    p.wait();
  }
  const last = (await go(e, "/status", {}, OWNER)).body.live.at(-1).payload;
  assert.deepEqual([last.member, last.action, last.target, last.target_sha256], ["reviewer", "send_mail", "test-step-2", sha]);
  assert.match(p.rows().at(-1)!.text, /^reviewer \| send_mail \| test-step-2 \| sha256 0a0a0a0a0a0a\.\.\. \| until /);
});

test("nothing that can be pressed stands below the list, so no button moves when the list gets longer or shorter", () => {
  const below = PAGE.slice(PAGE.indexOf('<div id="list">'), PAGE.indexOf("<script>"));
  assert.ok(below.length > 20 && below.length < PAGE.length && !/<(button|input|select)\b/.test(below), below);
});

test("when only the answer got lost behind the page, or somebody else answers, the page says that it may be done; a token that can't be sent isn't", async () => {
  const { store, e } = await env();
  await go(e, "/policy", POL, OWNER);
  const p = openPage(e);
  p.type("t", OWNER);
  await p.press("ls");
  p.type("g", "test-step-1");
  const AGAIN = " It may be done or not: tap the same button again, nothing is done twice.";
  // The store signs, and its answer doesn't reach the front.
  const real = store.fetch.bind(store);
  const lost = (what: string) => (store.fetch = async (r: Request) => { const a = await real(r); if (r.url.endsWith(what)) throw new Error("wire cut"); return a; });
  lost("/approve");
  await p.press("go");
  assert.deepEqual(p.bar(), ["The approvals store didn't answer: wire cut." + AGAIN, REFUSED]);
  store.fetch = real;
  assert.equal(p.rows().length, 1, "the list shows what was done all the same");
  await p.press("go");
  assert.match(p.bar()[0], /^Signed before, nothing new: /);
  // A list that can't be read: nothing was to be done, so the page doesn't say that it may be.
  lost("/list");
  await p.press("ls");
  assert.deepEqual(p.bar(), ["Not done: The approvals store didn't answer: wire cut.", REFUSED]);
  lost("/freeze");
  await p.press("fz");
  assert.deepEqual(p.bar(), ["The approvals store didn't answer: wire cut." + AGAIN, REFUSED]);
  store.fetch = real;
  assert.match(p.list(), /^FROZEN\. /);
  // Cloudflare answers with a page of its own, for example past the day's limit.
  const other = "Cloudflare answered in this page's place (429). If that stays, your Cloudflare account shows why.";
  p.net.other = 429;
  await p.press("fz");
  assert.deepEqual(p.bar(), [other + AGAIN, REFUSED]);
  p.net.other = 429;
  await p.press("ls");
  assert.deepEqual(p.bar(), ["Not done: " + other, REFUSED]);
  // A browser can't put a curly quote into a request's header: that isn't the connection's fault.
  const before = p.calls.length;
  p.type("t", `${OWNER}\u201d`);
  await p.press("ls");
  assert.deepEqual([p.bar(), p.calls.length], [["Your owner token has a character in it that can't be sent, for example a curly quote. Type it again.", REFUSED], before]);
  p.type("t", `${OWNER}\u00e9`);
  await p.press("ls");
  assert.deepEqual(p.bar(), ["Refused: That isn't the owner's token.", REFUSED], "a letter that can be sent is");
});

test("an approval that has ended isn't live, a request id is free again after a day, and a record that its own key doesn't verify never leaves", async () => {
  const { store, e } = await env();
  await go(e, "/policy", POL, OWNER);
  const ask = { ...deploy, request_id: "yesterdays-request" };
  store.now = () => Date.now() - 25 * 3_600_000;
  const first = (await go(e, "/approve", ask, OWNER)).body.approval.payload.nonce;
  const status = (await go(e, "/status", {}, OWNER)).body;
  assert.deepEqual([status.live.length, status.records], [0, 1]);
  store.now = () => Date.now();
  const again = await go(e, "/approve", ask, OWNER);
  assert.deepEqual([again.status, again.body.repeat, again.body.approval.payload.nonce !== first], [200, undefined, true]);
  const pair = async () => (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const other = Buffer.from(await crypto.subtle.exportKey("raw", (await pair()).publicKey)).toString("base64");
  await assert.rejects(signRecord({ nonce: "x" }, { key: (await pair()).privateKey, publicKey: other }), /didn't verify/);
});

test("small ones: zeros in a sha256, a bad name between two right ones, half of a set taken back, an address that isn't there, how the key gets its id", async () => {
  const { e } = await env();
  await go(e, "/policy", POL, OWNER);
  const sha = "0123456789abcdef".repeat(4);
  const r = parseApproval({ ...deploy, target_sha256: sha });
  assert.equal(r.ok && r.value.target_sha256, sha);
  assert.equal(parsePolicy({ ...POL, members: ["1.0", "a b", "2.0"] }).ok, false);
  const two = { ...deploy, count: 2, request_id: "one-of-two-revoked" };
  const { approvals } = (await go(e, "/approve", two, OWNER)).body;
  await go(e, "/revoke", { nonce: approvals[1].payload.nonce }, OWNER);
  assert.equal((await go(e, "/approve", two, OWNER)).status, 409, "a set isn't given back once one of it is revoked");
  const one = { ...deploy, request_id: "another-action-or-sha" };
  assert.equal((await go(e, "/approve", one, OWNER)).status, 200);
  for (const other of [{ action: "publish" }, { target_sha256: sha }]) assert.match((await go(e, "/approve", { ...one, ...other }, OWNER)).body.error, /already used for a different approval/);
  assert.deepEqual([(await go(e, "/nothing", deploy, OWNER)).status, (await go(e, "/approvals")).body.approvals.length], [404, 4]);
  const key = (await go(e, "/pubkey")).body;
  assert.equal(key.key_id, createHash("sha256").update(Buffer.from(key.public_key, "base64")).digest("hex").slice(0, 16));
});
