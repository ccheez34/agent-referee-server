// Reads the JSON object out of an AI model's answer.
//
// The prompts ask for one JSON object and nothing else. Some sound answers come with a sentence around the object that
// has a brace in it ("the function returns {a: 1}"), or quote code inside a string in a way JSON doesn't allow: a
// pattern like \d, a raw line break. Reading from the first "{" to the last "}" loses all of those. That stays the
// first try; only when it fails is the object looked for.
//
// Looking never means choosing. The work under review is untrusted, and an answer may quote a ready-made one out of it.
// So an object counts only when no other answer can be meant: the answer's own key stands nowhere else in the text, the
// object isn't part of a broken one, and nothing after it looks like its own torn-off end. Otherwise the answer counts
// as unreadable, and the caller asks again, as it does for any answer it can't use.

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
 * character that JSON doesn't escape is a backslash ("\d" reads as backslash, d), and a raw line break or another
 * control character is written as its escape. */
export function repairStrings(s: string): string {
  let out = "";
  let inString = false;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (inString && c === "\\") {
      const escape = /^\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})/.exec(s.slice(k, k + 6))?.[0];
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

/** Whether an answer reads from its first "{" to its last "}" as it stands. One that was cut off at the token limit
 * counts only then: in what is left of an object, nothing is looked for. */
export const readsWhole = (text: string): boolean => whole(text).ok;

/** Whether a "{" starts a JSON object (a quoted name and a colon follow), unlike a brace in a sentence. */
const startsAsJson = (text: string, at: number) => /^\{\s*"(?:[^"\\]|\\.)*"\s*:/s.test(text.slice(at, at + 200));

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

/** At most this many characters are walked over in the search, some fifty times the longest answer the models may give,
 * so a long run of braces that lead nowhere can't keep the service busy. */
export const MAX_WALK = 2_000_000;

/**
 * The answer: the one object that carries `key`. Throws "<who> returned more than one answer" when a second one is or
 * may be there, and "<who> returned unparseable output" when none can be read. The same answer given twice is one.
 */
export function readAnswer(text: string, key: string, who: string): any {
  const first = whole(text);
  if (first.ok) return first.value;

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

  // The key anywhere else, however it is quoted, is another answer: one that can't be read, or the start of a broken one.
  const asKey = new RegExp(`(?:["']|[{,]\\s*)${key}\\\\*["']?\\s*:`, "gi");
  const elsewhere = [...text.matchAll(asKey)].some((m) => !found.some((f) => f.from <= m.index && m.index <= f.to));
  if (new Set(found.map((f) => JSON.stringify(f.value))).size > 1 || (found.length > 0 && elsewhere)) throw new Error(`${who} returned more than one answer`);
  if (!found.length || tornEnd(text.slice(found[0].to + 1))) throw new Error(`${who} returned unparseable output`);
  return found[0].value;
}
