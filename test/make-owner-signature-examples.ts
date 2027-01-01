// Makes test/fixtures/owner-signature-examples.json: signed cards that the approvals page, the gate and the check of a rules
// folder all read in their tests, so that the three can't come to read one record in three ways. Run by hand, and only when
// the card or the record gets another form:
//   node --experimental-strip-types test/make-owner-signature-examples.ts
// The keys are made here and thrown away; nobody can sign with them again. The cases that begin with "Chrome:" were signed on
// Dec 30, 2026 by the test passkey that Chrome 159 has for developers, on a made-up page; they are carried over as they are.
import { readFileSync, writeFileSync } from "node:fs";
import * as S from "../approvals-page/src/owner-signature.mjs";
import { APPROVAL, HASH } from "./owner-signature-cases.ts";
import { PAGE, phone, type Wrong } from "./software-phone.ts";

const [main, spare, stranger] = await Promise.all([phone(), phone(), phone()]);
const base = { page: PAGE, keys: [main.key, spare.key], policy: "my-gate-1", now: "2026-12-30T19:00:00.000Z", skew_ms: 60_000, most_ms: 86_400_000 };
const ask = { step: "publish", target: APPROVAL.target, file: APPROVAL.file, sha256: HASH, seat: "builder" };
const deploy = { ...APPROVAL, step: "deploy", target: "my-app:production@" + "b2".repeat(20), file: null, sha256: null, number: "1f".repeat(16) };
const askDeploy = { step: "deploy", target: deploy.target, file: null, sha256: null, seat: "builder" };
const batch = { ...deploy, step: "rule_change", target: "rules-batch:9", sha256: HASH, seats: ["builder", "checker", "tester"], number: "2f".repeat(16) };
const askBatch = { step: "rule_change", target: batch.target, file: null, sha256: HASH, seat: "tester" };

type Example = { what: string; keys?: string[]; record: unknown; ask?: object; now?: string; want: string | null };
const file = new URL("./fixtures/owner-signature-examples.json", import.meta.url);
const chrome = (JSON.parse(readFileSync(file, "utf8")).cases as Example[]).filter((c) => c.what.startsWith("Chrome:"));
if (chrome.length !== 5) throw new Error(`${chrome.length} cases of Chrome's in the old file, not 5`);
const cases: Example[] = [];
const add = (what: string, record: unknown, want: string | null, ask?: object, now?: string) => cases.push({ what, record, ...(ask ? { ask } : {}), ...(now ? { now } : {}), want });
const card = S.approvalCard(APPROVAL), other = S.approvalCard(deploy), three = S.approvalCard(batch);
const taken = S.revocationCard({ made: "2026-12-30T18:59:30.000Z", numbers: [APPROVAL.number, deploy.number] });
const good = await main.sign(card);

add("a file's publishing, signed on the phone", good, null, ask);
add("the same, signed with the spare", await spare.sign(card), null, ask);
add("the same, signed with a key that stays on its device", await main.sign(card, { marks: 0x05 }), null, ask);
add("a deploy, where the gate sees no file", await main.sign(other), null, askDeploy);
add("a batch of rules for three seats, asked for the last", await main.sign(three), null, askBatch);
add("the same, asked for the first", await main.sign(three), null, { ...askBatch, seat: "builder" });
add("a file in which no version was found", await main.sign(S.approvalCard({ ...APPROVAL, file: { ...APPROVAL.file!, version: null } })), null, { ...ask, file: { ...APPROVAL.file, version: null } });
add("two approvals taken back", await main.sign(taken), null);

for (const [label, from, to] of [["step", "Step: publish", "Step: release"], ["target", "my-app@1.2.0", "my-app@1.2.1"], ["file's name", "File: my-app-1.2.0.tgz", "File: my-app-1.2.1.tgz"], ["size", "48213", "48214"], ["version", "Version: 1.2.0", "Version: 1.2.1"], ["sha256", "sha256: a", "sha256: b"], ["seat", "For: builder", "For: builde"], ["policy", "my-gate-1", "my-gate-2"], ["day it was made", "Made: 2026-12-30", "Made: 2026-12-29"], ["day it ends", "Ends: 2026-12-30", "Ends: 2026-12-31"], ["number", "Number: 0", "Number: 1"]]) {
  if (!card.includes(from)) throw new Error(label);
  add(`one character of the ${label} changed after signing`, { ...good, card: card.replace(from, to) }, "signed for another card", ask);
}
add("the card with a line break at its end, signed", await main.sign(card + "\n"), "the card isn't in its one spelling", ask);
add("another kind of card, signed", await main.sign(card.replace("approval-v3", "approval-v4")), "not a card that this reader knows", ask);

const wrong = async (what: string, w: Wrong, want: string) => add(what, await main.sign(card, w), want, ask);
await wrong("signed with no face, finger or PIN", { marks: 0x19 }, "no face, finger or PIN: that mark is missing");
await wrong("signed with nobody there", { marks: 0x04 }, "nobody was there: the mark of a touch is missing");
await wrong("signed on another page", { client: { origin: "https://approvals.example.net" }, host: "approvals.example.net" }, "signed on another page");
await wrong("signed with a key that belongs to another address", { host: "example.org" }, "made for another address");
await wrong("signed inside another page's frame", { client: { crossOrigin: true } }, "signed inside another page's frame");
await wrong("the making of a key in place of a signing", { client: { type: "webauthn.create" } }, "not a signing: a key was made, or something else");
add("signed with a key that isn't the owner's", await stranger.sign(card), "signed with a key that isn't one of the owner's", ask);
add("a stranger's signature under the owner's key's name", { card, signature: { ...(await stranger.sign(card)).signature, key: main.name } }, "the signature isn't this key's", ask);
add("the signature of another card", { card, signature: (await main.sign(other)).signature }, "signed for another card", ask);
add("a record with two signatures", { card, signatures: [good.signature, (await spare.sign(card)).signature] }, "not a record's fields", ask);
add("a record in the form for several owners", { payload: { format: "several-owners" }, signatures: [good.signature] }, "not a record's fields", ask);
add("a record with a field too many", { ...good, note: "please" }, "not a record's fields", ask);

add("asked for another step", good, "signed for another step", { ...ask, step: "deploy" });
add("asked for another target", good, "signed for another target", { ...ask, target: "npm:my-app@1.2.1" });
add("asked for a file with another hash", good, "signed for another sha256", { ...ask, sha256: "b2".repeat(32) });
add("asked for a file of another size", good, "signed for a file with another size", { ...ask, file: { ...APPROVAL.file, size: 48214 } });
add("asked where no file is seen", good, "the card names a file, and none is seen here", { ...ask, file: null });
add("a card without a file, asked where one is seen", await main.sign(other), "the card names no file, and there is one", { ...askDeploy, file: APPROVAL.file });
add("asked by another seat", good, "signed for another seat", { ...ask, seat: "checker" });
add("asked after its end", good, "it has ended", ask, "2026-12-30T20:59:00.000Z");
add("asked before it was made", good, "made in the future", ask, "2026-12-30T18:57:59.999Z");
add("asked under another policy", await main.sign(S.approvalCard({ ...APPROVAL, policy: "my-gate-2" })), "signed under another policy", ask);
add("one that lasts longer than a day", await main.sign(S.approvalCard({ ...APPROVAL, ends: "2026-12-31T18:59:00.001Z" })), "it lasts longer than the policy allows", ask);

cases.push(...chrome);

// What a gate asks with, and the card that the page makes of it.
const asks = [APPROVAL, deploy, batch].map(({ made, ends, number, ...fields }) => ({ fields, text: S.askText(fields), times: { made, ends, number }, card: S.approvalCard({ ...fields, made, ends, number }) }));

const note = "Made by test/make-owner-signature-examples.ts. For each case: read the record with the keys (the case's own, where it has some) and the page; if that goes through and the card is an approval, ask whyNotStep with `ask`, then whyNotNow with policy, now (the case's own, where it has one), skew_ms and most_ms. `want` is the first reason why not, word for word, or null. For each of `asks`: askText(fields) is `text`, and cardFor(text, times) is `card`. The keys were made for this file and thrown away.";
writeFileSync(file, `{\n"note": ${JSON.stringify(note)},\n${Object.entries(base).map(([k, v]) => `"${k}": ${JSON.stringify(v)}`).join(",\n")},\n"cases": [\n${cases.map((c) => JSON.stringify(c)).join(",\n")}\n],\n"asks": [\n${asks.map((a) => JSON.stringify(a)).join(",\n")}\n]\n}\n`);
