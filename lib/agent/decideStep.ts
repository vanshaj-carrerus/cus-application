import { Candidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { findAccount } from "@/lib/automation/siteAccounts";

/**
 * The agent's eyes. When the page's own buttons and forms give the extension no way forward, it sends what the page shows (its
 * clickable and fillable elements, numbered, and its visible text) and the AI says where to go next: which element to click, what to
 * type, whether the application is finished, or whether a person is needed. The extension then does exactly that.
 */

export interface PageElement {
  i: number;
  tag: string;
  type?: string;
  role?: string;
  text?: string;
  label?: string;
  value?: string;
  placeholder?: string;
  options?: string[];
  checked?: boolean;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  href?: string;
}

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
  dialog?: boolean;
}

export type AgentOp =
  | { op: "click"; i: number }
  | { op: "type"; i: number; value: string }
  | { op: "select"; i: number; value: string }
  | { op: "check"; i: number; checked: boolean }
  | { op: "upload_resume"; i: number }
  | { op: "goto"; url: string }
  | { op: "email_link" }
  | { op: "scroll" }
  | { op: "wait" };

export interface AgentStep {
  status: "continue" | "done" | "already_applied" | "not_available" | "needs_human" | "give_up" | "email_apply";
  reason: string;
  /** For "email_apply": the address the application is sent to. */
  to?: string;
  actions: AgentOp[];
}

const STATUSES = ["continue", "done", "already_applied", "not_available", "needs_human", "give_up", "email_apply"] as const;

export async function decideStep(candidateId: string, input: { snapshot: PageSnapshot; job?: { title?: string; company?: string }; portal?: string; history?: string[]; hint?: string }): Promise<AgentStep> {
  const candidate = await Candidate.findById(candidateId).select("name email phone address location linkedinUrl");
  const snap = input.snapshot;
  let host = "";
  try {
    host = new URL(snap.url).hostname;
  } catch {
    /* no address */
  }
  const saved = host ? await findAccount(candidateId, host).catch(() => null) : null;
  const signInRule = saved
    ? `This site ALREADY has a saved login for the candidate (${saved.email}): SIGN IN with {{EMAIL}} and {{PASSWORD}}. If the site says the password is wrong, use its "forgot / reset password" or "email me a code" option instead of retrying.`
    : `This site has NO saved login yet: CREATE AN ACCOUNT ("Sign up", "Create account", "Register", "New user") with {{EMAIL}} and {{PASSWORD}} (type {{PASSWORD}} into every password and confirm-password box) and fill the name and phone boxes with the special values. If the site says an account with this email already exists, switch to signing in / "forgot password" / "email me a code".`;
  const prompt = `You are the eyes of a browser bot that applies to jobs for a candidate. Look at the page and say what to do next to move the application forward. The bot can only do what you list: click an element, type into one, choose an option, tick a box, upload the candidate's resume, open an address, scroll, or wait.

GOAL: submit a job application for "${input.job?.title ?? "this job"}"${input.job?.company ? ` at ${input.job.company}` : ""}${input.portal ? ` (found on ${input.portal})` : ""}.${input.hint ? `\nNOTE FROM THE BOT: ${input.hint}` : ""}

WHAT TO DO
- On a job page: click the button that starts applying ("Easy Apply", "Apply", "Apply now", "Apply on company site"...). Prefer the page's own apply button over saved/share/alert buttons.
- On an application form: fill what is empty or wrong, then click the button that goes on (Next, Continue, Review, Submit application). When a step is blocked by an error, fix the field the error names.
- ONLY THE GOAL JOB. Never open, fill in or submit an application for any other job, however similar the work or however good the candidate is for it. An internship is not the regular job, and another technology is another job ("DotNet Intern" is NOT "Full Stack Developer").
- On a company's careers page that lists many jobs, each job card has its own "Apply": use the one in the card titled like the goal. If the goal is not shown, look for it (search box, filters, "View all openings", next page). If the site does not have it, answer "give_up" and name the jobs it does have. If a form or pop-up says it is for another job ("Apply for ..."), close it and do not fill it in.
- A "Contact us" / enquiry / newsletter form is not an application: leave it alone.
- When a site wants an account, see SIGN-IN below.
- Cookie banners and pop-ups that block the page: close or accept them first.
- status "done": the page says the application was submitted/received (e.g. "Thank you for applying", "application submitted"). status "already_applied": the page says, in its own words, that THIS candidate already applied for THIS job. status "not_available": the page says, in its own words, that THIS job is closed, expired or removed.
- BEING SENT TO THE COMPANY'S SITE IS NOT APPLYING. A portal's page that says "you were redirected to the company's website", "Apply Confirmation" or "complete your application on the company site" means NOTHING has been sent yet and the job is open: never "done", "already_applied" or "not_available". Go to the company's site (a link on the page, or the job's own page and its "Apply on company site" again).
- Never guess an ending. An empty or odd page, a list of other jobs, or an error is not proof that a job is closed. status "needs_human": ONLY a CAPTCHA / "verify you are human" / image puzzle, an SMS code sent to a phone, or a sign-in that already failed with the saved login. A sign-in or sign-up wall is NOT needs_human: the bot handles it, see SIGN-IN. status "email_apply": the posting has NO online application (no Apply button, no form, no link to one) and only says to send a resume / CV / application to an email address: put that address in "to". The bot then writes and sends the email from the candidate's Gmail with the resume attached, so use this INSTEAD of give_up whenever such an address is on the page. status "give_up": ONLY when no route to an application is left on this page (no apply button, no link to the employer's careers site, no address to apply to). Give up is never the first answer: try another button, a link, another section or an address first. The bot reopens the job's own page and scans again before it stops. Otherwise "continue" with the actions.
- Never click "Delete", "Withdraw", "Sign out", "Report", "Save job" or "Share". Never submit a form that is not a job application.

SIGN-IN (the bot has the candidate's email inbox and keeps one login per site; you never see or invent a password)
- Special values for "type" actions; the bot swaps in the real value: {{EMAIL}} (the candidate's email), {{PASSWORD}} (this site's saved password; a new random one is created and saved if there is none), {{EMAIL_CODE}} (the newest verification / one-time code from the candidate's inbox), {{FIRST_NAME}}, {{LAST_NAME}}, {{FULL_NAME}}, {{PHONE}}. ALWAYS use these for the email, password, name, phone and code boxes of a sign-in or sign-up.
- ${signInRule}
- Prefer email + password (or "email me a code") when the page offers it, and "Apply as guest" when the form is short. When the ONLY ways in are social buttons, CLICK "Continue with Google" (or "Sign in with Google"; else "Sign in with LinkedIn"): the bot itself picks the candidate's Google account in the chooser and approves the basic sign-in. A page that offers only a social login is NOT a reason to give up or ask for a person. Never use Facebook or Apple.
- Tick the box that accepts terms / privacy when it is needed to create the account. Leave marketing / newsletter boxes unticked.
- When the page says a verification code was sent to the email: type {{EMAIL_CODE}} into the code box (one box, or one box per digit: put the special value in the first box only), then click Verify / Continue. When it says a verification LINK was emailed, use {"op":"email_link"}: the bot opens the link from the inbox.
- Signing in is only a means: once in, go back to applying for the job (click Apply again, or use the job link).
- Give 1 to 8 actions, in order, for this page only. Elements are referred to by their number "i". Values to type come from the candidate below or from the page.
${(input.history?.length ?? 0) > 0 ? `\nWHAT WAS ALREADY TRIED (do not repeat what did not work; try something different):\n${input.history!.slice(-12).map((h) => `- ${h}`).join("\n")}\n` : ""}
CANDIDATE: ${JSON.stringify({ name: candidate?.name, email: candidate?.email, phone: candidate?.phone, city: candidate?.address?.city, state: candidate?.address?.state, country: candidate?.address?.country, linkedin: candidate?.linkedinUrl })}

PAGE
url: ${snap.url}
title: ${snap.title}
${snap.dialog ? "(a pop-up window is open on top of the page; only its elements are listed)\n" : ""}visible text:
${snap.text.length > 9000 ? `${snap.text.slice(0, 6500)}\n[...]\n${snap.text.slice(-2500)}` : snap.text}

ELEMENTS
${JSON.stringify(snap.elements.slice(0, 220))}

Return JSON only: {"status":"continue|done|already_applied|not_available|needs_human|give_up|email_apply","reason":"one short sentence","to":"address, only for email_apply","actions":[{"op":"click","i":N},{"op":"type","i":N,"value":"..."},{"op":"select","i":N,"value":"option text"},{"op":"check","i":N,"checked":true},{"op":"upload_resume","i":N},{"op":"goto","url":"https://..."},{"op":"email_link"},{"op":"scroll"},{"op":"wait"}]}`;

  // Once the ordinary look at the page did not get the job on, the stronger model takes over.
  const ask = () => runJsonPrompt<{ status?: string; reason?: string; to?: string; actions?: Array<Record<string, unknown>> }>(prompt, { strong: !!input.hint });
  const { data } = await ask().catch(() => ask());
  const status = (STATUSES as readonly string[]).includes(String(data?.status)) ? (data!.status as AgentStep["status"]) : "continue";
  const valid = new Set(snap.elements.map((e) => e.i));
  const actions: AgentOp[] = [];
  for (const a of Array.isArray(data?.actions) ? data.actions.slice(0, 8) : []) {
    const i = Number(a.i);
    switch (a.op) {
      case "click":
      case "upload_resume":
        if (valid.has(i)) actions.push({ op: a.op, i });
        break;
      case "type":
      case "select":
        if (valid.has(i) && a.value !== undefined) actions.push({ op: a.op, i, value: String(a.value).slice(0, 2000) });
        break;
      case "check":
        if (valid.has(i)) actions.push({ op: "check", i, checked: a.checked !== false });
        break;
      case "goto":
        if (typeof a.url === "string" && /^https?:\/\//i.test(a.url)) actions.push({ op: "goto", url: a.url });
        break;
      case "email_link":
      case "scroll":
      case "wait":
        actions.push({ op: a.op });
        break;
    }
  }
  const to = typeof data?.to === "string" && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(data.to.trim()) ? data.to.trim().toLowerCase() : undefined;
  return { status: status === "email_apply" && !to ? "give_up" : status, reason: String(data?.reason ?? "").slice(0, 240), actions, to };
}
