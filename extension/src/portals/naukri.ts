import { matchOption, setFieldValue, type AssistCandidate, type FormQuestion } from "../../../lib/automation/formEngine";
import { naukriCity, naukriExperience, naukriTerm } from "./urls";
import { isNaukriHost, MAX_JOBS_PER_SEARCH, type ApplyOutcome, type JobCard } from "../linkedin-shared";
import { emailApplyIfAsked } from "../email-apply";
import { answerBackend, clean, clearChallenge, deepAll, runContext, press, resumeFitSkip, waitHumanPace, signedOutHeader, say, sleep, visible, waitFor, type Send } from "../linkedin-apply";
import { driveTask, signInWithAI, signInWithEmailCode, waitForPerson } from "../external-apply";

/**
 * NAUKRI. Everything here is about Naukri's own pages only (see PLAYBOOKS.md for the steps and what Naukri does and does
 * not have). The run works from the candidate's own signed-in browser:
 *
 *   search page  -> read the job cards
 *   job page     -> "Apply" (Naukri's own: sent from the page, sometimes followed by a short questions panel), or
 *                   "Apply on company site" (the employer's own site, another tab)
 *   company site -> filled and submitted by the shared form driver (external-apply.ts)
 *
 * Signing in and verification stay with the candidate (the run waits).
 */

type Result = { outcome: ApplyOutcome | "EXTERNAL"; reason?: string };
type SearchSpec = { keywords: string; location: string; dateLevel?: number };
type Task = { kind: "search" | "job" | "external"; seq: number; job?: JobCard; candidate?: AssistCandidate; delayMs?: number; own?: boolean; search?: SearchSpec; remoteOnly?: boolean };

/* ── signing in ───────────────────────────────────────────────────────── */

/** Raised when the candidate is not signed in to Naukri: ends the whole run (a failed job would only move on to the next one). */
class NotSignedIn extends Error {
  constructor() {
    super("Naukri is not signed in, so the run was stopped. Sign the candidate in to Naukri in this browser and start again.");
  }
}

/** Naukri's own signed-out markers: the Login / Register buttons in the top bar (any tag), its login link, or the "Continue with Google" card on a job page. */
function naukriSignedOutMarkers(): boolean {
  if (document.querySelector("#login_Layer, .nI-gNb-lg-rg__login, .nI-gNb-lg-rg__register, a[href*='/nlogin/login']")) {
    const m = document.querySelector<HTMLElement>("#login_Layer, .nI-gNb-lg-rg__login, .nI-gNb-lg-rg__register, a[href*='/nlogin/login']");
    if (m && visible(m)) return true;
  }
  const top = (el: HTMLElement) => el.getBoundingClientRect().top + window.scrollY < 220;
  const labelled = deepAll<HTMLElement>("a, button, [role=button], div, span").filter((el) => visible(el) && el.children.length <= 1 && /^(log ?in|login|register|sign ?in)$/i.test(clean(el.textContent)));
  if (labelled.some(top)) return true;
  // A job page that offers "Continue with Google" instead of Apply is a signed-out page.
  return deepAll<HTMLElement>("a, button, [role=button], div").some((el) => visible(el) && el.children.length <= 3 && /^continue with google$/i.test(clean(el.textContent)) && !el.closest("[role=dialog], [aria-modal='true']"));
}

/** Naukri's top bar is on the page. Without it nothing can be said about the sign-in, so it never counts as "signed in". */
const headerPresent = () => deepAll<HTMLElement>("header, nav, [class*='nI-gNb' i]").some((h) => visible(h) && clean(h.textContent).length > 5);

function needsSignIn(): boolean {
  if (!headerPresent() || signedOutHeader() || naukriSignedOutMarkers()) return true;
  if (/\/(nlogin|login|registration)/i.test(location.pathname)) return true;
  return deepAll<HTMLInputElement>('input[type="password"]').some(visible);
}

/** The page's top bar is drawn after the page loads: the sign-in state is only judged once it is there. */
async function settleHeader() {
  await waitFor(() => (document.querySelector("header, nav, [class*='nI-gNb' i]") && visible(document.querySelector<HTMLElement>("header, nav, [class*='nI-gNb' i]")!) ? true : null), 10_000);
  await sleep(1_500);
}

async function ensureSignedIn(send: Send): Promise<boolean> {
  // Verified signed in within the last ten minutes in this tab: one quick look is enough (no waiting, no second check).
  const verifiedAt = Number(sessionStorage.getItem("cusNkSignedIn") ?? 0);
  if (Date.now() - verifiedAt < 10 * 60_000 && headerPresent() && !needsSignIn()) return true;
  if (await confirmSignedIn(send)) {
    sessionStorage.setItem("cusNkSignedIn", String(Date.now()));
    return true;
  }
  sessionStorage.removeItem("cusNkSignedIn");
  return false;
}

async function confirmSignedIn(send: Send): Promise<boolean> {
  await settleHeader();
  // Signed in only when the page says so twice, a moment apart (a page that is still redrawing can look signed in for an instant).
  if (!needsSignIn()) {
    await sleep(2_500);
    if (!needsSignIn()) return true;
  }
  // Google first, then the candidate's email (the site sends a code, read from their Gmail), then the AI (saved login, or register).
  // The page only counts as signed in after it has shown no sign-in marker for four seconds in a row: a header that flickers must not
  // end the sign-in before Google or the code was even tried.
  let lastOut = Date.now();
  const stillNeeded = () => {
    if (needsSignIn()) {
      lastOut = Date.now();
      return true;
    }
    return Date.now() - lastOut < 4_000;
  };
  // Google and the emailed code are tried once per run: every page the AI moves to restarts this script, and trying them again each
  // time would only repeat the same failure for a minute before the AI got another turn.
  const triedAt = Number(sessionStorage.getItem("cusNkAutoLogin") ?? 0);
  if (Date.now() - triedAt > 30 * 60_000) {
    sessionStorage.setItem("cusNkAutoLogin", String(Date.now()));
    await say(send, "Naukri: not signed in, signing in with Google, else the emailed code", true);
    await signInWithEmailCode(send, "Naukri", stillNeeded, false);
    await sleep(4_500);
    if (!needsSignIn()) return true;
    await say(send, "Naukri: Google and the emailed code did not sign in", true);
  }
  lastOut = Date.now();
  await signInWithAI(send, "Naukri", stillNeeded);
  await sleep(4_500);
  if (!needsSignIn()) return true;
  await send({ type: "liApplyProgress", state: "RUNNING", message: "Naukri could not be signed in (Google, the emailed code and the AI were all tried)." });
  return false;
}

/* ── search results ───────────────────────────────────────────────────── */

const CARD = ".srp-jobtuple-wrapper, .cust-job-tuple, [data-job-id], article.jobTuple";
const noResults = () => /no results found|no jobs found|couldn['’]t find any|did not match any jobs/i.test(document.body?.innerText ?? "");

async function readSearchResults(send: Send): Promise<JobCard[]> {
  if (!(await ensureSignedIn(send))) throw new NotSignedIn();
  // Either the cards or Naukri's "no results" page: the latter is answered at once so the run can loosen the search.
  await waitFor(() => (document.querySelector(CARD) ? true : noResults() ? true : null), 20_000);
  if (!document.querySelector(CARD)) {
    if (noResults()) return [];
    throw new Error(`Naukri's job list could not be read ${describePage()}`);
  }
  await sleep(1_000);

  const found = new Map<string, JobCard>();
  for (const card of deepAll<HTMLElement>(CARD)) {
    const link = card.querySelector<HTMLAnchorElement>("a.title, a[class*='title' i][href], h2 a[href]");
    if (!link) continue;
    const id = card.getAttribute("data-job-id") ?? link.href.match(/-(\d{8,})(?:\?|$)/)?.[1] ?? "";
    const title = clean(link.getAttribute("title") ?? link.textContent);
    if (!id || !title || found.has(id)) continue;
    const company = clean(card.querySelector("a.comp-name, [class*='comp-name' i], [class*='companyInfo' i] a")?.textContent) || undefined;
    const place = clean(card.querySelector(".locWdth, .loc-wrap, [class*='location' i], .locWdth")?.textContent) || undefined;
    found.set(id, { id, title, company, location: place, easy: false, url: link.href });
    if (found.size >= MAX_JOBS_PER_SEARCH) break;
  }
  if (found.size === 0) throw new Error(`Naukri's job cards could not be read ${describePage()}`);
  return [...found.values()];
}

/* ── the search: role, city and filters ───────────────────────────────── */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Developer / engineer / programmer are one job to a search; the other words are the ones that matter. */
const stem = (s: string) => norm(s).replace(/\b(developer|engineer|programmer)s?\b/g, "dev").split(" ").filter(Boolean);
const sameRole = (shown: string, wanted: string) => {
  const w = stem(wanted);
  const have = new Set(stem(shown));
  return w.length > 0 && w.filter((x) => have.has(x)).length / w.length >= 0.6;
};

/** What the page says it searched: the page title, the heading, and the summary in the search bar. */
const shownSearch = () => [document.title, document.querySelector("h1")?.textContent, document.querySelector("[class*='nI-gNb-sb__placeholder' i], .nI-gNb-sb__main")?.textContent].map((t) => clean(t)).join(" | ");

/** Naukri's two search boxes (they only exist once the bar has been opened). */
function barBoxes() {
  const hint = (i: HTMLInputElement) => `${i.placeholder} ${i.getAttribute("aria-label") ?? ""} ${i.id} ${i.name} ${i.className}`.toLowerCase();
  const inputs = deepAll<HTMLInputElement>("input").filter((i) => visible(i) && !i.disabled && /^(text|search|)$/.test(i.type));
  const place = inputs.find((i) => /location|city/.test(hint(i)));
  const title = inputs.find((i) => i !== place && /keyword|designation|compan|skill|suggestor|job/.test(hint(i)));
  return { title, place };
}

const pressKey = (el: Element | undefined, k: string) => {
  for (const t of ["keydown", "keypress", "keyup"]) el?.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, keyCode: k === "Enter" ? 13 : 40, bubbles: true }));
};

/** Clicks a filter option on the results page (a checkbox or link in the side panel) by its words. True if one was found. */
async function chooseFilter(words: RegExp): Promise<boolean> {
  const option = deepAll<HTMLElement>("label, a, span, div, li").find((o) => visible(o) && o.children.length <= 2 && clean(o.textContent).length < 40 && words.test(clean(o.textContent)) && !o.closest("header, nav, [class*='nI-gNb' i], [class*='job-tuple' i], [class*='jobTuple' i]"));
  if (!option) return false;
  press(option);
  await sleep(2_500);
  return true;
}

/**
 * The candidate's search, checked on the page: the role and the city must be what the page is showing (Naukri swaps in its own
 * city or a loosened role when the address is not recognised), else they are typed into the search bar like a person would. Then the
 * filters (posted within, remote) are set from the side panel when the address did not carry them. The outcome says whether the city stuck.
 */
async function applySearch(spec: SearchSpec | undefined, send: Send, remoteOnly: boolean, experience?: number): Promise<{ placeConfirmed: boolean; roleConfirmed: boolean; shown: string }> {
  const role = spec ? naukriTerm(spec.keywords) : "";
  const city = spec ? norm(naukriCity(spec.location)) : "";
  const state = () => {
    const shown = norm(shownSearch());
    return { shown: shownSearch(), roleOk: !role || sameRole(shown, role), placeOk: !city || shown.includes(city) };
  };
  if (!spec || !role) return { placeConfirmed: true, roleConfirmed: true, shown: shownSearch() };

  // Typed in up to two times; the count is forgotten after ten minutes so a later run in this tab starts fresh.
  const guard = `cusNkSearch:${norm(role)}|${city}`;
  const [seen, seenAt] = (sessionStorage.getItem(guard) ?? "0|0").split("|").map(Number);
  for (let attempt = Date.now() - seenAt > 10 * 60_000 ? 0 : seen; attempt < 2; attempt++) {
    const s = state();
    if (s.roleOk && s.placeOk) break;
    sessionStorage.setItem(guard, `${attempt + 1}|${Date.now()}`);
    await say(send, `Naukri: the page shows "${s.shown.slice(0, 90)}"; searching "${role}"${city ? ` in ${naukriCity(spec.location)}` : ""} in the search bar`);
    const bar = deepAll<HTMLElement>("[class*='nI-gNb-sb__main' i], [class*='nI-gNb-sb__placeholder' i], [class*='search-bar' i], .nI-gNb-sb").find(visible);
    if (bar && !barBoxes().title) {
      press(bar);
      await sleep(800);
    }
    const boxes = barBoxes();
    if (!boxes.title) break;
    const before = location.href;
    boxes.title.focus();
    boxes.title.select();
    setFieldValue(boxes.title, role);
    if (boxes.place && city) {
      boxes.place.focus();
      boxes.place.select();
      setFieldValue(boxes.place, naukriCity(spec.location));
      // Naukri offers places in a list: the one that names the city is clicked.
      const pick = await waitFor(() => deepAll<HTMLElement>("[class*='suggest' i] li, [class*='suggestor' i] li, [role=option], ul li").find((o) => visible(o) && norm(o.innerText) === city), 2_500);
      if (pick) press(pick);
    }
    const go = deepAll<HTMLElement>("button[type=submit], button[class*='search' i], [class*='nI-gNb-sb__icon-wrapper' i], button").find((b) => visible(b) && (/^search$/i.test(clean(b.textContent)) || /search/i.test(`${b.className} ${b.getAttribute("aria-label") ?? ""}`)));
    if (go) press(go);
    else pressKey(boxes.title, "Enter");
    // A full page load ends this script (the next page carries on); a page that updates in place is waited for here.
    await waitFor(() => location.href !== before, 8_000);
    await sleep(2_500);
  }

  // Experience: the address carries it (experience=N); when the page still shows "Select experience", it is chosen in the search bar's dropdown.
  const years = naukriExperience(experience);
  if (years !== undefined && !new RegExp(`experience=${years}\\b`).test(location.href)) {
    const wanted = years === 0 ? /^fresher/i : new RegExp(`^${years} years?$`, "i");
    const bar = deepAll<HTMLElement>("[class*='nI-gNb-sb__main' i], [class*='nI-gNb-sb__placeholder' i], .nI-gNb-sb").find(visible);
    if (bar && !deepAll<HTMLElement>("div, span, button, input").some((e) => visible(e) && /select experience/i.test(clean(e.textContent || (e as HTMLInputElement).placeholder)))) {
      press(bar);
      await sleep(700);
    }
    const dropdown = deepAll<HTMLElement>("div, span, button, input").find((e) => visible(e) && e.children.length <= 2 && /^select experience$|^\d+ years?$|^fresher/i.test(clean(e.textContent || (e as HTMLInputElement).placeholder)) && !e.closest("li, [role=option]"));
    if (dropdown) {
      press(dropdown);
      const option = await waitFor(() => deepAll<HTMLElement>("li, [role=option], div, span").find((o) => visible(o) && o !== dropdown && wanted.test(clean(o.textContent).replace(/\s*\(.*\)$/, ""))), 3_000);
      if (option) {
        press(option);
        await say(send, `Naukri: experience ${years === 0 ? "Fresher" : `${years} year${years === 1 ? "" : "s"}`}`, true);
        await sleep(600);
        const go = deepAll<HTMLElement>("button, [class*='search' i]").find((b) => visible(b) && /^search$/i.test(clean(b.textContent)));
        if (go) {
          const before = location.href;
          press(go);
          await waitFor(() => (location.href !== before ? true : null), 8_000);
          await sleep(2_000);
        }
      }
    }
  }

  // Filters: only when the address did not already carry them.
  const level = spec.dateLevel ?? 0;
  const days = [7, 15, 30][level];
  if (days && !new RegExp(`jobAge=${days}\\b`).test(location.href)) {
    const label = new RegExp(`(last|past)\\s*${days}\\s*days|${days}\\s*days`, "i");
    if (await chooseFilter(label)) await say(send, `Naukri: posted within ${days} days`, true);
  }
  if (remoteOnly && !/wfhType=/.test(location.href)) {
    if (await chooseFilter(/^(work from home|remote)$/i)) await say(send, "Naukri: remote only", true);
  }

  const end = state();
  return { placeConfirmed: end.placeOk, roleConfirmed: end.roleOk, shown: end.shown };
}

/* ── the job page ─────────────────────────────────────────────────────── */

const labelOf = (b: Element) => clean(b.getAttribute("aria-label") || b.textContent);
const COMPANY_SITE = /^apply on (the )?(company|employer)['’]?s? (site|website)$/i;
const OWN_APPLY = /^(apply|apply now|easy apply)$/i;

/** Naukri's own "Apply" button (sent from the page). */
const findOwnApply = (): HTMLElement | null =>
  deepAll<HTMLElement>("#apply-button, button.apply-button, button[id*='apply-button' i], button, a, [role=button]").find((b) => visible(b) && OWN_APPLY.test(labelOf(b)) && !b.closest("header, nav, footer, [class*='similar' i], [class*='recommend' i]")) ?? null;

/** "Apply on company site": leads to the employer's own site. */
const findCompanySite = (): HTMLElement | null =>
  deepAll<HTMLElement>("#company-site-button, button.company-site-button, button, a, [role=button]").find((b) => visible(b) && (b.id === "company-site-button" || COMPANY_SITE.test(labelOf(b)))) ?? null;

function findApplyButton(): HTMLElement | null {
  // "Apply on company site" is the plain choice when it is the only one; when both exist Naukri's own (quicker, one click) goes first.
  return findOwnApply() ?? findCompanySite();
}

const isCompanySite = (b: HTMLElement) => b.id === "company-site-button" || COMPANY_SITE.test(labelOf(b));
const alreadyApplied = () => !!document.querySelector("#already-applied, .already-applied") || deepAll<HTMLElement>("button, a, span, div").some((el) => el.children.length === 0 && visible(el) && /^(applied|already applied)$/i.test(clean(el.textContent)));
const sentNotice = () => /successfully applied|you have (successfully )?applied|application (has been )?(sent|submitted)|applied to/i.test(clean(document.body?.innerText).slice(0, 6000)) && !needsSignIn();
const jobClosed = () => /no longer (available|accepting)|job (has )?(expired|closed)|this job is closed|expired/i.test(clean(document.body?.innerText).slice(0, 3000));

/* ── the chat panel Naukri opens after Apply ─────────────────────────── */

const PANEL = "[class*='chatbot' i], [class*='chat-' i], [class*='questionnaire' i], [class*='drawer' i], [class*='layer' i], [class*='modal' i], [role=dialog], [aria-modal='true']";
const BUTTON_WORDS = /^(save|send|submit|next|continue|done|skip|close|cancel|load more|view more|back|apply|got it)$/i;
const overlay = (el: HTMLElement) => {
  for (let node: HTMLElement | null = el, i = 0; node && i < 5; node = node.parentElement, i++) if (/fixed|absolute|sticky/.test(getComputedStyle(node).position)) return true;
  return false;
};

/** Naukri's questions panel (a chat that asks one question at a time: location, experience, notice period...), or null. */
function chatPanel(): HTMLElement | null {
  const found = deepAll<HTMLElement>(PANEL).filter((el) => {
    if (!visible(el) || !overlay(el)) return false;
    const text = clean(el.innerText);
    if (text.length < 15 || text.length > 4_000) return false;
    if (el.querySelector("input[type=password]") || /^(login|register)\b/i.test(text)) return false;
    const box = el.getBoundingClientRect();
    if (box.width > innerWidth * 0.75 && box.height > innerHeight * 0.75) return false;
    const hasInput = !!el.querySelector("input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, [contenteditable='true']");
    const hasButtons = !!el.querySelector("button, [role=button]");
    return (hasInput || hasButtons) && /\?|update your profile|suggestions|type here|type your|answer/i.test(text);
  });
  found.sort((a, b) => clean(b.innerText).length - clean(a.innerText).length);
  return found[0] ?? null;
}
const questionsPanel = () => !!chatPanel();

/** The choices (chips / buttons) in the panel, each pressable. */
function chatChoices(panel: HTMLElement): HTMLElement[] {
  const all = deepAll<HTMLElement>("button, [role=button], [role=radio], [role=option], label, li, [class*='chip' i], [class*='option' i], [class*='pill' i]", panel).filter((el) => {
    const text = clean(el.textContent);
    return visible(el) && text.length > 0 && text.length <= 40 && el.children.length <= 2 && !BUTTON_WORDS.test(text) && !el.querySelector("input[type=text], textarea");
  });
  const inner = all.filter((c) => !all.some((o) => o !== c && c.contains(o)));
  return inner.filter((c, i) => inner.findIndex((o) => clean(o.textContent) === clean(c.textContent)) === i);
}

const chatInput = (panel: HTMLElement) => deepAll<HTMLElement>("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable='true']", panel).find(visible);

/** The question the chat is asking now: the last line that asks something, else the last line that is not a choice or a button. */
function chatQuestion(panel: HTMLElement, choices: HTMLElement[]): string {
  const skip = new Set(choices.map((c) => clean(c.textContent)));
  const lines = panel.innerText.split(String.fromCharCode(10)).map(clean).filter((l) => l && !skip.has(l) && !BUTTON_WORDS.test(l));
  return [...lines].reverse().find((l) => l.includes("?")) ?? lines[lines.length - 1] ?? "";
}

function typeInChat(box: HTMLElement, value: string) {
  box.focus();
  if (box.isContentEditable) {
    document.execCommand("selectAll");
    document.execCommand("insertText", false, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    (box as HTMLInputElement).select?.();
    setFieldValue(box as HTMLInputElement, value);
  }
}

/** After a search-style answer (a city) is typed, the suggestion that names it is pressed (else the first one). */
async function pickSuggestion(answer: string, avoid: HTMLElement[]) {
  const want = norm(answer.split(",")[0]);
  const options = await waitFor(() => {
    const list = deepAll<HTMLElement>("[role=option], [class*='suggest' i] li, [class*='suggest' i] a, [class*='autocomplete' i] li, [class*='dropdown' i] li, ul[class*='sugg' i] li").filter((o) => visible(o) && clean(o.textContent) && !avoid.includes(o));
    return list.length ? list : null;
  }, 3_000);
  if (!options) return false;
  press(options.find((o) => norm(o.innerText).includes(want)) ?? options[0]);
  return true;
}

/**
 * Naukri's questions chat, handed to the AI. Each turn: read the question and the choices on screen, ask the AI (the same model that
 * answers application forms, from the candidate's profile and resume), click the matching choice or type the answer (picking the
 * suggestion for a place), press Save / Send, and go on until Naukri says the application was sent. If the chat does not move on
 * after three tries the application is left with the exact question, so the person can answer it once.
 */
async function chatApply(job: JobCard, send: Send): Promise<{ outcome: ApplyOutcome; reason?: string }> {
  const info = { title: job.title, company: job.company ?? "" };
  const backend = answerBackend(send, info);
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;
  const sentOk = () => sentNotice() || alreadyApplied();
  const SENT = "Sent with Naukri's own apply, after answering its questions";
  let lastQuestion = "";
  let same = 0;
  for (let turn = 0; turn < 30; turn++) {
    if (sentOk()) return { outcome: "APPLIED", reason: SENT };
    const panel = chatPanel();
    if (!panel) {
      await sleep(2_500);
      if (sentOk()) return { outcome: "APPLIED", reason: SENT };
      if (!chatPanel()) return { outcome: "FAILED", reason: `Naukri's questions closed without a confirmation that the application was sent ${describePage()}` };
      continue;
    }
    const choices = chatChoices(panel);
    const box = chatInput(panel);
    const question = chatQuestion(panel, choices);
    same = question === lastQuestion ? same + 1 : 0;
    lastQuestion = question;
    if (same >= 3) return { outcome: "NEEDS_HUMAN", reason: `Naukri asked "${question.slice(0, 140)}" and the answer was not accepted after three tries` };

    // A box with suggestions (a city) is a search question; chips alone are a multiple-choice question; anything else is plain text.
    const searchBox = !!box && /suggest|typing|search|type here/i.test(`${(box as HTMLInputElement).placeholder ?? ""} ${panel.innerText}`);
    const texts = choices.map((c) => clean(c.textContent));
    const q: FormQuestion = { id: "q0", kind: searchBox ? "combobox" : !box && texts.length ? "radio" : "text", inputType: "text", label: question, required: true, options: !box && texts.length ? texts : undefined, placeholder: (box as HTMLInputElement | undefined)?.placeholder };
    await say(send, `${label}: Naukri asks "${question.slice(0, 100)}"`, true);
    const reply = await backend.askModel([q], info).catch(() => []);
    const raw = reply[0]?.answer;
    const answer = typeof raw === "boolean" ? (raw ? "Yes" : "No") : Array.isArray(raw) ? String(raw[0] ?? "") : String(raw ?? "");
    if (!answer.trim()) return { outcome: "NEEDS_HUMAN", reason: `Naukri asked "${question.slice(0, 140)}" and the candidate's profile has no answer for it` };

    const at = texts.length ? matchOption(answer, texts) ?? matchOption(answer.split(",")[0], texts) : null;
    if (at !== null) {
      await say(send, `${label}: answering "${texts[at]}"`, true);
      press(choices[at]);
    } else if (box) {
      await say(send, `${label}: answering "${answer.slice(0, 60)}"`, true);
      typeInChat(box, answer);
      await sleep(500);
      if (searchBox) await pickSuggestion(answer, choices);
    } else {
      return { outcome: "NEEDS_HUMAN", reason: `Naukri asked "${question.slice(0, 140)}" with choices (${texts.slice(0, 6).join(" / ")}) and "${answer.slice(0, 40)}" is not one of them` };
    }
    await sleep(700);
    const go = deepAll<HTMLElement>("button, [role=button]", chatPanel() ?? panel).find((b) => visible(b) && /^(save|send|submit|next|continue|done)$/i.test(clean(b.textContent)) && !(b as HTMLButtonElement).disabled && b.getAttribute("aria-disabled") !== "true");
    if (go) press(go);
    const before = clean(panel.innerText);
    await waitFor(() => (sentOk() || !chatPanel() || clean(chatPanel()!.innerText) !== before ? true : null), 7_000);
    await sleep(600);
  }
  return { outcome: "FAILED", reason: "Naukri's questions went on for more than 30 steps" };
}

const describePage = () => {
  const buttons = deepAll<HTMLElement>("button, a[role=button]").filter(visible).map((b) => `${labelOf(b).slice(0, 28)}${b.id ? `#${b.id}` : ""}`).filter(Boolean);
  return `[${location.pathname.slice(0, 50)} | buttons: ${[...new Set(buttons)].slice(0, 8).join(" / ") || "none"}]`;
};

function linkBehind(button: HTMLElement): string | undefined {
  const a = button.closest<HTMLAnchorElement>("a[href]") ?? button.querySelector<HTMLAnchorElement>("a[href]");
  const href = a?.href ?? button.getAttribute("data-href") ?? undefined;
  return href && /^https?:/i.test(href) ? href : undefined;
}

/** Runs `act`, and returns the address the page tried to open in a new window while it ran (see main-world.ts). */
async function captureOpen(act: () => void, ms: number): Promise<string | null> {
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
    setTimeout(act, 200);
  });
}

/** Presses Apply. Naukri's own is finished on this page; "Apply on company site" opens the employer's site, which the run follows. */
async function handOver(job: JobCard, candidate: AssistCandidate | undefined, button: HTMLElement, send: Send): Promise<Result> {
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;
  const toCompany = isCompanySite(button);
  await say(send, `${label}: clicking "${labelOf(button).slice(0, 30)}"`);
  const fromLink = toCompany ? linkBehind(button) : undefined;
  const announced = await send<{ ok: boolean; seq: number }>({ type: "liApplyExternal", url: fromLink, company: job.company });
  if (fromLink) return { outcome: "EXTERNAL" };

  const before = location.href;
  const opened = await captureOpen(() => press(button), 5_000);
  if (opened && toCompany) {
    await send({ type: "liApplyOpen", url: opened });
    return { outcome: "EXTERNAL" };
  }
  if (toCompany) {
    if (location.href !== before && !isNaukriHost(location.hostname)) return { outcome: "EXTERNAL" };
    if (((await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0) > 0) return { outcome: "EXTERNAL" };
  }

  // Naukri's own apply, finished on this page: sent by the click, or a questions panel came up.
  const seq = announced?.seq;
  const done = await waitFor(() => (sentNotice() || alreadyApplied() ? "sent" : questionsPanel() ? "form" : null), 15_000);
  if (done === "sent") {
    await send({ type: "liApplyResult", seq, kind: "job", outcome: "APPLIED", reason: "Sent with Naukri's own apply", pageUrl: location.href });
    return { outcome: "EXTERNAL" };
  }
  if (done === "form" && seq !== undefined) {
    const r = await chatApply(job, send);
    await send({ type: "liApplyResult", seq, kind: "job", ...r, pageUrl: location.href });
    return { outcome: "EXTERNAL" };
  }
  await send({ type: "liApplyResult", seq, kind: "job", outcome: "FAILED", reason: `The Apply button did not lead anywhere ${describePage()}` });
  return { outcome: "EXTERNAL" };
}

async function applyOnNaukri(job: JobCard, candidate: AssistCandidate | undefined, send: Send): Promise<Result> {
  const fail = (reason: string) => ({ outcome: "FAILED" as const, reason });
  await say(send, `opening ${job.title}${job.company ? ` at ${job.company}` : ""}`);
  if (!(await clearChallenge(send))) return fail("Verification was not completed in time");
  if (!(await ensureSignedIn(send))) throw new NotSignedIn();
  await sleep(600);

  const button = await waitFor(findApplyButton, 15_000);
  if (!button) {
    // No Apply button: only a reason that is certain ends the job. A signed-out page never counts as one.
    if (needsSignIn() && !(await ensureSignedIn(send))) throw new NotSignedIn();
    if (alreadyApplied()) return { outcome: "SKIPPED", reason: "Already applied" };
    if (jobClosed()) return { outcome: "SKIPPED", reason: "The job is closed" };
    const mailed = await emailApplyIfAsked(send, job);
    if (mailed) return mailed;
    return { outcome: "SKIPPED", reason: `No Apply button on this job ${describePage()}` };
  }
  return handOver(job, candidate, button, send);
}

/** A Naukri tab that is not the run's own job page (a redirect page): carry on to the employer's site. */
async function leaveNaukri(task: { seq: number }, send: Send) {
  await say(send, "Naukri: heading to the company's site", true);
  const here = location.href;
  await sleep(4_000);
  if (!isNaukriHost(location.hostname) || location.href !== here) return;

  const outward = deepAll<HTMLAnchorElement>("a[href]").filter((a) => /^https?:/i.test(a.href) && !isNaukriHost(new URL(a.href).hostname) && visible(a));
  const preferred = outward.find((a) => /apply|continue|company|employer|go to|visit/i.test(clean(a.textContent))) ?? outward[0];
  if (preferred) {
    location.assign(preferred.href);
    return;
  }
  const site = findCompanySite();
  if (site) {
    const target = linkBehind(site) ?? (await captureOpen(() => press(site), 5_000));
    if (target) {
      location.assign(target);
      return;
    }
    await sleep(3_000);
    if (!isNaukriHost(location.hostname) || location.href !== here) return;
  }
  await send({ type: "liApplyResult", seq: task.seq, kind: "job", outcome: "FAILED", reason: `Naukri's page did not lead to the company's site. It said: "${clean(document.body?.innerText).slice(0, 120)}" ${describePage()}` });
}

/** Content-script entry: if this tab is a Naukri run's tab, do the task for this page and report back. */
export async function runNaukriApplyIfAsked(send: Send) {
  if (window !== window.top || !isNaukriHost(location.hostname)) return;
  const task = await send<Task | null>({ type: "liApplyTask" });
  if (!task?.kind) return;
  if (task.candidate) runContext.candidate = task.candidate;

  if (task.kind === "external") {
    if (!task.own) return void (await leaveNaukri(task, send));
    // The run's own job page after the Apply click: a questions panel is filled; if the page was reloaded before the click went
    // through, Apply is clicked again.
    const tabs = async () => (await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0;
    await say(send, "waiting for the application", true);
    for (let attempt = 0; attempt < 3 && task.job; attempt++) {
      await sleep(4_000);
      if ((await tabs()) > 0) return;
      if (sentNotice() || alreadyApplied()) return void (await send({ type: "liApplyResult", seq: task.seq, kind: "job", outcome: "APPLIED", reason: "Sent with Naukri's own apply", pageUrl: location.href }));
      if (questionsPanel()) return void (await send({ type: "liApplyResult", seq: task.seq, kind: "job", ...(await chatApply(task.job, send)), pageUrl: location.href }));
      if (!(await ensureSignedIn(send))) return void (await send({ type: "liApplyResult", seq: task.seq, error: new NotSignedIn().message }));
      const button = findApplyButton();
      if (!button) continue;
      const r = await handOver(task.job, task.candidate, button, send);
      if (r.outcome !== "EXTERNAL") return void (await send({ type: "liApplyResult", seq: task.seq, kind: "job", ...r }));
      return;
    }
    return;
  }

  await say(send, task.kind === "search" ? "reading Naukri's search results" : `Naukri: ${task.job?.title ?? "job"}`, true);
  try {
    if (!(await clearChallenge(send))) throw new Error("Verification was not completed in time");
    if (task.kind === "search") {
      // Nothing is searched or applied until Naukri shows the candidate as signed in.
      if (!(await ensureSignedIn(send))) throw new NotSignedIn();
      // The role, city and filters are set first. A failure there does not stop the run, but jobs that are not the candidate's role
      // or city are never used (they are filtered out below, so the run loosens the search instead).
      const done = await applySearch(task.search, send, !!task.remoteOnly, task.candidate?.yearsOfExperience).catch(async (err) => {
        await say(send, `Naukri: could not use the search bar (${err instanceof Error ? err.message : "error"})`, true);
        return null;
      });
      let jobs = await readSearchResults(send);
      const role = task.search ? naukriTerm(task.search.keywords) : "";
      const city = task.search ? norm(naukriCity(task.search.location)) : "";
      if (role) {
        const inRole = jobs.filter((j) => sameRole(j.title, role) || stem(role).some((w) => w.length > 3 && w !== "dev" && stem(j.title).includes(w)) && stem(j.title).includes("dev"));
        if (inRole.length < jobs.length) await say(send, `Naukri: keeping the ${inRole.length} of ${jobs.length} jobs that are "${role}" roles`);
        jobs = inRole;
      }
      if (city && !(done?.placeConfirmed ?? false)) {
        const inCity = jobs.filter((j) => !j.location || norm(j.location).includes(city) || /remote|work from home|pan india/i.test(j.location));
        await say(send, `Naukri kept showing "${(done?.shown ?? "another search").slice(0, 80)}" instead of ${naukriCity(task.search!.location)}; keeping only ${city} jobs (${inCity.length} of ${jobs.length})`);
        jobs = inCity;
      }
      await send({ type: "liApplyResult", seq: task.seq, kind: "search", jobs });
    } else if (task.job) {
      // Signed in or nothing: checked first, so a signed-out page can never be "skipped" past.
      if (!(await ensureSignedIn(send))) throw new NotSignedIn();
      // The resume is compared first: a job that is skipped does not wait out the pause between applications.
      const mismatch = await resumeFitSkip(task.job, send, { readMs: [500, 1_200] });
      if (!mismatch) await waitHumanPace(send, task.job.title, task.delayMs ?? 0);
      const r = mismatch ? { outcome: "SKIPPED" as const, reason: mismatch } : await applyOnNaukri(task.job, task.candidate, send);
      if (r.outcome !== "EXTERNAL") await send({ type: "liApplyResult", seq: task.seq, kind: "job", ...r });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not read Naukri";
    await say(send, `problem: ${message}`);
    if (err instanceof NotSignedIn) await send({ type: "liApplyResult", seq: task.seq, error: message });
    else if (task.kind === "job") await send({ type: "liApplyResult", seq: task.seq, kind: "job", outcome: "FAILED", reason: message });
    else await send({ type: "liApplyResult", seq: task.seq, kind: task.kind, error: message });
  }
}
