import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runScenario } from "./scenario";

/**
 * From Naukri to the employer's own site. On 2026-12-30 ten open jobs were skipped as "already applied" or "no longer listed": the browser had
 * refused the company's tab, and the AI judged the job from Naukri's "Apply Confirmation" page.
 */

const JOB = "https://www.naukri.com/job-listings-full-stack-developer-fruxinfo-ahmedabad-301226012345";
const CONFIRM = "https://www.naukri.com/myapply/saveApply";
const COMPANY = "https://fruxinfo.example/full-stack-developer-interview";
const text = `<p>${"Build web applications with Node and React in Ahmedabad. ".repeat(8)}</p>`;
const jobPage = (onclick: string) => `<main><h1>Full Stack Developer</h1>${text}<button id="company-site-button" onclick="${onclick}">Apply on company site</button></main>`;
const confirmation = (extra = "") => `<title>Apply Confirmation</title><h2>You have been redirected to the company website to complete your application</h2>${extra}<h3>Jobs you might be interested in</h3><div><h4>PHP Developer</h4><button onclick="fetch('/wrong',{method:'POST',body:'wrong job'})">Apply</button></div>`;
const company = `<title>Full Stack Developer Job at Fruxinfo | 2+ Years Exp</title>${text}<ul><li>Collaborate with UI/UX designers and project managers.</li></ul><h4>Apply Now</h4><button onclick="document.getElementById('w').hidden=false;this.remove()">Apply Now →</button><form id="w" hidden method="post" action="/done"><label>First name <input name="f" required></label><button>Submit</button></form>`;
const base = {
  portal: "NAUKRI",
  title: "Full Stack Developer",
  url: JOB,
  jobUrl: JOB,
  // What the AI really said about these pages.
  aiSays: (url: string) => (url.includes("naukri") ? { status: "already_applied", reason: "The application was redirected to the company website and the confirmation page shows it was already processed" } : { status: "give_up", reason: "nothing to press" }),
};

describe("Naukri: apply on the company's site", { concurrency: 4 }, () => {
  it("the page opens nothing by itself: the link on the confirmation page is followed and the company's form is sent", async () => {
    const r = await runScenario({ ...base, pages: { [JOB]: jobPage(`location.href='${CONFIRM}'`), [CONFIRM]: confirmation(`<a href="${COMPANY}">Click here to continue</a>`), [COMPANY]: company, "https://fruxinfo.example/done": "<h1>Thank you for applying</h1>" } });
    assert.deepEqual([r.outcome, r.sent], ["APPLIED", ["f=Asha"]], r.log.join("\n"));
  });

  it("no link anywhere: the job is opened again up to three times, then a person is asked; never skipped, nothing wrong pressed", async () => {
    const r = await runScenario({ ...base, press: /^Apply$/, pages: { [JOB]: jobPage(`location.href='${CONFIRM}'`), [CONFIRM]: confirmation() } });
    assert.deepEqual([r.outcome, r.sent, r.sentAway], ["NEEDS_HUMAN", [], 3], r.log.join("\n"));
    assert.match(r.reason ?? "", /did not open the company's site after 3 tries/);
  });

  it("a link that asks for a new tab is opened by the extension", async () => {
    const r = await runScenario({ ...base, pages: { [JOB]: `<main><h1>Full Stack Developer</h1>${text}<a target="_blank" rel="noopener" href="${COMPANY}">Apply on company site</a></main>`, [COMPANY]: company, "https://fruxinfo.example/done": "<h1>Thank you for applying</h1>" } });
    assert.deepEqual([r.outcome, r.sent, r.opened], ["APPLIED", ["f=Asha"], 1], r.log.join("\n"));
  });
});

describe("a job is only skipped on proof", { concurrency: 4 }, () => {
  const site = "https://jobs.acme.example/full-stack";
  const wrong = (status: string) => ({ ...base, url: site, jobUrl: undefined, aiSays: () => ({ status, reason: "it looks finished" }) });
  const dead = `<h1>Full Stack Developer</h1>${text}`;

  for (const status of ["already_applied", "not_available", "done"])
    it(`the AI's "${status}" without proof does not end the job as skipped or applied`, async () => {
      const r = await runScenario({ ...wrong(status), pages: { [site]: dead } });
      assert.equal(r.outcome, "NEEDS_HUMAN", r.log.join("\n"));
      assert.ok(r.claims.length >= 3, "asked again each time");
    });

  it("a job the page really calls closed is skipped, with the page's words as the reason", async () => {
    const r = await runScenario({ ...wrong("not_available"), pages: { [site]: `<h1>Full Stack Developer</h1><p>This job has expired.</p>${text}` }, verdict: (_c, t) => ({ final: t.includes("This job has expired"), reason: "The posting expired", evidence: "This job has expired" }) });
    assert.equal(r.outcome, "SKIPPED", r.log.join("\n"));
    assert.match(r.reason ?? "", /the page says "This job has expired"/);
  });

  it("'thank you for your interest' on a careers page is not a sent application", async () => {
    const r = await runScenario({ ...base, url: "https://in.indeed.com/viewjob", portal: "INDEED", jobUrl: undefined, pages: { "https://in.indeed.com/viewjob": `<main><h1>Full Stack Developer</h1>${text}<a href="${COMPANY}">Apply on company site</a></main>`, [COMPANY]: `<p>Thank you for your interest in Fruxinfo.</p>${company}`, "https://fruxinfo.example/done": "<h1>Thank you for applying</h1>" } });
    assert.deepEqual([r.outcome, r.sent], ["APPLIED", ["f=Asha"]], r.log.join("\n"));
  });
});
