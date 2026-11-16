import type { ICandidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";

/**
 * Before a form question is put in front of the candidate ("13 questions waiting for an answer"), it is checked:
 *   ignore  the page's own machinery, not a question about the candidate: one-time-code boxes, CAPTCHA, chat widgets,
 *           search boxes, passwords, newsletter / marketing opt-ins, field-format hints ("e.g. 15"), per-site account chores
 *   answer  the candidate's record already answers it (name, email, years, degree, links...): saved so nobody is asked
 *   ask     a real question only the candidate can settle: their preferences, salary, notice period, authorization, relocation...
 */

export type Verdict = "ignore" | "answer" | "ask";
export interface Triaged<Q> {
  q: Q;
  verdict: Verdict;
  answer?: string;
}

/** Obvious page machinery, caught without spending an AI call. */
const JUNK =
  /otp|one[- ]time|verification code|security code|\bcaptcha\b|recaptcha|character \d|digit \d|type your message|your message here|message here|ask (us )?anything|search\b|newsletter|subscribe|marketing|\bpassword\b|confirm password|cookie|^e\.?g\.?\s|save (this|my) response|unlock 1-?click|1-?click apply|remember me|keep me signed|chat\b/i;

export function junkVerdict(label: string): { verdict: Verdict } {
  return { verdict: JUNK.test(label) ? "ignore" : "ask" };
}

export async function triageQuestions<Q extends { label: string; options?: string[]; required?: boolean }>(candidate: ICandidate, questions: Q[]): Promise<Array<Triaged<Q>>> {
  const out: Array<Triaged<Q>> = questions.map((q) => ({ q, ...junkVerdict(q.label) }));
  const open = out.map((t, idx) => ({ t, idx })).filter(({ t }) => t.verdict === "ask");
  if (open.length === 0) return out;

  const dossier = await getDossier(candidate).catch(() => null);
  const prompt = `A job-application automation met these form fields while applying for a candidate. Decide for each whether it belongs in the candidate's "questions waiting for an answer" list.

Verdicts:
- "ignore": NOT a question about the candidate. Page machinery or noise: one-time-code / OTP boxes, CAPTCHA, chat or message boxes, search boxes, passwords, "save this response", newsletter / marketing / alert sign-ups, format hints like "e.g. 15", account chores of one website, cookie / consent toggles, upload buttons for files the automation attaches itself, and questions that belong to ONE job or employer rather than being a lasting fact about the candidate ("are you based out of <that city>", "is your primary database <that tool>", "comfortable commuting to this job's location", "are you open to <this company's> terms"): answering them once would not help the next form.
- "answer": the CANDIDATE FACTS already answer it clearly (name, email, phone, address parts, current employer, years of experience, degree, skills, links...). Put the exact answer in "answer" (for choice fields it must be one of the options, copied exactly).
- "ask": a genuine question only the candidate can settle and that the facts do not answer: personal preferences, salary expectation, notice period, work authorization / visa, relocation, willingness to travel, availability, referrals, and similar.

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier))}

FIELDS
${JSON.stringify(open.map(({ t, idx }) => ({ id: idx, question: t.q.label.slice(0, 300), options: t.q.options?.slice(0, 20), required: !!t.q.required })))}

Return JSON only: {"verdicts":[{"id":N,"verdict":"ignore|answer|ask","answer":"only for answer"}]}`;

  try {
    const { data } = await runJsonPrompt<{ verdicts?: Array<{ id: number; verdict: string; answer?: unknown }> }>(prompt);
    for (const v of Array.isArray(data.verdicts) ? data.verdicts : []) {
      const target = out[Number(v.id)];
      if (!target || target.verdict !== "ask") continue;
      if (v.verdict === "ignore") target.verdict = "ignore";
      else if (v.verdict === "answer" && typeof v.answer === "string" && v.answer.trim()) {
        const options = target.q.options;
        // A choice answer has to be one of the options, else it is not trusted and the candidate is asked.
        if (options?.length && !options.some((o) => o.trim().toLowerCase() === String(v.answer).trim().toLowerCase())) continue;
        target.verdict = "answer";
        target.answer = String(v.answer).trim().slice(0, 1000);
      }
    }
  } catch (err) {
    console.warn("question triage: AI unavailable, asking about everything that is not obvious noise:", err);
  }
  return out;
}
