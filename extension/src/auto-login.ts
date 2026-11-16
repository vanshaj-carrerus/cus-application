import { setFieldValue } from "../../lib/automation/formEngine";
import { clean, deepAll, press, say, sleep, visible, waitFor, type Send } from "./linkedin-apply";

/**
 * Getting past a sign-in wall on a job site or a company's careers page, as the candidate, in the candidate's own browser:
 *   1. "Continue with Google": pressed, then the Google account chooser (google-chooser.ts) picks the candidate's account.
 *   2. Email + one-time code (or sign-in link): the candidate's email is entered, and the code / link the site sends is read from
 *      the candidate's own Gmail tab (gmail-reader.ts) and entered.
 * No password is ever typed or stored here, and a CAPTCHA is never touched: it stays with the person (the caller waits for it).
 * Each way is tried a limited number of times per site, so a page that keeps asking cannot loop forever.
 */

export interface LoginCandidate {
  name: string;
  email?: string;
}

export type LoginResult = "ACTED" | "NOTHING" | "GAVE_UP";

const labelText = (el: Element) => {
  const input = el as HTMLInputElement;
  const own = el.tagName === "INPUT" && /^(submit|button)$/.test(input.type) ? input.value : "";
  return clean(own || el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent).toLowerCase();
};

const CLICKABLE = 'button, a[href], input[type="submit"], input[type="button"], [role="button"], [role="link"], [data-provider], [class*="google" i]';
const GOOGLE = /(continue|sign ?in|log ?in|sign ?up|register|apply|connect)\s*(with|using|via|through)?\s*google|^google$|^sign in with google/;
const NOT_GOOGLE = /^(sign in|log in)$/;
/** Sends the candidate a code or a link instead of asking for a password. */
const CODE_BUTTON = /^(continue|next|sign ?in|log ?in|submit|send( me)?( a| the| my)?( (verification|login|one[- ]time|sign[- ]in|secure))?( code| link| otp| passcode)?|get( a| the)?( (verification|login|one[- ]time))?( code| link)|email( me)?( a| the)?( (verification|login|one[- ]time))?( code| link)|verify( email)?|continue with email|proceed)$/;
const CODE_ALTERNATIVE = /(email|send)( me)?( a| the)? ?(one[- ]time|verification|login|sign[- ]in|magic)?[ -]?(code|link|passcode)|(sign in|log in|login) (with|using|via) (a )?(code|email|magic link|one[- ]time)|passwordless|use (a )?(code|email) instead|forgot password/;
const VERIFY_BUTTON = /^(verify( code| email| account)?|continue|submit|confirm|sign ?in|log ?in|next|done|proceed|validate)$/;

const EMAIL_FIELD = 'input[type="email"], input[autocomplete="email"], input[autocomplete="username"], input[name*="email" i], input[id*="email" i], input[placeholder*="email" i], input[name*="user" i], input[id*="user" i]';
const CODE_FIELD = 'input[autocomplete="one-time-code"], input[name*="code" i], input[id*="code" i], input[name*="otp" i], input[id*="otp" i], input[placeholder*="code" i], input[name*="verif" i], input[id*="verif" i], input[aria-label*="code" i]';

const clickables = () => deepAll<HTMLElement>(CLICKABLE).filter((el) => visible(el) && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true");
const textFields = (selector: string) => deepAll<HTMLInputElement>(selector).filter((el) => visible(el) && !el.disabled && !el.readOnly && !/^(hidden|checkbox|radio|file|submit|button|password)$/.test(el.type));

/* A per-site counter that survives a same-tab redirect to Google and back. */
const counterKey = (what: string) => `cusLogin:${location.hostname}:${what}`;
function bump(what: string): number {
  try {
    const n = Number(sessionStorage.getItem(counterKey(what)) ?? "0") + 1;
    sessionStorage.setItem(counterKey(what), String(n));
    return n;
  } catch {
    return 1;
  }
}
function used(what: string): number {
  try {
    return Number(sessionStorage.getItem(counterKey(what)) ?? "0");
  } catch {
    return 0;
  }
}

export const findGoogleButton = () => clickables().find((el) => GOOGLE.test(labelText(el)) && !NOT_GOOGLE.test(labelText(el)) || /google/i.test(el.getAttribute("data-provider") ?? ""));

/** A sign-in box is small: an email (maybe a password or code), never a long application form with uploads and free-text answers. */
export const loginSized = () => textFields("input, textarea").length <= 3 && !deepAll('input[type="file"], textarea').some(visible);

/** A page that is asking the visitor to sign in or sign up. */
export function looksLikeLogin(): boolean {
  if (codeInputs().length > 0) return true;
  if (deepAll<HTMLInputElement>('input[type="password"]').some(visible)) return true;
  const text = clean(document.body?.innerText).slice(0, 1500).toLowerCase();
  const hasEmail = loginSized() && textFields(EMAIL_FIELD).length > 0;
  return !!findGoogleButton() || (hasEmail && /sign ?in|log ?in|create (an )?account|continue with email|enter your email|verification code/.test(text));
}

const setValue = (el: HTMLInputElement, value: string) => {
  el.focus();
  setFieldValue(el, value);
  el.dispatchEvent(new Event("blur", { bubbles: true }));
};

function pressButton(pattern: RegExp, scope?: ParentNode): boolean {
  const pool = scope ? deepAll<HTMLElement>(CLICKABLE, scope).filter((el) => visible(el) && !(el as HTMLButtonElement).disabled) : clickables();
  const target = pool.find((b) => pattern.test(labelText(b)));
  if (!target) return false;
  press(target);
  return true;
}

/** One-time-code boxes: a single field, or one field per digit. Returns how to type a code into them. */
/** Fields whose name says "code" but that are an ordinary form answer: postal / zip / PIN codes, promo and referral codes, job codes, dial codes. */
const NOT_A_SIGN_IN_CODE = /post(al)?|zip|pin ?code|pincode|country|area|dial|phone|mobile|promo|coupon|referr|discount|job|requisition|\bref\b|state|region|city|ssn|tax|voucher|source|campaign/i;
/** The page itself says a code was sent / must be entered (a form that merely has a field called "code" does not say this). */
const SAYS_CODE_SENT = /verification code|security code|one[- ]time|\botp\b|passcode|confirmation code|enter (the |your )?(\d[- ]?digit |6[- ]digit )?code|code (we |was |has been )?(sent|emailed)|sent (you )?a code|check your (e-?mail|inbox)|verify your (e-?mail|identity)/i;

/** The text around a field: the nearest surrounding block that has some words in it (a sentence or two), so "enter the code we sent" next to the box counts and a far-away footer does not. */
function textAround(el: HTMLElement): string {
  let box: HTMLElement | null = el.parentElement;
  for (let up = 0; box && up < 7; up++, box = box.parentElement) {
    const text = clean(box.innerText);
    if (text.length >= 60) return text.slice(0, 1200);
  }
  return "";
}

/**
 * One-time-code boxes: a single field, or one field per digit. Returns how to type a code into them.
 * A box only counts when the page is really asking for a code, i.e. the text around it says a code was sent or must be entered (or the
 * browser marks it autocomplete="one-time-code"). A field that merely has "code" / "otp" / "verif" somewhere in its name on a job page, an
 * apply page or a login form does not make the page a code page, and nothing is read from Gmail for it.
 */
export function codeInputs(): HTMLInputElement[] {
  const single = textFields(CODE_FIELD).filter((el) => {
    const own = `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute("aria-label") ?? ""}`;
    if (/email|user/i.test(`${el.name} ${el.id} ${el.type} ${el.autocomplete}`) || NOT_A_SIGN_IN_CODE.test(own)) return false;
    return el.autocomplete === "one-time-code" || SAYS_CODE_SENT.test(textAround(el));
  });
  if (single.length > 0) return single;
  // One box per digit: narrow inputs (maxlength 1, or just a few characters wide) in a row, with words about a code that was sent around them.
  const boxes = textFields("input").filter((el) => (el.maxLength === 1 || el.getBoundingClientRect().width < 70) && !NOT_A_SIGN_IN_CODE.test(`${el.name} ${el.id} ${el.placeholder}`));
  return boxes.length >= 4 && boxes.length <= 8 && SAYS_CODE_SENT.test(textAround(boxes[0])) ? boxes : [];
}

export function typeCode(inputs: HTMLInputElement[], code: string) {
  if (inputs.length === 1) {
    setValue(inputs[0], code);
    return;
  }
  inputs.forEach((box, i) => setValue(box, code[i] ?? ""));
}

const REGISTRABLE = (host: string) => host.split(".").slice(-2).join(".");

/**
 * Tries to move a sign-in wall along. Call it repeatedly; it does one step per call and says whether it did anything.
 * "GAVE_UP": every way it knows has been tried on this site and the wall is still there, so the candidate is needed.
 */
export async function autoLogin(send: Send, candidate: LoginCandidate, codeOnly = false, options: { skipGoogle?: boolean } = {}): Promise<LoginResult> {
  const host = location.hostname;
  const email = candidate.email?.trim();

  // A code box is already showing (a step before this one sent the email): read the code and enter it.
  const boxes = codeInputs();
  const wrongCode = /invalid|incorrect|expired|wrong (code|otp)|did not match|doesn'?t match/i.test(document.body?.innerText ?? "");
  if (boxes.length > 0 && (boxes.every((b) => !b.value) || (wrongCode && boxes.some((b) => b.value))) && email) {
    if (used("code") >= 4) return "GAVE_UP";
    const attempt = bump("code");
    // A code that was refused: clear it, ask the site for a fresh one from the second try on, and read the newest email.
    if (boxes.some((b) => b.value)) typeCode(boxes, "");
    if (attempt >= 2 && wrongCode) {
      await say(send, `${host}: the code was refused, asking for a new one`);
      pressButton(/resend/);
      await sleep(4_000);
    }
    await say(send, `${host}: reading the verification code from the candidate's Gmail`);
    const found = await send<{ code?: string; link?: string; error?: string }>({ type: "liGetCode", email, host, sinceMs: Date.now() - (attempt >= 2 ? 90_000 : 4 * 60_000) });
    if (found?.code) {
      typeCode(boxes, found.code);
      await sleep(600);
      if (!pressButton(VERIFY_BUTTON)) boxes[boxes.length - 1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await say(send, `${host}: entered the code`);
      return "ACTED";
    }
    if (found?.link && REGISTRABLE(new URL(found.link).hostname) === REGISTRABLE(host)) {
      await say(send, `${host}: opening the sign-in link from the email`);
      location.assign(found.link);
      return "ACTED";
    }
    await say(send, `${host}: no code found${found?.error ? ` (${found.error})` : ""}`, true);
    return "GAVE_UP";
  }

  // After the AI has taken over this job, only the code box is still handled here: the AI decides the rest (create an account, guest apply...).
  if (codeOnly) return "NOTHING";

  // A site that says "no account for this email" is not helped by typing the email again: that is for the AI (create an account).
  if (used("email") > 0 && /don'?t recogni[sz]e|no account|not registered|doesn'?t exist|couldn'?t find|not found|isn'?t registered/i.test(document.body?.innerText ?? "")) return "GAVE_UP";

  // 0) An account this automation created earlier on this site: sign in with the saved email and password.
  if (deepAll<HTMLInputElement>('input[type="password"]').some(visible) && loginSized() && used("saved") < 2) {
    const saved = await send<{ email?: string; password?: string; none?: boolean }>({ type: "liApplyAnswers", job: { title: "", company: "" }, request: { action: "account", host, create: false } });
    if (saved?.password) {
      bump("saved");
      await say(send, `${host}: signing in with the saved login`);
      const emailBox = textFields(EMAIL_FIELD)[0];
      if (emailBox && !emailBox.value) setValue(emailBox, saved.email ?? email ?? "");
      const pw = deepAll<HTMLInputElement>('input[type="password"]').filter(visible);
      pw.forEach((box) => setValue(box, saved.password as string));
      await sleep(500);
      if (!pressButton(/^(sign ?in|log ?in|continue|next|submit|login)$/)) pw[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      return "ACTED";
    }
  }

  // 1) Continue with Google.
  const google = findGoogleButton();
  if (google && !options.skipGoogle && used("google") < 2) {
    bump("google");
    await say(send, `${host}: choosing "Continue with Google"`);
    press(google);
    await sleep(3_000);
    return "ACTED";
  }

  // 2) Email + a code or link: type the email and ask for it.
  // A sign-in pop-up over a page that has search boxes of its own: the email box inside the pop-up counts even though the page is not small.
  const inDialog = deepAll<HTMLElement>('[role="dialog"], [aria-modal="true"], [data-test*="modal" i]')
    .filter(visible)
    .flatMap((d) => deepAll<HTMLInputElement>(EMAIL_FIELD, d).filter((f) => visible(f) && !f.disabled && !f.readOnly && !/^(hidden|checkbox|radio|file|submit|button|password)$/.test(f.type)));
  const emailField = email && (loginSized() || inDialog.length > 0) ? (inDialog.length > 0 ? inDialog : textFields(EMAIL_FIELD)).find((f) => !f.value || f.value !== email) : undefined;
  if (emailField && email && used("email") < 2) {
    bump("email");
    await say(send, `${host}: signing in with the candidate's email, a code will be sent`);
    setValue(emailField, email);
    await sleep(500);
    const form = emailField.closest("form") ?? document;
    if (!pressButton(CODE_BUTTON, form) && !pressButton(CODE_BUTTON)) emailField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // The code box (or a "check your email" notice) shows up once the site has sent the email.
    await waitFor(() => codeInputs().length > 0 || /check your (e-?mail|inbox)|we('| ha)ve sent|sent (you )?(a|an) (e-?mail|code|link)/i.test(document.body?.innerText ?? ""), 12_000);
    // Gmail is only opened when the page itself says an email was sent (a code box, or "check your email" / "we've sent ...").
    const saysSent = /check your (e-?mail|inbox)|we('| ha)ve sent|sent (you )?(a|an) (e-?mail|code|link)|link (was |has been )?sent/i.test(document.body?.innerText ?? "");
    if (codeInputs().length === 0 && saysSent) {
      // No box: the site may have sent a link. Read it from the mailbox straight away.
      const found = await send<{ link?: string; code?: string }>({ type: "liGetCode", email, host, sinceMs: Date.now() - 60_000 });
      if (found?.link && REGISTRABLE(new URL(found.link).hostname) === REGISTRABLE(host)) {
        location.assign(found.link);
        return "ACTED";
      }
    }
    return "ACTED";
  }

  // 3) A password wall that also offers a code / link: take that way.
  if (used("alt") < 2) {
    const alt = clickables().find((el) => CODE_ALTERNATIVE.test(labelText(el)) && !/forgot/.test(labelText(el)));
    if (alt) {
      bump("alt");
      await say(send, `${host}: switching to sign-in by emailed code`);
      press(alt);
      await sleep(2_000);
      return "ACTED";
    }
  }

  return used("google") + used("email") + used("alt") + used("code") > 0 ? "GAVE_UP" : "NOTHING";
}
