// The review-5 vectors (scripts/gen-review5-vectors.mjs), for 3.0's clients and MCP: every signature checks out with
// the published client (except the tampered one), the three valid cases recompute from their own votes, and every
// signed-but-inconsistent case breaks a rule the notes name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { verifySignature } from "agent-referee-client";
import { decideReview } from "../src/review.ts";
import { companyOf } from "../src/judge.ts";
import { sha256Hex } from "../src/logic.ts";

const v = JSON.parse(await readFile(new URL("./fixtures/review5-vectors.json", import.meta.url), "utf8"));

/** The checks the notes list, as a client would do them after the signature. Returns null or the first problem. */
async function problem(p: any, given: { task: string; output: string }): Promise<string | null> {
  if (p.type !== "review" || p.tier !== "review-5") return "tier";
  if (p.reviewers.decision_rule !== "majority") return "rule";
  const ms: string[] = p.reviewers.models;
  if (ms.length !== 5 || p.votes.length !== 5) return "count";
  if (p.votes.some((x: any, i: number) => x.model !== ms[i])) return "vote model";
  if (new Set(ms.map(companyOf)).size !== 5) return "companies";
  if (p.task_sha256 !== (await sha256Hex(given.task)) || p.output_sha256 !== (await sha256Hex(given.output))) return "hash";
  const d = decideReview("majority", p.votes.map((x: any) => x.verdict));
  if (JSON.stringify(d.tally) !== JSON.stringify(p.result.tally)) return "tally";
  if (d.verdict !== p.result.verdict) return "verdict";
  if (p.result.unanimous !== (new Set(p.votes.map((x: any) => x.verdict)).size === 1)) return "unanimous";
  return null;
}

test("review-5 vectors: signatures, the three valid cases, and every bad case caught", async () => {
  assert.equal(v.cases.length, 13);
  assert.deepEqual(v.cases.filter((c: any) => c.expect.ok).map((c: any) => [c.id, c.expect.verdict]), [["valid-pass", "pass"], ["valid-fail", "fail"], ["valid-split", "split"]]);
  for (const c of v.cases) {
    const sig = await verifySignature(c.receipt, [v.public_key]);
    assert.equal(sig, c.id !== "bad-signature", `${c.id}: signature`);
    const why = sig ? await problem(c.receipt.payload, c.given) : "signature";
    if (c.expect.ok) {
      assert.equal(why, null, c.id);
      assert.equal(c.receipt.payload.result.verdict, c.expect.verdict, c.id);
    } else assert.notEqual(why, null, `${c.id} passed every check`);
  }
  assert.equal(v.cases.find((c: any) => c.id === "valid-fail").receipt.payload.funding, "team");
});
