import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pageWith } from "../../extension-agent/tests/harness";
import type * as Engine from "./formEngine";
import { matchOption, plan, singleNumber, standingAnswer, type FormQuestion } from "./formEngine";

/** The older extension's (CUS Assist) form engine. */

declare const T: typeof Engine;
const q = (over: Partial<FormQuestion>): FormQuestion => ({ id: "q0", kind: "text", inputType: "text", label: "Question", required: false, ...over });
const planned = (question: Partial<FormQuestion>, answer: string | boolean | string[] | null, fromPerson = false) => {
  const p = plan(q(question), { id: "q0", answer }, fromPerson);
  return "skip" in p ? null : p.value;
};

describe("deciding an answer", () => {
  it("only ever picks an option the form has", () => {
    assert.equal(matchOption("yes", ["Yes, I am", "No"]), 0);
    assert.equal(matchOption("no", ["None", "Not sure"]), null);
    assert.equal(matchOption("degree", ["Bachelor's degree", "Master's degree"]), null, "two could match");
    assert.equal(planned({ kind: "select", options: ["15 days", "30 days"] }, "45 days"), null);
  });

  it("never fills identity numbers, attestations or self-identification", () => {
    assert.equal(planned({ label: "Passport number" }, "X123"), null);
    assert.equal(planned({ kind: "checkbox", label: "I certify that this is true and correct" }, true), null);
    assert.deepEqual(planned({ kind: "select", label: "Gender", options: ["Female", "Male", "Prefer not to say"] }, "Female"), [2]);
    assert.deepEqual(planned({ kind: "select", label: "Gender", options: ["Female", "Male", "Prefer not to say"] }, "Female", true), [0], "a person's own saved answer is used");
  });

  it("gives plain numbers where a number is wanted, and respects length limits", () => {
    assert.equal(singleNumber("3 to 6 years"), "3");
    assert.equal(planned({ label: "How many years of Java?" }, "3 years"), "3");
    assert.equal(planned({ inputType: "number", label: "Expected salary" }, "5,00,000"), "500000");
    assert.equal(planned({ inputType: "date", label: "Start date" }, "soon"), null);
    assert.equal(planned({ maxLength: 5 }, "too long"), null);
  });

  it("answers recurring questions the same way every time", () => {
    assert.equal(standingAnswer("Set alert for similar jobs as Java Developer"), true);
    assert.equal(standingAnswer("Mark job as a top choice"), false);
    assert.equal(standingAnswer("Years of experience"), null);
  });
});

it("fills a whole form and reports the required question nobody has answered", async () => {
  const page = await pageWith(
    `<form>
      <label>Full name <input name="name"></label><label>Email <input type="email" name="email"></label>
      <label for="y">How many years of Java? *</label><input id="y" required>
      <fieldset><legend>Do you need sponsorship? *</legend><input type="radio" id="v1" name="v" required aria-label="Do you need sponsorship?"><label for="v1">Yes</label><input type="radio" id="v2" name="v" aria-label="Do you need sponsorship?"><label for="v2">No</label></fieldset>
      <label for="n">Notice period *</label><select id="n" required><option value="">Select</option><option>15 days</option><option>30 days</option></select>
      <label for="c">Current CTC *</label><input id="c" required>
      <input name="website_hp_field" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px">
      <input type="file" name="cover_letter"><input type="file" name="resume">
    </form>`,
    "lib/automation/formEngine"
  );
  const got = await page.evaluate(async () => {
    const basics = T.fillBasics({ name: "Asha Rao", email: "asha@example.com" }, new File(["%PDF"], "asha.pdf"));
    const needed: string[] = [];
    const result = await T.runQuestions({ title: "Java Developer", company: "Acme" }, undefined, {
      lookupSaved: async (asked) => new Map(asked.filter((a) => /notice/i.test(a.label)).map((a) => [a.id, { answer: "30 days", savedId: "s1" }])),
      askModel: async (questions) => questions.map((x) => ({ id: x.id, answer: /java/i.test(x.label) ? "4 years" : /sponsor/i.test(x.label) ? "No" : null })),
      markUsed: async () => undefined,
      recordNeeded: async (list) => needed.push(...list.map((x) => x.label)),
    });
    const v = (s: string) => document.querySelector<HTMLInputElement>(s)!;
    return { basics, missing: result.requiredMissing, fromSaved: result.fromSaved, needed, form: [v("[name=name]").value, v("[name=email]").value, v("#y").value, v("#v2").checked, v("#n").value, v("#c").value, v("[name=website_hp_field]").value, v("[name=resume]").files?.[0]?.name, v("[name=cover_letter]").files?.length] };
  });
  assert.deepEqual(got.form, ["Asha Rao", "asha@example.com", "4", true, "30 days", "", "", "asha.pdf", 0]);
  assert.deepEqual([got.missing, got.needed, got.fromSaved], [["Current CTC"], ["Current CTC"], 1]);
});
