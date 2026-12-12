// Grok as the third judging company. Stage A: xAI became a company the judges may come from, so Grok 4.7, already an
// opt-in model, could be named as a judge. Stage B, after its judge trial (Dec 12, 2026: ten cases, two at full size
// with weighted criteria): Grok joins the judges' pool and judge-3's default panel, so judge-3's default has three
// companies and is open.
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

test("Grok is drawn: it's in the judges' pool and judge-3's default, and judge-3's default is open", () => {
  assert.ok(judgePool(LIVE).includes(GROK));
  assert.deepEqual(String(LIVE.PANEL_3_MODELS).split(","), ["openai/gpt-6-luna", "google/gemini-3.7-flash", GROK]);
  assert.equal(judgeTierClosed(LIVE, "judge-3"), null);
  assert.equal(judgeTierClosed(LIVE, "judge-2"), null);
  // Without Grok, judge-3's default would wait for a third company again.
  const before = { ...LIVE, JUDGE_MODEL_POOL: "openai/gpt-6-luna,google/gemini-4-argon,google/gemini-3.7-flash", PANEL_3_MODELS: "openai/gpt-6-luna,google/gemini-3.7-flash" };
  assert.match(judgeTierClosed(before, "judge-3") ?? "", /needs a third AI company/);
});

test("a judge trial can still keep Grok out (JUDGE_EXCLUDE), and Claude stays off while its switch is", () => {
  assert.ok(!judgeAllowed({ ...LIVE, JUDGE_EXCLUDE: GROK }).includes(GROK));
  assert.notEqual(LIVE.CLAUDE_JUDGES_ENABLED, "true");
  assert.ok(!judgeAllowed(LIVE).some((m) => companyOf(m) === "anthropic"));
});
