import { attachResumeToUploadStep, fillBasics, hasVisibleForm, runQuestions, submissionEvidence, type AssistCandidate, type JobInfo } from "../../lib/automation/formEngine";
import { isPortalHost, type JobCard } from "./linkedin-shared";
import { autoLogin, codeInputs, loginSized, looksLikeLogin } from "./auto-login";
import { runGoogleChooserIfAsked } from "./google-chooser";
import { RESCUE_BUDGET_MS, loadAgentState, rescue, saveAgentState } from "./ai-agent";
import { solveCaptchaOnPage } from "./captcha-solver";
import { emailApplyTarget, applyByEmail, mailtoAddress } from "./email-apply";
import { HUMAN_WAIT_MS, pause, runContext, answerBackend, clean, deepAll, getResume, press, resumeFitSkip, say as baseSay, sleep, visible, waitFor, within, type Send } from "./linkedin-apply";

/**
 * The other half of a Start run: a job whose Apply button leads to the company's own site (Greenhouse, Lever, Workday,
 * their own careers page...). The tab LinkedIn opened runs the same loop as Easy Apply: fill what the page asks from
 * the candidate's profile, attach the resume, let the AI answer the questions, press Next / Continue until the Submit
 * button, press it, and stop when the site shows its "application received" page.
 *
 * Things a person has to do stay with the person: signing in or creating an account on the company's site, a CAPTCHA
 * or verification, and legal "I certify" boxes. The run waits on that page and carries on once it is done.
 */

export interface ExternalTask {
  kind: "external";
  seq: number;
  job: JobCard;
  candidate: AssistCandidate;
}

const TASK_BUDGET_MS = RESCUE_BUDGET_MS;
/** Endings the AI rescue is not asked about: the job is really closed, the candidate's own answer is missing, or a Submit may already have gone through. */
const NO_RESCUE = /opening choice|email application|no longer open|already applied|needs the candidate's answer|saw no confirmation|captcha|human check/i;
const RETRY = Symbol("retry");
/** How long a run keeps trying on its own on a stuck page before it leaves that application (kept as a draft that can be retried) and goes to the next. */
const STUCK_MS = 15_000;

type Outcome = "APPLIED" | "FAILED" | "NEEDS_HUMAN" | "SKIPPED";

const labelText = (el: Element) => {
  const input = el as HTMLInputElement;
  const own = el.tagName === "INPUT" && /^(submit|button)$/.test(input.type) ? input.value : "";
  return clean(own || el.getAttribute("aria-label") || el.textContent).toLowerCase().replace(/[›»→>]+$/, "").trim();
};

const SUBMIT = /^(submit( your)?( application)?|send( your)?( application)?|apply( now| here| today| for (this )?(job|position|role))?|submit (form|details|now)|finish|complete( application)?|confirm|review and submit)$/;
const NEXT = /^(next|continue|save (and|&) continue|continue to .+|proceed|next step|go to next step)$/;
/** The button or link on a job page that opens the application: "Apply", "Apply now", "Apply for this job", "Start application"... */
const ENTRY = /^(apply\b.{0,30}|start( your)? application|i'?m interested|submit (an|your) application)$/;
const NOT_ENTRY = /applied|applicant|application (status|form help)|filter|alert|saved|how to apply|sign in|log in/;

/** A chatbot / help widget (BCG's "Sandy", Intercom, Drift...) has its own "Apply now" that must not be mistaken for the job's Apply button. */
const CHAT_WIDGET = '[id*="chat" i], [class*="chat" i], [id*="bot" i], [class*="chatbot" i], [class*="messenger" i], [class*="intercom" i], [class*="drift" i], [class*="livechat" i], [aria-label*="chat" i], [data-testid*="chat" i]';
const zoneOf = (el: HTMLElement) => (el.closest(CHAT_WIDGET) ? "chat-widget" : el.closest('[role="dialog"], [aria-modal="true"]') ? "dialog" : el.closest("nav, [role=navigation], header, [role=banner]") ? "header" : el.closest("footer") ? "footer" : "main");

/** Everything pressable that could open the application, best guess first. Employer pages use plain links, sticky headers and custom buttons, so everything clickable is looked at. */
function findEntries(exclude: Set<HTMLElement> = new Set()): HTMLElement[] {
  const all = deepAll<HTMLElement>('a[href], button, input[type="submit"], input[type="button"], [role="button"], [role="link"]').filter((el) => visible(el) && isEnabled(el) && !exclude.has(el));
  const score = (el: HTMLElement) => {
    const text = labelText(el);
    const href = (el as HTMLAnchorElement).href ?? "";
    const zone = zoneOf(el);
    const rect = el.getBoundingClientRect();
    return (
      (zone === "main" ? 40 : zone === "dialog" ? 25 : zone === "header" ? 10 : zone === "footer" ? 0 : -30) +
      (/^apply( now)?$/.test(text) ? 20 : 8) +
      (/apply|application/i.test(href) ? 15 : 0) +
      (el.tagName === "A" || el.tagName === "BUTTON" ? 5 : 0) +
      Math.min(10, Math.round((rect.width * rect.height) / 3000))
    );
  };
  return all
    .filter((el) => {
      const text = labelText(el);
      return text.length > 0 && text.length < 45 && ENTRY.test(text) && !NOT_ENTRY.test(text);
    })
    .sort((a, b) => score(b) - score(a));
}

/* ── a careers page with many openings ───────────────────────────────── */

const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Does this page list several openings (a careers page) rather than describe one job? */
function looksLikeOpeningsList(): boolean {
  const text = document.body?.innerText ?? "";
  const ranges = (text.match(/\b\d+\s*(?:-|–|—|to)\s*\d+\s*\+?\s*(?:years?|yrs?)\b/gi) ?? []).length;
  const positions = (text.match(/\b\d+\s*(?:positions?|openings?|vacanc(?:y|ies))\b/gi) ?? []).length;
  return ranges >= 2 || positions >= 2 || findEntries().length >= 3;
}

interface Opening {
  title: string;
  others: string[];
}

/**
 * On a page with several openings the first Apply button is not the application: the AI reads the page, scores each opening against the
 * resume (the job the run came for is probably one of them) and names the one to apply to. None scoring 60 or more: nothing is applied to.
 * Remembered per page, so the question is asked once.
 */
async function pickOpening(send: Send, job: JobCard, host: string): Promise<Opening | { skip: string } | null> {
  const key = `cusOpen:${job.id}@${location.pathname}`;
  let saved: string | null = null;
  try {
    saved = sessionStorage.getItem(key);
  } catch {
    /* asked again */
  }
  if (saved === "!") return null;
  if (saved) {
    try {
      return JSON.parse(saved) as Opening;
    } catch {
      /* asked again */
    }
  }
  const remember = (value: string) => {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      /* fine */
    }
  };
  if (!looksLikeOpeningsList()) {
    remember("!");
    return null;
  }
  await baseSay(send, `${host}: several openings are listed here. Choosing the one that fits the resume`);
  const reply = await send<{ verdict?: { multiple: boolean; openings: Array<{ title: string; score: number }>; best: { title: string; score: number; reason: string } | null }; error?: string }>({
    type: "liApplyAnswers",
    job: { title: job.title, company: job.company ?? "" },
    request: { action: "openings", pageText: clean(document.body?.innerText).slice(0, 9000) },
  });
  const verdict = reply?.verdict;
  if (!verdict) return { skip: `Opening choice: could not tell which opening fits (${(reply?.error ?? "the AI gave no answer").slice(0, 60)}), so none was applied to` };
  if (!verdict.multiple) {
    remember("!");
    return null;
  }
  if (!verdict.best) {
    const closest = [...verdict.openings].sort((a, b) => b.score - a.score)[0];
    return { skip: `Not a match (${closest?.score ?? 0}/100): none of the ${verdict.openings.length} openings on ${host} fits the resume${closest ? ` (closest: "${closest.title}")` : ""}` };
  }
  const chosen: Opening = { title: verdict.best.title, others: verdict.openings.map((o) => o.title).filter((t) => normTitle(t) !== normTitle(verdict.best!.title)) };
  remember(JSON.stringify(chosen));
  await baseSay(send, `${host}: applying to "${chosen.title}" (resume match ${verdict.best.score}/100) of ${verdict.openings.length} openings`);
  return chosen;
}

/**
 * The block of the page that belongs to the chosen opening: the nearest container of its title that holds an Apply button and none of the
 * other openings' titles. A collapsed row is opened first. Null if it cannot be told apart, in which case nothing is pressed.
 */
async function scopeForOpening(opening: Opening, expandIfNeeded: boolean): Promise<HTMLElement | null> {
  const want = normTitle(opening.title);
  const others = opening.others.map(normTitle).filter(Boolean);
  const heads = deepAll<HTMLElement>("h1, h2, h3, h4, h5, h6, button, [role=button], summary, a, strong, b, p, span, div")
    .filter((el) => visible(el))
    .filter((el) => {
      const t = normTitle(el.textContent ?? "");
      return t === want || (t.startsWith(want) && t.length <= want.length + 25);
    })
    .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0));
  const head = heads[0];
  if (!head) return null;
  const find = (): HTMLElement | null => {
    for (let box = head.parentElement, up = 0; box && up < 8; up++, box = box.parentElement) {
      const text = normTitle(box.innerText ?? "");
      if (others.some((o) => text.includes(o))) return null; // this container already holds another opening: too wide
      if (findEntries().some((e) => box.contains(e))) return box;
    }
    return null;
  };
  let box = find();
  if (!box && expandIfNeeded) {
    press(head); // a collapsed row opens
    await sleep(1_000);
    box = find();
  }
  return box;
}

/** A compact description of the page for the AI: its text and every visible clickable thing, plus the live elements so an answer maps back to one. */
function snapshotPage(tried: Set<HTMLElement>) {
  const live = deepAll<HTMLElement>('a[href], button, input[type="submit"], input[type="button"], [role="button"], [role="link"], [onclick]').filter((el) => visible(el)).slice(0, 150);
  const elements = live.map((el, i) => ({
    i,
    tag: el.tagName.toLowerCase(),
    text: clean(labelText(el) || el.getAttribute("title") || el.getAttribute("aria-label") || (el as HTMLAnchorElement).href || "").slice(0, 80),
    href: (el as HTMLAnchorElement).href || undefined,
    zone: zoneOf(el),
  }));
  return {
    live,
    page: { url: location.href, title: document.title, text: clean(document.body?.innerText).slice(0, 2500), elements, tried: live.flatMap((el, i) => (tried.has(el) ? [i] : [])) },
  };
}

interface Verdict {
  state: "apply_entry" | "form" | "login_required" | "closed" | "already_applied" | "confirmation" | "unknown";
  click: number[];
  reason: string;
}

/** A cookie / consent banner can sit on top of the Apply button and swallow the click. */
function dismissCookieBanner(): boolean {
  const accept = deepAll<HTMLElement>('button, a[role="button"], [role="button"]').find(
    (b) => visible(b) && /^(accept( all)?( cookies)?|allow all( cookies)?|i accept|i agree|agree|got it|ok|okay)$/.test(labelText(b)) && !!b.closest('[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [aria-label*="cookie" i], [role="dialog"]')
  );
  if (!accept) return false;
  press(accept);
  return true;
}

const OVERLAY = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [class*="modal" i], [class*="popup" i], [class*="pop-up" i], [class*="overlay" i], [class*="lightbox" i], [id*="modal" i], [id*="popup" i]';
const CLOSE_TEXT = /^(×|✕|✖|x|close|dismiss|no,? thanks|no thank you|skip|skip for now|not now|maybe later|remind me later|continue without .+)$/;
const CLOSE_HINT = /\b(close|dismiss)\b/i;

/** The "Start your application" choice (Workday and similar): Autofill with Resume / Apply Manually / Use My Last Application. */
const AUTOFILL = /^autofill with (my )?(resume|cv)$/;
const findAutofill = () => clickables(document).find((b) => AUTOFILL.test(labelText(b)));

/**
 * Closes a pop-up that sits over the application (a promo, a newsletter or chat offer, a product tour) by its own close / skip /
 * no-thanks control. Never touches the application's own window (anything holding a form to fill), and never agrees to anything.
 */
function dismissPopup(): boolean {
  for (const box of deepAll<HTMLElement>(OVERLAY).filter(visible)) {
    if (clickables(box).some((b) => AUTOFILL.test(labelText(b)))) continue; // a choice the run makes, not a pop-up to close
    // A "set your preferences" pop-up is answered with Update / Save, not Skip: a skipped one comes back and holds the application up.
    if (/preferences|set yourself up|all set to apply|personali[sz]e|tailor/i.test(box.innerText)) {
      const yes = clickables(box).find((b) => /^(update|save( preferences)?|save and continue|continue|done|apply)$/.test(labelText(b)));
      if (yes) {
        press(yes);
        return true;
      }
    }
    const r = box.getBoundingClientRect();
    if (r.width < 200 || r.height < 120) continue;
    const fields = deepAll<HTMLInputElement>("input, select, textarea", box).filter((f) => visible(f) && !/^(hidden|checkbox|radio)$/.test(f.type));
    if (fields.length > 0 || deepAll('input[type="file"]', box).length > 0) continue; // the application's own window
    const close = deepAll<HTMLElement>('button, a, [role="button"], span, div, i, svg', box).find((el) => {
      if (!visible(el)) return false;
      const text = labelText(el);
      const hint = `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""} ${typeof el.className === "string" ? el.className : ""}`;
      const small = el.getBoundingClientRect().width < 220;
      return small && (CLOSE_TEXT.test(text) || (CLOSE_HINT.test(hint) && text.length < 12));
    });
    if (close) {
      press((close.closest('button, a, [role="button"]') as HTMLElement | null) ?? close);
      return true;
    }
  }
  return false;
}

/** Opens the entry: a link that would open a new tab is followed in this tab instead, so the driver stays with the application. */
function openEntry(entry: HTMLElement) {
  const link = entry.closest<HTMLAnchorElement>("a[href]");
  if (link && /^https?:/i.test(link.href) && link.target === "_blank") location.assign(link.href);
  else press(entry);
}

const CLICKABLE = 'button, input[type="submit"], input[type="button"], a[href], [role="button"], [onclick], [tabindex="0"], [class*="btn" i], [class*="button" i], [class*="submit" i]';

/** Everything on the page that can be pressed. Custom sites make Apply / Submit out of links, divs and spans, not only <button>. */
const clickables = (scope: ParentNode) => {
  const found = deepAll<HTMLElement>(CLICKABLE, scope).filter((el) => visible(el) && !el.closest("header, nav, footer, [role=banner], [role=navigation]"));
  // A last look at plain elements that only behave like buttons (a pointer cursor and a short label of their own).
  const plain = deepAll<HTMLElement>("div, span, p, li", scope).filter(
    (el) => el.children.length === 0 && !found.includes(el) && visible(el) && clean(el.textContent).length < 30 && getComputedStyle(el).cursor === "pointer" && !el.closest("header, nav, footer, [role=banner], [role=navigation]")
  );
  return [...found, ...plain];
};
const isEnabled = (el: HTMLElement) => !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true";

/** The visible fields on the page, as a number the page can be compared by. */
const fieldCount = () => deepAll<HTMLInputElement>("input, select, textarea").filter((el) => visible(el) && el.type !== "hidden").length;
const signature = () => `${location.href}|${fieldCount()}|${clean(document.body?.innerText).slice(0, 400)}`;
const passwordWall = () => deepAll<HTMLInputElement>('input[type="password"]').some(visible);
const emptyFileInput = () => deepAll<HTMLInputElement>('input[type="file"]').some((i) => !i.disabled && (i.files?.length ?? 0) === 0);

/* A CAPTCHA tick-box. The solver (captcha-solver.ts, 2Captcha) is tried first; if it cannot, a person ticks it and the run waits CAPTCHA_WAIT_MS before going to the next job. */
const CAPTCHA_WAIT_MS = 30_000;
const captchaWidget = () =>
  deepAll<HTMLElement>('iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i], iframe[title*="captcha" i], .g-recaptcha, .h-captcha, .cf-turnstile').some(
    (el) => visible(el) && !/size=invisible/i.test(el.getAttribute("src") ?? "") && !el.closest(".grecaptcha-badge")
  );
const captchaSolved = () => deepAll<HTMLTextAreaElement | HTMLInputElement>('[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]').some((el) => el.value.trim().length > 0);
/** A whole page that is only a check ("Just a moment", "verify you are human"), as opposed to a widget on a form. */
const fullPageCheck = () => (document.body?.innerText.length ?? 0) < 1200 && /verify (that )?you('| a)re (a )?human|just a moment|checking your browser|i'?m not a robot/i.test(document.body?.innerText ?? "");

/** Submit if the page has it, else the button that moves to the next step. */
function findForward(): { kind: "submit" | "next"; el: HTMLElement } | null {
  const field = deepAll<HTMLInputElement>("input:not([type=hidden]), select, textarea").find(visible);
  const inForm = field?.closest("form") ? clickables(field.closest("form")!) : [];
  for (const scope of [inForm, clickables(document)]) {
    const submit = scope.find((b) => SUBMIT.test(labelText(b)));
    if (submit) return { kind: "submit", el: submit };
    const next = scope.find((b) => NEXT.test(labelText(b)));
    if (next) return { kind: "next", el: next };
  }
  return null;
}

/**
 * Signs a portal in with the candidate's own email: opens the sign-in form if only a "Sign in" button shows, types the email, has the site
 * send a code, reads it from the candidate's Gmail in a new tab, enters it (see auto-login.ts). Google is tried first unless `skipGoogle`.
 * Returns true once `stillNeeded()` is false. Never types a password.
 */
export async function signInWithEmailCode(send: Send, name: string, stillNeeded: () => boolean, skipGoogle = false): Promise<boolean> {
  const candidate = runContext.candidate;
  if (!candidate?.email) {
    await baseSay(send, `${name}: cannot sign in by email (the candidate has no email on file)`, true);
    return false;
  }
  const end = Date.now() + 6 * 60_000;
  let opened = 0;
  while (Date.now() < end && stillNeeded()) {
    const step = await autoLogin(send, candidate, false, { skipGoogle });
    if (step === "ACTED") {
      await waitFor(() => !stillNeeded() || codeInputs().length > 0, 20_000);
      if (!stillNeeded()) break;
      await sleep(1_500);
      continue;
    }
    if (step === "GAVE_UP") break;
    // Nothing to sign in with on screen yet: open the portal's sign-in form.
    const opener = deepAll<HTMLElement>("a, button, [role=button]").find((b) => visible(b) && /^(sign[\s-]?in|log[\s-]?in|login|sign[\s-]?up|join( now)?|register)$/i.test(clean(b.textContent || b.getAttribute("aria-label"))));
    if (opener && opened < 3) {
      opened++;
      await baseSay(send, `${name}: opening the sign-in form`, true);
      press(opener);
      await sleep(2_500);
      continue;
    }
    break;
  }
  await sleep(1_000);
  const ok = !stillNeeded();
  await baseSay(send, ok ? `${name}: signed in` : `${name}: the sign-in by email did not go through`, true);
  return ok;
}

/** A sign-up page: a password box, a register / create-account wording, and several fields to fill. */
function looksLikeRegistration(): boolean {
  const fields = deepAll<HTMLInputElement>("input, select, textarea").filter((f) => visible(f) && !f.disabled && !/^(hidden|checkbox|radio|submit|button|file)$/.test(f.type));
  const hasPassword = fields.some((f) => f.type === "password");
  return hasPassword && fields.length >= 3 && /register|create (your |an? )?(account|profile)|sign up|new to /i.test(clean(document.body?.innerText).slice(0, 1500)) && !/forgot|reset password/i.test(clean(document.body?.innerText).slice(0, 400));
}

/**
 * A sign-up form is filled completely, the way a person would: name, email, phone and links, the resume, then every other question
 * (experience, current company, skills, location, notice period...) answered from the candidate's record by the same engine that answers
 * job applications. Passwords are never typed here (the AI types the saved one); anything the record cannot answer is left for the AI.
 */
async function fillRegistration(send: Send, name: string, candidate: AssistCandidate, info: JobInfo) {
  if (!looksLikeRegistration()) return;
  const resume = await getResume(send).catch(() => null);
  const basics = fillBasics(candidate, resume);
  const attached = resume ? basics.resumeAttached || attachResumeToUploadStep(resume) : false;
  const answered = await runQuestions(info, undefined, answerBackend(send, info)).catch(() => null);
  const empty = deepAll<HTMLInputElement>("input, select, textarea").filter((f) => visible(f) && !f.disabled && f.required && !/^(hidden|checkbox|radio|submit|button|file|password)$/.test(f.type) && !f.value).map((f) => clean(f.getAttribute("aria-label") || f.placeholder || f.name).slice(0, 30)).filter(Boolean);
  await baseSay(send, `${name}: sign-up form: filled ${basics.filled.length + (answered?.filled.length ?? 0)} field(s)${attached ? ", resume attached" : ""}${empty.length ? `; still empty: ${empty.slice(0, 5).join(", ")}` : ""}`, true);
}

/**
 * The AI takes over a sign-in the fixed steps could not finish (Google and the emailed code both tried). It is shown the page and what
 * was already done, and decides: sign in with the candidate's saved email and password, register when the site says there is no
 * account (the password it creates is saved on the candidate's profile for that site), use a one-time code, or close a pop-up in
 * the way. It cannot press anything the extension did not send it, and only fills values from the fixed list (EMAIL, PASSWORD...).
 * Returns true once `stillNeeded()` is false. Used by every portal's sign-in.
 */
export async function signInWithAI(send: Send, name: string, stillNeeded: () => boolean): Promise<boolean> {
  const candidate = runContext.candidate;
  if (!candidate || !stillNeeded()) return !stillNeeded();
  const info: JobInfo = { title: `Sign in to ${name}`, company: name };
  const jobId = `signin:${name}`;
  const state = loadAgentState(jobId);
  const goal =
    `The candidate must be signed in to ${name} before anything else, and the automatic Google / emailed-code sign-in did not work. ` +
    `Do NOT apply to any job and do not search. Follow this order and never go round in circles between the steps: ` +
    `(1) On the login form fill EMAIL and PASSWORD (the saved login for this site) and press Login. ` +
    `(2) If the site rejects the login (invalid details / wrong password) and this was already tried, do not keep retrying and do not use "OTP to login" or any code sent to a mobile number (it cannot be read): ` +
    `open Register / Create account and register with EMAIL, FIRST_NAME, LAST_NAME, PHONE and PASSWORD (tick the terms box) and submit. ` +
    `(3) If registering says an account with this email already exists, the account was made earlier with a password the automation does not know: go back to the login form, press "Forgot Password?", fill EMAIL and submit. ` +
    `The reset link is then opened from the candidate's email automatically; on the "set a new password" page fill every password box (including confirm) with PASSWORD and submit, then log in with EMAIL and PASSWORD. ` +
    `A code sent to the EMAIL address can be entered with EMAIL_CODE. If a cookie banner or pop-up is in the way, close it. If no form is open, open the Login control.`;
  await baseSay(send, `${name}: the AI is taking over the sign-in`, true);
  for (let i = 0; i < 12 && stillNeeded() && state.rescues < 30; i++) {
    // The site just said a password-reset link was sent to the candidate's email: the link is read from their Gmail and opened here.
    if (candidate.email && /reset link|password reset|(sent|send).{0,80}(link|e-?mail).{0,80}(reset|password)|(reset|password).{0,80}(link|e-?mail).{0,60}(sent|check)|check your (e-?mail|inbox)/i.test(clean(document.body?.innerText).slice(0, 3000))) {
      await baseSay(send, `${name}: reading the password-reset link from the candidate's Gmail`);
      const found = await send<{ code?: string; link?: string; error?: string }>({ type: "liGetCode", email: candidate.email, host: location.hostname, sinceMs: Date.now() - 6 * 60_000 }).catch(() => null);
      const root = (h: string) => h.split(".").slice(-2).join(".");
      if (found?.link && root(new URL(found.link).hostname) === root(location.hostname)) {
        await baseSay(send, `${name}: opening the reset link from the email`);
        location.assign(found.link);
        await sleep(20_000); // the page unloads here; the run carries on from the new page
        return false;
      }
      await baseSay(send, `${name}: no reset email found yet${found?.error ? ` (${found.error.slice(0, 60)})` : ""}`, true);
    }
    await fillRegistration(send, name, candidate, info);
    state.rescues += 1;
    saveAgentState(jobId, state);
    const result = await rescue(send, candidate, info, state, jobId, goal);
    if (!result.acted && result.gaveUp) {
      await baseSay(send, `${name}: the AI could not sign in: ${result.gaveUp.slice(0, 140)}`, true);
      break;
    }
    // Registering or signing in loads a new page or a code box: given a moment, then looked at again.
    await sleep(3_500);
    if (!stillNeeded()) await sleep(2_500);
  }
  const ok = !stillNeeded();
  await baseSay(send, ok ? `${name}: signed in (with the AI's help)` : `${name}: the AI could not get the candidate signed in`, true);
  return ok;
}

/** Tells the portal a person is needed, then waits (ten minutes) until `done` is true. Used where only the candidate can act (Glassdoor sign-in). */
export async function waitForPerson(send: Send, message: string, done: () => boolean, ms = HUMAN_WAIT_MS): Promise<boolean> {
  await send({ type: "liApplyProgress", state: "PAUSED", message: `Needs you: ${message}`.slice(0, 290) });
  await baseSay(send, `waiting for you: ${message}`, true);
  const ok = await waitFor(done, ms);
  await send({ type: "liApplyProgress", state: "RUNNING", message: "Continuing…" });
  return !!ok;
}

async function drive(task: ExternalTask, send: Send, reportRaw: (outcome: Outcome, reason?: string) => Promise<unknown>): Promise<unknown> {
  const { job, candidate } = task;
  const info: JobInfo = { title: job.title, company: job.company ?? "" };
  const backend = answerBackend(send, info);
  const host = location.hostname;
  const state = loadAgentState(job.id);
  const startedAt = state.startedAt;
  saveAgentState(job.id, state);
  /** The on-page status line, also kept as the trail the AI is shown when it has to step in. */
  const say: typeof baseSay = (s, text, quiet) => {
    state.trail.push(text.slice(0, 160));
    saveAgentState(job.id, state);
    return baseSay(s, text, quiet);
  };
  /** Leaving an application is the last resort: the AI is asked what to do first, and only its "no way" (or running out of rescues) ends the job. */
  const report = async (outcome: Outcome, reason?: string): Promise<unknown> => {
    if (outcome === "APPLIED" || outcome === "SKIPPED" || NO_RESCUE.test(reason ?? "") || state.rescues >= 10 || Date.now() - startedAt > TASK_BUDGET_MS) return reportRaw(outcome, reason);
    state.rescues += 1;
    saveAgentState(job.id, state);
    const result = await rescue(send, candidate, info, state, job.id, reason ?? "stuck");
    if (result.acted) return RETRY;
    return reportRaw(outcome, result.gaveUp ? `${reason ?? "Stuck"}. AI: ${result.gaveUp}` : reason);
  };
  let stalledSince = 0;
  let idle = 0;
  let submitClicked = false;
  const tried = new Set<HTMLElement>();
  let triedUrl = "";
  let aiCalls = 0;
  let aiSaysForm = false;
  let fitChecked = false;
  let openingExpanded = false;

  await say(send, `${job.title}: on ${host}`);
  await sleep(2_000); // let the page settle

  for (let i = 0; i < 40; i++) {
    if (i > 0) await pause(1_200, 2_800); // a person's pace between actions
    if (Date.now() - startedAt > TASK_BUDGET_MS) return report("FAILED", `Took too long on ${host}`);
    if (fullPageCheck() && !(await waitForPerson(send, `${host} is showing a human check. Tick it within 30 seconds and the run continues.`, () => !fullPageCheck(), CAPTCHA_WAIT_MS))) {
      return report("NEEDS_HUMAN", `${host} showed a human check (CAPTCHA) that was not completed in 30 seconds`);
    }

    const evidence = submissionEvidence();
    if (evidence) {
      await say(send, "application sent");
      return report("APPLIED", `Submitted on ${host} (${evidence})`);
    }

    // Always the resume route: the site reads the candidate's resume, then the fields it missed are filled from the profile below.
    const autofill = findAutofill();
    if (autofill) {
      await say(send, `${host}: choosing "Autofill with Resume"`);
      const before = signature();
      press(autofill);
      await waitFor(() => signature() !== before, 6_000);
      await sleep(1_500);
      continue;
    }

    for (let k = 0; k < 3 && dismissPopup(); k++) {
      await say(send, `${host}: closed a pop-up`, true);
      await sleep(800);
    }

    // A sign-in wall: Continue with Google, or email + a code read from the candidate's Gmail. A CAPTCHA on it is left to the person.
    if ((codeInputs().length > 0 || (looksLikeLogin() && (!hasVisibleForm() || passwordWall() || loginSized()))) && !(captchaWidget() && !captchaSolved())) {
      const step = await autoLogin(send, candidate, state.rescues > 0);
      if (step === "ACTED") {
        await waitFor(() => !looksLikeLogin() || !!submissionEvidence(), 25_000);
        await sleep(1_500);
        continue;
      }
      if (step === "GAVE_UP" && !passwordWall()) return report("NEEDS_HUMAN", `${host}: the sign-in did not go through (${clean(document.body?.innerText).match(/(don'?t recogni[sz]e[^.]*|no account[^.]*|invalid[^.]*|incorrect[^.]*)/i)?.[0]?.slice(0, 80) ?? "no sign-in route worked"})`);
    }

    // An account wall that is still there: a password, or a way in the run could not use, is the candidate's own.
    if (passwordWall()) {
      await say(send, `${host}: asks to sign in, trying for 30s`, true);
      if (!(await waitFor(() => !passwordWall() || !!submissionEvidence(), STUCK_MS))) return report("NEEDS_HUMAN", `${host} needs the candidate to sign in or create an account`);
      await sleep(1_500);
      continue;
    }

    // A landing page: find the way into the application form.
    if (!hasVisibleForm() && !aiSaysForm) {
      if (dismissCookieBanner()) await sleep(800);
      // The employer's own posting can differ from the portal's (another place, other requirements): compared with the resume again
      // before anything is filled in. A page with no real description (under 500 characters) cannot be judged and is let through.
      if (!fitChecked) {
        fitChecked = true;
        const mismatch = await resumeFitSkip({ id: `${job.id}@${host}`, title: job.title, company: job.company, location: job.location }, send, { minChars: 500 });
        if (mismatch) {
          await say(send, `${host}: skipping. ${mismatch}`, true);
          return report("SKIPPED", mismatch);
        }
      }
      if (location.href !== triedUrl) {
        triedUrl = location.href;
        tried.clear();
        aiCalls = 0;
      }

      // A careers page with several openings: only the one that fits the resume is applied to, never simply the first Apply button.
      const chosen = await pickOpening(send, job, host);
      if (chosen && "skip" in chosen) {
        await say(send, `${host}: skipping. ${chosen.skip}`, true);
        return report("SKIPPED", chosen.skip);
      }
      let scope: HTMLElement | null = null;
      if (chosen) {
        scope = await scopeForOpening(chosen, !openingExpanded);
        openingExpanded = true;
        if (!scope) return report("FAILED", `Opening choice: could not find the Apply button of "${chosen.title}" on ${host}, so no other opening was pressed`);
      }
      const inScope = (list: HTMLElement[]) => list.filter((e) => !scope || scope.contains(e));

      // An application that is sent by email ("send your resume to hr@..."): the mail program is never opened. The email is written
      // and sent from the candidate's Gmail with the resume attached.
      const firstEntry = inScope(findEntries(tried))[0];
      const mailTarget = (firstEntry ? mailtoAddress(firstEntry) : null) ?? (firstEntry ? null : emailApplyTarget());
      if (mailTarget) {
        const mailed = await applyByEmail(send, { id: job.id, title: job.title, company: job.company, location: job.location }, mailTarget);
        await say(send, `${host}: ${mailed.reason}`, true);
        return report(mailed.outcome, mailed.reason);
      }

      // 1) The usual candidates, best first. One that changed nothing is remembered and the next one is tried.
      const entry = inScope(findEntries(tried))[0];
      if (entry) {
        tried.add(entry);
        await say(send, `${host}: clicking "${labelText(entry).slice(0, 30)}"`);
        const before = signature();
        openEntry(entry);
        if (await waitFor(() => signature() !== before, 6_000)) idle = 0;
        else idle += 1;
        continue;
      }

      // 2) Nothing matched (or everything matched did nothing): have the AI read the page before this job is given up on.
      // (Not when an opening was chosen: the AI would pick its own Apply button, possibly another opening's.)
      if (aiCalls < 3 && !scope) {
        aiCalls += 1;
        await say(send, `${host}: asking the AI to look at the page`);
        const { live, page } = snapshotPage(tried);
        const reply = await send<{ verdict?: Verdict; error?: string }>({ type: "liApplyAnswers", job: info, request: { action: "page", page, job: info } }).catch(() => null);
        const verdict = reply?.verdict;
        if (verdict) {
          await say(send, `${host}: AI says ${verdict.state}${verdict.reason ? ` (${verdict.reason})` : ""}`, true);
          if (verdict.state === "closed" || verdict.state === "already_applied") return report("FAILED", `${host}: ${verdict.state === "closed" ? "this job is no longer open" : "already applied"}${verdict.reason ? `. ${verdict.reason}` : ""}`);
          if (verdict.state === "login_required" && verdict.click.length === 0) return report("NEEDS_HUMAN", `${host} needs the candidate to sign in or create an account`);
          if (verdict.state === "confirmation") return report("NEEDS_HUMAN", `${host} looks like it already shows a confirmation. Check whether the application was sent`);
          if (verdict.state === "form") {
            aiSaysForm = true;
            continue;
          }
          const target = verdict.click.map((n) => live[n]).find((el) => el && !tried.has(el) && visible(el));
          if (target) {
            tried.add(target);
            await say(send, `${host}: AI picked "${labelText(target).slice(0, 30) || target.tagName.toLowerCase()}"`);
            const before = signature();
            openEntry(target);
            if (await waitFor(() => signature() !== before, 6_000)) idle = 0;
            else idle += 1;
            continue;
          }
        } else if (reply?.error) {
          await say(send, `${host}: AI page check failed (${reply.error.slice(0, 80)})`, true);
        }
      }

      idle += 1;
      if (idle >= 3) {
        const seen = clickables(document).map((b) => labelText(b).slice(0, 24)).filter(Boolean).slice(0, 8).join(" / ");
        return report("FAILED", `No working Apply button or application form found on ${host} (tried ${tried.size} button${tried.size === 1 ? "" : "s"} and the AI) [buttons: ${seen || "none"}]`);
      }
      await sleep(2_000);
      continue;
    }
    idle = 0;

    await say(send, `${host}: filling the form`);
    const resume = emptyFileInput() ? await within(getResume(send), 30_000) : null;
    fillBasics(candidate, resume);
    if (resume) await sleep(1_500);

    await say(send, `${host}: answering the questions`);
    const answers = await within(runQuestions(info, undefined, backend), 75_000);
    // A required question only the candidate can answer is saved on their profile; leave this job and go on.
    const blocking = (answers?.requiredMissing ?? []).filter((l) => answers?.needsPerson.includes(l));
    if (blocking.length > 0) return report("NEEDS_HUMAN", `Needs the candidate's answer: ${blocking.slice(0, 3).join("; ")}. Saved on their profile.`);

    let action = findForward();
    if (action && !isEnabled(action.el)) await waitFor(() => (action = findForward()) && isEnabled(action.el), 5_000);
    if (!action) {
      stalledSince ||= Date.now();
      if (Date.now() - stalledSince > STUCK_MS) return report("NEEDS_HUMAN", `No Next or Submit button found on ${host}`);
      await say(send, `${host}: looking for the next step`, true);
      await sleep(2_000);
      continue;
    }

    // Submit is pressed once. If the site gave no confirmation, it is not pressed again (that would send the application twice).
    if (action.kind === "submit" && submitClicked) {
      const sent = await waitFor(() => submissionEvidence(), STUCK_MS);
      if (sent) return report("APPLIED", `Submitted on ${host} (${sent})`);
      return report("NEEDS_HUMAN", `Pressed Submit on ${host} but saw no confirmation. Check whether it was sent`);
    }

    // The form is filled. If it has a tick-box CAPTCHA, wait 30 seconds for the candidate to tick it, then submit; else go on to the next job.
    if (action.kind === "submit" && captchaWidget() && !captchaSolved()) await solveCaptchaOnPage(send, host);
    if (action.kind === "submit" && captchaWidget() && !captchaSolved()) {
      const ticked = await waitForPerson(send, `${host}: the form is filled. Tick "I'm not a robot" within 30 seconds and it is submitted.`, captchaSolved, CAPTCHA_WAIT_MS);
      if (!ticked) return report("NEEDS_HUMAN", `${host}: the CAPTCHA was not ticked within 30 seconds, so the application was left`);
    }

    await say(send, `${host}: clicking ${action.kind === "submit" ? "Submit" : "Next"}`);
    const before = signature();
    press(action.el);
    if (action.kind === "submit") {
      submitClicked = true;
      const sent = await waitFor(() => submissionEvidence(), 15_000);
      if (sent) {
        await say(send, "application sent");
        return report("APPLIED", `Submitted on ${host} (${sent})`);
      }
    }
    if (await waitFor(() => signature() !== before, 5_000)) {
      stalledSince = 0;
      continue;
    }
    // The step did not move: keep trying on its own (refill, press again) for 30 seconds, then leave this application.
    stalledSince ||= Date.now();
    if (Date.now() - stalledSince > STUCK_MS || submitClicked) {
      const missing = (answers?.requiredMissing ?? []).slice(0, 3).join("; ");
      return report("NEEDS_HUMAN", `${host} did not accept this step${missing ? ` (needs: ${missing})` : ""}`);
    }
  }
  return report("FAILED", `The application on ${host} had too many steps`);
}

/** Drives the application in this tab (a company's site, or Indeed's own form) and reports how it ended. */
export async function driveTask(task: ExternalTask, send: Send) {
  const report = (outcome: Outcome, reason?: string) => send({ type: "liApplyResult", seq: task.seq, kind: "job", outcome, reason, pageUrl: outcome === "APPLIED" ? location.href : undefined });
  try {
    // The AI rescue answers a stuck page with actions; the drive then starts over on whatever the page is now.
    for (let round = 0; round < 12; round++) if ((await drive(task, send, report)) !== RETRY) break;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not complete the application";
    await baseSay(send, `problem: ${message}`);
    await report("FAILED", message);
  }
}

/** Content-script entry: if this tab belongs to a Start run that is working on a company site, do this page and report back. */
export async function runExternalApplyIfAsked(send: Send) {
  if (window !== window.top || isPortalHost(location.hostname)) return;
  const task = await send<ExternalTask | null>({ type: "liApplyTask" });
  if (task?.kind !== "external" || !task.job || !task.candidate) return;
  // Google's account chooser (a popup the site's "Continue with Google" opened) is handled on its own and never reports a result.
  if (location.hostname === "accounts.google.com") return runGoogleChooserIfAsked(send, task);
  await driveTask(task, send);
}
