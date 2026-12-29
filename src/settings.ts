// The settings checked before anything is served (PLAN revision 4 of the panels' new models, 2.0's point 3). A problem
// here stops the service: every route answers 503 with the entries named, and /health shows them (index.ts).
//
// Today's checks are the new models' (judge.ts NEW_MODELS): each entry must come from a company already in the pool,
// have a price, and sit in no other list; and no setting, set or left at the code's default, may make one a default
// model. That last rule is what keeps a new model from judging, or being drawn, before its trials: adding one to
// JUDGE_MODEL_POOL or a panel's list stops the service, rather than quietly making it a judge.

import { DEFAULT_MODEL_POOL, companyOf, modelPool, newModels, optInModels, panelModels, priceCapChecked, tierModels, trialedJudges, type JudgeEnv } from "./judge.ts";
import { DEFAULT_REVIEW_3_MODELS, reviewModels } from "./review.ts";
import { adviceModels } from "./advice.ts";
import { hasPriceRows } from "./prices.ts";

export type SettingsEnv = JudgeEnv & { REVIEW_MODEL?: string; REVIEW_3_MODELS?: string; REVIEW_3_PRO_MODELS?: string; REVIEW_5_MODELS?: string; ADVICE_3_MODELS?: string };
const split = (s?: string) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);

/** Each setting that picks default models, with the models it gives: as set, or the code's own default for it. */
export function defaultModelsBySetting(env: SettingsEnv): Record<string, string[]> {
  return {
    MODEL_POOL: modelPool(env),
    REVIEW_MODEL: reviewModels("review", env),
    REVIEW_3_MODELS: reviewModels("review-3", env),
    REVIEW_3_PRO_MODELS: reviewModels("review-3-pro", env),
    REVIEW_5_MODELS: reviewModels("review-5", env),
    ADVICE_3_MODELS: adviceModels(env),
    JUDGE_MODEL: tierModels(env, "judge"),
    PANEL_MODELS: split(env.PANEL_MODELS),
    PANEL_2_MODELS: panelModels(env, "judge-2"),
    PANEL_3_MODELS: panelModels(env, "judge-3"),
    JUDGE_MODEL_POOL: split(env.JUDGE_MODEL_POOL || env.MODEL_POOL || DEFAULT_MODEL_POOL),
  };
}

/**
 * Every model a setting names, as set or at the code's default, that would be called through OpenRouter with no price cap
 * (judge.ts OPENROUTER_MAX_PRICE). Like the new models' problems, each stops the service with its entry named, so a
 * model added in the settings alone can't run without a cap on any tier.
 */
export function priceCapProblems(env: SettingsEnv): string[] {
  const lists: Record<string, string[]> = { ...defaultModelsBySetting(env), OPT_IN_MODELS: optInModels(env), NEW_MODELS: newModels(env), TRIALED_JUDGES: trialedJudges(env) };
  const out: string[] = [];
  for (const [key, models] of Object.entries(lists))
    for (const m of new Set(models)) if (!priceCapChecked(m)) out.push(`${key} gives ${m}, which goes through OpenRouter with no price cap (src/judge.ts, OPENROUTER_MAX_PRICE). Add its cap there, or take ${m} out of ${key}.`);
  return out;
}

/** What the service won't start with, each line naming its entry. Empty when the settings are fine. */
export function newModelsProblems(env: SettingsEnv): string[] {
  const companies = new Set(modelPool(env).map(companyOf));
  const optIn = optInModels(env);
  const news = newModels(env);
  const out: string[] = [];
  for (const m of news) {
    if (!companies.has(companyOf(m))) out.push(`NEW_MODELS: ${m}'s company (${companyOf(m)}) has no model in MODEL_POOL. Take it out of NEW_MODELS ("" turns new models off); a new company comes in through OPT_IN_MODELS.`);
    if (optIn.includes(m)) out.push(`NEW_MODELS: ${m} is also in OPT_IN_MODELS. Keep it in one of the two.`);
    if (!hasPriceRows(m)) out.push(`NEW_MODELS: ${m} has no row in the price table (src/prices.ts). Add its price there, or take it out of NEW_MODELS.`);
  }
  // review-5's panel may hold a new model as its default: his decision of Nov 27 (Gemini 4 Carbon in the five; review.ts
  // DEFAULT_REVIEW_5_MODELS). Every other setting keeps the rule. Its five must still come from five companies.
  // The setting as written, not reviewModels' first five: a six-model setting must stop the service, not be cut to five
  // (found by the review-3 of Nov 28, part A).
  const r5 = env.REVIEW_5_MODELS ? split(env.REVIEW_5_MODELS) : reviewModels("review-5", env);
  if (r5.length !== 5 || new Set(r5.map(companyOf)).size !== 5) out.push(`REVIEW_5_MODELS gives ${r5.join(", ")}: review-5 takes five models from five different companies.`);
  // review-3-pro the same way (his 17:19 Nov 28: Fable, Astra and Carbon by default; two of them are new models).
  const pro = env.REVIEW_3_PRO_MODELS ? split(env.REVIEW_3_PRO_MODELS) : reviewModels("review-3-pro", env);
  if (pro.length !== 3 || new Set(pro.map(companyOf)).size !== 3) out.push(`REVIEW_3_PRO_MODELS gives ${pro.join(", ")}: review-3-pro takes three models from three different companies.`);
  // review-3 and the advice tier too: a setting with one or two models, or one company twice, would sell fewer
  // independent readers at the full price.
  const r3 = env.REVIEW_3_MODELS ? split(env.REVIEW_3_MODELS) : reviewModels("review-3", env);
  if (r3.length !== 3 || new Set(r3.map(companyOf)).size !== 3) out.push(`REVIEW_3_MODELS gives ${r3.join(", ")}: review-3 takes three models from three different companies.`);
  const a3 = adviceModels(env);
  if (a3.length !== 3 || new Set(a3.map(companyOf)).size !== 3) out.push(`ADVICE_3_MODELS gives ${a3.join(", ")}: the advice tier takes three models from three different companies.`);
  // review-3's default may hold the new models that the code's own default names (review.ts DEFAULT_REVIEW_3_MODELS, decided
  // after their trials), and no other: a setting alone can't put an untried model on it.
  const decided: Record<string, (m: string) => boolean> = { REVIEW_5_MODELS: () => true, REVIEW_3_PRO_MODELS: () => true, REVIEW_3_MODELS: (m) => split(DEFAULT_REVIEW_3_MODELS).includes(m) };
  for (const [key, models] of Object.entries(defaultModelsBySetting(env)))
    for (const m of new Set(models)) if (news.includes(m) && !decided[key]?.(m)) out.push(`${key} gives ${m}, a new model (NEW_MODELS): a new model is never drawn and never a default. Change ${key}, or take ${m} out of NEW_MODELS once its trials are done.`);
  for (const m of trialedJudges(env)) if (!news.includes(m)) out.push(`TRIALED_JUDGES: ${m} isn't in NEW_MODELS. TRIALED_JUDGES lists only new models that passed a judge trial.`);
  return out;
}
