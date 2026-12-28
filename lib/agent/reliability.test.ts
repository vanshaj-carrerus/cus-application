import { test } from "node:test";
import assert from "node:assert/strict";
import type { IAgentJob } from "@/lib/models/AgentRun";
import { portalReliability } from "./reliability";

let n = 0;
const job = (over: Partial<IAgentJob> = {}): IAgentJob => ({ portal: "INDEED", jobId: String(++n), title: "Engineer", outcome: "APPLIED", at: new Date(2026, 11, 1, 0, n), ...over });
const approved = (corrected: string[] = []) => ({ decision: "APPROVED" as const, corrected });
const one = (jobs: IAgentJob[], supervised = true) => portalReliability([{ supervised, jobs }])[0];

test("a portal is ready after five supervised applications sent unchanged", () => {
  assert.equal(one(Array.from({ length: 4 }, () => job({ review: approved() }))).status, "TESTING");
  const five = one(Array.from({ length: 5 }, () => job({ review: approved() })));
  assert.deepEqual([five.status, five.checked, five.clean], ["READY", 5, 5]);
});

test("unsupervised applications never prove a portal", () => {
  const r = one(Array.from({ length: 30 }, () => job()), false);
  assert.deepEqual([r.status, r.checked, r.applied], ["UNTESTED", 0, 30]);
});

test("corrections, refusals and failures count against it, and are listed as problems", () => {
  const r = one([
    job({ review: approved() }),
    job({ review: approved(["Notice period"]) }),
    job({ review: approved(["Notice period"]) }),
    job({ outcome: "SKIPPED", review: { decision: "WRONG_ANSWERS", corrected: [] } }),
    job({ outcome: "FAILED", reason: "Out of time or steps for this job" }),
  ]);
  assert.deepEqual([r.status, r.checked, r.clean, r.notFinished], ["NEEDS_WORK", 5, 1, 1]);
  assert.deepEqual(r.problems[0], { text: "Corrected: Notice period", count: 2 });
});

test("an application sent without a recorded approval isn't counted as clean", () => {
  assert.equal(one([job()]).clean, 0);
});

test("jobs skipped on sight say nothing, and only the latest ten count", () => {
  assert.equal(one([job({ outcome: "SKIPPED", reason: "Already applied" })]).status, "UNTESTED");
  const old = Array.from({ length: 10 }, () => job({ outcome: "FAILED", reason: "x" }));
  const recent = Array.from({ length: 10 }, () => job({ review: approved() }));
  assert.equal(one([...old, ...recent]).status, "READY");
});

test("the same problem with different numbers is one problem, in its newest wording", () => {
  const r = one([job({ outcome: "FAILED", reason: "Server said 500" }), job({ outcome: "FAILED", reason: "Server said 502" })]);
  assert.deepEqual(r.problems, [{ text: "Server said 502", count: 2 }]);
});
