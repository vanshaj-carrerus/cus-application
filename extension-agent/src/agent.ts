import { activeDialog, byIndex, clean, deepAll, errorNear, labelOf, pause, press, setNative, signature, sleep, snapshotPage, visible, waitChange, waitFor, bestOption } from "./dom";
import { applyAnswers, attachFile, collectFields, hasCountryCodeSelect, loadResume, quickAnswer, quickCheckbox, type Answer, type Candidate, type Field } from "./forms";
import { captchaAnswered, captchaShowing, clearCaptcha } from "./captcha";
import { applyByEmail, emailApplyTarget, mailtoAddress } from "./email";
import { oauthStep } from "./oauth";
import { drawOverlay } from "./overlay";
import { portalById, portalForHost, type PortalConfig, type SearchSpec } from "./portals";
import { answersNow, askPerson, correctedLabels, mightSend, type Decision, type Prompt } from "./review";
import type { JobCard, Outcome, View } from "./shared";

/**
 * The page side of the agent, the same for every portal and every company site.
 *   search task: read the job cards on the results page (built-in reader for the known portals, the AI for any other page).
 *   job task:    work through the application, tick by tick: finish the form on the page by answering its questions with the AI, press the
 *                button that goes on, and whenever the page's own buttons give no way forward, show the page to the AI and do what it says.
 */

export type Send = <T = unknown>(message: Record<string, unknown>) => Promise<T | null>;
export const send: Send = (message) =>
  new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => resolve(chrome.runtime.lastError ? null : response));
    } catch {
      resolve(null); // the extension was reloaded under an open tab
    }
  });

let lastView: View | null = null;
export async function note(text: string, step = false) {
  const reply = await send<{ view?: View }>({ type: "agent:note", text, step });
  if (reply?.view) {
    lastView = reply.view;
    drawOverlay(reply.view);
  }
}
export const showView = (view?: View) => {
  if (view) {
    lastView = view;
    drawOverlay(view);
  }
};
export const currentView = () => lastView;

/* ── search pages ─────────────────────────────────────────────────────── */

const NOISE = /^(promoted|viewed|easy apply|actively (reviewing|recruiting)|be an early applicant|apply|save|new|featured|sponsored|with verification|hiring|\d+\s*(applicants?|days?|hours?|weeks?|minutes?)|.*\bago$|[$₹€£].*|\d+[\d,.]*\s*(k|lpa|inr).*)/i;

const scrollerOf = (el: Element | null): HTMLElement | null => {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 40) return n;
  return null;
};

function readCards(cfg: PortalConfig): JobCard[] {
  const found = new Map<string, JobCard>();
  for (const a of deepAll<HTMLAnchorElement>("a[href]")) {
    if (a.closest("footer, nav, header") || !visible(a)) continue;
    const id = cfg.jobId(a.href);
    if (!id) continue;
    const text = clean(a.innerText);
    if (found.has(id) && (!text || found.get(id)!.title)) continue;
    // The card: the largest block around the link that holds no other job's link.
    let box: HTMLElement = a;
    for (let el = a.parentElement, up = 0; el && up < 8; el = el.parentElement, up++) {
      const ids = new Set([...el.querySelectorAll<HTMLAnchorElement>("a[href]")].map((x) => cfg.jobId(x.href)).filter(Boolean));
      if (ids.size > 1 || clean(el.innerText).length > 900) break;
      box = el;
    }
    const lines = (box.innerText ?? "").split("\n").map(clean).filter(Boolean);
    const title = (text.split("\n")[0] || lines[0] || "").slice(0, 160);
    if (!title || title.length < 3) continue;
    const rest = lines.filter((l) => l !== title && !l.startsWith(title) && !NOISE.test(l));
    found.set(id, { id, title, company: rest[0], location: rest[1], url: a.href, card: lines.filter((l) => l !== title).join(" | ").slice(0, 300), easy: lines.some((l) => /easy apply|quick apply|1-click/i.test(l)), applied: lines.some((l) => /^applied$/i.test(l)) });
  }
  return [...found.values()];
}

/** A page with no built-in reader (or one that came up empty): the AI picks the job links out of the page. */
async function readWithAI(cfg: PortalConfig): Promise<JobCard[]> {
  const links = deepAll<HTMLAnchorElement>("a[href]")
    .filter((a) => visible(a) && !a.closest("footer, nav, header") && clean(a.innerText).length >= 3 && /^https?:/i.test(a.href))
    .slice(0, 150)
    .map((a) => ({ text: clean(a.innerText).slice(0, 140), href: a.href, context: clean((a.closest("li, article, tr, div") as HTMLElement | null)?.innerText).slice(0, 240) }));
  const reply = await send<{ jobs?: Array<{ href: string; title: string; company?: string; location?: string }> }>({ type: "agent:extract", links });
  return (reply?.jobs ?? []).flatMap((j) => {
    const id = cfg.jobId(j.href);
    return id ? [{ id, title: j.title, company: j.company, location: j.location, url: j.href, card: [j.company, j.location].filter(Boolean).join(" | ") } as JobCard] : [];
  });
}

/** LinkedIn's public job feed for the same search, for a results page whose cards cannot be read. */
async function linkedinFeed(spec: SearchSpec, page: number): Promise<JobCard[]> {
  const here = new URL(location.href).searchParams;
  const q = new URLSearchParams();
  for (const k of ["keywords", "geoId", "location", "f_TPR", "f_WT"]) if (here.get(k)) q.set(k, here.get(k)!);
  if (!q.get("keywords")) q.set("keywords", spec.keywords);
  if (!q.get("geoId") && spec.location) q.set("location", spec.location);
  q.set("sortBy", "DD");
  const out: JobCard[] = [];
  for (let start = page * 25; start < page * 25 + 25 && out.length < 25; start += 10) {
    q.set("start", String(start));
    const res = await fetch(`/jobs-guest/jobs/api/seeMoreJobPostings/search?${q}`, { credentials: "include" }).catch(() => null);
    if (!res?.ok) break;
    const items = [...new DOMParser().parseFromString(await res.text(), "text/html").querySelectorAll("li")];
    if (!items.length) break;
    for (const li of items) {
      const id = li.querySelector("[data-entity-urn]")?.getAttribute("data-entity-urn")?.match(/(\d{6,})$/)?.[1] ?? li.querySelector("a[href*='/jobs/view/']")?.getAttribute("href")?.match(/(\d{8,})/)?.[1];
      const title = clean(li.querySelector(".base-search-card__title, h3")?.textContent);
      if (!id || !title || out.some((j) => j.id === id)) continue;
      const company = clean(li.querySelector(".base-search-card__subtitle, h4")?.textContent) || undefined;
      const place = clean(li.querySelector(".job-search-card__location")?.textContent) || undefined;
      out.push({ id, title, company, location: place, url: `https://www.linkedin.com/jobs/view/${id}/`, card: [company, place].filter(Boolean).join(" | ") });
    }
  }
  return out;
}

/** LinkedIn ignores a place given only by name; its own place search says which number the city has, and the search is reopened with it. */
async function linkedinPlace(spec: SearchSpec): Promise<boolean> {
  if (!spec.location || new URL(location.href).searchParams.get("geoId")) return false;
  const guard = `cusAgentGeo:${spec.keywords}|${spec.location}`;
  if (sessionStorage.getItem(guard)) return false;
  sessionStorage.setItem(guard, "1");
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const city = spec.location.split(",")[0].trim();
  try {
    const res = await fetch(`/jobs-guest/api/typeaheadHits?typeaheadType=GEO&query=${encodeURIComponent(city)}`, { credentials: "include" });
    if (!res.ok) return false;
    const hits = ((await res.json()) as Array<{ id?: string | number; displayName?: string }>).filter((h) => h.id && h.displayName && norm(h.displayName).includes(norm(city)));
    const state = norm(spec.location.split(",")[1] ?? "");
    const best = hits.find((h) => norm(h.displayName!) === norm(spec.location)) ?? hits.find((h) => !!state && norm(h.displayName!).includes(state)) ?? hits[0];
    if (!best) return false;
    const u = new URL(location.href);
    u.searchParams.set("geoId", String(best.id));
    u.searchParams.set("location", best.displayName ?? spec.location);
    await note(`LinkedIn: opening the search in "${best.displayName}"`);
    location.replace(u.href);
    return true;
  } catch {
    return false;
  }
}

export interface SearchTask {
  seq: number;
  portal: string;
  spec: SearchSpec;
  page: number;
}

export async function runSearch(task: SearchTask) {
  const cfg = portalById(task.portal);
  if (!cfg) return;
  await note(`${cfg.name}: ${task.spec.url ? task.spec.url : `searching "${task.spec.keywords}"${task.spec.location ? ` in ${task.spec.location}` : ""}`}${task.page ? ` (page ${task.page + 1})` : ""}`);
  if (cfg.id === "LINKEDIN" && (await linkedinPlace(task.spec))) return new Promise<void>(() => undefined); // the reopened page carries on
  await waitFor(() => deepAll<HTMLAnchorElement>("a[href]").some((a) => cfg.jobId(a.href)), 15_000, 500);

  let cards: JobCard[] = [];
  let quiet = 0;
  for (let pass = 0; pass < 8 && cards.length < 40 && quiet < 2; pass++) {
    const before = cards.length;
    cards = readCards(cfg);
    quiet = cards.length === before ? quiet + 1 : 0;
    (scrollerOf(deepAll<HTMLAnchorElement>("a[href]").find((a) => cfg.jobId(a.href)) ?? null) ?? document.scrollingElement)?.scrollBy?.(0, 1300);
    await pause(900, 1600);
  }
  let source = `${cards.length} read from the page`;
  if (cards.length < 3) {
    const more = await readWithAI(cfg).catch(() => []);
    for (const c of more) if (!cards.some((x) => x.id === c.id)) cards.push(c);
    source += `, ${more.length} found by the AI`;
  }
  if (cards.length < 3 && cfg.id === "LINKEDIN") {
    const feed = await linkedinFeed(task.spec, task.page).catch(() => []);
    for (const c of feed) if (!cards.some((x) => x.id === c.id)) cards.push(c);
    source += `, ${feed.length} from LinkedIn's job feed`;
  }
  await note(`${cfg.name}: ${cards.length} jobs (${source})`);
  await send({ type: "agent:cards", seq: task.seq, cards: cards.slice(0, 40), href: location.href });
}

/* ── an application ───────────────────────────────────────────────────── */

export interface JobTask {
  seq: number;
  portal: string;
  job: { id: string; title: string; company?: string; location?: string; url?: string };
  candidate: Candidate;
  notBefore: number;
  history: string[];
  /** A person approves every application before it is sent. */
  supervised?: boolean;
}

interface Ctx {
  task: JobTask;
  cfg?: PortalConfig;
  stuck: number;
  aiSteps: number;
  rounds: number;
  lastLabel: string;
  description?: string;
  /** An address the application is to be emailed to (a mailto link the AI pressed, or one found on the page). */
  mailTo?: string;
  codeTries?: number;
  gaveUpOnce?: boolean;
}
type Result = { outcome: Outcome; reason?: string } | null;

const SUCCESS = /(your )?application (has been |was )?(successfully )?(submitted|sent|received)|thank(s| you) for (applying|your application|your interest)|successfully (applied|submitted)|you('ve| have) (successfully )?applied|application complete|we('ve| have) received your application|applied successfully|application sent/i;
const ALREADY = /you('ve| have)? already applied|\bapplied \d+ (minutes?|hours?|days?|weeks?|months?) ago|you applied (on|\d)/i;
const CLOSED = /no longer accepting|no longer available|job (is )?(closed|expired|no longer)|position (has been )?filled|this job has expired|posting (has )?(closed|expired)|vacancy (is )?closed/i;
const BAD_BUTTON = /\b(back|previous|cancel|discard|close|dismiss|sign ?in|log ?in|sign ?up|register|share|report|save( job)?|alert|filter|delete|withdraw|learn more|see more|show more|reset)\b/i;

function inFilterBar(b: HTMLElement): boolean {
  if (b.hasAttribute("aria-pressed") || b.getAttribute("aria-haspopup") || b.getAttribute("role") === "radio") return true;
  let box: HTMLElement | null = b.parentElement;
  for (let up = 0; box && up < 3; up++, box = box.parentElement) if (deepAll<HTMLElement>("button", box).some((o) => o !== b && /^(workplace type|experience level|all filters|date posted|company|reset)\b/i.test(clean(o.textContent)))) return true;
  return false;
}

interface Forward {
  el: HTMLElement;
  kind: "submit" | "review" | "next" | "start";
  label: string;
}

/** The button that moves the application on, by its words: the portal's key buttons and every ordinary form's. */
function findForward(root: ParentNode, hasForm: boolean): Forward | null {
  let best: (Forward & { score: number }) | null = null;
  for (const el of deepAll<HTMLElement>('button, input[type="submit"], input[type="button"], a[role="button"], a[href], [role="button"]', root)) {
    if (!visible(el) || (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true" || el.matches('a[href^="mailto:" i]')) continue;
    const label = clean((el as HTMLInputElement).value || el.getAttribute("aria-label") || el.innerText).slice(0, 80);
    const l = label.toLowerCase();
    if (!l || l.length > 60 || BAD_BUTTON.test(l)) continue;
    let kind: Forward["kind"] | null = null;
    let score = 0;
    if (/^(submit( (my|your|the))?( application)?|send( (my|your))? application|finish|complete( application)?|confirm( and submit)?)$/.test(l) || (hasForm && /^apply( now)?$/.test(l))) [kind, score] = ["submit", 100];
    else if (/^review( your)?( application)?$/.test(l)) [kind, score] = ["review", 90];
    else if (/^(next|continue|save (and|&) continue|continue to .+|proceed|next step|continue application)$/.test(l)) [kind, score] = ["next", 80];
    else if (!hasForm && /(^|\s)(easy apply|apply now|apply on (the )?(company|employer)|apply for (this )?job|apply to this job|apply with .+|quick apply|1-?click apply|i'?m interested|apply externally|apply)(\s|$)/.test(l) && !/applied|filter/.test(l)) [kind, score] = ["start", /easy apply/.test(l) ? 72 : /apply now|company/.test(l) ? 70 : 66];
    if (!kind) continue;
    if (kind === "start" && (inFilterBar(el) || el.closest("header, nav, footer"))) continue;
    if (!best || score > best.score) best = { el, kind, label, score };
  }
  return best;
}

function dismissBlockers(): boolean {
  for (const box of deepAll<HTMLElement>('[role="dialog"], [class*="cookie" i], [id*="cookie" i], [class*="consent" i], [id*="consent" i], [class*="gdpr" i], [aria-label*="cookie" i]').filter(visible)) {
    if (!/cookie|consent|privacy|gdpr/i.test(clean(box.innerText).slice(0, 400))) continue;
    const accept = deepAll<HTMLElement>("button, a[role='button'], [role='button']", box).find((b) => visible(b) && /^(accept( all)?( cookies)?|allow( all)?( cookies)?|i agree|agree|got it|ok|okay|accept (&|and) close|continue)$/i.test(clean(b.innerText)));
    if (accept) {
      press(accept);
      return true;
    }
  }
  return false;
}

function readDescription(cfg?: PortalConfig): string {
  for (const sel of cfg?.description ?? []) {
    const el = deepAll<HTMLElement>(sel).find((e) => visible(e) && clean(e.innerText).length > 150);
    if (el) return clean(el.innerText).slice(0, 7000);
  }
  return clean(document.querySelector("main")?.innerText || document.body.innerText).slice(0, 7000);
}

const visibleErrors = (root: ParentNode) =>
  deepAll<HTMLElement>("input, select, textarea", root).filter(visible).map((el) => errorNear(el)).filter(Boolean).slice(0, 5).join("; ");

/**
 * The AI never sees a password or a code: it writes {{PASSWORD}}, {{EMAIL_CODE}}... and the real value is put in here.
 * The password comes from the server, which saves it (encrypted, on the candidate's "site accounts") BEFORE it is returned,
 * so a login that was typed into a site is never lost. The code is read from the candidate's own inbox.
 */
async function fillTokens(c: Ctx, value: string): Promise<{ value: string; failed?: string }> {
  const cand = c.task.candidate;
  const [first, ...rest] = (cand.name ?? "").trim().split(/\s+/);
  let failed: string | undefined;
  let out = value;
  const tokens = [...new Set(value.match(/\{\{\s*[A-Z_]+\s*\}\}/g) ?? [])];
  for (const t of tokens) {
    const name = t.replace(/[{}\s]/g, "");
    let v: string | undefined;
    switch (name) {
      case "EMAIL":
        v = cand.email;
        break;
      case "FIRST_NAME":
        v = cand.firstName ?? first;
        break;
      case "LAST_NAME":
        v = cand.lastName ?? (rest.join(" ") || first);
        break;
      case "FULL_NAME":
        v = cand.name;
        break;
      case "PHONE":
        v = cand.phone;
        break;
      case "PASSWORD": {
        const r = await send<{ password?: string; created?: boolean; error?: string }>({ type: "agent:account", host: location.hostname });
        v = r?.password;
        if (v && r?.created) await note(`${location.hostname}: a new login was created and saved to the candidate's site accounts`);
        if (!v) failed = r?.error ?? "could not get the login";
        break;
      }
      case "EMAIL_CODE": {
        await note(`${location.hostname}: reading the verification code from the candidate's Gmail`);
        const r = await send<{ code?: string; error?: string }>({ type: "agent:getcode", email: cand.email, host: location.hostname, sinceMs: Date.now() - 4 * 60_000 });
        v = r?.code;
        if (!v) failed = r?.error ?? "no code found";
        break;
      }
    }
    if (v === undefined) {
      if (!failed) failed = `the profile has no ${name.toLowerCase()}`;
      continue;
    }
    out = out.split(t).join(v);
  }
  return { value: out, failed };
}

/* ── supervised runs ──────────────────────────────────────────────────── */

const REVIEW_WAIT_MS = 10 * 60_000;
const TURNED_DOWN: Record<Exclude<Decision, "APPROVED">, string> = { WRONG_ANSWERS: "wrong answers on the form", WRONG_JOB: "wrong job for this candidate", PAGE_PROBLEM: "the page is broken" };

/** Naukri's questions panel sends the application with its last "Save". */
const sendsHere = (label: string) => mightSend(label) || (/(^|\.)naukri\.com$/.test(location.hostname) && /^(save|done)$/i.test(label));

/** In a supervised run, waits for the person before something is sent. Null means go ahead; anything else is how the job ends. */
async function review(c: Ctx, prompt: Prompt, answers?: () => Map<string, string>): Promise<Result | "sent"> {
  if (!c.task.supervised) return null;
  const before = answers?.();
  await send({ type: "agent:state", state: "PAUSED", text: "Needs you: check the application, then send it or turn it down" });
  await note("waiting for you to check the application", true);
  const reply = await askPerson<"run-ended" | "sent">(
    { ...prompt, items: before ? [...before] : prompt.items },
    async () => {
      const tick = await send<{ stop: boolean }>({ type: "agent:tick" });
      if (!tick || tick.stop) return "run-ended";
      return SUCCESS.test(clean((activeDialog() ?? document.body).innerText).slice(0, 2500)) ? "sent" : null;
    },
    REVIEW_WAIT_MS
  );
  await send({ type: "agent:state", state: "RUNNING" });
  if ("timedOut" in reply) return { outcome: "NEEDS_HUMAN", reason: "Nobody checked the application in time, so it was not sent" };
  if ("stopped" in reply && reply.stopped === "run-ended") return { outcome: "SKIPPED", reason: "The run was stopped before the application was sent" };
  const decision: Decision = "decision" in reply ? reply.decision : "APPROVED"; // the person pressed the page's own button
  const corrected = before && answers && "decision" in reply ? correctedLabels(before, answers()) : [];
  await send({ type: "agent:review", decision, corrected });
  if ("stopped" in reply) return "sent";
  if (decision !== "APPROVED") return { outcome: "SKIPPED", reason: `Turned down in review: ${TURNED_DOWN[decision]}` };
  await note(corrected.length ? `approved, with ${corrected.length} answer${corrected.length === 1 ? "" : "s"} corrected` : "approved");
  return null;
}

const reviewForm = (c: Ctx, button: string) =>
  review(
    c,
    { heading: `Send this application? ${c.task.job.title}${c.task.job.company ? ` at ${c.task.job.company}` : ""}`, detail: `Check the page and correct anything that is wrong. Next the agent presses "${button}".`, items: [], approveLabel: "Looks right, send it" },
    () => {
      const dialog = activeDialog();
      return answersNow(dialog ?? document.body, !!dialog);
    }
  );

async function perform(c: Ctx, actions: Array<Record<string, unknown>>, resume: File | null): Promise<Result> {
  for (const a of actions) {
    const el = typeof a.i === "number" ? byIndex(a.i) : undefined;
    const before = signature();
    switch (a.op) {
      case "click":
        if (el && mailtoAddress(el)) {
          // A mail link is never pressed (it opens whatever mail program the computer has): the application is emailed from Gmail instead.
          c.mailTo = mailtoAddress(el) ?? undefined;
          await note(`this job is applied for by email (${c.mailTo})`, true);
          return null;
        }
        if (el) {
          const label = clean(el.innerText || (el as HTMLInputElement).value || el.getAttribute("aria-label"));
          if (el.matches('button, a, input[type="submit"], input[type="button"], input[type="image"], [role="button"]') && sendsHere(label)) {
            const checked = await reviewForm(c, label.slice(0, 40));
            if (checked) return checked === "sent" ? null : checked;
          }
          if (/submit|apply|continue|next|send|finish|verify|sign|log ?in|register|create/i.test(clean(el.innerText || (el as HTMLInputElement).value))) await clearCaptchaIfAny();
          await note(`clicking "${clean(el.innerText || el.getAttribute("aria-label")).slice(0, 40)}"`, true);
          press(el);
        }
        break;
      case "type":
        if (el) {
          const filled = await fillTokens(c, String(a.value ?? ""));
          if (filled.failed) {
            await note(`could not fill "${labelOf(el).slice(0, 40)}": ${filled.failed}`);
            c.task.history.push(`type #${a.i} failed: ${filled.failed}`);
            return null;
          }
          setNative(el as HTMLInputElement, filled.value);
          await note(`typing into "${labelOf(el).slice(0, 40)}"`, true);
        }
        break;
      case "email_link": {
        await note(`${location.hostname}: looking for the verification link in the candidate's Gmail`);
        const r = await send<{ link?: string; error?: string }>({ type: "agent:getcode", email: c.task.candidate.email, host: location.hostname, sinceMs: Date.now() - 4 * 60_000, wantLink: true });
        if (r?.link) {
          location.assign(r.link);
          return null;
        }
        await note(`no verification link found${r?.error ? ` (${r.error})` : ""}`);
        c.task.history.push("email_link: no link found");
        break;
      }
      case "select":
        if (el instanceof HTMLSelectElement) {
          const opt = bestOption([...el.options].map((o) => ({ o, text: clean(o.text) })), String(a.value ?? ""));
          if (opt) setNative(el, opt.o.value);
        } else if (el) press(el);
        break;
      case "check":
        if (el instanceof HTMLInputElement && el.checked !== (a.checked !== false)) press((el.closest("label") as HTMLElement | null) ?? el);
        else if (el && !(el instanceof HTMLInputElement)) press(el);
        break;
      case "upload_resume":
        if (el instanceof HTMLInputElement && resume) attachFile(el, resume);
        break;
      case "goto":
        if (typeof a.url === "string") location.assign(a.url);
        return null;
      case "scroll":
        window.scrollBy(0, 700);
        break;
      case "wait":
        await sleep(1500);
        break;
    }
    c.task.history.push(`${a.op}${a.i !== undefined ? ` #${a.i}` : ""}`);
    await pause(400, 900);
    if (a.op === "click" && signature() !== before) return null; // the click moved the page on: the rest of the plan was for the old page
  }
  return null;
}

/** Boxes that ask for the code a site emailed (one box, or one per digit). Ordinary "code" fields (zip, promo, job code) do not count. */
const CODE_LABEL = /verification code|security code|one[- ]time|\botp\b|passcode|confirmation code|digit \d|enter (the |your )?code/i;
function codeBoxes(root: ParentNode): HTMLInputElement[] {
  return deepAll<HTMLInputElement>("input", root).filter(
    (el) =>
      visible(el) &&
      !el.disabled &&
      !el.readOnly &&
      !/^(hidden|checkbox|radio|file|submit|button|password|email)$/.test(el.type) &&
      (el.autocomplete === "one-time-code" || CODE_LABEL.test(`${labelOf(el)} ${el.name} ${el.id} ${el.placeholder} ${el.getAttribute("aria-label") ?? ""}`))
  );
}

const VERIFY_BUTTON = /^(verify( code| email| account)?|continue|submit|confirm|sign ?in|log ?in|next|done|proceed|validate)$/i;

/** A code page: read the newest code from the candidate's Gmail and type it in. Null when the page has no code boxes (or they are already filled). */
async function enterEmailedCode(c: Ctx, root: ParentNode, text: string): Promise<Result | "acted" | null> {
  const boxes = codeBoxes(root);
  if (boxes.length === 0) return null;
  const refused = /invalid|incorrect|expired|wrong code|did not match|doesn'?t match/i.test(text.slice(0, 2500));
  if (boxes.some((b) => b.value) && !refused) return null; // typed already; the button comes next
  const tries = (c.codeTries = (c.codeTries ?? 0) + 1);
  if (tries > 4) return { outcome: "NEEDS_HUMAN", reason: "The site kept refusing the emailed verification code" };
  if (refused) {
    boxes.forEach((b) => setNative(b, ""));
    const resend = deepAll<HTMLElement>("button, a, [role='button']").find((b) => visible(b) && /^resend/i.test(clean(b.innerText)));
    if (resend && tries > 1) {
      await note("the code was refused, asking for a new one");
      press(resend);
      await sleep(4_000);
    }
  }
  await note(`${location.hostname}: reading the verification code from the candidate's Gmail`);
  const r = await send<{ code?: string; link?: string; error?: string }>({ type: "agent:getcode", email: c.task.candidate.email, host: location.hostname, sinceMs: Date.now() - (tries > 1 ? 90_000 : 4 * 60_000) });
  if (!r?.code) {
    if (r?.link) {
      location.assign(r.link);
      return "acted";
    }
    return { outcome: "NEEDS_HUMAN", reason: `The site asked for an emailed verification code but none could be read from the candidate's Gmail${r?.error ? ` (${r.error})` : ""}` };
  }
  if (boxes.length === 1) setNative(boxes[0], r.code);
  else boxes.forEach((b, i) => setNative(b, r.code?.[i] ?? ""));
  await note("entered the verification code", true);
  await sleep(700);
  const go = deepAll<HTMLElement>("button, input[type='submit'], [role='button']", root).find((b) => visible(b) && !(b as HTMLButtonElement).disabled && VERIFY_BUTTON.test(clean((b as HTMLInputElement).value || b.innerText)));
  if (go) press(go);
  else boxes[boxes.length - 1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await sleep(2_500);
  return "acted";
}

/** A CAPTCHA in the way is cleared through 2Captcha, just before the button or step that it guards (its answer expires within about two minutes). */
async function clearCaptchaIfAny(): Promise<boolean> {
  if (!captchaShowing() || captchaAnswered()) return false;
  return clearCaptcha(send, (t) => note(t, true));
}

async function emailApply(c: Ctx, to: string): Promise<Result> {
  const { job } = c.task;
  return applyByEmail(send, (t) => note(t, true), { id: job.id, title: job.title, company: job.company, location: job.location }, to, c.description ?? readDescription(c.cfg), async (email) => {
    const checked = await review(c, { heading: `Send this email to ${to}?`, detail: `${job.title}${job.company ? ` at ${job.company}` : ""}. It goes from the candidate's Gmail.`, items: [["Subject", email.subject], ["Message", email.body], ["Attached", email.attachment]], approveLabel: "Looks right, send it" });
    return checked === "sent" ? { outcome: "APPLIED", reason: "The page confirmed the application" } : checked;
  });
}

async function oneTick(c: Ctx): Promise<Result> {
  const dialog = activeDialog();
  const root: ParentNode = dialog ?? document.body;

  // "Continue with Google / LinkedIn": the provider's own page is handled here (the candidate's account is picked, basic sign-in approved).
  const oauth = await oauthStep(c.task.candidate.email, (t) => note(t, true));
  if (oauth.result === "acted") return null;
  if (oauth.result === "blocked") {
    await send({ type: "agent:state", state: "PAUSED", text: `Needs you: ${oauth.why}` });
    await note(`needs you: ${oauth.why}. Do it in this tab and the run carries on`);
    const sig0 = signature();
    const done = await waitFor(() => signature() !== sig0, 10 * 60_000, 3_000);
    await send({ type: "agent:state", state: "RUNNING" });
    return done ? null : { outcome: "NEEDS_HUMAN", reason: oauth.why ?? "Sign-in needs the candidate" };
  }
  const text = clean((dialog ?? document.body).innerText);
  const steps = (await send<{ steps: number }>({ type: "agent:steps" }))?.steps ?? 0;

  // The page says it all: sent, already sent, or gone.
  if (SUCCESS.test(text.slice(0, 2500)) && !/(required|please (enter|select|fill))/i.test(text.slice(0, 1500))) {
    return steps === 0 && c.cfg && c.cfg.id !== "WEB" && portalForHost(location.hostname) ? { outcome: "SKIPPED", reason: "Already applied" } : { outcome: "APPLIED", reason: "The page confirmed the application" };
  }
  if (steps === 0 && !dialog && ALREADY.test(text.slice(0, 4000))) return { outcome: "SKIPPED", reason: "Already applied" };

  if (dismissBlockers()) {
    await sleep(700);
    return null;
  }

  // Before starting on a portal's own job page: does the resume fit the posting? (once per job)
  const fitKey = `cusAgentFit:${c.task.portal}:${c.task.job.id}`;
  if (steps === 0 && !dialog && c.cfg && c.cfg.id !== "WEB" && c.cfg.hostRe.test(location.hostname) && !sessionStorage.getItem(fitKey)) {
    sessionStorage.setItem(fitKey, "1");
    c.description = readDescription(c.cfg);
    await note(`${c.task.job.title}${c.task.job.company ? ` at ${c.task.job.company}` : ""}: comparing the resume with the job description`);
    const r = await send<{ verdict?: { fit: boolean; score: number; reason: string; missing?: string[] } }>({ type: "agent:fit", job: { title: c.task.job.title, company: c.task.job.company, location: c.task.job.location, description: c.description } });
    if (r?.verdict && !r.verdict.fit) return { outcome: "SKIPPED", reason: `Not a match (${r.verdict.score}/100): ${r.verdict.reason}${r.verdict.missing?.length ? ` Missing: ${r.verdict.missing.join(", ")}.` : ""}` };
    if (r?.verdict) await note(`resume match ${r.verdict.score}/100: ${r.verdict.reason}`);
  }

  // A verification-code page: the code is read from the candidate's Gmail and typed in (never asked of the AI as a "question").
  const coded = await enterEmailedCode(c, root, text);
  if (coded === "acted") return null;
  if (coded) return coded;

  // The form on the page: every field that needs an answer.
  const fields = collectFields(root, !!dialog);
  const countryCode = hasCountryCodeSelect(root);
  const direct: Answer[] = [];
  const ask: Field[] = [];
  for (const f of fields) {
    if (f.kind === "checkbox") {
      const q = quickCheckbox(f);
      if (q !== null) direct.push({ id: f.id, checked: q });
      else if ((f.q.required || f.q.error) && !(f.el as HTMLInputElement).checked) ask.push(f);
      continue;
    }
    if (!f.needs) continue;
    if (f.kind === "file") {
      direct.push({ id: f.id, value: "resume" });
      continue;
    }
    const quick = quickAnswer(f, c.task.candidate, countryCode);
    if (quick) direct.push({ id: f.id, value: quick });
    else ask.push(f);
  }
  const resume = fields.some((f) => f.kind === "file") ? await loadResume(async () => (await send<{ resume?: { name: string; mime: string; base64: string } | null }>({ type: "agent:resume" }))?.resume ?? null) : null;

  if (direct.length || ask.length) {
    c.rounds++;
    let answers: Answer[] = [...direct];
    if (ask.length) {
      await note(`asking the AI to answer ${ask.length} question${ask.length === 1 ? "" : "s"}`);
      const r = await send<{ answers?: Answer[]; error?: string }>({ type: "agent:answer", questions: ask.map((f) => f.q), job: { title: c.task.job.title, company: c.task.job.company, description: c.description?.slice(0, 2500), url: location.href } });
      if (r?.error) await note(`the AI could not answer: ${r.error.slice(0, 120)}`);
      answers = [...answers, ...(r?.answers ?? [])];
    }
    // A figure the profile does not hold (current CTC...) is never invented: when the form needs it the job waits for the profile to be completed.
    const gaps = answers.filter((a) => a.missing).map((a) => fields.find((f) => f.id === a.id)).filter((f): f is Field => !!f);
    const blocking = gaps.filter((f) => f.q.required || f.q.error || /\*/.test(f.q.label));
    if (blocking.length) return { outcome: "NEEDS_HUMAN", reason: `The candidate's profile has no value for: ${blocking.map((f) => f.q.label.replace(/\*/g, "").trim().slice(0, 60)).join("; ")}. Add it to the profile and retry.` };
    const changed = await applyAnswers(fields, answers.filter((a) => !a.missing), resume);
    if (changed.length) {
      await note(`filled: ${changed.slice(0, 6).join(" · ")}`, true);
      await sleep(500);
    }
  }

  // The way on: the page's own key buttons first.
  const stillBlocked = !!visibleErrors(root);
  const hasForm = fields.length > 0;
  // A sign-in / sign-up box with an empty password: the AI step handles it (it types the saved or newly created login), not a blind button press.
  const needsLogin = deepAll<HTMLInputElement>('input[type="password"]', root).some((el) => visible(el) && !el.value);
  const fwd = !needsLogin && c.stuck < 2 && c.rounds <= 6 ? findForward(root, hasForm) : null;
  // No online application, only an address to send the resume to: write the email and send it from the candidate's Gmail.
  const mailTo = c.mailTo ?? (!fwd && !hasForm ? emailApplyTarget() : null);
  if (mailTo) return emailApply(c, mailTo);
  if (fwd) {
    if (fwd.kind === "submit" || (fwd.kind === "start" && mightSend(fwd.label))) {
      const checked = await reviewForm(c, fwd.label);
      if (checked) return checked === "sent" ? null : checked;
      if (!fwd.el.isConnected || !visible(fwd.el)) return null; // the page changed while the person looked: read it again
    }
    const before = signature();
    c.lastLabel = fwd.label;
    await note(`${fwd.kind === "start" ? "starting the application" : "clicking"}: "${fwd.label}"`, true);
    await pause(700, 1500);
    await clearCaptchaIfAny();
    press(fwd.el);
    const moved = await waitChange(before, fwd.kind === "start" ? 6_000 : 8_000);
    const alive = (await send<{ active: boolean }>({ type: "agent:tick" }))?.active ?? false;
    if (moved || !alive) {
      c.stuck = 0;
      c.rounds = moved && fwd.kind !== "next" ? 0 : c.rounds;
      return null;
    }
    c.stuck++;
    return null;
  }

  // No way forward found (or the button does nothing): the AI looks at the page.
  if (c.aiSteps >= 25) return { outcome: "FAILED", reason: "Could not find the way forward on this page, even with the AI" };
  if (!fwd && !hasForm && CLOSED.test(text.slice(0, 4000))) return { outcome: "SKIPPED", reason: "The job is closed" };
  c.aiSteps++;
  // A CAPTCHA is often why there is no way forward: clear it first, then look at the page again.
  if (await clearCaptchaIfAny()) {
    await sleep(1_500);
    return null;
  }
  let snap = snapshotPage();
  // A page that has not drawn yet (a company site that is still loading after a redirect) is waited for, not judged.
  if (snap.text.length < 250 && snap.elements.length < 6) {
    await note("the page is still loading");
    await waitFor(() => clean(document.body?.innerText).length >= 250 || deepAll("a, button, input, select, textarea").filter(visible).length >= 6, 14_000, 500);
    snap = snapshotPage();
  }
  const hint = c.stuck >= 2 ? `Clicking "${c.lastLabel}" did not change the page.${stillBlocked ? ` Errors on the page: ${visibleErrors(root)}` : ""}` : c.rounds > 6 ? "The same fields keep being rejected; read the errors." : undefined;
  await note(`scanning the page with the AI${hint ? ` (${hint.slice(0, 80)})` : ""}`);
  const r = await send<{ step?: { status: string; reason: string; to?: string; actions: Array<Record<string, unknown>> }; error?: string }>({ type: "agent:decide", snapshot: { url: snap.url, title: snap.title, text: snap.text, elements: snap.elements, dialog: snap.dialog }, job: { title: c.task.job.title, company: c.task.job.company }, portal: c.task.portal, history: c.task.history.slice(-12), hint });
  const step = r?.step;
  if (!step) {
    await note(`the AI could not be reached${r?.error ? `: ${r.error.slice(0, 80)}` : ""}`);
    await sleep(4000);
    return null;
  }
  await note(`AI: ${step.reason || step.status}`);
  switch (step.status) {
    case "done":
      // "Done" is only believed when the page says the application was sent. A redirect to the employer's site is the START of that application.
      if (!SUCCESS.test(text.slice(0, 3500)) && /redirect|company (web)?site|external|employer|continue[sd]? (on|at)|next step|opened/i.test(step.reason)) {
        await note("not finished yet: the application continues on the employer's site");
        await sleep(4_000);
        return null;
      }
      return steps === 0 ? { outcome: "SKIPPED", reason: `Already applied (${step.reason})` } : { outcome: "APPLIED", reason: step.reason };
    case "already_applied":
      return { outcome: "SKIPPED", reason: `Already applied: ${step.reason}` };
    case "not_available":
      return { outcome: "SKIPPED", reason: `The job is not available: ${step.reason}` };
    case "email_apply":
      return emailApply(c, step.to ?? "");
    case "give_up": {
      // The AI found no way in, but an address on the page that asks for applications is still a way.
      const found = emailApplyTarget(20);
      if (found) return emailApply(c, found);
      // A first "no way in" is often a page that was still settling: look once more before giving up.
      if (!c.gaveUpOnce) {
        c.gaveUpOnce = true;
        await note("no way forward yet; looking again in a moment");
        await sleep(6_000);
        return null;
      }
      // A job that is gone from the employer's site is a skip, not a failure.
      if (/not found|removed|no longer|not (currently )?(available|listed|open)|closed|expired|filled|does not exist|no (matching )?(jobs|openings|results)/i.test(step.reason)) return { outcome: "SKIPPED", reason: `The job is no longer listed: ${step.reason}` };
      return { outcome: "FAILED", reason: step.reason || "No way to apply on this page" };
    }
    case "needs_human": {
      if (/captcha|robot|human|verify/i.test(step.reason) && (await clearCaptchaIfAny())) return null;
      await send({ type: "agent:state", state: "PAUSED", text: `Needs you: ${step.reason}` });
      await note(`needs you: ${step.reason}. Do it in this tab and the run carries on`);
      const sig = signature();
      const resumed = await waitFor(() => signature() !== sig, 10 * 60_000, 3_000);
      await send({ type: "agent:state", state: "RUNNING" });
      return resumed ? null : { outcome: "NEEDS_HUMAN", reason: step.reason };
    }
  }
  const ended = await perform(c, step.actions, resume);
  c.stuck = 0;
  return ended;
}

export async function runJob(task: JobTask) {
  const cfg = portalById(task.portal);
  const c: Ctx = { task, cfg, stuck: 0, aiSteps: 0, rounds: 0, lastLabel: "" };
  const wait = task.notBefore - Date.now();
  if (wait > 1500) {
    await note(`next application in about ${Math.round(wait / 1000)}s: ${task.job.title}`);
    await sleep(wait);
  }
  await note(`opening ${task.job.title}${task.job.company ? ` at ${task.job.company}` : ""}`);
  const finish = async (outcome: Outcome, reason?: string) => {
    await note(`job result: ${outcome}${reason ? ` (${reason.slice(0, 160)})` : ""}`);
    await send({ type: "agent:jobDone", seq: task.seq, outcome, reason, pageUrl: location.href, company: task.job.company });
  };
  await sleep(2500); // let the page draw
  let resumed = false;
  for (let tick = 0; tick < 60; tick++) {
    const st = await send<{ active: boolean; over: boolean; stop: boolean }>({ type: "agent:tick" });
    if (!st) return; // the run is gone
    if (!st.active) {
      await sleep(1500);
      continue;
    }
    // The page before this one may have been left while it waited for a person: the run is going again.
    if (!resumed) {
      resumed = true;
      await send({ type: "agent:state", state: "RUNNING" });
    }
    if (st.over) return finish("FAILED", "Out of time or steps for this job");
    let result: Result = null;
    try {
      result = await oneTick(c);
    } catch (err) {
      await note(`problem: ${err instanceof Error ? err.message.slice(0, 100) : "error"}`);
      c.stuck++;
    }
    if (result) return finish(result.outcome, result.reason);
    await pause(500, 1100);
  }
  return finish("FAILED", "Gave up: this page kept going without finishing");
}
