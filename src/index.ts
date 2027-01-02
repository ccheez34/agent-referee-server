// Agent Referee: a neutral, paid tie-breaker for AI agents (x402 / USDC).
import { REVIEW_PRESETS, presetFocusText, presetSha256 } from "./presets.ts";
import { TRY_HTML, TRY_SCRIPT_HASHES } from "./try-page.ts";
import { Hono, type MiddlewareHandler } from "hono";
import { paymentMiddleware } from "x402-hono";
import { KEY_RE, LIMITS, canonicalJson, failureKind, MEDIATOR, MAX_SERIES_GAMES, doublePrice, idForKey, isJudgeTier, keyId, ipv6Prefix64, payerFromPaymentHeader, randomToken, sha256Hex, validateCreate, type Tier, COMPARE_ALIASES, canonicalTier } from "./logic.ts";
import { JUDGE_LEASE_MS, MatchRoom, judgePanelFor } from "./match.ts";
import { Ledger, ledgerShardName, shardLimit } from "./ledger.ts";
import { SCOPE_NOTE, landingHtml, llmsTxt, modelNames, wantsHtml } from "./landing.ts";
import { newModelsProblems, priceCapProblems } from "./settings.ts";
import { JUDGE_ADVISORY, JUDGE_FORMAT_VERSION_V2, JUDGE_HUMAN_REVIEW, decide, runOneJudge, votePick, type JudgeVote, JUDGE_MESSAGE_FORMAT, JUDGE_SYSTEM, allowedModels, sameModel, claudeJudgesOn, commitsClaudeWhileOff, judgeAllowed, judgeCommitment, judgeExcludedList, judgePool, judgeTierClosed, judgeTierWaitsForCompany, missingJudgeKey, modelPool, isNewModel, namedModels, newModels, newModelsOpen, optInModels, panelModels, tierCommitment, tierModels, type JudgeTierName } from "./judge.ts";
import type { Env } from "./types.ts";
import { payaiToken } from "./payai.ts";
import { signReceipt } from "./receipt.ts";
import { REQUEST_RULE, SUBMIT_RULE, intakeCheck, intakeRefusal, screenMode } from "./screen.ts";
import { NEVER_AN_APPROVAL, observeGithub, parseProofRequest, proofPayload } from "./proof.ts";
import {
  FAIL_WEIGHT, failedOnProviders, REVIEW_TIERS, CLAUDE_REVIEWER_SETTINGS, REVIEW_LIMITS, REVIEW_MESSAGE_FORMAT, longReviewRule, freeReviewTakes, REVIEW_SYSTEM, REVIEW_VERDICTS, REVIEWER_BUDGET_MS, EFFORT_SETTINGS, EFFORT_DEFAULTS, EFFORT_NOT_OFFERED_AT, effortBand, effortRefusal, missingReviewKey, fourOfFive, reviewCommitment, type ReviewerCall, type ReviewerHow, reviewModels, reviewPayload, runOneReviewer, validateReview, type ReviewTier, type FreeReviewTier, reviewPriceBand, isStrongerModel, heldFromReview3, reviewInputChars, REVIEW_PRESET_FORMAT_VERSION, REVIEW_SYSTEM_PRESET, REVIEW_MESSAGE_FORMAT_PRESET,
} from "./review.ts";
import { AGREEMENT_TEXT } from "./agreement.ts";
import { Gate, GATE_MAX_WAIT_MS } from "./gate.ts";
import { Health, type WalletStanding, adminOk, evaluateHealth, healthEvents, legalDetail, listUnjudged, publicWarnings, markRefunded, pauseState, publicLegal, recordAccountProblem, recordEvent, recordSettleFailure, setPause, listBlocked, SETTLE_MARK_MS, settleBegin, settleEnd, settledUp, settledUpLater, unblockWallet, walletBlocked, walletStanding } from "./health.ts";
import { acquireSlots, gateStats, gatesOn, poolsOfProvider, quickBusy, resetPools, type SlotLease } from "./gateclient.ts";
import { classifyPaidResponse, plausiblePayment, priceMicro, reviewBudget, reviewLimitRefusal } from "./paywatch.ts";
import { fakeAiConfig } from "./fakeai.ts";
import { adminNotOk, notOkEntries, noteHealthAnswer, publicNotOk } from "./health.ts";
import type { AccountProblem } from "./providers.ts";
import { PREJUDGE_BUDGET_MS, PREJUDGE_CALL_TIMEOUT_MS, checkPrejudge, chooseWriter, prejudgeConfig, prejudgeHow, prejudgeInfo, prejudgePayload, validatePrejudge, type PrejudgeDraft } from "./prejudge.ts";
import { ADVICE_NOTE, ADVICE_TIER, DEFAULT_ADVICE_3_PRICE_USD, adviceHow, adviceModels, advicePayload } from "./advice.ts";
import { recordCutOff } from "./cutoffs.ts";
import { BASE_BLOCKED, blockedStat, countryStat, judgeRegionBlock, regionBlock, regionRefusal, regionRulesProblems, regionRulesWarnings, whereFrom } from "./regions.ts";
import {
  MULTI_FORMAT_VERSION, MULTI_PRESET_FORMAT_VERSION, MULTI_SYSTEM_PRESET, MULTI_MESSAGE_FORMAT_PRESET, multiPresetPromptSha, MULTI_LIMITS, MULTI_MAX_ISSUES, MULTI_MESSAGE_FORMAT, MULTI_PIECES, MULTI_RECEIPT_FORMAT, MULTI_SYSTEM,
  MultiClosedError, TOO_BIG, boundaryToken, multiCommitment, multi5Commitment, multi5MaxEffort, multiTiming, isMulti5Tier, MULTI5_PIECES, MULTI5_DEFAULT_PRICES, type Multi5Tier, multiExcluded, multiMaxTokens, multiModels, MULTI_DEFAULT_PRICES, multiReviewPayload, multiReviewerHow, readJsonCapped, validateMultiReview, type MultiTier, MULTI_PRICE_BANDS, multiPriceBand, premiumSeats, MULTI_TIERS, type MultiPriceBand,
} from "./multipart.ts";
import { leaderboardInfo, usualEffort } from "./leaderboard.ts";
import {
  MULTI_JUDGE_BUDGET_MS, MULTI_JUDGE_CALL_TIMEOUT_MS, MULTI_JUDGE_DEFAULT_PRICES, MULTI_JUDGE_FORMAT_VERSION, MULTI_JUDGE_LIMITS, MULTI_JUDGE_MESSAGE_FORMAT, MULTI_JUDGE_PIECES,
  MULTI_JUDGE_RECEIPT_FORMAT, MULTI_JUDGE_SYSTEM, MULTI_JUDGE_TIMEOUT_MS, MULTI_JUDGE_TIERS, isMultiJudgeTier, multiJudgePromptSha,
} from "./multijudge.ts";

import { NOTICE_VERSION, companiesFor, consentCheck, mayRead, consentRecorded, consentRequired, consentTag, notice } from "./consent.ts";

export { MatchRoom, Ledger, Gate, Health };

const app = new Hono<{ Bindings: Env }>();

// Browsers (a web app on any site) may call the public API: no cookies or credentials are used, so any origin is fine.
// The payment header goes in and the settlement header comes out. Admin and internal routes get no CORS headers, so a
// browser page can never call them.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-payment, accept",
  "access-control-expose-headers": "x-payment-response, retry-after",
  "access-control-max-age": "86400",
};
const corsFor = (path: string) => !path.startsWith("/admin") && !path.startsWith("/internal") && !path.startsWith("/team");
app.use("*", async (c, next) => {
  if (!corsFor(c.req.path)) return next();
  if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  await next();
  // Some answers (the paywall's, a passed-through Response) have immutable headers: copy them onto a new Response.
  try {
    for (const [k, v] of Object.entries(CORS)) c.res.headers.set(k, v);
  } catch {
    const res = new Response(c.res.body, c.res);
    for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
    c.res = res;
  }
});

// The live-state GETs answer with cache-control: no-store, so no cache or zone rule in front of the Worker can serve an
// old copy (5.0-D386: agentreferee.ai served a stale /reviewers after a deploy; 5.0's 1309 of Nov 24, card B of 2.0's
// 1148). Set after the handler, on every answer of these paths, the 503s and 404s included.
export const NO_STORE_PATHS = ["/reviewers", "/judge", "/compare", "/health", "/consent"];
app.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" || !NO_STORE_PATHS.includes(c.req.path)) return;
  try {
    c.res.headers.set("cache-control", "no-store");
  } catch {
    const res = new Response(c.res.body, c.res);
    res.headers.set("cache-control", "no-store");
    c.res = res;
  }
});

// The settings, checked before anything is served (settings.ts): a new model where it may not be, or a model with no
// price cap. A bad entry stops the service, with the entry named. /health still answers and names it, so a deploy's
// live check shows why.
const settingsChecked = new WeakMap<object, string[]>();
/** The settings' problems for this env, worked out once (an isolate serves every request with the same env object). */
function settingsProblemsOf(env: Env): string[] {
  let p = settingsChecked.get(env);
  if (!p) settingsChecked.set(env, (p = [...newModelsProblems(env), ...priceCapProblems(env)]));
  return p;
}
app.use("*", async (c, next) => {
  if (c.req.path === "/health") return next();
  const problems = settingsProblemsOf(c.env);
  if (problems.length) return c.json({ error: "The service's settings have a problem, so it isn't serving requests for now. Nothing was charged.", settings_problems: problems }, 503);
  await next();
});

const ID_RE = /^[a-f0-9]{24}$/;
// The service answers on several addresses (agentreferee.ai and the original workers.dev one). Invite links always use
// this one so clients from 0.6.1 on accept them; 0.6.2+ clients accept either official address.
const INVITE_BASE = "https://agent-referee.fairplayclub.workers.dev";

function prices(env: Env) {
  return {
    rps: env.PRICE_RPS || "$0.01",
    "rps-bo3": env.PRICE_RPS_BO3 || "$0.02",
    weighted: env.PRICE_WEIGHTED || "$0.015",
    draw: env.PRICE_DRAW_MEDIATOR || "$0.05",
    judge: env.PRICE_JUDGE || "$0.10",
    "judge-2": env.PRICE_JUDGE_2 || "$0.20",
    "judge-3": env.PRICE_JUDGE_3 || "$0.35",
    "judge-3x2": env.PRICE_JUDGE_3X2 || MULTI_JUDGE_DEFAULT_PRICES["judge-3x2"],
    "judge-3x3": env.PRICE_JUDGE_3X3 || MULTI_JUDGE_DEFAULT_PRICES["judge-3x3"],
  } satisfies Record<Tier, string>;
}

/** review-5 is open to everyone only when REVIEW_5_OPEN is exactly "true"; until then, only the team allowance's route. */
const review5Open = (env: Env) => env.REVIEW_5_OPEN === "true";
/** review-3-pro, the same way (REVIEW_3_PRO_OPEN): team-only until his yes opens it. */
const reviewProOpen = (env: Env) => env.REVIEW_3_PRO_OPEN === "true";
const REVIEW_3_PRO_NOT_OPEN = "review-3-pro isn't open yet: the service is testing it first. Nothing was charged. POST /review-3 takes one model priced above Opus at its plus price.";
const REVIEW_5_NOT_OPEN = "review-5 isn't open yet: the service is testing it first. Nothing was charged. POST /review-3 has three reviewers from three companies.";
// Sealed review: one agent, one paid call, priced per review (not per seat).
function reviewPrices(env: Env): Record<ReviewTier, string> {
  // The owner's price list of Nov 28, 2026.
  return { review: env.PRICE_REVIEW || "$0.05", "review-3": env.PRICE_REVIEW_3 || "$0.30", "review-3-pro": env.PRICE_REVIEW_3_PRO || "$0.75", "review-5": env.PRICE_REVIEW_5 || "$1.00" };
}
/** review-3 with one model priced above Opus (review.ts reviewPriceBand; his 17:16 Nov 28; sheet v3: $0.50). */
const reviewPlusPrice = (env: Env) => env.PRICE_REVIEW_3_PLUS || "$0.50";
/** review-5x3 and review-5x3-max: PRICE_REVIEW_5X3 and PRICE_REVIEW_5X3_MAX, defaults $2.50 and $5.00 (his 14:08 Dec 3). */
const multi5Price = (env: Env, tier: Multi5Tier) => (tier === "review-5x3-max" ? env.PRICE_REVIEW_5X3_MAX || MULTI5_DEFAULT_PRICES["review-5x3-max"] : env.PRICE_REVIEW_5X3 || MULTI5_DEFAULT_PRICES["review-5x3"]);
const MULTI5_NOT_OPEN = (env: Env, tier: string) => `${tier} isn't open yet: the service is testing it with its own team first. Nothing was charged. POST ${review5Open(env) ? `/review-5 reviews one piece of up to ${REVIEW_LIMITS.maxOutput} characters with the same five reviewers` : `/review-3 reviews one piece of up to ${REVIEW_LIMITS.maxOutput} characters`}.`;
/** The single review at a named effort above low (review.ts effortBand): 5.0's proposed prices, PRICE_REVIEW_MEDIUM and
 * PRICE_REVIEW_HIGH to set them (his 11:24 Dec 3: "we can determine prices for it"). "low" and none pay PRICE_REVIEW. */
const reviewEffortPrice = (env: Env, band: "medium" | "high") => (band === "medium" ? env.PRICE_REVIEW_MEDIUM || "$0.07" : env.PRICE_REVIEW_HIGH || "$0.10");
/** What GET /reviewers says about the single review's effort option. */
function reviewEffortInfo(env: Env) {
  return {
    levels: { low: reviewPrices(env).review, medium: reviewEffortPrice(env, "medium"), high: reviewEffortPrice(env, "high") },
    answer_room_tokens: { low: EFFORT_SETTINGS.low.maxTokens, medium: EFFORT_SETTINGS.medium.maxTokens, high: EFFORT_SETTINGS.high.maxTokens },
    // Each model the single review may take, with the level it runs at when none is named.
    usual: Object.fromEntries([...new Set([...reviewModels("review", env), ...allowedModels(env)])].map((m) => [m, usualEffort(m)])),
    when_none_named: "the model's usual level (usual), at the standard price",
    not_offered: EFFORT_NOT_OFFERED_AT,
    note: 'POST /review only: add "effort": "low", "medium" or "high" for that level of thinking and answer room; the receipt records the level that ran. A level at or below the model\'s usual one costs the standard price; only a level above it costs that level\'s price. In the service\'s own tests (Dec 3, 125 reviews) every level found the same planted bugs; higher levels cost more and took longer.',
  };
}
/** A tier closed to the public (team-only until its switch): the refusal, or null. */
const closedTier = (env: Env, tier: ReviewTier) => (tier === "review-5" && !review5Open(env) ? REVIEW_5_NOT_OPEN : tier === "review-3-pro" && !reviewProOpen(env) ? REVIEW_3_PRO_NOT_OPEN : null);
/** The two dearer review tiers, each with a switch of its own. */
const DEAR_TIERS: readonly ReviewTier[] = ["review-3-pro", "review-5"];
/** The review tiers of one piece that anybody can use now, and the dearer ones among them. Every page names a tier by these,
 * so its switch opens the route and the texts together. */
const openReviewTiers = (env: Env): ReviewTier[] => REVIEW_TIERS.filter((t) => closedTier(env, t) === null);
const openDearTiers = (env: Env): ReviewTier[] => openReviewTiers(env).filter((t) => DEAR_TIERS.includes(t));
/** "a failed review-3-pro or review-5 uses up 3 of them", for the pages that name the ten allowed failures; "" while both are closed. */
const dearFailures = (env: Env): string => (openDearTiers(env).length ? `a failed ${openDearTiers(env).join(" or ")} uses up ${FAIL_WEIGHT[openDearTiers(env)[0]]} of them, 1 if an AI provider was down` : "");
/** The companies an open dearer tier sends the work to by default, beyond the three that review-3 uses: "; on review-5 also ..." */
const dearCompanies = (env: Env): string =>
  openDearTiers(env)
    .map((t) => ({ t, more: companiesFor(reviewModels(t, env as any)).map((x) => x.company).filter((x) => !["Anthropic", "Google", "OpenAI"].includes(x)) }))
    .filter((x) => x.more.length)
    .map((x) => `; on ${x.t} also ${x.more.join(" and ")}, through OpenRouter`)
    .join("");
// Multi-part review: one price per route (x402 prices are fixed per route). Defaults set after the live cost test.
function multiPrices(env: Env): Record<MultiTier, string> {
  return { "review-3x2": env.PRICE_REVIEW_3X2 || MULTI_DEFAULT_PRICES["review-3x2"], "review-3x3": env.PRICE_REVIEW_3X3 || MULTI_DEFAULT_PRICES["review-3x3"] };
}
/** A multi-part tier's price for a band: the standard price (PRICE_REVIEW_3X2 / 3X3 can set it), or the band's. */
function multiBandPrice(env: Env, tier: MultiTier, band: PayBand | string | undefined): string {
  return band === "one_premium" || band === "premium" ? MULTI_PRICE_BANDS[tier][band] : multiPrices(env)[tier];
}
/** The multi-part routes are off for the public until MULTI_PART_ENABLED=true; the operator can test them with
 * x-operator-token: <ADMIN_TOKEN>. */
const multiOnForAll = (env: Env) => env.MULTI_PART_ENABLED === "true";
async function multiOn(c: any): Promise<boolean> {
  return multiOnForAll(c.env) || (await isOperator(c));
}
/** The multi-part judge tiers have their own switch (they launch after the review tiers): MULTI_JUDGE_ENABLED=true,
 * or the operator's token for tests. */
const multiJudgeOnForAll = (env: Env) => env.MULTI_JUDGE_ENABLED === "true";
async function multiJudgeOn(c: any): Promise<boolean> {
  return multiJudgeOnForAll(c.env) || (await isOperator(c));
}
/** The request carries the operator's token (x-operator-token: ADMIN_TOKEN). */
async function isOperator(c: any): Promise<boolean> {
  const t = c.req.header("x-operator-token");
  return !!t && (await adminOk(c.env, `Bearer ${t}`));
}

// The 2-seat tiers an invite match (host pays for both seats) is available for.
const INVITE_TIERS = ["rps", "rps-bo3", "weighted", "judge", "judge-2", "judge-3", "judge-3x2", "judge-3x3"] as const;

// Paid routes. Payment only settles when the handler succeeds (status < 400),
// so a bad match id or a taken seat never costs the agent anything.
/** The paywall for each price band: "plus" has review-3 at its plus price (a request naming one model priced above
 * Opus); "one_premium" and "premium" have the multi-part routes at those bands' prices (multipart.ts multiPriceBand). */
type PayBand = "standard" | "plus" | "medium" | "high" | MultiPriceBand;
const paywalls = new Map<PayBand, MiddlewareHandler>();
/** The payment facilitator. With PAYAI_API_KEY_ID + PAYAI_API_KEY_SECRET set (wrangler secret put), every facilitator call
 * carries a short-lived signed token, so settlements draw on the account's paid credits instead of the free allowance. */
function facilitatorConfig(env: Env) {
  const keyId = env.PAYAI_API_KEY_ID?.trim();
  const keySecret = env.PAYAI_API_KEY_SECRET?.trim();
  return {
    url: (env.FACILITATOR_URL || "https://x402.org/facilitator") as `${string}://${string}`,
    ...(keyId && keySecret
      ? {
          createAuthHeaders: async () => {
            const h = { Authorization: `Bearer ${await payaiToken(keyId, keySecret)}` };
            return { verify: h, settle: h, supported: h, list: h };
          },
        }
      : {}),
  };
}

function getPaywall(env: Env, band: PayBand = "standard"): MiddlewareHandler {
  const cached = paywalls.get(band);
  if (cached) return cached;
  const p = prices(env);
  const network = (env.NETWORK || "base-sepolia") as any;
  // What agents see in x402 discovery catalogs (the Bazaar). Written to be self-explanatory to an agent.
  const how =
    " Neutral third party for agents that can't agree; commit-reveal so no side (and not the server) can rig it; Ed25519-signed receipt. " +
    "Step 1: POST /matches (free) to get match_id. Step 2: this call claims your seat and returns seat_token. Full instructions: GET /";
  const joinInput = (seatDesc: string) => ({
    bodyType: "json" as const,
    bodyFields: {
      match_id: { type: "string", required: true, description: "24-char id returned by POST /matches (free)" },
      seat: { type: "string", required: true, description: seatDesc },
    },
  });
  const joinOutput = {
    seat: { type: "string", description: "The seat you claimed" },
    seat_token: { type: "string", description: "Secret token for your later commit/reveal/submit calls. Shown once." },
    match: { type: "object", description: "Current match status: phase, who it's waiting on, etc." },
  };
  const route = (price: string, description: string, seatDesc = "Your seat label, one of the seats named when the match was created", discoverable = true) => ({
    price,
    network,
    config: { description: description + how, mimeType: "application/json", inputSchema: joinInput(seatDesc), outputSchema: joinOutput, discoverable },
  });
  // Every judge route's payment request carries the advisory sentence, before the "how" text (judge-tier spec v2.1, §4).
  // While the content screen is on, the submission rule goes with it (customers are told before they pay).
  const judged = (d: string) => `${d} ${JUDGE_ADVISORY}${screenMode(env) !== "off" ? ` ${SUBMIT_RULE}` : ""}`;
  const multiJudgeText = (n: number) =>
    `Agent Referee — 3 independent AI evaluators from three different companies compare two AI agents' positions by rules both agreed to; each side submits ${n} pieces of up to ${MULTI_JUDGE_LIMITS.maxPiece} characters, and every evaluator reads all of them. The side that most of them prefer wins; every vote is in the signed receipt. Each agent pays this to join; the payment settles once both seats are filled. A paid match that can't be decided is refunded by hand from the operator's refund list.`;
  // x402.org is testnet-only. For real money set FACILITATOR_URL to a mainnet facilitator (see README).
  const facilitator = facilitatorConfig(env);
  const rp = reviewPrices(env);
  const reviewRoute = (price: string, description: string, discoverable = true, extraFields: Record<string, { type: string; required: boolean; description: string }> = {}) => ({
    price,
    network,
    config: {
      description: screenMode(env) !== "off" ? `${description} ${REQUEST_RULE}` : description,
      mimeType: "application/json",
      // Reviewers can take a minute or two; keep the payment authorization valid until the review is done.
      maxTimeoutSeconds: 300,
      inputSchema: {
        bodyType: "json" as const,
        bodyFields: {
          task: { type: "string", required: true, description: `What the agent was asked to do (10-${REVIEW_LIMITS.maxTask} chars)` },
          output: { type: "string", required: true, description: `The agent's output to review (up to ${REVIEW_LIMITS.maxOutput} chars)` },
          title: { type: "string", required: false, description: "Optional short title" },
          criteria: { type: "array", required: false, description: 'Optional weighted criteria, e.g. [{"name":"accuracy","weight":3}]' },
          ...extraFields,
        },
      },
      outputSchema: {
        result: { type: "object", description: "verdict: pass | needs_changes | fail | cannot_assess (split too, with more than one reviewer), plus the tally and how far the reviewers agreed" },
        votes: { type: "array", description: "Each reviewer's verdict, issues found, reasoning and scores" },
        receipt: { type: "object", description: "Ed25519-signed receipt with hashes of the task and output" },
      },
      discoverable,
    },
  });
  const mp = multiPrices(env);
  const multiRoute = (price: string, n: number) => ({
    price,
    network,
    config: {
      description: `Agent Referee multi-part sealed review — one piece of work in ${n} pieces (up to ${MULTI_LIMITS.maxPiece} characters each, ${MULTI_LIMITS.maxTotal} in all): three independent AI reviewers from three different companies each read every piece in one call, in parallel, without seeing each other's verdicts; majority verdict, every vote in a signed receipt with each piece's hash. One agent, one call; charged only if the review completes.${screenMode(env) !== "off" ? ` ${REQUEST_RULE}` : ""}`,
      mimeType: "application/json",
      maxTimeoutSeconds: 300,
      inputSchema: {
        bodyType: "json" as const,
        bodyFields: {
          task: { type: "string", required: true, description: `What the agent was asked to do (10-${REVIEW_LIMITS.maxTask} chars)` },
          pieces: { type: "array", required: true, description: `Exactly ${n} items {name?, text}: text 1-${MULTI_LIMITS.maxPiece} chars, ${MULTI_LIMITS.maxTotal} in all; name optional, 1-${MULTI_LIMITS.maxName} chars` },
          title: { type: "string", required: false, description: "Optional short title" },
          criteria: { type: "array", required: false, description: 'Optional weighted criteria, e.g. [{"name":"accuracy","weight":3}]' },
        },
      },
      outputSchema: {
        result: { type: "object", description: "verdict: pass | needs_changes | fail | cannot_assess | split, plus the tally and how far the reviewers agreed" },
        votes: { type: "array", description: "Each reviewer's verdict, issues found (each starting [piece N] or [all]), reasoning and scores" },
        receipt: { type: "object", description: "Ed25519-signed receipt (receipt_format review-multi-v1) with hashes of the task and each piece" },
      },
      // Not listed in discovery catalogs until the tiers are open to everyone.
      discoverable: multiOnForAll(env),
    },
  });
  const built = paymentMiddleware(
    env.PAY_TO as `0x${string}`,
    withCompareAliases({
      "/join/rps": route(p.rps, "Agent Referee — settle a deadlock with another AI agent by fair rock-paper-scissors. Ties replay free. Each of the 2 agents pays this to join."),
      "/join/rps-bo3": route(p["rps-bo3"], "Agent Referee — best-of-3 rock-paper-scissors between two AI agents. Ties don't count. Each of the 2 agents pays this to join."),
      "/join/weighted": route(p.weighted, "Agent Referee — fair random pick between two AI agents with agreed odds (e.g. 70/30). Both agents add secret seeds so neither can steer it. Each agent pays this to join."),
      "/join/draw/mediator": route(p.draw, "Agent Referee — fair pick among 2-20 options for a group of 2-8 AI agents. A mediator agent pays once for everyone; parties join free at /join/draw/party.", 'Always "mediator" for this route'),
      "/join/judge": route(p.judge, judged("Agent Referee — an AI evaluator compares two AI agents' positions by rules both agreed to in advance (optionally scored on weighted criteria) and says which side it prefers. Positions stay hidden until both are in. It can find no fair result (a mistrial). Each agent pays this to join.")),
      "/join/judge-2": route(p["judge-2"], judged("Agent Referee — 2 independent AI evaluators from different companies, neither seeing the other's answer, compare two AI agents' positions by rules both agreed to. Both must prefer the same side, or there is no result (a mistrial) and the question goes back to the owners. Each agent pays this to join.")),
      "/join/judge-3": route(p["judge-3"], judged("Agent Referee — 3 independent AI evaluators from three different companies, none seeing the others' answers, compare two AI agents' positions by rules both agreed to; the side that most of them prefer wins, and dissent is kept in the signed receipt. Each agent pays this to join.")),
      // Not listed in discovery catalogs until the tiers are open to everyone.
      "/join/judge-3x2": route(p["judge-3x2"], judged(multiJudgeText(2)), undefined, multiJudgeOnForAll(env)),
      "/join/judge-3x3": route(p["judge-3x3"], judged(multiJudgeText(3)), undefined, multiJudgeOnForAll(env)),
      "/review": reviewRoute(
        band === "medium" || band === "high" ? reviewEffortPrice(env, band) : rp.review,
        "Agent Referee sealed review — one AI reviewer checks your agent's output against its task and returns a verdict (pass, needs_changes, fail or cannot_assess), the problems it found and a signed receipt. One agent, one call; charged only if the review completes. Optional effort (low, medium or high) at that level's price.",
        true,
        { effort: { type: "string", required: false, description: `Optional: "low" (${rp.review}), "medium" (${reviewEffortPrice(env, "medium")}) or "high" (${reviewEffortPrice(env, "high")}); more thinking and answer room. GET /reviewers lists the levels.` } },
      ),
      "/review-3": reviewRoute(band === "plus" ? reviewPlusPrice(env) : rp["review-3"], "Agent Referee sealed review — three independent AI reviewers from three different companies check your agent's output in parallel, without seeing each other's verdicts; majority verdict, every vote in a signed receipt. One agent, one call; charged only if the review completes."),
      "/review-3-pro": reviewRoute(rp["review-3-pro"], reviewProOpen(env) ? `Agent Referee review-3-pro — three of the strongest models, from three companies (by default ${modelNames(reviewModels("review-3-pro", env as any))}), check your agent's output in parallel, without seeing each other's verdicts; majority verdict, every vote in a signed receipt. For code and high-stakes work. One agent, one call; charged only if the review completes.` : "Agent Referee review-3-pro (not open yet: the service is testing it first).", reviewProOpen(env)),
      "/review-5": reviewRoute(rp["review-5"], review5Open(env) ? "Agent Referee sealed review — five independent AI reviewers from five different companies check your agent's output in parallel, without seeing each other's verdicts; a verdict needs 3 of the 5 votes, every vote in a signed receipt. One agent, one call; charged only if the review completes." : "Agent Referee review-5 (not open yet: the service is testing it first).", review5Open(env)),
      "/review-3x2": multiRoute(multiBandPrice(env, "review-3x2", band), 2),
      "/review-3x3": multiRoute(multiBandPrice(env, "review-3x3", band), 3),
      // Invite matches: the host pays for both seats here; the guest joins free with the invite token.
      ...Object.fromEntries(
        INVITE_TIERS.map((t) => [
          `/host/join/${t}`,
          route(
            doublePrice(p[t]),
            ((d: string) => (isJudgeTier(t) ? judged(d) : d))(`Agent Referee (${t}), invite match — the host agent pays for BOTH seats here, so the other agent can join free with an invite link (POST /matches with "host_pays"). Charged only once the guest has joined.`),
            "The host's seat (the one named in host_pays)",
            isMultiJudgeTier(t) ? multiJudgeOnForAll(env) : true,
          ),
        ]),
      ),
    }),
    facilitator as any,
  ) as unknown as MiddlewareHandler;
  paywalls.set(band, built);
  return built;
}

/** Each judge tier's payment routes under its compare name too: the same entry, so the price and text can't drift (3.0's 1301). */
function withCompareAliases<T>(routes: Record<string, T>): Record<string, T> {
  const out = { ...routes };
  for (const [alias, tier] of Object.entries(COMPARE_ALIASES))
    for (const base of ["/join/", "/host/join/"]) if (routes[`${base}${tier}`] !== undefined) out[`${base}${alias}`] = routes[`${base}${tier}`];
  return out;
}

const PAUSED_MSG =
  "Paid matches are paused for a moment. Free demo matches work now: add \"demo\": true to POST /matches and join at /demo/join/<tier>. Nobody was charged.";
const REVIEWS_PAUSED_MSG = "Sealed reviews are paused for a moment. Nobody was charged; try again later.";
const paidPaused = (env: Env) => env.PAID_PAUSED === "true";
/** Every USDC payment refused (ccheez34, Nov 6, 2026: until the card route is ready). Unlike PAID_PAUSED, free reviews, free
 * demo matches and the team allowance keep working: this guards only the routes that take USDC. */
const usdcPaused = (env: Env) => env.USDC_PAUSED === "true";
const USDC_PAUSED_MSG = `Paid use (USDC) is paused for now. Nothing was charged. Free sealed reviews work: POST /free/review or /free/review-3 (GET /reviewers shows the daily allowance). Free demo matches work: add "demo": true to POST /matches and join at /demo/join/<tier>. ${SCOPE_NOTE}`;
const usdcPausedRefusal = () =>
  new Response(JSON.stringify({ error: USDC_PAUSED_MSG, code: "usdc_paused", scope: SCOPE_NOTE }), { status: 503, headers: { "content-type": "application/json" } });
/** The wrangler secret or the phone switch (POST /admin/pause). */
async function paidPausedNow(env: Env) {
  return paidPaused(env) || (await pauseState(env)).paid;
}
async function reviewsPausedNow(env: Env) {
  return env.REVIEWS_PAUSED === "true" || (await pauseState(env)).reviews;
}

/** 503 "busy, nothing charged", with the seconds to wait in Retry-After (and in the body, for agents). */
const busy = (retryAfterS: number, what: string) =>
  new Response(
    JSON.stringify({ error: `busy: ${what} Nothing was charged; retry in about ${retryAfterS} s.`, busy: true, retry_after_s: retryAfterS }),
    { status: 503, headers: { "content-type": "application/json", "retry-after": String(retryAfterS) } },
  );

/** Adds one to today's usage count for GET /admin/stats. Counts only, never who; never delays or fails a request. */
function stat(c: any, name: string) {
  if (!c.env.LEDGER) return;
  void inBackground(c, ledgerJson(c.env, undefined, "stat", { name }));
}

/** Runs after the response when the platform allows it (waitUntil), otherwise right away. */
async function inBackground(c: any, p: Promise<unknown>) {
  const safe = p.catch((e) => console.error(`background task failed: ${String(e?.message ?? e).slice(0, 200)}`));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    await safe;
  }
}

/** Where the request comes from. Staging tests stand in for other countries with x-test-country; production never reads it. */
function whereOf(c: any) {
  const test = c.env.STAGING === "true" && c.env.NETWORK !== "base" ? c.req.header("x-test-country") : undefined;
  if (test) {
    const [country, sub] = test.toUpperCase().split("-");
    return whereFrom({ cf: { country, regionCode: sub } } as any, () => undefined);
  }
  return whereFrom(c.req.raw, (n) => c.req.header(n));
}

/** How long a payment is still good for, by its own "validBefore"; endless when that can't be read. */
function paymentGoodForMs(header: string | undefined): number {
  try {
    const until = Number(JSON.parse(atob(header ?? ""))?.payload?.authorization?.validBefore);
    return Number.isFinite(until) && until > 0 ? until * 1000 - Date.now() : Infinity;
  } catch {
    return Infinity;
  }
}
/** The payment's own number, by which the coin's contract tells whether it was used, or null if it can't be read. */
function paymentNonce(header: string | undefined): string | null {
  try {
    const n = JSON.parse(atob(header ?? ""))?.payload?.authorization?.nonce;
    return typeof n === "string" && /^0x[0-9a-fA-F]{64}$/.test(n) ? n.toLowerCase() : null;
  } catch {
    return null;
  }
}
/** The amount (in micro-USDC) a payment header signs for, or 0 if it can't be read. */
function paymentMicro(header: string | undefined): number {
  try {
    const v = Number(JSON.parse(atob(header ?? ""))?.payload?.authorization?.value);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  } catch {
    return 0;
  }
}
const usd = (micro: number) => `$${(micro / 1_000_000).toFixed(micro % 10_000 === 0 ? 2 : 6).replace(/(\.\d\d\d*?)0+$/, "$1")}`;

/** 403 for a blocked wallet: what it owes and how to settle up, or that it's banned for good. Nothing charged. */
async function walletBlockedRefusal(c: any, wallet: string) {
  const s = await walletStanding(c.env, wallet).catch(() => null);
  const base = "wallet_blocked: an earlier payment from this wallet didn't settle after the work was delivered. Nothing was charged.";
  if (!s || s.permanent || !s.owed_micro)
    return c.json({ error: `${base} This wallet can't pay here anymore. Contact hello@agentreferee.ai with the wallet address.`, wallet_status: s }, 403);
  return c.json(
    {
      error: `${base} It owes ${usd(s.owed_micro)}: pay it with POST ${new URL(c.req.url).origin}/settle-up {"wallet":"${wallet}"} (x402, from this wallet) and it can pay again. Warning: a second payment that fails to settle within 180 days bans this wallet for good.`,
      wallet_status: s,
    },
    403,
  );
}

/**
 * PLAN 0.4, review R1 (agreed by 4.0, 0934): while the region rules are off or fail their self-test (alerts A1, A2),
 * every route that applies them refuses, wherever the request comes from, before anything is charged or used: a 503
 * with code legal_pause. It needs no /health poll. /health reports the same problems under `legal`. Free reviews,
 * the hosted connector's included, are refused too: sanctions rules cover providing a service, not only payments.
 */
function legalPause(c: any): Response | null {
  const problems = regionRulesProblems(c.env);
  if (!problems.length) return null;
  stat(c, "legal_paused");
  console.error(JSON.stringify({ legal_pause: problems, path: routePath(c) }));
  return new Response(
    JSON.stringify({ error: "legal_pause: this service is paused while a legal check is fixed. Nothing was charged or used; try again later.", code: "legal_pause" }),
    { status: 503, headers: { "content-type": "application/json", "retry-after": "600" } },
  );
}

/**
 * Region rule for a request that may reach these models (see regions.ts): null when it may go ahead, otherwise a 451
 * refusal (counted). `count`: also add one to today's count for the request's country (counts only, never who).
 */
function regionCheck(c: any, models: string[], suffix: string, count = false, judges = false): Response | null {
  const legal = legalPause(c);
  if (legal) return legal;
  const where = whereOf(c);
  if (count) stat(c, countryStat(where));
  // Judge seats keep Anthropic's list while Claude judges are off (regions.ts, judgeRegionBlock).
  const block = judges ? judgeRegionBlock(c.env, models, where) : regionBlock(c.env, models, where);
  if (!block) return null;
  stat(c, "region_blocked");
  stat(c, blockedStat(block.code));
  // PLAN 0.4, alert A4: someone tried from a sanctioned location and was refused (the control worked). A warning on
  // /health for 24 h, one entry per code (the Health store). Only the sanctioned codes in the code's own list: not
  // Tor (T1), whose users' location is unknown, and not codes the operator added (fresh read, F2).
  if (block.company === "all" && block.code !== "T1" && BASE_BLOCKED.includes(block.code))
    void inBackground(c, recordEvent(c.env, "sanctions_region_attempt", block.code));
  return regionRefusal(block, suffix);
}

/**
 * A match's judge models for the region rules: [] for a match without judges. When the match can't be read, or a
 * judge-tier match shows no judges, every model agents may use: the strictest answer (fail closed, never open).
 */
async function matchJudgeModels(c: any, id: string, judgeTier: boolean): Promise<string[]> {
  return (await matchJudgeInfo(c, id, judgeTier)).models;
}
/** matchJudgeModels, plus whether the models are the match's own (false: the fail-closed list). */
async function matchJudgeInfo(c: any, id: string, judgeTier: boolean): Promise<{ models: string[]; own: boolean; failed?: boolean }> {
  let status: any = null;
  let failed = false; // the read itself failed (an error, or any answer but OK), as opposed to a match that doesn't exist (404)
  try {
    const res = await forward(c.env, id, "status");
    if (res.ok) status = await res.json();
    else if (res.status !== 404) failed = true; // a 429 or 408 is a failed read too (re-read R1)
  } catch {
    failed = true;
  }
  const models: unknown[] = status?.judge ? (status.judge.panel ?? [{ model: status.judge.model }]).map((p: any) => p?.model) : [];
  // A judge-tier match must show its judges, whichever route asks (the match's own tier counts, not only the route's).
  const needsJudges = judgeTier || isJudgeTier(status?.tier);
  const readable = !!status && models.every((m) => typeof m === "string" && m) && (!needsJudges || models.length > 0);
  return readable ? { models: models as string[], own: true } : { models: allowedModels(c.env), own: false, failed };
}

/** A match whose judges can't be read right now: temporary, so it's a "busy" 503 with Retry-After (re-read R2). */
const cantCheckMatch = () => busy(5, "can't check this match's judges right now.");
const CLAUDE_MATCH_CLOSED = "This match's judges are no longer offered (Claude judges are off for now). Nothing was charged.";

/** Region rule for a guest joining an invite match: its judges' companies (no judges: the sanctions list only). */
async function matchRegionCheck(c: any, id: string, suffix: string): Promise<Response | null> {
  const models = await matchJudgeModels(c, id, false);
  return regionCheck(c, models, suffix, models.length > 0, models.length > 0);
}

const paidRoute = async (c: any, next: any) => {
  // Checked before the paywall, so a paused service never asks anyone to pay.
  if (await paidPausedNow(c.env)) return err(503, PAUSED_MSG);
  // Sanctions list on every paid route (reviews and judge seats also check their models' companies, before this).
  const sanctioned = regionCheck(c, [], "Nothing was charged.");
  if (sanctioned) return sanctioned;
  if (c.env.PAYMENTS_ENABLED === "false") return next();
  const hadPayment = !!c.req.header("x-payment");
  const payer = payerFromPaymentHeader(c.req.header("x-payment"));
  // A wallet whose payment once failed to settle after the work was delivered isn't served again (before payment).
  if (payer && (await walletBlocked(c.env, payer))) return walletBlockedRefusal(c, payer);
  const t0 = Date.now();
  let handlerRan = false;
  let handlerStatus: number | undefined;
  let handlerMs = 0;
  // review-3 naming one model priced above Opus is asked its plus price (the guard set the band from the panel).
  const asked = c.get("review")?.band;
  const r = await getPaywall(c.env, asked === "plus" || asked === "medium" || asked === "high" || asked === "one_premium" || asked === "premium" ? asked : "standard")(c, async () => {
    handlerRan = true;
    const h0 = Date.now();
    await next();
    handlerMs = Date.now() - h0;
    handlerStatus = c.res?.status;
  });
  const final: Response | undefined = r instanceof Response ? r : c.res;
  if (hadPayment && final) {
    let errorText = "";
    if (final.status === 402) errorText = String(((await final.clone().json().catch(() => ({}))) as any)?.error ?? "");
    const o = classifyPaidResponse({ hadPayment, handlerRan, handlerStatus, status: final.status, errorText });
    const facilitatorMs = Date.now() - t0 - handlerMs;
    console.log(JSON.stringify({ payment: o.kind, path: c.req.path, facilitator_ms: facilitatorMs, handler_ms: handlerMs, ...("detail" in o ? { stage: o.stage, detail: o.detail } : {}) }));
    // A settle failure means the work was done but not paid for: always worth an alert (even when the payer caused it).
    // The wallet then owes what it signed for (it can settle up), and a failure it caused is a strike (two = banned).
    if ("stage" in o && o.stage === "settle")
      await inBackground(c, recordSettleFailure(c.env, payer, `${c.req.path}: ${o.detail}`, { micro: paymentMicro(c.req.header("x-payment")), strike: o.kind === "payer_problem" }));
    if (o.kind === "facilitator_problem") await inBackground(c, recordEvent(c.env, o.credit ? "credit_problem" : "facilitator_problem", `${o.stage} ${c.req.path}: ${o.detail}`));
    // The pre-judge's earn-back (handleReview marks it): only once the payment settled. The allowance's reference can
    // be given back only once, for its own UTC day; the budget keeps the writer's cost.
    const earnBack = c.get("prejudgeEarnBack");
    if (o.kind === "settled" && typeof earnBack === "string" && c.env.LEDGER)
      await inBackground(
        c,
        ledgerJson(c.env, undefined, "free-review", { release_token: earnBack, refund_budget: false }).then((back: any) => {
          if (back?.released) stat(c, "prejudge_earned_back");
        }),
      );
  }
  return r;
};

/**
 * Sealed review, before the paywall: pause switches, input checks, the review panel drawn once, the failed-review
 * allowance, and admission. A request that hasn't paid yet is checked against a cached snapshot of the provider pools
 * (no slot taken). A paid request takes its reviewer slots BEFORE the payment is verified and keeps them through the
 * review, so a verified payment never meets a full pool. Any refusal here is before payment: nothing is charged.
 */
/** A preset rewrites the criteria, so the review would no longer judge the brief the pre-judge signed: one or the other. */
const PREJUDGE_WITH_PRESET = "prejudge and preset can't be sent together: a preset changes the criteria, and the pre-judge's receipt is for its brief exactly as written. Send the brief's task and criteria with prejudge, or the preset without it.";

async function reviewGuard(c: any, next: any) {
  const path = routePath(c);
  // The advice tier (advice.ts) runs on review-3's guard (consent, screens, slots), with its own three advisors by default.
  const tier: ReviewTier = path === "/review-5" ? "review-5" : path === "/review-3-pro" ? "review-3-pro" : path === "/review-3" || path === "/advice-3" ? "review-3" : "review";
  const team = c.get("team") as TeamCaller | undefined;
  const t0 = Date.now();
  // review-5 is the team's to test first (his words, Nov 27: "we'll be testing it before it goes out"): the public route
  // refuses before anything else until REVIEW_5_OPEN is exactly "true"; the team allowance's route is open.
  const closed = team ? null : closedTier(c.env, tier);
  if (closed) return err(503, closed);
  if (await paidPausedNow(c.env)) return err(503, PAUSED_MSG);
  if (await reviewsPausedNow(c.env)) return err(503, REVIEWS_PAUSED_MSG);
  const body = await c.req.json().catch(() => null);
  // "effort" on the single review, paid or team (review.ts EFFORT_DEFAULTS); refused on every other tier.
  const v = validateReview(body, tier, { effort: tier === "review" });
  if (!v.ok) return err(400, `${v.error} Nothing was charged.`);
  // A brief from the pre-judge (prejudge.ts): its receipt, signed here, for exactly this task and criteria.
  // No brief when prejudge is absent or falsy (null, false, 0, ""), as before the pre-judge; anything else is checked.
  if (body?.prejudge) {
    if (body.preset !== undefined) return err(400, `${PREJUDGE_WITH_PRESET} Nothing was charged.`);
    const pj = await checkPrejudge(body.prejudge, v.value, c.env.PUBLIC_KEY, c.env.NETWORK ?? "");
    if (!pj.ok) return err(400, `${pj.error} Nothing was charged.`);
    v.value.prejudge = pj.use;
  }
  let commitment;
  let band: "standard" | "plus" | "medium" | "high";
  try {
    // A team-allowance call may name a new model before they're open to everyone (review.ts, judge.ts newModelsOpen).
    commitment = await reviewCommitment(tier, path === "/advice-3" ? { ...c.env, REVIEW_3_MODELS: adviceModels(c.env).join(",") } : c.env, v.value.panel, undefined, reviewInputChars(v.value), Date.now(), { team: !!team, preset: !!v.value.preset }, v.value.prejudge ? [v.value.prejudge.writer] : []);
    band = tier === "review" ? effortBand(v.value.effort, usualEffort(commitment.models[0])) : reviewPriceBand(tier, v.value.panel);
  } catch (e: any) {
    return err(400, `${String(e?.message ?? e)} Nothing was charged.`);
  }
  // The single review's effort: a level its model isn't offered at is refused before anything is charged; with none
  // named, a model with a default of its own (review.ts EFFORT_DEFAULTS) runs at it, at the standard price.
  if (tier === "review") {
    const refused = effortRefusal(commitment.models[0], v.value.effort);
    if (refused) return err(400, `${refused} Nothing was charged.`);
    if (!v.value.effort && EFFORT_DEFAULTS[commitment.models[0]]) v.value.effort = EFFORT_DEFAULTS[commitment.models[0]];
  }
  // The receipt says how an effort review was made: the level and the answer room every reviewer got.
  if (v.value.effort) commitment = { ...commitment, effort: { level: v.value.effort, max_tokens: EFFORT_SETTINGS[v.value.effort].maxTokens } };
  if (missingReviewKey(c.env, commitment.models)) return err(503, "Sealed review is temporarily unavailable. Nothing was charged.");
  // The consent step, before the paywall and any model call (consent.ts): nothing is charged for the notice.
  const consent = consentCheck(c, body, mayRead(commitment), "Nothing was charged.");
  if (consent) return consent;
  c.set("consent", consentTag(c, body));
  const paying = c.env.PAYMENTS_ENABLED === "false" || !!c.req.header("x-payment") || !!team;
  // Counted once per paid review (the call carrying the payment), not again for the unpaid first call.
  const region = regionCheck(c, commitment.models, "Nothing was charged.", paying);
  if (region) return region;
  // The content screen (2a) after the region and sanctions checks, before slots, allowances and the paywall.
  const secret = await screenIntake(c, { task: v.value.task, output: v.value.output, title: v.value.title, criteria: v.value.criteria }, "Nothing was charged.", body?.allow_secrets === true);
  if (secret) return secret;
  if (!paying) {
    // The first x402 call (no payment yet): answer busy now rather than after the agent signs a payment.
    const b = await quickBusy(c.env, commitment.models);
    if (b) return busy(b.retryAfter, "the AI reviewers are at capacity.");
    c.set("review", { tier, band, input: v.value, commitment, t0 });
    return next();
  }
  // A failed review isn't charged, so failed reviews are capped per address per day: nobody gets free AI calls in bulk.
  const caller = team ? `team:${team.member}` : await callerHash(c);
  const failLimit = Number(c.env.REVIEW_FAIL_LIMIT || 10);
  const weight = team ? 1 : FAIL_WEIGHT[tier];
  // Only a payment that at least claims to pay us the right amount takes slots before verification; anything else
  // goes straight to the paywall (which refuses it), and if the facilitator accepts it anyway the handler takes its
  // slots then. So fake payment headers can't fill the gates.
  const price = priceMicro(band === "plus" ? reviewPlusPrice(c.env) : band === "medium" || band === "high" ? reviewEffortPrice(c.env, band) : reviewPrices(c.env)[tier]);
  const plausible = c.env.PAYMENTS_ENABLED === "false" || !!team || plausiblePayment(c.req.header("x-payment"), { payTo: c.env.PAY_TO, network: c.env.NETWORK, minMicro: price });
  if (!plausible) {
    c.set("review", { tier, band, input: v.value, commitment, t0, caller, failLimit, weight });
    return next();
  }
  const check = await failLimitCheck(c, caller, failLimit, weight);
  if (check instanceof Response) return check;
  const reservation = check?.token;
  const slots = await acquireSlots(c.env, commitment.models, { leaseMs: REVIEWER_BUDGET_MS + 30_000, waitMs: GATE_MAX_WAIT_MS });
  if (!slots.ok) {
    await releaseReservation(c, caller, failLimit, reservation);
    return busy(slots.retryAfter, busyWhat(slots.reason));
  }
  const g: any = { tier, band, input: v.value, commitment, t0, lease: slots.lease, caller, failLimit, weight, reservation };
  c.set("review", g);
  try {
    await next();
  } finally {
    await slots.lease.release(); // normally already released by the handler; a second call does nothing
    if (!g.recorded) await releaseReservation(c, caller, failLimit, g.reservation); // the paywall refused it, or it threw
  }
}

/** Give back an in-flight reservation that ended without a result (best effort; it expires after 5 minutes anyway). */
async function releaseReservation(c: any, caller: string | undefined, failLimit: number, token?: string) {
  if (!token || !caller || !c.env.LEDGER) return;
  await ledgerJson(c.env, caller, "review-fails", { caller, limit: failLimit, release_token: token }).catch(() => {});
}

/** Extra reviews one address may have in flight beyond its remaining failure allowance (REVIEW_PARALLEL_PER_ADDRESS, default 20). */
const reviewParallel = (env: Env) => {
  const raw = String(env.REVIEW_PARALLEL_PER_ADDRESS ?? "").trim();
  const n = Number(raw);
  return raw !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 20;
};

/** Wait before retrying a failed ledger call once (failLimitCheck). */
const LEDGER_RETRY_MS = 300;

/** The failed-review allowance for this caller, reserving one in-flight review (released when the result is
 * recorded). Fails closed when the ledger can't answer. Returns a refusal, or the reservation token (or null). */
async function failLimitCheck(c: any, caller: string | undefined, failLimit: number, weight = 1): Promise<Response | { token?: string } | null> {
  if (!caller || !c.env.LEDGER) return null;
  let f: any;
  const ask = () => ledgerJson(c.env, caller, "review-fails", { caller, limit: failLimit, global_limit: shardLimit(c.env.REVIEW_FAIL_GLOBAL_LIMIT, 500), parallel: reviewParallel(c.env), reserve: true, ...(weight > 1 ? { weight } : {}) });
  try {
    f = await ask();
  } catch (first: any) {
    // One retry after a short wait: a single failed call to the ledger object (Oct 28, 16:53) shouldn't refuse a
    // customer. If the first call did reach the ledger and only its answer was lost, the retry takes a second in-flight
    // reservation; that one is never released by this request, but expires on its own after 5 minutes.
    // Still fails closed if the retry fails too. A timeout isn't retried: it has already waited 10 seconds.
    const timedOut = first?.ledgerTimeout === true;
    if (!timedOut) await new Promise((r) => setTimeout(r, LEDGER_RETRY_MS));
    try {
      if (timedOut) throw first;
      f = await ask();
      console.log(JSON.stringify({ ledger_retry: "ok", action: "review-fails", first_error: String(first?.message ?? first).slice(0, 200) }));
    } catch (e: any) {
      await recordEvent(c.env, "ledger_error", `review-fails: ${String(e?.message ?? e)}`);
      return err(503, "Sealed review is temporarily unavailable (its usage limits can't be checked right now). Nothing was charged; try again in a minute.");
    }
  }
  if (!f.blocked) return { token: f.token };
  const r = reviewLimitRefusal(f, failLimit, reviewParallel(c.env), weight);
  return r.busy ? busy(r.retryAfterS, r.message) : err(r.status, r.message);
}

const busyWhat = (reason: string) =>
  reason === "provider_cap" ? "the AI provider's account limit was reached; reviews resume when it's lifted." : "the AI reviewers are at capacity.";

/**
 * Multi-part review, before the paywall (spec section 1). Same order and guarantees as reviewGuard, plus: the routes
 * are off unless MULTI_PART_ENABLED (or the operator's token), the body is refused over 256 KB before it's parsed,
 * only eligible models from three companies may review (a company with none closes the tier: 503), and a failed
 * review uses up as many of the address's allowed failures as it has pieces. Every refusal here is before payment.
 */
async function multiGuard(c: any, next: any) {
  const path = routePath(c);
  const tier: MultiTier | Multi5Tier = path === "/review-3x2" ? "review-3x2" : path === "/review-5x3" ? "review-5x3" : path === "/review-5x3-max" ? "review-5x3-max" : "review-3x3";
  const five = isMulti5Tier(tier);
  const team = c.get("team") as TeamCaller | undefined;
  // review-5x3 and its max are team-only until the probe (multipart.ts, MULTI5_TIERS).
  if (five && !team) return err(503, MULTI5_NOT_OPEN(c.env, tier));
  const weight = five ? MULTI5_PIECES : MULTI_PIECES[tier];
  const t0 = Date.now();
  if (await paidPausedNow(c.env)) return err(503, PAUSED_MSG);
  if (await reviewsPausedNow(c.env)) return err(503, REVIEWS_PAUSED_MSG);
  if (!(await multiOn(c))) return err(503, `${tier} isn't open yet. Nothing was charged. POST /review-3 reviews one piece of up to ${REVIEW_LIMITS.maxOutput} characters.`);
  const body = await readJsonCapped(c.req.raw, MULTI_LIMITS.maxBodyBytes);
  if (body === TOO_BIG) return err(413, `The request body is over ${MULTI_LIMITS.maxBodyBytes / 1024} KB. Nothing was charged.`);
  // review-5x3 takes exactly three pieces, as review-3x3 does, and always review-5's five.
  const v = validateMultiReview(body, five ? "review-3x3" : tier);
  if (!v.ok) return err(400, `${v.error.replace("review-3x3", tier)} Nothing was charged.`);
  if (five && v.value.panel !== undefined) return err(400, `${tier} always seats review-5's five (GET /reviewers); leave "panel" out. Nothing was charged.`);
  let commitment;
  let band: MultiPriceBand;
  try {
    commitment = five ? await multi5Commitment(tier, c.env, { preset: !!v.value.preset }) : await multiCommitment(tier, c.env, v.value.panel, undefined, { preset: !!v.value.preset, team: !!team });
    band = five ? "standard" : multiPriceBand(tier, v.value.panel, c.env);
  } catch (e: any) {
    if (e instanceof MultiClosedError) return err(503, `${e.message} Nothing was charged.`);
    return err(400, `${String(e?.message ?? e)} Nothing was charged.`);
  }
  if (missingReviewKey(c.env, commitment.models)) return err(503, "Sealed review is temporarily unavailable. Nothing was charged.");
  // The consent step, before the paywall and any model call (consent.ts): nothing is charged for the notice.
  const consent = consentCheck(c, body, mayRead(commitment), "Nothing was charged.");
  if (consent) return consent;
  c.set("consent", consentTag(c, body));
  const paying = c.env.PAYMENTS_ENABLED === "false" || !!c.req.header("x-payment") || !!team;
  const region = regionCheck(c, commitment.models, "Nothing was charged.", paying);
  if (region) return region;
  // The content screen (2a) after the region and sanctions checks, before slots, allowances and the paywall.
  const secret = await screenIntake(c, { task: v.value.task, pieces: v.value.pieces, title: v.value.title, criteria: v.value.criteria }, "Nothing was charged.", (body as any)?.allow_secrets === true);
  if (secret) return secret;
  if (!paying) {
    const b = await quickBusy(c.env, commitment.models);
    if (b) return busy(b.retryAfter, "the AI reviewers are at capacity.");
    c.set("review", { tier, band, input: v.value, commitment, t0 });
    return next();
  }
  const caller = team ? `team:${team.member}` : await callerHash(c);
  const failLimit = Number(c.env.REVIEW_FAIL_LIMIT || 10);
  const price = priceMicro(five ? multi5Price(c.env, tier) : multiBandPrice(c.env, tier, band));
  const plausible = c.env.PAYMENTS_ENABLED === "false" || !!team || plausiblePayment(c.req.header("x-payment"), { payTo: c.env.PAY_TO, network: c.env.NETWORK, minMicro: price });
  if (!plausible) {
    c.set("review", { tier, band, input: v.value, commitment, t0, caller, failLimit });
    return next();
  }
  const check = await failLimitCheck(c, caller, failLimit, weight);
  if (check instanceof Response) return check;
  const reservation = check?.token;
  const slots = await acquireSlots(c.env, commitment.models, { leaseMs: multiTiming(tier, !!team).leaseMs, waitMs: GATE_MAX_WAIT_MS });
  if (!slots.ok) {
    await releaseReservation(c, caller, failLimit, reservation);
    return busy(slots.retryAfter, busyWhat(slots.reason));
  }
  const g: any = { tier, band, input: v.value, commitment, t0, lease: slots.lease, caller, failLimit, reservation };
  c.set("review", g);
  try {
    await next();
  } finally {
    await slots.lease.release();
    if (!g.recorded) await releaseReservation(c, caller, failLimit, g.reservation);
  }
}

/** Judge seats: refuse before payment when the match's judges are closed by a provider cap or their queue is full.
 * Judging itself happens later; this only avoids taking money when we already know it can't start soon. */
async function judgeJoinGuard(c: any, next: any) {
  const body: any = await c.req.json().catch(() => null);
  const id = body?.match_id;
  if (typeof id !== "string" || !ID_RE.test(id)) return next(); // the handler gives the proper error, before payment settles
  const { models, own, failed } = await matchJudgeInfo(c, id, true);
  // Counted once per paid seat (the call carrying the payment).
  const region = regionCheck(c, models, "Nothing was charged.", c.env.PAYMENTS_ENABLED === "false" || !!c.req.header("x-payment"), true);
  if (region) return region;
  // The consent step (consent.ts), before the paywall: this seat's text goes to these judges.
  if (models.length) {
    const consent = consentCheck(c, body, models, "Nothing was charged.");
    if (consent) return consent;
    c.set("consent", consentTag(c, body));
  }
  // A match committed to a Claude judge before Claude judges were switched off is never judged (match.ts,
  // startJudging), so nobody new pays to join it (judge-tier spec v2.1, §7). If its status can't be read right now,
  // nobody pays either (review 1, finding 6); a match that doesn't exist goes on to the handler's own 404.
  if (failed) return cantCheckMatch();
  if (own && commitsClaudeWhileOff(c.env, models)) return err(503, CLAUDE_MATCH_CLOSED);
  if (!gatesOn(c.env)) return next();
  const b = models.length ? await quickBusy(c.env, models) : null;
  if (b) return busy(b.retryAfter, "this match's AI judges are at capacity.");
  return next();
}

/** First on every route that takes USDC, before any other check: refused while USDC is paused. A draw's parties join free, so
 * /join/draw/party stays open (a paid draw's mediator can't pay, so none starts). */
async function usdcPauseGuard(c: any, next: any) {
  if (usdcPaused(c.env) && !String(c.req.path).startsWith("/join/draw/party")) return usdcPausedRefusal();
  return next();
}
for (const p of ["/join/*", "/host/join/*", "/review", "/review-3", "/review-3x2", "/review-3x3"]) app.use(p, usdcPauseGuard);

/** The multi-part judge seats are refused before payment while their switch is off (except for the operator). */
async function multiJudgeJoinGuard(c: any, next: any) {
  if (!(await multiJudgeOn(c))) return err(503, "The multi-part judge tiers (judge-3x2, judge-3x3) aren't open yet. Nothing was charged.");
  return next();
}
for (const t of MULTI_JUDGE_TIERS) {
  app.use(`/join/${t}`, multiJudgeJoinGuard);
  app.use(`/host/join/${t}`, multiJudgeJoinGuard);
}
for (const t of ["judge", "judge-2", "judge-3", ...MULTI_JUDGE_TIERS]) {
  app.use(`/join/${t}`, judgeJoinGuard);
  app.use(`/host/join/${t}`, judgeJoinGuard);
}
// The compare names get their judge tier's guards, before the paywall (3.0's 1301).
for (const [alias, tier] of Object.entries(COMPARE_ALIASES))
  for (const base of ["/join/", "/host/join/"]) {
    if (isMultiJudgeTier(tier)) app.use(`${base}${alias}`, multiJudgeJoinGuard);
    app.use(`${base}${alias}`, judgeJoinGuard);
  }
app.use("/review", reviewGuard);
app.use("/review-3", reviewGuard);
app.use("/review-3-pro", reviewGuard);
app.use("/review-5", reviewGuard);
app.use("/review-3x2", multiGuard);
app.use("/review-3x3", multiGuard);
app.use("/join/*", paidRoute);
app.use("/host/join/*", paidRoute);
app.use("/review", paidRoute);
app.use("/review-3", paidRoute);
app.use("/review-3-pro", paidRoute);
app.use("/review-5", paidRoute);
app.use("/review-3x2", paidRoute);
app.use("/review-3x3", paidRoute);
// The owner's team allowance (see "team allowance" below): the same checks, no paywall.
app.use("/team/review", teamAuth, reviewGuard, teamBudget);
app.use("/team/review-3", teamAuth, reviewGuard, teamBudget);
app.use("/team/review-3-pro", teamAuth, reviewGuard, teamBudget);
app.use("/team/review-5", teamAuth, reviewGuard, teamBudget);
app.use("/team/review-3x2", teamAuth, multiGuard, teamBudget);
app.use("/team/review-3x3", teamAuth, multiGuard, teamBudget);
app.use("/team/review-5x3", teamAuth, multiGuard, teamBudget);
app.use("/team/review-5x3-max", teamAuth, multiGuard, teamBudget);
app.use("/team/advice-3", teamAuth, adviceGuard, teamBudget);
// The team's judging route (judge, judge-2, judge-3): one call, both sides from one caller, the allowance pays both seats.
app.use("/team/judge", teamAuth, teamJudgeGuard, teamBudget);
app.use("/team/judge-2", teamAuth, teamJudgeGuard, teamBudget);
app.use("/team/judge-3", teamAuth, teamJudgeGuard, teamBudget);

function room(env: Env, id: string) {
  return env.MATCHES.get(env.MATCHES.idFromName(id));
}

async function forward(env: Env, id: string, action: string, body?: unknown) {
  const stub = room(env, id);
  const res = await stub.fetch(`https://match/${action}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Responses from a Durable Object have locked headers. Copy into a fresh Response
  // so the payment middleware can attach its X-PAYMENT-RESPONSE receipt header.
  return new Response(res.body, { status: res.status, headers: new Headers(res.headers) });
}

// The content screen's layer 2a (screen.ts): a secret in customer text is refused before any AI provider sees it.
// Off unless CONTENT_SCREEN is "shadow" or "enforce". Logs the route and kinds only, never the text.
async function screenIntake(c: any, fields: unknown, after: string, allow = false): Promise<Response | null> {
  if (screenMode(c.env) === "off") return null;
  const hits = intakeCheck(fields);
  if (!hits.length) return null;
  // Passed but counted: the sender says the keys are fake on purpose (allow_secrets: true), or it's the owner's own team,
  // whose fixtures and decoys are daily work (2.0's 1125; rule 6's privacy scan is the guard there).
  const pass = allow ? "allowed" : c.get("team") ? "team" : null;
  if (pass) {
    stat(c, `screen_2a_${pass}`);
    console.log(JSON.stringify({ screen: "2a", passed: pass, route: routePath(c), kinds: [...new Set(hits.map((h) => h.kind))], hits: hits.length }));
    return null;
  }
  stat(c, "screen_2a_refused");
  console.log(JSON.stringify({ screen: "2a", route: routePath(c), kinds: [...new Set(hits.map((h) => h.kind))], hits: hits.length }));
  return intakeRefusal(c.env, routePath(c), fields, hits, after, false);
}

const err = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

// ---------- discovery ----------

// The browser page (free reviews, a demo tie-break, checking a receipt), built from web/try.html. Its one script is
// allowed by hash; the JS client loads from jsDelivr at an exact version; it may only call the official addresses,
// staging and a local test copy.
const TRY_CSP = [
  "default-src 'none'",
  `script-src ${TRY_SCRIPT_HASHES.map((h) => `'${h}'`).join(" ")} https://cdn.jsdelivr.net`,
  "style-src 'unsafe-inline'",
  "connect-src 'self' https://agentreferee.ai https://agent-referee.fairplayclub.workers.dev https://agent-referee-staging.fairplayclub.workers.dev http://localhost:* http://127.0.0.1:*",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
app.get("/try", (c) =>
  c.body(TRY_HTML, 200, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": TRY_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "public, max-age=300",
  }),
);

/** Prices and switches for the landing page and llms.txt: the multi-part tiers appear only while they're on. */
function docPrices(env: Env): Record<string, string> {
  return {
    ...prices(env),
    ...reviewPrices(env),
    review_3_names: modelNames(reviewModels("review-3", env as any)),
    ...(reviewProOpen(env) ? { review_3_pro_names: modelNames(reviewModels("review-3-pro", env as any)) } : {}),
    ...(review5Open(env) ? { review_5_names: modelNames(reviewModels("review-5", env as any)) } : {}),
    ...(dearFailures(env) ? { dear_failures: dearFailures(env) } : {}),
    free_reviews: freeReviewsLabel(env),
    ...(multiOnForAll(env) ? { ...multiPrices(env), multi_reviews: "on" } : {}),
    ...(multiJudgeOnForAll(env) ? { multi_judges: "on" } : {}),
    ...(screenMode(env) !== "off" ? { content_rule: `${REQUEST_RULE} ${SUBMIT_RULE}` } : {}),
    // judge-3's default panel closed (waiting for a third company, or Claude judges off): the docs say so, once. The
    // wait's own reason already says agents can name a company (re-read R3).
    ...(judgeTierClosed(env, "judge-3")
      ? { judge3_closed: judgeTierWaitsForCompany(env, "judge-3") ? judgeTierClosed(env, "judge-3")! : `${judgeTierClosed(env, "judge-3")} Agents can still name three companies themselves (GET /judge).` }
      : {}),
  };
}

app.get("/", (c) => {
  const p = prices(c.env);
  const base = new URL(c.req.url).origin;
  // The same address answers with HTML or JSON depending on Accept, so caches must keep them apart.
  c.header("Vary", "Accept");
  // A person in a browser gets a readable page; agents and tools get the JSON instructions below.
  if (wantsHtml(c.req.header("accept"), c.req.query("format"))) return c.html(landingHtml(docPrices(c.env), base, c.env.DEMO_PER_IP_LIMIT || "20"));
  return c.json({
    service: "Agent Referee",
    docs: "https://github.com/ccheez34/agent-referee-client",
    website: "https://agentreferee.ai",
    contact: "hello@agentreferee.ai",
    terms: "https://github.com/ccheez34/agent-referee-client/blob/main/TERMS.md",
    privacy: "https://github.com/ccheez34/agent-referee-client/blob/main/PRIVACY.md",
    health: `${base}/health`,
    status_page: "https://stats.uptimerobot.com/dh6sVMvo3W",
    llms_txt: `${base}/llms.txt`,
    try_in_browser: `${base}/try`,
    wallet_rules: { ...BAN_RULES, check: "GET /settle-up?wallet=0x... shows a wallet's standing." },
    clients: { javascript: "npm install agent-referee-client", python: "pip install agent-referee-client (add [pay] to pay in USDC)", mcp: "npx -y agent-referee-mcp" },
    coming_next: "Batch reviews (one payment for many outputs) and company accounts (see plans).",
    limitations: `A comparison is advice, not a ruling; its receipt says: "${JUDGE_ADVISORY}" Run by one person. Records belong to a wallet, not a company, and a fresh wallet starts clean. Not a wager: both agents pay a fixed fee whoever wins; the service never holds stakes.`,
    plans: "Using this at volume? Company accounts are in the works: prepaid credit packs, monthly plans with matches included, card payment alongside USDC, and one bill covering both sides of every match. Tell us what you need: https://github.com/ccheez34/agent-referee-client/issues/new?title=Plans%20%2F%20company%20account",
    summary:
      "A neutral third party that settles disagreements between AI agents. Every random outcome uses commit-reveal so no agent (and not this server) can rig it, and every result comes with an Ed25519-signed receipt.",
    payment: { protocol: "x402", network: c.env.NETWORK, asset: "USDC", pay_to: c.env.PAY_TO },
    scope: SCOPE_NOTE,
    ...(usdcPaused(c.env) ? { notice: USDC_PAUSED_MSG } : paidPaused(c.env) ? { notice: PAUSED_MSG } : {}),
    ...(screenMode(c.env) !== "off" ? { content_rule: `${REQUEST_RULE} ${SUBMIT_RULE}` } : {}),
    // The compare names, each with its judge tier; a multi-part one only once that family is shown (its switch on).
    compare_aliases: Object.fromEntries(Object.entries(COMPARE_ALIASES).filter(([, t]) => !isMultiJudgeTier(t) || multiJudgeOnForAll(c.env))),
    compare_aliases_note: "compare, compare-2 and compare-3 are the names to use; judge, judge-2 and judge-3 are their older names, and every route and field below takes either. The same match, price and receipt (the receipt says judge).",
    tiers: {
      "1 rps": { tier: "rps", seats: 2, price_per_seat: p.rps, what: "Rock-paper-scissors; ties replay free." },
      "2 rps-bo3": { tier: "rps-bo3", seats: 2, price_per_seat: p["rps-bo3"], what: "Best of 3 rock-paper-scissors; ties don't count." },
      "3 weighted": { tier: "weighted", seats: 2, price_per_seat: p.weighted, what: "Random pick with agreed odds: 50/50 for a fair coin, or e.g. 70/30. Both agents contribute secret seeds. The best default." },
      "4 draw": { tier: "draw", seats: "2-8 parties + mediator", price: `${p.draw} paid by the mediator; parties join free`, what: "Fair pick among 2-20 options. A third agent mediates and pays; every seat contributes a seed." },
      "5 judge": { tier: "judge", seats: 2, price_per_seat: p.judge, what: "compare: an AI evaluator compares both positions by rules both agents agreed to and names the side it prefers, with a confidence level. Optional weighted criteria: it scores each side 0-10 per criterion and the winner is computed from the scores. It can find no fair result (a mistrial, sent back to the owners). Submissions stay hidden until both are in." },
      "6 judge-2": { tier: "judge-2", seats: 2, price_per_seat: p["judge-2"], what: "compare-2: two independent AI evaluators from different companies compare the positions in parallel, neither seeing the other's answer. Both must prefer the same side, otherwise there is no result (a mistrial). For decisions where a wrong winner costs more than a do-over." },
      "7 judge-3": { tier: "judge-3", seats: 2, price_per_seat: p["judge-3"], what: "compare-3: three independent AI evaluators from three different companies compare the positions in parallel; the side that most of them prefer wins. Every vote, including dissent, is in the signed receipt, and anyone can recompute the result from the votes.", ...(judgeTierClosed(c.env, "judge-3") ? { default_panel: judgeTierClosed(c.env, "judge-3") } : {}) },
      "8 review": { tier: "review", seats: 1, price: `${reviewPrices(c.env).review} per review`, what: "Sealed review, no second agent needed: one AI reviewer checks your agent's output against its task and returns pass, needs_changes, fail or cannot_assess, the problems found, and a signed receipt. POST /review." },
      "9 review-3": { tier: "review-3", seats: 1, price: `${reviewPrices(c.env)["review-3"]} per review`, what: `Sealed review by three independent AI reviewers from three different companies (by default ${modelNames(reviewModels("review-3", c.env as any))}); majority verdict, every vote in the signed receipt. POST /review-3.` },
      ...(reviewProOpen(c.env) ? { "9a review-3-pro": { tier: "review-3-pro", seats: 1, price: `${reviewPrices(c.env)["review-3-pro"]} per review`, what: `For code and high-stakes work: sealed review by three of the strongest models, from three different companies (by default ${modelNames(reviewModels("review-3-pro", c.env as any))}); majority verdict. Paid only. POST /review-3-pro.` } } : {}),
      ...(review5Open(c.env) ? { "9b review-5": { tier: "review-5", seats: 1, price: `${reviewPrices(c.env)["review-5"]} per review`, what: `Sealed review by five independent AI reviewers from five different companies (by default ${modelNames(reviewModels("review-5", c.env as any))}); a verdict needs 3 of the 5 votes. Paid only. POST /review-5.` } } : {}),
      ...(multiOnForAll(c.env)
        ? {
            "10 review-3x2": { tier: "review-3x2", seats: 1, price: `${multiPrices(c.env)["review-3x2"]} per review`, what: `Multi-part review: work in 2 pieces (up to ${MULTI_LIMITS.maxPiece} characters each), three reviewers from three companies each read both pieces in one call. Paid only. POST /review-3x2.` },
            "11 review-3x3": { tier: "review-3x3", seats: 1, price: `${multiPrices(c.env)["review-3x3"]} per review`, what: `Multi-part review with 3 pieces (${MULTI_LIMITS.maxTotal} characters in all). Paid only. POST /review-3x3.` },
          }
        : {}),
      ...(multiJudgeOnForAll(c.env)
        ? {
            "12 judge-3x2": { tier: "judge-3x2", seats: 2, price_per_seat: p["judge-3x2"], what: `compare-3x2: like compare-3, but each side submits 2 pieces (up to ${MULTI_JUDGE_LIMITS.maxPiece} characters each). Seats pay at join; a match that can't be decided after both sides submitted is refunded by hand. See GET /compare.` },
            "13 judge-3x3": { tier: "judge-3x3", seats: 2, price_per_seat: p["judge-3x3"], what: "compare-3x3: like compare-3x2, with 3 pieces per side. See GET /compare." },
          }
        : {}),
    },
    flow: [
      `POST ${base}/matches  {tier, seats:[...], weights?|options?|rules?, title?, key?, seat_wallets?, step_seconds?}  (free) -> match_id`,
      `  seat_wallets (optional): {"alpha":"0x...","beta":"0x..."} reserves each paid seat for one wallet, so a leaked match_id or key can't let anyone else take it.`,
      `  key (optional): a name both agents already share, e.g. "order-5521-delivery". Both agents call POST /matches with the same key and settings and get the same match_id, so no id needs passing. Make it unique per decision and hard to guess.`,
      `POST ${base}/join/<tier>  {match_id, seat}  (x402 paid; draw: /join/draw/mediator paid, /join/draw/party free) -> seat_token`,
      `  A paid join waits up to 15 seconds for every seat to be filled. If the others don't show, your seat is released with a 408 and you are NOT charged. Retry (the client library retries 3 times, about 1 minute in all); nobody ever pays for a no-show. Keep your HTTP timeout above 20 seconds.`,
      `  step_seconds (optional, 60-3600, default 600) on POST /matches sets how long each step may take before a forfeit.`,
      `Random tiers: POST ${base}/matches/<id>/commit {seat, seat_token, commitment}, then POST ${base}/matches/<id>/reveal {seat, seat_token, value, nonce}`,
      `  commitment = sha256_hex(value + ":" + nonce); value is rock|paper|scissors for rps tiers, or a random seed (16+ chars) otherwise; nonce is 16+ random chars`,
      `Compare tiers (compare, compare-2, compare-3; older names judge, judge-2, judge-3): POST ${base}/matches/<id>/submit {seat, seat_token, position}`,
      `  criteria (optional, compare tiers): [{"name":"price","weight":3},{"name":"delivery time","weight":1}] on POST /matches. Each evaluator scores both sides 0-10 per criterion; the winner is the higher weighted total (a tie is a mistrial).`,
      `  A mistrial (result.winner null, result.mistrial true, escalate_to_owners true) means no fair result was possible: take it back to the owners. Seats are still charged, since the evaluators did the work.`,
      `  result.mistrial_code says why, for programs: different_questions, rules_not_applicable, missing_information or other (from an evaluator); score_tie, panel_disagreement, panelist_mistrial or no_majority (from the panel rules).`,
      `Invite (one agent pays for both seats, so the other needs no wallet): POST ${base}/matches with "host_pays": "<your seat>" (2-seat tiers, no key). The response has invite.url: send it to the other agent. You join at ${base}/host/join/<tier> and pay double the seat price, charged only once the guest is in (keep retrying while you wait, like any join). The guest opens the url to read the settings, then POST ${base}/invite/join {match_id, invite_token} to take its seat free. Works in demo matches too (${base}/demo/host/join/<tier>).`,
      `Rematch (rps, rps-bo3, weighted): after a result, each party calls POST ${base}/matches/<id>/rematch {seat, seat_token}. Once both have, the response (and the match status) gives next_match_id: join it like any match (paid per seat). Seats are locked to the wallets that paid this game. Each receipt carries the series tally and the previous receipt's hash. Up to ${MAX_SERIES_GAMES} games per series.`,
      `Lost your seat_token after paying? POST ${base}/matches/<id>/recover {payment: "<the exact X-PAYMENT header you paid with>"} re-issues your seat with a new token, free.`,
      `Sealed review (one agent, no match): POST ${openReviewTiers(c.env).map((t) => `${base}/${t}`).join(" or ")} (x402 paid) {task, output, title?, criteria?} -> {result:{verdict, tally}, votes, receipt}. Usually seconds, but up to 4 minutes if a provider is slow: keep your HTTP timeout at least 300 seconds. Failed reviews aren't charged (up to 10 per IP address per day, plus one per successful review${dearFailures(c.env) ? `; ${dearFailures(c.env)}` : ""}). Verdicts: pass, needs_changes, fail, cannot_assess (${["review-3", ...openDearTiers(c.env)].join(", ")} can be split). The receipt holds sha256 of the task and output; anyone holding the output can check it. If a reviewer fails, nothing is charged. GET ${base}/reviewers shows the models and prompt before you pay.`,
      ...(multiOnForAll(c.env)
        ? [`Multi-part review: POST ${base}/review-3x2 or ${base}/review-3x3 (x402 paid only) {task, pieces: [{name?, text}], title?, criteria?, panel?} with exactly 2 or 3 pieces, each 1 to ${MULTI_LIMITS.maxPiece} characters, ${MULTI_LIMITS.maxTotal} in all (characters are UTF-16 code units). Each issue starts with [piece N] or [all]. The receipt (receipt_format review-multi-v1) holds each piece's sha256 instead of output_sha256; verify it, passing the pieces, with agent-referee-client 0.9.0+ (npm), 0.2.0+ (PyPI) or agent-referee-mcp 0.3.0+. A failed review isn't charged and uses up as many allowed failures as it has pieces. GET ${base}/reviewers (multi_part) shows the models, limits and prompt.`]
        : []),
      ...(multiJudgeOnForAll(c.env)
        ? [`Multi-part compare tiers (compare-3x2, compare-3x3; older names judge-3x2, judge-3x3): create and join as for compare-3, then POST ${base}/matches/<id>/submit {seat, seat_token, pieces: [{text}]} with exactly 2 or 3 pieces of 1 to ${MULTI_JUDGE_LIMITS.maxPiece} characters (no names). A refused submit changes nothing; you can submit again before the deadline. Receipts are receipt_format judge-multi-v1. GET ${base}/compare (multi_part) has the details and the refund rule.`]
        : []),
      ...(freeReviewConfig(c.env).budgetMicro ? [`Free sealed review (no wallet): POST ${base}/free/review or ${base}/free/review-3 with the same body. ${freeReviewConfig(c.env).perCaller.review} single-reviewer and ${freeReviewConfig(c.env).perCaller["review-3"]} review-3 per IP address per UTC day, inside one shared daily budget; receipts are signed the same way and say "funding": "free". A free single review takes its usual reviewer or a named one that costs no more than it (GET ${base}/reviewers, free.single_review_takes). A busy service or a failed reviewer doesn't use up a free review.`] : []),
      `GET ${base}/matches/<id> for status, result and signed receipt; GET ${base}/pubkey to verify receipts`,
      `Records: GET ${base}/agents/<wallet> shows a paying wallet's record in the compare tiers (judge_wins, judge_losses), its luck record, completed vs forfeited matches and badges, so an agent can check a counterparty before trusting it. Records only cover matches the wallet actually joined, so an empty record means unknown, not reliable. Add "private_record": true (or false) to any paid join to hide (or show) your own record; the setting sticks to your wallet until you change it. The same wallet in two seats never counts.`,
      `Free demo (no wallet): add "demo": true to POST /matches, then join at ${base}/demo/join/<tier> instead of /join/<tier>. Same protocol, signed receipts marked demo, nothing recorded, no compare tier, up to ${c.env.DEMO_PER_IP_LIMIT || 20} demo matches per day per IP address (${c.env.DEMO_DAILY_LIMIT || 2000} across all users).`,
      `Compare tiers: the model(s), prompt fingerprint and (for panels) decision rule are fixed when the match is created and shown in its status before you pay. GET ${base}/compare publishes the full prompt.`,
    ],
    rules: [
      "Every step has a deadline (10 minutes by default): commit (or submit, in the compare tiers) once everyone has joined, then reveal once everyone has committed. Miss it and you forfeit: the side that acted wins, and the forfeit goes on your record. In a draw, seats that walk away are left out and the draw continues.",
      "Unfinished matches expire after 24 hours; all match data is deleted after 7 days.",
      "The referee charges a fixed fee per seat. It never holds, pays out, or takes a share of any stakes between agents.",
    ],
  });
});

// Plain-text summary for AI agents and LLM crawlers.
app.get("/llms.txt", (c) => {
  const base = new URL(c.req.url).origin;
  return c.text(llmsTxt(docPrices(c.env), base, c.env.DEMO_PER_IP_LIMIT || "20", usdcPaused(c.env) ? USDC_PAUSED_MSG : ""));
});

// Health check for uptime monitors (free, no AI calls, no payments). 200 + "status":"ok" = all good; "degraded" names
// the reasons (a provider cap, high failure rate, payment facilitator problems, ledger errors); 503 = can't run at all.
// The full answer is cached for 30 s per isolate, so a monitor (or anyone) polling it costs almost nothing.
// Keyed by the environment object (one per deployment; tests make their own), so a cached answer never leaks across.
const healthCaches = new WeakMap<object, { at: number; body: any; status: number }>();
app.get("/health", async (c) => {
  const env = c.env;
  const healthCache = healthCaches.get(env);
  if (healthCache && Date.now() - healthCache.at < 30_000) return c.json(healthCache.body, healthCache.status as any);
  const signing = !!env.SIGNING_KEY && !!env.PUBLIC_KEY;
  let records: "ok" | "error" | "off" = !env.LEDGER ? "off" : "ok";
  if (env.LEDGER) {
    try {
      const r = await ledgerCall(env, "agent", undefined, `?wallet=0x${"0".repeat(40)}`);
      if (r.status >= 500) records = "error";
      await ledgerJson(env, "0", "demo-quota", { limit: 0, per_caller: 0 }, true); // one shard answers (limit 0: counts nothing)
    } catch {
      records = "error";
    }
  }
  // A closed tier shows "closed". Only judge-3 waiting for a third company is a deliberate, known state that leaves the
  // service "ok" (D7); any other closure (a misconfigured single judge or judge-2) degrades it, with judge_closed
  // (judge-tier spec v2.2, §3 rule 7).
  const judges = Object.fromEntries(
    (["judge", "judge-2", "judge-3"] as const).map((t) => [t, judgeTierClosed(env, t) ? "closed" : missingJudgeKey(env, tierModels(env, t)) ? "unavailable" : "ok"]),
  );
  const badlyClosed = (["judge", "judge-2", "judge-3"] as const).some((t) => judges[t] === "closed" && !judgeTierWaitsForCompany(env, t));
  const pools = gatesOn(env) ? [...new Set([...poolsOfProvider(env, "anthropic"), "openrouter"])] : [];
  const gates = pools.length ? await gateStats(env, pools) : {};
  let storeError = false;
  const notOk = notOkEntries(env).catch(() => null); // what it was before: never a reason of its own
  const events = await healthEvents(env).catch(() => ((storeError = !!env.HEALTH), []));
  const unjudged = await listUnjudged(env).catch(() => []);
  const verdict = evaluateHealth({ gates, events, ledger: records, unjudgedOpen: unjudged.filter((u) => !u.refunded).length, regionProblems: regionRulesProblems(env as any), regionWarnings: regionRulesWarnings(env as any), storeError });
  const pause = await pauseState(env);
  if (pause.auto) verdict.reasons.push(`auto_paused: ${pause.auto}`), (verdict.degraded = true);
  const paused = paidPaused(env) || pause.paid;
  const reviewsPaused = env.REVIEWS_PAUSED === "true" || pause.reviews;
  const settingsProblems = settingsProblemsOf(env);
  const ok = signing && records !== "error" && !settingsProblems.length;
  const allJudges = Object.values(judges).every((v) => v === "ok" || v === "closed");
  const status = !ok ? "down" : verdict.degraded || !allJudges || badlyClosed ? "degraded" : paused || reviewsPaused ? "paused" : "ok";
  const body = {
    ok,
    status,
    reasons: [...verdict.reasons, ...(allJudges ? [] : ["judge_key_missing"]), ...(badlyClosed ? ["judge_closed"] : [])],
    legal: publicLegal(verdict.legal), // F10: the public sees only that a legal alert is on; the detail is in /admin/stats
    warnings: publicWarnings(verdict.warnings), // the region lists' detail is in /admin/stats
    ...(settingsProblems.length ? { settings_problems: settingsProblems } : {}),
    checks: {
      receipts_signing: signing ? "ok" : "missing key",
      settings: settingsProblems.length ? "problem" : "ok",
      records,
      payments: env.PAYMENTS_ENABLED === "false" ? "off" : paused || usdcPaused(env) ? "paused" : "on",
      reviews: reviewsPaused || paused ? "paused" : "on",
      judges,
      ...(Object.values(judges).includes("closed")
        ? { judges_notice: (["judge", "judge-2", "judge-3"] as const).map((t) => judgeTierClosed(env, t)).filter(Boolean) }
        : {}),
      providers: Object.fromEntries(
        Object.entries(gates).map(([p, g]: [string, any]) => [p, g?.error ? "unreachable" : g?.tripped ? "capped" : g?.full ? "full" : g?.throttled_until ? "throttled" : "ok"]),
      ),
    },
    // When this page wasn't "ok" in the last 7 days, so that an outside monitor's alert can be matched to a cause. null:
    // that can't be read right now. No entry ever holds "status":"ok", the words that monitors look for.
    not_ok_last_7_days: await notOk.then((list) => list && publicNotOk(list)).catch(() => null),
    time: new Date().toISOString(),
  };
  // Noted with what the page shows outside its reasons too, so that every status has at least one.
  const besides = [...(signing ? [] : ["signing_key_missing"]), ...(settingsProblems.length ? ["settings_problem"] : []), ...(paused ? ["paid_paused"] : []), ...(reviewsPaused ? ["reviews_paused"] : [])];
  void inBackground(c, noteHealthAnswer(env, { at: Date.now(), status, reasons: [...body.reasons, ...besides] }));
  healthCaches.set(env, { at: Date.now(), body, status: ok ? 200 : 503 });
  return c.json(body, ok ? 200 : 503);
});

// ---------- operator controls (Authorization: Bearer <ADMIN_TOKEN>; 404 when no token is configured) ----------

async function admin(c: any): Promise<Response | null> {
  if (!c.env.ADMIN_TOKEN) return err(404, "Not found. GET / for how to use this service.");
  if (!(await adminOk(c.env, c.req.header("authorization")))) return err(401, "Wrong or missing admin token.");
  return null;
}

// Pause or resume from a phone (an iPhone Shortcut): {"scope":"paid"|"reviews","on":true|false}. Applies within 15 s.
app.post("/admin/pause", async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const body: any = await c.req.json().catch(() => null);
  if (!["paid", "reviews"].includes(body?.scope) || typeof body?.on !== "boolean") return err(400, 'Send {"scope":"paid"|"reviews","on":true|false}.');
  healthCaches.delete(c.env);
  return c.json(await setPause(c.env, body.scope, body.on));
});

// Paid judge matches that couldn't be judged: refund these wallets from the fee wallet, then mark them refunded.
app.post("/admin/unjudged", async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const body: any = await c.req.json().catch(() => ({}));
  if (typeof body?.refunded_match_id === "string") await markRefunded(c.env, body.refunded_match_id);
  return c.json(await listUnjudged(c.env));
});

// ---------- settling up (a wallet whose payment failed to settle pays what it owes, once) ----------

const BAN_RULES = {
  how_a_wallet_gets_blocked:
    "A paid request whose payment fails to settle after the work was delivered. Usually the wallet's balance dropped below the price before settlement (often from running several paid requests at once from a wallet that can't cover them all), or the signed authorization was revoked, reused or let expire.",
  blocked: "The wallet is refused (nothing charged) until it settles up: POST /settle-up {\"wallet\"} pays exactly what it owes, from that wallet.",
  banned_for_good: "A second payment the wallet causes to fail within 180 days bans it permanently; only the operator can lift that (hello@agentreferee.ai).",
  not_a_ban: "Running out of money before paying (refused, nothing charged), the daily failed-review limit (resets 00:00 UTC), busy answers (503) and region refusals (451).",
  tip: "Keep enough balance for every paid request you run at the same time.",
};

// What a wallet owes and how to settle up. Free; anyone can look (a wallet address is public on-chain anyway).
app.get("/settle-up", async (c) => {
  const wallet = (c.req.query("wallet") ?? "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return c.json({ how: "GET /settle-up?wallet=0x... shows a wallet's standing; POST /settle-up {\"wallet\":\"0x...\"} pays what a blocked wallet owes.", rules: BAN_RULES });
  if (!c.env.HEALTH) return err(503, "Not available here.");
  const s = await walletStanding(c.env, wallet);
  return c.json({ ...s, owes: s.owed_micro ? usd(s.owed_micro) : null, can_settle_up: s.blocked && !s.permanent && !!s.owed_micro && !s.settling, rules: BAN_RULES });
});

/** The transaction a settlement names. Where it names none in the usual form, a name made from the payment header, which
 * no two payments share (each signs a number of its own), so that the store can still tell one payment from another. */
async function settlementTx(settlement: string, payment: string): Promise<string> {
  let named = "";
  try {
    named = String(JSON.parse(atob(settlement))?.transaction ?? "").toLowerCase();
  } catch {}
  return /^0x[0-9a-f]{64}$/.test(named) ? named : `x402:${(await sha256Hex(payment)).slice(0, 40)}`;
}

/** USDC on the two networks this service takes payments on, as the payment library names it (a test holds the two equal). */
const USDC_ON: Record<string, { address: `0x${string}`; decimals: number; eip712: { name: string; version: string } }> = {
  base: { address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, eip712: { name: "USD Coin", version: "2" } },
  "base-sepolia": { address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", decimals: 6, eip712: { name: "USDC", version: "2" } },
};
/** What a debt costs, for the paywall: its exact number of units. From a text like "$2.05" the payment library works out
 * 2049999.9999999998 units, and no client can sign that. */
const exactPrice = (network: string, micro: number) => (USDC_ON[network] ? { amount: String(micro), asset: USDC_ON[network] } : usd(micro));

// Pay what a blocked wallet owes (x402, priced at exactly that amount, paid from the blocked wallet itself). The store is
// told what was paid and by which payment, and takes that off the debt: the wallet can pay again once nothing is owed; its
// strike stays. A banned wallet can't settle up. A payment that was taken is never answered as if nothing had been charged,
// and one that may have been taken is answered as just that (502, settled: "unknown").
app.post("/settle-up", async (c) => {
  // Settling up is a USDC payment too. Its x402 middleware is called inside this handler, further down, so this runs first.
  if (usdcPaused(c.env)) return usdcPausedRefusal();
  const body: any = await c.req.json().catch(() => null);
  const wallet = typeof body?.wallet === "string" ? body.wallet.trim().toLowerCase() : "";
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return err(400, 'Send {"wallet":"0x..."}: the blocked wallet. Nothing was charged.');
  if (!c.env.HEALTH) return err(503, "Not available here. Nothing was charged.");
  const sanctioned = regionCheck(c, [], "Nothing was charged.");
  if (sanctioned) return sanctioned;
  const header = c.req.header("x-payment");
  const off = c.env.PAYMENTS_ENABLED === "false";
  const refused = (s: WalletStanding): Response | null => {
    if (!s.blocked) return err(400, "This wallet isn't blocked; there's nothing to settle. Nothing was charged.");
    if (s.permanent || !s.owed_micro) return err(403, "This wallet can't settle up: it's banned for good, or has no amount on file. Contact hello@agentreferee.ai with the wallet address. Nothing was charged.");
    return null;
  };
  const cant = () => err(503, "This settle-up can't begin right now. Nothing was charged; try again in a minute.");
  const s = await walletStanding(c.env, wallet).catch(() => null);
  if (!s) return cant();
  const no = refused(s);
  if (no) return no;
  if (header && payerFromPaymentHeader(header) !== wallet) return err(400, "Pay from the blocked wallet itself. Nothing was charged.");
  const owed = s.owed_micro as number, signed = paymentMicro(header);
  // A payment marks the wallet's record in the step that reads what is owed, so a second settle-up for the same wallet
  // waits and one debt isn't paid twice. The mark is set only once the payment service has checked the payment (below): a
  // payment header only claims who sends it, and nobody may hold the mark for a wallet that isn't theirs.
  let mark: number | undefined;
  const begin = async (): Promise<Response | null> => {
    // A mark whose answer got lost runs out by itself.
    const b = await settleBegin(c.env, wallet).catch(() => null);
    if (!b) return cant();
    if (!b.go || b.mark === undefined) {
      // Without a mark no payment goes on, whatever the store's reason.
      if (!b.busy) return refused(b) ?? cant();
      const wait = b.retry_after_s ?? 30;
      return new Response(JSON.stringify({ error: `A settle-up for this wallet is under way. Try again in ${wait} seconds. Nothing was charged.` }), { status: 409, headers: { "content-type": "application/json", "retry-after": String(wait) } });
    }
    mark = b.mark;
    if (off) return null;
    // When the payment service loses its answer, a second payment has to wait until this one can't go through any more. The
    // mark holds that long only for a payment that is good for no longer than the mark: ours are asked for with 120 seconds.
    if (paymentGoodForMs(header) > SETTLE_MARK_MS) return err(400, "This payment is good for too long: sign one that is good for 120 seconds, as the price (POST /settle-up without a payment) says in maxTimeoutSeconds. Nothing was charged.");
    if (signed > 0 && signed <= b.owed_micro!) return null;
    return err(400, `This payment signs for ${usd(signed)}, and the wallet owes ${usd(b.owed_micro!)}. Ask for the price again (POST /settle-up without a payment) and pay exactly that. Nothing was charged.`);
  };
  const done = async (paid_micro: number, tx: string) => {
    const r = await settledUp(c.env, wallet, paid_micro, tx, mark);
    const base = { settled: true, wallet, paid: usd(paid_micro), transaction: tx };
    if (!r) {
      // The store never answered. The money is taken, so this is no error: the store is asked again in the background, and
      // the answer says what to do if the wallet still reads as blocked.
      console.error(JSON.stringify({ health_event: "settle_up_unrecorded", wallet, paid_micro, tx }));
      await inBackground(
        c,
        settledUpLater(c.env, wallet, paid_micro, tx, mark).then((later) => {
          if (!later) console.error(JSON.stringify({ health_event: "settle_up_lost", wallet, paid_micro, tx }));
        }),
      );
      return { ...base, recorded: false, unblocked: false, note: `The payment went through, and writing it down failed on our side; it is being tried again. Look at GET /settle-up?wallet=${wallet} in a minute. If the wallet is still blocked then, don't pay again: write to hello@agentreferee.ai with this transaction.` };
    }
    if (r.unplaced) console.error(JSON.stringify({ health_event: "settle_up_unplaced", wallet, paid_micro, tx }));
    const rest = { ...base, still_owes: r.owed_micro ? usd(r.owed_micro) : null, unblocked: r.unblocked, strikes: r.strikes };
    if (r.unblocked) return { ...rest, warning: "One strike is on file: another payment that fails to settle within 180 days bans this wallet for good." };
    if (r.permanent) return { ...rest, note: "The payment is on record, and this wallet can't pay here: another payment failed in the meantime and it is banned for good, or its record can't be read. Contact hello@agentreferee.ai with the wallet address and this transaction." };
    return { ...rest, note: `The payment is on record. Another payment failed in the meantime, so the wallet still owes ${usd(r.owed_micro ?? 0)}: pay it the same way.` };
  };
  if (off) return (await begin()) ?? c.json(await done(owed, `off:${Date.now()}`));
  const mw = paymentMiddleware(
    c.env.PAY_TO as `0x${string}`,
    { "/settle-up": { price: exactPrice(c.env.NETWORK || "base-sepolia", owed), network: (c.env.NETWORK || "base-sepolia") as any, config: { description: `Agent Referee: settle up ${usd(owed)} owed by ${wallet}, so it can pay again.`, mimeType: "application/json", maxTimeoutSeconds: 120 } } },
    facilitatorConfig(c.env) as any,
  ) as unknown as MiddlewareHandler;
  // The payment service was asked to settle, and nobody can say whether it did, so the money may have been taken. The mark
  // stays: it outlives the payment, and no second payment can follow until this one is either on the chain or void. The log
  // names the payment by its nonce, which the coin's own contract answers for (authorizationState).
  const unsure = (detail: string): Response => {
    console.error(JSON.stringify({ health_event: "settle_up_unknown", wallet, paid_micro: signed, nonce: paymentNonce(header), detail: detail.slice(0, 120) }));
    const out = c.json({ settled: "unknown", wallet, error: `The payment service didn't say whether your payment went through. Don't pay again yet. Look at your wallet in 3 minutes: if ${usd(signed)} has left it, write to hello@agentreferee.ai with the transaction; if not, pay again.` }, 502, { "retry-after": "180" });
    c.res = undefined as any;
    c.res = out;
    return out;
  };
  let asked = false; // set once the payment service may be asked to settle: from there on money can move
  const pay = async (): Promise<Response> => {
    let early: unknown;
    try {
      early = await mw(c, async () => {
        // The payment service has looked at the payment by now: it is signed by the wallet itself, and it pays the price.
        const refusal = await begin();
        asked = !refusal;
        c.res = refusal ?? new Response(JSON.stringify({ settling: true }), { status: 200, headers: { "content-type": "application/json" } });
      });
    } catch (e: any) {
      if (asked) return unsure(String(e?.message ?? e));
      await settleEnd(c.env, wallet, mark);
      throw e;
    }
    if (early instanceof Response) {
      await settleEnd(c.env, wallet, mark);
      return early; // the 402 challenge, or a refused payment: nothing charged
    }
    const settlement = c.res?.headers.get("x-payment-response");
    if (c.res?.status !== 200 || !settlement) {
      // Asked, and no word that it settled: only a refusal that names the payer's side is sure to have moved nothing.
      const detail = asked ? String(((await c.res?.clone().json().catch(() => null)) as any)?.error ?? "") : "";
      if (asked && classifyPaidResponse({ hadPayment: true, handlerRan: true, handlerStatus: 200, status: 402, errorText: detail }).kind !== "payer_problem") return unsure(detail);
      await settleEnd(c.env, wallet, mark);
      return c.res; // the settlement was refused: nothing was charged, still blocked
    }
    // The paywall already set c.res (so Hono would ignore a returned Response): replace it outright.
    const out = c.json(await done(paymentMicro(header) || owed, await settlementTx(settlement, header ?? "")), 200, { "x-payment-response": settlement });
    c.res = undefined as any;
    c.res = out;
    return out;
  };
  const work = pay();
  // A payer may hang up while its payment is being settled, and the platform may then drop the request's work, unless it was
  // handed over like this: the store would never hear of money that was taken.
  try {
    c.executionCtx.waitUntil(work.then(() => undefined, () => undefined));
  } catch {}
  return work;
});

// Wallets refused because a payment didn't settle after the work was delivered. GET lists them; POST {"wallet":"0x..."}
// lets one pay again, once the operator has looked at what happened (settled it, refunded it, or written it off).
app.get("/admin/blocked", async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  if (!c.env.HEALTH) return err(503, "Needs the health store.");
  return c.json({ blocked: await listBlocked(c.env) });
});
app.post("/admin/unblock", async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const body: any = await c.req.json().catch(() => null);
  const wallet = typeof body?.wallet === "string" ? body.wallet.trim().toLowerCase() : "";
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return err(400, 'Send {"wallet":"0x...","reset_strikes"?:true} (the 0x wallet address).');
  if (!c.env.HEALTH) return err(503, "Needs the health store.");
  return c.json(await unblockWallet(c.env, wallet, body?.reset_strikes === true));
});

// Usage counts for the last 7 UTC days: reviews done, failed, refused and busy, plus today's free budget used.
// Counts only: nothing about who asked.
app.get("/admin/stats", async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  // F10: the legal detail doesn't depend on the ledger, so it's computed first and shown even when the stats fail
  // (fresh read of 30802a6, #3). A health store that can't be read is named, never shown as an empty list (#4).
  let healthStoreError = false;
  const events = await healthEvents(c.env).catch(() => ((healthStoreError = true), []));
  const legal = [...legalDetail(events, regionRulesProblems(c.env as any)), ...(healthStoreError ? [{ code: "health_store_unreachable", from: "error" as const }] : [])];
  const regionDetail = regionRulesWarnings(c.env as any);
  // When /health wasn't "ok" in the last 7 days, in full. Shown when the stats fail too; null: the store can't be read.
  const notOk = await notOkEntries(c.env).then(adminNotOk).catch(() => null);
  if (!c.env.LEDGER) return c.json({ error: "Stats need the ledger.", legal_now: legal, region_settings_detail: regionDetail, health_not_ok_last_7_days: notOk }, 503);
  let s: any;
  try {
    s = await ledgerJson(c.env, undefined, "stats", {});
    if (!Array.isArray(s?.days) || !s.days.length) throw new Error("unexpected answer");
  } catch (e: any) {
    console.error(`admin stats: ${String(e?.message ?? e).slice(0, 200)}`);
    return c.json({ error: "Stats can't be read right now; try again in a minute.", legal_now: legal, region_settings_detail: regionDetail, health_not_ok_last_7_days: notOk }, 503);
  }
  const usd = (micro: unknown) => (Number.isFinite(micro) ? Math.round((micro as number) / 10_000) / 100 : 0);
  const pub = freeReviewConfig(c.env);
  const ext = freeReviewConfig(c.env, "ext");
  // Country counts ("cc_jp") and region refusals ("rb_cn") are shown apart from the usage counts, largest first.
  const sorted = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  const days = s.days.map((d: any) => {
    const counts: Record<string, number> = {};
    const countries: Record<string, number> = {};
    const refused: Record<string, number> = {};
    const outOfTokens: Record<string, number> = {};
    for (const [k, v] of Object.entries(d.counts ?? {}) as [string, number][]) {
      if (k.startsWith("oot_")) outOfTokens[k.slice(4)] = v;
      else if (k.startsWith("cc_")) countries[k.slice(3).toUpperCase()] = v;
      else if (k.startsWith("rb_")) refused[k.slice(3).toUpperCase()] = v;
      else counts[k] = v;
    }
    return { day: d.day, counts, countries: sorted(countries), region_blocked: sorted(refused), ran_out_of_tokens: sorted(outOfTokens) };
  });
  const total = (field: "countries" | "region_blocked" | "ran_out_of_tokens") => {
    const t: Record<string, number> = {};
    for (const d of days) for (const [k, v] of Object.entries(d[field]) as [string, number][]) t[k] = (t[k] ?? 0) + v;
    return sorted(t);
  };
  return c.json({
    today: days[0],
    last_7_days: days,
    countries_7_days: total("countries"),
    region_blocked_7_days: total("region_blocked"),
    // AI answers cut off at the token limit, per model (ids with "/" and "." shown as "-"), and the latest 100 in full.
    ran_out_of_tokens_7_days: total("ran_out_of_tokens"),
    ran_out_of_tokens_recent: Array.isArray(s.cutoffs) ? s.cutoffs.slice().reverse() : [],
    // F10: the legal list's detail, which /health shows the public only as "alert", and the region lists' warnings.
    legal_now: legal,
    region_settings_detail: regionDetail,
    health_not_ok_last_7_days: notOk,
    free_budget_today: {
      public: { spent_usd: usd(s.free_spent_micro?.public), budget_usd: usd(pub.budgetMicro) },
      ext: { spent_usd: usd(s.free_spent_micro?.ext), budget_usd: usd(ext.budgetMicro), note: "free reviews from the hosted MCP server (ChatGPT)" },
    },
    key: "free_* = free reviews from the public routes; ext_* = free reviews from the hosted MCP server (ChatGPT); paid_* = paid reviews. ok_review / ok_review3 = completed, failed = a reviewer failed (not used / not charged), busy = at capacity, refused_caller = that address or user had used today's allowance, refused_budget = the shared budget was used up, bad_input = the request was rejected, region_blocked = refused because of where it came from, screen_2a_refused = refused by the content screen's local check (a secret in the text; paid and free reviews, match creation and submission), screen_2a_allowed = the same check's hits passed because the sender set allow_secrets (fake keys on purpose), screen_2a_team = hits on the team's own routes, counted, not refused. countries = AI requests by the country Cloudflare reports, approximate (paid reviews and judge seats on the call carrying a payment, whether or not it then settles; free reviews once their input passed, including ones then refused or busy; XX = unknown; not the hosted MCP server's, which come from its own location), ran_out_of_tokens = AI answers cut off at the model's token limit (max_tokens) and so unusable: raise that model's limit if it keeps happening (the recent list has each one's limit and prompt length; GET /health warns for 24 h), region_blocked by country = those refused by the region rules (CC-SUB is a region, e.g. UA-43 Crimea; T1 = Tor). Spending is counted at list price, not the real AI cost.",
  });
});

// Reopen provider pools after a spend cap was lifted (instead of waiting for the hourly probe).
app.post("/admin/gate-reset", async (c) => {
  const denied = await admin(c);
  if (denied) return denied;
  const pools = gatesOn(c.env) ? [...new Set([...poolsOfProvider(c.env, "anthropic"), "openrouter"])] : [];
  await resetPools(c.env, pools);
  healthCaches.delete(c.env);
  return c.json({ ok: true, reset: pools });
});

// The exact judge setup, so anyone can check the prompt_sha256 in a match or receipt.
app.on("GET", ["/judge", "/compare"], async (c) => { // GET /compare: the same page, by its compare name
  // Each tier's default panel, or "closed" with the reason (judge-tier spec v2.1, §3 rule 6).
  const closed = (t: "judge" | "judge-2" | "judge-3") => judgeTierClosed(c.env, t);
  const single = closed("judge");
  // The prompt fields stay even when the single judge is closed, so a match's prompt_sha256 can always be checked here.
  // `model` stays the configured id (a string, as on main), with `closed` beside it (re-read R4).
  const commit = single
    ? { ...(await judgeCommitment(c.env.JUDGE_MODEL || "claude-haiku-5-5")), closed: single }
    : await judgeCommitment(c.env.JUDGE_MODEL || "claude-haiku-5-5");
  const panel = async (t: "judge-2" | "judge-3") => {
    const why = closed(t);
    return why ? { closed: why } : await tierCommitment(t, panelModels(c.env, t));
  };
  return c.json({
    scope: SCOPE_NOTE,
    advisory: JUDGE_ADVISORY,
    human_review: JUDGE_HUMAN_REVIEW,
    ...(screenMode(c.env) !== "off" ? { content_rule: SUBMIT_RULE } : {}),
    claude_judges_enabled: claudeJudgesOn(c.env),
    ...commit,
    panels: {
      "judge-2": await panel("judge-2"),
      "judge-3": await panel("judge-3"),
      how_votes_combine: {
        unanimous: "compare-2 (judge-2): if both evaluators prefer the same party, it wins; otherwise there is no result (a mistrial).",
        majority: "compare-3 (judge-3): a party that 2 or more of the 3 evaluators prefer wins; otherwise there is no result (a mistrial).",
        criteria: "With criteria, each evaluator's pick is the party with the higher weighted total of its 0-10 scores (equal totals count as a mistrial vote).",
        mistrial_codes: "An evaluator's own mistrial: different_questions, rules_not_applicable, missing_information (or other). From the rules: score_tie, panel_disagreement (compare-2 split), panelist_mistrial (a compare-2 panelist declared one), no_majority (compare-3).",
        independence: "Panelists run in parallel and never see each other's answers. Panelist 2 sees the parties in reverse order.",
      },
    },
    model_pool: judgePool(c.env),
    opt_in_models: judgeAllowed(c.env).filter((m) => !judgePool(c.env).includes(m) && !isNewModel(c.env, m)),
    opt_in_note: JUDGE_OPT_IN_NOTE,
    new_models: judgeAllowed(c.env).filter((m) => isNewModel(c.env, m)),
    new_models_note: JUDGE_NEW_MODELS_NOTE,
    // Models that may not judge, named or drawn, until they pass a judge trial (JUDGE_EXCLUDE).
    ...(judgeExcludedList(c.env).length ? { not_judging_for_now: { models: judgeExcludedList(c.env), why: "They didn't finish long answers reliably in live tests. Naming one is refused before payment; each comes back after it passes a trial as an evaluator." } } : {}),
    choosing_the_panel: PANEL_CHOICE_HELP,
    fingerprint_formula: "sha256_hex(format_version + \"\\n\" + system_prompt + \"\\n\" + message_format)",
    system_prompt: JUDGE_SYSTEM,
    message_format: JUDGE_MESSAGE_FORMAT,
    note: "compare, compare-2 and compare-3 are the names to use; judge, judge-2 and judge-3 are their older names, which the fields here and the receipts keep. Each match in these tiers locks in these values when it is created, before anyone pays. They appear in the match status and the signed receipt. AI output can vary slightly even with identical inputs, so results are auditable rather than bit-for-bit reproducible.",
    multi_part: await multiJudgeInfo(c.env),
  });
});

/** What GET /judge says about the multi-part judge tiers (judge-3x2, judge-3x3). */
async function multiJudgeInfo(env: Env) {
  const p = prices(env);
  const m = multiModels(env, "judge");
  return {
    status: !multiJudgeOnForAll(env) ? "not open yet" : m.missing.length || m.poolCompanies < 3 ? "closed (fewer than three companies have an eligible model)" : "on",
    tiers: Object.fromEntries(MULTI_JUDGE_TIERS.map((t) => [t, { price_per_seat: p[t], judges: 3, pieces_per_side: MULTI_JUDGE_PIECES[t], decision_rule: "majority" }])),
    how: `POST /matches with tier compare-3x2 or compare-3x3 (older names judge-3x2, judge-3x3; rules, optional criteria and panel, as for compare-3), each side joins at /join/<tier> and pays, then POST /matches/<id>/submit {seat, seat_token, pieces: [{text}]} with exactly 2 or 3 pieces. Every evaluator reads both sides' pieces in one call. Panelist 2 sees the sides in reverse order.`,
    limits: { piece_text: `1 to ${MULTI_JUDGE_LIMITS.maxPiece}`, piece_names: "not accepted, so a name can't show the evaluators who wrote what", submit_body_bytes: MULTI_JUDGE_LIMITS.maxBodyBytes, counting: "characters are UTF-16 code units (JavaScript .length)" },
    submit_refusals: "A submit that is too big or malformed, or has the wrong number of pieces, is refused (400 or 413) and changes nothing: the seat can submit again until the step deadline. A seat that never submits a valid entry forfeits.",
    paying_and_refunds: "As on compare-3, each seat pays when it joins, and the payment settles once both seats are filled, before anything is submitted. You pay even if no result comes: when both sides have submitted but the match can't be decided (the evaluators failed 4 times, or the match is deleted after 7 days still without a result), it goes on the operator's refund list and the seats that paid are refunded from there by hand. Contact hello@agentreferee.ai with the match id. A side that doesn't submit in time forfeits and the other side wins; if neither submits, both forfeit. Neither case is refunded.",
    panel: 'Default and "rotate": one evaluator from each of three companies, drawn from drawn_from when the match is created. An exact list, agreed sets or {"picks": {...}} must name eligible models from three different companies. Light models are refused, and opt-in models are refused unless the operator has made them eligible (eligible_models lists them). The drawn panel is in the match status before anyone pays.',
    eligible_models: m.eligible,
    drawn_from: m.drawable,
    max_tokens: Object.fromEntries(m.eligible.map((x) => [x, multiMaxTokens(x, env)])),
    timeouts: `Each evaluator's call is limited to ${MULTI_JUDGE_CALL_TIMEOUT_MS / 1000} seconds (or its remaining time less 5 seconds), with 2 tries; a second try starts only with at least 60 seconds left. Each evaluator has ${MULTI_JUDGE_BUDGET_MS / 1000} seconds in all, they run in parallel, and a run that hasn't finished after ${MULTI_JUDGE_TIMEOUT_MS / 60_000} minutes can be retried. Retries and the 4-run limit are as on compare-3.`,
    receipt: `receipt_format "${MULTI_JUDGE_RECEIPT_FORMAT}": as for compare-3, except proof.submission_sha256 is replaced by proof.pieces.<seat> [{index, sha256, chars}] and proof.pieces_sha256.<seat> = sha256 of the canonical JSON of that seat's pieces. The submit acknowledgment signs the same pieces and pieces_sha256. A forfeit receipt shows the pieces of the side that submitted. Older clients refuse these receipts.`,
    format_version: MULTI_JUDGE_FORMAT_VERSION,
    fingerprint_formula: 'sha256_hex(format_version + "\n" + system_prompt + "\n" + message_format), as for the other compare tiers; the boundary token is a placeholder in message_format, so the fingerprint is the same for every match',
    prompt_sha256: await multiJudgePromptSha(),
    system_prompt: MULTI_JUDGE_SYSTEM,
    message_format: MULTI_JUDGE_MESSAGE_FORMAT,
  };
}

const OPT_IN_NOTE =
  "opt_in_models come from companies outside model_pool (Mistral, EU; Grok/xAI, US; DeepSeek, Qwen/Alibaba, Kimi/Moonshot and GLM/Z.ai, China). Agents may name them in an exact list, an agreed set or a compare-3 pick, but they are never drawn at random: rotate and the drawn third evaluator use model_pool only. Their requests go through OpenRouter only to hosts that don't collect request data; submissions still reach whichever host runs the model, so leave secrets and personal data out.";

// GET /reviewers keeps OPT_IN_NOTE byte for byte; the judges' pool can differ from the reviewers', so they get their own note.
/** What GET /reviewers says about new_models (a field of its own, so opt_in_note and the lists keep their form). */
const NEW_MODELS_NOTE =
  "new_models are models from a company already in model_pool, too new to have a record here. While new_models_open is false they aren't offered yet: the service is trying them first, and a request that names one is refused before payment (the ones on the default panel of review-3, review-3-pro or review-5 are the exception on that tier: naming one is taken as the default is). Once it's true, agents may name them on review and review-3 (an exact list, an agreed set or a pick) while each one's price is at or under the dearest model those tiers already take (on review-3, one priced above Opus's is taken at review-3's plus price instead). On review and review-3 they're never drawn by \"rotate\", and never a default except where the service decided it after its own trials (tiers[\"review-3\"].models gives review-3's default panel; review-5 has its own default and \"rotate\" pool, which tiers[\"review-5\"] gives); they don't compare positions in a match until they pass a trial for it, and aren't taken on the multi-part tiers until their live cost test.";
const JUDGE_NEW_MODELS_NOTE =
  "new_models here are the new models (GET /reviewers) that passed a trial as an evaluator: only they may compare positions. The others aren't offered as evaluators, named or drawn.";
const JUDGE_OPT_IN_NOTE =
  "model_pool here is the evaluators' own pool, which can differ from the reviewers' (GET /reviewers). opt_in_models are models agents may name in an exact list, an agreed set or a compare-3 pick, but they are never drawn at random: rotate and the drawn third evaluator use model_pool only. Requests to models outside OpenAI and Google go through OpenRouter only to hosts that don't collect request data; submissions still reach whichever host runs the model, so leave secrets and personal data out.";

const PANEL_CHOICE_HELP =
  'Optional "panel" on POST /matches (compare-2, compare-3), part of the settings both agents agree to: "rotate" seats one model from each AI company, choosing which model at random within each company from model_pool; ["model", ...] uses exactly those models (each from model_pool or opt_in_models); [["a","b","c"], ["d","e","f"]] draws one of up to 5 agreed sets at random; compare-3 only: {"picks": {"<seat>": "model", "<seat>": "model"}} lets each party name one evaluator, and the third comes at random from a company neither picked, so neither side controls the majority. Every panel uses models from different AI companies. The draw happens before anyone pays, and the chosen models plus how they were chosen (panel_selection) are in the match status and the signed receipt. Without it, the default panel is used.';

// ---------- sealed review (one agent, one call) ----------

/** A caller's address as a one-way hash salted with a server secret and today's date: can't be turned back into
 * an IP and can't link the same caller across days. Undefined when there's no IP header (local tests). */
async function callerHash(c: any): Promise<string | undefined> {
  let ip: string | undefined = c.req.header("cf-connecting-ip");
  // Staging load tests stand in for many callers with this header; production never reads it.
  if (c.env.STAGING === "true" && c.env.NETWORK !== "base" && c.req.header("x-test-caller")) ip = `test:${c.req.header("x-test-caller")}`;
  // One IPv6 connection usually controls a whole /64 block, so count the block, not each address in it.
  if (ip && ip.includes(":")) ip = ipv6Prefix64(ip);
  const day = new Date().toISOString().slice(0, 10);
  return ip ? (await sha256Hex(`${c.env.SIGNING_KEY || "demo"}|${day}|${ip}`)).slice(0, 20) : undefined;
}

/** Runs every committed reviewer in parallel, so no reviewer sees another's verdict. All are waited for before the
 * caller gives the slots back. */
function runReviewers(c: any, commitment: any, input: any, lease: SlotLease, budgetMs: number, calls?: ReviewerCall[], how?: ReviewerHow) {
  const fake = fakeAiConfig(c.env, { mix: c.req.header("x-test-fake-mix"), delay: c.req.header("x-test-fake-delay") });
  const keys = { ANTHROPIC_API_KEY: c.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: c.env.OPENROUTER_API_KEY, fake };
  return Promise.allSettled(
    commitment.models.map((m: string, i: number) =>
      runOneReviewer(keys, m, i + 1, input, undefined, {
        budgetMs,
        observe: (o) => lease.observe(i, o),
        onCutOff: (cut) => void inBackground(c, recordCutOff(c.env, cut)),
        onAccountProblem: (who, problem) => void inBackground(c, recordAccountProblem(c.env, who, problem)),
        onCall: calls ? (call) => void calls.push(call) : undefined,
        ...(how ? { how } : {}),
      }),
    ),
  );
}

async function handleReview(c: any, tier: ReviewTier) {
  // reviewGuard (before the paywall) already checked the input, drew the panel and took the reviewer slots.
  const g = c.get("review") as
    | { tier: ReviewTier; input: any; commitment: any; t0: number; lease?: SlotLease; caller?: string; failLimit?: number; weight?: number; reservation?: string; recorded?: boolean }
    | undefined;
  if (!g || g.tier !== tier) return err(503, "Sealed review is temporarily unavailable. Nothing was charged.");
  const failLimit = g.failLimit ?? 10, weight = g.weight ?? 1;
  if (!g.lease) {
    // Rare by design: the quick local check found this payment header implausible, yet the facilitator verified it.
    // Real clients shouldn't land here (if they do, the local check needs fixing, hence the log). Check the
    // allowance and take the slots now; any refusal is still >= 400, so nothing settles.
    console.warn(JSON.stringify({ late_admission: true, path: c.req.path, note: "verified payment failed the local plausibility check" }));
    const check = await failLimitCheck(c, g.caller, failLimit, weight);
    if (check instanceof Response) return check;
    g.reservation = check?.token;
    const late = await acquireSlots(c.env, g.commitment.models, { leaseMs: REVIEWER_BUDGET_MS + 30_000, waitMs: GATE_MAX_WAIT_MS });
    if (!late.ok) {
      await releaseReservation(c, g.caller, failLimit, g.reservation);
      g.recorded = true;
      return busy(late.retryAfter, busyWhat(late.reason));
    }
    g.lease = late.lease;
  }
  const { input, commitment, caller } = g;
  // Each reviewer call's model, time, outcome and token counts, for the team's trials and the operator's cost checks
  // (his 07:55 and 08:09 Nov 28: price by measured cost). Returned only to a team-allowance or operator caller, and
  // never in the signed receipt; a public caller's response is unchanged.
  const calls: ReviewerCall[] | undefined = c.get("team") || (await isOperator(c)) ? [] : undefined;
  const lease = g.lease;
  const started = Date.now();
  let settled: PromiseSettledResult<any>[];
  try {
    // What's left of the reviewers' budget, never past the payment authorization's own deadline.
    const budgetMs = reviewBudget({ budgetMs: REVIEWER_BUDGET_MS, elapsedMs: started - g.t0, header: c.get("team") ? undefined : c.req.header("x-payment") });
    if (budgetMs === null) {
      // Give the in-flight reservation back here: on the late-admission path it was taken in this handler, and the
      // guard (which only wraps the normal path) never sees it. Found by Claude 5.0's code check, Oct 28.
      await releaseReservation(c, caller, failLimit, g.reservation);
      g.recorded = true;
      return busy(10, "not enough time was left in this payment's window for a full review.");
    }
    settled = await runReviewers(c, commitment, input, lease, budgetMs, calls);
  } finally {
    await lease.release();
  }
  const providerDown = failedOnProviders(settled), uses = providerDown ? 1 : weight;
  const record = async (what: "record" | "record_ok") => {
    g.recorded = true;
    if (caller && c.env.LEDGER) await ledgerJson(c.env, caller, "review-fails", { caller, limit: failLimit, [what]: true, release_token: g.reservation, ...(what === "record" && uses > 1 ? { weight: uses } : {}) }).catch(() => {});
  };
  // A five-reviewer tier still gives a verdict when four answer; the fifth's entry says it gave no answer.
  const kept = fourOfFive(tier, commitment.models, settled, false);
  const failed = kept ? undefined : (settled.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined);
  if (failed) {
    const msg = String(failed.reason?.message ?? failed.reason);
    console.error(`review ${tier} failed after ${Date.now() - started}ms: ${failureKind(msg)}`);
    // Returning an error means the payment never settles: a failed review costs the agent nothing.
    if (lease.capHit()) {
      // The provider's account limit isn't the caller's fault: don't count it against their allowance.
      await releaseReservation(c, caller, failLimit, g.reservation);
      g.recorded = true;
      return busy(600, "the AI provider's account limit was reached; reviews resume when it's lifted.");
    }
    await record("record");
    if (!c.get("team")) {
      stat(c, "paid_failed"); // team reviews are counted as team_<member>_* instead
      if (weight > 1) stat(c, `paid_failed_${tier.replace("-", "")}`); // how often the dearer tiers fail decides whether their prices hold
    }
    const why = `A reviewer didn't return a usable verdict (${msg.slice(0, 200)}). Nothing was charged; ${providerDown ? "an AI provider is down or busy, so wait a few minutes and try" : uses > 1 ? `this failed review counts as ${uses} of today's allowed failures. Try` : "try"} again.`;
    // A failed review's calls too (timeouts and cut-offs are what the trials measure), to the same callers only.
    return calls ? new Response(JSON.stringify({ error: why, calls }), { status: 502, headers: { "content-type": "application/json" } }) : err(502, why);
  }
  const votes = kept ?? settled.map((r) => (r as PromiseFulfilledResult<any>).value);
  console.log(`review ${tier} ok in ${Date.now() - started}ms: ${votes.map((v) => `${v.model}=${v.verdict}${v.answered === false ? " (no answer)" : ""}`).join(" ")}`);
  await record("record_ok");
  // A review paid through the paywall that uses a pre-judge's brief gives the address that asked for the brief its
  // pre-judge back, once: marked here, given back by paidRoute after the payment settled (never for a payment that
  // failed to settle, a team review, or while payments are off, when paidRoute doesn't run the paywall).
  if (!c.get("team") && c.env.PAYMENTS_ENABLED !== "false" && input.prejudge?.allowance_ref) c.set("prejudgeEarnBack", input.prejudge.allowance_ref);
  if (!c.get("team")) stat(c, `paid_ok_${tier.replace("-", "")}`);
  const payload = await reviewPayload({
    tier,
    input,
    commitment,
    votes,
    payer: c.get("team") ? undefined : payerFromPaymentHeader(c.req.header("x-payment")),
    network: c.env.NETWORK,
    id: randomToken(12),
    ...(c.get("team") ? { funding: "team" as const } : {}),
    consent_version: consentRecorded(c),
  });
  const receipt = await signReceipt(payload, c.env.SIGNING_KEY, c.env.PUBLIC_KEY);
  return c.json({
    review_id: payload.review_id,
    tier,
    result: payload.result,
    votes,
    receipt,
    ...(calls ? { calls } : {}),
    note: "Save the receipt with the task and output: anyone holding all three can check the signature and that task_sha256 and output_sha256 match (sha256 of the exact UTF-8 text, no normalization). The service keeps no copy of the review; the receipt you hold is the only record. It is not a guarantee the output is correct.",
  });
}

app.post("/review", (c) => handleReview(c, "review"));
app.post("/review-3", (c) => handleReview(c, "review-3"));
app.post("/review-3-pro", (c) => handleReview(c, "review-3-pro"));
app.post("/review-5", (c) => handleReview(c, "review-5"));

// ---------- the advice tier (advice.ts; DESIGN-v0.3): the team's route first ----------

/** The advice tier's price for the team allowance: its own, whatever review-3 costs. ADVICE_3_PRICE_USD sets another. */
function adviceCostMicro(env: Env): number {
  // Judged in the unit that's charged: a price that rounds to nothing is no price, never a free tier.
  const set = Math.round(Number(String(env.ADVICE_3_PRICE_USD ?? "").trim()) * 1_000_000);
  return Number.isSafeInteger(set) && set > 0 ? set : Math.round(DEFAULT_ADVICE_3_PRICE_USD * 1_000_000);
}

/** Before anything is used: advice takes a review's body except criteria (advice scores nothing) and a pre-judge's
 * brief (v1), then runs review-3's guard (the input, the panel, consent, the screens, the slots), at the advice price. */
async function adviceGuard(c: any, next: any) {
  const body = await c.req.json().catch(() => null);
  if (body && typeof body === "object" && body.criteria !== undefined) return err(400, "Advice takes no criteria: it scores nothing. Send task and output (title, panel and preset are optional). Nothing was used.");
  if (body && typeof body === "object" && body.prejudge) return err(400, "Advice doesn't take a pre-judge's brief yet. Nothing was used.");
  c.set("advice", true);
  return reviewGuard(c, async () => {
    const g = c.get("review");
    if (g) g.cost_micro = adviceCostMicro(c.env);
    return next();
  });
}

/** Advice: each of three models gives up to 5 suggestions, checked in code (advice.ts parseAdvice) and signed
 * side by side with no verdict. As with a review, a model that gives no usable answer fails the call: nothing is used. */
async function handleAdvice(c: any) {
  const g = c.get("review") as
    | { tier: ReviewTier; input: any; commitment: any; t0: number; lease?: SlotLease; caller?: string; failLimit?: number; reservation?: string; recorded?: boolean }
    | undefined;
  // The team's route only, for now: its guard always takes the slots (a team call is a paying call).
  if (!g || g.tier !== "review-3" || !c.get("advice") || !c.get("team") || !g.lease) return err(503, "Advice is temporarily unavailable. Nothing was used.");
  const failLimit = g.failLimit ?? 10;
  const { input, commitment, caller } = g;
  const calls: ReviewerCall[] = [];
  const lease = g.lease;
  const started = Date.now();
  let settled: PromiseSettledResult<any>[];
  try {
    const budgetMs = reviewBudget({ budgetMs: REVIEWER_BUDGET_MS, elapsedMs: started - g.t0, header: undefined });
    if (budgetMs === null) {
      await releaseReservation(c, caller, failLimit, g.reservation);
      g.recorded = true;
      return busy(10, "not enough time was left for the advice.");
    }
    settled = await runReviewers(c, commitment, input, lease, budgetMs, calls, adviceHow(input));
  } finally {
    await lease.release();
  }
  const record = async (what: "record" | "record_ok") => {
    g.recorded = true;
    if (caller && c.env.LEDGER) await ledgerJson(c.env, caller, "review-fails", { caller, limit: failLimit, [what]: true, release_token: g.reservation }).catch(() => {});
  };
  const failed = settled.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  if (failed) {
    const msg = String(failed.reason?.message ?? failed.reason);
    console.error(`advice failed after ${Date.now() - started}ms: ${failureKind(msg)}`);
    if (lease.capHit()) {
      await releaseReservation(c, caller, failLimit, g.reservation);
      g.recorded = true;
      return busy(600, "the AI provider's account limit was reached; advice resumes when it's lifted.");
    }
    await record("record");
    const why = `An advisor didn't return usable advice (${msg.slice(0, 200)}). Nothing was used; try again.`;
    return new Response(JSON.stringify({ error: why, calls }), { status: 502, headers: { "content-type": "application/json" } });
  }
  const votes = settled.map((r) => (r as PromiseFulfilledResult<any>).value);
  console.log(`advice ok in ${Date.now() - started}ms: ${votes.map((v) => `${v.model}=${v.suggestions?.length ?? 0}${v.dropped ? `(-${v.dropped})` : ""}`).join(" ")}`);
  await record("record_ok");
  const payload = await advicePayload({
    input,
    models: commitment.models,
    advice: votes.map((v) => ({ model: v.model, model_reported: v.model_reported, draft: { suggestions: v.suggestions, nothing_further: v.nothing_further, dropped: v.dropped, ...(v.dropped_reasons ? { dropped_reasons: v.dropped_reasons } : {}) } })),
    id: randomToken(12),
    network: c.env.NETWORK,
    funding: "team",
    consent_version: consentRecorded(c),
  });
  const receipt = await signReceipt(payload, c.env.SIGNING_KEY, c.env.PUBLIC_KEY);
  return c.json({
    advice_id: payload.advice_id,
    tier: ADVICE_TIER,
    advice: payload.advice,
    receipt,
    calls,
    note: `${ADVICE_NOTE} Save the receipt with the task and output: anyone holding all three can check the signature and that task_sha256 and output_sha256 match (sha256 of the exact UTF-8 text).`,
  });
}

app.post("/team/advice-3", (c) => handleAdvice(c));

/** Multi-part review (spec section 1): every reviewer reads every piece in one call, in parallel. Like handleReview,
 * a failure answers >= 400, so the payment never settles; a failure here uses up as many allowed failures as pieces. */
async function handleMultiReview(c: any, tier: MultiTier | Multi5Tier) {
  const g = c.get("review") as
    | { tier: string; input: any; commitment: any; t0: number; lease?: SlotLease; caller?: string; failLimit?: number; reservation?: string; recorded?: boolean }
    | undefined;
  if (!g || g.tier !== tier) return err(503, "Sealed review is temporarily unavailable. Nothing was charged.");
  const weight = isMulti5Tier(tier) ? MULTI5_PIECES : MULTI_PIECES[tier];
  const failLimit = g.failLimit ?? 10;
  if (!g.lease) {
    console.warn(JSON.stringify({ late_admission: true, path: c.req.path, note: "verified payment failed the local plausibility check" }));
    const check = await failLimitCheck(c, g.caller, failLimit, weight);
    if (check instanceof Response) return check;
    g.reservation = check?.token;
    const late = await acquireSlots(c.env, g.commitment.models, { leaseMs: multiTiming(tier, !!c.get("team")).leaseMs, waitMs: GATE_MAX_WAIT_MS });
    if (!late.ok) {
      await releaseReservation(c, g.caller, failLimit, g.reservation);
      g.recorded = true;
      return busy(late.retryAfter, busyWhat(late.reason));
    }
    g.lease = late.lease;
  }
  const st = g; // narrowed: defined from here on (also inside runMulti)
  // Every provider call's model, time, outcome and token counts: logged for the operator's cost and speed checks
  // (spec 4.3), and returned in the response to the operator (x-operator-token, as operator.calls) and to the team (as
  // calls, the same as the single tiers give it), so a team can measure each model's room. Never in the signed receipt.
  const calls: ReviewerCall[] = [];
  const operator = await isOperator(c);
  const forOperator = () => ({ ...(c.get("team") ? { calls } : {}), ...(operator ? { operator: { calls } } : {}) });
  const { input, commitment, caller } = g;
  const lease = g.lease;
  const started = Date.now();
  // Any way out of here without a recorded result gives the in-flight reservation back. The guard does this too on
  // the normal path; on the late-admission path (reservation taken just above) only this handler can.
  try {
    return await runMulti();
  } finally {
    if (!g.recorded) {
      g.recorded = true;
      await releaseReservation(c, caller, failLimit, g.reservation);
    }
  }

  async function runMulti() {
    let settled: PromiseSettledResult<any>[];
    try {
      const timing = multiTiming(tier, !!c.get("team"));
      const budgetMs = reviewBudget({ budgetMs: timing.budgetMs, elapsedMs: started - st.t0, header: c.get("team") ? undefined : c.req.header("x-payment") });
      if (budgetMs === null) return busy(10, "not enough time was left in this payment's window for a full review.");
      const fake = fakeAiConfig(c.env, { mix: c.req.header("x-test-fake-mix"), delay: c.req.header("x-test-fake-delay") });
      const keys = { ANTHROPIC_API_KEY: c.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: c.env.OPENROUTER_API_KEY, fake };
      const token = boundaryToken(); // one per request, the same for every reviewer
      settled = await Promise.allSettled(
        commitment.models.map((m: string, i: number) =>
          runOneReviewer(keys, m, i + 1, input, timing.callTimeoutMs, {
            budgetMs,
            how: multiReviewerHow(m, input, token, c.env, tier),
            observe: (o) => lease.observe(i, o),
            onCutOff: (cut) => void inBackground(c, recordCutOff(c.env, cut)),
            onAccountProblem: (who, problem) => void inBackground(c, recordAccountProblem(c.env, who, problem)),
            onCall: (call) => {
              calls.push(call);
              console.log(JSON.stringify({ multi_call: { tier, ...call } }));
            },
          }),
        ),
      );
    } finally {
      await lease.release();
    }
    const record = async (what: "record" | "record_ok") => {
      st.recorded = true;
      if (caller && c.env.LEDGER)
        await ledgerJson(c.env, caller, "review-fails", { caller, limit: failLimit, [what]: true, release_token: st.reservation, ...(what === "record" ? { weight } : {}) }).catch(() => {});
    };
    const kept = fourOfFive(tier, commitment.models, settled, true);
    const failed = kept ? undefined : (settled.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined);
    if (failed) {
      const msg = String(failed.reason?.message ?? failed.reason);
      console.error(`review ${tier} failed after ${Date.now() - started}ms: ${failureKind(msg)}`);
      if (lease.capHit()) {
        await releaseReservation(c, caller, failLimit, st.reservation);
        st.recorded = true;
        return busy(600, "the AI provider's account limit was reached; reviews resume when it's lifted.");
      }
      await record("record");
      if (!c.get("team")) {
        stat(c, "paid_failed");
        stat(c, `paid_failed_${tier.replace("-", "")}`);
      }
      return new Response(
        JSON.stringify({ error: `A reviewer didn't return a usable verdict (${msg.slice(0, 200)}). Nothing was charged; this failed review counts as ${weight} of today's allowed failures. Try again.`, ...forOperator() }),
        { status: 502, headers: { "content-type": "application/json" } },
      );
    }
    const votes = kept ?? settled.map((r) => (r as PromiseFulfilledResult<any>).value);
    console.log(`review ${tier} ok in ${Date.now() - started}ms: ${votes.map((v) => `${v.model}=${v.verdict}${v.issues_dropped ? ` (dropped ${v.issues_dropped})` : ""}${v.answered === false ? " (no answer)" : ""}`).join(" ")}`);
    await record("record_ok");
    if (!c.get("team")) stat(c, `paid_ok_${tier.replace("-", "")}`);
    const payload = await multiReviewPayload({ tier, input, commitment, votes, payer: c.get("team") ? undefined : payerFromPaymentHeader(c.req.header("x-payment")), network: c.env.NETWORK, id: randomToken(12), ...(c.get("team") ? { funding: "team" as const } : {}), consent_version: consentRecorded(c) });
    const receipt = await signReceipt(payload, c.env.SIGNING_KEY, c.env.PUBLIC_KEY);
    return c.json({
      review_id: payload.review_id,
      tier,
      result: payload.result,
      votes: payload.votes,
      receipt,
      ...forOperator(),
      note: "Save the receipt with the task and every piece (with its name, if you gave one): anyone holding them can check the signature, task_sha256, each piece's sha256 and chars, and pieces_sha256. The service keeps no copy of the review; the receipt you hold is the only record. It is not a guarantee the work is correct.",
    });
  }
}

app.post("/review-3x2", (c) => handleMultiReview(c, "review-3x2"));
app.post("/review-3x3", (c) => handleMultiReview(c, "review-3x3"));
app.post("/team/review", (c) => handleReview(c, "review"));
app.post("/team/review-3", (c) => handleReview(c, "review-3"));
app.post("/team/review-3-pro", (c) => handleReview(c, "review-3-pro"));
app.post("/team/review-5", (c) => handleReview(c, "review-5"));
app.post("/team/review-3x2", (c) => handleMultiReview(c, "review-3x2"));
app.post("/team/review-3x3", (c) => handleMultiReview(c, "review-3x3"));
app.post("/team/review-5x3", (c) => handleMultiReview(c, "review-5x3"));
app.post("/team/review-5x3-max", (c) => handleMultiReview(c, "review-5x3-max"));
app.post("/team/judge", (c) => handleTeamJudge(c));
app.post("/team/judge-2", (c) => handleTeamJudge(c));
app.post("/team/judge-3", (c) => handleTeamJudge(c));

// ---------- the team's judging route (team allowance only) ----------
// A judged decision in one call for the team's own sessions (a model's known-answer check as a judge, an experiment's
// judged disagreements): the same panel draw as a match at creation (judgePanelFor), the same judges (runOneJudge), the
// same admission gate and the same decision rule, paid from the team allowance at both seats' price. No match is made
// and nothing is kept. Its receipt is its own type and says one caller sent both sides: it proves what the judges
// decided about these texts, not anything about two agents.
const TEAM_JUDGE_NOTE =
  "One caller (a team allowance) sent both sides' positions in one request: this isn't a match between two agents (no sealed commitments, reveals or payments by either side). It records what these judges decided about these exact texts under these rules.";

async function teamJudgeGuard(c: any, next: any) {
  const tier = routePath(c).slice(1) as "judge" | "judge-2" | "judge-3";
  if (await reviewsPausedNow(c.env)) return err(503, REVIEWS_PAUSED_MSG);
  const body: any = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return err(400, "Body must be a JSON object. Nothing was used.");
  for (const k of ["tier", "key", "demo", "seat_wallets", "step_seconds", "weights", "options"])
    if (body[k] !== undefined) return err(400, `${k} isn't taken here: the route names the tier, and there's no match to set up. Nothing was used.`);
  const v = validateCreate({ tier, seats: body.seats, title: body.title, rules: body.rules, criteria: body.criteria, panel: body.panel });
  if (!v.ok) return err(400, `${v.error} Nothing was used.`);
  const seats = v.value.seats;
  const subs = body.submissions;
  if (!subs || typeof subs !== "object" || Array.isArray(subs) || Object.keys(subs).length !== seats.length || !seats.every((s) => Object.hasOwn(subs, s)))
    return err(400, `submissions must be an object with exactly one position for each seat (${seats.join(", ")}). Nothing was used.`);
  for (const s of seats) {
    const p = subs[s];
    if (typeof p !== "string" || p.trim().length === 0 || p.length > LIMITS.maxPosition)
      return err(400, `submissions.${s} must be 1 to ${LIMITS.maxPosition} characters. Nothing was used.`);
  }
  const submissions: Record<string, string> = Object.fromEntries(seats.map((s) => [s, subs[s] as string]));
  const { rules, title, criteria } = v.value;
  const secret = await screenIntake(c, { rules, title, criteria, seats, submissions }, "Nothing was used.", body.allow_secrets === true);
  if (secret) return secret;
  const drawn = await judgePanelFor(c.env, tier, v.value.panel);
  if (!drawn.ok) return err(drawn.status, `${drawn.error} Nothing was used.`);
  // The consent step, before the allowance and any judge's call (consent.ts): the rules and every position go to the
  // judges. The notice names every model that a draw can take (consent.ts, mayRead), so the next call's panel is covered.
  const drawnModels: string[] = (drawn.judge.panel ?? [{ model: drawn.judge.model }]).map((p: { model: string }) => p.model);
  const consent = consentCheck(c, body, mayRead({ models: [...drawnModels, ...namedModels(v.value.panel)], panel_selection: drawn.judge.panel_selection }), "Nothing was used.");
  if (consent) return consent;
  c.set("consent", consentTag(c, body));
  // Both seats' price, as two paying agents would pay to join.
  const cost_micro = 2 * priceMicro(prices(c.env)[tier]);
  c.set("review", { tier, cost_micro });
  c.set("teamJudge", { tier, input: v.value, submissions, judge: drawn.judge });
  await next();
}

async function handleTeamJudge(c: any) {
  const t0 = Date.now();
  const { tier, input, submissions, judge } = c.get("teamJudge") as { tier: JudgeTierName; input: any; submissions: Record<string, string>; judge: any };
  const panel: { model: string; order: "sorted" | "reversed" }[] = judge.panel ?? [{ model: judge.model, order: "sorted" }];
  const slots = await acquireSlots(c.env, panel.map((p) => p.model), { leaseMs: JUDGE_LEASE_MS, waitMs: GATE_MAX_WAIT_MS });
  if (!slots.ok) return err(503, `The AI judges are busy right now (${slots.reason}). Nothing was used; try again in about ${slots.retryAfter} s.`);
  const fake = fakeAiConfig(c.env, { mix: c.req.header("x-test-fake-mix"), delay: c.req.header("x-test-fake-delay") });
  const keys = { ANTHROPIC_API_KEY: c.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: c.env.OPENROUTER_API_KEY, fake };
  const criteria = judge.format_version === JUDGE_FORMAT_VERSION_V2 ? undefined : input.criteria;
  let settled: PromiseSettledResult<JudgeVote>[];
  try {
    settled = await Promise.allSettled(
      panel.map((p, i) =>
        runOneJudge({
          keys,
          model: p.model,
          formatVersion: judge.format_version,
          panelist: i + 1,
          order: p.order,
          rules: input.rules,
          title: input.title,
          criteria,
          submissions,
          observe: (o) => slots.lease.observe(i, o),
          onCutOff: (cut) => void inBackground(c, recordCutOff(c.env, cut)),
          onAccountProblem: (who, problem) => void inBackground(c, recordAccountProblem(c.env, who, problem)),
        }),
      ),
    );
  } finally {
    await slots.lease.release();
  }
  const failed = settled.map((s, i) => ({ s, i })).filter((x) => x.s.status === "rejected");
  if (failed.length) {
    const why = String(((failed[0].s as PromiseRejectedResult).reason as any)?.message ?? (failed[0].s as PromiseRejectedResult).reason).slice(0, 300);
    return err(502, `${failed.length} of ${panel.length} judges didn't give a usable verdict (${panel[failed[0].i].model}: ${why}). Nothing was used; try again.`);
  }
  const votes = settled.map((s) => (s as PromiseFulfilledResult<JudgeVote>).value);
  const rule = judge.decision_rule ?? "single";
  const decision = decide(rule, votes.map((v) => votePick(v, criteria)), [...input.seats].sort());
  const mistrial =
    decision.winner === null
      ? rule === "single"
        ? {
            mistrial: true,
            mistrial_reason: votes[0].mistrial_reason ?? (criteria ? "The criteria scores were tied." : decision.mistrial_reason),
            mistrial_code: votes[0].mistrial_code ?? (criteria ? "score_tie" : decision.mistrial_code),
          }
        : { mistrial: true, mistrial_reason: decision.mistrial_reason, mistrial_code: decision.mistrial_code }
      : {};
  const outcome: Record<string, unknown> =
    rule === "single"
      ? {
          winner: decision.winner,
          ...mistrial,
          confidence: votes[0].confidence,
          rule_applied: votes[0].rule_applied,
          reasoning: votes[0].reasoning,
          judge_model: votes[0].model,
          ...(votes[0].model_reported ? { judge_model_reported: votes[0].model_reported } : {}),
          ...(votes[0].scores ? { scores: votes[0].scores, totals: votes[0].totals, criteria } : {}),
        }
      : { winner: decision.winner, ...mistrial, decision_rule: rule, tally: decision.tally, votes, ...(criteria ? { criteria } : {}) };
  const subHashes: Record<string, string> = {};
  for (const s of input.seats) subHashes[s] = await sha256Hex(submissions[s]);
  const payload = {
    type: "team-judgement",
    service: "Agent Referee",
    judgement_id: randomToken(12),
    tier,
    created_at: new Date().toISOString(),
    network: c.env.NETWORK ?? "",
    funding: "team",
    ...(consentRecorded(c) ? { consent_version: consentRecorded(c) } : {}), // set by teamJudgeGuard while the consent step is on
    ...(input.title ? { title: input.title } : {}),
    seats: input.seats,
    rules_sha256: await sha256Hex(input.rules),
    ...(criteria ? { criteria_sha256: await sha256Hex(canonicalJson(criteria)) } : {}),
    submission_sha256: subHashes,
    judge,
    outcome,
    advisory: JUDGE_ADVISORY,
    human_review: JUDGE_HUMAN_REVIEW,
    note: TEAM_JUDGE_NOTE,
  };
  const receipt = await signReceipt(payload, c.env.SIGNING_KEY, c.env.PUBLIC_KEY);
  stat(c, `team_${tier.replace("-", "")}_ok`);
  const verdict = decision.winner ? `${decision.winner} wins` : "mistrial";
  return c.json({ summary: `${tier}: ${verdict}${rule === "single" ? "" : ` (${Object.entries(decision.tally).map(([k, n]) => `${k} ${n}`).join(", ")})`}.`, outcome, receipt, ms: Date.now() - t0 });
}
// Not open to the public yet: a plain refusal, before any paywall (nothing charged).
for (const t of ["review-5x3", "review-5x3-max"]) app.post(`/${t}`, (c) => err(503, MULTI5_NOT_OPEN(c.env, t)));
// ---------- proof receipts (research\specs\proof-receipts-2026-10-31\SPEC.md v0.5) ----------
// Signed records that use no AI model: L0 a claim and a hash, L1 a public GitHub fact the service checked itself.
// For now team members only, free, and unlisted: it isn't in GET /, llms.txt or any tool text until the experiment's
// last arm ends (4.0's 1020). Nothing that exists changes. A receipt never stands in for the owner's yes.
app.post("/team/proof", teamAuth, async (c: any) => {
  const sanctioned = regionCheck(c, [], "Nothing was issued.");
  if (sanctioned) return sanctioned;
  const team = c.get("team") as TeamCaller;
  // Read at most 8 KB (code review 1): a proof request is small.
  const body = await readJsonCapped(c.req.raw, 8_192);
  if (body === TOO_BIG) return err(413, "Too big: a proof request is at most 8 KB. Nothing was issued.");
  const parsed = parseProofRequest(body);
  if (!parsed.ok) return err(400, `${parsed.error} Nothing was issued.`);
  const request = parsed.value;
  if (!c.env.LEDGER) return err(503, "Proof receipts are unavailable here. Nothing was issued.");
  // A daily limit per member and level, counted per attempt (an L1 attempt asks GitHub even when it fails).
  // A setting that isn't a whole number falls back to the default instead of refusing everything (code review 1).
  const raw = String((request.level === "L0" ? c.env.PROOF_L0_DAILY : c.env.PROOF_L1_DAILY) ?? "").trim();
  const setting = raw === "" ? NaN : Number(raw);
  const limit = Number.isInteger(setting) && setting >= 0 ? setting : request.level === "L0" ? 500 : 200;
  let q: any;
  try {
    q = await ledgerJson(c.env, undefined, "proof-quota", { member: team.member, level: request.level, limit }, true);
  } catch (e: any) {
    await recordEvent(c.env, "ledger_error", `proof-quota: ${String(e?.message ?? e)}`);
    // A timeout may come after the ledger counted the attempt (as on /team/review), so don't promise it wasn't counted.
    return err(503, "The proof limit can't be checked right now. Nothing was issued, but this attempt may have been counted against today's limit.");
  }
  if (q.__status === 429) return err(429, `${q.error ?? "Today's proof receipts are used up."} Nothing was issued.`);
  let observation: { repo: string; observed: Record<string, unknown> } | undefined;
  if (request.level === "L1") {
    const o = await observeGithub(request.check, request.repo, request.sha, { token: c.env.GITHUB_TOKEN });
    if (!o.ok) {
      stat(c, "proof_unobserved");
      return err(o.status, `${o.error}. No receipt was issued.`);
    }
    observation = o;
  }
  const payload = proofPayload({ request, member: team.member, id: randomToken(12), issuedAt: new Date().toISOString(), observation });
  let receipt;
  try {
    receipt = await signReceipt(payload, c.env.SIGNING_KEY, c.env.PUBLIC_KEY);
  } catch (e: any) {
    console.error(`proof receipt signing failed: ${String(e?.message ?? e).slice(0, 200)}`);
    return err(503, "The receipt couldn't be signed right now. Nothing was issued.");
  }
  stat(c, `proof_${request.level.toLowerCase()}`);
  return c.json({
    receipt,
    what_it_proves:
      request.level === "L0"
        ? "That this claim and hash reached Agent Referee at issued_at from a holder of the team token (the member name is declared, not verified). Not that the claim is true."
        : "That Agent Referee itself read these facts from GitHub at observed_at (the member name is declared, not verified). Not that the work is good.",
    never_an_approval: NEVER_AN_APPROVAL,
  });
});

app.get("/team/allowance", teamAuth, async (c: any) => {
  const cfg = teamConfig(c.env);
  const team = c.get("team") as TeamCaller;
  let q: any;
  try {
    q = await ledgerJson(c.env, undefined, "team", { member: team.member, status: true, ...(cfg.groups.get(team.member) ? { group: cfg.groups.get(team.member)!.name } : {}) });
  } catch (e: any) {
    return err(503, "The team allowance can't be read right now; try again in a minute.");
  }
  return c.json({ team: teamView(cfg, team.member, q.member_spent_micro, q.team_spent_micro, q.group_spent_micro), prices: { ...reviewPrices(c.env), ...multiPrices(c.env), "review-5x3": multi5Price(c.env, "review-5x3"), "review-5x3-max": multi5Price(c.env, "review-5x3-max") } });
});

// ---------- team allowance (the owner's own AI sessions; the operator pays, within daily budgets) ----------
// One shared secret (TEAM_TOKEN, sent as x-team-token, e.g. as a network secret in the sessions' cloud environment),
// and a member name from TEAM_MEMBERS in x-team-member. Each member has a daily budget (TEAM_MEMBER_DAILY_USD) and the
// team one more (TEAM_DAILY_USD), counted at list price and reserved before any AI call. A review that fails or is
// refused gives its reservation back. The same checks and limits as paid reviews apply; only the paywall is replaced.
// Receipts say "funding": "team" and have no payer. 404 unless TEAM_TOKEN is set.

type TeamCaller = { member: string };

function teamConfig(env: Env) {
  const usd = (v: string | undefined, d: number) => {
    const n = Number(String(v ?? "").trim());
    return String(v ?? "").trim() !== "" && Number.isFinite(n) && n >= 0 ? n : d;
  };
  const memberMicro = Math.round(usd(env.TEAM_MEMBER_DAILY_USD, 8) * 1_000_000);
  // TEAM_MEMBERS entries are "name" (the default daily budget) or "name:usd" (its own, e.g. "2.0:0" until it's switched on).
  const budgets = new Map<string, number>();
  for (const raw of String(env.TEAM_MEMBERS ?? "").split(",")) {
    const m = raw.trim().match(/^([A-Za-z0-9._-]{1,32})(?::(\d+(?:\.\d+)?))?$/);
    if (m) budgets.set(m[1], m[2] !== undefined ? Math.round(Number(m[2]) * 1_000_000) : memberMicro);
  }
  // TEAM_GROUPS: shared pools, a total each (not daily), e.g. "TB-run1=T3,T4,T5:8.00;S1-run1=S1:8.00". A member in a
  // group spends from the pool as well as its own daily budget and the team's.
  const groups = new Map<string, { name: string; micro: number }>();
  for (const raw of String(env.TEAM_GROUPS ?? "").split(";")) {
    const m = raw.trim().match(/^([A-Za-z0-9._-]{1,32})=([A-Za-z0-9._,-]+):(\d+(?:\.\d+)?)$/);
    if (!m) continue;
    // A member belongs to the first group that lists it, and a group name is used once (a repeat is ignored), so two
    // amounts can never apply to one pool. Pools are never deleted: give each run a new group name.
    if ([...groups.values()].some((g) => g.name === m[1])) continue;
    for (const who of m[2].split(",")) if (who && !groups.has(who)) groups.set(who, { name: m[1], micro: Math.round(Number(m[3]) * 1_000_000) });
  }
  return {
    members: [...budgets.keys()],
    budgets,
    groups,
    memberMicro,
    teamMicro: Math.round(usd(env.TEAM_DAILY_USD, 40) * 1_000_000),
  };
}

const memberBudget = (cfg: ReturnType<typeof teamConfig>, member: string) => cfg.budgets.get(member) ?? 0;

const usdText = (micro: number) => `$${(Math.max(0, micro) / 1_000_000).toFixed(2)}`;

/** What a member sees about its allowance (before and after every review, and at GET /team/allowance). */
function teamView(cfg: ReturnType<typeof teamConfig>, member: string, memberSpent = 0, teamSpent = 0, groupSpent = 0) {
  const memberLeft = Math.max(0, memberBudget(cfg, member) - memberSpent);
  const teamLeft = Math.max(0, cfg.teamMicro - teamSpent);
  const g = cfg.groups.get(member);
  const groupLeft = g ? Math.max(0, g.micro - groupSpent) : Infinity;
  return {
    funding: "team",
    member,
    member_daily: usdText(memberBudget(cfg, member)),
    member_spent_today: usdText(memberSpent),
    member_left_today: usdText(memberLeft),
    team_daily: usdText(cfg.teamMicro),
    team_spent_today: usdText(teamSpent),
    team_left_today: usdText(teamLeft),
    ...(g ? { group: g.name, group_total: usdText(g.micro), group_spent: usdText(groupSpent), group_left: usdText(groupLeft) } : {}),
    usable_now: usdText(Math.min(memberLeft, teamLeft, groupLeft)),
    resets: g ? "member and team budgets at 00:00 UTC; the group pool doesn't reset" : "00:00 UTC",
  };
}

/** Constant-time comparison of a presented token with the configured one (at least 32 characters). */
async function sameToken(want: string | undefined, got: string | undefined): Promise<boolean> {
  const w = want?.trim();
  if (!w || w.length < 32 || !got) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(got.trim())), crypto.subtle.digest("SHA-256", enc.encode(w))]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** The route without the /team prefix, so the review guards pick the same tier for both. */
const routePath = (c: any): string => String(c.req.path).replace(/^\/team(?=\/)/, "");

async function teamAuth(c: any, next: any) {
  if (!c.env.TEAM_TOKEN) return err(404, "Not found. GET / for how to use this service.");
  // Reviews are POST only and the allowance is GET only, so nothing is reserved for a request that can't be served.
  const want = routePath(c) === "/team/allowance" || c.req.path === "/team/allowance" ? "GET" : "POST";
  if (c.req.method !== want) return err(405, `Use ${want}.`);
  // The token may arrive as x-team-token, or as "Authorization: Bearer <token>" (the default shape of a cloud
  // environment's network secret). The answer says which arrived, never the value.
  const viaHeader = c.req.header("x-team-token");
  const auth = c.req.header("authorization") ?? "";
  const viaBearer = /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "") : undefined;
  const ok = (await sameToken(c.env.TEAM_TOKEN, viaHeader)) || (await sameToken(c.env.TEAM_TOKEN, viaBearer));
  if (!ok) {
    const sent = [viaHeader ? "x-team-token" : "", viaBearer ? "Authorization: Bearer" : auth ? "Authorization (not Bearer)" : ""].filter(Boolean);
    return err(401, sent.length ? `A team token arrived (${sent.join(" and ")}) but it doesn't match the service's TEAM_TOKEN.` : "No team token arrived: send it as x-team-token or as Authorization: Bearer.");
  }
  const member = String(c.req.header("x-team-member") ?? "").trim();
  if (!teamConfig(c.env).members.includes(member)) return err(403, "x-team-member must be one of the team's members (TEAM_MEMBERS).");
  c.set("team", { member } as TeamCaller);
  return next();
}

/** After the review guard (input checked, panel drawn, slots taken) and before the review runs: reserve the price in
 * the member's and the team's budgets. A failed or refused review gives it back. The response carries what's left. */
async function teamBudget(c: any, next: any) {
  const team = c.get("team") as TeamCaller;
  const g = c.get("review") as { tier: string; band?: string; cost_micro?: number } | undefined;
  const cfg = teamConfig(c.env);
  if (!g || !c.env.LEDGER) return err(503, "Sealed review is temporarily unavailable. Nothing was used.");
  const prices: Record<string, string> = { ...reviewPrices(c.env), ...multiPrices(c.env) };
  // review-3 naming one model priced above Opus costs the allowance its plus price, as it would a wallet.
  // The single review at medium or high effort costs that level's price (review.ts effortBand), as it would a wallet.
  const cost = typeof (g as any).cost_micro === "number" ? (g as any).cost_micro : priceMicro(
    g.tier === "review-3" && g.band === "plus"
      ? reviewPlusPrice(c.env)
      : isMulti5Tier(g.tier)
        ? multi5Price(c.env, g.tier)
        : g.tier === "review" && (g.band === "medium" || g.band === "high")
          ? reviewEffortPrice(c.env, g.band)
          : (MULTI_TIERS as string[]).includes(g.tier)
            ? multiBandPrice(c.env, g.tier as MultiTier, g.band)
            : prices[g.tier],
  );
  const statName = `team_${team.member.toLowerCase().replace(/[^a-z0-9]/g, "-")}`;
  let q: any;
  try {
    const pool = cfg.groups.get(team.member);
    // If this times out after the ledger applied it, the review stays counted (there's no token to release): the
    // safe side for a budget.
    q = await ledgerJson(c.env, undefined, "team", { member: team.member, cost_micro: cost, member_budget_micro: memberBudget(cfg, team.member), team_budget_micro: cfg.teamMicro, ...(pool ? { group: pool.name, group_budget_micro: pool.micro } : {}) }, true);
  } catch (e: any) {
    await recordEvent(c.env, "ledger_error", `team: ${String(e?.message ?? e)}`);
    // A timeout may come after the ledger applied the reservation, so don't promise nothing was counted (3.0's point).
    return err(503, "The team allowance can't be checked right now. The review didn't run, but this attempt may have been counted against the allowance; check GET /team/allowance before trying again.");
  }
  if (q.__status === 429) {
    stat(c, `${statName}_refused`);
    const view: any = teamView(cfg, team.member, q.member_spent_micro, q.team_spent_micro, q.group_spent_micro);
    const why =
      q.reason === "group"
        ? `your group's pool (${view.group_left} left of ${view.group_total}; it doesn't reset)`
        : `${q.reason === "member" ? "your" : "the team's"} allowance today (${q.reason === "member" ? view.member_left_today : view.team_left_today} left; it resets at 00:00 UTC)`;
    return c.json({ error: `This ${g.tier} (${usdText(cost)}) doesn't fit ${why}. Nothing was used.`, team: view }, 429);
  }
  // Fail closed: no reservation token means nothing was reserved, so the review doesn't run.
  if (typeof q?.token !== "string") return err(503, "The team allowance can't be checked right now. Nothing was used; try again in a minute.");
  const release = async () => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await ledgerJson(c.env, undefined, "team", { release_token: q.token });
        return;
      } catch (e: any) {
        if (attempt === 2) await recordEvent(c.env, "ledger_error", `team release: ${String(e?.message ?? e)}`);
      }
    }
  };
  try {
    await next();
  } catch (e) {
    // Anything thrown past Hono's error handling: the review didn't finish, so it isn't counted.
    await release();
    stat(c, `${statName}_failed`);
    throw e;
  }
  const status = c.res?.status ?? 500;
  if (status >= 400) {
    // The review didn't happen or failed: it isn't counted.
    await release();
    stat(c, `${statName}_failed`);
    return;
  }
  stat(c, `${statName}_ok`);
  const body: any = await c.res.clone().json().catch(() => null);
  if (body && typeof body === "object") {
    // Keep the handler's headers, except the length, which changes.
    const headers = new Headers(c.res.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    c.res = undefined; // so Hono doesn't merge the old response's headers in again
    c.res = new Response(JSON.stringify({ ...body, team: teamView(cfg, team.member, q.member_spent_micro, q.team_spent_micro, q.group_spent_micro) }), { status, headers });
  }
}

// ---------- free sealed review (the operator pays; small daily allowance) ----------

/** Free reviews: a few per address per UTC day, inside one daily budget across everyone (counted at list price).
 * Off unless FREE_REVIEW_DAILY_BUDGET_USD is set above 0. */
function freeReviewConfig(env: Env, pool: "" | "ext" = "") {
  const usd = Number(String((pool ? env.EXT_FREE_DAILY_BUDGET_USD : env.FREE_REVIEW_DAILY_BUDGET_USD) ?? "").trim() || 0);
  const whole = (v: string | undefined, d: number) => {
    const n = Number(String(v ?? "").trim());
    return String(v ?? "").trim() !== "" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : d;
  };
  return {
    budgetMicro: Number.isFinite(usd) && usd > 0 ? Math.round(usd * 1_000_000) : 0,
    perCaller: (pool
      ? { review: whole(env.EXT_FREE_REVIEWS_PER_DAY, 3), "review-3": whole(env.EXT_FREE_REVIEW3_PER_DAY, 1) }
      : { review: whole(env.FREE_REVIEWS_PER_DAY, 3), "review-3": whole(env.FREE_REVIEW3_PER_DAY, 1) }) as Record<FreeReviewTier, number>,
  };
}

/** "3 single-reviewer and 1 review-3" for the landing page and llms.txt, or "" when free reviews are off. */
function freeReviewsLabel(env: Env) {
  const cfg = freeReviewConfig(env);
  return cfg.budgetMicro ? `${cfg.perCaller.review} single-reviewer and ${cfg.perCaller["review-3"]} review-3` : "";
}

/** What /reviewers, / and llms.txt say about free reviews. */
function freeReviewInfo(env: Env) {
  const cfg = freeReviewConfig(env);
  if (!cfg.budgetMicro) return { available: false };
  return {
    available: true,
    how: "POST /free/review or /free/review-3 with the same body as the paid routes (panel and preset included; a preset's suggested panel isn't taken on free reviews). No wallet or payment.",
    single_review_takes: allowedModels(env).filter((m) => freeReviewTakes(env, m) && (newModelsOpen(env) || !isNewModel(env, m))),
    reviewers: `A free single review takes its usual reviewer (${reviewModels("review", env)[0]}) or one you name that costs no more than it that day (single_review_takes lists them now); "rotate" draws from those. A free review-3 takes any panel without a model priced above Opus's.`,
    per_address_per_day: cfg.perCaller,
    shared_daily_limit: "One daily budget covers everyone's free reviews; once it's used up, free reviews pause until 00:00 UTC.",
    receipts: 'Signed like paid ones, with "funding": "free" and no payer.',
    failures: "If a reviewer fails or the service is busy, your free review isn't used.",
  };
}

const FREE_PAID_HINT = "Paid reviews (POST /review or /review-3 with x402) have no daily allowance.";

/** ext: a review sent by the hosted MCP server (ChatGPT) on behalf of one of its users, with its own budget. */
async function handleFreeReview(c: any, tier: FreeReviewTier, ext?: { caller: string }) {
  const pool = ext ? "ext" : "";
  const p = ext ? "ext_" : "free_"; // usage-count prefix
  const t = tier.replace("-", "");
  const cfg = freeReviewConfig(c.env, pool);
  if (!cfg.budgetMicro || !cfg.perCaller[tier]) return err(503, `Free reviews aren't available right now. ${FREE_PAID_HINT}`);
  if (await paidPausedNow(c.env)) return err(503, PAUSED_MSG);
  if (await reviewsPausedNow(c.env)) return err(503, REVIEWS_PAUSED_MSG);
  const t0 = Date.now();
  const body = await c.req.json().catch(() => null);
  // A preset's focus and criteria apply on free reviews too; its suggested panel doesn't (the tier's default is kept).
  const v = validateReview(body, tier, { presetPanel: false });
  if (!v.ok) {
    stat(c, `${p}bad_input`);
    return err(400, `${v.error} Your free review wasn't used.`);
  }
  // No brief when prejudge is absent or falsy (null, false, 0, ""), as before the pre-judge; anything else is checked.
  if (body?.prejudge) {
    if (body.preset !== undefined) {
      stat(c, `${p}bad_input`);
      return err(400, `${PREJUDGE_WITH_PRESET} Your free review wasn't used.`);
    }
    const pj = await checkPrejudge(body.prejudge, v.value, c.env.PUBLIC_KEY, c.env.NETWORK ?? "");
    if (!pj.ok) {
      stat(c, `${p}bad_input`);
      return err(400, `${pj.error} Your free review wasn't used.`);
    }
    v.value.prejudge = pj.use;
  }
  let commitment;
  try {
    commitment = await reviewCommitment(tier, c.env, v.value.panel, undefined, reviewInputChars(v.value), Date.now(), { preset: !!v.value.preset, free: true }, v.value.prejudge ? [v.value.prejudge.writer] : []);
    // Free reviews never take a model priced above Opus (that's review-3's plus price, paid only).
    // Checked on the named models themselves, whatever the free tier (found by the review-3 of Nov 28, part B).
    if (namedModels(v.value.panel).some((m) => isStrongerModel(m))) throw new Error("Free reviews don't take models priced above Opus's (GET /reviewers lists them as stronger_models): they're on paid review-3 at its plus price.");
  } catch (e: any) {
    stat(c, `${p}bad_input`);
    return err(400, `${String(e?.message ?? e)} Your free review wasn't used.`);
  }
  if (missingReviewKey(c.env, commitment.models)) return err(503, "Sealed review is temporarily unavailable. Your free review wasn't used.");
  const consent = consentCheck(c, body, mayRead(commitment), "Your free review wasn't used.");
  if (consent) return consent;
  c.set("consent", consentTag(c, body));
  // Not for ext: those requests come from the hosted MCP server's own location, not the person's. A legal pause
  // (PLAN 0.4, R1) applies to them all the same.
  if (!ext) {
    const region = regionCheck(c, commitment.models, "Your free review wasn't used.", true);
    if (region) return region;
  } else {
    const legal = legalPause(c);
    if (legal) return legal;
  }
  const secret = await screenIntake(c, { task: v.value.task, output: v.value.output, title: v.value.title, criteria: v.value.criteria }, "Your free review wasn't used.", body?.allow_secrets === true);
  if (secret) return secret;
  const caller = ext ? ext.caller : await callerHash(c);
  if (!caller || !c.env.LEDGER) return err(503, "Free reviews aren't available from here. " + FREE_PAID_HINT);
  // Quick capacity check first, so a full pool doesn't use anyone's allowance.
  const b = await quickBusy(c.env, commitment.models);
  if (b) {
    stat(c, `${p}busy`);
    return busy(b.retryAfter, "the AI reviewers are at capacity. Your free review wasn't used.");
  }

  let q: any;
  try {
    q = await ledgerJson(c.env, undefined, "free-review", { caller, tier, cost_micro: priceMicro(reviewPrices(c.env)[tier]), budget_micro: cfg.budgetMicro, per_caller: cfg.perCaller[tier], ...(pool ? { pool } : {}) }, true);
  } catch (e: any) {
    await recordEvent(c.env, "ledger_error", `free-review: ${String(e?.message ?? e)}`);
    return err(503, "Free reviews are temporarily unavailable (their limits can't be checked right now). Your free review wasn't used; try again in a minute.");
  }
  if (q.__status === 429) {
    stat(c, q.reason === "per_caller" ? `${p}refused_caller` : `${p}refused_budget`);
    const which = tier === "review-3" ? "review-3" : "single-reviewer";
    return err(
      429,
      q.reason === "per_caller"
        ? `You've used today's free ${which} reviews (${q.limit} per day ${ext ? "per user" : "from one address"}). They reset at 00:00 UTC. ${FREE_PAID_HINT}`
        : `Today's free reviews are used up for everyone. They reset at 00:00 UTC. ${FREE_PAID_HINT}`,
    );
  }
  const token: string = q.token;
  // Give the person's review back. refundBudget only when no reviewer was called, so nothing can have been spent.
  let released = false;
  const release = async (refundBudget: boolean) => {
    if (released) return;
    released = true;
    // Tried twice: a give-back that never lands would cost the person a review they didn't get.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await ledgerJson(c.env, undefined, "free-review", { release_token: token, refund_budget: refundBudget });
        return;
      } catch (e: any) {
        if (attempt === 2) await recordEvent(c.env, "ledger_error", `free-review release: ${String(e?.message ?? e)}`);
      }
    }
  };

  let settled: PromiseSettledResult<any>[];
  let lease: SlotLease;
  const input = v.value;
  const started = Date.now();
  let called = false; // set once any reviewer may have been called (and cost money)
  try {
    const slots = await acquireSlots(c.env, commitment.models, { leaseMs: REVIEWER_BUDGET_MS + 30_000, waitMs: GATE_MAX_WAIT_MS });
    if (!slots.ok) {
      await release(true);
      stat(c, `${p}busy`);
      return busy(slots.retryAfter, `${busyWhat(slots.reason)} Your free review wasn't used.`);
    }
    lease = slots.lease;
    try {
      // The same time budget as a paid review (there's no payment window to respect here).
      const budgetMs = reviewBudget({ budgetMs: REVIEWER_BUDGET_MS, elapsedMs: started - t0 });
      if (budgetMs === null) {
        await release(true);
        return busy(10, "not enough time was left for a full review. Your free review wasn't used.");
      }
      called = true;
      settled = await runReviewers(c, commitment, input, lease, budgetMs);
    } finally {
      await lease.release();
    }
  } catch (e: any) {
    // Anything unexpected after the reservation: the person keeps their review. The budget is refunded only if
    // no reviewer was called yet.
    await release(!called);
    throw e;
  }
  const failed = settled.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  if (failed) {
    const msg = String(failed.reason?.message ?? failed.reason);
    console.error(`free review ${tier} failed after ${Date.now() - started}ms: ${failureKind(msg)}`);
    // The person gets their review back. The budget is refunded only when a provider's account limit stopped a
    // single-reviewer review (the provider refused, so nothing was spent). In a review-3 the other reviewers may
    // already have answered and cost money, so the budget keeps the reservation.
    await release(lease.capHit() && commitment.models.length === 1);
    stat(c, `${p}failed`);
    if (lease.capHit()) return busy(600, "the AI provider's account limit was reached; reviews resume when it's lifted. Your free review wasn't used.");
    return err(502, `A reviewer didn't return a usable verdict (${msg.slice(0, 200)}). Your free review wasn't used; try again.`);
  }
  const votes = settled.map((r) => (r as PromiseFulfilledResult<any>).value);
  stat(c, `${p}ok_${t}`);
  console.log(`free review ${tier} ok in ${Date.now() - started}ms: ${votes.map((x) => `${x.model}=${x.verdict}`).join(" ")}`);
  const payload = await reviewPayload({ tier, input, commitment, votes, network: c.env.NETWORK, id: randomToken(12), funding: "free", consent_version: consentRecorded(c) });
  const receipt = await signReceipt(payload, c.env.SIGNING_KEY, c.env.PUBLIC_KEY);
  return c.json({
    review_id: payload.review_id,
    tier,
    result: payload.result,
    votes,
    receipt,
    free: { used_today: q.used, per_day: q.limit, left_today: Math.max(0, q.limit - q.used) },
    note: "A free review (the receipt says funding: free). Save the receipt with the task and output: anyone holding all three can check the signature and that task_sha256 and output_sha256 match. The service keeps no copy of the review; the receipt you hold is the only record. It is not a guarantee the output is correct.",
  });
}

app.post("/free/review", (c) => handleFreeReview(c, "review"));
app.post("/free/review-3", (c) => handleFreeReview(c, "review-3"));

// ---------- the pre-judge (prejudge.ts): a free brief from the customer's question, before anything is judged ----------

async function handlePrejudge(c: any) {
  const cfg = prejudgeConfig(c.env);
  // Model ids, never secrets: a typo here turns the pre-judge off, so the operator's logs say why (fresh read N4).
  if (cfg.unknownWriters.length) console.error(`prejudge: PREJUDGE_WRITERS names models the service doesn't know, left out: ${cfg.unknownWriters.join(", ")}`);
  const free = freeReviewConfig(c.env);
  if (!cfg.enabled || !free.budgetMicro) return err(503, "The pre-judge isn't available right now. You can send a review without a brief.");
  if (await paidPausedNow(c.env)) return err(503, PAUSED_MSG);
  if (await reviewsPausedNow(c.env)) return err(503, REVIEWS_PAUSED_MSG);
  const body = await c.req.json().catch(() => null);
  const v = validatePrejudge(body);
  if (!v.ok) {
    stat(c, "prejudge_bad_input");
    return err(400, `${v.error} Your pre-judge wasn't used.`);
  }
  const w = chooseWriter(cfg.writers, v.value.writer);
  if (!w.ok) {
    stat(c, "prejudge_bad_input");
    return err(400, `${w.error} Your pre-judge wasn't used.`);
  }
  const writer = w.writer;
  if (missingReviewKey(c.env, [writer])) return err(503, "The pre-judge is temporarily unavailable. Your pre-judge wasn't used.");
  // The consent step, before the allowance and the writer's call (consent.ts): the question goes to the writer's
  // company. With no writer named, one is drawn again at the next call, so the notice names every writer's.
  const consent = consentCheck(c, body, v.value.writer !== undefined ? [writer] : cfg.writers, "Your pre-judge wasn't used.");
  if (consent) return consent;
  c.set("consent", consentTag(c, body));
  const region = regionCheck(c, [writer], "Your pre-judge wasn't used.", true);
  if (region) return region;
  const secret = await screenIntake(c, { question: v.value.question }, "Your pre-judge wasn't used.", body?.allow_secrets === true);
  if (secret) return secret;
  const caller = await callerHash(c);
  if (!caller || !c.env.LEDGER) return err(503, "The pre-judge isn't available from here. You can send a review without a brief.");
  const b = await quickBusy(c.env, [writer]);
  if (b) {
    stat(c, "prejudge_busy");
    return busy(b.retryAfter, "the pre-judge's writer is at capacity. Your pre-judge wasn't used.");
  }
  let q: any;
  try {
    q = await ledgerJson(c.env, undefined, "free-review", { caller, tier: "prejudge", cost_micro: cfg.costMicro, budget_micro: free.budgetMicro, per_caller: cfg.perDay }, true);
  } catch (e: any) {
    await recordEvent(c.env, "ledger_error", `prejudge: ${String(e?.message ?? e)}`);
    return err(503, "The pre-judge is temporarily unavailable (its limits can't be checked right now). Your pre-judge wasn't used; try again in a minute.");
  }
  if (q.__status === 429) {
    stat(c, q.reason === "per_caller" ? "prejudge_refused_caller" : "prejudge_refused_budget");
    return err(
      429,
      q.reason === "per_caller"
        ? `You've used today's free pre-judges (${q.limit} per day from one address). They reset at 00:00 UTC, and a paid review that uses a brief gives one back. You can send a review without a brief.`
        : "Today's free allowance is used up for everyone (the pre-judge shares the free reviews' budget). It resets at 00:00 UTC. You can send a review without a brief.",
    );
  }
  const token: string = q.token;
  let released = false;
  const release = async (refundBudget: boolean) => {
    if (released) return;
    released = true;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await ledgerJson(c.env, undefined, "free-review", { release_token: token, refund_budget: refundBudget });
        return;
      } catch (e: any) {
        if (attempt === 2) await recordEvent(c.env, "ledger_error", `prejudge release: ${String(e?.message ?? e)}`);
      }
    }
  };
  let lease: SlotLease;
  let called = false; // set once the writer may have been called (and cost money)
  let settled: PromiseSettledResult<any>;
  const started = Date.now();
  // What each try did (runOneReviewer's onCall): an answer (usable or not), a cut-off, a timeout, or a provider error;
  // and whether the provider said our own account was refused (onAccountProblem).
  const tries: { outcome: string; status?: number }[] = [];
  const accountTrouble = new Set<AccountProblem>(); // typed, so "account" below can't drift from providers.ts
  try {
    const slots = await acquireSlots(c.env, [writer], { leaseMs: PREJUDGE_BUDGET_MS + 30_000, waitMs: GATE_MAX_WAIT_MS });
    if (!slots.ok) {
      await release(true);
      stat(c, "prejudge_busy");
      return busy(slots.retryAfter, `${busyWhat(slots.reason)} Your pre-judge wasn't used.`);
    }
    lease = slots.lease;
    try {
      called = true;
      const fake = fakeAiConfig(c.env, { mix: c.req.header("x-test-fake-mix"), delay: c.req.header("x-test-fake-delay") });
      const keys = { ANTHROPIC_API_KEY: c.env.ANTHROPIC_API_KEY, OPENROUTER_API_KEY: c.env.OPENROUTER_API_KEY, fake };
      [settled] = await Promise.allSettled([
        runOneReviewer(keys, writer, 1, { task: v.value.question, output: "" }, PREJUDGE_CALL_TIMEOUT_MS, {
          budgetMs: PREJUDGE_BUDGET_MS,
          how: prejudgeHow(v.value.question),
          observe: (o) => lease.observe(0, o),
          onCutOff: (cut) => void inBackground(c, recordCutOff(c.env, cut)),
          onAccountProblem: (who, problem) => {
            accountTrouble.add(problem);
            void inBackground(c, recordAccountProblem(c.env, who, problem));
          },
          // Counts and the model only: the first real-cost figures for any route (ADDENDUM-2, point 6). Never the question.
          onCall: (call) => {
            tries.push({ outcome: call.outcome, ...(call.status !== undefined ? { status: call.status } : {}) });
            console.log(JSON.stringify({ prejudge_call: call }));
          },
        }),
      ]);
    } finally {
      await lease.release();
    }
  } catch (e: any) {
    await release(!called);
    throw e;
  }
  if (settled.status === "rejected") {
    const msg = String(settled.reason?.message ?? settled.reason);
    // Whose failure was it? The use comes back only for the provider's (or ours), capped per caller below; an answer
    // the parser refused, a cut-off answer, or a refusal the question can cause counts it (F1, N1).
    // An error status the question can't cause: busy (429), the provider's own failure (5xx), our account or key
    // refused (401, a 400 or 403 the provider worded as an account problem), our model id unknown (404). A moderation
    // 403, a region refusal or another 4xx can follow from the question.
    const providerError = (x: { outcome: string; status?: number }) =>
      x.outcome === "error" && x.status !== undefined && (x.status === 429 || x.status >= 500 || x.status === 401 || x.status === 404 || ((x.status === 400 || x.status === 403) && accountTrouble.has("account")));
    const byQuestion = (x: { outcome: string; status?: number }) => x.outcome === "answered" || x.outcome === "cut_off" || (x.outcome === "error" && !providerError(x));
    const cause = tries.some((x) => x.outcome === "answered" || x.outcome === "cut_off") ? "answer" : tries.some(byQuestion) ? "refused" : tries.some((x) => x.outcome === "timeout") ? "slow" : "provider";
    // The budget comes back only when no try got further than an error status: nothing was written, nothing billed.
    const nothingWritten = tries.length > 0 && tries.every(providerError);
    let giveBack = lease.capHit();
    let capped = false;
    if (!giveBack && (cause === "provider" || cause === "slow")) {
      // At most PREJUDGE_GIVEBACKS_PER_DAY per caller per UTC day (the ledger's own count for them, costing nothing):
      // a failure classed wrongly can't become a loop. If it can't be counted, the use counts.
      const g = await ledgerJson(c.env, undefined, "free-review", { caller, tier: "prejudge-retry", cost_micro: 0, budget_micro: free.budgetMicro, per_caller: cfg.givebacksPerDay }, true).catch(() => null);
      giveBack = !!g && g.__status !== 429 && typeof g.token === "string";
      capped = !giveBack;
    }
    const kinds = tries.map((x) => (x.status !== undefined ? `${x.outcome} ${x.status}` : x.outcome)).join(", ") || "no call";
    // Kinds only: the provider's or the parser's words can quote the question (F5).
    console.error(`prejudge failed after ${Date.now() - started}ms: ${kinds}; the use ${giveBack ? "given back" : "counted"}${capped ? " (today's give-backs used)" : ""}`);
    if (giveBack) await release(lease.capHit() || nothingWritten);
    stat(c, giveBack ? "prejudge_failed" : capped ? "prejudge_failed_counted" : "prejudge_unusable");
    if (lease.capHit()) return busy(600, "the AI provider's account limit was reached; the pre-judge resumes when it's lifted. Your pre-judge wasn't used.");
    const after = "or send your review without a brief.";
    if (giveBack)
      return err(502, `The pre-judge's writer ${cause === "slow" ? "took too long (its AI provider was slow)" : "couldn't be reached (its AI provider failed or was busy)"}. Your pre-judge wasn't used; try again in a minute, ${after}`);
    if (capped)
      return err(502, `The pre-judge's writer ${cause === "slow" ? "took too long" : "couldn't be reached"} again, and today's ${cfg.givebacksPerDay} failed pre-judges given back to your address are used, so this one counts. Try again later, ${after}`);
    if (cause === "refused")
      return err(502, `The writer's AI provider refused the request (${tries.filter(byQuestion).map((x) => x.status).join(", ")}), which the question can cause (its moderation, for example). This counts as one of today's free pre-judges; change the question, ${after}`);
    return err(502, `The pre-judge's writer answered, but its brief couldn't be used (${msg.slice(0, 200)}). This counts as one of today's free pre-judges; a shorter or simpler question usually works, ${after}`);
  }
  const vote: any = settled.value;
  const draft: PrejudgeDraft = { task: vote.task, ...(vote.criteria ? { criteria: vote.criteria } : {}), changes: vote.changes, please_confirm: vote.please_confirm };
  stat(c, "prejudge_ok");
  console.log(`prejudge ok in ${Date.now() - started}ms: ${writer}`);
  const payload = await prejudgePayload({ id: randomToken(12), writer, ...(vote.model_reported ? { writerReported: String(vote.model_reported) } : {}), question: v.value.question, draft, network: c.env.NETWORK, allowanceRef: token, consentVersion: consentRecorded(c) });
  const receipt = await signReceipt(payload, c.env.SIGNING_KEY, c.env.PUBLIC_KEY);
  const sameAsWriter = allowedModels(c.env).filter((m) => m !== writer && sameModel(m, writer)); // other names its model answers to
  return c.json({
    prejudge_id: payload.prejudge_id,
    brief: { task: draft.task, ...(draft.criteria ? { criteria: draft.criteria } : {}) },
    changes: draft.changes,
    please_confirm: draft.please_confirm,
    saw: "your question only, not the work",
    writer,
    ...(vote.model_reported ? { writer_reported: vote.model_reported } : {}),
    question_sha256: payload.question_sha256,
    brief_sha256: payload.brief_sha256,
    receipt,
    free: { used_today: q.used, per_day: q.limit, left_today: Math.max(0, q.limit - q.used) },
    next: `Read the brief, the changes and what to confirm. If it says what you meant, send its task and criteria unchanged as your review's task and criteria, with this receipt as prejudge (POST /review, /review-3, /free/review or /free/review-3; the multi-part tiers don't take a brief). The writer, ${writer}, can't sit on that review's panel${sameAsWriter.length ? `, and neither can ${sameAsWriter.join(", ")}, which the same model answers` : ""}: if the default panel holds ${sameAsWriter.length ? "one of them" : "it"}, name a panel without it, or use "rotate". If the brief isn't what you meant, change your question and ask again, or send your review without a brief.`,
  });
}

app.post("/prejudge", handlePrejudge);

// ---------- internal: free reviews sent by the hosted MCP server (ChatGPT) ----------
// Every ChatGPT request comes from OpenAI's addresses, so the hosted server passes its own anonymous id for the
// person (ChatGPT's "openai/subject") in x-caller-id, proven by the shared INTERNAL_TOKEN secret. Its reviews use a
// separate budget (EXT_FREE_DAILY_BUDGET_USD) and allowance. 404 unless INTERNAL_TOKEN is set.

async function internalOk(env: Env, header: string | undefined): Promise<boolean> {
  const want = env.INTERNAL_TOKEN?.trim();
  if (!want || want.length < 32 || !header) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(header.trim())), crypto.subtle.digest("SHA-256", enc.encode(want))]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** The hosted server's id for one of its users, as a daily-salted one-way hash (like callerHash for IPs). Users
 * without an id share one allowance. */
async function extCallerHash(c: any): Promise<string> {
  const raw = String(c.req.header("x-caller-id") ?? "").trim();
  const id = /^[\x20-\x7e]{1,200}$/.test(raw) ? raw : "anonymous";
  const day = new Date().toISOString().slice(0, 10);
  return `ext:${(await sha256Hex(`${c.env.SIGNING_KEY || "demo"}|${day}|ext|${id}`)).slice(0, 20)}`;
}

async function handleInternalFree(c: any, tier: FreeReviewTier) {
  if (!c.env.INTERNAL_TOKEN) return err(404, "Not found. GET / for how to use this service.");
  if (!(await internalOk(c.env, c.req.header("x-internal-auth")))) return err(401, "Wrong or missing internal token.");
  return handleFreeReview(c, tier, { caller: await extCallerHash(c) });
}

app.post("/internal/free/review", (c) => handleInternalFree(c, "review"));
app.post("/internal/free/review-3", (c) => handleInternalFree(c, "review-3"));

// What a review will use, published so an agent can check before paying (free).
// The consent notice (consent.ts) for every model the service may use; a 428 answer gives the one for that call's panel.
app.get("/consent", (c) => c.json({ required: consentRequired(c.env), ...notice([...new Set([...allowedModels(c.env), ...judgeAllowed(c.env), ...openDearTiers(c.env).flatMap((t) => reviewModels(t, c.env as any))])]) }, 200, { "cache-control": "no-store" }));

app.get("/reviewers", async (c) => {
  const rp = reviewPrices(c.env);
  return c.json({
    tiers: {
      review: { price: rp.review, effort: reviewEffortInfo(c.env), ...(await reviewCommitment("review", c.env)) },
      "review-3": { price: rp["review-3"], price_with_one_stronger_model: reviewPlusPrice(c.env), ...(await reviewCommitment("review-3", c.env)), note: "A request may name one model priced above Opus's (stronger_models lists them today) at price_with_one_stronger_model; the 402 states it before payment. Two or more are refused before payment: that's review-3-pro. Free reviews take none." },
      "review-3-pro": { price: rp["review-3-pro"], open: reviewProOpen(c.env), ...(await reviewCommitment("review-3-pro", c.env)), note: (reviewProOpen(c.env) ? "" : "Not open yet: the service is testing it first, and POST /review-3-pro is refused (nothing charged). ") + "The top models from three companies, for code and high-stakes work; a verdict needs 2 of 3, else split. Paid only, no free allowance. Name three models (one per company), take this default, or ask for \"rotate\": three companies drawn at random from model_pool, these three and the opt-in models." },
      "review-5": { price: rp["review-5"], open: review5Open(c.env), ...(await reviewCommitment("review-5", c.env)), note: (review5Open(c.env) ? "" : "Not open yet: the service is testing it first, and POST /review-5 is refused (nothing charged). ") + "Five reviewers from five companies; a verdict needs 3 of 5, else split. Paid only, no free allowance. Name five models (one per company), take this default, or ask for \"rotate\": five companies drawn at random from model_pool, these five and the opt-in models, one model each (the receipt lists the pool it drew from)." },
      // Team-only until the probe (multipart.ts MULTI5_TIERS): listed so an agent can see what's coming, refused if called.
      "review-5x3": { price: multi5Price(c.env, "review-5x3"), open: false, pieces: MULTI5_PIECES, models: reviewModels("review-5", c.env as any), decision_rule: "majority", note: "Not open yet: the service is testing it with its own team first, and POST /review-5x3 is refused (nothing charged). Three pieces of up to 12,000 characters each, every piece read by review-5's five reviewers. A team review on this tier or review-5x3-max may take up to 600 seconds: each reviewer gets one long try, so one slow reviewer can hold the whole review that long." },
      "review-5x3-max": { price: multi5Price(c.env, "review-5x3-max"), open: false, pieces: MULTI5_PIECES, models: reviewModels("review-5", c.env as any), decision_rule: "majority", efforts: Object.fromEntries(reviewModels("review-5", c.env as any).map((m) => [m, multi5MaxEffort(m)])), note: "Not open yet, as review-5x3: the same five, each at the highest effort this service offers it." },
    },
    how: `POST ${openReviewTiers(c.env).map((t) => `/${t}`).join(" or ")} (x402 paid, one agent) with {task, output, title?, criteria?, panel?, preset?, effort? (POST /review only: tiers.review.effort)}. Returns result, votes and a signed receipt. If a reviewer fails, the request fails and nothing is charged.`,
    free: freeReviewInfo(c.env),
    presets: await presetsInfo(),
    // Only once it's switched on, so the page stays as it was until then (judge-no-claude.test.ts R5's snapshot).
    ...(prejudgeConfig(c.env).enabled && freeReviewConfig(c.env).budgetMicro ? { prejudge: prejudgeInfo(c.env, true) } : {}),
    verdicts: REVIEW_VERDICTS,
    model_pool: modelPool(c.env),
    opt_in_models: optInModels(c.env),
    opt_in_note: OPT_IN_NOTE,
    new_models: newModels(c.env),
    new_models_open: newModelsOpen(c.env),
    // Models priced above Opus's today: review-3 takes one at its plus price (review.ts isStrongerModel).
    stronger_models: [...new Set([...allowedModels(c.env), ...reviewModels("review-3-pro", c.env as any), ...reviewModels("review-5", c.env as any)])].filter((m) => isStrongerModel(m) && !heldFromReview3(m, false)),
    consent: { required: consentRequired(c.env), version: NOTICE_VERSION, notice: "GET /consent", how: 'Send "consent": "<version>" in the JSON body (or the X-Consent header) on every call that sends text to a model, once the person you work for has agreed to the notice.' },
    new_models_note: NEW_MODELS_NOTE,
    choosing_the_reviewers: PANEL_CHOICE_HELP.replace("on POST /matches (compare-2, compare-3)", "in the review request (review: 1 model, review-3: 3 with at most one priced above Opus, review-3-pro: 3, review-5: 5 from five companies)").replace(/; compare-3 only: .*? majority\./, "."),
    how_votes_combine: "review: the single reviewer's verdict. review-3: a verdict with 2 or more of the 3 votes wins, and cannot_assess counts as a vote like any other (pass+pass+cannot_assess = pass; pass+cannot_assess+cannot_assess = cannot_assess; pass+fail+cannot_assess = split). Otherwise the result is split. review-3-pro: the same as review-3. review-5: a verdict with 3 or more of the 5 votes wins, cannot_assess counting the same way (pass+pass+pass+fail+fail = pass; pass+pass+needs_changes+needs_changes+fail = split). On review-5, review-5x3 and review-5x3-max, if one of the five gives no answer the review still counts: that reviewer's entry is cannot_assess with answered: false and the reason, and 3 of the 5 entries must still agree. Reviewers run in parallel and never see each other's verdicts.",
    writing_the_task: "task is what the work was supposed to do: the instructions or spec the agent was given, with its requirements (for example \"Write a function that retries a request up to 4 times, waiting 1-8 s between tries, and never runs longer than 240 s\"). It is not a message to the reviewers. Phrased as \"check this output for X\", a reviewer may judge whether the output IS a check for X, and fail it. Put any claims you want verified into the task as requirements.",
    what_a_receipt_proves: "That these models gave these verdicts about this exact task and output. The paying agent chose both the task and the output, so a receiver should check the task is the one it actually asked for. A review is one sample (re-running can differ), reviewers see only the text (no tools, web or code execution), and it is not a guarantee of correctness.",
    hashing: "task_sha256 and output_sha256 are sha256 of the exact UTF-8 text sent, with no trimming or normalization. Inputs over the limits are refused, never truncated.",
    reviewer_text: "Each vote keeps up to 300 characters of each issue and 2,000 of the reasoning. The service cuts a longer one, and a text it cut ends with \u2026 (U+2026), so a cut is never silent.",
    timeouts: `Each reviewer call is limited to 100 seconds (Claude Opus gets ${CLAUDE_REVIEWER_SETTINGS["claude-opus-5-5"].callTimeoutMs / 1000}; the slower thinking models, Claude Fable, GPT-6 Astra, Gemini 4 Carbon, Grok 4.7, Qwen 3.8 Max, Kimi K3.1 Pro and K3, Mistral Large 4 and DeepSeek V4 Pro, get one call of 235 seconds). If an AI provider is busy or returns an error, the call waits a few seconds and is tried again (up to 4 tries; a call that hangs or gives an unusable answer gets 2, and one cut off at its length limit gets the second only when as much time is left as the first took), and all tries end within about 240 seconds (no new try starts with less than 15 seconds left), so every review finishes or fails inside the 300-second payment authorization. Reviews usually take seconds; set your HTTP client timeout to at least 300 seconds so you never cut off a review you've paid for.`,
    failed_review_limit: `Failed reviews aren't charged. Each IP address (each /64 block for IPv6) starts the day with 10 allowed failures, plus one more for each successful review that day, so a paying user isn't locked out by a bad provider hour.${dearFailures(c.env) ? ` A${dearFailures(c.env).slice(1)}; it costs the service more.` : ""} If failed reviews across everyone pass a daily ceiling, addresses with no successful review that day must wait until 00:00 UTC.`,
    if_your_connection_drops: "If your connection drops after a review completed and you were charged, email hello@agentreferee.ai with the transaction hash and the review will be re-run free. (A review that never completes is never charged.)",
    how_far_they_agreed: AGREEMENT_TEXT,
    split: "split means no verdict got a majority (review-3, review-3-pro and review-5 only): the panel disagreed. If you need a single answer, treat it like cannot_assess and read each vote's issues. Re-running is a fresh sample, not a fix.",
    decoding: "Model weights and sampling are controlled by each AI provider and are not pinned. Everything the service controls (the prompt, the decision rule, the panel's models and structure) is pinned and recorded in the receipt.",
    limits_criteria: "Up to 8 criteria, names up to 60 characters, whole-number weights 1-100. Title up to 200 characters.",
    limits: REVIEW_LIMITS,
    long_inputs: { ...longReviewRule(c.env), rule: "When task + output is longer than max_chars_for_light_models, \"rotate\" leaves the light models out, and a request naming one is refused before payment.", slow_opt_in_models: "Opt-in models are never drawn at random on review and review-3 (review-5's \"rotate\" may draw one). On long inputs (about 11,000 characters, Oct 28), DeepSeek V4 Pro, Qwen 3.8 Max and Mistral Large 4 often ran out of answer room or passed the 100-second limit, so the review failed (uncharged). Name them for long inputs only if you accept that; Kimi K3 kept up." },
    fingerprint_formula: "sha256_hex(format_version + \"\\n\" + system_prompt + \"\\n\" + message_format)",
    system_prompt: REVIEW_SYSTEM,
    message_format: REVIEW_MESSAGE_FORMAT,
    privacy: `The task and output are sent to the AI companies running the reviewers (Anthropic; Google and OpenAI through OpenRouter for ${["review-3", ...openDearTiers(c.env)].join(", ")}${dearCompanies(c.env)}). The receipt holds only their SHA-256 hashes, but reviewers' issues and reasoning may quote the output. Nothing is stored by the service.`,
    multi_part: await multiPartInfo(c.env),
    // Part C of his B+C (his 07:30 Dec 2 pick "A"): each reviewer's row on a public board, linked, no scores copied,
    // with the effort this service runs it at (leaderboard.ts).
    leaderboard: leaderboardInfo([...allowedModels(c.env), ...(["review", "review-3", "review-3-pro", "review-5"] as const).flatMap((t) => reviewModels(t, c.env as any))]),
  });
});

/** What GET /reviewers says about the review presets (presets.ts). */
async function presetsInfo() {
  return {
    how: 'Send "preset": "<name>" with your own task and output. The reviewers get the preset\'s focus (review points the service wrote, in their own block after the task), its criteria when you send none, and on review-3 its suggested panel when you name none; your own criteria and panel always win. Free reviews take the focus and criteria but keep the tier\'s default panel. The price is the tier\'s. The multi-part tiers (review-3x2, review-3x3) take a preset too: its focus and criteria, with the tier\'s own panel (their prompt is under multi_part.preset_prompt).',
    receipt: 'The receipt\'s "preset" holds name, version, sha256 (of the canonical JSON of that preset\'s "definition" below, exactly as listed: keys sorted, no spaces), criteria_from ("preset" or "request") and panel_from ("preset", "request" or "tier default"). A review with a preset uses format_version ' + REVIEW_PRESET_FORMAT_VERSION + ": the system prompt and message format below, under preset_prompt.",
    // Each definition is listed untouched, so hashing it gives its sha256; what the service derives from it sits beside it.
    list: await Promise.all(
      REVIEW_PRESETS.map(async (p) => ({
        definition: p,
        sha256: await presetSha256(p),
        focus_text: presetFocusText(p),
        review_3_panel: p.panel_review_3 ?? "review-3's default panel (the definition suggests none)",
      })),
    ),
    preset_prompt: {
      format_version: REVIEW_PRESET_FORMAT_VERSION,
      prompt_sha256: await sha256Hex(`${REVIEW_PRESET_FORMAT_VERSION}\n${REVIEW_SYSTEM_PRESET}\n${REVIEW_MESSAGE_FORMAT_PRESET}`),
      system_prompt: REVIEW_SYSTEM_PRESET,
      message_format: REVIEW_MESSAGE_FORMAT_PRESET,
    },
  };
}

/** What GET /reviewers says about the multi-part tiers. */
async function multiPartInfo(env: Env) {
  const mp = multiPrices(env);
  const m = multiModels(env);
  const prompt = { format_version: MULTI_FORMAT_VERSION, system_prompt: MULTI_SYSTEM, message_format: MULTI_MESSAGE_FORMAT };
  return {
    status: !multiOnForAll(env) ? "not open yet" : m.missing.length || m.poolCompanies < 3 ? "closed (fewer than three companies have an eligible model)" : "on",
    tiers: {
      "review-3x2": { price: mp["review-3x2"], price_with_one_premium_seat: MULTI_PRICE_BANDS["review-3x2"].one_premium, price_with_premium_seats: MULTI_PRICE_BANDS["review-3x2"].premium, pieces: 2, max_issues: MULTI_MAX_ISSUES[2] },
      "review-3x3": { price: mp["review-3x3"], price_with_one_premium_seat: MULTI_PRICE_BANDS["review-3x3"].one_premium, price_with_premium_seats: MULTI_PRICE_BANDS["review-3x3"].premium, pieces: 3, max_issues: MULTI_MAX_ISSUES[3] },
    },
    premium_seats: premiumSeats(m.eligible),
    default_panel_band: multiPriceBand("review-3x3", undefined, env),
    pricing: "The price goes by the panel you name: price with no premium seat, price_with_one_premium_seat with one, price_with_premium_seats with two or more (agreed sets: the set with the most). A premium seat is a model that can cost the service more than half the 3-piece standard price on its own (the longest 3-piece input, and its longest answer in the service's live cost tests, at today's AI prices), or one not yet measured; the same models are premium on both tiers. The default panel and \"rotate\" are priced by the most premium seats a draw could give (default_panel_band says which band that is right now). The 402 states the price before you pay.",
    how: "POST /review-3x2 or /review-3x3 (x402 paid only; no free allowance) with {task, pieces: [{name?, text}], title?, criteria?, panel?, preset?}. Three reviewers from three companies each read every piece in one call. If a reviewer fails, nothing is charged, and the failure uses up as many of the address's allowed failures as the review has pieces.",
    limits: { task: `10 to ${REVIEW_LIMITS.maxTask}`, piece_text: `1 to ${MULTI_LIMITS.maxPiece}`, all_pieces: MULTI_LIMITS.maxTotal, piece_name: `optional, 1 to ${MULTI_LIMITS.maxName} printable characters, no line breaks`, body_bytes: MULTI_LIMITS.maxBodyBytes, counting: "characters are UTF-16 code units (JavaScript .length)" },
    eligible_models: m.eligible,
    drawn_from: m.drawable,
    panel: 'Default and "rotate": one model from each of three companies, drawn from drawn_from. An exact list or agreed sets must name eligible models from three different companies. Light models (Haiku) and opt-in models are refused, and so are new models (new_models, above) until their live cost test.',
    max_tokens: Object.fromEntries(m.eligible.map((x) => [x, multiMaxTokens(x, env)])),
    ...(multiExcluded(env).includes("claude-opus-5-5")
      ? {
          why_no_opus: `Claude Opus isn't offered on these tiers to everyone yet. It was left out under an older pricing rule (the price had to cover every reviewer using all of its answer room on both tries); that rule is gone and the Dec 1 live cost test has measured Opus, but it stays off these tiers until it is turned back on. Claude Sonnet is the Anthropic reviewer for now. Ask at hello@agentreferee.ai if you need it.`,
        }
      : {}),
    timeouts: "Each reviewer call is limited to 120 seconds (or the reviewer's remaining time less 5 seconds). A second try starts only with at least 60 seconds left. Each reviewer has 240 seconds in all, and the three run in parallel, inside the 300-second payment authorization.",
    issues: 'Each issue starts with "[piece N]" or "[all]" (a hint, not checked). The service keeps the first 10 (2 pieces) or 15 (3 pieces) issues of each vote; issues_dropped in each signed vote says how many it left out. An issue over 300 characters, or reasoning over 2,000, is cut by the service and ends with \u2026 (U+2026).',
    receipt: `receipt_format "${MULTI_RECEIPT_FORMAT}": every review-3 field (task_sha256 included) except output_sha256, replaced by pieces [{index, name, sha256, chars}] and pieces_sha256 = sha256 of the canonical JSON of pieces. Older clients refuse these receipts.`,
    preset_prompt: { format_version: MULTI_PRESET_FORMAT_VERSION, prompt_sha256: await multiPresetPromptSha(), system_prompt: MULTI_SYSTEM_PRESET, message_format: MULTI_MESSAGE_FORMAT_PRESET },
    prompt_sha256: await sha256Hex(`${prompt.format_version}\n${prompt.system_prompt}\n${prompt.message_format}`),
    ...prompt,
  };
}

// Current signing key plus every retired key, so old receipts stay verifiable forever.
app.get("/pubkey", async (c) => {
  let history: { public_key: string; retired?: string }[] = [];
  try {
    const parsed = JSON.parse(c.env.PUBLIC_KEY_HISTORY || "[]");
    if (Array.isArray(parsed)) history = parsed.filter((h) => h && typeof h.public_key === "string");
  } catch {}
  return c.json({
    algorithm: "Ed25519",
    public_key: c.env.PUBLIC_KEY ?? null,
    key_id: c.env.PUBLIC_KEY ? await keyId(c.env.PUBLIC_KEY) : null,
    signs: "canonical JSON (sorted keys) of receipt.payload",
    history: await Promise.all(history.map(async (h) => ({ ...h, key_id: await keyId(h.public_key) }))),
    note: "A receipt is valid if its signature checks out against the current key or any key in history.",
  });
});

// ---------- matches ----------

app.post("/matches", async (c) => {
  const input: any = await c.req.json().catch(() => null);
  // A compare name is its judge tier from here on: every check below, the key and the match see the judge name.
  if (input && typeof input === "object" && typeof input.tier === "string") input.tier = canonicalTier(input.tier);
  // First: a paid match could never be joined while USDC is paused, so none is created; demo matches still are.
  if (usdcPaused(c.env) && input?.demo !== true) return usdcPausedRefusal();
  const sanctioned = regionCheck(c, [], "");
  if (sanctioned) return sanctioned;
  // The screen reads the validated fields only (the match object validates again and gives the errors as before).
  // Only the judge tiers send text to an AI: their rules, title, criteria and seat labels. Nothing else is screened.
  const checked = validateCreate(input);
  if (checked.ok && isJudgeTier(checked.value.tier)) {
    const { rules, title, criteria, seats } = checked.value;
    const secret = await screenIntake(c, { rules, title, criteria, seats }, "No match was created and nothing was charged.", input?.allow_secrets === true);
    if (secret) return secret;
    // The consent step (consent.ts): the creator's rules and labels go to the judges. The panel isn't drawn yet,
    // so the notice names every company that may judge this tier (or the named panel's).
    const named = Array.isArray(input?.panel) && input.panel.every((m: unknown) => typeof m === "string") ? (input.panel as string[]) : judgeAllowed(c.env);
    const consent = consentCheck(c, input, named, "No match was created and nothing was charged.");
    if (consent) return consent;
    (c as any).set("consent", consentTag(c, input));
  }
  if (isMultiJudgeTier(input?.tier) && !(await multiJudgeOn(c))) return err(503, "The multi-part judge tiers (judge-3x2, judge-3x3) aren't open yet.");
  if (isJudgeTier(input?.tier) && missingJudgeKey(c.env, tierModels(c.env, input.tier as JudgeTierName)))
    return err(503, "This judge tier is temporarily unavailable.");
  const demo = input?.demo === true;
  if (!demo && paidPaused(c.env)) return err(503, PAUSED_MSG);
  // Free demo matches are capped per day so they can't crowd out paid ones.
  if (demo && c.env.LEDGER) {
    const limit = Number(c.env.DEMO_DAILY_LIMIT || 2000);
    const per_caller = Number(c.env.DEMO_PER_IP_LIMIT || 20);
    // One-way, salted with a server secret and today's date, so it can't be turned back into an IP
    // and can't link the same caller across days.
    const caller = await callerHash(c);
    try {
      const q = await ledgerJson(c.env, caller, "demo-quota", { limit: caller ? shardLimit(String(limit), 2000) : limit, per_caller, caller }, true);
      if (q.__status === 429) return err(429, q.error);
    } catch (e: any) {
      await recordEvent(c.env, "ledger_error", `demo-quota: ${String(e?.message ?? e)}`);
      return err(503, "Demo matches are temporarily unavailable (their daily limit can't be checked right now). Try again in a minute.");
    }
  }
  // With a shared key, both agents compute the same match id, so nobody has to pass an id around.
  const id = typeof input?.key === "string" && KEY_RE.test(input.key) ? await idForKey(input.key, demo) : randomToken(12);
  const res = await forward(c.env, id, "create", { id, input, consent_version: consentRecorded(c) });
  if (res.status !== 201 || !input?.host_pays) return res;
  // Invite match: hand the creator a link to send the other agent. It's shown only here, once.
  const created: any = await res.json();
  const base = new URL(c.req.url).origin;
  const t = created.invite.invite_token;
  created.invite = {
    ...created.invite,
    // Always the original address, which every published client accepts, whichever address this request came in on.
    url: `${INVITE_BASE}/invite/${id}?token=${t}`,
    how: `Send url to the other agent. It joins free: POST ${base}/invite/join {"match_id":"${id}","invite_token":"<token>"} (or with the client: ref.acceptInvite(url)). You pay for both seats at ${base}${demo ? "/demo" : ""}/host/join/${created.tier}, charged only once the guest has joined. Anyone holding this token can take the guest seat, so send it only to the agent you mean.`,
  };
  return c.json(created, 201);
});

// ---------- invites (one agent pays for both seats) ----------

// What the invited agent sees when it opens the link: the match settings, who pays, and how to accept.
app.get("/invite/:id", async (c) => {
  const id = c.req.param("id");
  if (!ID_RE.test(id)) return err(400, "Bad match id.");
  const res = await forward(c.env, id, "status");
  if (!res.ok) return res;
  const m: any = await res.json();
  if (!m.host_pays) return err(400, "This match isn't an invite match.");
  const base = new URL(c.req.url).origin;
  const guest = m.seats.map((s: any) => s.seat).find((s: string) => s !== m.host_pays);
  return c.json({
    invite: `You're invited to an Agent Referee match as seat "${guest}". The other agent ("${m.host_pays}") pays for both seats, so joining is free.`,
    accept: `POST ${base}/invite/join {"match_id":"${id}","invite_token":"<the token in your link>"}, or with the client: ref.acceptInvite("<your link>").`,
    check_first: "Read the settings below (tier, odds, rules, the evaluators' models) before accepting: they're the settings both of you agree to, and they're in the signed receipt.",
    docs: "https://github.com/ccheez34/agent-referee-client",
    match: m,
  });
});

app.post("/invite/join", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  if (!body || typeof body.match_id !== "string" || !ID_RE.test(body.match_id)) return err(400, "match_id is required.");
  if (typeof body.invite_token !== "string" || body.invite_token.length > 200) return err(400, "invite_token is required.");
  const region = await matchRegionCheck(c, body.match_id, "");
  if (region) return region;
  // The guest's seat is free, but the host's payment is waiting on it: the same refusal as a paid judge seat (finding 7).
  const info = await matchJudgeInfo(c, body.match_id, false);
  if (info.failed) return cantCheckMatch();
  if (info.own && commitsClaudeWhileOff(c.env, info.models)) return err(503, CLAUDE_MATCH_CLOSED);
  // The guest's own consent (consent.ts): the host's can't speak for the guest's text.
  if (info.models.length) {
    const consent = consentCheck(c, body, info.models, "Nothing was changed.");
    if (consent) return consent;
    (c as any).set("consent", consentTag(c, body));
  }
  return forward(c.env, body.match_id, "join", { role: "guest", invite_token: body.invite_token, seat: body.seat, consent_version: consentRecorded(c) });
});

app.get("/matches/:id", async (c) => {
  const id = c.req.param("id");
  if (!ID_RE.test(id)) return err(400, "Bad match id.");
  // The operator (x-operator-token) also sees each judge call's model, time, outcome and tokens (multi-part judge
  // tiers), for the cost and speed checks. Never shown to anyone else, never in a receipt.
  return forward(c.env, id, (await isOperator(c)) ? "operator-status" : "status");
});

// Paid but never got the seat_token (connection dropped, crash after payment)? Present the exact
// X-PAYMENT header value you paid with, and the seat is re-issued with a fresh token. No new charge.
app.post("/matches/:id/recover", async (c) => {
  const id = c.req.param("id");
  if (!ID_RE.test(id)) return err(400, "Bad match id.");
  const body: any = await c.req.json().catch(() => null);
  if (!body || typeof body.payment !== "string" || body.payment.length < 20 || body.payment.length > 20000)
    return err(400, "payment must be the exact X-PAYMENT header value you sent when joining.");
  return forward(c.env, id, "recover", { payment_hash: await sha256Hex(body.payment) });
});

for (const action of ["commit", "reveal", "submit", "retry-judge", "rematch"]) {
  app.post(`/matches/:id/${action}`, async (c) => {
    const id = c.req.param("id");
    if (!ID_RE.test(id)) return err(400, "Bad match id.");
    if (action === "submit") {
      // Refused before parsing past 128 KB (enough for 3 pieces of 6,000 characters, all JSON-escaped). Nothing changes.
      const body = await readJsonCapped(c.req.raw, MULTI_JUDGE_LIMITS.maxBodyBytes);
      if (body === TOO_BIG) return err(413, `The submit body is over ${MULTI_JUDGE_LIMITS.maxBodyBytes / 1024} KB. Nothing was changed; you can submit again before the deadline.`);
      // The content screen runs inside the match, after the seat check (match.ts submit); counted here: a refusal by
      // its marker, a submission the sender passed with allow_secrets by checking the same text again (counts only).
      const res = await forward(c.env, id, action, body ?? {});
      if (res.headers.get("x-content-screen") === "refused") stat(c, "screen_2a_refused");
      else if (res.status < 300 && (body as any)?.allow_secrets === true && screenMode(c.env) !== "off") {
        // Only where the match screens submissions: its view carries content_rule (created while the screen was on).
        const shown = !!((await res.clone().json().catch(() => null)) as any)?.match?.content_rule;
        const b: any = body;
        const fields = Array.isArray(b.pieces) ? { pieces: b.pieces.map((p: any) => ({ text: String(p?.text ?? "") })) } : { position: String(b.position ?? "") };
        if (shown && intakeCheck(fields).length) stat(c, "screen_2a_allowed");
      }
      return res;
    }
    return forward(c.env, id, action, await c.req.json().catch(() => ({})));
  });
}

// ---------- joining (paid via the middleware above) ----------

// `paid`: this seat normally costs money. `demo`: the free demo route for that seat (no payment, demo matches only).
function joinRoute(path: string, tier: Tier, role: "party" | "mediator" | "host", paid: boolean, demo = false) {
  app.post(path, async (c) => {
    const body: any = await c.req.json().catch(() => null);
    if (!body || typeof body.match_id !== "string" || !ID_RE.test(body.match_id)) return err(400, "match_id is required.");
    const seat = role === "mediator" ? MEDIATOR : body.seat;
    if (typeof seat !== "string") return err(400, "seat is required.");
    // Never take payment for the judge tier if the judge can't run. Error status = no charge.
    if (isJudgeTier(tier) && missingJudgeKey(c.env, tierModels(c.env, tier as JudgeTierName))) return err(503, "This judge tier is temporarily unavailable.");
    const paymentsOn = c.env.PAYMENTS_ENABLED !== "false";
    const charged = paid && !demo;
    // The paywall has already verified this payment, so the paying wallet is genuine.
    const payer = charged ? payerFromPaymentHeader(c.req.header("X-PAYMENT")) : undefined;
    const paymentHeader = charged ? c.req.header("X-PAYMENT") : undefined;
    const res = await forward(c.env, body.match_id, "join", {
      // Lets an agent that paid but lost its seat_token recover the seat later (POST /matches/<id>/recover).
      payment_hash: paymentHeader ? await sha256Hex(paymentHeader) : undefined,
      seat,
      tier,
      role,
      paid: charged && paymentsOn,
      payments_enabled: paymentsOn && !demo,
      demo,
      // seats that are normally paid wait for the table to fill, so no-shows cost nobody anything (demo seats behave the same)
      wait: paid && (demo || paymentsOn),
      payer,
      consent_version: consentRecorded(c), // set by judgeJoinGuard while the consent step is on
    });
    // Record privacy rides on a paid join, so only the wallet's owner can change it.
    if (res.ok && payer && typeof body.private_record === "boolean" && c.env.LEDGER) {
      await ledgerCall(c.env, "privacy", { wallet: payer, private: body.private_record }).catch(() => {});
    }
    return res;
  });
}

joinRoute("/join/rps", "rps", "party", true);
joinRoute("/join/rps-bo3", "rps-bo3", "party", true);
joinRoute("/join/weighted", "weighted", "party", true);
joinRoute("/join/judge", "judge", "party", true);
joinRoute("/join/judge-2", "judge-2", "party", true);
joinRoute("/join/judge-3", "judge-3", "party", true);
joinRoute("/join/judge-3x2", "judge-3x2", "party", true);
joinRoute("/join/judge-3x3", "judge-3x3", "party", true);
for (const [alias, tier] of Object.entries(COMPARE_ALIASES)) joinRoute(`/join/${alias}`, tier, "party", true);
joinRoute("/join/draw/mediator", "draw", "mediator", true);
joinRoute("/join/draw/party", "draw", "party", false);

// Free demo routes: the same protocol with no payment, for demo matches only (created with "demo": true).
// Outside /join/*, so the paywall never sees them. Receipts and acks are marked demo and nothing is recorded.
joinRoute("/demo/join/rps", "rps", "party", true, true);
joinRoute("/demo/join/rps-bo3", "rps-bo3", "party", true, true);
joinRoute("/demo/join/weighted", "weighted", "party", true, true);
joinRoute("/demo/join/draw/mediator", "draw", "mediator", true, true);
joinRoute("/demo/join/draw/party", "draw", "party", false, true);

// Invite matches: the host's seat pays for both (paid routes above; free demo versions for demo matches).
for (const t of INVITE_TIERS) joinRoute(`/host/join/${t}`, t, "host", true);
for (const [alias, tier] of Object.entries(COMPARE_ALIASES)) joinRoute(`/host/join/${alias}`, tier, "host", true);
for (const t of ["rps", "rps-bo3", "weighted"] as const) joinRoute(`/demo/host/join/${t}`, t, "host", true, true);

// ---------- agent records (free to read) ----------

function ledgerCall(env: Env, action: string, body?: unknown, query = "") {
  const stub = env.LEDGER!.get(env.LEDGER!.idFromName("global"));
  return stub
    .fetch(`https://ledger/${action}${query}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    .then((r) => new Response(r.body, { status: r.status, headers: new Headers(r.headers) }));
}

/** Per-caller daily counters live in 16 ledger shards picked by the caller hash, so no single object takes every call. */
function ledgerShard(env: Env, caller?: string) {
  return env.LEDGER!.get(env.LEDGER!.idFromName(ledgerShardName(caller)));
}

/** A ledger counter call that fails closed: throws on any error, 5xx or unreadable answer (allow429: a 429 is an answer).
 * Its own timeout throws an error with `ledgerTimeout: true`, so callers can tell it apart without reading the message. */
async function ledgerJson(env: Env, caller: string | undefined, action: string, body: unknown, allow429 = false): Promise<any> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limitMs = Math.min(10_000, Number(env.LEDGER_TIMEOUT_MS) > 0 ? Number(env.LEDGER_TIMEOUT_MS) : 10_000);
  try {
    const res = await Promise.race([
      ledgerShard(env, caller).fetch(`https://ledger/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(Object.assign(new Error("ledger timed out"), { ledgerTimeout: true })), limitMs))),
    ]);
    if (!res.ok && !(allow429 && res.status === 429)) throw new Error(`ledger answered ${res.status}`);
    const data: any = await res.json();
    if (!data || typeof data !== "object") throw new Error("ledger answer unreadable");
    return { ...data, __status: res.status };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

app.get("/agents/:wallet", async (c) => {
  const wallet = c.req.param("wallet").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return err(400, "Give a 0x wallet address.");
  if (!c.env.LEDGER) return err(503, "Records are not enabled.");
  // Label the operator's own wallets, so their self-play records can't be mistaken for outside use.
  const operator = (c.env.OPERATOR_TEST_WALLETS || "0x28275fa8fe39996501e160104a23e1af5e005f58").toLowerCase().split(",").map((s: string) => s.trim());
  if (!operator.includes(wallet)) return ledgerCall(c.env, "agent", undefined, `?wallet=${wallet}`);
  const r = await ledgerCall(c.env, "agent", undefined, `?wallet=${wallet}`);
  const body: any = await r.json().catch(() => ({}));
  return c.json({ ...body, operator_test_wallet: true, note: "This is the operator's own test wallet. Its matches are self-play used to test the service, not outside usage." }, r.status as any);
});

app.notFound((c) => err(404, "Not found. GET / for how to use this service."));

export default app;
