// The leaderboard label in GET /reviewers (part C of his 16:23 Dec 1 "B+C"; his 07:30 Dec 2 pick "A": a link-only label).
// No scores are copied: Artificial Analysis's data pages ask for a Commercial package to redistribute their data, so each
// model only names its row on their public board and the board is linked. Next to each row: the effort this service
// actually runs the model at, because the board's rows are measured at max, xhigh or high effort and ours mostly aren't
// (his 07:30 question, "should we be ... disclosing that?").
import { CLAUDE_REVIEWER_SETTINGS, EFFORT_DEFAULTS, type ReviewEffort } from "./review.ts";

export const LEADERBOARD_SOURCE = {
  name: "Artificial Analysis Intelligence Index",
  url: "https://artificialanalysis.ai/leaderboards/models",
  /** The day the rows below were read from the board, by 5.0. */
  read: "2026-12-02",
};

/** Each model's row on the board, named exactly as the board writes it (effort included). A model whose exact version
 * isn't on the board has no row: a newer or dated version's row is not this model's. */
export const BOARD_ROWS: Readonly<Record<string, string>> = {
  "claude-fable-5-2": "Claude Fable 5.2 Max, Default Fallback",
  "claude-opus-5-5": "Claude Opus 5.5 Max, Default Fallback",
  "claude-sonnet-5-5": "Claude Sonnet 5.5 Max, Default Fallback",
  "claude-haiku-5-5": "Claude Haiku 5.5 Max",
  "openai/gpt-6-luna": "GPT-6 Luna Max",
  "google/gemini-4-carbon": "Gemini 4 Carbon High",
  "google/gemini-4-neon": "Gemini 4 Neon Xhigh",
  "google/gemini-4-argon": "Gemini 4 Argon High",
  "moonshotai/kimi-k3.1-pro": "Kimi K3.1 Pro",
  "x-ai/grok-4.7": "Grok 4.7 Xhigh",
  "mistralai/mistral-large-4-0": "Mistral Large 4 High",
  "deepseek/deepseek-v4-pro-0813": "DeepSeek V4 Pro 0813 Max",
  "z-ai/glm-5.3": "GLM-5.3 Max",
};

/** Claude models' own default effort, when the service sends none (Anthropic's effort page, read Dec 2, 2026). */
export const CLAUDE_DEFAULT_EFFORT: Readonly<Record<string, string>> = {
  "claude-opus-5-5": "medium",
  "claude-sonnet-5-5": "high",
};

/** The effort a model runs at on the single review when the request names none: the single review's own defaults first
 * (review.ts EFFORT_DEFAULTS: Gemini 4 Carbon at medium); a Claude model per CLAUDE_REVIEWER_SETTINGS or its own default
 * (one not listed here counted as "high", so no level named on it costs more); every other model "low". */
export function usualEffort(model: string): ReviewEffort {
  const own = EFFORT_DEFAULTS[model];
  if (own) return own;
  if (model.startsWith("claude-")) return (CLAUDE_REVIEWER_SETTINGS[model]?.effort ?? CLAUDE_DEFAULT_EFFORT[model] ?? "high") as ReviewEffort;
  return "low";
}

/** The effort this service asks for: Claude models per CLAUDE_REVIEWER_SETTINGS, else none sent (the model's own default,
 * named where Anthropic's page names it); every model through OpenRouter at "low" (judge.ts callModel, for room and cost).
 * A team effort-test review (POST /team/review with "effort") differs, and its receipt says so. */
export function ourEffort(model: string): string {
  if (model.startsWith("claude-")) {
    const set = CLAUDE_REVIEWER_SETTINGS[model]?.effort;
    if (set) return set;
    const def = CLAUDE_DEFAULT_EFFORT[model];
    return def ? `${def} (the model's default; none sent)` : "the model's default (none sent)";
  }
  return "low";
}

export const LEADERBOARD_NOTE =
  "Where each reviewer sits on a public leaderboard: its row's name on the Artificial Analysis Intelligence Index (see the link for the scores; none are copied here). The board measures most models at max, xhigh or high effort; this service runs the models it reaches through OpenRouter at low effort (more room for the answer, lower cost), so its reviews here may not match the board's row. A model with no row isn't on the board in that exact version. Rows read on the date given.";

/** The label for GET /reviewers, for the models it lists. */
export function leaderboardInfo(models: string[]) {
  const list: Record<string, { board_row: string | null; effort_here: string }> = {};
  for (const m of [...new Set(models)].sort()) list[m] = { board_row: BOARD_ROWS[m] ?? null, effort_here: ourEffort(m) };
  return { source: LEADERBOARD_SOURCE.name, url: LEADERBOARD_SOURCE.url, rows_read: LEADERBOARD_SOURCE.read, note: LEADERBOARD_NOTE, models: list };
}
