import { Candidate } from "@/lib/models/Candidate";
import { AutoApplyProfile } from "@/lib/models/AutoApplyProfile";
import { Application } from "@/lib/models/Application";
import { Job } from "@/lib/models/Job";
import { buildFacts } from "@/lib/automation/answerModel";
import { getDossier } from "@/lib/automation/dossier";

/**
 * Everything the agent extension needs to start: the candidate's details for typing into forms (the quick set) and for the AI (the
 * facts), what to search for and where, and the jobs already applied to so none is repeated.
 */

const clean = (list: Array<string | undefined> | undefined) => [...new Set((list ?? []).map((t) => (t ?? "").trim()).filter(Boolean))];
const APPLIED_WINDOW_MS = 15 * 86_400_000;

export interface AgentSearch {
  keywords: string;
  location: string;
}

/** The country whose regional job sites are searched: the address country, else guessed from the places the candidate wants. */
function marketOf(country: string | undefined, places: Array<string | undefined>): string | undefined {
  if (country?.trim()) return country.trim();
  const text = places.filter(Boolean).join(" | ");
  if (/india|ahmedabad|gujarat|mumbai|delhi|bengaluru|bangalore|pune|hyderabad|chennai|kolkata|noida|gurgaon|gurugram|surat|jaipur|vadodara|gandhinagar/i.test(text)) return "India";
  return undefined;
}

export async function buildAgentProfile(candidateId: string) {
  const [candidate, profile] = await Promise.all([Candidate.findById(candidateId), AutoApplyProfile.findOne({ candidateId })]);
  if (!candidate) throw Object.assign(new Error("Candidate not found"), { status: 404 });

  const roles = clean(candidate.preferredRoles);
  const titles = roles.length ? roles : clean(profile?.keywords);
  if (titles.length === 0) throw Object.assign(new Error("Add the preferred roles in the candidate's profile first."), { status: 409 });

  const home = [candidate.address?.city, candidate.address?.state, candidate.address?.country].map((p) => p?.trim()).filter(Boolean).join(", ");
  const preferred = clean(candidate.preferredLocations);
  const locations = preferred.length ? preferred : home ? [home] : candidate.location ? [candidate.location] : clean(profile?.locations);
  const searches: AgentSearch[] = titles.flatMap((keywords) => (locations.length ? locations : [""]).map((location) => ({ keywords, location }))).slice(0, 8);

  const dossier = await getDossier(candidate).catch(() => null);
  const facts = buildFacts(candidate, dossier);
  const [first, ...rest] = (candidate.name ?? "").trim().split(/\s+/);

  // Jobs already applied to (or queued), per portal, so a run never repeats one.
  const apps = await Application.find({ candidateId, automationStatus: { $ne: "FAILED" } }).select("jobId status appliedAt").lean();
  const recent = apps.filter((a) => a.status !== "APPLIED" || (a.appliedAt && a.appliedAt.getTime() >= Date.now() - APPLIED_WINDOW_MS));
  const jobs = await Job.find({ _id: { $in: recent.map((a) => a.jobId) } }).select("source externalJobId").lean();
  const appliedIds: Record<string, string[]> = {};
  for (const j of jobs) (appliedIds[j.source] ??= []).push(j.externalJobId);

  return {
    candidate: {
      name: candidate.name,
      firstName: dossier?.firstName ?? first,
      lastName: dossier?.lastName ?? rest.join(" "),
      email: candidate.email,
      phone: candidate.phone,
      city: candidate.address?.city,
      state: candidate.address?.state,
      country: candidate.address?.country,
      postalCode: candidate.address?.postalCode,
      location: home || candidate.location,
      linkedinUrl: candidate.linkedinUrl,
      githubUrl: candidate.githubUrl,
      portfolioUrl: candidate.portfolioUrl,
      yearsOfExperience: candidate.yearsOfExperience,
    },
    facts,
    searches,
    remoteOnly: candidate.remotePreference === "REMOTE",
    market: marketOf(candidate.address?.country, [home, candidate.location, ...locations]),
    excludeKeywords: clean(profile?.excludeKeywords),
    appliedIds,
  };
}
