// The settings checked before anything is served (PLAN revision 4 of the panels' new models, 2.0's point 3). A problem
// here stops the service: every route answers 503 with the entries named, and /health shows them (index.ts).
//
// Today's checks are the new models' (judge.ts NEW_MODELS): each entry must come from a company already in the pool,
// have a price, and sit in no other list; and no setting, set or left at the code's default, may make one a default
// model, but for the review panels that the owner decided after their trials (`decided`, below). That last rule is what
// keeps a new model from judging, or being drawn, before its trials: adding one to JUDGE_MODEL_POOL or a judge panel's
// list stops the service, rather than quietly making it a judge.

import { DEFAULT_MODEL_POOL, companyOf, modelPool, newModels, optInModels, panelModels, priceCapChecked, tierModels, trialedJudges, type JudgeEnv } from "./judge.ts";
import { DEFAULT_REVIEW_3_MODELS, reviewModels } from "./review.ts";
import { adviceModels } from "./advice.ts";
import { hasPriceRows } from "./prices.ts";

export type SettingsEnv = JudgeEnv & { REVIEW_MODEL?: string; REVIEW_3_MODELS?: string; REVIEW_3_PRO_MODELS?: string; REVIEW_5_MODELS?: string; ADVICE_3_MODELS?: string };
const split = (s?: string) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);

/** A review panel's setting with every model it names, or the code's own default. reviewModels cuts a list to the tier's
 * size; here a model too many has to show, with whatever else is wrong with it. */
const panelAsSet = (set: string | undefined, tier: "review-3" | "review-3-pro" | "review-5", env: SettingsEnv) => (set ? split(set) : reviewModels(tier, env));

/** Each setting that picks default models, with the models it gives: as set, or the code's own default for it. */
export function defaultModelsBySetting(env: SettingsEnv): Record<string, string[]> {
  return {
    MODEL_POOL: modelPool(env),
    REVIEW_MODEL: reviewModels("review", env),
    REVIEW_3_MODELS: panelAsSet(env.REVIEW_3_MODELS, "review-3", env),
    REVIEW_3_PRO_MODELS: panelAsSet(env.REVIEW_3_PRO_MODELS, "review-3-pro", env),
    REVIEW_5_MODELS: panelAsSet(env.REVIEW_5_MODELS, "review-5", env),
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
  // Each review panel must be whole, as its setting is written: five models from five companies on review-5, three from
  // three on the others. A six-model setting stops the service; it isn't cut to five (found by the review-3 of Nov 28,
  // part A). A setting with one or two models, or one company twice, would sell fewer independent readers at the full price.
  const given = defaultModelsBySetting(env);
  const r5 = given.REVIEW_5_MODELS;
  if (r5.length !== 5 || new Set(r5.map(companyOf)).size !== 5) out.push(`REVIEW_5_MODELS gives ${r5.join(", ")}: review-5 takes five models from five different companies.`);
  const pro = given.REVIEW_3_PRO_MODELS;
  if (pro.length !== 3 || new Set(pro.map(companyOf)).size !== 3) out.push(`REVIEW_3_PRO_MODELS gives ${pro.join(", ")}: review-3-pro takes three models from three different companies.`);
  const r3 = given.REVIEW_3_MODELS;
  if (r3.length !== 3 || new Set(r3.map(companyOf)).size !== 3) out.push(`REVIEW_3_MODELS gives ${r3.join(", ")}: review-3 takes three models from three different companies.`);
  const a3 = given.ADVICE_3_MODELS;
  if (a3.length !== 3 || new Set(a3.map(companyOf)).size !== 3) out.push(`ADVICE_3_MODELS gives ${a3.join(", ")}: the advice tier takes three models from three different companies.`);
  // The new models that may sit on a review panel by default, by the owner's decisions: any on review-5 (Nov 27) and on
  // review-3-pro (Nov 28); on review-3 the ones that the code's own default names (review.ts DEFAULT_REVIEW_3_MODELS), and
  // no other: a setting alone can't put an untried model on it.
  const decided: Record<string, (m: string) => boolean> = { REVIEW_5_MODELS: () => true, REVIEW_3_PRO_MODELS: () => true, REVIEW_3_MODELS: (m) => split(DEFAULT_REVIEW_3_MODELS).includes(m) };
  for (const [key, models] of Object.entries(given))
    for (const m of new Set(models)) if (news.includes(m) && !decided[key]?.(m)) out.push(`${key} gives ${m}, a new model (NEW_MODELS): a new model is never drawn and never a default. Change ${key}, or take ${m} out of NEW_MODELS once its trials are done.`);
  for (const m of trialedJudges(env)) if (!news.includes(m)) out.push(`TRIALED_JUDGES: ${m} isn't in NEW_MODELS. TRIALED_JUDGES lists only new models that passed a judge trial.`);
  return out;
}
