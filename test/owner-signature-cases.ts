// The cases for approvals-page/src/owner-signature.mjs, apart from the test runner, so that the same ones run in Node, in
// Cloudflare's own runtime and in a browser. Every key is made at run time and thrown away.
import * as S from "../approvals-page/src/owner-signature.mjs";
import { PAGE, der, join, number, phone, sha256, type Wrong } from "./software-phone.ts";

export type Case = { what: string; want: string; got: string };
/** What a case that has to pass gives. */
export const COUNTS = "counts";

const NOW = Date.parse("2026-12-30T19:00:00.000Z");
export const HASH = "a1".repeat(32);
export const APPROVAL: S.ApprovalFields = {
  step: "publish", target: "npm:my-app@1.2.0", file: { name: "my-app-1.2.0.tgz", size: 48213, version: "1.2.0" }, sha256: HASH,
  seats: ["builder"], policy: "my-gate-1", made: "2026-12-30T18:59:00.000Z", ends: "2026-12-30T20:59:00.000Z", number: "0f".repeat(16),
};
/** What the asking side sees of the same step. */
const STEP = { step: "publish", target: "npm:my-app@1.2.0", file: { name: "my-app-1.2.0.tgz", size: 48213, version: "1.2.0" }, sha256: HASH, seat: "builder" };
const TIME = { policy: "my-gate-1", now: NOW, skew_ms: 60_000, most_ms: 86_400_000 };
const NO_FILE = { ...APPROVAL, step: "deploy", target: "my-app:production@" + "b2".repeat(20), file: null, sha256: null };
const BATCH = { ...NO_FILE, step: "rule_change", target: "rules-batch:9", sha256: HASH, seats: ["builder", "checker", "tester"] };
const REVOCATION: S.RevocationFields = { made: "2026-12-30T18:59:30.000Z", numbers: ["00".repeat(16), "0f".repeat(16)] };

export async function runCases(): Promise<Case[]> {
  const out: Case[] = [];
  /** `want`: COUNTS, or the start of the reason why not. */
  const check = async (what: string, want: string, f: () => unknown) => {
    let got: string;
    try {
      got = ((await f()) as string | null) ?? COUNTS;
    } catch (e) {
      got = (e as Error).message;
    }
    out.push({ what, want, got });
  };

  // ---------- what a card may hold ----------
  const make = (over: object) => () => void S.approvalCard({ ...APPROVAL, ...over } as S.ApprovalFields);
  const file = (over: object) => make({ file: { ...APPROVAL.file, ...over } });
  await check("an approval with a file", COUNTS, make({}));
  await check("an approval without a file or a hash", COUNTS, () => void S.approvalCard(NO_FILE));
  await check("an approval without a file, with a hash", COUNTS, () => void S.approvalCard({ ...NO_FILE, sha256: HASH }));
  await check("one signature for three seats, on a batch of rules", COUNTS, () => void S.approvalCard(BATCH));
  await check("a field too many", "not an approval's fields", make({ note: "x" }));
  await check("a field left out", "not an approval's fields", () => void S.approvalCard((({ number: _, ...rest }) => rest)(APPROVAL) as S.ApprovalFields));
  await check("a field under another name", "not an approval's fields", () => void S.approvalCard((({ number: _, ...rest }) => ({ ...rest, nonce: "0f".repeat(16) }))(APPROVAL) as unknown as S.ApprovalFields));
  for (const step of ["Deploy", "", "de ploy", "x".repeat(41), "9lives", 7]) await check(`the step ${JSON.stringify(step).slice(0, 14)}`, "the step", make({ step }));
  for (const target of ["", " x", "x ", "a  b", "a\nFile: x", "a\tb", "caf\u00e9", "\u0430pp", "x".repeat(201), null]) await check(`the target ${JSON.stringify(target).slice(0, 14)}`, "the target", make({ target }));
  await check("a target of 200 characters", COUNTS, make({ target: "x".repeat(200) }));
  for (const name of ["", " a", "a/b.tgz", "a\\b.tgz", "a  b.tgz", "a\nb", "x".repeat(121), "not seen by the gate", 5]) await check(`the file name ${JSON.stringify(name).slice(0, 14)}`, "the file's name", file({ name }));
  await check("a file name with a space", COUNTS, file({ name: "my app (final).tgz" }));
  for (const size of [-1, -0, 1.5, NaN, 2 ** 53, "48213", null]) await check(`the size ${Object.is(size, -0) ? "-0" : typeof size === "string" ? `"${size}"` : size}`, "the file's size", file({ size }));
  await check("a file of no bytes", COUNTS, file({ size: 0 }));
  for (const version of ["", "1.2 ", "none found", "-1", "x".repeat(65), 1, undefined]) await check(`the version ${JSON.stringify(version)?.slice(0, 14)}`, "the file's version", file({ version }));
  await check("a file in which no version was found", COUNTS, file({ version: null }));
  await check("a file with a field too many", "not a file's fields", file({ path: "x" }));
  await check("a file that is only a name", "not a file's fields", make({ file: "my-app-1.2.0.tgz" }));
  await check("a file without its hash", "a file goes with its sha256", make({ sha256: null }));
  for (const sha of [HASH.toUpperCase(), HASH.slice(1), HASH + "a", "none", ""]) await check(`the hash ${sha.slice(0, 6)} of ${sha.length}`, "the sha256", make({ sha256: sha }));
  for (const [what, seats] of [["none", []], ["not a list", "builder"], ["a space in one", ["a b"]], ["too long a name", ["x".repeat(41)]], ["a comma in one", ["a,b"]]] as const) await check(`the seats: ${what}`, "the seats", make({ seats }));
  const batch = (seats: string[]) => () => void S.approvalCard({ ...BATCH, seats });
  await check("the seats of a batch in another order", "the seats", batch(["checker", "builder"]));
  await check("one seat twice", "the seats", batch(["builder", "builder"]));
  await check("40 seats", COUNTS, batch(Array.from({ length: 40 }, (_, i) => `seat-${10 + i}`)));
  await check("41 seats", "the seats", batch(Array.from({ length: 41 }, (_, i) => `seat-${10 + i}`)));
  await check("two seats on a deploy", "one signature is for several seats only", make({ seats: ["builder", "checker"] }));
  await check("two seats on a change of rules that is no batch", "one signature is for several seats only", () => void S.approvalCard({ ...BATCH, target: "rules-of-the-house" }));
  await check("two seats on another step that names a batch", "one signature is for several seats only", () => void S.approvalCard({ ...BATCH, step: "deploy" }));
  for (const policy of ["", "a b", "x".repeat(65)]) await check(`the policy ${JSON.stringify(policy).slice(0, 8)}`, "the policy", make({ policy }));
  for (const [what, made] of [["without milliseconds", "2026-12-30T18:59:00Z"], ["with another zone", "2026-12-30T11:59:00.000-07:00"], ["a day that isn't", "2026-02-30T18:59:00.000Z"], ["a number", 1798657140000], ["empty", ""], ["a year of six digits", "-000001-12-30T18:59:00.000Z"]] as const) await check(`made: ${what}`, "the times", make({ made }));
  await check("ends when it was made", "the times", make({ ends: APPROVAL.made }));
  await check("ends before it was made", "the times", make({ ends: "2026-12-30T18:58:59.999Z" }));
  await check("ends in another form", "the times", make({ ends: "2026-12-30T20:59:00Z" }));
  await check("ends in a year of six digits", "the times", make({ ends: "+010000-01-01T00:00:00.000Z" }));
  for (const n of ["0F".repeat(16), "0f".repeat(15), "0f".repeat(17), ""]) await check(`the number ${n.slice(0, 4)} of ${n.length}`, "the number", make({ number: n }));

  const back = (over: object) => () => void S.revocationCard({ ...REVOCATION, ...over });
  const many = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(32, "0"));
  await check("a revocation", COUNTS, back({}));
  await check("a revocation of 200", COUNTS, back({ numbers: many(200) }));
  for (const [what, numbers] of [["201", many(201)], ["none", []], ["one twice", [REVOCATION.numbers[0], REVOCATION.numbers[0]]], ["another order", [...REVOCATION.numbers].reverse()], ["not a number", ["0f"]], ["not a list", "0f".repeat(16)]] as const) await check(`a revocation: ${what}`, "not 1 to 200 numbers", back({ numbers }));
  await check("a revocation with another kind of time", "the time", back({ made: "2026-12-30T18:59:30Z" }));
  await check("a revocation with a field too many", "not a revocation's fields", back({ why: "x" }));

  // ---------- reading a card ----------
  const card = S.approvalCard(APPROVAL), plain = S.approvalCard(NO_FILE), three = S.approvalCard(BATCH), taken = S.revocationCard(REVOCATION);
  const same = (text: string, kind: string, fields: object) => () => {
    const read = S.readCard(text), want = { kind, ...fields };
    if (JSON.stringify(read) !== JSON.stringify(want)) return `read as ${JSON.stringify(read)}`;
  };
  await check("the card with a file reads as what it was made from", COUNTS, same(card, "approval", APPROVAL));
  await check("the card without a file does too", COUNTS, same(plain, "approval", NO_FILE));
  await check("the card of a batch does too", COUNTS, same(three, "approval", BATCH));
  await check("the card with no version found does too", COUNTS, same(S.approvalCard({ ...APPROVAL, file: { ...APPROVAL.file!, version: null } }), "approval", { ...APPROVAL, file: { ...APPROVAL.file!, version: null } }));
  await check("the revocation does too", COUNTS, same(taken, "revocation", REVOCATION));
  const swap = (text: string, a: string | RegExp, b: string) => {
    const t = text.replace(a, () => b);
    if (t === text) throw new Error(`nothing to swap: ${a}`);
    return () => void S.readCard(t);
  };
  for (const [what, text, a, b, why] of [
    ["another kind of card", card, "approval-v3", "approval-v4", "not a card that this reader knows"],
    ["a line break at the end", card, /$/, "\n", "the card isn't in its one spelling"],
    ["a line more at the end", card, /$/, "\nNote: x", "the card isn't in its one spelling"],
    ["a line more in a revocation", taken, /$/, "\nNote: x", 'the card has no "Takes back"'],
    ["Windows line breaks", card, /\n/g, "\r\n", "the card isn't 1 to 12,000 plain characters"],
    ["a letter that only looks the same", card, "my-app@", "my-\u0430pp@", "the card isn't 1 to 12,000 plain characters"],
    ["two lines in another order", card, /(Policy: .*)\n(Made: .*)/, "Made: 2026-12-30T18:59:00.000Z\nPolicy: my-gate-1", 'the card has no "Policy"'],
    ["a line left out", card, /Policy: .*\n/, "", 'the card has no "Policy"'],
    ["the size left out", card, /Size: .*\n/, "", 'the card has no "Size"'],
    ["the version left out", card, /Version: .*\n/, "", 'the card has no "Version"'],
    ["a label in small letters", card, "Step:", "step:", 'the card has no "Step"'],
    ["two spaces after a label", card, "Step: ", "Step:  ", "the step"],
    ["no space after a label", card, "Step: ", "Step:", 'the card has no "Step"'],
    ["a size with a zero before it", card, "48213", "048213", "the file's size"],
    ["a size with a point", card, "48213", "48213.0", "the file's size"],
    ["a size in another writing", card, "48213", "4e4", "the file's size"],
    ["a size with another word", card, " bytes", " kB", "the file's size"],
    ["a size over the largest whole number", card, "48213", "9007199254740993", "the file's size"],
    ["the hash in capitals", card, HASH, HASH.toUpperCase(), "the sha256"],
    ["the hash called none beside a file", card, HASH, "none", "a file goes with its sha256"],
    ["a size where there is no file", plain, "File: not seen by the gate\n", "File: not seen by the gate\nSize: 1 bytes\n", 'the card has no "sha256"'],
    ["seats without the space", three, "builder, checker", "builder,checker", "the seats"],
    ["seats in another order", three, "builder, checker", "checker, builder", "the seats"],
    ["a time without milliseconds", card, ".000Z", "Z", "the times"],
    ["an empty card", card, card, "", "the card isn't 1 to 12,000 plain characters"],
    ["only its first line", card, /\n[^]*/, "", 'the card has no "Step"'],
  ] as const) await check(`a card with ${what}`, why, swap(text, a, b));
  await check("a card that is no text", "the card isn't 1 to 12,000 plain characters", () => void S.readCard({} as string));
  await check("a card of 12,001 characters", "the card isn't 1 to 12,000 plain characters", () => void S.readCard("x".repeat(12_001)));
  await check("a card's name is its sha256", COUNTS, async () => ((await S.cardName(card)) === [...(await sha256(card))].map((b) => b.toString(16).padStart(2, "0")).join("") ? null : "another name"));
  await check("a name for a text with other characters", "the card isn't 1 to 12,000 plain characters", () => S.cardName("caf\u00e9").then(() => null));

  // ---------- what a gate asks with ----------
  const times = { made: APPROVAL.made, ends: APPROVAL.ends, number: APPROVAL.number };
  const less = ({ made: _m, ends: _e, number: _n, ...rest }: S.ApprovalFields) => rest;
  const equal = (a: string, b: string) => (a === b ? undefined : `not the same: ${JSON.stringify(a)}`);
  const question = S.askText(less(APPROVAL));
  await check("a gate asks with the card's own lines, from the step to the policy", COUNTS, () => equal(question, `Step: publish\nTarget: npm:my-app@1.2.0\nFile: my-app-1.2.0.tgz\nSize: 48213 bytes\nVersion: 1.2.0\nsha256: ${HASH}\nFor: builder\nPolicy: my-gate-1`));
  for (const [what, fields] of [["a file", APPROVAL], ["no file", NO_FILE], ["a batch", BATCH]] as const) await check(`asked for with ${what}, the page shows the same card`, COUNTS, () => equal(S.cardFor(S.askText(less(fields)), times), S.approvalCard({ ...fields, ...times })));
  await check("a chat put empty lines and spaces around it", COUNTS, () => equal(S.cardFor(`\r\n  ${question.split("\n").join("  \r\n\r\n\t ")}\n\n`, times), card));
  await check("asked with a field too many", "not the fields of what is asked for", () => void S.askText(APPROVAL));
  await check("asked with a field left out", "not the fields of what is asked for", () => void S.askText((({ policy: _, ...rest }) => rest)(less(APPROVAL)) as S.Asked));
  await check("asked for a step that no card takes", "the step", () => void S.askText({ ...less(APPROVAL), step: "Publish" }));
  await check("a question with times and a number of its own", "the card isn't in its one spelling", () => void S.cardFor(`${question}\nMade: ${times.made}\nEnds: 2026-12-31T18:59:00.000Z\nNumber: ${times.number}`, times));
  await check("a question that is a whole card", 'the card has no "Step" where one belongs', () => void S.cardFor(card, times));
  await check("a question without its last line", 'the card has no "Policy" where one belongs', () => void S.cardFor(question.slice(0, question.lastIndexOf("\n")), times));
  await check("a question with two spaces in its target", "the target", () => void S.cardFor(question.replace("npm:my-app", "npm:  my-app"), times));
  await check("an empty question", 'the card has no "Step" where one belongs', () => void S.cardFor("", times));
  await check("a question that isn't a text", "what is asked for isn't a text", () => void S.cardFor([question] as unknown as string, times));
  await check("times with a field too many", "not the times and the number", () => void S.cardFor(question, { ...times, policy: "my-gate-2" } as typeof times));
  await check("times with one left out", "not the times and the number", () => void S.cardFor(question, { made: times.made, ends: times.ends } as typeof times));
  await check("times that no card takes", "the times", () => void S.cardFor(question, { ...times, ends: times.made }));

  // ---------- the key ----------
  const [main, spare, other] = await Promise.all([phone(), phone(), phone()]);
  const xy = main.spki.slice(27), start = main.spki.slice(0, 26);
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  // 91 bytes are 121 letters and 2 bits: the last letter's 4 other bits are free, so 15 more texts give the same bytes.
  const respelled = main.key.slice(0, -1) + letters[letters.indexOf(main.key.at(-1)!) + 1];
  const larger = new Uint8Array((await crypto.subtle.exportKey("spki", ((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"])) as CryptoKeyPair).publicKey)) as ArrayBuffer);
  await check("a key", COUNTS, async () => ((await S.readKey(main.key)).name === main.name ? null : "another name"));
  for (const [what, text, why] of [
    ["squeezed to 59 bytes", S.toText(join([0x30, 0x39], main.spki.slice(2, 23), [0x03, 0x22, 0x00, 2 + (xy[63] & 1)], xy.slice(0, 32))), "not a P-256 key"],
    ["in its mixed form", S.toText(join(start, [6 + (xy[63] & 1)], xy)), "not a P-256 key"],
    ["with a byte after its end", S.toText(join(main.spki, [0])), "not a P-256 key"],
    ["with a byte missing", S.toText(main.spki.slice(0, 90)), "not a P-256 key"],
    ["that isn't on the curve", S.toText(join(main.spki.slice(0, 90), [main.spki[90] ^ 1])), "not a P-256 key"],
    ["of another curve", S.toText(larger), "not a P-256 key"],
    ["in another spelling", respelled, "not the one spelling"],
    ["with padding", main.key + "==", "not base64url"],
    ["in the other alphabet", "+/" + main.key.slice(2), "not base64url"],
    ["with a space", " " + main.key, "not base64url"],
    ["with a letter more, which no bytes give", main.key + "AAA", "not base64url"],
    ["of 8,196 letters", "A".repeat(8196), "not base64url"],
    ["that is empty", "", "not base64url"],
    ["that is no text", 7 as unknown as string, "not base64url"],
  ] as const) await check(`a key ${what}`, why, () => S.readKey(text).then(() => null));

  // ---------- the page's address ----------
  await check("an address", COUNTS, () => void S.readPage(PAGE));
  for (const page of ["http://approvals.example.org", "https://approvals.example.org/", "https://approvals.example.org:8443", "https://Approvals.example.org", "https://approvals.example.org/page", "https://user@example.org", "https://localhost", "https://", "approvals.example.org", "https://-a.example.org", "https://a..example.org", null])
    await check(`the address ${page}`, "the page's address", () => void S.readPage(page as string));

  // ---------- the signature ----------
  const read = (record: unknown, keys: readonly string[] = [main.key, spare.key], page = PAGE) => S.readRecord(record, keys, page);
  const signed = (wrong?: Wrong, text = card) => async () => void (await read(await main.sign(text, wrong)));
  await check("a card signed on the phone", COUNTS, async () => {
    const r = await read(await main.sign(card));
    return r.kind === "approval" && r.target === APPROVAL.target && r.key === main.name && r.name === (await S.cardName(card)) && r.syncs && r.backed_up ? null : JSON.stringify(r);
  });
  await check("one signed with the spare says so", COUNTS, async () => ((await read(await spare.sign(card))).key === spare.name ? null : "another key"));
  await check("one signed with a key that stays on its device says so", COUNTS, async () => {
    const r = await read(await main.sign(card, { marks: 0x05 }));
    return !r.syncs && !r.backed_up ? null : JSON.stringify(r);
  });
  await check("one signed with a key that syncs and has no copy yet says so", COUNTS, async () => {
    const r = await read(await main.sign(card, { marks: 0x0d }));
    return r.syncs && !r.backed_up ? null : JSON.stringify(r);
  });
  await check("a revocation signed on the phone", COUNTS, async () => ((await read(await main.sign(taken))).kind === "revocation" ? null : "another kind"));
  await check("a card in another spelling, signed", "the card isn't in its one spelling", signed({}, card + "\n"));
  await check("one character changed in each line after signing", COUNTS, async () => {
    const r = await main.sign(card);
    for (const line of card.split("\n").slice(1)) {
      const last = line.at(-1)!, t = card.replace(line, line.slice(0, -1) + (last === "0" ? "1" : last === "r" ? "s" : last === "1" ? "2" : "0"));
      const why = await read({ ...r, card: t }).then(() => "counts", (e: Error) => e.message);
      if (t === card || why === "counts") return `${line}: ${t === card ? "not changed" : why}`;
    }
    return null;
  });
  await check("a signature made for another card", "signed for another card", async () => void (await read({ card, signature: (await main.sign(plain)).signature })));

  for (const [what, wrong, why] of [
    ["the making of a key in place of a signing", { client: { type: "webauthn.create" } }, "not a signing"],
    ["a payment's confirmation in place of a signing", { client: { type: "payment.get" } }, "not a signing"],
    ["another page", { client: { origin: "https://approvals.example.net" } }, "signed on another page"],
    ["the page without https", { client: { origin: "http://approvals.example.org" } }, "signed on another page"],
    ["a page under the page's own address", { client: { origin: "https://x.approvals.example.org" } }, "signed on another page"],
    ["the page's address with a slash", { client: { origin: PAGE + "/" } }, "signed on another page"],
    ["no page", { client: { origin: undefined } }, "signed on another page"],
    ["another page's frame", { client: { crossOrigin: true } }, "signed inside another page's frame"],
    ["another page's frame, named", { client: { crossOrigin: false, topOrigin: "https://example.net" } }, "signed inside another page's frame"],
    ["a frame mark that is a word", { client: { crossOrigin: "false" } }, "signed inside another page's frame"],
    ["no challenge", { client: { challenge: undefined } }, "signed for another card"],
    ["the challenge with padding", { client: { challenge: S.toText(await sha256(card)) + "=" } }, "signed for another card"],
    ["another address's hash", { host: "example.org" }, "made for another address"],
    ["no touch", { marks: 0x04 }, "nobody was there"],
    ["no face, finger or PIN", { marks: 0x19 }, "no face, finger or PIN"],
    ["no mark at all", { marks: 0 }, "nobody was there"],
    ["a copy of a key that has none", { marks: 0x15 }, "the phone's own marks contradict each other"],
    ["bytes that no mark names", { more: [1, 2, 3] }, "the phone's own data can't be read"],
  ] as const) await check(`signed with ${what}`, why, signed(wrong as Wrong));
  for (const [what, wrong] of [
    ["no word on frames", { client: { crossOrigin: undefined } }],
    ["a field that this reader doesn't know", { client: { other_keys_can_be_added_here: "yes" } }],
    ["more data that a mark names", { marks: 0x85, more: [0xa0] }],
  ] as const) await check(`signed with ${what}`, COUNTS, signed(wrong as Wrong));
  for (const [what, clientBytes] of [
    ["no JSON", new TextEncoder().encode("{")], ["null", new TextEncoder().encode("null")], ["a number", new TextEncoder().encode("7")], ["bytes that are no text", new Uint8Array([0x7b, 0xff, 0x7d])],
    ["one byte in it that is no text", join(new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge: S.toText(await sha256(card)), origin: PAGE }).slice(0, -1) + ',"x":"'), [0xff], new TextEncoder().encode('"}'))],
    ["a mark before it", join([0xef, 0xbb, 0xbf], new TextEncoder().encode("{}"))],
  ] as const) await check(`the browser's data: ${what}`, "the phone's own data can't be read", signed({ clientBytes }));

  // ---------- the two numbers ----------
  const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
  const big = (b: Uint8Array) => BigInt("0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join(""));
  const b32 = (n: bigint) => Uint8Array.from(n.toString(16).padStart(64, "0").match(/../g)!, (h) => parseInt(h, 16));
  const pair = (...parts: ArrayLike<number>[]) => ((b) => join([0x30, b.length], b))(join(...parts));
  const small = (raw: Uint8Array) => raw[0] > 0 && raw[0] < 0x80; // R's first byte needs no zero before it
  for (const [what, wrong] of [
    ["a needless zero before a number", { until: small, shape: (raw: Uint8Array) => pair([2, 33, 0], raw.slice(0, 32), number(raw.slice(32))) }],
    ["a byte after its end", { shape: (raw: Uint8Array) => join(der(raw), [0]) }],
    ["a byte after its end, its length raised", { until: small, shape: (raw: Uint8Array) => pair(der(raw).slice(2), [0]) }],
    ["a length that is wrong", { shape: (raw: Uint8Array) => ((d) => join([0x30, d[1] - 1], d.slice(2)))(der(raw)) }],
    ["another start", { shape: (raw: Uint8Array) => join([0x31], der(raw).slice(1)) }],
    ["a number of another kind", { shape: (raw: Uint8Array) => ((d) => join(d.slice(0, 2), [3], d.slice(3)))(der(raw)) }],
    ["its two numbers as they are, 64 bytes", { shape: (raw: Uint8Array) => raw }],
    ["a number below zero", { until: (raw: Uint8Array) => raw[0] >= 0x80, shape: (raw: Uint8Array) => pair([2, 32], raw.slice(0, 32), number(raw.slice(32))) }],
    ["a number of 33 bytes", { until: small, shape: (raw: Uint8Array) => pair([2, 33, 1], raw.slice(0, 32), number(raw.slice(32))) }],
    ["an empty number", { shape: (raw: Uint8Array) => pair([2, 0], number(raw.slice(32))) }],
    ["one number only", { shape: (raw: Uint8Array) => pair(number(raw.slice(0, 32))) }],
    ["three numbers", { shape: (raw: Uint8Array) => pair(number(raw.slice(0, 32)), number(raw.slice(32)), [2, 1, 1]) }],
  ] as const) await check(`a signature with ${what}`, "the signature isn't a strict pair of numbers", signed(wrong as Wrong));
  for (const [what, shape] of [
    ["zero as its first number", (raw: Uint8Array) => pair([2, 1, 0], number(raw.slice(32)))],
    ["zero as its second number", (raw: Uint8Array) => pair(number(raw.slice(0, 32)), [2, 1, 0])],
    ["the curve's order as its first number", (raw: Uint8Array) => pair(number(b32(N)), number(raw.slice(32)))],
    ["its two numbers swapped", (raw: Uint8Array) => pair(number(raw.slice(32)), number(raw.slice(0, 32)))],
    ["one bit changed", (raw: Uint8Array) => ((r) => ((r[63] ^= 1), der(r)))(raw.slice())],
  ] as const) await check(`a signature with ${what}`, "the signature isn't this key's", signed({ shape }));
  await check("a signature whose number begins with zeros", COUNTS, signed({ until: (raw) => raw[0] === 0 || raw[32] === 0 }));
  // Whoever has one good signature can make this second one without the key. So a card is used once by its number.
  await check("a good signature's mirror is good too", COUNTS, signed({ shape: (raw) => der(join(raw.slice(0, 32), b32(N - big(raw.slice(32))))) }));

  // ---------- whose signature ----------
  const good = await main.sign(card);
  await check("a key that the record brings and nobody gave", "signed with a key that isn't one of the owner's", async () => void (await read(await other.sign(card))));
  await check("another key's signature under the owner's name", "the signature isn't this key's", async () => void (await read({ card, signature: { ...(await other.sign(card)).signature, key: main.name } })));
  await check("the main key's signature under the spare's name", "the signature isn't this key's", async () => void (await read({ card, signature: { ...good.signature, key: spare.name } })));
  await check("a signature checked against another key than it names", "signed with another key", async () => void (await S.checkSignature(card, good.signature, await S.readKey(spare.key), S.readPage(PAGE))));
  await check("no key given", "signed with a key that isn't one of the owner's", async () => void (await read(good, [])));
  await check("a key given as a text, not in a list", "the keys aren't a list", async () => void (await read(good, main.key as unknown as string[])));
  await check("a broken key among those given", "not base64url", async () => void (await read(good, ["", main.key])));
  await check("read for another page", "signed on another page", async () => void (await read(good, [main.key], "https://approvals.example.net")));
  for (const [what, record, why] of [
    ["two signatures in a list", { card, signatures: [good.signature, good.signature] }, "not a record's fields"],
    ["one signature in a list", { card, signature: [good.signature] }, "signed with a key that isn't one of the owner's"],
    ["a field too many", { ...good, note: "x" }, "not a record's fields"],
    ["no signature", { card }, "not a record's fields"],
    ["nothing where the signature belongs", { card, signature: null }, "signed with a key that isn't one of the owner's"],
    ["a field too many in the signature", { card, signature: { ...good.signature, id: "x" } }, "not a signature's fields"],
    ["today's form of a record", { payload: APPROVAL, signature: "x", algorithm: "Ed25519", public_key: "x" }, "not a record's fields"],
    ["the signature in another spelling", { card, signature: { ...good.signature, client_data: good.signature.client_data + "=" } }, "not base64url"],
  ] as const) await check(`a record with ${what}`, why, async () => void (await read(record)));
  await check("no record", "not a record's fields", async () => void (await read(null)));
  await check("a list in place of a record", "not a record's fields", async () => void (await read([good])));

  // ---------- for this step, and now ----------
  const approval = S.readCard(card), bare = S.readCard(plain), rules = S.readCard(three), revoked = S.readCard(taken);
  const step = (over: object, a = approval) => () => S.whyNotStep(a, { ...STEP, ...over });
  await check("the step it was signed for", COUNTS, step({}));
  for (const [what, over, why] of [
    ["another step", { step: "deploy" }, "signed for another step"], ["another target", { target: "npm:my-app@1.2.1" }, "signed for another target"], ["another hash", { sha256: "b2".repeat(32) }, "signed for another sha256"],
    ["no hash", { sha256: null }, "signed for another sha256"], ["another seat", { seat: "checker" }, "signed for another seat"], ["no file here", { file: null }, "the card names a file, and none is seen here"],
    ["a file of another name", { file: { ...STEP.file, name: "x.tgz" } }, "signed for a file with another name"], ["a file of another size", { file: { ...STEP.file, size: 48214 } }, "signed for a file with another size"],
    ["a file of another version", { file: { ...STEP.file, version: "1.2.1" } }, "signed for a file with another version"], ["a file whose version isn't found", { file: { ...STEP.file, version: null } }, "signed for a file with another version"],
    ["a question with a field left out", { seat: undefined, sea: "builder" }, "the question needs exactly"], ["a question about a file with a field left out", { file: { name: STEP.file.name, size: STEP.file.size } }, "the question needs exactly"],
  ] as const) await check(`asked for ${what}`, why, step(over));
  await check("a card without a file, asked with none", COUNTS, () => S.whyNotStep(bare, { step: "deploy", target: NO_FILE.target, file: null, sha256: null, seat: "builder" }));
  await check("a card without a file, asked with one", "the card names no file, and there is one", () => S.whyNotStep(bare, { step: "deploy", target: NO_FILE.target, file: STEP.file, sha256: null, seat: "builder" }));
  for (const seat of BATCH.seats) await check(`a batch of rules, asked for ${seat}`, COUNTS, () => S.whyNotStep(rules, { step: "rule_change", target: "rules-batch:9", file: null, sha256: HASH, seat }));
  await check("a batch of rules, asked for a seat that it doesn't name", "signed for another seat", () => S.whyNotStep(rules, { step: "rule_change", target: "rules-batch:9", file: null, sha256: HASH, seat: "build" }));
  await check("a revocation in place of an approval", "not an approval", () => S.whyNotStep(revoked, STEP));

  const time = (over: object, a = approval) => () => S.whyNotNow(a, { ...TIME, ...over });
  const from = Date.parse(APPROVAL.made), to = Date.parse(APPROVAL.ends);
  for (const [what, over, why] of [
    ["now", {}, COUNTS], ["another policy", { policy: "my-gate-2" }, "signed under another policy"], ["the moment it was made", { now: from, skew_ms: 0 }, COUNTS], ["a millisecond before", { now: from - 1, skew_ms: 0 }, "made in the future"],
    ["a clock that is a minute behind", { now: from - 60_000 }, COUNTS], ["a clock that is further behind", { now: from - 60_001 }, "made in the future"], ["the last millisecond", { now: to - 1 }, COUNTS], ["its end", { now: to }, "it has ended"],
    ["a policy that allows just as long", { most_ms: to - from }, COUNTS], ["a policy that allows less", { most_ms: to - from - 1 }, "it lasts longer than the policy allows"],
    ["no time", { now: NaN }, "a time isn't a number"], ["a time as text", { now: "2026" }, "a time isn't a number"], ["no longest time", { most_ms: undefined }, "a time isn't a number"], ["no word on the clocks", { skew_ms: undefined }, "a time isn't a number"], ["a question with a field left out", { policy: undefined, polic: "x" }, "the question needs exactly"],
  ] as const) await check(`asked at ${what}`, why, time(over));
  await check("a revocation asked for its time", "not an approval", () => S.whyNotNow(revoked, TIME));
  return out;
}
