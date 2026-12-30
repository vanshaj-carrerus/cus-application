import type { ICandidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";
import type { JobInfo } from "@/lib/automation/formEngine";

/**
 * Before an application is started, the AI compares the candidate's resume with the job's description and requirements. Only a job the
 * resume genuinely fits is applied to; the rest are left alone without a draft or a failure.
 */

/** Scores below this are "does not fit". */
export const MIN_FIT_SCORE = 60;

export interface FitVerdict {
  fit: boolean;
  score: number;
  reason: string;
  missing?: string[];
}

/** The auto-apply agent's bar: it already shortlisted the job, so only a plainly wrong one is turned away here. */
export const AGENT_MIN_FIT_SCORE = 40;

export async function assessFit(candidate: ICandidate, resumeText: string, job: JobInfo & { location?: string }, options: { minScore?: number } = {}): Promise<FitVerdict> {
  const minScore = options.minScore ?? MIN_FIT_SCORE;
  const description = (job.description ?? "").trim();
  const dossier = await getDossier(candidate).catch(() => null);
  const prompt = `You decide whether a candidate should apply for a job. Compare the candidate's RESUME (and profile facts) with the JOB's description and requirements.

A job FITS when the candidate could credibly be considered for it:
- the role is in the same field as the candidate's experience (a full-stack / MERN developer fits software-engineering roles that use their stack; they do not fit sales, support, QA-only, data-science-only, DevOps-only, design, or a role whose main requirement is a different technology stack),
- most of the MUST-HAVE skills and technologies in the posting appear in the resume or are clearly adjacent to it,
- the seniority and the years of experience asked for are within about 2 years of what the resume shows (a "principal / 10+ years" role does not fit 3 years of experience; a clearly junior internship does not fit a lead),
- the PLACE fits (see PLACE below),
- nothing in the posting rules the candidate out (a required certification or language they do not have, a work-authorization demand they do not meet).
Nice-to-have skills that are missing are fine. Judge by substance, not by keywords alone. When the description is missing or too short to judge, decide from the title and company with the same standard, and say fit only if the title is clearly in the candidate's field.

PLACE: the candidate wants to work in the places listed under CANDIDATE PLACE (their preferred locations, else the city they live in). A job FITS the place when it is in that city or its metropolitan area (for Ahmedabad: Gandhinagar, Sanand, Changodar, Bopal, Sarkhej...), or when it is fully remote (unless the candidate's remote preference is ONSITE). A job whose on-site or hybrid place is another city (Jaipur, Coimbatore, Bengaluru, Pune, Mumbai, Delhi, Hyderabad, Vadodara, Surat... when the candidate wants Ahmedabad) does NOT fit: give it a score of 30 or less and fit false, however good the skills match, and say so in the reason (the candidate's willingness to relocate does not change this). A job with no readable place is not penalised. Read the place from the JOB's "place" field and from the description (an address, "office in ...", "relocate to ...").

${minScore < MIN_FIT_SCORE ? "Be GENEROUS: a role that is below the candidate's level (a junior or mid-level title for an experienced developer), or that asks for a few more years than the resume shows (up to 3 more), still fits when the stack matches. A missing place is never a reason to reject. Reject only when the main technology or field is different, or the place is another city.\n" : ""}Score 0-100 (100 = ideal). Say "fit": true only when the score is ${minScore} or more.

JOB
${JSON.stringify({ title: job.title, company: job.company, place: job.location })}
${description ? `DESCRIPTION AND REQUIREMENTS\n${description.slice(0, 7000)}` : "(no description was readable)"}

CANDIDATE RESUME
${resumeText.slice(0, 14000) || "(no resume text on file)"}

CANDIDATE PLACE
${JSON.stringify({ preferredLocations: candidate.preferredLocations, livesIn: [candidate.address?.city, candidate.address?.state, candidate.address?.country].filter(Boolean).join(", ") || candidate.location, remotePreference: candidate.remotePreference ?? "ANY", willingToRelocate: candidate.willingToRelocate })}

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier))}

Return JSON only: {"score":N,"fit":true|false,"reason":"one short sentence a recruiter can read (name the place when that is why)","missing":["main requirements the resume lacks, at most 4"]}`;

  const { data } = await runJsonPrompt<{ score?: number; fit?: boolean; reason?: string; missing?: string[] }>(prompt);
  const score = Math.max(0, Math.min(100, Math.round(Number(data.score ?? 0))));
  const fit = typeof data.fit === "boolean" ? data.fit && score >= minScore : score >= minScore;
  return { fit, score, reason: String(data.reason ?? "").slice(0, 300), missing: Array.isArray(data.missing) ? data.missing.slice(0, 4).map((m) => String(m).slice(0, 80)) : undefined };
}
