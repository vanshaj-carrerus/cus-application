import { setFieldValue, type AssistCandidate } from "../../../lib/automation/formEngine";
import { isGlassdoorHost, MAX_JOBS_PER_SEARCH, type ApplyOutcome, type JobCard } from "../linkedin-shared";
import { emailApplyIfAsked } from "../email-apply";
import { clean, clearChallenge, deepAll, runContext, press, resumeFitSkip, waitHumanPace, signedOutHeader, say, sleep, visible, waitFor, type Send } from "../linkedin-apply";
import { signInWithAI, signInWithEmailCode, waitForPerson } from "../external-apply";
import { findGoogleButton } from "../auto-login";

/**
 * GLASSDOOR. Everything here is about Glassdoor's own pages only (see PLAYBOOKS.md for the steps and what Glassdoor does
 * and does not have). The run works from the candidate's own signed-in browser:
 *
 *   search page  -> read the job cards
 *   job page     -> click "Apply on employer site" (or "Easy Apply")
 *   next page    -> Glassdoor sends the browser on to the employer's site, or to Indeed's application form
 *   that site    -> filled and submitted by the company-site driver (external-apply.ts)
 *
 * The step that tends to stick is the hand-over from Glassdoor to the employer. It is tried three ways, in this order:
 * the link behind the button; the address the button's script opens (caught, then opened by the extension, because a
 * pop-up from a script-made click is blocked); the address in the page's own data. If none works the failure says what
 * the page showed. Signing in stays with the candidate.
 */

/* ── signing in ───────────────────────────────────────────────────────── */

function needsSignIn(): boolean {
  if (signedOutHeader()) return true;
  if (/\/(profile\/login|member\/auth|login|signin)/i.test(location.pathname)) return true;
  if (deepAll<HTMLInputElement>('input[type="password"]').some(visible)) return true;
  // The sign-in pop-up Glassdoor puts over a job: a dialog that asks for an email address.
  return deepAll<HTMLElement>('[role="dialog"], [data-test*="modal" i]').some(
    (d) => visible(d) && /sign in|log in|welcome back|join glassdoor|create (an )?account/i.test(d.innerText) && deepAll<HTMLInputElement>("input", d).some((i) => visible(i) && /email|text/.test(i.type))
  );
}

/**
 * "Continue with Google", the quick way in: Glassdoor's own Google button (its sign-in dialog is opened first when only a "Sign in"
 * button shows). The Google window it opens is taken to the extension's tab handling, where the candidate's account is picked on
 * Google's chooser (see google-chooser.ts); no password is ever typed. False when there is no such button or it did not work.
 */
async function signInWithGoogle(send: Send): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let google = findGoogleButton();
    if (!google) {
      const opener = deepAll<HTMLElement>("a, button").find((b) => visible(b) && /^(sign in|log in)$/i.test(clean(b.textContent)));
      if (!opener) return false;
      press(opener);
      await sleep(1_800);
      google = findGoogleButton();
    }
    if (!google) return false;
    await say(send, 'Glassdoor: signing in with "Continue with Google"');
    const target = google;
    const opened = await captureOpen(() => press(target), 4_000);
    if (opened) await send({ type: "liApplyOpen", url: opened });
    if (await waitFor(() => !needsSignIn() && !findGoogleButton(), 30_000)) {
      await sleep(1_500);
      return true;
    }
  }
  return false;
}

/** False if the candidate never signed in. */
async function ensureSignedIn(send: Send): Promise<boolean> {
  if (!needsSignIn()) return true;
  if (await signInWithGoogle(send)) return true;
  // Google first, then the candidate's email: the site sends a code, it is read from the candidate's Gmail and entered. No waiting for a person.
  if (await signInWithEmailCode(send, "Glassdoor", () => !needsSignIn(), true)) return true;
  if (await signInWithAI(send, "Glassdoor", () => !needsSignIn())) return true;
  await send({ type: "liApplyProgress", state: "RUNNING", message: "Glassdoor could not be signed in automatically (Google and the emailed code were both tried)." });
  return false;
}

/* ── the search bar and the filters ───────────────────────────────────── */

interface SearchSpec {
  keywords: string;
  location: string;
  dateLevel?: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const hintOf = (i: HTMLInputElement) => `${i.placeholder} ${i.getAttribute("aria-label") ?? ""} ${i.id} ${i.name} ${i.getAttribute("data-test") ?? ""}`.toLowerCase();

/** Glassdoor's two search boxes: the job title / keyword one and the location one. */
function searchBoxes() {
  const inputs = deepAll<HTMLInputElement>("input").filter((i) => visible(i) && !i.disabled && /^(text|search|)$/.test(i.type));
  const place = inputs.find((i) => /city|location|region|remote|locationbar|search-bar-location/.test(hintOf(i)));
  const title = inputs.find((i) => i !== place && /job|title|keyword|perfect|jobtitle|search-bar-keyword|company/.test(hintOf(i)));
  return { title, place };
}

function typeInto(box: HTMLInputElement, value: string) {
  box.focus();
  box.select();
  setFieldValue(box, value);
}

const pressKey = (el: Element | undefined, k: string) => {
  for (const t of ["keydown", "keypress", "keyup"]) el?.dispatchEvent(new KeyboardEvent(t, { key: k, code: k, keyCode: k === "Enter" ? 13 : 40, bubbles: true }));
};

/** Developer and engineer are the same job to a search; the other words are the ones that matter. */
const stem = (s: string) => norm(s).replace(/\b(developer|engineer|programmer)s?\b/g, "dev").split(" ").filter(Boolean);
/** The box shows (about) the wanted title: Glassdoor rewrites titles ("full stack web developer" becomes "full stack engineer"), so most of the words matching is enough. */
const sameTitle = (shown: string, wanted: string) => {
  const w = stem(wanted);
  const s = new Set(stem(shown));
  return w.length > 0 && w.filter((x) => s.has(x)).length / w.length >= 0.6;
};

/** Posted-within wording per date level, in Glassdoor's own filter. */
const POSTED = [/(last|past)?\s*(week|7 days)/i, /(2 weeks|14 days)/i, /(month|30 days)/i];

export interface SearchOutcome {
  /** The page is showing the candidate's city (or the candidate gave none). Results from any other city are not the candidate's. */
  placeConfirmed: boolean;
  place: string;
  shownPlace: string;
}

/**
 * The candidate's search, entered the way a person would: the job title and the location go in the search bar, Search is
 * pressed, then the filters (Date posted, Remote only) are set. Done only when the page is not already showing that search,
 * because the address alone does not carry it: Glassdoor swaps in its own city (often the one on the account) and its own title.
 * The values come from the candidate's profile through the run's plan. The outcome says whether the city really stuck.
 */
async function applySearch(spec: SearchSpec | undefined, send: Send, remoteOnly = false): Promise<SearchOutcome> {
  const wantPlace = norm(spec?.location.split(",")[0] ?? "");
  const outcome = (): SearchOutcome => {
    const shown = searchBoxes().place?.value ?? "";
    return { placeConfirmed: !wantPlace || norm(shown).includes(wantPlace), place: spec?.location ?? "", shownPlace: shown };
  };
  if (!spec?.keywords) return outcome();

  const state = () => {
    const { title, place } = searchBoxes();
    return { title, place, titleOk: !title || sameTitle(title.value, spec.keywords), placeOk: !wantPlace || !place || norm(place.value).includes(wantPlace) };
  };

  // A search that does not stick is entered up to three times (the box shows other text after the page reloads), not forever.
  const guard = `cusGdSearch:${norm(spec.keywords)}|${wantPlace}`;
  // The count is forgotten after ten minutes, so a later run in this tab starts fresh.
  const [seen, seenAt] = (sessionStorage.getItem(guard) ?? "0|0").split("|").map(Number);
  for (let attempt = Date.now() - seenAt > 10 * 60_000 ? 0 : seen; attempt < 3; attempt++) {
    const s = state();
    if (s.titleOk && s.placeOk) break;
    sessionStorage.setItem(guard, `${attempt + 1}|${Date.now()}`);
    await say(send, `Glassdoor: searching "${spec.keywords}"${spec.location ? ` in ${spec.location}` : ""}${attempt ? ` (try ${attempt + 1})` : ""}`);
    const before = document.location.href;
    if (s.title && !s.titleOk) typeInto(s.title, spec.keywords);
    if (s.place && wantPlace && !s.placeOk) {
      typeInto(s.place, spec.location.split(",")[0]);
      // Glassdoor wants a place chosen from its suggestions: the first one that names the place is clicked, else the first one by keyboard.
      const pick = await waitFor(() => deepAll<HTMLElement>('[role="option"], [role="listbox"] li, li[data-test*="suggest" i], [class*="suggestion" i] li').find((o) => visible(o) && norm(o.innerText).includes(wantPlace)), 4_000);
      if (pick) press(pick);
      else {
        pressKey(s.place, "ArrowDown");
        await sleep(300);
        pressKey(s.place, "Enter");
      }
      await sleep(600);
    }
    const form = (s.title ?? s.place)?.closest("form");
    const go = deepAll<HTMLElement>('button[type="submit"], button[aria-label*="search" i], [data-test*="search-button" i], button[class*="search" i]', form ?? document).find(visible);
    if (go) press(go);
    else pressKey(s.title ?? s.place, "Enter");
    // A full page load ends this script (the next one carries on); a page that updates in place is waited for here.
    await waitFor(() => document.location.href !== before, 8_000);
    await sleep(2_500);
  }

  if (remoteOnly) {
    const chip = deepAll<HTMLElement>("button, [role=button]").find((b) => visible(b) && /^remote only$/i.test(clean(b.textContent)));
    if (chip && chip.getAttribute("aria-pressed") !== "true" && !/selected|active/i.test(String(chip.className))) {
      await say(send, "Glassdoor: Remote only", true);
      press(chip);
      await sleep(2_500);
    }
  }

  const level = spec.dateLevel ?? 0;
  if (level < POSTED.length && !new RegExp(`fromAge=(${[7, 14, 30][level]})`).test(document.location.href)) {
    const filter = deepAll<HTMLElement>('[data-test="fromAge"], button').find((b) => visible(b) && /^(date posted|posted|any time|last (day|\d+ days?|week|2 weeks|month))/i.test(clean(b.textContent)));
    if (filter) {
      press(filter);
      const option = await waitFor(() => deepAll<HTMLElement>('[role="option"], [role="menuitem"], [role="radio"], li, label, button').find((o) => visible(o) && o !== filter && POSTED[level].test(clean(o.textContent)) && clean(o.textContent).length < 30), 3_000);
      if (option) {
        await say(send, "Glassdoor: setting Date posted", true);
        press(option);
        await sleep(2_500);
      }
    }
  }
  return outcome();
}

/* ── search results ───────────────────────────────────────────────────── */

const idOf = (a: HTMLAnchorElement, card: Element | null) =>
  a.href.match(/[?&]jl=(\d+)/)?.[1] ?? card?.getAttribute("data-jobid") ?? card?.getAttribute("data-id") ?? a.href.match(/_JV_[^?]*?(\d{6,})/)?.[1] ?? "";

async function readSearchResults(send: Send): Promise<JobCard[]> {
  if (!(await ensureSignedIn(send))) throw new Error("Glassdoor was not signed in");
  await waitFor(() => document.querySelector('li[data-test="jobListing"], a[data-test="job-link"], a[href*="jl="]'), 20_000);

  const found = new Map<string, JobCard>();
  for (let pass = 0; pass < 4 && found.size < MAX_JOBS_PER_SEARCH; pass++) {
    for (const a of deepAll<HTMLAnchorElement>('a[data-test="job-link"], a[href*="/job-listing/"], a[href*="jl="]')) {
      const card = (a.closest('li[data-test="jobListing"], li') ?? a.parentElement) as HTMLElement | null;
      const id = idOf(a, card);
      if (!id || found.has(id)) continue;
      const text = card?.innerText ?? "";
      const lines = text.split("\n").map(clean).filter(Boolean);
      const title = clean(a.textContent) || lines[0];
      if (!title) continue;
      // A card reads: rating, company, title, location, salary, "Easy Apply"... in an order that changes, so the labelled parts come first.
      const at = lines.findIndex((l) => l === title || l.startsWith(title));
      const before = lines.slice(0, Math.max(at, 0)).filter((l) => !/^[\d.]+\s*★?$/.test(l) && !/★/.test(l));
      const company = clean(card?.querySelector('[data-test="employer-short-name"], [class*="EmployerProfile_compactEmployerName"], [class*="employerName"]')?.textContent) || before.at(-1);
      const place = clean(card?.querySelector('[data-test="emp-location"], [class*="location"]')?.textContent) || (at >= 0 ? lines[at + 1] : undefined);
      found.set(id, { id, title, company, location: place, easy: /easy apply/i.test(text), url: a.href });
    }
    // More results load behind a button or as the list is scrolled.
    deepAll<HTMLElement>("button").find((b) => visible(b) && /show more jobs|load more/i.test(clean(b.textContent)))?.click();
    window.scrollBy(0, 1500);
    await sleep(1_200);
  }
  return [...found.values()].slice(0, MAX_JOBS_PER_SEARCH);
}

/* ── the job page and the hand-over to the employer ───────────────────── */

/** Any button or link whose words start with "Apply" or "Easy Apply" ("Apply on employer site", "Apply now", "Apply"...). */
const APPLY_STARTS = /^(easy\s+)?apply\b/i;
const NOT_AN_APPLY_BUTTON = /applied|filter|applicant|application|alert|saved/i;

function findApplyButton(): HTMLElement | null {
  const labelled = deepAll<HTMLElement>('[data-test="applyButton"], [data-test="easyApply"], [data-test="apply-button"]').find(visible);
  if (labelled) return labelled;
  const candidates = deepAll<HTMLElement>("button, a, [role=button]").filter((b) => {
    const text = clean(b.textContent);
    return visible(b) && text.length > 0 && text.length < 40 && APPLY_STARTS.test(text) && !NOT_AN_APPLY_BUTTON.test(text) && !b.closest("header, nav, footer");
  });
  // The one that says where it goes ("on employer site") or "Easy Apply" is the real one; otherwise the first.
  return candidates.find((b) => /employer|company|easy apply/i.test(clean(b.textContent))) ?? candidates[0] ?? null;
}

const alreadyApplied = () => deepAll<HTMLElement>("button, a, span, div").some((el) => el.children.length === 0 && visible(el) && /^applied$/i.test(clean(el.textContent)));

/** What the page shows, for a failure message that says something. */
const describePage = () => {
  const buttons = deepAll<HTMLElement>("button, a[role=button]").filter(visible).map((b) => clean(b.textContent).slice(0, 28)).filter(Boolean);
  return `[${location.pathname.slice(0, 50)} | buttons: ${[...new Set(buttons)].slice(0, 8).join(" / ") || "none"}]`;
};

/** The address behind the Apply button, if it is a link (or sits inside one). */
function linkBehind(button: HTMLElement): string | undefined {
  const a = button.closest<HTMLAnchorElement>("a[href]") ?? button.querySelector<HTMLAnchorElement>("a[href]");
  const href = a?.href ?? button.getAttribute("data-href") ?? button.getAttribute("data-url") ?? undefined;
  return href && /^https?:/i.test(href) && !/^javascript:/i.test(href) ? href : undefined;
}

/** The apply address in the data Glassdoor puts in the page, if there is one. */
function applyUrlFromPageData(): string | undefined {
  const raw = document.getElementById("__NEXT_DATA__")?.textContent;
  if (!raw) return undefined;
  try {
    let found: string | undefined;
    const walk = (value: unknown, depth: number) => {
      if (found || depth > 12 || !value || typeof value !== "object") return;
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        if (typeof v === "string" && /apply.*url|applyurl/i.test(key) && /^(https?:|\/partner\/)/.test(v)) {
          found = v;
          return;
        }
        walk(v, depth + 1);
      }
    };
    walk(JSON.parse(raw), 0);
    return found ? new URL(found, location.origin).href : undefined;
  } catch {
    return undefined;
  }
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
    // The switch is delivered as a message, so give it a moment before the click.
    setTimeout(act, 200);
  });
}

export async function applyOnGlassdoor(job: JobCard, send: Send, desiredTitle = job.title): Promise<{ outcome: ApplyOutcome | "EXTERNAL"; reason?: string }> {
  const fail = (reason: string) => ({ outcome: "FAILED" as const, reason });
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;

  await say(send, `opening ${label}`);
  if (!(await clearChallenge(send))) return fail("Verification was not completed in time");
  if (!(await ensureSignedIn(send))) return fail("Glassdoor was not signed in");

  const button = await waitFor(findApplyButton, 15_000);
  if (!button) {
    if (needsSignIn() && !(await ensureSignedIn(send))) return fail("Glassdoor was not signed in");
    if (alreadyApplied()) return { outcome: "SKIPPED", reason: "Already applied" };
    const mailed = await emailApplyIfAsked(send, job);
    if (mailed) return mailed;
    return { outcome: "SKIPPED", reason: `No Apply button on this job (it may be closed) ${describePage()}` };
  }
  if (alreadyApplied()) return { outcome: "SKIPPED", reason: "Already applied" };

  await answerPreferencesPrompt(desiredTitle); // it may already be covering the page
  return handOver(job, findApplyButton() ?? button, send, desiredTitle);
}

/**
 * Glassdoor's "You're all set to apply" pop-up ("take a moment to set yourself up for an easier search", sometimes with a desired
 * job title field and a "Notify me" box). It is always answered with Update, never "Skip for now": a skipped pop-up comes back
 * and holds the application up. A desired job title field is filled with the candidate's title first.
 * Returns true if the pop-up was there and was answered.
 */
async function answerPreferencesPrompt(title: string): Promise<boolean> {
  const dialog = deepAll<HTMLElement>('[role="dialog"], [data-test*="modal" i], [class*="modal" i]').find((d) => visible(d) && /desired job title|all set to apply|set yourself up|update your preferences/i.test(d.innerText));
  if (!dialog) return false;
  const field = deepAll<HTMLInputElement>("input", dialog).find((i) => visible(i) && /^(text|search|)$/.test(i.type));
  if (field && title && clean(field.value) !== title) {
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, title);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(400);
  }
  const update = deepAll<HTMLElement>("button", dialog).find((b) => visible(b) && /^update$/i.test(clean(b.textContent)));
  if (!update) return false;
  press(update);
  await sleep(1_500);
  return true;
}

/** Clicks Apply and gets the employer's site opened in its own tab. Safe to run again: it reports EXTERNAL once a tab exists. */
async function handOver(job: JobCard, button: HTMLElement, send: Send, desiredTitle: string): Promise<{ outcome: ApplyOutcome | "EXTERNAL"; reason?: string }> {
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;
  await say(send, `${label}: going to the employer's application`);
  const fromLink = linkBehind(button);
  // Announced before the click, so the tab that opens is recognised as part of this application.
  const announced = await send<{ ok: boolean; seq: number }>({ type: "liApplyExternal", url: fromLink, company: job.company });
  if (fromLink) return { outcome: "EXTERNAL" };

  const before = location.href;
  let opened = await captureOpen(() => press(button), 6_000);
  // The "desired job title" pop-up can come up after the click: answer it, then see if the application went on by itself, else click Apply again.
  if (!opened && (await answerPreferencesPrompt(desiredTitle))) {
    await say(send, "Glassdoor asked for a desired job title: answered, continuing", true);
    if (((await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0) > 0) return { outcome: "EXTERNAL" };
    const again = findApplyButton() ?? button;
    opened = await captureOpen(() => press(again), 6_000);
  }
  if (opened) {
    await send({ type: "liApplyOpen", url: opened });
    return { outcome: "EXTERNAL" };
  }
  if (location.href !== before) return { outcome: "EXTERNAL" }; // the button took this tab to the next page itself
  if (((await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0) > 0) return { outcome: "EXTERNAL" };

  // Glassdoor may be waiting for a sign-in before it lets the application through: sign in with Google, then press Apply again.
  if ((needsSignIn() || findGoogleButton()) && (await signInWithGoogle(send))) {
    const again = findApplyButton() ?? button;
    const reopened = await captureOpen(() => press(again), 6_000);
    if (reopened) {
      await send({ type: "liApplyOpen", url: reopened });
      return { outcome: "EXTERNAL" };
    }
    if (location.href !== before || ((await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0) > 0) return { outcome: "EXTERNAL" };
  }

  const fromData = applyUrlFromPageData();
  if (fromData) {
    await send({ type: "liApplyOpen", url: fromData });
    return { outcome: "EXTERNAL" };
  }
  // Nothing worked: say so now (with what the page showed), not after minutes of waiting.
  await send({ type: "liApplyResult", seq: announced?.seq, kind: "job", outcome: "FAILED", reason: `The Apply button did not lead anywhere ${describePage()}` });
  return { outcome: "EXTERNAL" };
}

/**
 * The page Glassdoor shows between its job page and the employer ("Apply on the company's website", a redirect notice).
 * It normally forwards the browser by itself; if it waits for a click, the click is made here.
 */
async function leaveGlassdoor(task: { seq: number }, send: Send) {
  await say(send, "Glassdoor: heading to the employer's site", true);
  const here = location.href;
  await sleep(4_000);
  if (!isGlassdoorHost(location.hostname) || location.href !== here) return;

  const outward = deepAll<HTMLAnchorElement>("a[href]").filter((a) => /^https?:/i.test(a.href) && !isGlassdoorHost(new URL(a.href).hostname) && visible(a));
  const preferred = outward.find((a) => /apply|continue|company|employer|go to|visit/i.test(clean(a.textContent))) ?? outward[0];
  if (preferred) {
    location.assign(preferred.href);
    return;
  }
  const proceed = deepAll<HTMLElement>("button, a").find((b) => visible(b) && /^(continue|proceed|apply on (the )?(company|employer).*|go to .*|continue to .*)$/i.test(clean(b.textContent)));
  if (proceed) {
    press(proceed);
    await sleep(5_000);
    if (!isGlassdoorHost(location.hostname) || location.href !== here) return;
  }
  // The tab may be the job page again, with its own "Apply on employer site" button: use it, the same way the first tab does.
  const apply = findApplyButton();
  if (apply) {
    const direct = linkBehind(apply);
    const target = direct ?? (await captureOpen(() => press(apply), 6_000)) ?? applyUrlFromPageData();
    if (target) {
      location.assign(target);
      return;
    }
    await sleep(3_000);
    if (!isGlassdoorHost(location.hostname) || location.href !== here) return;
  }
  const said = clean(document.body?.innerText).slice(0, 120);
  await send({ type: "liApplyResult", seq: task.seq, kind: "job", outcome: "FAILED", reason: `Glassdoor's page did not lead to the employer's site. It said: "${said}" ${describePage()}` });
}

/** Content-script entry: if this tab is a Glassdoor run's tab, do the task for this page and report back. */
export async function runGlassdoorApplyIfAsked(send: Send) {
  if (window !== window.top || !isGlassdoorHost(location.hostname)) return;
  const task = await send<{ kind: "search" | "job" | "external"; seq: number; search?: SearchSpec; remoteOnly?: boolean; job?: JobCard; candidate?: AssistCandidate; delayMs?: number; own?: boolean; desiredTitle?: string } | null>({ type: "liApplyTask" });
  if (!task?.kind) return;
  if (task.candidate) runContext.candidate = task.candidate;

  if (task.kind === "external") {
    // The run's own job tab just waits (the employer's site opens in another tab). Any other Glassdoor tab was opened by the
    // Apply button (a redirect page, or the job page again) and has to carry on to the employer itself.
    if (!task.own) {
      await leaveGlassdoor(task, send);
      return;
    }
    await say(send, "waiting for the employer's site (it opens in its own tab)", true);
    // Glassdoor often reloads the job page (into the search page) right after the hand-over was announced, which cuts the first
    // attempt off before its click. If no employer tab exists a few seconds later, click Apply again from this page.
    const title = task.desiredTitle ?? task.job?.title ?? "";
    const tabs = async () => (await send<{ count: number }>({ type: "liApplyExtCount" }))?.count ?? 0;
    for (let attempt = 0; attempt < 3 && task.job; attempt++) {
      await sleep(5_000);
      if ((await tabs()) > 0) return;
      if (!(await ensureSignedIn(send))) return;
      if (await answerPreferencesPrompt(title)) continue;
      const button = findApplyButton();
      if (!button) continue;
      await say(send, "clicking Apply on employer site", true);
      const r = await handOver(task.job, button, send, title);
      if (r.outcome !== "EXTERNAL") return void (await send({ type: "liApplyResult", seq: task.seq, kind: "job", ...r }));
      await sleep(4_000);
      if ((await tabs()) > 0) return;
    }
    return;
  }
  await say(send, task.kind === "search" ? "reading Glassdoor's search results" : `Glassdoor: ${task.job?.title ?? "job"}`, true);
  try {
    if (!(await clearChallenge(send))) throw new Error("Verification was not completed in time");
    if (task.kind === "search") {
      // Nothing is searched or applied until Glassdoor shows the candidate as signed in.
      if (!(await ensureSignedIn(send))) throw new Error("Glassdoor was not signed in, so the run was stopped");
      // The search bar and filters are set first. A failure there never stops the run by itself, but results from a city that is
      // not the candidate's are never used: they are filtered to the candidate's city.
      const done = await applySearch(task.search, send, task.remoteOnly).catch(async (err) => {
        await say(send, `Glassdoor: could not use the search bar (${err instanceof Error ? err.message : "error"})`, true);
        return null;
      });
      const wanted = norm(task.search?.location.split(",")[0] ?? "");
      let jobs = await readSearchResults(send);
      if (wanted && !(done?.placeConfirmed ?? false)) {
        const inCity = jobs.filter((j) => !j.location || norm(j.location).includes(wanted) || /remote/i.test(j.location));
        await say(send, `Glassdoor kept showing "${done?.shownPlace || "another city"}" instead of ${task.search?.location}; keeping only ${wanted} jobs (${inCity.length} of ${jobs.length})`);
        jobs = inCity;
      }
      await send({ type: "liApplyResult", seq: task.seq, kind: "search", jobs });
    } else if (task.job) {
      await waitHumanPace(send, task.job.title, task.delayMs ?? 0);
      const mismatch = await resumeFitSkip(task.job, send);
      const r = mismatch ? { outcome: "SKIPPED" as const, reason: mismatch } : await applyOnGlassdoor(task.job, send, task.desiredTitle ?? task.job.title);
      if (r.outcome !== "EXTERNAL") await send({ type: "liApplyResult", seq: task.seq, kind: "job", ...r });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not read Glassdoor";
    await say(send, `problem: ${message}`);
    // A problem on one job is that job's failure; the run goes on to the next one. Only a failed search ends the run.
    if (task.kind === "job") await send({ type: "liApplyResult", seq: task.seq, kind: "job", outcome: "FAILED", reason: message });
    else await send({ type: "liApplyResult", seq: task.seq, kind: task.kind, error: message });
  }
}
