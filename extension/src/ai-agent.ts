import { matchOption, setFieldValue, type AssistCandidate, type JobInfo } from "../../lib/automation/formEngine";
import type { StepAction, StepElement, StepPlan, StepSnapshot, ValueToken } from "../../lib/automation/stepDecider";
import { codeInputs, typeCode } from "./auto-login";
import { isPortalHost } from "./linkedin-shared";
import { mailtoAddress } from "./email-apply";
import { solveCaptchaOnPage } from "./captcha-solver";
import { captureOpen, clean, deepAll, press, say, sleep, visible, type Send } from "./linkedin-apply";

/**
 * The rescue. When the automation is about to leave an application ("no Apply button", "sign-in did not go through",
 * "this step was not accepted"), it first hands the AI a short summary of the page and of what it already did, and the AI
 * decides what to do next: create an account when the site says there is none, take the Continue-as-guest route, accept a
 * consent screen, fill the field that is blocking a step... The AI only names controls the extension sent and value tokens
 * from a fixed list (EMAIL, PASSWORD, EMAIL_CODE...), so it cannot click something unseen or invent personal data.
 * An application is left only when the AI says there is truly no way (closed job, a payment, ...) or the rescues are used up.
 */

export const RESCUE_BUDGET_MS = 15 * 60_000;
const MAX_RESCUES = 10;
const ROUNDS_PER_RESCUE = 4;
/** Things the automation never presses, whoever asks. */
const NEVER = /delete|deactivate|close (my )?account|unsubscribe|subscribe|newsletter|pay\b|purchase|buy\b|checkout|donate/i;

export interface AgentState {
  rescues: number;
  startedAt: number;
  trail: string[];
}

const stateKey = (jobId: string) => `cusAgent:${jobId}`;
export function loadAgentState(jobId: string): AgentState {
  try {
    const raw = sessionStorage.getItem(stateKey(jobId));
    const saved = raw ? (JSON.parse(raw) as AgentState) : null;
    // A retry of the same job much later starts with a fresh budget.
    if (saved && Date.now() - saved.startedAt < RESCUE_BUDGET_MS * 1.5) return saved;
  } catch {
    /* fall through to a fresh state */
  }
  return { rescues: 0, startedAt: Date.now(), trail: [] };
}
export function saveAgentState(jobId: string, state: AgentState) {
  try {
    sessionStorage.setItem(stateKey(jobId), JSON.stringify({ ...state, trail: state.trail.slice(-40) }));
  } catch {
    /* private mode: the state lives for this page only */
  }
}

const labelOf = (el: HTMLElement): string => {
  const input = el as HTMLInputElement;
  const fromLabels = Array.from(input.labels ?? []).map((l) => clean(l.textContent)).join(" ");
  const own = el.tagName === "INPUT" && /^(submit|button)$/.test(input.type) ? input.value : "";
  return clean(own || fromLabels || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent || input.name || input.id).slice(0, 80);
};

function kindOf(el: HTMLElement): StepElement["kind"] {
  const tag = el.tagName;
  if (tag === "SELECT") return "select";
  if (tag === "TEXTAREA") return "textarea";
  if (tag === "INPUT") {
    const t = (el as HTMLInputElement).type;
    if (t === "email") return "email";
    if (t === "password") return "password";
    if (t === "tel") return "tel";
    if (t === "checkbox") return "checkbox";
    if (t === "radio") return "radio";
    if (t === "file") return "file";
    if (/^(submit|button|image)$/.test(t)) return "button";
    return "text";
  }
  if (tag === "A" || el.getAttribute("role") === "link") return "link";
  return "button";
}

const CHAT = '[id*="chat" i], [class*="chat" i], [class*="chatbot" i], [class*="intercom" i], [aria-label*="chat" i]';
const zoneOf = (el: HTMLElement) => (el.closest(CHAT) ? "chat-widget" : el.closest('[role="dialog"], [aria-modal="true"]') ? "dialog" : el.closest("nav, header, [role=banner], [role=navigation]") ? "header" : el.closest("footer") ? "footer" : "main");

function alertsOnPage(): string[] {
  const found = deepAll<HTMLElement>('[role="alert"], [aria-live="assertive"], [class*="error" i], [class*="invalid" i], [class*="alert" i], [class*="warning" i], [id*="error" i], .help-block, [class*="message" i]')
    .filter((el) => visible(el) && clean(el.textContent).length > 3 && clean(el.textContent).length < 220)
    .map((el) => clean(el.textContent));
  return [...new Set(found)].slice(0, 6);
}

/** A real CAPTCHA challenge on screen (a tick-box or image widget, or a whole page that only asks to verify). Invisible ones and fields merely named "captcha" do not count. */
export const captchaVisible = () =>
  deepAll<HTMLElement>('iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="turnstile" i], iframe[title*="captcha" i], .g-recaptcha, .h-captcha, .cf-turnstile').some((el) => {
    const box = el.getBoundingClientRect();
    return visible(el) && box.width > 60 && box.height > 40 && !/size=invisible/i.test(el.getAttribute("src") ?? "") && !el.closest(".grecaptcha-badge");
  }) || ((document.body?.innerText.length ?? 0) < 1200 && /verify (that )?you('| a)re (a )?human|just a moment|checking your browser|i'?m not a robot/i.test(document.body?.innerText ?? ""));
const captchaSolvedNow = () => deepAll<HTMLTextAreaElement | HTMLInputElement>('[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]').some((el) => el.value.trim().length > 0);

/** The person has 30 seconds to tick a visible CAPTCHA. True if it was solved (or went away) in time. */
async function waitForCaptcha(send: Send, host: string): Promise<boolean> {
  if (await solveCaptchaOnPage(send, host)) return true;
  await say(send, `${host}: a CAPTCHA is showing. Tick it within 30 seconds, otherwise the next application starts`);
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    if (!captchaVisible() || captchaSolvedNow()) return true;
    await sleep(1_000);
  }
  return false;
}

function snapshot(stuckBecause: string, history: string[]) {
  const live = deepAll<HTMLElement>('a[href], button, [role="button"], [role="link"], input, select, textarea, [onclick]')
    .filter((el) => {
      if (!visible(el) || /^(hidden)$/.test((el as HTMLInputElement).type) || (el as HTMLInputElement).disabled) return false;
      // Captcha plumbing (response boxes, honeypots, 1px fields) is not a control the AI needs to see, and it was mistaken for a blocker.
      const box = el.getBoundingClientRect();
      const tag = `${(el as HTMLInputElement).name ?? ""} ${el.id} ${typeof el.className === "string" ? el.className : ""}`;
      return !(/recaptcha|honeypot|g-recaptcha|captcha-response/i.test(tag) || box.width < 4 || box.height < 4);
    })
    .slice(0, 160);
  const elements: StepElement[] = live.map((el, i) => {
    const kind = kindOf(el);
    const input = el as HTMLInputElement;
    return {
      i,
      kind,
      label: labelOf(el),
      href: kind === "link" ? (el as HTMLAnchorElement).href || undefined : undefined,
      required: input.required || el.getAttribute("aria-required") === "true" || undefined,
      filled: kind === "checkbox" || kind === "radio" ? input.checked : kind === "button" || kind === "link" ? undefined : !!input.value,
      options: kind === "select" ? Array.from((el as HTMLSelectElement).options).map((o) => clean(o.textContent)).filter(Boolean) : undefined,
      zone: zoneOf(el),
    };
  });
  const snap: StepSnapshot = { url: location.href, title: document.title, text: clean(document.body?.innerText).slice(0, 2200), alerts: alertsOnPage(), elements, history, stuckBecause, captcha: captchaVisible() ? "VISIBLE" : "none" };
  return { live, snap };
}

const pageSignature = () => `${location.href}|${clean(document.body?.innerText).slice(0, 300)}|${deepAll("input, select, textarea").filter(visible).length}`;

async function valueFor(token: ValueToken, candidate: AssistCandidate, send: Send, host: string, info: JobInfo, extra: Partial<Record<ValueToken, string>> = {}): Promise<string | null> {
  if (extra[token]) return extra[token] ?? null;
  const [first, ...rest] = candidate.name.trim().split(/\s+/);
  switch (token) {
    case "EMAIL":
      return candidate.email ?? null;
    case "FULL_NAME":
      return candidate.name;
    case "FIRST_NAME":
      return first ?? null;
    case "LAST_NAME":
      return rest.join(" ") || first || null;
    case "PHONE":
      return candidate.phone ?? null;
    case "LOCATION":
      return candidate.location ?? null;
    case "LINKEDIN_URL":
      return candidate.linkedinUrl ?? null;
    case "SEARCH_LOCATION":
    case "SEARCH_TITLE":
      return null; // only available when a caller supplies them (a job-search filter to set)
    case "PASSWORD": {
      // The server keeps one generated password per candidate and site, so a later sign-in on the same site can use it.
      const account = await send<{ password?: string; error?: string }>({ type: "liApplyAnswers", job: info, request: { action: "account", host } });
      return account?.password ?? null;
    }
    case "EMAIL_CODE": {
      if (!candidate.email) return null;
      const found = await send<{ code?: string }>({ type: "liGetCode", email: candidate.email, host, sinceMs: Date.now() - 4 * 60_000 });
      return found?.code ?? null;
    }
  }
}

/** Opens a link in this tab (a new-tab link would take the run to a tab it is not driving) or presses the control. */
function activate(el: HTMLElement) {
  const link = el.closest<HTMLAnchorElement>("a[href]");
  if (link && /^https?:/i.test(link.href) && link.target === "_blank") location.assign(link.href);
  else press(el);
}

async function perform(action: StepAction, live: HTMLElement[], ctx: { send: Send; candidate: AssistCandidate; info: JobInfo; host: string; extra?: Partial<Record<ValueToken, string>> }): Promise<string | null> {
  switch (action.do) {
    case "click": {
      const el = live[action.i];
      if (!el || !visible(el)) return null;
      const label = labelOf(el);
      if (NEVER.test(label)) return `refused to press "${label}"`;
      if (mailtoAddress(el)) return `left the mail link "${label}" alone (an email application is sent from Gmail instead)`;
      // On a job portal a button often opens the employer's site with window.open, which the browser blocks for a script's click:
      // the address is caught on the way out and opened as a tab of this run.
      if (isPortalHost(location.hostname) && !el.closest("a[href]")) {
        const opened = await captureOpen(() => press(el), 1_800);
        if (opened) {
          await ctx.send({ type: "liApplyExternal", url: opened });
          return `clicked "${label}" (the employer's application opened in a new tab)`;
        }
        return `clicked "${label}"`;
      }
      activate(el);
      return `clicked "${label}"`;
    }
    case "fill": {
      const el = live[action.i] as HTMLInputElement | HTMLTextAreaElement | undefined;
      if (!el) return null;
      const value = await valueFor(action.value, ctx.candidate, ctx.send, ctx.host, ctx.info, ctx.extra);
      if (!value) return `could not fill ${labelOf(el)}: no ${action.value} available`;
      if (action.value === "EMAIL_CODE" && (el as HTMLInputElement).maxLength === 1) {
        const boxes = codeInputs();
        if (boxes.length > 1) typeCode(boxes, value);
        else setFieldValue(el, value);
      } else setFieldValue(el, value);
      return `filled "${labelOf(el)}" with ${action.value === "PASSWORD" ? "a generated password" : action.value.toLowerCase()}`;
    }
    case "select": {
      const custom = live[action.i];
      if (custom && custom.tagName !== "SELECT") {
        // Not a real <select> (a styled dropdown built from boxes or an input): open it, read what it offers, press the matching option.
        press(custom);
        await sleep(800);
        const choices = deepAll<HTMLElement>('[role="option"], [role="listbox"] li, [role="menuitem"], ul[class*="menu" i] li, ul[class*="dropdown" i] li, div[class*="option" i]').filter((o) => visible(o) && clean(o.textContent).length > 0 && clean(o.textContent).length < 90);
        const texts = choices.map((o) => clean(o.textContent));
        const at = matchOption(action.option, texts);
        if (at === null) return `no option "${action.option}" in the dropdown "${labelOf(custom)}". It offers: ${texts.slice(0, 12).join(" | ") || "nothing readable"}`;
        press(choices[at]);
        await sleep(400);
        return `chose "${texts[at]}" in ${labelOf(custom)}`;
      }
      const el = live[action.i] as HTMLSelectElement | undefined;
      if (!el || el.tagName !== "SELECT") return null;
      const options = Array.from(el.options).map((o) => clean(o.textContent));
      const idx = matchOption(action.option, options);
      if (idx === null) return `no option "${action.option}" in ${labelOf(el)}`;
      el.selectedIndex = idx;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return `chose "${options[idx]}" in ${labelOf(el)}`;
    }
    case "check": {
      const el = live[action.i] as HTMLInputElement | undefined;
      if (!el) return null;
      if (!el.checked) press(el);
      return `ticked "${labelOf(el)}"`;
    }
    case "wait":
      await sleep(4_000);
      return "waited";
    case "back":
      history.back();
      return "went back";
    case "give_up":
      return null;
  }
}

export type RescueResult = { acted: true } | { acted: false; gaveUp?: string };

/** Asks the AI what to do about a stuck page and does it. `acted` means the page was worked on, so the caller should look at it again. */
export async function rescue(send: Send, candidate: AssistCandidate, info: JobInfo, state: AgentState, jobId: string, stuckBecause: string, extraValues: Partial<Record<ValueToken, string>> = {}): Promise<RescueResult> {
  const host = location.hostname;
  let didAnything = false;
  for (let round = 0; round < ROUNDS_PER_RESCUE; round++) {
    const { live, snap } = snapshot(stuckBecause, state.trail);
    await say(send, `${host}: stuck: ${stuckBecause.slice(0, 200)}. Asking the AI what to do`);
    const reply = await send<{ plan?: StepPlan; error?: string }>({ type: "liApplyAnswers", job: info, request: { action: "next", snapshot: snap, job: info } }).catch(() => null);
    const plan = reply?.plan;
    if (!plan) {
      await say(send, `${host}: the AI could not be reached${reply?.error ? ` (${reply.error.slice(0, 60)})` : ""}`, true);
      return { acted: didAnything };
    }
    await say(send, `${host}: AI: ${plan.understanding.slice(0, 120)}`, true);
    state.trail.push(`AI saw: ${plan.understanding.slice(0, 140)}`);

    const giveUp = plan.actions.find((a): a is Extract<StepAction, { do: "give_up" }> => a.do === "give_up");
    // A CAPTCHA is only waited for when one is really on screen, and for 30 seconds at most. A "captcha" the page does not show is ignored.
    if (captchaVisible() && (plan.actions.every((a) => a.do === "wait" || a.do === "give_up") || /captcha/i.test(giveUp?.reason ?? ""))) {
      if (await waitForCaptcha(send, host)) return { acted: true };
      return { acted: didAnything, gaveUp: "A CAPTCHA was not solved within 30 seconds, so this application was left and the next one started" };
    }
    if (giveUp && /captcha|human|robot/i.test(giveUp.reason) && !captchaVisible()) {
      state.trail.push("The AI thought a CAPTCHA blocked it, but none is on screen: ignored, carrying on without waiting");
      stuckBecause = `${stuckBecause}. (No CAPTCHA is on screen; carry on and press the form's Submit / Next.)`;
      if (plan.actions.length === 1) continue;
    }
    if (giveUp && plan.actions.length === 1) return { acted: didAnything, gaveUp: giveUp.reason };

    const before = pageSignature();
    let moved = false;
    for (const action of plan.actions) {
      if (action.do === "give_up") break;
      const startUrl = location.href;
      const did = await perform(action, live, { send, candidate, info, host, extra: extraValues });
      if (did) {
        state.trail.push(did);
        await say(send, `${host}: ${did}`);
        didAnything = true;
        // The employer's site is open in its own tab now: this page has done its part.
        if (did.includes("opened in a new tab")) {
          saveAgentState(jobId, state);
          return { acted: true };
        }
      }
      await sleep(900);
      // A click that changed the page invalidates the element indexes the rest of the plan refers to.
      if (location.href !== startUrl || (action.do === "click" && pageSignature() !== before)) {
        moved = true;
        break;
      }
    }
    await sleep(2_000);
    saveAgentState(jobId, state);
    if (!didAnything) return { acted: false, gaveUp: giveUp?.reason };
    if (moved) return { acted: true };
  }
  return { acted: didAnything };
}
