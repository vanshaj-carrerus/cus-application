import type { Page } from "playwright";
import type * as Agent from "../src/agent";
import type { Question } from "../src/forms";
import type { SnapEl } from "../src/dom";
import { bundle, getBrowser } from "./harness";

/** Runs the agent's whole job loop on made-up pages, with the background worker and the AI played by this file. */

declare const T: typeof Agent;
type Message = Record<string, unknown> & { type: string };
export interface Scenario {
  portal: string;
  url: string;
  /** The job's own address, for flows that go back to it. */
  jobUrl?: string;
  /** What the panel of AI models says when an ending is checked. None given: it finds no proof. */
  verdict?: (claim: string, text: string) => { final: boolean; reason: string; evidence?: string; next?: string } | null;
  /** The AI's pick among nearly matching titles. */
  pick?: (titles: string[]) => string | null;
  /** The job the agent was sent for. */
  title?: string;
  /** Page per address (without its query). */
  pages: Record<string, string>;
  supervised?: boolean;
  answers?: Record<string, string | boolean | null>;
  /** The AI's look at a page with no obvious way on: the text of the element to press. */
  press?: RegExp;
  /** What the AI says when there is nothing to press. */
  aiSays?: (url: string) => { status: string; reason: string };
  /** What the person does when asked to check the application. */
  onReview?: (page: Page, sent: string[]) => Promise<void>;
  stopWhenPaused?: boolean;
}

const CANDIDATE = { name: "Asha Rao", firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "9876543210", city: "Ahmedabad" };

export async function runScenario(s: Scenario) {
  const context = await (await getBrowser()).newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const sent: string[] = [];
  const log: string[] = [];
  const states: string[] = [];
  let reviews = 0;
  let steps = 0;
  let reopens = 0;
  let sentAway = 0;
  let opened = 0;
  const claims: string[] = [];
  let review: { decision: string; corrected: string[] } | undefined;
  let finish!: (r: { outcome: string; reason?: string }) => void;
  let fail!: (e: unknown) => void;
  const done = new Promise<{ outcome: string; reason?: string }>((resolve, reject) => ([finish, fail] = [resolve, reject]));

  await context.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "POST") {
      const body = req.postData() ?? "";
      sent.push(body.startsWith("{") ? body : decodeURIComponent(body.replace(/\+/g, " ")));
    }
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
      case "agent:sentAway":
        sentAway++;
        return { ok: true };
      // The real extension opens another tab, which then does the work; here the one page goes there.
      case "agent:open":
        opened++;
        setTimeout(() => page.goto(String(m.url)).catch(() => undefined), 50);
        return { ok: true };
      case "agent:verdict":
        claims.push(String(m.claim));
        return { verdict: s.verdict ? s.verdict(String(m.claim), String((m.snapshot as { text: string }).text)) : { final: false, reason: "nothing on the page proves it" } };
      case "agent:pick":
        return { title: s.pick?.(m.titles as string[]) ?? null };
      case "agent:reopen":
        reopens++;
        return { first: reopens === 1 };
      case "agent:steps":
        return { steps };
      case "agent:tick":
        return { active: true, sentAway, opened, over: steps > 70, stop: !!s.stopWhenPaused && states.at(-1) === "PAUSED" };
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
        return { step: el ? { status: "act", reason: `press ${el.text}`, actions: [{ op: "click", i: el.i }] } : (s.aiSays?.(page.url()) ?? { status: "give_up", reason: "nothing to press" }) };
      }
      case "agent:jobDone":
        finish({ outcome: String(m.outcome), reason: m.reason as string });
        return { ok: true };
    }
    return null;
  });
  const task = { seq: 1, portal: s.portal, job: { id: "1", title: s.title ?? "Java Developer", company: "Acme", url: s.jobUrl }, candidate: CANDIDATE, notBefore: 0, history: [], supervised: !!s.supervised };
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
    return { ...result, sent, log, states, review, reviews, opened, sentAway, claims };
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}
