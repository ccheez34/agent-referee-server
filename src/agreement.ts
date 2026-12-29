// How far a review's reviewers agreed, said beside the verdict, so a pass with a warning in it never reads as a clean one.
// It follows from the votes alone: nothing here calls a model or reads a clock, and anyone can work it out again from a
// signed receipt.

import type { ReviewVerdict, ReviewVote } from "./review.ts";

export type ReviewAgreement = {
  /** Votes with the result's verdict (0 on a split), of all the panel's entries. */
  agree: number;
  of: number;
  /** Every reviewer that saw it otherwise, with the first problem it listed. */
  otherwise: { reviewer: number; model: string; verdict: ReviewVerdict; answered?: false; first_problem?: string }[];
};

export function reviewAgreement(result: ReviewVerdict | "split", votes: ReviewVote[]): ReviewAgreement {
  return {
    agree: votes.filter((v) => v.verdict === result).length,
    of: votes.length,
    otherwise: votes
      .filter((v) => v.verdict !== result)
      .map((v) => ({ reviewer: v.reviewer, model: v.model, verdict: v.verdict, ...(v.answered === false ? { answered: false as const } : v.issues.length ? { first_problem: v.issues[0] } : {}) })),
  };
}

const SAID: Record<ReviewVerdict, string> = { pass: "said pass", needs_changes: "asked for changes", fail: "said fail", cannot_assess: "couldn't judge it" };

/** The result in one line of the service's own words (no reviewer's text), so a pass with a warning in it says so. */
export function reviewSummary(result: ReviewVerdict | "split", votes: ReviewVote[]): string {
  const { agree, of, otherwise } = reviewAgreement(result, votes);
  const first = result === "split" ? `split: no verdict has a majority of the ${of} reviewers` : of === 1 ? `${result}, by one reviewer` : `${result}, ${agree} of ${of} reviewers`;
  const others = (Object.keys(SAID) as ReviewVerdict[]).map((w) => [otherwise.filter((o) => o.verdict === w && o.answered !== false).length, SAID[w]] as const);
  const rest = [...others, [otherwise.filter((o) => o.answered === false).length, "gave no answer"] as const].filter(([n]) => n).map(([n, said]) => `${n} ${said}`);
  const warned = result === "pass" && otherwise.some((o) => o.verdict === "needs_changes" || o.verdict === "fail");
  return `${[first, ...(rest.length ? [rest.join(", ")] : [])].join("; ")}.${warned ? " Not a clean pass: read what the others found first." : ""}`;
}

/** GET /reviewers: what stands beside the verdict. */
export const AGREEMENT_TEXT =
  "result.agreement says how many of the reviewers' votes are the result's (agree, of) and lists every reviewer that saw it otherwise, with the first problem it listed; result.summary says it in one line. Both are signed in the receipt and follow from its votes, so anyone can check them. When a pass isn't everyone's, read what the others found before you rely on it.";
