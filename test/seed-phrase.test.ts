// The content screen finds a wallet's seed phrase in every form people write one down (src/seed-phrase.ts), and leaves
// ordinary text alone. Every phrase here is made at run time from the public word list and a fixed text: this file, like
// the older one, holds none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { BIP39_ENGLISH } from "../src/bip39-english.ts";
import { PUBLISHED_PHRASES, seedPhrases } from "../src/seed-phrase.ts";
import { BUILT_IN_POLICY, intakeCheck } from "../src/screen.ts";

const LIST = [...BIP39_ENGLISH];
const sha = (x: string | Uint8Array) => createHash("sha256").update(x).digest();
const bits = (b: Uint8Array) => [...b].map((x) => x.toString(2).padStart(8, "0")).join("");
const holds = (w: string[]) => {
  const all = w.map((x) => LIST.indexOf(x).toString(2).padStart(11, "0")).join(""), own = w.length / 3;
  return bits(sha(Uint8Array.from(all.slice(0, -own).match(/.{8}/g)!, (b) => parseInt(b, 2)))).startsWith(all.slice(-own));
};
const LENGTHS = [12, 15, 18, 21, 24];
const PLAIN = new Set(["word", "seed", "phrase", "secret"]); // left out, so that each case shows one thing
/** A phrase whose checksum holds: always the same one for the same name. */
function phrase(n: number, name = "a"): string[] {
  for (let i = 0; ; i++) {
    const rest = sha(`${name} ${n} ${i}`).subarray(0, (n * 4) / 3);
    const w = (bits(rest) + bits(sha(rest)).slice(0, n / 3)).match(/.{11}/g)!.map((b) => LIST[parseInt(b, 2)]);
    if (new Set(w).size === n && !w.some((x) => PLAIN.has(x))) { assert.ok(holds(w)); return w; }
  }
}
/** A phrase of 12 with this word in it, its checksum right. */
function phraseWith(word: string, name: string): string[] {
  const w = phrase(12, name).with(5, word);
  for (let i = 0; !holds(w); i++) w[11] = LIST[i];
  return w;
}
/** The same phrase with another last word, so that its checksum fails. */
function spoiled(n: number, name = "a"): string[] {
  const w = phrase(n, name);
  for (let i = LIST.indexOf(w[n - 1]) + 1; holds(w) || new Set(w).size < n; i++) w[n - 1] = LIST[i % 2048];
  return w;
}
const TASK = "Check this note for mistakes.";
const found = (output: string, task = TASK) => intakeCheck({ task, output });
const chunks = (w: string[], n: number) => Array.from({ length: Math.ceil(w.length / n) }, (_, i) => w.slice(i * n, i * n + n).join(" ")).join("\n");
const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

// The forms, each on one line or over several.
const ONE_LINE: Record<string, (w: string[]) => string> = {
  "plain": (w) => w.join(" "),
  "first letters large": (w) => w.map(cap).join(" "),
  "all large": (w) => w.join(" ").toUpperCase(),
  "commas": (w) => w.join(", "),
  "commas, no spaces": (w) => w.join(","),
  "numbered 1.": (w) => w.map((x, i) => `${i + 1}. ${x}`).join(" "),
  "numbered 1)": (w) => w.map((x, i) => `${i + 1}) ${x}`).join(" "),
  "numbered (1)": (w) => w.map((x, i) => `(${i + 1}) ${x}`).join("  "),
  "numbered #1": (w) => w.map((x, i) => `#${i + 1} ${x}`).join(", "),
  "numbered 1.x": (w) => w.map((x, i) => `${i + 1}.${x}`).join(" "),
  "a JSON array": (w) => JSON.stringify(w),
  "quotes": (w) => w.map((x) => `'${x}'`).join(" "),
  "dashes": (w) => w.join("-"),
  "tabs": (w) => w.join("\t"),
  "hard spaces": (w) => w.join("\u00a0"),
  "hard spaces, as written in a page": (w) => w.join("&nbsp;"),
  "a page's list": (w) => `<ol>${w.map((x) => `<li class="w">${x}</li>`).join("")}</ol>`,
  "line ends written as \\n": (w) => w.map((x, i) => `${i + 1}. ${x}`).join("\\n"),
  "numbered 1st:": (w) => w.map((x, i) => `${i + 1}${i % 10 > 2 || i === 10 || i === 11 || i === 12 ? "th" : ["st", "nd", "rd"][i % 10]}: ${x}`).join(", "),
  "named w1=": (w) => w.map((x, i) => `w${i + 1}=${x}`).join(" "),
  "rows of JSON": (w) => JSON.stringify(w.map((word, index) => ({ index, word }))),
  "spaces written as &#x20;": (w) => w.join("&#x20;"),
  "spaces written as \\u0020": (w) => w.join("\\u0020"),
};
const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx", "xxi", "xxii", "xxiii", "xxiv"];
const MANY_LINES: Record<string, (w: string[]) => string> = {
  "a word a line": (w) => w.join("\n"),
  "a word a line, numbered": (w) => w.map((x, i) => `${i + 1}. ${x}`).join("\n"),
  "a word a line, Windows": (w) => w.map((x, i) => `${i + 1} ${cap(x)}`).join("\r\n"),
  "a word a line, blank lines between": (w) => w.join("\n\n"),
  "bullets": (w) => w.map((x) => `- ${x}`).join("\n"),
  "four words a line": (w) => chunks(w, 4),
  "wrapped after seven": (w) => chunks(w, 7),
  "a table": (w) => `|  |  |\n|---|---|\n${w.map((x, i) => `| ${i + 1} | ${x} |`).join("\n")}`,
  "Word 1:": (w) => w.map((x, i) => `Word ${i + 1}: ${x}`).join("\n"),
  "word #1 -": (w) => w.map((x, i) => `word #${i + 1} - ${x}`).join("\n"),
  "boxes ticked": (w) => w.map((x, i) => `- [x] ${i + 1}. ${x}`).join("\n"),
  "letters a)": (w) => w.map((x, i) => `${String.fromCharCode(97 + i)}) ${x}`).join("\n"),
  "roman numbers": (w) => w.map((x, i) => `${ROMAN[i]}. ${x}`).join("\n"),
};
const FORMS = { ...ONE_LINE, ...MANY_LINES };

test("a whole phrase is found in every form with nothing that says what it is, at every length", () => {
  for (const n of LENGTHS)
    for (const [name, form] of Object.entries(FORMS)) {
      const hits = found(form(phrase(n)));
      assert.equal(hits.length, 1, `${n} words, ${name}: ${JSON.stringify(hits)}`);
      assert.equal(hits[0].kind, "seed_phrase"); assert.equal(hits[0].field, "output");
    }
});

test("list words around a whole phrase don't hide it: other lines, a heading, the same sentence's neighbours", () => {
  // Every word next to the phrase is on the list too, so the row of list words alone is longer than any phrase.
  for (const n of LENGTHS) {
    const w = phrase(n);
    for (const [name, form] of Object.entries(FORMS)) {
      const x = form(w);
      if (!name.includes("blank lines")) assert.equal(found(`secret\n\n${x}\n\nkeep this safe`).length, 1, `${n}, a heading and blank lines: ${name}`);
      assert.equal(found(`My notes, please check\n${x}\nkeep this safe, it is mine`).length, 1, `${n}, lines around: ${name}`);
    }
    for (const [name, form] of Object.entries(ONE_LINE)) assert.equal(found(`please keep this list safe\n${form(w)}\nkeep this list safe`).length, 1, `${n}, on a line of its own: ${name}`);
    assert.equal(found(`I wrote: ${w[0]}\n\n${w.slice(1).join("\n\n")} is the last`).length, 1, `${n}, begun and ended on lines with other words, blank lines between`);
    for (const name of ["plain", "commas", "all large", "dashes", "tabs"]) {
      const x = ONE_LINE[name](w);
      assert.equal(found(`This is the order. ${x}. Keep this safe.`).length, 1, `${n}, between two sentences: ${name}`);
      assert.equal(found(`I keep this safe: "${x}" please check`).length, 1, `${n}, in quotes: ${name}`);
    }
  }
});

test("a phrase that holds the word \"word\" itself is found, numbered too", () => {
  const w = phraseWith("word", "with a word");
  for (const [name, form] of Object.entries(FORMS)) assert.equal(found(form(w)).length, 1, name);
});

test("where the request speaks of a wallet's words, 12 in a row are enough, whatever their checksum", () => {
  const labels = ["Recovery phrase:\n\n", "My seed phrase is ", "mnemonic = ", "Backup words for the old wallet\n", "Wallet words: ", "Seed words:\n", "BIP39: ", "bip-39\n", "My secret recovery phrase, never share it with anybody!\n\n",
    "Secret words ", "pass phrase\n", "The passphrase is ", "These 12 words open my wallet: ", "to recover it, my twelve words ", "Twenty-four words for the Ledger:\n", "bitcoin seeds\n"];
  for (const n of LENGTHS) {
    const w = spoiled(n);
    for (const [name, form] of Object.entries(FORMS)) {
      const x = form(w);
      assert.deepEqual(found(x), [], `${n}, ${name}: with nothing that says so, and a checksum that fails, it passes`);
      for (const label of n === 12 ? labels : labels.slice(0, 3)) assert.equal(found(label + x).length, 1, `${n}, ${name}, after "${label.trim()}"`);
      assert.equal(found(x + "\n(that was my seed phrase)").length, 1, `${n}, ${name}: said after it`);
      const inTask = found(x, "Why does my wallet refuse this recovery phrase?");
      assert.deepEqual(inTask.map((h) => h.field), ["output"], `${n}, ${name}: said in the task, named where the words are`);
    }
  }
  assert.equal(found(JSON.stringify({ wallet: { seed: spoiled(12).join(" ") } })).length, 1, "a name in JSON");
});

test("the word \"seed\" or \"24 words\" alone doesn't make a phrase of an ordinary list; with a wallet beside it, it does", () => {
  const ordinary: [string, string][] = [
    ["Seeds in stock: tomato, onion, pepper, corn, garlic, pumpkin, melon, lemon, cherry, orange, grape, wheat, olive.", "Check this product list for typing mistakes."],
    ['random.seed(42)\nWORDS = ["apple", "river", "guitar", "banana", "ocean", "dragon", "castle", "pencil", "window", "forest", "puzzle", "rocket", "bridge", "candle", "garden"]', "Review this hangman game."],
    ["seed = 7; actions: move, jump, turn, stay, wait, push, lift, drop, open, close, use, end, start, talk, attack, defend", "Review this game's list of actions."],
    ["Write a title of at most 24 words. Topics: sport, music, travel, movie, fashion, art, school, science, health, food, animal, garden, history", "Check the brief."],
    ["seed list: cat dog fish bird horse lion tiger zebra monkey rabbit turtle spider whale", "Are these words easy for six-year-olds?"],
  ];
  for (const [text, task] of ordinary) {
    assert.deepEqual(found(text, task), [], text.slice(0, 40));
    assert.equal(found(text, `${task} It's for my wallet.`).length, 1, `with a wallet: ${text.slice(0, 40)}`);
  }
  const w = spoiled(12).join(" ");
  for (const what of ["wallet", "crypto", "bitcoin", "Ethereum", "Solana", "Ledger", "Trezor", "MetaMask", "Phantom", "phrase", "private key", "recovery"])
    for (const label of ["seed", "12 words", "twelve words", "24-word"]) assert.equal(found(`${label}, ${what}\n\n${w}`).length, 1, `${label}, ${what}`);
});

test("two phrases of one length on one line are found, though the row is longer than either", () => {
  for (const [n, many] of [[12, 2], [12, 3], [15, 2], [24, 2]] as const) {
    const all = Array.from({ length: many }, (_, i) => phrase(n, `side by side ${i}`));
    assert.equal(found(all.map((w) => w.join(" ")).join(" ")).length, 1, `${many} of ${n}`);
    assert.deepEqual(found([...all.slice(1), spoiled(n, "side by side 0")].map((w) => w.join(" ")).join(" ")), [], `${many} of ${n}, one of them with a wrong checksum: a row like any other`);
  }
});

test("a phrase with one misspelt word is found where the request says what it is; ordinary words between don't make one", () => {
  const w = spoiled(12), ask = "One word of my seed phrase must be wrong. Which?";
  for (const at of [0, 1, 6, 11]) {
    const x = w.with(at, "qwartz");
    assert.equal(found(x.join(" "), ask).length, 1, `the ${at + 1}. word`);
    assert.equal(found(x.map((y, i) => `${i + 1}. ${y}`).join("\n"), ask).length, 1, `the ${at + 1}. word, numbered`);
    assert.deepEqual(found(x.join(" ")), [], "with nothing that says so it passes");
  }
  assert.deepEqual(found(w.with(2, "qwartz").with(8, "zwiebak").join(" "), ask), [], "two of twelve: not found, and the comment says one");
  for (const small of ["of", "is", "the", "and", "for", "with", "from", "your", "are", "was"]) assert.deepEqual(found(w.with(6, small).join(" "), ask), [], `"${small}" is nobody's slip`);
});

test("too few words are no phrase, nor are many that are mostly the same", () => {
  const w = spoiled(12);
  assert.deepEqual(found("mnemonic: " + w.slice(0, 10).join(" ")), [], "ten");
  assert.equal(found("mnemonic: " + w.slice(0, 11).join(" ")).length, 1, "eleven: somebody left the last one out");
  assert.equal(found("seed phrase: " + w.slice(0, 10).join(" ")).length, 1, "the label's own words count along");
  assert.deepEqual(found("seed: " + "case return snow leopard ".repeat(9)), [], "as in a program");
  assert.deepEqual(found("mnemonic\n\n" + [...w.slice(0, 9), ...w.slice(0, 9)].join(" ")), [], "nine different words, twice");
  assert.equal(found("mnemonic\n\n" + [...w.slice(0, 10), ...w.slice(0, 2)].join(" ")).length, 1, "ten different of twelve");
});

test("published test phrases pass in every form, and hide nothing beside them", () => {
  assert.equal(PUBLISHED_PHRASES.size, 9);
  for (const p of PUBLISHED_PHRASES) {
    const w = p.split(" ");
    assert.ok(w.every((x) => BIP39_ENGLISH.has(x)) && LENGTHS.includes(w.length) && holds(w), p);
    for (const [name, form] of Object.entries(FORMS)) {
      assert.deepEqual(found(form(w)), [], `${p}: ${name}`);
      if (!name.startsWith("numbered") || !p.includes("legal")) assert.deepEqual(found(`mnemonic: ${form(w)}`), [], `${p}, with a label: ${name}`);
    }
    assert.equal(found(`mnemonic: "${p}"\nmnemonic: "${spoiled(12).join(" ")}"`).length, 1, "another one on the next line");
    assert.equal(found(`${p} ${phrase(12).join(" ")}`).length, 1, "another one right after it");
  }
});

test("the word list itself passes, whole and in pieces, also in code that speaks of mnemonics", () => {
  const code = readFileSync(new URL("../src/bip39-english.ts", import.meta.url), "utf8");
  assert.deepEqual(found(code, "Is this BIP39 mnemonic list right?"), []);
  assert.deepEqual(found(LIST.join("\n"), "Is this BIP39 mnemonic list right?"), []);
  for (const n of [12, 13, 24, 48, 200]) for (let from = 0; from + n <= 2048; from += 37)
    assert.deepEqual(found(`const list = ${JSON.stringify(LIST.slice(from, from + n))}; // the mnemonic's words`), [], `${n} words from ${from}`);
});

test("ordinary text passes even when the task speaks of a seed phrase: this server's own files", () => {
  const root = new URL("../", import.meta.url), files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(new URL(d, root))) { const p = d + n; if (n === "node_modules") continue; if (statSync(new URL(p, root)).isDirectory()) walk(p + "/"); else if (/\.(ts|mjs|html|md|json|jsonc|yml)$/.test(n) && !/package-lock/.test(n)) files.push(p); } };
  for (const d of ["src/", "web/", "scripts/", "owner-approvals/"]) if (existsSync(new URL(d, root))) walk(d);
  files.push("README.md", "wrangler.jsonc", "package.json");
  assert.ok(files.length >= 40, String(files.length));
  for (const f of files) assert.deepEqual(found(readFileSync(new URL(f, root), "utf8"), "Does this file hold a seed phrase or a recovery phrase?").filter((h) => h.kind === "seed_phrase"), [], f);
});

test("a hit names the field and the line where the words begin, once, and never the words", () => {
  const w = phrase(12), at = (output: string) => found(output).map((h) => h.line);
  assert.deepEqual(at(`one\ntwo\n\n${w.join(" ")}\nlast`), [4]);
  assert.deepEqual(at(`one\ntwo\n\n${w.map((x, i) => `${i + 1}. ${x}`).join("\n")}\nlast`), [4]);
  assert.deepEqual(at(`Recovery phrase:\n\n${w.join(" ")}`), [3]);
  assert.deepEqual(at(`Recovery phrase:\n${w.join(" ")}`), [2], "the older check's line, not told twice");
  assert.deepEqual(at(`Recovery phrase:\n${spoiled(12).join(" ")}`), [2], "nor here");
  assert.deepEqual(at(`${w.join(" ")}\nand\n${phrase(24, "b").join(" ")}`), [1, 3], "two phrases, two lines");
  const hits = intakeCheck({ title: "a title\nof four lines,\nthe last of which\nis sk-" + "Q7xT2mK9vB4nL8pR3sW6", output: `x\n${w.join(", ")}\nsk-` + "Q7xT2mK9vB4nL8pR3sW6" });
  assert.deepEqual(hits, [{ field: "title", line: 4, kind: "api_key" }, { field: "output", line: 2, kind: "seed_phrase" }, { field: "output", line: 3, kind: "api_key" }], "in the order of the request");
  assert.ok(!w.some((x) => JSON.stringify(hits).includes(x)));
  assert.equal(BUILT_IN_POLICY.version, "2a-v2", "a signed refusal says which check it was");
});

test("a phrase cut in two between two pieces is found where the request speaks of it", () => {
  const w = spoiled(12);
  assert.deepEqual(intakeCheck({ task: "Check my wallet's recovery phrase.", pieces: [{ text: `What I have of the\n${w.slice(0, 7).join(" ")}` }, { text: `${w.slice(7).join(" ")}\nis on the back.` }] }), [{ field: "pieces[0].text", line: 2, kind: "seed_phrase" }]);
});

test("letters joined in print and small slips of the keyboard's case don't hide a word", () => {
  const w = phrase(12).with(3, "find").with(7, "office"), joined = w.map((x) => x.replace("ffi", "\ufb03").replace("fi", "\ufb01"));
  assert.ok(joined.join("").includes("\ufb01") && joined.join("").includes("\ufb03"));
  assert.equal(found(`seed phrase: ${joined.join(" ")}`.replace("seed phrase: ", "seed phrase:\n\n")).length, 1);
});

test("what counts as a whole phrase is what BIP39 says: the same answer as @scure/bip39, where installed", async () => {
  let validate: ((m: string, l: string[]) => boolean) | null = null;
  try { validate = (await import("@scure/bip39" as string)).validateMnemonic; } catch (e: any) { if (!/Cannot find|ERR_MODULE_NOT_FOUND|ERR_PACKAGE_PATH/.test(String(e?.code ?? e?.message ?? e))) throw e; }
  let yes = 0, asked = 0;
  for (const n of LENGTHS) for (let i = 0; i < 300; i++) {
    const w = Array.from({ length: n }, (_, k) => LIST[sha(`row ${n} ${i} ${k}`).readUInt16BE(0) % 2048]);
    if (new Set(w).size < 10 || w.includes("seed")) continue; // "seed" is a label too
    const mine = seedPhrases([[w.join(" ")]]).length === 1; asked++;
    assert.equal(mine, holds(w), w.join(" "));
    if (validate) assert.equal(mine, validate(w.join(" "), LIST), w.join(" "));
    if (mine) yes++;
  }
  assert.ok(asked > 1400 && yes > 15 && yes < 90, `${yes} of ${asked}`); // about 300/16 + 300/32 + 300/64 + 300/128 + 300/256 = 36
});

/** The quickest of up to five runs, in milliseconds of this program's own processor time: it stops at the first one under
 * the limit. What other programs on the machine take meanwhile isn't counted; code that is slow is slow each time. */
const quickest = (run: () => unknown, limit: number): number => {
  let ms = Infinity;
  for (let n = 0; n < 5 && ms >= limit; n++) {
    const before = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(before); // microseconds
    ms = Math.min(ms, (user + system) / 1000);
  }
  return ms;
};

test("the look costs milliseconds at the longest fields, whatever they hold", () => {
  const long = (x: string) => x.repeat(Math.ceil(12000 / x.length)).slice(0, 12000);
  const shapes: Record<string, string> = {
    "list words": long(LIST.filter((_, i) => i % 7 === 3).reverse().join(" ") + " "), "phrases": long(Array.from({ length: 160 }, (_, i) => phrase(12, `p${i}`).join(" ")).join("\n") + "\n"),
    "the label": long("seed "), "word 1": long("word 1 "), "word and spaces": long("word" + " ".repeat(200)), "open tags": long("<a"), "a long tag": long("<a" + "b".repeat(90)), "entities": long("&ab"),
    "test": long("test "), "legal": long("legal winner thank year wave sausage worth useful "), "letters": long("a "), "one word": long("a"), "backslashes": long("\\n"), "blank lines": long("\n"),
  };
  for (const [name, x] of Object.entries(shapes)) {
    const req = { task: "seed phrase", pieces: [{ text: x }, { text: x }, { text: x }] };
    intakeCheck(req);
    const ms = quickest(() => intakeCheck(req), 150);
    assert.ok(ms < 150, `${name}: ${ms.toFixed(0)} ms`);
  }
});
