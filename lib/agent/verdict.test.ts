import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { judgePanel } from "./verdict";

const NAUKRI = "Apply Confirmation. You have been redirected to the company website to complete your application. Jobs you might be interested in: Full Stack Developer, PHP Developer";

describe("a job only ends on words that are on the page", () => {
  it("being redirected to the company's site is never proof, even when every model says so", () => {
    const say = { proven: true, evidence: "You have been redirected to the company website", reason: "Already applied" };
    assert.equal(judgePanel([say, say, say], NAUKRI).final, false);
  });
  it("a quote that is not on the page does not count", () => {
    const say = { proven: true, evidence: "This job is no longer available", reason: "Closed" };
    assert.equal(judgePanel([say, say], NAUKRI).final, false);
  });
  it("most models must agree, with a real quote", () => {
    const page = "Full Stack Developer at Acme. This job has expired. See similar jobs";
    const yes = { proven: true, evidence: "This job has expired", reason: "The posting expired" };
    const no = { proven: false, reason: "not sure", next: "press Apply now" };
    assert.deepEqual([judgePanel([yes, yes, no], page).final, judgePanel([yes, no], page).final, judgePanel([], page).final], [true, false, false]);
    assert.equal(judgePanel([yes, no, no], page).next, "press Apply now");
  });
});
