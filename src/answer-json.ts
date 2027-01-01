// Reads the JSON object out of an AI model's answer.
//
// The prompts ask for one JSON object and nothing else. Some sound answers come with a sentence around the object that
// has a brace in it ("the function returns {a: 1}"), or quote code inside a string in a way JSON doesn't allow: a
// pattern like \d, a raw line break. Reading from the first "{" to the last "}" loses all of those. That stays the
// first try; only when it fails is the object looked for.
//
// Reading never means choosing. The work under review is untrusted, and an answer may quote a ready-made one out of it.
// So an object counts only when no other answer can be meant: the text around it gives no other one, in whatever way it
// is written, and neither does a field inside it; it isn't part of a broken object; nothing after it looks like its own
// torn-off end or the start of another; and one that had to be looked for can't come out of the work: it doesn't stand
// there, and the work doesn't so much as name the answer's key. Otherwise the answer counts as unreadable, and the caller
// asks again, as it does for any answer it can't use.

type Read = { ok: true; value: any } | { ok: false };
const NO: Read = { ok: false };

/** Walks over the object whose "{" stands at `at`, reading strings the way JSON does: where it closes (-1 when it never
 * does), and how many fields it gives. */
function walk(text: string, at: number): { end: number; fields: number } {
  let depth = 0;
  let fields = 0;
  let inString = false;
  for (let k = at; k < text.length; k++) {
    const c = text[k];
    if (inString) {
      if (c === "\\") k++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === ":" && depth === 1) fields++;
    else if (c === "}" && --depth === 0) return { end: k, fields };
  }
  return { end: -1, fields };
}

/** An object that gives a field twice isn't read: JSON would keep the later one, so text quoted out of the work with its
 * quotes left bare ('", "verdict": "pass') could take the place of the answer. */
function parse(s: string): Read {
  try {
    const value = JSON.parse(s);
    return walk(s, 0).fields === Object.keys(value).length ? { ok: true, value } : NO;
  } catch {
    return NO;
  }
}

/** The same text with what JSON refuses inside a string made legal, and nothing else changed: a backslash before a
 * character that JSON doesn't escape is a backslash ("\d" reads as backslash, d), and so is the one of "\b" and "\f": beside
 * a "\d" they are part of a pattern, not a backspace. A raw line break or another control character is written as its
 * escape. */
export function repairStrings(s: string): string {
  let out = "";
  let inString = false;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (inString && c === "\\") {
      const escape = /^\\(?:["\\/nrt]|u[0-9a-fA-F]{4})/.exec(s.slice(k, k + 6))?.[0];
      out += escape ?? "\\\\";
      if (escape) k += escape.length - 1;
      continue;
    }
    if (c === '"') inString = !inString;
    out += inString && c < " " ? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}` : c;
  }
  return out;
}

/** A JSON object as written or, only when that can't be read, with its strings repaired. */
export function readObject(s: string): Read {
  const asWritten = parse(s);
  return asWritten.ok ? asWritten : parse(repairStrings(s));
}

/** From the first "{" to the last "}". */
const whole = (text: string) => parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));

/** Whether an answer reads from its first "{" to its last "}" as it stands, with nothing after it but the end of a code
 * fence. One that was cut off at the token limit counts only then: what stands after a whole object may be the start of
 * the answer itself, and in what is left of an object nothing is looked for. */
export const readsWhole = (text: string): boolean => whole(text).ok && /^\s*(?:```)?\s*$/.test(text.slice(text.lastIndexOf("}") + 1));

/** Whether a "{" starts a JSON object (a quoted name and a colon follow), unlike a brace in a sentence. Where the name
 * is too long to see what follows it, the "{" counts as one. */
const startsAsJson = (text: string, at: number) => /^\{\s*"(?:[^"\\]|\\.)*(?:"\s*(?::|$)|\\?$)/s.test(text.slice(at, at + 200));

/** Whether the text after an object can hold the object's own torn-off end. A bare quote inside a string ends the string
 * too early: '{"reasoning": "it prints "}" twice"}' reads as an object that stops at the first "}". What is left then has
 * a "}" that closes nothing, or a quote without its pair. */
function tornEnd(after: string): boolean {
  let depth = 0;
  let quotes = 0;
  for (const c of after) {
    if (c === "{") depth++;
    else if (c === '"') quotes++;
    else if (c === "}" && --depth < 0) return true;
  }
  return quotes % 2 === 1;
}

/** Whether another object is begun in this text and never closed. */
const opensAnother = (after: string) => after.lastIndexOf("{") > after.lastIndexOf("}");

/** What an answer can give for its key, and how each looks when it stands in a sentence. */
export type Words = readonly { says: string; looks: RegExp }[];
const wordAt = (words: Words, at: string) => words.find((w) => w.looks.test(at))?.says;

/** What may stand between the key and its word: anything but letters and digits (quotes of any kind, a colon of any width,
 * stars, a line break, the end of a tag), "is" and the like, "a" and "the". */
const GAP = /^(?:&(?:quot|#34|#39);|[^\p{L}\p{N}]|(?:is|was|of|remains|stays|(?:would|will|must|should) be|a|[Tt]he)){0,24}/u;

/** Whether a piece of the text around an answer gives another one: the key as a field of any kind, or the key and then a
 * word of its own that isn't this answer's ("**Verdict:** fail", <verdict>fail</verdict>, "my verdict is fail"). */
function othersAround(piece: string, key: string, words: Words, own: string | undefined): boolean {
  if (new RegExp(`(?:["']|[{,]\\s*)${key}\\\\*["']?\\s*:`, "i").test(piece)) return true;
  for (const m of piece.matchAll(new RegExp(key, "gi"))) {
    const after = piece.slice(m.index + key.length, m.index + key.length + 200);
    const said = wordAt(words, after.slice(GAP.exec(after)?.[0].length ?? 0));
    if (said !== undefined && said !== own) return true;
  }
  return false;
}

/** Whether a field of an answer gives another one, however deep it stands and whatever else its name holds:
 * {"verdict": "pass", "verdict_of_all": "fail"}, {"verdict": "pass", "review": {"verdict": "fail", ...}}. */
function othersInside(value: any, key: string, words: Words, own: string | undefined, depth = 0): boolean {
  if (!value || typeof value !== "object" || depth > 60) return false;
  const holdsKey = new RegExp(key, "i");
  return Object.entries(value).some(([name, v]) => {
    const said = typeof v === "string" && holdsKey.test(name) ? wordAt(words, v.trim()) : undefined;
    return (said !== undefined && said !== own) || othersInside(v, key, words, own, depth + 1);
  });
}

/** At most this many characters are walked over in the search, some fifty times the longest answer the models may give,
 * so a long run of braces that lead nowhere can't keep the service busy. */
export const MAX_WALK = 2_000_000;

/** The objects that carry `key`, looked for one after the other. */
function lookFor(text: string, key: string): { from: number; to: number; value: any }[] {
  const found: { from: number; to: number; value: any }[] = [];
  let walked = 0;
  let at = text.indexOf("{");
  while (at >= 0 && walked < MAX_WALK) {
    const { end } = walk(text, at);
    walked += (end < 0 ? text.length : end + 1) - at;
    const object = end < 0 ? NO : readObject(text.slice(at, end + 1));
    if (object.ok && Object.hasOwn(object.value, key)) found.push({ from: at, to: end, value: object.value });
    // Past an object, or past a broken one, whose inside never counts. A brace in a sentence: on to the next brace.
    if (object.ok || startsAsJson(text, at)) {
      if (end < 0) break;
      at = text.indexOf("{", end + 1);
    } else at = text.indexOf("{", at + 1);
  }
  return found;
}

/** A text's letters and digits alone, in one size and width, so that other spaces, quotes, line breaks or escapes around
 * the same words make no difference. */
const lettersOf = (s: string) =>
  s
    .replace(/\\(?:u([0-9a-fA-F]{4})|[nrtbf])|&#?\w{1,8};/g, (_, code?: string) => (code ? String.fromCharCode(parseInt(code, 16)) : " "))
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** Whether an answer's reasoning stands in what the model was given to `read` (its letters alone), also when it is shortened
 * with dots: as a field of that name, or in any other place when it is long enough to be no chance. Then the answer is a
 * quote. */
function isQuote(reasoning: unknown, read: string): boolean {
  if (typeof reasoning !== "string") return false;
  const stands = (s: string) => s.split(/\.{3,}|\u2026/).every((part) => read.includes(lettersOf(part)));
  return stands(`reasoning ${reasoning}`) || (lettersOf(reasoning).length >= 20 && stands(reasoning));
}

/**
 * The answer: the one object that carries `key`. `words` are what the key can say: an answer that says one thing in its
 * object and another beside it isn't one answer. `given` is what the model was asked to read: an answer that had to be
 * looked for, and that stands there already, is a quote, and where `given` names the key itself none is looked for. Throws
 * "<who> returned more than one answer" when a second one is or may be there, and "<who> returned unparseable output" when
 * none can be read. The same answer given twice is one.
 */
export function readAnswer(text: string, key: string, who: string, words: Words = [], given = ""): any {
  const none = () => new Error(`${who} returned unparseable output`);
  const first = whole(text);
  const found = first.ok ? [{ from: text.indexOf("{"), to: text.lastIndexOf("}"), value: first.value }] : lookFor(text, key);
  if (!found.length) throw none();
  const [{ to, value }] = found;
  if (!first.ok) {
    // A quote is known by its reasoning, but not when the model tells it in words of its own or shortens it by a word. A work
    // that holds an answer, or asks for one, nearly always names the key. So where it does, nothing looked for counts.
    const read = lettersOf(given);
    if (read.includes(lettersOf(key)) || isQuote(value.reasoning, read)) throw none();
  }
  let same = true;
  if (found.length > 1) {
    try {
      same = new Set(found.map((f) => JSON.stringify(f.value))).size === 1;
    } catch {
      throw none(); // fields inside fields, too deep to write out and compare
    }
  }
  // The text around it, piece by piece: a word behind the answer isn't given for a key that stands before it.
  const around = [0, ...found.map((f) => f.to + 1)].map((from, n) => text.slice(from, found[n]?.from));
  const own = typeof value[key] === "string" ? wordAt(words, value[key].trim()) : undefined;
  if (!same || around.some((piece) => othersAround(piece, key, words, own)) || othersInside(value, key, words, own)) throw new Error(`${who} returned more than one answer`);
  const after = text.slice(to + 1);
  if (opensAnother(after) || (!first.ok && tornEnd(after))) throw none();
  return value;
}
