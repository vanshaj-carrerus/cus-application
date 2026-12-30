import { Candidate, type ICandidate } from "@/lib/models/Candidate";
import { runJsonPrompt } from "@/lib/adapters/multiProviderAdapter";
import { experienceFromRoles } from "@/lib/automation/experienceYears";

/**
 * The application dossier: an AI reads the candidate's WHOLE record (profile, dated experience, education, skills and the
 * resume text) once and writes down what application forms usually ask, worked out and cross-checked, so the form-answering
 * step starts from a precise summary instead of re-deriving it from raw fields on every form. It is cached on the
 * candidate and rebuilt when the candidate record changes.
 *
 * Everything in it must come from the record. Where the record does not say, the field is left out (never guessed).
 */

export interface Dossier {
  /** Whole years in total, computed from the dated roles. */
  totalYearsExperience?: number;
  currentTitle?: string;
  currentEmployer?: string;
  /** Years per skill, computed from the roles that used it, e.g. {"React": 4}. */
  skillYears?: Record<string, number>;
  highestDegree?: string;
  graduationYear?: string;
  fieldOfStudy?: string;
  languages?: string[];
  firstName?: string;
  lastName?: string;
  /** Short truthful blurbs forms ask for. */
  oneLineSummary?: string;
  strengths?: string[];
  /** What kind of roles they fit, so "desired position" style fields have an answer. */
  targetRoles?: string[];
  /** Standing answers worked out from the record, keyed by plain question topic. */
  standingAnswers?: Record<string, string>;
}

const FRESH_DAYS = 30;

export async function getDossier(candidate: ICandidate): Promise<Dossier | null> {
  const cached = candidate.applicationDossier as Dossier | undefined;
  const at = candidate.dossierAt?.getTime() ?? 0;
  const changedAfter = candidate.updatedAt?.getTime() ?? 0;
  // updatedAt moves when the dossier itself is saved, so compare with a margin.
  if (cached && at && changedAfter - at < 60_000 && Date.now() - at < FRESH_DAYS * 86_400_000) return cached;

  const record = {
    name: candidate.name,
    location: candidate.location,
    address: candidate.address,
    yearsOfExperience: candidate.yearsOfExperience,
    careerLevel: candidate.careerLevel,
    experience: candidate.experience,
    education: candidate.education,
    skills: [...new Set([...(candidate.technicalSkills ?? []), ...(candidate.skills ?? []), ...(candidate.softSkills ?? [])])].slice(0, 80),
    certifications: candidate.certifications,
    projects: candidate.projects?.slice(0, 6),
    industries: candidate.industries,
    preferredRoles: candidate.preferredRoles,
    noticePeriod: candidate.noticePeriod,
    workAuthorization: candidate.workAuthorization,
    resumeText: candidate.resumeText?.slice(0, 20000),
  };
  const today = new Date().toISOString().slice(0, 10);
  // Counted from the dated roles here, so the AI reports this figure instead of estimating one.
  const derived = experienceFromRoles((candidate.experience ?? []) as Array<{ startDate?: string; endDate?: string; isCurrent?: boolean }>);
  const derivedNote = derived.roles > 0 ? `\nDERIVED FROM THE DATED ROLES (use exactly this for totalYearsExperience): ${derived.years} years, ${derived.months} months in total.` : "";
  const prompt = `You prepare a candidate's record for an automation that fills job applications. Read the whole record below (today is ${today}) and write down what application forms usually ask, WORKED OUT from the dates and text. Use ONLY the record. If something is not in the record, leave that field out: never guess a personal fact.

Work out:
- totalYearsExperience: whole years across the dated roles (don't double count overlaps).
- skillYears: for the 15 most relevant skills, years from the roles / projects that used them (only if the record supports it).
- highestDegree, graduationYear, fieldOfStudy, languages (only if stated).
- firstName / lastName from the name.
- oneLineSummary (one truthful sentence), strengths (up to 5), targetRoles (up to 5).
- standingAnswers: short truthful answers keyed by topic, for example "current employer", "current job title", "total years of experience", "highest education", "willing to work remotely" (only if the record says), "notice period", "work authorization" (only if the record says), "desired roles". Skip any topic the record does not settle.

RECORD${derivedNote}
${JSON.stringify(record)}

Return JSON only with the keys above (omit what you cannot support).`;

  try {
    const { data } = await runJsonPrompt<Dossier>(prompt);
    if (data && typeof data === "object") {
      if (derived.roles > 0) data.totalYearsExperience = derived.years;
      await Candidate.updateOne({ _id: candidate._id }, { $set: { applicationDossier: data, dossierAt: new Date() } });
      return data;
    }
  } catch (err) {
    console.warn("dossier: AI could not read the profile:", err);
  }
  return cached ?? null;
}
