// Grok as the third judging company, stage A: xAI becomes a company the judges may come from, so Grok 4.7, already an
// opt-in model, may be named as a judge (an exact list, an agreed set or a judge-3 pick). Nothing is drawn differently:
// the judges' pool and judge-3's default stay OpenAI and Google, so judge-3's default stays closed until Grok passes
// its known-answer check (a separate change).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KNOWN_COMPANIES, companyOf, judgeAllowed, judgePool, judgeTierClosed } from "../src/judge.ts";

const GROK = "x-ai/grok-4.7";
const SRC = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
/** The live block's value of a key in wrangler.jsonc (its first one). */
const shipped = (key: string) => SRC.match(new RegExp(`"${key}":\\s*"([^"]*)"`))?.[1];
const LIVE = { JUDGE_MODEL_POOL: shipped("JUDGE_MODEL_POOL"), PANEL_2_MODELS: shipped("PANEL_2_MODELS"), PANEL_3_MODELS: shipped("PANEL_3_MODELS"), JUDGE_EXCLUDE: shipped("JUDGE_EXCLUDE"), CLAUDE_JUDGES_ENABLED: shipped("CLAUDE_JUDGES_ENABLED") };

test("xAI is a company judges may come from, and Grok 4.7 may be named as a judge", () => {
  assert.ok(KNOWN_COMPANIES.includes("x-ai"));
  assert.equal(companyOf(GROK), "x-ai");
  assert.ok(judgeAllowed(LIVE).includes(GROK));
});

test("Grok isn't drawn: the judges' pool and judge-3's default are unchanged, and judge-3's default stays closed", () => {
  assert.ok(!judgePool(LIVE).includes(GROK));
  assert.ok(!String(LIVE.PANEL_3_MODELS).includes(GROK));
  assert.match(judgeTierClosed(LIVE, "judge-3") ?? "", /needs a third AI company/);
  assert.equal(judgeTierClosed(LIVE, "judge-2"), null);
});

test("a judge trial can still keep Grok out (JUDGE_EXCLUDE), and Claude stays off while its switch is", () => {
  assert.ok(!judgeAllowed({ ...LIVE, JUDGE_EXCLUDE: GROK }).includes(GROK));
  assert.notEqual(LIVE.CLAUDE_JUDGES_ENABLED, "true");
  assert.ok(!judgeAllowed(LIVE).some((m) => companyOf(m) === "anthropic"));
});
