import { runJsonPanel } from "@/lib/adapters/multiProviderAdapter";
import type { PageSnapshot } from "@/lib/agent/decideStep";

/**
 * Before a job is skipped or counted as sent, the claim is put to several AI models at once. It only stands when most of them agree AND
 * can quote the words on the page that prove it, and the quote is looked up in the page's text here. A guess ("it was redirected, so it
 * must be done") has no such words, and the agent keeps working on the job.
 */

export type Claim = "applied" | "already_applied" | "not_available";
export interface EndingVerdict {
  final: boolean;
  reason: string;
  evidence?: string;
  /** What to try instead, when the claim does not stand. */
  next?: string;
}
export interface PanelAnswer {
  proven?: boolean;
  evidence?: string;
  reason?: string;
  next?: string;
}

const MEANING: Record<Claim, string> = {
  applied: "the application for this job HAS BEEN SENT (the page confirms that it was submitted or received)",
  already_applied: "this candidate ALREADY APPLIED for this very job earlier (the page says so about this job, not about another one in a list)",
  not_available: "this very job is CLOSED, expired, filled or removed (the page says so about this job, not about another one in a list)",
};

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Being sent on to the employer's site proves nothing about the application. */
const ONLY_REDIRECTED = /redirect|company('?s)? (web ?)?site|employer('?s)? (web ?)?site|external (web ?)?site/i;

/** Counts the models' answers. An answer only counts as proof when its quote is really on the page. */
export function judgePanel(answers: PanelAnswer[], pageText: string): EndingVerdict {
  const page = ` ${plain(pageText)} `;
  const proves = (a: PanelAnswer) => {
    const quote = plain(String(a.evidence ?? ""));
    return a.proven === true && quote.split(" ").length >= 2 && page.includes(` ${quote} `) && !ONLY_REDIRECTED.test(String(a.evidence));
  };
  const yes = answers.filter(proves);
  if (answers.length > 0 && yes.length > answers.length / 2) return { final: true, reason: String(yes[0].reason ?? "").slice(0, 200), evidence: String(yes[0].evidence).slice(0, 160) };
  const no = answers.find((a) => !proves(a));
  return { final: false, reason: String(no?.reason ?? "The page does not prove it").slice(0, 200), next: no?.next ? String(no.next).slice(0, 240) : undefined };
}

export async function confirmEnding(input: { snapshot: PageSnapshot; job?: { title?: string; company?: string }; claim: Claim; reason?: string; history?: string[] }): Promise<EndingVerdict | null> {
  const { snapshot: s } = input;
  const text = s.text.length > 12_000 ? `${s.text.slice(0, 9000)}\n[...]\n${s.text.slice(-3000)}` : s.text;
  const prompt = `A browser bot is applying for "${input.job?.title ?? "a job"}"${input.job?.company ? ` at ${input.job.company}` : ""} for a candidate. It is about to STOP working on this job because it believes that ${MEANING[input.claim]}. Its reason: "${(input.reason ?? "").slice(0, 240)}"

A wrong stop loses the candidate a real job, so check the claim strictly against the page below.
- "proven" is true ONLY when words on the page state it about THIS job. Copy those words exactly into "evidence".
- Being redirected to, or told to continue on, the company's website is NOT an application and does NOT mean the job is closed: proven is false.
- A list of other or recommended jobs, an empty page, a page still loading, an error, a missing button: proven is false.
- When it is false, say in "next" what the bot should try on this page (which button or link, by its words).

WHAT THE BOT DID: ${JSON.stringify((input.history ?? []).slice(-12))}
PAGE
url: ${s.url}
title: ${s.title}
buttons and links: ${JSON.stringify(s.elements.filter((e) => e.text).slice(0, 90).map((e) => e.text))}
text:
${text}

Return JSON only: {"proven":true|false,"evidence":"the exact words from the page, or empty","reason":"one short sentence for a recruiter","next":"what to try instead, or empty"}`;
  const answers = await runJsonPanel<PanelAnswer>(prompt);
  return answers.length ? judgePanel(answers.map((a) => a.data ?? {}), `${s.title}\n${s.text}`) : null;
}

/** Which of the titles on a careers page is the job from the portal's posting, or null. Every model asked must name the same one. */
export async function pickTitle(job: { title: string; company?: string; description?: string }, titles: string[]): Promise<string | null> {
  const list = titles.slice(0, 20).map((t) => t.slice(0, 120));
  if (!list.length) return null;
  const prompt = `A candidate is applying for this posting, found on a job portal:
${JSON.stringify({ title: job.title, company: job.company, description: job.description?.slice(0, 3000) })}
The company's own careers page lists openings under these titles: ${JSON.stringify(list)}
Which ONE is the same opening under another wording? Compare the technology, the seniority and the kind of role with the posting. A similar but separate opening is NOT the same (another technology, an internship against a regular job, another level). If you are not sure, answer null: applying to the wrong job is worse than not applying.
Return JSON only: {"title":"exactly one of the listed titles"|null,"reason":"short"}`;
  const picks = (await runJsonPanel<{ title?: string | null }>(prompt)).map((a) => list.find((t) => t === a.data?.title) ?? null);
  return picks.length > 0 && picks[0] !== null && picks.every((p) => p === picks[0]) ? picks[0] : null;
}
