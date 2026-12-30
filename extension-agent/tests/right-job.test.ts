import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareTitles, looksLikeJob, namesRole } from "../src/match";
import { runScenario } from "./scenario";

/**
 * A company's careers page lists many jobs, each with its own "Apply". The agent may only ever apply to the job it was sent for.
 * The first page here follows a real one (2026-12-30): sent for "Full Stack Developer", the agent applied to "DotNet Intern".
 */

describe("is this the same job?", () => {
  const table: Array<[string, string, string]> = [
    ["Full Stack Developer", "Full Stack Developer", "same"],
    ["Full Stack Developer", "Fullstack Engineer", "same"],
    ["Full Stack Developer", "Sr. Full-Stack Developer (2 positions)", "close"],
    ["Full Stack Developer", "Full Stack Developer - Ahmedabad", "close"],
    ["Full Stack Developer", "DotNet Intern", "different"],
    ["Full Stack Developer", "Full Stack Intern", "different"],
    ["Full Stack Developer", "Java Full Stack Developer", "maybe"],
    ["Full Stack Developer", "Software Engineer", "maybe"],
    ["Full Stack Developer", "PHP Developer", "different"],
    ["Data Engineer", "Data Analyst", "different"],
    ["React Developer", "React Native Developer", "maybe"],
    [".NET Developer", "Dot Net Developer", "same"],
    ["MERN Stack Intern", "MERN Stack Internship", "same"],
    ["Java Developer", "JavaScript Developer", "different"],
    ["Software Engineer", "SDE II", "same"],
    ["Full Stack Developer (MERN)", "Full Stack Developer", "close"],
    ["Software Engineer (Java)", "Software Engineer (Python)", "different"],
    ["Full Stack Developer", "Full Stack Developers", "same"],
    ["Senior React Developer", "Junior React Developer", "maybe"],
    ["Software Engineer Intern", "Software Engineering Intern", "same"],
    ["営業", "エンジニア", "different"],
  ];
  for (const [wanted, seen, expected] of table) it(`${wanted} / ${seen}: ${expected}`, () => assert.equal(compareTitles(wanted, seen), expected));
});

it("buttons, menus and sentences are not job titles", () => {
  for (const t of ["Next", "Go", "Continue", "Engineer your career with us", "Collaborate with UI/UX designers and project managers.", "Meet the hiring manager", "View all jobs"]) assert.equal(looksLikeJob(t), false, t);
  for (const t of ["Support", "Marketing", "Oracle"]) assert.equal(namesRole(t), false, t);
  for (const t of ["DotNet Intern", "Full Stack Developer", "Sales Executive"]) assert.equal(namesRole(t), true, t);
});

const CAREERS = "https://www.streamco.example/career";
const card = (title: string) => `<div class="card" style="border:1px solid;padding:12px;margin:12px;width:300px"><h3>${title}</h3><p>01 Position</p><p>Ahmedabad</p><button class="open" data-job="${title}">Apply <svg width="10" height="10"></svg></button></div>`;
/** The site's pop-up has no dialog role, its phone box starts with "+91", and experience starts at "0". */
const careers = (titles: string[], opens?: string) => `<h1>Join Our Team</h1><p>${"We build streaming products with a friendly team. ".repeat(6)}</p>
  <section>${titles.map(card).join("")}</section>
  <form id="enquiry"><h2>Contact us</h2><label>First Name * <input name="ef"></label><label>Subject * <input name="es"></label><label>Enter Description <textarea name="ed"></textarea></label><button type="button" onclick="fetch('/enquiry', { method: 'POST', body: 'enquiry' })">Submit</button></form>
  <script>
    for (const b of document.querySelectorAll(".open")) b.onclick = () => {
      const job = ${JSON.stringify(opens ?? null)} ?? b.dataset.job;
      const o = document.createElement("div");
      o.className = "overlay-x"; o.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:50";
      o.innerHTML = '<div style="background:#fff;margin:60px auto;width:700px;padding:20px"><span class="close-btn" style="cursor:pointer;display:inline-block;width:20px;height:20px">✕</span><h2>Apply for ' + job + '</h2>'
        + '<div><label>First Name *</label><input name="f"></div><div><label>Last Name *</label><input name="l"></div>'
        + '<div><label>Contact No. *</label><input type="tel" name="p" value="+91"><span class="error" id="pe"></span></div>'
        + '<div><label>Email *</label><input name="e"></div>'
        + '<div><label>Select Designation *</label><select name="d" disabled><option>' + job + '</option></select></div>'
        + '<div><label>No. of Experience *</label><select name="x"><option>0</option><option>1</option><option>2</option><option>3</option><option>4</option></select></div>'
        + '<div><label>Attach your File *</label><input type="file" name="r"></div><button class="send">Apply</button></div>';
      document.body.append(o);
      o.querySelector(".close-btn").onclick = () => o.remove();
      o.querySelector(".send").onclick = async () => {
        const v = (n) => o.querySelector("[name=" + n + "]");
        if (v("p").value.replace(/\\D/g, "").length < 10) { o.querySelector("#pe").textContent = "Contact number is required"; return; }
        await fetch("/send", { method: "POST", body: JSON.stringify({ job, first: v("f").value, phone: v("p").value, years: v("x").value, file: v("r").files[0]?.name }) });
        document.body.innerHTML = "<h1>Thank you for applying</h1>";
      };
    };
  </script>`;

const INDEED = "https://in.indeed.com/viewjob";
const fromIndeed = (page: string, done?: string) => ({
  portal: "INDEED",
  url: INDEED,
  title: "Full Stack Developer",
  answers: { Experience: "4" },
  pages: { [INDEED]: `<main><h1>Full Stack Developer</h1><p>${"PHP and React work in Ahmedabad. ".repeat(12)}</p><a role="button" href="${CAREERS}">Apply on company site</a></main>`, [CAREERS]: page, ...(done ? { "https://www.streamco.example/done": done } : {}) },
});

describe("from a portal to a company's careers page", { concurrency: 4 }, () => {
  it("applies to the job it was sent for, not the first one listed, with the phone and experience filled in", async () => {
    const r = await runScenario(fromIndeed(careers(["DotNet Intern", "PHP Intern", "Full Stack Developer", "QA Intern"])));
    assert.equal(r.outcome, "APPLIED", r.log.join("\n"));
    assert.deepEqual(r.sent.map((s) => JSON.parse(s)), [{ job: "Full Stack Developer", first: "Asha", phone: "+919876543210", years: "4", file: "asha.pdf" }]);
  });

  it("sends nothing when the job isn't on the page, even if the AI points at another job's Apply", async () => {
    const r = await runScenario({ ...fromIndeed(careers(["DotNet Intern", "PHP Intern"])), press: /^Apply/ });
    assert.equal(r.outcome, "NEEDS_HUMAN", r.log.join("\n"));
    assert.deepEqual(r.sent, []);
    assert.match(r.reason ?? "", /DotNet Intern/);
  });

  it("sends nothing when the right card opens another job's form", async () => {
    const r = await runScenario(fromIndeed(careers(["DotNet Intern", "Full Stack Developer"], "DotNet Intern")));
    assert.equal(r.outcome, "NEEDS_HUMAN", r.log.join("\n"));
    assert.deepEqual(r.sent, []);
  });

  it("never sends the site's contact form, even if the AI points at its button", async () => {
    const r = await runScenario({ ...fromIndeed(careers([])), press: /^Submit$/ });
    assert.notEqual(r.outcome, "APPLIED", r.log.join("\n"));
    assert.deepEqual(r.sent, []);
  });

  it("near matches are never applied to on a guess; the one the AI models agree on is", async () => {
    const page = careers(["Java Full Stack Developer", "Full Stack Intern", "Software Engineer"]);
    const no = await runScenario({ ...fromIndeed(page), press: /^Apply/ });
    assert.deepEqual([no.outcome, no.sent], ["NEEDS_HUMAN", []], no.log.join("\n"));
    const yes = await runScenario({ ...fromIndeed(page), pick: (t) => (assert.deepEqual(t, ["Java Full Stack Developer", "Software Engineer"]), "Software Engineer") });
    assert.equal(yes.outcome, "APPLIED", yes.log.join("\n"));
    assert.equal(JSON.parse(yes.sent[0]).job, "Software Engineer");
  });

  it("cards with plain text titles, and cards that are one big link, are told apart too", async () => {
    const form = (job: string) => `<h1>${job}</h1><form method="post" action="/done"><label>First name <input name="f" required></label><input type="hidden" name="job" value="${job}"><button>Submit application</button></form>`;
    const site = (list: string) => {
      const s = fromIndeed(`<h1>Work with us</h1><p>${"We make things. ".repeat(20)}</p>${list}`, "<h1>Thank you for applying</h1>");
      return { ...s, pages: { ...s.pages, "https://www.streamco.example/net": form("DotNet Intern"), "https://www.streamco.example/full": form("Full Stack Developer") } };
    };
    const spans = await runScenario(site(`<ul><li><span>DotNet Intern</span> <span>2 posts</span> <a href="/net">Apply</a></li><li><span>Full Stack Developer</span> <span>1 post</span> <a href="/full">I'm interested</a></li></ul>`));
    assert.deepEqual([spans.outcome, spans.sent], ["APPLIED", ["f=Asha&job=Full Stack Developer"]], spans.log.join("\n"));
    const links = await runScenario(site(`<a href="/net" style="display:block"><h4>DotNet Intern</h4><p>Ahmedabad</p><span>Apply</span></a><a href="/full" style="display:block"><h4>Full Stack Developer</h4><p>Ahmedabad</p><span>Apply</span></a>`));
    assert.deepEqual([links.outcome, links.sent], ["APPLIED", ["f=Asha&job=Full Stack Developer"]], links.log.join("\n"));
  });

  it("the job's own page with other openings beside it: its form is filled in before its button is pressed", async () => {
    const r = await runScenario(fromIndeed(`<h1>Full Stack Developer</h1><form method="post" action="/done"><label>First name <input name="f"></label><button>Apply</button></form><aside><h2>Other openings</h2>${card("DotNet Intern")}${card("PHP Intern")}</aside>`, "<h1>Thank you for applying</h1>"));
    assert.deepEqual([r.outcome, r.sent], ["APPLIED", ["f=Asha"]], r.log.join("\n"));
  });

  it("a page that is still starting up is pressed again, and its general form is left alone", async () => {
    const page = careers(["DotNet Intern", "Full Stack Developer"]).replace("for (const b of", "setTimeout(() => { for (const b of").replace(/\};\s*<\/script>/, "}; }, 1600);</script>");
    const r = await runScenario(fromIndeed(page));
    assert.equal(r.outcome, "APPLIED", r.log.join("\n"));
    assert.deepEqual(r.sent.map((s) => JSON.parse(s).job), ["Full Stack Developer"]);
  });

  it("the page's own drop-downs are opened, read and answered", async () => {
    const list = (name: string, opts: string[]) => `<div><label>${name} *</label><div class="dd" role="combobox" tabindex="0" aria-haspopup="listbox" data-opts='${JSON.stringify(opts)}' style="border:1px solid;width:200px;height:24px">Select your ${name.toLowerCase()}</div></div>`;
    const r = await runScenario({
      ...fromIndeed(`<h1>Careers</h1><p>${"We make things. ".repeat(20)}</p>${list("Select Designation", ["DotNet Intern", "Full Stack Developer"])}${list("Total Experience", ["0", "1", "2", "3", "4"])}<button id="go">Submit application</button>
        <script>for (const d of document.querySelectorAll(".dd")) d.onmousedown = () => { const u = document.createElement("ul"); u.setAttribute("role", "listbox"); u.style.cssText = "position:fixed;top:0;left:0;background:#fff"; for (const o of JSON.parse(d.dataset.opts)) { const l = document.createElement("li"); l.setAttribute("role", "option"); l.textContent = o; l.onclick = () => { d.textContent = o; u.remove(); }; u.append(l); } document.body.append(u); addEventListener("keydown", (e) => e.key === "Escape" && u.remove()); };
        document.getElementById("go").onclick = async () => { await fetch("/send", { method: "POST", body: [...document.querySelectorAll(".dd")].map((d) => d.textContent).join("|") }); document.body.innerHTML = "<h1>Thank you for applying</h1>"; };</script>`),
    });
    assert.deepEqual([r.outcome, r.sent], ["APPLIED", ["Full Stack Developer|4"]], r.log.join("\n"));
  });

  it("refuses when the only job on the page is another one", async () => {
    const r = await runScenario({ ...fromIndeed(careers(["DotNet Intern"])), press: /^Apply/ });
    assert.equal(r.outcome, "NEEDS_HUMAN", r.log.join("\n"));
    assert.deepEqual(r.sent, []);
  });

  it("supervised: the person checks the right job's form before it goes", async () => {
    const r = await runScenario({
      ...fromIndeed(careers(["DotNet Intern", "Full Stack Developer"])),
      supervised: true,
      onReview: async (page, sent) => {
        await page.waitForSelector('[data-cus-agent="review"] button[data-decision="APPROVED"]');
        assert.deepEqual(sent, []);
        // Asked before the card's own Apply too: on some sites that alone sends an application.
        if (await page.locator(".overlay-x").count()) assert.match(await page.innerText(".overlay-x h2"), /Full Stack Developer/);
        await page.click('[data-cus-agent="review"] button[data-decision="APPROVED"]');
      },
    });
    assert.deepEqual([r.outcome, r.sent.length, r.reviews], ["APPLIED", 1, 2], r.log.join("\n"));
  });

  it("does not fill in a full page that is another job's application", async () => {
    const r = await runScenario(fromIndeed(`<h1>DotNet Intern</h1><p>${"Learn C# with us. ".repeat(20)}</p><form method="post" action="/x"><label>First name <input name="f"></label><label>Resume <input type="file" name="r"></label><button>Submit application</button></form>`));
    assert.equal(r.outcome, "NEEDS_HUMAN", r.log.join("\n"));
    assert.deepEqual(r.sent, []);
  });

  it("still applies on a page about one job whose heading only says 'Careers'", async () => {
    const r = await runScenario(fromIndeed(`<h1>Careers</h1><p>${"Work with us on web products. ".repeat(15)}</p><form method="post" action="/done"><label>First name <input name="f" required></label><button>Apply</button></form>`, "<h1>Thank you for applying</h1>"));
    assert.deepEqual([r.outcome, r.sent], ["APPLIED", ["f=Asha"]], r.log.join("\n"));
  });
});
