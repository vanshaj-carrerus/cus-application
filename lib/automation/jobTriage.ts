import { Candidate } from "@/lib/models/Candidate";
import { AutoApplyProfile } from "@/lib/models/AutoApplyProfile";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";
import { loadResumeText } from "@/lib/services/portalApplyService";

/**
 * A page of search results, judged in one go. The run reads every job card on the page, and this decides which of them are worth
 * opening, from the card alone (title, company, place, the card's own text) against the candidate's saved profile: preferred roles,
 * places, experience, work mode, excluded words and the resume. The full resume-against-description check still runs on the job's own
 * page before anything is sent; this only keeps the run from opening jobs that are plainly wrong.
 */

export const MIN_TRIAGE_SCORE = 50;
const MAX_CARDS = 40;

export interface TriageCard {
  id: string;
  title: string;
  company?: string;
  location?: string;
  /** The card's own text, as shown on the page (it carries the place, "Remote", the pay, "Easy Apply"...). */
  card?: string;
  easy?: boolean;
}

export interface TriageVerdict {
  id: string;
  apply: boolean;
  score: number;
  reason: string;
}

export async function triageJobs(candidateId: string, cards: TriageCard[]): Promise<TriageVerdict[]> {
  const list = cards.slice(0, MAX_CARDS);
  if (list.length === 0) return [];
  const [candidate, profile] = await Promise.all([Candidate.findById(candidateId), AutoApplyProfile.findOne({ candidateId })]);
  if (!candidate) throw new Error("Candidate not found");
  const [resume, dossier] = await Promise.all([loadResumeText(candidateId).catch(() => ""), getDossier(candidate).catch(() => null)]);

  const wanted = {
    preferredRoles: candidate.preferredRoles?.length ? candidate.preferredRoles : profile?.keywords,
    alsoAcceptable: profile?.alternateKeywords,
    preferredLocations: candidate.preferredLocations?.length ? candidate.preferredLocations : profile?.locations,
    livesIn: [candidate.address?.city, candidate.address?.state, candidate.address?.country].filter(Boolean).join(", ") || candidate.location,
    remotePreference: candidate.remotePreference ?? "ANY",
    willingToRelocate: candidate.willingToRelocate,
    yearsOfExperience: candidate.yearsOfExperience,
    careerLevel: candidate.careerLevel,
    employmentTypes: profile?.employmentTypes,
    minSalary: profile?.minSalary ? `${profile.minSalary} ${profile.currency ?? ""}`.trim() : undefined,
    neverTheseWords: profile?.excludeKeywords,
  };

  const prompt = `You are shortlisting job search results for a candidate. For EACH job card below decide whether the candidate should open it and apply.
Judge from the card (title, company, place, card text) against the candidate's WANTS and RESUME. A deeper check of the full description happens later, so do not reject for a detail only the full posting would show; do reject what is plainly wrong.

EASY APPLY (LinkedIn's short form) and jobs that send the candidate to the company's own careers page are BOTH welcome: never reject, or score lower, a job because of how it is applied for. A card that says nothing about the apply method is fine.
When you are unsure (a title that could fit, a place you cannot read, a stack that is only partly known), SELECT it: the full resume check on the job's own page makes the final call. Reject only what is plainly wrong.

APPLY (score ${MIN_TRIAGE_SCORE}+) when ALL hold:
- the title is the kind of role the candidate wants or is clearly qualified for (a full-stack / MERN developer fits software-engineering roles on their stack; not sales, support, QA-only, data-science-only, DevOps-only, design, or a role built on a different stack such as Java/.NET/PHP-only when the resume does not show it),
- the seniority fits the years of experience (within about 2 years; "10+ years / principal / architect" does not fit a mid-level candidate, an unpaid internship does not fit an experienced one),
- the PLACE fits: in the candidate's preferred city or its metropolitan area (for Ahmedabad: Gandhinagar, Sanand, Bopal, Changodar...), or fully remote unless the candidate's remote preference is ONSITE. A card whose on-site or hybrid place is another city (Pune, Bengaluru, Hyderabad, Mumbai, Delhi, Chennai... when the candidate wants Ahmedabad) is REJECTED whatever the skills, and the reason names the place. A card with no readable place is not penalised,
- nothing in the card matches the "neverTheseWords".
Otherwise REJECT. Score 0-100 (100 = ideal).

CANDIDATE WANTS
${JSON.stringify(wanted)}

CANDIDATE RESUME (summary)
${resume.slice(0, 3500) || "(no resume text on file)"}

CANDIDATE FACTS
${JSON.stringify(buildFacts(candidate, dossier)).slice(0, 2500)}

JOB CARDS
${JSON.stringify(list.map((c) => ({ id: c.id, title: c.title, company: c.company, place: c.location, card: (c.card ?? "").slice(0, 260) })))}

Return JSON only, one entry per card in the same order: {"jobs":[{"id":"...","score":N,"apply":true|false,"reason":"one short sentence a recruiter can read (name the place when that is why)"}]}`;

  const ask = () => runJsonPrompt<{ jobs?: Array<{ id?: string | number; score?: number; apply?: boolean; reason?: string }> }>(prompt);
  const { data } = await ask().catch(() => ask()); // one retry: a single failed call should not cost the whole page
  // The answer may be {"jobs":[...]}, a bare list, or use another key; entries are matched by id, else by their position in the list.
  const raw = (data as unknown) as Record<string, unknown>;
  const answers = (Array.isArray(raw) ? raw : Array.isArray(raw.jobs) ? raw.jobs : (Object.values(raw).find(Array.isArray) as unknown[] | undefined) ?? []) as Array<{ id?: string | number; score?: number; apply?: boolean; reason?: string }>;
  if (answers.length === 0) throw new Error("The AI's answer had no verdicts");
  const byId = new Map(answers.filter((j) => j && j.id !== undefined).map((j) => [String(j.id), j]));
  return list.map((c, i) => {
    const v = byId.get(c.id) ?? (answers.length === list.length ? answers[i] : undefined);
    if (!v) return { id: c.id, apply: true, score: 0, reason: "The AI gave no verdict for this card; the full check on the job's page decides" };
    const score = Math.max(0, Math.min(100, Math.round(Number(v.score ?? 0))));
    const apply = typeof v.apply === "boolean" ? v.apply && score >= MIN_TRIAGE_SCORE : score >= MIN_TRIAGE_SCORE;
    return { id: c.id, apply, score, reason: String(v.reason ?? "").slice(0, 200) };
  });
}
