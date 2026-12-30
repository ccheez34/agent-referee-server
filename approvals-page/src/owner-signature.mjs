// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ccheez34
// This one file is under the MIT License (https://opensource.org/license/mit), whatever the terms of the place it stands in.
//
// Reads what an owner has signed with a passkey on their own phone. The same file, byte for byte, stands in three places:
// the approvals page, the gate beside an agent, and the check of a rules folder. So the three can't read one signature in
// three ways. It uses Web Crypto and nothing else: no package, no network, no clock, no key of its own. Nothing here signs.
//
// What gets signed is a CARD: a few lines of plain text that name one step exactly. The page shows the card, the phone
// signs the sha256 of its bytes (the passkey's challenge), and a reader takes the step from those bytes and from nowhere
// else. Each card has one spelling: a card that reads but isn't spelled the way approvalCard() or revocationCard() would
// spell it is refused, so two readers never take two meanings from one text.
//
// A record is {card, signature}, the signature {key, authenticator_data, client_data, signature}. It counts only when the
// key is one that the reader was given (never one that the record brings along), and when the phone made it on the owner's
// own page, outside any other page's frame, with a face, a finger or a PIN.
//
// Left to the caller, because it needs a memory or a clock: that a card is used once at each gate, that nobody has taken it
// back, and what time it is. "Once" goes by the card's number, never by the signature: from one good signature anybody can
// make a second one that is good too, without the key.
//
// On Node 18 the caller sets globalThis.crypto to node:crypto's webcrypto before the first call.

export const APPROVAL = "agent-referee-owner-approval-v3";
export const REVOCATION = "agent-referee-owner-revocation-v3";
/** What a card says where the gate never sees a file: a deploy that the owner runs, a batch of rules. */
export const NO_FILE = "not seen by the gate";
export const NO_VERSION = "none found";

const encoder = new TextEncoder();
const PLAIN = /^[\n -~]{1,12000}$/; // the characters of a plain keyboard, and the line break
const HEX64 = /^[0-9a-f]{64}$/;
const BASE64URL = /^[A-Za-z0-9_-]{1,8192}$/;
const NUMBER = /^[0-9a-f]{32}$/;
const STEP = /^[a-z][a-z0-9_]{0,39}$/;
const SEAT = /^[A-Za-z0-9._-]{1,40}$/;
const POLICY = /^[A-Za-z0-9._:-]{1,64}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
// No space at either end and no two in a row: a screen may show those as one or none.
const TARGET = /^(?!.*  )[!-~](?:[ -~]{0,198}[!-~])?$/;
const FILE = /^(?!.*(?:  |[\\/]))[!-~](?:[ -~]{0,118}[!-~])?$/; // a name, never a path
const RULES_BATCH = /^rules-batch:[0-9A-Za-z._-]{1,40}$/;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const MOST_SEATS = 40, MOST_TAKEN_BACK = 200;

const stop = (why) => {
  throw new Error(why);
};
const exactly = (o, ...fields) => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === fields.length && fields.every((f) => Object.hasOwn(o, f));
const is = (pattern, v) => typeof v === "string" && pattern.test(v);
const isTime = (t) => typeof t === "string" && t.length === 24 && !Number.isNaN(Date.parse(t)) && new Date(t).toISOString() === t;
/** Each one bigger than the one before it: one order, and nothing twice. */
const rising = (list) => list.every((x, i) => i === 0 || list[i - 1] < x);

// ---------- the cards ----------

/** The card of an approval. `file` is null where the gate sees none; `seats` has more than one name only for a batch of rules. */
export function approvalCard(a) {
  if (!exactly(a, "step", "target", "file", "sha256", "seats", "policy", "made", "ends", "number")) stop("not an approval's fields");
  const { file, seats } = a;
  if (!is(STEP, a.step)) stop("the step isn't a small word such as deploy");
  if (!is(TARGET, a.target)) stop("the target isn't 1 to 200 plain characters, with single spaces only");
  if (file !== null) {
    if (!exactly(file, "name", "size", "version")) stop("not a file's fields");
    if (!is(FILE, file.name) || file.name === NO_FILE) stop("the file's name isn't 1 to 120 plain characters, with single spaces only and no slash");
    if (!Number.isSafeInteger(file.size) || file.size < 0 || Object.is(file.size, -0)) stop("the file's size isn't a whole number");
    if (file.version !== null && !is(VERSION, file.version)) stop("the file's version isn't 1 to 64 letters, digits, or . _ + -");
    if (a.sha256 === null) stop("a file goes with its sha256");
  }
  if (a.sha256 !== null && !is(HEX64, a.sha256)) stop("the sha256 isn't 64 small hex characters");
  if (!Array.isArray(seats) || seats.length < 1 || seats.length > MOST_SEATS || !seats.every((s) => is(SEAT, s)) || !rising(seats)) stop(`the seats aren't 1 to ${MOST_SEATS} names in rising order, each once`);
  if (seats.length > 1 && !(a.step === "rule_change" && is(RULES_BATCH, a.target))) stop("one signature is for several seats only where it approves a batch of rules");
  if (!is(POLICY, a.policy)) stop("the policy's version isn't 1 to 64 letters, digits, or . _ : -");
  if (!isTime(a.made) || !isTime(a.ends) || a.ends <= a.made) stop("the times aren't in their one form, or not in order");
  if (!is(NUMBER, a.number)) stop("the number isn't 32 small hex characters");
  return [
    APPROVAL,
    `Step: ${a.step}`,
    `Target: ${a.target}`,
    ...(file ? [`File: ${file.name}`, `Size: ${file.size} bytes`, `Version: ${file.version ?? NO_VERSION}`] : [`File: ${NO_FILE}`]),
    `sha256: ${a.sha256 ?? "none"}`,
    `For: ${seats.join(", ")}`,
    `Policy: ${a.policy}`,
    `Made: ${a.made}`,
    `Ends: ${a.ends}`,
    `Number: ${a.number}`,
  ].join("\n");
}

/** The card that takes approvals back, by their numbers. */
export function revocationCard(r) {
  if (!exactly(r, "made", "numbers")) stop("not a revocation's fields");
  if (!isTime(r.made)) stop("the time isn't in its one form");
  if (!Array.isArray(r.numbers) || r.numbers.length < 1 || r.numbers.length > MOST_TAKEN_BACK || !r.numbers.every((n) => is(NUMBER, n)) || !rising(r.numbers)) stop(`not 1 to ${MOST_TAKEN_BACK} numbers in rising order, each once`);
  return [REVOCATION, `Made: ${r.made}`, ...r.numbers.map((n) => `Takes back: ${n}`)].join("\n");
}

/** A card's meaning: {kind: "approval", ...} or {kind: "revocation", ...}, with the fields its maker was given. */
export function readCard(card) {
  if (!is(PLAIN, card)) stop("the card isn't 1 to 12,000 plain characters");
  const [head, ...lines] = card.split("\n");
  let at = 0;
  const take = (label) => {
    const line = lines[at++];
    if (line === undefined || !line.startsWith(`${label}: `)) stop(`the card has no "${label}" where one belongs`);
    return line.slice(label.length + 2);
  };
  let kind, fields, again;
  if (head === APPROVAL) {
    kind = "approval";
    const step = take("Step"), target = take("Target"), name = take("File");
    const file = name === NO_FILE ? null : { name, size: Number(/^(0|[1-9][0-9]*) bytes$/.exec(take("Size"))?.[1] ?? NaN), version: take("Version") };
    if (file?.version === NO_VERSION) file.version = null;
    const sha256 = take("sha256");
    fields = { step, target, file, sha256: sha256 === "none" ? null : sha256, seats: take("For").split(", "), policy: take("Policy"), made: take("Made"), ends: take("Ends"), number: take("Number") };
    again = approvalCard(fields);
  } else if (head === REVOCATION) {
    kind = "revocation";
    fields = { made: take("Made"), numbers: lines.slice(1, MOST_TAKEN_BACK + 2).map(() => take("Takes back")) };
    again = revocationCard(fields);
  } else stop("not a card that this reader knows");
  if (again !== card) stop("the card isn't in its one spelling");
  return { kind, ...fields };
}

// What a gate writes where a step waits for the owner is the card's own lines from "Step" to "Policy". The owner carries
// them to the page, which adds the times and the number. Both sides use these two, so what was asked for is what is shown.
const ANY_TIMES = { made: "2026-01-01T00:00:00.000Z", ends: "2026-01-02T00:00:00.000Z", number: "0".repeat(32) };

/** The text that a gate asks with. */
export function askText(a) {
  if (!exactly(a, "step", "target", "file", "sha256", "seats", "policy")) stop("not the fields of what is asked for");
  return approvalCard({ ...a, ...ANY_TIMES }).split("\n").slice(1, -3).join("\n");
}

/** The card for such a text. On its way through a chat it may have got empty lines, and spaces around a line. */
export function cardFor(ask, times) {
  if (!exactly(times, "made", "ends", "number")) stop("not the times and the number");
  if (typeof ask !== "string") stop("what is asked for isn't a text");
  const card = [APPROVAL, ...ask.split("\n").map((line) => line.trim()).filter(Boolean), `Made: ${times.made}`, `Ends: ${times.ends}`, `Number: ${times.number}`].join("\n");
  readCard(card);
  return card;
}

// ---------- the signature ----------

/** Bytes as base64url without padding. */
export const toText = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** The bytes of such a text, which has to be in the one spelling that toText gives. */
export function toBytes(text) {
  if (!is(BASE64URL, text) || text.length % 4 === 1) stop("not base64url");
  const bytes = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  return toText(bytes) === text ? bytes : stop("not the one spelling of its bytes");
}
const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

/** What the phone signs of a card: the 32 bytes of its sha256. */
export async function cardChallenge(card) {
  if (!is(PLAIN, card)) stop("the card isn't 1 to 12,000 plain characters");
  return sha256(encoder.encode(card));
}
/** The same in hex: the card's name. */
export const cardName = async (card) => toHex(await cardChallenge(card));

/** The page's address: "https://" and a host name in small letters, nothing after it. */
export function readPage(page) {
  if (typeof page !== "string" || !page.startsWith("https://") || !HOST.test(page.slice(8))) stop("the page's address isn't https:// and a host name in small letters, with nothing after it");
  return { origin: page, host: page.slice(8) };
}

// A P-256 public key has one form here: these 27 bytes, then X and Y; 91 bytes in all.
const KEY_HEAD = Uint8Array.from("3059301306072a8648ce3d020106082a8648ce3d03010703420004".match(/../g), (h) => parseInt(h, 16));
/** A key's text, as the page shows it: its name (the sha256 of its bytes, in hex) and the key itself. */
export async function readKey(text) {
  const bytes = toBytes(text);
  if (bytes.length !== 91 || !KEY_HEAD.every((b, i) => bytes[i] === b)) stop("not a P-256 key in its one form");
  try {
    return { name: toHex(await sha256(bytes)), key: await crypto.subtle.importKey("spki", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]) };
  } catch {
    return stop("not a P-256 key in its one form");
  }
}

/** A passkey gives its signature as DER; Web Crypto wants its two numbers, 32 bytes each. Only the strict form passes. */
function twoNumbers(der) {
  const bad = () => stop("the signature isn't a strict pair of numbers");
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) bad();
  const out = new Uint8Array(64);
  let p = 2;
  for (const at of [0, 32]) {
    const n = der[p + 1];
    let v = der.slice(p + 2, p + 2 + n);
    if (der[p] !== 0x02 || !n || v.length !== n || v[0] & 0x80 || (n > 1 && v[0] === 0 && !(v[1] & 0x80))) bad();
    if (v[0] === 0) v = v.slice(1);
    if (v.length > 32) bad();
    out.set(v, at + 32 - v.length);
    p += 2 + n;
  }
  return p === der.length ? out : bad();
}

/**
 * Checks one signature on one card. `key` is what readKey gave, `page` what readPage gave. Gives {syncs, backed_up}: whether
 * the key is one that travels with the phone's account, for the log, never for the decision. Throws why it doesn't count.
 */
export async function checkSignature(card, signature, key, page) {
  if (!exactly(signature, "key", "authenticator_data", "client_data", "signature")) stop("not a signature's fields");
  if (signature.key !== key.name) stop("signed with another key");
  const auth = toBytes(signature.authenticator_data), clientBytes = toBytes(signature.client_data);
  let client;
  try {
    client = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(clientBytes));
  } catch {
    stop("the phone's own data can't be read");
  }
  if (!client || typeof client !== "object") stop("the phone's own data can't be read");
  if (client.type !== "webauthn.get") stop("not a signing: a key was made, or something else");
  if (client.challenge !== toText(await cardChallenge(card))) stop("signed for another card");
  if (client.origin !== page.origin) stop("signed on another page");
  if ((client.crossOrigin !== undefined && client.crossOrigin !== false) || client.topOrigin !== undefined) stop("signed inside another page's frame");
  const marks = auth[32];
  if (auth.length < 37 || (auth.length > 37 && !(marks & 0xc0))) stop("the phone's own data can't be read");
  if (toHex(auth.slice(0, 32)) !== toHex(await sha256(encoder.encode(page.host)))) stop("made for another address");
  if (!(marks & 1)) stop("nobody was there: the mark of a touch is missing");
  if (!(marks & 4)) stop("no face, finger or PIN: that mark is missing");
  if (marks & 16 && !(marks & 8)) stop("the phone's own marks contradict each other");
  const signed = new Uint8Array(auth.length + 32);
  signed.set(auth);
  signed.set(await sha256(clientBytes), auth.length);
  if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key.key, twoNumbers(toBytes(signature.signature)), signed))) stop("the signature isn't this key's");
  return { syncs: !!(marks & 8), backed_up: !!(marks & 16) };
}

/**
 * Reads one record: its card, and whose signature stands under it. `keys` are the owner's own keys as texts, which the
 * caller has from its own settings; `page` is the page's address from there too. Throws why the record doesn't count.
 */
export async function readRecord(record, keys, page) {
  if (!exactly(record, "card", "signature")) stop("not a record's fields");
  if (!Array.isArray(keys)) stop("the keys aren't a list");
  const at = readPage(page), card = readCard(record.card);
  for (const text of keys) {
    const key = await readKey(text);
    if (key.name !== record.signature?.key) continue;
    return { ...card, name: await cardName(record.card), key: key.name, ...(await checkSignature(record.card, record.signature, key, at)) };
  }
  stop("signed with a key that isn't one of the owner's");
}

/** Whether every field that the question needs is there. One left out would be one that nobody compares. */
const asked = (want, ...fields) => {
  if (!exactly(want, ...fields)) stop(`the question needs exactly: ${fields.join(", ")}`);
};

/**
 * Why an approval isn't for this very step, or null. `file` as the asking side sees it itself ({name, size, version}), or
 * null; `sha256` in hex, or null.
 */
export function whyNotStep(approval, want) {
  asked(want, "step", "target", "file", "sha256", "seat");
  if (approval?.kind !== "approval") return "not an approval";
  for (const f of ["step", "target", "sha256"]) if (approval[f] !== want[f]) return `signed for another ${f}`;
  if (!approval.seats.includes(want.seat)) return "signed for another seat";
  const mine = approval.file, theirs = want.file;
  if (mine === null && theirs === null) return null;
  if (mine === null) return "the card names no file, and there is one";
  if (theirs === null) return "the card names a file, and none is seen here";
  asked(theirs, "name", "size", "version");
  for (const f of ["name", "size", "version"]) if (mine[f] !== theirs[f]) return `signed for a file with another ${f}`;
  return null;
}

/** Why an approval doesn't count at this moment, or null. Times in milliseconds; `skew_ms`: how far two clocks may differ. */
export function whyNotNow(approval, want) {
  asked(want, "policy", "now", "skew_ms", "most_ms");
  if (approval?.kind !== "approval") return "not an approval";
  if (![want.now, want.skew_ms, want.most_ms].every(Number.isFinite)) stop("a time isn't a number");
  const from = Date.parse(approval.made), to = Date.parse(approval.ends);
  if (approval.policy !== want.policy) return "signed under another policy";
  if (from > want.now + want.skew_ms) return "made in the future";
  if (to <= want.now) return "it has ended";
  if (to - from > want.most_ms) return "it lasts longer than the policy allows";
  return null;
}
