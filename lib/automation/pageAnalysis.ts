import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";

/**
 * The AI half of "how do I get into this application?" (server only). The extension sends a compact description of a
 * job page (its text and every clickable element); the model says what the page is and which element to press.
 * The extension only ever presses an element index it sent, so the model cannot make it click anything else.
 */

export interface PageElement {
  i: number;
  tag: string;
  text: string;
  href?: string;
  /** Where it sits: "main", "header", "footer", "chat-widget", "dialog". */
  zone?: string;
}

export interface PageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
  /** Indexes already pressed on this page without the page changing. */
  tried?: number[];
}

export interface PageVerdict {
  state: "apply_entry" | "form" | "login_required" | "closed" | "already_applied" | "confirmation" | "unknown";
  /** Element indexes to press, best first. */
  click: number[];
  reason: string;
}

const STATES = new Set(["apply_entry", "form", "login_required", "closed", "already_applied", "confirmation", "unknown"]);

export async function analysePage(page: PageSnapshot, job: { title: string; company?: string }): Promise<PageVerdict> {
  const elements = page.elements.slice(0, 120).map((e) => ({ ...e, text: e.text.slice(0, 80), href: e.href?.slice(0, 120) }));
  const prompt = `You help an automation that applies to jobs for a candidate. It is on a web page and must find out how to start the application.

Job: "${job.title}"${job.company ? ` at ${job.company}` : ""}
Page URL: ${page.url}
Page title: ${page.title}
Visible page text (trimmed):
"""
${page.text.slice(0, 2500)}
"""
Clickable elements (i = index, zone = where on the page it sits):
${JSON.stringify(elements)}
Indexes already pressed on this page with no change: ${JSON.stringify(page.tried ?? [])}

Decide what this page is:
- "apply_entry": a job page with a button or link that starts or opens the application (Apply, Apply now, Apply for this job, Start application, Easy apply, I'm interested, "Apply on company site", etc.).
- "form": the application form itself is already on the page.
- "login_required": the page needs a sign-in or account before anything else.
- "closed": the job is closed, expired, filled or no longer accepting applications.
- "already_applied": the page says the candidate already applied.
- "confirmation": the application was already received.
- "unknown": none of the above.

Rules for "click": list up to 4 element indexes to press, best first, for "apply_entry" (and for "login_required" only if there is a "continue as guest" / "apply without account" style option). Pick the job's own main Apply control, which may be a link with an apply-like href (apply, application, careers/job/.../apply) even if its text is odd. When a sign-up page offers a password option ("Create Password") and a one-time code, "Create Password" is the one to pick. Never pick elements in zone "chat-widget" unless nothing else exists, never pick sign-in/register, save, share, alert, filter, search, language or navigation items, and never pick an index already pressed. Otherwise "click" is [].

Reply with JSON only: {"state": "...", "click": [numbers], "reason": "one short sentence"}`;

  const { data } = await runJsonPrompt<Partial<PageVerdict>>(prompt);
  const valid = new Set(page.elements.map((e) => e.i));
  return {
    state: STATES.has(String(data.state)) ? (data.state as PageVerdict["state"]) : "unknown",
    click: (Array.isArray(data.click) ? data.click : []).map(Number).filter((n) => valid.has(n)).slice(0, 4),
    reason: typeof data.reason === "string" ? data.reason.slice(0, 200) : "",
  };
}
