import { clean, deepAll, pause, visible } from "./dom";

/**
 * "Apply by email" jobs: a posting that has no application form and only says to send the resume to an address.
 * Nothing is clicked (a mailto: link opens whatever mail program the computer has). Instead the address is read from the page, the server's AI
 * writes the email from the candidate's resume and profile, and the background worker sends it from the candidate's own Gmail with the resume
 * attached. One email per job: a marker is kept before sending, so a reload never sends a second one.
 */

const ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Addresses that are never a place to send an application. */
const NOT_FOR_APPLYING = /^(no-?reply|do-?not-?reply|donotreply|privacy|abuse|legal|webmaster|postmaster|press|media|investor|security|unsubscribe)@|@(example|domain|email|yourcompany|yourdomain|sentry|wixpress)\.|\.(png|jpg|jpeg|gif|svg|webp)$/i;
const HIRING_ADDRESS = /(^|[._-])(hr|career|careers|job|jobs|recruit|recruiter|recruitment|talent|hiring|resume|resumes|cv|apply|application|applications|people|staffing)([._-]|@|\d)/i;
/** Words near an address that say "this is where to send your application". */
const SEND_CUE = /(send|email|e-?mail|mail|forward|share|submit|drop|write)\b[^.\n]{0,90}\b(resume|cv|curriculum|profile|application|details|portfolio)|\b(resume|cv|profile|application)s?\b[^.\n]{0,90}\b(to|at|on|via)\b|apply\s*(by|via|through|on|at|to|with)\s*(e-?mail|mail|us)?|interested candidates|how to apply|contact (hr|us) (at|on)|reach (out )?(to us )?at/i;

const addressOfLink = (a: HTMLAnchorElement) => decodeURIComponent((a.getAttribute("href") ?? "").replace(/^mailto:/i, "").split("?")[0].split(",")[0]).trim().toLowerCase();

/** The address a mailto link points at, or null if the element is not (inside) one. */
export function mailtoAddress(el: Element | null): string | null {
  const a = el?.closest('a[href^="mailto:" i]') as HTMLAnchorElement | null | undefined;
  const address = a ? addressOfLink(a) : "";
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(address) ? address : null;
}

const zoneOf = (el: Element) => (el.closest("footer, [role=contentinfo]") ? "footer" : el.closest("header, nav, [role=banner], [role=navigation]") ? "header" : "main");

/** Every address on the page that could be where to send an application, best first. */
export function emailTargets(): Array<{ email: string; score: number }> {
  const found = new Map<string, number>();
  const add = (email: string, score: number) => {
    const key = email.toLowerCase();
    if (NOT_FOR_APPLYING.test(key)) return;
    found.set(key, Math.max(found.get(key) ?? -999, score));
  };
  for (const a of deepAll<HTMLAnchorElement>('a[href^="mailto:" i]').filter(visible)) {
    const email = addressOfLink(a);
    if (!email) continue;
    const around = clean(a.closest("p, li, div, section")?.textContent).slice(0, 300);
    let score = zoneOf(a) === "main" ? 30 : -30;
    if (HIRING_ADDRESS.test(email)) score += 35;
    if (/apply|resume|cv|send|mail|submit/i.test(clean(a.textContent))) score += 25;
    if (SEND_CUE.test(around)) score += 30;
    add(email, score);
  }
  const text = clean(document.body?.innerText).slice(0, 40_000);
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

/** The one address to apply to, or null. `minScore` is lowered when the AI has already said the page offers nothing else. */
export function emailApplyTarget(minScore = 45): string | null {
  const best = emailTargets()[0];
  return best && best.score >= minScore ? best.email : null;
}

export const looksLikeAddress = (s: unknown): s is string => typeof s === "string" && /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(s.trim()) && !NOT_FOR_APPLYING.test(s.trim());

type Send = <T = unknown>(message: Record<string, unknown>) => Promise<T | null>;

export type EmailResult = { outcome: "APPLIED" | "FAILED" | "NEEDS_HUMAN"; reason: string };

/** Writes the email (AI) and sends it from the candidate's Gmail with the resume attached. `approve` (supervised runs) may stop it before it is sent. */
export async function applyByEmail<R>(send: Send, note: (text: string) => Promise<void>, job: { id: string; title: string; company?: string; location?: string }, to: string, posting: string, approve?: (email: { subject: string; body: string; attachment: string }) => Promise<R | null>): Promise<EmailResult | R> {
  const label = `${job.title}${job.company ? ` at ${job.company}` : ""}`;
  await note(`${label}: this job is applied for by email (${to}). Writing the email`);
  const composed = await send<{ email?: { subject: string; body: string }; error?: string }>({ type: "agent:composeEmail", to, job: { title: job.title, company: job.company ?? "", description: posting.slice(0, 5000), location: job.location ?? "" } });
  const email = composed?.email;
  if (!email?.subject || !email.body) return { outcome: "FAILED", reason: `Email application: the email could not be written (${(composed?.error ?? "no answer").slice(0, 80)})` };

  const resume = (await send<{ resume?: { name: string; mime: string; base64: string } | null }>({ type: "agent:resume" }))?.resume;
  if (!resume) return { outcome: "FAILED", reason: "Email application: the candidate has no resume file to attach" };

  const stopped = await approve?.({ subject: email.subject, body: email.body, attachment: resume.name });
  if (stopped) return stopped;
  await note(`${label}: email ready ("${email.subject.slice(0, 70)}"). Sending it from the candidate's Gmail with ${resume.name} attached`);
  await pause(2_500, 5_000); // a person reads the email before pressing Send
  const sent = await send<{ ok?: boolean; already?: boolean; unfinished?: boolean; maybeSent?: boolean; error?: string }>({ type: "agent:sendmail", key: job.id || job.title, to, subject: email.subject, body: email.body, resume });
  if (sent?.ok) {
    await note(`${label}: email sent to ${to}`);
    return { outcome: "APPLIED", reason: `Applied by email to ${to}` };
  }
  if (sent?.unfinished) return { outcome: "NEEDS_HUMAN", reason: `Email application: an earlier attempt to email ${to} did not finish. Check the candidate's Gmail Sent folder before retrying.` };
  if (sent?.maybeSent) return { outcome: "NEEDS_HUMAN", reason: `Email application: Send was pressed for ${to} but Gmail did not confirm it. Check the candidate's Sent folder before retrying.` };
  return { outcome: "FAILED", reason: `Email application: ${(sent?.error ?? "Gmail did not respond").slice(0, 160)}` };
}
