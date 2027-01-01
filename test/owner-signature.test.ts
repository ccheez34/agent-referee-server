// approvals-page/src/owner-signature.mjs: the one reader of what an owner signed on their phone. The cases themselves are
// in owner-signature-cases.ts, which runs in other runtimes too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as S from "../approvals-page/src/owner-signature.mjs";
import { APPROVAL, COUNTS, runCases } from "./owner-signature-cases.ts";
import { phone } from "./software-phone.ts";

const here = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("every case of the reader gives what it has to", async () => {
  const cases = await runCases();
  const wrong = cases.filter((c) => (c.want === COUNTS ? c.got !== COUNTS : !c.got.startsWith(c.want)));
  assert.deepEqual(wrong, []);
  assert.equal(new Set(cases.map((c) => c.what)).size, cases.length, "two cases have one name");
  assert.equal(cases.length, 285); // a case that isn't asked any more is seen here
});

test("the shared examples read as they say, word for word", async () => {
  const x = JSON.parse(here("./fixtures/owner-signature-examples.json"));
  for (const c of x.cases) {
    let got: string | null;
    try {
      const card = await S.readRecord(c.record, c.keys ?? x.keys, x.page);
      got = card.kind === "approval" ? (S.whyNotStep(card, c.ask) ?? S.whyNotNow(card, { policy: x.policy, now: Date.parse(c.now ?? x.now), skew_ms: x.skew_ms, most_ms: x.most_ms })) : null;
    } catch (e) {
      got = (e as Error).message;
    }
    assert.equal(got, c.want, c.what);
  }
  for (const a of x.asks) {
    assert.equal(S.askText(a.fields), a.text);
    assert.equal(S.cardFor(a.text, a.times), a.card);
  }
  assert.equal(x.asks.length, 3);
  assert.equal(x.cases.length, 49);
  assert.equal(x.cases.filter((c: { want: string | null }) => c.want === null).length, 11);
});

test("a card changed in any way is refused, or says something else in its own one spelling", () => {
  // A fixed row of numbers, so that a failure comes back the next time.
  let seed = 20261230;
  const below = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % n;
  const signs = " \n0123456789:-.,/\\abcdefxyzABZ_@~!";
  const cards = [
    S.approvalCard(APPROVAL),
    S.approvalCard({ ...APPROVAL, file: null, sha256: null }),
    S.approvalCard({ ...APPROVAL, step: "rule_change", target: "rules-batch:9", file: null, seats: ["a", "b", "c"] }),
    S.revocationCard({ made: APPROVAL.made, numbers: ["0a".repeat(16), "0b".repeat(16)] }),
  ];
  let read = 0;
  for (let i = 0; i < 40_000; i++) {
    const card = cards[i % 4], at = below(card.length), sign = signs[below(signs.length)];
    const text = [card.slice(0, at) + sign + card.slice(at + 1), card.slice(0, at) + sign + card.slice(at), card.slice(0, at) + card.slice(at + 1)][below(3)];
    if (text === card) continue;
    let got: ReturnType<typeof S.readCard>;
    try {
      got = S.readCard(text);
    } catch {
      continue;
    }
    read++;
    const { kind, ...fields } = got;
    assert.equal(kind === "approval" ? S.approvalCard(fields as S.ApprovalFields) : S.revocationCard(fields as S.RevocationFields), text);
    assert.notDeepEqual(got, S.readCard(card));
  }
  assert.ok(read > 5_000, `only ${read} changed cards could be read at all`);
});

test("one bit changed anywhere in the card or in what the phone gave: it never counts", async () => {
  const main = await phone(), good = await main.sign(S.approvalCard(APPROVAL)), key = await S.readKey(main.key), page = S.readPage("https://approvals.example.org");
  await S.checkSignature(good.card, good.signature, key, page);
  let asked = 0;
  for (const part of ["authenticator_data", "client_data", "signature"] as const) {
    const bytes = S.toBytes(good.signature[part]);
    for (let bit = 0; bit < bytes.length * 8; bit++, asked++) {
      const b = bytes.slice();
      b[bit >> 3] ^= 1 << (bit & 7);
      await assert.rejects(S.checkSignature(good.card, { ...good.signature, [part]: S.toText(b) }, key, page), `${part}, bit ${bit}`);
    }
  }
  for (let bit = 0; bit < good.card.length * 7; bit++, asked++) {
    const at = Math.floor(bit / 7), text = good.card.slice(0, at) + String.fromCharCode(good.card.charCodeAt(at) ^ (1 << (bit % 7))) + good.card.slice(at + 1);
    await assert.rejects(S.checkSignature(text, good.signature, key, page), `card, bit ${bit}`);
  }
  assert.ok(asked > 4_000, `only ${asked} bits`);
});

test("the file stands by itself: no import, no network, no clock, plain letters, its own license", () => {
  const text = here("../approvals-page/src/owner-signature.mjs"), code = text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  assert.ok(text.startsWith("// SPDX-License-Identifier: MIT\n"));
  assert.match(text, /^[\n -~]*$/);
  for (const word of [/\bimport\s*[({"'*]/, /\brequire\b/, /\bfetch\b/, /\bDate\.now\b/, /new Date\(\)/, /\bprocess\b/, /\bsign\(/, /generateKey/, /console/]) assert.doesNotMatch(code, word);
});
