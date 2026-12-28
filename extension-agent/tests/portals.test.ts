import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Page } from "playwright";
import type * as Agent from "../src/agent";
import type { Question } from "../src/forms";
import type { SnapEl } from "../src/dom";
import { bundle, getBrowser } from "./harness";

/**
 * The agent's whole job loop on one page flow per portal, with the background worker and the AI played by this file. The pages follow
 * extension/src/portals/PLAYBOOKS.md; they are models of the portals, so a real portal still needs its supervised runs.
 */

declare const T: typeof Agent;
type Message = Record<string, unknown> & { type: string };
interface Scenario {
  portal: string;
  url: string;
  /** Page per address (without its query). */
  pages: Record<string, string>;
  supervised?: boolean;
  answers?: Record<string, string | boolean | null>;
  /** The AI's look at a page with no obvious way on: the text of the element to press. */
  press?: RegExp;
  /** What the person does when asked to check the application. */
  onReview?: (page: Page, sent: string[]) => Promise<void>;
  stopWhenPaused?: boolean;
}

const CANDIDATE = { name: "Asha Rao", firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "9876543210", city: "Ahmedabad" };

async function run(s: Scenario) {
  const context = await (await getBrowser()).newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const sent: string[] = [];
  const log: string[] = [];
  const states: string[] = [];
  let reviews = 0;
  let steps = 0;
  let review: { decision: string; corrected: string[] } | undefined;
  let finish!: (r: { outcome: string; reason?: string }) => void;
  let fail!: (e: unknown) => void;
  const done = new Promise<{ outcome: string; reason?: string }>((resolve, reject) => ([finish, fail] = [resolve, reject]));

  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "POST") sent.push(decodeURIComponent((req.postData() ?? "").replace(/\+/g, " ")));
    const html = s.pages[url.origin + url.pathname];
    await route.fulfill(html === undefined ? { status: 404, body: "" } : { contentType: "text/html", body: `<!doctype html><html><body>${html}</body></html>` });
  });

  await page.exposeFunction("__bg", async (m: Message) => {
    switch (m.type) {
      case "agent:task":
        return { kind: "job" };
      case "agent:note":
        log.push(String(m.text));
        if (m.step) steps++;
        return {};
      case "agent:steps":
        return { steps };
      case "agent:tick":
        return { active: true, over: steps > 70, stop: !!s.stopWhenPaused && states.at(-1) === "PAUSED" };
      case "agent:state":
        states.push(String(m.state));
        if (m.state === "PAUSED") {
          reviews++;
          s.onReview?.(page, sent).catch(fail);
        }
        return { ok: true };
      case "agent:review":
        review = { decision: String(m.decision), corrected: m.corrected as string[] };
        return { ok: true };
      case "agent:fit":
        return { verdict: { fit: true, score: 90, reason: "matches" } };
      case "agent:resume":
        return { resume: { name: "asha.pdf", mime: "application/pdf", base64: "JVBERg==" } };
      case "agent:answer":
        return {
          answers: (m.questions as Question[]).map((q) => {
            const hit = Object.entries(s.answers ?? {}).find(([label]) => q.label.includes(label));
            return !hit || hit[1] === null ? { id: q.id, missing: true } : typeof hit[1] === "boolean" ? { id: q.id, checked: hit[1] } : { id: q.id, value: hit[1] };
          }),
        };
      case "agent:decide": {
        const el = (m.snapshot as { elements: SnapEl[] }).elements.find((e) => s.press?.test(e.text ?? ""));
        return { step: el ? { status: "act", reason: `press ${el.text}`, actions: [{ op: "click", i: el.i }] } : { status: "give_up", reason: "nothing to press" } };
      }
      case "agent:jobDone":
        finish({ outcome: String(m.outcome), reason: m.reason as string });
        return { ok: true };
    }
    return null;
  });
  const task = { seq: 1, portal: s.portal, job: { id: "1", title: "Java Developer", company: "Acme" }, candidate: CANDIDATE, notBefore: 0, history: [], supervised: !!s.supervised };
  await page.addInitScript({
    content: `
      window.chrome = { runtime: { sendMessage: (m, cb) => window.__bg(m).then(cb), lastError: undefined } };
      // The agent's pauses run four times faster here, and its closed panel is opened up so the test can press its buttons.
      const later = window.setTimeout; window.setTimeout = (f, ms, ...a) => later(f, (ms || 0) / 4, ...a);
      const attach = Element.prototype.attachShadow; Element.prototype.attachShadow = function () { return attach.call(this, { mode: "open" }); };
      ${await bundle("extension-agent/src/agent")}
      if (window === window.top) document.addEventListener("DOMContentLoaded", () => window.__bg({ type: "agent:task" }).then(() => T.runJob(${JSON.stringify(task)})));`,
  });

  const timer = setTimeout(() => fail(new Error(`The job never ended. Log:\n${log.join("\n")}`)), 40_000);
  try {
    await page.goto(s.url);
    const result = await done;
    return { ...result, sent, log, states, review, reviews };
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

const decide = (decision: string) => (page: Page) => page.click(`[data-cus-agent="review"] button[data-decision="${decision}"]`);
/** Approves, but first makes sure nothing went out while the person was looking. */
const approve = async (page: Page, sent: string[]) => {
  await page.waitForSelector('[data-cus-agent="review"] button[data-decision="APPROVED"]');
  await page.waitForTimeout(400);
  assert.deepEqual(sent, [], "nothing may be sent before the person approves");
  await decide("APPROVED")(page);
};

const DESCRIPTION = `<main><h1>Java Developer</h1><div class="jobs-description">${"We are looking for a Java developer to build services. ".repeat(8)}</div>`;

const LINKEDIN = `${DESCRIPTION}<button id="open">Easy Apply</button></main>
  <script>
    const steps = [
      '<label>Email <select name="email"><option>Select an option</option><option>asha@example.com</option></select></label><label>Mobile phone number <input name="phone"></label><button data-go>Next</button>',
      '<label>Resume <input type="file" name="resume"></label><label>How many years of Java experience do you have? <input name="years" id="years"></label><span id="err" class="artdeco-inline-feedback"></span><fieldset><legend>Do you need sponsorship?</legend><label><input type="radio" name="visa" value="Yes">Yes</label><label><input type="radio" name="visa" value="No">No</label></fieldset><button data-go>Review</button>',
      '<label>Notice period in days <input name="notice" value="60"></label><label><input type="checkbox" name="follow" checked> Follow Acme to stay up to date with their page.</label><button data-go>Submit application</button>'];
    const data = {}; let at = 0;
    document.getElementById("open").onclick = () => {
      const d = document.createElement("div"); d.setAttribute("role", "dialog"); d.style.cssText = "position:fixed;inset:60px 300px;background:#fff;border:1px solid"; document.body.append(d);
      const show = () => {
        d.innerHTML = "<h2>Apply to Acme</h2>" + steps[at];
        d.querySelector("[data-go]").onclick = async () => {
          const years = d.querySelector("#years");
          if (years && !/^\\d+$/.test(years.value)) { d.querySelector("#err").textContent = "Enter a whole number"; return; }
          d.querySelectorAll("input,select").forEach((el) => { if (el.type === "radio" ? el.checked : true) data[el.name] = el.type === "checkbox" ? el.checked : el.type === "file" ? el.files[0]?.name : el.value; });
          if (++at < steps.length) return show();
          await fetch("/submit", { method: "POST", body: JSON.stringify(data) });
          d.innerHTML = "<h2>Application sent</h2><p>Your application was sent to Acme!</p>";
        };
      };
      show();
    };
  </script>`;
const LINKEDIN_ANSWERS = { Email: "asha@example.com", "years of Java": "4 years", sponsorship: "No", "Notice period": "60" };
const linkedin = { portal: "LINKEDIN", url: "https://www.linkedin.com/jobs/view/1234567/", pages: { "https://www.linkedin.com/jobs/view/1234567/": LINKEDIN }, answers: LINKEDIN_ANSWERS };

const naukri = (after: string) => ({
  portal: "NAUKRI",
  url: "https://www.naukri.com/job-listings-java-developer-acme-12345678901",
  pages: {
    "https://www.naukri.com/job-listings-java-developer-acme-12345678901": `${DESCRIPTION}<button id="apply-button">Apply</button></main><script>document.getElementById("apply-button").onclick = async () => { ${after} };</script>`,
  },
});

const ats = (form: string) => ({
  portal: "GLASSDOOR",
  url: "https://www.glassdoor.co.in/job-listing/j.htm",
  pages: {
    "https://www.glassdoor.co.in/job-listing/j.htm": `${DESCRIPTION}<a href="https://boards.acme-careers.com/apply" role="button">Apply on employer site</a></main>`,
    "https://boards.acme-careers.com/apply": `<h1>Java Developer at Acme</h1><form method="post" action="/thanks">${form}<button type="submit">Submit application</button></form>`,
    "https://boards.acme-careers.com/thanks": "<h1>Thank you for applying</h1><p>We have received your application.</p>",
  },
});

describe("one application on each portal", { concurrency: 4 }, () => {
  it("LinkedIn, supervised: fills every step, waits, records the person's correction, then sends", async () => {
    const r = await run({
      ...linkedin,
      supervised: true,
      onReview: async (page, sent) => {
        await page.waitForSelector('[data-cus-agent="review"]');
        assert.match(await page.innerText('[role="dialog"]'), /Notice period/);
        await page.fill('input[name="notice"]', "30");
        await approve(page, sent);
      },
    });
    assert.equal(r.outcome, "APPLIED", r.log.join("\n"));
    assert.equal(r.sent.length, 1);
    assert.deepEqual(JSON.parse(r.sent[0]), { email: "asha@example.com", phone: "9876543210", resume: "asha.pdf", years: "4", visa: "No", notice: "30", follow: false });
    assert.deepEqual(r.review, { decision: "APPROVED", corrected: ["Notice period in days"] });
    assert.equal(r.reviews, 1, "only the sending step is checked");
    assert.equal(r.states.at(-1), "RUNNING");
  });

  it("LinkedIn, automatic: sends without asking", async () => {
    const r = await run(linkedin);
    assert.deepEqual([r.outcome, r.sent.length, r.reviews, r.review], ["APPLIED", 1, 0, undefined], r.log.join("\n"));
  });

  it("LinkedIn: the person presses the page's own Submit instead of the panel", async () => {
    const r = await run({ ...linkedin, supervised: true, onReview: (page) => page.click("text=Submit application") });
    assert.deepEqual([r.outcome, r.sent.length, r.review?.decision], ["APPLIED", 1, "APPROVED"], r.log.join("\n"));
  });

  it("LinkedIn: pressing Stop while it waits sends nothing", async () => {
    const r = await run({ ...linkedin, supervised: true, stopWhenPaused: true });
    assert.deepEqual([r.outcome, r.sent.length], ["SKIPPED", 0], r.log.join("\n"));
    assert.match(r.reason ?? "", /stopped/);
  });

  it("Indeed: its own form over several pages, to 'Submit your application'", async () => {
    const step = (body: string, next: string, button: string) => `<h1>Apply to Acme</h1><form method="get" action="${next}">${body}<button>${button}</button></form>`;
    const base = "https://smartapply.indeed.com/beta/indeedapply/form";
    const r = await run({
      portal: "INDEED",
      supervised: true,
      onReview: approve,
      url: "https://in.indeed.com/viewjob",
      answers: { "Expected salary": "6,00,000 INR", "commute": "Yes" },
      pages: {
        "https://in.indeed.com/viewjob": `${DESCRIPTION}<button id="indeedApplyButton" onclick="location.href='${base}/contact'">Apply now</button></main>`,
        [`${base}/contact`]: step('<label>First name <input name="f"></label><label>Last name <input name="l"></label>', `${base}/questions`, "Continue"),
        [`${base}/questions`]: step('<label>Expected salary * <input name="s" required></label><fieldset><legend>Can you commute to Ahmedabad?</legend><label><input type="radio" name="c" value="y">Yes</label><label><input type="radio" name="c" value="n">No</label></fieldset>', `${base}/review`, "Continue"),
        [`${base}/review`]: `<h1>Please review your application</h1><form method="post" action="${base}/done"><input type="hidden" name="ok" value="1"><button>Submit your application</button></form>`,
        [`${base}/done`]: "<h1>Your application has been submitted!</h1>",
      },
    });
    assert.deepEqual([r.outcome, r.sent], ["APPLIED", ["ok=1"]], r.log.join("\n"));
    assert.ok(r.log.some((l) => l.includes("600000")), "the salary is typed whole");
  });

  it("Naukri: 'Apply' sends at once, so the person is asked first; turning the job down sends nothing", async () => {
    const r = await run({ ...naukri('await fetch("/apply", { method: "POST" }); document.querySelector("main").innerHTML = "<h1>You have successfully applied</h1>"'), supervised: true, onReview: decide("WRONG_JOB") });
    assert.deepEqual([r.outcome, r.sent.length, r.review?.decision], ["SKIPPED", 0, "WRONG_JOB"], r.log.join("\n"));
    assert.match(r.reason ?? "", /wrong job/);
  });

  it("Naukri: the chat-style question box is answered, and its 'Save' is checked too", async () => {
    const r = await run({
      ...naukri(`document.body.insertAdjacentHTML("beforeend", '<div role="dialog" style="position:fixed;right:0;top:0;width:360px;height:400px;background:#fff"><div class="chat"><p>What is your notice period?</p><div id="box" contenteditable="true" style="min-height:40px;border:1px solid"></div></div><div id="save" role="button" style="width:80px;height:30px">Save</div></div>');
        document.getElementById("save").onclick = async () => { await fetch("/apply", { method: "POST", body: document.getElementById("box").innerText }); document.querySelector("[role=dialog]").innerHTML = "<p>You have successfully applied</p>"; };`),
      supervised: true,
      answers: { "notice period": "30 days" },
      press: /^Save$/,
      onReview: approve,
    });
    assert.deepEqual([r.outcome, r.sent, r.reviews], ["APPLIED", ["30 days"], 2], r.log.join("\n"));
  });

  it("ZipRecruiter: 1-Click Apply waits for the person", async () => {
    const r = await run({
      portal: "ZIPRECRUITER",
      url: "https://www.ziprecruiter.com/jobs-search",
      pages: { "https://www.ziprecruiter.com/jobs-search": `${DESCRIPTION}<button onclick="fetch('/a', { method: 'POST' }).then(() => (document.querySelector('main').innerHTML = '<h1>Application submitted</h1>'))">1-Click Apply</button></main>` },
      supervised: true,
      onReview: approve,
    });
    assert.deepEqual([r.outcome, r.sent.length, r.reviews], ["APPLIED", 1, 1], r.log.join("\n"));
  });

  it("Glassdoor to the employer's site: fills and sends the employer's form", async () => {
    const r = await run({
      ...ats('<label>Full name <input name="n" required></label><label>Email <input type="email" name="e" required></label><label>Notice period <select name="p" required><option value="">-- Select --</option><option>15 days</option><option>30 days</option></select></label><label><input type="checkbox" name="t" required> I agree to the privacy policy</label>'),
      supervised: true,
      answers: { "Notice period": "30 days" },
      onReview: approve,
    });
    assert.deepEqual([r.outcome, r.sent], ["APPLIED", ["n=Asha Rao&e=asha@example.com&p=30 days&t=on"]], r.log.join("\n"));
  });

  it("a required answer the profile doesn't have stops the job for a person and sends nothing", async () => {
    const r = await run({ ...ats('<label>Full name <input name="n" required></label><label>Current CTC * <input name="c" required></label>'), answers: { "Current CTC": null } });
    assert.deepEqual([r.outcome, r.sent.length], ["NEEDS_HUMAN", 0], r.log.join("\n"));
    assert.match(r.reason ?? "", /Current CTC/);
  });
});
