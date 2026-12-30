// Finds a wallet's seed phrase however it is written down: a word a line, numbered, wrapped, in a table, with commas or
// capitals, with a label or without one. The content screen (screen.ts) asks it about every request. Local and free, like
// the rest of that check; it says where, and never returns or logs the words.
//
// The sign is words of the BIP39 English list in a row, with only digits, punctuation, markup and line ends between them.
// Ordinary text has no such row: in 244 MB of published packages and their documentation (28 million words, Dec 2026),
// every row of 12 or more list words with at least 11 different ones was a phrase or the list itself.
//
// It catches slips, not tricks: whoever means to can write a phrase in ways nobody could list, or send allow_secrets.
// Found only where the text says what they are: Electrum's phrases (the same list, a test of their own). Not found:
// phrases from other lists (other languages, Monero, SLIP-39).
import { createHash } from "node:crypto";
import { BIP39_ENGLISH } from "./bip39-english.ts";

// Published test phrases, not secrets: three development tools' own, and six BIP39 test vectors.
export const PUBLISHED_PHRASES: ReadonlySet<string> = new Set([
  "test test test test test test test test test test test junk", // Hardhat, Anvil
  "candy maple cake sugar pudding cream honey rich smooth crumble sweet treat", // Truffle develop
  "myth like bonus scare over problem client lizard pioneer submit female collect", // Ganache -d
  // the test vectors that Trezor's python-mnemonic and bitcoinjs/bip39 share
  "legal winner thank year wave sausage worth useful legal winner thank yellow",
  "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal will",
  "legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title",
  "letter advice cage absurd amount doctor acoustic avoid letter advice cage above",
  "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter always",
  "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic bless",
]);

const PLACE: ReadonlyMap<string, number> = new Map([...BIP39_ENGLISH].map((w, i) => [w, i]));
const PUBLISHED = [...PUBLISHED_PHRASES].map((p) => p.split(" ").map((w) => PLACE.get(w)!));
const LENGTHS: ReadonlySet<number> = new Set([12, 15, 18, 21, 24]);
const SHORTEST = 12;

/** The request speaks of a wallet's words somewhere: in the task, a title, a heading, a variable's name. */
const SPOKEN_OF = /mnemonic|seed|bip[ _-]?39|(?:recovery|secret|backup|wallet|pass)[ _-]?(?:phrase|words)|\b(?:12|15|18|21|24|twelve|twenty[ _-]?four)[ _-]words?\b/i;
/** What stands between the words and isn't one: line ends and tabs written as "\n" or "\t", tags, entities. */
const BETWEEN = /\\[nrt]|<\/?[a-z][^<>]{0,80}>|&(?:[a-z]{2,8}|#\d{2,6});/gi;
/** "Word 7:" before each word. Only where every word has one: "word" is on the list itself. */
const COUNTED = /\bword[ \t_-]{0,3}(?:#|no\.?|number)?[ \t]{0,3}\d{1,2}\b/gi;

/** Not on the list, and nobody's slip for a word that is: the commonest words of English text, with all under 3 letters. */
const SMALL: ReadonlySet<string> = new Set(["the", "and", "for", "with", "from", "your", "are", "was"]);
const OFF = -1, NEVER = -2; // places of words that aren't on the list: one that may be a slip, one that can't be

// A word with its place on the list and where it stands. "plain": its line holds nothing but list words.
type Word = { place: number; line: number; sentence: number; paragraph: number; plain: boolean; field: number };
const GROUPS = ["field", "paragraph", "plain", "line", "sentence"] as const;

function read(lines: readonly string[], field: number): Word[] {
  const out: Word[] = [];
  const counted = lines.reduce((n, l) => n + (l.match(COUNTED)?.length ?? 0), 0) >= SHORTEST;
  let sentence = 0, paragraph = 0;
  lines.forEach((raw, line) => {
    sentence++;
    if (!raw.trim()) { paragraph++; return; }
    const from = out.length;
    const text = raw.normalize("NFKC").replace(BETWEEN, " ");
    for (const m of (counted ? text.replace(COUNTED, " ") : text).matchAll(/(\p{L}+)|[^\p{L}\s\d,_-]/gu)) {
      if (!m[1]) { sentence++; continue; }
      const word = m[1].toLowerCase();
      out.push({ place: PLACE.get(word) ?? (word.length < 3 || SMALL.has(word) ? NEVER : OFF), line, sentence, paragraph, plain: false, field });
    }
    const here = out.slice(from), plain = here.every((w) => w.place >= 0);
    for (const w of here) w.plain = plain;
  });
  // A published phrase's words don't count: what stands around it is looked at without them.
  for (let i = 0; i < out.length; i++)
    for (const p of PUBLISHED) if (p.every((x, k) => out[i + k]?.place === x)) for (let k = 0; k < p.length; k++) out[i + k].place = NEVER;
  return out;
}

/** The rows of list words that stand in one field, one paragraph, on plain lines only, on one line, in one sentence. */
function* rows(words: readonly Word[], by: (typeof GROUPS)[number]): Generator<Word[]> {
  let row: Word[] = [];
  for (const w of words) {
    if (row.length && (w.place < 0 || w[by] !== row[0][by])) { yield row; row = []; }
    if (w.place >= 0) row.push(w);
  }
  if (row.length) yield row;
}

/** Words as a wallet draws them: nearly all different, and not in the list's own order, as in a piece of the list itself.
 * About one drawn phrase of 12 in 65,000 isn't seen as one. */
function drawn(places: readonly number[]): boolean {
  let down = 0;
  for (let i = 1; i < places.length; i++) if (places[i] < places[i - 1]) down++;
  return new Set(places).size >= 10 && down >= 2;
}

/** BIP39's own test: the phrase's last bits (one for every three words) are the first bits of the SHA-256 of the rest.
 * Of 12 words picked at random one in 16 passes, of 24 one in 256. */
function checksumHolds(places: readonly number[]): boolean {
  const bits = places.map((p) => p.toString(2).padStart(11, "0")).join("");
  const own = places.length / 3, rest = bits.slice(0, -own);
  const bytes = Uint8Array.from(rest.match(/.{8}/g)!, (b) => parseInt(b, 2));
  const [first] = createHash("sha256").update(bytes).digest();
  return first.toString(2).padStart(8, "0").startsWith(bits.slice(-own));
}

export type PhraseAt = { field: number; line: number; last: number };

/** Where a request holds a seed phrase: the field, and its first and last line there (counted from 0).
 * 1. A whole phrase, whether or not anything says what it is: a row of exactly 12, 15, 18, 21 or 24 list words whose
 *    checksum holds.
 * 2. Where the request speaks of a wallet's words: 12 or more in a row, whatever their checksum. One of each 12 may be
 *    off the list, if it could be a slip: a phrase with a misspelt word is what people ask about. A label's own words
 *    count when they are on the list ("seed", "phrase"), so a phrase with a word or two left out is found too. */
export function seedPhrases(fields: ReadonlyArray<readonly string[]>, most = 20): PhraseAt[] {
  const found: PhraseAt[] = [];
  const add = (row: readonly Word[]) => {
    const parts = new Map<number, Word[]>(); // a row can run over a field's border; it is named where most of it stands
    for (const w of row) { if (!parts.has(w.field)) parts.set(w.field, []); parts.get(w.field)!.push(w); }
    const own = [...parts.values()].reduce((a, b) => (b.length > a.length ? b : a));
    const field = own[0].field, line = own[0].line, last = own[own.length - 1].line;
    if (found.length < most && !found.some((p) => p.field === field && p.line <= last && line <= p.last)) found.push({ field, line, last });
  };
  const texts = fields.map(read);
  for (const words of texts)
    for (const by of GROUPS)
      for (const row of rows(words, by)) {
        const places = row.map((w) => w.place);
        if (LENGTHS.has(row.length) && drawn(places) && checksumHolds(places)) add(row);
      }
  if (!fields.some((lines) => lines.some((l) => SPOKEN_OF.test(l)))) return found;
  // Over the fields' borders too: a phrase can be cut in two between two pieces.
  const all = texts.flat();
  const weight = (w: Word | undefined) => (!w || w.place >= 0 ? 0 : w.place === OFF ? 1 : 2);
  let off = 0, from = -1; // off: what the last 12 words hold of others; from: where a stretch of such twelves began
  for (let i = 0; i <= all.length; i++) {
    off += weight(all[i]) - weight(all[i - SHORTEST]);
    const twelve = i < all.length && i >= SHORTEST - 1 && off <= 1 && drawn(all.slice(i - SHORTEST + 1, i + 1).filter((w) => w.place >= 0).map((w) => w.place));
    if (twelve && from < 0) from = i - SHORTEST + 1;
    if (!twelve && from >= 0) { add(all.slice(from, i)); from = -1; }
  }
  return found;
}
