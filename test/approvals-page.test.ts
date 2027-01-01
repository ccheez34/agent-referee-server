// The approvals page (approvals-page/): the owner's key is a passkey on their phone, and the page only checks, keeps and hands
// out. The phones here are programs (software-phone.ts); the reader they are held against is the one that the gates carry.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { HOURS, PAGE_CARD, makeCard, pageCard, readPageCard, type PageCard } from "../approvals-page/src/cards.ts";
import page, { handle } from "../approvals-page/src/index.ts";
import * as S from "../approvals-page/src/owner-signature.mjs";
import { PAGE as HTML } from "../approvals-page/src/page.ts";
import { ApprovalsStore } from "../approvals-page/src/store.ts";
import { PAGE, der, number, join, phone, type Wrong } from "./software-phone.ts";

const TOKEN = "made-up-setup-token-for-tests-only-1", MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
type Phone = Awaited<ReturnType<typeof phone>>;
/** What the phone finds its key by; here simply some bytes of the key. */
const idOf = (p: Phone) => S.toText(p.spki.slice(-20));

/** A stand-in for the runtime's store: whole values in and out, one request at a time, and a switch that makes a write fail. */
function memory() {
  const kept = new Map<string, unknown>();
  let turn: Promise<unknown> = Promise.resolve();
  const state = {
    kept,
    broken: false,
    storage: {
      get: async (k: string) => structuredClone(kept.get(k)),
      list: async ({ prefix }: { prefix: string }) => new Map([...kept].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, structuredClone(v)])),
      put: async (all: Record<string, unknown>) => {
        assert.ok(Object.keys(all).length <= 128);
        if (state.broken) throw new Error("the disk is full");
        for (const [k, v] of Object.entries(all)) kept.set(k, structuredClone(v));
      },
      delete: async (keys: string[]) => {
        assert.ok(keys.length <= 128);
        if (!state.broken) for (const k of keys) kept.delete(k);
      },
    },
    blockConcurrencyWhile: <T>(f: () => Promise<T>) => {
      const run = turn.then(f);
      turn = run.catch(() => {});
      return run;
    },
  };
  return state;
}

/** A new page. `set`: the setup token that it has, where it isn't the usual one. */
async function begin(...set: [(string | undefined)?]) {
  const state = memory(), store = new ApprovalsStore(state), clock = { t: Date.parse("2026-12-30T19:00:00.000Z") };
  store.now = () => clock.t;
  const env: any = { SETUP_TOKEN: set.length ? set[0] : TOKEN, STORE: { idFromName: (n: string) => n, get: () => ({ fetch: (u: string, i: RequestInit) => store.fetch(new Request(u, i)) }) } };
  const send = async (req: Request) => {
    const r = await handle(req, env, () => clock.t);
    return { status: r.status, headers: r.headers, body: r.headers.get("content-type")?.includes("json") ? ((await r.json()) as any) : await r.text() };
  };
  const get = (path: string, from = PAGE) => send(new Request(from + path));
  const post = (path: string, body: unknown, from = PAGE) => send(new Request(from + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  /** What the owner does: the card for a wish, signed on a phone, sent back. */
  const does = async (p: Phone, wish: object, more: object = {}, wrong?: Wrong) => {
    const c = await post("/card", wish);
    assert.equal(c.status, 200, JSON.stringify(c.body));
    return post("/sign", { record: await p.sign(c.body.card, wrong), ...more });
  };
  const keyOf = (p: Phone) => ({ key: p.key, id: idOf(p) });
  const first = (p: Phone, given = TOKEN, wrong?: Wrong) => does(p, { do: "take the first key", key: p.name }, { token: given, ...keyOf(p) }, wrong);
  const spare = (by: Phone, p: Phone, instead: string | null = null) => does(by, { do: "take the spare", key: p.name, instead }, keyOf(p));
  const open = async (p: Phone) => (await does(p, { do: "open the page" })).body.pass as string;
  const status = async (p: Phone) => (await post("/status", { pass: await open(p) })).body;
  const door = async (p: Phone) => (await status(p)).gates.slice(PAGE.length) as string;
  return { env, state, clock, send, get, post, does, keyOf, first, spare, open, status, door };
}
const ASKED: S.Asked = { step: "publish", target: "npm:my-app@1.2.0", file: { name: "my-app-1.2.0.tgz", size: 48213, version: "1.2.0" }, sha256: "a1".repeat(32), seats: ["builder"], policy: "my-gate-1" };
const approve = (over: Partial<S.Asked> = {}, hours = 1) => ({ do: "approve", asked: S.askText({ ...ASKED, ...over }), hours });
const ready = async () => {
  const p = await begin(), [main, spare] = await Promise.all([phone(), phone()]);
  assert.equal((await p.first(main)).status, 200);
  assert.equal((await p.spare(main, spare)).status, 200);
  return { ...p, main, spare: spare, takeSpare: p.spare };
};

// ---------- the cards ----------

const PLAIN: PageCard = { do: "freeze", page: PAGE, made: "2026-12-30T19:00:00.000Z", number: "0f".repeat(16) };
test("each card of the page has one spelling, and reads as what it was made from", () => {
  const cards: PageCard[] = [
    ...(["open the page", "freeze", "lift the freeze", "make a new address for the gates"] as const).map((x) => ({ ...PLAIN, do: x }) as PageCard),
    { ...PLAIN, do: "take the first key", key: "a1".repeat(32) },
    { ...PLAIN, do: "take the spare", key: "a1".repeat(32), instead: null },
    { ...PLAIN, do: "take the spare", key: "a1".repeat(32), instead: "b2".repeat(32) },
  ];
  for (const c of cards) assert.deepEqual(readPageCard(pageCard(c)), c);
  const whole = pageCard(cards[6]);
  assert.equal(whole, `agent-referee-owner-page-v1\nDo: take the spare\nPage: ${PAGE}\nKey: ${"a1".repeat(32)}\nIn place of: ${"b2".repeat(32)}\nMade: 2026-12-30T19:00:00.000Z\nNumber: ${"0f".repeat(16)}`);
  const lines = whole.split("\n");
  for (let i = 0; i < lines.length; i++) {
    assert.throws(() => readPageCard(lines.filter((_, j) => j !== i).join("\n")), `without line ${i}`);
    assert.throws(() => readPageCard([...lines.slice(0, i + 1), ...lines.slice(i)].join("\n")), `line ${i} twice`);
    if (i) assert.throws(() => readPageCard([...lines.slice(0, i - 1), lines[i], lines[i - 1], ...lines.slice(i + 1)].join("\n")), `lines ${i - 1} and ${i} changed about`);
  }
  for (const [what, from, to] of [["a space more", "Do: ", "Do:  "], ["a line more", "Made", "Note: x\nMade"], ["capitals", "a1a1", "A1a1"], ["another page's form", PAGE, `${PAGE}/`], ["another time", ".000Z", "Z"], ["a shorter number", "0f0f", "0f"], ["a line of another card", "Do: take the spare", "Do: freeze"], ["something else to do", "take the spare", "take the money"], ["no old key", "b2b2", "none"], ["an approval's head", "owner-page-v1", "owner-approval-v3"]]) {
    assert.notEqual(whole.replace(from, to), whole);
    assert.throws(() => readPageCard(whole.replace(from, to)), what);
  }
  assert.throws(() => S.readCard(whole), /not a card that this reader knows/, "no gate takes a card of the page");
  assert.throws(() => pageCard({ ...PLAIN, page: "http://approvals.example.org" }), /address/);
});

test("a card for a wish: an approval as the gate asked, for one of eight times; the numbers of a revocation in order", () => {
  const now = Date.parse("2026-12-30T19:00:00.000Z"), card = S.readCard(makeCard(approve({}, 0.25), PAGE, now));
  assert.ok(card.kind === "approval");
  const { kind: _, number: n, ...rest } = card;
  assert.deepEqual(rest, { ...ASKED, made: "2026-12-30T19:00:00.000Z", ends: "2026-12-30T19:15:00.000Z" });
  assert.match(n, /^[0-9a-f]{32}$/);
  assert.notEqual(n, (S.readCard(makeCard(approve({}, 0.25), PAGE, now)) as any).number);
  assert.deepEqual(HOURS, [0.25, 0.5, 1, 2, 4, 8, 12, 24]);
  for (const hours of [0, 3, 25, 48, -1, "1", null, undefined, NaN]) assert.throws(() => makeCard({ ...approve(), hours }, PAGE, now), /choose for how many hours/, String(hours));
  const back = S.readCard(makeCard({ do: "take back", numbers: ["0b".repeat(16), "0a".repeat(16)] }, PAGE, now));
  assert.deepEqual(back, { kind: "revocation", made: "2026-12-30T19:00:00.000Z", numbers: ["0a".repeat(16), "0b".repeat(16)] });
  for (const wish of [null, 7, "freeze", {}, { do: "sign" }, { do: "take back" }, { do: "take back", numbers: [] }, { do: "take the spare", key: "a1".repeat(32) }, { do: "take the first key" }, { do: "approve", hours: 1 }]) assert.throws(() => makeCard(wish, PAGE, now), JSON.stringify(wish));
});

// ---------- the setup ----------

test("a page without a key gives nothing and takes nothing but the first key", async () => {
  const p = await begin(), main = await phone();
  assert.deepEqual((await p.get("/pubkey")).body, { page: null, frozen: null, keys: [] });
  for (const path of ["/approvals", "/approvals/", "/approvals/undefined", "/approvals/null"]) assert.equal((await p.get(path)).status, 404, path);
  assert.equal((await p.post("/status", { pass: "x" })).status, 401);
  assert.equal((await p.post("/status", {})).status, 401);
  for (const wish of [approve(), { do: "freeze" }, { do: "open the page" }, { do: "take the spare", key: main.name, instead: null }]) {
    const r = await p.does(main, wish, p.keyOf(main));
    assert.deepEqual([r.status, r.body.error], [409, "This page has no key yet. Set it up first."], wish.do);
  }
  assert.equal(p.state.kept.size, 0);
});

test("the setup token: said why it opens nothing, and it works once", async () => {
  const main = await phone(), other = await phone();
  const why = async (set: string | undefined, typed: unknown) => {
    const p = await begin(set), a = await p.post("/token", { token: typed }), b = await p.first(main, (typed === undefined ? "" : typed) as string);
    assert.deepEqual([a.status, a.body], [b.status, b.body], "asked before the key is made, and with it");
    assert.equal(p.state.kept.size, 0);
    return a.status === 401 && a.body.error;
  };
  const none = "No setup token is set on this page yet. Its name there is SETUP_TOKEN.", short = "The setup token set on this page has fewer than 32 characters, so it opens nothing. Set a longer one.", wrong = "That isn't the setup token.";
  for (const [set, typed, want] of [[undefined, "", none], ["", "", none], ["   ", "   ", none], ["undefined", "undefined", short], ["x".repeat(31), "x".repeat(31), short], [` ${"x".repeat(31)} `, "x".repeat(31), short], [TOKEN, "", wrong], [TOKEN, undefined, wrong], [TOKEN, TOKEN.slice(1), wrong], [TOKEN, TOKEN.toUpperCase(), wrong], [TOKEN, [TOKEN, TOKEN], wrong]] as const) assert.equal(await why(set, typed), want, `${set} / ${typed}`);

  const p = await begin(`${TOKEN}\n`); // a line break that came along when it was set
  assert.deepEqual([(await p.post("/token", { token: ` ${TOKEN} ` })).status, p.state.kept.size], [200, 0]);
  const done = await p.first(main);
  assert.deepEqual([done.status, done.body.done, (await p.post("/status", { pass: done.body.pass })).status], [200, "take the first key", 200]);
  assert.deepEqual((await p.get("/pubkey")).body, { page: PAGE, frozen: null, keys: [{ role: "main", name: main.name, key: main.key, id: idOf(main) }] });
  for (const who of [main, other]) {
    const again = await p.first(who);
    assert.deepEqual([again.status, again.body.error], [401, "This setup token was used, and opens nothing any more. To begin anew, set a new one."]);
  }
  assert.equal((await p.post("/token", { token: TOKEN })).status, 401);
});

test("after setup the token changes nothing: no spare, no freeze lifted, no list", async () => {
  const p = await ready(), other = await phone();
  assert.equal((await p.does(p.main, { do: "freeze" })).status, 200);
  const before = structuredClone(p.state.kept);
  await p.post("/token", { token: TOKEN });
  await p.first(other);
  await p.does(other, { do: "lift the freeze" }, { token: TOKEN });
  await p.does(other, { do: "take the spare", key: other.name, instead: p.spare.name }, { token: TOKEN, ...p.keyOf(other) });
  await p.post("/sign", { token: TOKEN, record: { card: pageCard({ ...PLAIN, do: "lift the freeze" }) } });
  assert.equal((await p.post("/status", { pass: TOKEN, token: TOKEN })).status, 401);
  assert.equal((await p.get(`/approvals/${TOKEN}`)).status, 404);
  assert.deepEqual(p.state.kept, before);
});

test("the first key has to sign its own card, on this page, with a face, and soon", async () => {
  const main = await phone(), other = await phone();
  const refused = async (what: string, want: RegExp, f: (p: Awaited<ReturnType<typeof begin>>) => Promise<{ status: number; body: any }>) => {
    const p = await begin(), r = await f(p);
    assert.equal(r.status, 400, what);
    assert.match(r.body.error, want, what);
    assert.equal(p.state.kept.size, 0, what);
  };
  const wish = { do: "take the first key", key: main.name };
  await refused("another phone signs", /isn't one of the owner's/, (p) => p.does(other, wish, { token: TOKEN, ...p.keyOf(main) }));
  await refused("another key than the card's", /the key isn't the one that the card names/, (p) => p.does(main, wish, { token: TOKEN, ...p.keyOf(other) }));
  await refused("no key", /not base64url/, (p) => p.does(main, wish, { token: TOKEN }));
  await refused("no name for the phone to find it by", /not base64url/, (p) => p.does(main, wish, { token: TOKEN, key: main.key }));
  await refused("no face, finger or PIN", /no face, finger or PIN/, (p) => p.first(main, TOKEN, { marks: 0x19 }));
  await refused("on another page", /signed on another page/, (p) => p.first(main, TOKEN, { client: { origin: "https://approvals.example.net" } }));
  await refused("in another page's frame", /inside another page's frame/, (p) => p.first(main, TOKEN, { client: { crossOrigin: true } }));
  await refused("a card for another page", /made for another page/, async (p) => p.post("/sign", { token: TOKEN, ...p.keyOf(main), record: await main.sign(pageCard({ ...PLAIN, do: "take the first key", key: main.name, page: "https://approvals.example.net" })) }));
  await refused("too late", /it waited too long for its signature/, async (p) => {
    const c = await p.post("/card", wish);
    p.clock.t += 5 * MINUTE + 1;
    return p.post("/sign", { token: TOKEN, ...p.keyOf(main), record: await main.sign(c.body.card) });
  });
});

test("a new token begins anew: the old keys are out, whatever they approved is void, the gates' address stays", async () => {
  const p = await ready(), door = await p.door(p.main), next = await phone();
  assert.equal((await p.does(p.main, approve())).status, 200);
  assert.equal((await p.does(p.spare, approve())).status, 200);
  const kept = (await p.get(door)).body.approvals;
  await p.does(p.main, { do: "take back", numbers: [(S.readCard(kept[0].card) as any).number] });
  await p.does(p.main, { do: "freeze" });
  p.env.SETUP_TOKEN = "another-made-up-token-for-tests-only-2";
  const again = await p.first(p.main, p.env.SETUP_TOKEN);
  assert.deepEqual([again.status, again.body.error], [409, "The page has had this key before. Make a new one. Nothing was changed."]);
  assert.equal((await p.first(next, TOKEN)).status, 401, "the old token stays used up");
  const pass = await p.open(p.main);
  assert.equal((await p.first(next, p.env.SETUP_TOKEN)).status, 200);
  assert.deepEqual((await p.get("/pubkey")).body.keys.map((k: any) => [k.role, k.name]), [["main", next.name]]);
  assert.equal((await p.get(door)).status, 423, "a new key doesn't lift the freeze by itself");
  await p.does(next, { do: "lift the freeze" });
  assert.deepEqual((await p.get(door)).body, { approvals: [] });
  assert.deepEqual([...p.state.kept.keys()], ["state"]);
  for (const record of kept) assert.match((await p.post("/sign", { record })).body.error, /isn't one of the owner's/);
  for (const old of [p.main, p.spare]) assert.equal((await p.does(old, { do: "open the page" })).status, 400);
  assert.equal((await p.post("/status", { pass })).status, 401, "a list that was open is shut");
  assert.equal((await p.first(await phone(), p.env.SETUP_TOKEN)).status, 401);
});

// ---------- approvals ----------

test("an approval: asked by a gate, signed on the phone, kept once, and read by the gates", async () => {
  const p = await ready(), door = await p.door(p.main), c = await p.post("/card", approve());
  const record = await p.main.sign(c.body.card), n = (S.readCard(record.card) as any).number;
  assert.deepEqual((await p.post("/sign", { record })).body, { approved: n });
  assert.deepEqual((await p.get(door)).body, { approvals: [record] });
  const read = await S.readRecord((await p.get(door)).body.approvals[0], [p.main.key, p.spare.key], PAGE);
  assert.equal(S.whyNotStep(read, { step: ASKED.step, target: ASKED.target, file: ASKED.file, sha256: ASKED.sha256, seat: "builder" }), null);
  assert.equal(S.whyNotNow(read, { policy: "my-gate-1", now: p.clock.t, skew_ms: MINUTE, most_ms: DAY }), null);
  // Again: the same record, the same card signed once more, and the second good signature that anybody can make of the first.
  const other = await p.spare.sign(record.card), bytes = S.toBytes(record.signature.signature), r = bytes.slice(4, 4 + bytes[3]), s = bytes.slice(6 + bytes[3]);
  const order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n, big = (b: Uint8Array) => BigInt(`0x${Buffer.from(b).toString("hex")}`);
  const flipped = Uint8Array.from(Buffer.from((order - big(s)).toString(16).padStart(64, "0"), "hex")), body = join(number(r), number(flipped));
  const second = { ...record, signature: { ...record.signature, signature: S.toText(join([0x30, body.length], body)) } };
  assert.equal((await S.readRecord(second, [p.main.key], PAGE)).key, p.main.name, "it is a good one");
  for (const x of [record, other, second]) assert.deepEqual((await p.post("/sign", { record: x })).body, { approved: n, again: true });
  assert.deepEqual((await p.get(door)).body, { approvals: [record] });
  // The same number on another card, and a record that brings more along.
  const twice = await p.main.sign(record.card.replace("npm:my-app", "npm:my-lib"));
  assert.match((await p.post("/sign", { record: twice })).body.error, /its number was used before/);
  assert.match((await p.post("/sign", { record: { ...record, note: "x" } })).body.error, /not a record's fields/);
  assert.deepEqual((await p.status(p.main)).live, [{ number: n, card: record.card, key: "main" }]);
  p.clock.t += HOUR;
  assert.deepEqual([(await p.status(p.main)).live, (await p.get(door)).body.approvals.length], [[], 1], "ended: no longer in the list, still on file");
});

test("one signature for a batch of rules covers every seat that it names", async () => {
  const p = await ready(), seats = ["1.0", "2.0", "builder"];
  assert.equal((await p.does(p.main, approve({ step: "rule_change", target: "rules-batch:9", file: null, seats }))).status, 200);
  const list = (await p.get(await p.door(p.main))).body.approvals, read = await S.readRecord(list[0], [p.main.key], PAGE);
  assert.equal(list.length, 1);
  for (const seat of [...seats, "3.0"]) assert.equal(S.whyNotStep(read, { step: "rule_change", target: "rules-batch:9", file: null, sha256: ASKED.sha256, seat }), seat === "3.0" ? "signed for another seat" : null);
});

test("what isn't the owner's yes of this moment is refused, with the reason", async () => {
  const p = await ready(), stranger = await phone(), door = await p.door(p.main);
  const refused = async (what: string, status: number, want: RegExp, f: () => Promise<{ status: number; body: any }>) => {
    const r = await f();
    assert.equal(r.status, status, what);
    assert.match(r.body.error, want, what);
    assert.deepEqual((await p.get(door)).body, { approvals: [] }, what);
  };
  await refused("a stranger's key", 400, /isn't one of the owner's/, () => p.does(stranger, approve()));
  for (const [what, want, wrong] of [["no face", /no face, finger or PIN/, { marks: 0x19 }], ["another page", /signed on another page/, { client: { origin: "https://approvals.example.net" } }], ["a frame", /inside another page's frame/, { client: { crossOrigin: true } }], ["another address", /made for another address/, { host: "example.org" }]] as [string, RegExp, Wrong][]) await refused(what, 400, want, () => p.does(p.main, approve(), {}, wrong));
  await refused("no signature", 400, /not a signature's fields|isn't one of the owner's/, async () => p.post("/sign", { record: { card: (await p.post("/card", approve())).body.card, signature: {} } }));
  const late = async (ms: number) => {
    const c = await p.post("/card", approve()), record = await p.main.sign(c.body.card);
    p.clock.t += ms;
    return p.post("/sign", { record });
  };
  await refused("signed after more than 10 minutes", 409, /^Nothing was approved: it waited too long for its signature/, () => late(10 * MINUTE + 1));
  await refused("dated more than a minute ahead", 409, /^Nothing was approved: it is dated in the future/, () => late(-MINUTE - 1));
  await refused("for more than 24 hours", 409, /^Nothing was approved: it counts for more than 24 hours/, async () => p.post("/sign", { record: await p.main.sign(S.approvalCard({ ...ASKED, made: new Date(p.clock.t).toISOString(), ends: new Date(p.clock.t + DAY + 1).toISOString(), number: "0c".repeat(16) })) }));
  await p.does(p.main, { do: "freeze" });
  const frozen = await p.does(p.main, approve());
  assert.deepEqual([frozen.status, frozen.body.error], [409, "Nothing was approved: the page is frozen: lift the freeze first."]);
  await p.does(p.main, { do: "lift the freeze" });
  assert.deepEqual((await p.get(door)).body, { approvals: [] });
  for (const ms of [10 * MINUTE, -MINUTE]) assert.equal((await late(ms)).status, 200, `${ms} is still in time`);
  assert.equal((await p.does(p.main, approve({}, 24))).status, 200);
});

test("the page holds 1,000 approvals and says so; each leaves 7 days after its end, a revocation outlives what it took back", async () => {
  const p = await ready(), door = await p.door(p.main);
  await p.does(p.main, approve({ target: "one" }));
  p.clock.t += 1;
  await p.does(p.main, approve({ target: "two" }, 24));
  p.clock.t -= 1;
  const [one] = (await p.status(p.main)).live;
  assert.equal((await p.does(p.main, { do: "take back", numbers: [one.number] })).status, 200);
  const at = p.clock.t, seen = async () => (await p.get(door)).body.approvals.map((r: any) => /Target: (.*)|Takes back/.exec(r.card)![1] ?? "back");
  assert.deepEqual(await seen(), ["two", "back"], "what was taken back isn't handed out any more");
  for (const [t, want] of [[HOUR + 7 * DAY, ["two", "back"]], [8 * DAY, ["two", "back"]], [8 * DAY + 1, ["back"]], [9 * DAY - 1, ["back"]], [9 * DAY, []]] as const) {
    p.clock.t = at + t;
    assert.deepEqual(await seen(), want, `after ${t / DAY} days`);
  }
  assert.equal([...p.state.kept.keys()].filter((k) => /^[ab]:/.test(k)).length, 3, "nothing goes by being read");
  const card = S.readCard((await p.post("/card", approve())).body.card) as any;
  for (let i = 0; i < 1000; i++) p.state.kept.set(`a:${card.made}:${i}`, { record: { card: "x", signature: {} }, key: p.main.name, number: String(i), ends: p.clock.t + HOUR });
  const full = await p.does(p.main, approve());
  assert.deepEqual([full.status, full.body.error], [409, "Nothing was approved: the page holds 1000 approvals, as many as it can. Each leaves 7 days after its end."]);
  assert.equal((await p.does(p.main, { do: "take back", numbers: ["0a".repeat(16)] })).status, 404);
  p.state.kept.delete(`a:${card.made}:7`);
  assert.equal((await p.does(p.main, approve())).status, 200);
  assert.equal([...p.state.kept.keys()].filter((k) => k.startsWith("a:") && k < `a:${card.made}`).length, 0, "the old ones went with the next write");
  p.clock.t += 9 * DAY;
  await p.open(p.main);
  assert.deepEqual([...p.state.kept.keys()], ["state"], "a thousand of them too, and with a card of the page");
});

test("taking back: only what is on file, whole or not at all, and once is enough", async () => {
  const p = await ready(), door = await p.door(p.main);
  for (const target of ["one", "two", "three"]) (await p.does(p.main, approve({ target })), (p.clock.t += 1));
  const [a, b, c] = (await p.status(p.main)).live.map((x: any) => x.number);
  const unknown = await p.does(p.main, { do: "take back", numbers: [a, "0a".repeat(16)] });
  assert.deepEqual([unknown.status, unknown.body.error], [404, "Nothing was taken back: it names an approval that isn't on file here."]);
  assert.equal((await p.does(await phone(), { do: "take back", numbers: [a] })).status, 400);
  const card = (await p.post("/card", { do: "take back", numbers: [a, b] })).body.card, record = await p.spare.sign(card);
  const both = await p.post("/sign", { record });
  assert.deepEqual(both.body, { taken_back: [a, b].sort() });
  assert.deepEqual((await p.status(p.main)).live.map((x: any) => x.number), [c]);
  const size = p.state.kept.size;
  assert.equal((await p.post("/sign", { record })).status, 200);
  assert.equal((await p.does(p.main, { do: "take back", numbers: [b] })).status, 200);
  assert.equal(p.state.kept.size, size, "taken back already: nothing more is kept");
  // Its record is still good, and stays taken back when somebody hands it in again.
  const first = p.state.kept.get([...p.state.kept.keys()].find((k) => k.endsWith(a))!) as any;
  assert.deepEqual([first.number, (await p.post("/sign", { record: first.record })).body.error], [a, "Nothing was approved: this approval was taken back. Make a new card."]);
  assert.deepEqual((await p.get(door)).body.approvals.map((r: any) => S.readCard(r.card).kind), ["approval", "revocation"]);
  assert.deepEqual((await p.status(p.main)).live.map((x: any) => x.number), [c]);
  // Named beside one that was taken back before, another one still goes.
  await p.does(p.main, approve({ target: "four" }));
  const four = (await p.status(p.main)).live.at(-1).number;
  assert.equal((await p.does(p.main, { do: "take back", numbers: [a, four] })).status, 200);
  assert.deepEqual((await p.status(p.main)).live.map((x: any) => x.number), [c]);
  const old = await p.main.sign((await p.post("/card", { do: "take back", numbers: [c] })).body.card);
  p.clock.t += 10 * MINUTE + 1;
  assert.match((await p.post("/sign", { record: old })).body.error, /^Nothing was taken back: it waited too long/);
  assert.equal((await p.does(p.main, { do: "take back", numbers: [c] })).status, 200);
  assert.deepEqual((await p.status(p.main)).live, []);
});

// ---------- the gates' address, the freeze, the list ----------

/** Three groups of four signs, none of which looks like another: no l, no o, no 0, no 1. */
const DOOR = /^\/approvals\/[a-km-np-z2-9]{4}-[a-km-np-z2-9]{4}-[a-km-np-z2-9]{4}$/;

test("the gates' address: nothing without its last part, a frozen page says so there only, and a new one ends the old", async () => {
  const p = await ready(), door = await p.door(p.main);
  await p.does(p.main, approve());
  for (const path of ["/approvals", "/approvals/", door.slice(0, -1), `${door}x`, `${door}/`, door.toUpperCase(), "/approvals/undefined"]) {
    const r = await p.get(path);
    assert.equal(r.status, 404, path);
    assert.ok(!JSON.stringify(r.body).includes("my-app"), path);
  }
  assert.equal((await p.get(door)).headers.get("cache-control"), "no-store");
  await p.does(p.spare, { do: "freeze" });
  const frozen = await p.get(door);
  assert.deepEqual([frozen.status, frozen.body.frozen, "approvals" in frozen.body], [423, true, false]);
  assert.equal((await p.get("/approvals/aaaa-aaaa-aaaa")).status, 404);
  const since = new Date(p.clock.t).toISOString();
  p.clock.t += MINUTE;
  assert.deepEqual([(await p.does(p.main, { do: "freeze" })).body.frozen, (await p.status(p.main)).frozen, (await p.get("/pubkey")).body.frozen], [since, since, since], "frozen twice, it is frozen since the first time");
  await p.does(p.main, { do: "lift the freeze" });
  assert.equal((await p.get(door)).body.approvals.length, 1);
  const doors = new Set([door]);
  for (let i = 0; i < 20; i++) {
    assert.equal((await p.does(p.main, { do: "make a new address for the gates" })).status, 200);
    doors.add(await p.door(p.main));
  }
  assert.equal(doors.size, 21);
  for (const d of doors) assert.match(d, DOOR);
  assert.equal((await p.get(door)).status, 404);
  assert.equal((await p.get([...doors].at(-1)!)).body.approvals.length, 1);
});

test("a card of the page is used once, soon, and by an owner's key only", async () => {
  const p = await ready(), stranger = await phone(), door = await p.door(p.main), frozen = async () => (await p.get(door)).status === 423;
  const freeze = await p.main.sign((await p.post("/card", { do: "freeze" })).body.card);
  assert.deepEqual([(await p.post("/sign", { record: freeze })).body.done, await frozen()], ["freeze", true]);
  await p.does(p.main, { do: "lift the freeze" });
  for (const ms of [0, MINUTE, 4 * MINUTE - 1]) {
    p.clock.t += ms;
    const again = await p.post("/sign", { record: freeze });
    assert.deepEqual([again.status, again.body.error, await frozen()], [409, "This card was used before, and what it asks for was done then. Nothing was changed now.", false], `${ms} later`);
  }
  p.clock.t += 2;
  assert.match((await p.post("/sign", { record: freeze })).body.error, /it waited too long for its signature/);
  const ahead = await p.main.sign(pageCard({ ...PLAIN, made: new Date(p.clock.t + MINUTE).toISOString() }));
  assert.equal((await p.post("/sign", { record: ahead })).status, 200);
  await p.does(p.main, { do: "lift the freeze" });
  p.clock.t += 5.5 * MINUTE;
  await p.open(p.main);
  p.clock.t += 0.5 * MINUTE; // the last moment at which that card isn't too old yet
  assert.deepEqual([(await p.post("/sign", { record: ahead })).status, await frozen()], [409, false], "its number is kept as long as the card would do");
  p.clock.t += 1;
  assert.deepEqual([(await p.post("/sign", { record: ahead })).status, await frozen()], [400, false]);
  p.clock.t += HOUR;
  await p.open(p.main);
  assert.equal((p.state.kept.get("state") as any).used.length, 1, "and no longer");
  for (const [what, want, r] of [
    ["a stranger", /isn't one of the owner's/, () => p.does(stranger, { do: "freeze" })],
    ["no face", /no face, finger or PIN/, () => p.does(p.main, { do: "freeze" }, {}, { marks: 0x19 })],
    ["another page's card", /made for another page/, async () => p.post("/sign", { record: await p.main.sign(pageCard({ ...PLAIN, page: "https://approvals.example.net", made: new Date(p.clock.t).toISOString() })) })],
    ["a card dated ahead", /dated in the future/, async () => p.post("/sign", { record: await p.main.sign(pageCard({ ...PLAIN, made: new Date(p.clock.t + MINUTE + 1).toISOString() })) })],
    ["the card changed after it was signed", /signed for another card/, async () => p.post("/sign", { record: { ...freeze, card: pageCard({ ...PLAIN, made: new Date(p.clock.t).toISOString() }) } })],
  ] as [string, RegExp, () => Promise<any>][]) {
    const x = await r();
    assert.equal(x.status, 400, what);
    assert.match(x.body.error, want, what);
    assert.equal(await frozen(), false, what);
  }
});

test("the list opens for 15 minutes, on ten phones at most, and the page doesn't keep what opens it", async () => {
  const p = await ready(), first = await p.does(p.main, { do: "open the page" }), pass = first.body.pass;
  assert.match(pass, /^[0-9a-f]{64}$/);
  assert.equal(first.body.until, new Date(p.clock.t + 15 * MINUTE).toISOString());
  assert.ok(!JSON.stringify([...p.state.kept]).includes(pass));
  assert.ok(!JSON.stringify([...p.state.kept]).includes(TOKEN));
  const s = (await p.post("/status", { pass })).body;
  assert.deepEqual(Object.keys(s).sort(), ["frozen", "gates", "keys", "live"]);
  assert.deepEqual(Object.keys(s.keys[0]), ["role", "name", "since", "syncs", "signed"]);
  assert.deepEqual(s.keys.map((k: any) => [k.role, k.name, k.syncs, k.signed !== null]), [["main", p.main.name, true, true], ["spare", p.spare.name, false, false]]);
  for (const other of [pass.slice(1), pass.toUpperCase(), "", null, [pass, pass], S.toText(new Uint8Array(32))]) assert.equal((await p.post("/status", { pass: other })).status, 401, JSON.stringify(other));
  p.clock.t += 15 * MINUTE - 1;
  assert.equal((await p.post("/status", { pass })).status, 200);
  p.clock.t += 1;
  assert.equal((await p.post("/status", { pass })).status, 401);
  const passes: string[] = [];
  for (let i = 0; i < 11; i++) passes.push(await p.open(p.spare));
  assert.deepEqual(await Promise.all(passes.map(async (x) => (await p.post("/status", { pass: x })).status)), [401, ...Array(10).fill(200)]);
  assert.equal((await p.status(p.main)).keys[1].syncs, true, "the spare's own mark, once it has signed");
});

// ---------- the spare ----------

test("one key and one spare: only the main key brings a spare in, and a new one takes the old one's place", async () => {
  const p = await begin(), [main, spare, third] = await Promise.all([phone(), phone(), phone()]);
  await p.first(main);
  const names = async () => (await p.get("/pubkey")).body.keys.map((k: any) => `${k.role} ${[main, spare, third].findIndex((x) => x.name === k.name)}`);
  const refused = async (what: string, want: RegExp, r: { status: number; body: any }, now: string[]) => {
    assert.ok(r.status === 400 || r.status === 409, what);
    assert.match(r.body.error, want, what);
    assert.deepEqual(await names(), now, what);
  };
  await refused("signed by the new key itself", /isn't one of the owner's/, await p.spare(spare, spare), ["main 0"]);
  await refused("the main key once more", /That is your main key/, await p.spare(main, main), ["main 0"]);
  await refused("another key than the card's", /the key isn't the one that the card names/, await p.does(main, { do: "take the spare", key: spare.name, instead: null }, p.keyOf(third)), ["main 0"]);
  await refused("in place of one that isn't there", /The spare isn't the one that the card names any more/, await p.spare(main, spare, third.name), ["main 0"]);
  assert.equal((await p.spare(main, spare)).status, 200);
  assert.deepEqual(await names(), ["main 0", "spare 1"]);
  assert.equal((await p.status(main)).keys[1].signed, null, "it hasn't signed anything yet");
  await p.open(spare);
  assert.notEqual((await p.status(main)).keys[1].signed, null);
  await refused("a third beside them", /The spare isn't the one that the card names any more/, await p.spare(main, third), ["main 0", "spare 1"]);
  await refused("brought in by the spare", /Only your main key can change the spare/, await p.spare(spare, third, spare.name), ["main 0", "spare 1"]);
  // Two approvals of the main key's, one of them taken back by the spare, and one of the spare's.
  const door = await p.door(main), records: any[] = [];
  for (const [who, target] of [[main, "one"], [main, "two"], [spare, "three"]] as const) {
    p.clock.t += 1;
    records.push(await who.sign((await p.post("/card", approve({ target }))).body.card));
    assert.equal((await p.post("/sign", { record: records.at(-1) })).status, 200);
  }
  const live = async () => (await p.status(main)).live.map((x: any) => `${/Target: (.*)/.exec(x.card)![1]} ${x.key}`);
  await p.does(spare, { do: "take back", numbers: [(await p.status(main)).live[0].number] });
  assert.deepEqual(await live(), ["two main", "three spare"]);
  assert.equal((await p.spare(main, third, spare.name)).status, 200);
  assert.deepEqual(await names(), ["main 0", "spare 2"]);
  assert.deepEqual(await live(), ["two main"], "what the old spare approved went with it");
  // The gates may not know the old spare any more, and then its revocation counts for nothing there. Here it still does.
  assert.deepEqual((await p.get(door)).body.approvals.map((r: any) => /Target: (.*)/.exec(r.card)?.[1]), ["two", undefined]);
  assert.match((await p.post("/sign", { record: records[2] })).body.error, /isn't one of the owner's/);
  assert.match((await p.post("/sign", { record: records[0] })).body.error, /this approval was taken back/);
  assert.deepEqual(await live(), ["two main"], "nothing that was taken back comes again");
  assert.equal((await p.does(spare, { do: "open the page" })).status, 400);
});

test("an approval or a revocation is something that the spare has signed, too", async () => {
  for (const wish of ["approve", "take back"]) {
    const p = await ready();
    await p.does(p.main, approve());
    const [a] = (await p.status(p.main)).live;
    assert.equal((await p.does(p.spare, wish === "approve" ? approve() : { do: "take back", numbers: [a.number] })).status, 200);
    const k = (await p.status(p.main)).keys[1];
    assert.deepEqual([k.signed, k.syncs], [new Date(p.clock.t).toISOString(), true], wish);
  }
});

// ---------- whatever is sent ----------

test("whatever is sent gets a plain answer, never a crash, and changes nothing", async () => {
  const p = await ready(), before = structuredClone(p.state.kept);
  const json = { "content-type": "application/json" }, raw = (path: string, body: string, headers: Record<string, string> = json, method = "POST") => p.send(new Request(PAGE + path, { method, headers, body }));
  assert.equal((await raw("/sign", "{}", { "content-type": "text/plain" })).status, 415);
  assert.equal((await raw("/sign", "{}", { "content-type": "application/x-www-form-urlencoded" })).status, 415);
  assert.equal((await raw("/sign", "{", json)).status, 400);
  assert.equal((await raw("/sign", JSON.stringify({ record: "x".repeat(65_536) }))).status, 413);
  for (const path of ["/", "/pubkey", "/approvals/x", "/keys", "/gates", "/sign/", "/Sign"]) assert.equal((await raw(path, "{}")).status, 404, path);
  assert.equal((await raw("/sign", "{}", json, "PUT")).status, 404);
  for (const path of ["/sign", "/card", "/status", "/token", "/keys", "/x", "/.env"]) assert.equal((await p.get(path)).status, 404, path);
  const odd = [null, 1, "x", [], {}, { record: null }, { record: 1 }, { record: {} }, { record: { card: null } }, { record: { card: [] } }, { record: { card: PAGE_CARD } }, { record: { card: `${PAGE_CARD}\n` } }, { record: { card: `${PAGE_CARD}\nDo: take the first key` } }, { record: { card: pageCard(PLAIN) } }, { record: { card: pageCard({ ...PLAIN, made: new Date(p.clock.t).toISOString() }), signature: null } }, { record: { card: pageCard(PLAIN), signature: { key: p.main.name } } }, { record: { card: S.approvalCard({ ...ASKED, made: PLAIN.made, ends: "2026-12-30T20:00:00.000Z", number: PLAIN.number }), signature: 7 } }, { page: "https://approvals.example.net", setup_token: "" }, { do: { toString: 1 } }, { do: "approve", asked: { length: 1 }, hours: 1 }, { pass: { a: 1 } }, { token: { a: 1 } }];
  for (const path of ["/sign", "/card", "/status", "/token"]) for (const body of odd) {
    const r = await p.post(path, body);
    assert.ok(r.status >= 400 && r.status < 500 && typeof r.body.error === "string" && r.body.error.length < 400, `${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  assert.deepEqual(p.state.kept, before);
});

test("a sender can't name the page, the token that is set, or the store's own fields", async () => {
  const p = await begin(), main = await phone();
  const r = await p.does(main, { do: "take the first key", key: main.name }, { token: "x".repeat(40), setup_token: "x".repeat(40), page: PAGE, ...p.keyOf(main) });
  assert.deepEqual([r.status, p.state.kept.size], [401, 0]);
  const elsewhere = "https://approvals.example.net", there = await p.post("/card", { do: "take the first key", key: main.name, page: PAGE }, elsewhere);
  assert.match(there.body.card, /Page: https:\/\/approvals\.example\.net\n/);
  const here = await p.post("/card", { do: "take the first key", key: main.name });
  for (const c of [there, here]) assert.equal((await p.post("/sign", { record: await main.sign(c.body.card), page: PAGE, token: TOKEN, ...p.keyOf(main) }, elsewhere)).status, 400);
  assert.equal(p.state.kept.size, 0);
});

test("a store that fails is said so, and nothing is half done", async () => {
  const p = await ready(), door = await p.door(p.main), wishes = [approve(), { do: "freeze" }, { do: "open the page" }, { do: "make a new address for the gates" }];
  const before = structuredClone(p.state.kept);
  p.state.broken = true;
  for (const wish of wishes) {
    const r = await p.does(p.main, wish);
    assert.deepEqual([r.status, r.body], [503, { error: "The page's store didn't answer (the disk is full). Press the same button again: nothing is done twice." }], wish.do);
  }
  assert.deepEqual(p.state.kept, before);
  p.state.broken = false;
  for (const wish of wishes.slice(0, 1)) assert.equal((await p.does(p.main, wish)).status, 200);
  assert.equal((await p.get(door)).body.approvals.length, 1);
});

test("the same thing sent twice at the same moment is done once", async () => {
  const p = await ready(), door = await p.door(p.main);
  const record = await p.main.sign((await p.post("/card", approve())).body.card), freeze = await p.main.sign((await p.post("/card", { do: "freeze" })).body.card);
  const answers = await Promise.all([1, 2, 3].map(() => p.post("/sign", { record })));
  assert.deepEqual(answers.map((r) => !!r.body.again), [false, true, true]);
  assert.equal((await p.get(door)).body.approvals.length, 1);
  assert.deepEqual((await Promise.all([1, 2, 3].map(() => p.post("/sign", { record: freeze })))).map((r) => r.status), [200, 409, 409]);
  const q = await begin(), two = await Promise.all([phone(), phone()]);
  assert.deepEqual((await Promise.all(two.map((x) => q.first(x)))).map((r) => r.status).sort(), [200, 401], "one first key");
});

// ---------- the page's code ----------

test("nothing in the page's code can sign, and it reads one setting", () => {
  const dir = new URL("../approvals-page/", import.meta.url), files = readdirSync(new URL("src/", dir)).filter((f) => !f.endsWith(".d.mts"));
  assert.deepEqual(files.sort(), ["cards.ts", "index.ts", "owner-signature.mjs", "page.ts", "store.ts"]);
  const code = files.map((f) => readFileSync(new URL(`src/${f}`, dir), "utf8")).join("\n").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  assert.doesNotMatch(code, /generateKey|subtle\.sign|deriveKey|pkcs8|jwk|node:crypto/i);
  assert.deepEqual([...code.matchAll(/importKey\([^)]*\)/g)].map(([x]) => x), ['importKey("spki", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])']);
  assert.deepEqual([...new Set([...code.matchAll(/\benv\.(\w+)/g)].map((m) => m[1]))].sort(), ["SETUP_TOKEN", "STORE"]);
  assert.doesNotMatch(code, /\bprocess\b|console\.|OWNER_TOKEN|\beval\b|innerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|document\.cookie|https?:\/\/(?!\$|store\/|approvals|"|`| )/);
  const settings = JSON.parse(readFileSync(new URL("wrangler.jsonc", dir), "utf8").replace(/^\s*\/\/.*$/gm, ""));
  assert.deepEqual(settings, { name: "approvals-page", main: "src/index.ts", compatibility_date: "2026-10-01", workers_dev: true, preview_urls: false, durable_objects: { bindings: [{ name: "STORE", class_name: "ApprovalsStore" }] }, migrations: [{ tag: "v1", new_sqlite_classes: ["ApprovalsStore"] }] });
});

test("the page comes over https only, shows in no other page's frame, and runs its own script only", async () => {
  const p = await begin(), marks = new Set<string>();
  for (let i = 0; i < 3; i++) {
    const r = await p.get("/"), rules = r.headers.get("content-security-policy")!, [, mark] = /script-src 'nonce-([0-9a-f]{32})'/.exec(rules)!;
    marks.add(mark);
    assert.equal(rules, `default-src 'none'; script-src 'nonce-${mark}'; style-src 'nonce-${mark}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`);
    assert.equal(r.body, HTML.replace("<script>", `<script nonce="${mark}">`).replace("<style>", `<style nonce="${mark}">`));
    assert.deepEqual(["x-frame-options", "cache-control", "referrer-policy", "x-content-type-options", "cross-origin-opener-policy"].map((h) => r.headers.get(h)), ["DENY", "no-store", "no-referrer", "nosniff", "same-origin"]);
  }
  assert.equal(marks.size, 3);
  assert.deepEqual([HTML.split("<script").length, HTML.split("<style").length], [2, 2]);
  assert.doesNotMatch(HTML.split("<script>")[0], /\son\w+=|style="|javascript:|src=|href=/);
  const plain = await p.send(new Request("http://approvals.example.org/"));
  assert.deepEqual([plain.status, plain.headers.get("location")], [308, "https://approvals.example.org/"]);
  for (const path of ["/pubkey", "/approvals/aaaa-aaaa-aaaa"]) assert.equal((await p.send(new Request(`http://approvals.example.org${path}`))).status, 403, path);
  assert.equal((await p.post("/card", { do: "freeze" }, "http://approvals.example.org")).status, 403);
  assert.equal((await page.fetch(new Request(`${PAGE}/`), p.env)).status, 200);
  const card = await (page.fetch as any)(new Request(`${PAGE}/card`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"do":"freeze"}' }), p.env, { waitUntil() {} });
  const made = Date.parse((readPageCard((await card.json()).card)).made);
  assert.ok(Math.abs(Date.now() - made) < MINUTE, "the clock is the runtime's own, whatever else it hands over");
});

// ---------- the page's script, on a stand-in for a browser ----------

class El {
  tag: string;
  kids: (El | string)[] = [];
  up: El | null = null;
  id = "";
  value = "";
  className = "";
  hidden = false;
  disabled = false;
  open = false;
  onclick: (() => void) | null = null;
  onchange: (() => void) | null = null;
  constructor(tag: string) {
    this.tag = tag;
  }
  get textContent(): string {
    return this.kids.map((k) => (typeof k === "string" ? k : k.textContent)).join("");
  }
  set textContent(t: string) {
    this.kids = t === "" ? [] : [String(t)];
  }
  private place(at: number, all: (El | string)[]) {
    for (const x of all) if (x instanceof El) (x.up && (x.up.kids = x.up.kids.filter((k) => k !== x)), (x.up = this));
    this.kids.splice(at, 0, ...all);
  }
  append(...all: (El | string)[]) { this.place(this.kids.length, all); }
  prepend(...all: (El | string)[]) { this.place(0, all); }
  replaceChildren(...all: (El | string)[]) { this.kids = []; this.place(0, all); }
  before(x: El) { x.up!.kids = x.up!.kids.filter((k) => k !== x); x.up = null; this.up!.place(this.up!.kids.indexOf(this), [x]); }
  after(x: El) { x.up!.kids = x.up!.kids.filter((k) => k !== x); x.up = null; this.up!.place(this.up!.kids.indexOf(this) + 1, [x]); }
  focus() {}
  get all(): El[] { return this.kids.flatMap((k) => (typeof k === "string" ? [] : [k, ...k.all])); }
  /** What a person sees of it. */
  get seen(): string { return this.hidden ? "" : this.kids.map((k) => (typeof k === "string" ? k : k.seen)).join(" "); }
}

/** Opens the page as `address` on a device that holds these keys. `p`: what begin() gave, the page's own server. */
async function browse(p: any, phones: Phone[], address = `${PAGE}/`, able = true) {
  const root = new El("body");
  let at = root;
  for (const [, end, tag, rest, words] of HTML.split("<body>")[1].split("<script>")[0].matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
    if (words !== undefined) at.append(words.replace(/&#10;/g, "\n"));
    else if (end) (assert.equal(at.tag, tag, "a tag closed out of turn"), (at = at.up!));
    else {
      const el = new El(tag);
      el.id = /\sid="([^"]*)"/.exec(rest)?.[1] ?? "";
      el.value = /\svalue="([^"]*)"/.exec(rest)?.[1] ?? "";
      el.hidden = /\shidden\b/.test(rest);
      at.append(el);
      if (/\sselected\b/.test(rest)) at.value = el.value;
      if (tag !== "input") at = el;
    }
  }
  assert.equal(at, root, "every tag is closed");
  const url = new URL(address), location = { host: url.host, hostname: url.hostname, origin: url.origin, hash: url.hash }, heard: Record<string, () => void> = {};
  const $ = (id: string) => root.all.find((e) => e.id === id) ?? assert.fail(`the page has no "${id}"`);
  const ticks: (() => Promise<void>)[] = [], rests: (() => void)[] = [], net = { lose: false, quiet: false, slow: false, rested: 0 }, sent: { path: string; body: any }[] = [], asked: any[] = [], out: string[] = [];
  const buttons = () => root.all.filter((e) => e.tag === "button");
  const no = (name: string) => Object.assign(new Error("the browser's own words"), { name });
  const document = {
    hidden: false,
    getElementById: $,
    createElement: (tag: string) => new El(tag),
    querySelectorAll: (what: string) => (what === "button" ? buttons() : what === "main>*" ? root.all.filter((e) => e.up?.tag === "main") : assert.fail(what)),
    addEventListener: (what: string, f: () => void) => (heard[what] = f),
  };
  const fetch = async (path: string, init: any) => {
    if (init.body) sent.push({ path, body: JSON.parse(init.body) });
    assert.ok(net.quiet || buttons().every((b) => b.disabled), "every button is off while a request is out");
    const r = await p.send(new Request(url.origin + path, init));
    if (net.lose) throw ((net.lose = false), new TypeError("Failed to fetch"));
    return { status: r.status, json: async () => r.body };
  };
  const credentials = {
    get: async ({ publicKey: q }: any) => {
      asked.push({ what: "get", ...q });
      const who = phones.find((x) => q.allowCredentials.some((c: any) => S.toText(c.id) === idOf(x)));
      if (!who) throw no("NotAllowedError");
      const a = await who.answer(S.toText(new Uint8Array(q.challenge)), { client: { origin: url.origin }, host: q.rpId });
      return { rawId: S.toBytes(idOf(who)).buffer, response: { authenticatorData: S.toBytes(a.authenticator_data).buffer, clientDataJSON: S.toBytes(a.client_data).buffer, signature: S.toBytes(a.signature).buffer } };
    },
    create: async ({ publicKey: q }: any) => {
      asked.push({ what: "create", ...q });
      if (phones.some((x) => q.excludeCredentials.some((c: any) => S.toText(c.id) === idOf(x)))) throw no("InvalidStateError");
      const made = await phone();
      phones.push(made);
      return { rawId: S.toBytes(idOf(made)).buffer, response: { getPublicKey: () => made.spki.buffer } };
    },
  };
  const world: Record<string, unknown> = {
    document, location, fetch, setInterval: (f: () => Promise<void>, ms: number) => (assert.equal(ms, 5000), ticks.push(f)),
    setTimeout: (f: () => void, ms: number) => (assert.equal(ms, 1000), net.rested++, net.slow ? rests.push(f) : setImmediate(f)), window: able ? { PublicKeyCredential: true } : {}, scrollTo: () => {}, addEventListener: document.addEventListener,
    history: { replaceState: (_a: unknown, _b: string, path: string) => ((location.hash = ""), out.push(path)) },
    navigator: { credentials, clipboard: { writeText: async (t: string) => void out.push(t) } },
  };
  const done = new Function(...Object.keys(world), `${HTML.split("<script>")[1].split("</script>")[0]};return ()=>busy`)(...Object.values(world)) as () => boolean;
  const settle = async () => { do await new Promise((r) => setImmediate(r)); while (done()); };
  await settle();
  const press = async (x: string | El) => {
    const b = typeof x === "string" ? $(x) : x;
    assert.ok(!b.disabled && b.onclick, `the button ${b.id || b.textContent} can be pressed`);
    for (let e: El | null = b; e; e = e.up) assert.ok(!e.hidden, `the button ${b.id || b.textContent} can be seen`);
    b.onclick();
    await settle();
  };
  return {
    $, press, sent, asked, out, net, phones, settle, document, rests, buttons,
    type: (id: string, v: string) => void ($(id).value = v),
    choose: async (id: string, v: string) => (($(id).value = v), $(id).onchange!(), settle()),
    link: async (hash: string) => ((location.hash = hash), heard.hashchange(), settle()),
    back: async () => (heard.visibilitychange(), settle()),
    /** Five seconds go by. */
    tick: async () => ((net.quiet = true), await Promise.all(ticks.map((f) => f())), (net.quiet = false), settle()),
    parts: () => root.all.filter((e) => e.up?.tag === "main" && !e.hidden).map((e) => e.id).join(" "),
    bar: () => [$("say").textContent, $("say").className],
    card: () => $("text").textContent,
    row: (i: number) => $("list").all.filter((e) => e.className === "row")[i],
  };
}
const SHUT = "ask now stop device lost limits", OPEN = "ask now stop keys gates limits", UNFINISHED = "keys ask now stop gates limits", ASK_LINK = (a: S.Asked = ASKED) => `#ask=${encodeURIComponent(S.askText(a))}`;

/** A page set up by its own script: the owner's phone and a second device, both with their keys. */
async function walked() {
  const p = await begin(), a = await browse(p, []);
  a.type("token", TOKEN);
  await a.press("try");
  await a.press("make");
  await a.press("sign");
  const c = await browse(p, []);
  await c.press("offer");
  a.type("other", c.$("made").textContent);
  await a.press("take");
  await a.press("sign");
  await c.press("open");
  await c.press("sign");
  return { p, c };
}

test("the page's script: from nothing to a key, a spare and a spare that has signed", async () => {
  const p = await begin(), a = await browse(p, []);
  assert.deepEqual([a.parts(), a.$("second").hidden, a.$("host").textContent], ["begin", true, "approvals.example.org"]);
  a.type("token", "x".repeat(40));
  await a.press("try");
  assert.deepEqual([a.bar(), a.$("second").hidden, a.asked.length], [["Refused: That isn't the setup token.", "no"], true, 0], "no key is made for a wrong token");
  a.type("token", TOKEN);
  await a.press("try");
  assert.deepEqual([a.$("first").hidden, a.$("second").hidden, a.bar()], [true, false, ["", ""]]);
  await a.press("make");
  assert.deepEqual([a.parts(), a.$("long").hidden, readPageCard(a.card()).do], ["card", true, "take the first key"]);
  await a.press("drop");
  assert.deepEqual([a.parts(), a.bar()[0]], ["begin", "Nothing was signed."]);
  await a.press("make");
  assert.equal(a.phones.length, 1, "the key that was made is used, not a second one");
  await a.press("sign");
  assert.deepEqual([a.parts(), a.bar(), a.$("change").open, a.$("test").hidden], [UNFINISHED, ["This page has your key now. Next: a spare.", "ok"], true, true]);
  assert.match(a.$("mine").seen, /Setup isn't finished: there is no spare yet\./);
  const main = a.phones[0], create = a.asked[0], get = a.asked[1];
  assert.deepEqual([create.what, create.rp.id, create.pubKeyCredParams, create.authenticatorSelection.userVerification, create.excludeCredentials, create.challenge.length, create.user.id.length], ["create", "approvals.example.org", [{ type: "public-key", alg: -7 }], "required", [], 32, 16]);
  assert.deepEqual([get.what, get.rpId, get.userVerification, get.allowCredentials.map((c: any) => S.toText(c.id))], ["get", "approvals.example.org", "required", [idOf(main)]]);

  // The other device: one with the main key on it (the same account) can't make the spare.
  const same = await browse(p, [main]);
  assert.equal(same.parts(), SHUT);
  await same.press("offer");
  assert.deepEqual(same.bar(), ["The device that you chose already holds one of your keys. Take one with another Apple or Google account, or another security key.", "no"]);
  const b = await browse(p, []);
  await b.press("offer");
  const offered = b.$("made").textContent, spare = b.phones[0], five = spare.name.slice(0, 20).replace(/(.{4})(?=.)/g, "$1 ");
  assert.equal(offered, `spare-key:${spare.key}.${idOf(spare)}`);
  assert.equal(b.$("groups").textContent, `Your phone has to show the same five groups: ${five}`);
  await b.press("send");
  assert.equal(b.out.at(-1), offered);
  for (const text of ["", "spare-key:", offered.slice(10), `${offered} x`, offered.replace(".", "")]) {
    a.type("other", text);
    await a.press("take");
    assert.deepEqual([a.parts(), a.bar()[1]], [UNFINISHED, "no"], text);
  }
  a.type("other", `\n ${offered}\n`);
  await a.press("take");
  assert.match(a.$("lead").textContent, new RegExp(`the same five groups: ${five}\\. If it doesn't, don't sign\\.`));
  assert.deepEqual([readPageCard(a.card()).do, (readPageCard(a.card()) as any).key], ["take the spare", spare.name]);
  await a.press("sign");
  assert.deepEqual([a.parts(), a.bar()[1], a.$("test").hidden, a.$("change").open, a.$("other").value], [UNFINISHED, "ok", false, false, ""]);
  assert.match(a.$("mine").seen, /Setup isn't finished: the spare has to sign something once\./);
  assert.deepEqual(a.asked.at(-1).allowCredentials.map((c: any) => S.toText(c.id)), [idOf(main)], "only the main key is asked for");
  const looks = () => a.sent.filter((x) => x.path === "/status").length, before = looks();
  await a.tick();
  assert.deepEqual([looks() - before, a.$("test").hidden], [1, false], "the phone looks whether the spare has signed: not yet");
  await a.press("test");
  assert.deepEqual([a.$("title").textContent, a.$("sign").textContent], ["Try the spare", "Sign with the spare"]);
  await a.tick();
  assert.deepEqual([looks() - before, a.parts()], [1, "card"], "never while a card is on the screen");
  await a.press("sign");
  assert.deepEqual([a.parts(), a.bar()], ["card", ["Nothing was signed: your phone's question was closed, it ran out of time, or this device has none of your keys.", "no"]], "the spare isn't on this phone");
  await a.press("drop");
  await b.press("open");
  await b.press("sign");
  assert.deepEqual([b.parts(), b.bar()], [OPEN, ["Open for 15 minutes.", "ok"]]);
  assert.ok(!b.$("mine").seen.includes("Setup isn't finished"));
  await a.tick();
  assert.deepEqual([a.parts(), a.$("test").hidden, a.bar()], [OPEN, true, ["The spare has signed. Setup is finished.", "ok"]]);
  const named = (k: Phone) => k.name.slice(0, 20).replace(/(.{4})(?=.)/g, "$1 ");
  assert.deepEqual(a.$("mine").all.filter((e) => e.tag === "b").map((e) => e.textContent), [`Your key: ${named(main)}`, `Your spare: ${named(spare)}`]);
  await a.tick();
  assert.equal(looks(), before + 3, "and then it stops looking");
  const third = await phone();
  a.type("other", `spare-key:${third.key}.${idOf(third)}`);
  await a.press("take");
  assert.deepEqual([(readPageCard(a.card()) as any).instead, a.$("sign").textContent], [spare.name, "Sign with my key"]);
  await a.press("sign");
  assert.deepEqual(a.asked.at(-1).allowCredentials.map((c: any) => S.toText(c.id)), [idOf(main)], "the old spare isn't asked");
  assert.deepEqual((await p.get("/pubkey")).body.keys.map((k: any) => k.name), [main.name, third.name]);
  await a.press("stick");
  assert.deepEqual(a.bar()[1], "no", "the stand-in phone has the main key itself");
  assert.deepEqual([a.asked.at(-1).authenticatorSelection.authenticatorAttachment, a.asked.at(-1).excludeCredentials.map((c: any) => S.toText(c.id))], ["cross-platform", [idOf(main), idOf(third)]]);
});

test("the page's script: what is signed is the very text on the screen, asked for by a link or by hand", async () => {
  const { p, c } = await walked(), a = await browse(p, c.phones, `${PAGE}/${ASK_LINK()}`);
  assert.deepEqual([a.parts(), a.$("title").textContent, a.$("long").hidden, a.out], ["card", "publish npm:my-app@1.2.0", false, ["/"]], "the link's text leaves the address");
  assert.match(a.$("lead").textContent, /^You approve this once, for builder, until .+, your time\.$/);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([a.parts(), a.asked.length], ["card", 0], "and nothing more happens by itself");
  await a.back();
  assert.equal(a.parts(), "card", "a card stays when its owner looks away and comes back");
  const shown = S.readCard(a.card()) as any;
  assert.equal(Date.parse(shown.ends) - Date.parse(shown.made), HOUR);
  await a.choose("hours", "4");
  const four = S.readCard(a.card()) as any;
  assert.deepEqual([Date.parse(four.ends) - Date.parse(four.made), a.parts()], [4 * HOUR, "card"]);
  assert.equal(a.$("text").all.length, 2 * a.card().split("\n").length, "a label and a value for each line, as text");
  const text = a.card();
  await a.press("sign");
  assert.deepEqual(new Uint8Array(a.asked[0].challenge), await S.cardChallenge(text));
  const last = a.sent.at(-1)!;
  assert.deepEqual([a.asked.length, last.path, last.body.record.card, Object.keys(last.body)], [1, "/sign", text, ["record"]]);
  assert.deepEqual([a.parts(), a.bar()[1], a.$("asked").value], [SHUT, "ok", ""]);
  assert.match(a.bar()[0], /^Signed\. builder may do this once until .+: publish npm:my-app@1\.2\.0\.$/);
  // By hand, and a second link while the page is open.
  p.clock.t += 1;
  a.type("asked", S.askText({ ...ASKED, target: "two" }));
  await a.press("show");
  assert.equal(a.$("title").textContent, "publish two");
  await a.link(ASK_LINK({ ...ASKED, target: "three" }));
  assert.equal(a.$("title").textContent, "publish three");
  const three = S.readCard(a.card()) as any;
  assert.equal(Date.parse(three.ends) - Date.parse(three.made), HOUR, "each approval begins at one hour again");
  await a.press("sign");
  await a.press("open");
  await a.press("sign");
  assert.equal(a.parts(), OPEN);
  assert.match(a.row(0).seen, /publish npm:my-app@1\.2\.0 .*For builder, until .+, signed with the spare key\./);
  assert.ok(a.row(0).textContent.includes(text));
  assert.match(a.row(1).seen, /publish three/);
  // One taken back, then all of them.
  await a.press(a.row(0).all.find((e) => e.textContent === "Take it back")!);
  assert.deepEqual([a.$("title").textContent, S.readCard(a.card())], ["Take this approval back", { kind: "revocation", made: new Date(p.clock.t).toISOString(), numbers: [four.number] }]);
  assert.match(a.$("lead").textContent, /^publish npm:my-app@1\.2\.0, for builder\. From then on/);
  await a.press("sign");
  assert.deepEqual([a.bar(), a.$("none").hidden], [["Taken back.", "ok"], true]);
  await a.link(ASK_LINK({ ...ASKED, target: "four" }));
  await a.press("sign");
  await a.press("none");
  assert.equal(a.$("title").textContent, "Take 2 approvals back");
  await a.press("sign");
  assert.match(a.$("state").textContent, /^Nothing\./);
  // More of them than one card takes.
  for (let i = 0; i < 201; i++) {
    const n = i.toString(16).padStart(32, "0"), card = S.approvalCard({ ...ASKED, made: new Date(p.clock.t).toISOString(), ends: new Date(p.clock.t + HOUR).toISOString(), number: n });
    p.state.kept.set(`a:x:${n}`, { record: { card, signature: {} }, key: c.phones[0].name, number: n, ends: p.clock.t + HOUR });
  }
  await a.back();
  await a.press("none");
  await a.press("sign");
  assert.equal(a.$("list").all.filter((e) => e.className === "row").length, 1);
});

test("the page's script: a new card stands there for a second before a button answers", async () => {
  const { p, c } = await walked(), a = await browse(p, c.phones);
  a.type("asked", S.askText(ASKED));
  a.net.slow = true;
  a.$("show").onclick!();
  for (let i = 0; !a.rests.length && i < 100_000; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual([a.parts(), a.rests.length, a.buttons().every((b) => b.disabled)], ["card", 1, true]);
  // The second tap lands on the card, and so does a hasty choice of the time: neither counts, and the choice goes back to what the card says.
  a.$("sign").onclick!();
  a.$("drop").onclick!();
  a.$("hours").value = "24";
  a.$("hours").onchange!();
  assert.equal(a.parts(), "card");
  a.net.slow = false;
  a.rests[0]();
  await a.settle();
  assert.deepEqual([a.parts(), a.$("hours").value, a.buttons().some((b) => b.disabled)], ["card", "1", false]);
  assert.deepEqual([a.asked.length, a.sent.filter((x) => x.path === "/sign").length, a.sent.filter((x) => x.path === "/card").length], [0, 0, 1]);
  await a.press("sign");
  assert.match(a.bar()[0], /^Signed\. /);
  assert.equal(a.net.rested, 1, "only after a new card");
  // The same while the phone's question is open. This device has none of the keys, so nothing is signed and the card stays.
  const b = await browse(p, [], `${PAGE}/${ASK_LINK({ ...ASKED, target: "next" })}`);
  b.$("sign").onclick!();
  b.$("hours").value = "24";
  b.$("hours").onchange!();
  await b.settle();
  assert.deepEqual([b.parts(), b.$("hours").value, b.bar()[1], b.asked.length], ["card", "1", "no", 1]);
});

test("the page's script: the choice of the time says what the card says, and each question begins at one hour", async () => {
  const { p, c } = await walked(), a = await browse(p, c.phones, `${PAGE}/${ASK_LINK()}`), lasts = () => { const k = S.readCard(a.card()) as any; return (Date.parse(k.ends) - Date.parse(k.made)) / HOUR; };
  await a.choose("hours", "24");
  assert.deepEqual([lasts(), a.$("hours").value], [24, "24"]);
  // The new card didn't come: the choice goes back to what the card says, and so do two choices in a row on a slow line.
  a.net.lose = true;
  await a.choose("hours", "0.25");
  assert.deepEqual([lasts(), a.$("hours").value, a.bar()[1]], [24, "24", "no"]);
  a.$("hours").value = "4";
  a.$("hours").onchange!();
  await a.choose("hours", "0.25");
  assert.deepEqual([lasts(), a.$("hours").value], [4, "4"]);
  await a.link(ASK_LINK({ ...ASKED, target: "next" }));
  assert.deepEqual([lasts(), a.$("hours").value], [1, "1"], "a question that comes by a link");
  await a.choose("hours", "24");
  await a.press("drop");
  a.type("asked", S.askText(ASKED));
  await a.press("show");
  assert.deepEqual([lasts(), a.$("hours").value], [1, "1"], "after Don't sign");
  // Signed for a day, and then the line broke before the page could look again.
  await a.choose("hours", "24");
  const real = p.send;
  p.send = async (r: Request) => {
    if (!r.url.endsWith("/pubkey")) return real(r);
    p.send = real;
    throw new TypeError("Failed to fetch");
  };
  await a.press("sign");
  assert.deepEqual([a.bar()[1], a.parts(), p.send === real], ["ok", SHUT, true]);
  a.type("asked", S.askText({ ...ASKED, target: "later" }));
  await a.press("show");
  assert.deepEqual([lasts(), a.$("hours").value], [1, "1"], "after a signature");
});

test("the page's script: a link leads to an approval's card and to nothing else", async () => {
  const { p, c } = await walked();
  for (const hash of ["#ask=Do%3A%20freeze", `#ask=${encodeURIComponent(pageCard({ ...PLAIN, do: "take the spare", key: "a1".repeat(32), instead: null }))}`, "#ask=%", "#ask=<img src=x>", `#spare-key:${c.phones[0].key}.x`, "#freeze", "#sign", "#ask="]) {
    const a = await browse(p, c.phones, `${PAGE}/${hash}`);
    assert.equal(a.parts(), SHUT, hash);
    assert.deepEqual([a.asked.length, a.sent.filter((x) => x.path !== "/card").length], [0, 0], hash);
    assert.equal(a.bar()[1], /^#ask=./.test(hash) ? "no" : "", hash);
  }
  const fresh = await browse(await begin(), [], `${PAGE}/${ASK_LINK()}`);
  assert.equal(fresh.parts(), "begin", "nor on a page without a key");
});

test("the page's script: an answer that got lost, a refusal, a page gone cold", async () => {
  // Lost at the very first signature: the page has the key, and shows it.
  const q = await begin(), b = await browse(q, []);
  b.type("token", TOKEN);
  await b.press("try");
  await b.press("make");
  b.net.lose = true;
  await b.press("sign");
  assert.deepEqual([b.parts(), b.bar()[1]], ["card", "no"]);
  await b.press("sign");
  assert.deepEqual([b.parts(), b.bar()], [SHUT, ["This page has your key already: only the answer got lost. Next: a spare.", "ok"]]);
  await b.press("open");
  await b.press("sign");
  assert.equal(b.parts(), UNFINISHED);

  const { p, c } = await walked(), a = await browse(p, c.phones, `${PAGE}/${ASK_LINK()}`);
  a.net.lose = true;
  await a.press("sign");
  assert.deepEqual([a.parts(), a.bar()], ["card", ["No answer. Look at your connection, then press the same button again: nothing is done twice.", "no"]]);
  await a.press("sign");
  const signs = a.sent.filter((x) => x.path === "/sign");
  assert.deepEqual([a.asked.length, signs.length, signs[0].body], [1, 2, signs[1].body], "the same record goes out again, and the phone isn't asked twice");
  assert.match(a.bar()[0], /^It was signed before\. builder may do this once until/);
  // Refused: the reason stays on the screen, above a card with a new number.
  await a.press("freeze");
  assert.deepEqual([a.$("title").textContent, readPageCard(a.card()).do], ["Freeze everything", "freeze"]);
  await a.press("sign");
  assert.match(a.$("state").textContent, /^FROZEN since .+: no gate gets an approval\. Your key opens the list, for 15 minutes\.$/, "seen without a key");
  await a.link(ASK_LINK());
  const before = a.card();
  await a.press("sign");
  assert.deepEqual([a.parts(), a.bar()], ["card", ["Refused: Nothing was approved: the page is frozen: lift the freeze first.", "no"]]);
  assert.notEqual((S.readCard(a.card()) as any).number, (S.readCard(before) as any).number);
  await a.press("drop");
  await a.press("open");
  await a.press("sign");
  assert.match(a.$("state").textContent, /^FROZEN since .+: no gate gets an approval\. When you lift the freeze, these count again\.$/);
  await a.press("lift");
  assert.equal(readPageCard(a.card()).do, "lift the freeze");
  await a.press("sign");
  assert.deepEqual([a.$("state").textContent, a.$("list").all.filter((e) => e.className === "row").length], ["", 1]);
  const address = a.$("address").textContent;
  await a.press("copy");
  assert.deepEqual([a.out.at(-1), (await p.get(address.slice(PAGE.length))).body.approvals.length], [address, 1]);
  await a.press("fresh");
  await a.press("sign");
  assert.notEqual(a.$("address").textContent, address);
  // After a quarter of an hour the list is shut again, and says so without an alarm.
  p.clock.t += 15 * MINUTE;
  await a.back();
  assert.deepEqual([a.parts(), a.$("list").kids.length, a.$("state").textContent], [SHUT, 0, "Your key opens the list, for 15 minutes."]);
  a.net.lose = true;
  await a.press("show");
  assert.equal(a.bar()[1], "no");
});

test("the page's script: signed, and no answer came: it is never called unsigned, and never signed twice", async () => {
  const { p, c } = await walked(), a = await browse(p, c.phones, `${PAGE}/`);
  // Signed, no answer, and then he turns away from it: by "Don't sign", by another link, by another time. Nobody tells him that nothing was signed.
  const LEFT = "You signed the last card, and no answer came: it may have been done all the same. Open your list and look.";
  const door = await p.door(c.phones[0]), listed = async () => (await p.get(door)).body.approvals.filter((x: any) => x.card.startsWith(S.APPROVAL)).length;
  for (const [away, where] of [[() => a.press("drop"), SHUT], [() => a.link(ASK_LINK({ ...ASKED, target: "another" })), "card"], [() => a.choose("hours", "4"), "card"]] as [() => Promise<unknown>, string][]) {
    const on = await listed();
    await a.link(ASK_LINK({ ...ASKED, target: `left-${where}-${on}` }));
    a.net.lose = true;
    await a.press("sign");
    await away();
    assert.deepEqual([await listed(), a.parts(), a.bar()], [on + 1, where, [LEFT, "no"]]);
    if (where === "card") await a.press("drop");
    assert.equal(a.bar()[0], where === "card" ? "Nothing was signed." : LEFT, "said once");
  }
  // The store says that it didn't answer, though it had done it: the same signature goes out again, never a second one.
  const real = p.send, was = await listed();
  await a.link(ASK_LINK({ ...ASKED, target: "cold" }));
  p.send = async (r: Request) => { const x = await real(r); return r.url.endsWith("/sign") ? ((p.send = real), { status: 503, body: { error: "The page's store didn't answer (x)." } }) : x; };
  const cold = a.card();
  await a.press("sign");
  assert.deepEqual([a.parts(), a.card(), a.bar()], ["card", cold, ["No clear answer: The page's store didn't answer (x).", "no"]]);
  await a.press("sign");
  assert.equal(await listed(), was + 1);
  assert.match(a.bar()[0], /^It was signed before\./);
});

test("the page's script: another address, or a browser without passkeys, and nothing can be pressed", async () => {
  const { p, c } = await walked(), other = await browse(p, c.phones, `https://approvals.example.net/${ASK_LINK()}`);
  assert.deepEqual([other.parts(), other.$("halt").textContent], ["notice", `Your keys work at ${PAGE} only. Open the page there.`]);
  const old = await browse(p, c.phones, `${PAGE}/${ASK_LINK()}`, false);
  assert.deepEqual([old.parts(), old.$("halt").textContent, old.sent.length], ["notice", "This browser can't use a passkey here. Open the page in Safari or Chrome itself.", 0]);
  // Both keys gone: the way to a new setup is on the page.
  const lost = await browse(p, []);
  await lost.press("anew");
  assert.deepEqual([lost.parts(), lost.$("first").hidden, lost.$("second").hidden], ["begin", false, true]);
  p.env.SETUP_TOKEN = "another-made-up-token-for-tests-only-2";
  lost.type("token", p.env.SETUP_TOKEN);
  await lost.press("try");
  await lost.press("make");
  await lost.press("sign");
  assert.deepEqual([lost.parts(), (await p.get("/pubkey")).body.keys.map((k: any) => k.name)], [UNFINISHED, [lost.phones[0].name]]);
});

// ---------- the guide ----------

test("the guide says what is on the page: its buttons, its sentences, and what it doesn't stop", () => {
  const here = (f: string) => readFileSync(new URL(`../approvals-page/${f}`, import.meta.url), "utf8");
  const guide = here("SETUP.md"), code = `${HTML}\n${here("src/store.ts")}\n${here("src/cards.ts")}`, words = HTML.split("<body>")[1].split("<script>")[0].replace(/<[^>]+>/g, "|");
  const buttons = new Set([...HTML.matchAll(/<button[^>]*>([^<]+)</g), ...HTML.matchAll(/(?:el\("button",|button:)"([^"]+)"/g)].map((m) => m[1]));
  const own = guide.slice(guide.indexOf("## D. "), guide.indexOf("## Take it off again")), card = readFileSync(new URL("../approvals-page/src/owner-signature.mjs", import.meta.url), "utf8");
  const tapped = [...own.matchAll(/\*\*([A-Z][^*]+?),?\*\*/g)].map((m) => m[1]).filter((x) => new RegExp(`(?:[Tt]ap|then) \\*\\*${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(own));
  assert.ok(new Set(tapped).size >= 13, `${new Set(tapped).size} buttons named`);
  for (const b of tapped) assert.ok(buttons.has(b), `the guide has a button "${b}", the page hasn't`);
  // Every sentence that the guide quotes, but for the gate's text in part F, the names of settings and Cloudflare's own words.
  const quoted = [...own.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].map((m) => m[1]).filter((x) => !["SETUP_TOKEN", "Would you like to continue?", "y", "Z", "deploy test-step-1", "Signed. agent may do this once until", "Passwords", "iCloud", "icloud.com/find", "android.com/find", "Google Password Manager"].includes(x));
  assert.ok(quoted.length >= 20, `${quoted.length} quoted`);
  for (const q of quoted) assert.ok(code.includes(q) || words.includes(q) || card.includes(q), `the guide quotes "${q}", the page never says it`);
  assert.ok(code.includes('"Signed. "') && code.includes('" may do this once until "'));
  // The guide's trial text makes a card.
  const trial = /```\n([\s\S]*?)```/.exec(own)![1], tried = S.readCard(makeCard({ do: "approve", asked: trial, hours: 1 }, PAGE, Date.now())) as any;
  assert.deepEqual([tried.step, tried.target, tried.file, tried.sha256, tried.seats], ["deploy", "test-step-1", null, null, ["agent"]]);
  // Every label that a card can have is explained.
  const told = guide.slice(guide.indexOf("## When an agent needs your yes"), guide.indexOf("## Later"));
  for (const label of ["Step", "Target", "File", "Size", "Version", "sha256", "For", "Policy", "Made", "Ends", "Number"]) assert.ok(card.includes(`\`${label}: `) && told.includes(`\`${label}\``), label);
  // What it doesn't stop: the same words in both places.
  const plain = (s: string) => s.replace(/<\/?b>|\*\*/g, "").trim(), onPage = [...HTML.matchAll(/<li>(.*?)<\/li>/g)].map((m) => plain(m[1]));
  const limits = guide.slice(guide.indexOf("## What it protects"), guide.indexOf("And three things to know")), inGuide = [...limits.matchAll(/^- (.*)$/gm)].map((m) => plain(m[1]));
  assert.equal(onPage.length, 12);
  assert.deepEqual(inGuide, onPage);
  // The front page's example is a card, and the numbers that it names are the code's.
  const front = here("README.md");
  assert.ok(S.readCard(/```\n([\s\S]*?)\n```/.exec(front)![1]));
  for (const f of readdirSync(new URL("../approvals-page/src/", import.meta.url))) assert.ok(!/[^\n -~]/.test(here(`src/${f}`)), `${f} has a character that no plain keyboard has`);
});

test("the page's folder can be handed out alone: its license is in it, the guide names what lies there, and nothing points out of it", () => {
  const here = (p: string) => new URL(`../${p}`, import.meta.url), text = (p: string) => readFileSync(here(p), "utf8");
  assert.equal(text("approvals-page/LICENSE"), text("LICENSE"), "the license's own text, whole");
  assert.match(text("approvals-page/src/owner-signature.mjs"), /^\/\/ SPDX-License-Identifier: MIT\n/, "the one file with other terms, which the front page names");
  // What a tool leaves behind (.wrangler, node_modules) isn't part of the folder.
  const there = readdirSync(here("approvals-page")).filter((n) => !n.startsWith(".") && n !== "node_modules");
  const says = /\*\*You see:\*\* (`src`.*)/.exec(text("approvals-page/SETUP.md"))![1];
  assert.deepEqual([...says.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(), there.sort());
  const files = ["README.md", "SETUP.md", "wrangler.jsonc", ...readdirSync(here("approvals-page/src")).map((n) => `src/${n}`)];
  assert.equal(files.length, 9);
  assert.match(text("approvals-page/README.md"), /\*\*The code\*\* is six files in `src\/`/);
  for (const f of files) assert.ok(!text(`approvals-page/${f}`).replace(".match(/../g)", "").includes("../"), `${f} points out of the folder`);
});
