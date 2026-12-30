// How far a review's reviewers agreed, said beside the verdict, so a pass with a warning in it never reads as a clean one.
// It follows from the votes alone: nothing here calls a model or reads a clock, and anyone can work it out again from a
// signed receipt.

import type { ReviewVerdict, ReviewVote } from "./review.ts";

export type ReviewAgreement = {
  /** Reviewers that answered with the result's verdict (0 on a split), of all the panel's entries. */
  agree: number;
  of: number;
  /** On a pass only, and only where there are any: how many of the reviewers that said pass listed problems all the same. */
  agree_with_problems?: number;
  /** Every other reviewer: one that saw it otherwise, with the first problem it listed, and one that gave no answer. */
  otherwise: { reviewer: number; model: string; verdict: ReviewVerdict; answered?: false; first_problem?: string }[];
};

export function reviewAgreement(result: ReviewVerdict | "split", votes: ReviewVote[]): ReviewAgreement {
  // A reviewer that gave no answer stands in the votes as cannot_assess; it isn't one that looked and couldn't judge.
  const agrees = (v: ReviewVote) => v.verdict === result && v.answered !== false;
  // "pass" says that the work does what was asked, not that there is nothing to mend: a reviewer may say pass and list problems.
  const noted = result === "pass" ? votes.filter((v) => agrees(v) && v.issues.length).length : 0;
  return {
    agree: votes.filter(agrees).length,
    of: votes.length,
    ...(noted ? { agree_with_problems: noted } : {}),
    otherwise: votes
      .filter((v) => !agrees(v))
      .map((v) => ({ reviewer: v.reviewer, model: v.model, verdict: v.verdict, ...(v.answered === false ? { answered: false as const } : v.issues.length ? { first_problem: v.issues[0] } : {}) })),
  };
}

const SAID: Record<ReviewVerdict, string> = { pass: "said pass", needs_changes: "asked for changes", fail: "said fail", cannot_assess: "couldn't judge it" };

/** The result in one line of the service's own words (no reviewer's text), so a pass with a warning in it says so. */
export function reviewSummary(result: ReviewVerdict | "split", votes: ReviewVote[]): string {
  const { agree, of, otherwise, agree_with_problems: noted = 0 } = reviewAgreement(result, votes);
  const first = result === "split" ? `split: no verdict has a majority of the ${of} reviewers` : of === 1 ? `${result}, by one reviewer${noted ? " that listed problems too" : ""}` : `${result}, ${agree} of ${of} reviewers${noted ? ` (${noted} of them listed problems too)` : ""}`;
  const others = (Object.keys(SAID) as ReviewVerdict[]).map((w) => [otherwise.filter((o) => o.verdict === w && o.answered !== false).length, SAID[w]] as const);
  const rest = [...others, [otherwise.filter((o) => o.answered === false).length, "gave no answer"] as const].filter(([n]) => n).map(([n, said]) => `${n} ${said}`);
  const warned = result === "pass" && otherwise.some((o) => o.verdict === "needs_changes" || o.verdict === "fail");
  return `${[first, ...(rest.length ? [rest.join(", ")] : [])].join("; ")}.${warned ? " Not a clean pass: read what the others found first." : ""}`;
}

/** GET /reviewers: what stands beside the verdict. */
export const AGREEMENT_TEXT =
  "result.agreement says how many of the reviewers' votes are the result's (agree, of) and lists every reviewer that saw it otherwise, with the first problem it listed, and any that gave no answer, which never counts as agreeing. On a pass, agree_with_problems counts the reviewers that said pass and listed problems all the same. result.summary says it in one line. Both are signed in the receipt and follow from its votes, so anyone can check them. result.unanimous only compares the verdicts as they stand in the votes, where a reviewer that gave no answer has cannot_assess: agree and of say how many really answered. When a pass isn't everyone's, read what the others found before you rely on it.";
