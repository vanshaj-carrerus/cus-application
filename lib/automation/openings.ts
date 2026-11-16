import type { ICandidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";
import type { JobInfo } from "@/lib/automation/formEngine";
import { MIN_FIT_SCORE } from "@/lib/automation/jobFit";

/**
 * A company's careers page often lists many openings (Flutter, HR, marketing, full stack...), each with its own Apply button. The
 * automation must not press the first one it sees. The AI reads the page's text, lists the openings, scores each against the candidate's
 * resume (the job the run came for gets a head start: it is probably one of them), and names the one to apply to, if any scores well.
 */

export interface OpeningsVerdict {
  /** The page lists several openings. */
  multiple: boolean;
  openings: Array<{ title: string; score: number }>;
  /** The opening to apply to: the best score, and only when it is at least MIN_FIT_SCORE. */
  best: { title: string; score: number; reason: string } | null;
}

export async function assessOpenings(candidate: ICandidate, resumeText: string, job: JobInfo, pageText: string): Promise<OpeningsVerdict> {
  const dossier = await getDossier(candidate).catch(() => null);
  const prompt = `A job-application automation is on a company's careers web page. Decide whether the page lists SEVERAL different job openings, and which one (if any) the candidate should apply to.

1. List every distinct opening on the page by its title EXACTLY as written there (not the section headings, filters, or menu items). If the page shows only one job (its description and one Apply button), "multiple" is false.
2. Score each opening 0-100 for how well it fits the candidate's RESUME and facts: same field, the must-have skills, seniority and years within about 2 years, and the PLACE (the candidate wants ${candidate.preferredLocations?.length ? candidate.preferredLocations.join(" / ") : candidate.address?.city || candidate.location || "their own city"}; an opening in another city does not fit, remote does).
3. The automation came to this company for a job titled "${job.title}"${job.company ? ` at ${job.company}` : ""}. An opening that is that same job (same or nearly the same title) is very likely the right one: give it the benefit of the doubt on seniority, but never on a different field or place.
4. "best" is the single highest-scoring opening, or null when no opening scores ${MIN_FIT_SCORE} or more. Never pick an opening from another field (HR, marketing, sales, design, mobile development, DevOps...) just because it is the only one with an Apply button.

PAGE TEXT
${pageText.slice(0, 9000)}

CANDIDATE RESUME
${resumeText.slice(0, 5000) || "(no resume text on file)"}

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier))}

Return JSON only: {"multiple":true|false,"openings":[{"title":"...","score":N}],"best":{"title":"exactly as in the list","score":N,"reason":"one short sentence"}|null}`;

  const { data } = await runJsonPrompt<{ multiple?: boolean; openings?: Array<{ title?: string; score?: number }>; best?: { title?: string; score?: number; reason?: string } | null }>(prompt);
  const openings = (Array.isArray(data.openings) ? data.openings : [])
    .filter((o) => typeof o?.title === "string" && o.title.trim())
    .map((o) => ({ title: String(o.title).trim().slice(0, 140), score: Math.max(0, Math.min(100, Math.round(Number(o.score ?? 0)))) }));
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  // The chosen title must be one of the listed openings, and good enough.
  const listed = data.best?.title ? openings.find((o) => norm(o.title) === norm(String(data.best?.title))) : undefined;
  const best = listed && listed.score >= MIN_FIT_SCORE ? { title: listed.title, score: listed.score, reason: String(data.best?.reason ?? "").slice(0, 200) } : null;
  return { multiple: !!data.multiple && openings.length >= 2, openings, best };
}
