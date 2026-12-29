// Fake AI answers for free load tests on the staging Worker. Never active in production: fakeAiConfig() returns null
// unless FAKE_AI=true AND STAGING=true AND NETWORK isn't "base" (real money).
//
// FAKE_AI_DELAY_MS: "2000-30000" (random delay range). FAKE_AI_MIX: share of answers that misbehave, e.g.
// "429:0.1,500:0.05,cap:0.01,hang:0.05,cut:0.02" (the rest are good answers). Shapes match the real APIs closely
// enough for the callers' parsing, retry and cap handling to run exactly as in production.

export type FakeAi = { minMs: number; maxMs: number; mix: [kind: string, share: number][] };

/** override: staging load tests may send x-test-fake-mix / x-test-fake-delay headers to pick a failure mix per request
 * (no redeploy between scenarios). Only ever read when fake AI is already on, so production never sees them. */
export function fakeAiConfig(
  env: { FAKE_AI?: string; STAGING?: string; NETWORK?: string; FAKE_AI_DELAY_MS?: string; FAKE_AI_MIX?: string },
  override: { mix?: string | null; delay?: string | null } = {},
): FakeAi | null {
  if (env.FAKE_AI !== "true" || env.STAGING !== "true" || !env.NETWORK || env.NETWORK === "base") return null;
  const [a, b] = String(override.delay || env.FAKE_AI_DELAY_MS || "2000-30000").split("-").map(Number);
  const minMs = Number.isFinite(a) ? a : 2000;
  const maxMs = Number.isFinite(b) ? Math.max(b, minMs) : minMs;
  const mix: [string, number][] = String(override.mix ?? env.FAKE_AI_MIX ?? "")
    .split(",")
    .map((p) => p.split(":"))
    .filter(([k, v]) => k && Number.isFinite(Number(v)))
    .map(([k, v]) => [k.trim(), Number(v)]);
  return { minMs, maxMs, mix };
}

function pick(cfg: FakeAi, rand: () => number): string {
  let r = rand();
  for (const [k, share] of cfg.mix) {
    if (r < share) return k;
    r -= share;
  }
  return "ok";
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason ?? new DOMException("aborted", "AbortError"))), { once: true });
  });

/** A response shaped like the real provider's, after a fake thinking delay. */
export async function fakeModelResponse(cfg: FakeAi, model: string, user: string, signal?: AbortSignal, rand: () => number = Math.random): Promise<Response> {
  const openrouter = model.includes("/");
  const kind = pick(cfg, rand);
  if (kind === "hang") {
    await sleep(15 * 60_000, signal); // the caller's own timeout ends it
  }
  await sleep(cfg.minMs + (cfg.maxMs - cfg.minMs) * rand(), signal);
  const err = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify({ type: "error", error: { type, message } }), { status, headers: { "content-type": "application/json", ...headers } });
  if (kind === "429") return err(429, "rate_limit_error", "Number of concurrent connections has exceeded your rate limit.", { "retry-after": "2" });
  if (kind === "500") return err(529, "overloaded_error", "Overloaded");
  if (kind === "cap") return openrouter ? err(402, "payment_required", "Insufficient credits") : err(429, "rate_limit_error", "enforced_spend_limit_reached: your organization reached its monthly spend limit");
  // A good answer: a review verdict, or a judge verdict naming the first party in the message.
  const isReview = (/^=====TASK [0-9a-f]{16}=====$/m.test(user) && /^=====OUTPUT [0-9a-f]{16}=====$/m.test(user)) || (user.includes("<task>") && user.includes("=====PIECE 1 of "));
  const party = /party="([^"]+)"/.exec(user)?.[1] ?? /^=====SIDE (\S+) [0-9a-f]{16}=====$/m.exec(user)?.[1] ?? "alpha";
  // With criteria, a real reviewer scores each one (review.ts parseReview refuses an answer without them): 8 apiece here.
  const crit = /<criteria>\n([\s\S]*?)\n<\/criteria>/.exec(user)?.[1];
  const scores = crit ? Object.fromEntries([...crit.matchAll(/^- (.+) \(weight \d+\)$/gm)].map((m) => [m[1], 8])) : undefined;
  // The pre-judge's writer (prejudge.ts): a brief restating the question. "WEIGHTED" in the question adds criteria and
  // "BROKEN-WRITER" makes the answer unusable, so the tests can reach both paths.
  const question = /^<question>\n([\s\S]*)\n<\/question>$/.exec(user)?.[1];
  const brief = question === undefined ? "" : question.includes("BROKEN-WRITER") ? "not a JSON answer" : JSON.stringify({
    task: `Check that the work does exactly this, and nothing less: ${question}`,
    ...(question.includes("WEIGHTED") ? { criteria: [{ name: "correctness", weight: 3 }, { name: "clarity", weight: 1 }] } : {}),
    changes: ["Restated the question as one checkable instruction."],
    please_confirm: [],
  });
  // The advice tier's advisor (advice.ts): three suggestions quoting the start of the work, so the quote check passes.
  // "BROKEN-ADVISOR" in the task makes the answer unusable, so the tests can reach that path.
  const work = /=====WORK ([0-9a-f]{16})=====\n([\s\S]*)\n=====END WORK \1=====$/.exec(user)?.[2];
  const advice = work === undefined ? "" : user.includes("BROKEN-ADVISOR") ? "not a JSON answer" : JSON.stringify({
    suggestions: [1, 2, 3].map((n) => ({
      title: `Fake staging suggestion ${n}`,
      priority: n === 1 ? "must_fix" : "consider",
      location: "the start of the work",
      quote: work.slice(0, 40),
      why: "Fake staging answer.",
      suggestion: "Fake staging answer.",
      how_to_check: "a judgment call",
      confidence: "medium",
    })),
    nothing_further: false,
  });
  // The labels' model (labels.ts): the first problem must_fix, the others small.
  const listed = /=====PROBLEMS ([0-9a-f]{16})=====\n([\s\S]*)\n=====END PROBLEMS \1=====$/.exec(user)?.[2];
  const labels = listed === undefined ? "" : JSON.stringify({ labels: listed.split("\n").map((_, i) => (i ? { n: i + 1, why: "none", label: "small" } : { n: 1, why: "Fake staging answer.", label: "must_fix", fix: "Fake staging answer." })) });
  const text = listed !== undefined
    ? labels
    : work !== undefined
    ? advice
    : question !== undefined
    ? brief
    : isReview
    ? JSON.stringify({ verdict: "pass", confidence: "high", issues: [], reasoning: "Fake staging answer.", ...(scores ? { scores } : {}) })
    : JSON.stringify({ winner: party, confidence: "high", rule_applied: "Fake staging answer.", reasoning: "Fake staging answer." });
  const cut = kind === "cut";
  const answer = cut ? text.slice(0, 20) : text;
  const headers = { "content-type": "application/json" };
  // Rough token counts (about 4 characters a token), so usage reporting can be tried on staging.
  const inTok = Math.ceil(user.length / 4), outTok = Math.ceil(answer.length / 4);
  if (openrouter) return new Response(JSON.stringify({ model, choices: [{ message: { content: answer }, finish_reason: cut ? "length" : "stop" }], usage: { prompt_tokens: inTok, completion_tokens: outTok } }), { headers });
  return new Response(JSON.stringify({ model, content: [{ type: "text", text: answer }], stop_reason: cut ? "max_tokens" : "end_turn", usage: { input_tokens: inTok, output_tokens: outTok } }), { headers });
}
