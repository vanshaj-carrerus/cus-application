import type { ApplyOutcome } from "./linkedin-shared";
import { clean, deepAll, getMark, pause, postingText, removeMark, say, setMark, sleep, visible, type Send } from "./linkedin-apply";

/**
 * "Apply by email" jobs. When a posting says to send the resume to an address, nothing is clicked (a mailto: link opens whatever mail
 * program the computer has, often one the candidate does not use). Instead:
 *   1. the address is read from the page (a mailto link, or an address next to words like "send your resume to"),
 *   2. the server's AI writes the email from the candidate's resume and profile (kind, specific to the role, truthful),
 *   3. the extension opens the candidate's own Gmail in a new tab, checks it is the candidate's account, fills To / Subject / body,
 *      attaches the candidate's resume, presses Send and waits for Gmail's "Message sent",
 *   4. the result is reported like any other application.
 * One email per job: a marker is kept before sending, so a reloaded page never sends a second one.
 */

const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Addresses that are never a place to send an application. */
const NOT_FOR_APPLYING = /^(no-?reply|do-?not-?reply|donotreply|privacy|abuse|legal|webmaster|postmaster|press|media|investor|security|unsubscribe)@|@(example|domain|email|yourcompany|yourdomain|sentry|wixpress)\.|\.(png|jpg|jpeg|gif|svg|webp)$/i;
const HIRING_ADDRESS = /(^|[._-])(hr|career|careers|job|jobs|recruit|recruiter|recruitment|talent|hiring|resume|resumes|cv|apply|application|applications|people|staffing)([._-]|@|\d)/i;
/** Words near an address that say "this is where to send your application". */
const SEND_CUE = /(send|email|e-?mail|mail|forward|share|submit|drop|write)\b[^.\n]{0,90}\b(resume|cv|curriculum|profile|application|details|portfolio)|\b(resume|cv|profile|application)s?\b[^.\n]{0,90}\b(to|at|on|via)\b|apply\s*(by|via|through|on|at|to|with)\s*(e-?mail|mail|us)?|interested candidates|how to apply|contact (hr|us) (at|on)|reach (out )?(to us )?at/i;

interface Candidate {
  email: string;
  score: number;
}

const addressOfLink = (a: HTMLAnchorElement) => decodeURIComponent((a.getAttribute("href") ?? "").replace(/^mailto:/i, "").split("?")[0].split(",")[0]).trim().toLowerCase();

/** The address a mailto link points at, or null if the element is not (inside) one. */
export function mailtoAddress(el: Element | null): string | null {
  const a = el?.closest('a[href^="mailto:" i]') as HTMLAnchorElement | null | undefined;
  const address = a ? addressOfLink(a) : "";
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(address) ? address : null;
}

const zoneOf = (el: Element) => (el.closest("footer, [role=contentinfo]") ? "footer" : el.closest("header, nav, [role=banner], [role=navigation]") ? "header" : "main");

/** Every address on the page that could be where to send an application, best first. */
export function emailTargets(): Candidate[] {
  const found = new Map<string, number>();
  const add = (email: string, score: number) => {
    const key = email.toLowerCase();
    if (NOT_FOR_APPLYING.test(key)) return;
    found.set(key, Math.max(found.get(key) ?? -999, score));
  };

  // mailto links in the page (an "Apply now" button that is really a mailto, a "send resume" link, an address shown as a link).
  for (const a of deepAll<HTMLAnchorElement>('a[href^="mailto:" i]').filter(visible)) {
    const email = addressOfLink(a);
    if (!email) continue;
    const around = clean(a.closest("p, li, div, section")?.textContent).slice(0, 300);
    let score = 0;
    score += zoneOf(a) === "main" ? 30 : -30;
    if (HIRING_ADDRESS.test(email)) score += 35;
    if (/apply|resume|cv|send|mail|submit/i.test(clean(a.textContent))) score += 25;
    if (SEND_CUE.test(around)) score += 30;
    add(email, score);
  }

  // addresses written in the text, with words around them that say to send an application there.
  const text = `${clean(document.body?.innerText)}`.slice(0, 40_000);
  for (const m of text.matchAll(ADDRESS)) {
    const email = m[0];
    const at = m.index ?? 0;
    const around = text.slice(Math.max(0, at - 160), at + email.length + 60);
    let score = 0;
    if (SEND_CUE.test(around)) score += 45;
    if (HIRING_ADDRESS.test(email.toLowerCase())) score += 30;
    if (score > 0) add(email, score);
  }
  return [...found].map(([email, score]) => ({ email, score })).sort((a, b) => b.score - a.score);
}

/** The one address to apply to, or null when the page does not clearly ask for an email application. */
export function emailApplyTarget(): string | null {
  const best = emailTargets()[0];
  return best && best.score >= 45 ? best.email : null;
}

export interface EmailJob {
  id: string;
  title: string;
  company?: string;
  location?: string;
}

export type EmailResult = { outcome: Extract<ApplyOutcome, "APPLIED" | "FAILED" | "NEEDS_HUMAN">; reason: string };

/** Applies by email to `to`: writes it (AI), sends it from the candidate's Gmail with the resume attached. */
export async function applyByEmail(send: Send, job: EmailJob, to: string, posting = postingText()): Promise<EmailResult> {
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;
  const key = `mail:${job.id}`;
  // Kept for 30 days (it outlives the tab): the same job is never emailed twice in that time.
  const marker = await getMark(send, key);
  // A send that was started and never reported (the page reloaded in the middle): never send a second one.
  if (marker?.startsWith("sent:")) return { outcome: "APPLIED", reason: `Applied by email to ${marker.slice(5)}` };
  if (marker?.startsWith("sending:")) return { outcome: "NEEDS_HUMAN", reason: `Email application: an earlier attempt to email ${marker.slice(8)} did not finish. Check the candidate's Gmail Sent folder before retrying.` };

  await say(send, `${label}: this job is applied for by email (${to}). Writing the email`);
  const composed = await send<{ email?: { subject: string; body: string }; error?: string }>({
    type: "liApplyAnswers",
    job: { title: job.title, company: job.company ?? "", description: posting.slice(0, 5000), location: job.location ?? "" },
    request: { action: "composeEmail", to },
  });
  const email = composed?.email;
  if (!email?.subject || !email.body) return { outcome: "FAILED", reason: `Email application: the email could not be written (${(composed?.error ?? "no answer").slice(0, 80)})` };

  const resume = (await send<{ resume?: { name: string; mime: string; base64: string } | null }>({ type: "liApplyResume" }))?.resume;
  if (!resume) return { outcome: "FAILED", reason: "Email application: the candidate has no resume file to attach" };

  await say(send, `${label}: email ready ("${email.subject.slice(0, 70)}"). Sending it from the candidate's Gmail with ${resume.name} attached`);
  await pause(3_000, 6_000); // a person reads the email before pressing Send
  await setMark(send, key, `sending:${to}`);
  const sent = await send<{ ok?: boolean; maybeSent?: boolean; error?: string }>({ type: "liSendEmail", to, subject: email.subject, body: email.body, resume });
  if (sent?.ok) {
    await setMark(send, key, `sent:${to}`);
    await say(send, `${label}: email sent to ${to}`);
    return { outcome: "APPLIED", reason: `Applied by email to ${to}` };
  }
  if (sent?.maybeSent) return { outcome: "NEEDS_HUMAN", reason: `Email application: Send was pressed for ${to} but Gmail did not confirm it. Check the candidate's Sent folder before retrying.` };
  await removeMark(send, key); // a definite failure: nothing was sent, a later try may send
  return { outcome: "FAILED", reason: `Email application: ${(sent?.error ?? "Gmail did not respond").slice(0, 160)}` };
}

/** For a job page with no Apply button: if the posting asks for an email application, do it. Null when it does not. */
export async function emailApplyIfAsked(send: Send, job: EmailJob): Promise<EmailResult | null> {
  const to = emailApplyTarget();
  if (!to) return null;
  await sleep(300);
  return applyByEmail(send, job, to);
}
