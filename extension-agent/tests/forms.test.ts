import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Page } from "playwright";
import type * as Dom from "../src/dom";
import type * as Forms from "../src/forms";
import { pageWith } from "./harness";

type TT = typeof Dom & typeof Forms;
declare const T: TT;

const CANDIDATE: Forms.Candidate = { name: "Asha Rao", firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+91 98765 43210", city: "Ahmedabad", state: "Gujarat", country: "India", postalCode: "380001", linkedinUrl: "https://linkedin.com/in/asha", githubUrl: "https://github.com/asha" };

const open = (html: string) => pageWith(html, "extension-agent/src/dom", "extension-agent/src/forms");
const field = (label: string, control: string) => `<div class="row"><label>${label} ${control}</label></div>`;

/** What the form reader sees. */
const read = (page: Page) => page.evaluate(() => T.collectFields(document.body, false).map((f) => ({ kind: f.kind, needs: f.needs, ...f.q })));

/** Answers the fields by label, the way the AI's reply is applied. Returns the log lines. */
const fill = (page: Page, answers: Record<string, string | boolean>) =>
  page.evaluate(async (answers) => {
    const fields = T.collectFields(document.body, false);
    const list = fields.flatMap((f) => {
      const hit = Object.entries(answers).find(([label]) => f.q.label.includes(label));
      return hit ? [typeof hit[1] === "boolean" ? { id: f.id, checked: hit[1] } : { id: f.id, value: hit[1] }] : [];
    });
    return T.applyAnswers(fields, list, new File(["%PDF"], "asha.pdf", { type: "application/pdf" }));
  }, answers);

/** The answer typed without the AI, for a text box with this label. */
const quick = (page: Page, label: string, attrs = "") =>
  page.evaluate(
    ({ label, attrs, c }) => {
      document.body.innerHTML = `<label for="x">${label}</label><input id="x" ${attrs}>`;
      return T.quickAnswer(T.collectFields(document.body, false)[0], c, false);
    },
    { label, attrs, c: CANDIDATE }
  );

describe("reading a form", { concurrency: 6 }, () => {
  it("reads every ordinary control with its question, options and state", async () => {
    const page = await open(`
      <form>
        ${field("Full name *", '<input required>')}
        ${field("About you", "<textarea></textarea>")}
        ${field("Notice period", '<select><option value="">Select an option</option><option>15 days</option><option>30 days</option></select>')}
        <fieldset><legend>Are you authorised to work in India?</legend><label><input type="radio" name="auth">Yes</label><label><input type="radio" name="auth">No</label></fieldset>
        ${field("I agree to the terms", '<input type="checkbox">')}
        <label>Resume <input type="file" accept=".pdf"></label>
        <input type="hidden" name="csrf" value="x"><input type="password">
      </form>`);
    const got = await read(page);
    assert.deepEqual(got.map((f) => f.kind), ["text", "text", "select", "radio", "checkbox", "file"]);
    assert.equal(got[0].required, true);
    assert.deepEqual(got[2].options, ["15 days", "30 days"]);
    assert.equal(got[3].label, "Are you authorised to work in India?");
    assert.deepEqual(got[3].options, ["Yes", "No"]);
    assert.ok(got.filter((f) => f.kind !== "checkbox").every((f) => f.needs));
  });

  it("an answered control doesn't need an answer; one the site rejected does", async () => {
    const page = await open(`
      ${field("City", '<input value="Pune">')}
      <div><label for="y">Years</label><input id="y" value="five" aria-invalid="true" aria-describedby="e"><span id="e">Enter a whole number</span></div>`);
    const [city, years] = await read(page);
    assert.equal(city.needs, false);
    assert.deepEqual([years.needs, years.error], [true, "Enter a whole number"]);
  });

  it("one field's error isn't blamed on the field next to it", async () => {
    const page = await open(`<form><div><label for="a">Name</label><input id="a" value="Asha"></div><div><label for="b">Years</label><input id="b" value="x"><p class="field-error">Numbers only</p></div></form>`);
    const [name, years] = await read(page);
    assert.equal(name.error, undefined);
    assert.equal(years.error, "Numbers only");
  });

  it("dashes around the placeholder still mean nothing is chosen", async () => {
    for (const text of ["-- Select --", "--", "— Please choose —", "Select...", ""]) {
      const page = await open(field("Gender", `<select><option value="0">${text}</option><option>Female</option><option>Male</option></select>`));
      const [f] = await read(page);
      assert.deepEqual([text, f.needs, f.options], [text, true, ["Female", "Male"]]);
      await page.close();
    }
  });

  it("'None' is a real answer when the site gives it a value", async () => {
    const page = await open(field("Visa held", `<select><option value="">Select</option><option value="none">None</option><option value="h1b">H-1B</option></select>`));
    assert.deepEqual((await read(page))[0].options, ["None", "H-1B"]);
  });

  it("sees into web components", async () => {
    const page = await open(`<my-form></my-form>`);
    await page.evaluate(() => {
      document.querySelector("my-form")!.attachShadow({ mode: "open" }).innerHTML = `<label for="p">Phone</label><input id="p" type="tel">`;
    });
    await page.waitForTimeout(750); // the reader looks for new components every 0.7 s
    assert.equal((await read(page))[0]?.label, "Phone");
  });

  it("leaves alone boxes that no person could see", async () => {
    const page = await open(`${field("Email", "<input>")}<div style="position:absolute;left:-9999px" aria-hidden="true"><label>Website <input name="website" tabindex="-1" autocomplete="off"></label></div>`);
    assert.deepEqual((await read(page)).map((f) => f.label), ["Email"]);
  });

  it("reads choices built from plain elements (role=radio) and rich text boxes", async () => {
    const page = await open(`
      <div role="radiogroup" aria-label="Willing to relocate?"><div role="radio" aria-checked="false" tabindex="0">Yes</div><div role="radio" aria-checked="false" tabindex="0">No</div></div>
      <div class="chat"><p>What is your current location?</p><div contenteditable="true" style="min-height:30px;width:200px;border:1px solid"></div></div>`);
    const got = await read(page);
    assert.deepEqual([got[0].kind, got[0].label, got[0].options, got[0].needs], ["radio", "Willing to relocate?", ["Yes", "No"], true]);
    assert.deepEqual([got[1].kind, got[1].label, got[1].needs], ["text", "What is your current location?", true]);
  });
});

describe("filling a form", { concurrency: 6 }, () => {
  it("puts each answer into its control, and the page's own code notices", async () => {
    const page = await open(`
      <form>
        ${field("Full name", '<input id="n">')}
        ${field("Why this job?", '<textarea id="w" maxlength="20"></textarea>')}
        ${field("Notice period", '<select id="s"><option value="">Select</option><option value="15">15 days</option><option value="30">30 days</option></select>')}
        <fieldset><legend>Need sponsorship?</legend><label><input type="radio" name="v" value="y">Yes</label><label><input type="radio" name="v" value="n">No</label></fieldset>
        ${field("I agree", '<input id="c" type="checkbox">')}
        <label>Upload resume <input id="r" type="file"></label>
        <label>Cover letter file <input id="cl" type="file"></label>
      </form>`);
    await page.evaluate(() => {
      (window as unknown as { heard: string[] }).heard = [];
      document.addEventListener("change", (e) => (window as unknown as { heard: string[] }).heard.push((e.target as HTMLElement).id || "radio"));
    });
    await fill(page, { "Full name": "Asha Rao", "Why this job": "Because the work matches my experience", "Notice period": "30 days", "Need sponsorship": "No", "I agree": true, "Upload resume": "resume", "Cover letter": "resume" });
    const got = await page.evaluate(() => {
      const v = (id: string) => document.getElementById(id) as HTMLInputElement;
      return { n: v("n").value, w: v("w").value, s: v("s").value, v: document.querySelector<HTMLInputElement>("input[name=v]:checked")?.value, c: v("c").checked, r: v("r").files?.[0]?.name, cl: v("cl").files?.length, heard: (window as unknown as { heard: string[] }).heard };
    });
    assert.deepEqual({ ...got, heard: [...new Set(got.heard)].sort() }, { n: "Asha Rao", w: "Because the work mat", s: "30", v: "n", c: true, r: "asha.pdf", cl: 0, heard: ["c", "n", "r", "radio", "s", "w"] });
  });

  it("ticks styled boxes whose real input is hidden", async () => {
    const page = await open(`<fieldset><legend>Remote?</legend><input type="radio" id="a" name="q" style="opacity:0;position:absolute"><label for="a">Yes</label><input type="radio" id="b" name="q" style="opacity:0;position:absolute"><label for="b">No</label></fieldset>`);
    await fill(page, { "Remote?": "No" });
    assert.equal(await page.evaluate(() => document.querySelector<HTMLInputElement>("input:checked")?.id), "b");
  });

  it("picks from a search-as-you-type list", async () => {
    const page = await open(combo(["Ahmednagar, Maharashtra, India", "Ahmedabad, Gujarat, India"]));
    await fill(page, { City: "Ahmedabad" });
    assert.equal(await page.inputValue("#city"), "Ahmedabad, Gujarat, India");
  });

  it("never picks an unrelated suggestion just because it is first", async () => {
    const page = await open(combo(["Paris, France", "Lyon, France"]));
    const log = await fill(page, { City: "Ahmedabad" });
    assert.notEqual(await page.inputValue("#city"), "Paris, France");
    assert.deepEqual(log, []);
  });

  it("answers plain-element choices and rich text boxes", async () => {
    const page = await open(`
      <div role="radiogroup" aria-label="Willing to relocate?"><div role="radio" aria-checked="false">Yes</div><div role="radio" aria-checked="false">No</div></div>
      <div class="chat"><p>Current location?</p><div id="ce" contenteditable="true" style="min-height:30px;width:200px"></div></div>
      <script>document.querySelectorAll('[role=radio]').forEach(r => r.addEventListener('click', () => { document.querySelectorAll('[role=radio]').forEach(o => o.setAttribute('aria-checked', String(o === r))); }));</script>`);
    await fill(page, { "Willing to relocate": "Yes", "Current location": "Ahmedabad" });
    assert.equal(await page.textContent('[aria-checked="true"]'), "Yes");
    assert.equal(await page.innerText("#ce"), "Ahmedabad");
  });

  it("doesn't claim to have filled a box that refused the value", async () => {
    const page = await open(field("Start date", '<input type="date" id="d">'));
    assert.deepEqual(await fill(page, { "Start date": "in two weeks" }), []);
    assert.equal((await fill(page, { "Start date": "2027-01-15" })).length, 1);
  });
});

describe("choosing the right option", () => {
  it("matches whole words, never the inside of another word", async () => {
    const page = await open("");
    const pick = (options: string[], wanted: string) => page.evaluate(({ options, wanted }) => T.bestOption(options.map((text) => ({ text })), wanted)?.text, { options, wanted });
    assert.equal(await pick(["None of these", "No, I do not", "Yes"], "No"), "No, I do not");
    assert.equal(await pick(["Not sure", "Yes"], "No"), undefined);
    assert.equal(await pick(["Female", "Male"], "Male"), "Male");
    assert.equal(await pick(["Woman", "Man"], "Man"), "Man");
    assert.equal(await pick(["Yes, I need sponsorship", "No"], "Yes"), "Yes, I need sponsorship");
    assert.equal(await pick(["Bachelor's Degree", "Master's Degree"], "Master of Science"), "Master's Degree");
    assert.equal(await pick(["United States (+1)", "India (+91)"], "India"), "India (+91)");
    assert.equal(await pick(["0-1 years", "2-4 years", "5+ years"], "3"), undefined);
    assert.equal(await pick(["C", "C++", "C#"], "C++"), "C++");
  });

  it("never turns a refusal into an acceptance", async () => {
    const page = await open("");
    const pick = (options: string[], wanted: string) => page.evaluate(({ options, wanted }) => T.bestOption(options.map((text) => ({ text })), wanted)?.text, { options, wanted });
    assert.equal(await pick(["I am a protected veteran", "I prefer not to say"], "I am not a protected veteran"), undefined);
    assert.equal(await pick(["I require sponsorship", "I do not require sponsorship"], "I do not need sponsorship"), "I do not require sponsorship");
  });
});

describe("answers typed without the AI", () => {
  it("knows the candidate's own details", async () => {
    const page = await open("");
    assert.equal(await quick(page, "First name *"), "Asha");
    assert.equal(await quick(page, "Last name"), "Rao");
    assert.equal(await quick(page, "Full name"), "Asha Rao");
    assert.equal(await quick(page, "Email address"), CANDIDATE.email);
    assert.equal(await quick(page, "Mobile number"), CANDIDATE.phone);
    assert.equal(await quick(page, "Mobile number", 'maxlength="10"'), "9876543210");
    assert.equal(await quick(page, "City"), "Ahmedabad");
    assert.equal(await quick(page, "State"), "Gujarat");
    assert.equal(await quick(page, "State / Province"), "Gujarat");
    assert.equal(await quick(page, "PIN code"), "380001");
    assert.equal(await quick(page, "LinkedIn profile"), CANDIDATE.linkedinUrl);
  });

  it("doesn't give the candidate's details where someone or something else is meant", async () => {
    const page = await open("");
    for (const label of ["Emergency contact phone", "Reference first name", "Manager's email", "Referred by (name and email)", "Phone extension", "Please state your salary expectations", "Which city would you relocate to?", "City of birth", "How did you hear about us (LinkedIn, friend, other)?", "Company name", "School name"]) {
      assert.equal(await quick(page, label), null, label);
    }
  });

  it("ticks terms, leaves marketing and personal declarations", async () => {
    const page = await open("");
    const tick = (label: string, checked = false) =>
      page.evaluate(
        ({ label, checked }) => {
          document.body.innerHTML = `<label><input type="checkbox" ${checked ? "checked" : ""}> ${label}</label>`;
          return T.quickCheckbox(T.collectFields(document.body, false)[0]);
        },
        { label, checked }
      );
    assert.equal(await tick("I agree to the privacy policy"), true);
    assert.equal(await tick("I certify the information is accurate"), true);
    assert.equal(await tick("Follow Acme to stay up to date", true), false);
    assert.equal(await tick("I agree to receive text messages about offers"), null);
    assert.equal(await tick("I confirm that I have a disability"), null);
    assert.equal(await tick("I do not consent to my data being processed"), null);
  });

  it("gives a plain number where a number is wanted, and never cuts one short", async () => {
    const page = await open("");
    const figure = (label: string, value: string) =>
      page.evaluate(
        ({ label, value }) => {
          document.body.innerHTML = `<label>${label} <input></label>`;
          return T.figureFor(T.collectFields(document.body, false)[0], value);
        },
        { label, value }
      );
    assert.equal(await figure("Years of experience", "3 years"), "3");
    assert.equal(await figure("Notice period in days", "2 months"), "60");
    assert.equal(await figure("Expected salary", "5,00,000 INR"), "500000");
    assert.equal(await figure("Expected salary", "₹ 1,200,000"), "1200000");
    assert.equal(await figure("Expected CTC (LPA)", "6.5 LPA"), "6.5");
    assert.equal(await figure("Which languages have you used for 3+ years?", "Java 8"), "Java 8");
    assert.equal(await figure("Full name", "Asha 2"), "Asha 2");
  });
});

function combo(options: string[]) {
  return `<label for="city">City</label><input id="city" role="combobox" aria-autocomplete="list"><ul role="listbox" id="list"></ul>
    <script>
      const input = document.getElementById('city'), list = document.getElementById('list');
      input.addEventListener('input', () => {
        if (!input.value) return list.replaceChildren();
        list.replaceChildren(...${JSON.stringify(options)}.map(t => { const li = document.createElement('li'); li.setAttribute('role','option'); li.textContent = t; li.onclick = () => { input.value = t; list.replaceChildren(); }; return li; }));
      });
    </script>`;
}

describe("boxes that look answered but are not", { concurrency: 4 }, () => {
  const phone = (value: string, own: string, attrs = 'type="tel"', label = "Contact No. *") =>
    open(field(label, `<input ${attrs} value="${value}">`)).then((page) =>
      page.evaluate(({ c }) => { const f = T.collectFields(document.body, false)[0]; return { needs: f.needs, answer: T.quickAnswer(f, c, false) }; }, { c: { ...CANDIDATE, phone: own } })
    );

  it("a phone box that only shows a country's code gets the whole number", async () => {
    assert.deepEqual(await phone("+91", "9876543210"), { needs: true, answer: "+919876543210" });
    assert.deepEqual(await phone("+91 ", "09876543210", "", "Phone"), { needs: true, answer: "+919876543210" });
    assert.deepEqual(await phone("+91", "+91 98765 43210"), { needs: true, answer: "+919876543210" });
    assert.deepEqual(await phone("+91", "+1 555 010 9999"), { needs: true, answer: "+15550109999" }, "the candidate's own country wins");
    assert.equal((await phone("+91 98765 43210", "9876543210")).needs, false, "a full number is left alone");
  });

  it("an experience that starts at 0 is asked once; other zeros are left alone", async () => {
    const page = await open(field("No. of Experience *", '<input value="0">') + field("Open offers", '<input value="0">'));
    assert.deepEqual((await read(page)).map((q) => q.needs), [true, false]);
    await fill(page, { Experience: "0" });
    assert.deepEqual((await read(page)).map((q) => q.needs), [false, false], "a fresher's own 0 is an answer");
  });

  it("a plain red 'is required' under a box is its error; a grey hint is not", async () => {
    const page = await open('<div><div><label>City</label><input value="x"></div><p style="color:rgb(211,47,47)">City is required</p></div><div><div><label>Area</label><input value="y"></div><p style="color:rgb(90,90,90)">Area is required</p></div>');
    assert.deepEqual((await read(page)).map((q) => q.error), ["City is required", undefined]);
  });
});
