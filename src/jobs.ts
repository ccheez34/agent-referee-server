// Reviews that answer later. A team call with the header "Prefer: respond-async" starts a job and gets 202 with its id; GET
// /team/jobs/<job_id> gives the answer when it's there. So a long review doesn't hang on one open connection, and with an
// Idempotency-Key a start that is sent again (its answer got lost) finds the first job, and never starts or pays for a
// second one.
//
// One rule for the caller, at the start and at every look: 202 means that the job still runs; anything else is the answer
// that the same call gives without that header, status and body, with one more field, `job`. A start waits a moment for the
// end, so a refusal comes back at once.
//
// A job is one Durable Object. With a key, the object's name is the member and the key, so two starts with one key meet in
// one place. The job's id is the object's own id: Cloudflare refuses one that it didn't make for this class before any
// object wakes. The work under review stays in the object's memory and is never written to storage; the answer is kept for
// 7 days. A job runs once: if the platform restarts its object half way, the job ends as failed and isn't run again.

import type { DOState } from "./types.ts";

export const JOB_KEEP_MS = 7 * 86_400_000;
export const JOB_START_WAIT_MS = 2_500;
/** A job is closed after this long. Its object works in an alarm, which the platform gives 15 minutes; the longest team
 * tier takes 10. */
export const JOB_LONGEST_MS = 14 * 60_000;
/** A job that is still "running" this long after it should have been closed was lost: the next look closes it. */
const JOB_LOST_MS = 2 * 60_000;
export const JOB_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const JOB_ID_RE = /^[0-9a-f]{64}$/;

/** What the job runs: the call as it came, but for the wish to be answered later. Held in memory only. */
export type JobRequest = { member: string; url: string; body: string; headers: Record<string, string>; cf?: { country?: unknown; regionCode?: unknown } };
export type JobStart = { request: JobRequest; request_sha256: string };
type Result = { status: number; answer: string };
type Job = {
  member: string;
  path: string;
  request_sha256: string;
  status: "running" | "done" | "failed";
  latest_at: number;
  ended_at?: number;
  expires_at?: number;
  result?: Result;
};

const failed = (status: number, code: string, error: string): Result => ({ status, answer: JSON.stringify({ error, code }) });
const MAY_COUNT = "It may have been counted against the allowance: GET /team/allowance shows it. To try again, start it with a new Idempotency-Key.";
const INTERRUPTED = failed(503, "job_interrupted", `The service restarted while this job ran, so it ended without an answer. It isn't run again by itself. ${MAY_COUNT}`);
const TOO_LONG = failed(504, "job_too_long", `This job was closed after ${JOB_LONGEST_MS / 60_000} minutes without an answer. ${MAY_COUNT}`);
const BROKEN = failed(500, "job_error", `Something went wrong in this job, and it ended without an answer. ${MAY_COUNT}`);

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
/** One answer for an unknown id, a job whose time is up and another member's job. */
export const jobNotFound = () => json(404, { error: "This member has no job with this id. A job can be read for 7 days after it ended.", code: "job_not_found" });
const iso = (t: number) => new Date(t).toISOString();
/** Sentences of the routes' notes that aren't true for a job. */
const KEEPS_NO_COPY = /The service keeps no copy of the review; the receipt you hold is the only record\. ?/;

export class JobObject {
  state: DOState & { id: { toString(): string } };
  now: () => number = () => Date.now();
  startWaitMs = JOB_START_WAIT_MS;
  private run: (r: JobRequest) => Promise<Response>;
  private request?: JobRequest;
  private result?: Result;
  private ended: Promise<void> = Promise.resolve();
  private wake: () => void = () => {};
  private turn: Promise<unknown> = Promise.resolve();
  constructor(state: DOState & { id: { toString(): string } }, run: (r: JobRequest) => Promise<Response>) {
    this.state = state;
    this.run = run;
  }

  async fetch(req: Request): Promise<Response> {
    const u = new URL(req.url);
    if (u.pathname === "/start") return this.start((await req.json()) as JobStart);
    if (u.pathname === "/read") return this.read(u.searchParams.get("member") ?? "");
    return json(404, { error: "Unknown action." });
  }

  private async current(): Promise<Job | undefined> {
    const job = await this.state.storage.get<Job>("job");
    return job && this.now() < (job.expires_at ?? Infinity) ? job : undefined;
  }

  private async start(s: JobStart): Promise<Response> {
    // Starts run one after another in this object, so of two with one key the second finds the first one's job. Cloudflare
    // already lets no other request in while an object waits for its storage; this keeps it true wherever the class runs.
    const mine = this.turn.then(async () => {
      const old = await this.current();
      if (old) return { job: old, same: old.request_sha256 === s.request_sha256 };
      const now = this.now();
      const job: Job = { member: s.request.member, path: new URL(s.request.url).pathname, request_sha256: s.request_sha256, status: "running", latest_at: now + JOB_LONGEST_MS };
      this.request = s.request;
      this.ended = new Promise((done) => (this.wake = done));
      // Written down before anything is reserved or any model is called.
      await Promise.all([this.state.storage.put("job", job), this.state.storage.setAlarm(now)]);
      return { job, same: true };
    });
    this.turn = mine.catch(() => undefined);
    const { job, same } = await mine;
    if (!same) return json(409, { error: "This Idempotency-Key was used for another request. Use a new key for each new request.", code: "idempotency_key_reused", job_id: this.state.id.toString() });
    if (job.status === "running") {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.ended, new Promise((done) => (timer = setTimeout(done, this.startWaitMs)))]);
      if (timer !== undefined) clearTimeout(timer);
    }
    return this.view((await this.current()) ?? job);
  }

  private async read(member: string): Promise<Response> {
    let job = await this.current();
    if (!job || job.member !== member) return jobNotFound();
    if (job.status === "running" && this.now() > job.latest_at + JOB_LOST_MS) {
      await this.end(INTERRUPTED);
      job = (await this.current()) ?? job;
    }
    return this.view(job);
  }

  /** Runs the job, and later deletes it when its time is up. The platform calls this again if it was cut off or threw. */
  async alarm() {
    const st = this.state.storage;
    const job = await st.get<Job>("job");
    if (!job) return;
    if (job.status !== "running") {
      if (this.now() >= job.expires_at!) await st.deleteAll();
      else await st.setAlarm(job.expires_at!);
      return;
    }
    // The request is taken out of memory before it runs, so no second call of this can run it again. One that finds neither
    // a request nor a result stands in a new copy of the object: the first one was cut off.
    const request = this.request;
    this.request = undefined;
    if (request) this.result = await this.work(request, job.latest_at);
    await this.end(this.result ?? INTERRUPTED);
  }

  private async work(request: JobRequest, latest_at: number): Promise<Result> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Result>((done) => (timer = setTimeout(() => done(TOO_LONG), Math.max(0, latest_at - this.now()))));
    const answer = (async () => {
      const res = await this.run(request);
      return { status: res.status, answer: await res.text() };
    })().catch((e) => {
      console.error(`job failed: ${String(e?.name ?? "error").slice(0, 40)}`); // the kind only: never the words of an error
      return BROKEN;
    });
    try {
      return await Promise.race([answer, late]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /** The end stays the end: a job that has one keeps it. */
  private async end(result: Result) {
    const job = await this.state.storage.get<Job>("job");
    if (job?.status !== "running") return;
    const now = this.now(), expires_at = now + JOB_KEEP_MS;
    const done: Job = { ...job, status: result.status < 400 ? "done" : "failed", ended_at: now, expires_at, result };
    await Promise.all([this.state.storage.put("job", done), this.state.storage.setAlarm(expires_at)]);
    this.wake();
  }

  private view(job: Job): Response {
    const job_id = this.state.id.toString();
    if (job.status === "running" || !job.result) {
      const wait = job.path.includes("review-5x3") ? 15 : 5;
      return json(202, { job_id, status: "running", poll_after_seconds: wait, latest_at: iso(job.latest_at), poll: `GET /team/jobs/${job_id} with the same team token and member. 202 means it still runs; anything else is the answer.` }, { "retry-after": String(wait), "preference-applied": "respond-async" });
    }
    let answer: any;
    try {
      answer = JSON.parse(job.result.answer);
    } catch {}
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) answer = { error: "The job ended without a readable answer." };
    const until = iso(job.expires_at!);
    if (typeof answer.note === "string") answer.note = `${answer.note.replace(KEEPS_NO_COPY, "")} This answer, receipt included, can be read again until ${until} and is then deleted; save the receipt. The work itself wasn't stored.`;
    const again = job.status === "failed" ? { to_try_again: "Send the call with a new Idempotency-Key. This one keeps this answer." } : {};
    return json(job.result.status, { ...answer, job: { job_id, status: job.status, ended_at: iso(job.ended_at!), readable_until: until, ...again } });
  }
}
