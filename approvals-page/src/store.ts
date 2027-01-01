// What the approvals page keeps, and everything that it does with it. Nothing in here can sign: an approval is a card that
// the owner signed with a passkey on their own phone. The page checks it, keeps it and hands it to the gates, and each gate
// checks it again by itself, against the keys that its own policy names.
//
// The setup token works once, to give the page its first key. After that every change is a card signed on the phone: an
// approval, a revocation, the freeze, the spare key. Even the list of approvals opens only with a key.
import * as S from "./owner-signature.mjs";
import { PAGE_CARD, PAGE_CARD_MS, hex, readPageCard, type PageCard } from "./cards.ts";

export const MIN_TOKEN = 32; // a shorter setup token opens nothing: it could be guessed
export const MOST_APPROVALS = 1000; // on file at once; none is dropped to make room for another
const WAIT_MS = 10 * 60_000; // how long an approval's card may wait for its signature
const LONGEST_MS = 24 * 3_600_000; // how long an approval may count
const CLOCKS_MS = 60_000; // how far a card may be ahead of this clock
const OPEN_MS = 15 * 60_000; // how long the list stays open on one phone
const KEEP_MS = 7 * 86_400_000; // an approval stays on file for 7 days after its end
const KEEP_BACK_MS = 9 * 86_400_000; // a revocation for 9 days, so that it always outlives what it takes back

export type OwnerKey = {
  role: "main" | "spare";
  /** The sha256 of the key: it stands on the cards, in the records and in the gates' logs. */
  name: string;
  key: string;
  /** What the phone finds the key by. */
  id: string;
  since: string;
  /** Whether it travels with an Apple or Google account, by its own mark. */
  syncs: boolean;
  /** When it last signed something here. A spare that never has isn't known to work. */
  signed: string | null;
};
type State = {
  /** The one address that these keys work at: the phone ties a passkey to it. */
  page: string;
  /** The last part of the gates' address. It can't be guessed, so nobody else can watch what is approved. */
  door: string;
  keys: OwnerKey[];
  /** The sha256 of the setup token that was used: it opens nothing any more. */
  used_token: string;
  frozen: string | null;
  /** The numbers of the page's own cards that were used, each until its card would be too old anyway. */
  used: [string, number][];
  /** Who has the list open, each until its end, by the sha256 of what the phone was given. */
  open: [string, number][];
};
type Approval = { record: S.SignedRecord; key: string; number: string; ends: number };
type Back = { record: S.SignedRecord; numbers: string[]; made: number };
type Out = { status: number; body: Record<string, unknown> };

const no = (status: number, error: string): Out => ({ status, body: { error } });
const yes = (body: Record<string, unknown>): Out => ({ status: 200, body });
const said = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 300);
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** Three groups of four signs, without those that look alike: 60 bits, and short enough to be typed once. */
const newDoor = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b, i) => (i && i % 4 === 0 ? "-" : "") + "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
/** Why a card can't be taken at this moment, or null: it is signed soon after it was made. */
const timeProblem = (made: string, now: number, wait: number) =>
  Date.parse(made) > now + CLOCKS_MS ? "it is dated in the future" : now - Date.parse(made) > wait ? "it waited too long for its signature: make a new one" : null;

export class ApprovalsStore {
  state: any;
  now: () => number = () => Date.now();
  constructor(state: any) {
    this.state = state;
  }

  /** One request at a time, from its first look to its last write; an error is an answer too. */
  async fetch(req: Request): Promise<Response> {
    const what = new URL(req.url).pathname.slice(1), sent: any = await req.json();
    const out: Out = await this.state.blockConcurrencyWhile(() =>
      this.act(what, sent).catch((e: unknown) => no(503, `The page's store didn't answer (${said(e)}). Press the same button again: nothing is done twice.`)),
    );
    return new Response(JSON.stringify(out.body), { status: out.status });
  }

  private async act(what: string, sent: any): Promise<Out> {
    const s: State | undefined = await this.state.storage.get("state"), now = this.now();
    if (what === "keys") return yes({ page: s?.page ?? null, frozen: s?.frozen ?? null, keys: (s?.keys ?? []).map(({ role, name, key, id }) => ({ role, name, key, id })) });
    if (what === "gates") return this.gates(s, sent.door, now);
    if (what === "status") return this.status(s, sent.pass, now);
    if (what === "token") return this.tokenProblem(s, sent).then((why) => (why ? no(401, why) : yes({})));
    if (what === "sign") return this.sign(s, sent, now);
    return no(404, "Nothing here.");
  }

  // ---------- reading ----------

  /** Everything on file that is young enough, the numbers of what was taken back, and the names of what is too old: that goes
   * with the next write. */
  private async onFile(now: number): Promise<{ approvals: Approval[]; backs: Back[]; gone: Set<string>; old: string[] }> {
    const a: Map<string, Approval> = await this.state.storage.list({ prefix: "a:" }), b: Map<string, Back> = await this.state.storage.list({ prefix: "b:" });
    const old = [...[...a].filter(([, x]) => x.ends + KEEP_MS <= now), ...[...b].filter(([, x]) => x.made + KEEP_BACK_MS <= now)].map(([k]) => k);
    const backs = [...b].filter(([k]) => !old.includes(k)).map(([, x]) => x);
    return { approvals: [...a].filter(([k]) => !old.includes(k)).map(([, x]) => x), backs, gone: new Set(backs.flatMap((x) => x.numbers)), old };
  }

  private async gates(s: State | undefined, door: unknown, now: number): Promise<Out> {
    if (!s || door !== s.door) return no(404, "Nothing here. The address for the gates stands on the page, once it is open.");
    if (s.frozen) return { status: 423, body: { frozen: true, error: "The owner has frozen this page: it approves nothing until the owner lifts that." } };
    // What was taken back isn't handed out any more. The revocation goes along too, for a gate's own log; but it counts there
    // only as long as that gate knows the key that signed it, and here it always counts.
    const { approvals, backs, gone } = await this.onFile(now);
    return yes({ approvals: [...approvals.filter((a) => !gone.has(a.number)), ...backs].map((x) => x.record) });
  }

  private async status(s: State | undefined, pass: unknown, now: number): Promise<Out> {
    const name = await sha256(String(pass));
    if (!s?.open.some(([n, until]) => n === name && until > now)) return no(401, "The list opens with your key.");
    const { approvals, gone } = await this.onFile(now), live = approvals.filter((a) => a.ends > now && !gone.has(a.number));
    return yes({
      gates: `${s.page}/approvals/${s.door}`,
      frozen: s.frozen,
      keys: s.keys.map(({ role, name, since, syncs, signed }) => ({ role, name, since, syncs, signed })),
      live: live.map((a) => ({ number: a.number, card: a.record.card, key: s.keys.find((k) => k.name === a.key)?.role })),
    });
  }

  // ---------- taking a signed card ----------

  private async sign(s: State | undefined, sent: any, now: number): Promise<Out> {
    const card = String(sent.record?.card);
    try {
      if (!card.startsWith(`${PAGE_CARD}\n`)) return await this.record(s, sent.record, now);
      let c: PageCard;
      try {
        c = readPageCard(card);
      } catch (e) {
        return refuse(e);
      }
      return await (c.do === "take the first key" ? this.setup(s, c.key, sent, now) : this.own(s, sent, now));
    } catch (e) {
      if (e instanceof Refused) return no(e.status, e.message);
      throw e;
    }
  }

  /** An approval, or a revocation. */
  private async record(s: State | undefined, record: S.SignedRecord, now: number): Promise<Out> {
    if (!s) return no(409, NO_KEY);
    const read = await S.readRecord(record, s.keys.map((k) => k.key), s.page).catch(refuse);
    const { approvals, gone, old } = await this.onFile(now), kept = { card: record.card, signature: record.signature };
    Object.assign(s.keys.find((k) => k.name === read.key)!, { syncs: read.syncs, signed: new Date(now).toISOString() });
    const late = timeProblem(read.made, now, WAIT_MS);
    if (read.kind === "revocation") {
      const numbers = new Set(approvals.map((a) => a.number));
      if (late) return no(409, `Nothing was taken back: ${late}.`);
      if (!read.numbers.every((n) => numbers.has(n))) return no(404, "Nothing was taken back: it names an approval that isn't on file here.");
      // The same card once more (a double tap, a lost answer) finds everything taken back already.
      if (read.numbers.some((n) => !gone.has(n))) await this.write(s, { [`b:${read.made}:${read.name}`]: { record: kept, numbers: read.numbers, made: Date.parse(read.made) } satisfies Back }, old);
      return yes({ taken_back: read.numbers });
    }
    const before = approvals.find((a) => a.number === read.number);
    if (before) return before.record.card !== record.card ? no(409, "Nothing was approved: its number was used before. Make a new card.") : gone.has(read.number) ? no(409, "Nothing was approved: this approval was taken back. Make a new card.") : yes({ approved: read.number, again: true });
    const why = s.frozen ? "the page is frozen: lift the freeze first" : (late ?? (Date.parse(read.ends) - Date.parse(read.made) > LONGEST_MS ? "it counts for more than 24 hours" : null));
    if (why) return no(409, `Nothing was approved: ${why}.`);
    if (approvals.length >= MOST_APPROVALS) return no(409, `Nothing was approved: the page holds ${approvals.length} approvals, as many as it can. Each leaves 7 days after its end.`);
    await this.write(s, { [`a:${read.made}:${read.number}`]: { record: kept, key: read.key, number: read.number, ends: Date.parse(read.ends) } satisfies Approval }, old);
    return yes({ approved: read.number });
  }

  /** A card of the page itself, read against the keys given: whose signature it has, and its times. */
  private async pageCardOf(record: S.SignedRecord, keys: OwnerKey[], page: string, now: number): Promise<{ card: PageCard; signer: OwnerKey }> {
    const card = readPageCard(record.card), signer = keys.find((k) => k.name === record.signature?.key);
    if (!signer) throw new Error("signed with a key that isn't one of the owner's");
    const marks = await S.checkSignature(record.card, record.signature, await S.readKey(signer.key), S.readPage(page));
    const why = card.page !== page ? "made for another page" : timeProblem(card.made, now, PAGE_CARD_MS);
    if (why) throw new Error(why);
    return { card, signer: { ...signer, syncs: marks.syncs, signed: new Date(now).toISOString() } };
  }

  private async own(s: State | undefined, sent: any, now: number): Promise<Out> {
    if (!s) return no(409, NO_KEY);
    const { card, signer } = await this.pageCardOf(sent.record, s.keys, s.page, now).catch(refuse);
    if (s.used.some(([n]) => n === card.number)) return no(409, "This card was used before, and what it asks for was done then. Nothing was changed now.");
    s.used = [...s.used.filter(([, until]) => until > now), [card.number, Date.parse(card.made) + PAGE_CARD_MS + CLOCKS_MS]];
    s.keys = s.keys.map((k) => (k.name === signer.name ? signer : k));
    let answer: Record<string, unknown> = {}, drop: string[] = [];
    if (card.do === "open the page") answer = await this.opened(s, now);
    else if (card.do === "freeze") s.frozen ??= new Date(now).toISOString();
    else if (card.do === "lift the freeze") s.frozen = null;
    else if (card.do === "make a new address for the gates") s.door = newDoor();
    else if (card.do === "take the spare") {
      // One key and one spare, never a third: a new one takes the old one's place, and only the main key can say so.
      const before = s.keys.find((k) => k.role === "spare")?.name ?? null;
      if (signer.role !== "main") return no(409, "Only your main key can change the spare. Nothing was changed.");
      if (card.instead !== before) return no(409, "The spare isn't the one that the card names any more. Make a new card. Nothing was changed.");
      if (card.key === signer.name) return no(409, "That is your main key. The spare is a key of its own, kept somewhere else. Nothing was changed.");
      s.keys = [signer, { ...(await this.newKey(sent, "spare", card.key, now).catch(refuse)) }];
      // What the old spare approved goes with it. Revocations stay: nothing that was taken back may count again.
      if (before) drop = [...(await this.state.storage.list({ prefix: "a:" }))].filter(([, a]) => a.key === before).map(([k]) => k);
    }
    await this.write(s, {}, [...new Set([...drop, ...(await this.onFile(now)).old])]);
    return yes({ done: card.do, frozen: s.frozen, ...answer });
  }

  // ---------- the first key ----------

  /** Why the setup token that was typed opens nothing, or null. */
  private async tokenProblem(s: State | undefined, sent: any): Promise<string | null> {
    const set = String(sent.setup_token ?? "").trim();
    if (!set) return "No setup token is set on this page yet. Its name there is SETUP_TOKEN.";
    if (set.length < MIN_TOKEN) return `The setup token set on this page has fewer than ${MIN_TOKEN} characters, so it opens nothing. Set a longer one.`;
    if ((await sha256(String(sent.token ?? "").trim())) !== (await sha256(set))) return "That isn't the setup token.";
    return s?.used_token === (await sha256(set)) ? "This setup token was used, and opens nothing any more. To begin anew, set a new one." : null;
  }

  /** The first key comes with the setup token. A page that has its keys begins anew only with a new token, which nobody can
   * set but through the account that the page runs in: that is the way back when the phone and the spare are both gone. */
  private async setup(s: State | undefined, name: string, sent: any, now: number): Promise<Out> {
    const why = await this.tokenProblem(s, sent);
    if (why) return no(401, why);
    if (s?.keys.some((k) => k.name === name)) return no(409, "The page has had this key before. Make a new one. Nothing was changed.");
    const key = await this.newKey(sent, "main", name, now).catch(refuse);
    const { signer } = await this.pageCardOf(sent.record, [key], sent.page, now).catch(refuse);
    const next: State = { page: sent.page, door: s?.door ?? newDoor(), keys: [signer], used_token: await sha256(String(sent.setup_token).trim()), frozen: s?.frozen ?? null, used: [], open: [] };
    const answer = await this.opened(next, now);
    // Whatever the old keys had approved is void with them.
    await this.write(next, {}, [...(await this.state.storage.list({ prefix: "a:" })).keys(), ...(await this.state.storage.list({ prefix: "b:" })).keys()]);
    return yes({ done: "take the first key", ...answer });
  }

  private async newKey(sent: any, role: OwnerKey["role"], name: string, now: number): Promise<OwnerKey> {
    if ((await S.readKey(sent.key)).name !== name) throw new Error("the key isn't the one that the card names");
    S.toBytes(sent.id);
    return { role, name, key: sent.key, id: sent.id, since: new Date(now).toISOString(), syncs: false, signed: null };
  }

  // ---------- writing ----------

  /** Opens the list for the phone that asked, for a while. The page keeps only the sha256 of what it gives. */
  private async opened(s: State, now: number): Promise<{ pass: string; until: string }> {
    const pass = hex(32), until = now + OPEN_MS;
    s.open = [...s.open.filter(([, u]) => u > now).slice(-9), [await sha256(pass), until]];
    return { pass, until: new Date(until).toISOString() };
  }

  /** The state, a new record and what goes, begun together with nothing awaited in between: the store takes them as one. */
  private async write(s: State, more: Record<string, unknown>, drop: string[]): Promise<void> {
    const all = [this.state.storage.put({ state: s, ...more })];
    for (let i = 0; i < drop.length; i += 128) all.push(this.state.storage.delete(drop.slice(i, i + 128)));
    await Promise.all(all);
  }
}

class Refused extends Error {
  status = 400;
}
const refuse = (e: unknown): never => {
  throw new Refused(`It doesn't count: ${said(e)}. Nothing was changed.`);
};
const NO_KEY = "This page has no key yet. Set it up first.";
