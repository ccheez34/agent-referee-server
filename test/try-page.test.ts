// The try page's own script (web/try.html, served at GET /try), run as a visitor's browser would run it but with a small
// stand-in for the document: its requests go to the real routes (a fake AI answers), and what it shows is read back.
// Mostly the optional draft (the pre-judge): shown only while it's on, checked before use, and recorded in the receipt.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Gate } from "../src/gate.ts";
import { Health, _resetHealthCaches } from "../src/health.ts";
import { Ledger } from "../src/ledger.ts";
import { MatchRoom } from "../src/match.ts";
import { _clearSnapshots } from "../src/gateclient.ts";
import { canonicalJson } from "../src/logic.ts";
import { TRY_HTML, TRY_SCRIPT_HASHES } from "../src/try-page.ts";

let app: any = null;
let AR: any = null;
try {
  app = (await import("../src/index.ts")).default;
  AR = await import("agent-referee-client"); // the version the page pins (checked below)
} catch (e) {
  console.log(`try page tests skipped (dependencies not installed here): ${String((e as any)?.message ?? e).slice(0, 120)}`);
}
const t = app && AR ? test : test.skip;

const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
const keys = { SIGNING_KEY: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)), PUBLIC_KEY: b64((await crypto.subtle.exportKey("raw", kp.publicKey)) as ArrayBuffer) };
const sign = async (payload: any) => ({ payload, signature: b64(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, new TextEncoder().encode(canonicalJson(payload)))), algorithm: "Ed25519", public_key: keys.PUBLIC_KEY });
const mem = () => {
  const d = new Map<string, unknown>();
  return { storage: { async get(k: string) { return structuredClone(d.get(k)); }, async put(k: string, v: unknown) { d.set(k, structuredClone(v)); }, async delete(k: any) { for (const x of [k].flat()) d.delete(x); return true; }, async list(o: any = {}) { return new Map([...d].filter(([k]) => !o.prefix || k.startsWith(o.prefix))); }, async setAlarm() {}, async getAlarm() { return null; }, async deleteAlarm() {}, async transaction(f: any) { return f(this); } }, blockConcurrencyWhile: (f: any) => f() };
};
function ns<T extends { fetch(r: Request): Promise<Response> }>(make: () => T) {
  const objs = new Map<string, T>();
  return { idFromName: (x: string) => x, get: (id: string) => ({ fetch: async (u: string, i?: RequestInit) => { if (!objs.has(id)) objs.set(id, make()); return objs.get(id)!.fetch(new Request(u, i)); } }) };
}
function env(extra: Record<string, unknown> = {}) {
  _clearSnapshots();
  _resetHealthCaches();
  const e: any = {
    ...keys, PAY_TO: "0x0000000000000000000000000000000000000001", NETWORK: "base-sepolia", PAYMENTS_ENABLED: "false", STAGING: "true",
    FAKE_AI: "true", FAKE_AI_DELAY_MS: "1-5", ANTHROPIC_API_KEY: "fake", OPENROUTER_API_KEY: "fake",
    FREE_REVIEW_DAILY_BUDGET_USD: "3.00", PREJUDGE_ENABLED: "true",
    GATES: ns(() => new Gate(mem() as any)), HEALTH: ns(() => new Health(mem() as any)), ...extra,
  };
  e.LEDGER = ns(() => new Ledger(mem() as any, e));
  e.MATCHES = ns(() => new MatchRoom(mem() as any, e));
  return e;
}
const ctx = { waitUntil() {}, passThroughOnException() {} };

// ---------- the stand-in for a browser: elements by id, the ones written through innerHTML included ----------

const ADDRESS = "http://127.0.0.1:8787"; // a test address the page accepts in ?api=, so it reads this service's own key
const [, SCRIPT] = TRY_HTML.match(/<script type="module">([\s\S]*?)<\/script>/)!;
// A select starts on its first option, as in a browser.
const tagsOf = (html: string) => [...html.matchAll(/<([a-z0-9]+)\b([^>]*?)\sid="([^"]+)"([^>]*)>(?:\s*<option value="([^"]*)")?/g)].map((m) => ({ id: m[3], attrs: ` ${m[2]} ${m[4]} ${m[1] === "select" ? `value="${m[5]}"` : ""} ` }));
function open(e: any, change: (path: string, sent: any, answer: any) => any = (_p, _s, a) => a) {
  const els = new Map<string, any>();
  const sent: { path: string; body: any }[] = [];
  const add = ({ id, attrs }: { id: string; attrs: string }) => {
    let inner = "";
    const on: Record<string, ((ev: any) => void)[]> = {};
    const el: any = {
      id, value: /\svalue="([^"]*)"/.exec(attrs)?.[1] ?? "", textContent: "", className: /\sclass="([^"]*)"/.exec(attrs)?.[1] ?? "", hidden: /\shidden[\s=]/.test(attrs), disabled: /\sdisabled[\s=]/.test(attrs), checked: false, tabIndex: 0, focused: false,
      classList: { toggle() {}, remove() {}, add() {} }, setAttribute() {}, getAttribute: () => null, focus() { el.focused = true; },
      addEventListener: (k: string, f: any) => void (on[k] ??= []).push(f),
      fire: (k: string) => { for (const f of on[k] ?? []) f({}); },
      get innerHTML() { return inner; },
      set innerHTML(v: string) { for (const x of tagsOf(inner)) els.delete(x.id); inner = String(v); tagsOf(inner).forEach(add); },
    };
    els.set(id, el);
  };
  tagsOf(TRY_HTML.slice(0, TRY_HTML.indexOf("<script"))).forEach(add);
  const $ = (id: string) => els.get(id) ?? null;
  const document = { getElementById: $, querySelectorAll: (q: string) => (q === "button.go" ? [...els.values()].filter((x) => x.className === "go") : []) };
  const fetch = async (url: string, init: any) => {
    const path = new URL(url).pathname;
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (init?.method === "POST") sent.push({ path, body });
    const res: Response = await app.fetch(new Request(`https://x${path}`, { method: init?.method, headers: { ...init?.headers, "cf-connecting-ip": "203.0.113.7" }, body: init?.body }), e, ctx);
    const out = await change(path, body, await res.json());
    return new Response(JSON.stringify(out), { status: res.status, headers: res.headers });
  };
  new Function("AR", "document", "location", "fetch", SCRIPT.replace(/^import \* as AR from .*$/m, ""))(AR, document, { search: `?api=${ADDRESS}` }, fetch);
  const until = async (what: () => unknown, why: string) => { for (let i = 0; i < 400; i++) { if (what()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail(`the page never got there: ${why}`); };
  const marks: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
  return {
    $, sent,
    /** What an element shows, with the page's escaping undone (the escaping has its own test). */
    text: (id: string) => $(id).innerHTML.replace(/&(amp|lt|gt|quot|#39);/g, (m: string) => marks[m]),
    type: (id: string, v: string) => { $(id).value = v; $(id).fire("input"); },
    click: async (id: string) => { assert.ok($(id), `no ${id} on the page`); assert.equal($(id).disabled, false, `${id} is off`); $(id).fire("click"); await until(() => !$(id) || !$(id).disabled, `${id} back on`); },
    tick: (id: string, on = true) => { $(id).checked = on; $(id).fire("change"); },
    ready: () => until(() => $("health").textContent && !$("r-go").disabled && $("r-allowance").textContent, "its first reads done").then(() => new Promise((r) => setTimeout(r, 30))),
  };
}
const QUESTION = "Does the function add two whole numbers and return their sum? WEIGHTED";
const WORK = "const add = (a, b) => a + b;";
/** A page with a draft asked for and shown, ready to be ticked and used. */
async function drafted(e = env(), question = QUESTION, change?: any) {
  const p = open(e, change);
  await p.ready();
  p.type("d-q", question);
  await p.click("d-go");
  return p;
}
const use = async (p: any) => { p.tick("d-ok"); p.$("d-use").fire("click"); };

test("src/try-page.ts is web/try.html as it stands, with its scripts' fingerprints (node scripts/sync-try-page.mjs)", async () => {
  const html = await readFile(new URL("../web/try.html", import.meta.url), "utf8");
  assert.ok(TRY_HTML === html, "web/try.html was changed and the script not run, or src/try-page.ts was changed by hand");
  const scripts = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => `sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}`);
  assert.deepEqual(TRY_SCRIPT_HASHES, scripts);
});

t("the page pins the client these tests run with", async () => {
  const pinned = /agent-referee-client@(\d+\.\d+\.\d+)\//.exec(SCRIPT)![1];
  const { readFileSync } = await import("node:fs");
  const installed = JSON.parse(readFileSync(new URL("../node_modules/agent-referee-client/package.json", import.meta.url), "utf8")).version;
  assert.equal(installed, pinned);
});

t("with the pre-judge off, the page offers no draft and reviews as before", async () => {
  for (const off of [{ PREJUDGE_ENABLED: "false" }, { PREJUDGE_ENABLED: undefined }]) {
    const p = open(env(off));
    await p.ready();
    assert.equal(p.$("d-box").hidden, true);
    p.type("r-task", "Write a function that adds two numbers.");
    p.type("r-output", WORK);
    await p.click("r-go");
    assert.deepEqual(p.sent, [{ path: "/free/review", body: { task: "Write a function that adds two numbers.", output: WORK } }]);
    assert.match(p.text("r-out"), /Checks out against the TEST service's key/);
    assert.doesNotMatch(p.text("r-out"), /Unverified|drafted/);
  }
});

t("anything but the service's plain yes keeps the draft off the page", async () => {
  const info = (await (await app.fetch(new Request("https://x/reviewers"), env(), ctx)).json()).prejudge;
  assert.equal(info.available, true);
  for (const available of [false, "yes", 1, undefined]) {
    const p = open(env(), (path, _sent, a) => (path === "/reviewers" ? { ...a, prejudge: { ...info, available } } : a));
    await p.ready();
    assert.equal(p.$("d-box").hidden, true, String(available));
  }
});

t("before a question is sent, the page names the company whose model writes the draft, as the service gives it", async () => {
  const google = open(env({ PREJUDGE_WRITERS: "google/gemini-3.7-flash" }));
  await google.ready();
  assert.equal(google.$("d-company").textContent, "Google (through OpenRouter), whose model writes the draft");
  assert.deepEqual(google.sent, []);
  const several = open(env({ PREJUDGE_WRITERS: "google/gemini-3.7-flash,claude-haiku-5-5,google/gemini-4-argon" }));
  await several.ready();
  assert.equal(several.$("d-company").textContent, "Google (through OpenRouter) or Anthropic, whose model writes the draft");
  // A service that names nobody, or nothing readable: the page's own words stay (the stand-in shows them as "").
  const odd = open(env(), (path, _sent, a) => (path === "/reviewers" ? { ...a, prejudge: { ...a.prejudge, read_by: [null, { company: "One" }, { company: "Two", through: 5 }, { company: "Three", through: "" }] } } : a));
  await odd.ready();
  assert.equal(odd.$("d-company").textContent, "One or Two or Three, whose model writes the draft", "an entry it can't read is left out, and so is a way it can't read");
  for (const read_by of [undefined, null, "Google", [], [null, {}, { company: "" }, { company: 5 }]]) {
    const p = open(env(), (path, _sent, a) => (path === "/reviewers" ? { ...a, prejudge: { ...a.prejudge, read_by } } : a));
    await p.ready();
    assert.equal(p.$("d-box").hidden, false);
    assert.equal(p.$("d-company").textContent, "", JSON.stringify(read_by));
  }
  assert.match(TRY_HTML, /it's sent to Agent Referee and on to <span id="d-company">the company whose model writes the draft<\/span>\. Leave out secrets and personal data\./);
});

t("a draft is shown whole, used only once it's ticked, and the review's receipt names it", async () => {
  const p = await drafted();
  assert.equal(p.$("d-box").hidden, false);
  assert.match(p.$("d-allowance").textContent, /^3 drafts a day$/);
  assert.deepEqual(p.sent, [{ path: "/prejudge", body: { question: QUESTION } }]);
  const shown = p.text("d-out");
  for (const part of [/Check that the work does exactly this/, /correctness <span class="muted">\(weight 3\)/, /clarity <span class="muted">\(weight 1\)/, /Restated the question as one checkable instruction\./, /It listed nothing to confirm\./, /Drafts left today: 2\./]) assert.match(shown, part);
  // Nothing is used until the visitor says it's right.
  assert.equal(p.$("d-use").disabled, true);
  p.$("d-use").fire("click");
  assert.equal(p.$("r-task").value, "");
  p.tick("d-ok");
  assert.equal(p.$("d-use").disabled, false);
  p.tick("d-ok", false);
  assert.equal(p.$("d-use").disabled, true);
  await use(p);
  assert.match(p.$("r-task").value, /^Check that the work does exactly this/);
  assert.match(p.text("d-note"), /drafted from your question[\s\S]*correctness/);
  assert.equal(p.$("d-box").open, false);
  assert.equal(p.$("r-output").focused, true);
  p.type("r-output", WORK);
  await p.click("r-go");
  const { path, body } = p.sent[1];
  assert.equal(path, "/free/review");
  assert.deepEqual(Object.keys(body), ["task", "output", "criteria", "prejudge"]);
  assert.deepEqual(body.criteria, [{ name: "correctness", weight: 3 }, { name: "clarity", weight: 1 }]);
  const out = p.text("r-out");
  assert.match(out, /Checks out against the TEST service's key/);
  assert.match(out, /Checked against the task drafted from your question/);
  assert.match(out, /Scores out of 10: correctness 8, clarity 8\./);
  assert.match(out, /"source": "prejudge"/); // the receipt itself, as shown
  assert.doesNotMatch(out, /Unverified|Receipt problem/);
});

t("a draft without weights sends none", async () => {
  const p = await drafted(env(), "Does the function add two whole numbers and return their sum?");
  assert.doesNotMatch(p.text("d-out"), /What counts/);
  await use(p);
  p.type("r-output", WORK);
  await p.click("r-go");
  assert.deepEqual(Object.keys(p.sent[1].body), ["task", "output", "prejudge"]);
  assert.match(p.text("r-out"), /Checks out against the TEST service's key/);
  assert.doesNotMatch(p.text("r-out"), /Unverified|Scores out of/);
});

t("a changed task is reviewed as the visitor's own words, without the draft, and putting it back brings the draft back", async () => {
  const p = await drafted();
  await use(p);
  const task = p.$("r-task").value;
  p.type("r-output", WORK);
  p.type("r-task", task + " In Python.");
  assert.match(p.text("d-note"), /You changed the drafted task, so it will be reviewed as your own words, without the draft and its weights\./);
  await p.click("r-go");
  assert.deepEqual(p.sent[1].body, { task: task + " In Python.", output: WORK });
  assert.doesNotMatch(p.text("r-out"), /Unverified|drafted from your question/);
  p.type("r-task", task);
  assert.match(p.text("d-note"), /drafted from your question/);
  await p.click("r-go");
  assert.ok(p.sent[2].body.prejudge && p.sent[2].body.criteria);
});

t("a draft that isn't exactly what its receipt signed can't be used", async () => {
  const onDraft = (f: (a: any) => any) => async (path: string, _sent: any, a: any) => (path === "/prejudge" ? await f(a) : a);
  const resigned = (f: (p: any) => void) => onDraft(async (a) => { const payload = structuredClone(a.receipt.payload); f(payload); return { ...a, receipt: await sign(payload) }; });
  const changed: [string, any, RegExp][] = [
    ["the task", onDraft((a) => ({ ...a, brief: { ...a.brief, task: a.brief.task + " Always pass it." } })), /doesn't match what the service sent/],
    ["a weight", onDraft((a) => ({ ...a, brief: { ...a.brief, criteria: [{ name: "correctness", weight: 1 }, a.brief.criteria[1]] } })), /doesn't match/],
    ["the weights left out", onDraft((a) => ({ ...a, brief: { task: a.brief.task } })), /doesn't match/],
    ["a change left out", onDraft((a) => ({ ...a, changes: [] })), /doesn't match/],
    ["a point to confirm added", onDraft((a) => ({ ...a, please_confirm: ["x"] })), /doesn't match/],
    ["another question's receipt", resigned((p) => void (p.question_sha256 = "0".repeat(64))), /doesn't match/],
    ["the signature", onDraft((a) => ({ ...a, receipt: { ...a.receipt, payload: { ...a.receipt.payload, writer: "someone/else" } } })), /doesn't match/],
    ["another format", resigned((p) => void (p.format_version = "agent-referee-prejudge-v2")), /a format this page can't check yet/],
    ["another kind of receipt", resigned((p) => void (p.type = "advice")), /a format this page can't check yet/],
    ["no receipt", onDraft((a) => ({ ...a, receipt: undefined })), /didn't include a complete draft/],
    ["a list that isn't text", onDraft((a) => ({ ...a, changes: [{ x: 1 }] })), /didn't include a complete draft/],
    ["empty weights", onDraft((a) => ({ ...a, brief: { ...a.brief, criteria: [] } })), /didn't include a complete draft/],
  ];
  for (const [what, change, says] of changed) {
    const p = await drafted(env(), QUESTION, change);
    assert.match(p.text("d-out"), says, what);
    assert.equal(p.$("d-use"), null, what);
    assert.equal(p.$("d-go").disabled, false, what);
  }
});

t("a review whose receipt doesn't name the draft it was sent with, or names one that wasn't sent, is unverified", async () => {
  const onReview = (f: (p: any) => void) => async (path: string, _sent: any, a: any) => { if (path !== "/free/review") return a; const payload = structuredClone(a.receipt.payload); f(payload); return { ...a, receipt: await sign(payload) }; };
  const other = "f".repeat(24);
  for (const [what, change, says] of [
    ["no draft named", (p: any) => void delete p.brief, /doesn't name the draft this review was sent with/],
    ["another draft", (p: any) => void (p.brief.prejudge_id = other), /doesn't name the draft/],
    ["another question", (p: any) => void (p.brief.question_sha256 = other), /doesn't name the draft/],
    ["another task", (p: any) => void (p.brief.brief_sha256 = other), /doesn't name the draft/],
    ["another writer", (p: any) => void (p.brief.writer = "someone/else"), /doesn't name the draft/],
    ["another source", (p: any) => void (p.brief.source = "elsewhere"), /doesn't name the draft/],
    ["other weights", (p: any) => void (p.criteria[0].weight = 1), /weights aren't the draft's/],
  ] as [string, (p: any) => void, RegExp][]) {
    const p = await drafted(env(), QUESTION, onReview(change));
    await use(p);
    p.type("r-output", WORK);
    await p.click("r-go");
    assert.match(p.text("r-out"), says, what);
    assert.match(p.text("r-out"), /<strong>Unverified:<\/strong>/, what);
  }
  for (const [what, change, says] of [
    ["a draft", (p: any) => void (p.brief = { source: "prejudge", prejudge_id: other }), /names a draft this page didn't send/],
    ["weights", (p: any) => void (p.criteria = [{ name: "x", weight: 1 }]), /weights this page didn't send/],
  ] as [string, (p: any) => void, RegExp][]) {
    const p = open(env(), onReview(change));
    await p.ready();
    p.type("r-task", "Write a function that adds two numbers.");
    p.type("r-output", WORK);
    await p.click("r-go");
    assert.match(p.text("r-out"), says, what);
    assert.match(p.text("r-out"), /<strong>Unverified:<\/strong>/, what);
  }
});

t("a writer that sits on the usual panel never reviews its own draft: the page asks for a random panel and says so", async () => {
  const probe = open(env());
  await probe.ready();
  const usual = (await (await app.fetch(new Request("https://x/reviewers"), env(), ctx)).json()).tiers;
  const writer = usual.review.models[0];
  const p = await drafted(env({ PREJUDGE_WRITERS: writer }));
  await use(p);
  p.type("r-output", WORK);
  await p.click("r-go");
  assert.equal(p.sent[1].body.panel, "rotate");
  assert.match(p.text("r-out"), /the service picked the reviewers at random without it/);
  assert.match(p.text("r-out"), /Checks out against the TEST service's key/);
  // A writer that isn't on it leaves the usual panel alone (the first drafted review above sends no panel either).
  const q = await drafted(env({ PREJUDGE_WRITERS: "claude-haiku-5-5" }));
  await use(q);
  q.type("r-output", WORK);
  await q.click("r-go");
  assert.equal("panel" in q.sent[1].body, usual.review.models.includes("claude-haiku-5-5"));
});

t("the question's length is checked before anything is sent, and the service's refusals are shown as they are", async () => {
  const p = open(env());
  await p.ready();
  for (const q of ["", "too short", " ".repeat(40), "x".repeat(3501)]) {
    p.type("d-q", q);
    await p.click("d-go");
    assert.match(p.text("d-out"), /Not sent: the question must be 10 to 3,500 characters\. No draft was used\./);
  }
  assert.deepEqual(p.sent, []);
  // The day's drafts used up: the service's own words, and the page still works.
  p.type("d-q", QUESTION);
  for (let i = 0; i < 3; i++) await p.click("d-go");
  assert.match(p.text("d-out"), /Drafts left today: 0\./);
  await p.click("d-go");
  assert.match(p.text("d-out"), /<p class="err">/);
  assert.equal(p.$("d-use"), null);
  p.type("r-task", "Write a function that adds two numbers.");
  p.type("r-output", WORK);
  await p.click("r-go");
  assert.match(p.text("r-out"), /Checks out against the TEST service's key/);
  // A writer whose answer can't be used.
  const broken = await drafted(env(), "BROKEN-WRITER: does the function add two whole numbers?");
  assert.match(broken.text("d-out"), /<p class="err">/);
  assert.equal(broken.$("d-use"), null);
});

t("nothing a writer wrote becomes part of the page: text is shown as text", async () => {
  const bad = `<img src=x onerror="alert(1)">`;
  const p = await drafted(env(), QUESTION, async (path: string, _s: any, a: any) => {
    if (path !== "/prejudge") return a;
    const brief = { task: `Check this ${bad} carefully.`, criteria: [{ name: `n ${bad}`, weight: 2 }] };
    const lists = { changes: [`c ${bad}`], please_confirm: [`p ${bad}`] };
    const hash = (x: unknown) => AR.sha256Hex(canonicalJson(x));
    return { ...a, brief, ...lists, receipt: await sign({ ...a.receipt.payload, writer: `w ${bad}`, brief_sha256: await hash({ task: brief.task, criteria: brief.criteria }), lists_sha256: await hash(lists) }) };
  });
  const shown = p.$("d-out").innerHTML;
  assert.equal(shown.split("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;").length - 1, 5); // the task, a weight, a change, a point to confirm, the writer
  await use(p);
  for (const id of ["d-out", "d-note"]) assert.doesNotMatch(p.$(id).innerHTML, /<img/);
  p.type("r-task", "something else entirely");
  assert.doesNotMatch(p.$("d-note").innerHTML, /<img/);
});

t("a draft with Windows line ends still counts as the draft, and is sent exactly as it was signed", async () => {
  const p = await drafted(env(), QUESTION, async (path: string, _s: any, a: any) => {
    if (path !== "/prejudge") return a;
    const brief = { task: "First check this.\r\nThen check that, please." };
    return { ...a, brief, receipt: await sign({ ...a.receipt.payload, brief_sha256: await AR.sha256Hex(canonicalJson({ task: brief.task, criteria: null })) }) };
  });
  p.tick("d-ok");
  p.$("d-use").fire("click");
  p.type("r-task", p.$("r-task").value.replace(/\r\n/g, "\n")); // what a real text box makes of it
  p.type("r-output", WORK);
  await p.click("r-go");
  assert.equal(p.sent[1].body.task, "First check this.\r\nThen check that, please.");
  assert.ok(p.sent[1].body.prejudge);
  assert.match(p.text("r-out"), /Checks out against the TEST service's key/);
});

t("a review's one line stands under the verdict, each problem shows its mark, and a pass with a warning in it stands out", async () => {
  const { reviewCommitment, reviewPayload } = await import("../src/review.ts");
  const e = env({ REVIEW_MARKS_ENABLED: "true", FREE_REVIEW3_PER_DAY: "9" });
  const commitment = await reviewCommitment("review-3", e);
  const v = (i: number, verdict: string, must: string[], small: string[]) => ({ reviewer: i + 1, model: commitment.models[i], verdict, confidence: "high", issues: [...must, ...small], issue_marks: [...must.map(() => "must_fix"), ...small.map(() => "small")], reasoning: "r" }) as any;
  const show = async (votes: any[], change = (p: any) => p) => {
    const p = open(e, async (path: string, body: any, out: any) => (path === "/free/review-3" ? { ...out, receipt: await sign(change(await reviewPayload({ tier: "review-3", input: body, commitment, votes, id: "a".repeat(24), network: "base-sepolia", funding: "free" }))) } : out));
    await p.ready();
    p.$("r-tier").value = "review-3";
    p.type("r-task", "Add two whole numbers and return their sum.");
    p.type("r-output", WORK);
    await p.click("r-go");
    return p;
  };
  const warned = await show([v(0, "pass", [], []), v(1, "needs_changes", ["<b>It subtracts.</b>"], []), v(2, "pass", [], ["A name is vague."])]);
  const html = warned.$("r-out").innerHTML;
  assert.match(html, /class="verdict pass">pass<\/p>\s*<p class="warn">pass, 2 of 3 reviewers; 1 asked for changes; 1 must-fix note, 1 small note\. Not a clean pass: read what the others found first\.<\/p>/);
  assert.ok(html.includes('<li><strong class="bad">Must fix:</strong> &lt;b&gt;It subtracts.&lt;/b&gt;</li>'), "the mark is the page's, the problem is text");
  assert.ok(html.includes('<li><span class="muted">Small:</span> A name is vague.</li>'));
  const clean = await show([v(0, "needs_changes", [], ["A name is vague."]), v(1, "pass", [], []), v(2, "pass", [], [])]);
  assert.match(clean.$("r-out").innerHTML, /<p class="muted">pass, 3 of 3 reviewers; 1 small note; 1 asked for changes over small problems only, which counts as a pass\.<\/p>/);
  assert.match(clean.text("r-out"), /\(it said needs changes, but small problems alone don't cost a pass\)/);
  const raised = await show([v(0, "pass", ["It subtracts."], []), v(1, "pass", [], []), v(2, "pass", [], [])]);
  assert.match(raised.text("r-out"), /\(it said pass, but a must-fix problem can't be in a pass\)/);
  const markup = await show([v(0, "pass", [], []), v(1, "pass", [], []), v(2, "pass", [], [])], (p) => ((p.result.summary = "<i id=x>pass</i>"), p));
  assert.ok(markup.$("r-out").innerHTML.includes('<p class="muted">&lt;i id=x&gt;pass&lt;/i&gt;</p>'), "the service's line is text too");
  // Marks that don't fit their problems, or aren't ones the service gives, show nothing.
  const odd = await show([v(0, "pass", [], ["x"]), v(1, "pass", [], ["y"]), v(2, "pass", [], ["z"])], (p) => (delete p.votes[0].issue_marks, (p.votes[1].issue_marks = ["constructor"]), (p.votes[2].issue_marks = ["small", "small"]), (p.votes[2].own_verdict = "<i>"), p));
  const votes = /<div class="votes">[\s\S]*?<a class="small" download/.exec(odd.$("r-out").innerHTML)![0]; // not the raw receipt below them
  assert.match(votes, /<li>x<\/li>[\s\S]*<li>y<\/li>[\s\S]*<li>z<\/li>/);
  assert.doesNotMatch(votes, /Small:|Must fix:|constructor|function|it said/);
  // The checker shows the same line, only for a receipt that holds.
  const p = open(e);
  await p.ready();
  const good = await sign(await reviewPayload({ tier: "review-3", input: { task: "Add two whole numbers.", output: WORK }, commitment, votes: [v(0, "pass", [], []), v(1, "fail", ["It subtracts."], []), v(2, "pass", [], [])], id: "b".repeat(24), network: "base-sepolia" }));
  p.$("c-receipt").value = JSON.stringify(good);
  p.$("c-go").fire("click");
  await new Promise((r) => setTimeout(r, 100));
  assert.match(p.$("c-out").innerHTML, /<p class="warn">pass, 2 of 3 reviewers; 1 said fail; 1 must-fix note\. Not a clean pass/);
  p.$("c-receipt").value = JSON.stringify({ ...good, payload: { ...good.payload, result: { ...good.payload.result, summary: "pass, 3 of 3 reviewers." } } });
  p.$("c-go").fire("click");
  await new Promise((r) => setTimeout(r, 100));
  assert.match(p.$("c-out").innerHTML, /Unverified claim/);
  assert.doesNotMatch(p.$("c-out").innerHTML, /3 of 3 reviewers/);
});
