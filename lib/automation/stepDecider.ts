import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";

/**
 * The rescue: "the automation is stuck, what now?" (server only). The extension sends a compact description of where
 * it is, what it already did and why it stopped. The model answers with a short list of concrete actions, which the
 * extension performs (click this, fill that with a value token, ...). The model only ever names element indexes the
 * extension sent and value tokens from a fixed list, so it can neither click something unseen nor invent personal data.
 */

export interface StepElement {
  i: number;
  kind: "button" | "link" | "text" | "email" | "password" | "tel" | "select" | "checkbox" | "radio" | "textarea" | "file" | "other";
  label: string;
  href?: string;
  required?: boolean;
  filled?: boolean;
  options?: string[];
  zone?: string;
}

export interface StepSnapshot {
  url: string;
  title: string;
  text: string;
  /** Error / alert messages the page is showing right now ("We don't recognize this email"). */
  alerts: string[];
  elements: StepElement[];
  /** What the automation did on this job so far, oldest first. */
  history: string[];
  /** Why the automation stopped and asked. */
  stuckBecause: string;
  /** "VISIBLE" only when a real CAPTCHA challenge (tick box, image grid, "verify you are human") is on screen right now. */
  captcha?: "VISIBLE" | "none";
}

/** Values the model may ask for by name. The extension fills in the real value. */
export const VALUE_TOKENS = ["EMAIL", "PASSWORD", "EMAIL_CODE", "FULL_NAME", "FIRST_NAME", "LAST_NAME", "PHONE", "LOCATION", "LINKEDIN_URL", "SEARCH_LOCATION", "SEARCH_TITLE"] as const;
export type ValueToken = (typeof VALUE_TOKENS)[number];

export type StepAction =
  | { do: "click"; i: number }
  | { do: "fill"; i: number; value: ValueToken }
  | { do: "select"; i: number; option: string }
  | { do: "check"; i: number }
  | { do: "wait" }
  | { do: "back" }
  | { do: "give_up"; reason: string };

export interface StepPlan {
  understanding: string;
  actions: StepAction[];
}

export async function decideNextStep(snap: StepSnapshot, job: { title: string; company?: string }, candidate: { name: string; email?: string }, savedAccount = false, facts: Record<string, unknown> = {}): Promise<StepPlan> {
  const els = snap.elements.slice(0, 140).map((e) => ({ ...e, label: e.label.slice(0, 80), href: e.href?.slice(0, 100), options: e.options?.slice(0, 12) }));
  const history = snap.history.slice(-14).map((h) => `- ${h}`).join("\n") || "- nothing yet";
  const prompt = `You are the brain of a browser automation that applies to jobs on behalf of a candidate, with the candidate's full permission, in the candidate's own browser. The automation got STUCK and needs you to decide what to do next. Your job is to GET THE APPLICATION DONE, not to give up. Skipping an application is a last resort.

Job: "${job.title}"${job.company ? ` at ${job.company}` : ""}
Candidate: ${candidate.name}${candidate.email ? ` <${candidate.email}>` : ""}
Page: ${snap.url}  (title: ${snap.title})
Why the automation stopped: ${snap.stuckBecause}
Candidate facts (the ONLY data to use when a page asks you to choose something about the candidate, such as Fresher / Experienced, years of experience, notice period, preferred location, education): ${JSON.stringify(facts).slice(0, 1800)}
Saved login for this site: ${savedAccount ? "YES (an account the automation created earlier: sign in with EMAIL and PASSWORD)" : "no"}
What it already did on this job (oldest first):
${history}
CAPTCHA on screen right now: ${snap.captcha === "VISIBLE" ? "YES" : "NO"}
Messages the page is showing: ${JSON.stringify(snap.alerts)}
Visible text (trimmed):
"""
${snap.text.slice(0, 2200)}
"""
Page controls (i = index): ${JSON.stringify(els)}

You have the candidate's FULL permission to use any information from their profile, resume and email to finish this application, and to choose or select whatever the page needs. Be resourceful: if one route is blocked, take another.

What the automation CAN do, so never say a person is needed for these:
- Read emails: it opens the candidate's own Gmail, finds the newest verification code (OTP) or sign-in link and returns it. Whenever a page wants an emailed / texted-to-email code, fill the code box with EMAIL_CODE (if there is one box per digit, fill the first box; the extension spreads the digits) and press Submit / Verify. If the code was refused, click "resend email / code" first, then fill EMAIL_CODE again.
- Create accounts: it has the candidate's email, name, phone and a saved generated PASSWORD for each site.
- Sign in with Google, accept consent screens, dismiss pop-ups, follow links and fill forms.

If the reason above says a job-search filter must be set (a location or a title), do exactly that and nothing else: open the control that holds it, fill it with SEARCH_LOCATION or SEARCH_TITLE, choose the matching suggestion if a list appears, and confirm with the control's own Apply / Show results / Done button. Never open or apply to a job.

Think about what this page is and what a person would do next. Typical situations and the right move:
- Sign-in page that says the email is not recognised / has no account: click "Create an account" / "Sign up" / "Register", then fill the registration form COMPLETELY: every required field AND every optional field the candidate facts can answer, not only the contact ones. Text boxes: EMAIL, FIRST_NAME, FULL_NAME, LAST_NAME, PHONE, LOCATION, PASSWORD (and every confirm-password box). Choices (work status such as Fresher / Experienced, experience years and months, current location, notice period, job type, education, "I agree" / terms and privacy boxes, WhatsApp updates opt-in left as the form defaults): pick them from the candidate facts with "click", "select" or "check". A resume upload box is filled by the automation itself, so just continue. Registration often has several steps or pages: after each step press Continue / Next / Register and carry on until the account is created and the site shows the candidate signed in. Never leave a required (marked *) field empty and never tick marketing / newsletter boxes the candidate did not ask for.
- When a site offers BOTH a password and a one-time code / magic link for a NEW account (for example "Create Password" or "Use a one-time code"), ALWAYS choose the password: press "Create Password" / "Set password", fill every password box (including "confirm password") with PASSWORD, and submit. The password is saved on the candidate's profile together with the email so every later sign-in on that site works. Use the one-time code only when the site offers nothing else.
- Sign-in page for an account that exists: if "Saved login for this site" is YES, fill EMAIL and PASSWORD and press Sign in. Otherwise use "Continue with Google" or "email me a code / magic link" if offered.
- A page asking for a verification code that was emailed: fill the code box with EMAIL_CODE and press Verify / Continue.
- A job page with no obvious Apply button: look for apply links in any zone ("Apply on company website", "Start application", "Continue to application", "Apply as guest"), or the job's entry in a list.
- A pop-up, cookie wall, region / language picker, consent screen or intro step: accept or dismiss it so the flow continues. A pop-up that asks to update / set preferences ("You're all set to apply", "Update your preferences") is ALWAYS answered with Update / Save, never "Skip for now" / "Not now": skipped ones come back and block the application.
- A form step where a required field is empty or an error is shown: fill / select / tick what the page asks, then press the step's Next / Continue.
- Wrong page (search results, home page, another job): click the way back to this job.
Rules:
- You do NOT type literal personal data. For text fields use only these tokens: ${VALUE_TOKENS.join(", ")}. For selects give the visible option text; for checkboxes use "check".
- Never press: payment / purchase, delete or deactivate account, newsletter or marketing sign-ups, anything in a chat widget unless it is the only way.
- CAPTCHAs: a person ticks them, the automation never does. A CAPTCHA is only a blocker when "CAPTCHA on screen right now" is YES. When it is NO, there is NO captcha: hidden or invisible captcha fields, reCAPTCHA badges and inputs merely named "captcha" are NOT blockers, so ignore them and carry on (fill the rest, press Submit / Next). When it is YES, answer with a single "wait" (the automation then waits at most 30 seconds for the person and moves to the next job if it is not solved). Never give up because of a CAPTCHA yourself.
- Do not repeat something the history says already failed; try a different route.
- Give up ONLY if the job is closed / expired / not accepting applications, the page needs something that cannot exist (a payment, a government ID upload), or every sensible route has been tried. Then give a precise reason.
Return JSON only: {"understanding": "one or two sentences on what the page is and the plan", "actions": [up to 6 actions in order]} where an action is one of
{"do":"click","i":N} {"do":"fill","i":N,"value":"TOKEN"} {"do":"select","i":N,"option":"text"} {"do":"check","i":N} {"do":"wait"} {"do":"back"} {"do":"give_up","reason":"..."}`;

  const { data } = await runJsonPrompt<{ understanding?: string; actions?: Array<Record<string, unknown>> }>(prompt);
  const valid = new Set(snap.elements.map((e) => e.i));
  const actions: StepAction[] = [];
  for (const a of Array.isArray(data.actions) ? data.actions.slice(0, 6) : []) {
    const i = Number(a.i);
    switch (a.do) {
      case "click":
      case "check":
        if (valid.has(i)) actions.push({ do: a.do, i });
        break;
      case "fill":
        if (valid.has(i) && (VALUE_TOKENS as readonly string[]).includes(String(a.value))) actions.push({ do: "fill", i, value: a.value as ValueToken });
        break;
      case "select":
        if (valid.has(i) && typeof a.option === "string") actions.push({ do: "select", i, option: a.option.slice(0, 80) });
        break;
      case "wait":
      case "back":
        actions.push({ do: a.do });
        break;
      case "give_up":
        actions.push({ do: "give_up", reason: String(a.reason ?? "").slice(0, 240) });
        break;
    }
  }
  return { understanding: String(data.understanding ?? "").slice(0, 300), actions };
}

/** The AI picks which of a short list of options (suggestions in a search box, say) is the one the candidate means. Returns the option's index, or null when none fits. */
export async function chooseOption(question: string, options: string[], facts: Record<string, unknown>): Promise<number | null> {
  const prompt = `An automation applying for jobs for a candidate must pick ONE option from a list shown on a web page.

Task: ${question}
Candidate facts: ${JSON.stringify(facts)}
Options (index: text):
${options.map((o, i) => `${i}: ${o}`).join("\n")}

Pick the option that is exactly the place / value the task asks for. Prefer the option that names the same city, state AND country as the candidate; prefer a specific city over a wide "Greater ... Area" or a country-wide option; never pick a recent-searches option for a different place. If no option matches, answer null.
Return JSON only: {"index": number | null}`;
  const { data } = await runJsonPrompt<{ index?: number | null }>(prompt);
  const i = Number(data?.index);
  return Number.isInteger(i) && i >= 0 && i < options.length ? i : null;
}
