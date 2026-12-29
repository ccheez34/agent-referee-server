// Health Durable Object (one instance, "global"): operator pause switches, rare failure events (payment facilitator,
// ledger, provider errors), and the list of paid judge matches that couldn't be judged (to refund by hand).
// Only rare things are written here, so it never becomes a hot spot: pause state is cached per isolate for 15 s.
import type { DOState, Env } from "./types.ts";

export type HealthEventKind = "settle_failure" | "facilitator_problem" | "credit_problem" | "ledger_error" | "provider_errors" | "out_of_tokens" | "sanctions_region_attempt" | "provider_account_problem" | "provider_auth_failed" | "provider_region_refused";
export type HealthEvent = { kind: HealthEventKind; at: number; detail: string; first_at?: number };
/** The alert kinds (PLAN 0.4): one entry per kind and detail, refreshed at most every 10 minutes, so a steady failure
 * can never push other events out of the list (fresh read, F3). */
const ALERT_KINDS: HealthEventKind[] = ["sanctions_region_attempt", "provider_account_problem", "provider_auth_failed", "provider_region_refused"];
const ALERT_REFRESH_MS = 10 * 60_000;
// A recurrence after this long is a new episode: its first_at starts again (fresh read of 30802a6, #2), so /admin/stats'
// "since" never reaches back to an alert that had lapsed.
const ALERT_EPISODE_MS = 24 * 3_600_000;
/** A wallet whose payment failed to settle after the work was delivered: what it owes, its strikes, and whether it's banned.
 * `damaged` holds a record that couldn't be read whole, as it was found, until the operator unblocks the wallet. */
export type WalletRecord = { owed_micro: number; strikes: number[]; permanent: boolean; history: { at: number; what: string; micro: number; detail: string }[]; damaged?: unknown; settling?: number };
/** Two strikes within this window (180 days) ban a wallet for good. */
export const STRIKE_WINDOW_MS = 180 * 86_400_000;
/** How long a wallet's record stays after it settled up, and a refund-list entry after it was marked refunded. */
export const KEEP_SETTLED_MS = 180 * 86_400_000;
/** A settle-up's mark on a wallet's record stays fresh this long: the payment's own time limit (120 s) and a margin. While
 * it is fresh, a second settle-up for the same wallet waits, so that one debt isn't paid twice. */
export const SETTLE_MARK_MS = 150_000;
/** The most one settle-up can pay ($1,000), in whole micro-USDC: far above any debt this service lets build up. */
export const MAX_SETTLE_MICRO = 1_000_000_000;
/** How the store knows a settle-up's payment: the transaction's hash; the name the route makes when a settlement names no
 * transaction; or the made-up name of a settle-up with payments switched off (tests and staging). */
export const SETTLE_TX_RE = /^(?:0x[0-9a-f]{64}|x402:[0-9a-f]{40}|off:[0-9]{1,16})$/;
/** A settle-up payment that no record could take (none on file, or a damaged one), kept for the operator. */
export type UnplacedPayment = { at: number; wallet: string; micro: number; tx: string };
const MAX_UNPLACED = 200;
const DAY_MS = 86_400_000;
export type Pause = { paid: boolean; reviews: boolean; auto?: string };
export type UnjudgedEntry = { match_id: string; tier: string; reason: string; at: number; payers: { seat: string; wallet: string | null; payment_hash?: string }[]; refunded?: boolean; refunded_at?: number };
/** When /health wasn't "ok", and why. Kept so that an outside monitor's alert can be matched to a cause afterwards: most of
 * what lasts only a moment leaves no other trace. Answers with the same status and reasons, no more than NOT_OK_GAP_MS
 * apart, are one entry, from the first to the last of them. */
export type NotOkEntry = { first_at: number; last_at: number; status: "down" | "degraded" | "paused"; reasons: string[] };
export const KEEP_NOT_OK_MS = 7 * DAY_MS;
export const NOT_OK_GAP_MS = 10 * 60_000;
export const MAX_NOT_OK = 50;
const isNotOkEntry = (e: any): e is NotOkEntry =>
  Number.isFinite(e?.first_at) && Number.isFinite(e.last_at) && ["down", "degraded", "paused"].includes(e.status) && Array.isArray(e.reasons) && e.reasons.every((r: unknown) => typeof r === "string");
/** Joins entries to a list and gives it back oldest first. Joining the same one again changes nothing, so a write that may
 * or may not have arrived can simply be sent again. */
export function joinNotOk(list: NotOkEntry[], more: NotOkEntry[]): NotOkEntry[] {
  let all = [...list];
  for (const e of more) {
    const near = all.filter((o) => o.status === e.status && o.reasons.join() === e.reasons.join() && o.first_at - e.last_at <= NOT_OK_GAP_MS && e.first_at - o.last_at <= NOT_OK_GAP_MS);
    const one = { ...e, first_at: Math.min(e.first_at, ...near.map((o) => o.first_at)), last_at: Math.max(e.last_at, ...near.map((o) => o.last_at)) };
    all = [...all.filter((o) => !near.includes(o)), one];
  }
  return all.sort((a, b) => a.last_at - b.last_at).slice(-MAX_NOT_OK);
}

const MAX_EVENTS = 300;
/** Alert entries are kept apart from MAX_EVENTS (one per kind and detail), so a flood of other events can't push an
 * alert out before its time is up (alerts code review 1, Sonnet and Luna). */
const MAX_ALERT_ENTRIES = 100;
const keepEvents = (events: HealthEvent[]) =>
  [...events.filter((e) => ALERT_KINDS.includes(e.kind)).slice(-MAX_ALERT_ENTRIES), ...events.filter((e) => !ALERT_KINDS.includes(e.kind)).slice(-MAX_EVENTS)].sort(
    (a, b) => a.at - b.at,
  );
const MAX_UNJUDGED = 500;
/** Past the cap, entries already refunded go first, oldest first; one still to refund goes only when nothing else can. */
export const capUnjudged = (list: UnjudgedEntry[], max = MAX_UNJUDGED) => {
  let over = list.length - max;
  return list.filter((e) => !(e?.refunded && over-- > 0)).slice(-max);
};
/** When a wallet's record may go: never while the wallet is refused, barred or owes; else `keep` after its last entry
 * (it settled up, or the operator unblocked it), and not before its strikes stop counting. A record that doesn't say all
 * of that in the form this service writes stays, for a person to look at, and doesn't hold up the others. */
export const recordDue = (r: WalletRecord, blocked: boolean, keep = KEEP_SETTLED_MS) => {
  const last = Array.isArray(r?.history) ? r.history.at(-1)?.at : undefined;
  const settled = !blocked && r?.permanent === false && r.owed_micro === 0 && r.damaged === undefined && Array.isArray(r.strikes) && r.strikes.every(Number.isFinite);
  return settled && Number.isFinite(last) ? Math.max(last! + keep, ...r.strikes.map((t) => t + STRIKE_WINDOW_MS)) : Infinity;
};
/** A wallet's record from what is on file, for the requests that read one. A record with a part missing, or not in the form
 * this service writes, breaks no request: what can be read of it is used, and the record itself goes along as `damaged`.
 * While it does, only the operator can let the wallet pay again: the lost part may be what it owes, or a strike. */
export const readRecord = (raw: unknown): WalletRecord | undefined => {
  if (raw === undefined || raw === null) return undefined;
  const r: any = raw;
  const strikes = Array.isArray(r.strikes) ? r.strikes.filter(Number.isFinite) : [];
  const history = Array.isArray(r.history) ? r.history.filter((h: any) => Number.isFinite(h?.at)) : [];
  const owes = Number.isFinite(r.owed_micro) && r.owed_micro >= 0;
  const whole = owes && typeof r.permanent === "boolean" && Array.isArray(r.strikes) && strikes.length === r.strikes.length && Array.isArray(r.history) && history.length === r.history.length;
  return whole ? r : { owed_micro: owes ? r.owed_micro : 0, strikes, permanent: r.permanent === true, history, damaged: raw };
};
/** Whether a record carries a fresh settle-up mark: set no longer than SETTLE_MARK_MS ago, and not in the future. */
export const markFresh = (r: WalletRecord | undefined, now: number) =>
  !!r && r.damaged === undefined && typeof r.settling === "number" && Number.isFinite(r.settling) && now >= r.settling && now - r.settling < SETTLE_MARK_MS;
/** Requests that read a wallet's record and then write it. */
const IN_TURN = new Set(["settle-failure", "settle-begin", "settle-end", "settled-up", "unblock"]);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export class Health {
  state: DOState;
  now: () => number = () => Date.now();
  private swept = false;
  private told = false;
  /** Requests that read a wallet's record and then write it run one after another in this object, so two of them can never
   * both act on one reading (a mark, a debt). Cloudflare already delivers a Durable Object's storage steps in turn; this
   * keeps it true wherever the class runs, the tests included. */
  private turn: Promise<unknown> = Promise.resolve();
  constructor(state: DOState, _env?: unknown) {
    this.state = state;
  }

  /** Settled records don't stay: a wallet's goes KEEP_SETTLED_MS after it settled up, a refunded entry as long after it
   * was marked. While one waits for its day, the alarm looks once a day. */
  private async sweep() {
    const st = this.state.storage, now = this.now();
    const recs = (await st.get<Record<string, WalletRecord>>("wallet_records")) ?? {};
    const blocked = (await st.get<string[]>("blocked_wallets")) ?? [];
    const due = Object.entries(recs).map(([w, r]) => [w, recordDue(r, blocked.includes(w))] as const);
    const gone = due.filter(([, at]) => at <= now);
    for (const [w] of gone) delete recs[w];
    if (gone.length) await st.put("wallet_records", recs);
    const list = (await st.get<UnjudgedEntry[]>("unjudged")) ?? [];
    // An entry marked refunded gets its date here, right after the marking (or now, if it was marked before dates were kept).
    const undated = list.filter((e) => e?.refunded && e.refunded_at === undefined);
    for (const e of undated) e.refunded_at = now;
    // As with the records: an entry whose date can't be read stays, for a person to look at.
    const dated = (e: UnjudgedEntry) => !!e?.refunded && Number.isFinite(e.refunded_at);
    const left = list.filter((e) => !(dated(e) && e.refunded_at! + KEEP_SETTLED_MS <= now));
    if (undated.length || left.length < list.length) await st.put("unjudged", left);
    // A payment that no record took goes when a settled record would. One whose date can't be read stays, for a person.
    const loose = (await st.get<UnplacedPayment[]>("settle_up_unplaced")) ?? [];
    const kept = loose.filter((p) => !(Number.isFinite(p?.at) && p.at + KEEP_SETTLED_MS <= now));
    if (kept.length < loose.length) await st.put("settle_up_unplaced", kept);
    if (due.some(([, at]) => at > now && at < Infinity) || left.some(dated) || kept.some((p) => Number.isFinite(p?.at))) await st.setAlarm(now + DAY_MS);
  }

  /** The daily look. If it fails, the next one is a day away: left to the platform, a failing alarm is tried again a few
   * times and then never. */
  async alarm() {
    await this.tidy();
    if (!this.swept) await this.state.storage.setAlarm(this.now() + DAY_MS);
  }

  /** The clean-up, beside a request or in the daily look: if it fails, the request goes on, and the next one tries again.
   * The log says so with the kind of error only, once in each start of this object until it works again. */
  private async tidy() {
    this.swept = true;
    try {
      await this.sweep();
      this.told = false;
    } catch (e) {
      this.swept = false;
      if (!this.told) console.error(JSON.stringify({ health_event: "clean_up_failed", detail: e instanceof Error ? e.name : "unknown" }));
      this.told = true;
    }
  }

  /** One wallet's standing from its record: blocked, what it owes, strikes, permanent; `settling` while a settle-up is
   * under way. A wallet blocked before records existed has no amount on file, and a damaged record can't be trusted for one:
   * only the operator can unblock it. */
  private standing(wallet: string, blocked: boolean, r: WalletRecord | undefined, now: number) {
    const unknown = !r || r.damaged !== undefined;
    return { wallet, blocked, owed_micro: unknown ? null : r.owed_micro, strikes: r ? r.strikes.filter((t) => now - t < STRIKE_WINDOW_MS).length : 0, permanent: !!r?.permanent || (blocked && unknown), ...(markFresh(r, now) ? { settling: true } : {}) };
  }

  async fetch(req: Request): Promise<Response> {
    const action = new URL(req.url).pathname.replace(/^\//, "");
    if (!IN_TURN.has(action)) return this.answer(req, action);
    const mine = this.turn.then(() => this.answer(req, action));
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  private async answer(req: Request, action: string): Promise<Response> {
    // Once per start of this object, so what was settled before this rule existed goes too.
    if (!this.swept) await this.tidy();
    const body: any = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const st = this.state.storage;
    if (action === "pause") {
      if (req.method === "POST") {
        const p: Pause = { paid: false, reviews: false, ...((await st.get<Pause>("pause")) ?? {}) };
        if (body?.scope === "paid" || body?.scope === "reviews") (p as any)[body.scope] = !!body.on;
        if (body?.scope === "paid" && !body.on) delete p.auto; // the operator looked and resumed
        await st.put("pause", p);
        return json(200, p);
      }
      return json(200, { paid: false, reviews: false, ...((await st.get<Pause>("pause")) ?? {}) });
    }
    if (action === "event") {
      const kinds: HealthEventKind[] = ["settle_failure", "facilitator_problem", "credit_problem", "ledger_error", "provider_errors", "out_of_tokens", ...ALERT_KINDS];
      if (!kinds.includes(body?.kind)) return json(400, { error: "Unknown event kind." });
      let events = (await st.get<HealthEvent[]>("events")) ?? [];
      const detail = String(body.detail ?? "").slice(0, 300);
      const now = this.now();
      let first_at: number | undefined;
      if (ALERT_KINDS.includes(body.kind)) {
        const old = events.find((e) => e.kind === body.kind && e.detail === detail);
        if (old && now - old.at < ALERT_REFRESH_MS) return json(200, { ok: true, deduped: true });
        if (old) (first_at = now - old.at < ALERT_EPISODE_MS ? old.first_at ?? old.at : undefined), (events = events.filter((e) => e !== old));
      }
      events.push({ kind: body.kind, at: now, detail, ...(first_at ? { first_at } : {}) });
      await st.put("events", keepEvents(events));
      return json(200, { ok: true });
    }
    if (action === "events") return json(200, (await st.get<HealthEvent[]>("events")) ?? []);
    if (action === "settle-failure") {
      // Work was delivered but the payment didn't settle. Every one is counted (never throttled): the paying wallet
      // is refused from now on, and too many in an hour pauses paid routes until the operator looks.
      const now = this.now();
      const wallet = typeof body?.wallet === "string" && /^0x[0-9a-f]{40}$/.test(body.wallet) ? body.wallet : null;
      const blocked = (await st.get<string[]>("blocked_wallets")) ?? [];
      if (wallet && !blocked.includes(wallet)) await st.put("blocked_wallets", [...blocked, wallet].slice(-2000));
      if (wallet) {
        // What it owes (to settle up) and its strikes: a payment it caused to fail is a strike; a second strike within
        // STRIKE_WINDOW_MS is a permanent ban (only the operator can lift it). A facilitator-side failure owes, no strike.
        const recs = (await st.get<Record<string, WalletRecord>>("wallet_records")) ?? {};
        const r: WalletRecord = readRecord(recs[wallet]) ?? { owed_micro: 0, strikes: [], permanent: false, history: [] };
        const micro = Number.isFinite(body?.micro) ? Math.max(0, Math.min(Math.floor(body.micro), 5_000_000)) : 0;
        r.owed_micro += micro;
        r.strikes = r.strikes.filter((t) => now - t < STRIKE_WINDOW_MS);
        if (body?.strike === true) r.strikes.push(now);
        if (r.strikes.length >= 2) r.permanent = true;
        r.history = [...r.history, { at: now, what: body?.strike === true ? "strike" : "owed (not the payer's fault)", micro, detail: String(body?.detail ?? "").slice(0, 120) }].slice(-20);
        recs[wallet] = r;
        await st.put("wallet_records", recs);
      }
      const times = ((await st.get<number[]>("settle_failures")) ?? []).filter((t) => now - t < 3600_000);
      times.push(now);
      await st.put("settle_failures", times);
      const events = (await st.get<HealthEvent[]>("events")) ?? [];
      events.push({ kind: "settle_failure", at: now, detail: String(body?.detail ?? "").slice(0, 300) });
      await st.put("events", keepEvents(events));
      const limit = Number.isFinite(body?.pause_after) ? body.pause_after : 5;
      let paused = false;
      if (times.length >= limit) {
        const p: Pause = { paid: false, reviews: false, ...((await st.get<Pause>("pause")) ?? {}) };
        if (!p.paid) await st.put("pause", { ...p, paid: true, auto: `${times.length} payments failed to settle within an hour` });
        paused = true;
      }
      return json(200, { ok: true, recent: times.length, paused });
    }
    if (action === "blocked") return json(200, (await st.get<string[]>("blocked_wallets")) ?? []);
    if (action === "wallet") {
      // -> one wallet's standing.
      const wallet = (new URL(req.url).searchParams.get("wallet") ?? "").toLowerCase();
      const blocked = ((await st.get<string[]>("blocked_wallets")) ?? []).includes(wallet);
      const r = readRecord(((await st.get<Record<string, unknown>>("wallet_records")) ?? {})[wallet]);
      return json(200, this.standing(wallet, blocked, r, this.now()));
    }
    if (action === "settle-begin") {
      // A settle-up that carries a payment marks the wallet's record first, in the same step that reads what it owes, so a
      // second one for the same wallet waits and one debt isn't paid twice. -> the standing, and `go` with the mark's own
      // time when this settle-up may take its payment.
      const wallet = typeof body?.wallet === "string" ? body.wallet.toLowerCase() : "";
      const recs = (await st.get<Record<string, WalletRecord>>("wallet_records")) ?? {};
      const r = readRecord(recs[wallet]), now = this.now();
      const s = this.standing(wallet, ((await st.get<string[]>("blocked_wallets")) ?? []).includes(wallet), r, now);
      if (!r || !s.blocked || s.permanent || !s.owed_micro) return json(200, { ...s, go: false });
      if (markFresh(r, now)) return json(200, { ...s, go: false, busy: true, retry_after_s: Math.ceil((r.settling! + SETTLE_MARK_MS - now) / 1000) });
      r.settling = now;
      recs[wallet] = r;
      await st.put("wallet_records", recs);
      return json(200, { ...s, settling: true, go: true, mark: now });
    }
    if (action === "settle-end") {
      // The payment didn't go through: this settle-up's own mark comes off, and never another's.
      const wallet = typeof body?.wallet === "string" ? body.wallet.toLowerCase() : "";
      const recs = (await st.get<Record<string, WalletRecord>>("wallet_records")) ?? {};
      const r = readRecord(recs[wallet]);
      const mine = !!r && r.damaged === undefined && r.settling !== undefined && r.settling === body?.mark;
      if (mine) {
        delete r!.settling;
        recs[wallet] = r!;
        await st.put("wallet_records", recs);
      }
      return json(200, { ok: true, cleared: mine });
    }
    if (action === "settled-up") {
      // The wallet paid through POST /settle-up: what was paid, and by which payment. The payment is written down whatever
      // has happened to the wallet meanwhile, it comes off the debt, the same payment a second time changes nothing, and
      // the wallet is let back in only when nothing is owed. Its strikes stay, and a permanent ban is never lifted here.
      const wallet = typeof body?.wallet === "string" ? body.wallet.toLowerCase() : "";
      const paid = body?.paid_micro, tx = typeof body?.tx === "string" ? body.tx : "";
      if (!/^0x[0-9a-f]{40}$/.test(wallet) || !Number.isSafeInteger(paid) || paid <= 0 || paid > MAX_SETTLE_MICRO || !SETTLE_TX_RE.test(tx))
        return json(400, { error: "settled-up takes { wallet, paid_micro, tx }: the wallet, what it paid in whole micro-USDC, and the payment's transaction." });
      const now = this.now();
      const recs = (await st.get<Record<string, WalletRecord>>("wallet_records")) ?? {};
      const r = readRecord(recs[wallet]);
      if (!r || r.damaged !== undefined) {
        // No amount on file, or a record that can't be trusted for one: the payment is kept in a list of its own, for the
        // operator. The route refuses such a wallet before any payment, so only a change in between gets here.
        const list = (await st.get<UnplacedPayment[]>("settle_up_unplaced")) ?? [];
        const repeat = list.some((p) => p?.wallet === wallet && p?.tx === tx);
        if (!repeat) await st.put("settle_up_unplaced", [...list, { at: now, wallet, micro: paid, tx }].slice(-MAX_UNPLACED));
        return json(200, { paid_micro: paid, owed_micro: null, unblocked: false, permanent: true, strikes: r ? r.strikes.length : 0, repeat, unplaced: true });
      }
      const repeat = r.history.some((h) => h.what === "settled up" && h.detail === tx);
      if (!repeat) {
        r.history = [...r.history, { at: now, what: "settled up", micro: paid, detail: tx }].slice(-20);
        r.owed_micro = Math.max(0, r.owed_micro - paid);
      }
      if (r.settling !== undefined && r.settling === body?.mark) delete r.settling;
      // Written down first, let in after: when the second step fails, the next try finds the payment and lets the wallet in.
      recs[wallet] = r;
      await st.put("wallet_records", recs);
      const blocked = (await st.get<string[]>("blocked_wallets")) ?? [];
      const clear = r.owed_micro === 0 && !r.permanent;
      if (clear && blocked.includes(wallet)) await st.put("blocked_wallets", blocked.filter((w) => w !== wallet));
      await this.tidy();
      return json(200, { paid_micro: paid, owed_micro: r.owed_micro, unblocked: clear, permanent: r.permanent, strikes: r.strikes.length, repeat, unplaced: false });
    }
    if (action === "unblock") {
      // The operator looked (settled, refunded or written off), and may clear strikes too.
      const wallet = typeof body?.wallet === "string" ? body.wallet.toLowerCase() : "";
      const recs = (await st.get<Record<string, WalletRecord>>("wallet_records")) ?? {};
      const r = readRecord(recs[wallet]), damaged = r?.damaged;
      const blocked = (await st.get<string[]>("blocked_wallets")) ?? [];
      const left = blocked.filter((w) => w !== wallet);
      await st.put("blocked_wallets", left);
      if (r) {
        r.history = [...r.history, { at: this.now(), what: "unblocked by the operator", micro: r.owed_micro, detail: "" }].slice(-20);
        r.owed_micro = 0;
        r.permanent = false;
        if (body?.reset_strikes === true) r.strikes = [];
        delete r.damaged; // the operator has it now: it's in this answer
        delete r.settling;
        recs[wallet] = r;
        await st.put("wallet_records", recs);
        await this.tidy();
      }
      return json(200, { unblocked: left.length < blocked.length, blocked: left, strikes: r?.strikes.length ?? 0, ...(damaged === undefined ? {} : { damaged }) });
    }
    if (action === "unjudged") {
      const list = (await st.get<UnjudgedEntry[]>("unjudged")) ?? [];
      if (req.method === "POST") {
        if (body?.refunded_match_id) {
          for (const e of list) if (e?.match_id === body.refunded_match_id) e.refunded = true;
        } else if (body?.entry?.match_id && !list.some((e) => e?.match_id === body.entry.match_id)) {
          list.push({ ...body.entry, at: this.now() });
        }
        await st.put("unjudged", capUnjudged(list));
        if (body?.refunded_match_id) await this.tidy();
        return json(200, { ok: true });
      }
      return json(200, list.filter((e) => e)); // an empty entry (never written here) is kept in the store, not handed out
    }
    if (action === "not-ok") {
      // -> when /health wasn't "ok" in the last 7 days, oldest first. POST { entries } joins more to the list.
      const old = (await st.get<NotOkEntry[]>("not_ok")) ?? [], now = this.now();
      const more = Array.isArray(body?.entries) ? body.entries.filter(isNotOkEntry) : [];
      const list = joinNotOk(old, more).filter((e) => now - e.last_at < KEEP_NOT_OK_MS);
      if (more.length || list.length < old.length) await st.put("not_ok", list);
      return json(200, list);
    }
    return json(404, { error: "Unknown action." });
  }
}

function healthStub(env: Env) {
  return env.HEALTH!.get(env.HEALTH!.idFromName("global"));
}

async function healthCall(env: Env, action: string, body?: unknown): Promise<any> {
  const res = await healthStub(env).fetch(`https://health/${action}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`health answered ${res.status}`);
  return res.json();
}

let pauseCache: { at: number; p: Pause } | null = null;
const PAUSE_CACHE_MS = 15_000;

/** The phone pause switches (POST /admin/pause), cached 15 s per isolate. The wrangler secrets are checked separately. */
export async function pauseState(env: Env): Promise<Pause> {
  if (!env.HEALTH) return { paid: false, reviews: false };
  const now = Date.now();
  if (pauseCache && now - pauseCache.at < PAUSE_CACHE_MS) return pauseCache.p;
  let p: Pause = pauseCache?.p ?? { paid: false, reviews: false };
  try {
    p = await healthCall(env, "pause");
  } catch {
    // Keep the last known state; the wrangler secrets (PAID_PAUSED, REVIEWS_PAUSED) still work without this.
  }
  pauseCache = { at: now, p };
  return p;
}

export async function setPause(env: Env, scope: "paid" | "reviews", on: boolean): Promise<Pause> {
  const p = await healthCall(env, "pause", { scope, on });
  pauseCache = { at: Date.now(), p };
  return p;
}

const lastEvent = new Map<string, number>();
/** Records a rare failure for /health. At most one write per kind per isolate per 20 s, and it never throws. */
export async function recordEvent(env: Env, kind: HealthEventKind, detail: string) {
  console.error(JSON.stringify({ health_event: kind, detail: detail.slice(0, 300) }));
  if (!env.HEALTH) return;
  const now = Date.now();
  // The two alert kinds (PLAN 0.4) are throttled per detail (a code, or a provider account), not per kind.
  const key = ALERT_KINDS.includes(kind) ? `${kind}:${detail}` : kind;
  if (now - (lastEvent.get(key) ?? 0) < 20_000) return;
  lastEvent.set(key, now);
  await healthCall(env, "event", { kind, detail }).catch(() => {});
}

/** A reviewer or judge call's answer about the provider account (providers.ts, accountProblem). Never throws. */
export const recordAccountProblem = (env: Env, account: string, problem: "account" | "auth" | "region") =>
  recordEvent(env, problem === "account" ? "provider_account_problem" : problem === "auth" ? "provider_auth_failed" : "provider_region_refused", account);

/** Work delivered, payment not settled: counted every time (see the Health DO). Never throws. */
export async function recordSettleFailure(env: Env, wallet: string | undefined, detail: string, owed?: { micro: number; strike: boolean }) {
  console.error(JSON.stringify({ health_event: "settle_failure", wallet, detail: detail.slice(0, 300) }));
  if (!env.HEALTH) return;
  const r = await healthCall(env, "settle-failure", { wallet, detail, pause_after: Number(env.SETTLE_FAIL_PAUSE_AFTER || 5), ...(owed ?? {}) }).catch(() => null);
  if (r?.paused) pauseCache = null;
  if (wallet) blockedCache?.set.add(wallet);
}

let blockedCache: { at: number; set: Set<string> } | null = null;
/** Wallets whose payment failed to settle after the work was done: refused before payment. Cached 30 s per isolate. */
export async function walletBlocked(env: Env, wallet: string | undefined): Promise<boolean> {
  if (!wallet || !env.HEALTH) return false;
  const now = Date.now();
  if (!blockedCache || now - blockedCache.at > 30_000) {
    try {
      blockedCache = { at: now, set: new Set(await healthCall(env, "blocked")) };
    } catch {
      blockedCache = { at: now, set: blockedCache?.set ?? new Set() };
    }
  }
  return blockedCache.set.has(wallet);
}

export const healthEvents = (env: Env): Promise<HealthEvent[]> => (env.HEALTH ? healthCall(env, "events") : Promise.resolve([]));
export const listUnjudged = (env: Env): Promise<UnjudgedEntry[]> => (env.HEALTH ? healthCall(env, "unjudged") : Promise.resolve([]));
export const addUnjudged = (env: Env, entry: Omit<UnjudgedEntry, "at">) => (env.HEALTH ? healthCall(env, "unjudged", { entry }) : Promise.resolve(null));
export const markRefunded = (env: Env, match_id: string) => healthCall(env, "unjudged", { refunded_match_id: match_id });

/** When /health wasn't "ok" in the last 7 days, oldest first. Throws when the store can't be read. */
export const notOkEntries = (env: Env): Promise<NotOkEntry[]> => (env.HEALTH ? healthCall(env, "not-ok") : Promise.resolve([]));
// An answer is often not "ok" because the health store itself didn't answer, and then the note about it can't be written
// either. So a note waits in this copy of the service until the store has it: it is tried again after each of these waits
// (together under the 30 seconds that the platform gives work after an answer), and once more with every later /health.
let notOkWaits = [2_000, 6_000, 15_000];
/** Tests only: shorter waits. */
export const _setNotOkWaits = (ms: number[]) => void (notOkWaits = ms);
const notOkToWrite = new WeakMap<object, NotOkEntry[]>(); // by environment, as /health's own cache

/** Takes each /health answer as it is worked out, and keeps the ones that aren't "ok". Runs after the answer has gone out;
 * never throws. */
export async function noteHealthAnswer(env: Env, answer: { at: number; status: string; reasons: string[] }) {
  if (answer.status !== "ok") {
    const { at, status } = answer, reasons = [...new Set(answer.reasons)].sort(); // sorted: the same state is the same entry
    console.error(JSON.stringify({ health_event: "not_ok", status, reasons }));
    notOkToWrite.set(env, joinNotOk(notOkToWrite.get(env) ?? [], [{ first_at: at, last_at: at, status: status as NotOkEntry["status"], reasons }]));
  }
  if (!env.HEALTH) return;
  for (const wait of [0, ...notOkWaits]) {
    if (wait) await new Promise((done) => setTimeout(done, wait));
    const sent = notOkToWrite.get(env) ?? [];
    if (!sent.length) return;
    try {
      await healthCall(env, "not-ok", { entries: sent });
    } catch {
      continue; // the store didn't take it: the next try, or the next /health
    }
    // Taken out only now: until here the platform may stop this work at any point. An entry that another answer has joined
    // meanwhile is a new one, and stays for that answer's own write.
    notOkToWrite.set(env, (notOkToWrite.get(env) ?? []).filter((e) => !sent.includes(e)));
    return;
  }
}

/** For the operator: every entry, the newest first. */
export const adminNotOk = (list: NotOkEntry[]) =>
  list.map((e) => ({ from: new Date(e.first_at).toISOString(), to: new Date(e.last_at).toISOString(), status: e.status, reasons: e.reasons })).reverse();
/** For everyone: the ten newest. A legal alert shows as "other": /health tells the public of one only while it's on. */
export const publicNotOk = (list: NotOkEntry[]) =>
  adminNotOk(list).slice(0, 10).map((e) => ({ ...e, reasons: e.reasons.map((r) => (r === "legal" ? "other" : r)) }));

/**
 * F10 (research\legal-risks-2026-10-28\ALERTS-spec v2.md, section 2): /health tells the public only that a legal alert is
 * on. "Region rules off" on a public page would tell anyone the sanctions control is down, and an account problem
 * would tell competitors that an AI company restricted the account. The detail is in GET /admin/stats (legalDetail).
 * The keyword monitor on `"legal":["` works the same, and the reason "legal" stays.
 */
export const publicLegal = (legal: string[]): string[] => (legal.length ? ["alert"] : []);

/**
 * The same for the region-list warnings (fresh read of 30802a6, #1): "region_list_weakened:openai" would tell anyone
 * which company's region rules are weaker. The public sees one "region_settings" warning; /admin/stats has the detail.
 * The other warnings stay as they are (A4's sanctions_region_attempt says the control worked).
 */
export const publicWarnings = (warnings: string[]): string[] => {
  const out = warnings.filter((w) => !/^region_list_(weakened|invalid):/.test(w));
  return out.length === warnings.length ? warnings : [...out, "region_settings"];
};

/** The legal list's detail, for the admin token only: each code, where it comes from, and for an event, since when. */
export function legalDetail(events: HealthEvent[], regionProblems: string[], now = Date.now()) {
  const out: { code: string; from: "settings" | "event" | "error"; since?: string; last_seen?: string }[] = regionProblems.map((code) => ({ code, from: "settings" }));
  for (const e of events)
    if (e.kind === "provider_account_problem" && now - e.at < 24 * 3_600_000)
      out.push({ code: `provider_account_problem:${e.detail || "unknown"}`, from: "event", since: new Date(e.first_at ?? e.at).toISOString(), last_seen: new Date(e.at).toISOString() });
  return out;
}

/** The /health verdict from gate stats, recent events and the ledger check. Pure, so each rule is tested. */
export function evaluateHealth(input: { gates: Record<string, any>; events: HealthEvent[]; ledger: "ok" | "error" | "off"; now?: number; unjudgedOpen?: number; regionProblems?: string[]; regionWarnings?: string[]; storeError?: boolean }) {
  const now = input.now ?? Date.now();
  const reasons: string[] = [];
  for (const [pool, s] of Object.entries(input.gates)) {
    if (s?.error) reasons.push(`gate_unreachable:${pool}`);
    else if (s?.tripped || s?.trip) reasons.push(`provider_cap:${pool}`);
    else if ((s?.last_15_min?.calls ?? 0) >= 10 && (s?.last_15_min?.failure_rate ?? 0) > 0.2) reasons.push(`failure_rate:${pool}`);
  }
  if (input.ledger === "error") reasons.push("ledger_error");
  const recent = input.events.filter((e) => now - e.at < 15 * 60_000);
  if (recent.some((e) => e.kind === "settle_failure")) reasons.push("settle_failure");
  if (recent.some((e) => e.kind === "credit_problem")) reasons.push("credit_problem");
  if (recent.filter((e) => e.kind === "facilitator_problem").length >= 3) reasons.push("facilitator_down");
  if (recent.some((e) => e.kind === "ledger_error")) reasons.push("ledger_error_recent");
  const warnings: string[] = [];
  if (recent.some((e) => e.kind === "provider_errors")) warnings.push("provider_errors");
  // An AI answer was cut off at its token limit: worth raising that model's limit (GET /admin/stats has the details).
  if (input.events.some((e) => e.kind === "out_of_tokens" && now - e.at < 24 * 3_600_000)) warnings.push("out_of_tokens");
  // A paid match that couldn't be judged is waiting for a refund: that needs the operator, so it alerts.
  if ((input.unjudgedOpen ?? 0) > 0) reasons.push(`unjudged_to_refund:${input.unjudgedOpen}`);
  // PLAN 0.4 alerts (research\legal-risks-2026-10-28\ALERTS-spec.md). They go in their own `legal` list (review R2,
  // agreed by 4.0): a legal trigger must never look like an ordinary "degraded", so a separate keyword monitor can
  // watch `"legal":["` at high priority. A1/A2: the region rules are off or fail their self-test (computed from the
  // settings on each call). A8: a provider says the account itself is disabled or suspended; it stays for 24 hours
  // after the last such answer, so a quiet hour doesn't look like a fix (fresh read, F8). Any entry also adds the
  // reason "legal", so the existing status monitor still alerts.
  const day = (e: HealthEvent) => now - e.at < 24 * 3_600_000;
  const legal = [...(input.regionProblems ?? [])];
  for (const e of input.events) if (e.kind === "provider_account_problem" && day(e)) legal.push(`provider_account_problem:${e.detail || "unknown"}`);
  if (legal.length) reasons.push("legal");
  // The service's own key was refused (any 401 without account wording): every call to that account fails.
  for (const e of input.events) if (e.kind === "provider_auth_failed" && now - e.at < 3_600_000) reasons.push(`provider_auth_failed:${e.detail || "unknown"}`);
  // Health's own store didn't answer, so the events above (and the alerts in them) couldn't be read (fresh read, F11).
  if (input.storeError) reasons.push("health_store_unreachable");
  // A4: someone tried from a sanctioned location and was refused. The control worked, so a warning, not a reason; it
  // names the codes, so a new one changes the text (fresh read, F2).
  for (const code of [...new Set(input.events.filter((e) => e.kind === "sanctions_region_attempt" && day(e)).map((e) => e.detail))].sort())
    warnings.push(`sanctions_region_attempt:${code}`);
  // A provider refused the place a call left from (an outsider can cause this), and region lists that were weakened
  // or couldn't be read (fresh read, F4 and F5).
  for (const e of input.events) if (e.kind === "provider_region_refused" && day(e)) warnings.push(`provider_region_refused:${e.detail || "unknown"}`);
  warnings.push(...(input.regionWarnings ?? []));
  return { degraded: reasons.length > 0, reasons: [...new Set(reasons)], warnings: [...new Set(warnings)], legal: [...new Set(legal)] };
}

/** Constant-time check of the admin token (sent as "Authorization: Bearer <token>"). No token configured = no admin. */
export async function adminOk(env: Env, header: string | undefined): Promise<boolean> {
  const want = env.ADMIN_TOKEN?.trim();
  if (!want || want.length < 32 || !header?.startsWith("Bearer ")) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(header.slice(7).trim())), crypto.subtle.digest("SHA-256", enc.encode(want))]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export const listBlocked = (env: Env): Promise<string[]> => healthCall(env, "blocked");
export type WalletStanding = { wallet: string; blocked: boolean; owed_micro: number | null; strikes: number; permanent: boolean; settling?: boolean };
export const walletStanding = (env: Env, wallet: string): Promise<WalletStanding> => healthCall(env, `wallet?wallet=${encodeURIComponent(wallet)}`);
/** What the store answers when a settle-up that carries a payment asks to begin: the standing, and whether it may pay. */
export type SettleBegin = WalletStanding & { go: boolean; busy?: boolean; retry_after_s?: number; mark?: number };
export const settleBegin = (env: Env, wallet: string): Promise<SettleBegin> => healthCall(env, "settle-begin", { wallet });
/** The payment didn't go through: this settle-up's mark comes off. Never throws: a mark that stays runs out by itself. */
export const settleEnd = (env: Env, wallet: string, mark: number | undefined): Promise<unknown> =>
  mark === undefined ? Promise.resolve(null) : healthCall(env, "settle-end", { wallet, mark }).catch(() => null);
export type SettledUp = { paid_micro: number; owed_micro: number | null; unblocked: boolean; permanent: boolean; strikes: number; repeat: boolean; unplaced: boolean };
/** How long to wait before asking the store again, right after a payment and then in the background. */
let settleWaits = { now: [250, 750, 2000], later: [3000, 7000, 15000] };
/** After a settle-up's payment went through: tell the store what was paid and by which payment. When the store doesn't
 * answer it is asked again, after each of `waits`; the store knows the payment, so asking twice changes nothing. Never
 * throws: null when the store never answered. */
export async function settledUp(env: Env, wallet: string, paid_micro: number, tx: string, mark?: number, waits: number[] = settleWaits.now): Promise<SettledUp | null> {
  for (let i = 0; ; i++) {
    try {
      const r = await healthCall(env, "settled-up", { wallet, paid_micro, tx, ...(mark === undefined ? {} : { mark }) });
      blockedCache = null;
      return r;
    } catch {
      if (i >= waits.length) return null;
      await new Promise((done) => setTimeout(done, waits[i]));
    }
  }
}
/** The same in the background, for a payment the store didn't take right away. */
export const settledUpLater = (env: Env, wallet: string, paid_micro: number, tx: string, mark?: number) => settledUp(env, wallet, paid_micro, tx, mark, settleWaits.later);

/** Let a blocked wallet pay again (admin). Clears this isolate's cache; others refresh within 30 s. */
export async function unblockWallet(env: Env, wallet: string, resetStrikes = false): Promise<{ unblocked: boolean; blocked: string[]; strikes: number; damaged?: unknown }> {
  const r = await healthCall(env, "unblock", { wallet, reset_strikes: resetStrikes });
  blockedCache = null;
  return r;
}

/** Tests only: shorter waits between two tries. */
export function _setSettleWaits(now: number[], later: number[]) {
  settleWaits = { now, later };
}

/** Tests only. */
export function _resetHealthCaches() {
  pauseCache = null;
  blockedCache = null;
  lastEvent.clear();
}
