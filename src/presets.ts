// Review presets (his 04:41 and 05:21 Nov 29, 5.0's chat: "can we do presets for the judges like, "code review preset"
// it suggests a panel + writes the task prompt" ... "those presets are perfect"). A request sends preset: "<name>" with its
// own task and output; the service adds the preset's FOCUS (review points the service wrote, shown to the reviewers in their
// own block), its weighted criteria when the request has none, and its suggested review-3 panel when the request names
// none. The agent's own criteria and panel always win. The receipt records the preset's name, version and sha256.
//
// A preset is fixed text: changing any word of one is a new version (and so a new sha256), never an edit in place.

import type { Criterion } from "./judge.ts";
import { canonicalJson, sha256Hex } from "./logic.ts";

export type ReviewPreset = {
  name: string;
  version: number;
  /** One line for GET /reviewers: what the preset is for. */
  purpose: string;
  /** The review points the reviewers get in the FOCUS block, in order. */
  focus: string[];
  /** Used when the request sends no criteria of its own. */
  criteria: Criterion[];
  /** review-3's suggested panel, used when the request names none (every other tier keeps its own default). Models from
   * model_pool only, so it's open to every caller at the standard price. Absent: review-3's default panel. */
  panel_review_3?: string[];
};

// In his order of use (DeepSeek's read he agreed with at 05:21): code-review, handoff, fact-check, data-organization, writing.
export const REVIEW_PRESETS: readonly ReviewPreset[] = Object.freeze([
  {
    name: "code-review",
    version: 1,
    purpose: "Code and code changes: bugs, security, error handling and tests.",
    focus: [
      "Correctness: logic errors, off-by-one mistakes, wrong conditions, and inputs the code doesn't handle (empty, missing, very large, malformed, concurrent where that applies).",
      "Security: unchecked input reaching a query, a shell, a file path or HTML; secrets or keys written in the code; permission checks missing or in the wrong place; unsafe defaults.",
      "Error handling: failures caught and reported, nothing swallowed silently, no half-done state left behind after an error.",
      "Tests: whether the change is tested, and whether those tests would catch the problems above.",
      "Clarity: names, structure and comments a maintainer can follow.",
      "Scope: changes the task didn't ask for, and anything the task asked for that is missing.",
      "You can't run the code: say in the reasoning what you could not confirm from the text alone.",
    ],
    criteria: [
      { name: "correctness", weight: 40 },
      { name: "security", weight: 25 },
      { name: "error handling", weight: 15 },
      { name: "tests", weight: 10 },
      { name: "clarity", weight: 10 },
    ],
    // Chosen when review-3's default panel had Gemini 3.7 Flash: Gemini 4 Argon is the stronger Google model for code in model_pool.
    panel_review_3: ["claude-opus-5-5", "openai/gpt-6-luna", "google/gemini-4-argon"],
  },
  {
    name: "handoff",
    version: 1,
    purpose: "A handoff, restart or onboarding file: can someone new take the work over from it alone?",
    focus: [
      "Read it as the person or agent who must take over with nothing else: is every open task there with its next step, and with its owner and deadline where it has them?",
      "Decisions it records: who made each one and why, so the new owner knows which ones they may revisit.",
      "Staleness: anything out of date, contradicting itself, or an old mistake carried forward as an instruction.",
      "Exactness: paths, commands, names, numbers and versions precise enough to use without guessing.",
      "Safety: no secrets, keys, passwords or personal data that a handoff shouldn't carry.",
    ],
    criteria: [
      { name: "completeness", weight: 35 },
      { name: "actionability", weight: 25 },
      { name: "accuracy", weight: 20 },
      { name: "clarity", weight: 10 },
      { name: "safety", weight: 10 },
    ],
  },
  {
    name: "fact-check",
    version: 1,
    purpose: "Factual writing: claims, numbers, dates, names and sources.",
    focus: [
      "Find the claims that matter and judge each one: supported, wrong, or not checkable from what you know (you have no web access).",
      "Numbers, dates, names and quotes: check each you can, and redo any arithmetic.",
      "Claims stated more strongly than their support, and caveats that are missing.",
      "Sources: cited where a reader would need one, and saying what the text says they say, as far as you can tell.",
      "List in the reasoning the important claims you could not check.",
    ],
    criteria: [
      { name: "accuracy", weight: 50 },
      { name: "calibration", weight: 20 },
      { name: "sourcing", weight: 20 },
      { name: "completeness", weight: 10 },
    ],
  },
  {
    name: "data-organization",
    version: 1,
    purpose: "Data, tables, spreadsheets or a schema: how it's organized, what's missing, what it could be used for.",
    focus: [
      "Structure: tables, fields or files organized so the data is easy to find, join and keep correct; suggest a better structure where one exists.",
      "Missing pieces: fields, tables, keys, IDs, units or dates the data needs for what the task says it's for.",
      "Consistency: duplicates, names or formats that differ for the same thing, mixed units, values that contradict each other.",
      "Uses: one or two uses the data could support, and what it would need for them.",
      "Give suggestions as issues, the most valuable first.",
    ],
    criteria: [
      { name: "structure", weight: 35 },
      { name: "completeness", weight: 25 },
      { name: "consistency", weight: 25 },
      { name: "usefulness", weight: 15 },
    ],
  },
  {
    name: "writing",
    version: 1,
    purpose: "Writing for a reader: clarity, structure, accuracy and tone.",
    focus: [
      "Does it say what the reader needs, in the order the reader needs it?",
      "Clarity: sentences a reader understands on the first read; jargon explained or cut.",
      "Accuracy and consistency: facts, names and numbers that agree with each other and with the task.",
      "Tone: fits the audience and purpose the task gives.",
      "Concision: repetition, filler and padding that could go.",
    ],
    criteria: [
      { name: "clarity", weight: 30 },
      { name: "accuracy", weight: 25 },
      { name: "structure", weight: 20 },
      { name: "fit for the reader", weight: 15 },
      { name: "concision", weight: 10 },
    ],
  },
  {
    // The work judged from what its tools recorded, never from the agent's own summary. The service sees only what it's
    // sent, so the receipt shows what the reviewers were asked to do, not proof of what the sender left out.
    name: "evidence",
    version: 1,
    purpose: "Did the work get done? Judged only from what its tools recorded (diffs, logs, test output), never the agent's own summary. Treat cannot_assess as not passed, read every vote, and check that the receipt's task_sha256 is your own task's.",
    focus: [
      "Expect tool output about the work (diffs, logs, test runs), not the work: the task is met if it shows the work done. Nothing proves it genuine; an agent's own words show nothing.",
      "For each part of the task, find what shows it done; list each part nothing shows, or that the choice of base, command or files hides.",
      "A success word counts only with what's behind it: not an empty result, a skipped step, no tests run, counts that don't add up, an unasked filter, no exit code.",
      "Unhandled errors and failed steps: list those that bear on the task, count the rest.",
      "Contradictions. A cut is only a note, unless it hides part of the task.",
      "Unasked changes that could break something.",
      "Every part shown done and none in doubt is a pass, whatever the style. If the evidence can't settle it: cannot_assess, naming what would.",
    ],
    criteria: [
      { name: "shown done by the evidence", weight: 50 },
      { name: "errors dealt with", weight: 25 },
      { name: "evidence complete and consistent", weight: 25 },
    ],
  },
] satisfies ReviewPreset[]);

export const PRESET_NAMES = REVIEW_PRESETS.map((p) => p.name);

export function findPreset(name: unknown): ReviewPreset | undefined {
  return typeof name === "string" ? REVIEW_PRESETS.find((p) => p.name === name) : undefined;
}

/** The FOCUS block's text, exactly as the reviewers get it (its first line names the preset and version). what: what the
 * reviewers judge, as their prompt names it: "the OUTPUT" on the single-piece tiers, "the work" on the multi-part ones. */
export function presetFocusText(p: ReviewPreset, what: "the OUTPUT" | "the work" = "the OUTPUT"): string {
  return [`Preset ${p.name} v${p.version}. When judging ${what}, also look at:`, ...p.focus.map((f) => `- ${f}`)].join("\n");
}

/** sha256 of the preset's canonical JSON (every field, in GET /reviewers too), so a receipt names exactly one definition. */
export async function presetSha256(p: ReviewPreset): Promise<string> {
  return sha256Hex(canonicalJson(p));
}

/** What a review records about its preset: which one, and where its criteria and panel came from. */
export type AppliedPreset = {
  name: string;
  version: number;
  focus: string;
  criteria_from: "preset" | "request";
  panel_from: "preset" | "request" | "tier default";
};

/** The receipt's preset field: name, version, the definition's sha256 (GET /reviewers lists it), and where the criteria
 * and the panel came from. The FOCUS text itself isn't repeated: the name, version and sha256 fix it. */
export async function presetRecord(a: AppliedPreset) {
  const p = findPreset(a.name);
  if (!p || p.version !== a.version) throw new Error(`presets.ts: preset ${a.name} v${a.version} is not defined`);
  return { name: a.name, version: a.version, sha256: await presetSha256(p), criteria_from: a.criteria_from, panel_from: a.panel_from };
}

/** The longest FOCUS text any preset has: the multi-part tiers' worst-case input counts it. */
export const LONGEST_FOCUS_CHARS = Math.max(...REVIEW_PRESETS.map((p) => presetFocusText(p).length));

/** Applies a preset to a request's criteria (the request's own win). The panel is the caller's business. */
export function presetCriteria(p: ReviewPreset, own: Criterion[] | undefined): { criteria: Criterion[]; from: "preset" | "request" } {
  return own ? { criteria: own, from: "request" } : { criteria: p.criteria.map((c) => ({ name: c.name, weight: c.weight })), from: "preset" };
}
