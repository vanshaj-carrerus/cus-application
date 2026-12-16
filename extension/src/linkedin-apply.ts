import { attachResumeToUploadStep, fillBasics, runQuestions, setFieldValue, shadowOf, standingAnswer, type AnswerBackend, type AssistCandidate, type JobInfo } from "../../lib/automation/formEngine";
import { loadAgentState, rescue, saveAgentState } from "./ai-agent";
import { signInWithAI, signInWithEmailCode } from "./external-apply";
import { emailApplyIfAsked } from "./email-apply";
import { applyLinkedInSearch, keepInPlace, type LinkedInSearchSpec } from "./linkedin-search";
import { ASSIST_VERSION, MAX_JOBS_PER_SEARCH, type ApplyOutcome, type BoardRow, type JobCard } from "./linkedin-shared";

/**
 * Applies to LinkedIn Easy Apply jobs from the candidate's own signed-in browser, one job per page load, only while
 * the background worker says this tab belongs to a Start run. Each step of the form is filled by the same engine the
 * rest of CUS Assist uses: the candidate's profile for the basics, saved answers then the AI for the questions, and the
 * candidate's own resume file when the form asks for one. A required answer is never guessed.
 *
 * Verification is a human step: when LinkedIn shows a CAPTCHA, a security check or a sign-in code, the run pauses on
 * that page, tells the portal, and carries on once the person has completed it. Nothing here tries to get past one.
 *
 * LinkedIn renders the Easy Apply window inside a shadow root, so every lookup here goes through deepAll.
 */

export type Send = <T = unknown>(message: Record<string, unknown>) => Promise<T | null>;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A short, uneven pause: the time a person takes to look and move the mouse. */
export const pause = (min = 800, max = 2200) => sleep(min + Math.random() * (max - min));

/**
 * The wait between two jobs. One line in the step box (not one per second), a heartbeat to the extension every 30 seconds so a long break
 * is never taken for a stall, and the portal card shows it too.
 */
export async function waitHumanPace(send: Send, title: string, ms: number) {
  if (ms < 1_500) return;
  const secs = Math.round(ms / 1000);
  await say(send, `${secs >= 90 ? `taking a short break (${Math.round(secs / 60)} min)` : `next application in about ${secs}s`}: ${title}`, true);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(Math.min(30_000, Math.max(250, end - Date.now())));
    if (Date.now() < end) await send({ type: "liApplyProgress", state: "RUNNING", message: `Pacing like a person: next application in ${Math.round((end - Date.now()) / 1000)}s` });
  }
}

export const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
export const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
export const HUMAN_WAIT_MS = 10 * 60_000;
/** The candidate of the run this tab belongs to (set when the page gets its task), for a portal's sign-in. */
export const runContext: { candidate?: AssistCandidate } = {};

/** querySelectorAll that also looks inside every open shadow root. */
export function deepAll<T extends Element>(selector: string, root: ParentNode = document): T[] {
  const found: T[] = Array.from(root.querySelectorAll<T>(selector));
  for (const host of Array.from(root.querySelectorAll("*"))) {
    const shadow = shadowOf(host as HTMLElement);
    if (shadow) found.push(...deepAll<T>(selector, shadow));
  }
  return found;
}

export async function waitFor<T>(find: () => T | null | undefined | false, timeoutMs: number): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = find();
    if (found) return found;
    await sleep(300);
  }
  return null;
}

/* ── the application window ───────────────────────────────────────────── */

export const labelOf = (b: Element) => `${b.getAttribute("aria-label") ?? ""} ${clean(b.textContent)}`.toLowerCase();
const TITLE = /apply to|easy apply/i;
const ACTION_LABEL = /submit|review|next|continue|proceed/;
// LinkedIn's Easy Apply window is sometimes a native <dialog> with no role, so that counts too.
const dialogs = () => deepAll<HTMLElement>('[role="dialog"], dialog, [aria-modal="true"], .artdeco-modal, .jobs-easy-apply-modal').filter(visible);

/** The Easy Apply window: the modal dialog with Easy Apply headers or Next/Review/Submit buttons. */
function findModal(): HTMLElement | null {
  const easy = deepAll<HTMLElement>('.jobs-easy-apply-modal, [data-test-modal-id="easy-apply-modal"]').find(visible);
  if (easy) return easy;
  const all = dialogs();
  return (
    all.find((d) => /jobs-easy-apply|easy apply|apply to|contact info/i.test(`${d.className} ${d.getAttribute("aria-labelledby") ?? ""} ${d.querySelector("h1, h2, h3, [role=heading]")?.textContent ?? ""}`)) ??
    all.find((d) => deepAll("button", d).some((b) => visible(b) && ACTION_LABEL.test(labelOf(b)))) ??
    null
  );
}

/** What is on screen when the window can't be found, so the failure says something. */
function describeScreen(): string {
  const dialogsSeen = deepAll<HTMLElement>('[role="dialog"], dialog, .artdeco-modal').filter(visible).map((d) => clean(d.innerText).slice(0, 50));
  const headings = deepAll<HTMLElement>("h1, h2, h3, [role=heading]").filter(visible).slice(0, 3).map((el) => clean(el.textContent).slice(0, 40));
  return `dialogs: ${dialogsSeen.join(" | ") || "none"}; headings: ${headings.join(" | ") || "none"}`;
}

/**
 * The text of the job's own pane (the heading with the title, Apply and the summary around it). The page also holds the whole results
 * list, where other jobs say "Applied 2 days ago": those must never make THIS job look applied.
 */
function jobPaneEl(): HTMLElement | null {
  const heading = deepAll<HTMLElement>("h1").find(visible);
  let box: HTMLElement | null = heading ?? null;
  for (let up = 0; box && up < 6; up++) {
    const parent: HTMLElement | null = box.parentElement;
    if (!parent || (parent.innerText?.length ?? 0) > 2500 || parent.querySelector('a[href*="/jobs/view/"] ~ a[href*="/jobs/view/"]')) break;
    box = parent;
  }
  return box;
}

function jobPaneText(): string {
  const heading = deepAll<HTMLElement>("h1").find(visible);
  let box: HTMLElement | null = heading ?? null;
  for (let up = 0; box && up < 6; up++) {
    const parent: HTMLElement | null = box.parentElement;
    if (!parent || (parent.innerText?.length ?? 0) > 2500 || parent.querySelector('a[href*="/jobs/view/"] ~ a[href*="/jobs/view/"]')) break;
    box = parent;
  }
  return box?.innerText ?? "";
}

/** The posting's text as the page shows it: from the "About the job" / "Job description" heading on, else the page itself. */
export function postingText(): string {
  const body = document.body?.innerText ?? "";
  const at = body.search(/about the job|job description|full job description|job details|about this role/i);
  return (at >= 0 ? body.slice(at) : jobPaneText() || body).replace(/\n{3,}/g, "\n\n").slice(0, 7000);
}

/**
 * Before an application is started: the AI compares the candidate's resume with the posting's description and requirements. Returns
 * the reason to leave this job ("Not a match (45/100): ..."), or null to go ahead. Asked once per job; if the check cannot be made
 * (AI unreachable) the application goes ahead, because a broken check must not stop the run.
 */
/** The place the job page states ("Ahmedabad, Gujarat, India · 3 days ago · Over 100 people clicked apply"), else "". */
function placeOnPage(): string {
  const m = (jobPaneEl()?.innerText ?? "").match(/^\s*([^\n·]{3,80}?)\s*·\s*(?:reposted\s+)?(?:\d+\s+\w+\s+ago|over \d+|\d+\s+(?:applicants?|people))/im);
  return clean(m?.[1]);
}

export async function resumeFitSkip(job: { id: string; title: string; company?: string; location?: string }, send: Send, opts: { minChars?: number; readMs?: [number, number] } = {}): Promise<string | null> {
  const key = `fit:${job.id}`;
  // Checked and fine within the last 30 days: not checked again.
  if (await getMark(send, key)) return null;
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;
  // Already applied to this job (successfully, in the last 15 days, on this or another portal)? Then it is left and the next one is taken.
  const earlier = await send<{ applied?: { on: string; via: string; how: string } | null }>({ type: "liApplyAnswers", job: { title: job.title, company: job.company ?? "" }, request: { action: "applied", jobId: job.id } });
  if (earlier?.applied) {
    const when = new Date(earlier.applied.on).toLocaleDateString([], { day: "numeric", month: "short" });
    await say(send, `${label}: already applied on ${when} (${earlier.applied.via}, ${earlier.applied.how}), skipping`);
    return `Already applied on ${when} via ${earlier.applied.via} (${earlier.applied.how}), within the last 15 days`;
  }
  await pause(...(opts.readMs ?? [3_000, 7_000])); // reading the posting
  await say(send, `${label}: comparing the resume with the job description`);
  // The description is drawn after the page's heading: give it a moment to appear.
  await waitFor(() => /about the job|job description|about this role|job details/i.test(document.body?.innerText ?? ""), 8_000);
  const description = postingText();
  // On an employer's own page a short text is a form or a landing page with nothing to judge: the job was already compared on the portal.
  if (opts.minChars && description.length < opts.minChars) return null;
  const reply = await send<{ verdict?: { fit: boolean; score: number; reason: string; missing?: string[] }; error?: string }>({
    type: "liApplyAnswers",
    job: { title: job.title, company: job.company ?? "", description, location: placeOnPage() || job.location || "" },
    request: { action: "fit" },
  });
  const verdict = reply?.verdict;
  const remember = () => setMark(send, key, "ok");
  if (!verdict) {
    // Applying goes ahead, but nothing is remembered: an unchecked job is checked next time.
    await say(send, `${label}: the resume check was not available (${(reply?.error ?? "no answer").slice(0, 60)}), applying anyway`, true);
    return null;
  }
  await say(send, `${label}: resume match ${verdict.score}/100. ${verdict.reason}`);
  if (verdict.fit) {
    await remember();
    return null;
  }
  return `Not a match (${verdict.score}/100): ${verdict.reason}${verdict.missing?.length ? ` Missing: ${verdict.missing.join(", ")}.` : ""}`;
}

/** Everything the person could read right now, including inside the shadow-root window. */
const pageText = () => `${dialogs().map((d) => d.innerText).join("\n")}\n${document.body?.innerText ?? ""}`;

/* ── signed in? ───────────────────────────────────────────────────────── */

const SIGNED_OUT_WORDS = /^(sign[\s-]?in|signin|log[\s-]?in|login|sign[\s-]?up|signup|join( now| us| for free| free)?|register( now| free)?|create( an| your| a free)? (account|profile)|new (user|here)\??|existing user|candidate (login|sign ?in)|job ?seeker (login|sign ?in)|member (login|sign ?in)|employee (login|sign ?in))$/i;
const SIGNED_IN_WORDS = /^(sign[\s-]?out|log[\s-]?out|logout|signout|my (account|profile|jobs|applications)|account|profile|settings|dashboard)$/i;
const SIGN_IN_PATH = /^\/(login|log-in|signin|sign-in|signup|sign-up|register|registration|join|uas\/login|authwall|checkpoint\/lg|profile\/login|member\/auth|nlogin|authn|account\/login|auth)(\/|$)/i;

/**
 * True when the page shows the visitor as signed out: a sign-in / log-in / login / sign-up / sign-up / join / register / create-account
 * button or link in the page's header or navigation (a signed-in page shows an account menu with "sign out" instead), or a sign-in /
 * auth-wall page. Every portal's run starts only after this is false. Looks at the text, the aria-label, the title and the address behind
 * the control.
 */
export function signedOutHeader(): boolean {
  if (SIGN_IN_PATH.test(location.pathname) || /^(secure|login|accounts|auth)\./i.test(location.hostname)) return true;
  // A page's top bar is not always a <header> or <nav> (Glassdoor's is plain boxes), and a wrapper can be "display: contents" (no box of its
  // own), so the controls are taken from the bar elements when there are any AND from anything sitting in the top of the page.
  const bars = deepAll<HTMLElement>("header, nav, [role=banner], [role=navigation], [data-test*='header' i], [id*='header' i], [class*='navbar' i], [class*='topbar' i]");
  const nearTop = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.top + window.scrollY < 220;
  };
  const words = (el: HTMLElement) => [clean(el.textContent), clean(el.getAttribute("aria-label")), clean(el.getAttribute("title")), clean((el as HTMLInputElement).value)].filter(Boolean);
  const controls = deepAll<HTMLElement>("a, button, [role=button], input[type=button], input[type=submit]").filter((c) => visible(c) && (nearTop(c) || bars.some((bar) => bar.contains(c))));
  // A signed-in header has an account menu or a sign-out control somewhere in it.
  if (controls.some((c) => words(c).some((w) => SIGNED_IN_WORDS.test(w) && /sign|log|out/i.test(w)))) return false;
  return controls.some((c) => {
    const href = (c as HTMLAnchorElement).href ?? "";
    const hrefSaysSignIn = /\/(login|log-in|signin|sign-in|signup|sign-up|register|registration|nlogin|authwall)\b|[?&](login|signin)=/i.test(href);
    const textSaysSignIn = words(c).some((w) => w.length < 40 && SIGNED_OUT_WORDS.test(w));
    // "Continue with Google" style buttons are the sign-in dialog itself, not a header link.
    return (textSaysSignIn || (hrefSaysSignIn && clean(c.textContent).length < 25)) && !/google|apple|facebook|linkedin|email/i.test(clean(c.textContent));
  });
}

/** LinkedIn: the run's first page must be signed in. Waits (ten minutes) for the person to sign in; false if they did not. */
export async function ensureLinkedInSignedIn(send: Send): Promise<boolean> {
  if (!signedOutHeader()) return true;
  // Google, then the candidate's email (a code read from Gmail); only when neither works is the person asked.
  if (await signInWithEmailCode(send, "LinkedIn", () => !signedOutHeader())) return true;
  if (await signInWithAI(send, "LinkedIn", () => !signedOutHeader())) return true;
  await send({ type: "liApplyProgress", state: "PAUSED", message: "Needs you: LinkedIn is not signed in. Sign in in this window and the run continues." });
  await say(send, "LinkedIn is not signed in: waiting for the candidate to sign in (the run continues by itself)");
  const ok = await waitFor(() => !signedOutHeader(), HUMAN_WAIT_MS);
  await send({ type: "liApplyProgress", state: "RUNNING", message: "Continuing…" });
  await sleep(1_500);
  return !!ok;
}

/* ── verification: pause for the person ───────────────────────────────── */

const CHALLENGE_TEXT = /security verification|quick security check|verify (that )?you('| a)re (a )?human|i'?m not a robot|we sent (you )?a (verification )?code|enter the (verification )?code|verify your identity/i;

function challengeShown(): boolean {
  if (/^\/(checkpoint|uas)(\/|$)/.test(location.pathname)) return true;
  if (deepAll('iframe[src*="captcha" i], iframe[title*="captcha" i], iframe[src*="arkoselabs" i]').some(visible)) return true;
  // A full-page check has very little text; a job description that happens to say "verify" does not count.
  const dialogText = dialogs().map((d) => d.innerText).join("\n");
  return CHALLENGE_TEXT.test(dialogText) || ((document.body?.innerText.length ?? 0) < 1500 && CHALLENGE_TEXT.test(document.body?.innerText ?? ""));
}

/** Waits (up to 10 minutes) while LinkedIn is asking the person to verify. Returns false if they never did. */
export async function clearChallenge(send: Send): Promise<boolean> {
  if (!challengeShown()) return true;
  await send({ type: "liApplyProgress", state: "PAUSED", message: "LinkedIn is asking for verification. Complete it in the LinkedIn tab and the run will continue by itself." });
  const end = Date.now() + HUMAN_WAIT_MS;
  while (Date.now() < end) {
    await sleep(2_000);
    if (!challengeShown()) {
      await send({ type: "liApplyProgress", state: "RUNNING", message: "Continuing…" });
      return true;
    }
  }
  return false;
}

/* ── search results ───────────────────────────────────────────────────── */

/** The company named at the top of a job page. */
export function readCompany(): string | undefined {
  const link = [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/company/"]')].find((a) => {
    const t = clean(a.textContent);
    return visible(a) && t.length > 0 && t.length < 80 && !/follow|see all|\bjobs$/i.test(t);
  });
  return link ? clean(link.textContent) : undefined;
}

/** The id of the job a result card or link stands for: the link's /jobs/view/ number, its currentJobId, or the card's own data attribute. */
const jobIdOf = (el: Element): string | undefined => {
  const href = (el as HTMLAnchorElement).href ?? "";
  return href.match(/jobs\/view\/(\d+)/)?.[1] ?? href.match(/currentJobId=(\d+)/)?.[1] ?? el.getAttribute("data-occludable-job-id") ?? el.getAttribute("data-job-id") ?? undefined;
};

/** The nearest ancestor that scrolls (the results list), so scrolling it loads the next cards. */
function scrollerOf(el: Element | null): HTMLElement | null {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (/auto|scroll/.test(overflow) && node.scrollHeight > node.clientHeight + 40) return node;
  }
  return null;
}

/** Where the last read of the results came from (shown in the log, so a wrong list can be traced). */
export let lastResultsSource = "";

export async function readSearchResults(spec?: LinkedInSearchSpec): Promise<JobCard[]> {
  const SOURCES = 'a[href*="/jobs/view/"], a[href*="currentJobId="], [data-occludable-job-id], [data-job-id]';
  await waitFor(() => document.querySelector(SOURCES), 15_000);
  const found = new Map<string, JobCard>();
  let quiet = 0;
  for (let pass = 0; pass < 10 && found.size < MAX_JOBS_PER_SEARCH && quiet < 2; pass++) {
    const before = found.size;
    for (const el of document.querySelectorAll<HTMLElement>(SOURCES)) {
      const id = jobIdOf(el);
      // A job number is digits; the page's footer ("About", "Accessibility", "Help Center") and top bar are never job cards.
      if (!id || !/^\d{6,}$/.test(id) || found.has(id) || el.closest("footer, header, nav, aside, [role='contentinfo'], [role='banner']")) continue;
      const card = (el.closest("li") ?? (el.matches("a") ? el.parentElement : el)) as HTMLElement | null;
      const text = card?.innerText ?? "";
      // A card reads: title, company, location, then "Viewed", "Easy Apply", "3 hours ago"...
      const lines = text.split(/\n/).map(clean).filter(Boolean);
      const title = lines[0] || clean(el.textContent);
      const details = lines.slice(1).filter((l) => l !== title && !l.startsWith(title) && !/with verification|^viewed|easy apply|^promoted|\bago$|applicants?|^actively|^\d/i.test(l));
      if (title && title.length < 160 && !/^(about|accessibility|help center|privacy & terms|ad choices|advertising|business services|get the linkedin app|more)$/i.test(title)) found.set(id, { id, title, company: details[0], location: details[1], easy: /easy apply/i.test(text), card: lines.slice(1).filter((l) => l !== title).join(" | ").slice(0, 300), applied: lines.some((l) => /^applied$/i.test(l)), url: `https://www.linkedin.com/jobs/view/${id}/` });
    }
    quiet = found.size === before ? quiet + 1 : 0;
    // The results list loads more cards as it is scrolled.
    const first = document.querySelector(SOURCES);
    (scrollerOf(first) ?? document.querySelector<HTMLElement>(".jobs-search-results-list, .scaffold-layout__list") ?? document.scrollingElement)?.scrollBy?.(0, 1400);
    await pause(1_400, 2_800);
  }
  // The cards on this page are not always readable (the newer layout hides the job numbers): LinkedIn's own public job feed lists
  // the same search with every job's number, title, company and place, so it fills in what the page did not give.
  const fromPage = found.size;
  let fromFeed = 0;
  if (found.size < 8) {
    for (const job of await readFromFeed(spec).catch(() => [] as JobCard[])) if (!found.has(job.id) && found.size < MAX_JOBS_PER_SEARCH) {
      found.set(job.id, job);
      fromFeed++;
    }
  }
  lastResultsSource = `${fromPage} read from the page, ${fromFeed} from LinkedIn's job feed`;
  return [...found.values()].slice(0, MAX_JOBS_PER_SEARCH);
}

/** The jobs of the search shown on this page (same words, place and date window), read from LinkedIn's public job feed, newest first. */
async function readFromFeed(spec?: LinkedInSearchSpec): Promise<JobCard[]> {
  const here = new URL(location.href).searchParams;
  const query = new URLSearchParams();
  for (const key of ["keywords", "geoId", "location", "f_TPR", "f_WT"]) {
    const value = here.get(key);
    if (value) query.set(key, value);
  }
  if (!query.get("keywords") && spec?.keywords) query.set("keywords", spec.keywords);
  // The address bar often carries no place at all (the page's own location box holds it). A feed asked without a place lists the whole
  // country, so the candidate's place is looked up (LinkedIn's place number) and always sent.
  if (spec?.location && !query.get("geoId")) {
    const city = spec.location.split(",")[0].trim();
    const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const hits = await fetch(`/jobs-guest/api/typeaheadHits?typeaheadType=GEO&query=${encodeURIComponent(city)}`, { credentials: "include" }).then((r) => (r.ok ? r.json() : [])).catch(() => []);
    const places = (Array.isArray(hits) ? hits : []).filter((h: { id?: string | number; displayName?: string }) => h.id && h.displayName && norm(h.displayName).includes(norm(city)));
    const state = norm(spec.location.split(",")[1] ?? "");
    const best = places.find((h: { displayName?: string }) => norm(h.displayName ?? "") === norm(spec.location)) ?? places.find((h: { displayName?: string }) => !!state && norm(h.displayName ?? "").includes(state)) ?? places[0];
    if (best) {
      query.set("geoId", String(best.id));
      query.set("location", best.displayName ?? spec.location);
    } else query.set("location", spec.location);
  }
  query.set("sortBy", "DD");
  const base = Number(here.get("start") ?? 0) || 0;
  const out: JobCard[] = [];
  for (let start = base; start < base + MAX_JOBS_PER_SEARCH + 10 && out.length < MAX_JOBS_PER_SEARCH; start += 10) {
    query.set("start", String(start));
    const res = await fetch(`/jobs-guest/jobs/api/seeMoreJobPostings/search?${query}`, { credentials: "include" });
    if (!res.ok) break;
    const cards = [...new DOMParser().parseFromString(await res.text(), "text/html").querySelectorAll("li")];
    if (cards.length === 0) break;
    for (const li of cards) {
      const urn = li.querySelector("[data-entity-urn]")?.getAttribute("data-entity-urn") ?? "";
      const id = urn.match(/(\d{6,})$/)?.[1] ?? li.querySelector("a[href*='/jobs/view/']")?.getAttribute("href")?.match(/(\d{8,})/)?.[1];
      const title = clean(li.querySelector(".base-search-card__title, h3")?.textContent);
      if (!id || !title || out.some((j) => j.id === id)) continue;
      out.push({
        id,
        title,
        company: clean(li.querySelector(".base-search-card__subtitle, h4")?.textContent) || undefined,
        location: clean(li.querySelector(".job-search-card__location")?.textContent) || undefined,
        url: `https://www.linkedin.com/jobs/view/${id}/`,
      });
    }
  }
  // The feed states each job's place plainly, so it is checked here: only the candidate's city, its state, or remote.
  return spec?.location ? keepInPlace(out, spec) : out;
}

/* ── one Easy Apply ───────────────────────────────────────────────────── */

/**
 * LinkedIn shows a job beside the search results, so the page also holds "Easy Apply" in the filter bar (a chip that filters the
 * list) and on every job card in the list. Neither starts an application: only the button in the job's own pane does.
 */
function notTheJobPane(b: HTMLElement): boolean {
  // A card in the results list (never the job pane, which is not a list item).
  if (b.closest("li")?.querySelector('a[href*="/jobs/view/"], a[href*="currentJobId"]') || b.closest("[data-occludable-job-id]")) return true;
  if (b.hasAttribute("aria-pressed") || b.getAttribute("role") === "radio" || b.getAttribute("aria-haspopup")) return true;
  // The filter chip sits in a row with "Past week", "Company", "Workplace type", "All filters"...
  let box: HTMLElement | null = b.parentElement;
  for (let up = 0; box && up < 3; up++, box = box.parentElement) {
    if (deepAll<HTMLElement>("button", box).some((o) => o !== b && /^(workplace type|experience level|all filters|date posted|company|reset)\b/i.test(clean(o.textContent)))) return true;
  }
  return false;
}

const isApplyButtonOf = (b: HTMLElement) => b.matches(".jobs-apply-button, [data-view-name='job-apply-button'], #jobs-apply-button-id") || /^easy apply to\b/i.test(b.getAttribute("aria-label") ?? "");

function findApplyButton(): HTMLElement | null {
  const open = dialogs();
  const found = deepAll<HTMLElement>("button, a").filter((b) => visible(b) && /easy apply/i.test(labelOf(b)) && !open.some((d) => d.contains(b)) && !/filter|alert/i.test(labelOf(b)));
  // The button inside the job's own pane first; the wider guesses only when the pane could not be told apart.
  const pane = jobPaneEl();
  const mine = pane ? found.filter((b) => pane.contains(b)) : [];
  return mine.find(isApplyButtonOf) ?? mine.find((b) => !notTheJobPane(b)) ?? found.find(isApplyButtonOf) ?? found.find((b) => !notTheJobPane(b)) ?? null;
}

/** A full click: the page's own handlers listen for the pointer and mouse events a real click produces, not only "click". */
export function press(el: HTMLElement) {
  // A mailto: link opens whatever mail program the computer has (often one the candidate does not use): never clicked. An application
  // that is sent by email is written and sent from the candidate's Gmail instead (see email-apply.ts).
  if (el.closest?.('a[href^="mailto:" i]')) return;
  el.scrollIntoView({ block: "center" });
  const init = { bubbles: true, cancelable: true, composed: true, view: window };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    el.dispatchEvent(type.startsWith("pointer") ? new PointerEvent(type, init) : new MouseEvent(type, init));
  }
}

/** The job's "Apply" button when it is not Easy Apply (it leads to the company's own site). */
function findExternalApply(): HTMLElement | null {
  const open = dialogs();
  const found = deepAll<HTMLElement>("a, button").filter((b) => visible(b) && !open.some((d) => d.contains(b)) && /(^|\s)apply(\s|$)/.test(labelOf(b)) && !/easy apply|filter|saved|applied|alert/.test(labelOf(b)));
  const direct = (b: HTMLElement) => /externalapply|\/safety\/go|company website|company site/i.test(`${(b as HTMLAnchorElement).href ?? ""} ${b.getAttribute("aria-label") ?? ""}`);
  const area = jobPaneEl();
  const candidates = found.filter((b) => isApplyButtonOf(b) || !notTheJobPane(b));
  const mine = area ? candidates.filter((b) => area.contains(b)) : [];
  return mine.find(direct) ?? mine[0] ?? candidates.find(direct) ?? candidates[0] ?? found.find(direct) ?? null;
}

type Action = { kind: "submit" | "review" | "next"; el: HTMLElement; enabled: boolean };

/** Not a way forward: closing, going back, saving or editing something on the step. */
const NOT_FORWARD = /dismiss|close|back|save|discard|cancel|upload|remove|delete|edit|choose|change|add |show more|learn more/;

/** The button that moves the application on: Submit, else Review, else Next (by its label, then by being the step's primary button). */
function findAction(modal: HTMLElement): Action | null {
  const buttons = deepAll<HTMLButtonElement>("button", modal).filter(visible);
  const make = (kind: Action["kind"], el: HTMLButtonElement): Action => ({ kind, el, enabled: !el.disabled && el.getAttribute("aria-disabled") !== "true" });
  const submit = buttons.find((b) => /submit\b|submit application/.test(labelOf(b)));
  if (submit) return make("submit", submit);
  const review = buttons.find((b) => /review\b|review (your )?application/.test(labelOf(b)));
  if (review) return make("review", review);
  const next = buttons.find((b) => /next\b|continue\b|continue to next step/.test(labelOf(b)));
  if (next) return make("next", next);
  // Different wording: the step's primary button, as long as it is not one of the "other" buttons.
  const primary = buttons.filter((b) => /primary/.test(b.className) && !NOT_FORWARD.test(labelOf(b))).at(-1);
  return primary ? make("next", primary) : null;
}

/**
 * The toggles LinkedIn adds to the last steps ("Set alert for similar jobs as ...", "Mark job as a top choice") always get
 * the same answer: alerts on, top choice off. Done straight on the page, whatever the toggle is built from.
 */
function applyStandingToggles(modal: HTMLElement) {
  for (const control of deepAll<HTMLElement>('input[type="checkbox"], [role="switch"], [role="checkbox"]', modal)) {
    const label = control.id ? deepAll<HTMLElement>(`label[for="${control.id}"]`, modal)[0] : control.closest<HTMLElement>("label");
    const text = clean(control.getAttribute("aria-label") || label?.textContent || control.parentElement?.textContent).slice(0, 200);
    const want = standingAnswer(text);
    if (want === null) continue;
    const on = control instanceof HTMLInputElement ? control.checked : control.getAttribute("aria-checked") === "true";
    if (on !== want) press(label ?? control);
  }
}

/** The error LinkedIn shows for a box (its inline message, or aria-invalid), or "" when the box is not flagged. */
function errorOf(el: HTMLElement): string {
  for (let box: HTMLElement | null = el.parentElement, up = 0; box && up < 4; up++, box = box.parentElement) {
    const found = deepAll<HTMLElement>(".artdeco-inline-feedback--error, [role=alert], [class*='error' i]", box).find((e) => visible(e) && !e.contains(el) && clean(e.textContent).length > 0 && clean(e.textContent).length < 160);
    if (found) return clean(found.textContent);
  }
  return el.getAttribute("aria-invalid") === "true" ? "invalid" : "";
}

/** The question a box answers: its label, else the nearest text above it. */
function labelFor(el: HTMLElement): string {
  const own = el.id ? deepAll<HTMLElement>(`label[for="${CSS.escape(el.id)}"]`)[0] : undefined;
  return clean(own?.textContent || el.getAttribute("aria-label") || el.closest("div")?.parentElement?.querySelector("label, legend")?.textContent || "").slice(0, 200);
}

/** One plain number out of "3 to 6 years", "15 Days", "2+", "1 month": the first number; months / weeks become days when the box asks for days. Null when there is none. */
function plainNumber(value: string, around: string): string | null {
  const m = value.match(/(\d+(?:\.\d+)?)\s*(days?|weeks?|months?|years?|yrs?)?/i);
  if (!m) return null;
  let n = Number(m[1]);
  const unit = (m[2] ?? "").toLowerCase();
  if (/\bdays?\b/i.test(around) && /^months?$/.test(unit)) n *= 30;
  else if (/\bdays?\b/i.test(around) && /^weeks?$/.test(unit)) n *= 7;
  return String(n);
}

const NUMERIC_BOX = /how many|number of|years?\b|months?\b|\bdays?\b|\bctc\b|\blpa\b|salary|compensation|notice period|\bage\b|percentage|\bgpa\b|\bcgpa\b/i;

/**
 * Before a step is submitted: every box that asks for a figure (years, CTC, notice period...) and holds words or units ("500000 INR",
 * "7 Days", "3 years") gets the plain number, which is what LinkedIn's numeric boxes accept. Done up front so the step never bounces, and
 * again whenever a box shows an error (a re-fill of the step can put the words back). Returns how many boxes were changed.
 */
async function plainNumbersIn(modal: HTMLElement, send: Send, where: string): Promise<number> {
  let changed = 0;
  const boxes = deepAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea", modal).filter((i) => visible(i) && !/^(hidden|checkbox|radio|file|submit|button|email|tel|url|password|date)$/.test((i as HTMLInputElement).type));
  for (const el of boxes) {
    const value = el.value.trim();
    if (!value || /^\d+(\.\d+)?$/.test(value) || el instanceof HTMLTextAreaElement) continue;
    const label = labelFor(el);
    const flagged = el.getAttribute("aria-invalid") === "true" || !!errorOf(el);
    const numericBox = el.type === "number" || /numeric|decimal/.test(el.inputMode) || NUMERIC_BOX.test(label);
    if (!numericBox && !flagged) continue;
    const around = clean(el.closest("div")?.parentElement?.textContent).slice(0, 240);
    const next = plainNumber(value, `${label} ${around}`);
    // Only a box that is a figure: the value must be a number with units or words around it, not free text that happens to hold a digit.
    if (next === null || next === value || !/^[^a-z]*\d[\d.,\s]*\s*(inr|rs\.?|usd|lpa|lakhs?|days?|weeks?|months?|years?|yrs?|\+|-)?[a-z\s.]*$/i.test(value) || value.split(/\s+/).length > 4) continue;
    await say(send, `${where}: "${label.slice(0, 50)}" holds "${value.slice(0, 20)}"; a figure is expected, typing ${next}`, true);
    setFieldValue(el as HTMLInputElement, next);
    changed++;
    await sleep(200);
  }
  return changed;
}

/**
 * Boxes LinkedIn rejects ("Invalid input", "Enter a whole number"). For each one the box's own rules are read (type, input mode, pattern,
 * length, the question, the error). A box that wants a number gets the plain number by rule; every other case (and a number that is still
 * refused) is handed to the AI, which works out what the box expects. Returns how many boxes were changed.
 */
async function fixRejectedFields(modal: HTMLElement, send: Send, info: JobInfo, where: string): Promise<number> {
  let changed = 0;
  const boxes = deepAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea", modal).filter((i) => visible(i) && !/^(hidden|checkbox|radio|file|submit|button)$/.test((i as HTMLInputElement).type));
  for (const el of boxes) {
    const error = errorOf(el);
    if (!error || /required|please (enter|select|make)/i.test(error) && !el.value) continue; // an empty required box is the question engine's job
    const label = labelFor(el);
    const wantsNumber = el.type === "number" || /numeric|decimal/.test(el.inputMode) || /\\d/.test((el as HTMLInputElement).pattern) || NUMERIC_BOX.test(label) || /number|digit|decimal|whole/i.test(error);
    const around = clean(el.closest("div")?.parentElement?.textContent).slice(0, 240);

    let next: string | null = null;
    if (wantsNumber && el.value && !/^\d+(\.\d+)?$/.test(el.value.trim())) next = plainNumber(el.value, `${label} ${around}`);
    if (next === null || next === el.value) {
      // The rule has nothing to change (or the number was refused too): the AI reads the box's rules and the error.
      const reply = await send<{ value?: string | null }>({
        type: "liApplyAnswers",
        job: info,
        request: { action: "fixfield", field: { label, value: el.value, error, type: el.type, inputMode: el.inputMode, pattern: (el as HTMLInputElement).pattern || undefined, maxLength: el.maxLength > 0 ? el.maxLength : undefined, min: (el as HTMLInputElement).min || undefined, max: (el as HTMLInputElement).max || undefined, placeholder: el.placeholder || undefined } },
      });
      next = typeof reply?.value === "string" ? reply.value : null;
    }
    if (next !== null && next !== el.value) {
      await say(send, `${where}: "${label.slice(0, 50)}" was refused ("${error.slice(0, 40)}"), changing "${el.value.slice(0, 20)}" to "${next.slice(0, 20)}"`);
      setFieldValue(el as HTMLInputElement, next);
      changed++;
      await sleep(300);
    }
  }
  return changed;
}

/** "1/4 pages" in the window header. */
function pageInfo(modal: HTMLElement): { cur: number; total: number } | null {
  const m = modal.innerText.match(/(\d+)\s*\/\s*(\d+)\s*pages?/i);
  return m ? { cur: Number(m[1]), total: Number(m[2]) } : null;
}

/** The visible fields on the step with what they currently hold, for a message the person can act on. */
function describeFields(modal: HTMLElement): string {
  const fields = deepAll<HTMLInputElement>("input, select, textarea", modal).filter((el) => visible(el) && el.type !== "hidden" && el.type !== "file");
  const out = fields.slice(0, 8).map((el) => {
    const name = clean(el.getAttribute("aria-label") || el.closest("div")?.querySelector("label")?.textContent || el.id).slice(0, 40);
    const value = el instanceof HTMLSelectElement ? clean(el.selectedOptions[0]?.text) : el.value;
    return `${name || "field"}=${value ? clean(value).slice(0, 30) : "(empty)"}`;
  });
  return out.join("; ") || "none";
}

const stepSignature =(modal: HTMLElement) => `${pageInfo(modal)?.cur ?? "?"}|${clean(modal.innerText).slice(0, 300)}`;

const firstError = (root: ParentNode) =>
  clean(
    deepAll<HTMLElement>(".artdeco-inline-feedback--error, [role=alert]", root)
      .map((e) => clean(e.textContent))
      .find((t) => t && !/job alert|alert was created|manage alerts|notification/i.test(t))
  ).slice(0, 200) || "no reason shown";
const buttonsIn = (modal: HTMLElement) => deepAll<HTMLElement>("button", modal).filter(visible).map((b) => clean(b.getAttribute("aria-label") || b.textContent).slice(0, 30)).filter(Boolean).join(" / ");

/** Leaves the application window without sending anything. */
async function dismiss() {
  deepAll<HTMLElement>('button[aria-label="Dismiss"], button[data-test-modal-close-btn]').find(visible)?.click();
  await sleep(800);
  deepAll<HTMLElement>("button").find((b) => visible(b) && /^discard$/i.test(clean(b.textContent)))?.click();
  await sleep(500);
}

const sent = () => /application (was )?sent|your application was sent|application submitted/i.test(pageText());

export function answerBackend(send: Send, job: JobInfo): AnswerBackend {
  const ask = <T>(request: Record<string, unknown>) => send<T>({ type: "liApplyAnswers", job, request });
  return {
    async lookupSaved(asked) {
      const r = await ask<{ answers: Array<{ id: string; answer: string; savedId: string }> }>({ action: "lookup", asked });
      return new Map((r?.answers ?? []).map((a) => [a.id, { answer: a.answer, savedId: a.savedId }]));
    },
    async askModel(questions) {
      const r = await ask<{ answers?: Array<{ id: string; answer: string | boolean | string[] | null }>; error?: string }>({ action: "ask", questions });
      if (!r?.answers) throw new Error(r?.error ?? "the portal didn't answer");
      return r.answers;
    },
    async markUsed(savedIds) {
      await ask({ action: "used", savedIds });
    },
    async recordNeeded(questions, askedOn) {
      return (await ask<{ created: number }>({ action: "needed", questions, askedOn }))?.created ?? 0;
    },
  };
}

/** The candidate's own resume file, fetched once and only if a form step asks for one. */
let resumeFile: File | null | undefined;
export async function getResume(send: Send): Promise<File | null> {
  if (resumeFile !== undefined) return resumeFile;
  const r = await send<{ resume?: { name: string; mime: string; base64: string } | null }>({ type: "liApplyResume" });
  resumeFile = r?.resume ? new File([Uint8Array.from(atob(r.resume.base64), (c) => c.charCodeAt(0))], r.resume.name, { type: r.resume.mime }) : null;
  return resumeFile;
}

/**
 * A resume step with nothing chosen yet: a file input waiting for a file, and no resume file name already shown.
 * LinkedIn pre-selects the resume saved on the account; uploading another one on every application would pile up copies.
 */
function wantsResumeUpload(modal: HTMLElement): boolean {
  const empty = deepAll<HTMLInputElement>('input[type="file"]', modal).some((i) => !i.disabled && (i.files?.length ?? 0) === 0);
  const text = modal.innerText;
  return empty && /resume|\bcv\b/i.test(text) && !/\.(pdf|docx?)\b/i.test(text);
}

/** The small status box in the corner: what the bot is doing right now. It also goes to the portal card, so a stall can be seen from either side. */
let statusBox: HTMLElement | null = null;
let lastStatus = "";
const HISTORY_KEY = "cusAssistSteps";
/**
 * The marks that are kept for 30 days (see handleMark in the background worker): "this job passed the resume check", "an email was sent for
 * this job". Per candidate, so two candidates in one browser never share a mark. Unlike the step list they outlive the tab.
 */
const markKey = (key: string) => `${(runContext.candidate?.email ?? "").toLowerCase()}|${key}`;
export const getMark = async (send: Send, key: string): Promise<string | null> => (await send<{ value?: string | null }>({ type: "liMark", op: "get", key: markKey(key) }))?.value ?? null;
export const setMark = (send: Send, key: string, value: string) => send({ type: "liMark", op: "set", key: markKey(key), value });
export const removeMark = (send: Send, key: string) => send({ type: "liMark", op: "remove", key: markKey(key) });

/**
 * Erases everything a run left behind in this tab: the step list, the step counter, the AI's notes, sign-in counters and the "already
 * emailed / already checked" markers (every key this extension keeps in session storage starts with "cus"). Also takes the step box off the
 * page unless `keepBox` (a failed run's box stays up for a while so its message can be read).
 */
export function clearRunTraces(keepBox = false) {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith("cus")) sessionStorage.removeItem(key);
  } catch {
    /* no storage, nothing to erase */
  }
  if (!keepBox && statusBox) {
    const root = statusBox.getRootNode();
    if (root instanceof ShadowRoot) root.host.remove();
    statusBox = null;
  }
  if (!keepBox && boardBox) {
    const root = boardBox.getRootNode();
    if (root instanceof ShadowRoot) root.host.remove();
    boardBox = null;
  }
}

/* ── the shortlist sidebar (LinkedIn): the jobs the AI chose and rejected from the search page ─────────── */

let boardBox: HTMLElement | null = null;
const STATUS_LOOK: Record<BoardRow["status"], { text: string; color: string }> = {
  WAITING: { text: "waiting", color: "#94a3b8" },
  APPLYING: { text: "applying now", color: "#38bdf8" },
  APPLIED: { text: "applied", color: "#4ade80" },
  SKIPPED: { text: "skipped", color: "#fbbf24" },
  FAILED: { text: "not finished", color: "#f87171" },
  NEEDS_HUMAN: { text: "needs you", color: "#fb923c" },
};

function drawBoard(rows: BoardRow[]) {
  if (rows.length === 0) return;
  if (!boardBox || !boardBox.isConnected) {
    const host = document.createElement("div");
    host.setAttribute("popover", "manual");
    host.style.cssText = "all:initial;position:fixed;inset:72px 16px auto auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;width:auto;height:auto;z-index:2147483647";
    const box = document.createElement("div");
    box.style.cssText = "box-sizing:border-box;background:#0f172a;color:#fff;font:12px/1.45 system-ui,sans-serif;border-radius:8px;width:340px;max-height:calc(100vh - 100px);overflow-y:auto;overflow-x:hidden;box-shadow:0 4px 16px rgba(0,0,0,.35)";
    host.attachShadow({ mode: "closed" }).append(box);
    document.documentElement.append(host);
    boardBox = box;
  }
  const host = (boardBox.getRootNode() as ShadowRoot).host as HTMLElement;
  try {
    if (host.matches(":popover-open")) host.hidePopover();
    host.showPopover();
  } catch {
    /* an older browser: the panel stays an ordinary fixed element */
  }

  const collapsed = sessionStorage.getItem("cusBoardCollapsed") === "1";
  const selected = rows.filter((r) => r.verdict === "SELECTED");
  const rejected = rows.filter((r) => r.verdict === "REJECTED");
  const keep = boardBox.scrollTop;
  boardBox.replaceChildren();

  const head = document.createElement("div");
  head.style.cssText = "position:sticky;top:0;padding:8px 12px;background:#0f172a;font-weight:600;color:#cbd5e1;display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;border-bottom:1px solid #1e293b";
  const title = document.createElement("span");
  title.textContent = `AI shortlist · ${selected.length} chosen · ${rejected.length} rejected`;
  const toggle = document.createElement("span");
  toggle.textContent = collapsed ? "Show ▾" : "Hide ▴";
  toggle.style.cssText = "flex:none;font:600 11px system-ui,sans-serif;color:#fff;background:#334155;padding:3px 10px;border-radius:5px";
  head.append(title, toggle);
  head.addEventListener("click", () => {
    sessionStorage.setItem("cusBoardCollapsed", collapsed ? "0" : "1");
    drawBoard(rows);
  });
  boardBox.append(head);
  if (collapsed) return;

  const section = (label: string, list: BoardRow[], dim: boolean) => {
    if (list.length === 0) return;
    const h = document.createElement("div");
    h.style.cssText = "padding:8px 12px 2px;font-weight:600;color:#64748b;text-transform:uppercase;letter-spacing:.04em;font-size:10px";
    h.textContent = `${label} (${list.length})`;
    boardBox!.append(h);
    for (const r of list) {
      const row = document.createElement("div");
      row.style.cssText = `padding:6px 12px;border-top:1px solid #1e293b;${dim ? "opacity:.6" : ""}${r.status === "APPLYING" ? ";background:#0c4a6e55" : ""}`;
      const top = document.createElement("div");
      top.style.cssText = "display:flex;justify-content:space-between;gap:8px;font-weight:600";
      const name = document.createElement("span");
      name.style.cssText = "min-width:0;overflow-wrap:anywhere";
      name.textContent = r.title;
      const tag = document.createElement("span");
      const look = dim ? { text: typeof r.score === "number" ? `${r.score}` : "no", color: "#f87171" } : STATUS_LOOK[r.status];
      tag.style.cssText = `flex:none;color:${look.color};font-size:11px`;
      tag.textContent = !dim && typeof r.score === "number" && r.status === "WAITING" ? `${r.score} · ${look.text}` : look.text;
      top.append(name, tag);
      const sub = document.createElement("div");
      sub.style.cssText = "color:#94a3b8";
      sub.textContent = [r.company, r.location].filter(Boolean).join(" · ");
      row.append(top, sub);
      if (r.reason) {
        const why = document.createElement("div");
        why.style.cssText = "color:#64748b;font-size:11px;overflow-wrap:anywhere";
        why.textContent = r.reason;
        row.append(why);
      }
      boardBox!.append(row);
    }
  };
  // The job being worked on, then those waiting, then the finished ones.
  const order: Record<BoardRow["status"], number> = { APPLYING: 0, WAITING: 1, NEEDS_HUMAN: 2, FAILED: 3, SKIPPED: 3, APPLIED: 4 };
  section("Chosen for this candidate", [...selected].sort((a, b) => order[a.status] - order[b.status]), false);
  section("Rejected by the AI", rejected, true);
  boardBox.scrollTop = keep;
}

/** Only the last 50 steps are kept, shown and sent to the supervisor; older ones are dropped as new ones arrive. */
const HISTORY_MAX = 50;

/** Kept across page loads in this tab, so the box shows the full run history. */
function stepHistory(add?: string): Array<{ t: number; text: string }> {
  let list: Array<{ t: number; text: string }> = [];
  try {
    list = JSON.parse(sessionStorage.getItem(HISTORY_KEY) ?? "[]");
  } catch {
    list = [];
  }
  if (add && list.at(-1)?.text !== add) {
    list.push({ t: Date.now(), text: add.slice(0, 200) });
    list = list.slice(-HISTORY_MAX);
    try {
      sessionStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch {
      /* the box still shows this page's steps */
    }
  }
  return list.slice(-HISTORY_MAX);
}

/** Puts the box back on top of the top layer: a window that opens later (LinkedIn's application window) would otherwise cover it. */
let lastRaised = 0;
function raiseStatus() {
  const host = statusBox?.getRootNode() instanceof ShadowRoot ? ((statusBox.getRootNode() as ShadowRoot).host as HTMLElement) : null;
  if (!host || typeof host.showPopover !== "function" || Date.now() - lastRaised < 1_500) return;
  lastRaised = Date.now();
  try {
    if (host.matches(":popover-open")) host.hidePopover();
    host.showPopover();
  } catch {
    /* an older browser: the box stays an ordinary fixed element */
  }
}

function drawStatus(steps: Array<{ t: number; text: string }>) {
  if (!statusBox) {
    const host = document.createElement("div");
    // Pinned to the bottom-left corner. It grows with the steps up to 500px tall, then scrolls (every step is kept and shown).
    // A "popover" lives in the browser's top layer, above even LinkedIn's modal <dialog> (which hides anything with a z-index).
    host.setAttribute("popover", "manual");
    host.style.cssText = "all:initial;position:fixed;inset:auto auto 16px 16px;margin:0;padding:0;border:0;background:transparent;overflow:visible;width:auto;height:auto;z-index:2147483647";
    const box = document.createElement("div");
    box.style.cssText = "box-sizing:border-box;background:#0f172a;color:#fff;font:12px/1.45 system-ui,sans-serif;padding:8px 12px;border-radius:8px;width:480px;height:auto;min-width:240px;min-height:60px;max-width:calc(100vw - 32px);max-height:min(500px,calc(100vh - 32px));overflow-y:auto;overflow-x:hidden;box-shadow:0 4px 16px rgba(0,0,0,.35)";
    host.attachShadow({ mode: "closed" }).append(box);
    document.documentElement.append(host);
    statusBox = box;
  }
  raiseStatus();
  // Keep following the newest step unless the person scrolled up to read.
  const follow = statusBox.scrollHeight - statusBox.scrollTop - statusBox.clientHeight < 40;
  const keep = statusBox.scrollTop;
  statusBox.replaceChildren();
  const head = document.createElement("div");
  head.style.cssText = "position:sticky;top:-8px;margin:-8px -12px 4px;padding:8px 12px 4px;background:#0f172a;font-weight:600;color:#94a3b8;display:flex;align-items:center;justify-content:space-between;gap:8px";
  const title = document.createElement("span");
  title.textContent = `CUS Assist v${ASSIST_VERSION} · ${steps.length} step${steps.length === 1 ? "" : "s"} `;
  const copy = document.createElement("button");
  copy.textContent = "Copy steps";
  copy.style.cssText = "all:unset;cursor:pointer;font:600 11px system-ui,sans-serif;color:#fff;background:#334155;padding:3px 10px;border-radius:5px";
  copy.addEventListener("click", async () => {
    const text = steps.map((s) => `${new Date(s.t).toLocaleTimeString([], { hour12: false })} ${s.text}`).join("\n");
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // The clipboard API can refuse inside a page: the old edit-command route still works from a click.
      const area = document.createElement("textarea");
      area.value = text;
      area.style.cssText = "position:fixed;left:-9999px";
      statusBox?.append(area);
      area.select();
      ok = document.execCommand("copy");
      area.remove();
    }
    copy.textContent = ok ? "Copied ✓" : "Copy failed";
    setTimeout(() => (copy.textContent = "Copy steps"), 1_500);
  });
  head.append(title, copy);
  statusBox.append(head);
  steps.forEach((step, i) => {
    const row = document.createElement("div");
    const last = i === steps.length - 1;
    row.style.cssText = `display:flex;gap:6px;${last ? "color:#fff;font-weight:600" : "color:#cbd5e1"}`;
    const time = document.createElement("span");
    time.style.cssText = "flex:none;color:#64748b;font-variant-numeric:tabular-nums";
    time.textContent = new Date(step.t).toLocaleTimeString([], { hour12: false });
    const body = document.createElement("span");
    body.style.cssText = "min-width:0;overflow-wrap:anywhere";
    body.textContent = step.text;
    row.append(time, body);
    statusBox!.append(row);
  });
  statusBox.scrollTop = follow ? statusBox.scrollHeight : keep;
}

/** Every this many steps the run's recent steps are sent to the supervisor (see runSupervisor.ts on the server). */
const REVIEW_EVERY = 50;
let reviewing = false;
let memoryStepCount = 0;
function countStep(): number {
  try {
    const n = Number(sessionStorage.getItem("cusStepN") ?? "0") + 1;
    sessionStorage.setItem("cusStepN", String(n));
    return n;
  } catch {
    return ++memoryStepCount;
  }
}

async function reviewRun(send: Send) {
  if (reviewing) return;
  reviewing = true;
  try {
    const steps = stepHistory().slice(-REVIEW_EVERY).map((s) => s.text.slice(0, 200));
    const reply = await send<{ note?: string }>({ type: "liReview", steps });
    if (reply?.note) drawStatus(stepHistory(`run review: ${reply.note}`));
  } catch {
    /* a review that fails changes nothing */
  } finally {
    reviewing = false;
  }
}

export async function say(send: Send, text: string, quiet = false) {
  drawStatus(stepHistory(text));
  if (countStep() % REVIEW_EVERY === 0) void reviewRun(send);
  if (!quiet && text !== lastStatus) {
    lastStatus = text;
    await send({ type: "liApplyProgress", state: "RUNNING", message: `v${ASSIST_VERSION} · ${text}` });
  }
}

/** Never lets one stage hang the whole run: gives up on it and carries on. */
export function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([work, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

/** A whole application may take this long, AI help included. */
const JOB_BUDGET_MS = 15 * 60_000;
/** How many times the AI is asked to get an application moving again before it is left. */
const MAX_JOB_RESCUES = 6;
/** Endings the AI is not asked about: only the candidate (or the person at the keyboard) can fix these. */
const NO_RESCUE = /needs the candidate's answer|verification was not completed|took too long/i;
const RETRY = Symbol("retry");
type JobResult = { outcome: ApplyOutcome | "EXTERNAL"; reason?: string };
type Help = (reason: string) => Promise<{ acted: boolean; gaveUp?: string }>;

/** The address behind an Apply button, if it is a link (or sits inside one). */
function linkBehind(button: HTMLElement): string | undefined {
  const a = button.closest<HTMLAnchorElement>("a[href]") ?? button.querySelector<HTMLAnchorElement>("a[href]");
  const href = a?.href ?? button.getAttribute("data-href") ?? button.getAttribute("data-url") ?? undefined;
  return href && /^https?:/i.test(href) ? href : undefined;
}

/** Runs `act` and returns the address the page tried to open in a new window while it ran (see main-world.ts). */
export function captureOpen(act: () => void, ms: number): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    const finish = (url: string | null) => {
      window.removeEventListener("message", onMessage);
      window.postMessage({ source: "cus-assist-isolated", type: "capture", on: false }, location.origin);
      clearTimeout(timer);
      resolve(url);
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { source?: string; type?: string; url?: string } | null;
      if (event.source === window && data?.source === "cus-assist-main" && data.type === "open" && typeof data.url === "string") finish(data.url);
    };
    const timer = setTimeout(() => finish(null), ms);
    window.addEventListener("message", onMessage);
    window.postMessage({ source: "cus-assist-isolated", type: "capture", on: true }, location.origin);
    setTimeout(act, 200); // the switch is delivered as a message: give it a moment before the click
  });
}

/**
 * Presses a job's own "Apply" button (the one that leads to the company's site) and gets that site opened in a tab of the run.
 * Returns what to do next: EXTERNAL when the site is opening, otherwise the reason it did not.
 */
async function handOver(outside: HTMLElement, send: Send, label: string): Promise<JobResult | { stuck: string }> {
  await say(send, `${label}: opening the company's own application site (pressing <${outside.tagName.toLowerCase()}> "${clean(outside.getAttribute("aria-label") || outside.textContent).slice(0, 40)}"${linkBehind(outside) ? " with a link" : ""})`);
  const company = readCompany();
  const before = location.href;
  // A link is opened by the extension itself (a page script cannot open a tab); a button's window.open is caught on the way out.
  const href = linkBehind(outside) ?? (await captureOpen(() => press(outside), 6_000));
  if (href) {
    await send({ type: "liApplyExternal", url: href, company });
    return { outcome: "EXTERNAL" };
  }
  if (location.href !== before) return { outcome: "EXTERNAL" }; // the button took this tab to the next page itself
  if (((await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0) > 0) return { outcome: "EXTERNAL" };
  return { stuck: `Pressed "${clean(outside.textContent) || "Apply"}" on the job page but the company's application did not open (${describeScreen()})` };
}

/**
 * One go at the job: land on its page, open the application, fill and press through it. Whenever it cannot go any further
 * it asks `help` (the AI looks at the page and acts); RETRY means the page was worked on, so the caller starts this over
 * on whatever the page is now.
 */
async function attemptJob(job: JobCard, candidate: AssistCandidate, send: Send, help: Help, startedAt: number, round: number): Promise<JobResult | typeof RETRY> {
  const fail = async (reason: string): Promise<JobResult | typeof RETRY> => {
    const helped = await help(reason);
    if (helped.acted) return RETRY;
    const why = helped.gaveUp ? `${reason}. AI: ${helped.gaveUp.slice(0, 150)}` : reason;
    if (findModal()) await dismiss();
    await say(send, `failed: ${why}`, true);
    return { outcome: "FAILED", reason: why };
  };
  const info: JobInfo = { title: job.title, company: job.company ?? "" };
  const backend = answerBackend(send, info);
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;

  await say(send, `opening ${label}`);
  if (sent()) return { outcome: "APPLIED" };
  // The employer's site may already be open in a tab of this run (the AI's click or an earlier round opened it): nothing more to press here.
  if (((await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0) > 0) return { outcome: "EXTERNAL" };

  // This tab must be on the job itself, not still on the search results (or wherever a click took it). Once per job.
  const goKey = `cusLiGo:${job.id}`;
  if (round === 0 && !findModal() && !location.href.includes(job.id) && !/^\/(safety|checkpoint|uas)\b/.test(location.pathname) && !sessionStorage.getItem(goKey)) {
    sessionStorage.setItem(goKey, "1");
    await say(send, `${label}: not on the job page yet, going there`, true);
    location.assign(job.url ?? `https://www.linkedin.com/jobs/view/${job.id}/`);
    return new Promise(() => undefined); // the new page picks the task up again
  }
  if (!(await clearChallenge(send))) return fail("Verification was not completed in time");

  // Only a job the resume fits is started: no draft, no failure, the job is just left (and remembered).
  if (!findModal()) {
    const mismatch = await resumeFitSkip(job, send);
    if (mismatch) {
      await say(send, `${label}: skipping. ${mismatch}`, true);
      return { outcome: "SKIPPED", reason: mismatch };
    }
  }

  // The application may already be open (an earlier round, or the AI, opened it).
  let modal = findModal();
  if (!modal) {
    // Either kind of Apply button, whichever shows first (no ten-second wait for an Easy Apply that an external job never has).
    await waitFor(() => findApplyButton() ?? findExternalApply(), 12_000);
    const apply = findApplyButton();
    if (!apply) {
      if (/see application|you applied|bapplied\s+\d+\s+(minute|hour|day|week|month)s?\s+ago|application submitted/i.test(jobPaneText())) {
        await say(send, `${label}: already applied`);
        return { outcome: "SKIPPED", reason: "Already applied" };
      }
      const outside = findExternalApply() ?? (await waitFor(findExternalApply, 2_000));
      if (outside) {
        const result = await handOver(outside, send, label);
        return "stuck" in result ? fail(result.stuck) : result;
      }
      // The posting asks for an application by email (no Apply button, an address to send the resume to): written and sent from Gmail.
      const mailed = await emailApplyIfAsked(send, job);
      if (mailed) {
        await say(send, `${label}: ${mailed.reason}`, true);
        return { outcome: mailed.outcome, reason: mailed.reason };
      }
      // A page that is still drawing (or did not finish loading) is not a closed job: reload it once before going further.
      const retryKey = `cusLiReload:${job.id}`;
      if (!sessionStorage.getItem(retryKey)) {
        sessionStorage.setItem(retryKey, "1");
        await say(send, `${label}: no Apply button yet, reloading the job page once`, true);
        location.reload();
        return new Promise(() => undefined);
      }
      // Not found by the usual ways: the AI looks at the page. Only a job that is really closed ends here.
      const helped = await help("There is no Apply or Easy Apply button that the automation can find on this LinkedIn job page. Find the control that starts the application and press it. If the job says it is closed, no longer accepting applications, or already applied, give up.");
      if (helped.acted) return RETRY;
      await say(send, `${label}: no Apply button on this job${helped.gaveUp ? ` (${helped.gaveUp.slice(0, 100)})` : ""}`);
      return { outcome: "SKIPPED", reason: `No Apply button on this job${helped.gaveUp ? `: ${helped.gaveUp.slice(0, 150)}` : " (it may be closed)"}` };
    }

    // LinkedIn re-draws the page right after the first click (the job view turns into the results layout), and that first click
    // is often lost. So: press, wait a few seconds, and press the freshly drawn button again before asking anyone for help.
    for (let click = 1; click <= 3 && !modal; click++) {
      await say(send, `${label}: clicking Easy Apply${click > 1 ? ` (try ${click})` : ""}`);
      press(click === 1 ? apply : findApplyButton() ?? apply);
      modal = await waitFor(findModal, click === 1 ? 6_000 : 7_000);
    }
    if (!modal) return fail(`The application window could not be found on the page after pressing Easy Apply (${describeScreen()})`);
  }

  let stuck = 0;
  let lastMissing: string[] = [];
  for (let step = 0; step < 25; step++) {
    await pause(1_800, 3_800);
    if (Date.now() - startedAt > JOB_BUDGET_MS) return fail(`Took too long on this application (last step: ${lastStatus})`);
    if (!(await clearChallenge(send))) return fail("Verification was not completed in time");
    let modal = findModal();
    if (!modal) return sent() ? { outcome: "APPLIED" } : fail("The application window closed unexpectedly");
    const pages = pageInfo(modal);
    const where = pages ? `step ${pages.cur}/${pages.total}` : `step ${step + 1}`;

    // 1. The fixed fields from the candidate's profile.
    await say(send, `${where}: filling the candidate's details`);
    fillBasics(candidate, null);

    // 2. The candidate's own resume, if this step asks for one and none is chosen.
    if (wantsResumeUpload(modal)) {
      await say(send, `${where}: attaching the resume`);
      const file = await within(getResume(send), 30_000);
      if (file && attachResumeToUploadStep(file)) await sleep(2_000);
    }

    // 3. Everything else the step asks: saved answers first, then the AI, from the candidate's profile.
    await say(send, `${where}: answering the questions`);
    const questions = await within(runQuestions(info, undefined, backend), 75_000);
    lastMissing = questions?.requiredMissing ?? [];
    // A required question only the candidate can answer: it is saved on their profile, so leave this one and go on.
    const blocking = (questions?.requiredMissing ?? []).filter((l) => questions?.needsPerson.includes(l));
    if (blocking.length > 0) return fail(`Needs the candidate's answer: ${blocking.slice(0, 3).join("; ")}. Saved on their profile.`);

    applyStandingToggles(modal);

    // 4. Forward. The form is re-read first because answering can re-draw the window.
    modal = findModal();
    if (!modal) return sent() ? { outcome: "APPLIED" } : fail("The application window closed unexpectedly");
    let action = findAction(modal);
    if (action && !action.enabled) {
      await waitFor(() => (action = findAction(modal!)) && action.enabled, 6_000);
    }
    if (!action) return fail(`Could not find the Next or Submit button (buttons seen: ${buttonsIn(modal) || "none"})`);

    if (action.kind === "submit") {
      await pause(1_500, 3_500); // a person reads the summary before submitting
      await say(send, `${where}: submitting`);
      // "Follow company" is ticked by default and is not part of applying.
      const follow = deepAll<HTMLInputElement>("input#follow-company-checkbox", modal)[0];
      if (follow?.checked) deepAll<HTMLElement>('label[for="follow-company-checkbox"]', modal)[0]?.click();
      press(action.el);
      if (await waitFor(sent, 15_000)) {
        await sleep(800);
        deepAll<HTMLElement>('button[aria-label="Dismiss"]').find(visible)?.click();
        return { outcome: "APPLIED" };
      }
      return fail(`LinkedIn did not confirm the submission: ${firstError(modal)}`);
    }

    await pause(900, 2_200); // a look over the step before moving on
    await say(send, `${where}: clicking ${action.kind === "review" ? "Review" : "Next"}`);
    await plainNumbersIn(modal, send, where);
    const before = stepSignature(modal);
    press(action.el);
    const moved = await waitFor(() => {
      const m = findModal();
      return !m || stepSignature(m) !== before;
    }, 8_000);
    if (moved) {
      stuck = 0;
      continue;
    }
    // Still on the same step: LinkedIn is asking for something that was not filled in.
    stuck += 1;
    // A box LinkedIn rejected ("Invalid input"): read what it expects and correct it (by rule, else with the AI), then press again.
    if ((await plainNumbersIn(modal, send, where)) + (await fixRejectedFields(modal, send, info, where)) > 0) {
      stuck = 0;
      continue;
    }
    if (stuck >= 2) {
      const detail = `${where} did not move on after clicking ${action.kind === "review" ? "Review" : "Next"}. LinkedIn says: ${firstError(modal)}.${lastMissing.length ? ` Needs an answer from the candidate: ${lastMissing.slice(0, 3).join("; ")}.` : ""} Fields: ${describeFields(modal)}`;
      // The AI looks at the step first and fixes what it can (a field the form engine could not read, a choice to make).
      const helped = await help(detail);
      if (helped.acted) {
        stuck = 0;
        continue;
      }
      // Never walk away from a half-done application. Say exactly what is wrong, wait for the person to sort it
      // out in this tab, and carry on from wherever they leave it.
      await send({ type: "liApplyProgress", state: "PAUSED", message: `Needs you: ${detail} Fix it in the LinkedIn tab (or click Next yourself) and the run continues.`.slice(0, 290) });
      const resumed = await waitFor(() => {
        const m = findModal();
        return !m || stepSignature(m) !== before;
      }, HUMAN_WAIT_MS);
      await send({ type: "liApplyProgress", state: "RUNNING", message: "Continuing…" });
      if (!resumed) {
        await dismiss();
        return { outcome: "FAILED", reason: detail };
      }
      stuck = 0;
    }
  }
  return fail("The application had too many steps");
}

export async function applyToJob(job: JobCard, candidate: AssistCandidate, send: Send): Promise<JobResult> {
  const info: JobInfo = { title: job.title, company: job.company ?? "" };
  const jobId = `li:${job.id}`;
  const state = loadAgentState(jobId);
  saveAgentState(jobId, state);
  const help: Help = async (reason) => {
    if (NO_RESCUE.test(reason) || state.rescues >= MAX_JOB_RESCUES || Date.now() - state.startedAt > JOB_BUDGET_MS) return { acted: false };
    state.rescues += 1;
    saveAgentState(jobId, state);
    return rescue(send, candidate, info, state, jobId, reason);
  };
  // Each RETRY is the AI having worked on the page; the job starts over from whatever the page now shows.
  for (let round = 0; round <= MAX_JOB_RESCUES + 1; round++) {
    const result = await attemptJob(job, candidate, send, help, state.startedAt, round);
    if (result !== RETRY) return result;
    await sleep(1_200);
  }
  return { outcome: "FAILED", reason: "The AI could not get this application through" };
}

/** Content-script entry: if this tab is the Start run's tab, do the task for this page and report back. */
export async function runLinkedInApplyIfAsked(send: Send) {
  if (window !== window.top || !/(^|\.)linkedin\.com$/.test(location.hostname)) return;
  const task = await send<{ kind: "search" | "job" | "external"; seq: number; search?: LinkedInSearchSpec; job?: JobCard; candidate?: AssistCandidate; delayMs?: number; board?: BoardRow[] } | null>({ type: "liApplyTask" });
  if (task?.candidate) runContext.candidate = task.candidate;
  if (task?.board?.length) drawBoard(task.board);
  if (!task?.kind || task.kind === "external") return;
  try {
    if (!(await clearChallenge(send))) throw new Error("Verification was not completed in time");
    if (task.kind === "search") {
      // Nothing is searched or applied until the portal shows the candidate as signed in.
      if (!(await ensureLinkedInSignedIn(send))) throw new Error("LinkedIn was not signed in, so the run was stopped");
      // The candidate's city is set in the page and checked; jobs from other places are never used.
      const set = await applyLinkedInSearch(task.search, send, task.candidate).catch(async (err) => {
        await say(send, `LinkedIn: could not set the location (${err instanceof Error ? err.message : "error"})`, true);
        return null;
      });
      let jobs = await readSearchResults(task.search);
      await say(send, `LinkedIn: jobs read: ${lastResultsSource}`, true);
      // When the page really shows the candidate's place (e.g. "Ahmedabad (40 km)"), LinkedIn already chose these jobs by distance and
      // is trusted: the card text is not reliable enough to second-guess it. Only when the place could not be set are the cards
      // filtered by their text.
      if (task.search?.location && !(set?.confirmed ?? false)) {
        const inPlace = keepInPlace(jobs, task.search);
        await say(send, `LinkedIn: ${inPlace.length} of ${jobs.length} jobs are in ${task.search.location.split(",")[0]} (the page shows "${set?.shown || "another place"}")`, true);
        jobs = inPlace;
      } else await say(send, `LinkedIn: ${jobs.length} jobs found`, true);
      await send({ type: "liApplyResult", seq: task.seq, kind: "search", jobs });
    } else if (task.job && task.candidate) {
      // Applications are paced; the box counts down so a wait never looks like a stall.
      await waitHumanPace(send, task.job.title, task.delayMs ?? 0);
      const company = readCompany();
      const r = await applyToJob(task.job, task.candidate, send);
      if (r.outcome !== "EXTERNAL") {
        // Shown in the box (it survives the next page load) so it is clear why the run left this job.
        await say(send, `job result: ${r.outcome}${r.reason ? ` (${r.reason.slice(0, 150)})` : ""}. Moving on`, true);
        await send({ type: "liApplyResult", seq: task.seq, kind: "job", company, ...r });
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not read LinkedIn";
    await say(send, `problem: ${message}`);
    // A problem on one job is that job's failure; the run goes on to the next one. Only a failed search ends the run.
    if (task.kind === "job") await send({ type: "liApplyResult", seq: task.seq, kind: "job", outcome: "FAILED", reason: message });
    else await send({ type: "liApplyResult", seq: task.seq, kind: task.kind, error: message });
  }
}
